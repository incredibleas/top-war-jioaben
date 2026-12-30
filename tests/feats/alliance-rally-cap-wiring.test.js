// 联盟集结 · 退避与集结队伍上限接线守卫（离线源码闸）。
// 纯逻辑由 alliance-rally-breaker.test.js / alliance-rally-team-cap.test.js 覆盖；
// 本测试锁定 index.js 的接线顺序与「不误伤」口径：
//   - 12003 推送侧：上限闸 + 退避闸都在 pool.offer 之前，跳过不计行为失败、不扣每日次数；
//   - joinFlow 发送侧：每日复查 → 上限预占 → 探测锁 → 1204；finally 释放探测锁；
//     成功只结算 onSuccess 并把响应 marchInfo 入账；业务拒绝（code≠0 且 ≠-1）才计失败；
//   - run：订阅 10019 实时维护账本；仅上限 >0 时权威播种（march.list 只此一处调用，不会每条推送打 856）；
//   - 面板：maxRallyTeams 位于 rallygrid 上方，默认 0，toModuleCfg 归一热更，configure 独立处理。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const base = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../extension/src/feats/alliance/alliance-rally',
);
const src = readFileSync(path.join(base, 'index.js'), 'utf8');
const constants = readFileSync(path.join(base, 'constants.js'), 'utf8');

function slice(from, to) {
  const at = src.indexOf(from);
  assert.ok(at >= 0, from + ' not found');
  const end = src.indexOf(to, at);
  assert.ok(end > at, to + ' not found after ' + from);
  return src.slice(at, end);
}

test('constants 声明 10019，index 订阅它做账本实时维护', () => {
  assert.match(constants, /export const CMD_USER_MARCH_INFO = 10019;/);
  assert.match(src, /CMD_USER_MARCH_INFO/);
  const push = slice('function onMarchPush(', 'function memberCapOf(');
  assert.match(push, /march\.decode\(ev && ev\.data\)/);
  assert.match(push, /teamLedger\.ingest\(m\)/);
});

test('面板：maxRallyTeams 在 rallygrid 上方、默认 0、zeroUnlimited+队后缀+提示', () => {
  const defaults = slice('defaults: {', 'fields: [');
  assert.match(defaults, /maxRallyTeams: 0/);
  const fieldAt = src.indexOf("key: 'maxRallyTeams'");
  const gridAt = src.indexOf("type: 'rallygrid'");
  assert.ok(fieldAt > 0 && gridAt > 0 && fieldAt < gridAt, '上限字段须位于目标表上方');
  const fieldStart = src.lastIndexOf('{', fieldAt);
  const fieldBlock = src.slice(fieldStart, gridAt);
  assert.match(fieldBlock, /type: 'number'/);
  assert.match(fieldBlock, /label: '集结队伍上限'/);
  assert.match(fieldBlock, /min: 0/);
  assert.match(fieldBlock, /step: 1/);
  assert.match(fieldBlock, /zeroUnlimited: true/);
  assert.match(fieldBlock, /placeholder: '不限'/);
  assert.match(fieldBlock, /suffix: '队'/);
  assert.match(fieldBlock, /不消耗每日次数/);
  assert.match(fieldBlock, /返程即释放/);
});

test('toModuleCfg / configure 热更新并归一 maxRallyTeams（不依赖 targets 存在）', () => {
  const toCfg = slice('toModuleCfg: function (c)', 'install: install,');
  assert.match(toCfg, /maxRallyTeams: normalizeCap\(c\.maxRallyTeams\)/);
  const conf = slice('function configure(partial)', 'const CAP_SKIP_LOG_INTERVAL_MS');
  const capAt = conf.indexOf('partial.maxRallyTeams');
  const targetsAt = conf.indexOf('var targets = partial.targets;');
  const retAt = conf.indexOf('if (!targets) return cfg;');
  assert.ok(
    capAt > 0 && targetsAt > 0 && capAt < targetsAt,
    'maxRallyTeams 必须在 targets 早退前处理',
  );
  assert.ok(retAt > targetsAt);
  assert.match(conf, /syncTeamLedger\('cap enabled', true\)/);
  // normalizeCap：留空/0/负数/非法统一归 0
  const norm = slice('function normalizeCap(', 'function configure(');
  assert.match(norm, /isFinite/);
  assert.match(norm, /n <= 0\) return 0/);
  assert.match(norm, /Math\.floor/);
});

test('12003 推送侧：上限闸与退避闸都在 pool.offer 之前，且不写 behavior.fail', () => {
  const body = slice('function onAssemblyCreated(', 'function isOwnRally(');
  const capAt = body.indexOf('cfg.maxRallyTeams > 0 && !teamLedger.canAccept(cfg.maxRallyTeams)');
  const breakerAt = body.indexOf('breaker.pushGate(target.key)');
  const offerAt = body.indexOf('pool.offer(');
  assert.ok(capAt > 0, '缺少上限闸');
  assert.ok(breakerAt > 0, '缺少退避闸');
  assert.ok(offerAt > 0, '缺少 pool.offer');
  assert.ok(capAt < offerAt && breakerAt < offerAt, '两道闸必须在入池前');
  assert.match(body, /logCapSkip\('push'/);
  assert.match(body, /syncTeamLedger\('reconcile', false\)/);
  assert.ok(!/behavior\.fail/.test(body), '推送侧跳过不得写行为失败');
  // 上限跳过分支：不扣每日次数（cap gate 与 breaker gate 分支都不含 bumpDailyCount）
  const capBranch = body.slice(capAt, breakerAt);
  assert.ok(!/bumpDailyCount|onBusinessFailure/.test(capBranch));
  const gateBranch = body.slice(breakerAt, offerAt);
  assert.ok(!/bumpDailyCount|onBusinessFailure|behavior\.fail/.test(gateBranch));
});

test('joinFlow 发送侧：预占→探测锁→发送，finally 释放探测锁；仅非 -1 业务拒绝计失败', () => {
  const body = slice('function joinFlow(', 'async function sendJoin(');
  const dailyAt = body.indexOf('isDailyLimitReached(key)');
  const reserveAt = body.indexOf('teamLedger.tryReserve(cfg.maxRallyTeams)');
  const acquireAt = body.indexOf('breaker.tryAcquire(key)');
  const sendAt = body.indexOf('await sendJoin(teamId, marchData)');
  assert.ok(dailyAt > 0 && reserveAt > 0 && acquireAt > 0 && sendAt > 0);
  assert.ok(dailyAt < reserveAt && reserveAt < acquireAt && acquireAt < sendAt, '发送闸顺序错');
  assert.match(body, /logCapSkip\('recheck'/);
  assert.match(body, /finally\s*\{\s*breaker\.release\(key,\s*gate\.ticket\);\s*\}/);
  // 本地放弃（探测锁忙/冷却或上限满）释放预占、直接 return，不计失败、不写行为失败
  const gateAbort = body.slice(acquireAt, body.indexOf('var ret;'));
  assert.match(gateAbort, /teamLedger\.releaseReservation\(capTicket\)/);
  assert.ok(!/onBusinessFailure|behavior\.fail/.test(gateAbort));
  // 成功：解析响应 marchInfo 提交预占 + breaker.onSuccess
  const okAt = body.indexOf('if (ret.ok) {');
  const okBranch = body.slice(okAt, body.indexOf('} else {', okAt));
  assert.match(okBranch, /parseData\(ret\.data\)/);
  assert.match(okBranch, /march\.decode\(resp\)/);
  assert.match(okBranch, /teamLedger\.commitReservation\(capTicket, joined\)/);
  assert.match(okBranch, /breaker\.onSuccess\(key\)/);
  // 失败：先释放预占；code=-1 不计失败，业务拒绝才 onBusinessFailure
  assert.match(body, /teamLedger\.releaseReservation\(capTicket\);\s*if \(ret\.code !== -1\)/);
  const guardAt = body.indexOf('if (ret.code !== -1)');
  const bizAt = body.indexOf('breaker.onBusinessFailure(key)');
  const notSentAt = body.indexOf("'join not sent, breaker unchanged");
  assert.ok(guardAt > 0 && bizAt > guardAt && notSentAt > bizAt, '失败分类顺序错');
  assert.equal(
    (body.match(/breaker\.onBusinessFailure\(/g) || []).length,
    1,
    'onBusinessFailure 只应在业务拒绝分支调用一次',
  );
});

test('run：订阅 10019，仅上限 >0 时播种；march.list 全文件仅权威同步一处调用', () => {
  const runBody = slice('function run(ctx)', 'function buildRallyRows(');
  assert.match(runBody, /ctx\.on\.push\(CMD_USER_MARCH_INFO, onMarchPush\)/);
  assert.match(runBody, /if \(cfg\.maxRallyTeams > 0\) syncTeamLedger\('run', true\)/);
  const calls = src.match(/march\.list\(\{ cache: true, probe: true \}\)/g) || [];
  assert.equal(calls.length, 1, 'march.list 只应在 syncTeamLedger 中调用一次');
  const sync = slice('function syncTeamLedger(', 'function logCapSkip(');
  assert.match(sync, /march\.list\(\{ cache: true, probe: true \}\)/);
  assert.match(sync, /teamLedger\.beginAuth\(force\)/);
  assert.match(sync, /teamLedger\.endAuth\(ok, res && res\.list\)/);
  assert.match(sync, /fail open/);
});
