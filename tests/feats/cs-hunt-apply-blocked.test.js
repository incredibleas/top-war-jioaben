// 夺宝奇兵队长审批回归（2026-12-24）：
//   1) 队伍满员（memberCount=5）时池内申请不得排「同意」：此时 7523 必被服务器拒，还会把申请人
//      误记 #approved，导致同一队里此后再申请被永久跳过——留待 7528 兜底在有空位后重列再审；
//   2) 7523 业务拒（code!=0）不记 #approved：申请若仍在服务器列表，7528 重列必须能再次审批。
import { test, mock, after } from 'node:test';
import assert from 'node:assert/strict';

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

const MY_UID = '14179309129759';
const APPLICANT_UID = '15975738020146';
const TEAM_ID = '4980362561169024002';
const SERVER_SEC = 1797678000; // 2026-12-19 19:00:00 CST（周六第三场窗口内）
const dataCenterModule = { DATA: { ServerTime: SERVER_SEC, UserData: { UID: MY_UID } } };
let ctrlInstance = null;
class FakeCSHuntController {
  static getInstance() {
    return ctrlInstance;
  }
}
globalThis.__require = (name) => {
  if (name === 'DataCenter') return dataCenterModule;
  if (name === 'CSHuntController') return { CSHuntController: FakeCSHuntController };
  return null;
};
after(() => {
  delete globalThis.__require;
});

await import('../../extension/src/core/game-api.js');
const { TeamEngine } = await import('../../extension/src/feats/activity/cs-hunt/engine-team.js');
const {
  ACK_APPLY_LIST,
  ACK_INFO,
  FIELD_APPLY_CHANGE,
  FIELD_TEAM_CHANGE,
  REQ_INFO,
  REQ_TEAM_APPLY_LIST,
  REQ_TEAM_APPLY_OP,
  TEAM_STATUS,
} = await import('../../extension/src/feats/activity/cs-hunt/constants.js');

/**
 * 假 PB 请求字段名（7523/7528 的 sendPB 内层键），与 src/constants REQ_FIELD 同口径。
 * 断言只看记录下的 body，键名从常量表取，避免测试硬编码协议字段。
 */
const REQ_FIELD_APPLY_OP = 'crossTreasureTeamApplyOp';

/**
 * 装配 TeamEngine 测试台（主跑/队长视角）：假控制器快照 + 假 net（记录 cmd+body）+ 捕获 push/resp 订阅。
 * @param {{applyResults?: Array<{code:number, reason?:string}>}} [opts]
 */
function buildHarness(opts = {}) {
  const sent = [];
  const applyResults = (opts.applyResults || [{ code: 0 }]).slice();
  const pushes = {};
  const resps = {};
  ctrlInstance = {
    team: null,
    csHuntInfo: null,
    open: 1,
    huntCount: 2,
    lastRecoverTimeMill: 0,
    lastRound: false,
    isOpenCSTeamHunt: () => true,
  };
  const net = {
    isSending: () => false,
    sendGuarded: async (cmd, body) => {
      sent.push({ cmd, body });
      if (cmd === REQ_TEAM_APPLY_OP) {
        const r = applyResults.length ? applyResults.shift() : { code: 0 };
        return {
          ok: r.code === 0,
          code: r.code,
          data: r.code === 0 ? { header: { s: 0 } } : { header: { s: r.code, d: r.reason } },
        };
      }
      return { ok: true, code: 0, data: { header: { s: 0 } } };
    },
  };
  const env = {
    alive: () => true,
    cfg: () =>
      Object.assign(
        {
          mode: 'main',
          targetMemberNum: 5,
          waitMin: 3,
          rolePool: [{ uid: APPLICANT_UID, name: '申请人' }],
          rejectOutsidePool: false,
          autoSwitchToHelper: false,
          useBeaconWhenShort: false,
          modeBySession: false,
          presetPool: [], // 无可用预设 → #marchFull 直接 false，tick 在审批之后早退，不涉出兵
        },
        opts.cfg || {},
      ),
    net: () => net,
    onWake: () => {}, // 手动 await engine.tick()，不让推送唤醒重入
  };
  const engine = new TeamEngine(env);
  const ctx = {
    on: {
      push(cmd, fn) {
        (pushes[cmd] || (pushes[cmd] = [])).push(fn);
      },
      resp(cmd, fn) {
        (resps[cmd] || (resps[cmd] = [])).push(fn);
      },
    },
  };
  engine.start(ctx);
  // 7501 应答喂入时段表（open=1 且当前服务器时刻落在时段内）→ #gateActivity 放行
  for (const fn of resps[REQ_INFO] || []) {
    fn({
      data: {
        [ACK_INFO]: {
          open: 1,
          openTime: [{ beginMill: (SERVER_SEC - 600) * 1000, endMill: (SERVER_SEC + 600) * 1000 }],
        },
      },
    });
  }
  return {
    engine,
    sent,
    firePush(cmd, evData) {
      for (const fn of pushes[cmd] || []) fn({ data: evData });
    },
    fireResp(cmd, evData) {
      for (const fn of resps[cmd] || []) fn({ data: evData });
    },
    applyOps() {
      return sent
        .filter((s) => s.cmd === REQ_TEAM_APPLY_OP)
        .map((s) => (s.body && s.body[REQ_FIELD_APPLY_OP]) || {});
    },
  };
}

/** 本人当队长的队伍快照（memberCount 由 member 长度决定）。 */
function leaderTeam(memberUids) {
  return {
    id: TEAM_ID,
    uid: MY_UID,
    cfg: 1,
    status: TEAM_STATUS.WAITING,
    treasureId: TEAM_ID,
    member: memberUids.map((uid) => ({ uid, power: 1000, marchId: '0' })),
  };
}

test('满员时池内申请不排同意（不打必被拒的 7523），空位放出后由 7528 重列审批', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness();
  t.after(() => h.engine.stop());

  // 5/5 满员（含队长）
  h.firePush(21371, {
    [FIELD_TEAM_CHANGE]: { team: leaderTeam([MY_UID, APPLICANT_UID, '1003', '1004', '1005']) },
  });
  h.firePush(21374, {
    [FIELD_APPLY_CHANGE]: { teamId: TEAM_ID, uid: APPLICANT_UID, op: 1 },
  });
  await h.engine.tick();
  assert.equal(h.applyOps().length, 0, '满员期的池内申请应挂起，不得发 7523');

  // 有人离队（4/5）→ 7528 兜底重列该申请 → 同意放行
  h.firePush(21371, {
    [FIELD_TEAM_CHANGE]: { team: leaderTeam([MY_UID, APPLICANT_UID, '1003', '1004']) },
  });
  h.fireResp(REQ_TEAM_APPLY_LIST, {
    [ACK_APPLY_LIST]: { apply: [{ uid: APPLICANT_UID, teamId: TEAM_ID }] },
  });
  await h.engine.tick();
  const ops = h.applyOps();
  assert.equal(ops.length, 1, '有空位后重列的申请必须补发 7523');
  assert.equal(String(ops[0].op), '1', '池内申请应发同意 op=1');
  assert.equal(String(ops[0].uid), APPLICANT_UID);
});

test('7523 业务拒（非满员的瞬时拒）不记已处理：7528 重列可再次审批', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness({ applyResults: [{ code: 3, reason: 'ava_team_tips_011' }, { code: 0 }] });
  t.after(() => h.engine.stop());

  // 4/5 未满
  h.firePush(21371, {
    [FIELD_TEAM_CHANGE]: { team: leaderTeam([MY_UID, APPLICANT_UID, '1003', '1004']) },
  });
  h.firePush(21374, {
    [FIELD_APPLY_CHANGE]: { teamId: TEAM_ID, uid: APPLICANT_UID, op: 1 },
  });
  await h.engine.tick();
  assert.equal(h.applyOps().length, 1, '首次申请应发 7523');

  // 首次被 server 业务拒 → 申请仍在列表 → 7528 重列时必须再审
  h.fireResp(REQ_TEAM_APPLY_LIST, {
    [ACK_APPLY_LIST]: { apply: [{ uid: APPLICANT_UID, teamId: TEAM_ID }] },
  });
  await h.engine.tick();
  assert.equal(h.applyOps().length, 2, '业务拒后不得记已处理，重列必须再次发 7523');

  // 第二次受理（code=0）后才记已处理：再重列不再重复审批
  h.fireResp(REQ_TEAM_APPLY_LIST, {
    [ACK_APPLY_LIST]: { apply: [{ uid: APPLICANT_UID, teamId: TEAM_ID }] },
  });
  await h.engine.tick();
  assert.equal(h.applyOps().length, 2, '受理成功后同一申请不再重复审批');
});

// 真机 15977335099698（2026-12-27）：刷新页面 gc 点名计划丢失 → planCfg 待命态给出「helper+空池」，
//   旧口径「空池=不限角色一律同意」把不在名单的松松放进在飞的队。群聊模式空池必须一律拒绝；
//   「空池=一律同意」只保留给纯手动名单模式。
test('群聊模式空池（失忆待命）申请一律 op=2 拒绝，绝不放外人进在飞的队', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness({
    cfg: { teamSource: 'group', mode: 'helper', rolePool: [], rejectOutsidePool: false },
  });
  t.after(() => h.engine.stop());

  h.firePush(21371, {
    [FIELD_TEAM_CHANGE]: { team: leaderTeam([MY_UID, '1003', '1004']) },
  });
  h.firePush(21374, {
    [FIELD_APPLY_CHANGE]: { teamId: TEAM_ID, uid: APPLICANT_UID, op: 1 },
  });
  await h.engine.tick();
  const ops = h.applyOps();
  assert.equal(ops.length, 1, '群聊失忆态的申请必须当场给出决策（不静默留池）');
  assert.equal(String(ops[0].op), '2', '群聊空池 = 无点名依据：一律拒绝');
});

test('手动模式空池维持旧语义（不限角色一律同意），不被群聊闸误伤', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness({ cfg: { teamSource: 'manual', rolePool: [] } });
  t.after(() => h.engine.stop());

  h.firePush(21371, {
    [FIELD_TEAM_CHANGE]: { team: leaderTeam([MY_UID, '1003', '1004']) },
  });
  h.firePush(21374, {
    [FIELD_APPLY_CHANGE]: { teamId: TEAM_ID, uid: APPLICANT_UID, op: 1 },
  });
  await h.engine.tick();
  const ops = h.applyOps();
  assert.equal(ops.length, 1);
  assert.equal(String(ops[0].op), '1', '手动空池=不限角色：照旧同意');
});
