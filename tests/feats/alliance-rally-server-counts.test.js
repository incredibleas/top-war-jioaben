// 联盟集结 · 服务器 1026（GET_JION_ALL_RCTIME）当日次数同步与砰砰活动闸（离线回归）。
// 真实报文（dashcam-rec-20261217T104131）：1026 req={} resp 同时带 rallyNum/num/thorRallyNum/aprilBossRewardNum 等。
// 口径：战锤、难民、惧星显示奖励/加入；砰砰仅有 aprilBossRewardNum，
//   本地设置上限不变，计数合并只升不降；砰砰仅在活动开启时列入并可自动加入（荣誉助手同口径）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SERVER_COUNT_FIELDS,
  REWARD_FIELDS,
  limitReached,
  todayText,
  finishedTeams,
  parseServerCounts,
  mergeServerCounts,
} from '../../extension/src/feats/alliance/alliance-rally/counts.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const rallySrc = readFileSync(
  path.join(here, '../../extension/src/feats/alliance/alliance-rally/index.js'),
  'utf8',
);
const rallyConstSrc = readFileSync(
  path.join(here, '../../extension/src/feats/alliance/alliance-rally/constants.js'),
  'utf8',
);
const gameDataSrc = readFileSync(
  path.join(here, '../../extension/src/core/acl/game-data.js'),
  'utf8',
);

test('1026 字段映射：战锤/难民/惧星取总加入次数，砰砰取 aprilBossRewardNum', () => {
  assert.equal(SERVER_COUNT_FIELDS.warHammer, 'rallyNum');
  assert.equal(SERVER_COUNT_FIELDS.refugeeCamp, 'num');
  assert.equal(SERVER_COUNT_FIELDS.fearStar, 'thorRallyNum');
  assert.equal(SERVER_COUNT_FIELDS.pengPeng, 'aprilBossRewardNum');
});

test('解析真实 1026 应答：只取映射字段并校验非负整数', () => {
  const parsed = parseServerCounts({
    thorSearchNum: 9,
    rallyRewardNum: 5,
    aprilBossRewardNum: 0,
    kvkBossNum: 0,
    thorRallyRewardNum: 10,
    num: 10,
    rewardNum: 10,
    thorRallyNum: 10,
    rallyNum: 5,
    tmwbhrrn: 0,
    rallyRadarNum: 0,
  });
  assert.deepEqual(parsed, { warHammer: 5, refugeeCamp: 10, fearStar: 10, pengPeng: 0 });
  // 非总次数/未映射字段绝不混入显示口径
  assert.equal('rallyRewardNum' in parsed, false);
  assert.equal('rewardNum' in parsed, false);
  assert.equal('thorRallyRewardNum' in parsed, false);
});

test('解析 11:59 真实 1026 应答：总加入取 rallyNum=7 / num=11 / thorRallyNum=19，而非奖励封顶值', () => {
  const parsed = parseServerCounts({
    thorSearchNum: 10,
    rallyRewardNum: 7,
    aprilBossRewardNum: 0,
    kvkBossNum: 0,
    thorRallyRewardNum: 10,
    num: 11,
    rewardNum: 10,
    thorRallyNum: 19,
    rallyNum: 7,
    tmwbhrrn: 0,
    rallyRadarNum: 0,
  });
  assert.deepEqual(parsed, { warHammer: 7, refugeeCamp: 11, fearStar: 19, pengPeng: 0 });
});

test('解析非法/缺失字段：忽略而不当成 0；非对象返回 null', () => {
  assert.equal(parseServerCounts(null), null);
  assert.equal(parseServerCounts('x'), null);
  assert.equal(parseServerCounts([]), null);
  const parsed = parseServerCounts({
    rallyNum: -1,
    num: 1.5,
    thorRallyNum: '3',
    aprilBossRewardNum: 2,
  });
  assert.deepEqual(parsed, { pengPeng: 2 });
});

test('合并服务器计数：取较大值（本地乐观不降低、跨设备加入会抬高）', () => {
  const local = { warHammer: 1, refugeeCamp: 3, fearStar: 0 };
  const changed = mergeServerCounts(local, {
    warHammer: 5,
    refugeeCamp: 3,
    fearStar: 2,
    pengPeng: 4,
  });
  assert.equal(changed, true);
  assert.deepEqual(local, { warHammer: 5, refugeeCamp: 3, fearStar: 2, pengPeng: 4 });
  // 服务端响应滞后（低于本地刚成功加入的计数）时不得回落，否则会放宽上限
  assert.equal(mergeServerCounts(local, { warHammer: 4 }), false);
  assert.equal(local.warHammer, 5);
});

test('源码闸：1026 已接入启动/读回/成功加入/发送前复核与跳日重置', () => {
  assert.match(rallyConstSrc, /CMD_GET_JION_ALL_RCTIME = 1026/);
  const refreshAt = rallySrc.indexOf('function refreshServerCounts(');
  assert.ok(refreshAt > 0, '缺少 refreshServerCounts');
  const refreshBody = rallySrc.slice(refreshAt, rallySrc.indexOf('function ensureDailyLoaded('));
  assert.match(refreshBody, /net\s*\.sendGuarded\(\s*CMD_GET_JION_ALL_RCTIME/);
  assert.match(refreshBody, /parseServerCounts\(/);
  assert.match(
    refreshBody,
    /applyServerCounts\(server, startDay, parseServerCounts\(data, REWARD_FIELDS\), finished\)/,
  );
  // 合并口径在 applyServerCounts：只升不降 + 跨天迟到响应丢弃 + 有变化才落盘
  const applyAt = rallySrc.indexOf('function applyServerCounts(');
  assert.ok(applyAt > 0, '缺少 applyServerCounts');
  const applyBody = rallySrc.slice(applyAt, refreshAt);
  assert.match(applyBody, /mergeServerCounts\(/);
  assert.match(applyBody, /dailyState\.date !== startDay/, '跨天迟到响应必须丢弃');
  assert.match(applyBody, /persistDaily\(\)/);
  // 旁听游戏/他人发出的 1026 应答（不受发送在途闸门影响）
  assert.match(
    rallySrc,
    /function onServerCountsResp\(ev\) \{[\s\S]*?parseServerCounts\(ev\.data\)[\s\S]*?applyServerCounts\(server, undefined, parseServerCounts\(ev.data, REWARD_FIELDS\)\);/,
  );
  assert.match(rallySrc, /ctx\.on\.resp\(CMD_GET_JION_ALL_RCTIME, onServerCountsResp\)/);
  // 刷新时机
  assert.match(rallySrc, /function bumpDailyCount\(key\) \{[\s\S]*?refreshServerCounts\(\);/);
  assert.match(rallySrc, /function run\(ctx\) \{[\s\S]*?refreshServerCounts\(\);/);
  assert.match(
    rallySrc,
    /function joinFlow\([\s\S]*?await refreshServerCounts\(\);[\s\S]*?isDailyLimitReached\(key\)/,
  );
  assert.match(rallySrc, /function ensureDailyLoaded\(\) \{[\s\S]*?refreshServerCounts\(\);/);
});

test('上限判定：插件每日上限与合并后的今日已打比较，达上限不再加入', () => {
  const fnAt = rallySrc.indexOf('function isDailyLimitReached(key)');
  assert.ok(fnAt > 0);
  const body = rallySrc.slice(fnAt, rallySrc.indexOf('function formatToday(key)'));
  assert.match(body, /var limit = cfg\.targets\[key\] && cfg\.targets\[key\]\.dailyLimit/);
  assert.match(body, /return limitReached\(dailyState, key, limit, sending\[key\]\);/);
  const todayAt = rallySrc.indexOf('function formatToday(key)');
  const todayBody = rallySrc.slice(todayAt, rallySrc.indexOf('function bumpDailyCount(key)'));
  assert.match(todayBody, /return todayText\(dailyState, key\)/);
});

test('1026 双计数：奖励封顶后按总加入到 100，撤回不扣加入', () => {
  const data = { rallyNum: 12, rallyRewardNum: 11, thorRallyRewardNum: 10, rewardNum: 9 };
  const day = {
    counts: parseServerCounts(data),
    rewards: parseServerCounts(data, REWARD_FIELDS),
    pending: {},
  };
  assert.equal(todayText(day, 'warHammer'), '11/12');
  assert.equal(limitReached(day, 'warHammer', 12), false);
  assert.equal(limitReached(day, 'warHammer', 12, 1), true);
  assert.equal(limitReached(day, 'fearStar', 10), true);
  assert.equal(limitReached(day, 'fearStar', 11), false);
  assert.equal(limitReached(day, 'refugeeCamp', 10), false);
  day.rewards.warHammer = 50;
  day.counts.warHammer = 99;
  assert.equal(limitReached(day, 'warHammer', 50), true);
  assert.equal(limitReached(day, 'warHammer', 100), false);
  assert.equal(limitReached(day, 'warHammer', 100, 1), true);
  day.counts.warHammer++;
  assert.equal(limitReached(day, 'warHammer', 100), true);
  assert.equal(limitReached(day, 'warHammer', 0), false);
  assert.equal(todayText(day, 'warHammer'), '50/100');
  day.counts.other = 3;
  assert.equal(todayText(day, 'other'), '3');
  assert.equal(limitReached(day, 'other', 3), true);
});

test('占位重载、行军确认失败、在途、返程及撤回补位', () => {
  const entry = { key: 'warHammer', at: 100 };
  const day = JSON.parse(
    JSON.stringify({
      counts: { warHammer: 50 },
      rewards: { warHammer: 49 },
      pending: { 42: entry },
    }),
  );
  assert.equal(limitReached(day, 'warHammer', 50), true);
  assert.deepEqual(finishedTeams(day.pending, null, 6000), []);
  assert.deepEqual(finishedTeams(day.pending, [], 200), []);
  const m = { raw: { teamId: 42 }, isOccupying: true };
  assert.deepEqual(finishedTeams(day.pending, [m], 6000), []);
  m.isOccupying = false;
  assert.deepEqual(finishedTeams(day.pending, [m], 6000), [['42', entry]]);
  assert.deepEqual(finishedTeams(day.pending, [], 6000), [['42', entry]]);
  delete day.pending[42];
  assert.equal(limitReached(day, 'warHammer', 50), false);
  day.rewards.warHammer++;
  assert.equal(limitReached(day, 'warHammer', 50), true);
});

test('砰砰活动闸：复刻荣誉助手 ActivityController.getLimitHammerBossExchangeActivityId(4, true)', () => {
  assert.match(rallySrc, /const PENG_PENG_ITEM_ID = 6;/);
  assert.match(rallySrc, /const PT_PENG_PENG = 14;/);
  assert.match(
    gameDataSrc,
    /pengPengActivityOpen\(\) \{[\s\S]*?getLimitHammerBossExchangeActivityId[\s\S]*?Number\(fn\.call\(holder, 4, true\)\) > 0/,
  );
  // 活动未开/无法判定（false）时拒绝 pt14，且只在活动期动态追加砰砰行
  assert.match(rallySrc, /\{\s*pt:\s*PT_PENG_PENG,\s*check:\s*pengPengActivityReject\s*\}/);
  assert.match(
    rallySrc,
    /function pengPengActivityOpen\(\) \{\s*return gameData\.pengPengActivityOpen\(\) === true;/,
  );
  assert.match(rallySrc, /if \(ppOpen\) \{[\s\S]*?rows\.push\(\{[\s\S]*?ROW_PENG_PENG\.key/);
  // 目录缓存随活动开关立即失效（不等 30s TTL）
  assert.match(rallySrc, /catalogCache\.pengPengOpen === ppOpen/);
  // 延迟入队后、发送 1204 前再复查活动闸
  assert.match(
    rallySrc,
    /if \(key === ROW_PENG_PENG\.key && !pengPengActivityOpen\(\)\) \{[\s\S]*?return;/,
  );
});
