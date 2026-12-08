/**
 * 寻宝行会·高级宝藏守卫自动出征。
 *
 * 链路（公开 H5 源码实证，不依赖地图 UI 是否打开）：
 *   1680 {type:2,prePageLastId:'0'} → selfDataList/otherDataList → message.data{quality,bossPt}
 *   → 仅 quality=2 → 解码 bossPt → 901 定点复核 pointType=32/tmwb.quality=2/tmwb.id
 *   → 1026 {} 读 tmwbhrrn → 902 {marchType:36,x,y,armyList…,ext:{autoRH:1}}。
 *
 * “高级”严格等于 quality=2：TreasureMapChooseBossPanel 遍历 DATACONFIG 48301 的
 * treasure_map_s2_boss_monster_id，ChooseBossItem 把数组下标作为 quality 发出；第三档即高级。
 * 每日硬上限 20 为用户要求的本地硬上限，并与服务器权威计数 tmwbhrrn 取较大者。
 *
 * 实时性：10018 的高级实体与 10725/10726 高级消息优先于消息兜底扫描；推送可中断当前
 * 1680 分页等待，5 秒兜底重查避免 10018 仅覆盖当前视口而漏掉全图守卫。所有候选派兵前都由
 * 901 复验，绝不用消息快照直接发车。
 *
 * 防重：tmwb.id 进入 UID 命名空间的当日去重账；坐标候选去重；901 marchInfo 拦住已占用
 * 行军槽的 36 型行军。req hook 只统计“包真上线”的 902：超时但已上线仍保留日账额度，
 * 明确 CODE_NOT_SENT 不计数，服务器业务拒绝不计数。
 *
 * 生命周期由 reactor 托管；pause 递增代际并清空候选/在途标记，旧轮 await 返回后不得再发车。
 * 已经上线的请求结果仍如实入账（这是既成事实，不是陈旧写回），防止 resume 后重复攻击。
 */
import { parseData, rejectText } from '../../../core/util.js';
import { createLog } from '../../../core/log.js';
import { bus, EVT } from '../../../core/bus.js';
import { gameData, worldMap } from '../../../core/game-api.js';
import { reactor } from '../../../core/reactor.js';
import { Battle } from '../../../core/battle.js';
import { march } from '../../../core/march.js';
import { createDailyLedger, dailyText } from '../../../core/daily-stats.js';
import { createCycle } from '../../../core/cycle.js';

import {
  AFTER_ATTACK_INTERVAL_MS,
  BOSS_MESSAGE_TYPE,
  CMD_GET_JION_ALL_RCTIME,
  CMD_GET_TREASURE_MAP_DATA_BY_TYPE,
  CMD_GET_WORLD_INFO,
  CMD_MARCH_WORLD_POINT,
  DAILY_CAP_INTERVAL_MS,
  DAILY_LIMIT,
  DISCOVERY_INTERVAL_MS,
  MAX_MESSAGE_PAGES,
  PUSH_TILEINFO,
  PUSH_TREASURE_MAP_DATA_ADD,
  PUSH_TREASURE_MAP_DATA_UPDATE,
  REJECT_COOLDOWN_MS,
  STORAGE_RETRY_MS,
  TREASURE_MARCH_TYPE,
} from './constants.js';
import {
  buildAttackBody,
  coordinateKey,
  hasTreasureMarch,
  nextMessageCursor,
  normalizePresets,
  parseAttackCount,
  parseBossMessagePush,
  parseBossMessages,
  parseGuardPoint,
  parseTilePush,
  shouldCountAttack,
  withinDailyLimit,
} from './model.js';

/** @type {ReturnType<createLog>} 模块日志器 */
const log = createLog('TREASURE-GUILD');

/** @type {string} 当日攻击/去重账的 storage.data 逻辑键（UID 隔离由 core/storage 保证） */
const DAILY_STATE_NAME = 'treasureGuild.daily';
/** @type {number} 当日去重环容量；20 次硬上限下足够保留全部已攻击守卫 */
const DAILY_SEEN_CAP = 64;
/** @type {number} 候选坐标池上限，防止异常推送挤爆内存 */
const MAX_CANDIDATES = 64;

/** @type {{presets:number[]}} 运行时配置 */
let cfg = { presets: [] };
/** @type {object|null} pocketcc.net 底座 */
let net = null;
/** @type {object|null} reactor 上下文 */
let ctxRef = null;
/** @type {boolean} install 幂等守卫 */
let installed = false;
/** @type {number} 激活代际；仅 pause/run 递增，旧激活的轮与推送不得继续派兵 */
let roundEpoch = 0;
/** @type {Map<string,object>} 坐标键 → 候选（消息或推送来源） */
let candidates = new Map();
/** @type {number} 实时推送候选优先级序号；越大越先处理 */
let pushPriority = 0;
/** @type {function(()=>void)|null} 中断正在等待的 1680 分页，让实时推送先进入复验 */
let candidateWake = null;
/** @type {Map<string,number>} 服务器拒绝坐标的下次可试时刻 */
let rejectedUntil = new Map();
/** @type {Map<string,{wire:boolean}>} 本轮已发出、等待结果的 902 标记 */
let pendingTargets = new Map();
/** @type {number|null} 最近一次服务器 tmwbhrrn */
let lastServerCount = null;
/** @type {number} 最近一次服务器计数读取时刻 */
let serverCountAt = 0;
/** @type {boolean} 离线 harness 抑制真实 cycle.kick；生产路径恒 false */
let suppressKick = false;
/** @type {ReturnType<createDailyLedger>} 本地当日日账 */
let ledger = createDailyLedger(DAILY_STATE_NAME, { seenCap: DAILY_SEEN_CAP });

/**
 * 当前激活且信号未中止。
 * @returns {boolean}
 */
function aliveFn() {
  return !!(ctxRef && ctxRef.alive() && (!ctxRef.signal || !ctxRef.signal.aborted));
}

/**
 * 当前轮是否仍可执行写动作。
 * @param {number} epoch
 * @returns {boolean}
 */
function isCurrent(epoch) {
  return aliveFn() && epoch === roundEpoch;
}

/** 触发补扫；离线单轮 harness 可抑制真实驱动器。 */
function kickCycle() {
  if (!suppressKick) cycle.kick();
}

/**
 * 当前服务器秒；缺失时回退本地时钟。
 * @returns {number}
 */
function nowSec() {
  return gameData.serverTime() || Math.floor(Date.now() / 1000);
}

/**
 * 合并候选；同坐标以最新推送/消息覆盖，并限制池容量。实时推送带高优先级，并可唤醒
 * 正在等待 1680 的发现轮，避免守卫在分页网络等待期间消失。
 * @param {Array<{x:number,y:number,key:string}>} list
 * @param {boolean} [live] 是否来自 10018/10725/10726 实时推送
 */
function addCandidates(list, live = false) {
  if (!list.length) return;
  for (const candidate of list) {
    const key = candidate.key || coordinateKey(candidate.x, candidate.y);
    candidates.set(key, live ? { ...candidate, priority: ++pushPriority } : candidate);
  }
  while (candidates.size > MAX_CANDIDATES) {
    const oldest = candidates.keys().next().value;
    candidates.delete(oldest);
  }
  if (live && candidateWake) {
    const wake = candidateWake;
    candidateWake = null;
    wake();
  }
}

/**
 * 发送旧 JSON 请求；闸门/异常统一为 CODE_NOT_SENT，由调用方分级处理。
 * @param {number} cmd
 * @param {object} body
 * @returns {Promise<object>}
 */
async function ask(cmd, body) {
  return net.sendGuarded(cmd, body, {
    onError(err) {
      log.warn('cmd %d send threw: %s', cmd, err && err.message);
    },
  });
}

/**
 * 拉取守卫消息（最多 MAX_MESSAGE_PAGES 页），边拉边把高级候选入队。
 * @param {number} epoch
 * @returns {Promise<boolean>} 是否至少成功取得一页
 */
async function discoverMessages(epoch) {
  let cursor = '0';
  const seenCursors = new Set();
  let ok = false;
  for (let page = 0; page < MAX_MESSAGE_PAGES; page++) {
    if (!isCurrent(epoch)) return ok;
    let wake;
    const interrupted = new Promise((resolve) => {
      wake = resolve;
    });
    candidateWake = wake;
    const ret = await Promise.race([
      ask(CMD_GET_TREASURE_MAP_DATA_BY_TYPE, {
        type: BOSS_MESSAGE_TYPE,
        prePageLastId: cursor,
      }),
      interrupted.then(() => null),
    ]);
    if (candidateWake === wake) candidateWake = null;
    if (!isCurrent(epoch)) return ok;
    if (!ret) {
      log.debug('1680 discovery yielded to live guard push.');
      return ok;
    }
    if (!ret.ok) {
      log.debug('1680 discovery unavailable. code=%d', ret.code);
      return ok;
    }
    const outer = parseData(ret.data);
    if (!outer) {
      log.warn('1680 response malformed, skip page.');
      return ok;
    }
    ok = true;
    addCandidates(parseBossMessages(outer, nowSec()));
    const next = nextMessageCursor(outer);
    if (!next || next === cursor || seenCursors.has(next)) break;
    seenCursors.add(cursor);
    cursor = next;
  }
  return ok;
}

/**
 * 查询服务器今日攻击次数；失败返回 null，派兵路径必须失败关闭。
 * @param {number} epoch
 * @returns {Promise<number|null>}
 */
async function requestServerCount(epoch) {
  const ret = await ask(CMD_GET_JION_ALL_RCTIME, {});
  if (!isCurrent(epoch)) return null;
  if (!ret || !ret.ok) {
    log.debug('1026 count unavailable. code=%d', ret && ret.code);
    return null;
  }
  const count = parseAttackCount(parseData(ret.data));
  if (count == null) {
    log.warn('1026 response missing valid tmwbhrrn, fail closed.');
    return null;
  }
  lastServerCount = count;
  serverCountAt = Date.now();
  return count;
}

/**
 * 定点 901 复核候选，返回当前高级实体与同窗行军表。
 * @param {{x:number,y:number,id?:string}} candidate
 * @param {number} epoch
 * @param {number} serverId
 * @returns {Promise<{guard:object|null,marches:Array<*>,retry:boolean}>}
 */
async function probeCandidate(candidate, epoch, serverId) {
  const ret = await ask(CMD_GET_WORLD_INFO, {
    x: candidate.x,
    y: candidate.y,
    k: serverId | 0,
    rid: 0,
    width: 20,
    height: 20,
    marchInfo: true,
    viewLevel: 0,
  });
  if (!isCurrent(epoch)) return { guard: null, marches: [], retry: true };
  if (!ret || !ret.ok) {
    log.debug(
      '901 probe unavailable. x=%d;y=%d;code=%d',
      candidate.x,
      candidate.y,
      ret && ret.code,
    );
    return { guard: null, marches: [], retry: true };
  }
  const data = parseData(ret.data);
  if (!data) {
    log.warn('901 response malformed. x=%d;y=%d', candidate.x, candidate.y);
    return { guard: null, marches: [], retry: true };
  }
  const points = Array.isArray(data.pointList) ? data.pointList : [];
  let guard = null;
  for (const point of points) {
    if (Number(point && point.x) !== candidate.x || Number(point && point.y) !== candidate.y)
      continue;
    const parsed = parseGuardPoint(point);
    if (!parsed) continue;
    if (candidate.id && parsed.id !== candidate.id) continue;
    guard = parsed;
    break;
  }
  return {
    guard,
    marches: Array.isArray(data.marchList) ? data.marchList : [],
    retry: false,
  };
}

/**
 * 按用户顺序选择第一个可出兵预设。
 * @param {number[]} presets
 * @returns {{plan:object,preset:number}|null}
 */
function buildPlanFromPool(presets) {
  for (const preset of presets) {
    const plan = new Battle().plan().preset(preset).adjust().build();
    if (!plan.armyListNew.length) continue;
    if (plan.presetHasHeroes && !plan.heroList.length) continue;
    return { plan, preset };
  }
  return null;
}

/**
 * 尝试一个候选。返回 terminal=是否本轮不再保留该候选。
 * @param {{x:number,y:number,key:string,id?:string}} candidate
 * @param {number} epoch
 * @returns {Promise<{terminal:boolean,attacked:boolean,capReached:boolean,retry:boolean}>}
 */
async function attemptCandidate(candidate, epoch) {
  const key = candidate.key || coordinateKey(candidate.x, candidate.y);
  const rejectAt = rejectedUntil.get(key) || 0;
  if (Date.now() < rejectAt) {
    log.debug(
      'guard rejection cooldown. x=%d;y=%d;left=%dms',
      candidate.x,
      candidate.y,
      rejectAt - Date.now(),
    );
    return { terminal: false, attacked: false, capReached: false, retry: true };
  }
  if (!cfg.presets.length) {
    log.debug('preset queue empty, skip. x=%d;y=%d', candidate.x, candidate.y);
    return { terminal: false, attacked: false, capReached: false, retry: true };
  }
  if (!march.canMarch(1)) {
    log.debug('no free march slot, skip. x=%d;y=%d', candidate.x, candidate.y);
    return { terminal: false, attacked: false, capReached: false, retry: true };
  }
  const built = buildPlanFromPool(cfg.presets);
  if (!built) {
    log.debug(
      'all presets unavailable, skip. x=%d;y=%d;queue=%s',
      candidate.x,
      candidate.y,
      cfg.presets.join(','),
    );
    return { terminal: false, attacked: false, capReached: false, retry: true };
  }
  const serverId = worldMap.serverId();
  if (!(serverId > 0)) {
    log.warn('901 server id unavailable, fail closed. x=%d;y=%d', candidate.x, candidate.y);
    return { terminal: false, attacked: false, capReached: false, retry: true };
  }

  const probe = await probeCandidate(candidate, epoch, serverId);
  if (probe.retry) return { terminal: false, attacked: false, capReached: false, retry: true };
  const guard = probe.guard;
  if (!guard) {
    log.debug('no fresh high-tier guard at target. x=%d;y=%d', candidate.x, candidate.y);
    return { terminal: true, attacked: false, capReached: false, retry: false };
  }
  if (ledger.hasSeen(guard.id)) {
    log.debug('guard already attacked today. id=%s;x=%d;y=%d', guard.id, guard.x, guard.y);
    return { terminal: true, attacked: false, capReached: false, retry: false };
  }
  if (hasTreasureMarch(probe.marches, guard.x, guard.y, gameData.myUidStr())) {
    log.debug(
      'treasure march already targeting guard. id=%s;x=%d;y=%d',
      guard.id,
      guard.x,
      guard.y,
    );
    return { terminal: true, attacked: false, capReached: false, retry: false };
  }

  const serverCount = await requestServerCount(epoch);
  if (!isCurrent(epoch))
    return { terminal: false, attacked: false, capReached: false, retry: true };
  if (serverCount == null) {
    log.debug('server count unreadable, skip dispatch. id=%s', guard.id);
    return { terminal: false, attacked: false, capReached: false, retry: true };
  }
  if (!withinDailyLimit(ledger.get('attacks'), serverCount, DAILY_LIMIT)) {
    log.info(
      'daily attack cap reached. local=%d;server=%d;limit=%d',
      ledger.get('attacks'),
      serverCount,
      DAILY_LIMIT,
    );
    return { terminal: true, attacked: false, capReached: true, retry: false };
  }
  if (!march.canMarch(1)) {
    log.debug('march slot filled before dispatch. id=%s', guard.id);
    return { terminal: false, attacked: false, capReached: false, retry: true };
  }

  const token = { wire: false };
  pendingTargets.set(key, token);
  let ret;
  try {
    ret = await ask(CMD_MARCH_WORLD_POINT, buildAttackBody(guard, built.plan));
  } finally {
    if (pendingTargets.get(key) === token) pendingTargets.delete(key);
  }

  // 请求是否上线与 pause 无关：迟到结果必须入账，否则 resume 会重复攻击同一守卫。
  const countAttack = shouldCountAttack(ret, token.wire);
  if (countAttack) ledger.countOnce(guard.id, 'attacks');
  log.debug(
    '902 result accounted. id=%s;code=%s;wire=%s;count=%s;today=%d',
    guard.id,
    ret && ret.code,
    token.wire,
    countAttack,
    ledger.get('attacks'),
  );
  if (ret && ret.ok) {
    log.info(
      'high-tier guard attack sent. id=%s;preset=%d;x=%d;y=%d;today=%d',
      guard.id,
      built.preset,
      guard.x,
      guard.y,
      ledger.get('attacks'),
    );
    return { terminal: true, attacked: true, capReached: false, retry: false };
  }
  if (!isCurrent(epoch)) {
    return { terminal: true, attacked: false, capReached: false, retry: false };
  }
  if (ret && ret.code === -1) {
    if (token.wire) {
      log.warn(
        '902 went to wire but response timed out; quota reserved. id=%s;x=%d;y=%d',
        guard.id,
        guard.x,
        guard.y,
      );
      return { terminal: true, attacked: false, capReached: false, retry: false };
    }
    log.debug('902 not sent. id=%s;x=%d;y=%d', guard.id, guard.x, guard.y);
    return { terminal: false, attacked: false, capReached: false, retry: true };
  }
  rejectedUntil.set(key, Date.now() + REJECT_COOLDOWN_MS);
  log.info(
    '902 rejected. id=%s;x=%d;y=%d;code=%d;reason=%s',
    guard.id,
    guard.x,
    guard.y,
    ret && ret.code,
    rejectText(ret) || '-',
  );
  return { terminal: false, attacked: false, capReached: false, retry: true };
}

/**
 * 消费当前候选快照：实时推送优先，其余按入池顺序处理。删除只允许移除当前激活代际中
 * 仍指向同一对象的候选，旧轮迟到结果不得误删同坐标新守卫。
 * @param {number} epoch
 * @returns {Promise<{attacked:number,retry:boolean,capReached:boolean}>}
 */
async function consumeCandidates(epoch) {
  let attacked = 0;
  let retry = false;
  const snapshot = Array.from(candidates.values()).sort(
    (a, b) => (b.priority || 0) - (a.priority || 0),
  );
  for (const candidate of snapshot) {
    if (!isCurrent(epoch)) break;
    if (cycle.pending) break;
    if (ledger.get('attacks') >= DAILY_LIMIT) break;
    const result = await attemptCandidate(candidate, epoch);
    if (result.terminal && isCurrent(epoch) && candidates.get(candidate.key) === candidate) {
      candidates.delete(candidate.key);
    }
    if (result.attacked) attacked++;
    if (result.retry) retry = true;
    if (result.capReached) {
      candidates.clear();
      return { attacked, retry, capReached: true };
    }
    if (result.retry) break;
  }
  return { attacked, retry, capReached: false };
}

/**
 * 单轮调和：读回日账 → 先消费实时候选 → 无动作时才做 1680 兜底发现 → 返回下拍间隔。
 * @returns {Promise<number>}
 */
async function cycleRun() {
  const epoch = roundEpoch;
  ledger.ensureLoaded();
  if (!ledger.loaded()) {
    log.debug('daily ledger not loaded, fail closed.');
    return STORAGE_RETRY_MS;
  }
  if (!isCurrent(epoch)) return aliveFn() ? 0 : DISCOVERY_INTERVAL_MS;
  if (gameData.inAlliance() === false) {
    log.debug('not in alliance, skip treasure guild.');
    return DISCOVERY_INTERVAL_MS;
  }
  if (!cfg.presets.length) {
    log.debug('preset queue empty, idle.');
    return DISCOVERY_INTERVAL_MS;
  }
  if (ledger.get('attacks') >= DAILY_LIMIT) {
    log.debug('local daily cap reached, wait for rollover. count=%d', ledger.get('attacks'));
    return DAILY_CAP_INTERVAL_MS;
  }
  if (
    lastServerCount != null &&
    lastServerCount >= DAILY_LIMIT &&
    Date.now() - serverCountAt < DAILY_CAP_INTERVAL_MS
  ) {
    return DAILY_CAP_INTERVAL_MS;
  }

  const immediate = await consumeCandidates(epoch);
  if (!isCurrent(epoch)) return aliveFn() ? 0 : DISCOVERY_INTERVAL_MS;
  if (immediate.capReached) return DAILY_CAP_INTERVAL_MS;
  if (cycle.pending) return 0;
  if (immediate.attacked > 0 || immediate.retry) return AFTER_ATTACK_INTERVAL_MS;

  await discoverMessages(epoch);
  if (!isCurrent(epoch)) return aliveFn() ? 0 : DISCOVERY_INTERVAL_MS;
  if (!candidates.size) return DISCOVERY_INTERVAL_MS;
  const discovered = await consumeCandidates(epoch);
  if (!isCurrent(epoch)) return aliveFn() ? 0 : DISCOVERY_INTERVAL_MS;
  if (discovered.capReached) return DAILY_CAP_INTERVAL_MS;
  if (cycle.pending) return 0;
  return discovered.attacked > 0 || discovered.retry
    ? AFTER_ATTACK_INTERVAL_MS
    : DISCOVERY_INTERVAL_MS;
}

/** @type {ReturnType<createCycle>} 单飞/触发合并/兜底排程 */
const cycle = createCycle({
  log,
  alive: aliveFn,
  run: cycleRun,
  fallback: DISCOVERY_INTERVAL_MS,
});

/**
 * 注入面板配置；队列保序去重，变更后立即补扫。
 * @param {{presets?:number[]}} partial
 * @returns {{presets:number[]}}
 */
function configure(partial) {
  if (partial && Array.isArray(partial.presets))
    cfg = { presets: normalizePresets(partial.presets) };
  if (aliveFn()) kickCycle();
  return cfg;
}

/**
 * 安装网络底座。
 * @param {object} ctx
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
 * 挂推送与 req 上线观测；epoch 闭包确保旧激活的推送不会污染新激活候选池。
 * @param {object} ctx
 * @param {number} epoch
 */
function bindSubscriptions(ctx, epoch) {
  ctx.on.push(PUSH_TILEINFO, function (ev) {
    if (!isCurrent(epoch)) return;
    const guards = parseTilePush(ev && ev.data, worldMap.serverId());
    if (guards.length) {
      addCandidates(guards, true);
      log.debug('10018 high-tier guards. count=%d', guards.length);
      kickCycle();
    }
  });
  const onBossMessage = function (ev) {
    if (!isCurrent(epoch)) return;
    const guards = parseBossMessagePush(ev && ev.data, nowSec());
    if (guards.length) {
      addCandidates(guards, true);
      log.debug('treasure boss message push. count=%d', guards.length);
      kickCycle();
    }
  };
  ctx.on.push(PUSH_TREASURE_MAP_DATA_ADD, onBossMessage);
  ctx.on.push(PUSH_TREASURE_MAP_DATA_UPDATE, onBossMessage);
  ctx.on.req(CMD_MARCH_WORLD_POINT, function (ev) {
    const body = ev && ev.data;
    if (!body || Number(body.marchType) !== TREASURE_MARCH_TYPE) return;
    const key = coordinateKey(Number(body.x), Number(body.y));
    const token = pendingTargets.get(key);
    if (token && Number.isSafeInteger(body.x) && Number.isSafeInteger(body.y)) token.wire = true;
  });
}

/**
 * 激活：挂推送与 req 上线观测，预热日账并立即补扫。
 * @param {object} ctx
 */
function run(ctx) {
  ctxRef = ctx;
  roundEpoch++;
  bindSubscriptions(ctx, roundEpoch);
  ledger.ensureLoaded();
  log.info('started. presets=%s;dailyLimit=%d', cfg.presets.join(',') || '-', DAILY_LIMIT);
  kickCycle();
}

/**
 * 暂停：递增代际并清理仅属于旧激活的候选/标记；已上线请求的迟到结果仍会入账。
 */
function pause() {
  roundEpoch++;
  candidates.clear();
  candidateWake = null;
  rejectedUntil.clear();
  pendingTargets.clear();
  log.info('paused.');
}

/**
 * 面板今日攻击状态。
 * @returns {string}
 */
function formatToday() {
  if (!ledger.loaded()) return '—';
  const text = dailyText(ledger.get('attacks'), DAILY_LIMIT);
  return lastServerCount == null ? text : text + ' · 服务器 ' + lastServerCount;
}

reactor.register({
  id: 'treasureGuild',
  label: '寻宝行会',
  storageKey: 'pocketcc.feat.treasureGuild',
  symbols: ['presetMarch', 'heroController', 'mechaController', 'formationAdv', 'marchStorage'],
  places: ['base', 'world'],
  kinds: ['homeland'],
  offInCombat: true,
  defaults: { enabled: false, presets: [1] },
  fields: [
    {
      key: 'presets',
      label: '出征预设队列',
      type: 'presetpool',
      max: 8,
      hint: '按顺序取首个有兵预设；只攻打高级守卫，每日最多 20 次',
    },
    { key: 'todayAttacks', label: '今日攻击', type: 'text', get: formatToday },
  ],
  toModuleCfg(c) {
    return { enabled: !!(c && c.enabled), presets: normalizePresets(c && c.presets) };
  },
  install,
  configure,
  run,
  pause,
});

/** 测试注入：允许离线 harness 直接安装假 ctx/net。 */
export function installForTest(ctx) {
  return install(ctx);
}

/** 测试注入：只推配置，不启动真实 cycle 定时器。 */
export function configureForTest(partial) {
  if (partial && Array.isArray(partial.presets))
    cfg = { presets: normalizePresets(partial.presets) };
  return cfg;
}

/** 测试注入：只挂订阅，不启动真实 cycle 定时器。 */
export function bindSubscriptionsForTest(ctx) {
  ctxRef = ctx;
  suppressKick = true;
  roundEpoch++;
  bindSubscriptions(ctx, roundEpoch);
}

/** 测试注入：重置模块运行态与日账（不触碰已注册 descriptor）。 */
export function resetForTest() {
  roundEpoch++;
  cfg = { presets: [] };
  candidates = new Map();
  pushPriority = 0;
  candidateWake = null;
  rejectedUntil = new Map();
  pendingTargets = new Map();
  lastServerCount = null;
  serverCountAt = 0;
  ledger = createDailyLedger(DAILY_STATE_NAME, { seenCap: DAILY_SEEN_CAP });
  bus.emit(EVT.UI_REFRESH);
}

/** 测试注入：执行单轮，避免真实 cycle 定时器干扰断言。 */
export { cycleRun };
