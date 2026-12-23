import test from 'node:test';
import assert from 'node:assert/strict';
import { preBossShopDue } from '../../extension/src/feats/activity/secret-realm/pilot-select.js';
import { matchStages, PLANS } from '../../extension/src/feats/activity/secret-realm/plans.js';
import { BOSS_REGION_CONQUEROR } from '../../extension/src/feats/activity/secret-realm/constants.js';

const opensAt = 1700002000000;
const due = (left, overrides = {}) =>
  preBossShopDue({
    goal: 'rank',
    now: opensAt - left,
    opensAt,
    supply: { sausageHave: 0, sausageTarget: 10, canSausage: true },
    pos: { x: 203, y: 203 },
    ...overrides,
  });

test('大 BOSS 商店保底仅限排名和全程，窗口为 (2,5] 分钟', () => {
  for (const goal of ['rank', 'full']) {
    assert.equal(due(300001, { goal }), false);
    assert.equal(due(300000, { goal }), true);
    assert.equal(due(120001, { goal }), true);
    assert.equal(due(120000, { goal }), false);
    assert.equal(due(0, { goal }), false);
  }
  for (const goal of ['low', undefined]) assert.equal(due(200000, { goal }), false);
  assert.equal(due(200000, { opensAt: 0 }), false);
  assert.equal(due(200000, { pos: { x: 175, y: 177 } }), false);
  assert.equal(due(200000, { region: 1 }), false);
  assert.equal(due(200000, { region: BOSS_REGION_CONQUEROR, pos: null }), true);
});

test('早期到店、改道停靠都不代替补给，按实时缺口和购买能力决定', () => {
  for (const stoppedAt of [opensAt - 600001, opensAt - 240000]) {
    const supply = { sausageHave: 9, sausageTarget: 10, canSausage: false };
    assert.equal(due(240000, { stoppedAt, supply }), false);
    supply.canSausage = true;
    assert.equal(due(240000, { stoppedAt, supply }), true);
    supply.sausageHave = 10;
    assert.equal(due(240000, { stoppedAt, supply }), false);
  }
  assert.equal(due(240000, { supply: undefined }), false);
});

test('保底独占日常链，交战、投喂和上台仍优先', () => {
  const ids = (ctx) =>
    matchStages(PLANS.default, {
      teamType: 1,
      shopWhy: 'preBoss',
      marchPolicy: 2,
      beastPolicy: 1,
      ...ctx,
    }).map((s) => s.id);
  assert.deepEqual(ids({}), ['shopStage']);
  for (const shopWhy of ['stage', 'postBoss']) {
    assert.deepEqual(ids({ teamType: 2, shopWhy, bossMode: 'prepare' }), ['shopStage']);
    assert.deepEqual(ids({ teamType: 2, shopWhy, bossMode: 'open' }), ['bossPlaneOpen']);
    assert.deepEqual(ids({ teamType: 2, shopWhy, bossFeeding: true }), ['bossWait']);
    assert.equal(ids({ teamType: 2, shopWhy, bossMode: 'lead' })[0], 'bossPlaneLead');
  }
  assert.deepEqual(ids({ teamType: 2, bossMode: 'prepare' }), ['shopStage']);
  assert.deepEqual(ids({ bossMode: 'open' }), ['bossPlaneOpen']);
  assert.deepEqual(ids({ bossFeeding: true }), ['bossWait']);
  assert.equal(ids({ bossMode: 'lead' })[0], 'bossPlaneLead');
  assert.equal(ids({ bossMode: 'lead' }).includes('shopStage'), false);
  assert.equal(ids({ teamType: 0 }).includes('shopStage'), false);
});
