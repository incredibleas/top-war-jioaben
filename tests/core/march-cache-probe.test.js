// core/march 快照读回归：list({cache:true, probe:true}) 冷失败 ok=false 不把「读不到」伪装成「空」、
// 失败重试按 TTL ≤1/8s 节流；播种成功后稳态读零发包（ark-fight 秒级 tick 依赖此契约防 856 机振轮询）。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
};
let transport;
let calls;
let failSend;
let currentMarches;
const receiver = { onMessage() {} };
const modules = {
  NetMgr: { NET: null },
  NetReciver: { getInstance: () => receiver },
};
globalThis.__require = (name) => modules[name] || null;
const { netApi } = await import('../../extension/src/core/net.js');
const { march } = await import('../../extension/src/core/march.js');

beforeEach(() => {
  calls = [];
  failSend = false;
  currentMarches = [];
  transport = {
    _heartbeatCode: 0,
    checkRequestIdNoRes: () => false,
    send(cmd, data, target, cb) {
      calls.push({ cmd, data });
      if (failSend) cb({ s: 401, d: '' });
      else cb({ s: 0, d: JSON.stringify({ marches: currentMarches }) });
      return true;
    },
  };
  modules.NetMgr.NET = transport;
  receiver.onMessage = function () {};
  assert.equal(netApi.install(), true);
});

afterEach(() => {
  netApi.uninstall();
});

test('cache+probe：冷读失败 ok=false，TTL 窗内重复读不再补发包', async () => {
  failSend = true;
  const r1 = await march.list({ cache: true, probe: true });
  assert.equal(r1.ok, false);
  assert.deepEqual(r1.list, []);
  const n = calls.length;
  assert.equal(n, 1);
  const r2 = await march.list({ cache: true, probe: true });
  assert.equal(calls.length, n); // _lastAttempt 节流：8s 内失败不重撞
  assert.equal(r2.ok, false);
});

test('cache+probe：播种成功 ok=true，TTL 内二读零网络', async () => {
  failSend = false;
  currentMarches = [
    {
      marchInfo: {
        marchId: 'm1',
        state: 1,
        marchType: 41,
        target: { tx: 5, ty: 6 },
      },
    },
  ];
  const realNow = Date.now;
  Date.now = () => realNow() + 9000; // 越过上一用例留下的失败节流窗（等价于真等 8s+）
  try {
    const r1 = await march.list({ cache: true, probe: true });
    assert.equal(r1.ok, true);
    assert.equal(r1.list.length, 1);
    assert.equal(r1.list[0].id, 'm1');
    const n = calls.length;
    assert.equal(n, 1); // 仅 TTL 兑底那一条播种
    const r2 = await march.list({ cache: true, probe: true });
    assert.equal(calls.length, n); // 稳态快照读零发包
    assert.equal(r2.ok, true);
    assert.equal(r2.list.length, 1);
  } finally {
    Date.now = realNow;
  }
});
