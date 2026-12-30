// anti-throttle 心跳看门狗单测：首窗无拍先重建一次心跳复看、首拍确认后转长窗巡检 beat 推进、
// 两轮无拍才熔断整体撤防。沙箱口径仿 page-boot.test.js：桩掉 window/document/Worker/
// MessageChannel/URL 后带随机 query import，让每例各自执行一份 IIFE；定时器不真跑，
// 由用例按名义毫秒手动触发观察窗，worker 节拍 likewise 由用例手动派发。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const FIRST_MS = 800;
const RETRY_MS = 2500;
const PATROL_MS = 120 * 1000;

/**
 * 搭最小 window/document/worker 桩并执行 anti-throttle（chrome 刻意缺省以走 MAIN world 主体）。
 * @returns {Promise<{api: object, window: object, document: object,
 *   timers: Map<number, {fn: function, ms: number}>, workers: Array<object>, warns: Array<string>,
 *   pendingMs: number[], origRaf: function, restore: function}>}
 */
async function makeEnv() {
  const saved = {
    window: globalThis.window,
    document: globalThis.document,
    URL: globalThis.URL,
    Worker: globalThis.Worker,
    MessageChannel: globalThis.MessageChannel,
    warn: console.warn,
  };
  const timers = new Map();
  let timerSeq = 1;
  const rafQueue = new Map();
  let rafSeq = 1;
  const listeners = new Map();
  const workers = [];
  const warns = [];

  // MessageChannel 桩：port2.postMessage 直投 port1.onmessage（真实链路 worker→主线程 port 的宏任务）
  const p1 = {
    postMessage(m) {
      if (p2.onmessage) p2.onmessage({ data: m });
    },
  };
  const p2 = {
    postMessage(m) {
      if (p1.onmessage) p1.onmessage({ data: m });
    },
  };

  class FakeWorker {
    constructor() {
      this.messages = [];
      this.terminated = false;
      workers.push(this);
    }
    postMessage(m) {
      this.messages.push(m);
    }
    terminate() {
      this.terminated = true;
    }
  }
  class FakeURL {
    static createObjectURL() {
      return 'blob:test';
    }
    static revokeObjectURL() {}
  }

  const origRaf = (cb) => {
    const id = rafSeq++;
    rafQueue.set(id, cb);
    return id;
  };
  const window = {
    setTimeout: (fn, ms) => {
      const id = timerSeq++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id);
    },
    setInterval: (fn, ms) => {
      const id = timerSeq++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearInterval: (id) => {
      timers.delete(id);
    },
    requestAnimationFrame: origRaf,
    cancelAnimationFrame: (id) => {
      rafQueue.delete(id);
    },
  };
  const document = {
    hidden: false,
    documentElement: {
      setAttribute() {},
      getAttribute: () => null,
      hasAttribute: () => false,
    },
    addEventListener: (ev, fn) => {
      listeners.set(ev, fn);
    },
    removeEventListener: (ev) => {
      listeners.delete(ev);
    },
  };

  globalThis.window = window;
  globalThis.document = document;
  globalThis.URL = FakeURL;
  globalThis.Worker = FakeWorker;
  globalThis.MessageChannel = class {
    constructor() {
      this.port1 = p1;
      this.port2 = p2;
    }
  };
  console.warn = (...a) => warns.push(a.map(String).join(' '));
  const restore = () => {
    globalThis.window = saved.window;
    globalThis.document = saved.document;
    globalThis.URL = saved.URL;
    globalThis.Worker = saved.Worker;
    globalThis.MessageChannel = saved.MessageChannel;
    console.warn = saved.warn;
  };

  try {
    await import(`../../extension/src/anti-throttle.js?case=${Math.random()}`);
    const api = window.pocketccAntiThrottle;
    assert.ok(api, 'IIFE 应挂出 window.pocketccAntiThrottle 观察面');
    return {
      api,
      window,
      document,
      timers,
      workers,
      warns,
      origRaf,
      restore,
      /** 当前仍在挂的原生定时器名义毫秒清单 */
      pendingMs: () => [...timers.values()].map((t) => t.ms),
      /** 触发指定名义毫秒的待发原生定时器（同名义多只取最后挂的） */
      fire(ms) {
        let hit;
        for (const [id, t] of timers) if (t.ms === ms) hit = { id, t };
        assert.ok(hit, `no pending native timer of ${ms}ms`);
        timers.delete(hit.id);
        hit.t.fn();
      },
      /** 让指定 worker 发一个节拍（w.onmessage 已由脚本挂好） */
      beatFrom(w) {
        w.onmessage({ data: 't' });
      },
      goHidden() {
        document.hidden = true;
        listeners.get('visibilitychange')();
      },
      goVisible() {
        document.hidden = false;
        listeners.get('visibilitychange')();
      },
    };
  } catch (e) {
    restore();
    throw e;
  }
}

test('首拍按窗到达：看门狗转长窗巡检，不重建不熔断', async () => {
  const env = await makeEnv();
  try {
    env.goHidden();
    assert.equal(env.workers.length, 1);
    assert.ok(env.pendingMs().includes(FIRST_MS), 'startDriving 应挂首拍看门狗');
    env.beatFrom(env.workers[0]);
    env.fire(FIRST_MS);
    assert.ok(env.pendingMs().includes(PATROL_MS), '首拍通过应转长窗巡检');
    assert.equal(env.workers.length, 1);
    const st = env.api.status();
    assert.equal(st.driving, true);
    assert.equal(st.broken, false);
    assert.equal(st.beatRetry, 0);
    // 巡检窗内继续有拍：长窗自续
    env.beatFrom(env.workers[0]);
    env.fire(PATROL_MS);
    assert.ok(env.pendingMs().includes(PATROL_MS));
    assert.equal(env.api.status().broken, false);
  } finally {
    env.restore();
  }
});

test('首拍迟到（安卓后台钳拍）：首窗无拍先重建一次，复查窗内拍到达即恢复', async () => {
  const env = await makeEnv();
  try {
    env.goHidden();
    env.fire(FIRST_MS); // 首窗无拍：不熔断，重建一次
    assert.equal(env.workers.length, 2);
    assert.equal(env.workers[0].terminated, true, '旧链路应退役');
    assert.equal(env.workers[1].terminated, false);
    assert.ok(
      env.workers[1].messages.some((m) => m && m.cmd === 'start'),
      '新链路应重新起拍',
    );
    assert.ok(env.pendingMs().includes(RETRY_MS), '复查窗应放宽为 RETRY_MS');
    assert.equal(env.api.status().broken, false);
    assert.equal(env.api.status().beatRetry, 1);
    env.beatFrom(env.workers[1]); // 被钳的新 worker 首拍 ~1.1s，落在复查窗内
    env.fire(RETRY_MS);
    assert.ok(env.pendingMs().includes(PATROL_MS), '复查通过应转长窗巡检');
    assert.equal(env.api.status().driving, true);
    assert.equal(env.api.status().broken, false);
    assert.equal(env.workers.length, 2);
  } finally {
    env.restore();
  }
});

test('两轮无拍：熔断上报 first-beat timeout 并整体撤防，此后不再起架子', async () => {
  const env = await makeEnv();
  try {
    env.goHidden();
    env.fire(FIRST_MS); // 重建一次
    env.fire(RETRY_MS); // 仍无拍：熔断
    assert.ok(env.warns.some((w) => w.includes('first-beat timeout')));
    const st = env.api.status();
    assert.equal(st.broken, true);
    assert.equal(st.driving, false);
    assert.equal(st.armed, false);
    assert.equal(env.window.requestAnimationFrame, env.origRaf, '撤防应按原始身份交还 rAF');
    assert.ok(
      env.workers.every((w) => w.terminated),
      '链路应全数退役',
    );
    assert.equal(env.timers.size, 0, '熔断后不应残留观察窗');
    // 熔断粘住：再触发隐藏也不会重新装架子
    env.document.hidden = true;
    env.api.applyPolicy(true, 10);
    assert.equal(env.api.status().armed, false);
    assert.equal(env.window.requestAnimationFrame, env.origRaf);
  } finally {
    env.restore();
  }
});

test('巡检发现 worker 中途静默死亡：重建一次后恢复，巡检继续', async () => {
  const env = await makeEnv();
  try {
    env.goHidden();
    env.beatFrom(env.workers[0]);
    env.fire(FIRST_MS); // 转长窗
    // worker 被静默杀掉：不再有拍，也不触发 onerror
    env.fire(PATROL_MS);
    assert.equal(env.workers.length, 2, '巡检无拍应重建一次');
    assert.equal(env.workers[0].terminated, true);
    assert.ok(env.pendingMs().includes(RETRY_MS));
    assert.equal(env.api.status().broken, false);
    env.beatFrom(env.workers[1]);
    env.fire(RETRY_MS);
    assert.ok(env.pendingMs().includes(PATROL_MS), '恢复后应回到长窗巡检');
    assert.equal(env.api.status().broken, false);
  } finally {
    env.restore();
  }
});

test('巡检两轮无拍：熔断上报 beat stalled（区分于首拍）', async () => {
  const env = await makeEnv();
  try {
    env.goHidden();
    env.beatFrom(env.workers[0]);
    env.fire(FIRST_MS);
    env.fire(PATROL_MS); // 中途死亡 → 重建
    env.fire(RETRY_MS); // 仍无拍 → 熔断
    assert.ok(env.warns.some((w) => w.includes('beat stalled')));
    assert.equal(env.api.status().broken, true);
  } finally {
    env.restore();
  }
});

test('停驱清看门狗并复位重建额度：下轮驱动重走首窗阶梯', async () => {
  const env = await makeEnv();
  try {
    env.goHidden();
    env.fire(FIRST_MS); // 用掉一次重建额度
    assert.equal(env.api.status().beatRetry, 1);
    env.goVisible(); // 停驱：复查窗应被清掉
    assert.equal(env.timers.size, 0, '停驱应清掉看门狗观察窗');
    env.goHidden(); // 再驱动：额度复位，重走首窗
    assert.ok(env.pendingMs().includes(FIRST_MS));
    assert.equal(env.api.status().beatRetry, 0);
    env.fire(FIRST_MS); // 无拍 → 再次重建（第二轮驱动又有额度）
    assert.equal(env.workers.length, 3);
    assert.equal(env.api.status().beatRetry, 1);
    assert.equal(env.api.status().broken, false);
  } finally {
    env.restore();
  }
});
