/**
 * KVK 方舟元数据（core，UI 与 feat 共用的唯一真相）。
 *
 * 为什么放 core：方舟编号/坐标既要被 kvkArkFight 引擎与状态卡用，也要被
 * core/ui/field-types 的方舟多选渲染；UI 不能 import feats（架构闸），故把「表派生 + 纯解析」收口于此。
 * 口径（§3.5）：`kvk_ark_resource(season_id, type=1).target_id` → `kvk_building.build_type=10`，
 * 按建筑 id 升序编号 1号–N号；C4/C8 4 座、C8S2 10 座；批次参数在 `kvk_building.param1`。
 * 坐标口径（2026-12-27 实机三探针）：表 `coordinate` = 1455 `pt` = 8×8 堡体锚点角，服务器方舟实体
 * 实际在 `rpt` = pt+(0,+14)（1461 building.x/y 与 rpt 全等，10/10）；出征/点位一律以 1461 服务器位为准，
 * 表坐标仅在 1461 未就绪时兜底展示。只读、无副作用：表未就绪/目标解析不到一律跳过（不猜坐标），全空回 []。
 */

/** @type {number} kvk_building.build_type 中的方舟档（1 电站 / 2 联盟堡垒 / 10 方舟） */
export const ARK_BUILD_TYPE = 10;

/** 有限数（null/空串/布尔/NaN 回 null） */
function num(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  var n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function safeCall(api, name, args) {
  if (!api || typeof api[name] !== 'function') return undefined;
  try {
    return api[name].apply(api, args || []);
  } catch (e) {
    return undefined;
  }
}

/** 'x;y' → {x,y}（非有限/负数回 null） */
export function parseCoord(v) {
  if (typeof v !== 'string' || !v) return null;
  var parts = v.split(';');
  if (parts.length < 2) return null;
  var x = num(parts[0]);
  var y = num(parts[1]);
  if (x == null || y == null || x < 0 || y < 0) return null;
  return { x: Math.floor(x), y: Math.floor(y) };
}

/** 方舟坐标键（856 目标命中判定用） */
export function arkKey(ark) {
  if (!ark || typeof ark !== 'object') return '';
  var x = num(ark.x);
  var y = num(ark.y);
  if (x == null || y == null) return '';
  return x + ',' + y;
}

/**
 * 1461 KVK_SMALL_MAP_INFO 应答 building 条目 → Map<建筑id, {x,y}>（服务器权威 tile）。
 * 无 building 数组回 null（与「有数组但方舟缺席」区分开）；坐标非有限/负数的行跳过。
 * @param {object|null} d 已 parse 的应答载荷
 * @returns {Map<string,{x:number,y:number}>|null}
 */
export function arkPosFromSmallMap(d) {
  var list = d && Array.isArray(d.building) ? d.building : null;
  if (!list) return null;
  var map = new Map();
  for (var i = 0; i < list.length; i++) {
    var b = list[i];
    if (!b || typeof b !== 'object' || Array.isArray(b)) continue;
    if (b.id == null || typeof b.id === 'boolean') continue;
    var id = String(b.id).trim();
    if (!id) continue;
    var x = num(b.x);
    var y = num(b.y);
    if (x == null || y == null || x < 0 || y < 0) continue;
    map.set(id, { x: Math.floor(x), y: Math.floor(y) });
  }
  return map;
}

/**
 * 服务器方舟位缓存（引擎 1461 取数成功后写入，UI 读用；null=本页面会话从未取到）。
 * 方舟 tile 一季固定，缓存只增不换源；派兵与点位共用同一份，保证拉线终点与圆点重合。
 */
var _arkPosCache = null;

/** 写入服务器方舟位缓存（空 Map 视为未取到，清回 null） */
export function setArkPosCache(map) {
  _arkPosCache = map && typeof map.get === 'function' && map.size ? map : null;
}

/** 读服务器方舟位缓存（null=未就绪，调用方自行回退表坐标口径） */
export function getArkPosCache() {
  return _arkPosCache;
}

/**
 * 派生当前形态+赛季方舟目录（按建筑 id 升序编号 1–N）。
 * 出征目标必须用服务器 tile（表 coordinate 是 8×8 堡体锚点角，C8S2 实测偏 y+14）：
 * serverPos 在场时只认其中有的方舟（未刷出的跳过），缺省回退表坐标仅供展示兜底。
 * @param {object} kvk kvk ACL（需 arkTargets / buildingRow）
 * @param {Map<string,{x:number,y:number}>|null} [serverPos] 1461 建筑位表（arkPosFromSmallMap 产物）
 * @returns {Array<{no:number,id:string,x:number,y:number,name:string,param1:number}>}
 */
export function deriveArks(kvk, serverPos) {
  var targets = safeCall(kvk, 'arkTargets');
  if (!Array.isArray(targets) || !targets.length) return [];
  var hasPos = !!(serverPos && typeof serverPos.get === 'function');
  var byId = {};
  for (var i = 0; i < targets.length; i++) {
    var tr = targets[i];
    if (!tr || typeof tr !== 'object') continue;
    var rawId = tr.target_id;
    if (rawId == null || typeof rawId === 'boolean') continue;
    var id = String(rawId).trim();
    if (!id || byId[id]) continue;
    var row = safeCall(kvk, 'buildingRow', [id]);
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    if (num(row.build_type) !== ARK_BUILD_TYPE) continue;
    var pos = parseCoord(row.coordinate);
    if (!pos) continue;
    if (hasPos) {
      var sp = serverPos.get(id);
      if (!sp) continue;
      pos = sp;
    }
    byId[id] = {
      no: 0,
      id: id,
      x: pos.x,
      y: pos.y,
      name: row.name == null ? '' : String(row.name),
      param1: num(row.param1) || 0,
    };
  }
  var list = Object.keys(byId).map(function (key) {
    return byId[key];
  });
  list.sort(function (a, b) {
    var na = num(a.id);
    var nb = num(b.id);
    if (na != null && nb != null && na !== nb) return na - nb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  for (var j = 0; j < list.length; j++) list[j].no = j + 1;
  return list;
}
