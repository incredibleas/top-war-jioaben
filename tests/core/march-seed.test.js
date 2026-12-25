// core/march 856 播种回归：_seed 必须同步重建 _known 基线，让随后首次 10019 到家边沿可命中 onHomeReturn(prev)。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
};
let transport;
let calls;
let currentMarches;
const receiver = { onMessage() {} };
const modules = {
  NetMgr: { NET: null },
  NetReciver: { getInstance: () => receiver },
};
globalThis.__require = (name) => modules[name] || null;
const { netApi } = await import('../../extension/src/core/net.js');
const { march } = await import('../../extension/src/core/march.js');
const { bus } = await import('../../extension/src/core/bus.js');

beforeEach(() => {
  calls = [];
  currentMarches = [];
  transport = {
    _heartbeatCode: 0,
    checkRequestIdNoRes: () => false,
    send(cmd, data, target, cb) {
      calls.push({ cmd, data });
      cb({ s: 0, d: JSON.stringify({ marches: currentMarches }) });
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

test('856 播种建立 _known 基线：随后首次 10019 到家触发 onHomeReturn 并带 prev', async () => {
  currentMarches = [
    {
      marchInfo: {
        marchId: 'm1',
        state: 1,
        marchType: 40,
        target: { tx: 1, ty: 2 },
      },
    },
  ];
  const seen = [];
  const off = march.onHomeReturn((m, prev) => {
    seen.push({ id: m.id, state: m.state, prevState: prev && prev.state });
  });
  try {
    const list = await march.list();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].cmd, 856);
    assert.equal(list.length, 1);
    assert.equal(list[0].id, 'm1');
    assert.equal(list[0].state, 1);

    bus.emit('net.10019', {
      data: { marchInfo: { marchId: 'm1', state: 4, marchType: 40, target: { tx: 1, ty: 2 } } },
    });
    assert.deepEqual(seen, [{ id: 'm1', state: 4, prevState: 1 }]);
    assert.deepEqual(await march.list({ cache: true }), []);

    // 到家后基线已清，重复同级推送不重复触发
    bus.emit('net.10019', {
      data: { marchInfo: { marchId: 'm1', state: 4, marchType: 40 } },
    });
    assert.equal(seen.length, 1);
  } finally {
    off();
  }
});

test('856 播种同态重复推送不触发；空 856 清空基线后旧行军到家不触发', async () => {
  currentMarches = [
    { marchInfo: { marchId: 'm2', state: 2, marchType: 40, target: { tx: 3, ty: 4 } } },
  ];
  const seen = [];
  const off = march.onHomeReturn((m, prev) => {
    seen.push({ id: m.id, state: m.state, prevState: prev && prev.state });
  });
  try {
    await march.list();
    bus.emit('net.10019', {
      data: { marchInfo: { marchId: 'm2', state: 2, marchType: 40, target: { tx: 3, ty: 4 } } },
    });
    assert.deepEqual(seen, []);

    currentMarches = [];
    const list = await march.list();
    assert.deepEqual(list, []);
    bus.emit('net.10019', {
      data: { marchInfo: { marchId: 'm2', state: 4, marchType: 40 } },
    });
    assert.deepEqual(seen, []);
  } finally {
    off();
  }
});
