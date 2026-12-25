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
const { PilotEngine } = await import('../../extension/src/feats/activity/secret-realm/pilot.js');
const { PickupEngine } = await import('../../extension/src/feats/activity/secret-realm/pickup.js');

test('163 实际回调链：先到点拾取、后进 WORK；同坐标旧详情及非队长回调不启动窗口', async (t) => {
  const fb = 1700000000000;
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: fb + 120000 });
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const base = {
    teamId: '1',
    startPoint: { x: 50, y: 50 },
    pointType: C.PAB_TENT,
    marchState: 2,
    fightBeginTime: fb,
    group: 1,
    members: [],
  };
  const drive = { enabled: false, petLevel: 0, mateDwellMs: 5000 };
  const points = [
    { x: 55, y: 50, pointType: C.PAB_RESOURCE, m: { teams: [], state: 0, esrId: 14, iNum: 8 } },
  ];
  const calls = [];
  const windows = [];
  let leader = true;
  const env = {
    alive: () => true,
    realmActive: () => true,
    cfg: () => ({ drive, pickItems: { 'item:41011': { on: 0 } } }),
    gameConf: { dataConfig: () => null },
    gameData: { myUidStr: () => '111', serverTime: () => Math.floor(Date.now() / 1000) },
    log: {
      debug() {},
      warn() {},
      error() {},
      info: (msg) => {
        if (msg.includes('start teammate pickup window')) windows.push(msg);
      },
    },
    secret: {
      getRoomBaseInfo: () => base,
      getNMarchState: () => ({ ARRIVED: 2, GATHERING: 5 }),
      teamIsMooring: () => base.marchState === 2,
      isTeamLeader: () => leader,
      getPabController: () => ({ roomBaseInfo: base, myTeam: { group: 1 } }),
      getItemNumById: () => 0,
      getProtectingPetIds: () => [],
      isSecretSending: () => false,
      getBossBaseInfo: () => [],
      getBossGuardRewardInfo: () => [],
      sendMarch: async () => ({ ok: true, code: 0 }),
      queryWorldView: async () => ({ points, marches: [] }),
    },
    l10n: {
      tableRows: () => [],
      tableRow: (table) => (table === C.TABLE_REALM ? { roundid: 1 } : { start: 0 }),
      text: (key) => key,
    },
    marchIntentMatch: () => true,
    markTileDone: (key, at) => {
      calls.push({ key, at, work: pilot.debugState().phase.workMode });
      pilot.markTileDone(key, at);
    },
  };
  const pilot = new PilotEngine(env);
  const pickup = new PickupEngine(env);
  const subs = new Map();
  const dropInfo = [{ dropId: 'disabled', uid: null, info: { itemId: 41011 } }];
  pickup.start({
    on: {
      push: (cmd, fn) => subs.set(cmd, fn),
      req: (cmd, fn) => subs.set('req.' + cmd, fn),
      resp: (cmd, fn) => subs.set('resp.' + cmd, fn),
    },
  });
  t.after(() => {
    pickup.stop();
    pilot.stop();
  });
  const oldAt = Date.now();
  subs.get('req.' + C.CMD_DROP_INFO)({ data: { x: 55, y: 50 } });
  t.mock.timers.tick(1);
  drive.enabled = true;
  const pilotPush = new Map();
  pilot.start({ on: { push: (cmd, fn) => pilotPush.set(cmd, fn), req() {} } });
  await flush();
  assert.equal(pilot.steerState()?.xy, '55,50', JSON.stringify(pilot.debugState()));
  base.startPoint = { x: 55, y: 50 };
  base.pointType = C.PAB_DROP;
  const drain = async () => {
    t.mock.timers.tick(C.tuning.pickupDebounceMs);
    await flush();
  };
  subs.get('resp.' + C.CMD_DROP_INFO)({
    reqTime: oldAt,
    status: 0,
    data: { info: dropInfo, dropBeastInfo: [] },
  });
  await drain();
  assert.deepEqual(
    calls.map(({ at }) => at),
    [oldAt],
    '详情来源时间是旧请求而不是晚到应答',
  );
  leader = false;
  const push = (lists = { dropInfo, dropBeastInfo: [] }) => {
    const ev = { data: { x: 55, y: 50, ...lists } };
    subs.get(C.PUSH_DROP_CHANGE)(ev);
    pilotPush.get(C.PUSH_DROP_CHANGE)(ev);
  };
  push();
  await drain();
  leader = true;
  assert.equal(windows.length, 0);
  push();
  await drain();
  const confirmedAt = Date.now();
  assert.equal(calls.length, 3);
  assert.deepEqual(
    calls.map(({ work }) => work),
    ['', '', ''],
  );
  assert.equal(pilot.steerState()?.xy, '55,50', '拾取已回灌，驾驶尚未消费到达');
  assert.equal(windows.length, 0);
  t.mock.timers.tick(50);
  pilotPush.get(C.PUSH_TEAM_ARRIVE)();
  await flush();
  assert.equal(windows.length, 1, '本次回灌在进入 WORK 时补开窗口');
  assert.equal(pilot.debugState().phase.workDeadlineLeftMs, confirmedAt + 45000 - Date.now());
  push();
  await drain();
  assert.equal(windows.length, 1, '同一停靠的后续回灌不会重开窗口');
  push({ dropInfo: [] });
  await flush();
  assert.equal(pilot.debugState().phase.workMode, 'empty', '缺列表不是箱已领空');
  push({ dropInfo: [], dropBeastInfo: [] });
  await flush();
  assert.notEqual(pilot.debugState().phase.workMode, 'empty', '完整 21532 真空无需等队员窗口结束');
});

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
    captainDone: false,
    mateUntil: 0,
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

test('enter 173 井：非空井最短驻留 4s，默认上限 8s，可配置但不能低于最短驻留', () => {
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

test('tick 173 井：从到达起按未领取件数动态驻留，未知或仅剩增益按配置上限', () => {
  for (const [resourceDwellMs, limit] of [
    [undefined, 8000],
    [12000, 12000],
  ]) {
    const f = facts({ d: { resourceDwellMs } });
    const s = enter(C.PAB_RESOURCE, f);
    for (const [unclaimed, ms] of [
      [0, limit],
      [1, 4000],
      [3, 4000],
      [4, 4300],
      [8, 7500],
      [9, Math.min(limit, 8300)],
      [20, limit],
      [null, limit],
    ]) {
      const before = tick(C.PAB_RESOURCE, s, {
        ...f,
        unclaimed,
        isEmpty: false,
        now: f.now + ms - 1,
      });
      assert.deepEqual(before, { leave: false, sleep: 1 });
      const at = tick(C.PAB_RESOURCE, s, { ...f, unclaimed, isEmpty: false, now: f.now + ms });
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

test('enter 163 掉落箱：无驻留地板，绝对上限 45 秒', () => {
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

test('enter 避让落点(fleeStop)：短确认窗 driveEvadeDwellMs，不套普通点 45s 驻留', () => {
  const f = facts({ fleeStop: true, t: { ...facts().t, driveEvadeDwellMs: 5000 } });
  const p = enter(C.PAB_TENT, f);
  assert.equal(p.workMode, 'dwell');
  assert.equal(p.workUntil, f.now + 5000, '避让到营帐只做短确认，不按普通点 45s 空等');
  assert.deepEqual(tick(C.PAB_TENT, p, { ...f, now: p.workUntil - 1 }), {
    leave: false,
    sleep: 1,
  });
  assert.deepEqual(tick(C.PAB_TENT, p, { ...f, now: p.workUntil }), {
    leave: true,
    sleep: 0,
  });
});

test('tick 173 井：队长零收益不缩短队友窗口，剩余件数变化不重置到达时间', () => {
  const f = facts({ tileNoYield: true, unclaimed: 8 });
  const well = enter(C.PAB_RESOURCE, f);
  assert.deepEqual(tick(C.PAB_RESOURCE, well, { ...f, now: f.now + 7499 }), {
    leave: false,
    sleep: 1,
  });
  assert.equal(tick(C.PAB_RESOURCE, well, { ...f, unclaimed: 3, now: f.now + 7499 }).leave, true);
  const drop = enter(C.PAB_DROP, f);
  assert.equal(
    tick(C.PAB_DROP, drop, { ...f, now: drop.workDeadline - 1 }).leave,
    false,
    '掉落箱仍有队员窗口，不得因 tileNoYield 提前走',
  );
});

test('tick empty：井和掉落箱全员领空立即走，在途领取除外', () => {
  const f = facts({ isEmpty: true });
  const well = enter(C.PAB_RESOURCE, f);
  assert.equal(tick(C.PAB_RESOURCE, well, { ...f, pickupPending: true }).leave, false);
  assert.deepEqual(tick(C.PAB_RESOURCE, well, f), {
    leave: true,
    sleep: 0,
  });
  assert.deepEqual(tick(C.PAB_DROP, enter(C.PAB_DROP, f), f), { leave: true, sleep: 0 });
  const interrupted = tick(C.PAB_RESOURCE, well, { ...f, bossWin: { mode: 'open' } });
  assert.equal(interrupted.leave, true, 'BOSS 开窗可以打断最短驻留');
  assert.match(interrupted.log.tpl, /reason=boss_window/);
});

test('tick 173 井：队长零候选不缩短驻留，也不开箱的队员窗口', () => {
  const f = facts({ captainDone: true, mateUntil: 0 });
  const s = enter(C.PAB_RESOURCE, f);
  assert.deepEqual(tick(C.PAB_RESOURCE, s, { ...f, now: s.workDeadline - 1 }), {
    leave: false,
    sleep: 1,
  });
  assert.match(
    tick(C.PAB_RESOURCE, s, { ...f, now: s.workDeadline }).log.tpl,
    /reason=empty_ceiling/,
  );
});

test('tick 163 掉落箱：全员领空立即离点，未领完则轮询至绝对上限', () => {
  const f = facts();
  const s = enter(C.PAB_DROP, f);
  assert.deepEqual(
    tick(C.PAB_DROP, s, { ...f, captainDone: true, mateUntil: 160000, isEmpty: true }),
    {
      leave: true,
      sleep: 0,
    },
  );
  assert.deepEqual(tick(C.PAB_DROP, s, f), { leave: false, sleep: 1000 });
  const capped = tick(C.PAB_DROP, s, { ...f, now: s.workDeadline });
  assert.equal(capped.leave, true);
  assert.match(capped.log.tpl, /reason=empty_ceiling/);
});

test('tick 163 掉落箱：队长领完后窗口分段轮询，到期或配置 0 秒立即离点', () => {
  const f = facts({ isEmpty: false, captainDone: true, mateUntil: 105000 });
  const s = enter(C.PAB_DROP, f);
  assert.deepEqual(tick(C.PAB_DROP, s, f), { leave: false, sleep: 1000 });
  assert.deepEqual(tick(C.PAB_DROP, s, { ...f, now: 104999 }), { leave: false, sleep: 1 });
  for (const atExpiry of [
    { ...f, now: 105000 },
    { ...f, mateUntil: f.now },
  ]) {
    const r = tick(C.PAB_DROP, s, atExpiry);
    assert.equal(r.leave, true);
    assert.match(r.log.tpl, /reason=mate_window_done/);
  }
});

test('tick 163 掉落箱：队员窗口跨过从到点起的 45s 上限，仍按上限离点', () => {
  const f = facts({ isEmpty: false, captainDone: true, mateUntil: 160000 });
  const s = enter(C.PAB_DROP, f);
  assert.deepEqual(tick(C.PAB_DROP, s, { ...f, now: s.workDeadline - 1 }), {
    leave: false,
    sleep: 1,
  });
  const r = tick(C.PAB_DROP, s, { ...f, now: s.workDeadline });
  assert.equal(r.leave, true);
  assert.match(r.log.tpl, /reason=empty_ceiling/);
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
