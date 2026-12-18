import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = { addEventListener() {}, removeEventListener() {}, location: { href: '' } };
globalThis.document = { addEventListener() {}, querySelector: () => null };

const { gameData, l10n } = await import('../../extension/src/core/game-api.js');
const { storage } = await import('../../extension/src/core/storage.js');
const { reactor } = await import('../../extension/src/core/reactor.js');
const { item } = await import('../../extension/src/core/item.js');
const { activityHub } = await import('../../extension/src/core/activity-hub.js');
const { worldState } = await import('../../extension/src/core/world/state.js');
const { airDropApi } = await import('../../extension/src/feats/activity/airdrop-supply/api.js');

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('空投领奖/兑换：跨午夜补处理前一天窗口，配置热更立即唤醒并在当天窗结束后再次执行', async (t) => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  let rejectClaim = false;
  let limit = 1;
  let exchanged = 0;
  t.after(() => mock.timers.reset());

  const day17 = 1797436800000;
  const day18 = 1797523200000;
  let nowSec = 1797524356; // 2026-12-18 00:19:16
  let bal = 2099;
  const saved = new Map();
  const calls = [];

  t.mock.method(gameData, 'serverTime', () => nowSec);
  t.mock.method(gameData, 'serverDayStartMs', () => {
    if (!nowSec) return 0;
    const tMs = nowSec * 1000;
    const dayMs = 86400000;
    return tMs - ((((tMs - 57600000) % dayMs) + dayMs) % dayMs);
  });
  t.mock.method(storage.data, 'get', async () =>
    structuredClone(saved.get('airdropSupply.reward')),
  );
  t.mock.method(storage.data, 'set', async (key, value) => {
    saved.set(key, structuredClone(value));
  });
  t.mock.method(item, 'amount', () => bal);
  t.mock.method(l10n, 'tableRow', (table, id) =>
    table === 'CONVERT' && String(id) === '102' ? { times: limit, needItem: '4400019|1' } : null,
  );
  t.mock.method(worldState, 'place', () => 'base');
  // 模拟游戏本地预置了今日未来窗口（旧逻辑会把它当已观察窗，忽略前一天窗口）
  t.mock.method(airDropApi, 'airDropInfo', () => ({
    start: 1797598800,
    end: 1797602400,
    points: [],
  }));
  t.mock.method(airDropApi, 'eventName', () => null);

  const act = {
    id: 58,
    showUiType: 'ActivityAirDrop',
    delete_activity_item: '4400019',
    begintime: 1797436800,
    endtime: 1797609599,
    atarget: [{ id: 102, index: 2, num: 0, state: 0, rewardXml: { item: '2300003', num: '1' } }],
  };
  t.mock.method(activityHub, 'attach', () => () => {});
  t.mock.method(activityHub, 'watch', () => () => {});
  t.mock.method(activityHub, 'getByUiType', () => act);
  t.mock.method(reactor, 'registerGate', () => {});

  let spec;
  t.mock.method(reactor, 'register', (s) => {
    spec = s;
  });
  await import('../../extension/src/feats/activity/airdrop-supply/index.js');

  const group = spec.fields.slice(-4);
  assert.deepEqual(
    group.map((f) => f.key),
    ['autoClaim', 'autoExchange', 'exchangeOrder', '_airdropRewardNote'],
  );
  assert.ok(group.every((f) => f.section === '领奖与兑换'));
  assert.equal(group[0].secCollapsible, true);
  assert.equal(group[0].secCollapsed, true);
  t.mock.method(item, 'fromReward', () => ({ itemId: 2300003 }));
  t.mock.method(item, 'label', () => '橙色万能碎片');
  assert.deepEqual(group[2].resolve(102), [{ id: 102, name: '橙色万能碎片 ×1（需1个空投）' }]);
  assert.equal(group[2].resolve(103)[0].name, '橙色万能碎片 ×1（价格未知）');

  const ctx = {
    alive: () => !ctx.signal.aborted,
    signal: new AbortController().signal,
    on: { resp() {}, push() {}, event() {} },
    setInterval() {},
    net: {
      async send(cmd, body) {
        calls.push([cmd, body]);
        if (cmd === 1172) {
          if (rejectClaim) return { ok: false, code: 3, data: 'system_131818' };
          bal += 2000;
          return {
            ok: true,
            code: 0,
            data: { items: [{ itemId: 4400019, itemCount: 2000 }] },
          };
        }
        if (cmd === 860) {
          bal -= Number(body.convertNum) || 0;
          return {
            ok: true,
            code: 0,
            data: {
              num: (exchanged += body.convertNum),
              aid: body.aid,
              tid: body.tid,
              reward: { items: [] },
            },
          };
        }
        return { ok: false, code: 1 };
      },
    },
  };

  spec.install(ctx);
  spec.configure(
    spec.toModuleCfg({
      ...spec.defaults,
      enabled: true,
      autoClaim: true,
      autoExchange: true,
      exchangeOrder: [102],
      exchangeOff: [],
    }),
  );
  spec.run(ctx);

  // 预先进 2 次 200ms 睡眠（兑换间隔），其余 Promise 链条用微任务/宏任务屏障冲刷
  for (let i = 0; i < 12; i++) {
    await flush();
    mock.timers.tick(250);
  }
  await flush();

  assert.deepEqual(calls, [
    [1172, { id: 0 }],
    [860, { aid: 58, tid: 102, convertNum: 1 }],
  ]);
  assert.equal(saved.get('airdropSupply.reward').windowDay, day17);
  assert.equal(saved.get('airdropSupply.reward').claimDay, day17);
  assert.equal(saved.get('airdropSupply.reward').exchangeDay, 0);
  assert.equal(saved.get('airdropSupply.reward').rowsDay, day18);

  // 当天 22:05（窗已结束）：重新推配置应立刻唤醒一轮，不被 60s 轮询或前一天日戳卡住
  nowSec = 1797602700;
  spec.configure(
    spec.toModuleCfg({
      ...spec.defaults,
      enabled: true,
      autoClaim: true,
      autoExchange: true,
      exchangeOrder: [102],
      exchangeOff: [],
    }),
  );
  for (let i = 0; i < 12; i++) {
    await flush();
    mock.timers.tick(250);
  }
  await flush();

  assert.deepEqual(calls, [
    [1172, { id: 0 }],
    [860, { aid: 58, tid: 102, convertNum: 1 }],
    [1172, { id: 0 }],
  ]);
  assert.equal(saved.get('airdropSupply.reward').windowDay, day18);
  assert.equal(saved.get('airdropSupply.reward').claimDay, day18);
  assert.equal(saved.get('airdropSupply.reward').exchangeDay, 0);
  spec.pause();

  const configure = (autoClaim, autoExchange) =>
    spec.configure(
      spec.toModuleCfg({
        ...spec.defaults,
        enabled: true,
        autoClaim,
        autoExchange,
        exchangeOrder: [102],
      }),
    );
  async function advance(ms = 60000) {
    mock.timers.tick(ms);
    await flush();
    mock.timers.tick(250);
    await flush();
  }
  calls.length = 0;
  saved.set('airdropSupply.reward', { exchangeDay: day18 });
  rejectClaim = true;
  limit = 5;
  exchanged = 0;
  bal = 1;
  spec.install(ctx);
  configure(true, true);
  spec.run(ctx);
  await advance(0);
  assert.deepEqual(calls, [
    [1172, { id: 0 }],
    [860, { aid: 58, tid: 102, convertNum: 1 }],
  ]);
  await advance();
  await advance();
  assert.deepEqual(
    calls.map(([cmd]) => cmd),
    [1172, 860, 1172, 1172],
  );
  assert.equal(saved.get('airdropSupply.reward').claimDay, 0);
  bal = 2;
  await advance();
  assert.deepEqual(calls.slice(-2), [
    [1172, { id: 0 }],
    [860, { aid: 58, tid: 102, convertNum: 2 }],
  ]);

  calls.length = 0;
  nowSec = 1797600600;
  bal = 1;
  await advance();
  assert.deepEqual(calls, [[860, { aid: 58, tid: 102, convertNum: 1 }]]);
  configure(false, false);
  bal = 10;
  await advance();
  assert.equal(calls.length, 1);
  act.begintime = act.endtime = 0;
  nowSec = 0;
  act.atarget[0].state = 1;
  configure(false, true);
  await advance(0);
  assert.equal(calls.length, 1);
  act.atarget[0].state = 0;
  await advance();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], [860, { aid: 58, tid: 102, convertNum: 1 }]);
  await advance();
  assert.equal(calls.length, 2);

  spec.pause();
});
