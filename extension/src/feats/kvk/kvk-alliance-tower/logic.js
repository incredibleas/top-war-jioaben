/**
 * KVK 赛季 · 堡垒电站（kvkAllianceTower）纯逻辑层：无 core / DOM / 定时器依赖，异常 fail-closed。
 * 设计口径见 extension/docs/feat-kvk-season-c4-c8.md §3.2；本文件只做配置归一、1453 解析/过滤/排序、
 * 856 占用与去重、Battle 计划裁剪与拒因判断，不写本地配额、不解析推送载荷业务字段。
 */
import {
  CHAT_TEMPLATE_KVK_ALLIANCE_PLACE,
  DEFAULT_FORCE_CAPACITY,
  ERR_HERO_BUSY,
  ERR_MARCH_RATE_CONTROL,
  MARCH_TYPE_TO_KVK_ALLIANCE_BUILD,
  SAFETY_MARGIN_SEC,
  TOWER_PENDING_TTL_MS,
  TOWER_WATCH_MS,
} from './constants.js';

export const PRESET_MAX = 8;
export const MAX_TEAMS_MAX = 20;
export const MARCH_STATE_MARCHING = 1;
export const MARCH_STATE_RETURNING = 3;
export const MARCH_STATE_ARRIVED_HOME = 4;

/**
 * 解析系统聊天消息模板 key（同游戏 newChatInfoData.UpdateData：\x1e key \x1e args，回退 | 分隔）。
 * 仅识别 fu === '-1' 的系统消息；非对象/非系统消息/缺失模板返回 ''。
 */
export function chatSystemTemplateKey(raw) {
  if (!raw || typeof raw !== 'object') return '';
  var fu = raw.fu != null ? String(raw.fu) : '';
  if (fu !== '-1') return '';
  var m = raw.m != null ? raw.m : raw.content;
  if (typeof m !== 'string' || !m) return '';
  var seg = m.split('\x1e');
  if (seg.length > 1) return seg[1] || '';
  return m.split('|')[0] || '';
}

/** 联盟聊天放置推送：电力站/联盟堡垒放置系统消息（key=kvk_alliance_info_001） */
export function isTowerPlaceChatPush(raw) {
  return chatSystemTemplateKey(raw) === CHAT_TEMPLATE_KVK_ALLIANCE_PLACE;
}

/** 有限数字（拒绝 null/undefined/boolean/空串/对象/数组），否则 null */
export function toFiniteNumber(v) {
  if (typeof v !== 'number' && typeof v !== 'string') return null;
  if (typeof v === 'string' && v.trim() === '') return null;
  var n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function keyOf(v) {
  if (v == null || typeof v === 'boolean') return null;
  if (typeof v !== 'number' && typeof v !== 'string') return null;
  if (typeof v === 'number' && !Number.isFinite(v)) return null;
  var s = String(v).trim();
  return s || null;
}

function sameKey(a, b) {
  var ka = keyOf(a);
  if (!ka) return false;
  var kb = keyOf(b);
  return !!kb && ka === kb;
}

export function clampMaxTeams(v) {
  var n = toFiniteNumber(v);
  if (n == null) return 1;
  n = Math.floor(n);
  if (n < 1) return 1;
  if (n > MAX_TEAMS_MAX) return MAX_TEAMS_MAX;
  return n;
}

export function normalizeTeam(v) {
  if (!Array.isArray(v)) return [];
  var set = {};
  for (var i = 0; i < v.length; i++) {
    var n = toFiniteNumber(v[i]);
    if (n == null) continue;
    n = Math.floor(n);
    if (n < 1 || n > PRESET_MAX) continue;
    set[n] = true;
  }
  return Object.keys(set)
    .map(function (k) {
      return Number(k);
    })
    .sort(function (a, b) {
      return a - b;
    });
}

export function buildDefaults() {
  return {
    enabled: false,
    mode: 'preset',
    maxTeams: 1,
    team: [],
    prior: 0,
    more: true,
  };
}

/**
 * 配置归一：严格输出 6 键，丢弃历史占位 time/replenish/recallFarm 等；切换模式保留另一模式已填字段。
 * 无本地次数/每日建造上限配置，无 replenish；不查 5151 配额。
 */
export function normalizeCfg(cfg) {
  var raw = cfg && typeof cfg === 'object' ? cfg : {};
  var mode = raw.mode === 'single' ? 'single' : 'preset';
  var prior = toFiniteNumber(raw.prior) === 1 ? 1 : 0;
  var more = raw.more === undefined || raw.more === null ? true : !!raw.more;
  return {
    enabled: !!raw.enabled,
    mode: mode,
    maxTeams: clampMaxTeams(raw.maxTeams),
    team: normalizeTeam(raw.team),
    prior: prior,
    more: more,
  };
}

/** KVK 赛季展示：与 M0/M1 状态行同口径，异常/未开启/无形态回 '—' */
export function kvkSeasonText(k) {
  try {
    if (!k || typeof k.isKVK !== 'function' || !k.isKVK()) return '—';
    var name = typeof k.formName === 'function' ? k.formName() : '';
    if (!name) return '—';
    var season = typeof k.seasonId === 'function' ? k.seasonId() : 0;
    return season ? name + ' · 第 ' + season + ' 季' : name;
  } catch (e) {
    return '—';
  }
}

/** 可入驻电站数量展示：未读回/非法 '—'，否则 N 座 */
export function formatTowerCount(count) {
  var n = toFiniteNumber(count);
  if (n == null || n < 0) return '—';
  return Math.floor(n) + ' 座';
}

/** 运行状态展示：与 M1 同口径 */
export function formatRunningStatus(opt) {
  var o = opt || {};
  if (!o.enabled) return '已停用';
  if (!o.liveReady) return '待实机校准 · 不发包';
  if (o.reason === 'not-on-kvk-map') return '已切离 KVK 地图 · 待命';
  if (o.reason === 'kvk-off') return '非 KVK 赛季';
  if (Number.isFinite(o.wakeAt) && Number.isFinite(o.now) && o.wakeAt > o.now) {
    return '运行中 · 下一拍 ' + Math.ceil((o.wakeAt - o.now) / 1000) + 's';
  }
  return '运行中';
}

function parseMaybeJson(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'string') {
    try {
      return JSON.parse(v);
    } catch (e) {
      return null;
    }
  }
  if (typeof v === 'object') return v;
  return null;
}

/**
 * 解析 1453 KVK_ALLIANCE_BUILDING 应答：直接对象含数组 list，或 JSON 串 / {data:...} 一层包装。
 * list 仅做浅拷贝；缺数组/畸形 fail-closed 返回 null。
 */
export function parseTowerList(raw) {
  var obj = parseMaybeJson(raw);
  if (
    obj &&
    typeof obj === 'object' &&
    !Array.isArray(obj) &&
    !Array.isArray(obj.list) &&
    obj.data !== undefined
  ) {
    obj = parseMaybeJson(obj.data);
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || !Array.isArray(obj.list))
    return null;
  return obj.list.slice();
}

/**
 * 从 kvk_building 表按当前赛季 + bid 唯一匹配容量/build_type；严格 season_id，
 * 缺行/多行/非法容量回退 1200（源码 maxNum = force_capacity || 1200）。
 */
export function buildingInfo(rows, seasonId, bid) {
  var fallback = { capacity: DEFAULT_FORCE_CAPACITY, buildType: null };
  if (!Array.isArray(rows) || seasonId == null || typeof seasonId === 'boolean') return fallback;
  if (!keyOf(bid)) return fallback;
  var hits = [];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    if (row.season_id !== seasonId) continue;
    if (!(sameKey(row.id, bid) || sameKey(row.bid, bid))) continue;
    hits.push(row);
  }
  if (hits.length !== 1) return fallback;
  var cap = toFiniteNumber(hits[0].force_capacity);
  if (cap == null || cap <= 0) return fallback;
  var bt = toFiniteNumber(hits[0].build_type);
  return {
    capacity: Math.floor(cap),
    buildType: bt == null ? null : bt,
  };
}

function parseCoordValue(v) {
  var obj = parseMaybeJson(v);
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    var x = toFiniteNumber(obj.x);
    var y = toFiniteNumber(obj.y);
    if (x != null && y != null && x > 0 && y > 0) return { x: x, y: y };
  }
  if (typeof v === 'string') {
    var m = v.trim().match(/^(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)$/);
    if (m) {
      var sx = Number(m[1]);
      var sy = Number(m[2]);
      if (Number.isFinite(sx) && Number.isFinite(sy) && sx > 0 && sy > 0) return { x: sx, y: sy };
    }
  }
  return null;
}

/** 世界坐标：有效 finite 且 >0，否则 null */
export function normalizePos(pos) {
  return parseCoordValue(pos);
}

/** 1453 行坐标：优先 pt（对象/JSON 串/"x,y"），回退 x/y；无法解析回 null，不猜 */
export function towerCoord(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  var pt = parseCoordValue(row.pt);
  if (pt) return pt;
  var x = toFiniteNumber(row.x);
  var y = toFiniteNumber(row.y);
  if (x != null && y != null && x > 0 && y > 0) return { x: x, y: y };
  return null;
}

/**
 * 候选站过滤（按已批准设计）：st === 2 && army_size < force_capacity && b_end - ServerTime > margin，
 * 余量 <= 0 跳过，坐标/ID 缺失跳过；st2 仅诊断不入闸。
 * 注意：静态源码里 st==2 是 Building、CanGarrison=3 才可入驻，2026-12-24 实机尚未校准；
 * 当前严格实现设计口径 st===2，待实机确认后修订（不伪造已验证）。
 */
export function buildCandidates(rows, opt) {
  if (!Array.isArray(rows)) return [];
  var o = opt && typeof opt === 'object' ? opt : {};
  var serverTime = toFiniteNumber(o.serverTime);
  if (serverTime == null || serverTime <= 0) return [];
  var margin = toFiniteNumber(o.marginSec);
  if (margin == null || margin < 0) margin = SAFETY_MARGIN_SEC;
  var seasonId = o.seasonId;
  var buildingRows = Array.isArray(o.buildingRows) ? o.buildingRows : null;
  var seen = {};
  var out = [];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    var st = toFiniteNumber(row.st);
    if (st !== 2) continue;
    var armySize = toFiniteNumber(row.army_size);
    if (armySize == null || armySize < 0) continue;
    var bEnd = toFiniteNumber(row.b_end);
    if (bEnd == null || !(bEnd - serverTime > margin)) continue;
    var idKey = keyOf(row.id);
    if (!idKey || seen[idKey]) continue;
    var info = buildingInfo(buildingRows, seasonId, row.bid);
    var remaining = info.capacity - armySize;
    if (!(remaining > 0)) continue;
    var coord = towerCoord(row);
    if (!coord) continue;
    seen[idKey] = true;
    out.push({
      id: row.id,
      bid: row.bid == null ? null : row.bid,
      st: 2,
      st2: toFiniteNumber(row.st2),
      bEnd: bEnd,
      armySize: armySize,
      capacity: info.capacity,
      remaining: remaining,
      buildType: info.buildType,
      x: coord.x,
      y: coord.y,
    });
  }
  return out;
}

function distSq(c, pos) {
  if (!c || !pos) return null;
  var x = toFiniteNumber(c.x);
  var y = toFiniteNumber(c.y);
  if (x == null || y == null) return null;
  var dx = x - pos.x;
  var dy = y - pos.y;
  return dx * dx + dy * dy;
}

/**
 * 候选站排序：prior=1 且玩家坐标可读时距离升序（tie bEnd 降序、id 升序、原索引）；
 * 否则 bEnd 降序（tie id 升序、原索引）；不修改入参，不依赖 sort 稳定性。
 */
export function sortCandidates(list, prior, playerPos) {
  if (!Array.isArray(list)) return [];
  var pos = normalizePos(playerPos);
  var useDist = toFiniteNumber(prior) === 1 && pos != null;
  var items = list.map(function (c, idx) {
    return { c: c, idx: idx, dist: useDist ? distSq(c, pos) : null };
  });
  items.sort(function (a, b) {
    if (useDist) {
      var da = a.dist;
      var db = b.dist;
      if (da != null && db != null && da !== db) return da - db;
      if (da == null && db != null) return 1;
      if (da != null && db == null) return -1;
    }
    var ba = a.c ? toFiniteNumber(a.c.bEnd) : null;
    var bb = b.c ? toFiniteNumber(b.c.bEnd) : null;
    if (ba != null && bb != null && ba !== bb) return bb - ba;
    if (ba == null && bb != null) return 1;
    if (ba != null && bb == null) return -1;
    var ia = a.c ? String(a.c.id) : '';
    var ib = b.c ? String(b.c.id) : '';
    if (ia < ib) return -1;
    if (ia > ib) return 1;
    return a.idx - b.idx;
  });
  return items.map(function (it) {
    return it.c;
  });
}

export function isTowerMarch(m, marchType) {
  if (!m || typeof m !== 'object') return false;
  var mt = toFiniteNumber(marchType);
  if (mt == null) mt = MARCH_TYPE_TO_KVK_ALLIANCE_BUILD;
  return toFiniteNumber(m.type) === mt;
}

/** 与 core March.isOccupying 同口径：state 3 返程 / 4 到家不算占用；state 1/2 等算占用 */
export function isMarchOccupying(m) {
  if (!m || typeof m !== 'object') return false;
  if (typeof m.isOccupying === 'boolean') return m.isOccupying;
  var st = toFiniteNumber(m.state);
  return st !== MARCH_STATE_RETURNING && st !== MARCH_STATE_ARRIVED_HOME;
}

export function isTowerInFlight(m, marchType) {
  if (!isTowerMarch(m, marchType)) return false;
  return toFiniteNumber(m.state) === MARCH_STATE_MARCHING;
}

export function towerAtTarget(m, x, y) {
  if (!m || typeof m !== 'object') return false;
  var t = m.target;
  if (!t || typeof t !== 'object') return false;
  var tx = toFiniteNumber(x);
  var ty = toFiniteNumber(y);
  if (tx == null || ty == null) return false;
  return toFiniteNumber(t.x) === tx && toFiniteNumber(t.y) === ty;
}

export function countTowerOccupancy(marches, marchType) {
  if (!Array.isArray(marches)) return 0;
  var mt = toFiniteNumber(marchType);
  if (mt == null) mt = MARCH_TYPE_TO_KVK_ALLIANCE_BUILD;
  var n = 0;
  for (var i = 0; i < marches.length; i++) {
    if (isTowerMarch(marches[i], mt) && isMarchOccupying(marches[i])) n++;
  }
  return n;
}

export function countTowerOccupancyAt(marches, x, y, marchType) {
  if (!Array.isArray(marches)) return 0;
  var mt = toFiniteNumber(marchType);
  if (mt == null) mt = MARCH_TYPE_TO_KVK_ALLIANCE_BUILD;
  var n = 0;
  for (var i = 0; i < marches.length; i++) {
    var m = marches[i];
    if (isTowerMarch(m, mt) && isMarchOccupying(m) && towerAtTarget(m, x, y)) n++;
  }
  return n;
}

export function hasTowerInFlightAt(marches, x, y, marchType) {
  if (!Array.isArray(marches)) return false;
  var mt = toFiniteNumber(marchType);
  if (mt == null) mt = MARCH_TYPE_TO_KVK_ALLIANCE_BUILD;
  for (var i = 0; i < marches.length; i++) {
    var m = marches[i];
    if (isTowerMarch(m, mt) && isTowerInFlight(m, mt) && towerAtTarget(m, x, y)) return true;
  }
  return false;
}

export function hasTowerOccupyingAt(marches, x, y, marchType) {
  if (!Array.isArray(marches)) return false;
  var mt = toFiniteNumber(marchType);
  if (mt == null) mt = MARCH_TYPE_TO_KVK_ALLIANCE_BUILD;
  for (var i = 0; i < marches.length; i++) {
    var m = marches[i];
    if (isTowerMarch(m, mt) && isMarchOccupying(m) && towerAtTarget(m, x, y)) return true;
  }
  return false;
}

export function countPendingAt(pending, x, y) {
  if (!Array.isArray(pending) || !pending.length) return 0;
  var tx = toFiniteNumber(x);
  var ty = toFiniteNumber(y);
  if (tx == null || ty == null) return 0;
  var n = 0;
  for (var i = 0; i < pending.length; i++) {
    var p = pending[i];
    if (!p || typeof p !== 'object') continue;
    if (toFiniteNumber(p.x) === tx && toFiniteNumber(p.y) === ty) n++;
  }
  return n;
}

export function pendingTroopsAt(pending, x, y) {
  if (!Array.isArray(pending) || !pending.length) return 0;
  var tx = toFiniteNumber(x);
  var ty = toFiniteNumber(y);
  if (tx == null || ty == null) return 0;
  var n = 0;
  for (var i = 0; i < pending.length; i++) {
    var p = pending[i];
    if (!p || typeof p !== 'object') continue;
    if (toFiniteNumber(p.x) !== tx || toFiniteNumber(p.y) !== ty) continue;
    var tr = toFiniteNumber(p.troops);
    if (tr != null && tr > 0) n += tr;
  }
  return n;
}

export function pendingAt(pending, x, y) {
  return countPendingAt(pending, x, y) > 0;
}

/**
 * 待确认占位结算（纯函数，不改入参）：TTL 过期丢弃；856 观察到的同站已占用数 > 发兵前基数
 * 视为已确认并移除；多条 pending 各自对比基数，不递减 observed。
 */
export function reconcilePending(pending, marches, now, ttlMs) {
  if (!Array.isArray(pending) || !pending.length) return [];
  var ttl = toFiniteNumber(ttlMs);
  if (ttl == null || ttl <= 0) ttl = TOWER_PENDING_TTL_MS;
  var nowN = toFiniteNumber(now);
  var out = [];
  for (var i = 0; i < pending.length; i++) {
    var p = pending[i];
    if (!p || typeof p !== 'object') continue;
    var px = toFiniteNumber(p.x);
    var py = toFiniteNumber(p.y);
    var pat = toFiniteNumber(p.at);
    var pbase = toFiniteNumber(p.baseObserved);
    if (px == null || py == null || pat == null || pbase == null) continue;
    if (nowN != null && nowN - pat > ttl) continue;
    var observed = countTowerOccupancyAt(marches, px, py, MARCH_TYPE_TO_KVK_ALLIANCE_BUILD);
    if (observed > pbase) continue;
    out.push(p);
  }
  return out;
}

/**
 * 原始扫描容量图（不做 st/b_end/余量过滤）：towerId → 服务端剩余容量（capacity − army_size，可为 0/负）。
 * 供弹回结算对照「派兵时余量 vs 当前余量」；被候选过滤掉的满容站在这里仍要可见。
 * 行缺 id/缺容量按行跳过；rows 非数组回空 Map。
 */
export function buildScanMap(rows, opt) {
  var map = new Map();
  if (!Array.isArray(rows)) return map;
  var o = opt && typeof opt === 'object' ? opt : {};
  var seasonId = o.seasonId;
  var buildingRows = Array.isArray(o.buildingRows) ? o.buildingRows : null;
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    var idKey = keyOf(row.id);
    if (!idKey) continue;
    var armySize = toFiniteNumber(row.army_size);
    if (armySize == null || armySize < 0) continue;
    var info = buildingInfo(buildingRows, seasonId, row.bid);
    map.set(idKey, info.capacity - armySize);
  }
  return map;
}

/** 行军是否已到站（type 命中 + state=2，与 isMarchOccupying 同口径、不含在途 state=1） */
export function hasTowerArrivedAt(marches, x, y, marchType) {
  if (!Array.isArray(marches)) return false;
  var mt = toFiniteNumber(marchType);
  if (mt == null) mt = MARCH_TYPE_TO_KVK_ALLIANCE_BUILD;
  for (var i = 0; i < marches.length; i++) {
    var m = marches[i];
    if (!isTowerMarch(m, mt) || !towerAtTarget(m, x, y)) continue;
    if (toFiniteNumber(m.state) === 2) return true;
  }
  return false;
}

/**
 * 弹回结算（纯函数，不改入参）：watched 派兵记录「到达后被服务端拒收/立即弹回」的判据收敛。
 * 每条 watched（需带 towerId + serverRemaining + at）按序判定：
 *   - 该站当前余量 < 派兵时余量 → 丢弃不计弹回（army_size 实时计在途，服务端已接收）；
 *   - 同坐标仍有在途（state=1）或已到站（state=2）→ kept（还在路上/已入驻，不下结论）；
 *   - 同坐标出现返程/到家（state=3/4）且余量未降 → bounced（到达后被弹回的铁证）；
 *   - 超观察窗且余量未降 → bounced（满员拒收：余量恒不降）；
 *   - 超观察窗但缺派兵时基线或站点已从扫描图消失 → 丢弃不计（无法归因，不误伤）。
 * 返回 {kept, bounced}：kept = 继续观察的记录；bounced = 判为弹回的记录（含 towerId）。
 */
export function settlePendingBounces(watched, marches, scanMap, now, watchTtlMs) {
  var kept = [];
  var bounced = [];
  if (!Array.isArray(watched) || !watched.length) return { kept: kept, bounced: bounced };
  var ttl = toFiniteNumber(watchTtlMs);
  if (ttl == null || ttl <= 0) ttl = TOWER_WATCH_MS;
  var nowN = toFiniteNumber(now);
  var map = scanMap instanceof Map ? scanMap : null;
  for (var i = 0; i < watched.length; i++) {
    var p = watched[i];
    if (!p || typeof p !== 'object') continue;
    var px = toFiniteNumber(p.x);
    var py = toFiniteNumber(p.y);
    if (px == null || py == null) continue;
    var srv = toFiniteNumber(p.serverRemaining);
    var cur = null;
    if (map) {
      var idKey = keyOf(p.towerId);
      cur = idKey ? map.get(idKey) : null;
    }
    if (srv != null && cur != null && cur < srv) continue;
    if (hasTowerInFlightAt(marches, px, py, MARCH_TYPE_TO_KVK_ALLIANCE_BUILD)) {
      kept.push(p);
      continue;
    }
    if (hasTowerArrivedAt(marches, px, py, MARCH_TYPE_TO_KVK_ALLIANCE_BUILD)) {
      kept.push(p);
      continue;
    }
    if (
      hasTowerReturningAt(marches, px, py, MARCH_TYPE_TO_KVK_ALLIANCE_BUILD) ||
      hasTowerAtHomeAt(marches, px, py, MARCH_TYPE_TO_KVK_ALLIANCE_BUILD)
    ) {
      bounced.push(p);
      continue;
    }
    var at = toFiniteNumber(p.at);
    var overTtl = nowN != null && at != null && nowN - at > ttl;
    if (!overTtl) {
      kept.push(p);
      continue;
    }
    if (srv == null || cur == null) continue;
    bounced.push(p);
  }
  return { kept: kept, bounced: bounced };
}

function hasTowerReturningAt(marches, x, y, marchType) {
  return towerMarchWithStateAt(marches, x, y, marchType, MARCH_STATE_RETURNING);
}

function hasTowerAtHomeAt(marches, x, y, marchType) {
  return towerMarchWithStateAt(marches, x, y, marchType, MARCH_STATE_ARRIVED_HOME);
}

function towerMarchWithStateAt(marches, x, y, marchType, state) {
  if (!Array.isArray(marches)) return false;
  for (var i = 0; i < marches.length; i++) {
    var m = marches[i];
    if (isTowerMarch(m, marchType) && towerAtTarget(m, x, y) && toFiniteNumber(m.state) === state) {
      return true;
    }
  }
  return false;
}

/**
 * 站点弹回冷却表（纯函数操作，返回新表不改入参）：
 * recordTowerBounce 累计弹回次数并记录最近时刻；达阈值时 towerCooldownActive 判定冷却中。
 * 键 = String(towerId)；表项 {count:number, last:number}。
 */
export function recordTowerBounce(cooldowns, towerId, now) {
  var idKey = keyOf(towerId);
  if (!idKey) return cooldowns || {};
  var nowN = toFiniteNumber(now);
  if (nowN == null) return cooldowns || {};
  var src = cooldowns && typeof cooldowns === 'object' ? cooldowns : {};
  var out = {};
  for (var k in src) {
    if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
    out[k] = src[k];
  }
  var prev = out[idKey] && typeof out[idKey] === 'object' ? out[idKey] : { count: 0, last: 0 };
  out[idKey] = { count: (toFiniteNumber(prev.count) || 0) + 1, last: nowN };
  return out;
}

/** 清除站点弹回计数（本拍有该站行军成功到站/正常结算时调用），返回新表 */
export function clearTowerBounce(cooldowns, towerId) {
  var idKey = keyOf(towerId);
  if (!idKey) return cooldowns || {};
  var src = cooldowns && typeof cooldowns === 'object' ? cooldowns : {};
  if (!src[idKey]) return src;
  var out = {};
  for (var k in src) {
    if (!Object.prototype.hasOwnProperty.call(src, k) || k === idKey) continue;
    out[k] = src[k];
  }
  return out;
}

/** 该站是否处于弹回冷却：次数达阈值且 last+cooldownMs 未过期 */
export function towerCooldownActive(cooldowns, towerId, now, threshold, cooldownMs) {
  var idKey = keyOf(towerId);
  if (!idKey) return false;
  var rec = cooldowns && typeof cooldowns === 'object' ? cooldowns[idKey] : null;
  if (!rec || typeof rec !== 'object') return false;
  var count = toFiniteNumber(rec.count) || 0;
  var last = toFiniteNumber(rec.last);
  var nowN = toFiniteNumber(now);
  var th = toFiniteNumber(threshold);
  var cd = toFiniteNumber(cooldownMs);
  if (th == null || th < 1 || cd == null || cd <= 0 || nowN == null || last == null) return false;
  return count >= th && nowN - last < cd;
}

/**
 * 候选去重：more=true 允许同站多队，不按己方在途/已入驻/pending 排除（由剩余容量与 maxTeams 约束）；
 * more=false 每站只留 1 队，跳过已有己方占用或 pending 的站。
 */
export function filterCandidatesByMore(candidates, marches, more, pending) {
  if (!Array.isArray(candidates)) return [];
  var strict = more === false;
  var out = [];
  for (var i = 0; i < candidates.length; i++) {
    var c = candidates[i];
    if (!c || typeof c !== 'object') continue;
    if (strict && (hasTowerOccupyingAt(marches, c.x, c.y) || pendingAt(pending, c.x, c.y))) {
      continue;
    }
    out.push(c);
  }
  return out;
}

function retText(ret) {
  if (!ret) return '';
  var parts = [];
  var keys = ['data', 'reason'];
  for (var i = 0; i < keys.length; i++) {
    var v = ret[keys[i]];
    if (v == null) continue;
    if (typeof v === 'string') parts.push(v);
    else if (typeof v === 'object') {
      try {
        parts.push(JSON.stringify(v));
      } catch (e) {
        parts.push(String(v));
      }
    } else parts.push(String(v));
  }
  return parts.join(' ');
}

export function isHeroBusy(ret) {
  if (!ret || ret.ok) return false;
  return retText(ret).indexOf(ERR_HERO_BUSY) !== -1;
}

/** 服务端「操作过快」频控拒因（march_time_control_info001）：非满容，是发兵节奏问题 */
export function isMarchRateTooFast(ret) {
  if (!ret || ret.ok) return false;
  return retText(ret).indexOf(ERR_MARCH_RATE_CONTROL) !== -1;
}

/** 预设英雄是否仍挂在任一未到家行军（856 权威读；排除 state=4，与 M1/source-of-war 同口径） */
export function isPresetHeroBusy(marches, heroIds) {
  if (!Array.isArray(marches) || !Array.isArray(heroIds) || !heroIds.length) return false;
  var want = new Set();
  for (var i = 0; i < heroIds.length; i++) {
    var id = toFiniteNumber(heroIds[i]);
    if (id != null) want.add(id);
  }
  if (!want.size) return false;
  for (var m = 0; m < marches.length; m++) {
    var march = marches[m];
    if (!march || typeof march !== 'object') continue;
    if (toFiniteNumber(march.state) === MARCH_STATE_ARRIVED_HOME) continue;
    var raw = march.raw || {};
    var hsi = raw.heroStateInfo;
    if (hsi && Array.isArray(hsi.heroIds)) {
      for (var a = 0; a < hsi.heroIds.length; a++) {
        if (want.has(toFiniteNumber(hsi.heroIds[a]))) return true;
      }
    }
    if (Array.isArray(raw.heroInfoList)) {
      for (var b = 0; b < raw.heroInfoList.length; b++) {
        var h = raw.heroInfoList[b];
        if (h && h.id != null && want.has(toFiniteNumber(h.id))) return true;
      }
    }
  }
  return false;
}

/** 与 core/march.js battle.marchTroopCount 同口径：armyListNew 各项 armyNum 之和（|0）+ extraArmy.armyNum（|0） */
export function countTroops(plan) {
  if (!plan || typeof plan !== 'object') return 0;
  var total = 0;
  var list = plan.armyListNew;
  if (Array.isArray(list)) {
    for (var i = 0; i < list.length; i++) {
      var a = list[i];
      total += (a && a.armyNum) | 0;
    }
  }
  if (plan.extraArmy) total += plan.extraArmy.armyNum | 0;
  return total > 0 ? total : 0;
}

/**
 * 按剩余容量裁剪 Battle plan：主阵列按 front-to-back 保留靠前格位到预算耗尽，extraArmy 作为末尾补位格
 * 最后按 leftover 裁剪；不修改入参，保留英雄/军阵/陷阱/formation 等字段；扣空返回 null。
 */
export function clipPlan(plan, remaining) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return null;
  var cap = toFiniteNumber(remaining);
  if (cap == null) return null;
  cap = Math.floor(cap);
  if (cap <= 0) return null;
  if (!Array.isArray(plan.armyListNew)) return null;

  var out = Object.assign({}, plan);
  out.armyListNew = [];
  if (Array.isArray(plan.heroList)) {
    out.heroList = plan.heroList.map(function (h) {
      return h && typeof h === 'object' ? Object.assign({}, h) : h;
    });
  }
  if (Array.isArray(plan.trapList)) {
    out.trapList = plan.trapList.map(function (t) {
      return t && typeof t === 'object' ? Object.assign({}, t) : t;
    });
  }
  if (Array.isArray(plan.presetHeroIds)) out.presetHeroIds = plan.presetHeroIds.slice();

  var left = cap;
  for (var i = 0; i < plan.armyListNew.length; i++) {
    if (left <= 0) break;
    var a = plan.armyListNew[i];
    if (!a || typeof a !== 'object') continue;
    var num = toFiniteNumber(a.armyNum);
    if (num == null) continue;
    num = Math.floor(num);
    if (num <= 0) continue;
    var take = num < left ? num : left;
    if (take <= 0) break;
    out.armyListNew.push(Object.assign({}, a, { armyNum: take }));
    left -= take;
  }

  var outExtra = {};
  var extra = plan.extraArmy;
  if (left > 0 && extra && typeof extra === 'object' && !Array.isArray(extra)) {
    var extraId = toFiniteNumber(extra.armyId);
    var extraNumRaw = toFiniteNumber(extra.armyNum);
    if (extraId != null && extraId > 0 && extraNumRaw != null) {
      var extraNum = Math.floor(extraNumRaw);
      if (extraNum > 0) {
        var takeE = extraNum < left ? extraNum : left;
        if (takeE > 0) {
          outExtra = Object.assign({}, extra, { armyNum: takeE });
          left -= takeE;
        }
      }
    }
  }
  out.extraArmy = outExtra;
  return countTroops(out) > 0 ? out : null;
}
