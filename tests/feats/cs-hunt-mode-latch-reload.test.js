// 夺宝奇兵「按局模式锁存」跑中重载竞态回归（2026-12-27 用户口径，实证 uid 14179309129759）：
//   03:37:06 跑中刷新后控制器先回填队伍，#cfg 首拍在 7501 时段表落地前就把「未知场次」当「场外」
//   锁存了面板默认 helper，整局锁死 → 「这次我最大」按陪跑设计不发 7535，第 4 轮漏掷骰。
//   修复口径：#slots==null（时段表从未落地）不锁存只取瞬态值，落地后首拍才正式锁存；
//   「已落地但场外」仍按原口径锁一次（跨场次边界不漂移语义保留）。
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
const TEAM_ID = '4991020841532810248';
// 日期锚点：2026-12-27=周日（本地时区构造，同 cs-hunt-session-mode.test.js 口径）
const SERVER_SEC = Math.floor(new Date(2026, 11, 27, 4, 0, 0).getTime() / 1000); // 周日第一场 03–05 内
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
const { ACK_INFO, FIELD_TEAM_CHANGE, REQ_INFO, TEAM_STATUS } =
  await import('../../extension/src/feats/activity/cs-hunt/constants.js');

/** 周日三个 2h 时段（03–05 / 11–13 / 19–21，与 sessionAt 的日三场判据对齐） */
const SUN_WINDOWS = [3, 11, 19].map((h) => ({
  beginMill: new Date(2026, 11, 27, h, 0, 0).getTime(),
  endMill: new Date(2026, 11, 27, h + 2, 0, 0).getTime(),
}));

/**
 * 面板可动态改档的测试台：base 默认 helper、按场次开且周日第一场钉 main。
 * 不做启动期 7501 回放——#slots 落地时机完全由用例控制。
 */
function buildHarness() {
  const pushes = {};
  const resps = {};
  const panel = { mode: 'helper', modeBySession: true, modeSun1: 'main', modeSun2: 'main' };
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
    sendGuarded: async () => ({ ok: true, code: 0, data: { header: { s: 0 } } }),
  };
  const engine = new TeamEngine({
    alive: () => true,
    cfg: () => panel,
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
  return {
    engine,
    panel,
    landTeam() {
      for (const fn of pushes[21371] || []) {
        fn({
          data: {
            [FIELD_TEAM_CHANGE]: {
              team: {
                id: TEAM_ID,
                uid: MY_UID,
                cfg: 1,
                status: TEAM_STATUS.WAITING,
                treasureId: TEAM_ID,
                member: [{ uid: MY_UID, power: 1000, marchId: '7788' }],
              },
            },
          },
        });
      }
    },
    landSlots() {
      for (const fn of resps[REQ_INFO] || []) {
        fn({ data: { [ACK_INFO]: { open: 1, openTime: SUN_WINDOWS } } });
      }
    },
    mode() {
      return engine.snapshot().mode;
    },
  };
}

test('跑中重载：时段表未落地不锁存，落地后按场次钉档正式锁 main（不被面板默认 helper 劫持）', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness();
  t.after(() => h.engine.stop());

  h.landTeam();
  assert.equal(h.mode(), 'helper', '前置：slots 未落地取瞬态面板默认档');
  assert.equal(h.panel.mode, 'helper', '前置：面板默认=helper（复现实录现场）');

  h.landSlots(); // 7501 应答落地：当前在周日第一场窗内，格钉 main
  assert.equal(h.mode(), 'main', '落地首拍才锁存，应取场次钉档 main 而非默认 helper');

  h.panel.modeSun1 = 'helper'; // 锁存后面板改档不得漂移
  assert.equal(h.mode(), 'main', '按局锁存语义保留：整局不随面板重解析');
});

test('未落地期间多次快照不产生锁存残留：改面板即时跟随，落地后仍按场次解析', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness();
  t.after(() => h.engine.stop());

  h.landTeam();
  h.panel.mode = 'main';
  assert.equal(h.mode(), 'main', '未锁存期瞬态跟随面板');
  h.panel.mode = 'helper';
  assert.equal(h.mode(), 'helper', '未锁存期二次改档仍瞬态（若已误锁这里会卡住不动）');

  h.landSlots();
  assert.equal(h.mode(), 'main', '落地后按周日第一场钉档锁 main');
});

test('已落地但场外：首见队照旧锁一次兜底档，之后跨进场次窗也不漂移', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: SERVER_SEC * 1000 });
  t.after(() => mock.timers.reset());
  const h = buildHarness();
  t.after(() => h.engine.stop());

  h.landSlots(); // 04:00 在窗内——先推进到 07:00 空档再喂场次表
  dataCenterModule.DATA.ServerTime = Math.floor(new Date(2026, 11, 27, 7, 0, 0).getTime() / 1000);
  mock.timers.tick(3 * 3600 * 1000);
  h.landTeam();
  assert.equal(h.mode(), 'helper', '场外首见队：锁存面板默认档（原口径不变）');

  dataCenterModule.DATA.ServerTime = Math.floor(new Date(2026, 11, 27, 11, 30, 0).getTime() / 1000);
  mock.timers.tick(4.5 * 3600 * 1000);
  assert.equal(h.mode(), 'helper', '锁存后进场（周日第二场钉 main）仍不漂移');
});
