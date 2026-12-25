// daily-stats 日账原语离线单测：countOnce 多计数键（同一去重事件计「总 + 分类型」）与读回前对账。
// 背景：花车空投面板分类型行改以成功到账为准（21653 去重归型），总与分类型须同 id 同事件入账、
//   跨页重推逐键回抵不重计；单键旧调用形态保持兼容。
// feat/core 模块 import 链会触到浏览器全局（storage/bus/game-api），故先最小桩化 window/document/chrome，再动态 import。
import { test } from 'node:test';
import assert from 'node:assert/strict';

// ── 浏览器全局最小桩（模块加载期需要，函数体不触碰）─────────────────────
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

// core 链里的 session 等模块在 import 期就挂常驻 setInterval——只对测试 harness 的定时器
// unref（否则 node --test 进程永不退出），不参与被测逻辑。
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

const { gameData } = await import('../../extension/src/core/game-api.js');
const { storage } = await import('../../extension/src/core/storage.js');
const { todayStr } = await import('../../extension/src/core/util.js');
const { createDailyLedger } = await import('../../extension/src/core/daily-stats.js');

// 固定服务器秒：日界键稳定，saved.date 可用 todayStr 同式构造
const FIXED_SEC = 1763000000;
let serverSec = FIXED_SEC;
gameData.serverTime = () => serverSec;
const TODAY = todayStr(FIXED_SEC);

/** 读回微任务落地（ensureLoaded 走 Promise.resolve(storage.data.get).then） */
const tick = () => new Promise((r) => setTimeout(r, 0));

/**
 * 桩 storage.data：get 回 saved，set 记录落盘流水；restore 还原。
 * @param {*} saved 盘上日账快照（null=空盘）
 */
function stubStorage(saved) {
  const origGet = storage.data.get;
  const origSet = storage.data.set;
  const writes = [];
  storage.data.get = async () => saved;
  storage.data.set = async (k, v) => {
    writes.push({ key: k, value: v });
  };
  return {
    writes,
    restore() {
      storage.data.get = origGet;
      storage.data.set = origSet;
    },
  };
}

test('countOnce 多键：同 id 总+分类型各计一次，重推不重计；单键旧形态兼容', async () => {
  const s = stubStorage(null);
  try {
    const l = createDailyLedger('pocketcc.daily.test.multi');
    l.ensureLoaded();
    await tick();
    assert.equal(l.loaded(), true);
    assert.equal(l.countOnce('m1', ['arrive', 'arrive_CHIP']), true);
    assert.equal(l.get('arrive'), 1);
    assert.equal(l.get('arrive_CHIP'), 1);
    // 同 id 重推（跨页重推形态）：false 且两键都不动
    assert.equal(l.countOnce('m1', ['arrive', 'arrive_CHIP']), false);
    assert.equal(l.get('arrive'), 1);
    assert.equal(l.get('arrive_CHIP'), 1);
    // 单键旧调用形态不受影响
    assert.equal(l.countOnce('m2', 'arrive'), true);
    assert.equal(l.get('arrive'), 2);
    assert.equal(l.get('arrive_CHIP'), 1);
    // 落盘快照含两键（persist 尾笔即最终值）
    const last = s.writes[s.writes.length - 1];
    assert.equal(last.value.counts.arrive, 2);
    assert.equal(last.value.counts.arrive_CHIP, 1);
  } finally {
    s.restore();
  }
});

test('countOnce 多键读回前：新 id 读回后逐键补算（盘值 + 增量）', async () => {
  const saved = { date: TODAY, counts: { arrive: 5, arrive_CHIP: 3 }, seen: ['old1'] };
  const s = stubStorage(saved);
  try {
    const l = createDailyLedger('pocketcc.daily.test.preload');
    // 读回前到账：先计内存，读回时补算
    assert.equal(l.countOnce('m9', ['arrive', 'arrive_CHIP']), true);
    assert.equal(l.loaded(), false);
    l.ensureLoaded();
    await tick();
    assert.equal(l.loaded(), true);
    assert.equal(l.get('arrive'), 6);
    assert.equal(l.get('arrive_CHIP'), 4);
  } finally {
    s.restore();
  }
});

test('countOnce 多键读回前：盘上 seen 已见的 id 重推，读回逐键回抵不重计', async () => {
  const saved = { date: TODAY, counts: { arrive: 5, arrive_CHIP: 3 }, seen: ['m1'] };
  const s = stubStorage(saved);
  try {
    const l = createDailyLedger('pocketcc.daily.test.reconcile');
    // 读回前重推 m1（盘上已计）+ 新 id m9：读回后 m1 两键回抵、m9 两键补算
    assert.equal(l.countOnce('m1', ['arrive', 'arrive_CHIP']), true);
    assert.equal(l.countOnce('m9', ['arrive', 'arrive_CHIP']), true);
    l.ensureLoaded();
    await tick();
    assert.equal(l.get('arrive'), 6); // 5 + m9，m1 回抵
    assert.equal(l.get('arrive_CHIP'), 4); // 3 + m9，m1 回抵
    // 读回后再推 m1：seen 已含，false 不动
    assert.equal(l.countOnce('m1', ['arrive', 'arrive_CHIP']), false);
    assert.equal(l.get('arrive'), 6);
    assert.equal(l.get('arrive_CHIP'), 4);
  } finally {
    s.restore();
  }
});

test('countOnce 多键跳日：新的一天 counts/seen 全清，旧 id 可再计', async () => {
  const saved = { date: '2000-01-01', counts: { arrive: 5, arrive_CHIP: 3 }, seen: ['m1'] };
  const s = stubStorage(saved);
  try {
    const l = createDailyLedger('pocketcc.daily.test.roll');
    l.ensureLoaded();
    await tick();
    assert.equal(l.get('arrive'), 0);
    assert.equal(l.get('arrive_CHIP'), 0);
    assert.equal(l.countOnce('m1', ['arrive', 'arrive_CHIP']), true);
    assert.equal(l.get('arrive'), 1);
    assert.equal(l.get('arrive_CHIP'), 1);
  } finally {
    s.restore();
  }
});

test('hasSeen 只读查询也执行跳日收敛，不把前一天 seen 带进新一天', async () => {
  const s = stubStorage(null);
  try {
    const l = createDailyLedger('pocketcc.daily.test.hasSeenRoll');
    l.ensureLoaded();
    await tick();
    assert.equal(l.countOnce('guard-1', 'attacks'), true);
    assert.equal(l.hasSeen('guard-1'), true);
    serverSec = FIXED_SEC + 24 * 3600;
    assert.equal(l.hasSeen('guard-1'), false);
    assert.equal(l.get('attacks'), 0);
  } finally {
    serverSec = FIXED_SEC;
    s.restore();
  }
});

test('countOnce 跨 0 点未读先到账：先跳日再计入，今日计数不被旧日滚清', async () => {
  const TOMORROW = todayStr(FIXED_SEC + 86400);
  assert.notEqual(TOMORROW, TODAY);
  const saved = { date: TODAY, counts: { arrive: 2 }, seen: ['a', 'b'] };
  const s = stubStorage(saved);
  const origServerTime = gameData.serverTime;
  let nowSec = FIXED_SEC;
  gameData.serverTime = () => nowSec;
  try {
    const l = createDailyLedger('pocketcc.daily.test.rollCountOnce');
    l.ensureLoaded();
    await tick();
    assert.equal(l.get('arrive'), 2);
    nowSec = FIXED_SEC + 86400; // 跨到次日；面板没开、无人 get
    assert.equal(l.countOnce('c', 'arrive'), true);
    // 面板此时才读：不得把刚计的 1 次抹成 0
    assert.equal(l.get('arrive'), 1);
    const last = s.writes[s.writes.length - 1];
    assert.equal(last.value.date, TOMORROW);
    assert.equal(last.value.counts.arrive, 1);
    assert.deepEqual(last.value.seen, ['c']);
    // 不允许出现「旧日期 + 新到账」的落盘（否则被跳日滚清）
    assert.equal(
      s.writes.some((w) => w.value.date === TODAY && w.value.counts.arrive > 2),
      false,
    );
    assert.equal(l.countOnce('d', 'arrive'), true);
    assert.equal(l.get('arrive'), 2);
  } finally {
    gameData.serverTime = origServerTime;
    s.restore();
  }
});

test('countOnce 读回前新 id 入册 seen：读回后同 id 重推不重计', async () => {
  const saved = { date: TODAY, counts: { arrive: 5 }, seen: ['old1'] };
  const s = stubStorage(saved);
  try {
    const l = createDailyLedger('pocketcc.daily.test.preloadSeen');
    assert.equal(l.countOnce('m9', 'arrive'), true);
    l.ensureLoaded();
    await tick();
    assert.equal(l.get('arrive'), 6);
    assert.equal(l.countOnce('m9', 'arrive'), false);
    assert.equal(l.get('arrive'), 6);
    assert.ok(s.writes[s.writes.length - 1].value.seen.includes('m9'));
  } finally {
    s.restore();
  }
});

test('countOnce 读回前跨日：昨日 seen 同 id 不抵消今日计数', async () => {
  const saved = { date: '2000-01-01', counts: { arrive: 5 }, seen: ['m1'] };
  const s = stubStorage(saved);
  try {
    const l = createDailyLedger('pocketcc.daily.test.preloadOldDay');
    assert.equal(l.countOnce('m1', 'arrive'), true);
    l.ensureLoaded();
    await tick();
    assert.equal(l.get('arrive'), 1);
    assert.equal(l.countOnce('m1', 'arrive'), false);
    assert.equal(l.get('arrive'), 1);
  } finally {
    s.restore();
  }
});
