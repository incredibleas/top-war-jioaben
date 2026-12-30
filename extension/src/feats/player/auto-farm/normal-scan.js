/**
 * 普通田扫描（normal-scan）—— WORLD_SEARCH_MONSTER(906) 服务端搜索 + 应答即校验
 *
 * 为什么只搜 1~5 级：6 级田不是 906 能搜出来的普通资源点，它只由「遗迹区域刷新」邮件开出
 * （pointType 恒 38、r.itemId 如 1514/1515），故本模块 NORMAL_MAX_LEVEL=5；6 级候选一律走 lvl6-scanner。
 *
 * 优先等级高的田靠「逐级降序」保证：906 一次只按 (家族, 等级) 返回一个可采点，不带排序能力，
 * 故 pick() 从 5 级往下逐级问，首个命中即返回（旧实现固定单一等级，无法表达"优选高级田"）。
 *
 * 应答即下田前信息获取：906 应答的 point.r 自带 ownerId('0'=无主) / amount，足以判定"可下"
 * （amount 仅家图参与判定，KVK 图口径不同，见 probeLevel），不再额外发 901
 * （与机械田必须 901+1034、遗迹田必须 901 的差别见 priority.js）。
 *
 * 等级缓存（levelCache）：同一家族 3 分钟内探到的最好等级会作为下一次搜索的起点，
 * 避免「实际只有 1 级田」的行每拍白打 5 发 906；TTL 到期或失败即回退满档重探。
 *
 * 发包节奏（实测）：906 连发被服务端 cdTime 静默丢弃——间隔 ≤164ms 的 110 发 0 应答，170ms 起才通；
 * 逐档降序若零间隔连发，2/3 的包是白扔的（实录 214 发里 102 发被丢），且「没发出去」会被误当「无候选」而直接降档。
 * 故这里档间强制 SEARCH_MIN_GAP_MS、丢包补发同档（不降档），并把「服务端明确应答无点」的档位缓存，
 * 下一拍不再对已确认空档的位置白打（实录 C8S2 外圈 3 级田 78/78 全空，原生面板同样返回空）。
 *
 * 族级天花板（familyMaxLevel）：通用上界 5 是「所有族」的上界，个别族更低——实证雷神族无 4/5 级行（只到 3 级），
 * 所以逐档下探的起点要夹到该族真实上界，否则会每拍撞两次 RESOURCE 表里根本不存在的行（白循环 + 刷日志），
 * 而 pickHigher 还会多发几发等级注定不够的 906（低于下限的档探回来也要丢弃）。
 * 表未就绪时 fail-open 退回通用上界：宁可多探几档，不可因查不到表而锁死取田。
 *
 * 下沉core：906 只读发包骨架走 core/map.searchPoint，RESOURCE 表查询（groupTypeFor/resourceMeta/等级上界）走 core/resource.js；
 * 本模块只留「逐级降序 + 田专属落点谓词（ownerId/amount/taken/黑名单）」这类玩法私货。
 */
import { gameData, kvk } from '../../../core/game-api.js';
import { map } from '../../../core/map.js';
import { worldState } from '../../../core/world/state.js';
import {
  fieldGroupOf,
  groupTypeFor,
  resourceMeta,
  maxLevelForFamily,
  minLevelForFamily,
  RESOURCE_MAX_LEVEL,
  resetCache,
} from '../../../core/resource.js';
import { createLog } from '../../../core/log.js';
import { neutralClaims } from '../../../core/neutral-claims.js';

/** @type {ReturnType<typeof createLog>} 模块日志器（tag=AUTO-FARM） */
const log = createLog('AUTO-FARM');

/** @type {number} 906 搜索分类 pointType：资源 tab（1野怪/2资源/3集结/4国宝） */
const SEARCH_POINT_TYPE_RESOURCE = 2;
/** @type {number} 普通田最高可搜等级（真相下沉 core/resource.js，本模块透传供 priority 消费；6 级田只能由遗迹刷新邮件开出，906 搜不到） */
export const NORMAL_MAX_LEVEL = RESOURCE_MAX_LEVEL;
/** @type {number} 等级缓存有效期（毫秒）：过期后重新从最高档探，覆盖田被采光/新刷出的变化 */
const LEVEL_CACHE_MS = 3 * 60 * 1000;
/** @type {number} 906 最小发包间隔（毫秒）：实测 cdTime 在 ≤164ms 时静默丢弃，170ms 起可通，取 400ms 留余量 */
const SEARCH_MIN_GAP_MS = 400;
/** @type {number} 「服务端明确应答无点」的档位缓存时长（毫秒）：期间跳过该档，不再每拍白打 */
const EMPTY_LEVEL_TTL_MS = 2 * 60 * 1000;
/** @type {number} 丢包（没发出去）时同档补发次数：丢包≠无候选，降档会误判成「这档没田」 */
const DROP_RETRY = 1;

/** @type {object|null} 网络底座（promise 封装 pocketcc.net） */
var net = null;
/** @type {Object<number, {level:number, at:number}>} family → 最近探到的最好等级与时刻 */
var levelCache = {};
/** @type {Object<number, Object<number, number>>} family → level → 空档过期时刻 */
var emptyLevels = {};
/** @type {Object<number, number>} family → 上次丢包告警时刻（60s 限流，免刷屏） */
var dropWarnAt = {};

// groupTypeFor / resourceMeta 已下沉 core/resource.js（跨 feat 单一真相，mech-build 同用），
// 本模块经 import 取用，并在 normal 单例上透传 resourceMeta 供 index/priority 消费。

/**
 * 此刻是否站在 KVK 图上（地图轴，判据与 index.onKvkMap 同源）：
 * 906/901 应答的 r.amount 只在**家图**是「剩余储量」口径，KVK 图不是（见 probeLevel 落点谓词）。
 * @returns {boolean}
 */
function onKvkMapNow() {
  try {
    var mk = worldState.mapKind();
    return (
      mk === worldState.KIND.kvk_c4 ||
      mk === worldState.KIND.kvk_c8 ||
      mk === worldState.KIND.kvk_c8s2
    );
  } catch (e) {
    return false;
  }
}

/**
 * 单级 906 搜索：命中即可采点（ownerId==='0'；家图再加 amount>0），否则 null。
 * 三态必须由调用方分辨，否则「没发出去」会被当成「这档没田」：
 *   tried=false 该档表里没有行（零发包，可预期）；sent=false 连发被 cdTime/isSending 丢掉；
 *   answered=true && !hasRaw 服务端明确应答无点（这一档现在真没田）。
 * 并发门（isSending）命中即视为本轮没发出去（下拍再试），不排队。
 * @param {number} family 资源家族编码
 * @param {number} level 目标等级
 * @param {Set<string>} taken 本轮已占/已派点键
 * @param {function(string):boolean} isBlocked 坐标是否在黑名单
 * @returns {Promise<{point:{x:number,y:number,level:number,itemId:number}|null, tried:boolean, sent:boolean, answered:boolean, hasRaw:boolean}>}
 *   point.itemId 即 RESOURCE 行 id（田位身份线索，记账本供反查）；hasRaw=服务端回了点（哪怕随后被业务谓词否掉）
 */
async function probeLevel(family, level, taken, isBlocked) {
  var out = { point: null, tried: false, sent: false, answered: false, hasRaw: false };
  // 双轴换算：family 是面板家族码（1 油/5 粮/7 金），906 的 groupType 要的是田组码
  // （floor(itemId/100)：1 金/5 油/7 粮）——不换算会把「粮食」任务派去采石油田（实录实证）。
  var gid = groupTypeFor(fieldGroupOf(family), level);
  if (!gid) {
    // 该族这一级在 RESOURCE 表里没有行（如雷神 4/5 级）：没发包、可预期分支，故留 debug；
    // 起搜档已由 familyMaxLevel 夹住族上界，这条只在「表中途就绪/逐档越界」时当哨兵用
    log.debug('no RESOURCE row for family=%d level=%d, skip normal search.', family, level);
    return out;
  }
  if (!net) return out;
  out.tried = true;
  // 906 只读骨架（isSending 门 / 异常吞掉 / 取点）下沉 map.searchPoint；本处只留田专属业务谓词
  var res = await map.searchPoint(net, {
    minLevel: level,
    maxLevel: level,
    groupType: gid,
    pointType: SEARCH_POINT_TYPE_RESOURCE,
  });
  out.sent = !!res.sent;
  out.answered = !!(res.ok && res.sent);
  var pt = res.point;
  if (!pt) return out;
  out.hasRaw = true;
  var key = (pt.x | 0) + ',' + (pt.y | 0);
  if (isBlocked && isBlocked(key)) return out;
  if (taken && taken.has(key)) {
    log.debug('point occupied by my march(856), skip. normal x=%d y=%d', pt.x | 0, pt.y | 0);
    return out;
  }
  if (neutralClaims.claimed(pt.x | 0, pt.y | 0)) {
    // 中立区采集（kvkGather）或本 feat 已登记在途：同一地块不重复派队
    log.debug('point claimed in flight, skip. normal x=%d y=%d', pt.x | 0, pt.y | 0);
    return out;
  }
  var r = pt.r || {};
  if (r.ownerId != null && String(r.ownerId) !== '0') return out;
  // amount 分图口径（实录 dashcam-rec-20261230T110352 实证）：家图 amount=剩余储量，>0 才可下；
  // KVK 图上它不是储量口径——C8 的 1205 点恒 "0.0" 但手动 902 采集被服务端受理，kvkGather 同图无 amount 闸实机可采。
  // 照家图谓词会把 KVK 普通田全杀光，「先装配后找田」退化成每拍 897/898 churn（用户 20261230 反馈实证）。
  if (!onKvkMapNow() && (Number(r.amount) || 0) <= 0) return out;
  out.point = { x: pt.x | 0, y: pt.y | 0, level: level, itemId: gid };
  return out;
}

/** @param {number} ms @returns {Promise<void>} 发包间最小间隔 */
function sleep(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

/** @param {number} family @param {number} level @returns {boolean} 该档是否仍在「已确认空档」有效期内 */
function isEmptyLevel(family, level) {
  var m = emptyLevels[family];
  var until = m && m[level];
  return until ? Date.now() < until : false;
}

/** 标记该档为「服务端明确无点」，到期后自动重探（只用 answered && !hasRaw 的应答作依据） */
function markEmptyLevel(family, level) {
  var m = emptyLevels[family] || (emptyLevels[family] = {});
  m[level] = Date.now() + EMPTY_LEVEL_TTL_MS;
}

/** @param {number} family @param {number} level 命中后清掉该档的空档标记（田是刷新的） */
function clearEmptyLevel(family, level) {
  var m = emptyLevels[family];
  if (m) delete m[level];
}

/**
 * 本轮发包摘要：一条 debug 交代「探了哪几档、发了几发、丢了几发、跳了几档」，
 * 丢包额外 info 告警（同族 60s 限流）——连发丢包曾表现为「下田间隔很长」却毫无日志。
 * @param {{family:number, lo:number, hi:number, probe:number, sent:number, drop:number, empty:number, skip:number}} stat
 * @param {number} hit 命中等级（0=未命中）
 */
function reportSearchStat(stat, hit) {
  if (!stat.probe && !stat.skip) return;
  log.debug(
    '906 family=%d range=%d..%d probe=%d sent=%d drop=%d empty=%d skip=%d hit=%d',
    stat.family,
    stat.lo,
    stat.hi,
    stat.probe,
    stat.sent,
    stat.drop,
    stat.empty,
    stat.skip,
    hit | 0,
  );
  if (!stat.drop) return;
  var now = Date.now();
  if (now - (dropWarnAt[stat.family] || 0) < 60000) return;
  dropWarnAt[stat.family] = now;
  log.info(
    '906 dropped %d/%d for family=%d (cdTime), retried same level instead of downgrading.',
    stat.drop,
    stat.probe,
    stat.family,
  );
}

/**
 * 该族在本模块可用范围内的最高等级（零发包查表）：
 * 本服表未就绪/无行时 fail-open 回通用上界；KVK 下最高等级由当前形态可见行决定，无可见行一律回 0（fail-closed 零发包）。
 * 这里的 KVK 判据是**赛季轴不是地图轴**：RESOURCE.is_visible 由服务端类型决定（与游戏 getNowIsVisible 同源），
 * 回本服图也照样是这套可见口径，换成地图门反而会和表口径打架。
 * @param {number} family 资源家族编码
 * @returns {number}
 */
function familyMaxLevel(family) {
  var m = maxLevelForFamily(family);
  if (m > 0) return Math.min(NORMAL_MAX_LEVEL, m);
  try {
    if (kvk.isKVK() || kvk.isC4() || kvk.isC8() || kvk.isC8S2()) return 0;
  } catch (e) {}
  return NORMAL_MAX_LEVEL;
}

/**
 * 逐级降序搜索（[fromLevel → toLevel] 两端含）：首个命中即返回，并刷新该家族的等级缓存。
 * 起点自动夹到族级天花板（见 familyMaxLevel），KVK 下再受最低等级门槛（minLevelForFamily，1029 未加载为 6 阻断）约束，
 * 所以雷神族不会再从 5 档起撞空行，KVK 不可用族/门槛未就绪时零发包。
 * @param {number} family 资源家族编码
 * @param {number} fromLevel 起始等级（高，含）
 * @param {number} toLevel 终止等级（低，含；<1 归 1）
 * @param {Set<string>} taken 本轮已占用点键
 * @param {function(string):boolean} isBlocked 坐标黑名单判定
 * @returns {Promise<{x:number,y:number,level:number}|null>}
 */
async function searchDown(family, fromLevel, toLevel, taken, isBlocked) {
  var hi = Math.min(familyMaxLevel(family), fromLevel | 0);
  if (hi <= 0) return null;
  var lo = Math.max(1, toLevel | 0, minLevelForFamily(family));
  if (lo > hi) return null;
  var stat = { family: family, lo: lo, hi: hi, probe: 0, sent: 0, drop: 0, empty: 0, skip: 0 };
  var paced = false; // 是否已经发过包（第一个包不受间隔约束）
  for (var lv = hi; lv >= lo; lv--) {
    // 已确认空档只跳「比最低档高」的那些：最低档必须每拍实探，否则整族永远拿不到田
    if (lv > lo && isEmptyLevel(family, lv)) {
      stat.skip++;
      continue;
    }
    if (paced) await sleep(SEARCH_MIN_GAP_MS);
    paced = true;
    var r = await probeLevel(family, lv, taken, isBlocked);
    if (r.tried) stat.probe++;
    if (r.tried && !r.sent && DROP_RETRY) {
      // 没发出去（cdTime 丢弃）≠ 这档没田：补一发同档，绝不因此降档
      await sleep(SEARCH_MIN_GAP_MS);
      stat.probe++;
      r = await probeLevel(family, lv, taken, isBlocked);
    }
    if (r.sent) stat.sent++;
    else if (r.tried) stat.drop++;
    if (r.point) {
      levelCache[family] = { level: lv, at: Date.now() };
      clearEmptyLevel(family, lv);
      reportSearchStat(stat, lv);
      return r.point;
    }
    if (r.answered && !r.hasRaw) {
      markEmptyLevel(family, lv);
      stat.empty++;
    }
  }
  reportSearchStat(stat, 0);
  return null;
}

/** @returns {number} 本家族本次搜索的起点等级（缓存未过期且落在 [最低门槛, 最高可见等级] 内用缓存值，否则满档） */
function startLevel(family) {
  var hi = familyMaxLevel(family);
  if (hi <= 0) return 0;
  var lo = Math.max(1, minLevelForFamily(family));
  if (lo > hi) return 0;
  var c = levelCache[family];
  if (!c) return hi;
  if (Date.now() - (c.at || 0) > LEVEL_CACHE_MS) return hi;
  var lv = c.level | 0;
  if (lv < lo || lv > hi) return hi;
  return lv;
}

/**
 * 普通田候选（按等级从高到低取第一个可下的）。
 * @param {number} family 资源家族编码
 * @param {Set<string>} taken 本轮已占用/已派点键
 * @param {function(string):boolean} isBlocked 坐标黑名单判定
 * @returns {Promise<{x:number,y:number,level:number}|null>}
 */
function pick(family, taken, isBlocked) {
  return searchDown(family, startLevel(family), 1, taken, isBlocked);
}

/**
 * 只找「严格高于 aboveLevel」的普通田（升级抢田专用）：逐级降序、不读缓存起点，
 * 但只探 (aboveLevel, 族上界] 这些档——低于下限的档探回来也会因「不够高」丢弃，白掷 906。
 * 代价是每次最多 (族上界−aboveLevel) 发 906（金/油/粮最多 5−above，雷神封顶 3）；
 * 调用方（priority.findUpgrade）已按「当前也是普通田 + 每行 5 分钟一次 + 单拍最多 1 行」限流。
 * @param {number} family 资源家族编码
 * @param {number} aboveLevel 当前田等级（返回值必 > 该值）
 * @param {Set<string>} taken 本轮已占用/已派点键
 * @param {function(string):boolean} isBlocked 坐标黑名单判定
 * @returns {Promise<{x:number,y:number,level:number}|null>}
 */
function pickHigher(family, aboveLevel, taken, isBlocked) {
  var above = aboveLevel | 0;
  var hi = familyMaxLevel(family);
  if (hi <= 0) return Promise.resolve(null);
  if (above >= hi) return Promise.resolve(null); // 该族已顶格（雷神普通田 3 级封顶）：零发包直回
  return searchDown(family, hi, above + 1, taken, isBlocked);
}

/** @param {object} n 网络底座（ctx.net） */
function install(n) {
  net = n;
}

/** 清空模块态（run 复位：缓存是页面级优化，跨会话不保留） */
function reset() {
  resetCache();
  levelCache = {};
  emptyLevels = {};
  dropWarnAt = {};
}

/** @returns {number} 本服服务器时间（秒；读不到 0，本模块不依赖它，仅供诊断） */
function serverNow() {
  return gameData.serverTime() || 0;
}

/** 普通田扫描单例 */
export const normal = {
  install,
  reset,
  pick,
  pickHigher,
  familyMaxLevel,
  resourceMeta,
  serverNow,
};
