import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executePreparedAttack } from '../../extension/src/feats/player/source-of-war/loadout.js';

function setup(ret) {
  const order = [];
  const coordinator = {
    async prepare() { order.push('prepare'); return { confirmed: true, txId: 'tx1' }; },
    async rollback(txId) { order.push('rollback:' + txId); return { confirmed: true }; },
    async commit(txId, marchId) { order.push('commit:' + txId + ':' + marchId); return { ok: true, confirmed: true }; },
  };
  return {
    order,
    coordinator,
    deps: {
      coordinator,
      async send() { order.push('902'); return ret; },
      async resolveMarchId() { order.push('bind'); return 'm1'; },
      onCommitted() { order.push('count'); },
    },
  };
}

test('战争之源攻击顺序：prepare 完成后才发 902，成功绑定后 commit 再计数', async () => {
  const f = setup({ ok: true });
  const result = await executePreparedAttack(f.deps, {});
  assert.equal(result.status, 'accepted');
  assert.deepEqual(f.order, ['prepare', '902', 'bind', 'commit:tx1:m1', 'count']);
});

test('战争之源攻击顺序：902 拒绝后 rollback，禁止绑定、commit 和计数', async () => {
  const f = setup({ ok: false, code: 1 });
  const result = await executePreparedAttack(f.deps, {});
  assert.equal(result.status, 'rejected');
  assert.deepEqual(f.order, ['prepare', '902', 'rollback:tx1']);
});

test('战争之源攻击顺序：prepare 失败时不发 902', async () => {
  const f = setup({ ok: true });
  f.coordinator.prepare = async function () { f.order.push('prepare'); return { confirmed: false }; };
  const result = await executePreparedAttack(f.deps, {});
  assert.equal(result.status, 'prepare-failed');
  assert.deepEqual(f.order, ['prepare']);
});
