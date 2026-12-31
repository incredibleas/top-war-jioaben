// KVK 赛季 · 堡垒电站 M2 单测：配置/只读状态/1453 过滤与排序/容量裁剪/856 占用/pending/引擎闸门/descriptor。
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
const { bus, EVT } = await import('../extension/src/core/bus.js');
const { numberType } = await import('../extension/src/core/ui/field-types/number.js');
await import('../extension/src/feats/kvk/kvk-alliance-tower/index.js');
const constants = await import('../extension/src/feats/kvk/kvk-alliance-tower/constants.js');
const logic = await import('../extension/src/feats/kvk/kvk-alliance-tower/logic.js');
const { AllianceTowerEngine } =
  await import('../extension/src/feats/kvk/kvk-alliance-tower/engine.js');

const SERVER_TIME = 1000000;
const DEFAULT_CFG = {
  enabled: true,
  mode: 'preset',
  maxTeams: 1,
  team: [1],
  prior: 0,
  more: true,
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
      wakeAt: 0,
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

function defaultBuildingRows() {
  return [
    { season_id: 2, id: 9001, build_type: 1, force_capacity: 2000 },
    { season_id: 2, id: 9002, build_type: 2, force_capacity: 3000 },
  ];
}

function towerRow(overrides) {
  return Object.assign(
    {
      id: 11,
      bid: 9001,
      st: 2,
      st2: 0,
      army_size: 100,
      b_end: SERVER_TIME + 3600,
      pt: { x: 320, y: 60 },
    },
    overrides || {},
  );
}

function defaultTowerRows() {
  return [towerRow()];
}

function makeNet(handlers) {
  const table = handlers || {};
  const net = {
    calls: [],
    sending: {},
    isSending(cmd) {
      return !!net.sending[cmd];
    },
    async sendGuarded(cmd, body, opts) {
      net.calls.push({ cmd, body, opts });
      if (Object.prototype.hasOwnProperty.call(table, cmd)) {
        const h = table[cmd];
        return typeof h === 'function' ? h({ cmd, body, opts }) : h;
      }
      if (cmd === 1453) return { ok: true, code: 0, data: { list: defaultTowerRows() } };
      return { ok: true, code: 0, data: {} };
    },
  };
  return net;
}

function makeKvk(overrides) {
  const rows = { kvk_building: defaultBuildingRows() };
  return Object.assign(
    {
      isKVK: () => true,
      formName: () => '永恒八国',
      seasonId: () => 2,
      openStatus: () => 1,
      serverTime: () => SERVER_TIME,
      tableRows: (key) => rows[key] || [],
    },
    overrides || {},
  );
}

function makeBattleFactory(opt) {
  const o = opt || {};
  const state = {
    constructs: 0,
    minimalCalls: 0,
    presets: [],
    adjustCalls: 0,
    builds: 0,
    plans: [],
    heroStatusCalls: 0,
  };
  class FakeBattle {
    constructor() {
      state.constructs++;
      this._preset = null;
      this._minimal = false;
    }
    plan() {
      return this;
    }
    minimal() {
      this._minimal = true;
      state.minimalCalls++;
      return this;
    }
    preset(p) {
      this._preset = p;
      state.presets.push(p);
      return this;
    }
    adjust() {
      state.adjustCalls++;
      return this;
    }
    build() {
      state.builds++;
      if (o.buildThrow) throw new Error('build boom');
      if (this._minimal) {
        if (o.minimalThrow) throw new Error('minimal boom');
        state.plan = (typeof o.minimalPlanAt === 'function'
          ? o.minimalPlanAt(state.minimalCalls - 1)
          : o.minimalPlan) || {
          armyListNew: [{ armyPos: 1, armyId: 101, armyNum: 1 }],
          heroList: [],
          trapList: [],
          formationV2: 0,
          extraArmy: {},
          presetHasHeroes: false,
          presetHeroIds: [],
        };
      } else if (o.buildThrowByPreset && o.buildThrowByPreset[this._preset]) {
        throw new Error('build boom preset ' + this._preset);
      } else if (
        o.planByPreset &&
        Object.prototype.hasOwnProperty.call(o.planByPreset, this._preset)
      ) {
        state.plan = o.planByPreset[this._preset];
      } else {
        state.plan = o.plan || {
          armyListNew: [{ armyPos: 1, armyId: 201, armyNum: 100 }],
          heroList: [{ id: 1 }],
          trapList: [],
          formationV2: 1,
          extraArmy: {},
          presetHasHeroes: true,
          presetHeroIds: [1],
        };
      }
      state.plans.push(state.plan);
      return state.plan;
    }
    heroStatus() {
      state.heroStatusCalls++;
      if (o.heroStatusThrow) throw new Error('heroStatus boom');
      const p = this._preset;
      if (o.heroStatusThrowByPreset && o.heroStatusThrowByPreset[p]) {
        throw new Error('heroStatus boom preset ' + p);
      }
      if (o.heroStatusByPreset && Object.prototype.hasOwnProperty.call(o.heroStatusByPreset, p)) {
        const v = o.heroStatusByPreset[p];
        return typeof v === 'function' ? v() : v;
      }
      if (typeof o.heroStatus === 'function') return o.heroStatus(p);
      if ('heroStatus' in o) return o.heroStatus;
      return null;
    }
  }
  if (o.noHeroStatus) delete FakeBattle.prototype.heroStatus;
  return { Battle: FakeBattle, state };
}

function makeMarch(opt) {
  const o = opt || {};
  const march = {
    marches: o.marches || [],
    calls: { attack: [], list: [], recall: 0, speedUp: 0 },
    homeHandlers: [],
    offHomeCalls: 0,
    freeSlots() {
      return o.freeSlots === undefined
        ? 3
        : typeof o.freeSlots === 'function'
          ? o.freeSlots()
          : o.freeSlots;
    },
    canMarch() {
      return o.canMarch === undefined ? true : o.canMarch;
    },
    async list(arg) {
      march.calls.list.push(arg);
      if (o.list) return typeof o.list === 'function' ? o.list(arg) : o.list;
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
      return { ok: true, code: 0, data: {} };
    },
    recall() {
      march.calls.recall++;
      return Promise.resolve({ ok: true, code: 0 });
    },
    speedUp() {
      march.calls.speedUp++;
      return Promise.resolve({ ok: true, code: 0 });
    },
  };
  if (o.noFreeSlots) delete march.freeSlots;
  if (o.noCanMarch) delete march.canMarch;
  if (o.noList) delete march.list;
  if (o.noAttack) delete march.attack;
  if (o.noHomeReturn) delete march.onHomeReturn;
  return march;
}

function setup(overrides) {
  const o = overrides || {};
  const kvk = o.kvk === undefined ? makeKvk() : o.kvk;
  const net = o.net === undefined ? makeNet() : o.net;
  const march = o.march === undefined ? makeMarch() : o.march;
  const battle = o.battle === undefined ? makeBattleFactory() : o.battle;
  const cycle = o.cycle === undefined ? makeCycleFactory() : o.cycle;
  let uiEmits = 0;
  const sleeps = [];
  const env = {
    getNet: o.getNet || (() => net),
    getKvk: o.getKvk || (() => kvk),
    getMarch: o.getMarch || (() => march),
    getBattle: o.getBattle || (() => battle.Battle),
    getPlayerPos: o.getPlayerPos || (() => null),
    marchTroopCount:
      o.marchTroopCount === null ? undefined : o.marchTroopCount || logic.countTroops,
    liveReady: o.liveReady === undefined ? () => true : o.liveReady,
    alive: o.alive || (() => true),
    now: o.now || (() => SERVER_TIME),
    mapKind: o.mapKind,
    sleep: (ms) => {
      sleeps.push(ms);
      if (typeof o.sleep === 'function') return o.sleep(ms);
      return Promise.resolve();
    },
    emitUI:
      o.emitUI ||
      (() => {
        uiEmits++;
      }),
    log: silentLog(),
    createCycle: o.createCycle || cycle.factory,
  };
  const engine = new AllianceTowerEngine(env);
  if (o.cfg !== null) {
    engine.configure(o.cfg || DEFAULT_CFG);
  }
  return { engine, env, kvk, net, march, battle, cycle, sleeps, uiEmits: () => uiEmits };
}

const specOf = () => reactor.list().find((s) => s.id === 'kvkAllianceTower');

test('配置：defaults 精确 6 键且新对象；normalizeCfg 丢弃历史 time/replenish/recallFarm 并夹取枚举/数值', () => {
  const a = logic.buildDefaults();
  assert.deepEqual(a, {
    enabled: false,
    mode: 'preset',
    maxTeams: 1,
    team: [],
    prior: 0,
    more: true,
  });
  const b = logic.buildDefaults();
  assert.notEqual(a, b);
  b.team.push(1);
  assert.deepEqual(a.team, []);
  assert.deepEqual(Object.keys(a), ['enabled', 'mode', 'maxTeams', 'team', 'prior', 'more']);

  const c = logic.normalizeCfg({
    enabled: 1,
    mode: 'bogus',
    maxTeams: 99,
    team: ['2', 2, 0, 9, true, 3.9, null, {}],
    prior: '1',
    more: false,
    time: 30,
    replenish: true,
    recallFarm: false,
  });
  assert.deepEqual(c, {
    enabled: true,
    mode: 'preset',
    maxTeams: 20,
    team: [2, 3],
    prior: 1,
    more: false,
  });
  assert.deepEqual(Object.keys(c), ['enabled', 'mode', 'maxTeams', 'team', 'prior', 'more']);
  assert.equal('recallFarm' in logic.normalizeCfg({ recallFarm: true }), false);

  assert.equal(logic.normalizeCfg({ maxTeams: 0 }).maxTeams, 1);
  assert.equal(logic.normalizeCfg({ maxTeams: 2.9 }).maxTeams, 2);
  assert.equal(logic.normalizeCfg({ maxTeams: 'abc' }).maxTeams, 1);
  assert.equal(logic.normalizeCfg({ prior: 2 }).prior, 0);
  assert.equal(logic.normalizeCfg({ more: undefined }).more, true);
  assert.equal(logic.normalizeCfg({ more: null }).more, true);
  assert.equal(logic.normalizeCfg(null).mode, 'preset');

  // 切换模式保留另一模式已填字段
  const swapped = logic.normalizeCfg({
    mode: 'single',
    maxTeams: 5,
    team: [1, 4],
    prior: 1,
    more: false,
  });
  assert.deepEqual(swapped, {
    enabled: false,
    mode: 'single',
    maxTeams: 5,
    team: [1, 4],
    prior: 1,
    more: false,
  });
});

test('只读展示：kvkSeasonText / formatTowerCount / formatRunningStatus', () => {
  assert.equal(logic.kvkSeasonText(null), '—');
  assert.equal(logic.kvkSeasonText({ isKVK: () => false }), '—');
  assert.equal(logic.kvkSeasonText({ isKVK: () => true, formName: () => '' }), '—');
  assert.equal(
    logic.kvkSeasonText({ isKVK: () => true, formName: () => '永恒八国', seasonId: () => 0 }),
    '永恒八国',
  );
  assert.equal(
    logic.kvkSeasonText({ isKVK: () => true, formName: () => '永恒八国', seasonId: () => 2 }),
    '永恒八国 · 第 2 季',
  );
  assert.equal(
    logic.kvkSeasonText({
      isKVK: () => {
        throw new Error('boom');
      },
    }),
    '—',
  );

  assert.equal(logic.formatTowerCount(null), '—');
  assert.equal(logic.formatTowerCount(undefined), '—');
  assert.equal(logic.formatTowerCount(-1), '—');
  assert.equal(logic.formatTowerCount('x'), '—');
  assert.equal(logic.formatTowerCount(0), '0 座');
  assert.equal(logic.formatTowerCount(3.9), '3 座');

  assert.equal(logic.formatRunningStatus({ enabled: false, liveReady: false }), '已停用');
  assert.equal(
    logic.formatRunningStatus({ enabled: true, liveReady: false }),
    '待实机校准 · 不发包',
  );
  assert.equal(
    logic.formatRunningStatus({ enabled: true, liveReady: true, wakeAt: 120000, now: 100000 }),
    '运行中 · 下一拍 20s',
  );
  assert.equal(
    logic.formatRunningStatus({ enabled: true, liveReady: true, wakeAt: 0, now: 100000 }),
    '运行中',
  );
});

test('parseTowerList：直接对象/JSON 串/{data} 包装可解析，畸形 fail-closed', () => {
  const rows = [towerRow()];
  assert.deepEqual(logic.parseTowerList({ list: rows }), rows);
  assert.notEqual(logic.parseTowerList({ list: rows }), rows);
  assert.deepEqual(logic.parseTowerList(JSON.stringify({ list: rows })), rows);
  assert.deepEqual(logic.parseTowerList({ data: { list: rows } }), rows);
  assert.deepEqual(logic.parseTowerList({ data: JSON.stringify({ list: rows }) }), rows);
  assert.deepEqual(logic.parseTowerList({ list: [] }), []);
  assert.equal(logic.parseTowerList(null), null);
  assert.equal(logic.parseTowerList('not json'), null);
  assert.equal(logic.parseTowerList([]), null);
  assert.equal(logic.parseTowerList({ list: 'x' }), null);
  assert.equal(logic.parseTowerList({ data: {} }), null);
});

test('buildingInfo：严格赛季/bid 唯一匹配，缺行/多行/非法容量回退 1200', () => {
  const rows = [
    { season_id: 2, id: 9001, build_type: 1, force_capacity: 2000 },
    { season_id: 2, id: 9002, build_type: 2, force_capacity: 3000 },
    { season_id: 0, id: 9001, build_type: 2, force_capacity: 4000 },
    { season_id: 2, bid: 9003, build_type: 2, force_capacity: 500 },
    { season_id: 2, id: 9004, force_capacity: 0 },
    { season_id: 2, id: 9005, force_capacity: -1 },
    { season_id: 2, id: 9006, force_capacity: 'abc' },
    { season_id: 2, id: 9007, force_capacity: 800 },
    { season_id: 2, id: 9007, force_capacity: 900 },
  ];
  assert.deepEqual(logic.buildingInfo(rows, 2, 9001), { capacity: 2000, buildType: 1 });
  assert.deepEqual(logic.buildingInfo(rows, 2, '9002'), { capacity: 3000, buildType: 2 });
  assert.deepEqual(logic.buildingInfo(rows, 0, 9001), { capacity: 4000, buildType: 2 });
  assert.deepEqual(logic.buildingInfo(rows, 2, 9003), { capacity: 500, buildType: 2 });
  assert.deepEqual(logic.buildingInfo(rows, 2, 9004), { capacity: 1200, buildType: null });
  assert.deepEqual(logic.buildingInfo(rows, 2, 9005), { capacity: 1200, buildType: null });
  assert.deepEqual(logic.buildingInfo(rows, 2, 9006), { capacity: 1200, buildType: null });
  assert.deepEqual(logic.buildingInfo(rows, 2, 9007), { capacity: 1200, buildType: null });
  assert.deepEqual(logic.buildingInfo(rows, 2, 9999), { capacity: 1200, buildType: null });
  assert.deepEqual(logic.buildingInfo(rows, '2', 9001), { capacity: 1200, buildType: null });
  assert.deepEqual(logic.buildingInfo(rows, 2, null), { capacity: 1200, buildType: null });
  assert.deepEqual(logic.buildingInfo(null, 2, 9001), { capacity: 1200, buildType: null });
});

test('towerCoord / normalizePos：pt 对象/JSON/文本与 x,y 回退，非法回 null', () => {
  assert.deepEqual(logic.towerCoord({ pt: { x: 320, y: 60 } }), { x: 320, y: 60 });
  assert.deepEqual(logic.towerCoord({ pt: '{"x":320,"y":60}' }), { x: 320, y: 60 });
  assert.deepEqual(logic.towerCoord({ pt: '320,60' }), { x: 320, y: 60 });
  assert.deepEqual(logic.towerCoord({ pt: 'bad', x: 12, y: 34 }), { x: 12, y: 34 });
  assert.deepEqual(logic.towerCoord({ x: 12, y: 34 }), { x: 12, y: 34 });
  assert.equal(logic.towerCoord({ pt: { x: 0, y: 5 } }), null);
  assert.equal(logic.towerCoord({ pt: { x: -1, y: 5 } }), null);
  assert.equal(logic.towerCoord({ pt: 'x,y' }), null);
  assert.equal(logic.towerCoord(null), null);

  assert.deepEqual(logic.normalizePos({ x: 320, y: 60 }), { x: 320, y: 60 });
  assert.deepEqual(logic.normalizePos('{"x":320,"y":60}'), { x: 320, y: 60 });
  assert.deepEqual(logic.normalizePos('320,60'), { x: 320, y: 60 });
  assert.equal(logic.normalizePos({ x: 0, y: 60 }), null);
  assert.equal(logic.normalizePos({ x: 320, y: null }), null);
  assert.equal(logic.normalizePos(null), null);
});

test('buildCandidates：st===2 / 余量 / b_end 安全边界 / 坐标 / 去重 / 赛季容量与 1200 兜底', () => {
  const r = SERVER_TIME;
  const rows = [
    towerRow({ id: 1, b_end: r + 601, army_size: 1999, pt: { x: 1, y: 1 }, st2: 0 }),
    towerRow({ id: 2, st: 3, pt: { x: 2, y: 2 } }),
    towerRow({ id: 3, st: 2, army_size: 2000, pt: { x: 3, y: 3 } }),
    towerRow({ id: 4, st: 2, b_end: r + 600, pt: { x: 4, y: 4 } }),
    towerRow({ id: 5, st: 2, b_end: r + 3600, pt: null, x: 0, y: 0 }),
    towerRow({ id: 6, st: 2, b_end: r + 3600, army_size: -1, pt: { x: 6, y: 6 } }),
    towerRow({ id: 7, st: 2, b_end: r + 3600, army_size: 0, bid: 9002, pt: { x: 7, y: 7 } }),
    towerRow({ id: 7, st: 2, b_end: r + 3600, army_size: 10, bid: 9002, pt: { x: 8, y: 8 } }),
    towerRow({ id: 8, st: 2, b_end: r + 3600, army_size: 100, bid: 12345, pt: { x: 9, y: 9 } }),
    { st: 2, b_end: r + 3600, army_size: 0, bid: 9001, pt: { x: 1, y: 2 } },
  ];
  const out = logic.buildCandidates(rows, {
    buildingRows: defaultBuildingRows(),
    seasonId: 2,
    serverTime: r,
  });
  assert.deepEqual(
    out.map((x) => x.id),
    [1, 7, 8],
  );
  assert.deepEqual(out[0], {
    id: 1,
    bid: 9001,
    st: 2,
    st2: 0,
    bEnd: r + 601,
    armySize: 1999,
    capacity: 2000,
    remaining: 1,
    buildType: 1,
    x: 1,
    y: 1,
  });
  assert.equal(out[1].capacity, 3000);
  assert.equal(out[1].remaining, 3000);
  assert.equal(out[1].buildType, 2);
  assert.equal(out[2].capacity, 1200);
  assert.equal(out[2].remaining, 1100);
  assert.equal(out[2].buildType, null);

  // 边界：b_end - ServerTime 必须严格 > margin；可覆盖 marginSec
  assert.equal(
    logic.buildCandidates([towerRow({ id: 9, b_end: r + 600 })], {
      buildingRows: defaultBuildingRows(),
      seasonId: 2,
      serverTime: r,
    }).length,
    0,
  );
  assert.equal(
    logic.buildCandidates([towerRow({ id: 9, b_end: r + 600 })], {
      buildingRows: defaultBuildingRows(),
      seasonId: 2,
      serverTime: r,
      marginSec: 0,
    }).length,
    1,
  );

  // seasonId=0 有效但需严格匹配；缺失 buildingRows 走 1200
  const seasonZeroRows = [{ season_id: 0, id: 9001, build_type: 2, force_capacity: 3000 }];
  const sz = logic.buildCandidates([towerRow({ army_size: 100 })], {
    buildingRows: seasonZeroRows,
    seasonId: 0,
    serverTime: r,
  });
  assert.equal(sz[0].capacity, 3000);
  assert.equal(sz[0].buildType, 2);
  const noTable = logic.buildCandidates([towerRow({ army_size: 100 })], {
    buildingRows: null,
    seasonId: 2,
    serverTime: r,
  });
  assert.equal(noTable[0].capacity, 1200);

  // serverTime 不可读/非数组 fail-closed
  assert.deepEqual(logic.buildCandidates(null, { serverTime: r }), []);
  assert.deepEqual(logic.buildCandidates(rows, { serverTime: 0 }), []);
  assert.deepEqual(logic.buildCandidates(rows, {}), []);
});

test('sortCandidates：剩余时间最多优先 / 距离最近优先 / 坐标缺失回退 / 不修改入参', () => {
  const list = [
    { id: 'b', bEnd: 500, x: 100, y: 100 },
    { id: 'a', bEnd: 500, x: 10, y: 10 },
    { id: 'c', bEnd: 900, x: 60, y: 60 },
    { id: 'd', x: 0, y: 0 },
  ];
  const snapshot = list.map((x) => x.id);
  assert.deepEqual(
    logic.sortCandidates(list, 0, { x: 60, y: 60 }).map((x) => x.id),
    ['c', 'a', 'b', 'd'],
  );
  assert.deepEqual(
    list.map((x) => x.id),
    snapshot,
  );

  assert.deepEqual(
    logic.sortCandidates(list, 1, { x: 60, y: 60 }).map((x) => x.id),
    ['c', 'b', 'a', 'd'],
  );
  assert.deepEqual(
    logic.sortCandidates(list, 1, { x: 100, y: 100 }).map((x) => x.id),
    ['b', 'c', 'a', 'd'],
  );
  // 玩家坐标缺失/非法时保守回退 bEnd 降序
  assert.deepEqual(
    logic.sortCandidates(list, 1, null).map((x) => x.id),
    ['c', 'a', 'b', 'd'],
  );
  assert.deepEqual(
    logic.sortCandidates(list, 1, { x: 0, y: 0 }).map((x) => x.id),
    ['c', 'a', 'b', 'd'],
  );
});

test('占用/去重纯函数：state 1 在途、state 2 已入驻、more/pending 口径', () => {
  const tower = (state, x, y, extra) =>
    Object.assign({ type: 40, state, target: { x, y } }, extra || {});
  const marches = [
    tower(1, 10, 20, { id: 'm1' }),
    tower(2, 30, 40, { id: 'm2' }),
    tower(3, 10, 20, { id: 'm3' }),
    tower(4, 50, 60, { id: 'm4' }),
    { type: 41, state: 1, target: { x: 10, y: 20 }, id: 'other-type' },
    tower(2, 70, 80, { id: 'm-isocc', isOccupying: false }),
  ];
  assert.equal(logic.isTowerMarch(marches[0]), true);
  assert.equal(logic.isTowerMarch(marches[4]), false);
  assert.equal(logic.isMarchOccupying(marches[0]), true);
  assert.equal(logic.isMarchOccupying(marches[1]), true);
  assert.equal(logic.isMarchOccupying(marches[2]), false);
  assert.equal(logic.isMarchOccupying(marches[3]), false);
  assert.equal(logic.isMarchOccupying(marches[5]), false);
  assert.equal(logic.isTowerInFlight(marches[0]), true);
  assert.equal(logic.isTowerInFlight(marches[1]), false);
  assert.equal(logic.countTowerOccupancy(marches), 2);
  assert.equal(logic.countTowerOccupancyAt(marches, 10, 20), 1);
  assert.equal(logic.countTowerOccupancyAt(marches, 30, 40), 1);
  assert.equal(logic.hasTowerInFlightAt(marches, 10, 20), true);
  assert.equal(logic.hasTowerInFlightAt(marches, 30, 40), false);
  assert.equal(logic.hasTowerOccupyingAt(marches, 30, 40), true);

  const candidates = [
    { id: 'a', x: 10, y: 20 },
    { id: 'b', x: 30, y: 40 },
    { id: 'c', x: 90, y: 90 },
  ];
  // more=true：允许同站多队，在途/已入驻站均放行
  assert.deepEqual(
    logic.filterCandidatesByMore(candidates, marches, true, []).map((x) => x.id),
    ['a', 'b', 'c'],
  );
  // more=false：a 在途/在途占用拦，b 已入驻拦，仅 c
  assert.deepEqual(
    logic.filterCandidatesByMore(candidates, marches, false, []).map((x) => x.id),
    ['c'],
  );
  // more=true 不按 pending 拦站；more=false 同站 pending 也拦
  const pending = [{ x: 90, y: 90, at: SERVER_TIME, baseObserved: 0, troops: 120 }];
  assert.deepEqual(
    logic.filterCandidatesByMore(candidates, marches, true, pending).map((x) => x.id),
    ['a', 'b', 'c'],
  );
  assert.deepEqual(
    logic.filterCandidatesByMore(candidates, marches, false, pending).map((x) => x.id),
    [],
  );
  assert.equal(logic.pendingAt(pending, 90, 90), true);
  assert.equal(logic.pendingAt(pending, 90, 91), false);
  assert.equal(logic.pendingAt([{ x: '90', y: '90' }], 90, 90), true);
  assert.equal(logic.countPendingAt(pending, 90, 90), 1);
  assert.equal(logic.pendingTroopsAt(pending, 90, 90), 120);
  assert.equal(logic.pendingTroopsAt(pending, 90, 91), 0);
});

test('reconcilePending：按 baseObserved 确认 / TTL 过期 / 多队不递减 / 畸形丢弃', () => {
  const p1 = { x: 10, y: 20, at: 1000, baseObserved: 0 };
  const p2 = { x: 10, y: 20, at: 2000, baseObserved: 1 };
  const marches = (n) => {
    const out = [];
    for (let i = 0; i < n; i++) out.push({ type: 40, state: 1, target: { x: 10, y: 20 } });
    return out;
  };
  assert.deepEqual(logic.reconcilePending([p1, p2], marches(1), 3000, 10000), [p2]);
  assert.deepEqual(logic.reconcilePending([p1, p2], marches(2), 3000, 10000), []);
  assert.deepEqual(logic.reconcilePending([p1, p2], marches(0), 3000, 10000), [p1, p2]);
  // TTL 过期丢弃（now - at > ttl；等于 ttl 仍保留）
  assert.deepEqual(logic.reconcilePending([p1, p2], marches(0), 1000 + 10000, 10000), [p1, p2]);
  assert.deepEqual(logic.reconcilePending([p1, p2], marches(0), 1000 + 10001, 10000), [p2]);
  assert.deepEqual(logic.reconcilePending([p1, p2], marches(0), 2000 + 10001, 10000), []);
  // 畸形项与入参不变
  const mixed = [null, {}, { x: 1, y: 2, at: 1 }, p1];
  const before = mixed.slice();
  const out = logic.reconcilePending(mixed, marches(0), 1500, 10000);
  assert.deepEqual(out, [p1]);
  assert.deepEqual(mixed, before);
  // 状态 2 已入驻同样计入 observed
  assert.deepEqual(
    logic.reconcilePending([p1], [{ type: 40, state: 2, target: { x: 10, y: 20 } }], 1500, 10000),
    [],
  );
  // 其它类型不计入
  assert.deepEqual(
    logic.reconcilePending([p1], [{ type: 41, state: 1, target: { x: 10, y: 20 } }], 1500, 10000),
    [p1],
  );
});

test('拒因：isHeroBusy 匹配 hero_mutually_exclusive_tip', () => {
  assert.equal(logic.isHeroBusy({ ok: true, reason: 'hero_mutually_exclusive_tip' }), false);
  assert.equal(logic.isHeroBusy({ ok: false, reason: 'hero_mutually_exclusive_tip' }), true);
  assert.equal(
    logic.isHeroBusy({ ok: false, data: { reason: 'hero_mutually_exclusive_tip' } }),
    true,
  );
  assert.equal(logic.isHeroBusy({ ok: false, reason: 'other' }), false);
  assert.equal(logic.isHeroBusy(null), false);
});

test('countTroops / clipPlan：主阵列 front-to-back、extraArmy 末尾、不修改入参、扣空 null', () => {
  assert.equal(logic.countTroops(null), 0);
  assert.equal(logic.countTroops({}), 0);
  assert.equal(
    logic.countTroops({
      armyListNew: [{ armyNum: 100 }, { armyNum: 200 }],
      extraArmy: { armyNum: 50 },
    }),
    350,
  );
  assert.equal(logic.countTroops({ armyListNew: [], extraArmy: { armyId: 5, armyNum: 30 } }), 30);

  const base = () => ({
    armyListNew: [
      { armyPos: 1, armyId: 11, armyNum: 100 },
      { armyPos: 2, armyId: 12, armyNum: 200 },
    ],
    heroList: [{ id: 1 }],
    trapList: [{ id: 2 }],
    formationV2: 3,
    extraArmy: { armyId: 13, armyNum: 50 },
    presetHasHeroes: true,
    presetHeroIds: [1],
    recalcDegraded: true,
  });

  const p250 = base();
  const c250 = logic.clipPlan(p250, 250);
  assert.deepEqual(c250.armyListNew, [
    { armyPos: 1, armyId: 11, armyNum: 100 },
    { armyPos: 2, armyId: 12, armyNum: 150 },
  ]);
  assert.deepEqual(c250.extraArmy, {});
  assert.deepEqual(c250.heroList, [{ id: 1 }]);
  assert.notEqual(c250.heroList, p250.heroList);
  assert.deepEqual(c250.trapList, [{ id: 2 }]);
  assert.deepEqual(c250.presetHeroIds, [1]);
  assert.notEqual(c250.presetHeroIds, p250.presetHeroIds);
  assert.equal(c250.formationV2, 3);
  assert.equal(c250.presetHasHeroes, true);
  assert.equal(c250.recalcDegraded, true);
  assert.equal(p250.armyListNew[1].armyNum, 200);
  assert.deepEqual(p250.extraArmy, { armyId: 13, armyNum: 50 });

  const c320 = logic.clipPlan(base(), 320);
  assert.equal(c320.armyListNew.length, 2);
  assert.equal(c320.extraArmy.armyId, 13);
  assert.equal(c320.extraArmy.armyNum, 20);
  assert.equal(logic.countTroops(c320), 320);

  const c1000 = logic.clipPlan(base(), 1000);
  assert.equal(logic.countTroops(c1000), 350);

  const c1 = logic.clipPlan(base(), 1);
  assert.deepEqual(c1.armyListNew, [{ armyPos: 1, armyId: 11, armyNum: 1 }]);
  assert.deepEqual(c1.extraArmy, {});

  const extraOnly = logic.clipPlan({ armyListNew: [], extraArmy: { armyId: 5, armyNum: 30 } }, 10);
  assert.deepEqual(extraOnly.armyListNew, []);
  assert.deepEqual(extraOnly.extraArmy, { armyId: 5, armyNum: 10 });
  assert.equal(logic.countTroops(extraOnly), 10);

  assert.equal(logic.clipPlan(base(), 0), null);
  assert.equal(logic.clipPlan(base(), -5), null);
  assert.equal(logic.clipPlan(base(), 'x'), null);
  assert.equal(logic.clipPlan(null, 10), null);
  assert.equal(logic.clipPlan([], 10), null);
  assert.equal(logic.clipPlan({ extraArmy: { armyId: 5, armyNum: 30 } }, 10), null);
  assert.equal(logic.clipPlan({ armyListNew: [{ armyNum: 0 }], extraArmy: {} }, 10), null);
});

test('chat 放置推送：仅识别 fu=-1 的 kvk_alliance_info_001 系统消息（电力站/联盟堡垒）', () => {
  const place = '\x1ekvk_alliance_info_001\x1eAlice\x1f392\x1f214\x1fkvk_building001';
  assert.equal(logic.chatSystemTemplateKey({ fu: '-1', m: place }), 'kvk_alliance_info_001');
  assert.equal(logic.isTowerPlaceChatPush({ fu: '-1', m: place }), true);
  assert.equal(logic.isTowerPlaceChatPush({ fu: -1, content: place }), true);
  assert.equal(
    logic.isTowerPlaceChatPush({
      fu: '-1',
      m: 'kvk_alliance_info_001|Alice;392;214;kvk_building001',
    }),
    true,
  );
  assert.equal(logic.isTowerPlaceChatPush({ fu: '-1', m: 'kvk_alliance_info_001' }), true);
  assert.equal(
    logic.isTowerPlaceChatPush({
      fu: '-1',
      m: '\x1ekvk_alliance_info_002\x1e392\x1f214\x1fkvk_building001',
    }),
    false,
  );
  assert.equal(logic.isTowerPlaceChatPush({ fu: '10086', m: place }), false);
  assert.equal(logic.isTowerPlaceChatPush({ fu: '-1', m: 'hello' }), false);
  assert.equal(logic.isTowerPlaceChatPush({ fu: '-1' }), false);
  assert.equal(logic.isTowerPlaceChatPush({ fu: '-1', m: '' }), false);
  assert.equal(logic.isTowerPlaceChatPush(null), false);
  assert.equal(logic.isTowerPlaceChatPush('kvk_alliance_info_001'), false);
});

test('发包含闸 fail-closed：注入 liveReady=false 零 cycle/零回城/零定时器/零 1453/856/902', async () => {
  const { engine, net, march, battle, cycle, uiEmits } = setup({
    liveReady: () => false,
    cfg: { ...DEFAULT_CFG, mode: 'single' },
  });
  engine.start();
  assert.equal(cycle.cycles.length, 0);
  assert.equal(cycle.options.length, 0);
  assert.equal(march.homeHandlers.length, 0);
  assert.equal(engine.getReason(), 'live-gate-off');
  assert.equal(engine.getTowerCount(), null);
  assert.ok(uiEmits() >= 1);

  assert.equal(engine.handleHomeReturn(), false);
  assert.equal(engine.handleTowerPush(), false);
  assert.equal(engine.handleAllianceRecordPush(), false);
  assert.equal(
    engine.handleChatPush({ fu: '-1', m: '\x1ekvk_alliance_info_001\x1eAlice\x1f392\x1f214\x1fB' }),
    false,
  );
  assert.equal(engine.handleSessionHealthy(), false);
  assert.equal(engine.tickOnce && (await engine.tickOnce()), constants.TOWER_TICK_MS);
  assert.equal(engine.getReason(), 'live-gate-off');
  assert.equal(net.calls.length, 0);
  assert.equal(march.calls.list.length, 0);
  assert.equal(march.calls.attack.length, 0);
  assert.equal(march.calls.recall, 0);
  assert.equal(march.calls.speedUp, 0);
  assert.equal(battle.state.builds, 0);

  // 默认 env 缺失 liveReady 同样 fail-closed
  const s2 = setup({ cfg: { ...DEFAULT_CFG, mode: 'single' } });
  s2.engine.env.liveReady = undefined;
  s2.engine.start();
  assert.equal(s2.cycle.cycles.length, 0);
  assert.equal(s2.engine.getReason(), 'live-gate-off');
});

test('生命周期：start/stop/configure 与回城/13201/10452/chat 放置/session 事件触发重扫', async () => {
  const { engine, march, cycle } = setup({ cfg: { ...DEFAULT_CFG, mode: 'single' } });
  assert.equal(engine.wakeAt(), 0);
  engine.start();
  assert.equal(engine.running, true);
  assert.equal(cycle.cycles.length, 1);
  assert.equal(cycle.cycles[0].kickCount, 1);
  assert.equal(march.homeHandlers.length, 1);
  assert.equal(engine.getTowerCount(), null);
  assert.equal(engine.getReason(), '');
  assert.equal(cycle.options[0].fallback, constants.TOWER_TICK_MS);
  assert.equal(cycle.options[0].label, 'kvk-alliance-tower');

  engine.configure({ ...DEFAULT_CFG, mode: 'single', maxTeams: 5 });
  assert.equal(cycle.cycles[0].kickCount, 2);
  assert.equal(engine.cfg.maxTeams, 5);

  assert.equal(engine.handleHomeReturn(), true);
  assert.equal(engine.handleTowerPush(), true);
  assert.equal(engine.handleAllianceRecordPush(), true);
  assert.equal(engine.handleChatPush({ fu: '123', m: 'hello' }), false);
  assert.equal(
    engine.handleChatPush({
      fu: '-1',
      m: '\x1ekvk_alliance_info_001\x1eAlice\x1f392\x1f214\x1fkvk_building001',
    }),
    true,
  );
  assert.equal(engine.handleSessionHealthy(), true);
  assert.equal(cycle.cycles[0].kickCount, 7);

  // 回城回调接入
  march.homeHandlers[0]();
  assert.equal(cycle.cycles[0].kickCount, 8);

  // 暂停后事件不再触发，且旧回城退订
  engine.pending.push({ x: 1, y: 2, at: 1, baseObserved: 0 });
  engine.stop();
  assert.equal(engine.running, false);
  assert.equal(march.offHomeCalls, 1);
  assert.equal(cycle.cycles[0].disposeCount, 1);
  assert.deepEqual(engine.pending, []);
  assert.equal(engine.handleTowerPush(), false);
  assert.equal(
    engine.handleChatPush({ fu: '-1', m: '\x1ekvk_alliance_info_001\x1eAlice\x1f392\x1f214\x1fB' }),
    false,
  );
  assert.equal(engine.handleSessionHealthy(), false);
  engine.configure({ ...DEFAULT_CFG, mode: 'single' });
  assert.equal(cycle.cycles.length, 1);

  // 重新开始：重建 cycle、重新订阅、重置投影
  engine.start();
  assert.equal(cycle.cycles.length, 2);
  assert.equal(march.homeHandlers.length, 2);
  assert.equal(engine.getTowerCount(), null);
  engine.stop();
  assert.equal(march.offHomeCalls, 2);
});

test('引擎基础闸门：disabled/alive/api/kvk/openStatus/no-preset 零 1453/902 且原因准确', async () => {
  const cases = [
    { name: 'disabled', o: { cfg: { enabled: false, mode: 'single' } }, reason: 'disabled' },
    { name: 'not-alive', o: { alive: () => false, cfg: DEFAULT_CFG }, reason: 'not-alive' },
    {
      name: 'kvk missing',
      o: { getKvk: () => null, cfg: DEFAULT_CFG },
      reason: 'kvk-api-missing',
    },
    {
      name: 'net missing',
      o: { getNet: () => null, cfg: DEFAULT_CFG },
      reason: 'net-unavailable',
    },
    {
      name: 'march missing',
      o: { getMarch: () => ({ list: async () => ({ ok: true, list: [] }) }), cfg: DEFAULT_CFG },
      reason: 'march-unavailable',
    },
    {
      name: 'kvk off',
      o: { kvk: makeKvk({ isKVK: () => false }), cfg: DEFAULT_CFG },
      reason: 'kvk-off',
    },
    {
      // 赛季开着但人切回了本服图（永恒八国整季可来回切）：地图门整拍停手
      name: 'off kvk map',
      o: { mapKind: () => 'homeland', cfg: DEFAULT_CFG },
      reason: 'not-on-kvk-map',
    },
    {
      name: 'open missing',
      o: { kvk: makeKvk({ openStatus: undefined }), cfg: DEFAULT_CFG },
      reason: 'open-status-unreadable',
    },
    {
      name: 'open -1',
      o: { kvk: makeKvk({ openStatus: () => -1 }), cfg: DEFAULT_CFG },
      reason: 'open-status-unreadable',
    },
    {
      name: 'ended',
      o: { kvk: makeKvk({ openStatus: () => 7 }), cfg: DEFAULT_CFG },
      reason: 'season-ended',
    },
    {
      name: 'readonly',
      o: { kvk: makeKvk({ openStatus: () => 6 }), cfg: DEFAULT_CFG },
      reason: 'own-server-readonly',
    },
    {
      name: 'no preset',
      o: { cfg: { ...DEFAULT_CFG, mode: 'preset', team: [] } },
      reason: 'no-preset-configured',
    },
  ];
  for (const c of cases) {
    const { engine, net, march, battle } = setup(c.o);
    const delay = await engine.tickOnce();
    assert.equal(engine.getReason(), c.reason, c.name);
    assert.equal(delay, constants.TOWER_TICK_MS, c.name);
    assert.equal(net.calls.length, 0, c.name);
    assert.equal(march.calls.list.length, 0, c.name);
    assert.equal(march.calls.attack.length, 0, c.name);
    assert.equal(march.calls.recall, 0, c.name);
    assert.equal(march.calls.speedUp, 0, c.name);
    assert.equal(battle.state.builds, 0, c.name);
  }
});

test('1453 失败/不可读/在途：保留旧快照、退避 30s、零 902', async () => {
  const { engine, net, march } = setup({ cfg: { ...DEFAULT_CFG, mode: 'single' } });
  const d1 = await engine.tickOnce();
  assert.equal(engine.getReason(), 'attack-ok');
  assert.equal(engine.getTowerCount(), 1);
  assert.equal(march.calls.attack.length, 1);

  const fail = async () => ({ ok: false, code: 500, reason: 'boom' });
  net.sendGuarded = fail;
  const d2 = await engine.tickOnce();
  assert.equal(engine.getReason(), 'tower-list-rejected');
  assert.equal(d2, constants.TOWER_RETRY_MS);
  assert.equal(engine.getTowerCount(), 1);
  assert.equal(march.calls.attack.length, 1);

  net.sendGuarded = async () => ({ ok: false, code: -1 });
  const d3 = await engine.tickOnce();
  assert.equal(engine.getReason(), 'tower-list-not-sent');
  assert.equal(d3, constants.TOWER_RETRY_MS);
  assert.equal(engine.getTowerCount(), 1);

  net.sendGuarded = async () => {
    throw new Error('net boom');
  };
  const d4 = await engine.tickOnce();
  assert.equal(engine.getReason(), 'tower-list-not-sent');
  assert.equal(d4, constants.TOWER_RETRY_MS);
  assert.equal(engine.getTowerCount(), 1);

  net.sendGuarded = async () => ({ ok: true, code: 0, data: { list: 'bad' } });
  const d5 = await engine.tickOnce();
  assert.equal(engine.getReason(), 'tower-list-unreadable');
  assert.equal(d5, constants.TOWER_RETRY_MS);
  assert.equal(engine.getTowerCount(), 1);
  assert.equal(march.calls.attack.length, 1);

  // 1453 在途跳过，不发第二次
  net.sending[1453] = true;
  let calls = 0;
  net.sendGuarded = async () => {
    calls++;
    return { ok: true, code: 0, data: { list: defaultTowerRows() } };
  };
  const d6 = await engine.tickOnce();
  assert.equal(engine.getReason(), 'tower-list-sending');
  assert.equal(d6, constants.TOWER_TICK_MS);
  assert.equal(calls, 0);
  net.sending[1453] = false;
});

test('856/ServerTime 异常 fail-closed：保留旧快照、退避 30s、零 902', async () => {
  const { engine, net, march } = setup({ cfg: { ...DEFAULT_CFG, mode: 'single' } });
  await engine.tickOnce();
  assert.equal(engine.getTowerCount(), 1);
  const attacks = march.calls.attack.length;
  assert.equal(attacks, 1);

  march.calls.attack.length = 0;
  // 让后续 tick 无 maxTeams 阻挡
  engine.cfg.maxTeams = 20;
  engine.pending = [];

  march.marches = [];
  const origList = march.list;
  march.list = async () => ({ ok: false, list: [] });
  let d = await engine.tickOnce();
  assert.equal(engine.getReason(), 'march-unreadable');
  assert.equal(d, constants.TOWER_RETRY_MS);
  assert.equal(engine.getTowerCount(), 1);
  assert.equal(march.calls.attack.length, 0);

  march.list = async () => ({ ok: true });
  d = await engine.tickOnce();
  assert.equal(engine.getReason(), 'march-unreadable');
  assert.equal(d, constants.TOWER_RETRY_MS);

  march.list = async () => {
    throw new Error('856 boom');
  };
  d = await engine.tickOnce();
  assert.equal(engine.getReason(), 'march-unreadable');
  assert.equal(d, constants.TOWER_RETRY_MS);
  march.list = origList;

  // ServerTime 不可读时 856 已读成功但候选不更新、无 902
  const s2 = setup({ cfg: { ...DEFAULT_CFG, mode: 'single' } });
  await s2.engine.tickOnce();
  s2.march.calls.attack.length = 0;
  s2.kvk.serverTime = () => 0;
  net.calls.length = 0;
  const d2 = await s2.engine.tickOnce();
  assert.equal(s2.engine.getReason(), 'server-time-unreadable');
  assert.equal(d2, constants.TOWER_RETRY_MS);
  assert.equal(s2.march.calls.attack.length, 0);
  assert.equal(s2.engine.getTowerCount(), 1);
});

test('候选/队列/计划闸门：no-candidate/freeSlots/battle/march-sending/plan-empty/clip-empty 零 902', async () => {
  // 无候选（st 不符）
  const s0 = setup({
    net: makeNet({ 1453: { ok: true, code: 0, data: { list: [towerRow({ st: 3 })] } } }),
    cfg: { ...DEFAULT_CFG, mode: 'single' },
  });
  let d = await s0.engine.tickOnce();
  assert.equal(s0.engine.getReason(), 'no-candidate');
  assert.equal(d, constants.TOWER_TICK_MS);
  assert.equal(s0.engine.getTowerCount(), 0);
  assert.equal(s0.march.calls.attack.length, 0);

  // 无可入驻余量同样 towerCount=0
  const s0b = setup({
    net: makeNet({
      1453: { ok: true, code: 0, data: { list: [towerRow({ army_size: 2000 })] } },
    }),
    cfg: { ...DEFAULT_CFG, mode: 'single' },
  });
  await s0b.engine.tickOnce();
  assert.equal(s0b.engine.getReason(), 'no-candidate');
  assert.equal(s0b.engine.getTowerCount(), 0);

  // 队列满
  const s1 = setup({
    march: makeMarch({ freeSlots: 0 }),
    cfg: { ...DEFAULT_CFG, mode: 'single' },
  });
  d = await s1.engine.tickOnce();
  assert.equal(s1.engine.getReason(), 'no-free-slot');
  assert.equal(d, constants.TOWER_TICK_MS);
  assert.equal(s1.march.calls.attack.length, 0);
  assert.equal(s1.march.calls.recall, 0);
  assert.equal(s1.march.calls.speedUp, 0);

  // Battle 缺失
  const s2 = setup({ getBattle: () => null, cfg: { ...DEFAULT_CFG, mode: 'single' } });
  d = await s2.engine.tickOnce();
  assert.equal(s2.engine.getReason(), 'battle-unavailable');
  assert.equal(d, constants.TOWER_TICK_MS);
  assert.equal(s2.march.calls.attack.length, 0);

  // 902 在途
  const s3 = setup({ cfg: { ...DEFAULT_CFG, mode: 'single' } });
  s3.net.sending[902] = true;
  d = await s3.engine.tickOnce();
  assert.equal(s3.engine.getReason(), 'march-sending');
  assert.equal(d, constants.TOWER_TICK_MS);
  assert.equal(s3.march.calls.attack.length, 0);

  // minimal 空计划
  const s4 = setup({
    battle: makeBattleFactory({ minimalPlan: { armyListNew: [], heroList: [], extraArmy: {} } }),
    cfg: { ...DEFAULT_CFG, mode: 'single' },
  });
  d = await s4.engine.tickOnce();
  assert.equal(s4.engine.getReason(), 'plan-empty');
  assert.equal(d, constants.TOWER_TICK_MS);
  assert.equal(s4.march.calls.attack.length, 0);

  // minimal 抛错
  const s5 = setup({
    battle: makeBattleFactory({ minimalThrow: true }),
    cfg: { ...DEFAULT_CFG, mode: 'single' },
  });
  await s5.engine.tickOnce();
  assert.equal(s5.engine.getReason(), 'plan-failed');
  assert.equal(s5.march.calls.attack.length, 0);

  // 剩余容量 0.5 -> 固定单兵 1 支也放不下，clip-empty
  const s6 = setup({
    net: makeNet({
      1453: { ok: true, code: 0, data: { list: [towerRow({ army_size: 1999.5 })] } },
    }),
    cfg: { ...DEFAULT_CFG, mode: 'single' },
  });
  await s6.engine.tickOnce();
  assert.equal(s6.engine.getReason(), 'clip-empty');
  assert.equal(s6.engine.getTowerCount(), 1);
  assert.equal(s6.march.calls.attack.length, 0);

  // 指定队列模式 plan 全空
  const s7 = setup({
    battle: makeBattleFactory({ plan: { armyListNew: [], heroList: [], extraArmy: {} } }),
    cfg: { ...DEFAULT_CFG, mode: 'preset', team: [1, 2] },
  });
  await s7.engine.tickOnce();
  assert.equal(s7.engine.getReason(), 'plan-empty');
  assert.deepEqual(s7.battle.state.presets, [1, 2]);
  assert.equal(s7.march.calls.attack.length, 0);

  // 指定队列模式余量 0.5
  const s8 = setup({
    net: makeNet({
      1453: { ok: true, code: 0, data: { list: [towerRow({ army_size: 1999.5 })] } },
    }),
    cfg: { ...DEFAULT_CFG, mode: 'preset', team: [1] },
  });
  await s8.engine.tickOnce();
  assert.equal(s8.engine.getReason(), 'clip-empty');
  assert.equal(s8.march.calls.attack.length, 0);
});

test('单兵模式成功：minimal 固定 1 支、marchType 40、followup 2s、pending 占位与 maxTeams', async () => {
  const { engine, net, march, battle, uiEmits } = setup({
    cfg: { ...DEFAULT_CFG, mode: 'single', maxTeams: 1 },
  });
  const d = await engine.tickOnce();
  assert.equal(d, constants.TOWER_FOLLOWUP_MS);
  assert.equal(engine.getReason(), 'attack-ok');
  assert.equal(battle.state.minimalCalls, 1);
  assert.deepEqual(battle.state.presets, []);
  assert.equal(battle.state.adjustCalls, 0);
  assert.equal(battle.state.heroStatusCalls, 0);
  assert.equal(engine.getTowerCount(), 1);
  assert.equal(net.calls.length, 1);
  assert.equal(net.calls[0].cmd, 1453);
  assert.deepEqual(net.calls[0].body, {});
  assert.deepEqual(march.calls.list, [{ probe: true }]);
  assert.equal(march.calls.attack.length, 1);
  const atk = march.calls.attack[0];
  assert.equal(atk.marchType, 40);
  assert.deepEqual(atk.target, { x: 320, y: 60 });
  assert.deepEqual(atk.data.armyListNew, [{ armyPos: 1, armyId: 101, armyNum: 1 }]);
  assert.deepEqual(atk.data.extraArmy, {});
  assert.equal(atk.data.heroList.length, 0);
  assert.equal(march.calls.recall, 0);
  assert.equal(march.calls.speedUp, 0);
  assert.deepEqual(engine.pending, [
    {
      x: 320,
      y: 60,
      at: SERVER_TIME,
      baseObserved: 0,
      preset: 0,
      heroIds: [],
      troops: 1,
    },
  ]);
  assert.ok(uiEmits() >= 1);

  // 第二拍：pending 未被 856 确认，occupancy=1 >= maxTeams=1，不再派
  const d2 = await engine.tickOnce();
  assert.equal(d2, constants.TOWER_TICK_MS);
  assert.equal(engine.getReason(), 'max-teams-reached');
  assert.equal(march.calls.attack.length, 1);
  assert.equal(engine.pending.length, 1);

  // TTL 过期释放 pending 后重新可派
  let now = SERVER_TIME + constants.TOWER_PENDING_TTL_MS + 1;
  engine.env.now = () => now;
  const d3 = await engine.tickOnce();
  assert.equal(d3, constants.TOWER_FOLLOWUP_MS);
  assert.equal(engine.getReason(), 'attack-ok');
  assert.equal(march.calls.attack.length, 2);
  assert.equal(engine.pending.length, 1);
  now += 1000;
  await engine.tickOnce();
  assert.equal(engine.getReason(), 'max-teams-reached');
});

test('单兵 maxTeams=2：同拍批量派 2 队到最近同站（串行间隔 2s）、pending 递增占位、达上限不派', async () => {
  const rows = [
    towerRow({ id: 11, pt: { x: 320, y: 60 } }),
    towerRow({ id: 12, b_end: SERVER_TIME + 2000, pt: { x: 330, y: 60 } }),
  ];
  const { engine, march, sleeps } = setup({
    net: makeNet({ 1453: { ok: true, code: 0, data: { list: rows } } }),
    cfg: { ...DEFAULT_CFG, mode: 'single', maxTeams: 2 },
  });
  let d = await engine.tickOnce();
  assert.equal(d, constants.TOWER_FOLLOWUP_MS);
  assert.equal(engine.getReason(), 'attack-ok');
  assert.equal(march.calls.attack.length, 2);
  assert.deepEqual(march.calls.attack[0].target, { x: 320, y: 60 });
  assert.deepEqual(march.calls.attack[1].target, { x: 320, y: 60 });
  assert.deepEqual(sleeps, [constants.TOWER_FOLLOWUP_MS]);
  assert.equal(engine.pending.length, 2);
  assert.deepEqual(
    engine.pending.map((p) => ({ x: p.x, y: p.y, baseObserved: p.baseObserved })),
    [
      { x: 320, y: 60, baseObserved: 0 },
      { x: 320, y: 60, baseObserved: 1 },
    ],
  );
  assert.equal(engine.getTowerCount(), 2);

  d = await engine.tickOnce();
  assert.equal(d, constants.TOWER_TICK_MS);
  assert.equal(engine.getReason(), 'max-teams-reached');
  assert.equal(march.calls.attack.length, 2);

  // 856 已观察到其中一队（state=1 在途），按递增基数只结算首条 pending，occupied=2 仍达上限
  march.marches = [{ type: 40, state: 1, target: { x: 320, y: 60 }, isOccupying: true }];
  await engine.tickOnce();
  assert.equal(engine.getReason(), 'max-teams-reached');
  assert.deepEqual(
    engine.pending.map((p) => [p.x, p.y, p.baseObserved]),
    [[320, 60, 1]],
  );
  assert.equal(march.calls.attack.length, 2);
  assert.deepEqual(sleeps, [constants.TOWER_FOLLOWUP_MS]);
});

test('单兵同拍多队：每队 902 前按当前可派部队重新构建 minimal，不复用已派出部队', async () => {
  const mkMinimal = (armyId) => ({
    armyListNew: [{ pos: 1, armyId, armyNum: 1 }],
    heroList: [],
    trapList: [],
    formationV2: 0,
    extraArmy: {},
    presetHasHeroes: false,
    presetHeroIds: [],
  });
  const rows = [
    towerRow({ id: 11, pt: { x: 320, y: 60 } }),
    towerRow({ id: 12, b_end: SERVER_TIME + 2000, pt: { x: 330, y: 60 } }),
  ];
  const battle = makeBattleFactory({
    minimalPlanAt: (i) => mkMinimal(i === 0 ? 10002 : 20002),
  });
  const { engine, march, sleeps } = setup({
    net: makeNet({ 1453: { ok: true, code: 0, data: { list: rows } } }),
    battle,
    cfg: { ...DEFAULT_CFG, mode: 'single', maxTeams: 2 },
  });
  const d = await engine.tickOnce();
  assert.equal(d, constants.TOWER_FOLLOWUP_MS);
  assert.equal(engine.getReason(), 'attack-ok');
  assert.equal(battle.state.minimalCalls, 2);
  assert.equal(march.calls.attack.length, 2);
  assert.deepEqual(march.calls.attack[0].target, { x: 320, y: 60 });
  assert.deepEqual(march.calls.attack[1].target, { x: 320, y: 60 });
  assert.deepEqual(march.calls.attack[0].data.armyListNew, [{ pos: 1, armyId: 10002, armyNum: 1 }]);
  assert.deepEqual(march.calls.attack[1].data.armyListNew, [{ pos: 1, armyId: 20002, armyNum: 1 }]);
  assert.deepEqual(sleeps, [constants.TOWER_FOLLOWUP_MS]);
  assert.equal(engine.pending.length, 2);
});

test('单兵 prior=1 more=true maxTeams=4：每队派遣前重算最近可派站，容量足够 4 队同派最近站，余量不足改派次近站', async () => {
  const mkMinimal = (armyId) => ({
    armyListNew: [{ pos: 1, armyId, armyNum: 1 }],
    heroList: [],
    trapList: [],
    formationV2: 0,
    extraArmy: {},
    presetHasHeroes: false,
    presetHeroIds: [],
  });
  const rows = [
    towerRow({ id: 21, b_end: SERVER_TIME + 5000, army_size: 0, pt: { x: 10, y: 10 } }),
    towerRow({ id: 22, b_end: SERVER_TIME + 9000, army_size: 0, pt: { x: 100, y: 100 } }),
  ];
  const cfg = {
    ...DEFAULT_CFG,
    mode: 'single',
    maxTeams: 4,
    prior: 1,
    more: true,
  };
  // 最近站容量足够：4 队全部逐队重选到同一最近站
  let s = setup({
    net: makeNet({ 1453: { ok: true, code: 0, data: { list: rows } } }),
    march: makeMarch({ freeSlots: 4 }),
    battle: makeBattleFactory({ minimalPlanAt: (i) => mkMinimal(10000 + i) }),
    getPlayerPos: () => ({ x: 1, y: 1 }),
    cfg,
  });
  let d = await s.engine.tickOnce();
  assert.equal(d, constants.TOWER_FOLLOWUP_MS);
  assert.equal(s.engine.getReason(), 'attack-ok');
  assert.equal(s.battle.state.minimalCalls, 4);
  assert.equal(s.march.calls.attack.length, 4);
  assert.deepEqual(
    s.march.calls.attack.map((a) => a.target),
    [
      { x: 10, y: 10 },
      { x: 10, y: 10 },
      { x: 10, y: 10 },
      { x: 10, y: 10 },
    ],
  );
  assert.deepEqual(
    s.march.calls.attack.map((a) => a.data.armyListNew[0].armyId),
    [10000, 10001, 10002, 10003],
  );
  assert.equal(s.sleeps.length, 3);
  assert.equal(
    s.sleeps.every((ms) => ms === constants.TOWER_FOLLOWUP_MS),
    true,
  );
  assert.deepEqual(
    s.engine.pending.map((p) => ({
      x: p.x,
      y: p.y,
      baseObserved: p.baseObserved,
      troops: p.troops,
    })),
    [
      { x: 10, y: 10, baseObserved: 0, troops: 1 },
      { x: 10, y: 10, baseObserved: 1, troops: 1 },
      { x: 10, y: 10, baseObserved: 2, troops: 1 },
      { x: 10, y: 10, baseObserved: 3, troops: 1 },
    ],
  );

  // 最近站仅剩 1 个名额：首队占满后，后续每队重算改派第二近站
  const tightRows = [
    towerRow({ id: 21, b_end: SERVER_TIME + 5000, army_size: 1999, pt: { x: 10, y: 10 } }),
    towerRow({ id: 22, b_end: SERVER_TIME + 9000, army_size: 0, pt: { x: 100, y: 100 } }),
  ];
  s = setup({
    net: makeNet({ 1453: { ok: true, code: 0, data: { list: tightRows } } }),
    march: makeMarch({ freeSlots: 4 }),
    battle: makeBattleFactory({ minimalPlanAt: (i) => mkMinimal(20000 + i) }),
    getPlayerPos: () => ({ x: 1, y: 1 }),
    cfg,
  });
  d = await s.engine.tickOnce();
  assert.equal(d, constants.TOWER_FOLLOWUP_MS);
  assert.equal(s.engine.getReason(), 'attack-ok');
  assert.equal(s.march.calls.attack.length, 4);
  assert.deepEqual(
    s.march.calls.attack.map((a) => a.target),
    [
      { x: 10, y: 10 },
      { x: 100, y: 100 },
      { x: 100, y: 100 },
      { x: 100, y: 100 },
    ],
  );
  assert.deepEqual(
    s.engine.pending.map((p) => [p.x, p.y, p.baseObserved]),
    [
      [10, 10, 0],
      [100, 100, 0],
      [100, 100, 1],
      [100, 100, 2],
    ],
  );
});

test('单兵后续刷新无可用部队：保留已成功 pending 并停止批量', async () => {
  const rows = [
    towerRow({ id: 11, pt: { x: 320, y: 60 } }),
    towerRow({ id: 12, b_end: SERVER_TIME + 2000, pt: { x: 330, y: 60 } }),
  ];
  const farm = {
    id: 'farm-1',
    type: 3,
    state: 1,
    target: { x: 1, y: 1, targetType: 4, itemId: 1001 },
  };
  const battle = makeBattleFactory({
    minimalPlanAt: (i) =>
      i === 0
        ? {
            armyListNew: [{ pos: 1, armyId: 10002, armyNum: 1 }],
            heroList: [],
            trapList: [],
            formationV2: 0,
            extraArmy: {},
            presetHasHeroes: false,
            presetHeroIds: [],
          }
        : { armyListNew: [], heroList: [], trapList: [], extraArmy: {} },
  });
  const { engine, march } = setup({
    net: makeNet({ 1453: { ok: true, code: 0, data: { list: rows } } }),
    battle,
    march: makeMarch({ freeSlots: 3, marches: [farm] }),
    cfg: { ...DEFAULT_CFG, mode: 'single', maxTeams: 2 },
  });
  const d = await engine.tickOnce();
  assert.equal(d, constants.TOWER_FOLLOWUP_MS);
  assert.equal(engine.getReason(), 'attack-ok');
  assert.equal(battle.state.minimalCalls, 2);
  assert.equal(march.calls.attack.length, 1);
  assert.equal(march.calls.recall, 0);
  assert.equal(engine.pending.length, 1);
  assert.deepEqual([engine.pending[0].x, engine.pending[0].y], [320, 60]);
});

test('指定队列模式成功：preset+adjust、按容量裁剪主阵列与 extraArmy、保留英雄/军阵/陷阱、不改原计划', async () => {
  const plan = {
    armyListNew: [
      { armyPos: 1, armyId: 11, armyNum: 100 },
      { armyPos: 2, armyId: 12, armyNum: 200 },
    ],
    heroList: [{ id: 1 }],
    trapList: [{ id: 2 }],
    formationV2: 2,
    extraArmy: { armyId: 13, armyNum: 50 },
    presetHasHeroes: true,
    presetHeroIds: [1],
  };
  const { engine, march, battle, net } = setup({
    net: makeNet({
      1453: {
        ok: true,
        code: 0,
        data: { list: [towerRow({ id: 21, bid: 9001, army_size: 1750, pt: { x: 400, y: 50 } })] },
      },
    }),
    battle: makeBattleFactory({ plan }),
    cfg: { ...DEFAULT_CFG, mode: 'preset', team: [1], prior: 0, more: true },
  });
  const d = await engine.tickOnce();
  assert.equal(d, constants.TOWER_FOLLOWUP_MS);
  assert.equal(engine.getReason(), 'attack-ok');
  assert.equal(net.calls.length, 1);
  assert.equal(net.calls[0].cmd, 1453);
  assert.deepEqual(battle.state.presets, [1]);
  assert.equal(battle.state.adjustCalls, 1);
  assert.equal(battle.state.minimalCalls, 0);
  assert.equal(battle.state.heroStatusCalls, 0);
  assert.equal(march.calls.attack.length, 1);
  const atk = march.calls.attack[0];
  assert.equal(atk.marchType, 40);
  assert.deepEqual(atk.target, { x: 400, y: 50 });
  assert.deepEqual(atk.data.armyListNew, [
    { armyPos: 1, armyId: 11, armyNum: 100 },
    { armyPos: 2, armyId: 12, armyNum: 150 },
  ]);
  assert.deepEqual(atk.data.extraArmy, {});
  assert.deepEqual(atk.data.heroList, [{ id: 1 }]);
  assert.deepEqual(atk.data.trapList, [{ id: 2 }]);
  assert.equal(atk.data.formationV2, 2);
  assert.equal(atk.data.presetHasHeroes, true);
  assert.deepEqual(atk.data.presetHeroIds, [1]);
  // 原 plan 未被裁剪修改
  assert.equal(plan.armyListNew[1].armyNum, 200);
  assert.deepEqual(plan.extraArmy, { armyId: 13, armyNum: 50 });
  assert.equal(engine.pending.length, 1);
  assert.deepEqual(engine.pending[0], {
    x: 400,
    y: 50,
    at: SERVER_TIME,
    baseObserved: 0,
    preset: 1,
    heroIds: [1],
    troops: 250,
  });
});

test('指定队列：空计划跳过，英雄全不在家按残军裸队出征，满编预选照常派', async () => {
  const bare = {
    armyListNew: [{ armyPos: 1, armyId: 22, armyNum: 50 }],
    heroList: [],
    trapList: [],
    formationV2: 0,
    extraArmy: {},
    presetHasHeroes: true,
    presetHeroIds: [],
  };
  const good = {
    armyListNew: [{ armyPos: 1, armyId: 31, armyNum: 80 }],
    heroList: [{ id: 3 }],
    trapList: [],
    formationV2: 0,
    extraArmy: {},
    presetHasHeroes: true,
    presetHeroIds: [3],
  };
  const { engine, march, battle } = setup({
    battle: makeBattleFactory({
      planByPreset: {
        1: { armyListNew: [], heroList: [], extraArmy: {} },
        2: bare,
        3: good,
      },
    }),
    march: makeMarch({
      marches: [
        { type: 40, state: 4, target: { x: 1, y: 1 }, raw: { heroStateInfo: { heroIds: [3] } } },
      ],
    }),
    cfg: { ...DEFAULT_CFG, mode: 'preset', team: [1, 2, 3], more: true },
  });
  const d = await engine.tickOnce();
  assert.equal(d, constants.TOWER_FOLLOWUP_MS);
  assert.equal(engine.getReason(), 'attack-ok');
  assert.deepEqual(battle.state.presets, [1, 2, 3]);
  assert.equal(battle.state.heroStatusCalls, 0);
  assert.equal(march.calls.attack.length, 2);
  assert.deepEqual(march.calls.attack[0].data.armyListNew, [
    { armyPos: 1, armyId: 22, armyNum: 50 },
  ]);
  assert.deepEqual(march.calls.attack[0].data.heroList, []);
  assert.equal(march.calls.attack[0].data.presetHasHeroes, true);
  assert.equal(engine.pending.length, 2);
  assert.deepEqual(engine.pending[0].heroIds, []);
  assert.deepEqual(march.calls.attack[1].data.armyListNew, [
    { armyPos: 1, armyId: 31, armyNum: 80 },
  ]);
  assert.deepEqual(engine.pending[1].heroIds, [3]);
  assert.equal(engine.heroBusyUntil, 0);
});

test('残军出征：英雄全不在家/heroStatus 异常/856 英雄在外均不拦截，按 plan 实际英雄随军', async () => {
  // 英雄全不在家（heroList 空、预设含英雄）→ 裸队照派
  let s = setup({
    battle: makeBattleFactory({
      plan: {
        armyListNew: [{ armyPos: 1, armyId: 22, armyNum: 50 }],
        heroList: [],
        trapList: [],
        formationV2: 0,
        extraArmy: {},
        presetHasHeroes: true,
        presetHeroIds: [1, 2],
      },
    }),
    cfg: { ...DEFAULT_CFG, mode: 'preset', team: [1] },
  });
  let d = await s.engine.tickOnce();
  assert.equal(d, constants.TOWER_FOLLOWUP_MS);
  assert.equal(s.engine.getReason(), 'attack-ok');
  assert.equal(s.march.calls.attack.length, 1);
  assert.deepEqual(s.march.calls.attack[0].data.heroList, []);
  assert.equal(s.engine.pending.length, 1);
  assert.deepEqual(s.engine.pending[0].heroIds, []);

  // heroStatus 报 missing → 不再本地预检
  s = setup({
    battle: makeBattleFactory({ heroStatus: { expected: 2, ready: 1, missing: [9] } }),
    cfg: { ...DEFAULT_CFG, mode: 'preset', team: [1] },
  });
  await s.engine.tickOnce();
  assert.equal(s.engine.getReason(), 'attack-ok');
  assert.equal(s.march.calls.attack.length, 1);
  assert.equal(s.battle.state.heroStatusCalls, 0);

  // 856 读到未到家行军持有预设英雄 → 仍派（英雄互斥以 902 服务端拒因为准）
  s = setup({
    march: makeMarch({
      marches: [
        { type: 40, state: 1, target: { x: 1, y: 1 }, raw: { heroStateInfo: { heroIds: [1] } } },
      ],
    }),
    cfg: { ...DEFAULT_CFG, mode: 'preset', team: [1] },
  });
  await s.engine.tickOnce();
  assert.equal(s.engine.getReason(), 'attack-ok');
  assert.equal(s.march.calls.attack.length, 1);

  // planner 缺 heroStatus / heroStatus threw / 形态不可读 → 不再 fail-closed
  for (const opt of [
    { noHeroStatus: true },
    { heroStatusThrow: true },
    { heroStatus: { ready: 1 } },
  ]) {
    s = setup({
      battle: makeBattleFactory(opt),
      cfg: { ...DEFAULT_CFG, mode: 'preset', team: [1] },
    });
    await s.engine.tickOnce();
    assert.equal(s.engine.getReason(), 'attack-ok', JSON.stringify(opt));
    assert.equal(s.march.calls.attack.length, 1, JSON.stringify(opt));
  }
});

test('服务端英雄互斥拒因：退避 180s，冷却内不再尝试 902，成功后清除冷却', async () => {
  let now = SERVER_TIME;
  let attacks = 0;
  const { engine, march } = setup({
    now: () => now,
    march: makeMarch({
      attack: () => {
        attacks++;
        if (attacks === 1) {
          return { ok: false, code: 500, data: { reason: 'hero_mutually_exclusive_tip' } };
        }
        return { ok: true, code: 0, data: {} };
      },
    }),
    cfg: { ...DEFAULT_CFG, mode: 'preset', team: [1], maxTeams: 5 },
  });
  let d = await engine.tickOnce();
  assert.equal(engine.getReason(), 'hero-busy-server');
  assert.equal(d, constants.TOWER_TICK_MS);
  assert.equal(engine.heroBusyUntil, SERVER_TIME + constants.HERO_BUSY_COOLDOWN_MS);
  assert.equal(march.calls.attack.length, 1);

  now += 1000;
  d = await engine.tickOnce();
  assert.equal(engine.getReason(), 'hero-busy-cooldown');
  assert.equal(d, constants.TOWER_TICK_MS);
  assert.equal(march.calls.attack.length, 1);
  assert.equal(march.calls.list.length, 2);

  now = SERVER_TIME + constants.HERO_BUSY_COOLDOWN_MS + 1;
  d = await engine.tickOnce();
  assert.equal(engine.getReason(), 'attack-ok');
  assert.equal(d, constants.TOWER_FOLLOWUP_MS);
  assert.equal(engine.heroBusyUntil, 0);
  assert.equal(march.calls.attack.length, 2);
});

test('攻击结果分类：not-sent/rejected 退避 30s，零 904/speedUp，不写 pending', async () => {
  for (const [name, ret, reason] of [
    ['not-sent', { ok: false, code: -1 }, 'attack-not-sent'],
    [
      'rejected',
      { ok: false, code: 400, data: { reason: 'defend_alliance_15' } },
      'attack-rejected',
    ],
    ['throw', null, 'attack-not-sent'],
  ]) {
    const s = setup({
      march: makeMarch({
        attack:
          ret === null
            ? () => {
                throw new Error('902 boom');
              }
            : ret,
      }),
      cfg: { ...DEFAULT_CFG, mode: 'single' },
    });
    const d = await s.engine.tickOnce();
    assert.equal(s.engine.getReason(), reason, name);
    assert.equal(d, constants.TOWER_RETRY_MS, name);
    assert.deepEqual(s.engine.pending, [], name);
    assert.equal(s.march.calls.recall, 0, name);
    assert.equal(s.march.calls.speedUp, 0, name);
  }
});

test('902 拒单不中止整拍：被拒站冷却降权，后续队列继续派；冷却到期后重试', async () => {
  let now = SERVER_TIME;
  const rows = [
    towerRow({ id: 11, pt: { x: 100, y: 100 } }),
    towerRow({ id: 12, pt: { x: 200, y: 100 } }),
  ];
  const attackLog = [];
  const { engine, march } = setup({
    now: () => now,
    net: makeNet({ 1453: { ok: true, code: 0, data: { list: rows } } }),
    battle: makeBattleFactory({
      planByPreset: {
        1: {
          armyListNew: [{ armyPos: 1, armyId: 21, armyNum: 60 }],
          heroList: [],
          trapList: [],
          formationV2: 0,
          extraArmy: {},
          presetHasHeroes: true,
          presetHeroIds: [],
        },
        2: {
          armyListNew: [{ armyPos: 1, armyId: 22, armyNum: 70 }],
          heroList: [],
          trapList: [],
          formationV2: 0,
          extraArmy: {},
          presetHasHeroes: true,
          presetHeroIds: [],
        },
      },
    }),
    march: makeMarch({
      attack: async (arg) => {
        const armyId = arg.data.armyListNew[0].armyId;
        attackLog.push(armyId);
        if (armyId === 21 && attackLog.filter((v) => v === 21).length === 1) {
          return { ok: false, code: 400, data: { reason: 'defend_alliance_15' } };
        }
        return { ok: true, code: 0, data: {} };
      },
    }),
    cfg: { ...DEFAULT_CFG, mode: 'preset', team: [1, 2], more: false },
  });
  let d = await engine.tickOnce();
  // 第 1 队被拒不中止：第 2 队同拍继续派出并成功
  assert.deepEqual(attackLog, [21, 22]);
  assert.equal(engine.getReason(), 'attack-ok');
  assert.equal(d, constants.TOWER_FOLLOWUP_MS);
  assert.equal(engine.pending.length, 1);
  assert.equal(engine.pending[0].preset, 2);
  assert.equal(Object.keys(engine._rejectAt).length, 1);
  assert.equal(march.calls.attack.length, 2);

  // 被拒站冷却内整拍跳过（成功站已占用、more=false 每站一队）
  now += 1000;
  d = await engine.tickOnce();
  assert.equal(march.calls.attack.length, 2);
  assert.equal(d, constants.TOWER_RETRY_MS);

  // 冷却到期后重新派出被拒站
  now += constants.TOWER_RETRY_MS + 1000;
  d = await engine.tickOnce();
  assert.deepEqual(attackLog, [21, 22, 21]);
  assert.equal(engine.pending.length, 2);
  assert.equal(d, constants.TOWER_FOLLOWUP_MS);
});

test('more/prior/占用引擎联动：more=true 不拦同站在途/已入驻、more=false 每站一队、prior=1 选最近', async () => {
  const rows = [
    towerRow({ id: 11, b_end: SERVER_TIME + 5000, pt: { x: 100, y: 100 } }),
    towerRow({ id: 12, b_end: SERVER_TIME + 3000, pt: { x: 110, y: 100 } }),
  ];
  // more=true + 目标 11 在途 => 仍选 11（同站多队由容量与 maxTeams 约束）
  let s = setup({
    net: makeNet({ 1453: { ok: true, code: 0, data: { list: rows } } }),
    march: makeMarch({
      marches: [{ type: 40, state: 1, target: { x: 100, y: 100 }, isOccupying: true }],
    }),
    cfg: { ...DEFAULT_CFG, mode: 'preset', team: [1], more: true, prior: 0 },
  });
  await s.engine.tickOnce();
  assert.equal(s.engine.getReason(), 'attack-ok');
  assert.deepEqual(s.march.calls.attack[0].target, { x: 100, y: 100 });

  // more=false + 目标 11 已入驻（state 2）=> 跳过 11；目标 12 在途 => 也跳过 => no-candidate
  s = setup({
    net: makeNet({ 1453: { ok: true, code: 0, data: { list: rows } } }),
    march: makeMarch({
      marches: [
        { type: 40, state: 2, target: { x: 100, y: 100 }, isOccupying: true },
        { type: 40, state: 1, target: { x: 110, y: 100 }, isOccupying: true },
      ],
    }),
    cfg: { ...DEFAULT_CFG, mode: 'preset', team: [1], more: false, prior: 0 },
  });
  await s.engine.tickOnce();
  assert.equal(s.engine.getReason(), 'no-candidate');
  assert.equal(s.march.calls.attack.length, 0);

  // more=true 时已入驻 state 2 不拦同站补派
  s = setup({
    net: makeNet({ 1453: { ok: true, code: 0, data: { list: [rows[0]] } } }),
    march: makeMarch({
      marches: [{ type: 40, state: 2, target: { x: 100, y: 100 }, isOccupying: true }],
    }),
    cfg: { ...DEFAULT_CFG, mode: 'preset', team: [1], more: true, prior: 0 },
  });
  await s.engine.tickOnce();
  assert.equal(s.engine.getReason(), 'attack-ok');
  assert.equal(s.march.calls.attack.length, 1);
  assert.deepEqual(s.march.calls.attack[0].target, { x: 100, y: 100 });

  // prior=1 + 玩家坐标靠近 12 => 选 12（b_end 更小）
  s = setup({
    net: makeNet({ 1453: { ok: true, code: 0, data: { list: rows } } }),
    getPlayerPos: () => ({ x: 110, y: 100 }),
    cfg: { ...DEFAULT_CFG, mode: 'preset', team: [1], prior: 1, more: true },
  });
  await s.engine.tickOnce();
  assert.equal(s.engine.getReason(), 'attack-ok');
  assert.deepEqual(s.march.calls.attack[0].target, { x: 110, y: 100 });

  // prior=1 但玩家坐标不可读 => 回退 bEnd 降序选 11
  s = setup({
    net: makeNet({ 1453: { ok: true, code: 0, data: { list: rows } } }),
    getPlayerPos: () => null,
    cfg: { ...DEFAULT_CFG, mode: 'preset', team: [1], prior: 1, more: true },
  });
  await s.engine.tickOnce();
  assert.equal(s.engine.getReason(), 'attack-ok');
  assert.deepEqual(s.march.calls.attack[0].target, { x: 100, y: 100 });
});

test('single 模式同样应用 prior/more：优先级与允许同站多队两模式均生效', async () => {
  const rows = [
    towerRow({ id: 11, b_end: SERVER_TIME + 5000, pt: { x: 100, y: 100 } }),
    towerRow({ id: 12, b_end: SERVER_TIME + 3000, pt: { x: 110, y: 100 } }),
  ];
  // prior=1 + 玩家靠近 12 => 单兵 3 队逐队重算最近站，全部同派 12
  let s = setup({
    net: makeNet({ 1453: { ok: true, code: 0, data: { list: rows } } }),
    getPlayerPos: () => ({ x: 110, y: 100 }),
    cfg: { ...DEFAULT_CFG, mode: 'single', maxTeams: 3, prior: 1, more: true },
  });
  await s.engine.tickOnce();
  assert.equal(s.engine.getReason(), 'attack-ok');
  assert.equal(s.march.calls.attack.length, 3);
  assert.deepEqual(
    s.march.calls.attack.map((a) => a.target),
    [
      { x: 110, y: 100 },
      { x: 110, y: 100 },
      { x: 110, y: 100 },
    ],
  );

  // more=false + 站 11 已入驻 => 单兵跳过 11 改派 12
  s = setup({
    net: makeNet({ 1453: { ok: true, code: 0, data: { list: rows } } }),
    march: makeMarch({
      marches: [{ type: 40, state: 2, target: { x: 100, y: 100 }, isOccupying: true }],
    }),
    cfg: { ...DEFAULT_CFG, mode: 'single', maxTeams: 3, prior: 0, more: false },
  });
  await s.engine.tickOnce();
  assert.equal(s.engine.getReason(), 'attack-ok');
  assert.deepEqual(s.march.calls.attack[0].target, { x: 110, y: 100 });

  // more=true + 站 11 已入驻 => 单兵不拦已入驻，仍选剩余时间更长的 11
  s = setup({
    net: makeNet({ 1453: { ok: true, code: 0, data: { list: rows } } }),
    march: makeMarch({
      marches: [{ type: 40, state: 2, target: { x: 100, y: 100 }, isOccupying: true }],
    }),
    cfg: { ...DEFAULT_CFG, mode: 'single', maxTeams: 3, prior: 0, more: true },
  });
  await s.engine.tickOnce();
  assert.equal(s.engine.getReason(), 'attack-ok');
  assert.deepEqual(s.march.calls.attack[0].target, { x: 100, y: 100 });
});

test('single maxTeams 计数含 856 已入驻与在途；preset 模式不受 maxTeams 限制', async () => {
  const s = setup({
    march: makeMarch({
      marches: [
        { type: 40, state: 2, target: { x: 100, y: 100 }, isOccupying: true },
        { type: 40, state: 1, target: { x: 110, y: 100 }, isOccupying: true },
      ],
    }),
    cfg: { ...DEFAULT_CFG, mode: 'single', maxTeams: 2 },
  });
  await s.engine.tickOnce();
  assert.equal(s.engine.getReason(), 'max-teams-reached');
  assert.equal(s.march.calls.attack.length, 0);

  // 同一 856 占用状态，preset 模式 + more=true 仍允许对已入驻站补派
  const s2 = setup({
    net: makeNet({
      1453: { ok: true, code: 0, data: { list: [towerRow({ pt: { x: 100, y: 100 } })] } },
    }),
    march: makeMarch({
      marches: [{ type: 40, state: 2, target: { x: 100, y: 100 }, isOccupying: true }],
    }),
    cfg: { ...DEFAULT_CFG, mode: 'preset', team: [1], more: true, maxTeams: 1 },
  });
  await s2.engine.tickOnce();
  assert.equal(s2.engine.getReason(), 'attack-ok');
  assert.equal(s2.march.calls.attack.length, 1);
});

test('tickOnce：并发单飞与异常兜底', async () => {
  let resolve1453;
  const pending = new Promise((r) => {
    resolve1453 = r;
  });
  const net = makeNet({ 1453: () => pending });
  const s = setup({ net, cfg: { ...DEFAULT_CFG, mode: 'single' } });
  const p1 = s.engine.tickOnce();
  const d2 = await s.engine.tickOnce();
  assert.equal(d2, constants.TOWER_TICK_MS);
  assert.equal(net.calls.length, 1);
  resolve1453({ ok: true, code: 0, data: { list: defaultTowerRows() } });
  const d1 = await p1;
  assert.equal(d1, constants.TOWER_FOLLOWUP_MS);

  // 引擎内部异常被 catch，不留 inFlight
  const s2 = setup({ cfg: { ...DEFAULT_CFG, mode: 'single' } });
  s2.net.isSending = () => {
    throw new Error('boom');
  };
  const d3 = await s2.engine.tickOnce();
  assert.equal(d3, constants.TOWER_TICK_MS);
  assert.equal(s2.engine.getReason(), 'tick-error');
  s2.net.isSending = () => false;
  const d4 = await s2.engine.tickOnce();
  assert.equal(s2.engine.getReason(), 'attack-ok');
  assert.equal(d4, constants.TOWER_FOLLOWUP_MS);
});

test('队列不足：直接 no-free-slot 零 902/零 904，回城事件仍触发重扫', async () => {
  const farm = {
    id: 'farm-1',
    type: 3,
    state: 1,
    target: { x: 1, y: 1, targetType: 4, itemId: 1001 },
  };
  const s = setup({
    march: makeMarch({ freeSlots: 0, marches: [farm] }),
    cfg: { ...DEFAULT_CFG, mode: 'single' },
  });
  const d = await s.engine.tickOnce();
  assert.equal(s.engine.getReason(), 'no-free-slot');
  assert.equal(d, constants.TOWER_TICK_MS);
  assert.equal(s.march.calls.recall, 0);
  assert.equal(s.march.calls.attack.length, 0);
  assert.equal(s.march.calls.speedUp, 0);
  assert.equal(s.battle.state.builds, 0);

  s.engine.running = true;
  assert.equal(s.engine.handleHomeReturn({ id: 'farm-1' }), true);
  assert.equal(s.cycle.cycles.length, 1);
  assert.equal(s.cycle.cycles[0].kickCount, 1);
});

test('指定队列同拍批量：不同英雄多预设同拍派多队，共享英雄与已有 pending 英雄不重复派', async () => {
  const mkPlan = (armyId, heroId) => ({
    armyListNew: [{ armyPos: 1, armyId, armyNum: 10 }],
    heroList: heroId ? [{ id: heroId }] : [],
    trapList: [],
    formationV2: 0,
    extraArmy: {},
    presetHasHeroes: !!heroId,
    presetHeroIds: heroId ? [heroId] : [],
  });
  const rows = [
    towerRow({ id: 11, b_end: SERVER_TIME + 5000, pt: { x: 100, y: 100 } }),
    towerRow({ id: 12, b_end: SERVER_TIME + 4000, pt: { x: 200, y: 100 } }),
  ];

  // 不同英雄：同拍 2 队，第 2 条 902 前等 2s
  let s = setup({
    net: makeNet({ 1453: { ok: true, code: 0, data: { list: rows } } }),
    battle: makeBattleFactory({ planByPreset: { 1: mkPlan(31, 1), 2: mkPlan(32, 2) } }),
    cfg: { ...DEFAULT_CFG, mode: 'preset', team: [1, 2], maxTeams: 5, more: true },
  });
  let d = await s.engine.tickOnce();
  assert.equal(d, constants.TOWER_FOLLOWUP_MS);
  assert.equal(s.engine.getReason(), 'attack-ok');
  assert.equal(s.march.calls.attack.length, 2);
  assert.deepEqual(
    s.march.calls.attack.map((a) => a.target),
    [
      { x: 100, y: 100 },
      { x: 100, y: 100 },
    ],
  );
  assert.deepEqual(s.sleeps, [constants.TOWER_FOLLOWUP_MS]);
  assert.deepEqual(
    s.engine.pending.map((p) => ({ preset: p.preset, heroIds: p.heroIds, troops: p.troops })),
    [
      { preset: 1, heroIds: [1], troops: 10 },
      { preset: 2, heroIds: [2], troops: 10 },
    ],
  );
  assert.deepEqual(
    s.engine.pending.map((p) => p.baseObserved),
    [0, 1],
  );

  // 共享英雄：只派第 1 个预设，拍内无串行等待
  s = setup({
    net: makeNet({ 1453: { ok: true, code: 0, data: { list: rows } } }),
    battle: makeBattleFactory({ planByPreset: { 1: mkPlan(31, 1), 2: mkPlan(32, 1) } }),
    cfg: { ...DEFAULT_CFG, mode: 'preset', team: [1, 2], maxTeams: 5, more: true },
  });
  d = await s.engine.tickOnce();
  assert.equal(d, constants.TOWER_FOLLOWUP_MS);
  assert.equal(s.engine.getReason(), 'attack-ok');
  assert.equal(s.march.calls.attack.length, 1);
  assert.deepEqual(s.march.calls.attack[0].data.armyListNew, [
    { armyPos: 1, armyId: 31, armyNum: 10 },
  ]);
  assert.deepEqual(s.sleeps, []);
  assert.equal(s.engine.pending.length, 1);
  assert.equal(s.engine.pending[0].preset, 1);

  // 已有 pending 占用的英雄本拍不可再派
  s = setup({
    net: makeNet({ 1453: { ok: true, code: 0, data: { list: rows } } }),
    battle: makeBattleFactory({ planByPreset: { 1: mkPlan(31, 1) } }),
    cfg: { ...DEFAULT_CFG, mode: 'preset', team: [1], maxTeams: 5, more: true },
  });
  s.engine.pending = [
    { x: 1, y: 1, at: SERVER_TIME, baseObserved: 0, preset: 2, heroIds: [1], troops: 10 },
  ];
  d = await s.engine.tickOnce();
  assert.equal(d, constants.TOWER_TICK_MS);
  assert.equal(s.engine.getReason(), 'hero-busy-pending');
  assert.equal(s.march.calls.attack.length, 0);
  assert.equal(s.engine.pending.length, 1);
});

test('拍内批量派兵：按空闲名额派满后返回 followup，不撤采集队', async () => {
  const mkPlan = (armyId, heroId) => ({
    armyListNew: [{ armyPos: 1, armyId, armyNum: 10 }],
    heroList: [{ id: heroId }],
    trapList: [],
    formationV2: 0,
    extraArmy: {},
    presetHasHeroes: true,
    presetHeroIds: [heroId],
  });
  const rows = [
    towerRow({ id: 11, b_end: SERVER_TIME + 9000, pt: { x: 100, y: 100 } }),
    towerRow({ id: 12, b_end: SERVER_TIME + 8000, pt: { x: 200, y: 100 } }),
    towerRow({ id: 13, b_end: SERVER_TIME + 7000, pt: { x: 300, y: 100 } }),
  ];
  const farm = {
    id: 'farm-1',
    type: 3,
    state: 1,
    target: { x: 1, y: 1, targetType: 4, itemId: 1001 },
  };
  let s = setup({
    net: makeNet({ 1453: { ok: true, code: 0, data: { list: rows } } }),
    battle: makeBattleFactory({
      planByPreset: { 1: mkPlan(31, 1), 2: mkPlan(32, 2), 3: mkPlan(33, 3) },
    }),
    march: makeMarch({ freeSlots: 2, marches: [farm] }),
    cfg: {
      ...DEFAULT_CFG,
      mode: 'preset',
      team: [1, 2, 3],
      maxTeams: 5,
      more: true,
    },
  });
  let d = await s.engine.tickOnce();
  assert.equal(d, constants.TOWER_FOLLOWUP_MS);
  assert.equal(s.engine.getReason(), 'attack-ok');
  assert.equal(s.march.calls.attack.length, 2);
  assert.deepEqual(
    s.march.calls.attack.map((a) => a.target),
    [
      { x: 100, y: 100 },
      { x: 100, y: 100 },
    ],
  );
  assert.deepEqual(s.sleeps, [constants.TOWER_FOLLOWUP_MS]);
  assert.equal(s.march.calls.recall, 0);
  assert.equal(s.engine.pending.length, 2);

  // 需求 <= 空闲名额：同样不撤采集队
  s = setup({
    net: makeNet({ 1453: { ok: true, code: 0, data: { list: rows.slice(0, 2) } } }),
    battle: makeBattleFactory({ planByPreset: { 1: mkPlan(31, 1), 2: mkPlan(32, 2) } }),
    march: makeMarch({ freeSlots: 2, marches: [farm] }),
    cfg: {
      ...DEFAULT_CFG,
      mode: 'preset',
      team: [1, 2],
      maxTeams: 5,
      more: true,
    },
  });
  d = await s.engine.tickOnce();
  assert.equal(d, constants.TOWER_FOLLOWUP_MS);
  assert.equal(s.engine.getReason(), 'attack-ok');
  assert.equal(s.march.calls.attack.length, 2);
  assert.equal(s.march.calls.recall, 0);
});

test('tickOnce：在飞期间 cycle.pending 正常结束返回 0 立即补扫，异常仍返回兜底', async () => {
  const s0 = setup({ cfg: { ...DEFAULT_CFG, mode: 'single' } });
  s0.engine._cycle = { pending: false, wakeAt: 0 };
  assert.equal(await s0.engine.tickOnce(), constants.TOWER_FOLLOWUP_MS);

  let resolve1453;
  const pending1453 = new Promise((r) => {
    resolve1453 = r;
  });
  const net = makeNet({ 1453: () => pending1453 });
  const s = setup({ net, cfg: { ...DEFAULT_CFG, mode: 'single' } });
  s.engine._cycle = { pending: false, wakeAt: 0 };
  const p = s.engine.tickOnce();
  s.engine._cycle.pending = true;
  resolve1453({ ok: true, code: 0, data: { list: defaultTowerRows() } });
  const d = await p;
  assert.equal(d, 0);
  assert.equal(s.engine.getReason(), 'attack-ok');
  assert.equal(s.march.calls.attack.length, 1);

  const s2 = setup({ cfg: { ...DEFAULT_CFG, mode: 'single' } });
  s2.engine._cycle = { pending: true, wakeAt: 0 };
  s2.net.isSending = () => {
    throw new Error('boom');
  };
  const d2 = await s2.engine.tickOnce();
  assert.equal(d2, constants.TOWER_TICK_MS);
  assert.equal(s2.engine.getReason(), 'tick-error');
});

test('descriptor：3 行只读状态 + 双模式设置字段/顺序/默认值与 available/storageKey', () => {
  const spec = specOf();
  assert.ok(spec);
  assert.equal(spec.id, 'kvkAllianceTower');
  assert.equal(spec.label, '堡垒电站');
  assert.equal(spec.storageKey, 'pocketcc.feat.kvk_alliance_tower');
  assert.equal(constants.ALLIANCE_TOWER_LIVE_READY, true);
  assert.deepEqual(spec.defaults, logic.buildDefaults());
  assert.deepEqual(
    spec.toModuleCfg({ time: 5, replenish: true, recallFarm: true, mode: 'single' }),
    {
      enabled: false,
      mode: 'single',
      maxTeams: 1,
      team: [],
      prior: 0,
      more: true,
    },
  );
  const avail = spec.available();
  assert.ok(avail === true || avail.ok === false);

  const status = spec.fields.filter((f) => f.status === true);
  assert.deepEqual(
    status.map((f) => [f.key, f.label]),
    [
      ['_kvkSeason', 'KVK 赛季'],
      ['_towerStatus', '可入驻电站'],
      ['_runStatus', '运行状态'],
    ],
  );
  assert.equal(status[1].get(), '—');
  assert.equal(status[2].get({ enabled: false }), '已停用');
  assert.equal(status[2].get({ enabled: true }), '运行中');

  const settings = spec.fields.filter((f) => !f.status);
  assert.deepEqual(
    settings.map((f) => f.key),
    ['mode', 'maxTeams', 'more', 'team', 'prior'],
  );
  assert.equal(
    spec.fields.some((f) => f.type === 'note'),
    false,
  );
  const byKey = Object.fromEntries(settings.map((f) => [f.key, f]));
  assert.equal(byKey.mode.type, 'select');
  assert.equal(byKey.mode.label, '派兵模式');
  assert.deepEqual(byKey.mode.options, [
    { value: 'single', label: '单兵' },
    { value: 'preset', label: '指定队列' },
  ]);
  assert.equal(byKey.maxTeams.type, 'number');
  assert.equal(byKey.maxTeams.label, '最多派几队');
  assert.equal(byKey.maxTeams.min, 1);
  assert.equal(byKey.maxTeams.max, 20);
  assert.equal(byKey.maxTeams.step, 1);
  assert.match(byKey.maxTeams.title, /在途 \+ 已入驻/);
  assert.equal(byKey.maxTeams.showIf({ mode: 'single' }), true);
  assert.equal(byKey.maxTeams.showIf({ mode: 'preset' }), false);
  assert.equal(byKey.maxTeams.showIf(null), false);

  assert.equal(byKey.more.type, 'checkbox');
  assert.equal(byKey.more.label, '允许同站多队');
  assert.equal(byKey.more.showIf, undefined);

  assert.equal(byKey.team.type, 'multiopts');
  assert.equal(byKey.team.label, '战斗预设');
  assert.deepEqual(
    byKey.team.options,
    Array.from({ length: 8 }, (_, i) => ({ value: i + 1, label: '战斗' + (i + 1) })),
  );
  assert.equal(byKey.team.chips, undefined);
  assert.equal(byKey.team.gridMin, undefined);
  assert.equal(byKey.team.nowrap, undefined);
  assert.equal(byKey.team.showIf({ mode: 'preset' }), true);
  assert.equal(byKey.team.showIf({ mode: 'single' }), false);

  assert.equal(byKey.prior.type, 'select');
  assert.equal(byKey.prior.label, '候选站优先级');
  assert.deepEqual(byKey.prior.options, [
    { value: 0, label: '剩余时间最多优先' },
    { value: 1, label: '距离最近优先' },
  ]);
  assert.equal(byKey.prior.showIf, undefined);
  assert.equal('recallFarm' in byKey, false);
  const settingsTypes = settings.map((f) => f.type);
  assert.ok(!settings.some((f) => f.key === 'time') && !settingsTypes.includes('replenish'));
});

test('descriptor：运行生命周期注册 13201/10452 推送、chat 放置推送与 session 清理，启用后可启动并安全 pause', () => {
  const spec = specOf();
  const pushes = [];
  const resps = [];
  const chats = [];
  const ctx = {
    net: { install: () => true },
    on: {
      push(cmd, fn) {
        pushes.push({ cmd, fn });
      },
      resp(cmd, fn) {
        resps.push({ cmd, fn });
      },
      chat(type, fn) {
        chats.push({ type, fn });
      },
    },
    alive: () => true,
  };
  assert.equal(spec.install({ net: { install: () => false } }), false);
  let installCount = 0;
  assert.equal(
    spec.install({
      net: {
        install: () => {
          installCount++;
          return true;
        },
      },
    }),
    true,
  );
  assert.equal(spec.install(ctx), true);
  assert.equal(installCount, 1);

  spec.configure({ enabled: true, mode: 'single', maxTeams: 20 });
  assert.doesNotThrow(() => spec.run(ctx));
  assert.ok(pushes.some((x) => x.cmd === 13201));
  assert.ok(pushes.some((x) => x.cmd === 10452));
  assert.ok(chats.some((x) => x.type === 'push'));
  assert.ok(!resps.some((x) => x.cmd === 1453));
  const pushFn = pushes.find((x) => x.cmd === 13201).fn;
  const recFn = pushes.find((x) => x.cmd === 10452).fn;
  const chatFn = chats.find((x) => x.type === 'push').fn;
  assert.equal(typeof pushFn, 'function');
  assert.equal(typeof recFn, 'function');
  assert.equal(typeof chatFn, 'function');
  assert.doesNotThrow(() => pushFn({ data: 'anything' }));
  assert.doesNotThrow(() => recFn({ data: 'anything' }));
  assert.doesNotThrow(() => chatFn({ fu: '123', m: 'hello' }));
  assert.doesNotThrow(() =>
    chatFn({ fu: '-1', m: '\x1ekvk_alliance_info_001\x1eAlice\x1f392\x1f214\x1fB' }),
  );
  assert.doesNotThrow(() => bus.emit(EVT.SESSION_HEALTHY, {}));
  assert.doesNotThrow(() => spec.pause());
});

test('field-types/number 支持可选 fd.title 且未提供时不改变旧 HTML 结构', () => {
  const withTitle = numberType.render(
    3,
    {
      key: 'maxTeams',
      label: '最多派几队',
      min: 1,
      max: 20,
      step: 1,
      title: '说明 <x> "y"',
    },
    { maxTeams: 3 },
    'kvkAllianceTower',
  );
  assert.match(withTitle, /title="说明 &lt;x&gt; &quot;y&quot;"/);
  assert.match(withTitle, /max="20"/);
  const withoutTitle = numberType.render(
    3,
    { key: 'maxTeams', label: '最多派几队', min: 1, max: 20, step: 1 },
    { maxTeams: 3 },
    'kvkAllianceTower',
  );
  assert.ok(!/<input[^>]*title=/.test(withoutTitle), '未提供 fd.title 时输入框不应带 title');
  assert.equal(
    withoutTitle,
    '<div class="pc-row"><label class="pc-rlab" for="pc-kvkAllianceTower-maxTeams" title="最多派几队">最多派几队</label><input type="number" id="pc-kvkAllianceTower-maxTeams" data-id="kvkAllianceTower" data-key="maxTeams" min="1" max="20" step="1" placeholder="" value="3"></div>',
  );
});

test('buildScanMap：不过滤 st/b_end/满容；capacity−army_size 原样入图；缺 id/army_size 跳过；非数组回空 Map', () => {
  const rows = [
    towerRow({ id: 11, army_size: 1990, b_end: SERVER_TIME - 5 }),
    towerRow({ id: 12, army_size: 2000, pt: { x: 1, y: 2 } }),
    towerRow({ id: 13, st: 1 }),
    { bid: 9001, army_size: 5, pt: { x: 1, y: 1 } },
    towerRow({ id: 14, army_size: -1 }),
  ];
  const m = logic.buildScanMap(rows, { buildingRows: defaultBuildingRows(), seasonId: 2 });
  assert.equal(m.get('11'), 10);
  assert.equal(m.get('12'), 0);
  assert.equal(m.get('13'), 1900);
  assert.equal(m.size, 3);
  assert.equal(logic.buildScanMap('bad', {}).size, 0);
  assert.equal(logic.buildScanMap([], null).size, 0);
});

test('hasTowerArrivedAt：仅 state=2 且同坐标 type 命中；在途/返程不计', () => {
  const marches = [
    { type: 40, state: 1, target: { x: 10, y: 20 } },
    { type: 40, state: 3, target: { x: 10, y: 20 } },
    { type: 41, state: 2, target: { x: 10, y: 20 } },
  ];
  assert.equal(logic.hasTowerArrivedAt(marches, 10, 20), false);
  assert.equal(
    logic.hasTowerArrivedAt([{ type: 40, state: 2, target: { x: 10, y: 20 } }], 10, 20),
    true,
  );
  assert.equal(logic.hasTowerArrivedAt('bad', 10, 20), false);
});

test('settlePendingBounces：余量已降即弃；在途/入驻续观；返程到家即弹；超窗余量不降弹回；缺基线不误伤', () => {
  const srv = 5;
  const mk = (over) =>
    Object.assign(
      { towerId: 11, x: 100, y: 100, at: 1000, troops: 10, serverRemaining: srv },
      over || {},
    );
  const inFlight = [{ type: 40, state: 1, target: { x: 100, y: 100 } }];
  const arrived = [{ type: 40, state: 2, target: { x: 100, y: 100 } }];
  const returning = [{ type: 40, state: 3, target: { x: 100, y: 100 } }];
  const atHome = [{ type: 40, state: 4, target: { x: 100, y: 100 } }];
  const map = (cur) => new Map([['11', cur]]);

  // 1) 服务端已接收（余量下降）→ 丢弃不计弹回，优先于在途判断
  let r = logic.settlePendingBounces([mk()], inFlight, map(3), 1500, 10000);
  assert.deepEqual(r, { kept: [], bounced: [] });
  // 2) 在途 / 已到站且余量未降 → kept
  r = logic.settlePendingBounces([mk()], inFlight, map(srv), 1500, 10000);
  assert.equal(r.kept.length, 1);
  assert.equal(r.bounced.length, 0);
  r = logic.settlePendingBounces([mk()], arrived, map(srv), 1500, 10000);
  assert.equal(r.kept.length, 1);
  // 3) 返程 / 到家铁证 → bounced（不待超窗）
  r = logic.settlePendingBounces([mk()], returning, map(srv), 1500, 10000);
  assert.equal(r.bounced.length, 1);
  assert.equal(r.kept.length, 0);
  r = logic.settlePendingBounces([mk()], atHome, map(srv), 1500, 10000);
  assert.equal(r.bounced.length, 1);
  // 4) 窗口内无信号 → kept；超窗余量未降 → bounced
  r = logic.settlePendingBounces([mk()], [], map(srv), 10000 + 1000, 10000);
  assert.equal(r.kept.length, 1);
  r = logic.settlePendingBounces([mk()], [], map(srv), 10000 + 1001, 10000);
  assert.equal(r.bounced.length, 1);
  // 5) 超窗但缺基线/站点消失 → 丢弃不计（无法归因不误伤）
  r = logic.settlePendingBounces(
    [mk({ serverRemaining: null })],
    [],
    map(srv),
    10000 + 1001,
    10000,
  );
  assert.deepEqual(r, { kept: [], bounced: [] });
  r = logic.settlePendingBounces([mk()], [], new Map(), 10000 + 1001, 10000);
  assert.deepEqual(r, { kept: [], bounced: [] });
  // 6) 无 scanMap（非 Map）时退化为状态信号 + 超窗不弹；畸形项丢弃；入参不变
  r = logic.settlePendingBounces([mk()], [], null, 10000 + 1001, 10000);
  assert.deepEqual(r, { kept: [], bounced: [] });
  r = logic.settlePendingBounces([mk()], returning, null, 1500, 10000);
  assert.equal(r.bounced.length, 1);
  const list = [null, {}, { x: 1 }, mk()];
  const before = list.slice();
  r = logic.settlePendingBounces(list, [], map(srv), 1500, 10000);
  assert.equal(r.kept.length, 1);
  assert.deepEqual(list, before);
});

test('recordTowerBounce/towerCooldownActive/clearTowerBounce：累计、阈值窗口判定、清除，均不改入参', () => {
  const src = { 7: { count: 9, last: 1 } };
  let m = logic.recordTowerBounce(src, 11, 1000);
  assert.deepEqual(src['7'], { count: 9, last: 1 });
  assert.equal(m['11'].count, 1);
  assert.equal(m['11'].last, 1000);
  m = logic.recordTowerBounce(m, '11', 2000);
  assert.equal(m['11'].count, 2);
  assert.equal(logic.recordTowerBounce(m, null, 3000), m);
  assert.equal(logic.recordTowerBounce(m, 11, null), m);

  assert.equal(logic.towerCooldownActive(m, 11, 2000, 2, 10000), true);
  assert.equal(logic.towerCooldownActive(m, 11, 2000, 3, 10000), false);
  assert.equal(logic.towerCooldownActive(m, 11, 2000 + 10000, 2, 10000), false);
  assert.equal(logic.towerCooldownActive(m, 11, 2000, 0, 10000), false);
  assert.equal(logic.towerCooldownActive(null, 11, 2000, 2, 10000), false);

  const cleared = logic.clearTowerBounce(m, '11');
  assert.equal(cleared['11'], undefined);
  assert.equal(cleared['7'], m['7']);
  assert.equal(m['11'].count, 2);
});

test('isMarchRateTooFast：reason/data 命中 march_time_control_info001；成功与空值不误判', () => {
  assert.equal(logic.isMarchRateTooFast(null), false);
  assert.equal(logic.isMarchRateTooFast({ ok: true }), false);
  assert.equal(
    logic.isMarchRateTooFast({ ok: false, reason: constants.ERR_MARCH_RATE_CONTROL }),
    true,
  );
  assert.equal(
    logic.isMarchRateTooFast({ ok: false, data: { tips: [constants.ERR_MARCH_RATE_CONTROL] } }),
    true,
  );
  assert.equal(logic.isMarchRateTooFast({ ok: false, reason: 'other_tip' }), false);
});

test('引擎频控：首次「操作过快」按抬升间隔重试成功，不记弹回不计冷却', async () => {
  let n = 0;
  const march = makeMarch({
    attack: () => {
      n++;
      return n === 1
        ? { ok: false, code: 1001, reason: constants.ERR_MARCH_RATE_CONTROL }
        : { ok: true, code: 0, data: {} };
    },
  });
  const s = setup({ march, cfg: { ...DEFAULT_CFG, mode: 'single' } });
  const d = await s.engine.tickOnce();
  const expectRetry = Math.min(
    Math.max(constants.TOWER_RATE_RETRY_MS, constants.TOWER_FOLLOWUP_MS * 2),
    constants.TOWER_RATE_RETRY_MAX_MS,
  );
  assert.equal(d, constants.TOWER_FOLLOWUP_MS);
  assert.equal(march.calls.attack.length, 2);
  assert.deepEqual(s.sleeps, [expectRetry]);
  assert.equal(s.engine.pending.length, 1);
  assert.equal(s.engine.watched.length, 1);
  assert.deepEqual(Object.keys(s.engine.towerCooldowns), []);
  assert.equal(s.engine.getReason(), 'attack-ok');
});

test('引擎频控：重试仍「操作过快」停批退避 30s，零 pending/watched、不发第三条', async () => {
  const march = makeMarch({
    attack: () => ({ ok: false, code: 1001, reason: constants.ERR_MARCH_RATE_CONTROL }),
  });
  const s = setup({ march, cfg: { ...DEFAULT_CFG, mode: 'single' } });
  const d = await s.engine.tickOnce();
  assert.equal(d, constants.TOWER_RETRY_MS);
  assert.equal(march.calls.attack.length, 2);
  assert.equal(s.engine.getReason(), 'march-rate-limited');
  assert.equal(s.engine.pending.length, 0);
  assert.equal(s.engine.watched.length, 0);
});

test('引擎弹回：同站两度弹回后进入冷却，本拍改派下一候选站', async () => {
  const rows = [
    towerRow({ id: 11, army_size: 1999, pt: { x: 100, y: 100 } }),
    towerRow({ id: 12, army_size: 100, pt: { x: 200, y: 200 } }),
  ];
  const s = setup({
    net: makeNet({ 1453: { ok: true, code: 0, data: { list: rows } } }),
    march: makeMarch({ freeSlots: 1, marches: [] }),
    cfg: { ...DEFAULT_CFG, mode: 'single', maxTeams: 20 },
  });
  s.engine.watched = [
    {
      towerId: 11,
      x: 100,
      y: 100,
      at: SERVER_TIME - constants.TOWER_WATCH_MS - 1000,
      troops: 1,
      serverRemaining: 1,
    },
  ];
  s.engine.towerCooldowns = { 11: { count: 1, last: SERVER_TIME - 1000 } };
  const d = await s.engine.tickOnce();
  assert.equal(d, constants.TOWER_FOLLOWUP_MS);
  assert.deepEqual(
    s.march.calls.attack.map((a) => a.target),
    [{ x: 200, y: 200 }],
  );
  assert.equal(s.engine.towerCooldowns['11'].count, 2);
  assert.deepEqual(
    s.engine.watched.map((w) => w.towerId),
    [12],
  );
});

test('引擎弹回：全部候选冷却中则本拍零 902，note=tower-bounced 并按跟随拍重扫', async () => {
  const rows = [towerRow({ id: 11, army_size: 1999, pt: { x: 100, y: 100 } })];
  const s = setup({
    net: makeNet({ 1453: { ok: true, code: 0, data: { list: rows } } }),
    march: makeMarch({ freeSlots: 3, marches: [] }),
    cfg: { ...DEFAULT_CFG, mode: 'single', maxTeams: 20 },
  });
  s.engine.watched = [
    {
      towerId: 11,
      x: 100,
      y: 100,
      at: SERVER_TIME - constants.TOWER_WATCH_MS - 1000,
      troops: 1,
      serverRemaining: 1,
    },
  ];
  s.engine.towerCooldowns = { 11: { count: 1, last: SERVER_TIME - 1000 } };
  const d = await s.engine.tickOnce();
  assert.equal(s.engine.getReason(), 'tower-bounced');
  assert.equal(d, constants.TOWER_FOLLOWUP_MS);
  assert.equal(s.march.calls.attack.length, 0);
  assert.equal(s.engine.towerCooldowns['11'].count, 2);
  assert.equal(s.engine.watched.length, 0);
});
