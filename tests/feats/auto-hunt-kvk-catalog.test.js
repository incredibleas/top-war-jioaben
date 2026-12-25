// 自动打野 · KVK 目录派生（纯函数）+ 接线闸（离线源码闸）。
// 口径镜像游戏 MonthCardController.getAutoHuntMonsterList() 的 KVK 分支：
//   auto_hunt 遍历 → 基础闸（search_show / switch / 5001 / monster_type 40）→ 130137 四槽（偶=单打、奇=集结、前两槽=星级）。
// 本闸防回退到「KVK 图沿用本服静态目录」或「130137 读不到就猜怪种」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  EXCLUDED_GROUP,
  REFUGEE_GROUP,
  deriveKvkRows,
  parseShowSlots,
  starLevelRange,
} from '../../extension/src/feats/player/auto-hunt/kvk-catalog.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => readFileSync(path.join(root, p), 'utf8');

// ───────────── parseShowSlots：130137 四槽拆分 ─────────────
test('parseShowSlots：四槽按奇偶分成单打/集结，前两槽同时是星级池', () => {
  const s = parseShowSlots('1,2,3,4');
  assert.deepEqual(s.all, [1, 2, 3, 4]);
  assert.deepEqual(s.normal, [1, 3]);
  assert.deepEqual(s.assembler, [2, 4]);
  assert.deepEqual(s.star, [1, 2]);
});

test('parseShowSlots：0/负值/非数字槽丢弃（C8 s0 的 -2 就是空槽）', () => {
  const s = parseShowSlots('0,-2,5,6');
  assert.deepEqual(s.all, [5, 6]);
  assert.deepEqual(s.normal, [5]);
  assert.deepEqual(s.assembler, [6]);
  assert.deepEqual(s.star, []);
});

test('parseShowSlots：空串/null/纯文本 → 全空（调用方据此只留本服行）', () => {
  for (const v of ['', '   ', null, undefined, 'abc']) {
    const s = parseShowSlots(v);
    assert.deepEqual(s.all, []);
    assert.deepEqual(s.normal, []);
    assert.deepEqual(s.assembler, []);
    assert.deepEqual(s.star, []);
  }
});

// ───────────── starLevelRange：星级 → 906 等级区间 ─────────────
const STAR_CFG = [
  { min: 10, max: 20 },
  { min: 21, max: 30 },
  { min: 31, max: 40 },
];

test('starLevelRange：起止星取「首星 min ~ 末星 max」', () => {
  assert.deepEqual(starLevelRange(STAR_CFG, 1, 3), { min: 10, max: 40 });
  assert.deepEqual(starLevelRange(STAR_CFG, 2, 2), { min: 21, max: 30 });
});

test('starLevelRange：越界端点钳进档位（0/hi 超档数仍能出区间）', () => {
  assert.deepEqual(starLevelRange(STAR_CFG, 0, 9), { min: 10, max: 40 });
});

test('starLevelRange：档位不足/反序/空表/坏值 → null（该行跳过 906 搜索）', () => {
  assert.equal(starLevelRange(STAR_CFG, 3, 1), null);
  assert.equal(starLevelRange([], 1, 1), null);
  assert.equal(starLevelRange(null, 1, 1), null);
  assert.equal(starLevelRange([{ min: NaN, max: 30 }], 1, 1), null);
});

// ───────────── deriveKvkRows：闸门与档位 ─────────────
/** 一行 MONSTER_GROUP 的合成 stub */
const mg = (over) => ({ search_show: 1, switch: '', monster_type: 1, search_show_kvk: 1, ...over });

/**
 * 环境 stub：rows 是 auto_hunt 的 monster_group 序列，groups 是 MONSTER_GROUP 表。
 * @param {number[]} rows auto_hunt 行（只用到 monster_group）
 * @param {object} groups id → MONSTER_GROUP 行
 * @param {*} showKvk 130137 原值
 * @param {function(string):boolean|null} [functionOn]
 */
function env(rows, groups, showKvk, functionOn) {
  return {
    autoHuntRows: rows.map((id) => ({ monster_group: id })),
    monsterGroup: (id) => groups[id] || null,
    showKvk: () => showKvk,
    functionOn: functionOn || (() => true),
    label: (row, id) => `L${id}`,
  };
}

test('deriveKvkRows：130137 读不到 → 空目录（不猜怪种）', () => {
  const groups = { 9101: mg({ search_show_kvk: 1 }) };
  assert.deepEqual(deriveKvkRows(env([9101], groups, '')), []);
  assert.deepEqual(deriveKvkRows(env([9101], groups, '-2,-2,-2,-2')), []);
});

test('deriveKvkRows：偶槽=单打（pointType 1，star 行），奇槽=集结（pointType 3）', () => {
  const groups = {
    9101: mg({ search_show_kvk: 1 }),
    9102: mg({ search_show_kvk: 2 }),
    9103: mg({ search_show_kvk: 3 }),
    9104: mg({ search_show_kvk: 4 }),
    9105: mg({ search_show_kvk: 5 }),
  };
  const rows = deriveKvkRows(env([9101, 9102, 9103, 9104, 9105], groups, '1,2,3,4'));
  assert.deepEqual(
    rows.map((r) => r.key),
    ['kvk:9101', 'kvk:9102', 'kvk:9103', 'kvk:9104'],
  );
  const by = Object.fromEntries(rows.map((r) => [r.key, r]));
  // 前两槽命中 = 星级怪（906 等级由 910032 折算），主档位仍按奇偶分单打/集结
  assert.equal(by['kvk:9101'].pointType, 1);
  assert.equal(by['kvk:9101'].levelMode, 'star');
  assert.deepEqual(by['kvk:9101'].modes, ['single', 'combo']);
  assert.equal(by['kvk:9102'].pointType, 3);
  assert.equal(by['kvk:9102'].levelMode, 'star');
  assert.deepEqual(by['kvk:9102'].modes, ['rally5', 'rally10']);
  // 后两槽 = 非星级：单打走 dynamic（玩家等级 ±偏移），集结走 server（1029 十级档）
  assert.equal(by['kvk:9103'].levelMode, 'dynamic');
  assert.equal(by['kvk:9104'].levelMode, 'server');
  // KVK 行一律默认不勾、默认数量 1，不继承本服行为
  for (const r of rows) {
    assert.equal(r.defaultOn, false);
    assert.equal(r.defaultCount, 1);
    assert.equal(r.map, undefined, '派生层不标 map，由调用方按图补齐');
  }
});

test('deriveKvkRows：基础闸（search_show 0 / switch 关 / monster_type 40）', () => {
  const groups = {
    9111: mg({ search_show_kvk: 1, search_show: 0 }),
    9112: mg({ search_show_kvk: 1, switch: 'some_func' }),
    9113: mg({ search_show_kvk: 1, monster_type: 40 }),
  };
  const rows = deriveKvkRows(env([9111, 9112, 9113], groups, '1,2,3,4', (f) => f !== 'some_func'));
  assert.deepEqual(rows, []);
});

test('deriveKvkRows：switch 读不到（null）时保守保留该行', () => {
  const groups = { 9121: mg({ search_show_kvk: 1, switch: 'some_func' }) };
  const rows = deriveKvkRows(env([9121], groups, '1,2,3,4', () => null));
  assert.deepEqual(
    rows.map((r) => r.key),
    ['kvk:9121'],
  );
  assert.equal(rows[0].switchKey, 'some_func');
});

test('deriveKvkRows：难民营(12)/混合集结(5001)/无 group 行/重复 group 一律不进目录', () => {
  const groups = {
    [REFUGEE_GROUP]: mg({ search_show_kvk: 1 }),
    [EXCLUDED_GROUP]: mg({ search_show_kvk: 1 }),
    9131: mg({ search_show_kvk: 1 }),
  };
  const rows = deriveKvkRows(
    env([REFUGEE_GROUP, EXCLUDED_GROUP, 9139, 9131, 9131], groups, '1,2,3,4'),
  );
  assert.deepEqual(
    rows.map((r) => r.key),
    ['kvk:9131'],
  );
});

test('deriveKvkRows：标签取给出值，取不到回 #id', () => {
  const groups = { 9141: mg({ search_show_kvk: 1 }) };
  const e = env([9141], groups, '1,2,3,4');
  const rows = deriveKvkRows(e);
  assert.equal(rows[0].label, 'L9141');
  e.label = () => '';
  assert.equal(deriveKvkRows(e)[0].label, '#9141');
});

// ───────────── 接线闸：autoHunt 主体的地图门与并集存档 ─────────────
test('autoHunt 目录按图切换：可见目录随图变，存档对齐用两图并集', () => {
  const src = read('extension/src/feats/player/auto-hunt/index.js');
  assert.match(src, /function visibleCatalog\(\)/, 'visibleCatalog 缺失');
  assert.match(src, /function storageCatalog\(\)/, 'storageCatalog（并集）缺失');
  assert.ok(
    /get catalog\(\)\s*\{\s*return visibleCatalog\(\);/.test(src),
    'huntlist.catalog 必须是 visibleCatalog() getter（随图实时换行集）',
  );
  assert.ok(
    /get storageCatalog\(\)\s*\{\s*return storageCatalog\(\);/.test(src),
    'huntlist.storageCatalog 必须给出并集（否则切图会剔掉另一张图的行）',
  );
});

test('autoHunt 运行期地图门：只派当前图的行，难民营两图共用', () => {
  const src = read('extension/src/feats/player/auto-hunt/index.js');
  assert.match(src, /const MAP_HOME = 'h'/, 'MAP_HOME 缺失');
  assert.match(src, /const MAP_KVK = 'k'/, 'MAP_KVK 缺失');
  assert.match(src, /const MAP_ANY = '\*'/, 'MAP_ANY 缺失');
  assert.ok(
    /if \(s\.on && \(s\.map === tag \|\| s\.map === MAP_ANY\)\) segs\.push\(s\);/.test(src),
    'cyclePass 必须按当前地图标签过滤行（本服行坐标在 KVK 图不成立）',
  );
  assert.ok(
    /mo\.key === 'refugeeCamp' \? MAP_ANY : MAP_HOME/.test(src),
    '难民营必须标记 MAP_ANY（求救信每日配额账号级，两图共用一行 key）',
  );
  assert.ok(!/kvk:12|kvk:5001/.test(src), '不得把 12/5001 造进 KVK 目录');
});

test('autoHunt 目录守卫：切图/切形态/表就绪时重建 segs 并推面板刷新', () => {
  const src = read('extension/src/feats/player/auto-hunt/index.js');
  assert.match(src, /function catalogSig\(\)/, 'catalogSig 缺失');
  assert.match(src, /function syncCatalog\(\)/, 'syncCatalog 缺失');
  assert.ok(
    /async function cyclePass\(\)\s*\{\s*staminaWakeMs = 0;\s*syncCatalog\(\);/.test(src),
    'cyclePass 开头必须跑目录守卫',
  );
  assert.ok(
    /lastHuntRows = byKey;\s*lastCatalogSig = catalogSig\(\);/.test(src),
    'normalizeHunt 必须落账目录签名（否则守卫拿不到基线）',
  );
  assert.ok(
    /if \(catalogSig\(\) === lastCatalogSig\) return;[\s\S]{0,200}pokePanel\(\{ rebuild: 'autoHunt' \}\)/.test(
      src,
    ),
    '签名变化必须 push 一次整卡刷新（WORLD_CHANGE 不广播 UI_REFRESH）',
  );
  const block = src.match(/function syncCatalog\(\) \{[\s\S]*?\n\}/);
  assert.ok(
    block && !/lastCatalogSig = /.test(block[0]),
    '签名只由 normalizeHunt 落账，避免守卫自证',
  );
});

test('autoHunt 计数与攻打上限按行 key 记（账号级），不随切图刷走', () => {
  const src = read('extension/src/feats/player/auto-hunt/index.js');
  assert.match(
    src,
    /dailyState\.counts\[key\] = \(dailyState\.counts\[key\] \| 0\) \+ 1;/,
    '今日已打必须按行 key 落 dailyState',
  );
  assert.ok(
    (src.match(/bumpDailyCount\(seg\.key\)/g) || []).length >= 2,
    '派发计数必须用 seg.key（不是地图/pointType）',
  );
  assert.ok(!/counts\[[^\]]*(mapTag|MAP_KVK|MAP_HOME|onKvkMap)/.test(src), '计数键不得掺地图归属');
  // 存档对齐保留目录外历史行：切图/换季回来设置还在
  const hl = read('extension/src/core/ui/field-types/huntlist.js');
  assert.ok(
    /for \(const r of prev\) \{[\s\S]{0,200}next\.push\(\{ \.\.\.r \}\)/.test(hl),
    'alignCatalog 必须把目录外历史行原样保留',
  );
});

test('autoHunt 星级行：levelMode star 走 910032 折算，不落 1029 查询', () => {
  const src = read('extension/src/feats/player/auto-hunt/index.js');
  assert.match(
    src,
    /if \(mo\.levelMode === 'star'\) return starBounds\(\);/,
    'boundsForMonster 缺 star 分支',
  );
  assert.match(src, /function starBounds\(\)/, 'starBounds 缺失');
  assert.ok(
    /if \(seg\.levelMode === 'star'\) \{[\s\S]{0,600}starLevelRange\(sc, sLo, sHi\)/.test(src),
    'effectiveHuntRange 必须用 starLevelRange 折算 906 区间',
  );
  // reactor 闸门：KVK 图也在运行范围（本服图/KVK 图都能打野）
  assert.ok(/kinds: \['homeland', 'kvk'\]/.test(src), 'autoHunt 运行范围必须含 kvk');
});
