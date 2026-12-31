/**
 * CQ26 印石·白须怪清理（CB 线）「挑战白须宝箱」自动领取（cq26CbChest）
 *
 * 玩法：白须怪清理开打后，世界地图上散落「挑战白须宝箱」（NWorldMapEntityType.CQ_26_CB_REWARD_BOX = 306）。
 *   游戏里的领法（源码 CQ26CBWorldRewardBoxPop.onClickGetReward 逐字）：点地块开面板 →「可领」按钮亮起
 *   （`canGetWorldReward(tileX,tileY) && extData.sid === UserData.ServerId`）→ 点「领取」发一条 2213
 *   `{pointId}`；**这条领取是一条真行军**（MarchType.SERIES_CB_GET_REWARD = 333），占一个行军名额，
 *   奖励随行军到达城后结算。
 * 本 feat 与玩家看到的按钮严格同源：服务器推来的可领清单里有、地块证明是本服、名额够，就发一条 2213；
 *   **不跳镜头、不扫全图、每拍只发一条**。
 *
 * 协议清单（源码逐字 + 报文实证 dashcam-rec-20261231T001442-14179309129759）：
 *   22005 push SERIES_FROST_MONSTER_CLEANUP_GLORY_WORLD  `{pos:[{x,y}]}` 可领箱**全量**快照，
 *        只带坐标（同会话实录 27 颗，x∈393~405 / y∈439~453）；领完后该点从下一份快照消失
 *   2213  SERIES_FROST_MONSTER_CLEANUP_GLORY_CHEST_CLAIM `{pointId}` → 成功判据 `header.s===0 && data`
 *        （游戏应答同帧关面板 + 弹「已领取」提示）
 *   901 / 10018 的 `pointType===306` 地块：`id`(=pointId) + `m.{sid,expireTime,rewardId,name,level}`
 *        —— 源码 getConfig 逐字 `pointId: e.id`、extDataKey="m"；`pointId` 是 2213 唯一载荷字段，
 *        22005 不带它 ⇒ 地块是**唯一**取号通道（315 行不带 id，306 尚未录到，故 ingest 留多键回落+告警）。
 *
 * 数据源（投影优先 / push 回落，口径同 wl-chest）：
 *   投影 = 游戏内存 `clearBossData.worldRewardList`（源码 updateWorldRewardInfo 逐字就是 22005 的 pos 列表）；
 *   push 副本 = 自订 22005 的同帧标量拷贝（投影不可用时的唯一数据源）。
 *
 * 闸门（按序短路，每口一条 debug/warn，见 cyclePass）：
 *   1 活动闸 cq26IsOpen → 2 本服图闸 OriginServerId===ServerId → 3 数据源闸（投影 ∪ 22005 副本）
 *   → 4 时刻闸（serverTime 不可得则过期闸无从求值）→ 5 日界滚清 → 6 名额闸（canMarch(1)）
 *   → 7 并发出征闸（本人 333 在途数 < 配置 52001008，游戏同源）→ 8 逐点闸（pickCbBoxes：乐观已领 →
 *      冷却/当日拉黑 → 该点已有 333 在途 → 地块 TTL → pointId/sid/expireTime）→ 9 sendGuarded 在途串行闸
 *      （等价游戏侧 `checkRequestIdNoRes(2213)`）。
 *
 * 刻意不做：
 *   · 主动扫图/跳镜头：清单来自服务器推送，取号只在「有候选但没地块」时对**该点坐标**发一发定向 901；
 *   · 白须怪本体出征（那是另一条玩法，走各自的 feat）；
 *   · 本地进度账：权威只有 22005（领完即从清单消失），乐观集只盖「应答已到、快照还没来」那一窗。
 */
import { createLog } from '../../../core/log.js';
import { reactor } from '../../../core/reactor.js';
import { gameData, gameConf, worldMap } from '../../../core/game-api.js';
import { createCycle } from '../../../core/cycle.js';
import { fetchWindow } from '../../../core/map.js';
import { march } from '../../../core/march.js';
import { CODE_NOT_SENT, rejectText, todayStr } from '../../../core/util.js';
import { CMD_CLAIM, PUSH_REWARD_WORLD, CMD_WORLD_INFO, PUSH_TILE } from './constants.js';

/** @type {ReturnType<createLog>} */
const log = createLog('CQ26-CBCHEST');

// ── 常量 ──────────────────────────────────────────────────────────────
/** 功能 id（register / aliveFn / 日志共用一处字面量） */
const FEAT_ID = 'cq26CbChest';
/** NWorldMapEntityType.CQ_26_CB_REWARD_BOX = 306（源码 NWorldMapCommon 枚举 + TileConfigUtils 地块配置 extDataKey="m"） */
const POINT_TYPE_BOX = 306;
/** MarchType.SERIES_CB_GET_REWARD = 333：本玩法领取产生的行军类型（源码 onClickGetReward 逐字） */
const MARCH_TYPE_CLAIM = 333;
/** 配置：同时在途的「领取白须宝箱」行车上限（源码 `getDataConfigData(52001008)`，超了游戏侧直接拦） */
const CFG_CONCURRENT = 52001008;
/** 定向 901 窗宽（照抄游戏跳图那一发的实录 {width:18,height:30,viewLevel:0}） */
const PROBE_W = 18;
/** 定向 901 窗高 */
const PROBE_H = 30;
/** 定向 901 视口层级（0=最近·全量，306 行只在层级 0 稳定下发） */
const PROBE_VIEW_LEVEL = 0;
/** 地块 TTL（毫秒）：306 地块的 pointId/sid/expireTime 本身稳定，TTL 只用来防「这颗早被人领走」的陈旧快照 */
const TILE_TTL_MS = 5 * 60 * 1000;
/** 定向查询「窗里没找到目标」后的重试冷却（毫秒） */
const MISS_COOL_MS = 10 * 60 * 1000;
/** 同一目标连续被拒达此次数即当日拉黑 */
const MAX_REJECT = 3;
/** 单次被拒后的冷却毫秒 */
const REJECT_COOL_MS = 5 * 60 * 1000;

// ── 模块态 ────────────────────────────────────────────────────────────
/** @type {object|null} net 实例 */
var net = null;
/** @type {boolean} 安装标志 */
var installed = false;
/** @type {Array<{x:number,y:number}>|null} 22005 的同帧标量副本（投影不可用时的回落数据源） */
var pushPos = null;
/** @type {Object<string, {x:number,y:number,k:number,pointId:number,sid:number,expireTime:number,rewardId:number,atMs:number}>}
 *  306 地块真相缓存，键 `x_y`（pointId 的唯一来源） */
var tiles = Object.create(null);
/** @type {Set<string>} 已领乐观集（键 `x_y`；2213 成功即加，日界滚清，权威以 22005 下一份快照为准） */
var opened = new Set();
/** @type {Object<string,number>} `x_y` → 连续被拒次数 */
var rejectCount = Object.create(null);
/** @type {Object<string,number>} `x_y` → 冷却到期时刻（Date.now() 基准） */
var coolUntil = Object.create(null);
/** @type {Object<string,number>} `x_y` → 上次定向查询「没找到这颗」的时刻 */
var missAt = Object.create(null);
/** @type {string} 上三表所属服务器日（换日清空，使「当日拉黑」真止于当日） */
var rejectDay = '';
/** @type {number} 今日已成功领取数（面板/日志展示用，日界归零） */
var claimedToday = 0;
/** @type {boolean} 定向 901 在途（同刻至多发一发） */
var probeInFlight = false;
/** @type {boolean} 本轮是否领成一颗（决定下一拍用 chainMs 续领还是降频） */
var justClaimed = false;
/** @type {boolean} 上一拍是否存在候选（决定无动作时的降频档位） */
var lastHadCandidate = false;
/** @type {boolean} 「投影不可用、降级用 22005 副本」的 warn 去重（恢复后复位） */
var aclDegradedWarned = false;
/** @type {boolean} 「快照未达」debug 去重 */
var noSnapshotWarned = false;
/** @type {boolean} 「306 地块取不到 pointId」warn 去重（形态漂移是全局现象，不逐点刷屏） */
var noPointIdWarned = false;
/** @type {number} 从 306 地块学到的房间号（定向 901 的 `k`；0=还没见过，退回 ServerId 兜底） */
var knownRoomK = 0;
/** @type {number} 连续「定向 901 窗里没有 306」的次数（达阈值告警一次：多半是房间号猜错，留证据别静默空转） */
var probeMissStreak = 0;

// ── 生命周期 ──────────────────────────────────────────────────────────
/**
 * 安装：只取网络底座（数据全部来自推送与内存投影，安装期不发任何请求）。
 * @param {object} ctx reactor 上下文
 * @returns {boolean}
 */
function install(ctx) {
  if (installed) return true;
  net = ctx.net;
  if (!net.install()) {
    net = null;
    log.warn('install failed. missing=net');
    return false;
  }
  installed = true;
  log.info('installed.');
  return true;
}

/**
 * 运行：订阅 22005 可领清单 + 地块真相两路，然后点火（退订由 reactor 托管）。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  // 不清 rejectCount/coolUntil/opened：places/kinds 门控会反复 pause→run，清账等于给一个服务器侧
  //   永久拒绝的点无限续命逐拍重撞；「当日」语义统一由 rolloverState 收。
  ctx.on.push(PUSH_REWARD_WORLD, onRewardWorldPush);
  ctx.on.push(PUSH_TILE, onTileInfo);
  // 游戏自己视口请求的应答也走同一条 dispatch：被动嗅探 306 地块，零额外报文
  ctx.on.resp(CMD_WORLD_INFO, onTileInfo);
  log.info('started.');
  cycle.kick();
}

/**
 * 停用：丢掉全部「可重放读通道」的缓存，避免 resume 后拿陈旧快照发写请求。
 * cycle 的自重排由 alive() 自守，push 退订由 reactor 托管；本模块无自建定时器。
 */
function pause() {
  pushPos = null;
  tiles = Object.create(null);
  missAt = Object.create(null);
  probeInFlight = false;
}

/**
 * 存活判定（cycle 与所有 await 之后的记账都过这一闸）。
 * @returns {boolean}
 */
function aliveFn() {
  return reactor.isRunning(FEAT_ID);
}

// ── 推送/应答入口 ─────────────────────────────────────────────────────
/**
 * 取业务体：net 已剥 pbAckV2 信封，ev.data 即内层业务体；此处仅做对象形态守卫。
 * @param {object} ev bus 事件
 * @returns {object|null}
 */
function pushBody(ev) {
  var o = ev && ev.data;
  if (!o || typeof o !== 'object') return null;
  return o;
}

/** 22005：可领箱全量快照（投影可用时只是冗余副本，不可用时是唯一数据源） */
function onRewardWorldPush(ev) {
  var b = pushBody(ev);
  var pos = b && b.pos;
  if (!Array.isArray(pos)) {
    log.warn('22005 malformed (no pos array).');
    return;
  }
  // 报文对象是池化复用的，必须**同帧**拆成标量副本才能活到下一拍
  pushPos = pos.map(function (r) {
    return { x: Number(r && r.x) | 0, y: Number(r && r.y) | 0 };
  });
  noSnapshotWarned = false;
  log.debug('22005 received. boxes=%d', pushPos.length);
  if (aliveFn()) cycle.kick();
}

/**
 * 901 应答 / 10018 推送 → 把里面的 306 地块并入地块真相缓存。
 * 两条通道的行形状一致（`{x,y,k,id,pointType,m}`），共用一个 ingest。
 * @param {object} ev bus 事件
 */
function onTileInfo(ev) {
  var b = pushBody(ev);
  if (!b) return;
  var list = Array.isArray(b.pointList) ? b.pointList : b.pointInfos;
  if (!Array.isArray(list) || !list.length) return;
  var n = ingestCbBoxTiles(list, tiles, Date.now());
  if (!n) return;
  noteRoomK(list);
  if (aliveFn()) cycle.kick();
}

/**
 * 记下 306 行出现的房间号：22005 只带坐标，定向 901 的 `k` 得有个真值可用。
 * 房间号是世界几何（不是玩家状态），故 pause 不清 —— 清了只会让下一轮白撞 `ServerId` 兜底。
 * @param {Array<object>} list 901 `pointList` / 10018 `pointInfos`
 */
function noteRoomK(list) {
  for (var i = 0; i < list.length; i++) {
    var p = list[i];
    if (!p || Number(p.pointType) !== POINT_TYPE_BOX) continue;
    var k = Number(p.k) || 0;
    if (k > 0 && k !== knownRoomK) {
      knownRoomK = k;
      log.debug('cb box room learned. k=%d', k);
    }
    return;
  }
}

// ── 数据源与日界 ──────────────────────────────────────────────────────
/**
 * 当前可领清单：优先游戏内存投影（与「可领」按钮同源），不可用时回落自订 22005 副本。
 * @returns {Array<{x:number,y:number}>|null} null=两路都没有（本拍不动作）
 */
function currentRows() {
  var acl = gameData.cq26CbRewardPos();
  if (acl) {
    aclDegradedWarned = false;
    return acl;
  }
  if (!Array.isArray(pushPos)) return null;
  if (!aclDegradedWarned) {
    aclDegradedWarned = true;
    log.warn('cb reward acl projection unavailable, degrade to 22005 cache.');
  }
  return pushPos;
}

/**
 * 日界滚清：以服务器秒所在日为键，换日清「当日」语义的四样（乐观已领 / 拒绝计数 / 冷却 / 疑似漏收）。
 * 口径同 wl-chest 的 rolloverState（日界键，不靠重启动清零）。
 * @param {number} nowSec 服务器秒（>0，调用方已过时刻闸）
 */
function rolloverState(nowSec) {
  var d = todayStr(nowSec);
  if (d === rejectDay) return;
  rejectDay = d;
  rejectCount = Object.create(null);
  coolUntil = Object.create(null);
  missAt = Object.create(null);
  opened = new Set();
  claimedToday = 0;
  log.debug('day rollover. day=%s', d);
}

// ── 纯函数层（单测逐条对拍）────────────────────────────────────────────
/**
 * 纯函数：报文行数组 → 306 地块并入缓存（就地改 `into`，只写自己 new 的标量对象，绝不碰报文对象本体）。
 * `pointId` 取号顺序：顶层 `id`（源码 `pointId: e.id`，306/316 等点实体行都带 id，315 例外）→ `pointId`
 *   → `m.pointId`；全缺记 0（调用方按「取不到号」跳过并告警一次，绝不猜号出网）。
 * @param {Array<object>} list 901 `pointList` / 10018 `pointInfos`
 * @param {object} into 目标缓存（键 `x_y`）
 * @param {number} nowMs Date.now() 基准（写入 atMs）
 * @returns {number} 并入条数（0 = 这批行里没有 306，调用方可不打日志）
 */
export function ingestCbBoxTiles(list, into, nowMs) {
  var n = 0;
  for (var i = 0; i < (list || []).length; i++) {
    var p = list[i];
    if (!p || Number(p.pointType) !== POINT_TYPE_BOX) continue;
    var m = p.m;
    if (!m || typeof m !== 'object') continue;
    var x = Number(p.x) | 0;
    var y = Number(p.y) | 0;
    if (!x && !y) continue;
    var rawPid = p.id != null ? p.id : p.pointId != null ? p.pointId : m.pointId;
    var pid = Number(rawPid);
    into[x + '_' + y] = {
      x: x,
      y: y,
      k: Number(p.k) || 0,
      pointId: Number.isFinite(pid) && pid > 0 ? pid : 0,
      // 按钮闸第二项：`extData.sid === UserData.ServerId`（源码 onBoxRefresh 逐字）
      sid: Number(m.sid) || 0,
      expireTime: Number(m.expireTime) || 0,
      rewardId: Number(m.rewardId) || 0,
      atMs: nowMs,
    };
    n++;
  }
  return n;
}

/**
 * 纯函数：可领清单行 → 本轮可领队列（不读模块态，闸门全部显式传参）。
 * 逐点闸序：乐观已领 → 冷却 → 当日拉黑 → 该点已有 333 在途 → 地块新鲜度 → `pointId`/`sid`/`expireTime`。
 * @param {Array<{x:number,y:number}>} rows 22005/投影行
 * @param {object} g 闸门入参
 * @param {object} [g.tiles] 306 地块缓存（`x_y` → tile）
 * @param {Set<string>|Object<string,boolean>} [g.opened] 乐观已领集
 * @param {Set<string>} [g.inflight] 本人 333 在途的落点集（`x_y`）
 * @param {number} [g.nowSec] 服务器秒（过期闸用）
 * @param {number} [g.now] Date.now() 基准（TTL/冷却用）
 * @param {number} [g.tileTtlMs] 地块 TTL 毫秒
 * @param {number} [g.curSid] 本服号（`sid` 归属闸用；<=0 = 无从校验则跳过）
 * @param {Object<string,number>} [g.coolUntil] `x_y` → 冷却到期毫秒
 * @param {Object<string,number>} [g.rejectCount] `x_y` → 连续被拒次数
 * @param {number} [g.maxReject] 达此次数当日拉黑
 * @returns {{ready:Array<object>, unknown:Array<object>, blocked:Array<{key:string,reason:string}>}}
 *   `ready`=地块在手可直接发 2213；`unknown`=没地块需定向 901 取号；`blocked`=本轮确定不领
 */
export function pickCbBoxes(rows, g) {
  var o = g || {};
  var tilesMap = o.tiles || {};
  var openedSet = o.opened || {};
  var inflight = o.inflight || new Set();
  var now = o.now == null ? Date.now() : o.now;
  var nowSec = Number(o.nowSec) || 0;
  var ttl = o.tileTtlMs == null ? TILE_TTL_MS : o.tileTtlMs;
  var curSid = Number(o.curSid) || 0;
  var cool = o.coolUntil || {};
  var rej = o.rejectCount || {};
  var maxRej = o.maxReject == null ? MAX_REJECT : o.maxReject;
  var ready = [];
  var unknown = [];
  var blocked = [];
  for (var i = 0; i < (rows || []).length; i++) {
    var r = rows[i] || {};
    var x = Number(r.x) | 0;
    var y = Number(r.y) | 0;
    if (!x && !y) continue;
    var key = x + '_' + y;
    if (openedSet.has ? openedSet.has(key) : openedSet[key]) continue;
    if ((cool[key] || 0) > now) {
      blocked.push({ key: key, reason: 'cooling' });
      continue;
    }
    if ((rej[key] || 0) >= maxRej) {
      blocked.push({ key: key, reason: 'blacklisted' });
      continue;
    }
    if (inflight.has(key)) {
      blocked.push({ key: key, reason: 'inflight' });
      continue;
    }
    var t = tilesMap[key];
    if (!t || now - t.atMs > ttl) {
      unknown.push({ key: key, x: x, y: y, k: t ? t.k : 0 });
      continue;
    }
    if (!t.pointId) {
      blocked.push({ key: key, reason: 'no-pointid' });
      continue;
    }
    if (curSid > 0 && t.sid > 0 && t.sid !== curSid) {
      blocked.push({ key: key, reason: 'other-server' });
      continue;
    }
    if (nowSec > 0 && t.expireTime > 0 && t.expireTime <= nowSec) {
      blocked.push({ key: key, reason: 'expired' });
      continue;
    }
    ready.push({
      key: key,
      x: x,
      y: y,
      k: t.k || 0,
      pointId: t.pointId,
      rewardId: t.rewardId,
      expireTime: t.expireTime,
    });
  }
  // 快到期先领；同窗口（k）的箱排在一起，一发定向 901 可顺带解掉同窗多颗
  ready.sort(function (a, b) {
    return a.expireTime - b.expireTime || a.x - b.x || a.y - b.y;
  });
  unknown.sort(function (a, b) {
    return a.k - b.k || a.x - b.x || a.y - b.y;
  });
  return { ready: ready, unknown: unknown, blocked: blocked };
}

/**
 * blocked 原因折叠成一行 `reason×n`（debug 用，保证「为什么没动」单轨可诊断，又不逐点刷屏）。
 * @param {Array<{key:string,reason:string}>} blocked pickCbBoxes 产出
 * @returns {string}
 */
function briefReasons(blocked) {
  var m = Object.create(null);
  for (var i = 0; i < blocked.length; i++) m[blocked[i].reason] = (m[blocked[i].reason] || 0) + 1;
  return (
    Object.keys(m)
      .map(function (k) {
        return k + '×' + m[k];
      })
      .join(',') || '-'
  );
}

// ── 调度 cycle ────────────────────────────────────────────────────────
const cfg = { activeMs: 20000, chainMs: 2500, idleMs: 300000, fallback: 30000 };

/**
 * 单拍择时：领成一颗就按真人连领节奏续（串行，每拍只发一条 2213）；其余按上一拍有无候选分档。
 * 在飞期间攒下的 22005（清单变化）/10018（地块到货）是权威信号，立即补一拍。
 * @returns {Promise<number>} 下拍延迟毫秒
 */
async function cycleRun() {
  await cyclePass();
  if (cycle.pending) return 0;
  if (justClaimed) return cfg.chainMs;
  return lastHadCandidate ? cfg.activeMs : cfg.idleMs;
}

const cycle = createCycle({
  log: log,
  alive: aliveFn,
  run: cycleRun,
  fallback: cfg.fallback,
});

// ── 核心 cyclePass ───────────────────────────────────────────────────
async function cyclePass() {
  justClaimed = false;
  // 1. 活动闸
  if (!gameData.cq26IsOpen()) {
    log.debug('CQ26 not open, idle.');
    lastHadCandidate = false;
    return;
  }
  // 2. 本服图闸（同 CB icon 判据第二项）：老家服≠当前服时游戏侧「可领」按钮恒灭，硬发只会白撞
  var originSid = gameData.cq26OriginServerId();
  var curSid = worldMap.serverId();
  if (originSid != null && curSid > 0 && originSid !== curSid) {
    log.debug(
      'not on origin server (origin=%d cur=%d), reward boxes hidden by icon rule.',
      originSid,
      curSid,
    );
    lastHadCandidate = false;
    return;
  }
  // 3. 数据源闸（三态：null=两路都没有 → 本拍不动作；[]=确实没有可领的箱）
  var rows = currentRows();
  if (!rows) {
    if (!noSnapshotWarned) {
      noSnapshotWarned = true;
      log.debug('no 22005 snapshot yet, skip this pass (must not read as empty).');
    }
    lastHadCandidate = false;
    return;
  }
  if (!rows.length) {
    lastHadCandidate = false;
    log.debug('no claimable cb box (22005 empty).');
    return;
  }
  // 4. 时刻闸：过期闸离不开服务器秒（拿不到就当「无从判定」跳过整拍，与 wl-chest 同口径）
  var nowSec = gameData.serverTime() | 0;
  if (nowSec <= 0) {
    log.debug('server time unavailable, skip this pass (expiry gate undecidable).');
    return;
  }
  // 5. 日界滚清
  rolloverState(nowSec);
  // 6. 名额闸：领取 = 一条真行军（333），没空槽就不出网
  if (!march.canMarch(1)) {
    lastHadCandidate = true;
    log.debug('no free march slot, skip claim.');
    return;
  }
  // 7. 并发闸：本人 333 在途数 < 配置 52001008（源码 onClickGetReward 同源）；配置读不到则不设上限，由名额闸兜底
  var inflight = new Set();
  var inflightCount = 0;
  var ms;
  try {
    ms = (await march.list({ cache: true })) || [];
  } catch (e) {
    ms = [];
  }
  if (!aliveFn()) return;
  for (var i = 0; i < ms.length; i++) {
    var mm = ms[i];
    if (!mm || mm.type !== MARCH_TYPE_CLAIM || !mm.isOccupying) continue;
    inflightCount++;
    var tx = Number(mm.target && mm.target.x) | 0;
    var ty = Number(mm.target && mm.target.y) | 0;
    if (tx || ty) inflight.add(tx + '_' + ty);
  }
  var cap = Number(gameConf.dataConfig(CFG_CONCURRENT)) || 0;
  if (cap > 0 && inflightCount >= cap) {
    lastHadCandidate = true;
    log.debug('concurrent claim cap reached (%d/%d), wait marches settle.', inflightCount, cap);
    return;
  }
  // 8. 逐点闸
  var g = {
    tiles: tiles,
    opened: opened,
    inflight: inflight,
    nowSec: nowSec,
    now: Date.now(),
    curSid: curSid,
    coolUntil: coolUntil,
    rejectCount: rejectCount,
  };
  var picked = pickCbBoxes(rows, g);
  var head = picked.ready[0] || null;
  // 队头定不出号（没有 306 地块）→ 一发定向 901 取 pointId（每拍最多一发；解出来的地块顺带覆盖同窗其它箱）
  if (!head && picked.unknown.length) {
    var target = picked.unknown[0];
    if (canProbe(target.key)) {
      var got = await probeBoxTile(target);
      if (!aliveFn()) return;
      if (got) {
        if (!got.pointId && !noPointIdWarned) {
          noPointIdWarned = true;
          log.warn(
            '306 tile has no pointId (shape drift?). box=%s — claim stays parked until the field shows up.',
            target.key,
          );
        }
        g.now = Date.now();
        picked = pickCbBoxes(rows, g);
        head = picked.ready[0] || null;
      }
    }
  }
  lastHadCandidate = !!head || picked.unknown.length > 0;
  if (!head) {
    log.debug(
      'no claimable cb box. snapshot=%d unknown=%d blocked=%d reasons=%s',
      rows.length,
      picked.unknown.length,
      picked.blocked.length,
      briefReasons(picked.blocked),
    );
    return;
  }
  if (!net) {
    log.warn('net unavailable, skip claim. box=%s', head.key);
    return;
  }
  // 9. 队头出网（sendGuarded 的在途闸等价游戏侧 checkRequestIdNoRes(2213)）
  await claimBox(head);
}

/**
 * 该点现在能不能发定向 901（在途单发 + 「上次这扇窗里没找到它」的冷却）。
 * @param {string} key `x_y`
 * @returns {boolean}
 */
function canProbe(key) {
  if (probeInFlight || !net) return false;
  // 901 是全网最大宗的只读请求，游戏自己的视口查询也在发它：在途就不撞第二发
  if (net.isSending && net.isSending(CMD_WORLD_INFO)) return false;
  return Date.now() - (missAt[key] || 0) >= MISS_COOL_MS;
}

/**
 * 以该箱坐标为窗心发一发 901，把应答里的 306 行并入地块缓存，回吐这一颗的地块。
 * 请求体与游戏「点 icon 跳图后客户端发的那发」逐键一致；22005 不带房间号，`k` 走游戏同款兜底 `k||ServerId`。
 * @param {{key:string,x:number,y:number,k:number}} c 候选（unknown 项）
 * @returns {Promise<object|null>} 地块；没查到/被闸门挡下回 null
 */
async function probeBoxTile(c) {
  probeInFlight = true;
  var r = await fetchWindow(net, c.x, c.y, {
    // 22005 不带房间号：候选自带（陈旧地块留的 k）→ 本会话学到的房间号 → 游戏同款 ServerId 兜底
    k: c.k || knownRoomK || worldMap.serverId(),
    width: PROBE_W,
    height: PROBE_H,
    viewLevel: PROBE_VIEW_LEVEL,
    marchInfo: false,
  });
  probeInFlight = false;
  if (!r.ok) {
    // 只读请求失败/被在途闸挡下：可自愈，debug 归位即可（下一拍重试），不占拒绝计数
    log.debug('%d probe failed. box=%s code=%s', CMD_WORLD_INFO, c.key, r.code);
    return null;
  }
  ingestCbBoxTiles(r.points, tiles, Date.now());
  var t = tiles[c.key];
  if (!t) {
    missAt[c.key] = Date.now();
    probeMissStreak++;
    log.debug('%d window has no cb box tile. box=%s k=%d', CMD_WORLD_INFO, c.key, c.k);
    // 连窗都取不到 306：多半是房间号猜错（22005 不带 k，只能靠 ServerId 兜底）。留一条 warn 供首跑定位，
    //   之后继续按 missAt 冷却重试，不静默空转也不刷屏。
    if (probeMissStreak === 5) {
      log.warn(
        '%d probes in a row found no 306 tile (k guess=%d, learned k=%d) — check room/spec drift.',
        probeMissStreak,
        c.k || knownRoomK || worldMap.serverId(),
        knownRoomK,
      );
    }
  } else {
    delete missAt[c.key];
    probeMissStreak = 0;
    log.debug(
      '%d resolved cb box %s → pointId=%d sid=%d expire=%d',
      CMD_WORLD_INFO,
      c.key,
      t.pointId,
      t.sid,
      t.expireTime,
    );
  }
  return t || null;
}

/**
 * 发一条 2213 并结算（每拍只调一次，串行）。
 * @param {object} c 候选（ready 项）
 * @returns {Promise<void>}
 */
async function claimBox(c) {
  var t0 = Date.now();
  var sendErr = '';
  var ret = await net.sendGuarded(
    CMD_CLAIM,
    { pointId: c.pointId },
    {
      protocol: 'sendPBV2',
      onError: function (err) {
        sendErr = (err && err.message) || String(err);
      },
    },
  );
  // 停用期间的应答不记账（乐观集已随快照失效，resume 后重读）
  if (!aliveFn()) {
    log.debug('2213 ack after pause, drop bookkeeping. box=%s', c.key);
    return;
  }
  if (ret && ret.code === CODE_NOT_SENT) {
    log.warn(
      '2213 not sent%s. box=%s pointId=%d',
      sendErr ? ' (threw: ' + sendErr + ')' : ' (in-flight gate or timeout)',
      c.key,
      c.pointId,
    );
    return;
  }
  if (!ret || !ret.ok) {
    noteReject(c, ret);
    return;
  }
  settleClaim(c, ret, Date.now() - t0);
}

/**
 * 成功结算：乐观去重 + 面板计数。权威仍以 22005（该点从清单消失）为准，乐观集只盖
 *   「应答已到、快照未回」那一窗；行车主线由 10019 自行推进，本 feat 不跟。
 * @param {object} c 候选
 * @param {object} ret Ret{ok,code,data}
 * @param {number} costMs 往返耗时
 */
function settleClaim(c, ret, costMs) {
  opened.add(c.key);
  rejectCount[c.key] = 0;
  delete coolUntil[c.key];
  claimedToday++;
  justClaimed = true;
  // 2213 应答载荷形态尚未录到（本号今天一颗都没领过），先把 data 键打出来供后续对拍，不猜奖励结构
  var d = (ret && ret.data) || {};
  log.info(
    'cb box claimed. point=%d (%d,%d) k=%d expire=%d cost=%dms dataKeys=%s',
    c.pointId,
    c.x,
    c.y,
    c.k,
    c.expireTime,
    costMs,
    Object.keys(d).join(',') || '-',
  );
}

/**
 * 业务拒绝：属可预期闸门类（目标被抢/名额打架/并发超帽），info 级不升 warn；
 * 单次留冷却自愈，连续 MAX_REJECT 次当日拉黑该点（防逐拍重发刷屏）。
 * @param {object} c 候选
 * @param {object} ret Ret{code,data}
 */
function noteReject(c, ret) {
  var n = (rejectCount[c.key] = (rejectCount[c.key] || 0) + 1);
  coolUntil[c.key] = Date.now() + REJECT_COOL_MS;
  log.info(
    '2213 rejected. box=%s pointId=%d code=%s reason=%s streak=%d%s',
    c.key,
    c.pointId,
    ret ? ret.code : 'unknown',
    rejectText(ret),
    n,
    n >= MAX_REJECT ? ' (blacklisted today)' : '',
  );
}

// ── descriptor ────────────────────────────────────────────────────────
/**
 * 面板只读读数：与 currentRows 同源，但**不写**降级告警（渲染路径不许改调度账本/日志频次）。
 * @returns {Array<{x:number,y:number}>|null}
 */
function rowsForDisplay() {
  var acl = gameData.cq26CbRewardPos();
  if (acl) return acl;
  return Array.isArray(pushPos) ? pushPos : null;
}

/**
 * 面板 defaults（无可调参数，唯一交互项是开关）。
 * @returns {object}
 */
function buildDefaults() {
  return { enabled: false };
}

/**
 * 面板 fields：单行内联状态（组卡片 inlineStatus 取第一个 type:'text' 的 get() 结果）。
 * 口径：分母只能是服务器推来的可领清单本身（22005 / 内存投影），不臆造「已领几成」。
 * @returns {object[]}
 */
function buildFields() {
  return [
    {
      key: '_cbBoxInfo',
      type: 'text',
      label: '可领',
      get: function () {
        if (!gameData.cq26IsOpen()) return '—';
        var rows = rowsForDisplay();
        if (!rows) return '—';
        if (!rows.length) return claimedToday ? '领完 ' + claimedToday : '无';
        return claimedToday
          ? '可领 ' + rows.length + ' · 已领 ' + claimedToday
          : '可领 ' + rows.length;
      },
    },
  ];
}

/**
 * toModuleCfg：面板 cfg → 运行时配置。
 * 本玩法刻意**无可调参数**（串行则一条、不扫图/不跳镜头是行为纪律，不做勾选），只吐 `enabled`；
 *   但声明本身是硬性契约：registry 的 applyFeature 对每个 reactor 功能无条件调它。
 * @param {object} c 面板合并后配置
 * @returns {{enabled:boolean}} 运行时配置（历史残留键不透传）
 */
function normalizeCfg(c) {
  return { enabled: !!(c && c.enabled) };
}

// ── 注册 ──────────────────────────────────────────────────────────────
reactor.register({
  id: FEAT_ID,
  label: '挑战白须宝箱',
  storageKey: 'pocketcc.feat.cq26_cb_chest',
  // cq26ClearBoss 为软依赖（探针注册的 cap）：投影拿不到时降级为「只信 22005 推送」，不阻断安装
  symbols: ['dataCenter', 'cq26ClearBoss?'],
  // 与 cq26 家族同口径：靠内存投影 + 定向 2213 出网，不依赖人真站在那块地里
  places: ['base', 'world'],
  kinds: ['homeland'],
  // 面板可用性：活动未开启时整卡置灰（只影响面板观感，运行期仍由 run 内的活动闸把关）
  available: () => (gameData.cq26IsOpen() ? true : { ok: false, reason: 'CQ26 印石活动未开启' }),
  // 领取是一条真行军（333），会占名额、与战斗出征抢槽 ⇒ 战斗演出模式让位（与打野/发射井同侧）
  offInCombat: true,
  defaults: buildDefaults(),
  fields: buildFields(),
  toModuleCfg: normalizeCfg,
  install: install,
  run: run,
  pause: pause,
});
