import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LOADOUT_STATE_NAME,
  createLoadoutCoordinator,
} from '../../extension/src/feats/player/source-of-war/loadout.js';

function fixture(options = {}) {
  const disk = options.disk || {};
  const heroState = options.heroState || { 1: 1, 2: 2, 3: 1 };
  let component = options.component == null ? 0 : options.component;
  const events = [];
  let marches = options.marches || [];
  let failHero = options.failHero || null;
  let failComponentRestore = options.failComponentRestore || 0;
  const coordinator = createLoadoutCoordinator({
    storage: {
      async get(name) { return disk[name]; },
      async set(name, value) { disk[name] = structuredClone(value); },
    },
    heroes: {
      current(id) { return heroState[id] == null ? null : heroState[id]; },
      async switchTo(id, index) {
        events.push('hero:' + id + ':' + index);
        if (failHero && failHero(id, index)) return { confirmed: false };
        heroState[id] = index;
        return { confirmed: true };
      },
    },
    components: {
      async readCurrent() { events.push('component:read'); return { confirmed: true, index: component }; },
      async switchTo(index) {
        events.push('component:' + index);
        if (index === 0 && failComponentRestore > 0) {
          failComponentRestore--;
          return { confirmed: false };
        }
        component = index;
        return { confirmed: true, index: index };
      },
    },
    async listMarches() { return marches; },
    now: (() => { let value = 100; return () => ++value; })(),
  });
  return {
    coordinator,
    disk,
    heroState,
    events,
    component: () => component,
    setMarches(value) { marches = value; },
  };
}

function prep(coordinator, heroList, componentIndex = 1) {
  return coordinator.prepare({
    heroList,
    componentIndex,
    target: { x: 7, y: 8 },
    marchType: 298,
    beforeIds: [],
  });
}

test('战争之源配装：单队提交后仅匹配 marchId 回城才恢复原英雄组和部件套', async () => {
  const f = fixture();
  const prepared = await prep(f.coordinator, [1, 2]);
  assert.equal(prepared.confirmed, true);
  assert.deepEqual(f.heroState, { 1: 2, 2: 2, 3: 1 });
  assert.equal(f.component(), 1);
  await f.coordinator.commit(prepared.txId, 9007199254740993123n);
  assert.equal((await f.coordinator.onHomeReturn('other')).status, 'untracked');
  const released = await f.coordinator.onHomeReturn('9007199254740993123');
  assert.equal(released.confirmed, true);
  assert.deepEqual(f.heroState, { 1: 1, 2: 2, 3: 1 });
  assert.equal(f.component(), 0);
  assert.deepEqual(f.disk[LOADOUT_STATE_NAME].leases, {});
});

test('战争之源配装：重叠队列共享英雄引用，配置变化只影响下个 epoch', async () => {
  const f = fixture();
  const a = await prep(f.coordinator, [1, 2], 1);
  await f.coordinator.commit(a.txId, 'm1');
  const b = await prep(f.coordinator, [2, 3], 3);
  await f.coordinator.commit(b.txId, 'm2');
  assert.equal(b.targetComponent, 1, '当前 epoch 继续复用第一队目标套装');
  assert.equal(f.component(), 1);

  await f.coordinator.onHomeReturn('m1');
  assert.equal(f.heroState[1], 1);
  assert.equal(f.heroState[2], 2, '共享英雄仍有第二队引用，不提前恢复');
  assert.equal(f.component(), 1, '非最后一队回城不恢复全局部件');

  await f.coordinator.onHomeReturn('m2');
  assert.equal(f.heroState[2], 2);
  assert.equal(f.heroState[3], 1);
  assert.equal(f.component(), 0);

  const c = await prep(f.coordinator, [1], 3);
  assert.equal(c.targetComponent, 3, '上一 epoch 结束后才采用新配置');
});

test('战争之源配装：部分英雄切换失败会回滚，不形成租约', async () => {
  const f = fixture({
    heroState: { 1: 1, 2: 1, 3: 1 },
    failHero: (id, index) => id === 2 && index === 2,
  });
  const result = await prep(f.coordinator, [1, 2]);
  assert.equal(result.confirmed, false);
  assert.equal(result.status, 'hero-switch-failed');
  assert.equal(f.heroState[1], 1);
  assert.deepEqual(f.disk[LOADOUT_STATE_NAME].preparations, {});
  assert.deepEqual(f.disk[LOADOUT_STATE_NAME].heroes, {});
});

test('战争之源配装：重载后 856 有租约则保留，确认消失才恢复', async () => {
  const first = fixture();
  const p = await prep(first.coordinator, [1]);
  await first.coordinator.commit(p.txId, 'm1');
  const second = fixture({
    disk: first.disk,
    heroState: first.heroState,
    component: first.component(),
    marches: [{ id: 'm1', type: 298, target: { x: 7, y: 8 }, heroIds: [1] }],
  });
  assert.equal((await second.coordinator.reconcile()).released, 0);
  assert.equal(second.heroState[1], 2);
  second.setMarches([]);
  assert.equal((await second.coordinator.reconcile()).released, 1);
  assert.equal(second.heroState[1], 1);
  assert.equal(second.component(), 0);
});

test('战争之源配装：恢复失败保留租约并可由 reconcile 重试', async () => {
  const f = fixture({ failComponentRestore: 1 });
  const p = await prep(f.coordinator, [1]);
  await f.coordinator.commit(p.txId, 'm1');
  const first = await f.coordinator.onHomeReturn('m1');
  assert.equal(first.confirmed, false);
  assert.equal(f.disk[LOADOUT_STATE_NAME].leases.m1.releasePending, true);
  const blocked = await prep(f.coordinator, [3]);
  assert.equal(blocked.status, 'restore-pending');
  f.setMarches([]);
  const retried = await f.coordinator.reconcile();
  assert.equal(retried.pending, 0);
  assert.equal(f.component(), 0);
  assert.deepEqual(f.disk[LOADOUT_STATE_NAME].leases, {});
});

test('战争之源配装：无法唯一绑定时持有 preparation，后续 reconcile 唯一匹配后绑定', async () => {
  const f = fixture();
  const p = await prep(f.coordinator, [1]);
  const pending = await f.coordinator.commit(p.txId, null);
  assert.equal(pending.status, 'binding-pending');
  f.setMarches([{ id: 123, type: 298, target: { x: 7, y: 8 }, heroIds: [1] }]);
  const result = await f.coordinator.reconcile();
  assert.equal(result.bound, 1);
  assert.ok(f.disk[LOADOUT_STATE_NAME].leases['123']);
});
