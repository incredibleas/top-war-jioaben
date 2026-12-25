/**
 * ACL 域切片 · KVK 赛季只读投影（core/acl/kvk.js）
 * 三形态（曙光四国 C4 / 永恒八国 C8 / 曙光八国 S2）共用同一套只读面：
 *   - 形态位：UserData.eightServerType（与 GameTools.judgeKVK 同源），isKVK 是整季形态位、不是「此刻在哪张图」；
 *   - 表名：镜像 KVKTools.getTableNameByKey（C4Open → fr_ / C8Open → 裸名 / 其余 → er_），
 *     主路不可得时退回 CrossUtils.isXOpen || SeasonMatchController.getInstance().isXMarching，仍不可判定再按形态位兜底；
 *   - kvk_data_config：按赛季 id 切 `;` 分段（越界回第 0 段）与按 season_id 严格过滤——纯读浅拷贝，绝不改写游戏表行；
 *   - 其余只读符号：kvkWBAN / kvkWBANOptional（保留真实 0 的可空口径）/ openStatus / rewardOpen / starConfig / starNum / ServerTime / SystemZeroTime /
 *     EnergyType+UserData.getEnergy / PresetMarchController.useGatherMarch / OriginServerId / ServerId。
 * 全部符号解析经 probe 惰性缓存（失败不缓存可自愈），实例（SeasonMatch / NEightCountry / PresetMarch / UserData）每次现读；
 * 符号缺失或抛错一律保守降级，不写游戏数据、不发包。本文件属 ACL 防腐层，仅依赖 game / acl-engine / l10n。
 */
import { game } from '../game.js';
import { SYM, probe, ns, userData } from '../acl-engine.js';
import { l10n } from './l10n.js';

/** kvk_data_config 游戏表裸名（TableName.KVK_DATACONFIG） */
export const TABLE_KVK_DATA_CONFIG = 'kvk_data_config';
/** 910032：KVK 怪物星级档（CommonTools.getKvkStarNum 同源） */
export const DATA_CONFIG_STAR = 910032;
/** 星级档默认串（910032 读不到时的游戏内兜底） */
export const KVK_STAR_DEFAULT = '1,1,20|2,21,40|3,41,60|4,61,80|5,81,100';
/** kvk_district 游戏表裸名（按形态前缀拼表名） */
export const TABLE_KVK_DISTRICT = 'kvk_district';
/** kvk_ark_resource 游戏表裸名（按形态前缀拼表名） */
export const TABLE_KVK_ARK_RESOURCE = 'kvk_ark_resource';
/** kvk_building 游戏表裸名（按形态前缀拼表名；build_type=10 为方舟，1 电站 / 2 联盟堡垒） */
export const TABLE_KVK_BUILDING = 'kvk_building';
/** fr_kvk_ark_match 方舟场次表（跨形态共享：直传裸名，不加 season 前缀） */
export const TABLE_FR_KVK_ARK_MATCH = 'fr_kvk_ark_match';
/** 140005：KVK 专属行军加速道具池（kvk_data_config，按赛季切片，`|` 分隔） */
export const DATA_CONFIG_KVK_SPEED_ITEM = 140005;
/** DATACONFIG 1341：new_world_rss_type_limit（`|` 分隔资源类型；最低等级门槛相关） */
export const DATA_CONFIG_RSS_LIMIT = 1341;
/** 1463：KVK_JUDGE_CITY_IS_CONNECT（KVK 交互/采集前连通性只读判定） */
export const CMD_KVK_JUDGE_CITY_IS_CONNECT = 1463;
/** 1029：SEARCH_HAMMER_BOSS_MAXLEVEL（只读下发雷神矿可见标记 rs 与最低等级 rsMinLevel） */
export const CMD_SEARCH_HAMMER_MAXLEVEL = 1029;

// ── 纯函数（离线单测直接 import，不触碰游戏符号） ─────────────────────────

/**
 * 纯函数：复刻 GameTools.judgeKVK(e) = (1 | UserData.eightServerType) - 1 === e。
 * @param {number} e 目标形态位（C4=8 / C8=4 / C8S2=6）
 * @param {*} eightServerType UserData.eightServerType
 * @returns {boolean}
 */
export function judgeKVK(e, eightServerType) {
  var t = Number(eightServerType);
  if (!Number.isFinite(t)) t = 0;
  return (1 | t) - 1 === Number(e);
}

/**
 * 纯函数：eightServerType → 形态标识（'c4' | 'c8' | 'c8s2' | ''）。
 * @param {*} eightServerType
 * @returns {string}
 */
export function formFromServerType(eightServerType) {
  if (judgeKVK(8, eightServerType)) return 'c4';
  if (judgeKVK(4, eightServerType)) return 'c8';
  if (judgeKVK(6, eightServerType)) return 'c8s2';
  return '';
}

/**
 * 纯函数：三元形态 → 展示名（与规划稿口径一致）。
 * @param {string} f 'c4' | 'c8' | 'c8s2'
 * @returns {string}
 */
export function formLabel(f) {
  if (f === 'c4') return '曙光四国';
  if (f === 'c8') return '永恒八国';
  if (f === 'c8s2') return '曙光八国 S2';
  return '';
}

/**
 * 纯函数：镜像 EightCountryMainController.getECDataConfig 的赛季分段选择：
 * `value.split(';')` 后取 `parts[seasonId]`，空/越界回落 `parts[0]`。
 * @param {*} raw 表行 value 原文
 * @param {*} seasonId 赛季 id（数字或数字串，与数组下标语义一致）
 * @returns {string}
 */
export function sliceSeasonConfig(raw, seasonId) {
  if (raw == null) return '';
  var parts = String(raw).split(';');
  var hit = parts[seasonId];
  return hit ? hit : parts[0] || '';
}

/**
 * 纯函数：镜像 EightCountryMainController.ecDataFilter 的严格相等过滤。
 * @param {*} rows 行数组
 * @param {*} seasonId 当前赛季 id
 * @returns {object[]}
 */
export function filterSeasonRows(rows, seasonId) {
  if (!Array.isArray(rows)) return [];
  return rows.filter(function (row) {
    return !!row && row.season_id === seasonId;
  });
}

/**
 * 纯函数：解析星级档串（`段序,min,max|...`）为数字区间数组。
 * 不跳过畸形段，保持下标与游戏 `a + 1` 星级语义一致。
 * @param {*} text 910032 值串
 * @returns {Array<{min:number,max:number}>}
 */
export function parseStarConfig(text) {
  var out = [];
  if (text == null) return out;
  var s = String(text);
  if (!s) return out;
  var groups = s.split('|');
  for (var i = 0; i < groups.length; i++) {
    var parts = String(groups[i]).split(',');
    out.push({ min: Number(parts[1]), max: Number(parts[2]) });
  }
  return out;
}

/**
 * 纯函数：按星级档求星数（镜像 CommonTools.getKvkStarNum：命中 `[min,max]` 回段序 1-based，
 * 否则回 1；非有限值/畸形段跳过）。
 * @param {Array<{min:number,max:number}>} config 星级档
 * @param {*} power 战力/数值
 * @returns {number}
 */
export function starNumFrom(config, power) {
  var n = Number(power);
  if (!Number.isFinite(n)) return 1;
  var list = Array.isArray(config) ? config : [];
  for (var i = 0; i < list.length; i++) {
    var it = list[i];
    if (!it) continue;
    var min = Number(it.min);
    var max = Number(it.max);
    if (!Number.isFinite(min) || !Number.isFinite(max)) continue;
    if (n >= min && n <= max) return i + 1;
  }
  return 1;
}

/**
 * 纯函数：按三形态开启位决定配置表前缀，镜像 KVKTools.getTableNameByKey：
 * C4Open → 'fr_'，C8Open → ''（裸名），其余 → 'er_'。
 * 三形态开启位全不可判定（null）时用形态标识兜底（c4 → fr_，c8 → 裸名）。
 * @param {{c4:boolean|null,c8:boolean|null,c8s2:boolean|null,form?:string}} flags
 * @returns {string}
 */
export function chooseTablePrefix(flags) {
  var o = flags || {};
  if (o.c4 === true) return 'fr_';
  if (o.c8 === true) return '';
  if (o.c8s2 === true) return 'er_';
  if (o.c4 == null && o.c8 == null && o.c8s2 == null) {
    if (o.form === 'c4') return 'fr_';
    if (o.form === 'c8') return '';
  }
  return 'er_';
}

/**
 * 纯函数：严格数字解析（拒绝 null/undefined/boolean/空串/对象/数组/非有限值）。
 * @param {*} v 原始值
 * @returns {number|null}
 */
function strictNum(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    var n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * 纯函数：解析 KVK 专属加速道具池串（140005，如 "5200044|5200045"）：
 * 按 | 拆分 trim，仅保留正整数 id，保持顺序并去重，输出 {type:1,id}。
 * @param {*} text 配置值串
 * @returns {Array<{type:number,id:number}>}
 */
export function parseSpeedItems(text) {
  var out = [];
  if (text == null) return out;
  var seen = {};
  var parts = String(text).split('|');
  for (var i = 0; i < parts.length; i++) {
    var s = String(parts[i]).trim();
    if (!s) continue;
    var n = strictNum(s);
    if (n == null || !Number.isInteger(n) || n <= 0) continue;
    if (seen[n]) continue;
    seen[n] = true;
    out.push({ type: 1, id: n });
  }
  return out;
}

/**
 * 纯函数：解析 DATACONFIG 1341 等资源类型列表串（如 "1|5|7"）为正整数数组。
 * @param {*} text 配置值串
 * @returns {number[]}
 */
export function parseRssTypeLimit(text) {
  var out = [];
  if (text == null) return out;
  var seen = {};
  var parts = String(text).split('|');
  for (var i = 0; i < parts.length; i++) {
    var s = String(parts[i]).trim();
    if (!s) continue;
    var n = strictNum(s);
    if (n == null || !Number.isInteger(n) || n <= 0) continue;
    if (seen[n]) continue;
    seen[n] = true;
    out.push(n);
  }
  return out;
}

/**
 * 纯函数：资源类型是否在受限列表中（DATACONFIG 1341 口径）。
 * @param {*} text 配置值串
 * @param {*} type resource_type
 * @returns {boolean}
 */
export function hasRssTypeLimit(text, type) {
  var t = strictNum(type);
  if (t == null) return false;
  var list = parseRssTypeLimit(text);
  for (var i = 0; i < list.length; i++) {
    if (list[i] === t) return true;
  }
  return false;
}

/**
 * 纯函数：镜像 EightCountryController.getResouceDistrictState(district) 的开放/关闭状态机：
 * o = stage1 + first_open；ServerTime < o → {state:0, leastTime:o-ServerTime}；
 * 否则 a = (ServerTime-o) % (open_time+close_time)：a >= open_time 关闭（least=周期余量），
 * 否则开放（least=open_time-a）。缺行/缺 stage/缺时间/周期非法一律 null（fail-closed）。
 * @param {object} row kvk_district 行
 * @param {*} stage1 活动第 2 个时间锚点（stages[1]）
 * @param {*} serverTime 服务器时间（秒）
 * @returns {{state:number,leastTime:number}|null}
 */
export function districtState(row, stage1, serverTime) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  var s1 = strictNum(stage1);
  var now = strictNum(serverTime);
  var firstOpen = strictNum(row.first_open);
  var openTime = strictNum(row.open_time);
  var closeTime = strictNum(row.close_time);
  if (s1 == null || now == null || firstOpen == null || openTime == null || closeTime == null)
    return null;
  if (openTime < 0 || closeTime < 0) return null;
  var cycle = openTime + closeTime;
  if (cycle <= 0) return null;
  var o = s1 + firstOpen;
  if (now < o) return { state: 0, leastTime: o - now };
  var a = (now - o) % cycle;
  if (a >= openTime) return { state: 0, leastTime: cycle - a };
  return { state: 1, leastTime: openTime - a };
}

/**
 * 纯函数：严格过滤 kvk_ark_resource 资源区行（season_id 严格相等且 type===2）。
 * @param {*} rows 行数组
 * @param {*} seasonId 当前赛季 id
 * @returns {object[]}
 */
export function arkResourceRows(rows, seasonId) {
  if (!Array.isArray(rows) || seasonId == null || typeof seasonId === 'boolean') return [];
  var out = [];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    if (row.season_id !== seasonId) continue;
    if (Number(row.type) !== 2) continue;
    out.push(row);
  }
  return out;
}

/**
 * 纯函数：严格过滤 kvk_ark_resource 方舟目标行（season_id 严格相等且 type===1）；
 * target_id 指向当前形态 kvk_building 的方舟行（build_type=10）。
 * @param {*} rows 行数组
 * @param {*} seasonId 当前赛季 id
 * @returns {object[]}
 */
export function arkTargetRows(rows, seasonId) {
  if (!Array.isArray(rows) || seasonId == null || typeof seasonId === 'boolean') return [];
  var out = [];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    if (row.season_id !== seasonId) continue;
    if (Number(row.type) !== 1) continue;
    out.push(row);
  }
  return out;
}

/**
 * 纯函数：按赛季 + district_refresh_arena 严格唯一匹配 kvk_district 行；
 * 缺失、重复歧义、非法入参一律 null（fail-closed）。
 * @param {*} rows kvk_district 行数组
 * @param {*} targetId 目标区 id（kvk_ark_resource.target_id / district_refresh_arena）
 * @param {*} seasonId 当前赛季 id
 * @returns {object|null}
 */
export function resolveDistrictRow(rows, targetId, seasonId) {
  if (!Array.isArray(rows) || seasonId == null || typeof seasonId === 'boolean') return null;
  if (targetId == null || typeof targetId === 'boolean') return null;
  var key = String(targetId).trim();
  if (!key) return null;
  var hits = [];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    if (row.season_id !== seasonId) continue;
    var arena = row.district_refresh_arena;
    if (arena == null || typeof arena === 'boolean') continue;
    if (String(arena).trim() !== key) continue;
    hits.push(row);
  }
  return hits.length === 1 ? hits[0] : null;
}

/**
 * 纯函数：解析 1029 SEARCH_HAMMER_BOSS_MAXLEVEL 响应数据。
 * 仅取 rs（雷神矿可见标记）与 rsMinLevel（资源搜索最低等级）；非法入参回 null。
 * @param {*} data 响应 data
 * @returns {{rs:boolean,rsMinLevel:number}|null}
 */
export function parseSearchHammerInfo(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  var rs;
  try {
    rs = !!data.rs;
  } catch (e) {
    return null;
  }
  var min = strictNum(data.rsMinLevel);
  return { rs: rs, rsMinLevel: min == null || min < 0 ? 0 : Math.floor(min) };
}

// ── 1029 只读状态（由 feat 在 KVK 侧按需更新；未加载一律 fail-closed） ─────
var searchHammerState = null;

/**
 * 写入 1029 解析结果（仅接受合法对象；非法返回 false 不覆盖旧值）。
 * @param {*} data 响应 data
 * @returns {boolean}
 */
export function setSearchHammerInfo(data) {
  var parsed = parseSearchHammerInfo(data);
  if (!parsed) return false;
  searchHammerState = parsed;
  return true;
}

/** 清空 1029 只读状态（测试/切形态用） */
export function resetSearchHammerInfo() {
  searchHammerState = null;
}

/** 当前 1029 只读状态（浅拷贝；未加载回 null） */
export function searchHammerInfo() {
  if (!searchHammerState) return null;
  return { rs: searchHammerState.rs, rsMinLevel: searchHammerState.rsMinLevel };
}

/** 雷神矿是否可见（_thorMineShowTag 口径：仅 1029.rs === true；未加载 fail-closed 回 false） */
export function thorMineShowTag() {
  return !!(searchHammerState && searchHammerState.rs);
}

/** 资源搜索最低等级（1029.rsMinLevel；未加载回 0） */
export function rsMinLevel() {
  return searchHammerState ? searchHammerState.rsMinLevel : 0;
}

// ── 符号解析（probe 仅缓存稳定的类/模块；实例每次现读） ───────────────────

/**
 * GameTools 类（ES 默认类 / CJS 直挂 / 命名空间兜底）。
 * @returns {object|null}
 */
function gameToolsClass() {
  return probe('KVK.GameTools', function () {
    var m = game.get(SYM.modules.gameTools);
    if (!m) return null;
    var cands = [ns(m), m.GameTools, m.default, m];
    for (var i = 0; i < cands.length; i++) {
      var c = cands[i];
      if (
        c &&
        (typeof c.isKVK === 'function' ||
          typeof c.isC4 === 'function' ||
          typeof c.isC8 === 'function' ||
          typeof c.isC8S2 === 'function' ||
          typeof c.getKVKOpenStatus === 'function' ||
          typeof c.getKvkStarNum === 'function')
      )
        return c;
    }
    return null;
  });
}

/** KVKTools 类（ES 默认类；提供 getTableNameByKey / isC4Open / isC8Open / isC8S2Open） */
function kvkToolsClass() {
  return probe('KVK.KVKTools', function () {
    var m = game.get('KVKTools');
    if (!m) return null;
    var cands = [ns(m), m.KVKTools, m.default, m];
    for (var i = 0; i < cands.length; i++) {
      var c = cands[i];
      if (
        c &&
        (typeof c.getTableNameByKey === 'function' ||
          typeof c.isC4Open === 'function' ||
          typeof c.isC8Open === 'function' ||
          typeof c.isC8S2Open === 'function')
      )
        return c;
    }
    return null;
  });
}

/** CrossUtils 类（isC4Open / isC8Open / isC8S2Open：NEightCountryController.instance.nowOpenType） */
function crossUtilsClass() {
  return probe('KVK.CrossUtils', function () {
    var m = game.get(SYM.modules.crossUtils);
    if (!m) return null;
    var cands = [ns(m), m.CrossUtils, m.default, m];
    for (var i = 0; i < cands.length; i++) {
      var c = cands[i];
      if (
        c &&
        (typeof c.isC4Open === 'function' ||
          typeof c.isC8Open === 'function' ||
          typeof c.isC8S2Open === 'function')
      )
        return c;
    }
    return null;
  });
}

/** SeasonMatchController 门面类（具名导出类；静态 getInstance() 由 subpack2 Real 接管后才有实例） */
function seasonMatchClass() {
  return probe('KVK.SeasonMatchController', function () {
    var m = game.get('SeasonMatchController');
    if (!m) return null;
    var cands = [
      m.SeasonMatchController,
      m.default && m.default.SeasonMatchController,
      ns(m),
      m.default,
      m,
    ];
    for (var i = 0; i < cands.length; i++) {
      var c = cands[i];
      if (!c) continue;
      if (typeof c.getInstance === 'function') return c;
      try {
        if ('instance' in c && c.instance) return c;
      } catch (e) {}
    }
    return null;
  });
}

/** 当前 SeasonMatchController 实例（每次现取，不缓存实例） */
function seasonMatchInstance() {
  try {
    var C = seasonMatchClass();
    if (!C) return null;
    if (typeof C.getInstance === 'function') {
      try {
        var inst = C.getInstance.call(C);
        if (inst) return inst;
      } catch (e) {}
    }
    try {
      if (C.instance) return C.instance;
    } catch (e) {}
  } catch (e) {}
  return null;
}

/**
 * NEightCountryController 门面类（具名导出类，静态 instance getter 未注入真实控制器时为 null）。
 * 模块名知识仅存在本 ACL；不缓存实例。
 * @returns {object|null}
 */
function neightCountryClass() {
  return probe('KVK.NEightCountryController', function () {
    var m = game.get('NEightCountryController');
    if (!m) return null;
    var cands = [
      m.NEightCountryController,
      m.default && m.default.NEightCountryController,
      ns(m),
      m.default,
      m,
    ];
    for (var i = 0; i < cands.length; i++) {
      var c = cands[i];
      if (!c) continue;
      if (typeof c === 'function') return c;
      try {
        if (
          'instance' in c ||
          typeof c.getInstance === 'function' ||
          'openStaus' in c ||
          '_openStaus' in c ||
          'KvkData' in c
        )
          return c;
      } catch (e) {}
    }
    return null;
  });
}

/**
 * KVK 总控实例（openStaus / KvkData.info.season）：优先 NEightCountryController.instance，
 * 门面未注入时兜底真实控制器 EightCountryController.Instance。每次现读。
 * @returns {object|null}
 */
function eightControllerInstance() {
  try {
    var C = neightCountryClass();
    if (C) {
      var inst;
      try {
        inst = C.instance;
      } catch (e) {}
      if (!inst && typeof C.getInstance === 'function') {
        try {
          inst = C.getInstance.call(C);
        } catch (e) {}
      }
      if (inst) return inst;
      try {
        if (C.openStaus !== undefined || C._openStaus !== undefined || C.KvkData) return C;
      } catch (e) {}
    }
  } catch (e) {}
  try {
    var m = game.get('EightCountryController');
    if (m) {
      var C2 = m.default || m.EightCountryController || ns(m) || m;
      var inst2;
      try {
        inst2 = C2.Instance;
      } catch (e) {}
      if (!inst2 && typeof C2.getInstance === 'function') {
        try {
          inst2 = C2.getInstance.call(C2);
        } catch (e) {}
      }
      if (inst2) return inst2;
      try {
        if (C2.openStaus !== undefined || C2._openStaus !== undefined || C2.KvkData) return C2;
      } catch (e) {}
    }
  } catch (e) {}
  return null;
}

/** PresetMarchController 实例（每次现读其公开实例 getter） */
function presetMarchInstance() {
  try {
    var m = game.get('PresetMarchController');
    if (!m) return null;
    var cands = [
      m.default && m.default.instance,
      m.instance,
      m.PresetMarchController && m.PresetMarchController.instance,
      ns(m) && ns(m).instance,
    ];
    for (var i = 0; i < cands.length; i++) {
      if (cands[i]) return cands[i];
    }
  } catch (e) {}
  return null;
}

/** 有限数值归一：null/''/NaN/Infinity → null，其余 Number(v) */
function finiteNumber(v) {
  if (v == null || v === '') return null;
  var n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** UserData.eightServerType 原始数值（无 UserData / 字段缺失 / 非有限 → null） */
function serverTypeRaw() {
  try {
    var u = userData();
    if (!u) return null;
    var raw;
    try {
      raw = u.eightServerType;
    } catch (e) {}
    if (raw == null) {
      try {
        raw = u._eightServerType;
      } catch (e) {}
    }
    if (raw == null || raw === '') return null;
    return finiteNumber(raw);
  } catch (e) {
    return null;
  }
}

// ── 形态与赛季期判定 ──────────────────────────────────────────────────

/** 当前 KVK 形态（'c4' | 'c8' | 'c8s2' | ''）；UserData 不可得时退回 GameTools.isC4/isC8/isC8S2 */
export function form() {
  var raw = serverTypeRaw();
  if (raw != null) return formFromServerType(raw);
  try {
    var T = gameToolsClass();
    if (T) {
      try {
        if (typeof T.isC4 === 'function' && T.isC4()) return 'c4';
      } catch (e) {}
      try {
        if (typeof T.isC8 === 'function' && T.isC8()) return 'c8';
      } catch (e) {}
      try {
        if (typeof T.isC8S2 === 'function' && T.isC8S2()) return 'c8s2';
      } catch (e) {}
    }
  } catch (e) {}
  return '';
}

/** eightServerType 原始值（读不到回 0，仅调试/展示用） */
export function eightServerType() {
  var raw = serverTypeRaw();
  return raw == null ? 0 : raw;
}

/** 是否处于 KVK 赛季形态（整季形态位，非图位）；符号缺失保守 false */
export function isKVK() {
  var raw = serverTypeRaw();
  if (raw != null) return formFromServerType(raw) !== '';
  try {
    var T = gameToolsClass();
    return !!(T && typeof T.isKVK === 'function' && T.isKVK());
  } catch (e) {
    return false;
  }
}

export function isC4() {
  return form() === 'c4';
}

export function isC8() {
  return form() === 'c8';
}

export function isC8S2() {
  return form() === 'c8s2';
}

/**
 * 当前形态展示名（未识别回 ''）。
 * @returns {string}
 */
export function formName() {
  return formLabel(form());
}

/**
 * 当前形态对应的 worldState kind（'kvk_c4' | 'kvk_c8' | 'kvk_c8s2' | ''）。
 * @returns {string}
 */
export function kind() {
  var f = form();
  if (f === 'c4') return 'kvk_c4';
  if (f === 'c8') return 'kvk_c8';
  if (f === 'c8s2') return 'kvk_c8s2';
  return '';
}

const OPEN_METHODS = {
  c4: ['isC4Open', 'isC4Marching'],
  c8: ['isC8Open', 'isC8Marching'],
  c8s2: ['isC8S2Open', 'isC8S2Marching'],
};

/**
 * 三形态激活位（赛季期/匹配期）：KVKTools.isXOpen 主路 → CrossUtils.isXOpen || SeasonMatchController.isXMarching 兜底。
 * @param {'c4'|'c8'|'c8s2'} f 形态
 * @returns {boolean|null} null=三路都不可判定（符号缺失，不得当 false 用于前缀兜底）
 */
function openFlag(f) {
  var names = OPEN_METHODS[f];
  if (!names) return null;
  // 1. KVKTools.isXOpen（游戏内真正被 getTableNameByKey 调用的入口）
  try {
    var K = kvkToolsClass();
    if (K && typeof K[names[0]] === 'function') {
      var kr = K[names[0]].call(K);
      if (kr !== undefined && kr !== null) return !!kr;
    }
  } catch (e) {}
  // 2. CrossUtils.isXOpen || SeasonMatchController.getInstance().isXMarching()
  var decided = false;
  var val = false;
  try {
    var C = crossUtilsClass();
    if (C && typeof C[names[0]] === 'function') {
      var cr = C[names[0]].call(C);
      decided = true;
      if (cr) val = true;
    }
  } catch (e) {}
  try {
    var SM = seasonMatchInstance();
    if (SM && typeof SM[names[1]] === 'function') {
      var sr = SM[names[1]].call(SM);
      decided = true;
      if (sr) val = true;
    }
  } catch (e) {}
  return decided ? val : null;
}

export function isC4Open() {
  return openFlag('c4') === true;
}

export function isC8Open() {
  return openFlag('c8') === true;
}

export function isC8S2Open() {
  return openFlag('c8s2') === true;
}

/**
 * 配置表前缀：镜像 KVKTools.getTableNameByKey（C4Open → fr_ / C8Open → 裸名 / 其余 → er_）。
 * 三形态判定全不可得时退回形态位兜底。
 * @returns {string}
 */
export function tablePrefix() {
  var c4 = openFlag('c4');
  if (c4 === true) return 'fr_';
  var c8 = openFlag('c8');
  if (c8 === true) return '';
  var c8s2 = openFlag('c8s2');
  if (c8s2 === true) return 'er_';
  return chooseTablePrefix({ c4: c4, c8: c8, c8s2: c8s2, form: form() });
}

/** 语义裸表名 → 当前形态实际表名（空 key 回 ''） */
export function tableName(key) {
  if (!key) return '';
  return tablePrefix() + String(key);
}

/** 按语义裸表名 + 主键只读查表行（表未就绪/符号缺失回 null） */
export function tableRow(key, id) {
  var tn = tableName(key);
  if (!tn) return null;
  return l10n.tableRow(tn, id);
}

/** 按语义裸表名只读整表行数组（表未就绪/符号缺失回 []） */
export function tableRows(key) {
  var tn = tableName(key);
  if (!tn) return [];
  return l10n.tableRows(tn);
}

/**
 * 当前赛季 id：优先 SeasonMatchController.getInstance().seasonData.seasonId，
 * 其次 NEightCountryController.instance.KvkData.info.season，缺省 0。
 * @returns {*}
 */
export function seasonId() {
  try {
    var SM = seasonMatchInstance();
    if (SM && SM.seasonData && SM.seasonData.seasonId) return SM.seasonData.seasonId;
  } catch (e) {}
  try {
    var inst = eightControllerInstance();
    var info = inst && inst.KvkData && inst.KvkData.info;
    if (info && info.season) return info.season;
  } catch (e) {}
  return 0;
}

/**
 * kvk_data_config 单行（按赛季切片）。纯读：返回 { ...row, value } 浅拷贝，绝不改写游戏表行。
 * 行缺失或 value 为空回 null（镜像 getECDataConfig）。
 * @param {number|string} id 配置 id
 * @returns {object|null}
 */
export function dataConfig(id) {
  try {
    var row = tableRow(TABLE_KVK_DATA_CONFIG, id);
    if (!row || !row.value) return null;
    var seg = sliceSeasonConfig(row.value, seasonId());
    return Object.assign({}, row, { value: seg });
  } catch (e) {
    return null;
  }
}

/** kvk_data_config 单行切片后的字符串值（读不到回 ''，镜像 getECDataConfigValue） */
export function dataConfigValue(id) {
  var row = dataConfig(id);
  return row ? String(row.value) : '';
}

/** 按当前赛季 id 严格过滤 kvk_data_config 行数组（镜像 ecDataFilter） */
export function dataConfigRows(rows) {
  return filterSeasonRows(rows, seasonId());
}

// ── 玩家只读态 ────────────────────────────────────────────────────────

/** UserData.kvkWBAN（混乱之源周/daily 额度计数；缺失回 0） */
export function kvkWBAN() {
  try {
    var u = userData();
    if (!u) return 0;
    var v;
    try {
      v = u.kvkWBAN;
    } catch (e) {}
    if (v == null) {
      try {
        v = u._kvkWBAN;
      } catch (e) {}
    }
    var n = finiteNumber(v);
    return n == null ? 0 : n;
  } catch (e) {
    return 0;
  }
}

/**
 * UserData.kvkWBAN 的可空只读投影：保留真实 0，缺失/空白/非法/负数/无 DataCenter 一律 null。
 * 主字段非空时以主字段为准（含非法值也不回落）；空白主字段才回落下划线字段。
 * 供「今日剩余次数」等需要区分「未读到」与「真实 0」的展示使用，与 kvkWBAN() 的 0 兜底口径分离。
 */
export function kvkWBANOptional() {
  function parseCount(v) {
    if (v == null) return null;
    if (typeof v === 'string') {
      if (v.trim() === '') return null;
      v = v.trim();
    }
    var n = finiteNumber(v);
    return n != null && n >= 0 ? n : null;
  }
  try {
    var u = userData();
    if (!u) return null;
    var primary;
    try {
      primary = u.kvkWBAN;
    } catch (e) {}
    if (primary != null && !(typeof primary === 'string' && primary.trim() === '')) {
      return parseCount(primary);
    }
    var fallback;
    try {
      fallback = u._kvkWBAN;
    } catch (e) {}
    return parseCount(fallback);
  } catch (e) {
    return null;
  }
}

/**
 * KVK 开放状态（GameTools.getKVKOpenStatus 优先，控制器 openStaus 兜底，缺失 -1）。
 * @returns {number}
 */
export function openStatus() {
  try {
    var T = gameToolsClass();
    if (T && typeof T.getKVKOpenStatus === 'function') {
      var n = finiteNumber(T.getKVKOpenStatus.call(T));
      if (n != null) return n;
    }
  } catch (e) {}
  try {
    var inst = eightControllerInstance();
    if (inst) {
      var s;
      try {
        s = inst.openStaus;
      } catch (e) {}
      if (s == null) {
        try {
          s = inst._openStaus;
        } catch (e) {}
      }
      var m = finiteNumber(s);
      if (m != null) return m;
    }
  } catch (e) {}
  return -1;
}

/** 奖励档是否开放（GameTools.isKVKRewardOpenStatus：openStatus >= 6） */
export function rewardOpen() {
  return openStatus() >= 6;
}

/**
 * 星级档：优先 910032 值的赛季切片，读不到用游戏默认串。纯函数解析，不依赖/不改写 CommonTools.starConfig。
 * @returns {Array<{min:number,max:number}>}
 */
export function starConfig() {
  var raw = dataConfigValue(DATA_CONFIG_STAR);
  return parseStarConfig(raw || KVK_STAR_DEFAULT);
}

/** 按当前星级档求星数（镜像 GameTools.getKvkStarNum；越界/畸形回 1） */
export function starNum(power) {
  return starNumFrom(starConfig(), power);
}

/** 服务器时间（DataCenter.DATA.ServerTime；读不到回 0） */
export function serverTime() {
  try {
    var m = game.get(SYM.modules.dataCenter);
    var t = m && m.DATA && m.DATA.ServerTime;
    var n = finiteNumber(t);
    return n == null ? 0 : n;
  } catch (e) {
    return 0;
  }
}

/**
 * 服务器日界零点（镜像 UserData.SystemZeroTime getter 的单次推进，但纯读不回写游戏字段）：
 * 非 0 且 `ServerTime - zero >= 86400` 时展示推进后的值。
 * @returns {number}
 */
export function systemZeroTime() {
  try {
    var u = userData();
    if (!u) return 0;
    var raw;
    try {
      raw = u._systemZeroTime;
    } catch (e) {}
    if (raw == null) {
      try {
        raw = u.SystemZeroTime;
      } catch (e) {}
    }
    var t = finiteNumber(raw);
    if (t == null) t = 0;
    if (t !== 0 && serverTime() - t >= 86400) t += 86400;
    return t;
  } catch (e) {
    return 0;
  }
}

/**
 * GameDefine.EnergyType 枚举值（按成员名取数值，不硬编码；缺失回 null）。
 * @param {string|number} name 枚举名（如 'Action' / 'SPECIAL_RESOURCE'）或直接数值
 * @returns {number|null}
 */
export function energyType(name) {
  if (typeof name === 'number') return Number.isFinite(name) ? name : null;
  if (typeof name !== 'string' || !name) return null;
  try {
    var m = game.get(SYM.modules.gameDefine);
    if (!m) return null;
    var d = m.default || null;
    var nsm = ns(m);
    var cands = [m.EnergyType, d && d.EnergyType, nsm && nsm.EnergyType];
    for (var i = 0; i < cands.length; i++) {
      var tab = cands[i];
      if (tab && tab[name] != null) return finiteNumber(tab[name]);
    }
  } catch (e) {}
  return null;
}

/**
 * 玩家体力只读投影：UserData.getEnergy(EnergyType 数值) → { point, pointMax, nextRecoverSec }。
 * @param {string|number} type EnergyType 名或数值
 * @returns {{point:number,pointMax:number,nextRecoverSec:number}|null}
 */
export function energy(type) {
  var t = typeof type === 'number' ? type : energyType(type);
  if (t == null) return null;
  try {
    var u = userData();
    if (!u || typeof u.getEnergy !== 'function') return null;
    var e = u.getEnergy(t);
    if (!e) return null;
    return {
      point: Number(e.Point) || 0,
      pointMax: Number(e.PointMax) || 0,
      nextRecoverSec: Number(e.NextPointRecoverTime) || 0,
    };
  } catch (err) {
    return null;
  }
}

/** DATACONFIG 原值（缺失/空串返回 ''） */
export function dataConfigRaw(id) {
  try {
    var row = l10n.tableRow('DATACONFIG', id);
    if (!row || row.value == null || row.value === '') return '';
    return String(row.value);
  } catch (e) {
    return '';
  }
}

/** 当前形态 KVK 专属加速道具池（kvk_data_config 140005 按赛季切片解析；读不到回 []） */
export function kvkSpeedItems() {
  return parseSpeedItems(dataConfigValue(DATA_CONFIG_KVK_SPEED_ITEM));
}

/** DATACONFIG 1341 资源类型限制列表（读不到回 []） */
export function rssTypeLimitList() {
  return parseRssTypeLimit(dataConfigRaw(DATA_CONFIG_RSS_LIMIT));
}

/** 当前资源类型是否受 DATACONFIG 1341 最低等级门槛约束 */
export function rssTypeLimited(type) {
  return hasRssTypeLimit(dataConfigRaw(DATA_CONFIG_RSS_LIMIT), type);
}

/** 是否老服（ServerId 有效且 === OriginServerId）；缺失/非法回 false */
export function isOriginServer() {
  var s = serverId();
  var o = originServerId();
  return s > 0 && o > 0 && s === o;
}

/** 活动第 2 个时间锚点 stages[1]（有限数；不可读回 null） */
export function stage1() {
  try {
    var inst = eightControllerInstance();
    var stages = inst && inst.KvkData && inst.KvkData.info && inst.KvkData.info.stages;
    if (!stages || typeof stages.length !== 'number') return null;
    return strictNum(stages[1]);
  } catch (e) {
    return null;
  }
}

/** 活动末个时间锚点 stages[last]（有限数；不可读回 null） */
export function stageLast() {
  try {
    var inst = eightControllerInstance();
    var stages = inst && inst.KvkData && inst.KvkData.info && inst.KvkData.info.stages;
    if (!stages || typeof stages.length !== 'number' || !stages.length) return null;
    return strictNum(stages[stages.length - 1]);
  } catch (e) {
    return null;
  }
}

/** 当前形态 kvk_district 整表行（只读；读不到回 []） */
export function districtRows() {
  return tableRows(TABLE_KVK_DISTRICT);
}

/** 当前形态+赛季的 kvk_ark_resource type=2 资源区行（只读；读不到回 []） */
export function currentArkResourceRows() {
  return arkResourceRows(tableRows(TABLE_KVK_ARK_RESOURCE), seasonId());
}

/** 当前形态+赛季的 kvk_ark_resource type=1 方舟目标行（只读；读不到回 []） */
export function arkTargets() {
  return arkTargetRows(tableRows(TABLE_KVK_ARK_RESOURCE), seasonId());
}

/** 按 id 只读查当前形态 kvk_building 行（方舟行 build_type=10；表未就绪回 null） */
export function buildingRow(id) {
  return tableRow(TABLE_KVK_BUILDING, id);
}

/** 按场次 id 只读查 fr_kvk_ark_match 行（跨形态共享表，直传裸名；非法入参/缺行回 null） */
export function arkMatchRow(id) {
  if (id == null || typeof id === 'boolean') return null;
  var key = String(id).trim();
  if (!key || key === '0') return null;
  return l10n.tableRow(TABLE_FR_KVK_ARK_MATCH, key);
}

/**
 * 按目标区 id 只读计算区开放状态（缺行/缺 stage/缺 ServerTime 一律 null，fail-closed）。
 * @param {*} targetId 目标区 id（kvk_ark_resource.target_id）
 * @returns {{state:number,leastTime:number}|null}
 */
export function districtStateFor(targetId) {
  try {
    var row = resolveDistrictRow(tableRows(TABLE_KVK_DISTRICT), targetId, seasonId());
    if (!row) return null;
    return districtState(row, stage1(), serverTime());
  } catch (e) {
    return null;
  }
}

/** 自身世界坐标（UserData.WorldCoord 只读；x/y 有限返回 {x,y}，否则 null） */
export function selfPos() {
  try {
    var u = userData();
    if (!u) return null;
    var c = u[SYM.dataProps.worldCoord];
    if (!c || typeof c !== 'object') return null;
    var x = strictNum(c.x);
    var y = strictNum(c.y);
    if (x == null || y == null) return null;
    return { x: x, y: y };
  } catch (e) {
    return null;
  }
}

/** PresetMarchController.instance.useGatherMarch（采集预设体系开关/偏移；缺失回 0） */
export function useGatherMarch() {
  try {
    var inst = presetMarchInstance();
    var n = finiteNumber(inst && inst.useGatherMarch);
    return n == null ? 0 : n;
  } catch (e) {
    return 0;
  }
}

/** UserData.ServerId（当前服号；缺失回 0） */
export function serverId() {
  try {
    var u = userData();
    if (!u) return 0;
    var v;
    try {
      v = u.ServerId;
    } catch (e) {}
    if (v == null) {
      try {
        v = u._serverId;
      } catch (e) {}
    }
    var n = finiteNumber(v);
    return n == null ? 0 : n;
  } catch (e) {
    return 0;
  }
}

/** UserData.OriginServerId（老服号；缺失回 0） */
export function originServerId() {
  try {
    var u = userData();
    if (!u) return 0;
    var v;
    try {
      v = u.OriginServerId;
    } catch (e) {}
    if (v == null) {
      try {
        v = u._originServerId;
      } catch (e) {}
    }
    var n = finiteNumber(v);
    return n == null ? 0 : n;
  } catch (e) {
    return 0;
  }
}

export const kvk = {
  TABLE_KVK_DATA_CONFIG,
  DATA_CONFIG_STAR,
  KVK_STAR_DEFAULT,
  TABLE_KVK_DISTRICT,
  TABLE_KVK_ARK_RESOURCE,
  TABLE_KVK_BUILDING,
  TABLE_FR_KVK_ARK_MATCH,
  DATA_CONFIG_KVK_SPEED_ITEM,
  DATA_CONFIG_RSS_LIMIT,
  CMD_KVK_JUDGE_CITY_IS_CONNECT,
  CMD_SEARCH_HAMMER_MAXLEVEL,
  parseSpeedItems,
  parseRssTypeLimit,
  hasRssTypeLimit,
  districtState,
  arkResourceRows,
  arkTargetRows,
  resolveDistrictRow,
  parseSearchHammerInfo,
  setSearchHammerInfo,
  resetSearchHammerInfo,
  searchHammerInfo,
  thorMineShowTag,
  rsMinLevel,
  kvkSpeedItems,
  rssTypeLimitList,
  rssTypeLimited,
  isOriginServer,
  stage1,
  stageLast,
  districtRows,
  currentArkResourceRows,
  arkTargets,
  buildingRow,
  arkMatchRow,
  districtStateFor,
  selfPos,
  dataConfigRaw,
  form,
  formName,
  kind,
  eightServerType,
  isKVK,
  isC4,
  isC8,
  isC8S2,
  isC4Open,
  isC8Open,
  isC8S2Open,
  tablePrefix,
  tableName,
  tableRow,
  tableRows,
  seasonId,
  dataConfig,
  dataConfigValue,
  dataConfigRows,
  kvkWBAN,
  kvkWBANOptional,
  openStatus,
  rewardOpen,
  starConfig,
  starNum,
  serverTime,
  systemZeroTime,
  energyType,
  energy,
  useGatherMarch,
  serverId,
  originServerId,
};
