// 寻宝行会离线集成：假 ctx/net/storage，锁定发现→复验→计数→出征链路及暂停/超时安全边界。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '', reload() {} },
  document: {},
};
globalThis.document = globalThis.document || {
  createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  head: { appendChild() {} },
  body: { appendChild() {} },
  addEventListener() {},
  querySelector: () => null,
};
globalThis.chrome = globalThis.chrome || {
  runtime: { id: 'test', sendMessage() {}, getURL: (s) => s, onMessage: { addListener() {} } },
};

const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

const { gameData, worldMap } = await import('../../extension/src/core/game-api.js');
const { storage } = await import('../../extension/src/core/storage.js');
const { Battle } = await import('../../extension/src/core/battle.js');
const { march } = await import('../../extension/src/core/march.js');
const { reactor } = await import('../../extension/src/core/reactor.js');
const { CAPS } = await import('../../extension/src/core/acl-engine.js');
const { MENU, collectFeatureIds } = await import('../../extension/src/core/menu.js');
const { todayStr } = await import('../../extension/src/core/util.js');
const guild = await import('../../extension/src/feats/alliance/treasure-guild/index.js');

const NOW = 1794585600 + 300;
const orig = {
  serverTime: gameData.serverTime,
  inAlliance: gameData.inAlliance,
  myUidStr: gameData.myUidStr,
  serverId: worldMap.serverId,
  canMarch: march.canMarch,
  plan: Battle.prototype.plan,
  get: storage.data.get,
  set: storage.data.set,
};

let alive;
let controller;
let storageSaved;
let storageFail;
let messages;
let points;
let serverCount;
let attackRet;
let canMarch;
let sent;
let respond;
let onSend;
let simulateWire;
let selectedPresets;
let planFactory;
let pushHandlers;
let reqHandlers;

function ret(data, code = 0) {
  return { ok: code === 0, code, data, reason: code === 0 ? null : 'test rejection' };
}

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function pointId(x, y) {
  return 1 + y * 512 + Math.floor(x / 2) + (y & 1);
}

function message(id, x, y, quality = 2) {
  return {
    id,
    type: 2,
    endTime: NOW + 600,
    data: JSON.stringify({ quality, bossPt: pointId(x, y) }),
  };
}

function guard(x = 100, y = 200, id = 'guard-1') {
  return { id: '3001', pointType: 32, x, y, tmwb: { id, quality: 2 } };
}

function defaultPlanFactory() {
  return {
    preset(value) {
      selectedPresets.push(value);
      return this;
    },
    adjust() {
      return this;
    },
    build() {
      const selected = selectedPresets[selectedPresets.length - 1];
      return {
        armyListNew: selected === 1 ? [{ id: 1, num: 100 }] : [{ id: 2, num: 200 }],
        heroList: [],
        trapList: [],
        formationV2: 0,
        extraArmy: {},
        presetHasHeroes: false,
      };
    },
  };
}

const fakeNet = {
  install: () => true,
  sendGuarded: async (cmd, data) => {
    sent.push({ cmd, data });
    if (onSend) onSend(cmd, data);
    if (cmd === 902 && simulateWire) {
      const handler = reqHandlers.get(902);
      if (handler) handler({ data });
    }
    return respond(cmd, data);
  },
};
const fakeCtx = {
  alive: () => alive,
  get signal() {
    return controller.signal;
  },
  net: fakeNet,
  on: {
    push(cmd, handler) {
      pushHandlers.set(cmd, handler);
    },
    req(cmd, handler) {
      reqHandlers.set(cmd, handler);
    },
  },
};

const spec = reactor.list().find((item) => item.id === 'treasureGuild');
assert.ok(guild.installForTest(fakeCtx));

/** 重开一个模块激活并等待日账读回，便于注入跨轮持久状态。 */
async function restart(saved, options = {}) {
  alive = false;
  spec.pause();
  guild.resetForTest();
  storageSaved = saved;
  storageFail = !!options.failStorage;
  guild.configureForTest({ presets: options.presets || [1] });
  await guild.cycleRun(); // 踢异步读回；未 loaded 时不会发包
  await tick();
  pushHandlers = new Map();
  reqHandlers = new Map();
  guild.bindSubscriptionsForTest(fakeCtx); // 只登记订阅，不启动真实 cycle 定时器
  alive = true;
}

beforeEach(async () => {
  alive = false;
  controller = new AbortController();
  storageSaved = null;
  storageFail = false;
  messages = [];
  points = [];
  serverCount = 0;
  attackRet = ret({});
  canMarch = true;
  sent = [];
  onSend = null;
  simulateWire = true;
  selectedPresets = [];
  planFactory = defaultPlanFactory;
  pushHandlers = new Map();
  reqHandlers = new Map();
  gameData.serverTime = () => NOW;
  gameData.inAlliance = () => null;
  gameData.myUidStr = () => '100';
  worldMap.serverId = () => 77;
  march.canMarch = () => canMarch;
  Battle.prototype.plan = function () {
    return planFactory();
  };
  storage.data.get = async () => {
    if (storageFail) throw new Error('storage unavailable');
    return storageSaved;
  };
  storage.data.set = async (key, value) => {
    storageSaved = value;
  };
  respond = (cmd) => {
    if (cmd === 1680)
      return ret({ selfDataList: messages, otherDataList: [], lastOtherDataId: '' });
    if (cmd === 901) return ret({ pointList: points, marchList: [] });
    if (cmd === 1026) return ret({ tmwbhrrn: serverCount });
    if (cmd === 902) return attackRet;
    return ret({});
  };
  await restart(null);
});

afterEach(() => {
  alive = false;
  spec.pause();
  gameData.serverTime = orig.serverTime;
  gameData.inAlliance = orig.inAlliance;
  gameData.myUidStr = orig.myUidStr;
  worldMap.serverId = orig.serverId;
  march.canMarch = orig.canMarch;
  Battle.prototype.plan = orig.plan;
  storage.data.get = orig.get;
  storage.data.set = orig.set;
});

test('reactor 依赖能力全部已登记，不存在安装期未知符号', () => {
  for (const symbol of spec.symbols) {
    assert.equal(typeof CAPS[symbol.replace(/\?$/, '')], 'function', symbol);
  }
});

test('面板默认关闭，配置保序归一并显示今日次数', () => {
  const ids = new Set(collectFeatureIds({ children: MENU }));
  assert.ok(ids.has('treasureGuild'));
  assert.equal(spec.defaults.enabled, false);
  assert.equal(spec.offInCombat, true);
  assert.deepEqual(spec.toModuleCfg({ enabled: true, presets: [3, '1', 3] }), {
    enabled: true,
    presets: [3, 1],
  });
  assert.equal(spec.fields.find((field) => field.key === 'todayAttacks').get(), '已完成 0/20');
});

test('完整链路锁定 1680→901→1026→902 的精确请求外形', async () => {
  messages = [message('msg-1', 100, 200)];
  points = [guard()];
  assert.equal(await guild.cycleRun(), 1000);
  assert.deepEqual(sent, [
    { cmd: 1680, data: { type: 2, prePageLastId: '0' } },
    {
      cmd: 901,
      data: { x: 100, y: 200, k: 77, rid: 0, width: 20, height: 20, marchInfo: true, viewLevel: 0 },
    },
    { cmd: 1026, data: {} },
    {
      cmd: 902,
      data: {
        marchType: 36,
        x: 100,
        y: 200,
        armyList: [{ id: 1, num: 100 }],
        armyListNew: [{ id: 1, num: 100 }],
        heroList: [],
        trapList: [],
        break: 0,
        formation: 0,
        formationV2: 0,
        extraArmy: {},
        ext: { autoRH: 1 },
      },
    },
  ]);
  assert.equal(storageSaved.counts.attacks, 1);
  assert.deepEqual(storageSaved.seen, ['guard-1']);
});

test('10018 高级实体可绕过消息直接进入复验链路，低品质推送不触发 901', async () => {
  await guild.cycleRun(); // 首轮兜底后订阅仍须有效，不能被轮次推进误判为旧激活
  sent = [];
  const handler = pushHandlers.get(10018);
  handler({ data: { pointInfos: [guard(30, 40, 'push-guard'), guard(31, 41, 'other')] } });
  points = [guard(30, 40, 'push-guard')];
  points[0].tmwb.quality = 2;
  await guild.cycleRun();
  assert.ok(sent.some((item) => item.cmd === 901 && item.data.x === 30));
  assert.equal(sent.filter((item) => item.cmd === 902 && item.data.x === 30).length, 1);

  sent = [];
  handler({ data: { pointInfos: [{ ...guard(50, 60, 'low'), tmwb: { id: 'low', quality: 1 } }] } });
  await guild.cycleRun();
  assert.equal(
    sent.some((item) => item.cmd === 901),
    false,
  );
  assert.equal(
    sent.some((item) => item.cmd === 902),
    false,
  );
});

test('10725 高级消息推送立即并入候选，并由 901 复核当前实体', async () => {
  pushHandlers.get(10725)({ data: message('push-message', 70, 80) });
  points = [guard(70, 80, 'fresh-guard')];
  await guild.cycleRun();
  assert.equal(
    sent.filter((item) => item.cmd === 902 && item.data.x === 70 && item.data.y === 80).length,
    1,
  );
});

test('实时推送中断慢 1680 分页等待，并立即完成复验与出征', async () => {
  points = [guard(90, 91, 'live-guard')];
  let releaseDiscovery;
  let markDiscovery;
  const discoveryStarted = new Promise((resolve) => {
    markDiscovery = resolve;
  });
  const discoveryResult = new Promise((resolve) => {
    releaseDiscovery = resolve;
  });
  respond = (cmd) => (cmd === 1680 ? discoveryResult : fakeNetResponse(cmd));
  onSend = (cmd) => {
    if (cmd === 1680) markDiscovery();
  };

  const round = guild.cycleRun();
  await discoveryStarted;
  pushHandlers.get(10018)({ data: { pointInfos: [guard(90, 91, 'live-guard')] } });
  await tick();

  assert.ok(sent.some((item) => item.cmd === 901 && item.data.x === 90));
  assert.equal(sent.filter((item) => item.cmd === 902 && item.data.x === 90).length, 1);
  releaseDiscovery(ret({ selfDataList: [], otherDataList: [], lastOtherDataId: '' }));
  await round;
});

test('旧 902 迟到成功不得删除同坐标新推送候选', async () => {
  messages = [message('old-message', 100, 200)];
  points = [guard(100, 200, 'old-guard')];
  let releaseAttack;
  let markAttack;
  const attackStarted = new Promise((resolve) => {
    markAttack = resolve;
  });
  const attackResult = new Promise((resolve) => {
    releaseAttack = resolve;
  });
  respond = (cmd) => (cmd === 902 ? attackResult : fakeNetResponse(cmd));
  onSend = (cmd) => {
    if (cmd === 902) markAttack();
  };

  const oldRound = guild.cycleRun();
  await attackStarted;
  pushHandlers.get(10018)({ data: { pointInfos: [guard(100, 200, 'new-guard')] } });
  releaseAttack(ret({}));
  await oldRound;

  messages = [];
  points = [guard(100, 200, 'new-guard')];
  sent = [];
  await guild.cycleRun();
  assert.ok(sent.some((item) => item.cmd === 901 && item.data.x === 100));
  assert.equal(sent.filter((item) => item.cmd === 902 && item.data.x === 100).length, 1);
});

test('同一守卫 id 当日去重，第二轮不再查询计数或出征', async () => {
  messages = [message('msg-1', 100, 200)];
  points = [guard()];
  await guild.cycleRun();
  sent = [];
  await guild.cycleRun();
  assert.deepEqual(
    sent.map((item) => item.cmd),
    [1680, 901],
  );
  assert.equal(storageSaved.counts.attacks, 1);
});

test('901 不复验到高级实体时绝不发车', async () => {
  messages = [message('msg-1', 100, 200)];
  points = [{ ...guard(), tmwb: { id: 'guard-1', quality: 1 } }];
  await guild.cycleRun();
  assert.deepEqual(
    sent.map((item) => item.cmd),
    [1680, 901],
  );
  assert.equal(storageSaved.counts.attacks || 0, 0);
});

test('预设队列按顺序跳过无兵预设，再选第一个可用预设', async () => {
  messages = [message('msg-1', 100, 200)];
  points = [guard()];
  planFactory = () => {
    let selected;
    return {
      preset(value) {
        selected = value;
        selectedPresets.push(value);
        return this;
      },
      adjust() {
        return this;
      },
      build() {
        return {
          armyListNew: selected === 1 ? [] : [{ id: 2, num: 200 }],
          heroList: [],
          trapList: [],
          formationV2: 0,
          extraArmy: {},
          presetHasHeroes: false,
        };
      },
    };
  };
  guild.configureForTest({ presets: [1, 2] });
  await guild.cycleRun();
  assert.deepEqual(selectedPresets, [1, 2]);
  assert.deepEqual(sent.find((item) => item.cmd === 902).data.armyListNew, [{ id: 2, num: 200 }]);
});

test('服务器计数达到 20 时停止派兵；本地 20 时连发现请求也不发', async () => {
  messages = [message('msg-1', 100, 200)];
  points = [guard()];
  serverCount = 20;
  await guild.cycleRun();
  assert.equal(
    sent.some((item) => item.cmd === 902),
    false,
  );
  assert.equal(
    sent.some((item) => item.cmd === 1026),
    true,
  );

  sent = [];
  await restart({ date: todayStr(NOW), counts: { attacks: 20 }, seen: [] });
  await guild.cycleRun();
  assert.deepEqual(sent, []);
});

test('服务器计数缺失或畸形时失败关闭，不发 902', async () => {
  messages = [message('msg-1', 100, 200)];
  points = [guard()];
  respond = (cmd) => (cmd === 1026 ? ret({}) : fakeNetResponse(cmd));
  await guild.cycleRun();
  assert.equal(
    sent.some((item) => item.cmd === 902),
    false,
  );
});

/** 除指定协议外复用默认应答。 */
function fakeNetResponse(cmd) {
  if (cmd === 1680) return ret({ selfDataList: messages, otherDataList: [], lastOtherDataId: '' });
  if (cmd === 901) return ret({ pointList: points, marchList: [] });
  if (cmd === 1026) return ret({ tmwbhrrn: serverCount });
  if (cmd === 902) return attackRet;
  return ret({});
}

test('日账读取失败时不发包，下一轮可恢复', async () => {
  messages = [message('msg-1', 100, 200)];
  points = [guard()];
  await restart(null, { failStorage: true });
  assert.equal(await guild.cycleRun(), 1000);
  assert.deepEqual(sent, []);
  storageFail = false;
  guild.resetForTest();
  guild.configureForTest({ presets: [1] });
  await guild.cycleRun();
  await tick();
  spec.pause();
  pushHandlers = new Map();
  reqHandlers = new Map();
  alive = false;
  guild.bindSubscriptionsForTest(fakeCtx);
  alive = true;
  await guild.cycleRun();
  assert.ok(sent.some((item) => item.cmd === 902));
});

test('901 在飞期间暂停，迟到应答不得触发计数或 902', async () => {
  messages = [message('msg-1', 100, 200)];
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  respond = (cmd) => (cmd === 901 ? pending : fakeNetResponse(cmd));
  const running = guild.cycleRun();
  await tick();
  assert.ok(sent.some((item) => item.cmd === 901));
  alive = false;
  controller.abort();
  spec.pause();
  release(ret({ pointList: [guard()], marchList: [] }));
  await running;
  assert.equal(
    sent.some((item) => item.cmd === 1026),
    false,
  );
  assert.equal(
    sent.some((item) => item.cmd === 902),
    false,
  );
  assert.equal(storageSaved.counts.attacks || 0, 0);
});

test('902 未上线超时不占次数并允许重试；已上线超时保留额度', async () => {
  messages = [message('msg-1', 100, 200)];
  points = [guard()];
  attackRet = ret(null, -1);
  simulateWire = false;
  await guild.cycleRun();
  assert.equal(storageSaved.counts.attacks || 0, 0);
  sent = [];
  await guild.cycleRun();
  assert.equal(sent.filter((item) => item.cmd === 902).length, 1);

  await restart(null);
  messages = [message('msg-1', 100, 200)];
  points = [guard()];
  attackRet = ret(null, -1);
  simulateWire = true;
  await guild.cycleRun();
  assert.equal(storageSaved.counts.attacks, 1);
  sent = [];
  await guild.cycleRun();
  assert.equal(
    sent.some((item) => item.cmd === 902),
    false,
  );
});

test('服务器明确拒绝不占日次数，保留候选但冷却期间不重复发包', async () => {
  messages = [message('msg-1', 100, 200)];
  points = [guard()];
  attackRet = ret(null, 1001);
  await guild.cycleRun();
  assert.equal(storageSaved.counts.attacks || 0, 0);
  sent = [];
  await guild.cycleRun();
  assert.deepEqual(sent, []);
});

test('1680 分页游标连续，第二页高级候选也会复验出征', async () => {
  let page = 0;
  respond = (cmd) => {
    if (cmd === 1680) {
      page++;
      return ret(
        page === 1
          ? {
              selfDataList: [],
              otherDataList: [message('page-1', 300, 400, 1)],
              lastOtherDataId: 'not-the-request-cursor',
            }
          : { selfDataList: [message('page-2', 100, 200)], otherDataList: [], lastOtherDataId: '' },
      );
    }
    return fakeNetResponse(cmd);
  };
  points = [guard()];
  await guild.cycleRun();
  assert.deepEqual(
    sent.filter((item) => item.cmd === 1680).map((item) => item.data.prePageLastId),
    ['0', 'page-1'],
  );
  assert.ok(sent.some((item) => item.cmd === 902));
});

test('无行军槽时保留推送候选，槽位恢复后立即出征', async () => {
  canMarch = false;
  pushHandlers.get(10018)({ data: { pointInfos: [guard(30, 40, 'waiting-guard')] } });
  points = [guard(30, 40, 'waiting-guard')];
  await guild.cycleRun();
  assert.deepEqual(sent, []);

  canMarch = true;
  await guild.cycleRun();
  assert.ok(sent.some((item) => item.cmd === 901 && item.data.x === 30));
  assert.equal(sent.filter((item) => item.cmd === 902 && item.data.x === 30).length, 1);
});

test('预设暂时无兵时保留推送候选，兵力恢复后立即出征', async () => {
  planFactory = () => ({
    preset() {
      return this;
    },
    adjust() {
      return this;
    },
    build() {
      return { armyListNew: [], heroList: [], trapList: [], formationV2: 0, extraArmy: {} };
    },
  });
  pushHandlers.get(10018)({ data: { pointInfos: [guard(30, 40, 'waiting-army')] } });
  points = [guard(30, 40, 'waiting-army')];
  await guild.cycleRun();
  assert.deepEqual(sent, []);

  planFactory = defaultPlanFactory;
  await guild.cycleRun();
  assert.equal(sent.filter((item) => item.cmd === 902 && item.data.x === 30).length, 1);
});

test('901 已有本人 36 型行军时不再派重复车队', async () => {
  messages = [message('msg-1', 100, 200)];
  points = [guard()];
  respond = (cmd) => {
    if (cmd === 901) {
      return ret({
        pointList: points,
        marchList: [
          { marchInfo: { marchType: 36, uid: '100', state: 1, target: { tx: 100, ty: 200 } } },
        ],
      });
    }
    return fakeNetResponse(cmd);
  };
  await guild.cycleRun();
  assert.equal(
    sent.some((item) => item.cmd === 1026),
    false,
  );
  assert.equal(
    sent.some((item) => item.cmd === 902),
    false,
  );
});

test('本地 19 次只放行最后一次攻击，随后不再发车', async () => {
  await restart({ date: todayStr(NOW), counts: { attacks: 19 }, seen: [] });
  messages = [message('msg-1', 100, 200), message('msg-2', 102, 202)];
  points = [guard(), guard(102, 202, 'guard-2')];
  await guild.cycleRun();
  assert.equal(sent.filter((item) => item.cmd === 902).length, 1);
  assert.equal(storageSaved.counts.attacks, 20);
  sent = [];
  await guild.cycleRun();
  assert.equal(
    sent.some((item) => item.cmd === 902),
    false,
  );
});

test('跨日清空旧 counts/seen，同一守卫 id 可再次攻击', async () => {
  await restart({ date: '2000-01-01', counts: { attacks: 20 }, seen: ['guard-1'] });
  messages = [message('msg-1', 100, 200)];
  points = [guard()];
  await guild.cycleRun();
  assert.ok(sent.some((item) => item.cmd === 902));
  assert.equal(storageSaved.counts.attacks, 1);
  assert.equal(storageSaved.date, todayStr(NOW));
});

test('902 在飞时暂停再激活，迟到成功仍如实入账且不重复攻击', async () => {
  messages = [message('msg-1', 100, 200)];
  points = [guard()];
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  respond = (cmd) => (cmd === 902 ? pending : fakeNetResponse(cmd));
  const running = guild.cycleRun();
  await tick();
  assert.equal(sent.filter((item) => item.cmd === 902).length, 1);
  alive = false;
  spec.pause();
  pushHandlers = new Map();
  reqHandlers = new Map();
  alive = true;
  guild.bindSubscriptionsForTest(fakeCtx);
  release(ret({}));
  await running;
  assert.equal(storageSaved.counts.attacks, 1);
  sent = [];
  await guild.cycleRun();
  assert.equal(
    sent.some((item) => item.cmd === 902),
    false,
  );
});

test('需要英雄的预设为空时跳过，继续尝试队列后续预设', async () => {
  messages = [message('msg-1', 100, 200)];
  points = [guard()];
  planFactory = () => {
    let selected;
    return {
      preset(value) {
        selected = value;
        selectedPresets.push(value);
        return this;
      },
      adjust() {
        return this;
      },
      build() {
        return {
          armyListNew: [{ id: selected, num: 100 }],
          heroList: selected === 1 ? [] : [{ id: 9 }],
          trapList: [],
          formationV2: 0,
          extraArmy: {},
          presetHasHeroes: true,
        };
      },
    };
  };
  guild.configureForTest({ presets: [1, 2] });
  await guild.cycleRun();
  assert.deepEqual(selectedPresets, [1, 2]);
  assert.deepEqual(sent.find((item) => item.cmd === 902).data.heroList, [{ id: 9 }]);
});

test('空队列、明确退盟或无行军槽时均不发任何请求', async () => {
  messages = [message('msg-1', 100, 200)];
  points = [guard()];
  guild.configureForTest({ presets: [] });
  await guild.cycleRun();
  assert.deepEqual(sent, []);

  await restart(null);
  gameData.inAlliance = () => false;
  await guild.cycleRun();
  assert.deepEqual(sent, []);

  gameData.inAlliance = () => null;
  canMarch = false;
  await guild.cycleRun();
  assert.deepEqual(
    sent.map((item) => item.cmd),
    [1680],
  );
});
