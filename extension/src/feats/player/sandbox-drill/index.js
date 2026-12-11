/**
 * 沙盘演习每日最多五次（默认关闭，homeland），静默完成、不打开任何游戏界面。
 *
 * 链路：
 *   1661 ARENA_PVE_MAIN_REQUEST（V1 NET.send，{}）→ JSON 串，time 为服务器权威剩余次数。
 *   挑战 1660（旧）/ 3223（新）由扩展自行组装正文静默发出，报文逐键对齐真实录制
 *   （dashcam 20261130T153313 seq=18280）：{armyListNew,heroList,type,challenge:0,formation:0,formationV2[,extraArmy]}。
 *   军队/英雄/军阵取用户配置的战斗预设，经游戏重算器实时校准（core/battle.js，与快捷攻击同源）；
 *   旧/新协议按 FunctionOn(pve_arena_function_new_server) 选择，与游戏原生分支一致。
 *   全程不读 CurBattleData、不打开任何面板；结算与奖励由服务器在本应答内完成。
 *
 * 完成以服务器剩余次数为准：接受（应答 s=0）计一次；业务拒绝不计数；
 *   请求已发但应答未知时只重查 1661 核对余额，余额未下降绝不重发。
 * 每次激活最多主动发起 5 次；服务器 time=0 或已确认消耗五次才落 UID 日戳。
 */
import { CODE_NOT_SENT, parseData, rejectText } from '../../../core/util.js';
import { createLog } from '../../../core/log.js';
import { gameData } from '../../../core/game-api.js';
import { reactor } from '../../../core/reactor.js';
import { createCycle } from '../../../core/cycle.js';
import { dailyText } from '../../../core/daily-stats.js';
import { storage } from '../../../core/storage.js';
import { bus, EVT } from '../../../core/bus.js';
import { sandboxArena } from './api.js';
import {
  CMD_SANDBOX_INFO,
  CMD_SANDBOX_FIGHT,
  CMD_SANDBOX_FIGHT_NEW,
  DAILY_CHALLENGE_LIMIT,
} from './constants.js';

/** @type {ReturnType<createLog>} 模块日志器 */
const log = createLog('SANDBOX-DRILL');
/** @type {number} 挑战接受后的确认间隔（毫秒）：下一拍重查 1661 看余额 */
const POLL_MS = 5000;
/** @type {number} 查询失败/业务拒绝后的巡检间隔（毫秒） */
const IDLE_TICK_MS = 1000 * 60 * 15;
/** @type {number} 瞬态未发出的短重试（毫秒） */
const TRANSIENT_RETRY_MS = 1000 * 20;
/** @type {string} UID 隔离运行数据中的每日已解决日戳键 */
const STAMP_KEY = 'sandboxDrill.resolved';
/** @type {number} 本地哨兵：1661 应答缺少 time */
const MALFORMED_RESPONSE = -2;

/** @type {object|null} pocketcc.net */
var net = null;
/** @type {object|null} reactor 上下文 */
var ctxRef = null;
/** @type {number} 今日已解决对应的下一服务器日界 */
var resolvedResetTs = 0;
/** @type {number} 当前内存态所属的下一服务器日界；跨日重置 attempts */
var activeResetTs = 0;
/** @type {number} 今日已由应答或服务器余额确认消耗的次数（拒绝/未发包不计） */
var attempts = 0;
/** @type {Promise<void>|null} 首拍日戳回读 */
var stampLoad = null;
/** @type {{presetIndex:number, enemyType:number}} 面板配置 */
var cfg = { presetIndex: 1, enemyType: 101 };

/** @returns {boolean} 当前激活是否存活 */
function aliveFn() {
  return ctxRef ? ctxRef.alive() : false;
}

/**
 * @param {AbortSignal|null} signal 本轮取消信号
 * @returns {boolean}
 */
function roundAlive(signal) {
  return aliveFn() && !(signal && signal.aborted);
}

/**
 * 睡到下一日界；时钟不可用退巡检。
 * @param {number} resetTs 下一服务器日界
 * @returns {number}
 */
function sleepToReset(resetTs) {
  var now = gameData.serverTime();
  return resetTs && now ? Math.max((resetTs - now) * 1000, 1000) : IDLE_TICK_MS;
}

/**
 * 按服务器日界切换内存态；pause/resume 同日保留计数，跨日才清。
 * @param {number} now 当前服务器秒
 * @returns {number} 下一服务器日界；不可用为 0
 */
function syncDay(now) {
  var resetTs = gameData.nextDailyResetTs(now);
  if (resetTs && resetTs !== activeResetTs) {
    if (activeResetTs) resolvedResetTs = 0;
    activeResetTs = resetTs;
    attempts = 0;
  }
  return resetTs;
}

/** @returns {Promise<void>} 回读当日日戳 */
function loadStamp() {
  return storage.data
    .get(STAMP_KEY)
    .then(function (v) {
      var ts = Number(v && v.resetTs) || 0;
      var now = gameData.serverTime();
      if (ts > 0 && now > 0 && now < ts) {
        resolvedResetTs = ts;
        bus.emit(EVT.UI_REFRESH);
        log.debug('restored sandbox-drill day-stamp, resetTs=%d.', ts);
      }
    })
    .catch(function (err) {
      log.warn('cmd 1661 day-stamp load failed: %s', err && err.message);
    });
}

/**
 * @param {number} resetTs 下一日界
 */
function saveStamp(resetTs) {
  resolvedResetTs = resetTs;
  storage.data.set(STAMP_KEY, { resetTs: resetTs, claimed: true }).catch(function (err) {
    log.warn('cmd 1661 day-stamp persist failed: %s', err && err.message);
  });
  bus.emit(EVT.UI_REFRESH);
}

/**
 * 查询服务器剩余次数。
 * @returns {Promise<{ok:boolean,time:number,code:number,reason?:string}>}
 */
async function fetchInfo() {
  if (!net) return { ok: false, time: -1, code: CODE_NOT_SENT };
  var ret = await net.sendGuarded(
    CMD_SANDBOX_INFO,
    {},
    {
      protocol: 'send',
      onError: function (err) {
        log.warn('cmd 1661 send threw: %s', err && err.message);
      },
    },
  );
  if (!ret || !ret.ok) {
    return {
      ok: false,
      time: -1,
      code: ret ? ret.code : CODE_NOT_SENT,
      reason: ret && ret.reason,
    };
  }
  var info = parseData(ret.data);
  var n = info && Number(info.time);
  if (!info || !Number.isFinite(n) || n < 0) {
    log.warn('cmd 1661 ack missing valid time.');
    return { ok: false, time: -1, code: MALFORMED_RESPONSE };
  }
  return { ok: true, time: Math.floor(n), code: 0 };
}

/**
 * cycle 单轮：闸门 → 1661 → 静默组装并发送挑战 → 下一拍核对余额。
 * @returns {Promise<number>}
 */
async function cycleRun() {
  var signal = ctxRef ? ctxRef.signal : null;
  if (stampLoad) await stampLoad;
  if (!roundAlive(signal)) return 0;
  var now = gameData.serverTime();
  if (!now) {
    log.debug('cmd 1661 idle: server clock unavailable.');
    return IDLE_TICK_MS;
  }
  var roundResetTs = syncDay(now);
  if (!roundResetTs) {
    log.debug('cmd 1661 idle: next daily reset unavailable.');
    return IDLE_TICK_MS;
  }
  if (resolvedResetTs > now) {
    log.debug('cmd 1661 skipped: today resolved until resetTs=%d.', resolvedResetTs);
    return sleepToReset(resolvedResetTs);
  }
  if (net && (net.isSending(CMD_SANDBOX_FIGHT) || net.isSending(CMD_SANDBOX_FIGHT_NEW))) {
    log.info('sandbox waiting: challenge request still in flight, no duplicate send.');
    return POLL_MS;
  }
  if (attempts >= DAILY_CHALLENGE_LIMIT) {
    var doneReset = gameData.nextDailyResetTs(now);
    if (doneReset) saveStamp(doneReset);
    log.info(
      'sandbox daily challenge limit reached: attempts=%d/%d.',
      attempts,
      DAILY_CHALLENGE_LIMIT,
    );
    return sleepToReset(doneReset);
  }
  var cur = await fetchInfo();
  if (!roundAlive(signal)) return 0;
  if (gameData.nextDailyResetTs() !== roundResetTs) {
    syncDay();
    log.debug('cmd 1661 response crossed midnight; discard stale daily state.');
    return 1000;
  }
  if (!cur.ok) {
    if (cur.code === CODE_NOT_SENT) {
      log.warn('cmd 1661 transient (not sent/in-flight), retry soon.');
      return TRANSIENT_RETRY_MS;
    }
    if (cur.code === MALFORMED_RESPONSE) return IDLE_TICK_MS;
    log.info(
      'cmd 1661 query rejected, retry later. code=%s;data=%s',
      cur.code,
      rejectText(cur) || '-',
    );
    return IDLE_TICK_MS;
  }
  if (cur.time <= 0) {
    saveStamp(roundResetTs);
    log.info('sandbox daily challenges complete; server remaining=0.');
    return sleepToReset(roundResetTs);
  }
  var built = sandboxArena.buildChallenge(cfg);
  if (!built.ok) {
    log.warn(
      'sandbox silent challenge skipped: reason=%s preset=%d remaining=%d.',
      built.reason,
      cfg.presetIndex,
      cur.time,
    );
    return IDLE_TICK_MS;
  }
  if (!net) return IDLE_TICK_MS;
  var ret = await net.sendGuarded(built.cmd, built.body, {
    protocol: 'send',
    onError: function (err) {
      log.warn('sandbox challenge send threw: %s', err && err.message);
    },
  });
  if (!roundAlive(signal)) return 0;
  if (!ret) {
    log.warn('sandbox silent challenge not sent; remaining=%d, no attempt counted.', cur.time);
    return TRANSIENT_RETRY_MS;
  }
  if (!ret.ok) {
    if (ret.code === CODE_NOT_SENT) {
      log.warn('sandbox silent challenge transient (not sent/in-flight), retry soon.');
      return TRANSIENT_RETRY_MS;
    }
    log.info(
      'sandbox silent challenge rejected: code=%s;data=%s remaining=%d; no attempt counted.',
      ret.code,
      rejectText(ret) || '-',
      cur.time,
    );
    return IDLE_TICK_MS;
  }
  attempts++;
  log.info(
    'sandbox silent challenge accepted: attempts=%d/%d cmd=%d type=%d preset=%d remainingBefore=%d.',
    attempts,
    DAILY_CHALLENGE_LIMIT,
    built.cmd,
    cfg.enemyType,
    cfg.presetIndex,
    cur.time,
  );
  if (attempts >= DAILY_CHALLENGE_LIMIT) {
    saveStamp(roundResetTs);
    return sleepToReset(roundResetTs);
  }
  return POLL_MS;
}

const cycle = createCycle({ log: log, alive: aliveFn, run: cycleRun, fallback: IDLE_TICK_MS });

/**
 * @param {object} ctx reactor 上下文
 * @returns {boolean}
 */
function install(ctx) {
  ctxRef = ctx;
  net = ctx.net;
  if (!net || !net.install()) {
    net = null;
    log.warn('install failed: pocketcc.net unavailable.');
    return false;
  }
  log.info('installed; silent challenge payload comes from battle preset + game recalculator.');
  return true;
}

/** @param {object} ctx reactor 上下文 */
function run(ctx) {
  ctxRef = ctx;
  syncDay(gameData.serverTime());
  stampLoad = loadStamp();
  log.info('started; daily limit=5, server time is authoritative, silent mode.');
  cycle.kick();
}

/** @param {object} c 面板配置 */
function configure(c) {
  cfg.presetIndex = (c && Number(c.presetIndex)) || 1;
  var et = c && Number(c.enemyType);
  cfg.enemyType = et === 201 || et === 301 ? et : 101;
}

/** @param {object} c 面板配置 → 运行时 cfg */
function buildModuleCfg(c) {
  return {
    enabled: !!(c && c.enabled),
    presetIndex: (c && Number(c.presetIndex)) || 1,
    enemyType: (c && Number(c.enemyType)) || 101,
  };
}

reactor.register({
  id: 'sandboxDrill',
  label: '沙盘演习每日挑战',
  storageKey: 'pocketcc.feat.sandboxDrill',
  symbols: ['dataCenter', 'gameDefine?', 'presetMarch?', 'marchStorage?'],
  places: ['base', 'world'],
  kinds: ['homeland'],
  offInCombat: false,
  defaults: {
    enabled: false,
    presetIndex: 1,
    enemyType: 101,
  },
  fields: [
    {
      key: '_sandboxInfo',
      type: 'text',
      label: '今日',
      get: function () {
        var done = resolvedResetTs > 0 && gameData.serverTime() < resolvedResetTs;
        return done ? dailyText(5, 5) : dailyText(attempts, DAILY_CHALLENGE_LIMIT);
      },
    },
    {
      key: 'presetIndex',
      type: 'select',
      label: '自定义编队',
      options: [1, 2, 3, 4, 5, 6, 7, 8].map(function (i) {
        return { value: i, label: '战斗预设 ' + i };
      }),
      hint: '挑战使用该预设编队（兵数由游戏实时校准）',
    },
    {
      key: 'enemyType',
      type: 'select',
      label: '霸主军种类别',
      options: [
        { value: 101, label: '陆军霸主' },
        { value: 201, label: '海军霸主' },
        { value: 301, label: '空军霸主' },
      ],
      hint: '静默挑战提交的霸主军类别；不可用时服务器拒绝、不消耗次数',
    },
  ],
  toModuleCfg: buildModuleCfg,
  install: install,
  configure: configure,
  run: run,
});

export { cycleRun, install as installForTest, run as runForTest };
/** 单测专用：复位内存态，不启动 cycle。 */
export function resetForTest() {
  resolvedResetTs = 0;
  activeResetTs = 0;
  attempts = 0;
  stampLoad = null;
  cfg = { presetIndex: 1, enemyType: 101 };
}
/** 单测专用：发起日戳回读。 */
export function loadStampForTest() {
  stampLoad = loadStamp();
  return stampLoad;
}
