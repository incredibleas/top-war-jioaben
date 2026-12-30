// 联盟集结 · 集结队伍上限账本单测（纯内存账本，注入假时钟）。
// 口径：只计 marchType 8/9/10 且非 RETURNING(3)/ARRIVED_HOME(4)；上限 0=不限；
//   发送前原子预占防并发超限；返程/到家释放；120s 权威对账节流 + 单飞。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { createTeamLedger, RECONCILE_INTERVAL_MS } =
  await import('../../extension/src/feats/alliance/alliance-rally/team-ledger.js');

/** 假时钟夹具 */
function mk() {
  let t = 10_000;
  const ledger = createTeamLedger({ now: () => t });
  return {
    ledger,
    now: () => t,
    advance(ms) {
      t += ms;
    },
  };
}

const m = (id, type, state) => ({ id: String(id), type, state });

test('seed 只统计集结类型 8/9/10 且排除返程(3)/到家(4)', () => {
  const { ledger } = mk();
  ledger.seed([
    m('a', 8, 1),
    m('b', 9, 1),
    m('c', 10, 2),
    m('d', 9, 3), // 返程不计
    m('e', 8, 4), // 到家不计
    m('f', 3, 1), // 采集
    m('g', 13, 1), // 攻打
    { id: 'h', type: 9, state: 0 }, // INIT 也算占位
  ]);
  assert.equal(ledger.isSeeded(), true);
  assert.equal(ledger.activeCount(), 4);
  assert.equal(ledger.has('a'), true);
  assert.equal(ledger.has('b'), true);
  assert.equal(ledger.has('c'), true);
  assert.equal(ledger.has('d'), false);
  assert.equal(ledger.has('e'), false);
  assert.equal(ledger.has('h'), true);
  // 再次 seed 自动清幽灵
  ledger.seed([m('x', 9, 1)]);
  assert.equal(ledger.activeCount(), 1);
  assert.equal(ledger.has('x'), true);
  assert.equal(ledger.has('a'), false);
});

test('ingest：10019 实时维护，状态变化 upsert，返程/到家删除，非集结类型忽略', () => {
  const { ledger } = mk();
  assert.equal(ledger.ingest(m('1', 9, 1)), true);
  assert.equal(ledger.total(), 1);
  assert.equal(ledger.ingest(m('1', 9, 1)), false, '同态重复推送不改账本');
  assert.equal(ledger.ingest(m('1', 9, 2)), true, '状态推进仍占位');
  assert.equal(ledger.total(), 1);
  assert.equal(ledger.ingest(m('1', 9, 3)), true, '返程释放');
  assert.equal(ledger.total(), 0);
  assert.equal(ledger.ingest(m('1', 9, 3)), false, '未见过的返程推送无变化');
  assert.equal(ledger.ingest(m('2', 8, 1)), true);
  assert.equal(ledger.ingest(m('2', 8, 4)), true, '到家释放');
  assert.equal(ledger.total(), 0);
  assert.equal(ledger.ingest(m('3', 13, 1)), false);
  assert.equal(ledger.ingest({ id: '', type: 9, state: 1 }), false);
  assert.equal(ledger.ingest(null), false);
});

test('上限判定：0=不限；正数按 active+reserved 与 limit 比较', () => {
  const { ledger } = mk();
  ledger.seed([m('a', 9, 1), m('b', 9, 1)]);
  assert.equal(ledger.canAccept(0), true);
  assert.equal(ledger.canAccept(-3), true);
  assert.equal(ledger.canAccept(2), false);
  assert.equal(ledger.canAccept(3), true);
  ledger.ingest(m('a', 9, 4));
  assert.equal(ledger.canAccept(2), true);
});

test('tryReserve 原子预占：并发只放行剩余名额，release 幂等不泄漏', () => {
  const { ledger } = mk();
  ledger.seed([m('a', 9, 1)]);
  const t1 = ledger.tryReserve(2);
  assert.ok(t1);
  assert.equal(t1.counted, true);
  assert.equal(ledger.reservedCount(), 1);
  assert.equal(ledger.tryReserve(2), null, '最后一个名额被预占后拒绝');
  assert.equal(ledger.canAccept(2), false);

  assert.equal(ledger.releaseReservation(t1), true);
  assert.equal(ledger.reservedCount(), 0);
  assert.equal(ledger.releaseReservation(t1), false, '重复 release 不重复扣减');
  assert.equal(ledger.reservedCount(), 0);
  const t2 = ledger.tryReserve(2);
  assert.ok(t2);
  assert.equal(ledger.total(), 2);
});

test('上限 0 时不计数：tryReserve 发不计数票据，不改 reserved', () => {
  const { ledger } = mk();
  ledger.seed([m('a', 9, 1), m('b', 9, 1), m('c', 9, 1)]);
  const t = ledger.tryReserve(0);
  assert.ok(t);
  assert.equal(t.counted, false);
  assert.equal(ledger.reservedCount(), 0);
  assert.equal(ledger.canAccept(0), true);
  ledger.releaseReservation(t);
  assert.equal(ledger.reservedCount(), 0);
});

test('commitReservation：成功带 marchInfo 转正（total 不变）；无 marchInfo 释放；幂等', () => {
  const { ledger } = mk();
  ledger.seed([m('a', 9, 1)]);
  const t1 = ledger.tryReserve(2);
  assert.equal(ledger.total(), 2);
  ledger.commitReservation(t1, m('new1', 9, 1));
  assert.equal(ledger.reservedCount(), 0);
  assert.equal(ledger.activeCount(), 2);
  assert.equal(ledger.total(), 2, '预占转正 total 保持');
  assert.equal(ledger.ingest(m('new1', 9, 1)), false, '随后 10019 重复入账幂等');

  const t2 = ledger.tryReserve(3);
  assert.equal(ledger.reservedCount(), 1);
  ledger.commitReservation(t2, null);
  assert.equal(ledger.reservedCount(), 0);
  assert.equal(ledger.activeCount(), 2);
  ledger.commitReservation(t2, m('ignored', 9, 1));
  assert.equal(ledger.has('ignored'), false, '已结算票据不能二次生效');
});

test('权威对账：单飞 + 120s 节流；force 绕过间隔；失败保留账本', () => {
  const { ledger, advance } = mk();
  assert.equal(ledger.beginAuth(false), true, '首次无历史可读');
  assert.equal(ledger.beginAuth(true), false, '在飞时单飞');
  const seeded = ledger.endAuth(true, [m('a', 9, 1), m('b', 3, 1)]);
  assert.equal(seeded, true);
  assert.equal(ledger.isSeeded(), true);
  assert.equal(ledger.activeCount(), 1);

  // 120s 内非 force 被节流；force 可立即播种
  advance(RECONCILE_INTERVAL_MS - 1);
  assert.equal(ledger.beginAuth(false), false);
  assert.equal(ledger.beginAuth(true), true);
  assert.equal(ledger.endAuth(false), false, '读失败不覆写账本');
  assert.equal(ledger.activeCount(), 1, '失败保留旧账本（fail-open 不误清）');

  // 失败也推进 lastAuthAt：重新从失败时刻计时 120s
  advance(RECONCILE_INTERVAL_MS - 1);
  assert.equal(ledger.beginAuth(false), false);
  advance(1);
  assert.equal(ledger.beginAuth(false), true);
  assert.equal(ledger.endAuth(true, []), true);
  assert.equal(ledger.activeCount(), 0, '成功 seed 全量替换（清幽灵）');
});

test('两实例状态互不共享', () => {
  const a = createTeamLedger({ now: () => 1 });
  const b = createTeamLedger({ now: () => 1 });
  a.seed([m('1', 9, 1)]);
  assert.equal(a.activeCount(), 1);
  assert.equal(b.activeCount(), 0);
  assert.equal(b.isSeeded(), false);
});
