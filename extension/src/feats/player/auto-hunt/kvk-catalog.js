/**
 * KVK 自动打野目录派生（纯函数 + 注入式读表，本文件不 import 任何游戏 API）。
 *
 * 口径镜像游戏 `MonthCardController.getAutoHuntMonsterList()` 的 KVK 分支：
 *   遍历 `auto_hunt`（与 `MONSTER_GROUP` 同序）→ 基础闸（`search_show != 0`、`switch` 为 FunctionOn、
 *   排除 5001、`monster_type 40` 需雷神科技 Buff）→ `isKVK()` 分支改判 `search_show_kvk`，
 *   其值须命中 `ECDataConfig 130137`（`kvk_search_show`）按 `,` 拆出的四槽：偶数位 `[o0,o2]` = 单打档
 *   （`pointType 1`，走 NORMAL）、奇数位 `[o1,o3]` = 集结档（`pointType 3`，走 ASSEMBLER）。
 *   `judgeMonsterStar` 只看前两槽（`o0/o1`）命中者，即星级怪（1–5 星，906 的 minLevel/maxLevel 由 910032 折算）。
 *
 * 读不到 130137（表未就绪/赛季行缺）时返回空目录：调用方据此只留本服行，绝不猜怪种。
 */

/** @type {number} 难民营 group：本服/KVK 共用同一行（同一份求救信每日配额），由调用方追加 */
export const REFUGEE_GROUP = 12;
/** @type {number} 混合集结（5001）：官方打野清单显式排除 */
export const EXCLUDED_GROUP = 5001;
/** @type {number} 雷神科技 Buff 怪（9100 惧星-4000）：需 buff 值非 0 才列，本层不读该 buff ⇒ 一律不列 */
const BUFF_MONSTER_TYPE = 40;

/**
 * 解析 `ECDataConfig 130137` 四槽。
 * 负值（如 C8 s0 的 `-2`）表示该槽本季无怪，直接丢弃；空串/非数字同样丢弃。
 * @param {*} text 130137 值串（`,` 分隔，期望四段）
 * @returns {{normal:number[], assembler:number[], star:number[], all:number[]}} 各槽命中的 `search_show_kvk` 值
 */
export function parseShowSlots(text) {
  var normal = [];
  var assembler = [];
  var star = [];
  var all = [];
  var parts = String(text == null ? '' : text).split(',');
  for (var i = 0; i < parts.length; i++) {
    var v = Number(String(parts[i]).trim());
    if (!isFinite(v) || v <= 0) continue;
    all.push(v);
    if (i % 2 === 0) normal.push(v);
    else assembler.push(v);
    if (i < 2) star.push(v);
  }
  return { normal: normal, assembler: assembler, star: star, all: all };
}

/**
 * 星级区间 → 906 的等级区间。
 * `910032` 按 `段序,min,max|...` 拆出的段序即 1-based 星级；取「起始星的 min ~ 结束星的 max」为闭区间。
 * @param {Array<{min:number,max:number}>} starCfg 星级档（`parseStarConfig` 结果）
 * @param {number} loStar 起始星级（含，1-based）
 * @param {number} hiStar 结束星级（含，1-based）
 * @returns {{min:number,max:number}|null} 档位不足或值非法回 null（调用方跳过该行）
 */
export function starLevelRange(starCfg, loStar, hiStar) {
  var list = Array.isArray(starCfg) ? starCfg : [];
  if (!list.length) return null;
  var lo = Math.max(1, loStar | 0);
  var hi = Math.min(list.length, hiStar | 0);
  if (!(lo <= hi)) return null;
  var a = list[lo - 1];
  var b = list[hi - 1];
  var min = a ? Number(a.min) : NaN;
  var max = b ? Number(b.max) : NaN;
  if (!isFinite(min) || !isFinite(max)) return null;
  if (min > max) {
    var t = min;
    min = max;
    max = t;
  }
  return { min: min | 0, max: max | 0 };
}

/**
 * 从 `auto_hunt` 行数组派生当前形态的 KVK 目录。
 * @param {object} env 注入的只读环境
 * @param {Array<object>} env.autoHuntRows `auto_hunt` 整表行
 * @param {function(number):object|null} env.monsterGroup `MONSTER_GROUP` 按 id 查行
 * @param {function():*} env.showKvk `ECDataConfig 130137` 原值
 * @param {function(string):boolean|null} env.functionOn 功能开关是否开启（读不到回 null）
 * @param {function(object,number):string} env.label 行标签（`MONSTER_GROUP` 行 + id）
 * @returns {Array<object>} 目录行（表序），读不到槽位时为空数组
 */
export function deriveKvkRows(env) {
  var out = [];
  var e = env || {};
  var slots = parseShowSlots(typeof e.showKvk === 'function' ? e.showKvk() : '');
  if (!slots.all.length) return out;
  var rows = Array.isArray(e.autoHuntRows) ? e.autoHuntRows : [];
  var seen = {};
  for (var i = 0; i < rows.length; i++) {
    var id = Number(rows[i] && rows[i].monster_group);
    if (!(id > 0) || id === REFUGEE_GROUP || id === EXCLUDED_GROUP) continue;
    if (seen[id]) continue; // 同 group 多行（单打/集结各一行）只留首行：档位以 130137 槽位判定
    var mg = typeof e.monsterGroup === 'function' ? e.monsterGroup(id) : null;
    if (!mg) continue;
    if (Number(mg.search_show) === 0) continue;
    var sw = mg.switch ? String(mg.switch) : '';
    if (sw && typeof e.functionOn === 'function' && e.functionOn(sw) === false) continue;
    if (Number(mg.monster_type) === BUFF_MONSTER_TYPE) continue;
    var tag = Number(mg.search_show_kvk);
    if (!isFinite(tag)) continue;
    var pointType = slots.normal.indexOf(tag) >= 0 ? 1 : slots.assembler.indexOf(tag) >= 0 ? 3 : 0;
    if (!pointType) continue;
    var star = slots.star.indexOf(tag) >= 0;
    seen[id] = true;
    out.push({
      key: 'kvk:' + id,
      label: typeof e.label === 'function' ? String(e.label(mg, id) || '#' + id) : '#' + id,
      groupType: id,
      pointType: pointType,
      levelMode: star ? 'star' : pointType === 1 ? 'dynamic' : 'server',
      modes: pointType === 1 ? ['single', 'combo'] : ['rally5', 'rally10'],
      defaultMode: pointType === 1 ? 'single' : 'rally5',
      defaultCount: 1,
      defaultOn: false,
      maxCount: 0,
      openItem: 0,
      switchKey: sw,
    });
  }
  return out;
}
