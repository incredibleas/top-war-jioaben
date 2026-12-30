/**
 * 空投补给（airdropSupply）—— 活动图内自动派兵运输空投（reactor 说明书形态）
 *
 * 目标：活动开窗后，按「金色优先、普通兜底」把 state=0 的空投点用原生出征链运走，
 *   金色/普通两档各自可配启用、出征方式、检查出征、每日次数、加速目标；今日次数按账号+游戏日归档。
 *
 * 链路与依据（荣誉助手高级增强版 13294–13680，已复核并记入「参考插件分析记忆」）：
 *   - 1024 提供活动窗和 infos 全量点位，10181 / WorldAirDropUpdate 增量更新；本地数据仅作初始种子。
 *   - 分档：item>50 金色、0<item<=50 普通；金色启用且未满时严格优先（即便只有普通点也等待）。
 *   - 同档取最近：荣誉助手 execute 按距离排序取首个。
 *   - 复查：901 视口（21×30、marchInfo）确认点位仍在、且没有其他行军已指向该点；复查通过即记 handledIds（参考同口径）。
 *   - 三种配队均走原生空投初始化和战斗模型，仅匹配本次目标的 902 受理才计次。
 *   - 加速：只消耗行军加速道具（520001/520002），剩余 > 目标才发；绝不使用钻石通道。
 *
 * 并发：5s 巡检与 WorldAirDropUpdate 事件共用同一忙锁（busy），事件只入账并唤醒一次巡检，
 *   保证同一时刻只有一路在处理，不会对同一点位重复出征。
 *
 * 20261215T211944 已录到点位推送和手动出征；自动操作原生面板仍需活动期验证。
 */
import { createLog } from '../../../core/log.js';
import { CODE_NOT_SENT, sleep } from '../../../core/util.js';
import { reactor } from '../../../core/reactor.js';
import { march } from '../../../core/march.js';
import { item } from '../../../core/item.js';
import { fetchWindow } from '../../../core/map.js';
import { gameData, l10n } from '../../../core/game-api.js';
import { storage } from '../../../core/storage.js';
import { activityHub } from '../../../core/activity-hub.js';
import { createCycle } from '../../../core/cycle.js';
import { worldState } from '../../../core/world/state.js';
import { Battle } from '../../../core/battle.js';
import { payloadOf } from '../../../core/net-payload.js';
import { dailyCounts } from './daily.js';
import { TIER_GOLD, candidates, nearest, pickTier } from './pick.js';
import { accelOptions, nextAccelItem, normalizeAccelMode } from '../../../core/march-accel.js';
import {
  shouldAccelerate,
  shouldHoldModules,
  shouldWithdrawMarch,
  WITHHOLD_MODULE_IDS,
} from './hold.js';
import { airDropApi } from './api.js';
import { ensureSkin, ownedSkinIds, SKIN_UNSET } from '../../../core/city-skin.js';
import {
  AIRDROP_CURRENCY_ITEM,
  AIRDROP_EXCHANGE_IDS,
  AIRDROP_EXCHANGE_META,
  AIRDROP_UI_TYPE,
  activeExchangeOrder,
  exchangeStep,
  parseAirdropActivity,
  parseNeedList,
  resolveRewardWindow,
} from './reward.js';
import {
  CMD_CLAIM_AIRDROP_REWARD,
  CMD_GET_AIRDROP_INFO,
  CMD_GET_CONVERT_REWARD,
  CMD_PUSH_AIRDROP_DROP_CHANGE,
  INFO_QUERY_GAP_MS,
  MARCH_ACK_TIMEOUT_MS,
  POLL_MS,
  RECHECK_HEIGHT,
  RECHECK_WIDTH,
  REWARD_AFTER_END_DELAY_MS,
  REWARD_POLL_MS,
  UNLIMITED,
} from './constants.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=AIRDROP_SUPPLY） */
const log = createLog('AIRDROP_SUPPLY');

/** @type {number} 单次点击后最多连发加速道具数（对齐泰坦祝福/花车取值） */
const MAX_ACCEL_SHOTS = 15;

/** @type {object} 运行时配置（面板 cfg 归一后的两档设置） */
var cfg = {
  normalActive: false,
  normalPreset: -1,
  normalStrict: false,
  normalCount: UNLIMITED,
  normalSeconds: 0,
  goldActive: false,
  goldPreset: -1,
  goldStrict: false,
  goldCount: 1,
  goldSeconds: 10,
  autoWithdraw: false,
  accelMode: 0,
  useSkinSwap: false,
  defaultSkin: SKIN_UNSET,
  eventSkin: SKIN_UNSET,
  autoClaim: false,
  autoExchange: false,
  exchangeOrder: AIRDROP_EXCHANGE_IDS.slice(),
};

/** @type {object|null} reactor 注入上下文（pause 后 alive() 变 false，在飞流程自行退出） */
var ctxRef = null;

/** @type {Set<string>} 本会话已处理点位 id（复查通过即记；跨日与重开清空，与参考 handledIds 同口径） */
var handledIds = new Set();

/** @type {Map<string, object>} 点位台账：id → {id,state,item,point}（AirDropData 种子 + 推送增量） */
var pointMap = new Map();

/** @type {boolean} 巡检/事件共用忙锁 */
var busy = false;

/** @type {{resolve:function}|null} 在等 902 应答的点击（同一时刻最多一条） */
var pendingAck = null;

/** @type {{start:number,end:number,next?:number}} 1024 活动窗及闭窗时的下次开启秒 */
var infoWindow = { start: 0, end: 0 };

/** @type {number} 上次 1024 兜底查询时刻（ms） */
var infoQueryAt = -Infinity;
var nextWake = null;

/** @type {{normal:number,gold:number}|null} 最近一次读到的今日计数（面板只读行用） */
var lastCounts = null;

/** @type {string} 最近一次跳过的原因（避免同一原因每 5s 刷日志） */
var lastReason = '';

/** @type {boolean} 是否已通过门控暂停下田/打野/集结（活动期自动撤队） */
var moduleHold = false;

/** @type {boolean} 活动期门控是否已注册（幂等） */
var holdGateInstalled = false;

/** @type {Set<string>} 本次会话已尝试过 904 撤回的行军 id（失败不反复刷） */
var withdrawTried = new Set();

/** @type {boolean} 本轮是否已拿到有效点位快照（防起跑首拍误判无点） */
var snapshotReady = false;

/** @type {number|null} 最近一次主动切皮目标 skinId；null=尚未主动切过 */
var skinTarget = null;

/** @type {string} 领奖/兑换持久态 key（storage.data 数据 blob，与配置隔离） */
const REWARD_STATE_KEY = 'airdropSupply.reward';

/** @type {{windowEnd:number,windowDay:number,claimDay:number,claimExpected:number,exchangeDay:number,rowsDay:number,localNums:Object<string,number>}} 领奖/兑换状态 */
var rewardState = {
  windowEnd: 0,
  windowDay: 0,
  claimDay: 0,
  claimExpected: 0,
  exchangeDay: 0,
  rowsDay: 0,
  localNums: {},
};

/** @type {boolean} 领奖/兑换状态是否已从 storage 读回 */
var rewardLoaded = false;

/** @type {Promise<boolean>|null} 在飞读状态（单飞） */
var rewardLoading = null;

/** @type {number} 本轮运行中观察到的当天空投窗结束秒（用于窗结束后触发领奖） */
var obsWindowEnd = 0;

/** @type {number} obsWindowEnd 归属服务器日键（serverDayStartMs） */
var obsWindowDay = 0;

/** @type {function():void|null} activityHub 句柄（退回/退订） */
var rewardHubDetach = null;
var rewardHubUnwatch = null;

/** @type {object|null} 领奖/兑换循环驱动器 */
var rewardCycle = null;

/** @type {number} 同一窗口 1172 领奖连续业务拒绝次数 */
var claimRejects = 0;

/** @type {number} claimRejects 归属日键 */
var claimRejectDay = 0;
var claimRetryAt = 0;

/** @type {number} 同一天同一商品 860 连续业务拒绝次数 */
var exchangeRejects = {};

/** @type {number} exchangeRejects 归属日键 */
var exchangeRejectDay = 0;

/** @type {boolean} CONVERT 表缺行告警去重（表未就绪时等待重试） */
var exchangeMissingLogged = false;

/**
 * 当前是否仍在运行（reactor pause 后在飞流程据此提前收手）
 * @returns {boolean}
 */
function alive() {
  return !!(ctxRef && ctxRef.alive());
}

/**
 * 两档设置数组（下标 0 普通 / 1 金色，与 pick.js 口径一致）。
 * @returns {Array<object>}
 */
function settings() {
  return [
    {
      active: cfg.normalActive,
      preset: cfg.normalPreset,
      strict: cfg.normalStrict,
      count: cfg.normalCount,
      seconds: cfg.normalSeconds,
    },
    {
      active: cfg.goldActive,
      preset: cfg.goldPreset,
      strict: cfg.goldStrict,
      count: cfg.goldCount,
      seconds: cfg.goldSeconds,
    },
  ];
}

/**
 * 跳过原因去重记日志（同一原因连续出现只在首次 info，不刷屏）。
 * @param {string} reason 原因串
 * @param {number} [x] 点位 x（可选）
 * @param {number} [y] 点位 y（可选）
 */
function note(reason, x, y) {
  if (reason === lastReason) return;
  lastReason = reason;
  if (x != null) log.info('airdrop hold. reason=%s;x=%s;y=%s', reason, x, y);
  else log.info('airdrop hold. reason=%s', reason);
}

/**
 * 清掉跳过原因（本轮成功推进后，下一次同类原因再打一条）。
 */
function clearNote() {
  lastReason = '';
}

/**
 * 城皮配置是否有效：勾选使用换城皮、默认/活动两张皮都已选择且不是同一张。
 * @returns {boolean}
 */
function skinPairValid() {
  return !!(
    cfg.useSkinSwap &&
    Number.isInteger(cfg.defaultSkin) &&
    Number.isInteger(cfg.eventSkin) &&
    cfg.defaultSkin >= 0 &&
    cfg.eventSkin >= 0 &&
    cfg.defaultSkin !== cfg.eventSkin
  );
}

/**
 * 城皮下拉选项：未选择哨兵 + 当前账号已拥有的城皮（与快捷攻击面板同源，零发包）。
 * @returns {Array<{value:number,label:string}>}
 */
function skinOptions() {
  var faces = gameData.castleFaces() || [];
  if (!faces.length) return [{ value: SKIN_UNSET, label: '无有效城皮（不自动切皮）' }];
  return [{ value: SKIN_UNSET, label: '未选择（不自动切皮）' }].concat(
    faces.map(function (f) {
      return { value: f.skinId, label: f.name };
    }),
  );
}

/**
 * 发起一次 855 城皮切换（异步、不阻塞空投巡检；失败只记日志）。
 * @param {number} skinId 目标城皮 id
 * @param {string} role event / default（日志用）
 */
function switchSkin(skinId, role) {
  var ctx = ctxRef;
  if (!ctx || !alive()) return;
  var owned = ownedSkinIds(gameData);
  if (owned && owned.indexOf(skinId) < 0) {
    log.info('airdrop skin skip. reason=not-owned;skin=%d;role=%s', skinId, role);
    return;
  }
  ensureSkin(skinId, { net: ctx.net, signal: ctx.signal })
    .then(function (ret) {
      if (!ret || !ret.ok) {
        log.info(
          'airdrop skin switch failed. skin=%d;role=%s;code=%s',
          skinId,
          role,
          ret && ret.code,
        );
      } else {
        log.info(
          'airdrop skin switched. skin=%d;role=%s;landed=%s;skipped=%s',
          skinId,
          role,
          ret.landed,
          ret.skipped,
        );
      }
    })
    .catch(function (err) {
      log.warn('airdrop skin switch threw. skin=%d', skinId, err);
    });
}

/**
 * 按当前 hold 状态对齐活动城皮/默认城皮：hold 开始切活动皮，hold 结束切回默认皮。
 * 只有配置有效且目标变化才发 855；不勾选或配置不完整时不碰城皮。
 */
function syncSkin() {
  var desired = null;
  var role = '';
  if (skinPairValid()) {
    if (moduleHold) {
      desired = cfg.eventSkin;
      role = 'event';
    } else if (skinTarget === cfg.eventSkin) {
      desired = cfg.defaultSkin;
      role = 'default';
    }
  } else if (skinTarget === cfg.eventSkin && cfg.defaultSkin >= 0) {
    // 运行中关闭开关/清空选择：若此前穿过活动皮，尽量换回默认皮
    desired = cfg.defaultSkin;
    role = 'default';
  }
  if (desired == null || desired === skinTarget) return;
  skinTarget = desired;
  switchSkin(desired, role);
}

/**
 * 功能暂停/停用时恢复默认皮（不阻塞 pause 同步钩子）。
 */
function restoreSkinOnPause() {
  if (skinTarget == null || skinTarget !== cfg.eventSkin) return;
  var def = cfg.defaultSkin;
  if (!(Number.isInteger(def) && def >= 0)) return;
  var ctx = ctxRef;
  if (!ctx || !ctx.net) return;
  skinTarget = def;
  ensureSkin(def, { net: ctx.net, signal: null })
    .then(function (ret) {
      log.info(
        'airdrop skin restore on pause. skin=%d;ok=%s;code=%s',
        def,
        !!(ret && ret.ok),
        ret && ret.code,
      );
    })
    .catch(function (err) {
      log.warn('airdrop skin restore threw. skin=%d', def, err);
    });
}

/**
 * 切换活动期模块暂停状态：关闭/恢复下田、打野、集结三模块，并同步活动城皮。
 * @param {boolean} on true=暂停并撤队，false=恢复
 */
function updateHold(on) {
  on = !!on;
  if (moduleHold !== on) {
    moduleHold = on;
    log.info('airdrop modules %s. ids=%s', on ? 'held' : 'released', WITHHOLD_MODULE_IDS.join(','));
    try {
      reactor.refresh();
    } catch (err) {
      log.warn('airdrop refresh gates threw', err);
    }
  }
  syncSkin();
}

/**
 * 撤回合法的本人非 6 级采集/打野/集结队伍（904），逐条间隔 2s 规避限流。
 * 904 失败只记录并加入 tried，避免每拍重复。
 */
async function withdrawTeams() {
  if (!cfg.autoWithdraw || !moduleHold) return;
  var ctx = ctxRef;
  if (!ctx || !alive()) return;
  var ms = await march.list();
  if (!ctx || !alive() || !moduleHold || !cfg.autoWithdraw) return;
  var targets = [];
  for (var i = 0; i < ms.length; i++) {
    var m = ms[i];
    if (!shouldWithdrawMarch(m)) continue;
    if (withdrawTried.has(m.id)) continue;
    targets.push(m);
  }
  for (var j = 0; j < targets.length; j++) {
    var one = targets[j];
    withdrawTried.add(one.id);
    var ret = await march.recall(one.id);
    if (!ret || !ret.ok) {
      log.info(
        'airdrop withdraw failed. marchId=%s;type=%d;code=%s',
        one.id,
        one.type | 0,
        ret && ret.code,
      );
    } else {
      log.info(
        'airdrop withdraw. marchId=%s;type=%d;x=%s;y=%s',
        one.id,
        one.type | 0,
        one.target?.x,
        one.target?.y,
      );
    }
    if (!alive()) return;
    if (j < targets.length - 1) await sleep(2000, ctxRef && ctxRef.signal);
  }
}

// ── 空投活动结束后的领奖与兑换商城（1172 / 860） ─────────────────────────

/**
 * 当前服务器日键（毫秒）；不可用返回 0。
 * @returns {number}
 */
function currentDayKey() {
  try {
    var d = Number(gameData.serverDayStartMs());
    return d > 0 ? d : 0;
  } catch (e) {
    return 0;
  }
}

/**
 * 读回领奖/兑换持久态（单飞；成功后缓存到内存 rewardState）。
 * @returns {Promise<boolean>}
 */
async function ensureRewardState() {
  if (rewardLoaded) return true;
  if (!rewardLoading) {
    rewardLoading = (async function () {
      try {
        var saved = await storage.data.get(REWARD_STATE_KEY);
        if (saved && typeof saved === 'object') {
          rewardState = {
            windowEnd: Number(saved.windowEnd) || 0,
            windowDay: Number(saved.windowDay) || 0,
            claimDay: Number(saved.claimDay) || 0,
            claimExpected: Number(saved.claimExpected) || 0,
            exchangeDay: Number(saved.exchangeDay) || 0,
            rowsDay: Number(saved.rowsDay) || 0,
            localNums:
              saved.localNums && typeof saved.localNums === 'object' ? saved.localNums : {},
          };
        }
        if (obsWindowEnd > 0 && obsWindowDay > 0) {
          if (
            obsWindowDay > rewardState.windowDay ||
            (obsWindowDay === rewardState.windowDay && obsWindowEnd > rewardState.windowEnd)
          ) {
            rewardState.windowEnd = obsWindowEnd;
            rewardState.windowDay = obsWindowDay;
            await persistRewardState();
          }
        }
        rewardLoaded = true;
        return true;
      } catch (err) {
        log.warn('airdrop reward state load failed. err=%s', (err && err.message) || err);
        return false;
      } finally {
        rewardLoading = null;
      }
    })();
  }
  return rewardLoading;
}

/**
 * 持久化领奖/兑换状态（storage.data 数据 blob，与配置隔离）。
 * @returns {Promise<void>}
 */
async function persistRewardState() {
  try {
    await storage.data.set(REWARD_STATE_KEY, rewardState);
  } catch (err) {
    log.warn('airdrop reward state save failed. err=%s', (err && err.message) || err);
  }
}

/**
 * 记录“今天这轮空投窗的结束时间”（仅当窗口已开始且起始落在当前服务器日）。
 * 窗口结束后 rewardCycle 以它为信号触发自动领奖。
 * 注意：游戏本地 AirDropData 可能预置尚未开始的窗口，必须忽略未来窗口，避免把今日未来窗当作已观察窗而漏掉前一天窗口。
 * @param {{start:number,end:number}|null} win 1024 / 本地 AirDropData 窗口
 */
function observeWindow(win) {
  if (!win || !(win.end > win.start)) return;
  var day = currentDayKey();
  if (!day) return;
  var now = Number(gameData.serverTime());
  if (!(now > 0) || win.start > now) return; // 未开始的窗口不记录
  if (win.start * 1000 < day) return; // 非今日窗口，避免拿昨日窗口误触发
  if (obsWindowEnd === win.end && obsWindowDay === day) {
    return;
  }
  obsWindowEnd = win.end;
  obsWindowDay = day;
  if (rewardLoaded && rewardState.windowDay !== day) {
    rewardState.windowEnd = win.end;
    rewardState.windowDay = day;
    persistRewardState();
  } else if (rewardLoaded && rewardState.windowEnd !== win.end) {
    rewardState.windowEnd = win.end;
    rewardState.windowDay = day;
    persistRewardState();
  }
}

/**
 * 读 CONVERT 配置表行（主键=atarget 行 id；times=每日上限、needItem=消耗串）。
 * @param {number} tid 兑换行 id
 * @returns {object|null}
 */
function convertRow(tid) {
  try {
    return l10n.tableRow('CONVERT', String(tid)) || null;
  } catch (e) {
    return null;
  }
}

/**
 * 兑换排序面板标签解析：行 id → 奖励道具名 ×数量（每次兑换所需空投）。
 * @param {number|string} tid 行 id
 * @returns {Array<{id:number,name:string}>}
 */
function exchangeResolve(tid) {
  var id = Number(tid);
  var meta = AIRDROP_EXCHANGE_META[id];
  if (!meta) return [{ id: id, name: '未知商品' }];
  var label;
  try {
    var r = item.fromReward(meta.rewardId);
    label = item.label(r.itemId || meta.item, r.rawName);
  } catch (e) {
    label = '';
  }
  if (!label) label = '未知道具';
  var row = convertRow(id);
  var cost = parseNeedList(row && row.needItem).find((n) => Number(n.id) === AIRDROP_CURRENCY_ITEM);
  var price = cost ? '需' + cost.count + '个空投' : '价格未知';
  return [{ id: id, name: label + ' ×' + meta.num + '（' + price + '）' }];
}

/**
 * 发送一条 V1 JSON 领奖/兑换协议并归一化，异常返回 null。
 * @param {number} cmd 命令号
 * @param {object} body 载荷
 * @returns {Promise<object|null>}
 */
async function sendRewardCmd(cmd, body) {
  var ctx = ctxRef;
  if (!ctx || !ctx.net || !alive()) return null;
  try {
    return await ctx.net.send(cmd, body);
  } catch (err) {
    log.warn('airdrop reward cmd %d threw. err=%s', cmd, (err && err.message) || err);
    return null;
  }
}

/**
 * 领取空投活动奖励：1172 {id:0}（用户确认该协议即领奖，返回 4400019×2000）。
 * @returns {Promise<object|null>}
 */
async function claimReward() {
  return sendRewardCmd(CMD_CLAIM_AIRDROP_REWARD, { id: 0 });
}

/**
 * 轮询等待某道具余额满足断言（服务端响应后背包/推送可能有数百毫秒延迟）。
 * @param {number} itemId 道具 id
 * @param {function(number):boolean} ok 余额断言
 * @param {number} timeoutMs 超时
 * @returns {Promise<boolean>} 是否在超时内满足
 */
async function waitItemAmount(itemId, ok, timeoutMs) {
  var deadline = Date.now() + timeoutMs;
  while (true) {
    if (ok(item.amount(itemId))) return true;
    if (Date.now() >= deadline) return false;
    if (!alive()) return false;
    await sleep(200, ctxRef && ctxRef.signal);
  }
}

/**
 * 按背包和商城余量兑换。服务器日键只用于限购缓存，不决定是否执行。
 */
async function exchangeSelected(valid) {
  var ctx = ctxRef;
  var order = cfg.exchangeOrder;
  if (!order.length || !(item.amount(AIRDROP_CURRENCY_ITEM) > 0)) return;
  var parsed = parseAirdropActivity(activityHub.getByUiType(AIRDROP_UI_TYPE));
  if (!parsed || !parsed.rows.length || parsed.currency !== AIRDROP_CURRENCY_ITEM) return;
  var cycleDay = currentDayKey() || rewardState.rowsDay;
  if (rewardState.rowsDay !== cycleDay) {
    rewardState.rowsDay = cycleDay;
    rewardState.localNums = {};
    exchangeRejects = {};
    exchangeRejectDay = cycleDay;
    await persistRewardState();
  }
  if (exchangeRejectDay !== cycleDay) {
    exchangeRejectDay = cycleDay;
    exchangeRejects = {};
  }
  var rowByTid = {};
  for (var i = 0; i < parsed.rows.length; i++) rowByTid[parsed.rows[i].tid] = parsed.rows[i];
  var missingTable = false;
  for (var oi = 0; oi < order.length; oi++) {
    if (!valid() || !cfg.autoExchange || order !== cfg.exchangeOrder) return;
    var tid = Number(order[oi]);
    var row = rowByTid[tid];
    if (!row) continue;
    var cfgRow = convertRow(tid);
    if (!cfgRow) {
      missingTable = true;
      if (!exchangeMissingLogged) {
        exchangeMissingLogged = true;
        log.warn('airdrop exchange CONVERT row missing. tid=%d', tid);
      }
      continue;
    }
    var needList = parseNeedList(cfgRow.needItem);
    var amounts = {};
    for (var ni = 0; ni < needList.length; ni++) {
      amounts[needList[ni].id] = item.amount(Number(needList[ni].id));
    }
    var plan = exchangeStep(row, cfgRow, amounts, rewardState.localNums[tid] || 0);
    if (!plan) continue;
    if (plan.num <= 0) {
      log.debug(
        'airdrop exchange skip: insufficient currency. tid=%d;exchanged=%d/%d;need=%s',
        tid,
        plan.exchanged,
        plan.limit,
        cfgRow.needItem,
      );
      continue;
    }
    log.info(
      'airdrop exchange attempt. aid=%d;tid=%d;num=%d;exchanged=%d/%d',
      parsed.aid,
      tid,
      plan.num,
      plan.exchanged,
      plan.limit,
    );
    var beforeAmounts = {};
    for (var bi = 0; bi < plan.needList.length; bi++) {
      beforeAmounts[plan.needList[bi].id] = item.amount(Number(plan.needList[bi].id));
    }
    var ret = await sendRewardCmd(CMD_GET_CONVERT_REWARD, {
      aid: parsed.aid,
      tid: tid,
      convertNum: plan.num,
    });
    if (!alive() || ctx !== ctxRef || !ret || ret.code === CODE_NOT_SENT) return;
    if (!ret.ok) {
      exchangeRejects[tid] = (exchangeRejects[tid] || 0) + 1;
      log.warn(
        'airdrop exchange rejected. tid=%d;num=%d;code=%s;try=%d',
        tid,
        plan.num,
        ret.code,
        exchangeRejects[tid],
      );
      if (exchangeRejects[tid] < 2) return;
      continue;
    }
    exchangeRejects[tid] = 0;
    var d = payloadOf(ret);
    var authoritative = d && typeof d === 'object' ? Number(d.num) : NaN;
    var nowNum =
      Number.isFinite(authoritative) && authoritative >= 0
        ? authoritative
        : plan.exchanged + plan.num;
    rewardState.localNums[tid] = nowNum;
    await persistRewardState();
    log.info('airdrop exchange ok. tid=%d;num=%d;now=%d/%d', tid, plan.num, nowNum, plan.limit);
    // 等货币扣减推送落地再处理下一优先级，避免 10401 延迟导致多兑
    for (var wi = 0; wi < plan.needList.length; wi++) {
      var need = plan.needList[wi];
      var beforeVal = Number(beforeAmounts[need.id]) || 0;
      var expectMax = beforeVal - need.count * plan.num;
      var landed = await waitItemAmount(
        Number(need.id),
        (function (cap) {
          return function (v) {
            return v <= cap;
          };
        })(expectMax),
        2000,
      );
      if (!alive()) return;
      if (!landed) {
        log.warn(
          'airdrop exchange inventory settle timeout. tid=%d;need=%s;expect<=%d;now=%d',
          tid,
          need.id,
          expectMax,
          item.amount(Number(need.id)),
        );
        return;
      }
    }
    await sleep(200, ctx.signal);
  }
  if (missingTable) return false;
  exchangeMissingLogged = false;
  return true;
}

// 本人送达推送与奖励邮件没有共同 ID，按服务端送达秒分组，分别按行军和邮件 ID 去重。
const deliveries = new Map();
const deliveryMails = new Map();
let deliveryBalance = null;

function trackDelivery(id, state, arrive, returned) {
  if (!id || !(arrive > 0)) return;
  var key = String(id);
  if (deliveries.get(key)?.confirmed) return;
  if (state === 2 || (state === 3 && returned === arrive)) {
    deliveries.set(key, { arrive, delivered: true });
  } else if (state === 1 && !deliveries.get(key)?.delivered) {
    deliveries.set(key, { arrive, delivered: false });
  } else if (state === 3 && returned > 0 && returned < arrive) {
    deliveries.delete(key);
  }
}

function deliveriesReady(end) {
  var pending = new Map();
  for (var entry of deliveries.values()) {
    if (entry.arrive < end || entry.confirmed) continue;
    if (!entry.delivered) return false;
    pending.set(entry.arrive, (pending.get(entry.arrive) || 0) + 1);
  }
  if (!pending.size) return true;
  for (var sent of deliveryMails.values()) {
    if (pending.has(sent)) pending.set(sent, pending.get(sent) - 1);
  }
  for (var count of pending.values()) if (count > 0) return false;
  if (
    !deliveryBalance ||
    !(deliveryBalance.at >= end) ||
    !(item.amount(AIRDROP_CURRENCY_ITEM) >= deliveryBalance.amount)
  )
    return false;
  // 只在入账时核对一次，商城扣款后不能继续要求兑换前余额。
  for (var delivery of deliveries.values()) {
    if (pending.has(delivery.arrive)) delivery.confirmed = true;
  }
  return true;
}

/** 统一结算：任何一步未完成都留到下一轮复核，不独立按余额触发兑换。 */
async function rewardCycleRun() {
  var cycle = rewardCycle;
  if (!alive() || !(await ensureRewardState()) || !alive() || cycle !== rewardCycle)
    return REWARD_POLL_MS;
  await settleWindow(cycle);
  return REWARD_POLL_MS;
}

async function settleWindow(cycle) {
  var now = gameData.serverTime();
  if (!(now > 0)) return REWARD_POLL_MS;
  var today = currentDayKey();
  if (!(today > 0)) return REWARD_POLL_MS;

  // 观察当前/本地持有的空投窗（observeWindow 只接受已开始且归属当前日的窗口）
  var w = infoWindow && infoWindow.end > infoWindow.start ? infoWindow : null;
  if (!w) {
    var local = airDropApi.airDropInfo();
    if (local && local.end > local.start) w = { start: local.start, end: local.end };
  }
  if (w && now >= w.start) observeWindow(w);
  // 合并本次观测到的窗口（重载后由 obs 带入持久态；不拿旧观测覆盖更新的窗口记录）
  if (
    obsWindowEnd > 0 &&
    obsWindowDay > 0 &&
    obsWindowDay >= rewardState.windowDay &&
    (rewardState.windowDay !== obsWindowDay || rewardState.windowEnd !== obsWindowEnd)
  ) {
    rewardState.windowDay = obsWindowDay;
    rewardState.windowEnd = obsWindowEnd;
    await persistRewardState();
    if (!alive()) return REWARD_POLL_MS;
  }

  // 只结算实际观测到的窗口，商城有效期不能替代运输截止时间。
  var actSnap = parseAirdropActivity(activityHub.getByUiType(AIRDROP_UI_TYPE));
  var target = resolveRewardWindow({
    now: now,
    today: today,
    obsDay: obsWindowDay,
    obsEnd: obsWindowEnd,
    stateDay: rewardState.windowDay,
    stateEnd: rewardState.windowEnd,
    actStart: actSnap ? actSnap.start : 0,
    actEnd: actSnap ? actSnap.end : 0,
  });
  if (!target) return REWARD_POLL_MS;
  if (rewardState.windowDay !== target.day || rewardState.windowEnd !== target.end) {
    rewardState.windowDay = target.day;
    rewardState.windowEnd = target.end;
    await persistRewardState();
    if (!alive()) return REWARD_POLL_MS;
    log.info(
      'airdrop reward window selected. day=%d;end=%d;source=%s',
      target.day,
      target.end,
      target.source,
    );
  }
  if (now < target.end + REWARD_AFTER_END_DELAY_MS / 1000) return REWARD_POLL_MS;

  var cycleDay = target.day;
  function valid() {
    if (!alive() || cycle !== rewardCycle || rewardState.windowEnd !== target.end) return false;
    var time = gameData.serverTime();
    var localWindow = airDropApi.airDropInfo();
    if (localWindow && localWindow.start <= time && time < localWindow.end) return false;
    var shop = activityHub.getByUiType(AIRDROP_UI_TYPE);
    return (
      time >= target.end &&
      shop &&
      Number(shop.id) === actSnap.aid &&
      Number(shop.begintime) <= time &&
      time < Number(shop.endtime)
    );
  }
  var needClaim = cfg.autoClaim && rewardState.claimDay !== cycleDay;
  var needExchange =
    cfg.autoExchange && cfg.exchangeOrder.length && rewardState.exchangeDay !== cycleDay;
  if (!valid() || (!needClaim && !needExchange)) return;
  if (!needClaim && !(item.amount(AIRDROP_CURRENCY_ITEM) > 0)) return;
  if (needClaim && claimRejectDay === cycleDay && Date.now() < claimRetryAt) return;
  // 20 前往空投点，21 运送补给；送达后返程不再占用。读失败不能当空队列。
  var probe = await march.list({ probe: true });
  if (!valid() || !probe.ok) return;
  for (var m of probe.list) {
    if (m.type !== 21) continue;
    // 重载时仅看到返程快照，可能已错过邮件。等它退出队列，不构造永远等不到的推送记录。
    if (m.state === 3 && !deliveries.has(String(m.id))) return;
    trackDelivery(m.id, m.state, m.marchArrive, m.returnStartTime);
  }
  if (probe.list.some((m) => (m.type === 20 || m.type === 21) && m.isOccupying)) return;
  if (!deliveriesReady(target.end)) return;
  if (needClaim && cfg.autoClaim) {
    var currencyBefore = item.amount(AIRDROP_CURRENCY_ITEM);
    var ret = await claimReward();
    if (!alive()) return REWARD_POLL_MS;
    if (!ret || ret.code === CODE_NOT_SENT) return REWARD_POLL_MS;
    if (ret.ok) {
      if (cycle !== rewardCycle) return;
      var d = payloadOf(ret);
      var summary = '-';
      var gain = 0;
      try {
        if (d && Array.isArray(d.items)) {
          d.items.forEach(function (x) {
            if (Number(x.itemId) === AIRDROP_CURRENCY_ITEM) {
              gain += Number(x.itemCount) || 0;
            }
          });
          summary =
            d.items
              .map(function (x) {
                return String(x.itemId) + '×' + String(x.itemCount);
              })
              .join(',') || '-';
        }
      } catch (e) {}
      log.info('airdrop reward claimed. day=%d;items=%s', cycleDay, summary);
      // 先记领取成功与应到账余额，超时或重启只等背包，不再次领取。
      rewardState.claimDay = cycleDay;
      rewardState.claimExpected = currencyBefore + gain;
      await persistRewardState();
    } else {
      if (claimRejectDay !== cycleDay) {
        claimRejectDay = cycleDay;
        claimRejects = 0;
      }
      claimRejects++;
      log.info(
        'airdrop reward claim rejected. day=%d;code=%s;try=%d',
        cycleDay,
        ret.code,
        claimRejects,
      );
      claimRetryAt = Date.now() + REWARD_POLL_MS;
      return;
    }
  }
  if (!valid() || (cfg.autoClaim && rewardState.claimDay !== cycleDay)) return;
  if (rewardState.claimDay === cycleDay && rewardState.claimExpected > 0) {
    var expect = rewardState.claimExpected;
    if (!(await waitItemAmount(AIRDROP_CURRENCY_ITEM, (v) => v >= expect, 5000)) || !valid())
      return;
    rewardState.claimExpected = 0;
    await persistRewardState();
  }
  if (!needExchange || !cfg.autoExchange || !valid()) return;
  var balance = item.amount(AIRDROP_CURRENCY_ITEM);
  if (!(balance > 0)) return;
  await sleep(1000, ctxRef.signal);
  if (
    !valid() ||
    !cfg.autoExchange ||
    !deliveriesReady(target.end) ||
    (cfg.autoClaim && rewardState.claimDay !== cycleDay) ||
    item.amount(AIRDROP_CURRENCY_ITEM) !== balance
  )
    return;
  function canExchange() {
    return (
      valid() &&
      cfg.autoExchange &&
      (!cfg.autoClaim || rewardState.claimDay === cycleDay) &&
      deliveriesReady(target.end)
    );
  }
  if ((await exchangeSelected(canExchange)) && valid()) {
    rewardState.exchangeDay = cycleDay;
    await persistRewardState();
  }
}

/**
 * 挂载活动 hub（活动配置/10904 推送更新），用于拿 ActivityAirDrop 的 atarget 商城快照。
 * 仅 autoClaim/autoExchange 任一开启时懒建循环并挂载；都关时释放，避免多一份 841 周期与看门狗。
 */
function attachRewardHub() {
  if (!rewardCycle) {
    rewardCycle = createCycle({
      log: log,
      alive: function () {
        return alive() && (cfg.autoClaim || cfg.autoExchange);
      },
      run: rewardCycleRun,
      fallback: REWARD_POLL_MS,
      label: 'airdropReward',
    });
  }
  if (rewardHubDetach) return;
  rewardHubDetach = activityHub.attach({ label: 'airdropSupply', scanIntervalMs: 300000 });
  rewardHubUnwatch = activityHub.watch(
    function (a) {
      return !!a && a.showUiType === AIRDROP_UI_TYPE;
    },
    function () {
      if (alive() && rewardCycle) rewardCycle.kick();
    },
    { label: 'airdropSupply' },
  );
  if (alive() && rewardCycle) rewardCycle.kick();
}

/** 卸载活动 hub 订阅（pause / 两个开关都关）。 */
function detachRewardHub() {
  if (rewardHubUnwatch) {
    rewardHubUnwatch();
    rewardHubUnwatch = null;
  }
  if (rewardHubDetach) {
    rewardHubDetach();
    rewardHubDetach = null;
  }
  if (rewardCycle) {
    rewardCycle.dispose();
    rewardCycle = null;
  }
}

/** 按配置同步领奖/兑换 hub 订阅；已有 hub 时配置热更也立即唤醒一轮，避免干等下一个 60s 轮询。 */
function syncRewardHub() {
  if (!alive()) return;
  if (cfg.autoClaim || cfg.autoExchange) {
    var hadHub = !!rewardHubDetach;
    attachRewardHub();
    if (hadHub && rewardCycle) rewardCycle.kick();
  } else {
    detachRewardHub();
  }
}

/**
 * 接收点位（AirDropData 种子/901 复查/推送共用）。
 * @param {object} p 归一点位
 */
function putPoint(p) {
  if (!p) return;
  var old = pointMap.get(p.id);
  pointMap.set(p.id, {
    id: p.id,
    state: p.state,
    item: p.item || (old && old.item) || 0,
    point: p.point || (old && old.point) || 0,
  });
}

/**
 * 更新点位状态（出征成功=1；复查发现已消失=2）。
 * @param {string} id 点位 id
 * @param {number} state 新状态
 */
function markPoint(id, state) {
  var p = pointMap.get(id);
  if (!p) return;
  p.state = state;
}

/**
 * 点位 → 世界坐标（缓存到 pointMap 的 pos 上，避免每次重复解码）。
 * @param {object} p 归一点位
 * @returns {{x:number,y:number}|null}
 */
function posOf(p) {
  if (!p) return null;
  if (p.pos) return p.pos;
  var pos = airDropApi.decodePointId(p.point);
  if (pos) p.pos = pos;
  return pos;
}

/** 1024 的 infos 是全量快照；空数组清空，缺字段时不覆盖同一活动的推送。 */
function applySnapshot(data) {
  if (!data || data.start == null || data.end == null) return;
  var start = +data.start;
  var end = +data.end;
  if (!(end > start) && !(start === 0 && end === 0)) return;
  clearNextWake();
  infoQueryAt = Date.now();
  if (start === 0 && end === 0) {
    pointMap.clear();
    snapshotReady = false;
    infoWindow = { start, end };
    var now = gameData.serverTime();
    var next = Number(data.next);
    if (now > 0 && Number.isSafeInteger(next) && next > now && next < 1e10) {
      infoWindow.next = next;
      scheduleNextWake(now);
    }
    return;
  }
  if (start !== infoWindow.start || end !== infoWindow.end || Array.isArray(data.infos))
    pointMap.clear();
  infoWindow = { start, end };
  observeWindow(infoWindow);
  snapshotReady = true;
  if (!Array.isArray(data.infos)) return;
  for (var row of data.infos) {
    if (row && row.state != null) putPoint(airDropApi.normalizePoint(row));
  }
  log.info('airdrop snapshot. start=%d;end=%d;points=%d', start, end, pointMap.size);
}

function clearNextWake() {
  if (nextWake !== null) ctxRef.clearTimeout(nextWake);
  nextWake = null;
}

/** 按服务器秒唤醒；定时器提前触发时由巡检重新校时。 */
function scheduleNextWake(now) {
  if (nextWake !== null) return;
  var delay = Math.min((infoWindow.next - now) * 1000, 2147483647);
  nextWake = ctxRef.setTimeout(() => {
    nextWake = null;
    tick();
  }, delay);
}

/** 每次激活主动同步一次，之后复用游戏自身查询和推送。 */
async function activityWindow() {
  var now = Date.now();
  if (infoWindow.next) {
    var serverNow = gameData.serverTime();
    if (!(serverNow > 0)) return infoWindow;
    if (serverNow < infoWindow.next) {
      scheduleNextWake(serverNow);
      return infoWindow;
    }
    infoQueryAt = -Infinity;
    clearNextWake();
    delete infoWindow.next;
  }
  if (now - infoQueryAt < INFO_QUERY_GAP_MS) return infoWindow;
  infoQueryAt = now;
  var signal = ctxRef.signal;
  var previous = infoWindow;
  var ret = await ctxRef.net.send(CMD_GET_AIRDROP_INFO, {});
  if (signal.aborted) return null;
  // 同一应答可能先由 resp 观察器处理，避免再次覆盖后到的增量。
  if (infoWindow === previous && ret && ret.ok) applySnapshot(payloadOf(ret));
  if (!ret || !ret.ok) log.debug('airdrop info query failed. code=%s', ret && ret.code);
  return infoWindow;
}

/**
 * 「检查出征」闸：勾选时要求所选编队 1–9 的英雄全部归队（单兵/自动无预设英雄，只受名额闸约束）。
 * @param {number} preset 出征方式
 * @param {boolean} strict 是否勾选检查出征
 * @returns {boolean} 是否放行
 */
function presetReady(preset, strict) {
  if (!strict) return true;
  if (!(preset >= 1 && preset <= 9)) return true;
  var status = new Battle().plan().preset(preset).heroStatus();
  if (status && status.missing.length) {
    note('preset-heroes-out');
    return false;
  }
  return true;
}

/**
 * 复查：901 取该点所在视口 → 点位仍在 & 没有其他行军已指向它。
 * @param {object} pos 世界坐标
 * @returns {Promise<{ok:boolean, point:object|null, marched:boolean}>}
 */
async function recheck(pos) {
  var net = ctxRef && ctxRef.net;
  if (!net) return { ok: false, point: null, marched: false };
  var win = await fetchWindow(net, pos.x, pos.y, {
    k: airDropApi.serverId(),
    width: RECHECK_WIDTH,
    height: RECHECK_HEIGHT,
    marchInfo: true,
    viewLevel: 0,
  });
  if (!win.ok) return { ok: false, point: null, marched: false };
  var point = null;
  for (var i = 0; i < win.points.length; i++) {
    var it = win.points[i];
    if (Number(it.x) === pos.x && Number(it.y) === pos.y) {
      point = it;
      break;
    }
  }
  var marched = false;
  for (var j = 0; j < win.marches.length; j++) {
    var m = win.marches[j] || {};
    var t = m.target || {};
    if (
      Number(t.tx != null ? t.tx : t.x) === pos.x &&
      Number(t.ty != null ? t.ty : t.y) === pos.y
    ) {
      marched = true;
      break;
    }
  }
  return { ok: true, point: point, marched: marched };
}

function matchesMarch(mi, point) {
  var t = mi?.target;
  return (
    !!mi?.marchId &&
    +mi.marchType === 20 &&
    +t?.targetType === 19 &&
    +t.tx === +point.x &&
    +t.ty === +point.y &&
    +t.tk === +point.k &&
    String(t.itemId) === String(point.ad.uuid) &&
    (mi.uid == null || String(mi.uid) === gameData.myUidStr())
  );
}

async function sendTeam(point, s, valid) {
  var ctx = ctxRef;
  if (!valid() || ctx.net.isSending?.(902)) return null;
  var resolve;
  var result = new Promise((done) => {
    resolve = done;
  });
  var ack = { point, resolve };
  pendingAck = ack;
  var timer = ctx.setTimeout(() => resolve(null), MARCH_ACK_TIMEOUT_MS);
  try {
    var reason = airDropApi.dispatch(point, s.preset, valid);
    if (reason) {
      note(reason, point.x, point.y);
      return null;
    }
    handledIds.add(String(point.ad.uuid));
    var mi = await result;
    if (!mi && valid()) note('march-ack-timeout');
    return mi;
  } finally {
    ctx.clearTimeout(timer);
    if (pendingAck === ack) pendingAck = null;
  }
}

/**
 * 读某条行军的当前到达时刻（秒）；快照里没有回 0。
 * @param {string} marchIdStr 行军 id
 * @returns {Promise<number>}
 */
async function marchArriveSec(marchIdStr) {
  var ms = await march.list({ cache: true });
  for (var i = 0; i < ms.length; i++) {
    if (ms[i].id === marchIdStr) return ms[i].marchArrive > 0 ? +ms[i].marchArrive : 0;
  }
  return 0;
}

/**
 * 920 受理后重读到达时刻，直到比加速前更早（经 10019 并进快照）；最多等 ~6s。
 * @param {string} marchIdStr 行军 id
 * @param {number} prev 加速前到达时刻（秒）
 * @returns {Promise<number>} 新的到达时刻；行军消失回 0；窗口内无进展回 prev
 */
async function waitArriveDrop(marchIdStr, prev) {
  var end = Date.now() + 6000;
  while (Date.now() < end) {
    await sleep(600, ctxRef && ctxRef.signal);
    if (!alive()) return prev;
    var a = await marchArriveSec(marchIdStr);
    if (!(a > 0)) return a;
    if (a < prev) return a;
  }
  return prev;
}

/**
 * 循环加速到剩余 ≤ 目标秒（只用加速道具；道具耗尽/被拒/无进展即停）。
 * @param {string} marchIdStr 行军 id
 * @param {number} arriveSec 当前到达时刻（秒）
 * @param {number} target 目标剩余秒（<=0 不加速）
 */
async function accelerate(marchIdStr, arriveSec, target) {
  if (!(target > 0)) return;
  var normal = march.ITEM_SPEED_UP_NORMAL;
  var advanced = march.ITEM_SPEED_UP_ADVANCED;
  var arrive = arriveSec;
  for (var shot = 0; shot < MAX_ACCEL_SHOTS; shot++) {
    if (!alive()) break;
    if (!(arrive > 0)) break;
    var remain = arrive - gameData.serverTime();
    var which = nextAccelItem(
      remain,
      target,
      item.amount(normal) > 0,
      item.amount(advanced) > 0,
      cfg.accelMode,
    );
    if (!which) {
      log.debug(
        'airdrop accel stop. marchId=%s;remain=%ds;target=%ds',
        marchIdStr,
        Math.round(remain),
        target,
      );
      break;
    }
    var itemId = which === 'advanced' ? advanced : normal;
    var ret = await march.speedUp(marchIdStr, { itemId: itemId });
    if (!ret || !ret.ok) {
      log.info(
        'airdrop accel rejected. marchId=%s;itemId=%d;code=%s',
        marchIdStr,
        itemId,
        ret && ret.code,
      );
      break;
    }
    log.info(
      'airdrop accel. marchId=%s;itemId=%d;remain=%ds;target=%ds;shot=%d',
      marchIdStr,
      itemId,
      Math.round(remain),
      target,
      shot + 1,
    );
    arrive = await waitArriveDrop(marchIdStr, arrive);
  }
}

/**
 * 处理一个候选点位：名额闸 → 检查出征 → 解坐标 → 901 复查 → 原生出征 → 902 确认计次 → 加速。
 * @param {object} p 归一点位
 * @param {number} tier 档位
 * @returns {Promise<boolean>} 是否成功派出
 */
async function dispatch(p, tier) {
  var s = settings()[tier];
  if (!march.canMarch(1)) {
    note('no-free-slot');
    return false;
  }
  if (!presetReady(s.preset, s.strict)) return false;
  var pos = posOf(p);
  if (!pos) {
    note('point-pos-unavailable');
    return false;
  }
  var signal = ctxRef.signal;
  var config = cfg;
  var uid = gameData.myUidStr();
  var day = gameData.serverDayStartMs();
  var server = airDropApi.serverId();
  if (!server) {
    note('server-id-unavailable');
    return false;
  }
  function valid() {
    var current = pointMap.get(p.id);
    var now = gameData.serverTime();
    return (
      !signal.aborted &&
      alive() &&
      config === cfg &&
      uid === gameData.myUidStr() &&
      day === gameData.serverDayStartMs() &&
      server === airDropApi.serverId() &&
      infoWindow.start <= now &&
      now < infoWindow.end &&
      current?.state === 0 &&
      current.point === p.point &&
      current.item === p.item &&
      march.canMarch(1) &&
      presetReady(s.preset, s.strict)
    );
  }
  var check = await recheck(pos);
  if (!valid()) return false;
  if (!check.ok) {
    note('recheck-failed', pos.x, pos.y);
    return false;
  }
  if (!check.point) {
    // 服务器已无该点（被人运走/过窗）：记状态 2，本会话不再看
    handledIds.add(String(p.id));
    markPoint(p.id, 2);
    clearNote();
    log.info('airdrop point gone. id=%s;x=%d;y=%d', p.id, pos.x, pos.y);
    return false;
  }
  if (check.marched) {
    handledIds.add(String(p.id));
    clearNote();
    log.info('airdrop point has march en route, skip. id=%s;x=%d;y=%d', p.id, pos.x, pos.y);
    return false;
  }
  var point = check.point;
  if (
    +point.pointType !== 19 ||
    +point.k !== server ||
    +point.id !== p.point ||
    String(point.ad?.uuid) !== p.id ||
    +point.ad.item !== p.item
  ) {
    handledIds.add(p.id);
    note('recheck-target-mismatch', pos.x, pos.y);
    return false;
  }
  var mi = await sendTeam(point, s, valid);
  if (!mi) return false;
  var kind = tier === TIER_GOLD ? 'gold' : 'normal';
  var updated = await dailyCounts({ uid, day, id: p.id, kind });
  if (signal.aborted || !alive()) return false;
  handledIds.add(p.id);
  if (!updated) {
    note('daily-count-write-failed');
    return false;
  }
  lastCounts = updated;
  markPoint(p.id, 1);
  clearNote();
  log.info(
    'airdrop dispatched. kind=%s;id=%s;x=%d;y=%d;marchId64=%s;arrive=%s',
    kind,
    p.id,
    pos.x,
    pos.y,
    String(mi.marchId),
    mi.marchArrive != null ? mi.marchArrive : '-',
  );
  var arriveSec = +mi.marchArrive;
  if (shouldAccelerate(cfg, s.seconds, arriveSec)) {
    accelerate(String(mi.marchId), arriveSec, s.seconds).catch(function (err) {
      log.warn('airdrop accel threw. marchId=%s', mi.marchId, err);
    });
  }
  return true;
}

/**
 * 单轮巡检：活动窗 → 今日计数 → 选档 → 选最近点 → 派出。
 * @returns {Promise<void>}
 */
async function round() {
  var win = await activityWindow();
  if (!alive()) return;
  var now = gameData.serverTime();
  if (!win || !(now > 0) || !(win.start <= now && now < win.end)) {
    updateHold(false);
    note('outside-window');
    return;
  }
  observeWindow(win);
  var signal = ctxRef.signal;
  var counts = await dailyCounts();
  if (signal.aborted || !alive()) return;
  if (!counts) {
    note(
      !gameData.myUidStr()
        ? 'uid-unavailable'
        : !gameData.serverDayStartMs()
          ? 'server-day-unavailable'
          : !globalThis.navigator?.locks
            ? 'daily-lock-unavailable'
            : 'daily-counts-unavailable',
    );
    return;
  }
  if (lastCounts && lastCounts.day !== counts.day) handledIds.clear();
  lastCounts = counts;
  var points = Array.from(pointMap.values());
  var holdWanted = shouldHoldModules({
    autoWithdraw: cfg.autoWithdraw,
    windowActive: true,
    snapshotReady: snapshotReady,
    settings: settings(),
    counts: counts,
    points: points,
    handledIds: handledIds,
  });
  updateHold(holdWanted);
  if (holdWanted) {
    await withdrawTeams();
    if (signal.aborted || !alive()) return;
  }
  var tier = pickTier(settings(), [counts.normal, counts.gold]);
  if (tier < 0) {
    note('daily-limit-reached');
    return;
  }
  var list = candidates(points, handledIds, tier);
  if (!list.length) {
    note(tier === TIER_GOLD ? 'no-gold-point' : 'no-normal-point');
    return;
  }
  log.debug(
    'airdrop candidates. tier=%d;available=%d;normal=%d;gold=%d',
    tier,
    list.length,
    counts.normal,
    counts.gold,
  );
  var target = nearest(list, posOf, airDropApi.myPos());
  if (!target) {
    note('no-decodable-point');
    return;
  }
  await dispatch(target, tier);
}

/**
 * 巡检入口（5s 定时与事件唤醒共用）：busy 时直接返回，保证同一时刻只有一路在处理。
 * @returns {Promise<void>}
 */
async function tick() {
  if (!alive() || busy) return;
  // 基地/大厅等非大世界场景只跑领奖兑换循环（rewardCycle 自驱），不拉空投点也不派兵/暂停模块
  if (worldState.place() !== 'world') {
    if (moduleHold) updateHold(false);
    return;
  }
  busy = true;
  var signal = ctxRef.signal;
  try {
    await round();
  } catch (err) {
    log.warn('airdrop round threw', err);
  } finally {
    if (!signal.aborted) busy = false;
  }
}

/**
 * WorldAirDropUpdate 推送：只入账点位并唤醒一次巡检（真正点按仍走忙锁内的 tick，防两路并发）。
 * @param {object} e 推送载荷 {op, info:{id,state,item,point}}
 */
function onPointPush(e) {
  try {
    var info = e && e.info;
    var p = airDropApi.normalizePoint(info);
    if (!p) return;
    var old = pointMap.get(p.id);
    if (old && old.state === p.state && old.item === p.item && old.point === p.point) return;
    putPoint(p);
    snapshotReady = true;
    tick();
  } catch (err) {
    log.warn('airdrop push handler threw', err);
  }
}

/**
 * 面板只读行：今日各档已派 / 上限（0 或 99999 显示「不限」）。
 * @returns {Array<Array<string>>}
 */
function dailyRows() {
  var c = lastCounts || { normal: 0, gold: 0 };
  return [
    ['普通', limitText(cfg.normalCount, c.normal)],
    ['金色', limitText(cfg.goldCount, c.gold)],
  ];
}

/**
 * 次数文案：已派 / 上限。
 * @param {number} limit 上限
 * @param {number} done 已派
 * @returns {string}
 */
function limitText(limit, done) {
  var lim = Number(limit);
  if (!(lim > 0) || lim >= UNLIMITED) return done + ' / 不限';
  return done + ' / ' + lim;
}

/**
 * 面板 cfg → 运行时 cfg（reactor 每次推配置都经此归一）。
 * @param {object} c 面板配置
 * @returns {object}
 */
function toModuleCfg(c) {
  var src = c || {};
  var norm = function (v) {
    var n = Number(v);
    return n >= 0 ? n | 0 : -1;
  };
  var normSkin = function (v) {
    var n = Number(v);
    return Number.isInteger(n) && n >= 0 ? n : SKIN_UNSET;
  };
  return {
    normalActive: !!src.normalActive,
    normalPreset: norm(src.normalPreset),
    normalStrict: !!src.normalStrict,
    normalCount: src.normalCount == null ? UNLIMITED : +src.normalCount | 0,
    normalSeconds: src.normalSeconds == null ? 0 : +src.normalSeconds | 0,
    goldActive: !!src.goldActive,
    goldPreset: norm(src.goldPreset),
    goldStrict: !!src.goldStrict,
    goldCount: src.goldCount == null ? 1 : +src.goldCount | 0,
    goldSeconds: src.goldSeconds == null ? 10 : +src.goldSeconds | 0,
    autoWithdraw: !!src.autoWithdraw,
    accelMode: normalizeAccelMode(src.accelMode),
    useSkinSwap: !!src.useSkinSwap,
    defaultSkin: normSkin(src.defaultSkin),
    eventSkin: normSkin(src.eventSkin),
    autoClaim: !!src.autoClaim,
    autoExchange: !!src.autoExchange,
    exchangeOrder: activeExchangeOrder(
      Array.isArray(src.exchangeOrder) ? src.exchangeOrder : AIRDROP_EXCHANGE_IDS,
      Array.isArray(src.exchangeOff) ? src.exchangeOff : [],
    ),
  };
}

/**
 * 推配置：两档设置即时生效（运行中热更，不必重开）。
 * @param {object} c 归一后的 cfg
 */
function configure(c) {
  if (c) cfg = c;
  log.info(
    'airdrop cfg. normal=%s/%d/%d/%ds gold=%s/%d/%d/%ds withdraw=%s accel=%s skin=%s/%d/%d claim=%s exchange=%s/%s',
    cfg.normalActive,
    cfg.normalPreset,
    cfg.normalCount,
    cfg.normalSeconds,
    cfg.goldActive,
    cfg.goldPreset,
    cfg.goldCount,
    cfg.goldSeconds,
    cfg.autoWithdraw,
    cfg.accelMode,
    cfg.useSkinSwap,
    cfg.defaultSkin,
    cfg.eventSkin,
    cfg.autoClaim,
    cfg.autoExchange,
    (cfg.exchangeOrder || []).join(','),
  );
  syncSkin();
  syncRewardHub();
}

/**
 * 安装：只验关键符号并把会话台账复位；真正的符号缺失由 tick 内的软失败分支兜住。
 * @param {object} ctx reactor 上下文
 * @returns {boolean} 安装是否成功
 */
function install(ctx) {
  ctxRef = ctx;
  handledIds = new Set();
  pointMap = new Map();
  busy = false;
  pendingAck = null;
  infoWindow = { start: 0, end: 0 };
  infoQueryAt = -Infinity;
  lastCounts = null;
  lastReason = '';
  moduleHold = false;
  withdrawTried = new Set();
  snapshotReady = false;
  skinTarget = null;
  rewardState = {
    windowEnd: 0,
    windowDay: 0,
    claimDay: 0,
    claimExpected: 0,
    exchangeDay: 0,
    rowsDay: 0,
    localNums: {},
  };
  deliveries.clear();
  deliveryMails.clear();
  deliveryBalance = null;
  rewardLoaded = false;
  rewardLoading = null;
  obsWindowEnd = 0;
  obsWindowDay = 0;
  claimRejects = 0;
  claimRejectDay = 0;
  claimRetryAt = 0;
  exchangeRejects = {};
  exchangeRejectDay = 0;
  exchangeMissingLogged = false;
  rewardHubDetach = null;
  rewardHubUnwatch = null;
  if (rewardCycle) {
    rewardCycle.dispose();
    rewardCycle = null;
  }
  if (!holdGateInstalled) {
    holdGateInstalled = true;
    reactor.registerGate({
      id: 'airdropHold',
      ok: function (spec) {
        return !(moduleHold && WITHHOLD_MODULE_IDS.indexOf(spec.id) >= 0);
      },
    });
  }
  return true;
}

/**
 * 激活：订阅点位推送 + 5s 巡检，并先跑一轮（进图后不必等满 5s）。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  pointMap.clear();
  infoQueryAt = -Infinity;
  moduleHold = false;
  withdrawTried.clear();
  snapshotReady = false;
  var local = airDropApi.airDropInfo();
  infoWindow = { start: local ? local.start : 0, end: local ? local.end : 0 };
  if (local) {
    local.points.forEach(putPoint);
    snapshotReady = true;
    if (local.start > 0 && local.end > local.start) {
      observeWindow({ start: local.start, end: local.end });
    }
  }
  ctx.on.resp(CMD_GET_AIRDROP_INFO, function (ev) {
    if (ev.status === 0) applySnapshot(payloadOf(ev.data));
  });
  ctx.on.push(10019, function (ev) {
    var m = payloadOf(ev.data)?.marchInfo;
    if (Number(m?.marchType) !== 21 || String(m.uid) !== gameData.myUidStr()) return;
    trackDelivery(m.marchId, Number(m.state), Number(m.marchArrive), Number(m.returnStartTime));
  });
  ctx.on.push(10401, function (ev) {
    var tool = payloadOf(ev.data);
    if (Number(tool?.itemId) === AIRDROP_CURRENCY_ITEM) {
      deliveryBalance = { amount: Number(tool.amount), at: gameData.serverTime() };
    }
  });
  ctx.on.push(10264, function (ev) {
    var mail = payloadOf(ev.data);
    if (Number(mail?.xmlId) !== 9013 || String(mail.toUser) !== gameData.myUidStr() || !mail.mailId)
      return;
    if (
      mail.itemStr?.some((x) => Number(x.itemId) === AIRDROP_CURRENCY_ITEM && Number(x.amount) > 0)
    ) {
      deliveryMails.set(String(mail.mailId), Number(mail.sendTime));
    }
  });
  ctx.on.push(CMD_PUSH_AIRDROP_DROP_CHANGE, function (ev) {
    onPointPush(payloadOf(ev.data));
  });
  var name = airDropApi.eventName();
  if (name) ctx.on.event(name, onPointPush);
  ctx.on.resp(902, function (ev) {
    if (!pendingAck || ev.status !== 0 || ctx.signal.aborted) return;
    var mi = payloadOf(ev.data)?.marchInfo;
    if (matchesMarch(mi, pendingAck.point)) pendingAck.resolve(mi);
  });
  ctx.setInterval(function () {
    tick();
  }, POLL_MS);
  syncRewardHub();
  tick();
}

/**
 * 暂停：清在等应答的点击（避免挂到下次激活），台账保留到下次激活（同一会话继续）。
 */
function pause() {
  clearNextWake();
  if (pendingAck) pendingAck.resolve(null);
  pendingAck = null;
  busy = false;
  if (moduleHold) {
    moduleHold = false;
    log.info('airdrop modules released. reason=pause');
    try {
      reactor.refresh();
    } catch (err) {
      log.warn('airdrop refresh gates threw', err);
    }
  }
  detachRewardHub();
  restoreSkinOnPause();
}

/**
 * 向 reactor 注册：基地/大世界都激活以支持活动结束后的领奖与兑换；只有 world 场景 tick 才处理空投点/派兵。
 * 派行军，故战斗演出模式下暂停。
 */
reactor.register({
  id: 'airdropSupply',
  label: '空投补给',
  storageKey: 'pocketcc.feat.airdropSupply',
  symbols: ['dataCenter?', 'gameTools?', 'eventIds?'],
  places: ['base', 'world'],
  kinds: ['homeland'],
  offInCombat: true,
  defaults: {
    enabled: false,
    normalActive: false,
    normalPreset: -1,
    normalStrict: false,
    normalCount: UNLIMITED,
    normalSeconds: 0,
    goldActive: false,
    goldPreset: -1,
    goldStrict: false,
    goldCount: 1,
    goldSeconds: 10,
    autoWithdraw: false,
    accelMode: 0,
    useSkinSwap: false,
    defaultSkin: SKIN_UNSET,
    eventSkin: SKIN_UNSET,
    autoClaim: false,
    autoExchange: false,
    exchangeOrder: AIRDROP_EXCHANGE_IDS.slice(),
    exchangeOff: [],
  },
  fields: [
    {
      key: '_dailyInfo',
      type: 'infogrid',
      label: '今日已拉',
      columns: [
        { label: '档位', title: '金色=item>50；普通=0<item<=50' },
        { label: '次数', align: 'right', title: '按账号+游戏日归档；0 或 99999 记作不限' },
      ],
      rows: dailyRows,
      emptyText: function () {
        return '—';
      },
    },
    {
      key: 'autoWithdraw',
      type: 'checkbox',
      label: '自动撤队',
      section: '自动撤队',
    },
    {
      key: '_autoWithdrawNote',
      type: 'note',
      section: '自动撤队',
      text: '勾选后：空投活动内有可拉空投时，暂停自动下田、自动打野、联盟集结，并撤回非6级采集、打野、集结队伍；次数打满、地图无可拉空投或活动结束自动恢复。',
    },
    {
      key: 'accelMode',
      type: 'select',
      options: accelOptions,
      label: '加速策略',
      section: '加速设置',
    },
    {
      key: '_accelModeNote',
      type: 'note',
      section: '加速设置',
      text: '普通和金色空投共用策略，各自设置目标秒数。优先大加速时，小加速一次就能达标则用小；优先小加速时，小加速用完才用大。',
    },
    {
      key: 'useSkinSwap',
      type: 'checkbox',
      label: '使用换城皮',
      section: '城皮切换',
    },
    {
      key: 'defaultSkin',
      type: 'select',
      label: '默认城皮',
      section: '城皮切换',
      options: skinOptions,
    },
    {
      key: 'eventSkin',
      type: 'select',
      label: '活动城皮',
      section: '城皮切换',
      options: skinOptions,
    },
    {
      key: '_airdropSkinNote',
      type: 'note',
      section: '城皮切换',
      text: '勾选且两张城皮都已选择并不同才生效：空投活动有可拉空投时换到活动城皮，次数打满或地图已无可拉空投时换回默认城皮。',
    },
    {
      key: 'goldActive',
      type: 'checkbox',
      label: '启用金色空投',
      section: '金色空投',
    },
    {
      key: 'goldPreset',
      type: 'select',
      label: '出征方式',
      section: '金色空投',
      options: presetOptions,
    },
    { key: 'goldStrict', type: 'checkbox', label: '检查出征', section: '金色空投' },
    {
      key: 'goldCount',
      type: 'number',
      label: '每日次数',
      min: 0,
      step: 1,
      section: '金色空投',
      placeholder: '1；0 或 99999=不限',
    },
    {
      key: 'goldSeconds',
      type: 'number',
      label: '加速至剩余(秒)',
      min: 0,
      step: 1,
      section: '金色空投',
      placeholder: '10；0=不加速（只耗加速道具，不用钻石）',
    },
    {
      key: 'normalActive',
      type: 'checkbox',
      label: '启用普通空投',
      section: '普通空投',
    },
    {
      key: 'normalPreset',
      type: 'select',
      label: '出征方式',
      section: '普通空投',
      options: presetOptions,
    },
    { key: 'normalStrict', type: 'checkbox', label: '检查出征', section: '普通空投' },
    {
      key: 'normalCount',
      type: 'number',
      label: '每日次数',
      min: 0,
      step: 1,
      section: '普通空投',
      placeholder: '0=不限',
    },
    {
      key: 'normalSeconds',
      type: 'number',
      label: '加速至剩余(秒)',
      min: 0,
      step: 1,
      section: '普通空投',
      placeholder: '0=不加速（只耗加速道具，不用钻石）',
    },
    {
      key: 'autoClaim',
      type: 'checkbox',
      label: '自动领奖',
      section: '领奖与兑换',
      secCollapsible: true,
      secCollapsed: true,
    },
    {
      key: 'autoExchange',
      type: 'checkbox',
      label: '自动兑换',
      section: '领奖与兑换',
    },
    {
      key: 'exchangeOrder',
      type: 'dynlist',
      sortable: true,
      label: '兑换优先级',
      section: '领奖与兑换',
      checkable: true,
      offKey: 'exchangeOff',
      all: function () {
        return AIRDROP_EXCHANGE_IDS.slice();
      },
      resolve: exchangeResolve,
      hint: '只兑换勾选的商品，拖拽或聚焦行按 ↑/↓ 调整优先级。结算时余额不足则跳过该商品。',
    },
    {
      key: '_airdropRewardNote',
      type: 'note',
      section: '领奖与兑换',
      text: '空投结束并完成运输后统一结算。开启自动领奖时先领取聊天奖励并等待到账，再按优先级兑换；关闭自动领奖时仅使用现有余额。',
    },
  ],
  toModuleCfg: toModuleCfg,
  configure: configure,
  install: install,
  run: run,
  pause: pause,
});

/**
 * 出征方式下拉项：单兵(-1)/自动(0)/编队1–9（荣誉助手 preset 取值同口径）。
 * @returns {Array<{value:number,label:string}>}
 */
function presetOptions() {
  var out = [
    { value: -1, label: '单兵' },
    { value: 0, label: '自动' },
  ];
  for (var i = 1; i <= 9; i++) out.push({ value: i, label: '编队' + i });
  return out;
}
