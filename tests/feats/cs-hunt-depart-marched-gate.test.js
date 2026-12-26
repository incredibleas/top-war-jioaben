// 夺宝奇兵 7527「全员 marchId 落地」前置闸回归（2026-12-27 用户口径，降噪 common_159995）：
//   called（收 21372 召集）路径原先不校验队内出兵落地就直发表态，被服务器硬拒 param error
//   后靠回滚逐拍重试（实证 20261227 03:23 连拒两次）；现统一前置：快照里任一成员 marchId=0 即不发，
//   追平后正常发送。非队长视角可读全员 marchId 实证 15975022924082 录制（19:01:07 快照可见未落地成员）。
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
const LEADER_UID = '15975022924082';
const TEAM_ID = '4980362561169024002';
const SERVER_SEC = 1797678000;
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
const { ACK_INFO, FIELD_READY_CHANGE, FIELD_TEAM_CHANGE, REQ_INFO, REQ_MARCH_START, TEAM_STATUS } =
  await import('../../extension/src/feats/activity/cs-hunt/constants.js');

/** 本人视角所在队的 member 数组：notMarchedUids 内成员 marchId=0（7519 未落地），其余非零 */
function memberList(notMarchedUids = []) {
  return [LEADER_UID, MY_UID, '1003'].map((uid) => ({
    uid,
    power: 1000,
    marchId: notMarchedUids.includes(uid) ? '0' : '7788',
  }));
}

/**
 * 队员视角测试台（leader≠本人，绕开队长专属的 full/waitLaunch 分支，只走 called 表态路径）。
 */
function buildHarness() {
  const sent = [];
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
  let infoTeam = null;
  const net = {
    isSending: () => false,
    sendGuarded: async (cmd, body) => {
      sent.push({ cmd, body });
      // 引擎兜底/前置闸强拉的 7501：带 infoTeam 时把应答喂给 resp 订阅（真实链路由 ctx.on.resp 落地 #team）
      if (cmd === REQ_INFO && infoTeam) {
        for (const fn of resps[REQ_INFO] || []) {
          fn({ data: { [ACK_INFO]: { open: 1, team: infoTeam } } });
        }
      }
      return { ok: true, code: 0, data: { header: { s: 0 } } };
    },
  };
  const env = {
    alive: () => true,
    cfg: () => ({
      mode: 'main',
      targetMemberNum: 5,
      waitMin: 0,
      rolePool: [],
      rejectOutsidePool: false,
      autoSwitchToHelper: false,
      useBeaconWhenShort: false,
      modeBySession: false,
      presetPool: [],
    }),
    net: () => net,
    onWake: () => {},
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
  const teamRaw = (member) => ({
    id: TEAM_ID,
    uid: LEADER_UID,
    cfg: 1,
    status: TEAM_STATUS.WAITING,
    treasureId: TEAM_ID,
    member,
  });
  return {
    engine,
    sent,
    firePush(cmd, evData) {
      for (const fn of pushes[cmd] || []) fn({ data: evData });
    },
    pushTeam(member) {
      this.firePush(21371, { [FIELD_TEAM_CHANGE]: { team: teamRaw(member) } });
    },
    setInfoTeam(member) {
      infoTeam = teamRaw(member);
    },
    pushRally(readyMember = []) {
      this.firePush(21372, {
        [FIELD_READY_CHANGE]: { teamId: TEAM_ID, readyMember, readyStartTimeMill: 0 },
      });
    },
    starts() {
      return sent.filter((s) => s.cmd === REQ_MARCH_START);
    },
  };
}

test('收 21372 召集但快照有成员 7519 未落地 → 不发 7527（免撞 common_159995）', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness();
  t.after(() => h.engine.stop());

  h.pushTeam(memberList(['1003']));
  h.pushRally();
  await h.engine.tick();
  assert.equal(h.starts().length, 0, '有人未落地时 called 路径不得直发 7527');
});

test('快照追平全员落地后下一拍正常表态，且只发一次', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness();
  t.after(() => h.engine.stop());

  h.pushTeam(memberList(['1003']));
  h.pushRally();
  await h.engine.tick();
  assert.equal(h.starts().length, 0, '前置：未落地不发');

  h.pushTeam(memberList([]));
  await h.engine.tick();
  assert.equal(h.starts().length, 1, '追平后应补发 7527 表态');

  await h.engine.tick();
  assert.equal(h.starts().length, 1, '已受理（闸门提交）后不重发');
});

test('本人已在 ready 名单（快照口径）→ 不重复表态（切换语义保护不受本闸影响）', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness();
  t.after(() => h.engine.stop());

  h.pushTeam(memberList([]));
  h.pushRally([MY_UID]);
  await h.engine.tick();
  assert.equal(h.starts().length, 0, 'readyUids 含本人时跳过重发');
});

test('镜像快照陈旧误拦 → 强拉 7501 显示已落地，当拍追平放行表态', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness();
  t.after(() => h.engine.stop());

  h.pushTeam(memberList(['1003']));
  h.setInfoTeam(memberList([]));
  h.pushRally();
  await h.engine.tick();
  assert.equal(h.starts().length, 1, '7501 权威快照全员落地应放行（14s 召集窗不被兜底周期误伤）');
});

test('强拉 7501 后服务器口径仍未落地 → 继续扣住不发', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness();
  t.after(() => h.engine.stop());

  h.pushTeam(memberList(['1003']));
  h.setInfoTeam(memberList(['1003', LEADER_UID]));
  h.pushRally();
  await h.engine.tick();
  assert.equal(h.starts().length, 0, '权威快照仍有未落地成员时不得撞 common_159995');
});
