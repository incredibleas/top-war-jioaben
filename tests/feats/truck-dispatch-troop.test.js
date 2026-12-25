import { test } from 'node:test';
import assert from 'node:assert/strict';

const center = { ServerTime: 1798186764, UserData: { Level: 100 }, CurBattleData: { Type: 42 } };
const old = { escortNum: 0 };
const map = new Map([[1, old]]);
const calls = [];
const model = {
  attackers: ['original'],
  attackerHeros: [],
  attackerArmyCount: 0,
  startFight() {
    calls.push('fight');
  },
};
const truck = {
  truckBaseInfoMap: map,
  getEscortTruckFuncType: () => 1,
  startTruckFight(func, pos) {
    calls.push(['truck', func, pos]);
    center.CurBattleData = { Type: 9, Attacker: {}, otherData: { truckPos: pos } };
  },
};
const quick = {
  onClick() {
    calls.push('quick');
    const busy = new Set(
      map
        .get(1)
        .truckList.filter((t) => t.escortTimeEnd)
        .flatMap((t) => t.troopView.heroViewList.map((h) => h.heroId)),
    );
    model.attackerHeros = [174, 170, 171, 305, 309, 312].filter((id) => !busy.has(id)).slice(0, 3);
    model.attackerArmyCount = model.attackerHeros.length ? 168 : 0;
  },
};
const modules = {
  DataCenter: { DATA: center },
  TruckController: { default: { instance: truck } },
  NWorldMapMarchController: {
    default: {
      instance: {
        connect() {
          calls.push('connect');
        },
      },
    },
  },
  NBattleModel: { NBattleModel: { instance: model } },
  QuickArmyEnterBtn: { default: { prototype: quick } },
  NBattlePositionBiz: { NBattlePositionBiz: { getPositionCount: () => 9 } },
};
globalThis.__require = (name) => modules[name] ?? null;
const { dispatchTruck } =
  await import('../../extension/src/feats/player/truck-intercept/dispatch-troop.js');
const idle = (truckPos) => ({
  truckPos,
  truckId: { _low: truckPos, _high: 1 },
  truckSpecId: 50336,
  escortTimeEnd: 0,
  refreshNum: 0,
  lootRewardResult: [],
});
const snapshot = () => ({
  heroViewList: model.attackerHeros.map((heroId) => ({ heroId })),
  armyPosViewList: [{ pos: 1, armyId: 901103, armyNum: 21 }],
});

test('原生自动上阵使用当轮车况，保留原生顺序，恢复现场，重复执行及到站释放', (t) => {
  const data = { truckList: [idle(1), idle(2)] };
  const before = structuredClone(data);
  const teams = [];
  t.mock.method(model, 'startFight', () => {
    calls.push('fight');
    teams.push(snapshot());
  });
  const original = center.CurBattleData;
  assert.equal(
    dispatchTruck(data, 1, () => true),
    true,
  );
  assert.deepEqual(calls, ['connect', ['truck', 1, 1], 'quick', 'fight']);
  assert.deepEqual(data, before);
  Object.assign(data.truckList[0], { escortTimeEnd: 1, troopView: teams[0] });
  for (let i = 0; i < 2; i++)
    assert.equal(
      dispatchTruck(data, 2, () => true),
      true,
    );
  assert.deepEqual(teams[1], teams[2]);
  assert.deepEqual(
    teams.slice(0, 2).map((team) => team.heroViewList.map((h) => h.heroId)),
    [
      [174, 170, 171],
      [305, 309, 312],
    ],
  );
  data.truckList[0] = idle(1);
  dispatchTruck(data, 1, () => true);
  assert.deepEqual(teams[3], teams[0]);
  assert.equal(center.CurBattleData, original);
  assert.equal(map.get(1), old);
  assert.deepEqual(model.attackers, ['original']);
  assert.equal(model.attackerArmyCount, 0);
});

test('缺少在途资料、无兵、取消或初始化异常时不发车并恢复现场', (t) => {
  const data = { truckList: [idle(1)] };
  const fight = t.mock.method(model, 'startFight');
  assert.equal(
    dispatchTruck({ truckList: [{ escortTimeEnd: 1 }] }, 1, () => true),
    false,
  );
  let valid = true;
  t.mock.method(quick, 'onClick', () => {
    model.attackerArmyCount = 1;
    valid = false;
  });
  assert.equal(
    dispatchTruck(data, 1, () => valid),
    false,
  );
  quick.onClick.mock.mockImplementation(() => {});
  assert.equal(
    dispatchTruck(data, 1, () => true),
    false,
  );
  quick.onClick.mock.mockImplementation(() => {
    throw new Error('init');
  });
  assert.throws(() => dispatchTruck(data, 1, () => true), /init/);
  assert.equal(map.get(1), old);
  assert.equal(center.CurBattleData.Type, 42);
  assert.equal(fight.mock.callCount(), 0);
});

test('四车在途不轮询，护送变更、到站和跨日唤醒，队列未知时不请求', async (t) => {
  globalThis.window = { addEventListener() {}, location: { href: '' } };
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { dispatch } =
    await import('../../extension/src/feats/player/truck-intercept/dispatch.js?full');
  const { gameData, l10n } = await import('../../extension/src/core/game-api.js');
  const { storage } = await import('../../extension/src/core/storage.js');
  let slots = 0,
    clock = 1000,
    count = 4,
    reset = 4000000;
  t.mock.method(storage.data, 'get', async () => null);
  t.mock.method(gameData, 'myUidStr', () => 'four');
  t.mock.method(gameData, 'level', () => 100);
  t.mock.method(gameData, 'marchCount', () => ({ max: slots, used: 0 }));
  t.mock.method(gameData, 'serverTime', () => clock);
  t.mock.method(l10n, 'tableRow', () => ({ escort_num_max_daily: 5, open_level: 1 }));
  const info = () => ({ funcType: 1, escortNum: count, nextRefreshEscortNumTime: reset });
  const calls = [];
  const truckList = [5000, 2500, 6000, 5500].map((end, i) => ({
    ...idle(i + 1),
    escortTimeEnd: end * 1000,
  }));
  const advance = async (seconds) => {
    clock += seconds;
    t.mock.timers.tick(seconds * 1000);
    await new Promise((resolve) => setImmediate(resolve));
  };
  dispatch.configure({ sendOn: true, claimOn: true, anyReward: true, minGrade: 4 });
  dispatch.run({
    alive: () => true,
    net: {
      async sendGuarded(cmd) {
        calls.push(cmd);
        return { ok: true, data: { ...info(), truckList } };
      },
    },
  });
  await advance(5);
  assert.deepEqual(calls, []);
  slots = 4;
  await advance(5);
  dispatch.onPush({ ...info(), lootNum: 2 });
  await advance(900);
  assert.deepEqual(calls, [6486, 6470]);
  count = 5;
  dispatch.onPush(info());
  await advance(0);
  assert.deepEqual(calls, [6486, 6470, 6470]);
  await advance(590);
  assert.equal(calls.length, 3);
  truckList.splice(1, 1);
  await advance(1);
  assert.equal(calls.length, 4);
  await advance(1499);
  assert.equal(calls.length, 4);
  count = 0;
  reset += 86400000;
  await advance(1);
  assert.deepEqual(calls.slice(4, 6), [6486, 6470]);
  dispatch.configure({ sendOn: false });
});

test('队列已满仍连续发两车；21551 先到不重复计数，拒绝后重启不重发、不刷新', async (t) => {
  globalThis.window = { addEventListener() {}, location: { href: '' } };
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { dispatch } = await import('../../extension/src/feats/player/truck-intercept/dispatch.js');
  const { dispatchDefaults } =
    await import('../../extension/src/feats/player/truck-intercept/dispatch-fields.js');
  const { storage } = await import('../../extension/src/core/storage.js');
  const { gameData, l10n } = await import('../../extension/src/core/game-api.js');
  let saved,
    uid = '1',
    count = 0;
  t.mock.method(storage.data, 'get', async () => saved);
  t.mock.method(storage.data, 'set', async (_, value) => {
    saved = structuredClone(value);
  });
  t.mock.method(gameData, 'myUidStr', () => uid);
  t.mock.method(gameData, 'marchCount', () => ({ max: 2, used: 2 }));
  t.mock.method(gameData, 'level', () => 100);
  t.mock.method(l10n, 'tableRow', () => ({ escort_num_max_daily: 2, open_level: 1, grade: 5 }));
  let list = [idle(1), idle(2)];
  const sent = [],
    unexpected = [];
  const info = () => ({
    funcType: 1,
    escortNum: count,
    nextRefreshEscortNumTime: (center.ServerTime + 1000) * 1000,
  });
  const ctx = {
    alive: () => true,
    net: {
      async sendGuarded(cmd) {
        if (cmd === 6486) return { ok: true, data: info() };
        if (cmd === 6470) return { ok: true, data: { ...info(), truckList: list } };
        unexpected.push(cmd);
        return { ok: false };
      },
    },
  };
  t.mock.method(model, 'startFight', () => {
    const pos = center.CurBattleData.otherData.truckPos;
    sent.push({ pos, team: snapshot() });
    if (uid === '2') return false;
    Object.assign(list[pos - 1], {
      escortTimeEnd: (center.ServerTime + 300) * 1000,
      troopView: snapshot(),
    });
    count++;
    dispatch.sync(info());
  });
  const enable = () => {
    dispatch.configure({ ...dispatchDefaults, sendOn: true });
    dispatch.run(ctx);
  };
  async function tick(ms) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(ms);
    await new Promise((resolve) => setImmediate(resolve));
  }
  enable();
  for (let i = 0; i < 3; i++) await tick(1500);
  assert.deepEqual(
    sent.map((s) => s.pos),
    [1, 2],
  );
  assert.equal(new Set(sent.flatMap((s) => s.team.heroViewList.map((h) => h.heroId))).size, 6);
  assert.equal(dispatch.countText(), '已发车 2/2');
  dispatch.configure(dispatchDefaults);
  uid = '2';
  count = 0;
  list = [idle(1), idle(2)];
  enable();
  await tick(1500);
  await tick(60000);
  dispatch.configure(dispatchDefaults);
  enable();
  await tick(60000);
  assert.equal(sent.length, 3);
  assert.match(dispatch.statusText(), /暂停/);
  list[0].refreshNum++;
  await tick(60000);
  assert.equal(sent.length, 4);
  assert.deepEqual(unexpected, []);
  dispatch.configure(dispatchDefaults);
});
