// 联盟集结 · KVK 图目录口径。
// 动机：本服图按 search_show===22 取集结页签，KVK 图下这条列恒不命中（KVK 怪种的 search_show 是 0/其他），
//   直接放开 kinds 会让目录空成只剩难民营。游戏侧 AllianceAssemlbyBossPanel 的 KVK 分支改用
//   ECDataConfig 130137 的集结档（奇位）+ data_config 941304 指定的惧星；本测试锁定这份镜像口径与切图缓存。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = readFileSync(
  path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../extension/src/feats/alliance/alliance-rally/index.js',
  ),
  'utf8',
);

function slice(from, to) {
  const at = src.indexOf(from);
  assert.ok(at > 0, from + ' not found');
  return src.slice(at, src.indexOf(to));
}

test('spec.kinds 放开 kvk：KVK 整季都在 kind=kvk 下运行', () => {
  assert.match(src, /kinds: \['homeland', 'kvk'\]/);
});

test('onKvkMap 用地图轴判图（C8 整季都能切回本服图，赛季位会误判）', () => {
  const body = slice('function onKvkMap(', 'function parseKvkSlots(');
  assert.match(body, /worldState\.mapKind\(\)/);
  assert.match(body, /kvk_c4/);
  assert.match(body, /kvk_c8/);
  assert.match(body, /kvk_c8s2/);
});

test('parseKvkSlots：偶位=单打档、奇位=集结档，0/负值/非数字丢弃', () => {
  const body = slice('function parseKvkSlots(', 'function buildTableRows(');
  assert.match(body, /i % 2 === 0 \? normal : assembler/);
  assert.match(body, /if \(!isFinite\(v\) \|\| v <= 0\) continue;/);
});

test('buildTableRows：KVK 图按 130137 集结档 + 941304 惧星入选，本服 search_show 闸不生效', () => {
  const body = slice('function buildTableRows(', 'for (var i = 0; i < ahRows.length');
  assert.match(body, /kvkSlots = parseKvkSlots\(kvk\.dataConfigValue\(CFG_KVK_SEARCH_SHOW\)\)/);
  assert.match(body, /kvkThorGroup = Number\(kvk\.dataConfigValue\(CFG_KVK_THOR_GROUP\)\) \|\| 0/);
  const loop = slice('if (kvkMap) {\n      // 集结档', 'if (mg.switch');
  assert.match(loop, /kvkSlots\.assembler\.indexOf\(kvkTag\) < 0/);
  assert.match(loop, /itemId === kvkThorGroup/);
  assert.match(loop, /\} else if \(Number\(mg\.search_show\) !== SS_RALLY\) \{/);
});

test('catalogSig 把地图归属与 KVK 形态/赛季/130137 一起进缓存键', () => {
  const body = slice('function catalogSig()', 'function catalog()');
  assert.match(body, /if \(!onKvkMap\(\)\) return 'h';/);
  assert.match(body, /kvk\.form\(\)/);
  assert.match(body, /kvk\.seasonId\(\)/);
  assert.match(body, /CFG_KVK_SEARCH_SHOW/);
  const cat = slice('function catalog()', 'function learnTarget(');
  assert.match(cat, /catalogCache\.sig === sig/);
  assert.match(cat, /sig: sig/);
});

test('切图后广播 rebuild：签名变了才重建行集（否则面板停在另一张图的怪种）', () => {
  const body = slice('bus.on(EVT.WORLD_CHANGE', 'function rowOfItem(');
  assert.match(body, /sig = catalogSig\(\)/);
  assert.match(body, /if \(sig === catalogSigBuilt\) return;/);
  assert.match(body, /catalogCache = null;/);
  assert.match(body, /bus\.emit\(EVT\.UI_REFRESH, \{ rebuild: 'allianceRally' \}\)/);
  // 构建目录时就记账，判据两侧才会同源
  const cat = slice('function catalog()', 'function learnTarget(');
  assert.match(cat, /catalogSigBuilt = sig;/);
});
