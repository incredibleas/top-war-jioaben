import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AIRDROP_EXCHANGE_IDS,
  activeExchangeOrder,
  parseAirdropActivity,
  parseNeedList,
  exchangeStep,
  resolveRewardWindow,
} from '../../extension/src/feats/activity/airdrop-supply/reward.js';

test('空投活动快照：解析 11 行商城与空投币', () => {
  const act = {
    id: 58,
    showUiType: 'ActivityAirDrop',
    delete_activity_item: '4400019',
    begintime: 1797436800,
    endtime: 1797609599,
    atarget: [
      { id: 101, index: 1, num: 0, state: 0, rewardXml: { item: '2100005', num: '1' } },
      { id: 110, index: 11, num: 1, state: 0, rewardXml: { item: '1800001', num: '1' } },
    ],
  };
  const p = parseAirdropActivity(act);
  assert.equal(p.aid, 58);
  assert.equal(p.currency, 4400019);
  assert.equal(p.end, 1797609599);
  assert.equal(p.rows.length, 2);
  assert.deepEqual(p.rows[0], {
    tid: 101,
    index: 1,
    num: 0,
    state: 0,
    rewardItem: 2100005,
    rewardNum: 1,
  });
  assert.equal(parseAirdropActivity({ id: 58, showUiType: 'Other' }), null);
});

test('空投兑换优先级：sortlist 去未勾选/重复并保留拖拽顺序', () => {
  assert.deepEqual(activeExchangeOrder([110, 101, 102, 101, 103], [101, 103]), [110, 102]);
  assert.deepEqual(activeExchangeOrder(undefined, [101]), []);
  assert.equal(AIRDROP_EXCHANGE_IDS.length, 11);
});

test('空投兑换计划：CONVERT 的 times/needItem 与每日 num/余额共同决定数量', () => {
  const need = parseNeedList('4400019|240');
  assert.deepEqual(need, [{ id: '4400019', count: 240 }]);
  assert.deepEqual(parseNeedList(''), []);

  const row = { id: 110, num: 0, state: 0 };
  // 行110实证：needItem 4400019|1，times=1，余额2099 → 只能兑1次
  const step = exchangeStep(row, { times: 1, needItem: '4400019|1' }, { 4400019: 2099 }, 0);
  assert.equal(step.tid, 110);
  assert.equal(step.limit, 1);
  assert.equal(step.remaining, 1);
  assert.equal(step.num, 1);

  // 已兑满/快照与本地累计取大后不再兑换
  assert.equal(exchangeStep(row, { times: 1, needItem: '4400019|1' }, { 4400019: 2099 }, 1), null);
  // 余额不足：计划 0 次（调用方不发送 860）
  const poor = exchangeStep(
    { id: 101, num: 0, state: 0 },
    { times: 1, needItem: '4400019|2410' },
    { 4400019: 2000 },
    0,
  );
  assert.equal(poor.num, 0);
  assert.equal(poor.remaining, 1);
  // state 非 0 / times 非法 / 消耗为空均不兑
  assert.equal(
    exchangeStep({ id: 101, num: 0, state: 1 }, { times: 1, needItem: '4400019|1' }, {}, 0),
    null,
  );
  assert.equal(exchangeStep(row, { times: 0, needItem: '4400019|1' }, { 4400019: 9 }, 0), null);
  assert.equal(exchangeStep(row, { times: 1, needItem: '' }, { 4400019: 9 }, 0), null);
});

const today = 1797523200000;
const yesterday = today - 86400000;
const midnight = today / 1000;
const base = {
  today,
  now: midnight + 36000,
  actStart: midnight - 172800,
  actEnd: midnight + 86400,
};
const end = midnight + 32000;
const prevEnd = midnight - 4200;

test('空投窗口：仅有商城、窗口不完整或归属日超出今昨两天均不处理', () => {
  assert.equal(resolveRewardWindow({ ...base, now: midnight + 1 }), null);
  assert.equal(resolveRewardWindow({ ...base, now: base.actEnd - 1 }), null);
  assert.equal(resolveRewardWindow({ ...base, obsDay: today, stateEnd: prevEnd }), null);
  assert.equal(
    resolveRewardWindow({
      ...base,
      obsDay: today + 86400000,
      obsEnd: end,
      stateDay: yesterday - 86400000,
      stateEnd: prevEnd - 86400,
    }),
    null,
  );
});

test('空投窗口：跨午夜可补昨天真实窗口，最新日优先，同日观测优先', () => {
  const state = { stateDay: yesterday, stateEnd: prevEnd };
  const obs = { obsDay: yesterday, obsEnd: prevEnd + 60 };
  assert.deepEqual(resolveRewardWindow({ ...base, ...state, now: midnight }), {
    day: yesterday,
    end: prevEnd,
    source: 'state',
  });
  assert.deepEqual(resolveRewardWindow({ ...base, ...state, ...obs, now: base.actEnd - 1 }), {
    day: yesterday,
    end: obs.obsEnd,
    source: 'observed',
  });
  assert.deepEqual(resolveRewardWindow({ ...base, ...obs, stateDay: today, stateEnd: end }), {
    day: today,
    end,
    source: 'state',
  });
  assert.deepEqual(resolveRewardWindow({ ...base, ...state, obsDay: today, obsEnd: end }), {
    day: today,
    end,
    source: 'observed',
  });
});

test('空投窗口：今日窗口未结束，不回退到昨天或同日旧记录', () => {
  const waiting = { ...base, obsDay: today, obsEnd: base.now + 1 };
  assert.equal(resolveRewardWindow({ ...waiting, stateDay: yesterday, stateEnd: prevEnd }), null);
  assert.equal(resolveRewardWindow({ ...waiting, stateDay: today, stateEnd: end }), null);
  assert.equal(
    resolveRewardWindow({
      ...base,
      obsDay: yesterday,
      obsEnd: prevEnd,
      stateDay: today,
      stateEnd: base.now + 1,
    }),
    null,
  );
});

test('空投窗口：商城起止必需，允许商城开始和窗口结束的等号，不含商城结束时刻', () => {
  const input = { ...base, obsDay: today, obsEnd: end };
  assert.deepEqual(resolveRewardWindow({ ...input, actStart: end, now: end }), {
    day: today,
    end,
    source: 'observed',
  });
  for (const actStart of [undefined, 0, -1, end + 1]) {
    assert.equal(resolveRewardWindow({ ...input, actStart }), null);
  }
  for (const actEnd of [undefined, 0, base.now, base.now - 1]) {
    assert.equal(resolveRewardWindow({ ...input, actEnd }), null);
  }
  assert.equal(
    resolveRewardWindow({ ...base, actStart: midnight, stateDay: yesterday, stateEnd: prevEnd }),
    null,
  );
});
