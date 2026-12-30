// autoFarm 普通田落点谓词的 KVK 分图口径回归（用户 20261230 反馈：八国图「一直装配技能似乎在找田」）。
// 实证 dashcam-rec-20261230T110352（uid=11981629951662）：C8 图 906 回 {1205 amount:"0.0" ownerId:"0"} 的点，
// 手动 902 采集被服务端受理（march 4995841292319546884）——KVK 图 r.amount 不是家图「剩余储量」口径；
// 旧谓词把 C8 中立田全杀光 → 每拍「先装配后找田」空转 897/898。
// 期望：KVK 图无主即命中（不看 amount）；家图维持 amount>0；ownerId≠0 两图都拒。
import { test } from 'node:test';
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

const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

const { kvk, l10n, gameData } = await import('../../extension/src/core/game-api.js');
const { worldState } = await import('../../extension/src/core/world/state.js');
const { normal } = await import('../../extension/src/feats/player/auto-farm/normal-scan.js');

// C8 可见口径（is_visible=2）下的石油一级田行：id 1205 段是 KVK 行号段，田组轴推不出类型，靠 resource_type 归族。
const OIL_ROW_C8 = { id: 1205, level: 1, is_visible: 2, resource_type: 5 };

function stubWorld() {
  const saved = {
    tableRows: l10n.tableRows,
    isC8: kvk.isC8,
    isC4: kvk.isC4,
    isC8S2: kvk.isC8S2,
    isOriginServer: kvk.isOriginServer,
    mapKind: worldState.mapKind,
    serverTime: gameData.serverTime,
  };
  l10n.tableRows = (t) => (t === 'RESOURCE' ? [OIL_ROW_C8] : []);
  kvk.isC8 = () => true; // 赛季轴：八国赛季开着（RESOURCE 可见口径与地图无关）
  kvk.isC4 = () => false;
  kvk.isC8S2 = () => false;
  kvk.isOriginServer = () => false; // 非老服：1341 门槛不适用，minLevel 回 1
  gameData.serverTime = () => 1798600000;
  return saved;
}

function restoreWorld(saved) {
  l10n.tableRows = saved.tableRows;
  kvk.isC8 = saved.isC8;
  kvk.isC4 = saved.isC4;
  kvk.isC8S2 = saved.isC8S2;
  kvk.isOriginServer = saved.isOriginServer;
  worldState.mapKind = saved.mapKind;
  gameData.serverTime = saved.serverTime;
}

/** 906 应答桩：回一颗「amount=0.0、无主」的 C8 石油田点（实录原样）。 */
function makeNet(r) {
  const sent = [];
  return {
    sent,
    isSending: () => false,
    send: async (cmd, body) => {
      sent.push({ cmd, body });
      return {
        ok: true,
        code: 0,
        data: JSON.stringify({
          point: { x: 715, y: 451, k: 30639, id: 231270, pointType: 4, v: 5, r: r },
        }),
      };
    },
  };
}

const EMPTY_OWN = { itemId: 1205, amount: '0.0', ownerId: '0' };
const OWNED = { itemId: 1205, amount: '1600.0', ownerId: '14499273510988' };

/** 在指定地图位下跑一次 pick（族=1 石油面板码）。 */
async function pickOn(mapKind, r, net) {
  worldState.mapKind = () => mapKind;
  normal.install(net);
  normal.reset();
  return normal.pick(1, new Set(), () => false);
}

test('KVK 图：amount="0.0" 的无主点必须命中（旧谓词全杀光 → 897/898 churn 治本回归）', async () => {
  const saved = stubWorld();
  try {
    const c = await pickOn('kvk_c8', EMPTY_OWN, makeNet(EMPTY_OWN));
    assert.ok(c, 'KVK 图无主即命中，不看 amount');
    assert.equal(c.x, 715);
    assert.equal(c.y, 451);
    assert.equal(c.level, 1);
  } finally {
    restoreWorld(saved);
  }
});

test('家图：同一应答仍被 amount>0 谓词拒绝（本服口径零变化）', async () => {
  const saved = stubWorld();
  try {
    const c = await pickOn('homeland', EMPTY_OWN, makeNet(EMPTY_OWN));
    assert.equal(c, null, '家图采空点（amount=0）依旧不下');
  } finally {
    restoreWorld(saved);
  }
});

test('KVK 图：ownerId≠0 的有主点照样拒绝（无主闸不分图）', async () => {
  const saved = stubWorld();
  try {
    const c = await pickOn('kvk_c8', OWNED, makeNet(OWNED));
    assert.equal(c, null);
  } finally {
    restoreWorld(saved);
  }
});

// ── C8 雷神链路（1029 回填后的行为面）──────────────────────────────
// 实证 PK-V2 探针：C8 雷神行 1304（lvl1、is_visible=2、show_need_level=80）；DATACONFIG 1341="1|5|7" 不限 20。
// 旧 bug：ensureKvkSearchInfo 的 isOriginServer 外层闸恒假 → searchHammerState 恒空 → thorGatePass 关 →
// familyMaxLevel(16)=0 → 勾了雷神也零发包（日志只有 no candidate）。修后嗅到/补发回填即通。
const THOR_ROW_C8 = { id: 1304, level: 1, is_visible: 2, resource_type: 20 };
const THOR_PT = { itemId: 1304, amount: '0.0', ownerId: '0' };

test('C8 雷神链路：1029 标记回填后 familyMaxLevel(16)=1，906 用行 id 1304 且 amount=0 点命中', async () => {
  const saved = stubWorld();
  saved.thorTag = kvk.thorMineShowTag;
  kvk.thorMineShowTag = () => true; // 1029.rs 已回填（嗅探/补发任一通道）
  l10n.tableRows = (t) => (t === 'RESOURCE' ? [OIL_ROW_C8, THOR_ROW_C8] : []);
  try {
    assert.equal(normal.familyMaxLevel(16), 1, '雷神行过可见闸后族上界应为 1');
    const net = makeNet(THOR_PT);
    worldState.mapKind = () => 'kvk_c8';
    normal.install(net);
    normal.reset();
    const c = await normal.pick(16, new Set(), () => false);
    assert.ok(c, 'KVK 图 amount=0 的雷神点必须命中（A′ 谓词 + 雷神闸联合回归）');
    assert.equal(net.sent[0].cmd, 906);
    assert.equal(
      net.sent[0].body.groupType,
      1304,
      'groupType 取 KVK 雷神行 id（resource_type 归族）',
    );
  } finally {
    kvk.thorMineShowTag = saved.thorTag;
    restoreWorld(saved);
  }
});
