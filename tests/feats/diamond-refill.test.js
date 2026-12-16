import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  refillDiamonds,
  refillPlan,
  reviewDiamonds,
} from '../../extension/src/core/diamond-refill.js';
import { isAllowedStorageKey } from '../../extension/src/core/storage-policy.js';

test('动态识别非固定面额，排除福袋，按当前库存重读', async (t) => {
  globalThis.window ??= globalThis;
  const { game } = await import('../../extension/src/core/game.js');
  const { gameData } = await import('../../extension/src/core/acl/game-data.js');
  const { l10n } = await import('../../extension/src/core/acl/l10n.js');
  let count = 3;
  const UserData = { getItemAmount: () => count };
  t.mock.method(game, 'get', () => ({ DATA: { UserData } }));
  t.mock.method(l10n, 'tableReady', () => true);
  t.mock.method(l10n, 'tableRows', () => [
    { id: 51, name: 'a' },
    { id: 52, name: 'b' },
  ]);
  t.mock.method(l10n, 'text', (k) => (k === 'a' ? '钻石37' : '钻石37福袋'));
  assert.deepEqual(gameData.diamondInventory(), [{ id: 51, face: 37, count: 3 }]);
  count = 0;
  assert.deepEqual(gameData.diamondInventory(), []);
  count = -1;
  assert.equal(gameData.diamondInventory(), null);
});

const stock = (pairs) => pairs.map(([face, count], id) => ({ id: id + 1, face, count }));
test('有限库存：超额、件数、道具种类依次最少，非贪心', () => {
  const choose = (pairs, gap) => refillPlan(stock(pairs), gap)?.map((i) => [i.face, i.amount]);
  assert.deepEqual(
    choose(
      [
        [10, 5],
        [50, 41],
        [100, 2082],
        [150, 1],
        [240, 2],
      ],
      487,
    ),
    [
      [240, 2],
      [10, 1],
    ],
  );
  assert.deepEqual(
    choose(
      [
        [9, 1],
        [6, 2],
        [4, 1],
      ],
      12,
    ),
    [[6, 2]],
  );
  assert.deepEqual(
    choose(
      [
        [8, 1],
        [6, 2],
        [4, 1],
      ],
      12,
    ),
    [[6, 2]],
  );
  assert.equal(choose([[10, 1]], 11), undefined);
});

function fixture() {
  const db = new Map();
  const store = {
    getRaw: async (k) => db.get(k),
    setRaw: async (k, v) => {
      assert.ok(isAllowedStorageKey(k), k);
      db.set(k, v);
    },
    removeRaw: async (k) => db.delete(k),
  };
  const f = {
    uid: '123',
    store,
    gold: 2498,
    target: 2913,
    active: true,
    calls: [],
    items: [
      { id: 1000002, face: 5, count: 3 },
      { id: 1000007, face: 200, count: 2 },
    ],
    inventory: () => structuredClone(f.items.filter((i) => i.count)),
    current: () => f.active,
    balance: () => f.gold,
    net: {
      async sendGuarded(cmd, { itemid, amount }, opts) {
        assert.equal(cmd, 815);
        assert.equal(opts.protocol, 'send');
        f.calls.push([itemid, amount]);
        const row = f.items.find((i) => i.id === itemid);
        row.count -= amount;
        const gold = row.face * amount;
        if (f.mode !== '未到账') f.gold += gold;
        if (f.mode === '停用') f.active = false;
        return {
          ok: f.mode !== '超时',
          data: JSON.stringify({
            itemId: itemid,
            amount: row.count,
            resource: { gold: f.mode === '面额异常' ? 1 : gold },
          }),
        };
      },
    },
    review: (ok) => reviewDiamonds(f.uid, f.inventory(), store, () => ok, { info() {} }),
  };
  return f;
}

test('核对不消耗，未核对、取消、库存不足、换号和面额变化不执行', async () => {
  const f = fixture();
  await f.review(false);
  assert.ok(await refillDiamonds(f));
  await f.review(true);
  assert.ok(await refillDiamonds({ ...f, target: 2914 }));
  assert.ok(await refillDiamonds({ ...f, uid: '456' }));
  f.items[1].face = 300;
  assert.ok(await refillDiamonds(f));
  assert.deepEqual(f.calls, []);
});
test('按两份实录响应结构分批补钻，复查余额与清零库存，重复运行不消耗', async () => {
  const f = fixture();
  await f.review(true);
  assert.equal(await refillDiamonds(f), null);
  assert.equal(f.gold, 2913);
  assert.equal(await refillDiamonds(f), null);
  assert.deepEqual(f.calls, [
    [1000007, 2],
    [1000002, 3],
  ]);
});
test('结果异常或停用后重启不重发，人工核对后只补剩余缺口', async () => {
  for (const mode of ['未到账', '超时', '面额异常', '停用']) {
    const f = fixture();
    await f.review(true);
    f.mode = mode;
    assert.match(await refillDiamonds(f), /未确认/);
    f.active = true;
    f.mode = null;
    assert.match(await refillDiamonds({ ...f }), /未确认/);
    assert.equal(f.calls.length, 1);
    if (mode === '超时') {
      await f.review(true);
      assert.equal(await refillDiamonds(f), null);
      assert.equal(f.gold, 2913);
    }
  }
});
