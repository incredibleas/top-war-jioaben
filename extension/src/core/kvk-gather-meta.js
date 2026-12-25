/**
 * KVK 中立区采集纯元数据（core，UI 与 feat 共用的唯一真相）。
 *
 * 为什么放 core：区域字母/资源类型/队伍预设既要被 kvkGather 引擎用，也要被
 * core/ui/field-types 渲染；UI 不能 import feats（架构闸），故把「无副作用的静态事实」收口于此。
 * 数值来自三形态 live 配置表与只读预览（C4 8 区 / C8 10 区 / C8S2 18 独立区，跳过 I）。
 * 区域多边形（选区与 901 窗口用）在 `kvk-area-geo.js` / `kvk-area-select.js`，本文件只管点位与字母集。
 */

/** @typedef {{label:string,short:string,world:[number,number],worldPx:[number,number],ratio:string,areas:string}} FormMeta */

/** @type {Object<string, FormMeta>} 三形态基础元数据（world=游戏坐标轴范围，worldPx=真实世界像素尺寸） */
export const KVK_FORMS = {
  c4: {
    label: '曙光四国 C4',
    short: '曙光四国',
    world: [1280, 1280],
    worldPx: [143360, 103680],
    ratio: '112:81 横图',
    areas: 'ABCDEFGH',
  },
  c8: {
    label: '永恒八国 C8',
    short: '永恒八国',
    world: [768, 1536],
    worldPx: [86016, 124416],
    ratio: '56:81 竖图',
    areas: 'ABCDEFGHIJ',
  },
  c8s2: {
    label: '曙光八国 S2',
    short: '曙光八国 S2',
    world: [1144, 1144],
    worldPx: [128128, 92664],
    ratio: '112:81 横图',
    areas: 'ABCDEFGHJKLMNOPQRS',
  },
};

/**
 * 各形态区域点位（真实坐标 + 资源区分页，page=1 初/2 中/3 高）。
 * 坐标与 live `kvk_district.position` 对齐；C8S2 跳过字母 I（与游戏 18 区命名一致）。
 * @type {Object<string, Array<{area:string,x:number,y:number,page:number}>>}
 */
export const AREA_POINTS = {
  c4: [
    { area: 'A', x: 914, y: 370, page: 1 },
    { area: 'B', x: 910, y: 914, page: 1 },
    { area: 'C', x: 368, y: 910, page: 1 },
    { area: 'D', x: 370, y: 370, page: 1 },
    { area: 'E', x: 782, y: 496, page: 2 },
    { area: 'F', x: 780, y: 780, page: 2 },
    { area: 'G', x: 492, y: 784, page: 2 },
    { area: 'H', x: 500, y: 498, page: 2 },
  ],
  c8: [
    { area: 'A', x: 164, y: 354, page: 1 },
    { area: 'B', x: 600, y: 354, page: 1 },
    { area: 'C', x: 600, y: 1188, page: 1 },
    { area: 'D', x: 164, y: 1188, page: 1 },
    { area: 'E', x: 230, y: 490, page: 2 },
    { area: 'F', x: 534, y: 490, page: 2 },
    { area: 'G', x: 534, y: 1050, page: 2 },
    { area: 'H', x: 230, y: 1050, page: 2 },
    { area: 'I', x: 288, y: 604, page: 3 },
    { area: 'J', x: 476, y: 946, page: 3 },
  ],
  c8s2: [
    { area: 'A', x: 572, y: 90, page: 1 },
    { area: 'B', x: 1040, y: 108, page: 1 },
    { area: 'C', x: 1064, y: 570, page: 1 },
    { area: 'D', x: 1040, y: 1036, page: 1 },
    { area: 'E', x: 572, y: 1054, page: 1 },
    { area: 'F', x: 108, y: 1036, page: 1 },
    { area: 'G', x: 80, y: 570, page: 1 },
    { area: 'H', x: 108, y: 108, page: 1 },
    { area: 'J', x: 573, y: 199, page: 2 },
    { area: 'K', x: 926, y: 216, page: 2 },
    { area: 'L', x: 940, y: 572, page: 2 },
    { area: 'M', x: 928, y: 924, page: 2 },
    { area: 'N', x: 575, y: 943, page: 2 },
    { area: 'O', x: 218, y: 928, page: 2 },
    { area: 'P', x: 204, y: 574, page: 2 },
    { area: 'Q', x: 215, y: 217, page: 2 },
    { area: 'R', x: 372, y: 372, page: 3 },
    { area: 'S', x: 772, y: 768, page: 3 },
  ],
};

/** 采集资源类型（顺序即摘要拼接顺序；value 为 RESOURCE.resource_type 字符串） */
export const GATHER_TYPES = [
  { value: '7', label: '粮食', short: '粮' },
  { value: '5', label: '石油', short: '油' },
  { value: '1', label: '金矿', short: '金' },
  { value: '20', label: '雷神', short: '雷' },
  { value: '10', label: '钻石', short: '钻' },
];

/** 自动下田面板家族（与 autoFarm RULE_OPTS 同序，供 KVK 行默认金矿时复用） */
export const FAMILY_OPTS = [
  { value: '7', long: '金矿', short: '金' },
  { value: '1', long: '石油', short: '油' },
  { value: '5', long: '粮食', short: '田' },
  { value: '16', long: '雷神', short: '雷' },
];

/**
 * 资源区字母 → 游戏地图编号（仅 C8S2 有实机证据）。
 *
 * 2026-12-24 只读核查：C8S2 地图方形 HUD 小地图标 16 个区域编号，外环 `A1–H1`
 * （A1 正上、顺时针 B1..G1、H1 左上），内环 `A2–H2` 同向。资源区点位环向与该编号完全同序：
 * 外圈 A 正上→B 右上→C 右→D 右下→E 下→F 左下→G 左→H 左上，故 A–H 即 A1–H1；
 * 内圈 J 正上→K 右上→L 右→M 右下→N 下→O 左下→P 左→Q 左上，故 J–Q 即 A2–H2。
 * 中心 R/S 在地图上没有编号，保持字母（不编造）。C4/C8 的小地图未见同套编号，一律保持字母。
 * @type {Object<string, Object<string, string>>}
 */
export const MAP_LABELS = {
  c8s2: {
    A: 'A1',
    B: 'B1',
    C: 'C1',
    D: 'D1',
    E: 'E1',
    F: 'F1',
    G: 'G1',
    H: 'H1',
    J: 'A2',
    K: 'B2',
    L: 'C2',
    M: 'D2',
    N: 'E2',
    O: 'F2',
    P: 'G2',
    Q: 'H2',
  },
};

/**
 * 区域展示名：有地图编号证据的形态给编号（`A2`），否则/缺号回字母原样。
 * @param {string} form
 * @param {string} area
 * @returns {string}
 */
export function areaLabel(form, area) {
  const row = MAP_LABELS[form];
  const hit = row && area ? row[area] : '';
  return hit || String(area || '');
}

/**
 * 当前形态有效区域字母（严格镜像游戏/预览口径）：
 * C4 A–H；C8 season 1 A–H、其它 A–J；C8S2 A–H、J–S（跳过 I）。未知形态回 ''。
 * @param {string} form
 * @param {*} seasonId
 * @returns {string}
 */
export function validLettersFor(form, seasonId) {
  if (form === 'c4') return KVK_FORMS.c4.areas;
  if (form === 'c8') return seasonId === 1 ? 'ABCDEFGH' : KVK_FORMS.c8.areas;
  if (form === 'c8s2') return KVK_FORMS.c8s2.areas;
  return '';
}

/**
 * 某形态全部区域点位（未知形态回 []；每次返回新数组，调用方可安全排序）。
 * @param {string} form
 * @returns {Array<{area:string,x:number,y:number,page:number}>}
 */
export function areaPoints(form) {
  const rows = AREA_POINTS[form] || [];
  return rows.map((d) => ({ area: d.area, x: d.x, y: d.y, page: d.page }));
}

/**
 * 资源类型摘要（按 GATHER_TYPES 顺序，`-` 分隔；全不选 `未选`）。
 * @param {string[]} types
 * @returns {string}
 */
export function typesSummary(types) {
  const arr = (Array.isArray(types) ? types : []).map(String);
  const picked = GATHER_TYPES.filter((t) => arr.indexOf(t.value) !== -1);
  return picked.length ? picked.map((t) => t.short).join('-') : '未选';
}

/**
 * 队伍 → 出征预设参数：
 *   1..8  → 战斗预设 `{index:team, type:0}`；
 *   9..16 → 采集预设 `{index:team-8, type:1}`，有 `useGatherMarch` 偏移时按竞品口径
 *           `offset*10 + (team-9) + 1`（选档未实机校准）。
 * @param {number} team 1..16（1–8 战斗 / 9–16 采集）
 * @param {number} [useGatherMarch] PresetMarchController.useGatherMarch
 * @returns {{index:number,type:number}}
 */
export function presetArgsForTeam(team, useGatherMarch) {
  const n = Number(team);
  if (Number.isInteger(n) && n >= 1 && n <= 8) return { index: n, type: 0 };
  const t = Number.isInteger(n) && n >= 9 && n <= 16 ? n : 9;
  const off = Number(useGatherMarch);
  const base = Number.isFinite(off) && off > 0 ? Math.floor(off) * 10 : 0;
  return { index: base + (t - 9) + 1, type: 1 };
}
