// 夺宝奇兵「次数=0 服务器自动陪跑」表态降噪回归（2026-12-27 用户口径，实证 uid 14179309129759）：
//   04:07/04:22 两次 join-as-helper rejected common_159995：当日 4 场主跑后 hunt count=0，
//   申请入队时服务器已把成员登记为陪跑（入队推送 help=true），再发 7520 op:2 属重复无效变更被硬拒。
//   修复口径：仅「陪跑 + #count===0 + 快照 selfHelp===true」三条件齐备才跳过表态；
//   count>0 的主动陪跑仍必须发（26 号实证入队 help=false，不发服务器不知道，13/13 全 ok）。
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
const LEADER_UID = '15975941083442';
const TEAM_ID = '4991070068552131586';
const SERVER_SEC = 1798316560;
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
const { ACK_INFO, FIELD_TEAM_CHANGE, FIELD_USER_CHANGE, REQ_INFO, REQ_TEAM_USE_ITEM, TEAM_STATUS } =
  await import('../../extension/src/feats/activity/cs-hunt/constants.js');

const int64 = (n) => ({ _low: n >>> 0, _high: 0, _unsigned: false });

/** 全员已派兵的本队快照；selfHelp=服务器是否已把本人登记为陪跑 */
function memberList(selfHelp) {
  return [LEADER_UID, MY_UID, '1003'].map((uid) => ({
    uid,
    power: 1000,
    marchId: '7788',
    ...(uid === MY_UID ? { help: selfHelp } : {}),
  }));
}

/**
 * 队员视角测试台：mode 可注入（main/helper），21375 推送喂 #count，net 记录全部 sendGuarded。
 * @param {{mode?:string, useBeaconWhenShort?:boolean}} [cfg]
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
  const engine = new TeamEngine({
    alive: () => true,
    cfg: () => ({
      mode: cfg.mode || 'helper',
      targetMemberNum: 5,
      waitMin: 0,
      rolePool: [],
      rejectOutsidePool: false,
      autoSwitchToHelper: false,
      useBeaconWhenShort: cfg.useBeaconWhenShort === true,
      modeBySession: false,
      presetPool: [],
    }),
    net: () => net,
    onWake: () => {},
  });
  engine.start({
    on: {
      push(cmd, fn) {
        (pushes[cmd] || (pushes[cmd] = [])).push(fn);
      },
      resp(cmd, fn) {
        (resps[cmd] || (resps[cmd] = [])).push(fn);
      },
    },
  });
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
    pushTeam(selfHelp) {
      for (const fn of pushes[21371] || []) {
        fn({
          data: {
            [FIELD_TEAM_CHANGE]: {
              team: {
                id: TEAM_ID,
                uid: LEADER_UID,
                cfg: 1,
                status: TEAM_STATUS.WAITING,
                treasureId: TEAM_ID,
                member: memberList(selfHelp),
              },
            },
          },
        });
      }
    },
    pushCount(n) {
      for (const fn of pushes[21375] || []) {
        fn({ data: { [FIELD_USER_CHANGE]: { count: int64(n) } } });
      }
    },
    useItemSends() {
      return sent.filter((s) => s.cmd === REQ_TEAM_USE_ITEM);
    },
  };
}

test('陪跑 + count=0 + 入队即 help=true → 不发 7520（免撞 common_159995），留痕后不补发', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness();
  t.after(() => h.engine.stop());

  h.pushCount(0);
  h.pushTeam(true);
  await h.engine.tick();
  assert.equal(h.useItemSends().length, 0, '服务器已自动标陪跑时不得重发 7520');

  await h.engine.tick();
  assert.equal(h.useItemSends().length, 0, '已按自动陪跑留痕，下拍不补发');
});

test('count>0 主动陪跑（入队 help=false）→ 照旧发 op:2，表态语义不丢（26 号实证口径）', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness();
  t.after(() => h.engine.stop());

  h.pushCount(2);
  h.pushTeam(false);
  await h.engine.tick();
  const sends = h.useItemSends();
  assert.equal(sends.length, 1, 'count>0 时陪跑必须发 7520');
  assert.equal(sends[0].body.crossTreasureTeamUseItem.op, 2, '陪跑表态 op=2');
});

test('count=0 但快照 help=false（服务器尚未登记竞态）→ 兜底照发 op:2 防漏表态', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness();
  t.after(() => h.engine.stop());

  h.pushCount(0);
  h.pushTeam(false);
  await h.engine.tick();
  assert.equal(h.useItemSends().length, 1, 'help 未落地时不得误跳过表态');
});

test('主跑 + count=0 降级陪跑且服务器已标 help=true → 同样跳过（不重发也不发 op:1）', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness({ mode: 'main' });
  t.after(() => h.engine.stop());

  h.pushCount(0);
  h.pushTeam(true);
  await h.engine.tick();
  assert.equal(h.useItemSends().length, 0, '降级陪跑后同样命中自动登记，不应再发');
});
