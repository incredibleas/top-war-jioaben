import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chooseDispatch,
  rewardScore,
} from '../../extension/src/feats/player/truck-intercept/dispatch-plan.js';

const cfg = {
  sendOn: true,
  claimOn: true,
  minGrade: 4,
  anyReward: true,
  sendOrder: [820015, 820016, 2300003],
  sendOff: [],
  ticketOn: true,
  ticketLimit: 0,
  diamondOn: false,
  diamondLimit: 0,
  diamondReserve: 0,
  fallback: 'stop',
  timed: false,
  sendTime: '22:00',
};
const item = (itemId, itemCount = 1) => ({ itemId, itemCount });
const truck = (truckPos, grade, lootRewardResult = [], refreshNum = 1, end = 0) => ({
  truckPos,
  grade,
  lootRewardResult,
  refreshNum,
  end,
});
const stats = { ticket: 0, diamond: 0, free: 0 };
function plan(trucks, c = {}, s = {}) {
  return chooseDispatch(
    { ...cfg, ...c },
    {
      trucks,
      now: 1000,
      start: 0,
      slots: trucks.length,
      remaining: 5,
      stats,
      tickets: 0,
      diamonds: 100,
      price: 20,
      ...s,
    },
  );
}

test('到期优先领取，独立于配额与发车时段；错过指定时间补发', () => {
  const trucks = [truck(1, 5, [], 0, 900), truck(2, 4)];
  assert.equal(plan(trucks, { timed: true }, { remaining: 0 }).action, 'claim');
  assert.equal(plan(trucks, { claimOn: false, timed: true }).action, 'wait');
  assert.deepEqual(plan(trucks, { claimOn: false, timed: true }, { now: 23 * 3600000 }), {
    action: 'send',
    pos: 2,
  });
  assert.equal(plan(trucks, { claimOn: false }, { remaining: 0 }).action, 'wait');
  assert.deepEqual(plan([], {}, { slots: 4 }), { action: 'init', pos: 1 });
});

test('奖励精确优先，高阶向下兼容但不重复计数，按奖励、品质、数量、位置排序', () => {
  const c = { ...cfg, anyReward: false };
  assert.deepEqual(rewardScore([item(820016, 2)], c), { rank: 1, amount: 2 });
  assert.deepEqual(rewardScore([item(820017), item(820016, 2)], { ...c, sendOff: [820016] }), {
    rank: 0,
    amount: 3,
  });
  const list = [
    truck(1, 5, [item(2300003, 10)]),
    truck(2, 4, [item(820015)]),
    truck(3, 4, [item(820015, 2)]),
  ];
  assert.equal(plan(list, c).pos, 3);
  assert.equal(plan(list, { ...c, sendOrder: [2300003, 820015] }).pos, 1);
  assert.equal(plan(list).pos, 1);
  assert.equal(plan(list, { ...c, sendOff: cfg.sendOrder }, { tickets: 10 }).action, 'wait');
});

test('各车免费优先，券限额和购券余额、日限、未确认消费拦截', () => {
  const list = [truck(1, 1), truck(2, 3, [], 0), truck(3, 2, [], 0)];
  assert.deepEqual(plan(list, {}, { tickets: 3 }), { action: 'free', pos: 3 });
  const paid = [truck(1, 3), truck(2, 1)];
  const c = { ticketLimit: 1, diamondOn: true, diamondLimit: 20, diamondReserve: 80 };
  const s = { tickets: 2, stats: { ...stats, ticket: 1 } };
  assert.deepEqual(plan(paid, c, { tickets: 2 }), { action: 'ticket', pos: 2 });
  assert.equal(plan(paid, c, s).action, 'buy');
  assert.equal(plan(paid, c, { ...s, diamonds: 99 }).action, 'wait');
  assert.equal(plan(paid, { ...c, diamondLimit: 0 }, s).action, 'wait');
  assert.equal(plan(paid, c, { stats: { ...stats, diamond: 20 } }).action, 'wait');
  assert.equal(plan(paid, c, { stats: { ...stats, pending: 'buy' } }).action, 'wait');
  assert.equal(
    plan(paid, c, { tickets: 1, stats: { ...stats, bought: true, diamond: 20 } }).action,
    'paid',
  );
});

test('资源不足时严格停止、只放宽奖励、保底发最佳', () => {
  const c = { anyReward: false };
  const list = [truck(1, 4), truck(2, 3, [item(820015)])];
  assert.equal(plan(list, c).action, 'wait');
  assert.equal(plan(list, { ...c, fallback: 'grade' }).pos, 1);
  assert.equal(plan(list, { ...c, fallback: 'best' }).pos, 2);
});

test('发车独立循环：初始化、免费刷新、购券结果不明重开不重买、跨日恢复与异步关闭', async (t) => {
  globalThis.window = { addEventListener() {}, removeEventListener() {}, location: { href: '' } };
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { gameData, l10n } = await import('../../extension/src/core/game-api.js');
  const { storage } = await import('../../extension/src/core/storage.js');
  const { game } = await import('../../extension/src/core/game.js');
  const { dispatch } = await import('../../extension/src/feats/player/truck-intercept/dispatch.js');
  let time = 1000,
    tickets = 0,
    diamonds = 100,
    saved,
    list = [],
    disable = false;
  const calls = [];
  const c = { ...cfg, diamondOn: true, diamondLimit: 20 };
  for (const [name, value] of Object.entries({
    serverTime: () => time,
    myUidStr: () => '1',
    level: () => 100,
    marchCount: () => ({ max: 1, used: 1 }),
    itemAmount: () => tickets,
    resourceAmount: () => diamonds,
  }))
    t.mock.method(gameData, name, value);
  t.mock.method(
    l10n,
    'tableRow',
    (name) =>
      ({
        escort_truck_func_type: { escort_num_max_daily: 5, open_level: 1 },
        escort_truck: { grade: 2 },
        SHOP: { price_shop: 20 },
      })[name],
  );
  t.mock.method(game, 'get', (name) =>
    name === 'NRequestIdV2' ? { GoldBuyItem: 12345, ESCORT_TRUCK_GET_REWARD: 12346 } : null,
  );
  t.mock.method(storage.data, 'get', async () => saved);
  t.mock.method(storage.data, 'set', async (_, v) => {
    saved = v;
  });
  const ctx = {
    alive: () => true,
    net: {
      async sendGuarded(cmd, body) {
        calls.push([cmd, body]);
        if (cmd === 6486)
          return {
            ok: true,
            data: {
              funcType: 1,
              escortNum: 0,
              nextRefreshEscortNumTime: Math.ceil(time / 86400) * 86400000,
            },
          };
        if (cmd === 6470) {
          if (disable) dispatch.configure({ ...c, sendOn: false });
          return { ok: true, data: { funcType: 1, escortNum: 0, truckList: list } };
        }
        if (cmd === 12345 && time > 86400) {
          tickets++;
          diamonds -= 20;
          return { ok: true };
        }
        if (cmd === 6471) {
          if (list[0]?.refreshNum) tickets--;
          list = [
            {
              ...truck(1, 2, [], body.init ? 0 : list[0].refreshNum + 1),
              escortTimeEnd: 0,
              truckSpecId: 123,
              truckId: { _low: -1843533310, _high: 1161560903 },
            },
          ];
          return { ok: true, data: { truck: list[0], refreshFreeNumLeft: body.init ? 1 : 0 } };
        }
        return { ok: false };
      },
    },
  };
  const step = async (ms = 0) => {
    t.mock.timers.tick(ms);
    await new Promise((resolve) => setImmediate(resolve));
  };
  dispatch.configure(c);
  dispatch.run(ctx);
  await step();
  assert.deepEqual(calls.at(-1), [6471, { funcType: 1, truckPos: 1, init: 1 }]);
  await step(1200);
  assert.equal(saved.free, 1);
  await step(1500);
  assert.deepEqual(calls.at(-1), [12345, { shopId: 68, amount: 1 }]);
  assert.equal(saved.pending, 'buy');
  dispatch.configure({ ...c, sendOn: false });
  dispatch.run(ctx);
  await step(60000);
  assert.equal(calls.at(-1)[0], 12345);
  dispatch.configure(c);
  await step();
  assert.equal(calls.filter(([cmd]) => cmd === 12345).length, 1);
  time += 86400;
  await step(60000);
  assert.equal(calls.filter(([cmd]) => cmd === 12345).length, 2);
  assert.equal(saved.diamond, 20);
  await step(1500);
  assert.equal(tickets, 0);
  assert.equal(saved.bought, false);
  assert.equal(saved.ticket, 0);
  await step(1500);
  assert.equal(calls.at(-1)[0], 6470);
  assert.equal(diamonds, 80);
  list[0].escortTimeEnd = 1000;
  dispatch.configure(c);
  await step();
  assert.equal(calls.at(-1)[0], 12346);
  disable = true;
  dispatch.configure(c);
  await step();
  assert.equal(calls.at(-1)[0], 6470);
  dispatch.sync({ funcType: 1, escortNum: 2 });
  assert.equal(dispatch.countText(), '已发车 2/5');
});
