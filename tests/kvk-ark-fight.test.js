// KVK 赛季 · 参与方舟争夺 M5 单测：配置归一/方舟派生/场次时间窗/目标选择/撤田/引擎闸门/descriptor。
// 仅以假 env 驱动引擎（零真实定时器、零真实网络、零游戏符号），不修改游戏本地数据/配额。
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

const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

const { reactor } = await import('../extension/src/core/reactor.js');
const logic = await import('../extension/src/feats/kvk/kvk-ark-fight/logic.js');
const { ArkFightEngine } = await import('../extension/src/feats/kvk/kvk-ark-fight/engine.js');
await import('../extension/src/feats/kvk/kvk-ark-fight/index.js');

const SERVER_TIME = 1000000;
const NOW_MS = SERVER_TIME * 1000;
const STAGE_END = SERVER_TIME + 100000;

// 争夺中：stages[1] -200 → r0 = -100，offset 100 < 3600
const FIGHT_MATCH = { first_time: 100, fight_duration: 3600, peace_time: 82800 };
// 休战中：offset 100 ≥ 10，距下一场 910s（> advance 30）
const PEACE_MATCH = { first_time: 100, fight_duration: 10, peace_time: 1000 };

const DEFAULT_CFG = {
  enabled: true,
  rotation: 'onReturn',
  rows: [{ preset: 1, arks: [1] }],
  recallFarm: false,
};

function silentLog() {
  return { debug() {}, info() {}, warn() {}, error() {} };
}

function makeCycleFactory() {
  const cycles = [];
  const options = [];
  function factory(opt) {
    options.push(opt);
    const c = {
      kickCount: 0,
      disposeCount: 0,
      pending: false,
      kick() {
        this.kickCount++;
      },
      dispose() {
        this.disposeCount++;
      },
    };
    cycles.push(c);
    return c;
  }
  return { factory, cycles, options };
}

function makeArks() {
  return [
    { id: '5001', x: 10, y: 20, param1: 1 },
    { id: '5002', x: 30, y: 40, param1: 1 },
  ];
}

function makeKvk(overrides) {
  const o = overrides || {};
  const arks = o.arks || makeArks();
  return Object.assign(
    {
      isKVK: () => true,
      formName: () => '永恒八国',
      seasonId: () => 4,
      openStatus: o.openStatus || (() => 1),
      serverTime: () => (o.serverTime === undefined ? SERVER_TIME : o.serverTime),
      stage1: () => (o.stage1 === undefined ? SERVER_TIME - 200 : o.stage1),
      stageLast: () => (o.stageLast === undefined ? STAGE_END : o.stageLast),
      arkTargets: () =>
        o.arkTargets === undefined ? arks.map((a) => ({ target_id: a.id })) : o.arkTargets,
      buildingRow: (id) => {
        if (o.buildingRow) return o.buildingRow(id);
        const a = arks.find((x) => String(x.id) === String(id));
        if (!a) return null;
        return { build_type: 10, coordinate: a.x + ';' + a.y, param1: a.param1, name: '方舟' + id };
      },
      arkMatchRow: (id) =>
        o.arkMatchRow ? o.arkMatchRow(id) : o.match === undefined ? FIGHT_MATCH : o.match,
    },
    o.kvk || {},
  );
}

function makeMarch(overrides) {
  const o = overrides || {};
  const march = {
    marches: o.marches || [],
    calls: { attack: [], list: [], recall: [] },
    homeHandlers: [],
    offHomeCalls: 0,
    freeSlots() {
      return typeof o.freeSlots === 'function'
        ? o.freeSlots()
        : o.freeSlots === undefined
          ? 3
          : o.freeSlots;
    },
    async list(arg) {
      march.calls.list.push(arg);
      return { ok: true, list: march.marches };
    },
    onHomeReturn(cb) {
      march.homeHandlers.push(cb);
      return () => {
        march.offHomeCalls++;
      };
    },
    async attack(args) {
      march.calls.attack.push(args);
      if (o.attack) return typeof o.attack === 'function' ? o.attack(args) : o.attack;
      return { ok: true, code: 0, data: { marchInfo: { marchId: '777' } } };
    },
    async recall(id) {
      march.calls.recall.push(id);
      return { ok: true, code: 0 };
    },
  };
  if (o.noAttack) delete march.attack;
  if (o.noList) delete march.list;
  return march;
}

function makeBattleFactory(plan) {
  const state = { presets: [], plans: [], heroStatusCalls: 0 };
  class FakeBattle {
    constructor() {
      this._preset = null;
    }
    plan() {
      return this;
    }
    minimal() {
      return this;
    }
    preset(p) {
      this._preset = p;
      state.presets.push(p);
      return this;
    }
    adjust() {
      return this;
    }
    build() {
      const p =
        typeof plan === 'function'
          ? plan(this._preset)
          : plan || {
              armyListNew: [{ armyId: 201, armyNum: 100 }],
              heroList: [{ id: 1 }],
              extraArmy: {},
              presetHasHeroes: true,
              presetHeroIds: [1],
            };
      state.plans.push(p);
      return p;
    }
    heroStatus() {
      state.heroStatusCalls++;
      return null;
    }
  }
  return { Battle: FakeBattle, state };
}

// 假 net：默认把 1461 应答成「kvk 表同坐标」，让 serverPos 覆盖路径与表路径等价；
// netOverrides.smallMap 自定义 building 列表，smallMapFail 模拟 1461 不可读。
function makeNet(kvk, overrides) {
  const o = overrides || {};
  const net = {
    calls: [],
    async send(cmd, data) {
      net.calls.push({ cmd, data });
      if (cmd === 1461) {
        if (o.smallMapFail) return { ok: false, code: 500 };
        if (o.smallMap !== undefined) {
          return {
            ok: true,
            code: 0,
            data: typeof o.smallMap === 'string' ? o.smallMap : JSON.stringify(o.smallMap),
          };
        }
        const targets = (kvk && kvk.arkTargets && kvk.arkTargets()) || [];
        const building = [];
        for (const t of targets) {
          if (!t || t.target_id == null) continue;
          const row = kvk.buildingRow && kvk.buildingRow(String(t.target_id));
          if (!row || typeof row.coordinate !== 'string') continue;
          const c = row.coordinate.split(';');
          building.push({ id: Number(t.target_id), x: Number(c[0]), y: Number(c[1]) });
        }
        return { ok: true, code: 0, data: JSON.stringify({ building }) };
      }
      return { ok: true, code: 0 };
    },
    isSending() {
      return false;
    },
  };
  return net;
}

function setup(overrides) {
  const o = overrides || {};
  const kvk = o.kvk === undefined ? makeKvk(o.kvkOverrides) : o.kvk;
  const march = o.march === undefined ? makeMarch(o.marchOverrides) : o.march;
  const battle = o.battle === undefined ? makeBattleFactory(o.plan) : o.battle;
  const cycle = o.cycle === undefined ? makeCycleFactory() : o.cycle;
  const net = o.net === undefined ? makeNet(kvk, o.netOverrides) : o.net;
  let uiEmits = 0;
  const sleeps = [];
  const env = {
    getNet: () => net,
    getKvk: () => kvk,
    getMarch: () => march,
    getBattle: () => battle.Battle,
    liveReady: o.liveReady === undefined ? () => true : o.liveReady,
    alive: o.alive || (() => true),
    now: o.now || (() => NOW_MS),
    mapKind: o.mapKind || (() => 'kvk_8'),
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    emitUI: () => {
      uiEmits++;
    },
    log: silentLog(),
    createCycle: o.createCycle || cycle.factory,
  };
  const engine = new ArkFightEngine(env);
  if (o.cfg !== null) engine.configure(o.cfg || DEFAULT_CFG);
  return { engine, env, kvk, march, net, battle, cycle, sleeps, uiEmits: () => uiEmits };
}

const specOf = () => reactor.list().find((s) => s.id === 'kvkArkFight');

test('配置：defaults 精确 4 键；normalizeCfg 行数/战斗预设互斥（单兵可重复）/方舟去重排序', () => {
  const a = logic.buildDefaults();
  assert.deepEqual(a, { enabled: false, rotation: 'onReturn', rows: [], recallFarm: false });
  assert.deepEqual(Object.keys(a), ['enabled', 'rotation', 'rows', 'recallFarm']);
  const b = logic.buildDefaults();
  assert.notEqual(a, b);
  b.rows.push({ preset: 1, arks: [1] });
  assert.deepEqual(a.rows, []);

  const c = logic.normalizeCfg({
    enabled: 1,
    rotation: 'bogus',
    recallFarm: 1,
    rows: [
      { preset: 2, arks: [3, '1', 1, 0, -2, 1.5, null, 9] },
      { preset: 2, arks: [] },
      { preset: 99, arks: [2] },
      'junk',
    ],
    maxTeams: 3,
  });
  assert.deepEqual(c, {
    enabled: true,
    rotation: 'onReturn',
    recallFarm: true,
    rows: [
      { preset: 2, arks: [1, 3, 9] },
      { preset: 0, arks: [] },
      { preset: 0, arks: [2] },
    ],
  });
  assert.deepEqual(Object.keys(c), ['enabled', 'rotation', 'rows', 'recallFarm']);
  assert.equal('maxTeams' in c, false);
  assert.equal(logic.normalizeCfg({ rotation: 'perRound' }).rotation, 'perRound');
  assert.equal(logic.normalizeCfg(null).rotation, 'onReturn');

  // 单兵(0)多行共存不清洗；1–8 撞车才回退单兵
  const dup = logic.normalizeRows([
    { preset: 0, arks: [1] },
    { preset: 0, arks: [2] },
    { preset: 3, arks: [1] },
    { preset: 3, arks: [3] },
  ]);
  assert.deepEqual(
    dup.map((r) => r.preset),
    [0, 0, 3, 0],
  );

  const many = [];
  for (let i = 0; i < 12; i++) many.push({ preset: i, arks: [] });
  const rows = logic.normalizeRows(many);
  assert.equal(rows.length, 8);
  assert.equal(new Set(rows.map((r) => r.preset)).size, 8);
});

test('方舟派生：build_type=10 过滤、id 升序编号、不可读一律回空', () => {
  const kvk = makeKvk();
  assert.deepEqual(
    logic.deriveArks(kvk).map((a) => [a.no, a.id, a.x, a.y, a.param1]),
    [
      [1, '5001', 10, 20, 1],
      [2, '5002', 30, 40, 1],
    ],
  );
  assert.deepEqual(logic.deriveArks(null), []);
  assert.deepEqual(logic.deriveArks({}), []);
  assert.deepEqual(logic.deriveArks({ arkTargets: () => null }), []);
  assert.deepEqual(
    logic.deriveArks({ arkTargets: () => [{ target_id: '1' }], buildingRow: () => null }),
    [],
  );
  // build_type 非 10 / 坐标不可解析 / 重复 target_id / 缺 target_id 全部跳过
  const bad = {
    arkTargets: () => [
      { target_id: '9' },
      { target_id: '10' },
      { target_id: '11' },
      { target_id: '9' },
      { target_id: null },
      {},
    ],
    buildingRow: (id) =>
      id === '9'
        ? { build_type: 1, coordinate: '1;1' }
        : id === '10'
          ? { build_type: 10, coordinate: 'x;y' }
          : { build_type: 10, coordinate: '5;6', param1: '13' },
  };
  const arks = logic.deriveArks(bad);
  assert.equal(arks.length, 1);
  assert.equal(arks[0].no, 1);
  assert.equal(arks[0].id, '11');
  assert.equal(arks[0].param1, 13);
  assert.deepEqual(logic.parseCoord('7;8'), { x: 7, y: 8 });
  assert.equal(logic.parseCoord('7'), null);
  assert.equal(logic.parseCoord('-1;2'), null);
  assert.equal(logic.arkKey({ x: 7, y: 8 }), '7,8');
  assert.equal(logic.arkKey({}), '');
});

test('方舟派生：1461 服务器位覆盖表锚点、缺行跳过、无应答回退表坐标', () => {
  const kvk = makeKvk();
  const map = logic.arkPosFromSmallMap({
    building: [
      { id: 5001, x: 10, y: 34 },
      { id: 5002, x: 30, y: 54 },
      { id: 6001101, x: 180, y: 52 },
    ],
  });
  assert.ok(map instanceof Map && map.size === 3);
  assert.deepEqual(
    logic.deriveArks(kvk, map).map((a) => [a.no, a.id, a.x, a.y]),
    [
      [1, '5001', 10, 34],
      [2, '5002', 30, 54],
    ],
  );
  // 服务器列表缺 5002 → 该座跳过（未刷出不出征）
  const partial = logic.arkPosFromSmallMap({ building: [{ id: 5001, x: 10, y: 34 }] });
  assert.deepEqual(
    logic.deriveArks(kvk, partial).map((a) => [a.id, a.x, a.y]),
    [['5001', 10, 34]],
  );
  // serverPos 缺省 = 表锚点口径（仅 UI 兜底展示）
  assert.deepEqual(
    logic.deriveArks(kvk).map((a) => [a.id, a.x, a.y]),
    [
      ['5001', 10, 20],
      ['5002', 30, 40],
    ],
  );
  // 无 building 数组回 null；非法坐标行跳过
  assert.equal(logic.arkPosFromSmallMap(null), null);
  assert.equal(logic.arkPosFromSmallMap({ alliance: [] }), null);
  const bad = logic.arkPosFromSmallMap({
    building: [
      { id: 1, x: 'a', y: 2 },
      { id: 2, x: 3, y: -4 },
      { id: 3, x: 5, y: 6 },
    ],
  });
  assert.deepEqual([...bad.keys()], ['3']);
  // 缓存面：空 Map 视为未就绪
  logic.setArkPosCache(new Map());
  assert.equal(logic.getArkPosCache(), null);
  logic.setArkPosCache(map);
  assert.equal(logic.getArkPosCache(), map);
  logic.setArkPosCache(null);
});

test('场次时间窗：未开/争夺/休战/结束 + 提前量派兵闸', () => {
  const bt = 1000;
  const et = 200000;
  const m = { first_time: 100, fight_duration: 200, peace_time: 800 };

  const before = logic.arkWindow(m, bt, et, 1050, 30);
  assert.equal(before.phase, 'before');
  assert.equal(before.round, 1);
  assert.equal(before.start, 1100);
  assert.equal(before.end, 1300);
  assert.equal(before.remain, 50);
  assert.equal(before.canDispatch, false);
  // 开战前 advanceSec 内可提前派
  assert.equal(logic.arkWindow(m, bt, et, 1080, 30).canDispatch, true);
  assert.equal(logic.arkWindow(m, bt, et, 1080, 5).canDispatch, false);

  const fight = logic.arkWindow(m, bt, et, 1150, 30);
  assert.equal(fight.phase, 'fight');
  assert.equal(fight.round, 1);
  assert.equal(fight.remain, 150);
  assert.equal(fight.canDispatch, true);

  const peace = logic.arkWindow(m, bt, et, 1400, 30);
  assert.equal(peace.phase, 'peace');
  assert.equal(peace.start, 2100);
  assert.equal(peace.remain, 700);
  assert.equal(peace.canDispatch, false);
  assert.equal(logic.arkWindow(m, bt, et, 2080, 30).canDispatch, true);

  const round3 = logic.arkWindow(m, bt, et, 1100 + 1000 * 2 + 10, 30);
  assert.equal(round3.phase, 'fight');
  assert.equal(round3.round, 3);

  const ended = logic.arkWindow(m, bt, et, et, 30);
  assert.equal(ended.phase, 'ended');
  assert.equal(ended.canDispatch, false);

  assert.equal(logic.arkWindow(null, bt, et, 1150, 30), null);
  assert.equal(
    logic.arkWindow({ first_time: 'x', fight_duration: 1, peace_time: 1 }, bt, et, 1),
    null,
  );
  assert.equal(logic.arkWindow(m, null, et, 1150), null);
  assert.equal(logic.hhmmss(3725), '01:02:05');
  assert.equal(logic.hhmmss(-5), '00:00:00');
  assert.equal(logic.phaseText(null), '—');
  assert.equal(logic.phaseText(fight), '第 1 场争夺中 · 剩 00:02:30');
  assert.equal(logic.phaseText(before), '第 1 场 00:00:50 后开启');
  assert.equal(logic.phaseText(ended), '活动已结束');
});

test('状态文案：赛季/阶段聚合/运行状态', () => {
  assert.equal(logic.kvkSeasonText(null), '—');
  assert.equal(logic.kvkSeasonText({ isKVK: () => false }), '—');
  assert.equal(
    logic.kvkSeasonText({ isKVK: () => true, formName: () => '永恒八国', seasonId: () => 4 }),
    '永恒八国 · 第 4 季',
  );
  assert.equal(
    logic.kvkSeasonText({ isKVK: () => true, formName: () => '永恒八国', seasonId: () => 0 }),
    '永恒八国',
  );
  assert.equal(logic.kvkSeasonText({ isKVK: () => true, formName: () => '' }), '—');

  const k = {
    arkTargets: () => [{ target_id: '1' }, { target_id: '2' }],
    buildingRow: (id) => ({
      build_type: 10,
      coordinate: id === '1' ? '1;1' : '2;2',
      param1: id === '1' ? 1 : 2,
    }),
    stage1: () => SERVER_TIME - 200,
    stageLast: () => STAGE_END,
    serverTime: () => SERVER_TIME,
    arkMatchRow: (p) => (p === 1 ? PEACE_MATCH : FIGHT_MATCH),
  };
  assert.equal(logic.formatPhase(k, NOW_MS), '第 1 场争夺中 · 剩 00:58:20');
  const peaceOnly = Object.assign({}, k, { arkMatchRow: () => PEACE_MATCH });
  assert.equal(logic.formatPhase(peaceOnly, NOW_MS), '第 1 场 00:15:10 后开启');
  assert.equal(logic.formatPhase(k, 0), '第 1 场争夺中 · 剩 00:58:20');
  assert.equal(
    logic.formatPhase(Object.assign({}, k, { stageLast: () => SERVER_TIME - 1 }), NOW_MS),
    '活动已结束',
  );
  assert.equal(logic.formatPhase({ arkTargets: () => [] }, NOW_MS), '—');
  assert.equal(logic.formatPhase(Object.assign({}, k, { arkMatchRow: () => null }), NOW_MS), '—');

  assert.equal(logic.formatRunStatus({ enabled: false }), '已停用');
  assert.equal(logic.formatRunStatus({ enabled: true, liveReady: false }), '待实机校准 · 不发包');
  assert.equal(logic.formatRunStatus({ enabled: true, liveReady: true, reason: 'x' }), '运行中');
  assert.equal(
    logic.formatRunStatus({
      enabled: true,
      liveReady: true,
      reason: 'wait-window',
      wakeAt: NOW_MS + 12500,
      now: NOW_MS,
    }),
    '等待争夺开启 · 下一拍 13s',
  );
});

test('目标选择：行内方舟、占用/预留跳过、按上次序号轮换回头', () => {
  const arks = logic.deriveArks(makeKvk());
  const row = { preset: 1, arks: [1, 2] };
  const occupied = new Map();
  const reserved = new Set();
  const windowOf = () => ({ phase: 'fight', canDispatch: true });

  assert.equal(logic.pickArk(row, arks, occupied, reserved, 0, windowOf).ark.no, 1);
  assert.equal(logic.pickArk(row, arks, occupied, reserved, 1, windowOf).ark.no, 2);
  // 超过最大序号回头取最小
  assert.equal(logic.pickArk(row, arks, occupied, reserved, 2, windowOf).ark.no, 1);
  // 未选该号 / 已占用 / 同拍预留 / 窗口不可派 全部跳过
  assert.equal(
    logic.pickArk({ preset: 1, arks: [3] }, arks, occupied, reserved, 0, windowOf),
    null,
  );
  occupied.set('10,20', {});
  assert.equal(logic.pickArk(row, arks, occupied, reserved, 0, windowOf).ark.no, 2);
  occupied.clear();
  reserved.add(2);
  assert.equal(logic.pickArk(row, arks, occupied, reserved, 1, windowOf).ark.no, 1);
  reserved.clear();
  assert.equal(
    logic.pickArk(row, arks, occupied, reserved, 0, () => ({ canDispatch: false })),
    null,
  );
  assert.equal(
    logic.pickArk(row, arks, occupied, reserved, 0, () => null),
    null,
  );

  const occ = logic.arkOccupancy([
    { id: '1', type: 41, isOccupying: true, target: { x: 10, y: 20 } },
    { id: '2', type: 41, isOccupying: false, target: { x: 30, y: 40 } },
    { id: '3', type: 3, isOccupying: true, target: { x: 50, y: 60 } },
    { id: '4', type: 41, isOccupying: true, target: { x: 10, y: 20 } },
  ]);
  assert.deepEqual(Array.from(occ.keys()), ['10,20']);
  assert.equal(occ.get('10,20').id, '1');
  assert.equal(logic.arkByNo(arks, '2').id, '5002');
  assert.equal(logic.arkByNo(arks, 9), null);
});

test('撤田候选：仅普通/机械田，排除遗迹田与待撤，去程优先', () => {
  const marches = [
    { id: 'a', type: 3, state: 2, target: {} },
    { id: 'b', type: 3, state: 2, target: { targetType: 38 } },
    { id: 'c', type: 26, state: 1, target: {} },
    { id: 'd', type: 41, state: 2, target: {} },
    { id: 'e', type: 3, state: 2, target: {} },
    { id: 'f', type: 3, state: 2, target: {} },
  ];
  assert.deepEqual(logic.pickRecallableFarm(marches, new Set(['e']), 2), ['c', 'a']);
  assert.deepEqual(logic.pickRecallableFarm(marches, new Set(), 9), ['c', 'a', 'e', 'f']);
  assert.deepEqual(logic.pickRecallableFarm(null, null, 1), []);
  assert.deepEqual(logic.pickRecallableFarm([{ id: '', type: 3, state: 2 }], null, 1), []);

  assert.equal(logic.marchIdOf({ marchInfo: { marchId: '9007199254740993' } }), '9007199254740993');
  assert.equal(logic.marchIdOf({ marchId: 123 }), '123');
  assert.equal(logic.marchIdOf({ marchInfo: { marchId: 0 } }), '');
  assert.equal(logic.marchIdOf(null), '');
  assert.equal(logic.marchIdOf([]), '');
  assert.equal(logic.marchIdOf({ marchInfo: {} }), '');

  assert.equal(
    logic.countTroops({ armyListNew: [{ armyNum: 3 }, { armyNum: 4 }], extraArmy: { armyNum: 2 } }),
    9,
  );
  assert.equal(logic.countTroops({ armyListNew: [] }), 0);
  assert.equal(logic.countTroops(null), 0);
  assert.equal(
    logic.isPresetHeroBusy([{ state: 1, raw: { heroInfoList: [{ id: 7 }] } }], [7, 8]),
    true,
  );
  assert.equal(
    logic.isPresetHeroBusy([{ state: 4, raw: { heroInfoList: [{ id: 7 }] } }], [7]),
    false,
  );
  assert.equal(logic.isPresetHeroBusy([], [7]), false);
});

test('引擎：liveReady 关 → 零定时器零发包；无方舟/未选目标 fail closed', async () => {
  const off = setup({
    liveReady: () => false,
    cfg: { enabled: true, rows: [{ preset: 1, arks: [1] }] },
  });
  off.engine.start();
  assert.equal(off.cycle.cycles.length, 0);
  assert.equal(off.march.homeHandlers.length, 0);
  assert.equal(off.march.calls.attack.length, 0);
  assert.equal(off.engine.getReason(), 'live-gate-off');

  const noArks = setup({ kvkOverrides: { arkTargets: () => [] } });
  await noArks.engine.tickOnce();
  assert.equal(noArks.engine.getReason(), 'ark-table-unreadable');
  assert.equal(noArks.march.calls.attack.length, 0);
  assert.deepEqual(noArks.engine.getArks(), []);

  const noSel = setup({ cfg: { enabled: true, rows: [{ preset: 1, arks: [] }] } });
  await noSel.engine.tickOnce();
  assert.equal(noSel.engine.getReason(), 'no-selected-ark');
  assert.equal(noSel.march.calls.list.length, 0);
  assert.equal(noSel.march.calls.attack.length, 0);
});

test('引擎闸门：停用/离图/赛季状态/时间/场次表/行军接口', async () => {
  const disabled = setup({ cfg: { enabled: false, rows: [{ preset: 1, arks: [1] }] } });
  await disabled.engine.tickOnce();
  assert.equal(disabled.engine.getReason(), 'disabled');
  assert.equal(disabled.march.calls.list.length, 0);

  const offMap = setup({ mapKind: () => 'world' });
  await offMap.engine.tickOnce();
  assert.equal(offMap.engine.getReason(), 'not-on-kvk-map');

  const own = setup({ kvkOverrides: { openStatus: () => 6 } });
  await own.engine.tickOnce();
  assert.equal(own.engine.getReason(), 'own-server-readonly');

  const endedSeason = setup({ kvkOverrides: { openStatus: () => 7 } });
  await endedSeason.engine.tickOnce();
  assert.equal(endedSeason.engine.getReason(), 'season-ended');

  const badTime = setup({ kvkOverrides: { serverTime: () => 0 } });
  await badTime.engine.tickOnce();
  assert.equal(badTime.engine.getReason(), 'time-unreadable');

  const badMatch = setup({ kvkOverrides: { match: null } });
  await badMatch.engine.tickOnce();
  assert.equal(badMatch.engine.getReason(), 'match-unreadable');
  assert.equal(badMatch.march.calls.attack.length, 0);

  const noAttack = setup({ marchOverrides: { noAttack: true } });
  await noAttack.engine.tickOnce();
  assert.equal(noAttack.engine.getReason(), 'march-unreadable');

  const badProbe = setup();
  badProbe.march.list = async () => ({ ok: false });
  await badProbe.engine.tickOnce();
  assert.equal(badProbe.engine.getReason(), 'march-unreadable');
  assert.equal(badProbe.march.calls.attack.length, 0);
});

test('引擎：争夺中派 902 marchType=41，驻守期间不重复派', async () => {
  const s = setup();
  await s.engine.tickOnce();
  assert.equal(s.march.calls.list.length, 1);
  assert.deepEqual(s.march.calls.list[0], { cache: true, probe: true });
  assert.equal(s.march.calls.attack.length, 1);
  const args = s.march.calls.attack[0];
  assert.equal(args.marchType, 41);
  assert.deepEqual(args.target, { x: 10, y: 20 });
  assert.equal(args.data.armyListNew[0].armyNum, 100);
  assert.equal(s.engine.getReason(), 'attack-ok');
  assert.equal(s.engine.getArks().length, 2);

  s.march.marches = [{ id: '777', type: 41, isOccupying: true, target: { x: 10, y: 20 } }];
  await s.engine.tickOnce();
  assert.equal(s.march.calls.attack.length, 1);
  assert.equal(s.engine.getReason(), 'occupied');
});

test('引擎：902 目标用 1461 服务器位（表锚点 y+14），非表坐标', async () => {
  const s = setup({
    netOverrides: {
      smallMap: {
        building: [
          { id: 5001, x: 10, y: 34 },
          { id: 5002, x: 30, y: 54 },
        ],
      },
    },
  });
  await s.engine.tickOnce();
  assert.equal(s.march.calls.attack.length, 1);
  assert.equal(s.march.calls.attack[0].marchType, 41);
  assert.deepEqual(s.march.calls.attack[0].target, { x: 10, y: 34 });
  assert.equal(s.engine.getReason(), 'attack-ok');
  assert.deepEqual(
    s.engine.getArks().map((a) => [a.id, a.y]),
    [
      ['5001', 34],
      ['5002', 54],
    ],
  );
  const sent1461 = s.net.calls.filter((c) => c.cmd === 1461);
  assert.equal(sent1461.length, 1);
});

test('引擎：1461 不可读 → ark-pos-unreadable 停手不派兵；方舟不在 1461 列表 → ark-not-on-map', async () => {
  const s = setup({ netOverrides: { smallMapFail: true } });
  await s.engine.tickOnce();
  assert.equal(s.engine.getReason(), 'ark-pos-unreadable');
  assert.equal(s.march.calls.attack.length, 0);
  assert.equal(s.march.calls.list.length, 0);

  const off = setup({ netOverrides: { smallMap: { building: [{ id: 7777, x: 1, y: 2 }] } } });
  await off.engine.tickOnce();
  assert.equal(off.engine.getReason(), 'ark-not-on-map');
  assert.equal(off.march.calls.attack.length, 0);
});

test('引擎：多行单兵各自独立派兵（行身份为行序，不按预设互相顶替）', async () => {
  const s = setup({
    cfg: {
      enabled: true,
      rows: [
        { preset: 0, arks: [1] },
        { preset: 0, arks: [2] },
      ],
    },
  });
  await s.engine.tickOnce();
  assert.equal(s.march.calls.attack.length, 2);
  assert.deepEqual(
    s.march.calls.attack.map((a) => a.target),
    [
      { x: 10, y: 20 },
      { x: 30, y: 40 },
    ],
  );
  assert.equal(s.engine.out[0].arkNo, 1);
  assert.equal(s.engine.out[1].arkNo, 2);

  // 驻守期间两行都不重复派
  s.march.marches = [
    { id: '777', type: 41, isOccupying: true, target: { x: 10, y: 20 } },
    { id: '888', type: 41, isOccupying: true, target: { x: 30, y: 40 } },
  ];
  await s.engine.tickOnce();
  assert.equal(s.march.calls.attack.length, 2);
  assert.equal(s.engine.getReason(), 'occupied');
});

test('引擎：902 无 marchId 时按投影绑定；连续两拍看不到即释放', async () => {
  const s = setup({ marchOverrides: { attack: { ok: true, code: 0, data: {} } } });
  await s.engine.tickOnce();
  assert.equal(s.engine.getReason(), 'attack-ok');

  s.march.marches = [{ id: '888', type: 41, isOccupying: true, target: { x: 10, y: 20 } }];
  await s.engine.tickOnce();
  assert.equal(s.engine.out[0].marchId, '888');
  assert.equal(s.march.calls.attack.length, 1);

  // 投影消失 → 行释放并按时间窗重派（应答仍无 marchId，回到未绑定态）
  s.march.marches = [];
  await s.engine.tickOnce();
  assert.equal(s.engine.out[0].marchId, '');
  assert.equal(s.march.calls.attack.length, 2);

  // 未绑定时投影连续两拍看不到才释放（防应答/投影时差误判）
  s.march.marches = [];
  await s.engine.tickOnce();
  assert.equal(s.engine.out[0].miss, 1);
  assert.equal(s.march.calls.attack.length, 2);
  await s.engine.tickOnce();
  assert.equal(s.engine.out[0].marchId, '');
  assert.equal(s.march.calls.attack.length, 3);
});

test('引擎：刷新后按投影认领方舟行军（不重复派兵）', async () => {
  const s = setup({
    marchOverrides: {
      marches: [{ id: '999', type: 41, isOccupying: true, target: { x: 10, y: 20 } }],
    },
  });
  await s.engine.tickOnce();
  assert.equal(s.march.calls.attack.length, 0);
  assert.equal(s.engine.out[0].marchId, '999');
  assert.equal(s.engine.getReason(), 'occupied');
});

test('引擎：perRound 每场结束 904 撤回并等投影确认，限频重试', async () => {
  let clock = NOW_MS;
  const matchRef = { current: FIGHT_MATCH };
  const s = setup({
    now: () => clock,
    kvkOverrides: { arkMatchRow: () => matchRef.current },
    cfg: { enabled: true, rotation: 'perRound', rows: [{ preset: 1, arks: [1] }] },
  });
  await s.engine.tickOnce();
  assert.equal(s.march.calls.attack.length, 1);
  assert.equal(s.engine.out[0].marchId, '777');

  matchRef.current = PEACE_MATCH;
  s.march.marches = [{ id: '777', type: 41, isOccupying: true, target: { x: 10, y: 20 } }];
  await s.engine.tickOnce();
  assert.deepEqual(s.march.calls.recall, ['777']);
  assert.equal(s.engine.getReason(), 'recalling');
  assert.equal(s.march.calls.attack.length, 1);

  // 同一时刻再来一拍：不重复刷 904，也不派兵
  await s.engine.tickOnce();
  assert.deepEqual(s.march.calls.recall, ['777']);
  assert.equal(s.march.calls.attack.length, 1);

  // 超限频窗口仍未见回城 → 重试一次
  clock += 31000;
  await s.engine.tickOnce();
  assert.deepEqual(s.march.calls.recall, ['777', '777']);
  assert.equal(s.march.calls.attack.length, 1);

  // 投影确认回城 → 行释放；休战期不可派
  s.march.marches = [];
  await s.engine.tickOnce();
  assert.equal(s.engine.out[0], undefined);
  assert.equal(s.march.calls.attack.length, 1);
  assert.equal(s.engine.getReason(), 'wait-window');
});

test('引擎：无空名额时按开关撤 1 条普通田', async () => {
  const farm = { id: 'f1', type: 3, state: 2, target: {} };
  const on = setup({
    marchOverrides: { freeSlots: 0, marches: [farm] },
    cfg: { enabled: true, rows: [{ preset: 1, arks: [1] }], recallFarm: true },
  });
  await on.engine.tickOnce();
  assert.deepEqual(on.march.calls.recall, ['f1']);
  assert.equal(on.march.calls.attack.length, 0);
  assert.equal(on.engine.getReason(), 'recall-farm');

  const off = setup({
    marchOverrides: { freeSlots: 0, marches: [farm] },
    cfg: { enabled: true, rows: [{ preset: 1, arks: [1] }], recallFarm: false },
  });
  await off.engine.tickOnce();
  assert.deepEqual(off.march.calls.recall, []);
  assert.equal(off.march.calls.attack.length, 0);
  assert.equal(off.engine.getReason(), 'no-free-slot');
});

test('UI：方舟队列 dynlist 描述符——单兵(0)不互斥/战斗占用置灰/越界回显/摘要与新行', () => {
  const fd = specOf().fields.find((f) => f.key === 'rows');
  assert.equal(fd.addNoun, '队伍');
  assert.equal(fd.max, 8);
  assert.deepEqual(
    fd.form.map((f) => [f.key, f.kind]),
    [
      ['preset', 'select'],
      ['arks', 'multichips'],
    ],
  );
  const arr = [
    { preset: 1, arks: [1] },
    { preset: 0, arks: [2] },
  ];
  const opts0 = fd.form[0].options({}, { arr, idx: 0, draft: arr[0] });
  assert.equal(opts0.length, 9);
  assert.equal(opts0[0].label, '单兵');
  assert.ok(!opts0[0].dis, '单兵(0) 不占互斥，任何行可选');
  assert.ok(!opts0[1].dis, '本行已占的战斗1 不置灰（可保持）');
  const opts1 = fd.form[0].options({}, { arr, idx: 1, draft: arr[1] });
  const byP = Object.fromEntries(opts1.map((o) => [o.value, o]));
  assert.equal(byP[1].dis, true, '战斗1 被首行占用 → 编辑其它行时置灰防呆');
  assert.match(byP[1].title, /已被其它队伍占用/);
  // 越界序号回显：草稿含 10 号（表未就绪/换形态）不静默丢设置
  const chips = fd.form[1].options({}, { arr, idx: 0, draft: { arks: [2, 10] } });
  assert.deepEqual(chips.map((o) => o.value).slice(-2), [2, 10]);
  assert.equal(chips.find((o) => o.value === 10).label, '10号');
  // 摘要口径：名=预设名（0=单兵），值=未指定/前3个/全部 N 座
  assert.equal(fd.summary({ preset: 0, arks: [] }, {}).name, '单兵');
  assert.equal(fd.summary({ preset: 1, arks: [] }, {}).val, '未指定');
  assert.equal(fd.summary({ preset: 1, arks: [2, 5] }, {}).val, '2号/5号');
  assert.deepEqual(fd.newRule(), { preset: 0, arks: [] });
});

test('descriptor：4 行状态 + 位置图/轮换/队列/撤田字段且 id/存储键稳定', () => {
  const spec = specOf();
  assert.ok(spec);
  assert.equal(spec.id, 'kvkArkFight');
  assert.equal(spec.label, '参与方舟争夺');
  assert.equal(spec.storageKey, 'pocketcc.feat.kvk_ark_fight');
  assert.deepEqual(spec.kinds, ['kvk']);
  assert.deepEqual(spec.places, ['base', 'world']);
  assert.deepEqual(spec.defaults, {
    enabled: false,
    rotation: 'onReturn',
    rows: [],
    recallFarm: false,
  });

  const byKey = {};
  spec.fields.forEach((f) => {
    byKey[f.key] = f;
  });
  assert.deepEqual(Object.keys(byKey), [
    '_kvkSeason',
    '_phase',
    '_runStatus',
    '_arkMap',
    'rotation',
    'rows',
    'recallFarm',
  ]);
  ['_kvkSeason', '_phase', '_runStatus'].forEach((k) => {
    assert.equal(byKey[k].type, 'text');
    assert.equal(byKey[k].status, true);
  });
  // 方舟位置小地图：只读取景字段（不在 defaults 里，不落盘），渲染归 type module
  assert.equal(byKey._arkMap.type, 'kvkarkmap');
  assert.equal(byKey._arkMap.status, undefined);
  assert.equal(byKey.rotation.type, 'select');
  assert.deepEqual(
    byKey.rotation.options.map((o) => o.value),
    ['onReturn', 'perRound'],
  );
  // 方舟队列已迁 dynlist 统一添加器（2026-12-30，旧 kvkark 行编辑器退役）
  assert.equal(byKey.rows.type, 'dynlist');
  assert.equal(byKey.recallFarm.type, 'checkbox');
  assert.equal(spec.available().ok, false);
  assert.equal(typeof spec.available().reason, 'string');
});
