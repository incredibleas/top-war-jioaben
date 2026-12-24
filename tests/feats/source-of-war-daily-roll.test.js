// 战争之源：常开面板收到日切快照后刷新，额度只以游戏同步的结果为准。
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
};

const { AttackFlow } = await import('../../extension/src/feats/player/source-of-war/attack.js');
const { PUSH_SOW_DAY_RESET } =
  await import('../../extension/src/feats/player/source-of-war/constants.js');
const { bus, EVT } = await import('../../extension/src/core/bus.js');
const { storage } = await import('../../extension/src/core/storage.js');

function makeFlow() {
  const state = { alive: true, dc: { UserData: {}, ServerTime: 0 }, claimed: [] };
  const flow = new AttackFlow(
    { getData: () => state.dc, alive: () => state.alive },
    { rewardTiers: () => [1, 3, 5], claimedIdsNow: () => state.claimed },
  );
  return { state, flow };
}

test('快照未就绪时显示占位并禁止派兵，不从磁盘恢复旧额度', (t) => {
  const read = t.mock.method(storage.data, 'get');
  const write = t.mock.method(storage.data, 'set');
  const { flow } = makeFlow();
  assert.equal(flow.formatToday(), '-');
  assert.equal(flow.quotaLeft(), 0);
  assert.equal(read.mock.callCount(), 0);
  assert.equal(write.mock.callCount(), 0);
});

test('跨日读取使用游戏快照：昨日打满不污染今日，未知数据不擅自当作零', () => {
  const { state, flow } = makeFlow();
  state.dc.UserData.attackBossCnt = 5;
  state.claimed = [1, 3, 5];
  assert.equal(flow.formatToday(), '5 / 5');
  assert.equal(flow.quotaLeft(), 0);
  state.dc.UserData.attackBossCnt = undefined;
  state.claimed = [];
  assert.equal(flow.formatToday(), '-');
  assert.equal(flow.quotaLeft(), 0);
  state.dc.UserData.attackBossCnt = 0;
  assert.equal(flow.formatToday(), '0 / 5');
  assert.equal(flow.quotaLeft(), 5);
  state.dc.UserData.attackBossCnt = 3;
  assert.equal(flow.formatToday(), '3 / 5');
  assert.equal(flow.quotaLeft(), 2);
});

test('启动订阅 21924：驻留面板读到新日快照，停用后不再推刷新', async (t) => {
  const { state, flow } = makeFlow();
  const schedule = t.mock.method(flow, 'scheduleNext', () => {});
  const seen = [];
  const subscriptions = new Map();
  const off = bus.on(EVT.UI_REFRESH, () => seen.push(flow.formatToday()));
  const write = t.mock.method(storage.data, 'set');
  t.after(off);
  t.after(() => flow._offHomeReturn?.());
  await flow.start({ on: { push: (id, handler) => subscriptions.set(id, handler) } });
  assert.equal(schedule.mock.callCount(), 1);
  assert.equal(PUSH_SOW_DAY_RESET, 21924);
  const push = subscriptions.get(21924);
  assert.equal(typeof push, 'function');
  state.dc.UserData.attackBossCnt = 5;
  assert.equal(flow.formatToday(), '5 / 5');
  state.dc.UserData.attackBossCnt = 2;
  push({ data: { attackCount: 2 } });
  assert.deepEqual(seen, ['2 / 5']);
  state.dc.UserData.attackBossCnt = 0;
  push({ data: { attackCount: 0 } });
  assert.deepEqual(seen, ['2 / 5', '0 / 5']);
  state.alive = false;
  push({ data: { attackCount: 0 } });
  assert.deepEqual(seen, ['2 / 5', '0 / 5']);
  assert.equal(write.mock.callCount(), 0);
});
