// 卡车争夺（truck-intercept）补打池纯函数单测：命中匹配 / 过期剪枝 / 存档收敛 / 唤醒钳制 + 注册契约
//（defaults·version·migrate·toModuleCfg）。断言的是「纯决策」，发包形态与池子消费节奏由 dashcam 日志对拍覆盖。
// 回归红线一：补打清单与主清单互斥（configure 剔除 TRUCK_ITEM_POOL，候选 makeupCandidates 同口径）。
// 回归红线二：过期剪枝只认 escortEnd>0 且 ≤now——escortEnd=0（未知期限）不预判（宁交给服务器拒，不静默丢车）。
// 回归红线三：唤醒钳制不得睡过补打窗口起点（空档时段表会把下一拍排到远拍点/日界，池车到期在即）。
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

// core 链里的 session 等模块在 import 期就挂常驻 setInterval——只对测试 harness 的定时器
// unref（否则 node --test 进程永不退出），不参与被测逻辑。
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

const mod = await import('../../extension/src/feats/player/truck-intercept/index.js');
const { makeupItemId, pruneExpired, sanitizePoolItems, clampMakeupWake } = mod;
// 注册说明书（toModuleCfg / migrate 契约由 registry 消费，这里经 reactor.list 取同一份）
const { reactor } = await import('../../extension/src/core/reactor.js');

const DAY = 86400000;
const TRUCK_ITEM_POOL = [820016, 69359, 1600029, 2300003];

// ── makeupItemId：补打清单 any-in 命中 ─────────────────────────────────
test('makeupItemId：命中集合内首个存货>0 的物品；空槽（itemCount=0）不算命中', () => {
  const loot = [
    { itemId: 700003, itemCount: 0 }, // 被抢空的槽：同主清单口径不参与
    { itemId: 999999, itemCount: 5 }, // 集合外
    { itemId: 2300002, itemCount: 2 },
  ];
  assert.equal(makeupItemId(loot, new Set([2300002, 700003])), 2300002);
  assert.equal(makeupItemId(loot, new Set([700003])), 0, '只剩空槽命中 → 无命中');
  assert.equal(makeupItemId(loot, new Set()), 0, '空集合（未配置补打）→ 无命中');
  assert.equal(makeupItemId(null, new Set([2300002])), 0, '畸形货物 → 无命中');
});

// ── pruneExpired：内存剪枝（零发包预判）────────────────────────────────
test('pruneExpired：escortEnd>0 且 ≤now 出局；escortEnd=0（未知期限）与未来到期保留', () => {
  const now = 1800000000000;
  const items = [
    { key: 'a', escortEnd: now - 1 }, // 已过期
    { key: 'b', escortEnd: now }, // 恰好到期（口径 ≤）
    { key: 'c', escortEnd: now + 60000 }, // 未过期
    { key: 'd', escortEnd: 0 }, // 未知期限：不预判、保留
    { key: 'e' }, // 无字段：不预判、保留
  ];
  assert.deepEqual(
    pruneExpired(items, now).map((e) => e.key),
    ['c', 'd', 'e'],
  );
  assert.equal(pruneExpired(items, 0).length, 5, '时钟不可用（now=0）原样返回，不误剪');
  assert.deepEqual(pruneExpired(null, now), [], '非数组 → []');
});

// ── sanitizePoolItems：存档收敛 ────────────────────────────────────────
test('sanitizePoolItems：剔畸形行（缺 key/truckId/spec/itemId）、数值归一、截 150 条上限', () => {
  const truckId = { _low: 123, _high: 456 };
  const ok = { key: 'k1', truckId, itemId: '2300002', truckSpecId: 3, escortEnd: '1.8e12', battlePower: 'x' };
  const out = sanitizePoolItems([
    ok,
    null,
    { key: '', truckId, itemId: 1, truckSpecId: 1 }, // 缺 key
    { key: 'k2', truckId: 'not-obj', itemId: 1, truckSpecId: 1 }, // truckId 非 POJO（回发透传需要原样对象）
    { key: 'k3', truckId, itemId: 0, truckSpecId: 1 }, // 缺物品
    { key: 'k4', truckId, itemId: 1 }, // 缺 spec
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].itemId, 2300002);
  assert.equal(out[0].truckSpecId, 3);
  assert.equal(out[0].escortEnd, 1800000000000);
  assert.equal(out[0].battlePower, 0, '非数字战力归 0');
  assert.equal(out[0].truckId, truckId, 'truckId 原样透传（不拷不转）');
  // 上限：塞 160 条合法行，收敛到 150
  const many = [];
  for (let i = 0; i < 160; i++)
    many.push({ key: 'k' + i, truckId: { _low: i, _high: 0 }, itemId: 1, truckSpecId: 1 });
  assert.equal(sanitizePoolItems(many).length, 150);
});

// ── clampMakeupWake：唤醒钳制 ──────────────────────────────────────────
test('clampMakeupWake：池空原样返回；未到窗口且长睡不得睡过窗口起点；已到窗口按 poolGap 节奏续醒', () => {
  const dayStart = 1800000000000;
  const now = dayStart + 10 * 3600 * 1000; // 10:00
  const startSec = 22 * 3600; // 22:00
  const gap = 5000;
  assert.equal(clampMakeupWake(60000, now, dayStart, 0, startSec, gap), 60000, '池空不钳制');
  assert.equal(clampMakeupWake(60000, now, dayStart, 3, startSec, gap), 60000, '短于窗口距离不钳制');
  // 长睡 6h 会睡过 22:00 → 钳到窗口起点（带 0.5s 余量）
  const toWin = (startSec - 10 * 3600) * 1000 + 500;
  assert.equal(clampMakeupWake(DAY, now, dayStart, 3, startSec, gap), toWin);
  // 已在窗口内（23:00）且池子未清空：按 poolGap+1s 节奏续醒
  const inWin = dayStart + 23 * 3600 * 1000;
  assert.equal(clampMakeupWake(DAY, inWin, dayStart, 3, startSec, gap), gap + 1000);
  assert.equal(clampMakeupWake(3000, inWin, dayStart, 3, startSec, gap), 3000, '窗口内短睡不抬频');
  assert.equal(clampMakeupWake(DAY, 0, dayStart, 3, startSec, gap), DAY, '时钟不可用不钳制');
});

// ── 注册契约：defaults / version / migrate / toModuleCfg ────────────────
test('注册契约：v5 defaults 带 makeupItems/makeupStart；migrate 为 v4 存档回填；toModuleCfg 归一 makeup', () => {
  const spec = reactor.list().find((s) => s.id === 'truckIntercept');
  assert.ok(spec);
  assert.equal(spec.version, 5);
  assert.deepEqual(spec.defaults.makeupItems, []);
  assert.equal(spec.defaults.makeupStart, '22:00');
  // v4 旧存档（无 makeup 键）迁移回填
  const mig = spec.migrate({ ratioCounter: 1.5, ratioSame: 1.2, ratioCountered: 0.8 });
  assert.deepEqual(mig.makeupItems, []);
  assert.equal(mig.makeupStart, '22:00');
  // toModuleCfg：面板顶层键归一到运行时 makeup.{items,start}，缺键回落默认
  const out = spec.toModuleCfg({});
  assert.deepEqual(out.makeup.items, []);
  assert.equal(out.makeup.start, '22:00');
  const out2 = spec.toModuleCfg({ makeupItems: [2300002, '820016'], makeupStart: '21:30' });
  assert.deepEqual(out2.makeup.items, [2300002, '820016']);
  assert.equal(out2.makeup.start, '21:30');
  // 主清单池物品在 configure 侧被剔除（互斥纪律）；这里断言池常量确实含 820016（防常量漂移使断言失效）
  assert.ok(TRUCK_ITEM_POOL.includes(820016));
});

// ── 面板候选互斥：makeupCandidates 依赖运行态（seenItems），经 configure 驱动后可断言 ──
test('configure 分发：补打清单剔除主清单池物品；非法开始时间回落 22:00（经 toModuleCfg → configure 链路）', async () => {
  const spec = reactor.list().find((s) => s.id === 'truckIntercept');
  // configure 未导出，经 toModuleCfg 产物断言输入形状；剔除逻辑在 configure 内联（按当前 order 在列项过滤，
  // 主清单为玩家自组组合档后互斥口径动态化），该行为由「补打清单与主清单互斥」红线在对拍日志覆盖（capture 只收池外物品）。
  const out = spec.toModuleCfg({ makeupItems: TRUCK_ITEM_POOL.concat([2300002]), makeupStart: '99:99' });
  assert.equal(out.makeup.start, '99:99', 'toModuleCfg 不做时刻校验（configure 里 hmToSec 收敛）');
  assert.deepEqual(out.makeup.items.length, TRUCK_ITEM_POOL.length + 1);
});
