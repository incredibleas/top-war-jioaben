// 异能秘境「服务器改道」专项回归（1206 场 20:22 小BOSS 平台被打回商店后久不发车）：
//   R1 TO 相位 arrived_elsewhere 出口：marchState 已 ARRIVED 但 curKey≠在途目标（同一 marchId 被游戏改道）
//      → 宽限一个兜底拍后撤单当拍重评，WORK 字段连带清（陈旧 dwell 不复活、不抬离店锁）；
//   R2 ②回攻商店分支：已被打出停在商店且 BOSS 窗 open → 先 #pickPlane 回 BOSS 平台重新落脚，
//      没有可用平台则等待，不从营帐或商店直打本体。
// 手法：mock env + node:test mock timers（同 secret-realm-petoff.test.js 范式），经 start() 真跑 createCycle。
// 桩化口径：先最小桩 window/document/chrome 再动态 import。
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

const { PilotEngine } = await import('../../extension/src/feats/activity/secret-realm/pilot.js');
const { BossEngine } = await import('../../extension/src/feats/activity/secret-realm/boss.js');
const C = await import('../../extension/src/feats/activity/secret-realm/constants.js');

/** 微任务全 flush（setImmediate 不被 mock，落在所有 .then 之后）。 */
const flush = () => new Promise((r) => setImmediate(r));

/** 与 createLog 同口径的 printf 展开（%s/%d），否则断言抓不到日志文案。 */
function mkLog(logs) {
  return (...a) => {
    let i = 1;
    logs.push(String(a[0]).replace(/%[sd]/g, () => String(a[i++])));
  };
}

/** 本场 fightBeginTime（毫秒，>1e11：写闩/换场复位双守卫都认它）。 */
const FB = 1700000000000;

/** 10018 瓦片推送里的单点形态（teams/state/iNum 可控）。 */
const tile = (x, y, pt, teams, state, iNum) => ({
  x,
  y,
  pointType: pt,
  m: { teams: teams || [], state: state || 0, esrId: 14, iNum: iNum || 0 },
});

/**
 * mock 底座：base/drive/bossList 可变（模拟服务器权威现场），sent 记全部发包。
 *   drive 缺省 enabled=false——boot 首拍走 cfg-off 早退，喂料后再开档补拍。
 * @param {object} [over] {drive, base, tiles, bossList}
 */
function mkRig(over = {}) {
  const sent = [];
  const logs = [];
  const drive = Object.assign(
    { enabled: false, petLevel: 2, wildEngage: 'evade', bossEngage: 'stand' },
    over.drive,
  );
  const base = Object.assign(
    {
      teamId: '7700000012345678',
      startPoint: { x: 50, y: 50 },
      pointType: C.PAB_TENT,
      marchState: 2,
      fightBeginTime: FB,
      group: 1,
      members: [],
    },
    over.base || {},
  );
  const bossList = over.bossList || [];
  const push = mkLog(logs);
  const env = {
    alive: () => true,
    realmActive: () => true,
    cfg: () => ({ drive, boss: over.boss }),
    secret: {
      getRoomBaseInfo: () => base,
      getNMarchState: () => ({ ARRIVED: 2, GATHERING: 5 }),
      teamIsMooring: () => true,
      isTeamLeader: () => true,
      getPabController: () => ({ myTeam: { group: 1 }, capturingPetPos: null }),
      getItemNumById: () => 0,
      isSecretSending: () => false,
      getBossBaseInfo: () => bossList,
      getBossGuardRewardInfo: () => [],
      sendMarch: (x, y) => {
        sent.push({ cmd: C.CMD_MARCH_MOVE, data: { x, y } });
        return Promise.resolve({ ok: true, code: 0 });
      },
      sendSecret: (cmd, data) => {
        sent.push({ cmd, data });
        return Promise.resolve({ ok: false, code: 161 });
      },
      // 日常链窄筛只吃 901 快照（#viewPointsFresh）：把喂过的瓦片原样回出去当本刀视口
      queryWorldView: async () => ({ points: over.tiles || [], marches: [] }),
    },
    l10n: {
      tableRows: () => [],
      // 回合开门闸（#roundOpen）：esrId14 → round1 → start0，开战即开门
      tableRow: (tb, id) =>
        tb === C.TABLE_REALM && Number(id) === 14
          ? { roundid: 1 }
          : tb === C.TABLE_TIMER && Number(id) === 1
            ? { start: 0 }
            : null,
      text: (k) => k,
    },
    gameData: { myUidStr: () => '111', serverTime: () => Math.floor(Date.now() / 1000) },
    gameConf: { dataConfig: () => null },
    log: { info: push, debug: push, warn: push, error: push },
    marchIntentMatch: () => true,
    kickShop: () => {},
  };
  return { env, sent, logs, drive, base, bossList };
}

/** 起 pilot：首拍 cfg-off 零副作用 → 喂瓦片 → 开档；wake()=公开 onArriveWake kick 补拍。 */
async function boot(t, over) {
  // mock 时钟从「开战后 2 分钟」起步：#roundOpen 要求 now > fightBeginTime + start
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: FB + 120000 });
  const rig = mkRig(over);
  const eng = new PilotEngine(rig.env);
  const subs = new Map();
  eng.start({ on: { push: (cmd, fn) => subs.set(cmd, fn), req: () => {} } });
  (over.tiles || []).forEach((p) => eng.onTilePush({ data: { pointInfos: [p] } }));
  rig.drive.enabled = true;
  const step = async (ms) => {
    t.mock.timers.tick(ms);
    await flush();
  };
  const wake = async () => {
    eng.onArriveWake();
    await flush();
  };
  return Object.assign(rig, { eng, subs, step, wake });
}

/** sent 里的 8521 序列（其余 cmd 是 8522 复拉等只读包，不参与断言）。 */
const marches = (sent) => sent.filter((s) => s.cmd === C.CMD_MARCH_MOVE);

test('去店 5 秒、驻留 30 秒、到 BOSS 20 秒、提前 60 秒：余量差 1 秒不派，满 15 秒可派', async (t) => {
  const boss = {
    bossId: 7,
    pos: { x: 203, y: 203 },
    state: C.ST_PLANE_MARCH,
    stateEndTime: FB + 254000,
  };
  const rig = await boot(t, {
    drive: { goal: 'full', planeLeadSec: 60, shopDwellMs: 30000 },
    base: { startPoint: { x: 133, y: 203 } },
    bossList: [boss],
  });
  t.after(() => rig.eng.stop());
  rig.env.shopSupply = () => ({ sausageTarget: 10, sausageHave: 0, canSausage: true });
  rig.env.l10n.tableRows = () => [{ build_type: 3, group: 1, coords: '147,203' }];
  await rig.wake();
  await rig.step(5000); // 商店锚点初始化后越过全店 3 秒去重窗
  assert.deepEqual(marches(rig.sent), []);
  assert.ok(
    rig.logs.some((line) => line.includes('15 秒余量')),
    rig.logs.join('\n'),
  );
  boss.stateEndTime = Date.now() + 130000;
  await rig.wake();
  assert.deepEqual(
    marches(rig.sent).map((m) => m.data),
    [{ x: 147, y: 203 }],
  );
});

for (const [bossId, x, y, pt] of [
  [11, 175, 177, C.PAB_BOSS_GUARD],
  [7, 203, 203, C.PAB_BOSS],
]) {
  test(`商店驻留中 BOSS ${bossId} 时间缩短，提前 15 秒结束购物并上台`, async (t) => {
    const shop = { x: x - 35, y };
    const plane = { x: x - 7, y };
    const boss = { bossId, pos: { x, y }, state: C.ST_PLANE_MARCH, stateEndTime: FB + 300000 };
    const rig = await boot(t, {
      drive: { goal: 'full', planeLeadSec: 60, shopDwellMs: 30000 },
      base: { startPoint: shop, pointType: C.PAB_SHOP },
      bossList: [boss],
      tiles: [tile(x, y, pt, [], 22), tile(plane.x, y, C.PAB_BOSS_PLANE, [], 22)],
    });
    t.after(() => rig.eng.stop());
    await rig.wake();
    boss.stateEndTime = Date.now() + 85001;
    assert.equal(rig.eng.shopYieldToBoss(shop), false);
    boss.stateEndTime--;
    assert.equal(rig.eng.shopYieldToBoss(shop), true);
    await rig.wake();
    assert.deepEqual(
      marches(rig.sent).map((m) => m.data),
      [plane],
    );
  });
}

test('战前曾经到店但水晶不足，余额恢复后仍优先补给，改道未服务可再派', async (t) => {
  const rig = await boot(t, {
    drive: { goal: 'full' },
    base: { pointType: C.PAB_SHOP, startPoint: { x: 180, y: 180 } },
    bossList: [
      { bossId: 7, pos: { x: 203, y: 203 }, state: C.ST_PLANE_MARCH, stateEndTime: FB + 390000 },
    ],
  });
  const supply = { sausageTarget: 10, sausageHave: 0, canSausage: false };
  rig.env.shopSupply = () => supply;
  rig.env.l10n.tableRows = () => [{ build_type: 3, group: 1, coords: '180,180' }];
  try {
    await rig.wake();
    rig.base.pointType = C.PAB_TENT;
    rig.base.startPoint = { x: 183, y: 182 };
    await rig.step(5000);
    assert.deepEqual(marches(rig.sent), []);
    supply.canSausage = true;
    await rig.wake();
    assert.deepEqual(
      marches(rig.sent).map((m) => m.data),
      [{ x: 180, y: 180 }],
    );
    assert.ok(rig.logs.some((line) => line.includes('preBoss')));
  } finally {
    rig.eng.stop();
  }
});

test('战后仅全程收集且背包未满才派补饵车，目标完成或停用立即关闭', async (t) => {
  const rig = await boot(t, { drive: { goal: 'full' } });
  rig.env.getMatchOver = () => ({ fb: FB, phase: 'collect' });
  rig.env.petPackFull = () => false;
  rig.env.shopSupply = () => ({ canBait: true });
  rig.env.l10n.tableRows = () => [{ build_type: 3, group: 1, coords: '54,54' }];
  try {
    await rig.wake();
    await rig.step(5000);
    assert.equal(rig.eng.postBossShopping(), true);
    assert.deepEqual(
      marches(rig.sent).map((m) => m.data),
      [{ x: 54, y: 54 }],
    );
    rig.env.petPackFull = () => true;
    assert.equal(rig.eng.postBossShopping(), false);
    rig.env.petPackFull = () => false;
    rig.drive.goal = 'rank';
    assert.equal(rig.eng.postBossShopping(), false);
    rig.drive.goal = 'full';
    rig.drive.enabled = false;
    assert.equal(rig.eng.postBossShopping(), false);
  } finally {
    rig.eng.stop();
  }
});

for (const [policy, x] of [
  [0, 222],
  [1, 227],
  [2, 215],
]) {
  for (const trigger of ['首刀成行', '左上结束'])
    test(`双小 BOSS 方案 C：${trigger}立即跨区提前上台，策略 ${policy}`, async (t) => {
      const left = { bossId: 11, pos: { x: 175, y: 177 }, state: 21, stateEndTime: FB + 400000 };
      const right = { bossId: 12, pos: { x: 230, y: 234 }, state: 22, stateEndTime: FB + 700000 };
      const other = [
        tile(230, 234, C.PAB_BOSS_GUARD, [], 22),
        tile(227, 234, C.PAB_BOSS_PLANE, [{ uid: '222' }], 22),
        tile(222, 234, C.PAB_BOSS_PLANE, [], 22),
        tile(215, 234, C.PAB_BOSS_PLANE, [], 22),
      ];
      for (const p of other) p.m.esrId = 22;
      const tiles = [
        tile(170, 177, C.PAB_BOSS_PLANE, [], 22),
        tile(175, 177, C.PAB_BOSS_GUARD, [], 21),
        tile(171, 177, C.PAB_RESOURCE, [], 0, 15),
      ];
      const boss = { smallBossMode: 2, progress: { key: 0, leftHit: false } };
      const rig = await boot(t, {
        boss,
        drive: { planePolicy: policy, hopMaxSec: 1 },
        base: { startPoint: { x: 170, y: 177 }, pointType: C.PAB_BOSS_PLANE },
        bossList: [left, right],
        tiles,
      });
      try {
        const centers = [];
        rig.env.secret.queryWorldView = async (cx) => {
          centers.push(cx);
          // 已有左上本体推送，但本拍视口漏格，不能因此提前转场。
          return { points: cx === 230 ? other : tiles.filter((p) => p.x !== 175), marches: [] };
        };
        await rig.wake();
        await rig.wake();
        assert.equal(marches(rig.sent).length, 0);
        assert.equal(boss.progress.leftEnded, false);
        if (trigger === '首刀成行') boss.progress.leftHit = true;
        else left.state = C.ST_BOSS_DEAD_END;
        await rig.wake();
        assert.equal(centers.at(-1), 230);
        assert.deepEqual(
          marches(rig.sent).map((m) => m.data),
          [{ x, y: 234 }],
        );
        rig.base.marchState = 1;
        await rig.wake();
        assert.equal(marches(rig.sent).length, 1);
      } finally {
        rig.eng.stop();
      }
    });
}

test('提前落位但暂无平台 → 等待而非采井，出现远台后立即上台', async (t) => {
  const tiles = [tile(55, 50, C.PAB_RESOURCE, [], 0, 16), tile(175, 177, C.PAB_BOSS_GUARD, [], 22)];
  const rig = await boot(t, {
    tiles,
    drive: { hopMaxSec: 1 },
    bossList: [{ bossId: 11, pos: { x: 175, y: 177 }, state: 22, stateEndTime: FB + 140000 }],
  });
  try {
    await rig.wake();
    assert.equal(marches(rig.sent).length, 0);
    const plane = tile(168, 177, C.PAB_BOSS_PLANE, [], 22);
    tiles.push(plane);
    rig.eng.onTilePush({ data: { pointInfos: [plane] } });
    await rig.wake();
    assert.deepEqual(
      marches(rig.sent).map((m) => m.data),
      [{ x: 168, y: 177 }],
    );
  } finally {
    rig.eng.stop();
  }
});

test('R1 TO 改道出口：到站≠在途目标 → 宽限一拍后撤单重评（arrived_elsewhere），WORK 连带清', async (t) => {
  const rig = await boot(t, {
    tiles: [
      tile(50, 50, C.PAB_TENT, [{ uid: '111' }]),
      tile(55, 50, C.PAB_RESOURCE, [], 0, 8), // 近距活井：日常链首选
    ],
  });
  try {
    await rig.wake();
    const m0 = marches(rig.sent);
    assert.equal(m0.length, 1, '首拍派一笔采井车');
    assert.deepEqual(m0[0].data, { x: 55, y: 50 });
    assert.equal(rig.eng.debugState().phase.toXY, '55,50');
    // 服务器用同一 marchId 把队伍改道去商店（1206 场实证形态）
    rig.base.startPoint = { x: 60, y: 50 };
    rig.base.pointType = C.PAB_SHOP;
    rig.base.marchState = 2;
    // 宽限窗内（发车 <driveScanMs）：不得误撤刚发的单
    await rig.wake();
    assert.ok(
      !rig.logs.some((s) => s.includes('reason=arrived_elsewhere')),
      '宽限窗内不撤单（marchState 还是旧点 ARRIVED 的时序不得误判）',
    );
    assert.equal(rig.eng.debugState().phase.toXY, '55,50', '宽限窗内 TO 保持');
    // 宽限满：撤单当拍重评
    await rig.step(C.tuning.driveScanMs + 200);
    await rig.wake();
    assert.ok(
      rig.logs.some((s) => s.includes('reason=arrived_elsewhere')),
      '到站≠在途目标必须留痕撤单（dashcam 单轨定责）',
    );
    const ph = rig.eng.debugState().phase;
    assert.notEqual(ph.toXY, '55,50', '陈旧在途目标已清');
    assert.equal(ph.workMode, '', 'WORK 字段连带清：陈旧 dwell 不复活');
    assert.ok(
      !rig.logs.some((s) => s.includes('reason=march_timeout')),
      '改道出口先于 90s march_timeout，不走超时兜底',
    );
  } finally {
    rig.eng.stop();
  }
});

test('BOSS 倒计时把同区最优平台车程计入提前量，不受日常单跳限制', async (t) => {
  const rig = await boot(t, {
    drive: { planeLeadSec: 10, hopMaxSec: 5 },
    tiles: [
      tile(50, 50, C.PAB_TENT, []),
      tile(58, 50, C.PAB_BOSS_PLANE, [], 22),
      tile(68, 50, C.PAB_BOSS_PLANE, [], 22),
      tile(70, 50, C.PAB_BOSS, [], 22),
    ],
    bossList: [{ pos: { x: 70, y: 50 }, state: 22, stateEndTime: FB + 136600, bossId: 9001 }],
  });
  try {
    await rig.wake();
    assert.deepEqual(marches(rig.sent), [], '16.6 秒尚未进入 10 秒 + 约 6.43 秒车程窗口');
    await rig.step(400);
    await rig.wake();
    assert.deepEqual(
      marches(rig.sent).map((s) => s.data),
      [{ x: 68, y: 50 }],
    );
  } finally {
    rig.eng.stop();
  }
});

test('P1 跨区打第二个 BOSS：平台 isFight=1 仍可选，跨区不受单跳车程限制', async (t) => {
  const rig = await boot(t, {
    drive: { hopMaxSec: 5 },
    base: { pointType: C.PAB_BOSS_PLANE },
    tiles: [
      {
        x: 50,
        y: 50,
        pointType: C.PAB_BOSS_PLANE,
        m: { teams: [], state: 22, esrId: 14, isFight: 0 },
      },
      {
        x: 55,
        y: 55,
        pointType: C.PAB_BOSS,
        m: { teams: [], state: 21, esrId: 22, isFight: 0 },
      }, // 目标 BOSS 本体：esr22
      {
        x: 130,
        y: 55,
        pointType: C.PAB_BOSS_PLANE,
        m: { teams: [], state: 22, esrId: 22, isFight: 1 },
      }, // 新区平台：远 75 格、该区 BOSS 开打中 isFight=1
    ],
    bossList: [{ pos: { x: 55, y: 55 }, state: 21, stateEndTime: FB + 600000, bossId: 9002 }],
  });
  try {
    await rig.wake();
    const ms = marches(rig.sent);
    assert.equal(ms.length, 1, '发现目标 BOSS 跨区后应派一笔换区平台车');
    assert.deepEqual(ms[0].data, { x: 130, y: 55 }, 'isFight 不再误排除，且跨区不套单跳上限');
  } finally {
    rig.eng.stop();
  }
});

for (const [policy, expected, why] of [
  [0, { x: 100, y: 55 }, '最优：跳过有驻军平台，取离 BOSS 最近的空闲台'],
  [1, { x: 60, y: 50 }, '最近：不过滤占用，直接取离 BOSS 最近的台'],
  [2, { x: 140, y: 50 }, '安全：跳过有驻军平台，取离 BOSS 最远的空闲台'],
]) {
  test(`P2 平台位置策略 planePolicy=${policy}：${why}`, async (t) => {
    const rig = await boot(t, {
      drive: { hopMaxSec: 5, planePolicy: policy },
      base: { pointType: C.PAB_BOSS_PLANE },
      tiles: [
        {
          x: 50,
          y: 50,
          pointType: C.PAB_BOSS_PLANE,
          m: { teams: [], state: 22, esrId: 14 },
        },
        {
          x: 55,
          y: 55,
          pointType: C.PAB_BOSS,
          m: { teams: [], state: 21, esrId: 22 },
        },
        {
          x: 60,
          y: 50,
          pointType: C.PAB_BOSS_PLANE,
          m: { teams: [{ uid: '222' }], state: 22, esrId: 22 },
        }, // 离 BOSS 最近但被占
        {
          x: 100,
          y: 55,
          pointType: C.PAB_BOSS_PLANE,
          m: { teams: [], state: 22, esrId: 22 },
        },
        {
          x: 140,
          y: 50,
          pointType: C.PAB_BOSS_PLANE,
          m: { teams: [], state: 22, esrId: 22 },
        },
      ],
      bossList: [{ pos: { x: 55, y: 55 }, state: 21, stateEndTime: FB + 600000, bossId: 9002 }],
    });
    try {
      await rig.wake();
      const ms = marches(rig.sent);
      assert.equal(ms.length, 1);
      assert.deepEqual(ms[0].data, expected);
    } finally {
      rig.eng.stop();
    }
  });
}

for (const policy of [0, 1, 2]) {
  test(`平台避战优先同区可转移空台，忽略单跳车程，策略 ${policy}`, async (t) => {
    const other = tile(99, 50, C.PAB_BOSS_PLANE, [], 22);
    other.m.esrId = 22;
    const tiles = [
      tile(50, 50, C.PAB_BOSS_PLANE, [{ uid: '222' }], 22),
      tile(51, 50, C.PAB_TENT),
      tile(100, 50, C.PAB_BOSS, [], 21),
      other,
      tile(98, 50, C.PAB_BOSS_PLANE, [{ uid: '333' }], 22),
      tile(97, 50, C.PAB_BOSS_PLANE, [], 11),
      tile(96, 50, C.PAB_BOSS_PLANE, [], 22),
      tile(93, 50, C.PAB_BOSS_PLANE, [], 22),
      tile(75, 50, C.PAB_BOSS_PLANE, [], 22),
      tile(60, 50, C.PAB_BOSS_PLANE, [], 22),
      tile(61, 50, C.PAB_BOSS_PLANE, [], 22),
    ];
    const rig = await boot(t, {
      drive: { bossEngage: 'evade', planePolicy: policy, hopMaxSec: 5 },
      base: { pointType: C.PAB_BOSS_PLANE },
      tiles,
    });
    try {
      rig.env.secret.queryWorldView = async () => ({
        points: tiles,
        marches: [
          { state: 1, bx: 60, by: 50, tx: 61, ty: 50, leaderUid: '333' },
          { state: 1, bx: 75, by: 50, tx: 96, ty: 50, leaderUid: '111' },
          { state: 2, tx: 75, ty: 50, leaderUid: '444' },
        ],
      });
      await rig.wake();
      assert.deepEqual(marches(rig.sent), []);
      rig.eng.onWarnPush({ data: { num: 1 } });
      await rig.wake();
      assert.deepEqual(
        marches(rig.sent).map((s) => s.data),
        [{ x: 75, y: 50 }],
      );
    } finally {
      rig.eng.stop();
    }
  });
}

test('手动改道到另一座 BOSS 平台：实际停靠后清理旧驻留，不重发原订单', async (t) => {
  const rig = await boot(t, {
    boss: { enabled: true, smallBossMode: 0 },
    drive: { goal: 'full', planeLeadSec: 60 },
    base: { startPoint: { x: 191, y: 203 } },
    bossList: [{ bossId: 7, pos: { x: 203, y: 203 }, state: 22, stateEndTime: FB + 150000 }],
    tiles: [
      tile(203, 203, C.PAB_BOSS, [], 22),
      tile(196, 203, C.PAB_BOSS_PLANE, [], 22),
      tile(192, 203, C.PAB_BOSS_PLANE, [], 22),
    ],
  });
  t.after(() => rig.eng.stop());
  await rig.wake();
  rig.base.startPoint = { x: 196, y: 203 };
  rig.base.pointType = C.PAB_BOSS_PLANE;
  await rig.wake();
  rig.base.startPoint = { x: 192, y: 203 };
  await rig.wake();
  assert.ok(
    rig.logs.some((s) => s.includes('reason=arrived_elsewhere')),
    rig.logs.join('\n'),
  );
  assert.equal(rig.eng.steerState(), null);
  assert.deepEqual(
    marches(rig.sent).map((s) => s.data),
    [{ x: 196, y: 203 }],
  );
});

for (const state of [22, 21]) {
  test(`异区驻留中首只小 BOSS ${state === 22 ? '进入提前落位窗口' : '已开打'}，不等原平台驻留结束`, async (t) => {
    const old = { bossId: 7, pos: { x: 203, y: 203 }, state: 22, stateEndTime: FB + 150000 };
    const left = { bossId: 11, pos: { x: 175, y: 177 }, state, stateEndTime: FB + 140000 };
    const other = [
      tile(175, 177, C.PAB_BOSS_GUARD, [], state),
      tile(170, 177, C.PAB_BOSS_PLANE, [], 22),
    ];
    for (const p of other) p.m.esrId = 22;
    const rig = await boot(t, {
      boss: { enabled: true, smallBossMode: 2 },
      drive: { goal: 'full', planeLeadSec: 60 },
      base: { startPoint: { x: 191, y: 203 } },
      bossList: [old],
      tiles: [
        tile(203, 203, C.PAB_BOSS, [], 22),
        tile(196, 203, C.PAB_BOSS_PLANE, [], 22),
        ...other,
      ],
    });
    t.after(() => rig.eng.stop());
    await rig.wake();
    assert.deepEqual(
      marches(rig.sent).map((s) => s.data),
      [{ x: 196, y: 203 }],
      rig.logs.join('\n'),
    );
    rig.base.startPoint = { x: 196, y: 203 };
    rig.base.pointType = C.PAB_BOSS_PLANE;
    await rig.wake();
    rig.bossList.unshift(left);
    await rig.wake();
    assert.deepEqual(
      marches(rig.sent).map((s) => s.data),
      [
        { x: 196, y: 203 },
        { x: 170, y: 177 },
      ],
      rig.logs.join('\n'),
    );
  });
}

for (const small of [true, false]) {
  test(`双引擎：${small ? '首只小' : '大'} BOSS 平台遇袭仍出击，返航不插单`, async (t) => {
    const pos = small ? { x: 175, y: 177 } : { x: 56, y: 50 };
    const home = { x: pos.x - 5, y: pos.y };
    const rig = await boot(t, {
      drive: { bossEngage: 'evade' },
      boss: { enabled: true, smallBossMode: small ? 1 : 0 },
      base: { pointType: C.PAB_BOSS_PLANE, startPoint: home, fightEndTime: FB + 900000 },
      tiles: [
        tile(home.x, home.y, C.PAB_BOSS_PLANE, [{ uid: '222' }], 22),
        tile(home.x - 1, home.y, C.PAB_TENT),
        tile(pos.x, pos.y, small ? C.PAB_BOSS_GUARD : C.PAB_BOSS, [], 21),
      ],
      bossList: [{ pos, state: 21, stateEndTime: FB + 600000, bossId: small ? 11 : 9003 }],
    });
    const attack = new BossEngine(rig.env);
    rig.env.pilotAvoid = () => rig.eng.avoidState();
    rig.env.pilotSteer = () => rig.eng.steerState();
    rig.env.bossAttackReady = () => attack.attackReady();
    try {
      rig.base.marchState = 1;
      attack.start({ on: { push() {} } });
      await flush();
      attack.onTilePush({ data: { pointInfos: (await rig.env.secret.queryWorldView()).points } });
      rig.base.marchState = 2;
      rig.eng.onWarnPush({ data: { num: 1 } });
      assert.equal(rig.eng.debugState().phase.threat, true);
      attack.onSceneWake();
      await flush();
      await rig.wake();
      assert.deepEqual(
        marches(rig.sent).map((s) => s.data),
        [pos],
        rig.logs.join('\n'),
      );
      rig.base.marchState = 1;
      await rig.step(6000);
      assert.equal(marches(rig.sent).length, 1);
      rig.base.marchState = 2;
      attack.onSceneWake();
      await flush();
      assert.deepEqual(
        marches(rig.sent).map((s) => s.data),
        [pos, pos],
        rig.logs.join('\n'),
      );
      rig.base.marchState = 1;
      await rig.step(6000);
      const send = rig.env.secret.sendMarch;
      rig.env.secret.sendMarch = async (x, y) => {
        await send(x, y);
        return x === pos.x ? { ok: false, code: 142 } : { ok: true, code: 0 };
      };
      rig.base.marchState = 2;
      attack.onSceneWake();
      await flush();
      await rig.wake();
      assert.deepEqual(
        marches(rig.sent).map((s) => s.data),
        [pos, pos, pos, { x: home.x - 1, y: home.y }],
        rig.logs.join('\n'),
      );
    } finally {
      attack.stop();
      rig.eng.stop();
    }
  });
}

test('平台可出击时让行，出击和返航途中不撤，返台后仍可连续出击', async (t) => {
  const rig = await boot(t, {
    drive: { bossEngage: 'evade' },
    base: { pointType: C.PAB_BOSS_PLANE },
    tiles: [
      tile(50, 50, C.PAB_BOSS_PLANE, [{ uid: '222' }], 22),
      tile(52, 50, C.PAB_TENT),
      tile(56, 50, C.PAB_BOSS, [], 21),
    ],
    bossList: [{ pos: { x: 56, y: 50 }, state: 21, stateEndTime: FB + 600000, bossId: 9003 }],
  });
  try {
    let ready = true;
    rig.env.bossAttackReady = () => ready;
    rig.eng.onWarnPush({ data: { num: 1 } });
    await rig.wake();
    rig.base.marchState = 1;
    ready = false;
    await rig.wake();
    rig.base.marchState = 2;
    ready = true;
    await rig.wake();
    assert.deepEqual(marches(rig.sent), []);
    ready = false;
    await rig.wake();
    assert.deepEqual(
      marches(rig.sent).map((s) => s.data),
      [{ x: 52, y: 50 }],
    );
  } finally {
    rig.eng.stop();
  }
});

test('平台直转 209 后不再撞台，中转按往返耗时和安全性换点', async (t) => {
  const rig = await boot(t, {
    drive: { bossEngage: 'evade' },
    base: { pointType: C.PAB_BOSS_PLANE },
    tiles: [
      tile(50, 50, C.PAB_BOSS_PLANE, [{ uid: '222' }], 22),
      tile(51, 50, C.PAB_RESOURCE, [], 0, 8),
      tile(52, 50, C.PAB_COMMON_PLANE),
      tile(53, 50, C.PAB_TENT),
      tile(54, 50, C.PAB_BOSS_PLANE, [], 22),
      tile(55, 50, C.PAB_BOSS_PLANE, [], 22),
      tile(56, 50, C.PAB_BOSS, [], 21),
    ],
    bossList: [{ pos: { x: 56, y: 50 }, state: 21, stateEndTime: FB + 600000, bossId: 9003 }],
  });
  try {
    const send = rig.env.secret.sendMarch;
    const rejects = [209, 163, 163];
    rig.env.secret.sendMarch = async (x, y) => {
      const ret = send(x, y);
      return rejects.length ? { ok: false, reason: 'enigma_realm' + rejects.shift() } : ret;
    };
    rig.eng.onWarnPush({ data: { num: 1 } });
    for (let i = 0; i < 5; i++) await rig.wake();
    assert.deepEqual(
      marches(rig.sent).map((s) => s.data),
      [55, 52, 53, 51].map((x) => ({ x, y: 50 })),
    );
    assert.equal(rig.eng.debugState().phase.returnPending, true);
  } finally {
    rig.eng.stop();
  }
});

test('最近档直接换台：解围平台仍排除在途，行军取消后可作为最后候选', async (t) => {
  const tiles = [
    tile(50, 50, C.PAB_BOSS_PLANE, [{ uid: '222' }], 22),
    tile(54, 50, C.PAB_BOSS_PLANE, [], 22),
    tile(55, 50, C.PAB_BOSS, [], 21),
  ];
  const rig = await boot(t, {
    drive: { bossEngage: 'evade', planePolicy: 1 },
    base: { pointType: C.PAB_BOSS_PLANE },
    tiles,
    bossList: [{ pos: { x: 55, y: 50 }, state: 21, stateEndTime: FB + 600000, bossId: 9003 }],
  });
  try {
    rig.eng.onWarnPush({ data: { num: 1 } });
    await rig.wake();
    assert.deepEqual(
      marches(rig.sent).map((s) => s.data),
      [{ x: 54, y: 50 }],
    );
    rig.eng.onWarnPush({ data: { num: 0 } });
    rig.base.startPoint = { x: 54, y: 50 };
    tiles[0] = tile(50, 50, C.PAB_BOSS_PLANE, [], 22);
    tiles[1] = tile(54, 50, C.PAB_BOSS_PLANE, [{ uid: '333' }], 22);
    rig.eng.onTilePush({ data: { pointInfos: tiles } });
    await rig.wake();
    const march = { marchId: 10, target: { tx: 50, ty: 50 }, info: { leaderUid: '444' } };
    rig.eng.onMarchPush({ data: { ...march, state: 1 } });
    rig.eng.onWarnPush({ data: { num: 1 } });
    await rig.wake();
    assert.equal(marches(rig.sent).length, 1);
    rig.eng.onMarchPush({ data: { ...march, state: 0 } });
    await rig.wake();
    assert.deepEqual(
      marches(rig.sent).map((s) => s.data),
      [
        { x: 54, y: 50 },
        { x: 50, y: 50 },
      ],
    );
  } finally {
    rig.eng.stop();
  }
});

test('井中转锁原区，不去异兽；原台解围后优先重选安全新台', async (t) => {
  const tiles = [
    tile(50, 50, C.PAB_BOSS_PLANE, [{ uid: '222' }], 22),
    tile(51, 50, C.PAB_MONSTER),
    tile(52, 50, C.PAB_RESOURCE, [], 0, 8),
    tile(55, 50, C.PAB_BOSS, [], 21),
  ];
  const rig = await boot(t, {
    drive: { bossEngage: 'evade' },
    base: { pointType: C.PAB_BOSS_PLANE },
    tiles,
    bossList: [{ pos: { x: 55, y: 50 }, state: 21, stateEndTime: FB + 600000, bossId: 9003 }],
  });
  try {
    rig.eng.onWarnPush({ data: { num: 1 } });
    await rig.wake();
    assert.deepEqual(
      marches(rig.sent).map((s) => s.data),
      [{ x: 52, y: 50 }],
    );
    rig.base.startPoint = { x: 52, y: 50 };
    rig.base.pointType = C.PAB_RESOURCE;
    await rig.wake();
    await rig.wake();
    assert.equal(rig.eng.debugState().phase.returnPending, true);
    assert.equal(marches(rig.sent).length, 1);
    rig.eng.onWarnPush({ data: { num: 0 } });
    tiles[0] = tile(50, 50, C.PAB_BOSS_PLANE, [], 22);
    tiles.push(tile(66, 50, C.PAB_BOSS_PLANE, [], 22));
    rig.eng.onTilePush({ data: { pointInfos: tiles } });
    await rig.wake();
    assert.deepEqual(
      marches(rig.sent).map((s) => s.data),
      [
        { x: 52, y: 50 },
        { x: 66, y: 50 },
      ],
    );
  } finally {
    rig.eng.stop();
  }
});

test('P3 仅剩安全原台且威胁解除时允许回原台（该区 isFight=1 也可回）', async (t) => {
  const now = FB + 120000;
  const rig = await boot(t, {
    drive: { bossEngage: 'evade' },
    base: { pointType: C.PAB_BOSS_PLANE },
    tiles: [
      {
        x: 50,
        y: 50,
        pointType: C.PAB_BOSS_PLANE,
        m: { teams: [{ uid: '222' }], state: 22, esrId: 14, isFight: 1 },
      }, // 脚下原平台（被威胁时有敌方 UID）
      { x: 52, y: 50, pointType: C.PAB_TENT, m: { teams: [], state: 0, esrId: 14 } }, // 避让落点
      {
        x: 55,
        y: 55,
        pointType: C.PAB_BOSS,
        m: { teams: [], state: 21, esrId: 14, isFight: 0 },
      }, // 同区 BOSS 开打
    ],
    bossList: [{ pos: { x: 55, y: 55 }, state: 21, stateEndTime: now + 600000, bossId: 9003 }],
  });
  try {
    // 平台被攻击（21534 num=1，敌方 UID 验真）→ evade 去营帐，留档原平台
    rig.eng.onWarnPush({ data: { num: 1 } });
    await rig.wake();
    assert.deepEqual(
      marches(rig.sent).map((s) => s.data),
      [{ x: 52, y: 50 }],
    );
    // 威胁解除；游戏把我们送到营帐；原平台敌方撤走（teams 归 0）且该区 BOSS 开打中
    rig.eng.onWarnPush({ data: { num: 0 } });
    rig.eng.onTilePush({
      data: {
        pointInfos: [
          {
            x: 50,
            y: 50,
            pointType: C.PAB_BOSS_PLANE,
            m: { teams: [], state: 22, esrId: 14, isFight: 1 },
          },
        ],
      },
    });
    rig.base.startPoint = { x: 52, y: 50 };
    rig.base.pointType = C.PAB_TENT;
    rig.base.marchState = 2;
    await rig.wake();
    // 到达确认后立即重评，不需要推进 5 秒驻留计时。
    if (marches(rig.sent).length === 1) await rig.wake();
    const ms = marches(rig.sent);
    assert.equal(ms.length, 2, '应补一笔回原平台的车');
    assert.deepEqual(ms[1].data, { x: 50, y: 50 }, '威胁解除回原平台，而不是留在营帐或去别处');
    assert.ok(
      rig.logs.some((s) => s.includes('reason=return_origin_plane')),
      '回原平台留痕',
    );
  } finally {
    rig.eng.stop();
  }
});

for (const policy of [0, 1, 2, 'end']) {
  test(`P4 营帐等待期间不巡航、不直打，原台被占时重新选台：${policy}`, async (t) => {
    const tiles = [
      tile(50, 50, C.PAB_BOSS_PLANE, [{ uid: '222' }], 22),
      tile(52, 50, C.PAB_TENT),
      tile(55, 55, C.PAB_BOSS, [], 21),
      tile(59, 50, C.PAB_RESOURCE, [], 0, 30),
    ];
    const rig = await boot(t, {
      drive: { bossEngage: 'evade', planePolicy: policy === 'end' ? 0 : policy },
      base: { pointType: C.PAB_BOSS_PLANE },
      tiles,
      bossList: [{ pos: { x: 55, y: 55 }, state: 21, stateEndTime: FB + 600000, bossId: 9003 }],
    });
    try {
      rig.eng.onWarnPush({ data: { num: 1 } });
      await rig.wake();
      assert.deepEqual(
        marches(rig.sent).map((s) => s.data),
        [{ x: 52, y: 50 }],
      );
      rig.base.startPoint = { x: 52, y: 50 };
      rig.base.pointType = C.PAB_TENT;
      for (let i = 0; i < 12; i++) {
        if (i === 6) rig.eng.onWarnPush({ data: { num: 0 } });
        await rig.step(1000);
        await rig.wake();
        assert.equal(marches(rig.sent).length, 1, '无台时不去井、不打本体');
      }
      assert.equal(rig.eng.debugState().phase.returnPending, true);
      if (policy === 'end') {
        rig.bossList.length = 0;
        await rig.wake();
        assert.equal(rig.eng.debugState().phase.returnPending, false);
        return;
      }
      tiles.push(tile(64, 55, C.PAB_BOSS_PLANE, [], 22), tile(68, 55, C.PAB_BOSS_PLANE, [], 22));
      // 不模拟镜头推送，必须靠等待期间的 901 发现空台。
      for (let i = 0; i < 15 && marches(rig.sent).length < 2; i++) {
        await rig.step(1000);
        if (marches(rig.sent).length === 1) await rig.wake();
      }
      const landing = { x: policy === 2 ? 68 : 64, y: 55 };
      assert.deepEqual(
        marches(rig.sent).map((s) => s.data),
        [{ x: 52, y: 50 }, landing],
      );
      rig.base.startPoint = landing;
      rig.base.pointType = C.PAB_BOSS_PLANE;
      await rig.step(C.tuning.driveScanMs + 200);
      await rig.wake();
      assert.equal(rig.eng.debugState().phase.returnPending, false);
    } finally {
      rig.eng.stop();
    }
  });
}

test('R2 ②回攻商店分支：被打出停在商店且 BOSS open → 先回 BOSS 平台落脚，不打本体', async (t) => {
  const rig = await boot(t, {
    // 分域迎敌后 BOSS 缺省硬刚不撤：本例验「避战档撤出→回攻」链路，显式选 BOSS 主动避战
    drive: { bossEngage: 'evade' },
    base: { pointType: C.PAB_BOSS_PLANE },
    tiles: [
      tile(50, 50, C.PAB_BOSS_PLANE, [{ uid: '222' }], 22), // 脚下平台有敌方 UID → 警告验真
      tile(52, 52, C.PAB_BOSS_PLANE, [], 22), // 空闲平台（state22 硬筛优先）
      tile(55, 55, C.PAB_BOSS, [], 21), // 同区域证据
      tile(54, 50, C.PAB_TENT, []), // 逃袭落点
    ],
  });
  try {
    // 平台被攻击（21534 num=1，敌方 UID 验真）→ evade 撤出，回攻意图记账
    rig.eng.onWarnPush({ data: { num: 1 } });
    await rig.wake();
    assert.equal(marches(rig.sent).length, 1, '威胁拍派一笔 evade');
    assert.equal(rig.eng.debugState().phase.returnPending, true, 'BOSS 相关点撤出记回攻意图');
    // 游戏把队伍改道去商店；威胁解除；BOSS 转入 open（state21）
    rig.base.startPoint = { x: 60, y: 50 };
    rig.base.pointType = C.PAB_SHOP;
    rig.base.marchState = 2;
    rig.eng.onWarnPush({ data: { num: 0 } });
    rig.bossList.push({
      pos: { x: 55, y: 55 },
      state: 21,
      stateEndTime: Date.now() + 600000,
      bossId: 9001,
    });
    await rig.step(C.tuning.driveScanMs + 200);
    await rig.wake();
    assert.ok(
      rig.logs.some((s) => s.includes('reason=arrived_elsewhere')),
      '改道出口触发（TO 不再空等）',
    );
    const ms = marches(rig.sent);
    assert.equal(ms.length, 2, '撤单重评后恰补一笔回攻车');
    assert.deepEqual(
      ms[1].data,
      { x: 52, y: 52 },
      '商店人先回空闲 BOSS 平台落脚（52,52），不是直打本体（55,55）',
    );
    assert.ok(
      rig.logs.some((s) => s.includes('goto return|(52,52) reason=return')),
      '回攻档发车留痕',
    );
  } finally {
    rig.eng.stop();
  }
});

test('P0-1 幽灵行军自愈：marchState 卡 MARCHING 且无在途单持续超时 → 绕闸发一笔探测 8521 并 warn 留痕', async (t) => {
  const prev = C.tuning.driveMarchTimeoutMs;
  C.tuning.driveMarchTimeoutMs = 10000;
  try {
    const rig = await boot(t, {
      base: { marchState: 1 },
      tiles: [tile(50, 50, C.PAB_TENT, []), tile(55, 50, C.PAB_RESOURCE, [], 0, 8)],
    });
    try {
      await rig.wake();
      assert.equal(marches(rig.sent).length, 0, '未超时前不绕闸发车');
      assert.ok(!rig.logs.some((s) => s.includes('reason=ghost_march_probe')), '未超时不探测');
      await rig.step(C.tuning.driveScanMs);
      assert.equal(marches(rig.sent).length, 0, '未满 driveMarchTimeoutMs 仍不探测');
      assert.equal(
        rig.eng.debugState().phase.ghostMarchSinceAgoMs,
        C.tuning.driveScanMs,
        '停挂计时按真实拍推进',
      );
      await rig.step(C.tuning.driveScanMs);
      const ghostLogs = rig.logs.filter((s) => s.includes('reason=ghost_march_probe'));
      assert.equal(ghostLogs.length, 1, '超时后 warn 留痕恰一次');
      assert.ok(ghostLogs[0].includes('suspected ghost march'));
      assert.equal(marches(rig.sent).length, 1, '绕过 not-moored 闸发一笔探测 8521');
    } finally {
      rig.eng.stop();
    }
  } finally {
    C.tuning.driveMarchTimeoutMs = prev;
  }
});

test('P0-1 幽灵行军自愈：停挂期间 marchState 恢复 ARRIVED → 计时清零、不发探测包', async (t) => {
  const prev = C.tuning.driveMarchTimeoutMs;
  C.tuning.driveMarchTimeoutMs = 10000;
  try {
    const rig = await boot(t, {
      base: { marchState: 1 },
      tiles: [tile(50, 50, C.PAB_TENT, []), tile(55, 50, C.PAB_RESOURCE, [], 0, 8)],
    });
    try {
      await rig.wake();
      await rig.step(C.tuning.driveScanMs);
      assert.ok(rig.eng.debugState().phase.ghostMarchSinceAgoMs > 0, '停挂计时已起');
      rig.base.marchState = 2;
      await rig.step(C.tuning.driveScanMs);
      assert.ok(
        !rig.logs.some((s) => s.includes('reason=ghost_march_probe')),
        '状态恢复后不得补发探测包',
      );
      assert.equal(
        rig.eng.debugState().phase.ghostMarchSinceAgoMs,
        0,
        '恢复泊靠当拍清幽灵行军计时',
      );
    } finally {
      rig.eng.stop();
    }
  } finally {
    C.tuning.driveMarchTimeoutMs = prev;
  }
});

test('P0-2 陈旧 WORK 清理：evade 新单/超时都清 WORK 字段，不留空点 res_ceiling 误报', async (t) => {
  const prev = C.tuning.driveMarchTimeoutMs;
  C.tuning.driveMarchTimeoutMs = 100000;
  try {
    const tiles = [
      tile(50, 50, C.PAB_TENT, [{ uid: '111' }]),
      tile(55, 50, C.PAB_RESOURCE, [], 0, 8),
      tile(60, 50, C.PAB_TENT, []),
    ];
    const rig = await boot(t, { tiles });
    try {
      await rig.wake();
      assert.equal(marches(rig.sent).length, 1, '首拍派一笔采井车');
      assert.deepEqual(marches(rig.sent)[0].data, { x: 55, y: 50 });
      // 到点进 WORK（173 井 → empty 相位）
      rig.base.startPoint = { x: 55, y: 50 };
      rig.base.pointType = C.PAB_RESOURCE;
      rig.base.marchState = 2;
      await rig.wake();
      assert.equal(rig.eng.debugState().phase.workMode, 'empty', '到井进入 empty 驻留');
      // 井点被敌方 UID 占据 + 21534 威胁 → 当拍 evade 新单
      tiles[1] = tile(55, 50, C.PAB_RESOURCE, [{ uid: '222' }], 0, 8);
      rig.eng.onTilePush({ data: { pointInfos: [tiles[1]] } });
      rig.eng.onWarnPush({ data: { num: 1 } });
      await rig.wake();
      const ms = marches(rig.sent);
      assert.equal(ms.length, 2, '威胁拍派一笔 evade');
      assert.equal(rig.eng.debugState().phase.warn.reason, 'warn_foe_uid');
      assert.ok(rig.eng.debugState().phase.hot >= 1, '被警告点记入热账本');
      const ph1 = rig.eng.debugState().phase;
      assert.ok(ph1.toKind.startsWith('evade|'), 'evade 进入在途相位');
      assert.equal(ph1.workMode, '', '新 8521 发出即清陈旧 WORK（不残留 empty 相位）');
      assert.equal(ph1.workDeadlineLeftMs, 0, '陈旧工作截止同步清零');
      // 服务器停在 MARCHING 不回位 → 超过（测试缩短后的）行军超时
      rig.base.marchState = 1;
      C.tuning.driveMarchTimeoutMs = 9000;
      await rig.step(10000);
      assert.ok(
        rig.logs.some((s) => s.includes('reason=march_timeout')),
        '在途超时出口留痕',
      );
      const ph2 = rig.eng.debugState().phase;
      assert.equal(ph2.toKind, '', '超时后 TO 相位清空');
      assert.equal(ph2.workMode, '', '超时后 WORK 相位仍为空');
      assert.equal(ph2.marchTimeouts, 1);
      assert.ok(
        !rig.logs.some((s) => s.includes('reason=res_ceiling')),
        '不得出现陈旧 WORK 造成的空点 res_ceiling 误报',
      );
    } finally {
      rig.eng.stop();
    }
  } finally {
    C.tuning.driveMarchTimeoutMs = prev;
  }
});
