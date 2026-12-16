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
import { sleep } from '../../../core/util.js';
import { reactor } from '../../../core/reactor.js';
import { march } from '../../../core/march.js';
import { item } from '../../../core/item.js';
import { fetchWindow } from '../../../core/map.js';
import { gameData } from '../../../core/game-api.js';
import { Battle } from '../../../core/battle.js';
import { payloadOf } from '../../../core/net-payload.js';
import { dailyCounts } from './daily.js';
import { TIER_GOLD, candidates, nearest, nextAccelItem, pickTier } from './pick.js';
import { airDropApi } from './api.js';
import {
  CMD_GET_AIRDROP_INFO,
  CMD_PUSH_AIRDROP_DROP_CHANGE,
  INFO_QUERY_GAP_MS,
  MARCH_ACK_TIMEOUT_MS,
  POLL_MS,
  RECHECK_HEIGHT,
  RECHECK_WIDTH,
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

/** @type {{start:number,end:number}} 1024 兜底读到的活动窗 */
var infoWindow = { start: 0, end: 0 };

/** @type {number} 上次 1024 兜底查询时刻（ms） */
var infoQueryAt = 0;

/** @type {{normal:number,gold:number}|null} 最近一次读到的今日计数（面板只读行用） */
var lastCounts = null;

/** @type {string} 最近一次跳过的原因（避免同一原因每 5s 刷日志） */
var lastReason = '';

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
  if (!data || data.start == null || !(+data.end > +data.start)) return;
  var start = +data.start;
  var end = +data.end;
  if (start !== infoWindow.start || end !== infoWindow.end || Array.isArray(data.infos))
    pointMap.clear();
  infoWindow = { start, end };
  if (!Array.isArray(data.infos)) return;
  for (var row of data.infos) {
    if (row && row.state != null) putPoint(airDropApi.normalizePoint(row));
  }
  infoQueryAt = Date.now();
  log.info('airdrop snapshot. start=%d;end=%d;points=%d', start, end, pointMap.size);
}

/** 每次激活主动同步一次，之后复用游戏自身查询和推送。 */
async function activityWindow() {
  var now = Date.now();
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
    var which = nextAccelItem(remain, target, item.amount(normal) > 0, item.amount(advanced) > 0);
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
      infoWindow.start < now &&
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
  if (s.seconds > 0 && arriveSec > 0) {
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
  if (!win || !(now > 0) || !(win.start < now && now < win.end)) {
    note('outside-window');
    return;
  }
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
  var tier = pickTier(settings(), [counts.normal, counts.gold]);
  if (tier < 0) {
    note('daily-limit-reached');
    return;
  }
  var list = candidates(Array.from(pointMap.values()), handledIds, tier);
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
  };
}

/**
 * 推配置：两档设置即时生效（运行中热更，不必重开）。
 * @param {object} c 归一后的 cfg
 */
function configure(c) {
  if (c) cfg = c;
  log.info(
    'airdrop cfg. normal=%s/%d/%d/%ds gold=%s/%d/%d/%ds',
    cfg.normalActive,
    cfg.normalPreset,
    cfg.normalCount,
    cfg.normalSeconds,
    cfg.goldActive,
    cfg.goldPreset,
    cfg.goldCount,
    cfg.goldSeconds,
  );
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
  infoQueryAt = 0;
  lastCounts = null;
  lastReason = '';
  return true;
}

/**
 * 激活：订阅点位推送 + 5s 巡检，并先跑一轮（进图后不必等满 5s）。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  pointMap.clear();
  infoQueryAt = 0;
  var local = airDropApi.airDropInfo();
  infoWindow = { start: local ? local.start : 0, end: local ? local.end : 0 };
  if (local) local.points.forEach(putPoint);
  ctx.on.resp(CMD_GET_AIRDROP_INFO, function (ev) {
    if (ev.status === 0) applySnapshot(payloadOf(ev.data));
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
  tick();
}

/**
 * 暂停：清在等应答的点击（避免挂到下次激活），台账保留到下次激活（同一会话继续）。
 */
function pause() {
  if (pendingAck) pendingAck.resolve(null);
  pendingAck = null;
  busy = false;
}

/**
 * 向 reactor 注册：世界图 + 本服（homeland）内生效；派行军，故战斗演出模式下暂停。
 */
reactor.register({
  id: 'airdropSupply',
  label: '空投补给',
  storageKey: 'pocketcc.feat.airdropSupply',
  symbols: ['dataCenter?', 'gameTools?', 'eventIds?'],
  places: ['world'],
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
