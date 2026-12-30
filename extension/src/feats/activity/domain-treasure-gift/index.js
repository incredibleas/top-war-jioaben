/**
 * 领域寻宝礼包（活动设置 → 基础设置，默认关闭，reactor 说明书形态）。
 *
 * 玩法：领域寻宝（type=279 / showUiType=domainTreasure，约 7 天）的「限购礼包」弹窗里有一档
 *   每日免费礼包：200 钻石 → 铲子×1，今日剩余兑换次数 1。
 *   本 feat 只做这一档：活动在期时每日自动兑换一次，0:00 服务器日界刷新后立即购买；
 *   活动不在期/结束后面板整行置灰且不展示状态文字，运行期零发包。
 *
 * 协议与数据来源（公开 H5 客户端源码，尚无该活动 dashcam 报文实证，见 docs/feat-领域寻宝礼包.md）：
 *   - 入口：ActivityDomainTreasureMain.onJumpBtnClick → ActivityBuyGiftPop(act_paras.exchange_id, …, activityId, type_para3)；
 *     其中 type_para3 为该活动附加的钻石购买项列表（ActivityBuyGiftDiamondItem 逐项渲染）。
 *   - 条目格式：逗号分隔，每条按 `|` 拆为 [rewardId, limitType, 未知, 钻石价格, 展示百分比, 标题语言键]；
 *     limitType=1 为每日限购（act_buy_gift_remain_01「今日剩余…」）。
 *   - 剩余次数：extra.diamondBuyCount || extra.diamondBuyCountMap[index] || 0（游戏 refreshUI 同口径）。
 *   - 购买协议：9849 ACTIVITY_GOLD_BUY_ITEM（PBV2），body {activityId, index}；
 *     成功应答 pbAckV2.header.s=0，data.reward 为奖励；游戏侧成功后弹 CommonRewardPanel。
 *
 * 调度（createCycle + activity-hub）：
 *   - hub attach（5min 兜底扫描档）+ watch(type===279)：活动出现/extra 变化（含 0 点配额重置推 10912）即 kick；
 *   - 每轮：温度计日戳未过 → 睡到下一日界 + 60s 缓冲；免费礼包条目未命中 / 剩余次数未下发 → 15min 巡检；
 *     剩余次数=0 → 记「今日已兑」并睡到下一日界；剩余次数>0 且钻石余额足够 → 发 9849；
 *   - 成功 → 落盘日戳（resetTs=下一日界, claimed=true），业务日志记一笔，睡到下一日界；
 *   - 未发出（CODE_NOT_SENT）→ 20s 短重试，不落日戳；业务拒绝 → 5min 后重试一次，连续 2 次才落日戳压制到次日；
 *   - 本地日戳 storage.data（UID 隔离）刷新/重开后同日不重复发包；时区/日界以 gameData.nextDailyResetTs 为准。
 *
 * 状态口径（面板 inlineStatus）：活动未开启/不在期 → ''（配合 available 整行置灰）；在期且今日未兑 → '可兑'；
 *   已兑（本地日戳 / 剩余次数=0）→ '已兑'；快照未就绪或配额未知 → ''。
 */
import { CODE_NOT_SENT, parseData, rejectText } from '../../../core/util.js';
import { createLog } from '../../../core/log.js';
import { createBehaviorLog } from '../../../core/behavior-log.js';
import { gameData, l10n } from '../../../core/game-api.js';
import { reactor } from '../../../core/reactor.js';
import { createCycle } from '../../../core/cycle.js';
import { activityHub } from '../../../core/activity-hub.js';
import { storage } from '../../../core/storage.js';
import { bus, EVT } from '../../../core/bus.js';

import { ACTIVITY_TYPE_DOMAIN_TREASURE, CMD_ACTIVITY_GOLD_BUY_ITEM } from './constants.js';
import { activityWindowOpen, pickFreeGiftEntry, readRemaining } from './model.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=DOMAIN-TREASURE-GIFT） */
const log = createLog('DOMAIN-TREASURE-GIFT');

/** @type {ReturnType<createBehaviorLog>} 行为日志器 */
const behavior = createBehaviorLog('domainTreasureGift');

/** @type {number} 数据未就绪/活动不在期时的巡检间隔（毫秒） */
const IDLE_TICK_MS = 1000 * 60 * 15;

/** @type {number} 0 点日界后的结算抖动余量（毫秒），让当日配额重置先落定 */
const RESET_BUFFER_MS = 1000 * 60;

/** @type {number} 瞬态未发出（CODE_NOT_SENT：同 cmd 在途/超时）的短重试间隔（毫秒） */
const TRANSIENT_RETRY_MS = 1000 * 20;

/** @type {number} 业务拒绝后的重试间隔（毫秒），给瞬态拒绝一次机会 */
const REJECT_RETRY_MS = 1000 * 60 * 5;

/** @type {number} 同一日连续业务拒绝达到该次数才落日戳（防瞬态拒绝白丢一天，也不会每日反复弹提示） */
const REJECT_LATCH_COUNT = 2;

/** @type {number} hub 兜底全量扫描档位（毫秒）：推送为主，扫描为兜底对账 */
const SCAN_TICK_MS = 1000 * 60 * 5;

/** @type {string} 「今日已解决」日戳落盘键（storage.data blob，UID 命名空间隔离） */
const STAMP_KEY = 'domainTreasureGift.resolved';

/** @type {object|null} 网络底座（promise 封装 pocketcc.net） */
var net;

/** @type {object|null} reactor 上下文；alive() 反映运行态 */
var ctxRef = null;

/** @type {function():void|null} hub 引用计数 detach（pause 释放） */
var detachHub = null;

/** @type {function():void|null} hub 活动变化退订（pause 释放） */
var unwatchHub = null;

/** @type {boolean} install 幂等守卫 */
var installed = false;

/** @type {number} 今日已解决（兑成/被拒/配额耗尽）对应的下一日界绝对秒；ServerTime 未到即抑制重复发包 */
var resolvedResetTs = 0;

/** @type {boolean} 今日是否真正兑成（会话兑成或落盘日戳恢复） */
var claimedToday = false;

/** @type {number} 连续业务拒绝次数（成功/跨日清零；仅供观测与 latch 判定） */
var rejectStreak = 0;

/** @type {number} 业务拒绝后的最早重试服务器秒（0=无等待） */
var rejectRetryAt = 0;

/** @type {Promise<void>|null} run() 发起的日戳回读（cycle 每拍先 await，防首拍抢跑发包） */
var stampLoad = null;

/**
 * 功能是否仍在运行（cycle 与在飞流程的存活判定）
 * @returns {boolean}
 */
function aliveFn() {
  return ctxRef ? ctxRef.alive() : false;
}

/**
 * 取当前服务器秒（不可用返回 0）
 * @returns {number}
 */
function serverNow() {
  try {
    return Number(gameData.serverTime()) || 0;
  } catch (e) {
    return 0;
  }
}

/**
 * 下一服务器 0 点日界绝对秒（不可用返回 0）
 * @param {number} nowSec 当前服务器秒
 * @returns {number}
 */
function nextResetOf(nowSec) {
  try {
    return Number(gameData.nextDailyResetTs(nowSec)) || 0;
  } catch (e) {
    return 0;
  }
}

/**
 * 睡到下一个服务器 0 点日界 + 结算缓冲。
 * @param {number} nowSec 当前服务器秒
 * @returns {number} 毫秒
 */
function sleepToReset(nowSec) {
  var next = nextResetOf(nowSec);
  if (!next) return IDLE_TICK_MS;
  var left = (next - nowSec) * 1000 + RESET_BUFFER_MS;
  return left > 0 ? left : IDLE_TICK_MS;
}

/**
 * 跨日清理：日戳过期即清掉已解决状态与拒绝计数，进入新一日。
 * @param {number} nowSec 当前服务器秒
 */
function clearExpiredDay(nowSec) {
  if (resolvedResetTs && nowSec >= resolvedResetTs) {
    resolvedResetTs = 0;
    claimedToday = false;
    rejectStreak = 0;
    rejectRetryAt = 0;
    log.debug('new server day; resolved stamp expired.');
  }
}

/**
 * 回读落盘日戳（run() 发起；仅未过期才恢复，跨日自动作废；读失败按无日戳尽力而为）。
 * @returns {Promise<void>}
 */
function loadStamp() {
  return Promise.resolve()
    .then(function () {
      return storage.data.get(STAMP_KEY);
    })
    .then(function (v) {
      var ts = Number(v && v.resetTs) || 0;
      var now = serverNow();
      if (ts > 0 && now > 0 && now < ts) {
        resolvedResetTs = ts;
        claimedToday = !!(v && v.claimed);
        log.debug('restored resolved stamp. resetTs=%d;claimed=%s', ts, claimedToday);
        bus.emit(EVT.UI_REFRESH);
      }
    })
    .catch(function (err) {
      log.warn('stamp load failed: %s', err && err.message);
    });
}

/**
 * 落盘「今日已解决」日戳（兑换成功 claimed=true；被拒/配额耗尽 claimed=false），刷新后同日零发包。
 * @param {number} nowSec 当前服务器秒
 * @param {boolean} claimed 今日是否真正兑成
 */
function markResolved(nowSec, claimed) {
  var next = nextResetOf(nowSec);
  resolvedResetTs = next || nowSec + 86400;
  claimedToday = !!claimed;
  try {
    var op = storage.data.set(STAMP_KEY, { resetTs: resolvedResetTs, claimed: claimedToday });
    if (op && typeof op.catch === 'function') {
      op.catch(function (err) {
        log.warn('stamp persist failed: %s', err && err.message);
      });
    }
  } catch (err) {
    log.warn('stamp persist threw: %s', err && err.message);
  }
  bus.emit(EVT.UI_REFRESH);
}

/**
 * 取当前在期的领域寻宝活动（hub 841 快照 + 自身 begintime/endtime；时间不可用放行）。
 * @param {number} nowSec 当前服务器秒
 * @returns {object|null}
 */
function currentActivity(nowSec) {
  var activity = activityHub.getByType(ACTIVITY_TYPE_DOMAIN_TREASURE);
  if (!activity) return null;
  if (!activityWindowOpen(activity, nowSec)) return null;
  return activity;
}

/**
 * 活跃期控制器闸门（供面板置灰/状态判定）：controller 未就绪回 null（按可用放行，不误灰）。
 * @returns {boolean|null}
 */
function controllerActivityOpen() {
  try {
    return gameData.activityIsOpen('type', ACTIVITY_TYPE_DOMAIN_TREASURE);
  } catch (e) {
    return null;
  }
}

/**
 * 标题语言键 → 当前语言文本（供免费礼包识别用；读不到回空串）。
 * @param {object} entry 钻石购买项条目
 * @returns {string}
 */
function titleOfEntry(entry) {
  try {
    return String(l10n.text(entry && entry.titleKey) || '');
  } catch (e) {
    return '';
  }
}

/**
 * 活动快照 → 命中的免费礼包条目（无则 null）。
 * @param {object|null} activity 活动快照
 * @returns {object|null}
 */
function freeEntryOf(activity) {
  if (!activity) return null;
  return pickFreeGiftEntry(activity.type_para3, titleOfEntry);
}

/**
 * 当前可用钻石余额（优先钻石货币余额 `base`，缺失退回 total）；读不到返回 null（放行，由服务器裁决）。
 * @returns {number|null}
 */
function diamondBalance() {
  try {
    var r = gameData.diamondTotal();
    if (!r) return null;
    if (typeof r.base === 'number' && Number.isFinite(r.base)) return r.base;
    return typeof r.total === 'number' && Number.isFinite(r.total) ? r.total : null;
  } catch (e) {
    return null;
  }
}

/**
 * 应答奖励摘要：items 的 itemId×itemCount（最多 4 项），取不到回空串。
 * @param {*} data 9849 应答 data（pbAckV2.data，可能含 reward）
 * @returns {string}
 */
function rewardBrief(data) {
  var d = parseData(data);
  if (!d || typeof d !== 'object') return '';
  var reward = d.reward && typeof d.reward === 'object' ? d.reward : d;
  var items = Array.isArray(reward.items) ? reward.items : [];
  var parts = [];
  for (var i = 0; i < items.length && i < 4; i++) {
    var it = items[i];
    if (!it || typeof it !== 'object') continue;
    var id = it.itemId != null ? it.itemId : it.id;
    if (id == null) continue;
    var cnt = Number(it.itemCount != null ? it.itemCount : it.count);
    parts.push(String(id) + '×' + (cnt > 0 ? cnt : 1));
  }
  if (!parts.length && Array.isArray(reward.resource)) {
    for (var j = 0; j < reward.resource.length && j < 4; j++) {
      var r = reward.resource[j];
      if (r && r.id != null) parts.push(String(r.id) + '×' + (Number(r.count) || 1));
    }
  }
  return parts.join('、');
}

/**
 * 面板只读状态（inlineStatus）：
 *   活动未开启/不在期 → ''（配合 available 整行置灰）；已解决或配额=0 → '已兑'；可兑 → '可兑'；
 *   快照未就绪/条目未命中/配额未知 → ''。
 * @returns {string}
 */
export function statusText() {
  try {
    if (controllerActivityOpen() === false) return '';
    var now = serverNow();
    var activity = currentActivity(now);
    if (!activity) return '';
    if (resolvedResetTs && now && now < resolvedResetTs) return '已兑';
    var entry = freeEntryOf(activity);
    if (!entry) return '';
    var rem = readRemaining(activity, entry.index);
    if (!rem.known) return '';
    return rem.count > 0 ? '可兑' : '已兑';
  } catch (e) {
    return '';
  }
}

/**
 * 发 9849 购买免费礼包（PBV2，{activityId, index}），永不 reject；在途/异常回落 CODE_NOT_SENT 哨兵。
 * @param {object} activity 活动快照
 * @param {object} entry 免费礼包条目（含 index）
 * @returns {Promise<object>} Ret {ok, code, data, reason?}
 */
async function buyFreeGift(activity, entry) {
  if (!net) return { ok: false, code: CODE_NOT_SENT, data: null };
  return net.sendGuarded(
    CMD_ACTIVITY_GOLD_BUY_ITEM,
    { activityId: activity.id, index: entry.index },
    {
      protocol: 'sendPBV2',
      onError: function (err) {
        log.warn(
          'cmd %d send threw. activityId=%s;index=%d;err=%s',
          CMD_ACTIVITY_GOLD_BUY_ITEM,
          activity && activity.id,
          entry && entry.index,
          err && err.message,
        );
      },
    },
  );
}

/**
 * cycle 单轮：日戳/活动窗口/条目/配额 → 购一次 → 落日戳并按结果择时。
 * @returns {Promise<number>} 下一次唤醒毫秒
 */
export async function cycleRun() {
  if (stampLoad) await stampLoad;
  if (!aliveFn()) return 0;
  var now = serverNow();
  if (!now) return IDLE_TICK_MS;
  clearExpiredDay(now);

  var activity = currentActivity(now);
  if (!activity) {
    log.debug('skip: domain treasure activity not open.');
    return IDLE_TICK_MS;
  }
  var entry = freeEntryOf(activity);
  if (!entry) {
    log.debug(
      'skip: free gift entry not found. activityId=%s;type_para3=%s',
      activity.id,
      activity.type_para3,
    );
    return IDLE_TICK_MS;
  }
  if (resolvedResetTs && now < resolvedResetTs) {
    return sleepToReset(now);
  }
  var rem = readRemaining(activity, entry.index);
  if (!rem.known) {
    log.debug('skip: quota not synced yet. activityId=%s;index=%d', activity.id, entry.index);
    return IDLE_TICK_MS;
  }
  if (rem.count <= 0) {
    log.info(
      'free gift quota exhausted, mark done for today. activityId=%s;index=%d',
      activity.id,
      entry.index,
    );
    markResolved(now, true);
    return sleepToReset(now);
  }
  if (rejectStreak > 0 && now < rejectRetryAt) {
    return Math.max(0, (rejectRetryAt - now) * 1000);
  }
  var balance = diamondBalance();
  if (balance != null && balance < entry.diamondPrice) {
    log.debug(
      'skip: diamond insufficient. activityId=%s;index=%d;need=%d;have=%d',
      activity.id,
      entry.index,
      entry.diamondPrice,
      balance,
    );
    return IDLE_TICK_MS;
  }

  log.debug(
    'cmd %d buy free gift. activityId=%s;index=%d;price=%d;remaining=%d',
    CMD_ACTIVITY_GOLD_BUY_ITEM,
    activity.id,
    entry.index,
    entry.diamondPrice,
    rem.count,
  );
  var ret = await buyFreeGift(activity, entry);
  if (!aliveFn()) return 0;

  if (ret && ret.ok) {
    var afterNow = serverNow() || now;
    rejectStreak = 0;
    rejectRetryAt = 0;
    markResolved(afterNow, true);
    var items = rewardBrief(ret.data);
    log.info(
      'cmd %d buy ok. activityId=%s;index=%d;price=%d;reward=%s',
      CMD_ACTIVITY_GOLD_BUY_ITEM,
      activity.id,
      entry.index,
      entry.diamondPrice,
      items || '-',
    );
    behavior.ok(items ? '已兑换领域寻宝免费礼包：' + items : '已兑换领域寻宝免费礼包');
    return sleepToReset(afterNow);
  }

  if (!ret || ret.code === CODE_NOT_SENT) {
    log.debug(
      'cmd %d not sent, retry later. activityId=%s;index=%d',
      CMD_ACTIVITY_GOLD_BUY_ITEM,
      activity.id,
      entry.index,
    );
    return TRANSIENT_RETRY_MS;
  }

  rejectStreak++;
  rejectRetryAt = now + Math.ceil(REJECT_RETRY_MS / 1000);
  log.info(
    'cmd %d rejected. activityId=%s;index=%d;code=%s;data=%s;try=%d',
    CMD_ACTIVITY_GOLD_BUY_ITEM,
    activity.id,
    entry.index,
    ret.code,
    rejectText(ret) || '-',
    rejectStreak,
  );
  if (rejectStreak >= REJECT_LATCH_COUNT) {
    behavior.fail('领域寻宝免费礼包兑换失败');
    markResolved(now, false);
    return sleepToReset(now);
  }
  return REJECT_RETRY_MS;
}

/** @type {{kick: function(), pending: boolean}} 调和循环驱动器（fallback 取短重试，防异常停摆） */
const cycle = createCycle({
  log: log,
  alive: aliveFn,
  run: cycleRun,
  fallback: TRANSIENT_RETRY_MS,
});

/**
 * hub 订阅回调：领域寻宝活动出现/消失/extra 变化（含配额重置）或兜底扫描即唤醒重判。
 * @param {object} activity 变化的活动
 * @param {string} reason 变化来源（scan/watch/push-activity/push-extra/refresh）
 */
function onActivityChange(activity, reason) {
  if (!aliveFn()) return;
  if (reason !== 'scan' && reason !== 'watch') {
    log.debug(
      'activity changed, trigger check. activityId=%s;reason=%s',
      activity && activity.id != null ? activity.id : '-',
      reason || '-',
    );
  }
  cycle.kick();
}

/**
 * 安装：只验证网络底座可用（活动快照归 activity-hub，游戏侧符号依赖由 symbols 在 install 前自检）。
 * @param {object} ctx reactor 上下文
 * @returns {boolean}
 */
function install(ctx) {
  ctxRef = ctx;
  if (installed) return true;

  net = ctx.net;
  if (!net || !net.install()) {
    net = null;
    log.warn('install failed: pocketcc.net unavailable.');
    return false;
  }
  installed = true;
  log.info('installed.');
  return true;
}

/**
 * 运行：复位在飞态 → 回读日戳 → attach hub + watch 领域寻宝活动 → 立即判一拍。
 * pause 置 alive=false 后 cycle 自然停摆，并在 spec.pause 里释放 hub 引用与 watch。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  resolvedResetTs = 0;
  claimedToday = false;
  rejectStreak = 0;
  rejectRetryAt = 0;
  stampLoad = loadStamp();
  if (unwatchHub) unwatchHub();
  if (detachHub) detachHub();
  detachHub = activityHub.attach({ label: 'domain-treasure-gift', scanIntervalMs: SCAN_TICK_MS });
  unwatchHub = activityHub.watch(
    function (activity) {
      return activity && activity.type === ACTIVITY_TYPE_DOMAIN_TREASURE;
    },
    onActivityChange,
    { label: 'domain-treasure-gift' },
  );
  log.info('started; hub attached.');
  cycle.kick();
}

/**
 * 暂停：释放 hub 引用与活动订阅（reactor 的 triggers 管不到 hub 的内部订阅）。
 */
function pause() {
  if (unwatchHub) {
    unwatchHub();
    unwatchHub = null;
  }
  if (detachHub) {
    detachHub();
    detachHub = null;
  }
  log.info('paused.');
}

/**
 * 向 reactor 注册本功能说明书：活动设置 → 基础设置组内子项；
 * 地图限定 base/world（Home/NWorldMap），常态本服（homeland）；活动不在期时整行置灰（available）。
 */
reactor.register({
  id: 'domainTreasureGift',
  label: '领域寻宝礼包',
  storageKey: 'pocketcc.feat.domainTreasureGift',
  symbols: ['activityController', 'dataCenter?'],
  places: ['base', 'world'],
  // KVK 开放：礼包兑换（9849）是账号级活动协议，不依赖本服世界图；活动在期由 available 兜底
  kinds: ['homeland', 'kvk'],
  offInCombat: false,
  // 面板可用性：活动不在期时整行置灰（null=控制器未就绪无从判定，按可用放行，不误灰）
  available: function () {
    return controllerActivityOpen() === false ? { ok: false, reason: '领域寻宝活动未开启' } : true;
  },
  defaults: { enabled: false },
  fields: [
    {
      key: '_giftInfo',
      type: 'text',
      label: '今日',
      get: statusText,
    },
  ],
  toModuleCfg: function (c) {
    return { enabled: !!(c && c.enabled) };
  },
  install: install,
  run: run,
  pause: pause,
});

/** 单测专用：复位在飞/日戳状态（不启动 cycle，不回读存储）。 */
export function resetForTest() {
  resolvedResetTs = 0;
  claimedToday = false;
  rejectStreak = 0;
  rejectRetryAt = 0;
  stampLoad = null;
}

/** 单测专用：模拟刷新后的日戳回读（等价 run() 的 stampLoad 发起段）。 */
export function loadStampForTest() {
  stampLoad = loadStamp();
  return stampLoad;
}

export { install as installForTest };
