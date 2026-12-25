import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
  document: {},
};
globalThis.document = {
  createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  head: { appendChild() {} },
  body: { appendChild() {} },
  addEventListener() {},
  querySelector: () => null,
};
globalThis.chrome = {
  runtime: { id: 'test', sendMessage() {}, getURL: (s) => s, onMessage: { addListener() {} } },
};
const interval = globalThis.setInterval;
globalThis.setInterval = (...args) => interval(...args).unref();
const { reactor } = await import('../../extension/src/core/reactor.js');
const { gameData } = await import('../../extension/src/core/game-api.js');
let spec;
const register = reactor.register;
reactor.register = (value) => {
  spec = value;
};
const { createSweep } = await import('../../extension/src/feats/player/adventure-sweep/index.js');
reactor.register = register;

function setup(used = 0, applyAdventureSweep = () => true) {
  const local = { open: true, used, diamonds: 150, day: 1, uid: '123' };
  const sweep = createSweep({
    myUidStr: () => local.uid,
    serverDayStartMs: () => local.day,
    applyAdventureSweep,
    adventureSweep: () => local,
  });
  const calls = [];
  const net = {
    isSending: () => false,
    async send(cmd, body) {
      calls.push([cmd, body]);
      return { ok: true, data: JSON.stringify({ rcidle: sweep.read().used + 1 }) };
    },
  };
  return { sweep, local, calls, net };
}

test('默认关闭，配置只接受 0～5；0 仅免费，重复触发不补发', async () => {
  assert.deepEqual(spec.defaults, { enabled: false, paid: 0 });
  for (const paid of [0, '1', 2, 3, 4, 5])
    assert.equal(spec.toModuleCfg({ paid }).limit, Number(paid) + 1);
  for (const paid of [null, -1, 6, 1.5, true, 'x'])
    assert.equal(spec.toModuleCfg({ paid }).limit, 1);
  const { sweep, net, calls, local } = setup();
  local.diamonds = null;
  await sweep.step(net, 1);
  await sweep.step(net, 1);
  assert.deepEqual(calls, [[1634, {}]]);
});

test('手动计入，按 50/100 钻检查余额，不猜测后续价格', async () => {
  const { sweep, local, net, calls } = setup();
  sweep.sync({ cmd: 1634, status: 0, data: { rcidle: 1 } });
  for (const balance of [null, undefined, 49, NaN]) {
    local.diamonds = balance;
    await sweep.step(net, 6);
  }
  assert.equal(calls.length, 0);
  for (const balance of [50, 99, 100, 900]) {
    local.diamonds = balance;
    await sweep.step(net, 6);
  }
  assert.equal(sweep.read().used, 3);
  assert.equal(calls.length, 2);
});

test('缺少同步、未解锁或已有请求在途均不发', async () => {
  const { sweep, local, net, calls } = setup(null);
  await sweep.step(net, 3);
  local.used = 0;
  local.open = false;
  await sweep.step(net, 3);
  local.open = true;
  for (const cmd of [1634, 5685]) {
    net.isSending = (id) => id === cmd;
    await sweep.step(net, 3);
  }
  assert.deepEqual(calls, []);
});

test('拒绝、缺字段、未推进、跳档或异常后不盲重试', async () => {
  for (const result of [
    null,
    { ok: false },
    { ok: true, data: {} },
    { ok: true, data: { rcidle: 1 } },
    { ok: true, data: { rcidle: 3 } },
  ]) {
    const { sweep, net } = setup(1);
    let sent = 0;
    net.send = async () => {
      sent++;
      if (!result) throw new Error('timeout');
      return result;
    };
    await sweep.step(net, 6);
    await sweep.step(net, 6);
    assert.equal(sent, 1);
  }
});

test('切角色隔离；日界不自行归零，日更推送后恢复', async () => {
  const { sweep, local, net, calls } = setup(2);
  await sweep.step(net, 2);
  local.uid = '456';
  local.used = 0;
  await sweep.step(net, 1);
  local.uid = '123';
  local.used = 2;
  local.day++;
  await sweep.step(net, 3);
  assert.equal(sweep.read().used, null);
  sweep.sync({ cmd: 10053, data: { rcidle: 0 } });
  await sweep.step(net, 1);
  assert.equal(calls.length, 2);
});

test('自动战斗确认后先同步游戏次数，再通知原生界面；旁听同一回包不重复通知', async (t) => {
  const { game } = await import('../../extension/src/core/game.js');
  const events = [];
  const { sweep, net, local } = setup(2, gameData.applyAdventureSweep);
  const modules = {
    DataCenter: {
      DATA: {
        UserData: {
          UpdateAdventureRcidleNum(n) {
            local.used = n;
            events.push(n);
          },
        },
      },
    },
    EventId: { EventId: { AdventureDataUpdate: 'AdventureDataUpdate' } },
    EventCenter: {
      EVENT: {
        emit(id) {
          events.push([id, local.used]);
        },
      },
    },
  };
  t.mock.method(game, 'get', (name) => modules[name]);
  net.send = async () => {
    const data = { rcidle: 3 };
    sweep.sync({ cmd: 1634, status: 0, data });
    return { ok: true, data };
  };
  await sweep.step(net, 3);
  await sweep.step(net, 3);
  assert.deepEqual(events, [3, ['AdventureDataUpdate', 3]]);
  assert.equal(sweep.read().used, 3);
});

test('切号、跨日、拒绝、跳档和较新进度均不回写旧应答', async () => {
  for (const mode of ['uid', 'day', 'reject', 'jump', 'newer']) {
    const writes = [];
    const { sweep, local, net } = setup(1, (n) => writes.push(n));
    net.send = async () => {
      if (mode === 'uid') local.uid = '456';
      if (mode === 'day') local.day++;
      if (mode === 'newer') local.used = 3;
      return { ok: mode !== 'reject', data: { rcidle: mode === 'jump' ? 3 : 2 } };
    };
    await sweep.step(net, 2);
    assert.deepEqual(writes, [], mode);
  }
});

test('原生通知异常不重复扣钻', async () => {
  const { sweep, net, calls } = setup(2, () => {
    throw new Error('事件不可用');
  });
  await sweep.step(net, 3);
  await sweep.step(net, 3);
  assert.equal(sweep.read().used, 3);
  assert.deepEqual(calls, [[1634, {}]]);
});

test('请求在途关闭不续发，重开按已确认进度补足，刷新后目标已满不发', async () => {
  const { local, net, calls } = setup();
  Object.assign(gameData, {
    myUidStr: () => local.uid,
    serverDayStartMs: () => 1,
    applyAdventureSweep: () => true,
    adventureSweep: () => local,
  });
  let done;
  net.send = () =>
    new Promise((resolve) => {
      calls.push(1634);
      done = resolve;
    });
  const ctx = { net, alive: () => true, on: { push() {}, resp() {} } };
  spec.configure({ enabled: true, ...spec.toModuleCfg({ paid: 1 }) });
  spec.run(ctx);
  spec.configure({ enabled: true, ...spec.toModuleCfg({ paid: 1 }) });
  spec.pause();
  done({ ok: true, data: { rcidle: 1 } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 1);
  spec.run(ctx);
  assert.equal(calls.length, 2);
  done({ ok: true, data: { rcidle: 2 } });
  await new Promise((resolve) => setImmediate(resolve));
  spec.configure({ enabled: false, limit: 3 });
  spec.pause();
  spec.configure({ enabled: true, limit: 2 });
  spec.run(ctx);
  spec.pause();
  local.used = 2;
  await createSweep(gameData).step(net, 2);
  assert.equal(calls.length, 2);
});
