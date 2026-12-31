// core/speed-up.js 行军加速道具选型单测（地图轴）：
//   ① 本服图（含 mapKind 读不出的 ''）用 520001/520002；
//   ② KVK 三形态（kvk_c4/kvk_c8/kvk_c8s2）用 140005 池解析出的专属 id（顺序=普通/高级），池读不出回 0/0
//      且绝不回落本服池；
//   ③ 日账汇总键：本服同档 + 本季 KVK 池同档（池只有一支时不重复计）。
// 桩法同 tests/feats/auto-farm-kvk.test.js：worldState.mapKind 与 kvk.kvkSpeedItems 是对象的属性，直接改/还原。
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

// core 链里的常驻 setInterval 只对测试 harness unref（否则 node --test 进程不退）
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

const { march } = await import('../../extension/src/core/march.js');
const { kvk } = await import('../../extension/src/core/game-api.js');
const { worldState } = await import('../../extension/src/core/world/state.js');
const { isKvkMap, pickSpeedUpItems, speedUpItems, speedUpLedgerIds } =
  await import('../../extension/src/core/speed-up.js');

const NORMAL = march.ITEM_SPEED_UP_NORMAL;
const ADVANCED = march.ITEM_SPEED_UP_ADVANCED;

/** 地图档桩：'kvk_c8' = 站在 KVK 图上，'homeland' = 站在本服图上 */
function withMap(kind, fn) {
  const saved = worldState.mapKind;
  worldState.mapKind = () => kind;
  try {
    return fn();
  } finally {
    worldState.mapKind = saved;
  }
}

/** 140005 解析结果桩 */
function withPool(pool, fn) {
  const saved = kvk.kvkSpeedItems;
  kvk.kvkSpeedItems = () => pool;
  try {
    return fn();
  } finally {
    kvk.kvkSpeedItems = saved;
  }
}

const C4_POOL = [
  { type: 1, id: 5200044 },
  { type: 1, id: 5200045 },
];
const C8_POOL = [
  { type: 1, id: 6200035 },
  { type: 1, id: 6200036 },
];

test('isKvkMap：只认 kvk_ 前缀（形态位/其它跨服档都不算）', () => {
  assert.equal(isKvkMap('kvk_c4'), true);
  assert.equal(isKvkMap('kvk_c8'), true);
  assert.equal(isKvkMap('kvk_c8s2'), true);
  assert.equal(isKvkMap('homeland'), false);
  assert.equal(isKvkMap('wushuang'), false);
  assert.equal(isKvkMap('csb'), false);
  assert.equal(isKvkMap(''), false);
  assert.equal(isKvkMap(null), false);
});

test('pickSpeedUpItems：非 KVK 图（含读不出的空档）回落本服常量', () => {
  for (const mk of ['homeland', '', 'wushuang', 'csb']) {
    assert.deepEqual(pickSpeedUpItems(mk, C4_POOL), {
      normal: NORMAL,
      advanced: ADVANCED,
      kvk: false,
    });
  }
});

test('pickSpeedUpItems：KVK 三形态池顺序=普通/高级', () => {
  assert.deepEqual(pickSpeedUpItems('kvk_c4', C4_POOL), {
    normal: 5200044,
    advanced: 5200045,
    kvk: true,
  });
  assert.deepEqual(pickSpeedUpItems('kvk_c8', C8_POOL), {
    normal: 6200035,
    advanced: 6200036,
    kvk: true,
  });
  assert.deepEqual(pickSpeedUpItems('kvk_c8s2', C4_POOL), {
    normal: 5200044,
    advanced: 5200045,
    kvk: true,
  });
});

test('pickSpeedUpItems：KVK 图池读不出 → 0/0，绝不回落本服池', () => {
  assert.deepEqual(pickSpeedUpItems('kvk_c8', []), { normal: 0, advanced: 0, kvk: true });
  assert.deepEqual(pickSpeedUpItems('kvk_c8', null), { normal: 0, advanced: 0, kvk: true });
  assert.deepEqual(pickSpeedUpItems('kvk_c8', [{ type: 1, id: 0 }]), {
    normal: 0,
    advanced: 0,
    kvk: true,
  });
});

test('pickSpeedUpItems：池只有一支时普通/高级同用；非法项跳过、重复去重', () => {
  assert.deepEqual(pickSpeedUpItems('kvk_c4', [{ type: 1, id: 5200044 }]), {
    normal: 5200044,
    advanced: 5200044,
    kvk: true,
  });
  assert.deepEqual(
    pickSpeedUpItems('kvk_c4', [{ type: 1, id: 0 }, 'x', 5200045, 5200045, { id: 5200046 }]),
    { normal: 5200045, advanced: 5200046, kvk: true },
  );
});

test('speedUpItems：运行时按地图读对应池（KVK 图读 140005）', () => {
  withPool(C8_POOL, () => {
    assert.deepEqual(
      withMap('kvk_c8', () => speedUpItems()),
      {
        normal: 6200035,
        advanced: 6200036,
        kvk: true,
      },
    );
    // 本服图即使 KVK 池可读也不消耗它
    assert.deepEqual(
      withMap('homeland', () => speedUpItems()),
      {
        normal: NORMAL,
        advanced: ADVANCED,
        kvk: false,
      },
    );
  });
  // KVK 图上池子读不出：停手，不回落本服池
  withPool([], () => {
    assert.deepEqual(
      withMap('kvk_c8', () => speedUpItems()),
      {
        normal: 0,
        advanced: 0,
        kvk: true,
      },
    );
  });
});

test('speedUpLedgerIds：本服同档 + 本季 KVK 池同档（单支池不重复计高级）', () => {
  withPool(C4_POOL, () => {
    assert.deepEqual(speedUpLedgerIds('normal'), [NORMAL, 5200044]);
    assert.deepEqual(speedUpLedgerIds('advanced'), [ADVANCED, 5200045]);
  });
  withPool([{ type: 1, id: 5200044 }], () => {
    assert.deepEqual(speedUpLedgerIds('normal'), [NORMAL, 5200044]);
    assert.deepEqual(speedUpLedgerIds('advanced'), [ADVANCED]);
  });
  withPool([], () => {
    assert.deepEqual(speedUpLedgerIds('normal'), [NORMAL]);
    assert.deepEqual(speedUpLedgerIds('advanced'), [ADVANCED]);
  });
});
