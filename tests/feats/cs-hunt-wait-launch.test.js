// 夺宝奇兵「凑人超时发车」回归（2026-12-25 用户口径）：
//   waitMin 从「只留痕」升级为「到点按现有人数发车」——等满 waitMin 且 ≥2 人且全员派兵即发 7527；
//   仅队长 1 人（服务器 min_ppl_num=2，发了必被回 system_131840）与 waitMin=0（关超时发车）仍不发。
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
const { ACK_INFO, FIELD_TEAM_CHANGE, REQ_INFO, REQ_MARCH_START, TEAM_STATUS } =
  await import('../../extension/src/feats/activity/cs-hunt/constants.js');

/**
 * 队长视角测试台：cfg 可注入 targetMemberNum/waitMin；net 记录全部 sendGuarded。
 * @param {{targetMemberNum?:number, waitMin?:number}} [cfg]
 */
function buildHarness(cfg = {}) {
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
  const net = {
    isSending: () => false,
    sendGuarded: async (cmd, body) => {
      sent.push({ cmd, body });
      return { ok: true, code: 0, data: { header: { s: 0 } } };
    },
  };
  const env = {
    alive: () => true,
    cfg: () => ({
      mode: 'main',
      targetMemberNum: cfg.targetMemberNum == null ? 5 : cfg.targetMemberNum,
      waitMin: cfg.waitMin == null ? 3 : cfg.waitMin,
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
  return {
    engine,
    sent,
    firePush(cmd, evData) {
      for (const fn of pushes[cmd] || []) fn({ data: evData });
    },
    starts() {
      return sent.filter((s) => s.cmd === REQ_MARCH_START);
    },
  };
}

/** 队长在队且全员已派兵（marchId 非零）的快照——marchFull 见本人 marchId 非零直接放行，不涉 7519 发包 */
function leaderTeamMarched(memberUids) {
  return {
    id: TEAM_ID,
    uid: MY_UID,
    cfg: 1,
    status: TEAM_STATUS.WAITING,
    treasureId: TEAM_ID,
    member: memberUids.map((uid) => ({ uid, power: 1000, marchId: '7788' })),
  };
}

/**
 * 推进模拟时钟（Date.now 与 DATA.ServerTime 同步走：前者喂 #teamSince 超时基准，
 *   后者喂活动时段闸 serverMs()，只动其一会造成「超时了但窗口已关」的假阴性）。
 * @param {number} sec 相对 SERVER_SEC 的秒偏移
 */
function advance(sec) {
  dataCenterModule.DATA.ServerTime = SERVER_SEC + sec;
  mock.timers.tick(sec * 1000);
}

test('未满员但等满 waitMin 且 ≥2 人全员派兵 → 超时发车发 7527', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness();
  t.after(() => h.engine.stop());

  h.firePush(21371, { [FIELD_TEAM_CHANGE]: { team: leaderTeamMarched([MY_UID, '1002', '1003']) } });
  await h.engine.tick();
  assert.equal(h.starts().length, 0, '3/5 未超时不得发起');

  advance(4 * 60); // 等满 4 分钟 > waitMin=3
  await h.engine.tick();
  assert.equal(h.starts().length, 1, '超时且 ≥2 人全员派兵应发 7527');
});

test('仅队长 1 人等满 waitMin 仍不发（min_ppl_num=2，发了必被拒）', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness();
  t.after(() => h.engine.stop());

  h.firePush(21371, { [FIELD_TEAM_CHANGE]: { team: leaderTeamMarched([MY_UID]) } });
  advance(5 * 60);
  await h.engine.tick();
  assert.equal(h.starts().length, 0, '1 人队超时也不得发 7527');
});

test('waitMin=0 关闭超时发车：等人齐才发', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness({ waitMin: 0 });
  t.after(() => h.engine.stop());

  h.firePush(21371, { [FIELD_TEAM_CHANGE]: { team: leaderTeamMarched([MY_UID, '1002']) } });
  advance(5 * 60);
  await h.engine.tick();
  assert.equal(h.starts().length, 0, 'waitMin=0 时未满员永不超时发车');

  h.firePush(21371, {
    [FIELD_TEAM_CHANGE]: { team: leaderTeamMarched([MY_UID, '1002', '1003', '1004', '1005']) },
  });
  await h.engine.tick();
  assert.equal(h.starts().length, 1, '人齐后按原口径正常发车');
});
