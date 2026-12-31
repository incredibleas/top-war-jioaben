// core/map.js 领地底座单测：1083 顶点串解码 + 灰边还原 + 射线法点内判定（报文实证锚点，非臆造）。
// 锚点来源 dashcam-rec-20261230T135058-11981629951662-1798609858330：本盟 aid=400917391、sid=3828 的
// 首个多边形前四顶点 ["563079311","569079912","575079311","576079401"]，与 1001 领地方块（主城 (694,482)、
// 菱形中心 (693,469)）对拍一致——解码公式 game x=floor(l%1e6/100)-100 / game y=floor(l/1e6)-100。
// 灰边锚点：同批录制的顶点串十位（floor(l%100/10)）非 0 即 realColor（游戏画灰边 #5e6266 = 电站失效）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { decodeTerritoryPolys, buildGreyRegions, inGreyArea, greyRatioInRect, pointInPoly } =
  await import('../../extension/src/core/map.js');

test('decodeTerritoryPolys：10 位顶点串 → game 坐标 + 逐边灰标记（锚点 563079311→(693,463)）', () => {
  const rings = decodeTerritoryPolys([['563079311', '569079912', '575079311', '576079401']]);
  assert.equal(rings.length, 1);
  assert.deepEqual(rings[0].pts, [
    { x: 693, y: 463 },
    { x: 699, y: 469 },
    { x: 693, y: 475 },
    { x: 694, y: 476 },
  ]);
  // 末两位 11/12/11/01：个位是角型（丢弃），十位 1/1/1/0 是灰标记
  assert.deepEqual(rings[0].grey, [1, 1, 1, 0]);
});

test('decodeTerritoryPolys：非法入参与退化环（<3 顶点/非数值）跳过，不抛错', () => {
  assert.deepEqual(decodeTerritoryPolys(null), []);
  assert.deepEqual(decodeTerritoryPolys([['1', '2']]), []);
  const rings = decodeTerritoryPolys([['abc', '1381050111', '1394051412', '1397051111']]);
  assert.deepEqual(rings[0].pts, [
    { x: 401, y: 1281 },
    { x: 414, y: 1294 },
    { x: 411, y: 1297 },
  ]);
  assert.deepEqual(rings[0].grey, [1, 1, 1]); // 十位全 1：整环灰边
});

test('buildGreyRegions：连续灰边按 len+1 顶点闭合成灰区，隔断的灰边分成两块', () => {
  const ring = {
    pts: [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ],
    // 边 0(0,0→10,0) 与边 1(10,0→10,10) 灰；边 2、3 活
    grey: [1, 1, 0, 0],
  };
  const g = buildGreyRegions([ring]);
  assert.equal(g.verts, 4);
  assert.equal(g.greyEdges, 2);
  assert.equal(g.polys.length, 1);
  assert.deepEqual(g.polys[0], [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
  ]);
  assert.equal(inGreyArea(g, 8, 4, 0), true); // 灰三角形内
  assert.equal(inGreyArea(g, 2, 8, 0), false); // 活边区
});

test('buildGreyRegions：跨首尾的灰边合成一段（不拆成两段缺角的灰区）', () => {
  const ring = {
    pts: [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ],
    // 边 3(0,10→0,0) 与边 0(0,0→10,0) 灰：环上首尾相连，天然是一段
    grey: [1, 0, 0, 1],
  };
  const g = buildGreyRegions([ring]);
  assert.equal(g.greyEdges, 2);
  assert.equal(g.polys.length, 1);
  assert.deepEqual(g.polys[0], [
    { x: 0, y: 10 },
    { x: 0, y: 0 },
    { x: 10, y: 0 },
  ]);
});

test('buildGreyRegions：单条灰边退化成带宽线段，pad 决定它拦多宽的带', () => {
  const ring = {
    pts: [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ],
    grey: [1, 0, 0, 0],
  };
  const g = buildGreyRegions([ring]);
  assert.equal(g.polys.length, 0);
  assert.equal(g.segs.length, 1);
  assert.equal(inGreyArea(g, 5, 1, 2), true); // 距线 1 格 < pad 2
  assert.equal(inGreyArea(g, 5, 4, 2), false); // 距线 4 格
  assert.equal(inGreyArea(g, 5, 1, 0), false); // pad=0 只认线上
  assert.equal(inGreyArea(null, 5, 1, 2), false);
});

test('buildGreyRegions：整环灰边 → 灰区就是原多边形；全活环不产灰区', () => {
  const pts = [
    { x: 0, y: -5 },
    { x: 10, y: 0 },
    { x: 0, y: 5 },
    { x: -10, y: 0 },
  ];
  const allGrey = buildGreyRegions([{ pts, grey: [1, 1, 1, 1] }]);
  assert.equal(allGrey.polys.length, 1);
  assert.equal(inGreyArea(allGrey, 0, 0, 0), true);
  assert.equal(greyRatioInRect(allGrey, -3, -2, 6, 4, 0), 1); // 整窗落在灰区内（样点全命中）

  const allLive = buildGreyRegions([{ pts, grey: [0, 0, 0, 0] }]);
  assert.deepEqual(allLive.polys, []);
  assert.deepEqual(allLive.segs, []);
  assert.equal(greyRatioInRect(allLive, 0, -5, 10, 10, 0), 0);
});

test('greyRatioInRect：半灰领地的窗占比落在 0 与 1 之间（铺窗灰闸用）', () => {
  const pts = [
    { x: 0, y: 0 },
    { x: 12, y: 0 },
    { x: 12, y: 12 },
    { x: 0, y: 12 },
  ];
  const g = buildGreyRegions([{ pts, grey: [1, 1, 0, 0] }]); // 上半三角灰
  const r = greyRatioInRect(g, 0, 0, 12, 12, 0);
  assert.ok(r > 0.2 && r < 0.8, `ratio=${r}`);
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
