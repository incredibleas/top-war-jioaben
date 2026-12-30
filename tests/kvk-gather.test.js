// KVK 中立区采集 M3 单测：fail-closed/只读扫描/完整 901→1463→902→920/预设映射/920 门控。
// 全部用假 env（零真实网络/定时器/游戏符号），不修改游戏本地数据。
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

const { KvkGatherEngine } = await import('../extension/src/feats/kvk/kvk-gather/engine.js');
const { neutralClaims } = await import('../extension/src/core/neutral-claims.js');
await import('../extension/src/feats/kvk/kvk-gather/index.js');
const { reactor } = await import('../extension/src/core/reactor.js');
const gatherFd = reactor
  .list()
  .find((x) => x.id === 'kvkGather')
  .fields.find((f) => f.key === 'rows');

const NOW = 1000000;

function silentLog() {
  return { debug() {}, info() {}, warn() {}, error() {} };
}

function makeCycleFactory() {
  const calls = { created: 0, kicks: 0, disposed: 0 };
  function factory() {
    calls.created++;
    return {
      get pending() {
        return false;
      },
      wakeAt: NOW + 20000,
      kick() {
        calls.kicks++;
      },
      dispose() {
        calls.disposed++;
      },
    };
  }
  return { factory, calls };
}

function point(over) {
  return Object.assign(
    {
      x: 1100,
      y: 400,
      r: { itemId: 1101, resource_type: 7, ownerId: '0' },
    },
    over || {},
  );
}

function makeKvk(overrides) {
  return Object.assign(
    {
      isKVK: () => true,
      form: () => 'c4',
      formName: () => '曙光四国',
      seasonId: () => 1,
      openStatus: () => 1,
      serverTime: () => NOW,
      serverId: () => 30201,
      stage1: () => 0,
      districtRows: () => [],
      selfPos: () => ({ x: 1000, y: 500 }),
      useGatherMarch: () => 0,
      thorMineShowTag: () => false,
      kvkSpeedItems: () => [{ type: 1, id: 5200044 }],
    },
    overrides || {},
  );
}

function makeMap(points) {
  const calls = [];
  return {
    calls,
    async fetchWindow(net, x, y, opts) {
      calls.push({ x, y, opts });
      return { ok: true, points: Array.isArray(points) ? points.slice() : [], marches: [] };
    },
  };
}

function makeBattle(opt) {
  const o = opt || {};
  const calls = { presets: [], adjust: null, builds: 0, heroStatus: 0 };
  class FakeBattle {
    plan() {
      return this;
    }
    preset(index, type) {
      calls.presets.push({ index, type });
      this._key = index + ':' + type;
      return this;
    }
    adjust(o2) {
      calls.adjust = o2;
      return this;
    }
    build() {
      calls.builds++;
      const out = o.outFor ? o.outFor(this._key) : null;
      return out || { armyListNew: [{ armyId: 10001, armyNum: 10 }], heroList: [], trapList: [] };
    }
    heroStatus() {
      calls.heroStatus++;
      const st = o.heroFor ? o.heroFor(this._key) : undefined;
      return st === undefined ? { expected: 0, ready: 0, missing: [] } : st;
    }
  }
  return { Battle: FakeBattle, calls };
}

function makeMarch(opts) {
  const o = opts || {};
  let slots = o.slots == null ? 1 : o.slots;
  const calls = { list: 0, attacks: [], recalls: [], speedUps: [] };
  return {
    calls,
    freeSlots() {
      return slots;
    },
    async list() {
      calls.list++;
      return { ok: true, list: o.marches || [] };
    },
    async attack(body) {
      calls.attacks.push(body);
      slots = Math.max(0, slots - 1);
      return o.attackRet || { ok: true, code: 0, data: { marchId: 'm-' + calls.attacks.length } };
    },
    async recall(id) {
      calls.recalls.push(id);
      slots++;
      return { ok: true };
    },
    async speedUp(id, opt) {
      calls.speedUps.push({ id, opt });
      return { ok: true };
    },
    onHomeReturn() {
      return () => {};
    },
  };
}

function makeNet(overrides) {
  const handlers = overrides || {};
  const calls = [];
  return {
    calls,
    async sendGuarded(cmd, body, opts) {
      calls.push({ cmd, body, opts });
      if (Object.prototype.hasOwnProperty.call(handlers, cmd)) {
        const h = handlers[cmd];
        return typeof h === 'function' ? h({ cmd, body, opts }) : h;
      }
      if (cmd === 1463) return { ok: true, code: 0, data: { s: 0 } };
      return { ok: true, code: 0, data: {} };
    },
  };
}

function baseCfg(over) {
  return Object.assign(
    {
      enabled: true,
      rows: [{ team: 9, types: ['7'], speed: 0 }],
    },
    over || {},
  );
}

function makeEngine(over) {
  const o = over || {};
  const cycle = o.cycle || makeCycleFactory();
  const kvk = o.kvk || makeKvk();
  const map = o.map || makeMap([point()]);
  const march = o.march || makeMarch();
  const battle = o.battle || makeBattle();
  const net = o.net || makeNet();
  const env = {
    getNet: () => net,
    getKvk: () => kvk,
    getMarch: () => march,
    getBattle: () => battle.Battle,
    getMap: () => map,
    getPlayerPos: o.getPlayerPos || (() => ({ x: 1000, y: 500 })),
    getAreaState: o.getAreaState || (() => ({ state: 1, leastTime: 3600 })),
    liveReady: o.liveReady === undefined ? true : o.liveReady,
    alive: () => true,
    now: () => NOW,
    createCycle: cycle.factory,
    sleep: async () => {},
    log: silentLog(),
    claims: o.claims || neutralClaims,
    areaResolver: o.areaResolver,
    areaAttributionReady: o.areaAttributionReady,
    mapKind: o.mapKind,
  };
  const engine = new KvkGatherEngine(env);
  engine.configure(o.cfg || baseCfg());
  return { engine, kvk, map, march, battle, net, cycle, env };
}

test('liveReady:false：start 不建 cycle、tick 零网络，状态报只读待机', async () => {
  neutralClaims.clear();
  const h = makeEngine({ liveReady: false });
  h.engine.start();
  assert.equal(h.cycle.calls.created, 0);
  assert.equal(h.engine.getState().reason, 'live-gate-off');
  const delay = await h.engine.tickOnce();
  assert.equal(delay, 20000);
  assert.equal(h.net.calls.length, 0);
  assert.equal(h.map.calls.length, 0);
  h.engine.stop();
});

test('地图门：赛季开着但站在本服图（mapKind=homeland）时整拍停手，零扫描零发包', async () => {
  neutralClaims.clear();
  const h = makeEngine({ areaResolver: () => true, mapKind: () => 'homeland' });
  h.engine.start();
  await h.engine.tickOnce();
  assert.equal(h.map.calls.length, 0);
  assert.equal(h.march.calls.attacks.length, 0);
  assert.equal(h.engine.getState().reason, 'not-on-kvk-map');
  h.engine.stop();
});

test("地图门：站在 KVK 图上（mapKind=kvk_c8）照常派；读不出地图档（''）沿用几何归属兜底", async () => {
  neutralClaims.clear();
  const onKvk = makeEngine({ areaResolver: () => true, mapKind: () => 'kvk_c8' });
  onKvk.engine.start();
  await onKvk.engine.tickOnce();
  assert.equal(onKvk.march.calls.attacks.length, 1);
  onKvk.engine.stop();

  neutralClaims.clear();
  const unknown = makeEngine({ areaResolver: () => true, mapKind: () => '' });
  unknown.engine.start();
  await unknown.engine.tickOnce();
  assert.equal(unknown.march.calls.attacks.length, 1);
  unknown.engine.stop();
});

test('归属判定被关掉：只发 901 只读扫描，reason=attribution-unavailable，不发 1463/902/920', async () => {
  neutralClaims.clear();
  const h = makeEngine({ areaAttributionReady: false });
  h.engine.start();
  await h.engine.tickOnce();
  assert.equal(h.map.calls.length, 1);
  assert.deepEqual(h.map.calls[0].opts, {
    k: 30201,
    width: 60,
    height: 90,
    marchInfo: true,
    viewLevel: 1,
  });
  assert.equal(h.engine.getCandidates().length, 1);
  assert.equal(h.engine.getState().scanOnly, true);
  assert.equal(h.engine.getState().reason, 'attribution-unavailable');
  assert.equal(h.net.calls.filter((c) => c.cmd === 1463).length, 0);
  assert.equal(h.march.calls.attacks.length, 0);
  assert.equal(h.march.calls.speedUps.length, 0);
  assert.equal(neutralClaims.list().length, 0);
  h.engine.stop();
});

test('几何归属：只派落在目标区多边形内的点，邻区点即使更近也不派', async () => {
  neutralClaims.clear();
  const h = makeEngine({
    map: makeMap([point({ x: 914, y: 370 }), point({ x: 782, y: 496 })]),
  });
  h.engine.start();
  await h.engine.tickOnce();
  // c4 全区开放 → 第 2 档里离自身 (1000,500) 最近的 E
  assert.equal(h.engine.getState().target.area, 'E');
  assert.equal(h.march.calls.attacks.length, 1);
  assert.deepEqual(h.march.calls.attacks[0].target, { x: 782, y: 496 });
  assert.equal(h.engine.getState().scanOnly, false);
  h.engine.stop();
});

test('几何归属 fail-closed：候选全在目标区外时零 1463/902', async () => {
  neutralClaims.clear();
  const h = makeEngine({ map: makeMap([point({ x: 914, y: 370 })]) });
  h.engine.start();
  await h.engine.tickOnce();
  assert.equal(h.engine.getState().target.area, 'E');
  assert.equal(h.net.calls.filter((c) => c.cmd === 1463).length, 0);
  assert.equal(h.march.calls.attacks.length, 0);
  assert.equal(h.engine.getState().reason, 'no-candidate');
  assert.equal(neutralClaims.list().length, 0);
  h.engine.stop();
});

test('行数额度：856 已有 2 支区内采集行军时不再派（2 行已满）', async () => {
  neutralClaims.clear();
  const h = makeEngine({
    areaResolver: () => true,
    cfg: baseCfg({
      rows: [
        { team: 9, types: ['7'], speed: 0 },
        { team: 10, types: ['1'], speed: 0 },
      ],
    }),
    march: makeMarch({
      slots: 5,
      marches: [
        { type: 3, target: { x: 914, y: 370 } },
        { type: 3, target: { x: 920, y: 400 } },
      ],
    }),
  });
  h.engine.start();
  await h.engine.tickOnce();
  assert.equal(h.march.calls.attacks.length, 0);
  assert.equal(h.net.calls.filter((c) => c.cmd === 1463).length, 0);
  assert.equal(h.engine.getState().reason, 'rows-busy');
  h.engine.stop();
});

test('行数额度：已在采 1 支时只补 1 支（2 行配置）', async () => {
  neutralClaims.clear();
  const h = makeEngine({
    areaResolver: () => true,
    cfg: baseCfg({
      rows: [
        { team: 9, types: ['7'], speed: 0 },
        { team: 10, types: ['1'], speed: 0 },
      ],
    }),
    march: makeMarch({ slots: 5, marches: [{ type: 3, target: { x: 914, y: 370 } }] }),
  });
  h.engine.start();
  await h.engine.tickOnce();
  assert.equal(h.march.calls.attacks.length, 1);
  assert.equal(h.net.calls.filter((c) => c.cmd === 1463).length, 1);
  h.engine.stop();
});

test('行数额度：非采集行军与区外采集不占额度', async () => {
  neutralClaims.clear();
  const h = makeEngine({
    areaResolver: () => true,
    march: makeMarch({
      slots: 5,
      marches: [
        { type: 26, target: { x: 914, y: 370 } },
        { type: 3, target: { x: 20, y: 20 } },
      ],
    }),
  });
  h.engine.start();
  await h.engine.tickOnce();
  assert.equal(h.march.calls.attacks.length, 1);
  h.engine.stop();
});

test('行数额度：采集行军坐标不可读时按在采计（宁可少派）', async () => {
  neutralClaims.clear();
  const h = makeEngine({
    areaResolver: () => true,
    march: makeMarch({ slots: 5, marches: [{ type: 3, target: {} }] }),
  });
  h.engine.start();
  await h.engine.tickOnce();
  assert.equal(h.march.calls.attacks.length, 0);
  assert.equal(h.engine.getState().reason, 'rows-busy');
  h.engine.stop();
});

test('英雄闸：首行预设英雄已在外时跳过该行，换下一行派（不派有兵无英雄的裸队）', async () => {
  neutralClaims.clear();
  const battle = makeBattle({
    outFor: (key) =>
      key === '5:0'
        ? {
            armyListNew: [{ armyId: 10005, armyNum: 10 }],
            heroList: [],
            trapList: [],
            presetHasHeroes: true,
            presetHeroIds: [113, 203],
          }
        : {
            armyListNew: [{ armyId: 10006, armyNum: 10 }],
            heroList: [101, 205],
            trapList: [],
            presetHasHeroes: true,
            presetHeroIds: [101, 205],
          },
  });
  const h = makeEngine({
    areaResolver: () => true,
    battle,
    cfg: baseCfg({
      rows: [
        { team: 5, types: ['7'], speed: 0 },
        { team: 6, types: ['7'], speed: 0 },
      ],
    }),
    map: makeMap([point({ x: 1100, y: 400 }), point({ x: 1110, y: 400 })]),
  });
  h.engine.start();
  await h.engine.tickOnce();
  assert.deepEqual(h.battle.calls.presets, [
    { index: 5, type: 0 },
    { index: 6, type: 0 },
  ]);
  assert.equal(h.march.calls.attacks.length, 1);
  assert.equal(h.march.calls.attacks[0].data.armyListNew[0].armyId, 10006);
  assert.deepEqual(h.march.calls.attacks[0].data.heroList, [101, 205]);
  h.engine.stop();
});

test('英雄闸：856 里该行英雄仍在行军（state=3 未到家）时不派，reason=rows-busy', async () => {
  neutralClaims.clear();
  const battle = makeBattle({
    outFor: () => ({
      armyListNew: [{ armyId: 10005, armyNum: 10 }],
      heroList: [113, 203],
      trapList: [],
      presetHasHeroes: true,
      presetHeroIds: [113, 203],
    }),
  });
  const h = makeEngine({
    areaResolver: () => true,
    battle,
    cfg: baseCfg({ rows: [{ team: 5, types: ['7'], speed: 0 }] }),
    march: makeMarch({
      slots: 5,
      marches: [
        {
          type: 3,
          state: 3,
          target: { x: 20, y: 20 },
          raw: { heroStateInfo: { heroIds: [113, 203], state: 3 } },
        },
      ],
    }),
  });
  h.engine.start();
  await h.engine.tickOnce();
  assert.equal(h.march.calls.attacks.length, 0);
  assert.equal(h.engine.getState().reason, 'rows-busy');
  h.engine.stop();
});

test('英雄闸：heroStatus 差集报缺人时不派（与 856 判据双路同口径）', async () => {
  neutralClaims.clear();
  const battle = makeBattle({
    outFor: () => ({
      armyListNew: [{ armyId: 10005, armyNum: 10 }],
      heroList: [113],
      trapList: [],
      presetHasHeroes: true,
      presetHeroIds: [113, 203],
    }),
    heroFor: () => ({ expected: 2, ready: 1, missing: [203] }),
  });
  const h = makeEngine({
    areaResolver: () => true,
    battle,
    cfg: baseCfg({ rows: [{ team: 5, types: ['7'], speed: 0 }] }),
  });
  h.engine.start();
  await h.engine.tickOnce();
  assert.equal(h.march.calls.attacks.length, 0);
  assert.equal(h.engine.getState().reason, 'rows-busy');
  h.engine.stop();
});

test('完整链路（注入归属解析）：901→1463→902(marchType3)，claims 绑定 marchId', async () => {
  neutralClaims.clear();
  const h = makeEngine({ areaResolver: () => true });
  h.engine.start();
  await h.engine.tickOnce();
  const cmds = h.net.calls.map((c) => c.cmd);
  assert.ok(cmds.indexOf(1463) !== -1);
  assert.equal(h.march.calls.attacks.length, 1);
  const atk = h.march.calls.attacks[0];
  assert.equal(atk.marchType, 3);
  assert.deepEqual(atk.target, { x: 1100, y: 400 });
  assert.deepEqual(h.battle.calls.presets[0], { index: 1, type: 1 });
  assert.deepEqual(h.battle.calls.adjust, { autoFill: false });
  const claims = neutralClaims.list();
  assert.equal(claims.length, 1);
  assert.equal(claims[0].owner, 'kvkGather');
  assert.equal(claims[0].marchId, 'm-1');
  assert.equal(claims[0].x, 1100);
  assert.equal(claims[0].y, 400);
  assert.equal(h.engine.getState().scanOnly, false);
  h.engine.stop();
});

test('row.speed>0：920 使用 140005 显式 itemId；speed=0 不发 920', async () => {
  neutralClaims.clear();
  let h = makeEngine({
    areaResolver: () => true,
    cfg: baseCfg({ rows: [{ team: 9, types: ['7'], speed: 30 }] }),
  });
  h.engine.start();
  await h.engine.tickOnce();
  assert.equal(h.march.calls.speedUps.length, 1);
  assert.deepEqual(h.march.calls.speedUps[0], { id: 'm-1', opt: { itemId: 5200044 } });
  h.engine.stop();

  neutralClaims.clear();
  h = makeEngine({ areaResolver: () => true });
  h.engine.start();
  await h.engine.tickOnce();
  assert.equal(h.march.calls.speedUps.length, 0);
  h.engine.stop();
});

test('加速道具表不可读：speed>0 也跳过 920，不猜 itemId', async () => {
  neutralClaims.clear();
  const h = makeEngine({
    areaResolver: () => true,
    kvk: makeKvk({ kvkSpeedItems: () => [] }),
    cfg: baseCfg({ rows: [{ team: 9, types: ['7'], speed: 30 }] }),
  });
  h.engine.start();
  await h.engine.tickOnce();
  assert.equal(h.march.calls.attacks.length, 1);
  assert.equal(h.march.calls.speedUps.length, 0);
  assert.equal(h.engine.getState().reason, 'speed-items-unreadable');
  h.engine.stop();
});

test('队伍预设：1–8 走战斗预设 type0，9–16 走采集预设 type1', async () => {
  neutralClaims.clear();
  const h1 = makeEngine({
    areaResolver: () => true,
    cfg: baseCfg({ rows: [{ team: 3, types: ['7'], speed: 0 }] }),
  });
  h1.engine.start();
  await h1.engine.tickOnce();
  assert.deepEqual(h1.battle.calls.presets[0], { index: 3, type: 0 });
  h1.engine.stop();

  neutralClaims.clear();
  const h2 = makeEngine({ areaResolver: () => true });
  h2.engine.start();
  await h2.engine.tickOnce();
  assert.deepEqual(h2.battle.calls.presets[0], { index: 1, type: 1 });
  h2.engine.stop();
});

test('1463 未连通：该点退避，不派 902；下一次拍不重复发 1463', async () => {
  neutralClaims.clear();
  let judged = 0;
  const net = makeNet({
    1463: () => {
      judged++;
      return { ok: true, code: 0, data: { s: 1 } };
    },
  });
  const h = makeEngine({ areaResolver: () => true, net });
  h.engine.start();
  await h.engine.tickOnce();
  assert.equal(judged, 1);
  assert.equal(h.march.calls.attacks.length, 0);
  // 第二轮：候选缓存仍有效，但连通退避 30s → 不再发 1463
  await h.engine.tickOnce();
  assert.equal(judged, 1);
  assert.equal(h.engine.getState().reason, 'not-connected');
  h.engine.stop();
});

test('902 拒绝：释放占位并进入退避，不伪造成功', async () => {
  neutralClaims.clear();
  const h = makeEngine({
    areaResolver: () => true,
    march: makeMarch({ attackRet: { ok: false, code: 500, data: { s: 1 } } }),
  });
  h.engine.start();
  await h.engine.tickOnce();
  assert.equal(h.march.calls.attacks.length, 1);
  assert.equal(neutralClaims.list().length, 0);
  assert.equal(h.engine.getState().reason, 'march-rejected');
  h.engine.stop();
});

test('没有开放区/形态不可辨/自身坐标不可读：不扫描、不发包，原因诚实', async () => {
  neutralClaims.clear();
  let h = makeEngine({ getAreaState: () => ({ state: 0, leastTime: 3600 }) });
  h.engine.start();
  let delay = await h.engine.tickOnce();
  assert.equal(h.map.calls.length, 0);
  assert.equal(h.engine.getState().reason, 'no-open-area');
  assert.equal(delay, 300000); // 1 小时外的开区压到 5 分钟封顶复查
  h.engine.stop();

  // 临近开区：按 leastTime + 2s 缓冲对齐唤醒，不再等满 20s 轮询
  h = makeEngine({ getAreaState: () => ({ state: 0, leastTime: 5 }) });
  h.engine.start();
  delay = await h.engine.tickOnce();
  assert.equal(delay, 7000);
  h.engine.stop();

  // 形态不可辨 → 没有候选区字母，直接待机
  h = makeEngine({ kvk: makeKvk({ form: () => '' }) });
  h.engine.start();
  await h.engine.tickOnce();
  assert.equal(h.engine.getState().reason, 'no-areas');
  assert.equal(h.map.calls.length, 0);
  h.engine.stop();

  // 自身坐标不可读 → 自动选址不猜，待下一拍
  h = makeEngine({ getPlayerPos: () => null });
  h.engine.start();
  await h.engine.tickOnce();
  assert.equal(h.engine.getState().reason, 'self-unknown');
  assert.equal(h.map.calls.length, 0);
  h.engine.stop();
});

test('UI：采集队伍迁 dynlist 复杂档——描述符形状/互斥置灰/固定加速档', () => {
  assert.equal(gatherFd.type, 'dynlist');
  assert.equal(gatherFd.addNoun, '队伍');
  assert.equal(gatherFd.max, 8);
  assert.deepEqual(
    gatherFd.form.map((f) => [f.key, f.kind]),
    [
      ['team', 'select'],
      ['types', 'multichips'],
      ['speed', 'select'],
    ],
  );
  const arr = [
    { team: 9, types: ['7'], speed: 0 },
    { team: 1, types: ['5'], speed: 30 },
  ];
  const teamOpts = gatherFd.form[0].options({}, { arr, idx: 0, draft: arr[0] });
  assert.equal(teamOpts.length, 16);
  assert.equal(teamOpts[0].label, '战斗1');
  assert.equal(teamOpts[8].label, '采集9');
  assert.equal(teamOpts[15].label, '采集16');
  const byVal = Object.fromEntries(teamOpts.map((o) => [o.value, o]));
  assert.equal(byVal[1].dis, true, '战斗1 被另一行占用 → 置灰防呆（替代旧等价交换）');
  assert.match(byVal[1].title, /已被其它队伍占用/);
  assert.ok(!byVal[9].dis, '本行已占用的采集9 不置灰（可保持）');
  const speedOpts = gatherFd.form[2].options;
  assert.deepEqual(
    speedOpts.map((o) => o.label),
    ['不加速', '5 秒', '15 秒', '30 秒', '1 分钟'],
  );
});

test('UI：行摘要名/值口径 + 新行默认优先空闲采集预设 + 旧非档位加速值不静默改写', () => {
  const row = { team: 9, types: ['7', '5'], speed: 15 };
  const sum = gatherFd.summary(row, {});
  assert.equal(sum.name, '采集9');
  assert.equal(sum.val, '粮-油 · 15 秒');
  assert.equal(gatherFd.summary({ team: 0, types: [], speed: 0 }, {}).name, '未选预设');
  assert.equal(gatherFd.summary({ team: 1, types: [], speed: 0 }, {}).val, '未选 · 不加速');
  // 旧配置非档位值（20 秒）摘要原样显示，不静默改写
  assert.equal(gatherFd.summary({ team: 9, types: ['7'], speed: 20 }, {}).val, '粮 · 20 秒');
  assert.deepEqual(gatherFd.newRule({ rows: [{ team: 9 }, { team: 1 }] }), {
    team: 10,
    types: [],
    speed: 0,
  });
  assert.equal(gatherFd.newRule({ rows: [] }).team, 9, '空表新行取采集9');
  const all = [
    { team: 9 },
    { team: 10 },
    { team: 11 },
    { team: 12 },
    { team: 13 },
    { team: 14 },
    { team: 15 },
    { team: 16 },
  ];
  assert.equal(gatherFd.newRule({ rows: all }).team, 1, '采集占满回落战斗1（max 闸下仅兜底）');
});
