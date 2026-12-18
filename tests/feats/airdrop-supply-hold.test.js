import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WITHHOLD_MODULE_IDS,
  shouldAccelerate,
  shouldWithdrawMarch,
  shouldHoldModules,
} from '../../extension/src/feats/activity/airdrop-supply/hold.js';

test('空投自动撤队：只撤非6级采集/打野/集结，保留6级田、空投队和其他活动队', () => {
  assert.deepEqual(WITHHOLD_MODULE_IDS, ['autoFarm', 'autoHunt', 'allianceRally']);
  const march = (id, type, extra = {}) => ({
    id,
    type,
    isOccupying: true,
    target: { targetType: 4, ...extra },
  });
  // 撤：普通资源田、机械田、打野单打/五连、集结相关
  for (const m of [
    march('1', 3),
    march('2', 26),
    march('3', 5),
    march('4', 42),
    march('5', 8),
    march('6', 9),
    march('7', 10),
  ]) {
    assert.equal(shouldWithdrawMarch(m), true, m.id);
  }
  // 不撤：6级遗迹田、空投队、氧矿/发射井/寻宝等、返程/到家
  assert.equal(shouldWithdrawMarch(march('r', 3, { targetType: 38 })), false);
  assert.equal(shouldWithdrawMarch(march('a', 20)), false);
  assert.equal(shouldWithdrawMarch(march('x', 35)), false);
  assert.equal(shouldWithdrawMarch(march('y', 180)), false);
  assert.equal(shouldWithdrawMarch({ ...march('z', 3), isOccupying: false }), false);
  assert.equal(shouldWithdrawMarch(null), false);
});

test('空投活动锁定：有可处理候选且启用档位未打满才保持，次数满/无点/未就绪/关闭即释放', () => {
  const settings = [
    { active: true, count: 2 },
    { active: false, count: 1 },
  ];
  const counts = { normal: 0, gold: 0 };
  const points = [{ id: 'p1', state: 0, item: 20, point: 1 }];
  const base = {
    autoWithdraw: true,
    windowActive: true,
    snapshotReady: true,
    settings,
    counts,
    points,
    handledIds: new Set(),
  };
  assert.equal(shouldHoldModules(base), true);
  // 未勾选自动撤队
  assert.equal(shouldHoldModules({ ...base, autoWithdraw: false }), false);
  // 不在活动窗
  assert.equal(shouldHoldModules({ ...base, windowActive: false }), false);
  // 首拍快照未就绪
  assert.equal(shouldHoldModules({ ...base, snapshotReady: false }), false);
  // 普通次数打满（金色未启用）
  assert.equal(shouldHoldModules({ ...base, counts: { normal: 2, gold: 0 } }), false);
  // 没有该档候选（state!=0 / 已被处理）
  assert.equal(
    shouldHoldModules({ ...base, points: [{ id: 'p1', state: 1, item: 20, point: 1 }] }),
    false,
  );
  assert.equal(shouldHoldModules({ ...base, handledIds: new Set(['p1']) }), false);
  // 金色启用且未满时严格优先金色；场上只有普通点 → 当前无满足条件的金点
  assert.equal(
    shouldHoldModules({
      ...base,
      settings: [
        { active: true, count: 2 },
        { active: true, count: 1 },
      ],
      points: [{ id: 'n1', state: 0, item: 20, point: 1 }],
    }),
    false,
  );
});

test('空投加速策略：旧开关不启用加速，有效策略仍需目标秒数和到达时间', () => {
  assert.equal(shouldAccelerate({ useAccel: false }, 30, 120), false);
  assert.equal(shouldAccelerate({ useAccel: true }, 30, 120), false);
  assert.equal(shouldAccelerate({ accelMode: 0 }, 30, 120), false);
  for (const accelMode of [1, 2]) {
    assert.equal(shouldAccelerate({ accelMode }, 30, 120), true);
    assert.equal(shouldAccelerate({ accelMode }, 0, 120), false);
    assert.equal(shouldAccelerate({ accelMode }, 30, 0), false);
  }
  assert.equal(shouldAccelerate(null, 30, 120), false);
});
