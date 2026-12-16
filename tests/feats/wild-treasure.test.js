import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dailyProgress,
  plan,
  purchase,
  purchaseKey,
} from '../../extension/src/feats/activity/wild-treasure/purchase.js';
import { isAllowedStorageKey } from '../../extension/src/core/storage-policy.js';

test('荒野寻宝：购买记录通过桥接校验且不同账号不共用', () => {
  assert.equal(isAllowedStorageKey('pocketcc.wildTreasure.123'), false);
  assert.equal(isAllowedStorageKey(purchaseKey('123')), true);
  assert.notEqual(purchaseKey('123'), purchaseKey('456'));
});

test('今日已买只认服务器实际次数，目标随设置变化，跨日和换号不沿用', () => {
  const { a, left } = fixture();
  const clock = { uid: '123', day: 1, now: 200 };
  const cfg = { ...defaults, small: true, medium: true, repeat: 2 };
  const today = dailyProgress();
  assert.equal(today.text(cfg, clock), '—/4');
  today.refresh([a], clock);
  assert.equal(today.text(cfg, clock), '0/4');
  left[0] = 0;
  today.push({ aid: a.id + 1, extra: a.extra }, clock);
  assert.equal(today.text(cfg, clock), '0/4');
  today.push({ aid: a.id, extra: a.extra }, clock);
  assert.equal(today.text(cfg, clock), '1/4');
  left[3] = 5;
  today.refresh([a], clock);
  assert.equal(today.text({ ...cfg, repeat: 0 }, clock), '3/2');
  for (const change of [{ day: 2 }, { uid: '456' }, { now: 500 }])
    assert.equal(today.text(cfg, { ...clock, ...change }), '—/4');
  today.refresh([], clock);
  assert.equal(today.text(cfg, clock), '—/4');
});

const defaults = { small: false, medium: false, large: false, repeat: 0, reserve: 0 };
function fixture() {
  const left = { 0: 1, 1: 1, 2: 1, 3: 7 };
  const a = {
    id: 57059002,
    type: 349,
    showUiType: 'FloorLottery',
    name: 'activity_name_83100000',
    onoff: 1,
    begintime: 100,
    endtime: 500,
    type_para3: '83100000|1|80',
    type_para4:
      '83100023|1|1|10||search_lottery_001,83100024|1|1|1000||search_lottery_001,83100025|1|1|3000||search_lottery_001,83100026|1|7|3000||search_lottery_001',
    extra: { diamondBuyCountMap: left },
  };
  const f = {
    a,
    left,
    day: 1,
    now: 200,
    gold: 30000,
    alive: true,
    orders: [],
    cfg: { ...defaults, small: true },
  };
  let saved;
  const store = {
    getRaw: async () => structuredClone(saved),
    setRaw: async (k, v) => {
      saved = structuredClone(v);
    },
  };
  const net = {
    async sendGuarded(cmd, body, opts) {
      if (cmd === 841) {
        assert.equal(opts.protocol, 'send');
        return { ok: true, data: JSON.stringify({ alist: [f.a] }) };
      }
      assert.equal(cmd, 9849);
      assert.equal(opts.protocol, 'sendPBV2');
      assert.equal(body.activityId, a.id);
      f.orders.push(body.index);
      return (
        f.reply ?? {
          ok: true,
          data: {
            reward: { items: [{ itemId: 83100000, itemCount: [1, 10, 30, 20][body.index] }] },
          },
        }
      );
    },
  };
  f.run = () =>
    purchase(
      { net },
      plan(f.cfg),
      store,
      purchaseKey('123'),
      f.day,
      () => f.alive,
      () => f.now,
      () => f.gold,
      f.refill,
    );
  return f;
}

test('补钻仅限显式启用，保留量计入目标，到账后重查手动购买及停用状态', async () => {
  for (const mode of ['正常', '手动', '关闭', '超时', '换期']) {
    const f = fixture();
    f.gold = 2;
    f.cfg.reserve = 5;
    let calls = 0;
    f.refill = async (target, valid) => {
      calls++;
      assert.equal(target, 15);
      assert.ok(valid());
      f.gold = 15;
      if (mode === '手动') f.left[0]--;
      if (mode === '关闭') f.alive = false;
      if (mode === '换期') f.a = { ...f.a, id: f.a.id + 1 };
      return mode === '超时' ? '未确认' : null;
    };
    await f.run();
    assert.equal(calls, 0);
    f.cfg.autoRefill = true;
    await f.run();
    assert.equal(calls, 1);
    assert.deepEqual(f.orders, mode === '正常' ? [0] : []);
  }
});

test('默认不花钻，全部开启每日 25010 钻，异常设置不执行', () => {
  assert.equal(plan(defaults).cost, 0);
  assert.equal(
    plan({ ...defaults, small: true, medium: true, large: true, repeat: 7 }).cost,
    25010,
  );
  for (const repeat of [-1, 8, 1.5, '2']) assert.equal(plan({ ...defaults, repeat }), null);
  assert.equal(plan({ ...defaults, reserve: -1 }), null);
});
test('按档位顺序补购，第四档手动已买两次只补一次', async () => {
  const f = fixture();
  f.left[3] = 5;
  Object.assign(f.cfg, { medium: true, large: true, repeat: 3 });
  for (let i = 0; i < 4; i++) {
    assert.match(await f.run(), /已购/);
    f.left[i]--;
  }
  assert.match(await f.run(), /完成/);
  assert.deepEqual(f.orders, [0, 1, 2, 3]);
});
test('超时、重开、旧快照不重发，次日按新剩余次数恢复', async () => {
  const f = fixture();
  f.reply = { ok: false };
  await f.run();
  f.alive = false;
  await f.run();
  f.alive = true;
  await f.run();
  assert.deepEqual(f.orders, [0]);
  f.left[0] = 0;
  assert.match(await f.run(), /完成/);
  f.day++;
  f.left[0] = 1;
  f.a.id++;
  await f.run();
  assert.deepEqual(f.orders, [0, 0]);
});
test('活动休眠、过期、价格变化、余量缺失及余额不足均不下单', async () => {
  const f = fixture();
  f.a.onoff = 0;
  await f.run();
  f.a.onoff = 1;
  f.now = 500;
  await f.run();
  f.now = 200;
  const raw = f.a.type_para4;
  f.a.type_para4 = raw.replace('|10|', '|11|');
  await f.run();
  f.a.type_para4 = raw;
  delete f.left[1];
  await f.run();
  f.left[1] = 1;
  f.cfg.reserve = 29991;
  await f.run();
  assert.deepEqual(f.orders, []);
  f.cfg.reserve = 29990;
  await f.run();
  assert.deepEqual(f.orders, [0]);
});
test('错误奖励停购，即使剩余次数已减少也不继续下一档', async () => {
  const f = fixture();
  f.cfg.medium = true;
  f.reply = { ok: true, data: { reward: { items: [{ itemId: 83100000, itemCount: 2 }] } } };
  assert.match(await f.run(), /停购/);
  f.left[0] = 0;
  assert.match(await f.run(), /停购/);
  assert.deepEqual(f.orders, [0]);
});
