/**
 * KVK 方舟元数据（core，UI 与 feat 共用的唯一真相）。
 *
 * 为什么放 core：方舟编号/坐标既要被 kvkArkFight 引擎与状态卡用，也要被
 * core/ui/field-types 的方舟多选渲染；UI 不能 import feats（架构闸），故把「表派生 + 纯解析」收口于此。
 * 口径（§3.5）：`kvk_ark_resource(season_id, type=1).target_id` → `kvk_building.build_type=10`，
 * 按建筑 id 升序编号 1号–N号；C4/C8 4 座、C8S2 10 座；批次参数在 `kvk_building.param1`。
 * 只读、无副作用：表未就绪/目标解析不到一律跳过（不猜坐标），全空回 []。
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
 * 派生当前形态+赛季方舟目录（按建筑 id 升序编号 1–N）。
 * @param {object} kvk kvk ACL（需 arkTargets / buildingRow）
 * @returns {Array<{no:number,id:string,x:number,y:number,name:string,param1:number}>}
 */
export function deriveArks(kvk) {
  var targets = safeCall(kvk, 'arkTargets');
  if (!Array.isArray(targets) || !targets.length) return [];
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
