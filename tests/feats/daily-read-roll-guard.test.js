// 面板「今日」状态行读路径判日守卫（离线源码闸，同 auto-hunt-daily-roll 口径）。
// 动机：feat 的日账/日切归零只挂在调度主干上，0 点驻留面板（或停拍/额度用尽时）无人走主干，
//   状态行若纯读内存会整夜显昨日旧账。约定：
//   1) 状态行取值函数必须读前踢一次跳日归零；
//   2) 「已读回盘」闸门（dailyStateLoaded / dailyLoaded / day.loaded）必须在 roll/persist 之前——
//      未读回盘时不得改写日期或落盘（alliance-rally formatToday 曾踩过 skip-save 误报）；
//   3) CQ26 两处 rolloverState 只在 cq26IsOpen() 之后调用（同拍幂等，关闭态不触碰）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const featsRoot = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../extension/src/feats',
);

function readFeat(rel) {
  return readFileSync(path.join(featsRoot, rel), 'utf8');
}

/** 取模块顶层函数实现体（闭合花括号在行首）。 */
function fnBody(src, name) {
  const re = new RegExp('function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}');
  const m = src.match(re);
  assert.ok(m, `function ${name} 实现缺失`);
  return m[0];
}

test('alliance-rally formatToday：先判 dailyStateLoaded 再 rollDateIfNeeded', () => {
  const body = fnBody(readFeat('alliance/alliance-rally/index.js'), 'formatToday');
  const loadedAt = body.indexOf('dailyStateLoaded');
  const rollAt = body.indexOf('rollDateIfNeeded()');
  assert.ok(rollAt >= 0, 'formatToday 必须调 rollDateIfNeeded()（读路径懒式归零）');
  assert.ok(
    loadedAt >= 0 && loadedAt < rollAt,
    'dailyStateLoaded 守卫必须在 roll 之前（未读回盘时不得改写日期/落盘）',
  );
});

test('player-like formatToday：先判 dailyLoaded 再 rollDateIfNeeded', () => {
  const body = fnBody(readFeat('player/player-like/index.js'), 'formatToday');
  const loadedAt = body.indexOf('dailyLoaded');
  const rollAt = body.indexOf('rollDateIfNeeded()');
  assert.ok(rollAt >= 0, 'formatToday 必须调 rollDateIfNeeded()（读路径懒式归零）');
  assert.ok(
    loadedAt >= 0 && loadedAt < rollAt,
    'dailyLoaded 守卫必须在 roll 之前（未读回盘时不得改写日期/落盘）',
  );
});

test('radar-task todayText：day.loaded 闸门在 ensureDay 之前，radarToday 字段改走 todayText', () => {
  const src = readFeat('player/radar-task/index.js');
  const body = fnBody(src, 'todayText');
  const loadedAt = body.indexOf('day.loaded');
  const ensureAt = body.indexOf('ensureDay()');
  assert.ok(ensureAt >= 0, 'todayText 必须调 ensureDay()（读路径懒式归零）');
  assert.ok(
    loadedAt >= 0 && loadedAt < ensureAt,
    'day.loaded 闸门必须在 ensureDay() 之前（ensureDay 跨日会落盘，未读回不得写）',
  );
  assert.match(
    src,
    /key: 'radarToday',[\s\S]*?get: todayText,/,
    'radarToday 字段 getter 必须走 todayText（不能再走纯读 day.claimed）',
  );
});

test('cq26 wl-beast todayText：cq26IsOpen 闸门在 rolloverState 之前，_today 字段改走 todayText', () => {
  const src = readFeat('cq26/wl-beast/index.js');
  const body = fnBody(src, 'todayText');
  const gateAt = body.indexOf('cq26IsOpen()');
  const rollAt = body.indexOf('rolloverState(nowSec)');
  assert.ok(rollAt >= 0, 'todayText 必须调 rolloverState(nowSec)（读路径懒式归零）');
  assert.ok(
    gateAt >= 0 && gateAt < rollAt,
    'cq26IsOpen 闸门必须在 rolloverState 之前（关闭态不触碰）',
  );
  assert.match(
    src,
    /key: '_today',[\s\S]*?get: todayText,/,
    '_today 字段 getter 必须走 todayText（跨 0 点驻留面板清掉昨日 doneSet）',
  );
});

test('radar-task 日账：ensureDay/persistStats 有 loaded 闸门，读盘前不抢跑，领奖前先收敛当日', () => {
  const src = readFeat('player/radar-task/index.js');
  const ensure = fnBody(src, 'ensureDay');
  const ensureGate = ensure.indexOf('if (!day.loaded) return;');
  assert.ok(
    ensureGate >= 0 && ensureGate < ensure.indexOf('day.day = t'),
    'ensureDay 必须先判 day.loaded',
  );
  const persist = fnBody(src, 'persistStats');
  assert.ok(persist.indexOf('if (!day.loaded) return;') >= 0, 'persistStats 必须先判 day.loaded');
  const load = fnBody(src, 'loadStats');
  assert.ok(load.indexOf('seq !== statsLoadSeq') >= 0, 'loadStats 须有世代号防旧回执覆盖');
  const pass = fnBody(src, 'cyclePass');
  const passGate = pass.indexOf('if (!day.loaded) return;');
  assert.ok(passGate >= 0 && passGate < pass.indexOf('ensureDay()'), 'cyclePass 读盘前不得抢跑');
  const claim = fnBody(src, 'claimFinished');
  const claimEnsure = claim.indexOf('ensureDay()');
  const claimInc = claim.indexOf('day.claimed++');
  assert.ok(claimEnsure >= 0 && claimEnsure < claimInc, '领奖入账前必须先 ensureDay 收敛跨 0 点');
  const wake = fnBody(src, 'pushWake');
  assert.ok(wake.indexOf('!day.loaded') >= 0, 'pushWake 读盘前不得抢跑');
});

test('truck-intercept 日账：loaded 闸门前置，cycle/kick 不抢跑，各计数前 ensureDay', () => {
  const src = readFeat('player/truck-intercept/index.js');
  const save = fnBody(src, 'saveStats');
  assert.ok(save.indexOf('if (!statsLoaded) return;') >= 0, 'saveStats 必须先判 statsLoaded');
  const load = fnBody(src, 'loadStats');
  assert.ok(load.indexOf('seq !== statsLoadSeq') >= 0, 'loadStats 须有世代号防旧回执覆盖');
  assert.ok(load.indexOf('statsLoaded = true') >= 0);
  const runBody = fnBody(src, 'cycleRun');
  const runGate = runBody.indexOf('if (!statsLoaded) return');
  assert.ok(runGate >= 0 && runGate < runBody.indexOf('doScan('), 'cycleRun 读盘前不得抢跑');
  const kick = fnBody(src, 'kickNow');
  assert.ok(kick.indexOf('if (!statsLoaded) return;') >= 0, 'kickNow 读盘前不得抢跑');
  const scan = fnBody(src, 'doScan');
  const scanEnsure = scan.indexOf('ensureDay()');
  const scanInc = scan.indexOf('stats.refreshUsed++');
  assert.ok(scanEnsure >= 0 && scanEnsure < scanInc, 'refreshUsed 入账前必须 ensureDay');
  const flow = fnBody(src, 'lootFlow');
  const rejEnsure = flow.indexOf('ensureDay()');
  const rejInc = flow.indexOf('stats.rejected++');
  const triedEnsure = flow.indexOf('ensureDay()', rejInc);
  const triedInc = flow.indexOf('stats.tried++');
  assert.ok(rejEnsure >= 0 && rejEnsure < rejInc, 'rejected 入账前必须 ensureDay');
  assert.ok(triedEnsure >= 0 && triedEnsure < triedInc, 'tried/win/fail 入账前必须 ensureDay');
  const text = fnBody(src, 'todayRefreshText');
  const loadedAt = text.indexOf('statsLoaded');
  const ensureAt = text.indexOf('ensureDay()');
  assert.ok(
    ensureAt >= 0 && loadedAt >= 0 && loadedAt < ensureAt,
    '面板读路径先判 loaded 再 ensureDay',
  );
});

test('mask-dance 镜像跨日：持久化用 mirrorDay，推送/领取/面板读前先 rollDayIfNeeded', () => {
  const src = readFeat('activity/mask-dance/index.js');
  const persist = fnBody(src, 'persistMirror');
  assert.ok(persist.indexOf('date: mirrorDay') >= 0, 'persistMirror 日期须与内存镜像同源');
  const push = fnBody(src, 'onUserDataPush');
  const pushRoll = push.indexOf('rollDayIfNeeded()');
  assert.ok(
    pushRoll >= 0 && pushRoll < push.indexOf('todayByItem['),
    '10053 推送写镜像前先跨日收敛',
  );
  const claim = fnBody(src, 'claimOne');
  const rolls = claim.match(/rollDayIfNeeded\(\)/g) || [];
  assert.ok(rolls.length >= 3, 'claimOne 入口、901 回包、2503 回包后均须收敛');
  assert.match(
    src,
    /key: '_danceInfo',[\s\S]*?rollDayIfNeeded\(\)[\s\S]*?claimedCount\(\)/,
    '面板今日行读前先跨日收敛',
  );
});

test('beast-breed 账本：跨日耗尽写入与推送前先 rollDay，避免旧 day 串今日标记', () => {
  const src = readFeat('player/beast-breed/index.js');
  assert.match(
    src,
    /rollDay\(\);\s*\n\s*ledger\.helpExhausted = todayStr\(\)/,
    'helpExhausted 写入前须 rollDay',
  );
  assert.match(
    src,
    /rollDay\(\);\s*\n\s*ledger\.exhausted = todayStr\(\)/,
    'exhausted 写入前须 rollDay',
  );
  const pass = fnBody(src, 'cycleRun');
  assert.ok(pass.indexOf('rollDay()') >= 0, 'cycleRun 开头须跨日收敛');
  const push = fnBody(src, 'onBreedingPush');
  assert.ok(push.indexOf('rollDay()') >= 0, '10132 推送前须跨日收敛');
});

test('mine-cave steal-pack 拉黑跨日：写前先 rollStealDay，在飞读盘跨日旧回执作废', () => {
  const src = readFeat('player/mine-cave/steal-pack.js');
  const markAt = src.indexOf('#markTouched(cmd, d) {');
  const markRoll = src.indexOf('#rollStealDay()', markAt);
  const markAdd = src.indexOf('#stealBlockedToday.add', markAt);
  assert.ok(
    markAt >= 0 && markRoll > markAt && markRoll < markAdd,
    '#markTouched 写拉黑前须先跨日收敛',
  );
  const execAt = src.indexOf('async #execSteal(task) {');
  const execRoll = src.indexOf('#rollStealDay()', execAt);
  const execAdd = src.indexOf('#stealBlockedToday.add', execAt);
  assert.ok(
    execAt >= 0 && execRoll > execAt && execRoll < execAdd,
    '#execSteal 回包后写拉黑前须先跨日收敛',
  );
  const loadAt = src.indexOf('#loadStealBlocked() {');
  assert.ok(
    src.indexOf('this.#stealBlockedDay !== today', loadAt) > loadAt,
    '在飞读盘回执须校验日界，旧日不得并入新日集合',
  );
});

test('cq26 feast giftStatusText：cq26IsOpen 闸门在 rolloverState 之前', () => {
  const src = readFeat('cq26/feast/index.js');
  const body = fnBody(src, 'giftStatusText');
  const gateAt = body.indexOf('cq26IsOpen()');
  const rollAt = body.indexOf('rolloverState(nowSec)');
  assert.ok(rollAt >= 0, 'giftStatusText 必须调 rolloverState(nowSec)（读路径懒式归零）');
  assert.ok(
    gateAt >= 0 && gateAt < rollAt,
    'cq26IsOpen 闸门必须在 rolloverState 之前（关闭态不触碰）',
  );
  assert.match(src, /key: '_feastGift',[\s\S]*?get: giftStatusText,/);
});
