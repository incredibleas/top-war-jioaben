// 小BOSS 攻打（面板 smallBossMode → 运行时常量 boss.smallBossMode）离线单测。
// 判据四层：
//   ① util.bossPosAllowed 纯函数——0=不打（小BOSS 全拦）；1/2 按位置锚点放行；大BOSS（表 region===21 征服者）
//     恒放行、表行缺失 fail-open；位置代号 0（非小BOSS 锚点）不放行；
//   ② util.soloPickOk——「只打一只」锁定闸（soloPick=1/2 后只放行该位置；0=未锁定两只都放行）；
//   ③ util.leftFirstOk——两只都打在左上首刀成行或结束后转右下；
//   ④ constants.pabSmallBossPick——本体坐标按固定锚点（A 左上 175,177 / B 右下 230,234，容差 4）归属位置；
//   ⑤ index.js toModuleCfg——smallBossMode 收敛为 {0,1,2}，progress 每次新对象；面板契约（defaults=0、select 三项、自动驾驶区）。
// feat 模块 import 链会触浏览器全局（constants.js 末尾 re-export core/util.js），故先最小桩化再动态 import。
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

// core 链里的 session 等模块在 import 期就挂常驻 setInterval——只对测试 harness 的定时器
// unref（否则 node --test 进程永不退出），不参与被测逻辑。
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

const { BossEngine } = await import('../../extension/src/feats/activity/secret-realm/boss.js');
const { bossPosAllowed, soloPickOk, leftFirstOk, smallTouchOk, smallBossStage } =
  await import('../../extension/src/feats/activity/secret-realm/util.js');
await import('../../extension/src/feats/activity/secret-realm/index.js');
const { reactor } = await import('../../extension/src/core/reactor.js');
const C = await import('../../extension/src/feats/activity/secret-realm/constants.js');

const CONQ = C.BOSS_REGION_CONQUEROR;
const left = { bossId: 11, pos: { x: 175, y: 177 }, state: 21 };
const right = { bossId: 12, pos: { x: 230, y: 234 }, state: 21 };

test('smallBossStage：缺席、投喂、开台、非毫秒截止不换台；两侧结束分别锁存', () => {
  const now = Date.now();
  for (const boss of [left, right]) {
    const key = boss === left ? 'leftEnded' : 'rightEnded';
    for (const state of [28, 30, 21]) {
      const progress = {};
      for (const list of [
        null,
        [],
        [right],
        [{ ...boss, state: 23, stateEndTime: now - 1 }],
        [{ ...boss, state: 22, stateEndTime: now - 1 }],
        [{ ...boss, stateEndTime: 123 }],
        [{ ...boss, stateEndTime: now + 1 }],
      ]) {
        smallBossStage(list, progress, now);
        assert.deepEqual(progress, { leftEnded: false, rightEnded: false });
      }
      smallBossStage([{ ...boss, state, stateEndTime: now }], progress, now);
      smallBossStage([left, right], progress, now);
      assert.equal(progress[key], true);
      assert.notEqual(progress.leftEnded, progress.rightEnded);
    }
  }
});

test('攻打：未知/错区/行军不打；奖励已满仍打左上，首刀成行后同区才打右下，同场重开不回头', async (t) => {
  const cfg = reactor
    .list()
    .find((s) => s.id === 'secretRealm')
    .toModuleCfg({ smallBossMode: 2 });
  const base = {
    fightEndTime: Date.now() + 600000,
    pointType: 176,
    marchState: 2,
    startPoint: { x: 174, y: 176 },
  };
  const calls = [];
  let moored = true;
  const env = {
    alive: () => true,
    realmActive: () => true,
    cfg: () => cfg,
    log: {
      info() {},
      debug() {},
      warn() {},
      error(...args) {
        assert.fail(args.join(' '));
      },
    },
    secret: {
      getRoomBaseInfo: () => base,
      getNMarchState: () => ({ ARRIVED: 2 }),
      teamIsMooring: () => moored,
      isTeamLeader: () => true,
      isSecretSending: () => false,
      getPabController: () => null,
      getBossBaseInfo: () => [left, right],
      getBossGuardRewardInfo: () => [
        { bossId: 11, rewardInfo: [{ rewardNum: 1, rewardMaxNum: 1 }] },
      ],
      sendMarch: async (x, y) => {
        calls.push([x, y]);
        return calls.length === 1 ? { ok: false, code: 'NOT_SENT' } : { ok: true };
      },
    },
  };
  const engine = new BossEngine(env);
  const ctx = { on: { push() {} } };
  t.after(() => engine.stop());
  const tick = async () => {
    engine.onSceneWake();
    await new Promise((resolve) => setTimeout(resolve, 10));
  };
  const tiles = (...pointInfos) => engine.onTilePush({ data: { pointInfos } });
  const body = (s, esrId) => ({ ...s.pos, pointType: 178, m: { state: 21, esrId } });
  const plane = (esrId) => ({ ...base.startPoint, pointType: 176, m: { esrId } });
  engine.start(ctx);
  await tick();
  tiles(body(left, 22), body(right, 23));
  await tick();
  tiles(plane(23));
  await tick();
  tiles(plane(22));
  base.marchState = 1;
  await tick();
  base.marchState = 2;
  moored = false;
  await tick();
  assert.deepEqual(calls, []);
  moored = true;
  await tick();
  assert.equal(cfg.boss.progress.leftHit, false);
  base.reviveNum = 1;
  await tick();
  assert.equal(cfg.boss.progress.leftHit, true);
  base.reviveNum = 2;
  await tick();
  assert.deepEqual(calls, [
    [175, 177],
    [175, 177],
  ]);
  tiles({ x: 175, y: 178, pointType: 0 });
  assert.equal(cfg.boss.progress.leftEnded, false);
  engine.stop();
  engine.start(ctx);
  tiles(plane(22), body(left, 22), body(right, 23));
  await tick();
  assert.equal(calls.length, 2);
  base.startPoint = { x: 229, y: 233 };
  tiles(plane(23));
  await tick();
  assert.deepEqual(calls[2], [230, 234]);
  tiles({ ...right.pos, pointType: 178, m: { state: 30, esrId: 23 } });
  assert.equal(cfg.boss.progress.rightEnded, true);
  base.startPoint = { x: 174, y: 176 };
  base.reviveNum = 3;
  tiles(plane(22));
  await tick();
  assert.deepEqual(calls[3], [175, 177]);
  tiles({ ...left.pos, pointType: 0 });
  assert.equal(cfg.boss.progress.leftEnded, true);
  base.fightEndTime += 600000;
  tiles(plane(23));
  assert.deepEqual(cfg.boss.progress, {
    key: base.fightEndTime,
    leftHit: false,
    leftEnded: false,
    rightEnded: false,
    soloPick: 0,
    soloHits: 0,
  });
});

test('常量契约：TABLE_BOSS=enigma_realm_boss，征服者 region=21；两只小BOSS 锚点固定', () => {
  assert.equal(C.TABLE_BOSS, 'enigma_realm_boss');
  assert.equal(CONQ, 21);
  const small = C.PAB_BOSS_ZONES.filter((z) => !z.big);
  assert.deepEqual(
    small.map((z) => [z.pick, z.x, z.y]),
    [
      [1, 175, 177],
      [2, 230, 234],
    ],
  );
});

test('pabSmallBossPick：本体坐标按锚点归属位置（容差内命中、大BOSS/远点=0）', () => {
  assert.equal(C.pabSmallBossPick(175, 177), 1, '左上锚点');
  assert.equal(C.pabSmallBossPick(230, 234), 2, '右下锚点');
  assert.equal(C.pabSmallBossPick(179, 181), 1, '容差 4 内仍归左上');
  assert.equal(C.pabSmallBossPick(186, 177), 0, '超出容差=未知');
  assert.equal(C.pabSmallBossPick(203, 203), 0, '大BOSS 不属于小BOSS 位置');
  assert.equal(C.pabSmallBossPick(NaN, 1), 0);
});

test('pabSmallBossPickMap：相对排序归属（x+y 升序 1/2；大BOSS/缺坐标/无效=0）', () => {
  // 常规图实测：A(175,177) sum352 → 1，B(230,234) sum464 → 2，大BOSS(203,203) → 0
  const std = C.pabSmallBossPickMap([
    { id: 9, x: 203, y: 203, big: true },
    { id: 11, x: 175, y: 177 },
    { id: 12, x: 230, y: 234 },
  ]);
  assert.deepEqual(std, { 9: 0, 11: 1, 12: 2 });
  // 印石之乱变体图（坐标不同也成立）：更靠左上的是 (180,220) sum400 < (300,120) sum420
  const alt = C.pabSmallBossPickMap([
    { id: 21, x: 300, y: 120 },
    { id: 22, x: 180, y: 220 },
  ]);
  assert.deepEqual(alt, { 21: 2, 22: 1 });
  // 单只小BOSS → 1；无小BOSS/非数组 → 空表
  assert.deepEqual(C.pabSmallBossPickMap([{ id: 5, x: 300, y: 300 }]), { 5: 1 });
  assert.deepEqual(C.pabSmallBossPickMap([]), {});
  assert.deepEqual(C.pabSmallBossPickMap(null), {});
  // 无效条目不参与编号但仍记 0：缺坐标/NaN/无 id/空位；大BOSS 恒 0
  const bad = C.pabSmallBossPickMap([
    null,
    { id: 0, x: 1, y: 1 },
    { id: 7, x: NaN, y: 2 },
    { id: 8 },
    { id: 9, x: 100, y: 100, big: true },
    { id: 10, x: 120, y: 120 },
  ]);
  assert.deepEqual(bad, { 7: 0, 8: 0, 9: 0, 10: 1 });
});

test('pabSmallBossPickMap：散场不换位（同一列表乱序重排仍按坐标定序，不按出现顺序）', () => {
  const a = C.pabSmallBossPickMap([
    { id: 11, x: 175, y: 177 },
    { id: 12, x: 230, y: 234 },
  ]);
  const b = C.pabSmallBossPickMap([
    { id: 12, x: 230, y: 234 },
    { id: 11, x: 175, y: 177 },
  ]);
  assert.deepEqual(a, { 11: 1, 12: 2 });
  assert.deepEqual(b, { 11: 1, 12: 2 });
});

test('bossPosAllowed：0=不打小BOSS 全拦；1/2 按锚点放行；非锚点 0 不放行', () => {
  assert.equal(bossPosAllowed(0, 1, { region: 2 }, CONQ), false, '不打：左上拦');
  assert.equal(bossPosAllowed(0, 2, { region: 2 }, CONQ), false, '不打：右下拦');
  assert.equal(
    bossPosAllowed(1, 1, { region: 2 }, CONQ),
    true,
    '只打一只：锚点候选放行（再经 soloPickOk 锁）',
  );
  assert.equal(bossPosAllowed(1, 2, { region: 2 }, CONQ), true);
  assert.equal(
    bossPosAllowed(2, 2, { region: 2 }, CONQ),
    true,
    '两只都打：锚点候选放行（再经 leftFirstOk 序）',
  );
  assert.equal(bossPosAllowed(1, 0, { region: 2 }, CONQ), false, '非锚点小BOSS 不放行');
  assert.equal(bossPosAllowed(0, 0, { region: 2 }, CONQ), false);
});

test('bossPosAllowed：大BOSS（region===21）恒打、表行缺失 fail-open（任何档位）', () => {
  for (const mode of [0, 1, 2]) {
    assert.equal(bossPosAllowed(mode, 0, { region: CONQ }, CONQ), true, '大BOSS 不受档位约束');
    assert.equal(bossPosAllowed(mode, 0, null, CONQ), true, '表行缺失 fail-open');
  }
});

test('soloPickOk：只打一只——未锁定都放行；锁定后只放行该位置；其它档位/大BOSS 不受影响', () => {
  assert.equal(soloPickOk(1, 0, 1), true, '未锁定：左上可被就近选中');
  assert.equal(soloPickOk(1, 0, 2), true, '未锁定：右下可被就近选中');
  assert.equal(soloPickOk(1, 1, 1), true, '锁左上：左上放行');
  assert.equal(soloPickOk(1, 1, 2), false, '锁左上：右下拦');
  assert.equal(soloPickOk(1, 2, 2), true, '锁右下：右下放行');
  assert.equal(soloPickOk(1, 2, 1), false, '锁右下：左上拦');
  assert.equal(soloPickOk(0, 1, 2), true, '不打档不归本闸管');
  assert.equal(soloPickOk(2, 1, 2), true, '两只都打不归本闸管');
  assert.equal(soloPickOk(1, 1, 0), true, '大BOSS/未知位置不受锁定闸');
});

test('leftFirstOk：两只都打→左上首刀后优先右下；其它档位/大BOSS 不受顺序闸', () => {
  assert.equal(leftFirstOk(2, 1, 0), true, '未打：左上放行');
  assert.equal(leftFirstOk(2, 2, 0), false, '未打：右下拦');
  assert.equal(leftFirstOk(2, 1, 1), false, '首刀后：不留左上');
  assert.equal(leftFirstOk(2, 2, 1), true, '首刀后：右下优先');
  assert.equal(leftFirstOk(2, 1, true, true, true), true, '右下结束可补左上');
  for (const pick of [1, 2]) assert.equal(leftFirstOk(2, pick, true, false, true), false);
  assert.equal(leftFirstOk(0, 2, 0), true, '不打档不限顺序');
  assert.equal(leftFirstOk(1, 2, 0), true, '只打一只不限顺序');
  assert.equal(leftFirstOk(2, 0, 0), true, '大BOSS/未知位置不受顺序闸');
});

test('leftFirstOk：左上已死（leftOpen=false）→ 右下接力；左上仍可打则右下仍拦', () => {
  assert.equal(leftFirstOk(2, 2, 0, false), true, '左上已死：右下接力');
  assert.equal(leftFirstOk(2, 1, 0, false), false, '左上已死：左上永不放行');
  assert.equal(leftFirstOk(2, 2, 0, true), false, '左上仍可打：右下仍拦');
  assert.equal(leftFirstOk(2, 0, 0, false), true, '大BOSS/未知位置不受 leftOpen 影响');
  assert.equal(leftFirstOk(1, 2, 0, false), true, '只打一只不受 leftOpen 影响');
});

test('smallTouchOk：上游触碰闸保留导出（每只满 1 刀即不再碰，两侧独立）', () => {
  assert.equal(smallTouchOk(2, 1, 0, 0), true, '未摸：位置1放行');
  assert.equal(smallTouchOk(2, 2, 0, 0), true, '未摸：位置2放行');
  assert.equal(smallTouchOk(2, 1, 1, 0), false, '位置1满 1 刀：不再碰');
  assert.equal(smallTouchOk(2, 2, 1, 0), true, '另一侧计数不拦位置2');
  assert.equal(smallTouchOk(2, 2, 0, 1), false, '位置2满 1 刀：不再碰');
  assert.equal(smallTouchOk(2, 0, 1, 1), true, '大BOSS/未知位置不受触碰闸');
  assert.equal(smallTouchOk(1, 2, 0, 1), true, '只打一只档不受触碰闸');
});

test('toModuleCfg：smallBossMode 收敛 0/1/2（缺省/非法=0，数字串归一）', () => {
  const spec = reactor.list().find((s) => s.id === 'secretRealm');
  assert.ok(spec && typeof spec.toModuleCfg === 'function');
  assert.equal(spec.toModuleCfg({ smallBossMode: 1 }).boss.smallBossMode, 1);
  assert.equal(spec.toModuleCfg({ smallBossMode: '2' }).boss.smallBossMode, 2, '数字串归一');
  assert.equal(spec.toModuleCfg({ smallBossMode: 2.9 }).boss.smallBossMode, 2, '向下取整');
  assert.equal(spec.toModuleCfg({}).boss.smallBossMode, 0, '缺省=不打');
  assert.equal(spec.toModuleCfg({ smallBossMode: 3 }).boss.smallBossMode, 0, '越界=不打');
  assert.equal(spec.toModuleCfg({ smallBossMode: -1 }).boss.smallBossMode, 0);
  assert.equal(spec.toModuleCfg({ smallBossMode: NaN }).boss.smallBossMode, 0);
  assert.equal(spec.toModuleCfg({ smallBossMode: 'x' }).boss.smallBossMode, 0);
});

test('toModuleCfg：smallBossMode/progress 注入不污染 BOSS_AUTO 固定档，progress 每次新对象', () => {
  const spec = reactor.list().find((s) => s.id === 'secretRealm');
  const a = spec.toModuleCfg({ smallBossMode: 2 });
  assert.equal(a.boss.enabled, true);
  assert.equal(a.boss.order, 'guard');
  assert.equal(a.boss.maxRounds, 0);
  assert.equal(a.boss.stone, true);
  assert.equal(a.boss.relocate, false);
  assert.equal(a.boss.feed, true);
  assert.deepEqual(a.boss.progress, {
    key: 0,
    leftHit: false,
    leftEnded: false,
    rightEnded: false,
    soloPick: 0,
    soloHits: 0,
  });
  const b = spec.toModuleCfg({});
  assert.equal(b.boss.smallBossMode, 0, '缺省档不因上一次调用而漂移');
  assert.notEqual(a.boss, b.boss);
  assert.notEqual(a.boss.progress, b.boss.progress, '进度账不跨模块/跨调用共享');
});

test('面板契约：defaults.smallBossMode=1；fields 在「自动驾驶」区声明 select 三项', () => {
  const spec = reactor.list().find((s) => s.id === 'secretRealm');
  assert.equal(spec.defaults.smallBossMode, 1, '默认只打一只（就近锁一只）');
  const f = spec.fields.find((x) => x.key === 'smallBossMode');
  assert.ok(f, '面板必须有 smallBossMode 字段');
  assert.equal(f.type, 'select');
  assert.equal(f.label, '小BOSS 攻打');
  assert.equal(f.section, '自动驾驶');
  // 小BOSS 攻打随「自动驾驶开关 + 队长模式」显隐（与抓宠等级/开车方案等自动驾驶子项同口径）
  assert.equal(typeof f.showIf, 'function', '必须有 showIf');
  assert.equal(f.showIf({ driveEnabled: false, teamMode: 'leader' }), false, 'drive 关时隐藏');
  assert.equal(
    f.showIf({ driveEnabled: true, teamMode: 'leader' }),
    true,
    'drive 开且队长模式时显示',
  );
  assert.equal(f.showIf({ driveEnabled: true, teamMode: 'member' }), false, '队员模式隐藏');
  assert.equal(f.showIf({}), false, '缺省 driveEnabled=false 时隐藏');
  assert.deepEqual(f.options, [
    { value: 0, label: '不打' },
    { value: 1, label: '只打一只' },
    { value: 2, label: '两只都打' },
  ]);
  assert.equal(
    spec.fields.find((x) => x.key === 'bossPosPicks'),
    undefined,
    '旧的「小BOSS 位置」多选字段已移除',
  );
});
