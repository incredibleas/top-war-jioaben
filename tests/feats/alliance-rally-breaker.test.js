// 联盟集结 · 单目标失败退避 + 被动探测单测（纯状态机，注入假时钟）。
// 口径：连续 3 次业务失败开冷却；首冷 30s；此后探测失败 +10s、封顶 120s；成功清零；
//   冷却/探测在飞拦 12003 入池；探测锁同目标单飞、陈旧自愈；跳过日志 30s 节流；目标间独立。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const mod = await import('../../extension/src/feats/alliance/alliance-rally/breaker.js');
const {
  createBreaker,
  BREAKER_FAIL_THRESHOLD,
  BREAKER_BASE_COOLDOWN_MS,
  BREAKER_BACKOFF_STEP_MS,
  BREAKER_MAX_COOLDOWN_MS,
  BREAKER_PROBE_STALE_MS,
  BREAKER_SKIP_LOG_INTERVAL_MS,
} = mod;

/** 假时钟夹具：返回 now()/advance(ms) 与 breaker */
function mk(extra) {
  let t = 1_000_000;
  const breaker = createBreaker(Object.assign({ now: () => t }, extra));
  return {
    breaker,
    now: () => t,
    advance(ms) {
      t += ms;
    },
  };
}

test('常量符合批准口径：阈值 3 / 首冷 30s / +10s / 封顶 120s', () => {
  assert.equal(BREAKER_FAIL_THRESHOLD, 3);
  assert.equal(BREAKER_BASE_COOLDOWN_MS, 30000);
  assert.equal(BREAKER_BACKOFF_STEP_MS, 10000);
  assert.equal(BREAKER_MAX_COOLDOWN_MS, 120000);
});

test('连续 2 次失败不开冷却；第 3 次开首冷 30s，期间推送被拦', () => {
  const { breaker, advance } = mk();
  let r = breaker.onBusinessFailure('warHammer');
  assert.equal(r.opened, false);
  assert.equal(r.failStreak, 1);
  r = breaker.onBusinessFailure('warHammer');
  assert.equal(r.opened, false);
  assert.equal(r.failStreak, 2);
  assert.deepEqual(breaker.pushGate('warHammer'), {
    allowed: true,
    reason: '',
    retryInMs: 0,
    logSkip: false,
  });

  r = breaker.onBusinessFailure('warHammer');
  assert.equal(r.opened, true);
  assert.equal(r.extended, false);
  assert.equal(r.failStreak, 3);
  assert.equal(r.cooldownMs, 30000);

  const g1 = breaker.pushGate('warHammer');
  assert.equal(g1.allowed, false);
  assert.equal(g1.reason, 'cooldown');
  assert.equal(g1.retryInMs, 30000);
  assert.equal(g1.logSkip, true, '首条跳过应打 info');

  advance(1000);
  const g2 = breaker.pushGate('warHammer');
  assert.equal(g2.allowed, false);
  assert.equal(g2.logSkip, false, '30s 窗口内降 debug');
  assert.equal(g2.retryInMs, 29000);

  advance(29000);
  assert.equal(breaker.pushGate('warHammer').allowed, true, '冷却到点推送放行');
});

test('跳过日志 30s 节流：首条 info，窗口内 debug，超窗恢复 info', () => {
  const { breaker, advance } = mk({ baseCooldownMs: 60000 });
  for (let i = 0; i < 3; i++) breaker.onBusinessFailure('warHammer');
  assert.equal(breaker.pushGate('warHammer').logSkip, true);
  advance(1000);
  assert.equal(breaker.pushGate('warHammer').logSkip, false);
  advance(BREAKER_SKIP_LOG_INTERVAL_MS - 1000);
  const g = breaker.pushGate('warHammer');
  assert.equal(g.logSkip, true);
  assert.equal(g.retryInMs, 30000);
});

test('冷却到点后只由真实推送放行，发送前 tryAcquire 原子单探测锁', () => {
  const { breaker, advance } = mk();
  for (let i = 0; i < 3; i++) breaker.onBusinessFailure('fearStar');
  advance(30000);
  assert.equal(breaker.pushGate('fearStar').allowed, true);

  const a1 = breaker.tryAcquire('fearStar');
  assert.equal(a1.ok, true);
  assert.equal(a1.probe, true);
  assert.ok(a1.ticket && a1.ticket.probe);

  const a2 = breaker.tryAcquire('fearStar');
  assert.equal(a2.ok, false);
  assert.equal(a2.reason, 'probe-busy');

  const g = breaker.pushGate('fearStar');
  assert.equal(g.allowed, false);
  assert.equal(g.reason, 'probe-busy');

  breaker.release('fearStar', a1.ticket);
  const a3 = breaker.tryAcquire('fearStar');
  assert.equal(a3.ok, true);
  assert.equal(a3.probe, true);
});

test('探测失败按 +10s 退避并封顶 120s（30→40→…→120）', () => {
  const { breaker, advance } = mk();
  for (let i = 0; i < 3; i++) breaker.onBusinessFailure('refugeeCamp');
  let expected = 30000;
  assert.equal(breaker.get('refugeeCamp').cooldownMs, expected);

  for (let step = 1; step <= 12; step++) {
    advance(expected);
    const acq = breaker.tryAcquire('refugeeCamp');
    assert.equal(acq.ok, true, 'step=' + step);
    assert.equal(acq.probe, true);
    breaker.release('refugeeCamp', acq.ticket);
    const r = breaker.onBusinessFailure('refugeeCamp');
    expected = Math.min(expected + 10000, 120000);
    assert.equal(r.opened, false);
    assert.equal(r.extended, true);
    assert.equal(r.cooldownMs, expected, 'step=' + step);
    assert.equal(r.failStreak, 4 + step - 1);
  }
  assert.equal(breaker.get('refugeeCamp').cooldownMs, 120000);
});

test('成功清零：未触发时静默清零；已触发时回到健康（recovered=true）并重新计阈值', () => {
  const { breaker, advance } = mk();
  breaker.onBusinessFailure('a');
  breaker.onBusinessFailure('a');
  let rec = breaker.onSuccess('a');
  assert.equal(rec.recovered, false);
  assert.equal(rec.prevFailStreak, 2);
  assert.equal(breaker.get('a').failStreak, 0);

  for (let i = 0; i < 3; i++) breaker.onBusinessFailure('a');
  advance(30000);
  const acq = breaker.tryAcquire('a');
  breaker.release('a', acq.ticket);
  rec = breaker.onSuccess('a');
  assert.equal(rec.recovered, true);
  assert.equal(rec.prevFailStreak, 3);
  assert.equal(breaker.get('a').openUntil, 0);
  assert.equal(breaker.get('a').cooldownMs, 0);
  assert.equal(breaker.pushGate('a').allowed, true);
  const healthy = breaker.tryAcquire('a');
  assert.equal(healthy.ok, true);
  assert.equal(healthy.probe, false);
  assert.equal(healthy.ticket, null);

  // 成功后再失败，重新从 1 记起，需再满 3 次才开冷却（仍是首冷 30s）
  breaker.onBusinessFailure('a');
  breaker.onBusinessFailure('a');
  assert.equal(breaker.pushGate('a').allowed, true);
  const reopened = breaker.onBusinessFailure('a');
  assert.equal(reopened.opened, true);
  assert.equal(reopened.cooldownMs, 30000);
});

test('目标间独立：A 冷却不影响 B 入池与发包', () => {
  const { breaker } = mk();
  for (let i = 0; i < 3; i++) breaker.onBusinessFailure('A');
  assert.equal(breaker.pushGate('A').allowed, false);
  assert.equal(breaker.pushGate('B').allowed, true);
  const b = breaker.tryAcquire('B');
  assert.equal(b.ok, true);
  assert.equal(b.probe, false);
});

test('探测锁陈旧自愈（超 25s）且 release 只认自己票据', () => {
  const { breaker, now, advance } = mk();
  for (let i = 0; i < 3; i++) breaker.onBusinessFailure('k');
  advance(30000);
  const acq = breaker.tryAcquire('k');
  assert.equal(acq.ok, true);

  // 非持有票据不清锁
  breaker.release('k', { probe: true, at: now() + 1 });
  assert.equal(breaker.tryAcquire('k').reason, 'probe-busy');

  advance(BREAKER_PROBE_STALE_MS);
  assert.equal(breaker.pushGate('k').allowed, true, '陈旧探测锁应自愈');
  const again = breaker.tryAcquire('k');
  assert.equal(again.ok, true);
  assert.equal(again.probe, true);

  // 健康目标 release(null) 安全
  breaker.onSuccess('k');
  breaker.release('k', null);
  assert.equal(breaker.tryAcquire('k').ok, true);
});
