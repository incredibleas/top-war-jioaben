/**
 * KVK 赛季 · 击败混乱之源纯逻辑（无 core/网络/游戏对象依赖，Node 可直测）。
 * 所有不可读/畸形/多匹配数据一律 fail-closed 返回 null/false/unknown，由 engine 跳过不发包。
 */
import {
  BROKEN_AIR,
  BROKEN_ARMY,
  BROKEN_OCEAN,
  ENERGY_SHORT_KEYS,
  ENERGY_WAKE_BUFFER_MS,
  ENERGY_WAKE_MAX_MS,
  ENERGY_WAKE_MIN_MS,
  ERR_HERO_BUSY,
  TICK_BASE_MS,
  TICK_JITTER_MAX_MS,
} from './constants.js';

/** 战斗预设上限（与 core/preset-label.js BATTLE_PRESET_MAX 同口径） */
export const PRESET_MAX = 8;
/** 已到家行军状态（与 core/march.js State.ARRIVED_HOME 同口径） */
export const MARCH_STATE_ARRIVED_HOME = 4;

/**
 * 解析配置数值：仅接受有限非负数字/非空数字串，保留真实 0；其余回 null。
 * @param {*} v
 * @returns {number|null}
 */
export function parseConfigNumber(v) {
  if (v == null || typeof v === 'boolean') return null;
  if (typeof v === 'string') {
    v = v.trim();
    if (!v) return null;
  }
  if (typeof v !== 'number' && typeof v !== 'string') return null;
  var n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** 预设号归一：非有限/非法回 0，整数向下取整并夹在 0..8 */
export function clampPreset(v) {
  var n = Number(v);
  if (!Number.isFinite(n)) return 0;
  n = Math.floor(n);
  if (n < 0) return 0;
  if (n > PRESET_MAX) return PRESET_MAX;
  return n === 0 ? 0 : n;
}

/** 面板默认配置（每次返回全新对象） */
export function buildDefaults() {
  return {
    enabled: false,
    armyPreset: 0,
    oceanPreset: 0,
    airPreset: 0,
  };
}

/** 运行时配置归一：仅保留 4 个声明键，历史占位字段一律丢弃 */
export function normalizeCfg(c) {
  var raw = c && typeof c === 'object' ? c : {};
  return {
    enabled: !!raw.enabled,
    armyPreset: clampPreset(raw.armyPreset),
    oceanPreset: clampPreset(raw.oceanPreset),
    airPreset: clampPreset(raw.airPreset),
  };
}

/** 每日次数上限展示：未读回 '—'，真实 0 显示 '0 次' */
export function formatLimit(limit) {
  if (limit == null || !Number.isFinite(limit) || limit < 0) return '—';
  return limit + ' 次';
}

/** 每次体力消耗展示：未读回 '—'，真实 0 显示 '0 体力' */
export function formatCost(cost) {
  if (cost == null || !Number.isFinite(cost) || cost < 0) return '—';
  return cost + ' 体力';
}

/** 今日剩余展示：上限或已用任一不可读回 '—'；剩余保底 0，真实 0 照写 */
export function formatRemaining(limit, used) {
  if (limit == null || used == null) return '—';
  if (!Number.isFinite(limit) || !Number.isFinite(used) || limit < 0 || used < 0) return '—';
  var left = limit - used;
  if (left < 0) left = 0;
  return '剩余 ' + left + '/' + limit + ' 次';
}

/**
 * 每日重置倒计时秒数：86400 - (ServerTime - SystemZeroTime)，夹在 0..86400。
 * 任一时刻不可读（<=0/非有限）回 null，不伪造 00:00:00。
 */
export function resetCountdown(serverTime, zeroTime) {
  if (!Number.isFinite(serverTime) || !Number.isFinite(zeroTime)) return null;
  if (serverTime <= 0 || zeroTime <= 0) return null;
  var sec = Math.floor(86400 - (serverTime - zeroTime));
  if (sec < 0) sec = 0;
  if (sec > 86400) sec = 86400;
  return sec;
}

/** 重置倒计时展示：HH:MM:SS 后重置；不可读 '—' */
export function formatReset(sec) {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return '—';
  var n = Math.floor(sec);
  if (n > 86400) n = 86400;
  var h = Math.floor(n / 3600);
  var m = Math.floor((n % 3600) / 60);
  var s = n % 60;
  function pad(x) {
    return (x < 10 ? '0' : '') + x;
  }
  return pad(h) + ':' + pad(m) + ':' + pad(s) + ' 后重置';
}

/** KVK 赛季展示：与 M0 状态行同口径，异常/未开启/无形态回 '—' */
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

/** 本地安全 JSON 解析（对象透传，失败 null） */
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
 * 解析 5131 应答/推送载荷：接受含 kvkBossCanFight（非负有限数字，2026-12-24 实机为 number；
 * 兼容布尔）与数组 boss 的对象。兼容直接对象、JSON 串、{data:...} 一层包装及 rewards 等附加字段；
 * boss 行只做浅拷贝防污染原始池化对象。
 * @param {*} raw
 * @returns {{kvkBossCanFight:number|boolean,boss:object[]}|null}
 */
export function parsePanelData(raw) {
  var obj = parseMaybeJson(raw);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  if (!('kvkBossCanFight' in obj) || !('boss' in obj)) {
    if ('data' in obj) return parsePanelData(obj.data);
    return null;
  }
  var cf = obj.kvkBossCanFight;
  var validCf =
    typeof cf === 'boolean' || (typeof cf === 'number' && Number.isFinite(cf) && cf >= 0);
  if (!validCf || !Array.isArray(obj.boss)) return null;
  return { kvkBossCanFight: cf, boss: obj.boss.slice() };
}

/** 面板是否可攻击：实机 kvkBossCanFight 为数字（5=剩余次数，>0 可攻击），兼容布尔 */
export function panelCanFight(panel) {
  if (!panel || typeof panel !== 'object') return false;
  var v = panel.kvkBossCanFight;
  if (typeof v === 'boolean') return v;
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

/** 目标行 extData 解析：无 extData 时回退行本身；extData 畸形则 fail-closed null */
function parseBossExt(row) {
  if (!row || typeof row !== 'object') return null;
  var ex = row.extData;
  if (ex == null || ex === '') return { ext: row, self: true };
  var parsed = parseMaybeJson(ex);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  return { ext: parsed, self: false };
}

function bossPick(row, parsed, keys) {
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    if (!parsed.self && parsed.ext[key] != null) return parsed.ext[key];
    if (row[key] != null) return row[key];
  }
  return null;
}

function toFiniteNumber(v) {
  if (v == null || typeof v === 'boolean') return null;
  if (typeof v === 'string' && v.trim() === '') return null;
  var n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * 目标状态：'alive'（state=1 且 endTime 非负）/ 'broken'（state≠1 或 endTime<0）/ 'unknown'（不可读）
 * state 与 endTime 取值优先 extData（对象/JSON 串），缺省回退目标行同名字段。
 */
export function bossState(row) {
  var parsed = parseBossExt(row);
  if (!parsed) return 'unknown';
  var st = toFiniteNumber(bossPick(row, parsed, ['state']));
  var endRaw = bossPick(row, parsed, ['endTime']);
  var endTime = null;
  if (endRaw != null) {
    endTime = toFiniteNumber(endRaw);
    if (endTime == null) return 'unknown';
  }
  if (endTime != null && endTime < 0) return 'broken';
  if (st == null) return 'unknown';
  if (st === 1) return 'alive';
  return 'broken';
}

/** 目标所属服号（sid，有限正整数），不可读回 null */
export function bossSid(row) {
  var parsed = parseBossExt(row);
  if (!parsed) return null;
  var sid = toFiniteNumber(bossPick(row, parsed, ['sid']));
  return sid != null && sid > 0 ? sid : null;
}

/** 目标等级（lv/level，正整数），不可读回 null */
export function bossLevel(row) {
  var parsed = parseBossExt(row);
  if (!parsed) return null;
  var lv = toFiniteNumber(bossPick(row, parsed, ['lv', 'level']));
  if (lv == null || lv <= 0 || Math.floor(lv) !== lv) return null;
  return lv;
}

/**
 * 从 boss[] 中选本服目标：仅本服且存活唯一条可攻击。
 * 多存活/仅击破/无本服/状态不可读分别给出原因，供状态区与日志说明；击破目标返回 target 供展示但不攻击。
 * @param {object[]} bosses
 * @param {number} originSid
 * @returns {{ok:boolean,reason?:string,target?:object,state?:string}}
 */
export function pickOwnTarget(bosses, originSid) {
  if (!Array.isArray(bosses)) return { ok: false, reason: 'unreadable' };
  if (!Number.isFinite(originSid) || originSid <= 0)
    return { ok: false, reason: 'origin-unreadable' };
  var own = [];
  for (var i = 0; i < bosses.length; i++) {
    var row = bosses[i];
    if (!row || typeof row !== 'object') continue;
    if (bossSid(row) === originSid) own.push(row);
  }
  if (!own.length) return { ok: false, reason: 'no-own-target' };
  var alive = [];
  var broken = [];
  var unknown = [];
  for (var j = 0; j < own.length; j++) {
    var st = bossState(own[j]);
    if (st === 'alive') alive.push(own[j]);
    else if (st === 'broken') broken.push(own[j]);
    else unknown.push(own[j]);
  }
  if (alive.length === 1) return { ok: true, target: alive[0], state: 'alive' };
  if (alive.length > 1) return { ok: false, reason: 'multiple-own-targets' };
  if (broken.length)
    return { ok: false, reason: 'target-broken', target: broken[0], state: 'broken' };
  if (unknown.length) return { ok: false, reason: 'target-state-unknown' };
  return { ok: false, reason: 'no-own-target' };
}

/** 当前状态展示：按 getKVKOpenStatus + 5131 面板快照说明可攻击/只读/结束/目标状态 */
export function describeCurrentStatus(openStatus, panel, originSid) {
  var st = toFiniteNumber(openStatus);
  if (st == null || st < 0) return '—';
  if (st > 6) return '赛季已结束 · 不可攻击';
  if (st === 6) return '本服只读 · 不可攻击';
  if (!panel || typeof panel !== 'object') return '—';
  if (!panelCanFight(panel)) return '当前不可攻击';
  var picked = pickOwnTarget(panel.boss, originSid);
  if (picked.ok) return '可攻击 · 目标存活';
  if (picked.reason === 'target-broken') return '目标已击破 · 等待复活';
  if (picked.reason === 'no-own-target') return '无本服目标';
  if (picked.reason === 'origin-unreadable') return '本服号未读 · 不可攻击';
  if (picked.reason === 'multiple-own-targets') return '本服目标异常 · 不可攻击';
  if (picked.reason === 'target-state-unknown') return '目标状态不可读';
  return '目标数据不可读';
}

/** 运行状态展示：诚实反映停用 / 实机校准门槛 / 运行中下一拍 */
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

function seasonMatch(row, seasonId) {
  return !!row && row.season_id === seasonId;
}

/**
 * 从 kvk_boss 行解析等级对应的 monster_broken：严格 season_id + lv 唯一匹配。
 * 不复制竞品 (lv-1)%3；未知/缺行/多行/非法值回 null（engine fail-closed 不发包）。
 */
export function monsterBrokenOf(rows, seasonId, lv) {
  if (!Array.isArray(rows)) return null;
  if (!Number.isFinite(lv) || lv <= 0) return null;
  if (seasonId == null) return null;
  var hit = [];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!seasonMatch(row, seasonId)) continue;
    var rlv = toFiniteNumber(row.lv != null ? row.lv : row.level);
    if (rlv === lv) hit.push(row);
  }
  if (hit.length !== 1) return null;
  var broken = parseConfigNumber(hit[0].monster_broken);
  return broken != null ? broken : null;
}

/** monster_broken → 面板三形态预设；未知值回 null（配置 0 表示该形态不攻打） */
export function presetForBroken(cfg, broken) {
  var b = toFiniteNumber(broken);
  if (b == null || b <= 0) return null;
  var c = cfg || {};
  if (b === BROKEN_ARMY) return clampPreset(c.armyPreset);
  if (b === BROKEN_OCEAN) return clampPreset(c.oceanPreset);
  if (b === BROKEN_AIR) return clampPreset(c.airPreset);
  return null;
}

function parsePositiveInt(v) {
  var n = toFiniteNumber(v);
  if (n == null || n <= 0 || Math.floor(n) !== n) return null;
  return n;
}

function parseCoordinateText(text) {
  if (typeof text !== 'string') return null;
  var parts = text.split(',');
  if (parts.length !== 2) return null;
  var x = toFiniteNumber(parts[0].trim());
  var y = toFiniteNumber(parts[1].trim());
  if (x == null || y == null || x <= 0 || y <= 0) return null;
  return { x: x, y: y };
}

/**
 * 目标坐标：优先目标自带 x/y，其次按 area_id/areaId/area（或实机平铺 boss.id 1..8）
 * 与 kvk_boss_area 行严格赛季匹配后取 coordinate。缺字段/多匹配/坐标畸形一律返回 null。
 */
export function resolveBossCoord(boss, areaRows, seasonId) {
  if (!boss || typeof boss !== 'object') return null;
  var parsed = parseBossExt(boss);
  if (!parsed) return null;
  var directX = toFiniteNumber(bossPick(boss, parsed, ['x']));
  var directY = toFiniteNumber(bossPick(boss, parsed, ['y']));
  if (directX != null || directY != null) {
    if (directX == null || directY == null || directX <= 0 || directY <= 0) return null;
    return { x: directX, y: directY };
  }
  var areaId = parsePositiveInt(bossPick(boss, parsed, ['area_id', 'areaId', 'area']));
  if (areaId == null) areaId = parsePositiveInt(bossPick(boss, parsed, ['id']));
  if (areaId == null) return null;
  if (!Array.isArray(areaRows)) return null;
  var matches = [];
  for (var i = 0; i < areaRows.length; i++) {
    var row = areaRows[i];
    if (!seasonMatch(row, seasonId)) continue;
    var rowArea = parsePositiveInt(row.area_id);
    var rowId = parsePositiveInt(row.id);
    if (rowArea === areaId || rowId === areaId) matches.push(row);
  }
  if (matches.length !== 1) return null;
  return parseCoordinateText(matches[0].coordinate);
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

/** 902 拒因是否体力不足（data/reason 命中四键之一） */
export function isEnergyShort(ret) {
  if (!ret || ret.ok) return false;
  var s = retText(ret);
  if (!s) return false;
  for (var i = 0; i < ENERGY_SHORT_KEYS.length; i++) {
    if (s.indexOf(ENERGY_SHORT_KEYS[i]) !== -1) return true;
  }
  return false;
}

/** 902 拒因是否预设英雄互斥占用 */
export function isHeroBusy(ret) {
  if (!ret || ret.ok) return false;
  return retText(ret).indexOf(ERR_HERO_BUSY) !== -1;
}

/**
 * 预设英雄是否仍挂在任一未到家行军（856 权威读；与 source-of-war 同口径）。
 * @param {object[]} marches
 * @param {number[]} heroIds
 * @returns {boolean}
 */
export function isPresetHeroBusy(marches, heroIds) {
  if (!Array.isArray(marches) || !Array.isArray(heroIds) || !heroIds.length) return false;
  var want = new Set();
  for (var i = 0; i < heroIds.length; i++) {
    var id = Number(heroIds[i]);
    if (Number.isFinite(id)) want.add(id);
  }
  if (!want.size) return false;
  for (var m = 0; m < marches.length; m++) {
    var march = marches[m];
    if (!march || march.state === MARCH_STATE_ARRIVED_HOME) continue;
    var raw = march.raw || {};
    var hsi = raw.heroStateInfo;
    if (hsi && Array.isArray(hsi.heroIds)) {
      for (var a = 0; a < hsi.heroIds.length; a++) {
        if (want.has(Number(hsi.heroIds[a]))) return true;
      }
    }
    if (Array.isArray(raw.heroInfoList)) {
      for (var b = 0; b < raw.heroInfoList.length; b++) {
        var h = raw.heroInfoList[b];
        if (h && h.id != null && want.has(Number(h.id))) return true;
      }
    }
  }
  return false;
}

/** 体力阻塞后唤醒时长（毫秒）：按 nextRecoverSec 精准睡，缺失/<=0 用 fallback */
export function energyWakeMs(nextRecoverSec, fallbackMs) {
  var fallback = Number.isFinite(fallbackMs) && fallbackMs > 0 ? fallbackMs : TICK_BASE_MS;
  var sec = Number(nextRecoverSec);
  if (!(sec > 0)) return fallback;
  var ms = sec * 1000 + ENERGY_WAKE_BUFFER_MS;
  if (ms < ENERGY_WAKE_MIN_MS) ms = ENERGY_WAKE_MIN_MS;
  if (ms > ENERGY_WAKE_MAX_MS) ms = ENERGY_WAKE_MAX_MS;
  return ms;
}

/** 世界 BOSS 节拍：30s + 0–15s 随机抖动 */
export function worldBossTickDelay(random) {
  var r = typeof random === 'function' ? Number(random()) : Math.random();
  if (!Number.isFinite(r) || r < 0) r = 0;
  if (r >= 1) r = 1 - 1e-9;
  var jitter = Math.floor(r * TICK_JITTER_MAX_MS);
  if (jitter < 0) jitter = 0;
  if (jitter >= TICK_JITTER_MAX_MS) jitter = TICK_JITTER_MAX_MS - 1;
  return TICK_BASE_MS + jitter;
}
