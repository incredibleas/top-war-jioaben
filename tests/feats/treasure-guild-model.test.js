// 寻宝行会纯模型回归：锁定高级品质、严格 ID/坐标解析、902 外形、日限与重复行军判据。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import * as model from '../../extension/src/feats/alliance/treasure-guild/model.js';
import {
  DAILY_LIMIT,
  HIGH_QUALITY,
  TREASURE_MARCH_TYPE,
  TREASURE_POINT_TYPE,
} from '../../extension/src/feats/alliance/treasure-guild/constants.js';

const NOW = 1794585600;

/** 把 game 坐标按服务端 point id 规则编码。 */
function pointId(x, y) {
  return 1 + y * 512 + Math.floor(x / 2) + (y & 1);
}

/** 构造一条未来到期的高级守卫消息。 */
function message(id, x, y, quality = HIGH_QUALITY) {
  return {
    id,
    type: 2,
    endTime: NOW + 600,
    data: JSON.stringify({ quality, bossPt: pointId(x, y) }),
  };
}

test('地图实体只放行 pointType=32、quality=2、合法 id 与坐标', () => {
  const high = {
    id: '3001',
    pointType: TREASURE_POINT_TYPE,
    x: 100,
    y: 200,
    tmwb: { id: '9007199254740993', quality: '2', power: 1e12 },
  };
  assert.deepEqual(model.parseGuardPoint(high), {
    id: '9007199254740993',
    x: 100,
    y: 200,
    quality: 2,
    pointId: '3001',
  });
  const { tmwb, ...shell } = high;
  for (const wrapped of [
    { ...shell, m: { tmwb } },
    { ...shell, extData: { tmwb } },
    { ...shell, m: { extData: { tmwb } } },
  ]) {
    assert.deepEqual(model.parseGuardPoint(wrapped), model.parseGuardPoint(high));
  }
  for (const bad of [
    null,
    {},
    { ...high, pointType: 31 },
    { ...high, pointType: '32.5' },
    { ...high, tmwb: null },
    { ...high, tmwb: { id: '1', quality: 1 } },
    { ...high, tmwb: { id: '1', quality: true } },
    { ...high, tmwb: { id: '', quality: 2 } },
    { ...high, tmwb: { id: Number.MAX_SAFE_INTEGER + 1, quality: 2 } },
    { ...high, x: -1 },
    { ...high, x: 816 },
    { ...high, y: 952 },
    { ...high, x: 1.5 },
    { ...high, y: {} },
  ]) {
    assert.equal(model.parseGuardPoint(bad), null);
  }
});

test('服务端 point id 解码覆盖奇偶行并拒绝越界、浮点与不安全整数', () => {
  assert.deepEqual(model.decodeServerPointId(1), { x: 0, y: 0 });
  assert.deepEqual(model.decodeServerPointId(2), { x: 2, y: 0 });
  assert.deepEqual(model.decodeServerPointId(513), { x: 1, y: 1 });
  assert.deepEqual(model.decodeServerPointId(514), { x: 3, y: 1 });
  assert.deepEqual(model.decodeServerPointId('101'), { x: 200, y: 0 });
  for (const bad of [0, -1, 1.5, true, '', {}, [], Number.MAX_SAFE_INTEGER + 1, 0x7fffffff]) {
    assert.equal(model.decodeServerPointId(bad), null);
  }
});

test('1680 合并 self/other 消息，仅保留未过期高级守卫', () => {
  const outer = {
    selfDataList: [message('self', 10, 20), message('low', 20, 30, 1)],
    otherDataList: [message('9007199254740993', 40, 50), message('expired', 60, 70)],
    lastOtherDataId: '9007199254740993',
  };
  outer.otherDataList[1].endTime = NOW;
  outer.otherDataList.push({
    id: 'bad-json',
    type: 2,
    endTime: NOW + 1,
    data: '{bad',
  });
  const parsed = model.parseBossMessages(outer, NOW);
  assert.deepEqual(
    parsed.map((item) => [item.messageId, item.x, item.y]),
    [
      ['self', 10, 20],
      ['9007199254740993', 40, 50],
    ],
  );
  assert.equal(model.nextMessageCursor(outer), 'bad-json');
  assert.equal(
    model.nextMessageCursor({
      ...outer,
      otherDataList: [message('9007199254740993', 40, 50)],
      lastOtherDataId: 'not-the-request-cursor',
    }),
    '9007199254740993',
  );
  assert.equal(model.nextMessageCursor({ lastOtherDataId: 'orphan' }), '');
  assert.equal(model.nextMessageCursor({ otherDataList: [] }), '');
  assert.deepEqual(model.parseBossMessages(null, NOW), []);
});

test('10725/10726 单条消息与 1680 共用严格品质和 bossPt 校验', () => {
  assert.equal(model.parseBossMessagePush(message('push', 8, 10), NOW).length, 1);
  assert.equal(model.parseBossMessagePush(message('push-low', 8, 10, 0), NOW).length, 0);
  const bad = message('bad-point', 8, 10);
  bad.data = JSON.stringify({ quality: 2, bossPt: { _low: 1, _high: 0 } });
  assert.equal(model.parseBossMessagePush(bad, NOW).length, 0);
});

test('10018 pointInfos 批量提取高级实体并丢弃畸形项', () => {
  const valid = {
    id: '3001',
    pointType: 32,
    x: 3,
    y: 4,
    tmwb: { id: 'guard-1', quality: 2 },
  };
  assert.deepEqual(model.parseTilePush({ pointInfos: [valid, { ...valid, tmwb: null }] }), [
    { id: 'guard-1', x: 3, y: 4, quality: 2, pointId: '3001', key: '3:4' },
  ]);
  assert.deepEqual(
    model.parseTilePush(
      {
        pointInfos: [
          { ...valid, k: 77 },
          { ...valid, id: '3002', k: 88 },
        ],
      },
      77,
    ),
    [{ id: 'guard-1', x: 3, y: 4, quality: 2, pointId: '3001', key: '3:4' }],
  );
  assert.deepEqual(model.parseTilePush('bad'), []);
  assert.deepEqual(model.parseTilePush({ pointInfos: {} }), []);
});

test('预设队列保序去重，只接受 1..8 的安全整数', () => {
  assert.deepEqual(model.normalizePresets([3, '1', 3, 8, 0, 9, true, 1.5, '02', {}]), [3, 1, 8, 2]);
  assert.deepEqual(model.normalizePresets('1,2'), []);
  assert.equal(model.stringId('9007199254740993'), '9007199254740993');
  assert.equal(model.stringId(12), '12');
  assert.equal(model.stringId(Number.MAX_SAFE_INTEGER + 1), '');
});

test('日限必须服务器计数可读，并取本地/服务器较大值', () => {
  assert.equal(model.parseAttackCount({ tmwbhrrn: '7' }), 7);
  for (const bad of [null, {}, { tmwbhrrn: -1 }, { tmwbhrrn: true }, { tmwbhrrn: 1.5 }]) {
    assert.equal(model.parseAttackCount(bad), null);
  }
  assert.equal(model.withinDailyLimit(0, null, DAILY_LIMIT), false);
  assert.equal(model.withinDailyLimit(19, 18, DAILY_LIMIT), true);
  assert.equal(model.withinDailyLimit(20, 0, DAILY_LIMIT), false);
  assert.equal(model.withinDailyLimit(0, 20, DAILY_LIMIT), false);
  assert.equal(model.withinDailyLimit(0, 21, DAILY_LIMIT), false);
});

test('重复 36 型行军按本人+目标坐标拦截，忽略其他人和返程状态', () => {
  const mine = { marchInfo: { marchType: 36, uid: '100', state: 1, target: { tx: 8, ty: 9 } } };
  assert.equal(model.hasTreasureMarch([mine], 8, 9, '100'), true);
  assert.equal(model.hasTreasureMarch([mine], 7, 9, '100'), false);
  assert.equal(model.hasTreasureMarch([mine], 8, 9, '200'), false);
  assert.equal(
    model.hasTreasureMarch([{ ...mine, marchInfo: { ...mine.marchInfo, uid: '' } }], 8, 9, ''),
    true,
  );
  for (const state of [3, 4]) {
    assert.equal(
      model.hasTreasureMarch([{ ...mine, marchInfo: { ...mine.marchInfo, state } }], 8, 9, '100'),
      false,
    );
  }
  assert.equal(
    model.hasTreasureMarch([{ marchType: 35, target_tx: 8, target_ty: 9 }], 8, 9, '100'),
    false,
  );
  assert.equal(
    model.hasTreasureMarch(
      [{ marchType: 36, uid: '100', marchState: 1, target_tx: 8, target_ty: 9 }],
      8,
      9,
      '100',
    ),
    true,
  );
  assert.equal(
    model.hasTreasureMarch(
      [{ marchType: 36, uid: '100', state: 12, target_tx: 8, target_ty: 9 }],
      8,
      9,
      '100',
    ),
    true,
  );
});

test('902 逐键复刻宝藏出征载荷，不夹带客户端 battle 字段', () => {
  const plan = {
    armyListNew: [{ id: 1, num: 100 }],
    heroList: [{ id: 2 }],
    trapList: [],
    formationV2: 7,
    extraArmy: { 1001: 1 },
  };
  assert.deepEqual(model.buildAttackBody({ x: 8, y: 9 }, plan), {
    marchType: TREASURE_MARCH_TYPE,
    x: 8,
    y: 9,
    armyList: plan.armyListNew,
    armyListNew: plan.armyListNew,
    heroList: plan.heroList,
    trapList: [],
    break: 0,
    formation: 0,
    formationV2: 7,
    extraArmy: { 1001: 1 },
    ext: { autoRH: 1 },
  });
});

test('仅成功或已上线的结果不明请求保留攻击额度，明确拒绝不占次数', () => {
  assert.equal(model.shouldCountAttack({ ok: true, code: 0 }), true);
  assert.equal(model.shouldCountAttack({ ok: false, code: 1001 }), false);
  assert.equal(model.shouldCountAttack({ ok: false, code: -1 }), false);
  assert.equal(model.shouldCountAttack({ ok: false, code: -1 }, true), true);
  assert.equal(model.shouldCountAttack(null), true);
  assert.equal(model.shouldCountAttack({ ok: false }), true);
});
