// 英雄大满贯礼包离线回归：para4 解析/100 钻石日限项定位、剩余次数口径、日界购买与防重/拒退避。
import { test, beforeEach, afterEach } from 'node:test';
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

const { gameData } = await import('../../extension/src/core/game-api.js');
const { storage } = await import('../../extension/src/core/storage.js');
const { activityHub } = await import('../../extension/src/core/activity-hub.js');
const { reactor } = await import('../../extension/src/core/reactor.js');
const { CODE_NOT_SENT } = await import('../../extension/src/core/util.js');
const { MENU, collectFeatureIds } = await import('../../extension/src/core/menu.js');
const model = await import('../../extension/src/feats/activity/aureole-gift/model.js');
const { CMD_ACTIVITY_GOLD_BUY_ITEM, SHOW_UI_TYPE } =
  await import('../../extension/src/feats/activity/aureole-gift/constants.js');
const feat = await import('../../extension/src/feats/activity/aureole-gift/index.js');

const IDLE_TICK_MS = 1000 * 60 * 15;
const TRANSIENT_RETRY_MS = 1000 * 20;
const REJECT_RETRY_MS = 1000 * 60 * 5;
const RESET_BUFFER_MS = 1000 * 60;

/** [rewardId, limitType, 未知, 钻石价格, 百分比, 标题语言键]：index 0 = 每日 100 钻石特惠礼包 */
const PARA4 =
  '260512001|1|0|100|0|exchange_name_260512001,260509001|2|0|6|0|exchange_name_260509001';

const DAY_START = 1797004800; // 固定服务器日界内时刻
const NOW = DAY_START + 3600;

const orig = {
  serverTime: gameData.serverTime,
  nextDailyResetTs: gameData.nextDailyResetTs,
  activityIsOpen: gameData.activityIsOpen,
  diamondTotal: gameData.diamondTotal,
  hubGetByUiType: activityHub.getByUiType,
  dataGet: storage.data.get,
  dataSet: storage.data.set,
};

let now;
let hubActivity;
let openState;
let balance;
let sent;
let stamps;
let alive;
let respond;

function nextReset(from) {
  const t = from == null ? now : Number(from) || 0;
  return t ? t - ((t - 57600) % 86400) + 86400 : 0;
}

function makeActivity(extra, overrides) {
  return Object.assign(
    {
      id: 260430002,
      type: 0,
      showUiType: SHOW_UI_TYPE,
      begintime: NOW - 86400,
      endtime: NOW + 86400 * 5,
      para4: PARA4,
      extra: extra || { diamondBuyCountMap: { 0: 1 } },
    },
    overrides || {},
  );
}

const fakeNet = {
  install: () => true,
  sendGuarded: async (cmd, data, opts) => {
    sent.push({ cmd, data, protocol: opts && opts.protocol });
    return respond(cmd, data);
  },
};
const fakeCtx = {
  alive: () => alive,
  net: fakeNet,
  on: { push: () => () => {} },
};
feat.installForTest(fakeCtx);

function status() {
  const spec = reactor.list().find((s) => s.id === 'aureoleGift');
  return spec.fields[0].get();
}

beforeEach(async () => {
  now = NOW;
  hubActivity = makeActivity();
  openState = true;
  balance = 1000;
  sent = [];
  stamps = new Map();
  alive = true;
  respond = () => ({
    ok: true,
    code: 0,
    data: { reward: { items: [{ itemId: 260508001, itemCount: 1 }] } },
  });
  gameData.serverTime = () => now;
  gameData.nextDailyResetTs = nextReset;
  gameData.activityIsOpen = () => openState;
  gameData.diamondTotal = () => ({ base: balance, bag: 0, total: balance });
  activityHub.getByUiType = (uiType) => (uiType === SHOW_UI_TYPE ? hubActivity : undefined);
  storage.data.get = async (key) => stamps.get(key);
  storage.data.set = async (key, value) => void stamps.set(key, value);
  feat.resetForTest();
  await feat.loadStampForTest();
});

afterEach(() => {
  gameData.serverTime = orig.serverTime;
  gameData.nextDailyResetTs = orig.nextDailyResetTs;
  gameData.activityIsOpen = orig.activityIsOpen;
  gameData.diamondTotal = orig.diamondTotal;
  activityHub.getByUiType = orig.hubGetByUiType;
  storage.data.get = orig.dataGet;
  storage.data.set = orig.dataSet;
});

// ── 纯判据层 ───────────────────────────────────────────────────────────
test('model：活动时间窗 begintime/endtime 判定', () => {
  const a = { begintime: 1000, endtime: 2000 };
  assert.equal(model.activityWindowOpen(a, 999), false);
  assert.equal(model.activityWindowOpen(a, 1000), true);
  assert.equal(model.activityWindowOpen(a, 1999), true);
  assert.equal(model.activityWindowOpen(a, 2000), false);
  assert.equal(model.activityWindowOpen(a, 0), true);
  assert.equal(model.activityWindowOpen({}, 500), true);
  assert.equal(model.activityWindowOpen(null, 500), false);
});

test('model：para4 解析与 100 钻石日限项定位', () => {
  const entries = model.parseGiftEntries(PARA4);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0], {
    index: 0,
    rewardId: 260512001,
    limitType: 1,
    diamondPrice: 100,
    percent: 0,
    titleKey: 'exchange_name_260512001',
  });
  const picked = model.pickDailyGiftEntry(PARA4);
  assert.equal(picked.index, 0);
  // 非日限 / 价格不符 → null（不猜价格，宁可不买）
  assert.equal(model.pickDailyGiftEntry('260509001|2|0|100|0|x'), null);
  assert.equal(model.pickDailyGiftEntry('260509001|1|0|300|0|x'), null);
  assert.equal(model.pickDailyGiftEntry(''), null);
});

test('model：剩余次数读 extra.diamondBuyCount || diamondBuyCountMap[idx] || 0，并区分未知', () => {
  assert.deepEqual(model.readRemaining({ extra: { diamondBuyCountMap: { 0: 1 } } }, 0), {
    known: true,
    count: 1,
  });
  assert.deepEqual(model.readRemaining({ extra: { diamondBuyCount: 2 } }, 0), {
    known: true,
    count: 2,
  });
  // 游戏 || 口径：shared=0 为 falsy → 落到 map
  assert.deepEqual(
    model.readRemaining({ extra: { diamondBuyCount: 0, diamondBuyCountMap: { 0: 1 } } }, 0),
    { known: true, count: 1 },
  );
  assert.deepEqual(model.readRemaining({ extra: { diamondBuyCount: 0 } }, 0), {
    known: true,
    count: 0,
  });
  assert.deepEqual(model.readRemaining({ extra: {} }, 0), { known: false, count: 0 });
  assert.deepEqual(model.readRemaining({}, 0), { known: false, count: 0 });
});

// ── 面板集成 ───────────────────────────────────────────────────────────
test('面板集成：活动设置-基础设置挂载、默认关闭、available 置灰与状态文案', () => {
  const ids = collectFeatureIds({ children: MENU });
  assert.ok(ids.includes('aureoleGift'));
  const activity = MENU.find((c) => c.id === 'activity');
  const basics = activity.children.find((g) => g.id === 'activityBasics');
  const node = basics.children.find((c) => c.id === 'aureoleGift');
  assert.equal(node.label, '英雄大满贯礼包');
  assert.equal(node.inlineStatus, true);

  const spec = reactor.list().find((s) => s.id === 'aureoleGift');
  assert.equal(spec.label, '英雄大满贯礼包');
  assert.equal(spec.defaults.enabled, false);
  assert.deepEqual(spec.toModuleCfg({ enabled: true }), { enabled: true });

  openState = false;
  assert.deepEqual(spec.available(), { ok: false, reason: '英雄大满贯活动未开启' });
  assert.equal(status(), '', '活动未开启不展示文字');
  openState = null;
  assert.equal(spec.available(), true, '控制器未就绪不误灰');
  openState = true;
  assert.equal(spec.available(), true);
  assert.equal(status(), '可兑');
});

// ── 调度 / 协议 / 防重 ─────────────────────────────────────────────────
test('0 点后自动兑一次：发 9849 PBV2 {activityId,index}、落日戳、状态已兑、同日不重发', async () => {
  const wait = await feat.cycleRun();
  assert.deepEqual(sent, [
    {
      cmd: CMD_ACTIVITY_GOLD_BUY_ITEM,
      data: { activityId: 260430002, index: 0 },
      protocol: 'sendPBV2',
    },
  ]);
  assert.equal(CMD_ACTIVITY_GOLD_BUY_ITEM, 9849);
  const next = nextReset(now);
  assert.deepEqual(stamps.get('aureoleGift.resolved'), { resetTs: next, claimed: true });
  assert.equal(wait, (next - now) * 1000 + RESET_BUFFER_MS);
  assert.equal(status(), '已兑');

  await feat.cycleRun();
  assert.equal(sent.length, 1, '同日已解决不再发包');
});

test('刷新后同日恢复日戳：配额外有剩余也不重复发包', async () => {
  const next = nextReset(now);
  stamps.set('aureoleGift.resolved', { resetTs: next, claimed: true });
  feat.resetForTest();
  await feat.loadStampForTest();
  assert.equal(status(), '已兑');
  assert.ok((await feat.cycleRun()) > 0);
  assert.equal(sent.length, 0);
});

test('配额 0 视为今日已兑：不发包、落日戳、状态已兑', async () => {
  hubActivity = makeActivity({ diamondBuyCountMap: { 0: 0 } });
  const wait = await feat.cycleRun();
  assert.equal(sent.length, 0);
  assert.deepEqual(stamps.get('aureoleGift.resolved'), {
    resetTs: nextReset(now),
    claimed: true,
  });
  assert.equal(wait, (nextReset(now) - now) * 1000 + RESET_BUFFER_MS);
  assert.equal(status(), '已兑');
});

test('活动不在期/已过期：不发包、状态空字符串、不落日戳，等下一日界或活动出现', async () => {
  hubActivity = makeActivity(undefined, { endtime: now - 1 });
  openState = false;
  assert.equal(await feat.cycleRun(), IDLE_TICK_MS);
  assert.equal(sent.length, 0);
  assert.equal(stamps.size, 0);
  assert.equal(status(), '');

  hubActivity = null;
  assert.equal(await feat.cycleRun(), IDLE_TICK_MS);
  assert.equal(sent.length, 0);
});

test('跨日自动解禁：新一日界后重新发 9849', async () => {
  await feat.cycleRun();
  assert.equal(sent.length, 1);
  const resetTs = nextReset(now);
  now = resetTs + 60;
  hubActivity = makeActivity({ diamondBuyCountMap: { 0: 1 } });
  await feat.cycleRun();
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1].data, { activityId: 260430002, index: 0 });
});

test('配额未知/日限条目未命中/钻石不足：均不发包', async () => {
  hubActivity = makeActivity({});
  assert.equal(await feat.cycleRun(), IDLE_TICK_MS);
  assert.equal(status(), '');
  assert.equal(sent.length, 0);

  hubActivity = makeActivity(undefined, { para4: '260509001|2|0|6|0|x' });
  assert.equal(await feat.cycleRun(), IDLE_TICK_MS);
  assert.equal(status(), '');
  assert.equal(sent.length, 0);

  hubActivity = makeActivity();
  balance = 99;
  assert.equal(await feat.cycleRun(), IDLE_TICK_MS);
  assert.equal(sent.length, 0);
  assert.equal(status(), '可兑');
});

test('CODE_NOT_SENT：20s 短重试、不落日戳、下一次可重发', async () => {
  respond = () => ({ ok: false, code: CODE_NOT_SENT });
  assert.equal(await feat.cycleRun(), TRANSIENT_RETRY_MS);
  assert.equal(stamps.size, 0);
  assert.equal(status(), '可兑');
  await feat.cycleRun();
  assert.equal(sent.length, 2);
});

test('业务拒绝：先 5min 重试一次，连续 2 次才落日戳压制到次日', async () => {
  respond = () => ({ ok: false, code: 3, data: 'already_bought' });
  assert.equal(await feat.cycleRun(), REJECT_RETRY_MS);
  assert.equal(stamps.size, 0);
  assert.equal(status(), '可兑');

  // 5min 之前被 push 唤醒也不重发
  now += 60;
  assert.equal(await feat.cycleRun(), REJECT_RETRY_MS - 60 * 1000);
  assert.equal(sent.length, 1);

  now += 4 * 60 + 1;
  assert.equal(await feat.cycleRun(), (nextReset(now) - now) * 1000 + RESET_BUFFER_MS);
  assert.equal(sent.length, 2);
  assert.deepEqual(stamps.get('aureoleGift.resolved'), {
    resetTs: nextReset(now),
    claimed: false,
  });
  assert.equal(status(), '已兑');

  await feat.cycleRun();
  assert.equal(sent.length, 2, '已压制到次日');
});
