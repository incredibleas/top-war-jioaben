// 夺宝奇兵「散队后回归报名」回归（真机 15975941083442 实证，2026-12-26）：
//   队长到点解散只隔 2 秒，引擎又用旧点名建了新房号的幽灵队——gc 永远采不到空闲窗，
//   计划恒「still held」→ 不再重新报名。修复三件套：
//     1) maintainPlan 忙态也放行：teamId 换壳 / until 硬顶到期即释放；
//     2) planCfg（引擎每拍读 cfg 的同步链）也跑 #maintain，不赌 gc 自己的周期；
//     3) 释放即烧本轮（#burnedRound）：同轮 C 不再二次采用，下一轮重新报名、重新选举。
//   本测走真实 RoundChatEngine：R→收组长 C 收敛点名 → 忙态换壳 → planCfg 待命 → 回空闲 tick 仍待命。
import { test, after } from 'node:test';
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

const MY_UID = '15975941083442'; // 本端 = 被点名的陪跑
const LEADER = '14179309129759'; // 最小 UID = 组长（发 C）
const CAPTAIN = '15975022924082'; // 票数最高 = 队长
const SEC_R = 1797678005; // 上报段 R 窗（轮内 5s）
const SEC_C = 1797678033; // 同轮命令段 C 窗（轮内 33s，V6：60 秒一轮）
const ROUND = Math.floor(SEC_C / 60);
const C_TEXT = `${ROUND},c,${CAPTAIN},${MY_UID},${LEADER}`;

const dataCenterModule = { DATA: { ServerTime: SEC_R, UserData: { UID: MY_UID } } };
class FakeCSHuntController {
  static getInstance() {
    return { open: 1, csHuntInfo: null, team: null };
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
const chatMod = await import('../../extension/src/core/chat.js');
const { RoundChatEngine } =
  await import('../../extension/src/feats/activity/cs-hunt/engine-round-chat.js');

let pushCb = null;
const api = chatMod.chatApi;
api.on = (ev, cb) => {
  if (ev === 'push') pushCb = cb;
  return () => {
    pushCb = null;
  };
};
api.send = async () => ({ ok: true, data: '{"success":1}' }); // 群发应答 Ret{ok, data:'{"success":1}'}
api.historyRooms = async () => ({ data: { data: { list: [] } } });
api.normalize = (item) => ({
  text: item.text,
  from: { uid: item.uid },
  time: item.t,
  isLink: false,
});
api.chatHeads = () => [{ id: 'r1', name: '夺宝小分队#3' }];

const base = {
  teamSource: 'group',
  groupRoomId: 'r1',
  groupPacer: false,
  groupHoldMin: 5,
  presetPool: [1],
};

function buildEnv() {
  const st = { idle: true, teamId: '' };
  return {
    state: st,
    env: {
      alive: () => true,
      cfg: () => base,
      uid: () => MY_UID,
      idle: () => st.idle,
      teamId: () => st.teamId,
      hunt: () => true,
      count: () => 3,
      onWake: () => {},
    },
  };
}

/** 走完 R 窗 + 收组长/队长 R + 收组长 C：本端收敛为跟 CAPTAIN 的陪跑计划 */
async function negotiate(gc) {
  dataCenterModule.DATA.ServerTime = SEC_R;
  await gc.tick();
  pushCb([
    { c: 5, roomId: 'r1', uuid: 'x1', uid: LEADER, text: `${ROUND},r,4,1`, t: SEC_R + 3 },
    { c: 5, roomId: 'r1', uuid: 'x2', uid: CAPTAIN, text: `${ROUND},r,5,1`, t: SEC_R + 6 },
  ]);
  pushCb([{ c: 5, roomId: 'r1', uuid: 'x3', uid: LEADER, text: C_TEXT, t: SEC_C - 2 }]);
  dataCenterModule.DATA.ServerTime = SEC_C;
  await gc.tick();
}

test('解散后引擎另建新队（teamId 换壳）：planCfg 当场释放转待命，回空闲同轮 C 不二次采用', async () => {
  const { state, env } = buildEnv();
  const gc = new RoundChatEngine(env);
  gc.start();

  await negotiate(gc);
  const eff = gc.planCfg(base);
  assert.equal(eff.mode, 'helper');
  assert.deepEqual(eff.rolePool, [{ uid: CAPTAIN, name: '' }]);

  // 进队（引擎忙）：首次忙拍绑定队号 T1，计划保持跟队
  state.idle = false;
  state.teamId = 'T1';
  assert.deepEqual(gc.planCfg(base).rolePool, [{ uid: CAPTAIN, name: '' }]);

  // 真机场景：凑不满队长发 7525 解散 → 引擎仅隔 2 秒又建新房号 T2。
  // 光等「空闲采样」永远抓不到——planCfg 同步维护必须当场释放并转待命（空池不建队/不跟队）
  state.teamId = 'T2';
  const rel = gc.planCfg(base);
  assert.equal(rel.mode, 'helper');
  assert.deepEqual(rel.rolePool, [], '换壳后应待命空池');

  // 回空闲（船到家）：本轮 C 仍在表里，但已烧轮——resolvePlan 不得再吃同轮点名，保持待命
  state.idle = true;
  state.teamId = '';
  dataCenterModule.DATA.ServerTime = SEC_C + 12; // 仍在同轮命令段（+30 会跨轮，测不到烧轮闸）
  await gc.tick();
  const after = gc.planCfg(base);
  assert.deepEqual(after.rolePool, [], '同轮已烧：不得借旧 C 原地重建幽灵队');
  assert.equal(gc.statusText(), '空闲等待');

  gc.stop();
});

test('挂空占用到「组队超时」硬顶：忙态也释放（建队始终没成不能无限占坑）', async () => {
  const { state, env } = buildEnv();
  const gc = new RoundChatEngine(env);
  gc.start();

  await negotiate(gc);
  assert.equal(gc.planCfg(base).mode, 'helper');

  // 建队始终没落地（无队号可读）：占用到 groupHoldMin=5 分钟硬顶即释放
  state.idle = false;
  state.teamId = '';
  dataCenterModule.DATA.ServerTime = SEC_C + 5 * 60 + 1;
  const rel = gc.planCfg(base);
  assert.deepEqual(rel.rolePool, [], '超时硬顶：忙态也须放回报名池');
  gc.stop();
});
