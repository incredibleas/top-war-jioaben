// 自动下田 6 级遗迹田政策纯函数单测（feats/player/auto-farm/relic-policy.js）。
// 覆盖用户 2026-12-17 定稿口径：油/粮才有 6 级田（油>粮、同族就近）、剩余采集时间 <12h 才换旧 6 级田、
// 非 6 级田出现可用 6 级田即可换、多队按预设号升序分配、刷新扫图暂停上限 60s。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RELIC_FAMILIES,
  RELIC_SWAP_REMAIN_SEC,
  RELIC_SCAN_HOLD_MAX_MS,
  normalizeFamilies,
  isRelicFamily,
  hasRelicFamily,
  sortRelicFamilies,
  orderRowsByPreset,
  remainingGatherSec,
  shouldSwapForRelic,
  compareRelicCandidates,
} from '../../extension/src/feats/player/auto-farm/relic-policy.js';

test('relic-policy: 只有油(1)/粮(5)有 6 级遗迹田，金矿(7)/雷神(16)保留勾选但不产生候选', () => {
  assert.deepEqual(RELIC_FAMILIES, [1, 5]);
  assert.equal(isRelicFamily(1), true);
  assert.equal(isRelicFamily(5), true);
  assert.equal(isRelicFamily(7), false);
  assert.equal(isRelicFamily(16), false);
  assert.equal(hasRelicFamily([16, 7]), false);
  assert.equal(hasRelicFamily([16, 5]), true);
  assert.equal(hasRelicFamily(1), true);
  assert.deepEqual(normalizeFamilies([5, 5, 0, 1, '5']), [5, 1]);
});

test('relic-policy: 6 级候选家族顺序固定 油 > 粮，并剔除金矿/雷神', () => {
  assert.deepEqual(sortRelicFamilies([16, 7, 5, 1]), [1, 5]);
  assert.deepEqual(sortRelicFamilies([5, 16]), [5]);
  assert.deepEqual(sortRelicFamilies([7, 16]), []);
  assert.deepEqual(sortRelicFamilies(1), [1]);
});

test('relic-policy: 规则行按预设号升序，预设相同保持原行序', () => {
  const rules = [{ preset: 4 }, { preset: 2 }, { preset: 3 }, { preset: 2 }];
  assert.deepEqual(orderRowsByPreset(rules), [1, 3, 2, 0]);
  assert.deepEqual(orderRowsByPreset([]), []);
});

test('relic-policy: 剩余采集时间优先用 returnStartTime − 服务器时间，缺字段回退 gather 三字段', () => {
  const srv = 1_000_000;
  assert.equal(remainingGatherSec({ returnStartTime: srv + 43200 }, srv), 43200);
  assert.equal(remainingGatherSec({ returnStartTime: srv - 5 }, srv), 0);
  // returnStartTime=0 时回退 gatherStartTime + gatherCap/gatherSpeed − now
  assert.equal(
    remainingGatherSec(
      { returnStartTime: 0, gatherStartTime: 1000, gatherSpeed: 2, gatherCap: 100 },
      1010,
    ),
    40,
  );
  assert.equal(remainingGatherSec({}, srv), null);
  assert.equal(remainingGatherSec(null, srv), null);
  assert.equal(remainingGatherSec({ returnStartTime: srv + 10 }, 0), null);
});

test('relic-policy: 新报文 10019 采集态剩余时间口径——returnStartTime 优先，gather 回退向上取整，返程态返回 null', () => {
  // 2026-12-17 17:50:12 新报文 10019 USER_MARCH_INFO（state=5 刚开采，itemId=706）
  const fresh = {
    state: 5,
    returnStartTime: 1797592726,
    gatherStartTime: 1797501012,
    gatherSpeed: 68.6925,
    gatherCap: 6300000,
  };
  assert.equal(remainingGatherSec(fresh, 1797501012), 91714);
  // 缺 returnStartTime 时回退 gather 三字段，ceil(6300000 / 68.6925) = 91714，与权威字段一致
  assert.equal(remainingGatherSec({ ...fresh, returnStartTime: 0 }, 1797501012), 91714);
  // state=3 返程：returnStartTime 是开始返程时刻（非采集结束），不可当采集剩余
  assert.equal(
    remainingGatherSec(
      {
        state: 3,
        returnStartTime: 1797500979,
        gatherStartTime: 1797500972,
        gatherSpeed: 68.6925,
        gatherCap: 6300000,
      },
      1797500980,
    ),
    null,
  );
  // state=4 已到家同理
  assert.equal(remainingGatherSec({ state: 4, returnStartTime: 1797500961 }, 1797500980), null);
});

test('relic-policy: 6 级田 12h 阈值——剩余 <12h 才撤换，>=12h 或未知保留旧田', () => {
  assert.equal(RELIC_SWAP_REMAIN_SEC, 12 * 3600);
  // 任意非 6 级田（机械/普通，不分家族）只要出现可用 6 级田即可撤换
  assert.equal(shouldSwapForRelic('tower', null), true);
  assert.equal(shouldSwapForRelic('tower', 99 * 3600), true);
  assert.equal(shouldSwapForRelic('normal', null), true);
  // 旧 6 级田：严格小于 12h 才换
  assert.equal(shouldSwapForRelic('relic', 12 * 3600), false);
  assert.equal(shouldSwapForRelic('relic', 12 * 3600 - 1), true);
  assert.equal(shouldSwapForRelic('relic', 0), true);
  assert.equal(shouldSwapForRelic('relic', null), false);
  assert.equal(shouldSwapForRelic('relic', undefined), false);
  // 面板自定义阈值：6h 阈值下 7h 保留、5h 换；缺省/非法回退 12h
  assert.equal(shouldSwapForRelic('relic', 7 * 3600, 6 * 3600), false);
  assert.equal(shouldSwapForRelic('relic', 5 * 3600, 6 * 3600), true);
  assert.equal(shouldSwapForRelic('relic', 6 * 3600, 6 * 3600), false);
  assert.equal(shouldSwapForRelic('relic', 7 * 3600, 0), false);
  assert.equal(shouldSwapForRelic('tower', 99 * 3600, 6 * 3600), true);
});

test('relic-policy: 6 级候选排序 油>粮（即使粮更近），同族距离最近优先，再到期早/坐标序', () => {
  const oilFar = { family: 1, dist: 100, x: 5, y: 5, expireTime: 200 };
  const oilNear = { family: 1, dist: 10, x: 2, y: 2, expireTime: 300 };
  const foodNear = { family: 5, dist: 1, x: 1, y: 1, expireTime: 100 };
  const sorted = [foodNear, oilFar, oilNear].sort(compareRelicCandidates);
  assert.deepEqual(
    sorted.map((c) => c.x),
    [2, 5, 1],
  ); // 油最近的 → 油次近 → 粮
  assert.ok(compareRelicCandidates(oilFar, foodNear) < 0);

  const sameFamNear = { family: 1, dist: 8, x: 9, y: 9, expireTime: 500 };
  assert.ok(compareRelicCandidates(sameFamNear, oilNear) < 0);
  assert.ok(compareRelicCandidates(oilNear, oilFar) < 0);

  const earlierExpire = { family: 1, dist: 10, x: 9, y: 9, expireTime: 100 };
  const laterExpire = { family: 1, dist: 10, x: 1, y: 1, expireTime: 300 };
  assert.ok(compareRelicCandidates(earlierExpire, laterExpire) < 0);
});

test('relic-policy: 扫图暂停上限常量为 60 秒', () => {
  assert.equal(RELIC_SCAN_HOLD_MAX_MS, 60 * 1000);
});

test('tower-scanner: 机械田等级优先，同等级按距本城最近，再按剩余存活/新建成', () => {
  const farHigh = { low: 66, dist: 500, remain: 9000, x: 400, y: 400 };
  const nearLow = { low: 55, dist: 1, remain: 30000, x: 411, y: 405 };
  assert.ok(compareTowerCandidates(farHigh, nearLow) < 0); // 等级更高仍优先

  const nearSame = { low: 33, dist: 10, remain: 1000, x: 420, y: 405 };
  const farSameNew = { low: 33, dist: 200, remain: 99000, x: 300, y: 500 };
  assert.ok(compareTowerCandidates(nearSame, farSameNew) < 0); // 同等级最近优先于更新

  const sameDistNewer = { low: 33, dist: 10, remain: 5000, x: 421, y: 405 };
  assert.ok(compareTowerCandidates(sameDistNewer, nearSame) < 0); // 同距离剩余存活久优先
});

// ── priority 多族回退 / 6 级绝对优先测试（mock scanner 对象，不发网络）────────────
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
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

const { relic } = await import('../../extension/src/feats/player/auto-farm/lvl6-scanner.js');
const { tower, compareTowerCandidates } =
  await import('../../extension/src/feats/player/auto-farm/tower-scanner.js');
const priority = await import('../../extension/src/feats/player/auto-farm/priority.js');

/** 临时替换 scanner 对象的 peek/pick 方法，测完恢复原实现 */
async function withMockScanners(opts, fn) {
  const saved = {
    rPeek: relic.peek,
    rPick: relic.pick,
    rPickAt: relic.pickAt,
    tPeek: tower.peek,
    tPick: tower.pick,
  };
  relic.peek = opts.relicPeek || (() => 0);
  relic.pick = opts.relicPick || (async () => null);
  relic.pickAt = opts.relicPickAt || (async () => null);
  tower.peek = opts.towerPeek || (() => null);
  tower.pick = opts.towerPick || (async () => null);
  try {
    return await fn();
  } finally {
    relic.peek = saved.rPeek;
    relic.pick = saved.rPick;
    relic.pickAt = saved.rPickAt;
    tower.peek = saved.tPeek;
    tower.pick = saved.tPick;
  }
}

test('priority.pickBest: 多族勾选时油 6 级无候选自动回退粮 6 级，不落到机械田', async () => {
  const calls = [];
  let towerPicked = 0;
  const got = await withMockScanners(
    {
      relicPeek: (fam) => (fam === 5 ? 6 : 0),
      relicPick: async (fam, taken, blocked, force) => {
        calls.push({ fam, force });
        return fam === 5 ? { x: 10, y: 20, level: 6, family: 5 } : null;
      },
      towerPeek: () => ({ level: 3, facility: 3 }),
      towerPick: async () => {
        towerPicked++;
        return { x: 30, y: 40, level: 3, facility: 3, family: 16 };
      },
    },
    () =>
      priority.pickBest([16, 1, 5], [priority.KIND.RELIC, priority.KIND.TOWER], new Set(), {
        familyBudget: 2,
      }),
  );
  assert.equal(got && got.kind, 'relic');
  assert.equal(got && got.family, 5);
  assert.equal(towerPicked, 0);
  assert.deepEqual(calls, [{ fam: 5, force: false }]);
});

test('priority.pickBest: 油 6 级派前复验失败 → 继续试粮 6 级，不直接退机械', async () => {
  const calls = [];
  let towerPicked = 0;
  const got = await withMockScanners(
    {
      relicPeek: () => 6,
      relicPick: async (fam) => {
        calls.push(fam);
        return fam === 1 ? null : { x: 11, y: 21, level: 6, family: 5 };
      },
      towerPeek: () => ({ level: 3, facility: 3 }),
      towerPick: async () => {
        towerPicked++;
        return { x: 30, y: 40, level: 3, facility: 3, family: 16 };
      },
    },
    () =>
      priority.pickBest([16, 1, 5], [priority.KIND.RELIC, priority.KIND.TOWER], new Set(), {
        familyBudget: 2,
      }),
  );
  assert.equal(got && got.kind, 'relic');
  assert.equal(got && got.family, 5);
  assert.deepEqual(calls, [1, 5]); // 油失败后确实继续试了粮
  assert.equal(towerPicked, 0);
});

test('priority.pickBest: 只勾金矿/雷神+遗迹时不会把金/雷当 6 级候选，正常回退机械', async () => {
  const relicCalls = [];
  const got = await withMockScanners(
    {
      relicPeek: (fam) => {
        relicCalls.push(fam);
        return 6;
      },
      relicPick: async () => ({ x: 1, y: 1, level: 6, family: 7 }),
      towerPeek: (fam) => (fam === 16 ? { level: 3, facility: 3 } : null),
      towerPick: async (fam) => ({ x: 5, y: 6, level: 3, facility: 3, family: fam }),
    },
    () =>
      priority.pickBest([16, 7], [priority.KIND.RELIC, priority.KIND.TOWER], new Set(), {
        familyBudget: 2,
      }),
  );
  assert.deepEqual(relicCalls, []); // 7/16 被 relicFamsOf 过滤，不窥探、不派兵
  assert.equal(got && got.kind, 'tower');
  assert.equal(got && got.family, 16);
});

test('priority.pickRelicBest: forceProbe 透传给 scanner（撤田前先复验目标可下）', async () => {
  const calls = [];
  const got = await withMockScanners(
    {
      relicPeek: () => 6,
      relicPick: async (fam, taken, blocked, force) => {
        calls.push({ fam, force });
        return { x: 7, y: 8, level: 6, family: fam };
      },
    },
    () => priority.pickRelicBest([5, 1], new Set(), true),
  );
  assert.equal(got && got.family, 1); // 油 > 粮
  assert.deepEqual(calls, [{ fam: 1, force: true }]);
});

test('priority.findUpgrade: 旧 6 级田不走普通 rank 升级通道（由 12h 规则统一处理）', async () => {
  const cur = { kind: 'relic', level: 6, facility: 0, family: 5 };
  cur.rank = priority.rankOf(cur);
  let called = 0;
  const got = await withMockScanners(
    {
      relicPeek: () => 6,
      relicPick: async () => {
        called++;
        return { x: 1, y: 2, level: 6, family: 1 };
      },
    },
    () =>
      priority.findUpgrade(cur, [16, 1, 5], [priority.KIND.RELIC, priority.KIND.TOWER], new Set(), {
        normalProbe: false,
        familyBudget: 2,
      }),
  );
  assert.equal(got, null);
  assert.equal(called, 0);
});

test('priority.pickBest: 非 6 级机械田多族时高优先族失败可回退下一族', async () => {
  const towerCalls = [];
  const got = await withMockScanners(
    {
      relicPeek: () => 0,
      towerPeek: () => ({ level: 3, facility: 3 }),
      towerPick: async (fam) => {
        towerCalls.push(fam);
        return fam === 16 ? null : { x: 9, y: 9, level: 3, facility: 3, family: fam };
      },
    },
    () =>
      priority.pickBest([16, 1], [priority.KIND.TOWER], new Set(), {
        familyBudget: 2,
      }),
  );
  assert.equal(got && got.family, 1);
  assert.deepEqual(towerCalls, [16, 1]);
});
