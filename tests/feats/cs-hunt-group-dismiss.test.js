// 夺宝奇兵「群聊协商组队不成 → 队长主动解散」回归（用户口径 2026-12-26 规则 3/4）：
//   仅 teamSource==='group' 且凑人超时（waitMin）仍未成行（未召集、未发起、非满员全员派兵的暂拒）时发 7525；
//   uid=队长本人（7525 体内无 teamId，服务器按「该 uid 担任队长的队」定位，发起者即队长时语义归一）；
//   一队一次尝试闸（#dismissedTeamId），21371 清队后复位；手动模式保持原「留痕等待」不发解散。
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
  body: { addEventListener() {}, appendChild() {} },
  addEventListener() {},
  querySelector: () => null,
};
globalThis.chrome = globalThis.chrome || {
  runtime: { id: 'test', sendMessage() {}, getURL: (s) => s, onMessage: { addListener() {} } },
};

const MY_UID = '14179309129759';
const TEAM_ID = '4980362561169024002';
const TEAM_ID2 = '4980362561169024003';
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
const { bits } = await import('../../extension/src/core/game-api.js');
const { TeamEngine } = await import('../../extension/src/feats/activity/cs-hunt/engine-team.js');
const { ACK_INFO, FIELD_TEAM_CHANGE, REQ_INFO, REQ_TEAM_DISMISS, TEAM_STATUS } =
  await import('../../extension/src/feats/activity/cs-hunt/constants.js');

/**
 * 队长视角测试台：cfg 可注入 teamSource/targetMemberNum/waitMin/mode；net 记录全部 sendGuarded。
 * @param {{teamSource?:string, targetMemberNum?:number, waitMin?:number, mode?:string}} [cfg]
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
      mode: cfg.mode == null ? 'main' : cfg.mode,
      teamSource: cfg.teamSource == null ? 'manual' : cfg.teamSource,
      targetMemberNum: cfg.targetMemberNum == null ? 5 : cfg.targetMemberNum,
      waitMin: cfg.waitMin == null ? 2 : cfg.waitMin,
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
    /** 以 21371 推送落地整队变更（与真机同形：payload 挂 FIELD_TEAM_CHANGE 槽） */
    pushTeam(team) {
      for (const fn of pushes[21371] || []) fn({ data: { [FIELD_TEAM_CHANGE]: { team } } });
    },
    dismissals() {
      return sent.filter((s) => s.cmd === REQ_TEAM_DISMISS);
    },
  };
}

/** 队长在队的快照（本人 marchId 非零让 tick 的 7519 步直接放行，不涉真实发兵） */
function leaderTeam(id, members) {
  return {
    id,
    uid: MY_UID,
    cfg: 1,
    status: TEAM_STATUS.WAITING,
    treasureId: id,
    member: members.map((m) => ({ uid: m.uid, power: 1000, marchId: m.marchId })),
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

test('group 模式 1 人队等满 waitMin → 队长发 7525（uid=本人、逐键含 crossTreasureTeamDismiss）', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness({ teamSource: 'group' });
  t.after(() => h.engine.stop());

  h.pushTeam(leaderTeam(TEAM_ID, [{ uid: MY_UID, marchId: '7788' }]));
  advance(3 * 60); // 等满 3 分钟 > waitMin=2
  await h.engine.tick();
  const d = h.dismissals();
  assert.equal(d.length, 1, '组队超时应发一次 7525');
  assert.equal(Object.keys(d[0].body).sort().join(','), 'crossTreasureTeamDismiss,header');
  assert.equal(bits.int64Str(d[0].body.crossTreasureTeamDismiss.uid), MY_UID);

  // 一队一次闸：队快照未清前不逐拍重发
  await h.engine.tick();
  assert.equal(h.dismissals().length, 1, '同队解散只尝试一次');
});

test('21371 清队后闸门复位：新队超时再次解散', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness({ teamSource: 'group', targetMemberNum: 2 });
  t.after(() => h.engine.stop());

  h.pushTeam(
    leaderTeam(TEAM_ID, [
      { uid: MY_UID, marchId: '7788' },
      { uid: '1002', marchId: '0' },
    ]),
  );
  advance(3 * 60);
  await h.engine.tick();
  assert.equal(h.dismissals().length, 1, '满员但有人未派兵也按未成行解散');

  h.pushTeam(null);
  h.pushTeam(leaderTeam(TEAM_ID2, [{ uid: MY_UID, marchId: '7788' }]));
  advance(3 * 60);
  await h.engine.tick();
  assert.equal(h.dismissals().length, 2, '清队复位后新队超时仍可解散');
});

test('手动模式不自动解散（可能是在等人），维持留痕等待', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness({ teamSource: 'manual' });
  t.after(() => h.engine.stop());

  h.pushTeam(leaderTeam(TEAM_ID, [{ uid: MY_UID, marchId: '7788' }]));
  advance(5 * 60);
  await h.engine.tick();
  assert.equal(h.dismissals().length, 0, '手动模式绝不发 7525');
});

test('group 但满员全员派兵 → 走超时发车不发解散；未超时也不解散', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness({ teamSource: 'group', targetMemberNum: 2 });
  t.after(() => h.engine.stop());

  h.pushTeam(
    leaderTeam(TEAM_ID, [
      { uid: MY_UID, marchId: '7788' },
      { uid: '1002', marchId: '9911' },
    ]),
  );
  advance(1 * 60); // 未满 waitMin=2：不发不散
  await h.engine.tick();
  assert.equal(h.dismissals().length, 0, '未超时不解散');

  advance(2 * 60); // 合计 3 分钟 > waitMin
  await h.engine.tick();
  assert.equal(h.dismissals().length, 0, '具备发车条件应走 7527 而非解散');
  assert.equal(h.sent.filter((s) => s.cmd === 7527).length, 1, '超时发车正常触发');
});

test('group 缺员但全员出兵，等满 waitMin → 发 7525 不发 7527（#N 恰好满编承诺，真机 15975022924082 实证）', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness({ teamSource: 'group', targetMemberNum: 5 });
  t.after(() => h.engine.stop());
  h.pushTeam(
    leaderTeam(TEAM_ID, [
      { uid: MY_UID, marchId: '7788' },
      { uid: '1002', marchId: '9911' },
      { uid: '1003', marchId: '9912' },
      { uid: '1004', marchId: '9913' },
    ]),
  );
  advance(3 * 60); // 等满 waitMin=2：4/5 缺员——旧口径走超时发车（正是真机违规），现口径一律解散重投
  await h.engine.tick();
  assert.equal(h.sent.filter((s) => s.cmd === 7527).length, 0, 'group 缺员队绝不发 7527');
  assert.equal(h.dismissals().length, 1, '等满即 7525 解散，全员回空闲重新报名');
});

// ── 规则 6：刷新页面「失忆队长」就地解散（真机 15977335099698，2026-12-27）──────────
test('group 队长但接管形态非 main（gc 计划随刷新丢失）→ 8s 稳定窗后即 7525，不等 waitMin', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness({ teamSource: 'group', mode: 'helper' }); // 失忆待命态：planCfg standby 给出 helper+空池
  t.after(() => h.engine.stop());

  h.pushTeam(leaderTeam(TEAM_ID, [{ uid: MY_UID, marchId: '7788' }]));
  advance(5); // 收养当拍尚在稳定窗内：不误散刚见的队
  await h.engine.tick();
  assert.equal(h.dismissals().length, 0, '8s 稳定窗内不解散');

  advance(5); // 合计 10s > 稳定窗，远早于 waitMin=2 分钟
  await h.engine.tick();
  const d = h.dismissals();
  assert.equal(d.length, 1, '失忆队长须尽快解散孤儿队回归报名，不能拖到凑人超时');
  assert.equal(bits.int64Str(d[0].body.crossTreasureTeamDismiss.uid), MY_UID);

  await h.engine.tick();
  assert.equal(h.dismissals().length, 1, '复用 #dismissedTeamId 一队一次闸');
});

test('规则 6 只拦 group：手动模式 helper 自任队长绝不自动解散（可能是在等人）', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness({ teamSource: 'manual', mode: 'helper' });
  t.after(() => h.engine.stop());

  h.pushTeam(leaderTeam(TEAM_ID, [{ uid: MY_UID, marchId: '7788' }]));
  advance(3 * 60);
  await h.engine.tick();
  assert.equal(h.dismissals().length, 0, '手动模式绝不发 7525');
});
