// 夺宝奇兵「组长直发 C 自我收敛」回归（真机 14179309129759 实证，2026-12-26）：
//   自己发的 C 回声在 #ingest 被跳过（直发路径），若 #sendCs 不把自己发的队入 #cs，
//   组长 resolvePlan 恒空收敛 → 点名单里有自己却永不执行（表现为「分配者不把自己分配进队」）。
//   本测走真实 RoundChatEngine：R 上报 → 收他人 R → C 窗 tick → 断言状态行与 planCfg 接管。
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

const MY_UID = '14179309129759'; // 本轮最小 UID = 组长（发言表另两人更大）
const CAPTAIN = '15975022924082'; // 票数最高者 = 组队队长
const HELPER = '15975941083442';
// 轮内 5s = 上报段 R 窗；同轮轮内 33s = 命令段 C 窗（V6：60 秒一轮）
const SEC_R = 1797678005;
const SEC_C = 1797678033;
const ROUND = Math.floor(SEC_C / 60);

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

const sends = [];
let pushCb = null;
const api = chatMod.chatApi;
api.on = (ev, cb) => {
  if (ev === 'push') pushCb = cb;
  return () => {
    pushCb = null;
  };
};
api.send = async (text) => {
  sends.push(text);
  // 报文实证：群发应答 Ret{ok:true, data:'{"success":1}'}（sendAccepted 按此判收）
  return { ok: true, data: '{"success":1}' };
};
api.historyRooms = async () => ({ data: { data: { list: [] } } });
api.normalize = (item) => ({
  text: item.text,
  from: { uid: item.uid },
  time: item.t,
  isLink: false,
});
api.chatHeads = () => [{ id: 'r1', name: '夺宝小分队#3' }]; // 严格满编：3 人房才允许 3 人成队

let idle = true;
const env = {
  alive: () => true,
  cfg: () => ({
    teamSource: 'group',
    groupRoomId: 'r1',
    groupPacer: false,
    groupHoldMin: 5,
    presetPool: [1],
  }),
  uid: () => MY_UID,
  idle: () => idle,
  hunt: () => true,
  count: () => 4,
  onWake: () => {},
};

test('组长直发点名自己的 C 后：状态行进入「组队中·陪跑」，planCfg 接管为跟队长名单（不再空收敛待命）', async () => {
  const gc = new RoundChatEngine(env);
  gc.start();

  // R 窗：本端上报 votes=4（信标取数容错回 0）
  dataCenterModule.DATA.ServerTime = SEC_R;
  await gc.tick();
  assert.equal(sends[0], `${ROUND},r,4,0`);

  // 他人 R 入表（队长票最高，第三人票最低；本端自报已在发言表）
  pushCb([
    { c: 5, roomId: 'r1', uuid: 'x1', uid: CAPTAIN, text: `${ROUND},r,5,1`, t: SEC_R + 3 },
    { c: 5, roomId: 'r1', uuid: 'x2', uid: HELPER, text: `${ROUND},r,3,1`, t: SEC_R + 6 },
  ]);

  // C 窗：本端是最小 UID = 组长发令；名单含本端（votes 居中）
  dataCenterModule.DATA.ServerTime = SEC_C;
  await gc.tick();
  const c = sends[sends.length - 1];
  assert.equal(c, `${ROUND},c,${CAPTAIN},${MY_UID},${HELPER}`);

  // 回归核心：直发路径自我收敛（修复前恒为「空闲等待」，本端不进自家名单）
  assert.equal(gc.statusText(), '组队中·陪跑');
  const eff = gc.planCfg(env.cfg());
  assert.equal(eff.mode, 'helper');
  assert.deepEqual(eff.rolePool, [{ uid: CAPTAIN, name: '' }]);

  gc.stop();
});
