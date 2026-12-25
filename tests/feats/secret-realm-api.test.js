// secret-realm api.js 发包守卫取消语义契约单测：sendSecret/sendSecretJson 的可选 signal 参——
// abort 即收口（哨兵/null，与超时同口径）、已 aborted 信号立即收口、正常应答先 settle 后 abort 无副作用、
// 收口后移除 abort 监听（不泄漏）、无 signal 向后兼容。
// ACL 经 game.get 取 TMWatchNetMgr 单例，猴补注入假通道（同 cq26-excav 口径）；不发包、不摸真实游戏符号。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

// ── 浏览器全局最小桩（模块加载期需要，函数体不触碰）─────────────────────
globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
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

const { game } = await import('../../extension/src/core/game.js');
const { registerSharedValue, sharedValue, reprobe } =
  await import('../../extension/src/core/acl-engine.js');
const { secretRealm } = await import('../../extension/src/feats/activity/secret-realm/api.js');

// ── 假次通道：sendPBV2/send 只捕获回调不上线，应答由用例手动触发 ─────────
/** @type {Function|null} 最近一次 sendPBV2 的应答回调 */
let pbCb = null;
/** @type {Function|null} 最近一次 send(JSON) 的应答回调 */
let jsonCb = null;
const fakeMgr = {
  sendPBV2(cmd, data, target, cb) {
    pbCb = cb;
  },
  send(cmd, data, target, cb) {
    jsonCb = cb;
  },
};
const realGameGet = game.get;
// 游戏常量模块桩：bundle 的命名导出形态（__esModule 且只挂 exports.<名>、无 default），
// teamProtocols 必须能穿透这层壳取到枚举键。
const V2ENUM = {
  ENIGMA_SECRET_ACTIVITY_INFO_GET: 8500,
  ENIGMA_SECRET_TEAM_CREATE: 8501,
  ENIGMA_SECRET_TEAM_INFO: 8502,
  ENIGMA_SECRET_TEAM_APPLY_OP: 8503,
  ENIGMA_SECRET_TEAM_LIST2: 8506,
  ENIGMA_SECRET_TEAM_APPLY_LIST: 8507,
  ENIGMA_SECRET_TEAM_APPLY_OR_CANCEL: 8508,
  ENIGMA_SECRET_TEAM_TO_FIGHT: 8509,
};
const V1_MAP = {
  8500: 9470,
  8501: 9474,
  8502: 9475,
  8503: 9480,
  8506: 9476,
  8507: 9479,
  8508: 9478,
  8509: 9486,
  8510: 8511,
};
const TEAM_INSTANCE = { getV1RequestReplaceId: (id) => V1_MAP[id] || id };
const PabCls = class {
  static getInstance() {
    return TEAM_INSTANCE;
  }
};
/** 印石相关用例的动态桩（缺省 null，不影响其余用例） */
let dcUser = null;
let cq26Cls = null;
game.get = (name) => {
  if (name === 'DataCenter') return dcUser ? { DATA: { UserData: dcUser } } : null;
  if (name === 'CQ26Controller')
    return cq26Cls ? { __esModule: true, CQ26Controller: cq26Cls } : null;
  if (name === 'TMWatchNetMgr') return { __esModule: true, default: { Instance: fakeMgr } };
  if (name === 'PabController') return { __esModule: true, default: PabCls };
  if (name === 'NRequestIdV2') return { __esModule: true, NRequestIdV2: V2ENUM };
  if (name === 'RequestId') return { __esModule: true, RequestId: { PAB_TEAM_MARCH: 8510 } };
  if (name === 'NResponseIdV2') {
    return {
      __esModule: true,
      NResponseIdV2: {
        ENIGMA_SECRET_TEAM_CHANGE: 21512,
        ENIGMA_SECRET_TEAM_MEMBER_CHANGE: 21513,
        ENIGMA_SECRET_TEAM_APPLY_CHANGE: 21514,
        ENIGMA_SECRET_ACTIVITY_INFO: 21538,
      },
    };
  }
  return null;
};
const prevGameConf = sharedValue('gameConf');
after(() => {
  game.get = realGameGet;
  registerSharedValue('gameConf', () => prevGameConf);
});

/** 计 abort 监听挂/摘次数，验证收口后不泄漏 */
function spySignal() {
  const ac = new AbortController();
  const counts = { add: 0, remove: 0 };
  const realAdd = ac.signal.addEventListener.bind(ac.signal);
  const realRemove = ac.signal.removeEventListener.bind(ac.signal);
  ac.signal.addEventListener = (t, fn, o) => {
    if (t === 'abort') counts.add++;
    return realAdd(t, fn, o);
  };
  ac.signal.removeEventListener = (t, fn, o) => {
    if (t === 'abort') counts.remove++;
    return realRemove(t, fn, o);
  };
  return { ac, counts };
}

test('sendSecret：在飞时 abort 即收口回哨兵 -1，并摘除监听', async () => {
  const { ac, counts } = spySignal();
  const p = secretRealm.sendSecret(8521, { x: 1, y: 2 }, ac.signal);
  assert.equal(counts.add, 1);
  ac.abort();
  const r = await p;
  assert.equal(r.code, -1);
  assert.equal(counts.remove, 1);
  // 迟到的应答不得二次 settle（settled 闸）
  pbCb({ pbAckV2: { header: { s: 0 }, data: { late: 1 } } });
  assert.equal((await p).code, -1);
});

test('sendSecret：已 aborted 的信号立即收口，不挂监听', async () => {
  const ac = new AbortController();
  ac.abort();
  const r = await secretRealm.sendSecret(8521, null, ac.signal);
  assert.equal(r.code, -1);
});

test('sendSecret：正常应答先 settle，其后 abort 无副作用且监听已摘', async () => {
  const { ac, counts } = spySignal();
  const p = secretRealm.sendSecret(8521, null, ac.signal);
  pbCb({ pbAckV2: { header: { s: 0 }, data: { ok: 1 } } });
  const r = await p;
  assert.equal(r.code, 0);
  assert.deepEqual(r.data, { ok: 1 });
  assert.equal(counts.remove, 1);
  ac.abort(); // 已 settle：不得改写结果
  assert.equal((await p).code, 0);
});

test('sendSecret：无 signal 向后兼容（应答/超时口径不变）', async () => {
  const p = secretRealm.sendSecret(8521, null);
  pbCb({ pbAckV2: { header: { s: 3, d: 'key.rejected' }, data: null } });
  const r = await p;
  assert.equal(r.code, 3);
  assert.equal(r.reason, 'key.rejected');
});

test('sendSecretJson：在飞时 abort 即收口回 null，并摘除监听', async () => {
  const { ac, counts } = spySignal();
  const p = secretRealm.sendSecretJson(901, {}, ac.signal);
  ac.abort();
  assert.equal(await p, null);
  assert.equal(counts.remove, 1);
});

test('sendSecretJson：正常应答解析 JSON 串，settle 后监听已摘', async () => {
  const { ac, counts } = spySignal();
  const p = secretRealm.sendSecretJson(901, {}, ac.signal);
  jsonCb({ s: 0, d: '{"pointList":[]}' });
  assert.deepEqual(await p, { pointList: [] });
  assert.equal(counts.remove, 1);
});

test('teamProtocols：命名导出形态的常量模块（无 default）也能解析出 V1 协议号', () => {
  const p = secretRealm.teamProtocols();
  assert.deepEqual(
    {
      create: p.create,
      info: p.info,
      teams: p.teams,
      apply: p.apply,
      applyList: p.applyList,
      approve: p.approve,
      march: p.march,
      go: p.go,
    },
    {
      create: 9474,
      info: 9475,
      teams: 9476,
      apply: 9478,
      applyList: 9479,
      approve: 9480,
      march: 8511,
      go: 9486,
    },
  );
  assert.equal(p.infoGet, 9470);
  assert.equal(p.pushTeam, 21512);
  assert.equal(p.pushMember, 21513);
  assert.equal(p.pushApply, 21514);
  assert.equal(p.pushInfo, 21538);
});

// ── 活动快照新旧仲裁：游戏池只由游戏内 UI 刷新，本端 9470 只落缓存 ──

/** 归一前的游戏 info 桩（字段口径同 PabActivityTimeBar） */
function infoRow(over) {
  const now = Date.now();
  return Object.assign(
    {
      type: 1,
      state: 3,
      startTimeMs: now - 26 * 3600e3,
      endTime: now + 22 * 3600e3,
      fightTime: 0,
      currStageEndTimeMs: now + 600e3,
      battleTimeMsList: [now - 23 * 3600e3, now + 600e3],
      prepareTimeSec: 1800,
      fightDurationSec: 3300,
    },
    over,
  );
}

test('activitySnapshot：本端 9470 落地后不被陈旧游戏池遮蔽（周日自动登记即时生效）', () => {
  const sun = Date.now() + 600e3;
  TEAM_INSTANCE.baseActivityInfo = infoRow({ fightTime: 0 });
  assert.equal(secretRealm.activitySnapshot().fightMs, 0, '无缓存时用游戏池');
  // 引擎自己拉的 9470：服务端已把 fightTime 登记为当日周日场，而游戏池未刷新（仍 fightTime=0）
  secretRealm.noteActivityInfo(infoRow({ fightTime: sun }));
  assert.equal(
    secretRealm.activitySnapshot().fightMs,
    sun,
    '缓存更新即生效，不被旧池 fightTime=0 遮蔽（否则周日选项持续置灰、写包闸持续 not-signed）',
  );
  // 游戏内 UI 随后刷新池到更新阶段（state 4）→ 池内容真变化，重新以池为准
  TEAM_INSTANCE.baseActivityInfo = infoRow({ fightTime: sun, state: 4 });
  assert.equal(secretRealm.activitySnapshot().state, 4, '池内容变化后以池为准');
  delete TEAM_INSTANCE.baseActivityInfo;
});

// ── 印石（CQ26）只读探针：解析/身份/控制器状态/门票/本人 UID ──

test('parseActivityInfo：印石 generateSecretTimeSec/teamStartTimeSec 秒→毫秒，enigmaSecretType2 保留', () => {
  delete TEAM_INSTANCE.baseActivityInfo;
  secretRealm.noteActivityInfo(
    infoRow({
      type: 2,
      state: 2,
      enigmaSecretType2: -3,
      generateSecretTimeSec: 1790012345,
      teamStartTimeSec: 1790056789,
    }),
  );
  const s = secretRealm.activitySnapshot();
  assert.equal(s.type, 2);
  assert.equal(s.enigmaSecretType2, -3);
  assert.equal(s.generateSecretMs, 1790012345000);
  assert.equal(s.teamStartMs, 1790056789000);
  // 缺省/0 → 0（面板显示 —）
  secretRealm.noteActivityInfo(infoRow());
  const v1 = secretRealm.activitySnapshot();
  assert.equal(v1.generateSecretMs, 0);
  assert.equal(v1.teamStartMs, 0);
  assert.equal(v1.enigmaSecretType2, 0);
});

test('isCq26SecretRealm / secretRealmGen：控制器权威 → UserData 标记 → 在期快照三层回退', () => {
  delete TEAM_INSTANCE.baseActivityInfo;
  delete TEAM_INSTANCE.isCq26;
  dcUser = null;
  // ① 快照判据：type=2 且 enigmaSecretType2=-3 且未过期 → 印石
  secretRealm.noteActivityInfo(
    infoRow({ type: 2, state: 1, endTime: Date.now() + 3600e3, enigmaSecretType2: -3 }),
  );
  assert.equal(secretRealm.isCq26SecretRealm(), true);
  assert.equal(secretRealm.secretRealmGen(), 'cq26');
  // 过期的印石快照不算
  secretRealm.noteActivityInfo(
    infoRow({ type: 2, state: 1, endTime: Date.now() - 1000, enigmaSecretType2: -3 }),
  );
  assert.equal(secretRealm.isCq26SecretRealm(), false);
  // 常规季快照 → v1
  secretRealm.noteActivityInfo(infoRow());
  assert.equal(secretRealm.isCq26SecretRealm(), false);
  assert.equal(secretRealm.secretRealmGen(), 'v1');
  // ② UserData 标记（常规季快照下仍能判印石）
  dcUser = { enigmaSecretType2: -3, enigmaSecretType: -2 };
  assert.equal(secretRealm.isCq26SecretRealm(), true);
  dcUser = { enigmaSecretType2: 0, enigmaSecretType: -2 };
  assert.equal(secretRealm.isCq26SecretRealm(), false);
  dcUser = null;
  // ③ 控制器 isCq26() 权威优先
  TEAM_INSTANCE.isCq26 = () => true;
  assert.equal(secretRealm.isCq26SecretRealm(), true);
  TEAM_INSTANCE.isCq26 = () => false;
  secretRealm.noteActivityInfo(
    infoRow({ type: 2, state: 1, endTime: Date.now() + 3600e3, enigmaSecretType2: -3 }),
  );
  assert.equal(secretRealm.isCq26SecretRealm(), false, '控制器有 isCq26 时不看回退判据');
  delete TEAM_INSTANCE.isCq26;
  secretRealm.noteActivityInfo(infoRow());
});

test('selfUidText：StrUid 优先，getter 抛错回退 UID（不做 Number 转换）', () => {
  dcUser = { StrUid: '900000000000000001', UID: 'x' };
  assert.equal(secretRealm.selfUidText(), '900000000000000001');
  dcUser = {
    get StrUid() {
      throw new Error('uid not ready');
    },
    UID: {
      toString: () => '9223372036854775807',
      toNumber() {
        throw new Error('must not coerce');
      },
    },
  };
  assert.equal(secretRealm.selfUidText(), '9223372036854775807');
  dcUser = null;
  assert.equal(secretRealm.selfUidText(), '');
});

test('cq26Status：CQ26Controller 命名导出类 → status 秒转毫秒 + theftData.canSteal.citySpecId', () => {
  let inst = {
    status: {
      cid: 73,
      round: 4,
      status: 20,
      beginTime: 1790000000,
      endTime: 1790086400,
      stealBeginTime: 1790003600,
      stealEndTime: 1790007200,
      treasuryBeginTime: 1790001000,
      treasuryEndTime: 1790002000,
    },
    theftData: { canSteal: { citySpecId: 8123 } },
  };
  cq26Cls = class {
    static getInstance() {
      return inst;
    }
  };
  reprobe('CQ26Controller.cls');
  const st = secretRealm.cq26Status();
  assert.deepEqual(
    {
      cid: st.cid,
      round: st.round,
      status: st.status,
      beginMs: st.beginMs,
      endMs: st.endMs,
      stealBeginMs: st.stealBeginMs,
      stealEndMs: st.stealEndMs,
      treasuryBeginMs: st.treasuryBeginMs,
      treasuryEndMs: st.treasuryEndMs,
      canSteal: st.canSteal,
      canStealSpecId: st.canStealSpecId,
    },
    {
      cid: 73,
      round: 4,
      status: 20,
      beginMs: 1790000000000,
      endMs: 1790086400000,
      stealBeginMs: 1790003600000,
      stealEndMs: 1790007200000,
      treasuryBeginMs: 1790001000000,
      treasuryEndMs: 1790002000000,
      canSteal: true,
      canStealSpecId: 8123,
    },
  );
  // 未可夺宝 / 实例缺失 / status 缺失 → 明确回值或 null（不误判）
  inst.theftData = { canSteal: null };
  assert.equal(secretRealm.cq26Status().canSteal, false);
  inst.status = null;
  assert.equal(secretRealm.cq26Status(), null);
  inst = null;
  assert.equal(secretRealm.cq26Status(), null);
  cq26Cls = null;
  reprobe('CQ26Controller.cls');
});

test('cq26Ticket：dataConfig(52000377) → 门票道具 id → UserData.getItemAmount；读不到回 null', () => {
  registerSharedValue('gameConf', () => ({
    dataConfig: (k) => (k === 52000377 ? 41099 : 0),
  }));
  dcUser = {
    getItemAmount: (id) => (id === 41099 ? 3 : 0),
  };
  assert.deepEqual(secretRealm.cq26Ticket(), { itemId: 41099, count: 3 });
  dcUser = {
    getItemAmount: () => {
      throw new Error('bag not ready');
    },
  };
  assert.deepEqual(secretRealm.cq26Ticket(), { itemId: 41099, count: null });
  registerSharedValue('gameConf', () => ({ dataConfig: () => 0 }));
  assert.deepEqual(secretRealm.cq26Ticket(), { itemId: 0, count: null });
  registerSharedValue('gameConf', () => ({}));
  assert.deepEqual(secretRealm.cq26Ticket(), { itemId: 0, count: null });
  dcUser = null;
  registerSharedValue('gameConf', () => prevGameConf);
});
