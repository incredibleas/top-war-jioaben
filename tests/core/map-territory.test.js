// core/map.js 领地底座单测：1083 顶点串解码 + 射线法点内判定（报文实证锚点，非臆造）。
// 锚点来源 dashcam-rec-20261230T135058-11981629951662-1798609858330：本盟 aid=400917391、sid=3828 的
// 首个多边形前四顶点 ["563079311","569079912","575079311","576079401"]，与 1001 领地方块（主城 (694,482)、
// 菱形中心 (693,469)）对拍一致——解码公式 game x=floor(l%1e6/100)-100 / game y=floor(l/1e6)-100。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { decodeTerritoryPolys, pointInPoly } = await import('../../extension/src/core/map.js');

test('decodeTerritoryPolys：10 位顶点串 → game 坐标（实证锚点 563079311→(693,463)；角型末两位丢弃）', () => {
  const polys = decodeTerritoryPolys([['563079311', '569079912', '575079311', '576079401']]);
  assert.equal(polys.length, 1);
  assert.deepEqual(polys[0], [
    { x: 693, y: 463 },
    { x: 699, y: 469 },
    { x: 693, y: 475 },
    { x: 694, y: 476 },
  ]);
});

test('decodeTerritoryPolys：非法入参与退化环（<3 顶点/非数值）跳过，不抛错', () => {
  assert.deepEqual(decodeTerritoryPolys(null), []);
  assert.deepEqual(decodeTerritoryPolys([['1', '2']]), []);
  assert.deepEqual(decodeTerritoryPolys([['abc', '1381050111', '1394051412', '1397051111']]), [
    [
      { x: 401, y: 1281 },
      { x: 414, y: 1294 },
      { x: 411, y: 1297 },
    ],
  ]);
});

test('pointInPoly：菱形内/外/边线容差（领地粗筛用；权威地权仍以 901 应答 allianceAreaOwner 为准）', () => {
  const diamond = [
    { x: 0, y: -5 },
    { x: 10, y: 0 },
    { x: 0, y: 5 },
    { x: -10, y: 0 },
  ];
  assert.equal(pointInPoly(0, 0, diamond), true); // 中心
  assert.equal(pointInPoly(0, 4, diamond), true); // 靠内边界
  assert.equal(pointInPoly(20, 5, diamond), false); // 远处外接框内但菱形外
  assert.equal(pointInPoly(10, 0.2, diamond), true); // 边线 ~0.5 容差放行（田心压线不误杀）
  assert.equal(pointInPoly(0, 0, null), false);
});
