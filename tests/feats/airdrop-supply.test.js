import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = { addEventListener() {}, removeEventListener() {}, location: { href: '' } };
globalThis.document = { addEventListener() {}, querySelector: () => null };
const { gameData } = await import('../../extension/src/core/game-api.js');
const { storage } = await import('../../extension/src/core/storage.js');
const { isAllowedStorageKey } = await import('../../extension/src/core/storage-policy.js');
const path = '../../extension/src/feats/activity/airdrop-supply/daily.js';
const { dailyCounts } = await import(path);
const pickPath = '../../extension/src/feats/activity/airdrop-supply/pick.js';
const {
  TIER_GOLD,
  TIER_NORMAL,
  tierOfItem,
  tierRemaining,
  pickTier,
  candidates,
  nearest,
  nextAccelItem,
} = await import(pickPath);

test('空投补给：同日换轮和重载保留，换号隔离，服务器日切两档清零', async (t) => {
  let uid = '123';
  let now = Date.parse('2026-12-15T23:59:59+08:00') / 1000;
  const saved = new Map();
  t.mock.method(gameData, 'serverTime', () => now);
  t.mock.method(gameData, 'myUidStr', () => uid);
  t.mock.method(storage, 'getRaw', async (key) => {
    assert.equal(isAllowedStorageKey(key), true, key);
    return structuredClone(saved.get(key));
  });
  t.mock.method(storage, 'setRaw', async (key, value) => {
    assert.equal(isAllowedStorageKey(key), true, key);
    saved.set(key, structuredClone(value));
  });
  const prop = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { locks: { request: (_, fn) => fn() } },
  });
  t.after(() => {
    if (prop) Object.defineProperty(globalThis, 'navigator', prop);
    else delete globalThis.navigator;
  });
  const day = Date.parse('2026-12-15T00:00:00+08:00');
  const empty = { uid, day, normal: 0, gold: 0 };
  assert.deepEqual(await dailyCounts(), empty);
  const first = { uid, day, id: '1', kind: 'gold', round: 1 };
  assert.equal((await dailyCounts(first)).gold, 1);
  assert.equal((await dailyCounts(first)).gold, 1);
  const both = { uid, day, normal: 1, gold: 1 };
  assert.deepEqual(await dailyCounts({ uid, day, id: '2', kind: 'normal', round: 2 }), both);
  const reload = (await import(path + '?restart')).dailyCounts;
  assert.deepEqual(await reload(), both);
  uid = '456';
  assert.deepEqual(await reload(), { ...empty, uid });
  assert.equal(await reload(first), null);
  uid = '123';
  assert.deepEqual(await reload(), both);
  now++;
  assert.deepEqual(await reload(), { ...empty, day: day + 86400000 });
  assert.equal(await reload(first), null);
  assert.equal((await reload({ ...first, day: day + 86400000 })).gold, 1);
  now = 0;
  assert.equal(await reload(), null);
});

test('空投补给：1024 全量、10181 增删、关闭重开后按蓝色限额进入地图复查', async (t) => {
  const { reactor } = await import('../../extension/src/core/reactor.js');
  const { march } = await import('../../extension/src/core/march.js');
  const { airDropApi } = await import('../../extension/src/feats/activity/airdrop-supply/api.js');
  let spec;
  t.mock.method(reactor, 'register', (s) => {
    spec = s;
  });
  await import('../../extension/src/feats/activity/airdrop-supply/index.js');
  const times = { start: 1797339600, end: 1797343200 };
  const blue = { id: 22100, item: 19, point: 408247, state: 0 };
  const snapshot = {
    ...times,
    points: [408247],
    infos: [blue, { id: 22300, item: 51, point: 408227, state: 0 }],
  };
  t.mock.method(gameData, 'serverTime', () => 1797340800);
  t.mock.method(gameData, 'myUidStr', () => '123');
  const saved = new Map();
  t.mock.method(storage, 'getRaw', async (key) => {
    assert.equal(isAllowedStorageKey(key), true, key);
    return structuredClone(saved.get(key));
  });
  t.mock.method(storage, 'setRaw', async (key, value) => {
    assert.equal(isAllowedStorageKey(key), true, key);
    saved.set(key, structuredClone(value));
  });
  const prop = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { locks: { request: (_, fn) => fn() } },
  });
  t.after(() => {
    if (prop) Object.defineProperty(globalThis, 'navigator', prop);
    else delete globalThis.navigator;
  });
  t.mock.method(airDropApi, 'airDropInfo', () => ({ ...times, points: [] }));
  t.mock.method(airDropApi, 'eventName', () => null);
  t.mock.method(airDropApi, 'myPos', () => ({ x: 410, y: 404 }));
  t.mock.method(airDropApi, 'serverId', () => 3829);
  const { game } = await import('../../extension/src/core/game.js');
  t.mock.method(march, 'attack', () => assert.fail('空投不得自行发送行军请求'));
  const modules = {};
  t.mock.method(game, 'get', (name) => modules[name]);
  for (const [id, x, y] of [
    [408247, 365, 797],
    [436929, 385, 853],
    [55929, 241, 109],
    [267608, 686, 522],
    [314710, 682, 614],
    [299883, 725, 585],
    [48876, 471, 95],
  ]) {
    assert.deepEqual(airDropApi.decodePointId(id), { x, y });
  }
  let free = true;
  t.mock.method(march, 'canMarch', () => free);
  let map;
  const point = {
    ad: { item: 19, rate: 100, time: 1797340863, uuid: 22100 },
    v: 9,
    x: 365,
    y: 797,
    k: 3829,
    id: 408247,
    pointType: 19,
  };
  const target = { itemId: 22100, tx: 365, ty: 797, tk: 3829, targetType: 19 };
  const mi = { marchId: '123456', marchType: 20, target };
  const calls = [],
    resp = {},
    push = {};
  let poll;
  const ctx = {
    alive: () => !ctx.signal.aborted,
    signal: new AbortController().signal,
    on: {
      resp: (cmd, fn) => {
        resp[cmd] = fn;
      },
      push: (cmd, fn) => {
        push[cmd] = fn;
      },
    },
    setInterval(fn) {
      poll = fn;
    },
    net: {
      async send(cmd, body) {
        calls.push([cmd, body.x, body.y]);
        if (cmd === 901 && map) return { ok: true, code: 0, data: map };
        return cmd === 1024
          ? { ok: true, code: 0, data: JSON.stringify(snapshot) }
          : { ok: false, code: 1 };
      },
    },
  };
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  spec.install(ctx);
  spec.configure(
    spec.toModuleCfg({
      ...spec.defaults,
      enabled: true,
      goldActive: false,
      goldCount: 0,
      normalActive: true,
      normalCount: 2,
    }),
  );
  spec.run(ctx);
  await flush();
  assert.deepEqual(calls, [
    [1024, undefined, undefined],
    [901, 365, 797],
  ]);
  push[10181]({ data: { op: 2, info: { ...blue, state: 3 } } });
  await flush();
  poll();
  await flush();
  assert.equal(calls.length, 2);
  push[10181]({ data: { op: 1, info: blue } });
  await flush();
  assert.deepEqual(calls[2], [901, 365, 797]);
  resp[1024]({ status: 0, data: { ...times, infos: [] } });
  poll();
  await flush();
  assert.equal(calls.length, 3);
  spec.pause();
  ctx.signal = new AbortController().signal;
  spec.run(ctx);
  await flush();
  assert.deepEqual(calls.slice(3), calls.slice(0, 2));
  free = false;
  poll();
  await flush();
  assert.equal(calls.length, 5);
  free = true;
  map = { pointList: [point], marchList: [] };
  const teams = [];
  const sent = [];
  const steps = [];
  ctx.setTimeout = setTimeout;
  ctx.clearTimeout = clearTimeout;
  const original = { Type: 7, Attacker: { armys: [] }, otherData: { marchType: 1 } };
  const data = { ...original };
  const savedArmy = [[{}]];
  const model = {
    attackers: savedArmy,
    get attackerArmyCount() {
      return this.attackers.flat().length;
    },
    createAttackArmyByCount(group) {
      assert.deepEqual(group, [{ ArmyData: { power: 1 } }]);
      teams.push(-1);
      this.attackers.push(group);
    },
    updateEmStageFormations() {
      assert.deepEqual(data.otherData.formationData, { formationV2: 88 });
    },
    startFight(opts) {
      assert.deepEqual(opts, {});
      steps.push('start');
      const { marchType, targetPos } = data.otherData;
      sent.push([marchType, targetPos.x, targetPos.y, this.attackerArmyCount > 0]);
    },
  };
  modules.DataCenter = { DATA: { CurBattleData: data, UserData: { Level: 100 } } };
  modules.NBattleModel = { NBattleModel: { instance: model } };
  modules.NBattlePositionBiz = { NBattlePositionBiz: { getPositionCount: () => 9 } };
  modules.NWorldMapMarchController = {
    default: {
      instance: {
        connect() {
          steps.push('connect');
        },
      },
    },
  };
  modules.NWorldMapController = {
    default: {
      instance: {
        updateTileInfo(p) {
          steps.push(p.ad.uuid);
        },
        getTileInfoByCoord() {
          return point;
        },
      },
    },
  };
  modules.AirDropPanel = {
    default: class {
      onFightClick() {
        assert.equal(data.Type, -1);
        steps.push(this._tileInfo.id);
        data.Type = 1;
        data.otherData = { marchType: 20, targetPos: point };
        data.Attacker.armys = [{ ArmyData: { power: 3 } }, { ArmyData: { power: 1 } }];
      }
    },
  };
  modules.PresetMarchController = {
    default: {
      instance: {
        getPreMarchDataByType: () => ({
          getPreMarchByIndex: () => ({ Armys: [] }),
          getFormationV2ByIndex: () => 88,
        }),
      },
    },
  };
  modules.FightFormationAdvController = {
    default: { Instance: { getAdvFormationMarching: () => false } },
  };
  modules.BattleEmPanel = {
    default: class {
      InitPresetMarchHeroAndArmys() {
        teams.push(this._PresetMarchNum + 1);
        model.attackers.push([{}]);
      }
    },
  };
  modules.QuickArmyEnterBtn = {
    default: class {
      onClick() {
        steps.push('quick');
        model.attackers.push([{}]);
      }
    },
  };
  const open = () => {};
  const ui = { OpenUI: open };
  modules.UIManager = { default: { Instance: () => ui } };
  const start = model.startFight;
  model.startFight = () => {
    assert.notEqual(ui.OpenUI, open);
    throw new Error('模拟原生出征失败');
  };
  assert.throws(() => airDropApi.dispatch(point, 0, () => true), /模拟原生出征失败/);
  assert.deepEqual(ui, { OpenUI: open });
  assert.deepEqual(data, original);
  assert.equal(model.attackers, savedArmy);
  assert.equal('myMaxArmysNum' in model, false);
  model.startFight = start;
  assert.equal(
    airDropApi.dispatch(point, -1, () => false),
    'dispatch-cancelled',
  );
  assert.deepEqual(data, original);
  assert.equal(model.attackers, savedArmy);
  assert.equal(sent.length, 0);
  teams.length = 0;
  steps.length = 0;
  poll();
  await flush();
  assert.deepEqual(sent, [[20, 365, 797, true]]);
  assert.deepEqual(steps, [22100, 'connect', 408247, 'start']);
  assert.deepEqual(data, original);
  assert.equal(model.attackers, savedArmy);
  resp[902]({ status: 0, data: { marchInfo: { ...mi, target: { ...target, itemId: 22000 } } } });
  await flush();
  assert.equal((await dailyCounts()).normal, 0);
  spec.pause();
  spec.install(ctx);
  spec.configure(
    spec.toModuleCfg({ ...spec.defaults, normalActive: true, normalPreset: 9, normalCount: 2 }),
  );
  spec.run(ctx);
  await flush();
  resp[902]({ status: 0, data: { marchInfo: mi } });
  await flush();
  assert.deepEqual(teams, [-1, 9]);
  assert.equal((await dailyCounts()).normal, 1);
  poll();
  await flush();
  assert.equal(sent.length, 2);
  spec.pause();
  spec.install(ctx);
  map.marchList = [{ target }];
  spec.run(ctx);
  await flush();
  assert.equal(sent.length, 2);
  spec.pause();
  spec.install(ctx);
  gameData.myUidStr.mock.mockImplementation(() => '456');
  map.marchList = [];
  steps.length = 0;
  spec.configure(
    spec.toModuleCfg({ ...spec.defaults, normalActive: true, normalPreset: 0, normalCount: 2 }),
  );
  spec.run(ctx);
  await flush();
  assert.deepEqual(steps, [22100, 'connect', 408247, 'quick', 'start']);
  assert.deepEqual(data, original);
  assert.equal(model.attackers, savedArmy);
  resp[902]({ status: 0, data: { marchInfo: { ...mi, marchType: 1 } } });
  await flush();
  assert.equal((await dailyCounts()).normal, 0);
  resp[902]({ status: 0, data: { marchInfo: mi } });
  await flush();
  assert.equal((await dailyCounts()).normal, 1);
  spec.pause();
});

test('空投补给分档：item>50 金色，0<item<=50 普通，非正数不分档', () => {
  assert.equal(tierOfItem(51), TIER_GOLD);
  assert.equal(tierOfItem(999), TIER_GOLD);
  assert.equal(tierOfItem(50), TIER_NORMAL);
  assert.equal(tierOfItem(1), TIER_NORMAL);
  assert.equal(tierOfItem(0), -1);
  assert.equal(tierOfItem(-3), -1);
  assert.equal(tierOfItem(undefined), -1);
});

test('空投补给选档：金色未满严格优先，金满才轮到普通；0/99999 视为不限', () => {
  const gold = { active: true, count: 1 };
  const normal = { active: true, count: 0 };
  // 金档启用且未满：即使普通可跑也等待
  assert.equal(pickTier([normal, gold], [0, 0]), TIER_GOLD);
  // 金档已满：轮到普通（不限次）
  assert.equal(pickTier([normal, gold], [0, 1]), TIER_NORMAL);
  assert.equal(tierRemaining({ active: true, count: 99999 }, 12), true);
  assert.equal(tierRemaining({ active: true, count: 5 }, 5), false);
  assert.equal(tierRemaining({ active: false, count: 5 }, 0), false);
  // 两档都关 / 两档都满：不跑
  assert.equal(
    pickTier(
      [
        { active: false, count: 1 },
        { active: false, count: 1 },
      ],
      [0, 0],
    ),
    -1,
  );
  assert.equal(
    pickTier(
      [
        { active: true, count: 1 },
        { active: true, count: 1 },
      ],
      [1, 1],
    ),
    -1,
  );
  // 金档未启用时普通照跑
  assert.equal(
    pickTier(
      [
        { active: true, count: 2 },
        { active: false, count: 1 },
      ],
      [0, 0],
    ),
    TIER_NORMAL,
  );
});

test('空投补给选点：只挑 state=0、未处理、同档，并按距离取最近', () => {
  const points = [
    { id: '1', state: 0, item: 60, point: 11 },
    { id: '2', state: 0, item: 10, point: 12 },
    { id: '3', state: 1, item: 60, point: 13 },
    { id: '4', state: 0, item: 60, point: 14 },
  ];
  const handled = new Set(['4']);
  const gold = candidates(points, handled, TIER_GOLD);
  assert.deepEqual(
    gold.map((p) => p.id),
    ['1'],
  );
  const normal = candidates(points, handled, TIER_NORMAL);
  assert.deepEqual(
    normal.map((p) => p.id),
    ['2'],
  );
  const pos = { 1: { x: 10, y: 10 }, 2: { x: 90, y: 90 } };
  const picked = nearest([points[0], points[1]], (p) => pos[p.id], { x: 0, y: 0 });
  assert.equal(picked.id, '1');
  assert.equal(
    nearest([points[0]], () => null, { x: 0, y: 0 }),
    null,
  );
});

test('空投补给加速：只用道具，普通不达标就高级，缺货即停', () => {
  // 剩余 40s、目标 10s：普通一发只能到 30s，用高级
  assert.equal(nextAccelItem(40, 10, true, true), 'advanced');
  // 剩余 12s、目标 10s：普通一发到 9s 即达标，优先普通
  assert.equal(nextAccelItem(12, 10, true, true), 'normal');
  // 高级缺货：即便普通不达标也只用普通逐步逼近，绝不回钻石通道
  assert.equal(nextAccelItem(40, 10, true, false), 'normal');
  // 两支都缺 / 已达标 / 不加速：0
  assert.equal(nextAccelItem(40, 10, false, false), 0);
  assert.equal(nextAccelItem(10, 10, true, true), 0);
  assert.equal(nextAccelItem(10, 0, true, true), 0);
});
