// 异能秘境 WORK 相位策略离线单测（三-4：work-mode.js 纯决策层契约）。
// work-mode.js 只 import constants.js 的 PAB_* 点型常量；constants.js 末尾 re-export
// core/util.js 会触浏览器全局，故先最小桩化再动态 import（与 secret-realm-rejects.test.js 同法）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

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

const { enter, tick } =
  await import('../../extension/src/feats/activity/secret-realm/work-mode.js');
const C = await import('../../extension/src/feats/activity/secret-realm/constants.js');

/** 事实包基线：tuning 全给定，纯函数不读真实 tuning/时钟。 */
function facts(over = {}) {
  return {
    now: 100000,
    key: '10,20',
    d: {},
    t: {
      driveStayMonsterMs: 20000,
      driveWorkMaxMs: 45000,
      driveWorkDwellMs: 8000,
      driveShopDwellMs: 25000,
      driveShopUnitMs: 3000,
      driveShopExtraMs: 20000,
      driveShopStayMs: 5000,
      driveSausageTarget: 10,
      driveScanMs: 1000,
    },
    sausageHave: 0,
    shopLedgerEntry: null,
    ...over,
  };
}

test('enter 172 野怪：固定驻留 driveStayMonsterMs，不重路由', () => {
  const f = facts();
  const p = enter(C.PAB_MONSTER, f);
  assert.equal(p.workMode, 'dwell');
  assert.equal(p.workUntil, f.now + 20000);
  assert.equal(p.workDeadline, 0);
});

test('enter 173 井：最短驻留 4s，默认上限 8s，可配置但不能低于最短驻留', () => {
  const f = facts();
  const p = enter(C.PAB_RESOURCE, f);
  assert.equal(p.workMode, 'empty');
  assert.equal(p.workUntil, f.now + 4000);
  assert.equal(p.workDeadline, f.now + 8000);
  for (const [resourceDwellMs, expected] of [
    [12000, 12000],
    [1000, 4000],
  ]) {
    const configured = enter(C.PAB_RESOURCE, { ...f, d: { resourceDwellMs } });
    assert.equal(configured.workUntil, f.now + 4000);
    assert.equal(configured.workDeadline, f.now + expected);
  }
});

test('tick 173 井：未判空时至少驻留到配置上限，不按未领取数缩短', () => {
  for (const [resourceDwellMs, limit] of [
    [undefined, 8000],
    [12000, 12000],
  ]) {
    const f = facts({ d: { resourceDwellMs } });
    const s = enter(C.PAB_RESOURCE, f);
    for (const [unclaimed, isEmpty] of [
      [0, false],
      [3, false],
      [20, false],
      [null, undefined],
    ]) {
      const before = tick(C.PAB_RESOURCE, s, { ...f, unclaimed, isEmpty, now: f.now + limit - 1 });
      assert.deepEqual(before, { leave: false, sleep: 1 });
      const at = tick(C.PAB_RESOURCE, s, { ...f, unclaimed, isEmpty, now: f.now + limit });
      assert.equal(at.leave, true);
      assert.equal(at.sleep, 0);
      assert.match(at.log.tpl, /reason=empty_ceiling/);
      assert.deepEqual(at.log.args, ['10,20']);
    }
  }
});

test('tick 173 井：在途领取可越过判空地板，至多等到驻留上限再加两拍', () => {
  const f = facts({ t: { ...facts().t, driveScanMs: 750 }, pickupPending: true });
  const s = enter(C.PAB_RESOURCE, f);
  assert.deepEqual(tick(C.PAB_RESOURCE, s, { ...f, isEmpty: true, now: s.workUntil }), {
    leave: false,
    sleep: 750,
  });
  assert.deepEqual(
    tick(C.PAB_RESOURCE, s, { ...f, isEmpty: true, pickupPending: false, now: s.workUntil }),
    { leave: true, sleep: 0 },
  );
  assert.deepEqual(tick(C.PAB_RESOURCE, s, { ...f, now: s.workDeadline }), {
    leave: false,
    sleep: 750,
  });
  const cap = s.workDeadline + 1500;
  assert.deepEqual(tick(C.PAB_RESOURCE, s, { ...f, isEmpty: true, now: cap - 1 }), {
    leave: false,
    sleep: 1,
  });
  assert.deepEqual(tick(C.PAB_RESOURCE, s, { ...f, isEmpty: true, now: cap }), {
    leave: true,
    sleep: 0,
  });
  const notEmpty = tick(C.PAB_RESOURCE, s, { ...f, isEmpty: false, now: cap });
  assert.equal(notEmpty.leave, true);
  assert.equal(notEmpty.sleep, 0);
  assert.match(notEmpty.log.tpl, /reason=empty_ceiling/);
});

test('tick 173 井：在途领取不阻止 BOSS 开窗中断', () => {
  const f = facts({ pickupPending: true, bossWin: { mode: 'open' } });
  const s = enter(C.PAB_RESOURCE, f);
  const r = tick(C.PAB_RESOURCE, s, { ...f, now: s.workDeadline });
  assert.equal(r.leave, true);
  assert.equal(r.sleep, 0);
  assert.match(r.log.tpl, /reason=boss_window/);
});

test('enter 163 掉落箱：empty 档无动态地板（workUntil=0），同样带天花板', () => {
  const f = facts();
  const p = enter(C.PAB_DROP, f);
  assert.equal(p.workMode, 'empty');
  assert.equal(p.workUntil, 0);
  assert.equal(p.workDeadline, f.now + 45000);
});

test('enter 161 商店：默认驻留固定，不受香肠缺口影响，副作用位齐备', () => {
  for (const sausageHave of [0, 7, 10]) {
    const f = facts({ sausageHave });
    const p = enter(C.PAB_SHOP, f);
    assert.equal(p.workMode, 'dwell');
    assert.equal(p.workUntil, f.now + 25000);
    assert.equal(p.workDeadline, 0);
    assert.equal(p.shopErrandDone, true);
    assert.equal(p.shopLastAt, f.now);
    assert.equal(p.kickShop, true);
    assert.equal(p.shopCoolUntil, f.now + Math.max(3000, 5000));
    assert.equal(p.shopLedgerEntry.time, Math.floor(f.now / 1000)); // 秒口径
    assert.equal(p.shopLedgerEntry.visited, 1);
  }
});

test('enter 161 商店：面板 shopDwellMs 覆盖基墙；已有账本行保留其余字段', () => {
  const f = facts({
    sausageHave: 10,
    d: { shopDwellMs: 10000 },
    shopLedgerEntry: { time: 1, sausage: 2, piece: 0, visited: 0, sausageShelf: 1 },
  });
  const p = enter(C.PAB_SHOP, f);
  assert.equal(p.workUntil, f.now + 10000);
  assert.equal(p.shopLedgerEntry.sausage, 2);
  assert.equal(p.shopLedgerEntry.sausageShelf, 1);
  assert.equal(p.shopLedgerEntry.visited, 1);
});

test('enter 其余点型（176 平台）：driveWorkDwellMs 固定驻留', () => {
  const p = enter(C.PAB_BOSS_PLANE, facts());
  assert.equal(p.workMode, 'dwell');
  assert.equal(p.workUntil, 100000 + 8000);
});

test('tick empty：井在最短驻留结束后判空即走；掉落箱判空不等待', () => {
  const f = facts({ isEmpty: true });
  const well = enter(C.PAB_RESOURCE, f);
  assert.deepEqual(tick(C.PAB_RESOURCE, well, { ...f, now: f.now + 3999 }), {
    leave: false,
    sleep: 1,
  });
  assert.deepEqual(tick(C.PAB_RESOURCE, well, { ...f, now: f.now + 4000 }), {
    leave: true,
    sleep: 0,
  });
  assert.deepEqual(tick(C.PAB_DROP, enter(C.PAB_DROP, f), f), { leave: true, sleep: 0 });
  const interrupted = tick(C.PAB_RESOURCE, well, { ...f, bossWin: { mode: 'open' } });
  assert.equal(interrupted.leave, true, 'BOSS 开窗可以打断最短驻留');
  assert.match(interrupted.log.tpl, /reason=boss_window/);
});

test('tick BOSS：拍宠让路不赶车；bossLeaveWhy/no-window 两条提前离点', () => {
  const s = { workMode: 'dwell', workUntil: 108000, workDeadline: 0 };
  const f = facts();
  // 拍宠中：即使全图无窗也让路，分段轮询
  const r0 = tick(C.PAB_BOSS, s, { ...f, captureBusy: true, bossWin: null, bossLiveHere: false });
  assert.equal(r0.leave, false);
  assert.equal(r0.sleep, 1000); // min(driveScanMs, 8000)
  // 现场判死/投喂交接 → 提前离点
  const r1 = tick(C.PAB_BOSS, s, { ...f, bossLeaveWhy: 'tile dead' });
  assert.equal(r1.leave, true);
  assert.match(r1.log.tpl, /reason=boss_over/);
  assert.deepEqual(r1.log.args, ['10,20', 'tile dead']);
  // 全图无窗且本点无活 → 当拍离点
  const r2 = tick(C.PAB_BOSS, s, { ...f, bossWin: null, bossLiveHere: false });
  assert.equal(r2.leave, true);
  assert.match(r2.log.tpl, /reason=no-window/);
  // 有窗 → 分段轮询不睡满；驻留满 → 离点
  const r3 = tick(C.PAB_BOSS, s, { ...f, bossWin: { state: 22 } });
  assert.equal(r3.leave, false);
  assert.equal(r3.sleep, 1000);
  const r4 = tick(C.PAB_BOSS, s, { ...f, bossWin: { state: 22 }, now: 108000 });
  assert.equal(r4.leave, true);
});

test('tick 野怪：空闲时到期离点', () => {
  const f = facts();
  const s = enter(C.PAB_MONSTER, f);
  assert.deepEqual(tick(C.PAB_MONSTER, s, { ...f, now: s.workUntil - 1 }), {
    leave: false,
    sleep: 1,
  });
  assert.deepEqual(tick(C.PAB_MONSTER, s, { ...f, now: s.workUntil }), { leave: true, sleep: 0 });
});

for (const busy of ['captureBusy', 'pveBusy']) {
  test(`tick 野怪：${busy} 单独为真时分段轮询并越过驻留期限，解除后离点`, () => {
    const f = facts();
    const s = enter(C.PAB_MONSTER, f);
    for (const now of [f.now, s.workUntil, s.workUntil + 3000]) {
      assert.deepEqual(tick(C.PAB_MONSTER, s, { ...f, now, [busy]: true }), {
        leave: false,
        sleep: 1000,
      });
    }
    assert.deepEqual(tick(C.PAB_MONSTER, s, { ...f, now: s.workUntil + 3000, [busy]: false }), {
      leave: true,
      sleep: 0,
    });
  });
}

test('tick 商店：缺口、补满和止损信号都不改变配置驻留', () => {
  for (const [sausageHave, shopGiveUp] of [
    [3, false],
    [10, false],
    [3, true],
  ]) {
    const f = facts({ d: { shopDwellMs: 10000 }, sausageHave, shopGiveUp });
    const s = enter(C.PAB_SHOP, f);
    assert.deepEqual(tick(C.PAB_SHOP, s, f), { leave: false, sleep: 10000 });
    assert.deepEqual(tick(C.PAB_SHOP, s, { ...f, now: f.now + 9999 }), { leave: false, sleep: 1 });
    assert.deepEqual(tick(C.PAB_SHOP, s, { ...f, now: f.now + 10000 }), { leave: true, sleep: 0 });
  }
});

test('tick 商店：仅在途指令能续留，结束则离点，最多延长两拍', () => {
  const f = facts({ t: { ...facts().t, driveScanMs: 750 }, sausageHave: 10, shopPending: true });
  const s = enter(C.PAB_SHOP, f);
  assert.deepEqual(tick(C.PAB_SHOP, s, { ...f, now: s.workUntil }), { leave: false, sleep: 750 });
  assert.deepEqual(tick(C.PAB_SHOP, s, { ...f, now: s.workUntil + 750, shopPending: false }), {
    leave: true,
    sleep: 0,
  });
  assert.deepEqual(tick(C.PAB_SHOP, s, { ...f, now: s.workUntil + 1499 }), {
    leave: false,
    sleep: 1,
  });
  assert.deepEqual(tick(C.PAB_SHOP, s, { ...f, now: s.workUntil + 1500 }), {
    leave: true,
    sleep: 0,
  });
});
