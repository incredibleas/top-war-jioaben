// cq26-cb-chest（CQ26 挑战白须宝箱）纯函数单测：306 地块取号（pointId 唯一来源）与逐点闸序。
// 断言的是「领哪一颗、带哪个 pointId」，不发包、不摸游戏符号——feat 模块 import 链会触到浏览器全局，
// 故先最小桩化 window/document/chrome，再动态 import 取导出纯函数（同 cq26-wl-chest 口径）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

// ── 浏览器全局最小桩（模块加载期需要，函数体不触碰）─────────────────────
globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
  document: {},
};
globalThis.document = globalThis.document || {
  createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  head: { appendChild() {} },
  body: { appendChild() {} },
  addEventListener() {},
  querySelector: () => null,
};
globalThis.chrome = globalThis.chrome || {
  runtime: { id: 'test', sendMessage() {}, getURL: (s) => s, onMessage: { addListener() {} } },
};

// core 链里的 session/player/scene-watcher 等模块在 import 期就挂常驻 setInterval——只对测试
// harness 的定时器 unref，不参与被测逻辑。
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

const mod = await import('../../extension/src/feats/cq26/cb-chest/index.js');
const { ingestCbBoxTiles, pickCbBoxes } = mod;

/** 服务器秒与 Date.now() 基准（固定值，判据全部显式传参，不靠墙钟） */
const NOW_SEC = 1793955600;
const NOW_MS = NOW_SEC * 1000;
/** 本服号 */
const CUR_SID = 4402;

/**
 * 造一条 303/901 的 306 地块行。字段按源码取用面构造：
 * `id`（→ pointId）、`m.{sid,expireTime,rewardId,name,level}`（源码 TileConfigUtils 配置 extDataKey="m"）。
 * @param {number} x
 * @param {number} y
 * @param {object} [m] extData 覆盖项
 * @param {object} [top] 顶层覆盖项（如去掉 id、换成 pointId）
 * @returns {object}
 */
function tileRow(x, y, m, top) {
  return Object.assign(
    {
      v: 12,
      x: x,
      y: y,
      k: 4011412,
      id: 304871,
      pointType: 306,
      m: Object.assign(
        { sid: CUR_SID, expireTime: NOW_SEC + 40000, rewardId: 52082911, name: '白须', level: 3 },
        m || {},
      ),
    },
    top || {},
  );
}

/** pickCbBoxes 的默认闸门（只保留本组用例关心的那几项） */
function gates(extra) {
  return Object.assign(
    {
      now: NOW_MS,
      nowSec: NOW_SEC,
      tileTtlMs: 300000,
      opened: new Set(),
      inflight: new Set(),
      coolUntil: {},
      rejectCount: {},
      curSid: CUR_SID,
    },
    extra || {},
  );
}

/** 把若干报文行灌成地块缓存 */
function tileMap(rows) {
  const into = Object.create(null);
  ingestCbBoxTiles(rows, into, NOW_MS);
  return into;
}

// ── 取号（pointId）────────────────────────────────────────────────────
test('ingest：306 行按顶层 id 取 pointId，并带上 sid/expireTime', () => {
  const into = tileMap([tileRow(400, 445)]);
  const t = into['400_445'];
  assert.equal(t.pointId, 304871);
  assert.equal(t.sid, CUR_SID);
  assert.equal(t.expireTime, NOW_SEC + 40000);
  assert.equal(t.rewardId, 52082911);
  assert.equal(t.k, 4011412);
});

test('ingest：顶层 id 缺失时回落 pointId → m.pointId；全缺记 0（不猜号）', () => {
  const into = tileMap([
    tileRow(1, 1, {}, { id: undefined, pointId: 777 }),
    tileRow(2, 2, { pointId: 888 }, { id: undefined }),
    tileRow(3, 3, {}, { id: undefined }),
  ]);
  assert.equal(into['1_1'].pointId, 777);
  assert.equal(into['2_2'].pointId, 888);
  assert.equal(into['3_3'].pointId, 0);
});

test('ingest：只认 pointType=306；缺 m 的行整条跳过；0/0 坐标跳过', () => {
  const into = tileMap([
    Object.assign(tileRow(10, 10), { pointType: 315 }),
    { x: 11, y: 11, k: 1, id: 5, pointType: 306 },
    Object.assign(tileRow(0, 0), { x: 0, y: 0 }),
  ]);
  assert.deepEqual(Object.keys(into), []);
});

test('ingest：缓存存的是标量副本（就地篡改报文行不影响已入缓存的地块）', () => {
  const row = tileRow(20, 20);
  const into = tileMap([row]);
  row.id = 999999;
  row.m.sid = 1234;
  assert.equal(into['20_20'].pointId, 304871);
  assert.equal(into['20_20'].sid, CUR_SID);
});

// ── 逐点闸 ────────────────────────────────────────────────────────────
test('地块在手的可领行 → ready，并带出 pointId', () => {
  const rows = [{ x: 400, y: 445 }];
  const tiles = tileMap([tileRow(400, 445)]);
  const picked = pickCbBoxes(rows, gates({ tiles }));
  assert.equal(picked.ready.length, 1);
  assert.equal(picked.ready[0].key, '400_445');
  assert.equal(picked.ready[0].pointId, 304871);
});

test('地块缺失 → unknown（等定向 901 取号），绝不带空 pointId 出网', () => {
  const picked = pickCbBoxes([{ x: 400, y: 445 }], gates({ tiles: {} }));
  assert.equal(picked.ready.length, 0);
  assert.equal(picked.unknown.length, 1);
  assert.equal(picked.unknown[0].key, '400_445');
});

test('地块 TTL 过期 → 重新进 unknown（不拿陈旧 pointId 出网）', () => {
  const tiles = tileMap([tileRow(400, 445)]);
  const picked = pickCbBoxes([{ x: 400, y: 445 }], gates({ tiles, now: NOW_MS + 600000 }));
  assert.equal(picked.unknown.length, 1);
});

test('地块在手但取不到 pointId → blocked=no-pointid', () => {
  const tiles = tileMap([tileRow(400, 445, {}, { id: undefined })]);
  const picked = pickCbBoxes([{ x: 400, y: 445 }], gates({ tiles }));
  assert.equal(picked.ready.length, 0);
  assert.deepEqual(picked.blocked, [{ key: '400_445', reason: 'no-pointid' }]);
});

test('sid 不是本服 → blocked=other-server（按钮闸第二项同源）', () => {
  const tiles = tileMap([tileRow(400, 445, { sid: 9999 })]);
  const picked = pickCbBoxes([{ x: 400, y: 445 }], gates({ tiles }));
  assert.equal(picked.ready.length, 0);
  assert.equal(picked.blocked[0].reason, 'other-server');
});

test('sid 缺失（0）不拦：无从校验时放行，交给服务器判', () => {
  const tiles = tileMap([tileRow(400, 445, { sid: 0 })]);
  const picked = pickCbBoxes([{ x: 400, y: 445 }], gates({ tiles }));
  assert.equal(picked.ready.length, 1);
});

test('已过期 → blocked=expired；expireTime=0（无期限）不拦', () => {
  const expired = tileMap([tileRow(400, 445, { expireTime: NOW_SEC - 1 })]);
  assert.equal(
    pickCbBoxes([{ x: 400, y: 445 }], gates({ tiles: expired })).blocked[0].reason,
    'expired',
  );
  const open = tileMap([tileRow(401, 445, { expireTime: 0 })]);
  assert.equal(pickCbBoxes([{ x: 401, y: 445 }], gates({ tiles: open })).ready.length, 1);
});

test('乐观已领 / 冷却 / 当日拉黑 / 同点 333 在途 → 本轮不领（且不误报 ready）', () => {
  const tiles = tileMap([
    tileRow(400, 445),
    tileRow(401, 445),
    tileRow(402, 445),
    tileRow(403, 445),
  ]);
  const rows = [
    { x: 400, y: 445 },
    { x: 401, y: 445 },
    { x: 402, y: 445 },
    { x: 403, y: 445 },
  ];
  const picked = pickCbBoxes(
    rows,
    gates({
      tiles,
      opened: new Set(['400_445']),
      coolUntil: { '401_445': NOW_MS + 1000 },
      rejectCount: { '402_445': 3 },
      inflight: new Set(['403_445']),
    }),
  );
  assert.equal(picked.ready.length, 0);
  assert.deepEqual(picked.blocked.map((b) => b.reason).sort(), [
    'blacklisted',
    'cooling',
    'inflight',
  ]);
});

test('排序：快到期优先；同到期按坐标（x 再 y）', () => {
  const tiles = tileMap([
    tileRow(400, 445, { expireTime: NOW_SEC + 9000 }),
    tileRow(401, 445, { expireTime: NOW_SEC + 1000 }),
    tileRow(399, 445, { expireTime: NOW_SEC + 9000 }),
  ]);
  const picked = pickCbBoxes(
    [
      { x: 400, y: 445 },
      { x: 401, y: 445 },
      { x: 399, y: 445 },
    ],
    gates({ tiles }),
  );
  assert.deepEqual(
    picked.ready.map((r) => r.key),
    ['401_445', '399_445', '400_445'],
  );
});
