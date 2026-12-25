/**
 * core/resource.js —— 资源田「编号真相 + 纯查询」薄底座（对齐 map / item / march 的核心模块范式）
 *
 * 定位：只收口「跨 feat 复用的 RESOURCE 配置表事实与只读查询」，不做玩法聚合。
 * 目前唯一的复用者是「按 (家族, 等级) 用 906 搜普通田」这条链路——自动下田（auto-farm/normal-scan）
 * 与机械田建造（mech-build）都要把「田家族 + 等级」翻译成 906 的 groupType（RESOURCE 行 id），
 * 也都要把应答/账本里的 itemId 反查回家族/等级。这段翻译是纯查表、无副作用、跨 feat 同口径，
 * 故从 normal-scan 抽出下沉；此前两处各抄一份是隐患，收口后单一真相。
 *
 * ⚠ 编号轴隔离（历史上踩过的坑，务必读）：本模块涉及两条家族轴，金/油/粮三族恰好完全错位：
 *  ① 面板家族码（面板勾选/账本/inferFamily 用的族码）：1=石油 / 5=粮食 / 7=金矿 / 16=雷神；
 *  ② 田组码 = floor(RESOURCE.id/100)（906 groupType、856 target.itemId 都在此轴）：1=金矿 / 5=石油 / 7=粮食 / 16=雷神。
 *  两轴换算必须经 fieldGroupOf/familyOfFieldGroup，**严禁把面板码直接当组码扫表**（曾因此让「粮食」任务派兵
 *  去采了石油田——面板 5 扫到田组 5xx=石油，实录 10001 实证采 506 只涨 oila）。组码依据三方实证：
 *  mech-build 四元组表（采油塔落 506、采粮塔落 706、采金塔落 106）、MarchTools 源码（RESOURCE 行
 *  resource_type 决定资源图标，506 行=Oila 石油）、10001 PUSH_RESOURCE 采集实测。
 *  机械田「塔」是另一条轴：bid 前缀 floor(bid/1000)（51 金 / 52 油 / 53 粮 / 71 雷神），
 *  以及职业 buffId（1101001 采金…）——那是建塔玩法私货，只有 mech-build 用，**不在本模块**，
 *  由 mech-build 自持「面板家族 ↔ 塔 bid 前缀 ↔ 落点田组 ↔ buff」四元组表。
 *  RESOURCE 表的 resource_type 字段是第三套（游戏 ResourceType 枚举：1=Coin 金 / 5=Oila 油 / 7=Soil 粮 / 20=雷神），
 *  本模块只在 lvl6-scanner 侧用它换算面板码，不把它当组码用。
 *
 * 等级天花板：906 只能搜到 1~5 级普通田；6 级田非 906 可达，只由「遗迹区域刷新」邮件开出
 *  （pointType 恒 38，即 core/map.js 的 FORTRESS_RES_POINT_TYPE），故本模块把通用起始上界钉为 RESOURCE_MAX_LEVEL=5。雷神族无 4/5 级行，
 *  groupTypeFor(16, 4|5) 自然返回 0，调用方据此跳过发包——天花板由「表里有没有这一行」隐式表达，
 *  无需为每族另立硬编码上限（实证金/油/粮到 5、雷神到 3，全量查询普通田实测）。
 *  逐档下探的调用方拿不到「该族到几级」会白撞空行，故本模块另外提供 maxLevelForFamily(family) 作为族级上界查询。
 *
 * 依赖方向：core → game-api（只经 l10n 能力 API 读 RESOURCE 表与 kvk/gameData 只读投影，不 game.get、不摸 window.pocketcc）；
 * core → core/map.js（只取 pointType=38 这一常量真相，地图字典本身归 map）。
 */
import { l10n, kvk, gameData } from './game-api.js';
import { FORTRESS_RES_POINT_TYPE } from './map.js';

/** @type {number} 906 可搜的普通田通用等级上界（6 级非 906 可达，见文件头） */
export const RESOURCE_MAX_LEVEL = 5;
/** @type {number} 遗迹田（6 级田）itemId 的组前缀：floor(id/100)=15（报文实证 itemId 1514/1515），与家族编码轴（组 1 金/5 油/7 粮/16 雷神）不相交 */
export const RELIC_ITEM_GROUP = 15;
/** @type {number} 遗迹田矿脉级（普通田到不了这一级） */
export const RELIC_LEVEL = 6;
/** @type {number} 遗迹田 pointType 别名（单一真相在 core/map.js 的 POINT_TYPES，本模块只做语义转名） */
export const RELIC_POINT_TYPE = FORTRESS_RES_POINT_TYPE;

/**
 * @type {Object<number,number>} 面板家族码 → 田组码（floor(RESOURCE.id/100)）双向映射的唯一真相。
 * 金/油/粮三族错位：面板 1 油/5 粮/7 金 ↔ 田组 1 金/5 油/7 粮（16 雷神两轴同号）。
 * 依据：mech-build 四元组实录取证（采油塔落 506 / 采粮塔落 706 / 采金塔落 106）+ MarchTools 源码
 * （RESOURCE 行 resource_type=Oila 的 506 是石油）+ 10001 采集实测。
 */
const FIELD_GROUP_OF_FAMILY = { 1: 5, 5: 7, 7: 1, 16: 16 };
/** @type {Object<number,number>} 面板家族码 → 田组码（FIELD_GROUP_OF_FAMILY 反向） */
const FAMILY_OF_FIELD_GROUP = { 5: 1, 7: 5, 1: 7, 16: 16 };

/** @type {number} RESOURCE.is_visible 本服口径（同 getNowIsVisible） */
export const RESOURCE_VISIBLE_HOMELAND = 1;
/** @type {number} RESOURCE.is_visible 永恒八国 C8 口径 */
export const RESOURCE_VISIBLE_C8 = 2;
/** @type {number} RESOURCE.is_visible 曙光四国 C4 / 曙光八国 S2 口径 */
export const RESOURCE_VISIBLE_C4 = 3;
/** @type {number} 雷神矿 resource_type（show_need_level / _thorMineShowTag 门控对象） */
export const RESOURCE_TYPE_THOR = 20;

/** 面板家族码 → RESOURCE.resource_type（1 油→5 / 5 粮→7 / 7 金→1 / 16 雷神→20） */
const RESOURCE_TYPE_OF_FAMILY = { 1: 5, 5: 7, 7: 1, 16: 20 };
/** 田组码 → RESOURCE.resource_type（1 金→1 / 5 油→5 / 7 粮→7 / 16 雷神→20） */
const RESOURCE_TYPE_OF_FIELD_GROUP = { 1: 1, 5: 5, 7: 7, 16: 20 };
/** RESOURCE.resource_type → 面板家族码（1 金→7 / 5 油→1 / 7 粮→5 / 20 雷神→16） */
const FAMILY_OF_RESOURCE_TYPE = { 1: 7, 5: 1, 7: 5, 20: 16 };

/**
 * 面板家族码 → 田组码（floor(RESOURCE.id/100)）。凡要把「面板勾选/任务族」交给 906 搜索的
 * 调用方（normal-scan 的 groupTypeFor、mech-build 的落点判定），必须先经本函数换算。
 * @param {number} family 面板家族码（1 油 / 5 粮 / 7 金 / 16 雷神）
 * @returns {number} 田组码（1 金 / 5 油 / 7 粮 / 16 雷神）；未知面板码返回 0
 */
export function fieldGroupOf(family) {
  return FIELD_GROUP_OF_FAMILY[family | 0] || 0;
}

/**
 * 田组码（floor(itemId/100)）→ 面板家族码：856 target.itemId / 906 应答行反查「这是哪族的田」时用。
 * @param {number} group 田组码（floor(RESOURCE.id/100)）
 * @returns {number} 面板家族码；非资源田组（如遗迹 15）返回 0
 */
export function familyOfFieldGroup(group) {
  return FAMILY_OF_FIELD_GROUP[group | 0] || 0;
}

/**
 * 面板家族码 → RESOURCE.resource_type（跨形态表行匹配的稳定键；KVK 行 id 段 17/18/19/21/45 不再对应田组码）。
 * @param {number} family 面板家族码（1 油 / 5 粮 / 7 金 / 16 雷神）
 * @returns {number} resource_type（1 金 / 5 油 / 7 粮 / 20 雷神）；未知回 0
 */
export function resourceTypeOfFamily(family) {
  return RESOURCE_TYPE_OF_FAMILY[family | 0] || 0;
}

/**
 * 田组码 → RESOURCE.resource_type。
 * @param {number} fieldGroup 田组码（1 金 / 5 油 / 7 粮 / 16 雷神）
 * @returns {number} resource_type；未知回 0
 */
export function resourceTypeOfFieldGroup(fieldGroup) {
  return RESOURCE_TYPE_OF_FIELD_GROUP[fieldGroup | 0] || 0;
}

/**
 * RESOURCE.resource_type → 面板家族码（resourceMeta 反查口径；钻石 10 等非采集族回 0）。
 * @param {number} resourceType 游戏 ResourceType
 * @returns {number} 面板家族码；非法/非四族回 0
 */
export function familyOfResourceType(resourceType) {
  return FAMILY_OF_RESOURCE_TYPE[resourceType | 0] || 0;
}

/**
 * 当前 RESOURCE.is_visible 口径（同世界搜索 getNowIsVisible：C4/C8S2=3、C8=2、其余=1）。
 * @returns {number}
 */
export function resourceVisibleFlag() {
  try {
    if (kvk.isC4() || kvk.isC8S2()) return RESOURCE_VISIBLE_C4;
    if (kvk.isC8()) return RESOURCE_VISIBLE_C8;
  } catch (e) {}
  return RESOURCE_VISIBLE_HOMELAND;
}

function inKvkResourceMode() {
  try {
    return !!(kvk.isC4() || kvk.isC8() || kvk.isC8S2());
  } catch (e) {
    return false;
  }
}

function thorGatePass(row, kvkMode) {
  if (!kvkMode) return true;
  var need = Number(row && row.show_need_level);
  if (!Number.isFinite(need)) need = 0;
  var level = 0;
  try {
    level = Number(gameData.level()) || 0;
  } catch (e) {
    level = 0;
  }
  if (level < need) return false;
  try {
    return !!kvk.thorMineShowTag();
  } catch (e) {
    return false;
  }
}

function rowResourceType(row) {
  if (row && row.resource_type != null) {
    var rt = Number(row.resource_type);
    if (Number.isFinite(rt)) return rt | 0;
  }
  var id = Number(row && row.id) || 0;
  if (!id) return 0;
  return resourceTypeOfFieldGroup(Math.floor(id / 100));
}

function rowVisibleInMode(row, vis, kvkMode) {
  if (!row || typeof row !== 'object') return false;
  if (row.is_visible != null) {
    var iv = Number(row.is_visible);
    if (!Number.isFinite(iv) || iv !== vis) return false;
  }
  if (kvkMode && rowResourceType(row) === RESOURCE_TYPE_THOR) return thorGatePass(row, kvkMode);
  return true;
}

function resourceGateKey() {
  var kvkMode = inKvkResourceMode();
  if (!kvkMode) return 'h' + resourceVisibleFlag();
  var level = 0;
  try {
    level = Number(gameData.level()) || 0;
  } catch (e) {
    level = 0;
  }
  var thor = false;
  try {
    thor = !!kvk.thorMineShowTag();
  } catch (e) {
    thor = false;
  }
  return 'k' + resourceVisibleFlag() + ':' + (thor ? 1 : 0) + ':' + level;
}

/**
 * 面板家族的 906 搜索最低等级：仅 KVK 下老服（ServerId === OriginServerId）且 DATACONFIG 1341
 * 包含该资源类型时取 1029.rsMinLevel；1029 未加载时 fail-closed 返回 RESOURCE_MAX_LEVEL+1（调用方应跳过发包）。
 * @param {number} family 面板家族码（1 油 / 5 粮 / 7 金 / 16 雷神）
 * @returns {number} 最低等级（常规为 1..5；fail-closed 为 6）
 */
export function minLevelForFamily(family) {
  try {
    if (!inKvkResourceMode()) return 1;
    var rt = resourceTypeOfFamily(family);
    if (!rt) return RESOURCE_MAX_LEVEL + 1;
    if (!kvk.isOriginServer()) return 1;
    if (!kvk.rssTypeLimited(rt)) return 1;
    var info = kvk.searchHammerInfo();
    if (!info) return RESOURCE_MAX_LEVEL + 1;
    return info.rsMinLevel >= 1 ? info.rsMinLevel : 1;
  } catch (e) {
    return inKvkResourceMode() ? RESOURCE_MAX_LEVEL + 1 : 1;
  }
}

/** @type {Object<string, number>} `${gateKey}|${fieldGroup}_${level}` → groupType（RESOURCE 行 id）缓存 */
var groupTypeCache = {};
/** @type {Object<string, number>} `${gateKey}|f${family}` → 该族在 RESOURCE 表里的最高可见等级缓存 */
var familyMaxCache = {};

/**
 * 资源家族（面板家族码轴）在 RESOURCE 表里的最高可见等级：按当前形态 is_visible 口径与雷神可见门过滤，
 * 命中行按 resource_type 归族（KVK 行 id 段不是田组码）。实证 C4/C8S2 最高 3、C8 最高 1、本服 5/3。
 * @param {number} family 面板家族码（1 油 / 5 粮 / 7 金 / 16 雷神）
 * @returns {number} 该族最高可见等级；表未就绪/该族无行回 0（KVK 下调用方按无可用等级 fail-closed）
 */
export function maxLevelForFamily(family) {
  var gate = resourceGateKey();
  var ck = gate + '|f' + (family | 0);
  if (familyMaxCache[ck] != null) return familyMaxCache[ck];
  var rt = resourceTypeOfFamily(family);
  var max = 0;
  if (rt) {
    var rows = l10n.tableRows('RESOURCE') || [];
    var vis = resourceVisibleFlag();
    var kvkMode = inKvkResourceMode();
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      if (!row) continue;
      if (!rowVisibleInMode(row, vis, kvkMode)) continue;
      if (rowResourceType(row) !== rt) continue;
      var lv = Number(row.level) || 0;
      if (lv > max) max = lv;
    }
  }
  if (max) familyMaxCache[ck] = max;
  return max;
}

/**
 * (田组, 等级) → groupType（RESOURCE 表行 id）：田组 = floor(id/100)，等级取该行 .level 字段（非 id%100）。
 * 实证：id 506（田组 5=石油）的 level=5、1603 的 level=3。首次扫表命中即缓存；该族该级无行（如雷神 4/5 级）返回 0。
 * ⚠ 入参是**田组码**不是面板家族码：面板码（1 油/5 粮/7 金）必须先过 fieldGroupOf 换算。
 * @param {number} fieldGroup 田组码（1 金 / 5 油 / 7 粮 / 16 雷神，即 floor(itemId/100)）
 * @param {number} level 田等级（1~5）
 * @returns {number} RESOURCE 行 id（906 的 groupType），未命中 0
 */
export function groupTypeFor(fieldGroup, level) {
  var gate = resourceGateKey();
  var ck = gate + '|' + fieldGroup + '_' + level;
  if (groupTypeCache[ck] != null) return groupTypeCache[ck];
  var rt = resourceTypeOfFieldGroup(fieldGroup);
  if (!rt) return 0;
  var rows = l10n.tableRows('RESOURCE') || [];
  var vis = resourceVisibleFlag();
  var kvkMode = inKvkResourceMode();
  var gid = 0;
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!row) continue;
    if (!rowVisibleInMode(row, vis, kvkMode)) continue;
    var id = Number(row.id) || 0;
    if (!id) continue;
    if (rowResourceType(row) !== rt) continue;
    if ((Number(row.level) || 0) !== level) continue;
    gid = id;
    break;
  }
  if (gid) groupTypeCache[ck] = gid;
  return gid;
}

/**
 * itemId → 田元数据（反查面板家族/等级）：itemId 即 RESOURCE 行 id（军团 856 的 target.itemId、
 * 906/901 应答的 r.itemId 同源）。family 回**面板家族码**（内部经 familyOfFieldGroup 换算组码），
 * 等级回该行 .level。遗迹田组 15 不是资源田组，family 回 0（调用方按拿不到处理）；
 * 6 级田的家族真值以 auto-farm/lvl6-scanner 池内换算为准，不在本底座职责内。
 * @param {number|string} itemId RESOURCE 行 id
 * @returns {{family:number, level:number}|null} 查不到行回 null
 */
export function resourceMeta(itemId) {
  var id = Number(itemId) || 0;
  if (!id) return null;
  var row = l10n.tableRow('RESOURCE', String(id));
  if (!row) return null;
  var group = Math.floor(id / 100);
  var family = group === RELIC_ITEM_GROUP ? 0 : familyOfFieldGroup(group);
  if (!family && group !== RELIC_ITEM_GROUP) family = familyOfResourceType(rowResourceType(row));
  return { family: family, level: Number(row.level) || 0 };
}

/**
 * itemId 是否指向遗迹田（6 级田）：跨 feat 的单一判据，**不依赖任何玩法的候选池是否已加载**。
 * 两条轴任一命中即为真：① floor(id/100)=15（纯 id 轴，RESOURCE 表未就绪也成立）；
 * ② 该行 .level ≥ 6（6 级田只由遗迹刷新邮件开出，普通田 906 搜不到）。
 * itemId 缺失或查不到行回 false（按「非遗迹」处理）：采集行军的 target.itemId 由军团 856 恒带，
 * 缺号只在进场极早期，此时宁可放行撤回，也不把普通田误锁成不可撤的遗迹田。
 * @param {number|string} itemId RESOURCE 行 id（856 target.itemId 与 901/906 应答 r.itemId 同源）
 * @returns {boolean}
 */
export function isRelicItemId(itemId) {
  var id = Number(itemId) || 0;
  if (!id) return false;
  if (Math.floor(id / 100) === RELIC_ITEM_GROUP) return true;
  var row = l10n.tableRow('RESOURCE', String(id));
  return !!(row && (Number(row.level) || 0) >= RELIC_LEVEL);
}

/**
 * 行军/点目标是否为遗迹田（6 级田）：「遗迹田永不撤回」全局不变量的单一判据。
 * 三条轴任一命中即为真（按硬度排序，不依赖任何玩法的候选池是否已加载）：
 *   ① targetType === 38（与 901 pointType 同轴，报文实证 856 条目恒带：普通田 4 / 遗迹田 38，不靠 RESOURCE 表）；
 *   ② itemId 组前缀 floor(id/100)=15（纯 id 轴）；③ RESOURCE 该行 .level ≥ 6。
 * 都取不到时回 false（按「非遗迹」处理）：宁可放行撤回，也不把普通田误锁成不可撤的遗迹田。
 * @param {{itemId?:number|string, targetType?:number}|null} target 归一化 March.target 或含 itemId/targetType 的行军快照
 * @returns {boolean}
 */
export function isRelicTarget(target) {
  if (!target || typeof target !== 'object') return false;
  if ((Number(target.targetType) || 0) === RELIC_POINT_TYPE) return true;
  return isRelicItemId(target.itemId);
}

/** 清空缓存（页面级优化，跨会话/复位时不保留） */
export function resetCache() {
  groupTypeCache = {};
  familyMaxCache = {};
}

/** 资源田查询底座单例（对齐 map / item / march 的命名空间范式；具名导出与本体同源） */
export const resource = {
  RESOURCE_MAX_LEVEL,
  RELIC_ITEM_GROUP,
  RELIC_LEVEL,
  RELIC_POINT_TYPE,
  RESOURCE_VISIBLE_HOMELAND,
  RESOURCE_VISIBLE_C8,
  RESOURCE_VISIBLE_C4,
  RESOURCE_TYPE_THOR,
  fieldGroupOf,
  familyOfFieldGroup,
  resourceTypeOfFamily,
  resourceTypeOfFieldGroup,
  familyOfResourceType,
  resourceVisibleFlag,
  minLevelForFamily,
  groupTypeFor,
  maxLevelForFamily,
  resourceMeta,
  isRelicItemId,
  isRelicTarget,
  resetCache,
};
