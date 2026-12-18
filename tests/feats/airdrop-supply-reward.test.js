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

test('空投窗口选择：跨午夜补处理前一天窗口，当天 21:00 窗内等待', () => {
  const day17 = 1797436800000;
  const day18 = 1797523200000;
  const actStart = 1797436800;
  const actEnd = 1797609599;
  const end17 = 1797516000; // 2026-12-17 22:00
  const end18 = 1797602400; // 2026-12-18 22:00
  const base = { actStart, actEnd };

  // 00:19 跨过午夜：上一场属于 12-17，即使持久态被今日未来窗污染也能补处理 12-17
  const at0019 = 1797524356;
  assert.deepEqual(resolveRewardWindow({ ...base, now: at0019, today: day18 }), {
    day: day17,
    end: end17,
    source: 'activity',
  });
  assert.deepEqual(
    resolveRewardWindow({
      ...base,
      now: at0019,
      today: day18,
      stateDay: day18,
      stateEnd: end18,
      obsDay: day18,
      obsEnd: end18,
    }),
    { day: day17, end: end17, source: 'activity' },
  );

  // 当天 22:05 处理当天窗口
  assert.deepEqual(resolveRewardWindow({ ...base, now: 1797516300, today: day17 }), {
    day: day17,
    end: end17,
    source: 'activity',
  });
  // 21:30 当天窗进行中：不提前处理，也不回退兑前一天
  assert.equal(resolveRewardWindow({ ...base, now: 1797514200, today: day17 }), null);
  assert.equal(resolveRewardWindow({ ...base, now: 1797600600, today: day18 }), null);

  // 活动今天 0 点才开始，前一天窗口不在活动范围内，不能凭昨日时段误触发
  assert.equal(
    resolveRewardWindow({ now: at0019, today: day18, actStart: 1797523200, actEnd }),
    null,
  );

  // 观测/持久化的真实结束时间优先于 22:00 推断
  assert.deepEqual(
    resolveRewardWindow({
      ...base,
      now: 1797607800,
      today: day18,
      obsDay: day18,
      obsEnd: 1797606000,
    }),
    { day: day18, end: 1797606000, source: 'observed' },
  );
  assert.deepEqual(
    resolveRewardWindow({
      ...base,
      now: at0019,
      today: day18,
      stateDay: day17,
      stateEnd: 1797516600,
    }),
    { day: day17, end: 1797516600, source: 'state' },
  );
});
