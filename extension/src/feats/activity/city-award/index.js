/**
 * 城市庆典宝箱-自动领取（reactor 说明书形态，双协议家族）
 *
 * 玩法即「世界地图上目标玩家的城市挂出庆典气泡，其他指挥官可点领一份奖励」。
 * 官方 subpack/ActivityWorldCityAwardNode 是同一套数据驱动组件，被两个协议家族复用：
 *   ① 9657 CITY_GET_REWARD req {activityId, targetUidStr}——
 *      胜利庆典 DragonKingDuel（extra.state===3 结算后才出按钮）/ 军事演习 JMFirstPart /
 *      势力检阅 ActReviewTroops，已领列表 extra.reward_received_list；
 *   ② 9605 MECHA_CHIP_OVER_CLOCK_GET_HAPPY_REWARD req {activityId, uid}——
 *      芯片祝福 CHIP_BLESSING（报文实证 dashcam-rec-20261228T000000），已领列表
 *      extra.happy_reward_received_list。
 * 组件判据（源码锚点）：城市 pid ∈ extra.can_receive_uid_list 且 ∉ 家族已领列表，
 * 且（paramData.allAwardCount>0 时）已领数未达上限；已知活动挂载参数都只传 prefabPath，
 * 故当前上限恒为 0（无上限）。点击后直接按家族发对应协议，无前置查询。
 *
 * 感知：全部走 core/activity-hub（841 快照 + 10912 extra 合并）；本文件不再订阅 10904/10912、
 * 不再发 841/3103——活动快照由 hub 统一维护，watch 按 extra 形态签名自动命中同构活动
 * （含未来新活动，不维护 showUiType 名单），任一变化即 cycle.kick。
 * 领取：全部走 core/claim-runner（协议分派/在途闸门/业务拒绝退避/无进展指数退避）；
 * 本文件只提供 9657/9605 的载荷形态与 beat 语义。
 *
 * 确认闭环（实证 dashcam-rec-20261127T235644 / dashcam-rec-20261228T000000）：领取受理后约 2.4 秒
 * 推 10912，家族已领列表追加该 uid。故「确认」以权威快照为准：
 *   a) 每拍先对账在飞确认：快照 recv 已含 → runner.confirm 清退避；
 *   b) 受理 8 秒仍未推进 → 主动 hub.refresh(aid) 一次（3103 单查，hub 自带节流/单飞）；
 *   c) 30 秒仍未推进 → runner.noProgress 指数退避，防每拍重发刷屏。
 * 不把领取协议的 ok 回执当成已领——与超值活动同一纪律。
 *
 * 触发：hub.watch 推送唤醒 + 启动首扫 + hub 周期 841（5 分钟兜底）。cycle 只负责
 * 「单飞 + 触发合并 + 下一拍间隔」，pause 后 alive()=false 自然停摆，resume 重新 attach。
 */
import { createLog } from '../../../core/log.js';
import { gameData } from '../../../core/game-api.js';
import { reactor } from '../../../core/reactor.js';
import { createCycle } from '../../../core/cycle.js';
import { activityHub } from '../../../core/activity-hub.js';
import { createClaimRunner } from '../../../core/claim-runner.js';
import { createDailyLedger } from '../../../core/daily-stats.js';

import {
  CITY_AWARD_UI_TYPES,
  CMD_CITY_GET_REWARD,
  CMD_CHIP_HAPPY_REWARD,
  SHOW_UI_TYPE_JM_FIRST_PART,
  SHOW_UI_TYPE_KING_DUEL,
  SHOW_UI_TYPE_REVIEW_TROOPS,
  SHOW_UI_TYPE_CHIP_BLESSING,
} from './constants.js';
import {
  awardFamily,
  collectTargets,
  countPending,
  isAwardFamilyActivity,
  isReceived,
} from './rules.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=CITY-AWARD） */
const log = createLog('CITY-AWARD');

/**
 * 内置调优（面板只出启用开关，不暴露这些间隔）
 * @type {object}
 */
const cfg = {
  /** 两次 9657 的最小间隔：实录手动点 3 个城市间隔约 2.4s，留余量防限流 */
  claimGapMs: 2000,
  /** 有待领/待确认时的短拍（等 10912 回执） */
  busyTickMs: 1000,
  /** 无事可做时的长拍（hub 的 841/推送仍会主动 kick） */
  restTickMs: 5 * 60 * 1000,
  /** 受理后多久仍未见权威推进 → 主动 3103 补一次 */
  confirmRefreshMs: 8 * 1000,
  /** 受理后多久仍未见权威推进 → 记一次无进展指数退避 */
  confirmTimeoutMs: 30 * 1000,
  /** hub 周期 841 兜底档位（防推送丢失/页面刷新后状态陈旧） */
  scanIntervalMs: 5 * 60 * 1000,
};

/** @type {object|null} reactor 注入的上下文；alive() 反映运行态 */
let ctxRef = null;
/** @type {function():void|null} hub attach 的 detach */
let detachHub = null;
/** @type {function():void|null} hub watch 的退订 */
let unwatchHub = null;
/** @type {import('../../../core/daily-stats.js').DailyLedger} 当日领取日账（9657 权威确认后计一次，跨页持久、跳日归零） */
const claimLedger = createDailyLedger('pocketcc.daily.cityAward');
/** @type {number} 最近一拍算出的待领数（面板状态行） */
let pendingCount = 0;
/** @type {Set<string>} 已打过「已知名单外同构活动」观测日志的 showUiType（每次激活重置） */
const seenUiTypes = new Set();
/**
 * 在飞确认表：key=`aid:uid` → {aid,uid,cmd,at,refreshed}。
 * 受理 ok 只代表发出，权威结果看 10912 的家族已领列表。
 * @type {Map<string,{aid:number|string,uid:string,cmd:number,at:number,refreshed:boolean}>}
 */
const awaiting = new Map();

/** @returns {boolean} 当前 reactor 功能是否存活 */
function aliveFn() {
  return ctxRef ? ctxRef.alive() : false;
}

/**
 * 按活动形态签名选领取协议号：chip 家族 9605，其余 9657。
 * @param {object} activity 活动对象
 * @returns {number}
 */
function cmdFor(activity) {
  return awardFamily(activity) === 'chip' ? CMD_CHIP_HAPPY_REWARD : CMD_CITY_GET_REWARD;
}

/** @type {object} 领取执行器（本 feat 独立退避域；日志并入 CITY-AWARD） */
const runner = createClaimRunner({ log: log, actionGapMs: cfg.claimGapMs });
runner.register(CMD_CITY_GET_REWARD, {
  label: 'city',
  protocol: 'sendPBV2',
  body: function (item) {
    return { activityId: item.aid, targetUidStr: item.targetId };
  },
  // 退避键：活动 + 城市 uid；同城被多活动共享时各自独立（服务端按活动分别记账）
  key: function (item) {
    return String(item.aid) + ':' + String(item.targetId);
  },
});
runner.register(CMD_CHIP_HAPPY_REWARD, {
  label: 'chip',
  protocol: 'sendPBV2',
  // 报文实证 9605 req 字段名是 uid（字符串），与 9657 的 targetUidStr 不同，不得混写
  body: function (item) {
    return { activityId: item.aid, uid: item.targetId };
  },
  key: function (item) {
    return String(item.aid) + ':' + String(item.targetId);
  },
});

/**
 * 单轮调和主体：先对账在飞确认，再领取当前可领城市；返回下一拍间隔。
 * @returns {Promise<number>}
 */
async function cycleRun() {
  if (!aliveFn()) return 0;
  const signal = ctxRef.signal;
  let busy = false;
  let retry = false;

  // ① 对账：受理后的权威推进（10912 合并进 hub 快照，按家族已领列表判定）
  for (const entry of Array.from(awaiting.values())) {
    if (!aliveFn()) return 0;
    const activity = activityHub.get(entry.aid);
    if (isReceived(activity, entry.uid)) {
      runner.confirm({ cmd: entry.cmd, aid: entry.aid, targetId: entry.uid });
      awaiting.delete(String(entry.aid) + ':' + entry.uid);
      claimLedger.bump('claim');
      log.info('cmd %d confirmed. activityId=%s;targetUid=%s', entry.cmd, entry.aid, entry.uid);
      continue;
    }
    const age = Date.now() - entry.at;
    if (age >= cfg.confirmRefreshMs && !entry.refreshed) {
      entry.refreshed = true;
      await activityHub.refresh(entry.aid);
      if (!aliveFn()) return 0;
      continue; // 下一拍再对账（3103 受 hub 3s 节流，不在此拍判定无进展）
    }
    if (age >= cfg.confirmTimeoutMs) {
      runner.noProgress({ cmd: entry.cmd, aid: entry.aid, targetId: entry.uid });
      awaiting.delete(String(entry.aid) + ':' + entry.uid);
      log.warn(
        'cmd %d accepted but not confirmed in %dms; backoff. activityId=%s;targetUid=%s',
        entry.cmd,
        age,
        entry.aid,
        entry.uid,
      );
      retry = true;
      continue;
    }
    busy = true;
  }

  // ② 领取：以 hub 当前快照为准逐个城市按家族发协议
  const activities = activityHub.list().filter(isAwardFamilyActivity);
  noteUnknownTypes(activities);
  pendingCount = countPending(activities);
  for (let ai = 0; ai < activities.length; ai++) {
    if (!aliveFn()) return 0;
    const activity = activities[ai];
    const cmd = cmdFor(activity);
    const targets = collectTargets(activity);
    for (let ti = 0; ti < targets.length; ti++) {
      if (!aliveFn()) return 0;
      const uid = targets[ti];
      const item = { cmd: cmd, aid: activity.id, targetId: uid, signal: signal };
      const ret = await runner.claim(item);
      if (!aliveFn()) return 0;
      if (ret.status === 'ok') {
        awaiting.set(String(activity.id) + ':' + uid, {
          aid: activity.id,
          uid: uid,
          cmd: cmd,
          at: Date.now(),
          refreshed: false,
        });
        busy = true;
        log.info('cmd %d accepted. activityId=%s;targetUid=%s', cmd, activity.id, uid);
        continue;
      }
      if (ret.status === 'rejected') {
        runner.suppress(item);
        retry = true;
        log.info(
          'cmd %d rejected; backoff. activityId=%s;targetUid=%s;code=%s',
          cmd,
          activity.id,
          uid,
          ret.code,
        );
        continue;
      }
      if (ret.status === 'suppressed') continue; // 该项退避中，跳过
      if (ret.status === 'transient') {
        log.warn(
          'cmd %d transient (not sent/in-flight). activityId=%s;targetUid=%s',
          cmd,
          activity.id,
          uid,
        );
        return cfg.busyTickMs;
      }
      return 0; // aborted/unregistered：本轮终止，交给 alive 检查
    }
  }

  if (retry) return cfg.busyTickMs;
  return busy ? cfg.busyTickMs : cfg.restTickMs;
}

/** @type {{kick: function(), pending: boolean}} 调和循环驱动器（fallback 取长拍，防异常停摆） */
const cycle = createCycle({
  log: log,
  alive: aliveFn,
  run: cycleRun,
  fallback: cfg.restTickMs,
});

/**
 * 首次遇到已知名单外的同构活动留一条观测日志（识别按形态自动接管，但接入新活动要可回溯）。
 * @param {object[]} activities 本拍快照里命中的活动
 */
function noteUnknownTypes(activities) {
  for (let i = 0; i < activities.length; i++) {
    const activity = activities[i];
    if (CITY_AWARD_UI_TYPES.indexOf(activity.showUiType) >= 0) continue;
    const ui = String(activity.showUiType || '-');
    if (seenUiTypes.has(ui)) continue;
    seenUiTypes.add(ui);
    log.info(
      'unknown city-award activity auto-detected. showUiType=%s;activityId=%s',
      ui,
      activity.id,
    );
  }
}

/**
 * hub 订阅回调：活动 extra 变化（新城市可领/已领列表推进）只负责唤醒。
 */
function onActivityChange() {
  if (!aliveFn()) return;
  cycle.kick();
}

/**
 * 安装：只验证 net 底座可用；活动快照与领取协议均由 core 承担。
 * @param {object} ctx reactor 上下文
 * @returns {boolean}
 */
function install(ctx) {
  ctxRef = ctx;
  const net = ctx.net;
  if (!net || !net.install()) {
    log.warn('install failed: pocketcc.net unavailable.');
    return false;
  }
  claimLedger.ensureLoaded();
  log.info('installed.');
  return true;
}

/**
 * 激活：复位会话状态，attach hub（引用计数）+ watch 三活动，立即点火。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  pendingCount = 0;
  seenUiTypes.clear();
  awaiting.clear();
  runner.prune(function () {
    return false; // 每次激活清空会话退避（重新开启不应被旧拉黑压制）
  });
  if (detachHub) detachHub();
  if (unwatchHub) unwatchHub();
  detachHub = activityHub.attach({ label: 'city-award', scanIntervalMs: cfg.scanIntervalMs });
  unwatchHub = activityHub.watch(isAwardFamilyActivity, onActivityChange, { label: 'city-award' });
  log.info('started; auto-detect by extra signature. known: %s.', CITY_AWARD_UI_TYPES.join('|'));
  cycle.kick();
}

/**
 * 暂停：释放 hub 引用与订阅，清在飞确认表；cycle 在 alive 检查处自然停摆。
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
  awaiting.clear();
  log.info('paused.');
}

/**
 * 面板可用性：两家族任一在期即放行（9657 三活动 + 9605 芯片祝福）；
 * 控制器缺失（null）按放行处理，不误灰。
 * @returns {boolean|{ok:false,reason:string}}
 */
function available() {
  const types = [
    SHOW_UI_TYPE_KING_DUEL,
    SHOW_UI_TYPE_JM_FIRST_PART,
    SHOW_UI_TYPE_REVIEW_TROOPS,
    SHOW_UI_TYPE_CHIP_BLESSING,
  ];
  for (let i = 0; i < types.length; i++) {
    if (gameData.activityIsOpen('showUiType', types[i]) === true) return true;
  }
  return { ok: false, reason: '城市庆典宝箱活动未开启' };
}

reactor.register({
  id: 'cityAward',
  label: '城市庆典宝箱',
  storageKey: 'pocketcc.feat.cityAward',
  symbols: ['activityController'],
  places: ['base', 'world'],
  // KVK 开放：领取走 9657 家族协议按目标 uid 发包，不依赖本服世界图；活动在期由 available 兜底
  kinds: ['homeland', 'kvk'],
  available: available,
  offInCombat: true,
  defaults: { enabled: false },
  fields: [
    {
      key: '_cityAwardInfo',
      type: 'text',
      label: '状态',
      get: function () {
        var daily = claimLedger.loaded() ? claimLedger.get('claim') : 0;
        var today = daily > 0 ? '今日已领 ' + daily + ' 个城市' : '';
        if (awaiting.size) {
          return today
            ? '待确认 ' + awaiting.size + ' 个城市 · ' + today
            : '待确认 ' + awaiting.size + ' 个城市';
        }
        if (pendingCount > 0) {
          return today
            ? '待领 ' + pendingCount + ' 个城市 · ' + today
            : '待领 ' + pendingCount + ' 个城市';
        }
        if (today) return today;
        if (!claimLedger.loaded()) return '—';
        return '暂无待领';
      },
    },
  ],
  toModuleCfg: function (c) {
    return { enabled: !!(c && c.enabled) };
  },
  install: install,
  run: run,
  pause: pause,
});
