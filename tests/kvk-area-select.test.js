// KVK 中立区几何/选址纯函数单测：多边形归属、档位口径、最少 901 窗口、自动选址策略。
// 数据来自 kvk-area-geo.js / kvk-gather-meta.js，零网络/零游戏符号。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const {
  areaOfPoint,
  distToPoly,
  districtPoly,
  districtWindows,
  orderWindows,
  pageOf,
  pickTarget,
  pointInPoly,
} = await import('../extension/src/core/kvk-area-select.js');
const { KVK_AREA_GEO } = await import('../extension/src/core/kvk-area-geo.js');
const { AREA_POINTS, MAP_LABELS, areaLabel } =
  await import('../extension/src/core/kvk-gather-meta.js');

const W = 60;
const H = 90;

const forms = Object.keys(KVK_AREA_GEO);

test('几何表自洽：三形态每区都有合法多边形，与 AREA_POINTS 区表一一对应', () => {
  assert.deepEqual(forms.sort(), ['c4', 'c8', 'c8s2']);
  for (const form of forms) {
    const g = KVK_AREA_GEO[form];
    assert.ok(g.mapW > 0 && g.mapH > 0, form + ' 地图尺寸缺失');
    const geoCodes = Object.keys(g.districts).sort();
    const metaCodes = AREA_POINTS[form].map((r) => r.area).sort();
    assert.deepEqual(geoCodes, metaCodes, form + ' 区字母集合与 AREA_POINTS 不一致');
    for (const area of geoCodes) {
      const poly = districtPoly(form, area);
      assert.ok(poly, form + ':' + area + ' 多边形缺失');
      assert.equal(poly.length % 2, 0, form + ':' + area + ' 坐标数应为偶数');
      assert.ok(poly.length >= 6, form + ':' + area + ' 顶点不足 3 个');
      for (const v of poly) assert.ok(Number.isFinite(v), form + ':' + area + ' 含非法坐标');
    }
  }
  assert.equal(districtPoly('c9', 'A'), null);
  assert.equal(districtPoly('c4', 'Z'), null);
});

test('档位口径 = AREA_POINTS.page；未知形态/区回 0', () => {
  for (const form of forms)
    for (const row of AREA_POINTS[form])
      assert.equal(pageOf(form, row.area), row.page, form + ':' + row.area);
  assert.equal(pageOf('c9', 'A'), 0);
  assert.equal(pageOf('c4', 'Z'), 0);
  // 档位分布：c4 两级、c8 三级、c8s2 三级
  const hist = (form) => {
    const m = {};
    for (const row of AREA_POINTS[form]) m[row.page] = (m[row.page] || 0) + 1;
    return m;
  };
  assert.deepEqual(hist('c4'), { 1: 4, 2: 4 });
  assert.deepEqual(hist('c8'), { 1: 4, 2: 4, 3: 2 });
  assert.deepEqual(hist('c8s2'), { 1: 8, 2: 8, 3: 2 });
});

test('点归属：每个区中心命中自身，跨区不串；距离区内为 0、区外为正、非法为 Infinity', () => {
  for (const form of forms) {
    for (const row of AREA_POINTS[form]) {
      assert.equal(
        areaOfPoint(form, row.x, row.y),
        row.area,
        form + ' 中心点归属错位: ' + row.area,
      );
      const poly = districtPoly(form, row.area);
      assert.ok(pointInPoly(poly, row.x, row.y), form + ':' + row.area + ' 中心点不在多边形内');
      assert.equal(distToPoly(poly, row.x, row.y), 0);
    }
  }
  const poly = districtPoly('c4', 'A');
  assert.ok(distToPoly(poly, -500, -500) > 0);
  assert.equal(distToPoly(poly, NaN, 0), Infinity);
  assert.equal(distToPoly(null, 0, 0), Infinity);
  assert.equal(areaOfPoint('c9', 0, 0), '');
  assert.equal(areaOfPoint('c4', -9999, -9999), '');
});

test('最少 901 窗口：数量与分档一致，且全部落在同一网格相位', () => {
  const expected = {
    c4: { A: 6, B: 6, C: 6, D: 6, E: 9, F: 9, G: 9, H: 9 },
    c8: { A: 4, B: 4, C: 4, D: 4, E: 4, F: 4, G: 4, H: 4, I: 4, J: 4 },
    c8s2: {
      A: 4,
      B: 8,
      C: 6,
      D: 9,
      E: 4,
      F: 8,
      G: 6,
      H: 8,
      J: 4,
      K: 9,
      L: 6,
      M: 8,
      N: 4,
      O: 8,
      P: 6,
      Q: 9,
      R: 8,
      S: 9,
    },
  };
  const totals = {};
  for (const form of forms) {
    totals[form] = 0;
    for (const area of Object.keys(expected[form])) {
      const wins = districtWindows(districtPoly(form, area), W, H);
      assert.equal(wins.length, expected[form][area], form + ':' + area + ' 窗口数变了');
      totals[form] += wins.length;
      // 对齐：同一次求解里所有窗口同余（x ≡ ox mod W，y ≡ oy mod H），窗口不重复
      const seen = new Set();
      for (const p of wins) {
        const key = p.x + ',' + p.y;
        assert.ok(!seen.has(key), form + ':' + area + ' 窗口重复 ' + key);
        seen.add(key);
        assert.equal((((p.x - wins[0].x) % W) + W) % W, 0, form + ':' + area + ' x 未对齐: ' + p.x);
        assert.equal((((p.y - wins[0].y) % H) + H) % H, 0, form + ':' + area + ' y 未对齐: ' + p.y);
      }
    }
  }
  assert.deepEqual(totals, { c4: 60, c8: 40, c8s2: 124 });
  assert.deepEqual(districtWindows(null, W, H), []);
  assert.deepEqual(districtWindows(districtPoly('c4', 'A'), 0, H), []);
});

test('窗口覆盖：区边界与内部采样点都至少落在一个窗口里，且没有空窗', () => {
  for (const form of forms) {
    for (const area of Object.keys(KVK_AREA_GEO[form].districts)) {
      const poly = districtPoly(form, area);
      const wins = districtWindows(poly, W, H);
      const hits = new Set();
      const probe = (x, y, what) => {
        const w = wins.findIndex((p) => x >= p.x && x <= p.x + W && y >= p.y && y <= p.y + H);
        assert.ok(w >= 0, form + ':' + area + ' 漏窗(' + what + ') ' + x + ',' + y);
        hits.add(w);
      };
      // 顶点 + 逐格加密的边（细长斜区只有边穿过窗口，靠边采样才检得出）
      const n = poly.length / 2;
      for (let i = 0; i < n; i++) {
        const ax = poly[i * 2];
        const ay = poly[i * 2 + 1];
        const bx = poly[((i + 1) % n) * 2];
        const by = poly[((i + 1) % n) * 2 + 1];
        probe(ax, ay, 'vertex');
        const steps = Math.ceil(Math.hypot(bx - ax, by - ay));
        for (let k = 1; k <= steps; k++)
          probe(ax + ((bx - ax) * k) / steps, ay + ((by - ay) * k) / steps, 'edge');
      }
      // 内部网格
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (let i = 0; i < poly.length; i += 2) {
        x0 = Math.min(x0, poly[i]);
        x1 = Math.max(x1, poly[i]);
        y0 = Math.min(y0, poly[i + 1]);
        y1 = Math.max(y1, poly[i + 1]);
      }
      for (let x = Math.ceil(x0); x <= x1; x += 8)
        for (let y = Math.ceil(y0); y <= y1; y += 8)
          if (pointInPoly(poly, x, y)) probe(x, y, 'inner');
      assert.equal(
        hits.size,
        wins.length,
        form + ':' + area + ' 存在空窗（' + hits.size + '/' + wins.length + '）',
      );
    }
  }
});

test('窗口排序：离自身最近的在前，无自身位置时定序且不改原数组', () => {
  const wins = districtWindows(districtPoly('c4', 'E'), W, H);
  const self = { x: 782, y: 496 };
  const near = orderWindows(wins, W, H, self);
  assert.equal(near.length, wins.length);
  assert.deepEqual(
    near.slice().sort((a, b) => a.y - b.y || a.x - b.x),
    wins.slice().sort((a, b) => a.y - b.y || a.x - b.x),
  );
  for (let i = 1; i < near.length; i++) {
    const d0 = Math.hypot(near[i - 1].x + W / 2 - self.x, near[i - 1].y + H / 2 - self.y);
    const d1 = Math.hypot(near[i].x + W / 2 - self.x, near[i].y + H / 2 - self.y);
    assert.ok(d0 <= d1 + 1e-9, '排序不是由近及远 @' + i);
  }
  const a = orderWindows(wins, W, H, null);
  const b = orderWindows(wins, W, H, null);
  assert.deepEqual(a, b);
  assert.equal(a[0].y, Math.min(...wins.map((p) => p.y)));
  assert.deepEqual(wins, districtWindows(districtPoly('c4', 'E'), W, H), 'orderWindows 改动入参');
});

test('自动选址：已开放区里档优先、同档取最近；自身坐标不可读时 fail-closed', () => {
  // 档优先：贴近低档 A，但高档 E 已开放 → 选 E
  assert.deepEqual(pickTarget('c4', 1, ['A', 'E'], { x: 914, y: 370 }), {
    area: 'E',
    page: 2,
    dist: 0 + distToPoly(districtPoly('c4', 'E'), 914, 370),
  });
  // 同档最近：F/G 同为第 2 档，站在 F 里 → F
  const f = pickTarget('c4', 1, ['F', 'G'], { x: 780, y: 780 });
  assert.equal(f.area, 'F');
  assert.equal(f.page, 2);
  // 只考虑开放区：高档未开放不能选
  const onlyLow = pickTarget('c4', 1, ['A'], { x: 782, y: 496 });
  assert.equal(onlyLow.area, 'A');
  assert.equal(onlyLow.page, 1);
  // c8 首季只有 A–H，I/J 不在字母表内即使“开放”也不选
  assert.equal(pickTarget('c8', 1, ['A', 'I'], { x: 288, y: 604 }).area, 'A');
  assert.equal(pickTarget('c8', 2, ['A', 'I'], { x: 288, y: 604 }).area, 'I');
  // c8s2 第三档 R/S
  assert.equal(pickTarget('c8s2', 3, ['R', 'S', 'A'], { x: 372, y: 372 }).area, 'R');

  // 失败分支
  assert.deepEqual(pickTarget('c9', 1, ['A'], { x: 0, y: 0 }), { area: '', reason: 'no-areas' });
  assert.deepEqual(pickTarget('c4', 1, [], { x: 0, y: 0 }), { area: '', reason: 'no-open-area' });
  assert.deepEqual(pickTarget('c4', 1, ['A'], null), { area: '', reason: 'self-unknown' });
  assert.deepEqual(pickTarget('c4', 1, ['A'], { x: NaN, y: 0 }), {
    area: '',
    reason: 'self-unknown',
  });
  // 非数组开放列表按未开放处理，不抛
  assert.deepEqual(pickTarget('c4', 1, null, { x: 0, y: 0 }), { area: '', reason: 'no-open-area' });
});

test('地图编号映射：C8S2 外环 A–H→A1–H1、内环 J–Q→A2–H2，与点位环向逐一对齐；中心 R/S 与其它形态保持字母', () => {
  const RING = 'ABCDEFGH';
  const g = KVK_AREA_GEO.c8s2;
  const cx = g.mapW / 2;
  const cy = g.mapH / 2;
  for (const row of AREA_POINTS.c8s2) {
    if (row.page === 3) continue;
    const deg = (Math.atan2(row.y - cy, row.x - cx) * 180) / Math.PI;
    const octant = ((Math.round((deg + 90) / 45) % 8) + 8) % 8;
    assert.equal(
      MAP_LABELS.c8s2[row.area],
      RING.charAt(octant) + row.page,
      row.area + ' 的编号与点位环向不一致',
    );
    assert.equal(areaLabel('c8s2', row.area), MAP_LABELS.c8s2[row.area]);
  }
  assert.deepEqual(Object.keys(MAP_LABELS.c8s2).sort(), [...'ABCDEFGHJKLMNOPQ'].sort());
  for (const letter of 'RS') assert.equal(areaLabel('c8s2', letter), letter);
  // 无证据形态与非法入参保持字母，不编造
  for (const letter of 'ABCDEFGHIJ') assert.equal(areaLabel('c4', letter), letter);
  assert.equal(areaLabel('c8', 'J'), 'J');
  assert.equal(areaLabel('', 'A'), 'A');
  assert.equal(areaLabel('c8s2', ''), '');
  assert.equal(areaLabel('c8s2', undefined), '');
});
