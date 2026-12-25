// core 面板「今日」行跨日刷新（day-refresh）单测：
//   1) msToNextDayRoll：只按本地日历算「明天 0 点 + 余量」，不受夏令时/当前时刻影响口径；
//   2) installDayRefresh：到点广播一次并重排下一次；卸载清定时器；广播抛错不丢下次重排；
//   3) 源码闸：core/ui/index.js 必须把 installDayRefresh 接到 bus.emit(EVT.UI_REFRESH)。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { msToNextDayRoll, installDayRefresh } =
  await import('../../../extension/src/core/ui/day-refresh.js');

const uiIndexPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../extension/src/core/ui/index.js',
);

/** 确定性假调度器：手动触发到期回调，记录每次排程延迟与取消。 */
function makeScheduler(startMs) {
  let nowMs = startMs;
  let nextId = 1;
  const pending = new Map();
  const delays = [];
  const cancelled = [];
  return {
    delays,
    cancelled,
    pending,
    now: () => nowMs,
    setNow(ms) {
      nowMs = ms;
    },
    setTimeout(fn, ms) {
      const id = nextId++;
      pending.set(id, fn);
      delays.push(ms);
      return id;
    },
    clearTimeout(id) {
      cancelled.push(id);
      pending.delete(id);
    },
    fireNext() {
      const first = pending.entries().next();
      if (first.done) throw new Error('no pending timer');
      const [id, fn] = first.value;
      pending.delete(id);
      fn();
    },
  };
}

test('msToNextDayRoll：距「次日 0 点 + 500ms 余量」的毫秒数', () => {
  // 23:59:59.000 → 距 0 点 1s + 余量 500ms
  assert.equal(msToNextDayRoll(new Date(2026, 11, 22, 23, 59, 59, 0).getTime()), 1500);
  // 正午 → 12h + 余量
  assert.equal(
    msToNextDayRoll(new Date(2026, 11, 22, 12, 0, 0, 0).getTime()),
    12 * 3600 * 1000 + 500,
  );
  // 刚过 0 点余量 → 整整一天
  assert.equal(msToNextDayRoll(new Date(2026, 11, 22, 0, 0, 0, 500).getTime()), 24 * 3600 * 1000);
  // 缺省取当前时钟：恒为正且不超过一天 + 余量
  const d = msToNextDayRoll();
  assert.ok(d > 0 && d <= 24 * 3600 * 1000 + 500);
});

test('installDayRefresh：到点广播一次 UI_REFRESH 并按新时刻重排下一次', () => {
  const sched = makeScheduler(new Date(2026, 11, 22, 23, 59, 59, 0).getTime());
  let emitted = 0;
  const cancel = installDayRefresh({
    now: sched.now,
    setTimeout: sched.setTimeout,
    clearTimeout: sched.clearTimeout,
    emit: () => {
      emitted++;
    },
  });
  assert.deepEqual(sched.delays, [1500]);
  assert.equal(emitted, 0);

  // 到点：时钟已翻到次日 0 点余量后 → 广播一次并重排为整整一天
  sched.setNow(new Date(2026, 11, 23, 0, 0, 0, 500).getTime());
  sched.fireNext();
  assert.equal(emitted, 1);
  assert.equal(sched.delays.length, 2);
  assert.equal(sched.delays[1], 24 * 3600 * 1000);
  assert.equal(sched.pending.size, 1);

  cancel();
  assert.equal(sched.pending.size, 0);
  assert.equal(sched.cancelled.length, 1);
});

test('installDayRefresh：广播抛错也照样重排下一次（不会一次异常永久停摆）', () => {
  const sched = makeScheduler(new Date(2026, 11, 22, 10, 0, 0, 0).getTime());
  const cancel = installDayRefresh({
    now: sched.now,
    setTimeout: sched.setTimeout,
    clearTimeout: sched.clearTimeout,
    emit: () => {
      throw new Error('boom');
    },
  });
  assert.equal(sched.delays.length, 1);
  assert.throws(() => sched.fireNext(), /boom/);
  assert.equal(sched.delays.length, 2, '抛错后必须重排下一次日界定时');
  assert.equal(sched.pending.size, 1);
  cancel();
});

test('源码闸：core/ui/index.js 挂载 installDayRefresh 广播 UI_REFRESH', () => {
  const src = readFileSync(uiIndexPath, 'utf8');
  assert.match(
    src,
    /import\s*\{\s*installDayRefresh\s*\}\s*from\s*['"]\.\/day-refresh\.js['"]/,
    'core/ui/index.js 必须引入 day-refresh.js',
  );
  assert.match(
    src,
    /installDayRefresh\(\s*\{\s*emit:\s*\(\)\s*=>\s*bus\.emit\(EVT\.UI_REFRESH\)\s*,?\s*\}\s*\)/,
    '必须把 installDayRefresh 接到 bus.emit(EVT.UI_REFRESH)（0 点广播让驻留面板就地重算）',
  );
});
