// skillAttach 纯函数单测：装配计划（专属首格 + 补书决策表）+ 归还计划（白名单 diff）+ 表反查。
// 判据来源：20261121 温泰实验直证（同款跨组平装放行、同族更高档挂载时低档必拒、表反查口径）
//   + 20261227 用户裁决 v2（删除「组1 模板复制」；泰温/甘索采集专属 ≥Lv3 装第一个可装配槽，
//   变体段 26038/26042 无采集属性 → 不入白名单、变体英雄按普通英雄处理）。
// 纯函数不发包不摸游戏符号；feat 模块 import 链会触到浏览器全局，先按 mech-build 同款最小桩化。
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

const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

const mod = await import('../../extension/src/feats/player/auto-farm/skill-attach.js');
const {
  SKILL_BOOK_FAMILIES,
  COLLECT_BOOK_PREFIXES,
  EXCLUSIVE_COLLECT_PREFIXES,
  EXCLUSIVE_MIN_LEVEL,
  BOOK_TYPE,
  bookPrefix,
  itemIdForSkill,
  skillFamilyPrefix,
  collectSkillWhitelist,
  planAttach,
  planDetachSlots,
  consumeBagBook,
} = mod;

// ── ITEM 表 fixture（温泰样本 + 字典表语义，形状 = getTableGroup('item') 行表）──────
// 温泰组2 三本：20301Lv5←2503805（泰温专属）、21205Lv6←2523506（负重稀有）、20205Lv5←2503505（负重普通）。
// 21204/21205 同为 25235 前缀族（负重稀有段的不同档）；玩家手装非采集技能用 90001（无书）。
function makeItems() {
  const t = {};
  const add = (id, para1, level) => {
    t[String(id)] = { id: id, type: BOOK_TYPE, para1: String(para1), level: level };
  };
  // 泰温专属（25038 段 → 20301）五档
  add(2503801, 20301, 1);
  add(2503802, 20301, 2);
  add(2503803, 20301, 3);
  add(2503804, 20301, 4);
  add(2503805, 20301, 5);
  // 甘索专属（25042 段 → 20305）：Lv2 低档 + Lv5 高档
  add(2504202, 20305, 2);
  add(2504205, 20305, 5);
  // 英雄时刻变体段（26038/26042）：无采集属性，必须落在白名单外
  add(2603805, 21301, 5);
  add(2604205, 21305, 5);
  // 负重稀有（25235 段）：21204=Lv5 档、21205=Lv6 档
  add(2523501, 21200, 1);
  add(2523505, 21204, 5);
  add(2523506, 21205, 6);
  // 负重普通（25035 段）：20205=Lv5 档
  add(2503505, 20205, 5);
  // 粮食采集（25234/25034）：21106/20106 Lv6
  add(2523406, 21106, 6);
  add(2503406, 20106, 6);
  // 石油采集（25233/25033）
  add(2523306, 21103, 6);
  add(2503306, 20103, 6);
  // 金币采集（25232/25032）
  add(2523206, 21102, 6);
  add(2503206, 20102, 6);
  // 野外采集（25235 稀有/25035 普通全域段）——注意负重也住在这两段！
  // 字典表：25235=野外采集速度(稀有)、25035=野外采集速度；温泰书 2523506 装出 21205、2503505 装出 20205。
  // 故 25235 段=负重+野外共段吗？——实证否：2523506(负重稀有Lv6) 与野外稀有同段同号空间，说明
  // 「段=技能族」的口径以 para1 为准：同段可含多族书（负重/野外），族键用书前缀仅在本实现内成立，
  // 因为白名单/优先级表都以「前缀」为选择与排除单位（竞品同口径）。这里按温泰实证造表：
  // 负重（25236 稀有段 / 25036 普通段 → 21206 / 20206）
  add(2523606, 21206, 6);
  add(2503606, 20206, 6);
  add(2523507, 21207, 7); // 假设的野外稀有更高档（同段不同 para1）
  add(2503507, 20207, 7); // 假设的野外普通更高档
  return t;
}

const G2_EMPTY = [
  { skillId: 0, level: 0 },
  { skillId: 0, level: 0 },
  { skillId: 0, level: 0 },
];
const WENTAI_G2 = [
  { skillId: 20301, level: 5 },
  { skillId: 21205, level: 6 },
  { skillId: 20205, level: 5 },
];

test('反查：itemIdForSkill 按 (type,para1,level) 命中温泰三本；skillFamilyPrefix 出族键', () => {
  const items = makeItems();
  assert.equal(itemIdForSkill(items, 20301, 5), 2503805);
  assert.equal(itemIdForSkill(items, 21205, 6), 2523506);
  assert.equal(itemIdForSkill(items, 20205, 5), 2503505);
  assert.equal(itemIdForSkill(items, 20301, 9), 0); // 无此档
  assert.equal(itemIdForSkill(null, 20301, 5), 0);
  assert.equal(skillFamilyPrefix(items, 21205), 25235);
  assert.equal(skillFamilyPrefix(items, 20205), 25035);
  assert.equal(skillFamilyPrefix(items, 90001), 0); // 非技能书技能
});

test('bookPrefix/优先级表：稀有段优先（野外稀→族稀→野外普→族普→负重稀→负重普）；专属段已入采集白名单', () => {
  assert.equal(bookPrefix(2503805), 25038);
  assert.deepEqual(EXCLUSIVE_COLLECT_PREFIXES, [25038, 25042]);
  assert.equal(EXCLUSIVE_MIN_LEVEL, 3);
  assert.ok(COLLECT_BOOK_PREFIXES.indexOf(25038) >= 0); // v2：reconcile 兜底要能卸专属书
  assert.ok(COLLECT_BOOK_PREFIXES.indexOf(25042) >= 0);
  assert.ok(COLLECT_BOOK_PREFIXES.indexOf(26038) < 0); // 变体段无采集属性：不入白名单
  assert.ok(COLLECT_BOOK_PREFIXES.indexOf(26042) < 0);
  // 20261231 用户裁决：6 槽英雄（专属格 + 5 可装配）装满 → 前四位后接负重稀/普；雷神无族位，止于 4 项
  assert.deepEqual(SKILL_BOOK_FAMILIES[1], [25235, 25233, 25035, 25033, 25236, 25036]);
  assert.deepEqual(SKILL_BOOK_FAMILIES[5], [25235, 25234, 25035, 25034, 25236, 25036]);
  assert.deepEqual(SKILL_BOOK_FAMILIES[7], [25235, 25232, 25035, 25032, 25236, 25036]);
  assert.deepEqual(SKILL_BOOK_FAMILIES[16], [25235, 25035, 25236, 25036]);
  for (const fam of Object.keys(SKILL_BOOK_FAMILIES)) {
    for (const p of SKILL_BOOK_FAMILIES[fam]) {
      assert.ok(COLLECT_BOOK_PREFIXES.indexOf(p) >= 0, `prefix ${p} must be whitelisted`);
    }
  }
});

test('planAttach：组2 全同款挂载 → 空计划（同款/同族幂等，无槽可装）', () => {
  const items = makeItems();
  const bag = [
    { itemId: 2503805, amount: 1 },
    { itemId: 2523506, amount: 1 },
  ];
  const plan = planAttach(items, WENTAI_G2, bag, SKILL_BOOK_FAMILIES[5], 20301);
  assert.deepEqual(plan.fill, []);
});

test('planAttach：采集专属 ≥Lv3 取背包最高档，占第一个空槽且排在族表采集书之前', () => {
  const items = makeItems();
  const bag = [
    { itemId: 2503803, amount: 1 }, // Lv3 达标但非最高
    { itemId: 2503805, amount: 1 }, // Lv5 ← 应被选中
    { itemId: 2523506, amount: 1 }, // 野外稀有
    { itemId: 2503505, amount: 1 }, // 野外普通
    { itemId: 2503406, amount: 1 }, // 专精普通（族表第四位，无槽轮不到）
  ];
  const plan = planAttach(items, G2_EMPTY, bag, SKILL_BOOK_FAMILIES[5], 20301);
  assert.equal(plan.fill.length, 3); // 专属挤掉野外普通（用户确认：泰温/甘索 = 专属+野外稀+族专属稀）
  assert.deepEqual(plan.fill[0], {
    index: 0,
    skillId: 20301,
    level: 5,
    itemId: 2503805,
    excl: true,
  });
  assert.equal(plan.fill[1].itemId, 2523506);
  assert.equal(plan.fill[1].index, 1);
  assert.equal(plan.fill[2].itemId, 2503505);
  assert.equal(plan.fill[2].index, 2);
  assert.ok(plan.trace.join(' | ').includes('excl idx=0 book=2503805'), plan.trace.join(' | '));
});

test('planAttach：甘索专属走 25042 段（同款多档取最高，越 Lv3 越高越好）', () => {
  const items = makeItems();
  const plan = planAttach(
    items,
    G2_EMPTY,
    [
      { itemId: 2504202, amount: 1 }, // Lv2 不达标
      { itemId: 2504205, amount: 1 }, // Lv5 ← 选中
    ],
    SKILL_BOOK_FAMILIES[1],
    20305,
  );
  assert.equal(plan.fill[0].itemId, 2504205);
  assert.equal(plan.fill[0].excl, true);
});

test('planAttach：专属书全部 <Lv3 → 整个专属不参与，槽位让给采集书（trace 记 skip）', () => {
  const items = makeItems();
  const bag = [
    { itemId: 2503801, amount: 1 },
    { itemId: 2503802, amount: 1 }, // 只有 Lv1/Lv2 货
    { itemId: 2523506, amount: 1 },
  ];
  const plan = planAttach(items, G2_EMPTY, bag, SKILL_BOOK_FAMILIES[5], 20301);
  assert.equal(plan.fill.length, 1);
  assert.equal(plan.fill[0].itemId, 2523506);
  assert.equal(plan.fill[0].index, 0); // 专属没占槽 → 采集书从 index0 起
  assert.ok(plan.trace.join(' | ').includes('excl-skip skill=20301'), plan.trace.join(' | '));
});

test('planAttach：index0 被玩家手装占用 → 专属装「第一个可装配（空闲）」槽位', () => {
  const items = makeItems();
  const g2 = [
    { skillId: 90001, level: 3 }, // 玩家战斗技能（白名单外，不动）
    { skillId: 0, level: 0 },
    { skillId: 0, level: 0 },
  ];
  const bag = [
    { itemId: 2503805, amount: 1 },
    { itemId: 2523506, amount: 1 },
  ];
  const plan = planAttach(items, g2, bag, SKILL_BOOK_FAMILIES[5], 20301);
  assert.equal(plan.fill[0].index, 1);
  assert.equal(plan.fill[0].excl, true);
});

test('planAttach：exclSkillId=0（普通英雄/变体）→ 专属段背包书不参与补书', () => {
  const items = makeItems();
  const bag = [
    { itemId: 2503805, amount: 1 }, // 25038 段不在任何族表
    { itemId: 2603805, amount: 1 }, // 变体段同样出局
    { itemId: 2523506, amount: 1 },
  ];
  const plan = planAttach(items, G2_EMPTY, bag, SKILL_BOOK_FAMILIES[5], 0);
  assert.equal(plan.fill.length, 1);
  assert.equal(plan.fill[0].itemId, 2523506);
});

test('planAttach：补书按前缀优先级逐槽装（野外稀→专精稀→野外普，稀有段效率优先），同 para1 取最高档', () => {
  const items = makeItems();
  const bag = [
    { itemId: 2523506, amount: 1 }, // 负重稀有 Lv6（族专精？25235 段）
    { itemId: 2503505, amount: 1 }, // 负重普通 Lv5
    { itemId: 2523406, amount: 1 }, // 粮食稀有
    { itemId: 9000005, amount: 5 }, // 非技能书 type 不符（表里没有 → 过滤）
  ];
  const plan = planAttach(items, G2_EMPTY, bag, SKILL_BOOK_FAMILIES[5], 0);
  // 25235 段候选：2523506(Lv6, para1 21205)；25234 段候选：2523406(Lv6, para1 21106)；
  // 25035 段候选：2503505(Lv5, para1 20205)。
  // 稀有段效率实证（20261121）：专精稀(25234) 效率 == 野外稀且 > 野外普，故第二本装专精稀。
  assert.equal(plan.fill.length, 3);
  assert.equal(plan.fill[0].itemId, 2523506);
  assert.equal(plan.fill[0].index, 0);
  assert.equal(plan.fill[1].itemId, 2523406); // 专精稀有(25234) 优先于野外普通(25035)
  assert.equal(plan.fill[1].index, 1);
  assert.equal(plan.fill[2].itemId, 2503505);
  assert.equal(plan.fill[2].index, 2);
});

test('planAttach：6 槽英雄（第 0 格被专属技能占着）→ 5 个可装配位装满，表第 6 项落不到槽', () => {
  const items = makeItems();
  const g2 = [
    { skillId: 20301, level: 5 }, // 专属格：被英雄自身专属技能占着，天然不在空槽集里
    { skillId: 0, level: 0 },
    { skillId: 0, level: 0 },
    { skillId: 0, level: 0 },
    { skillId: 0, level: 0 },
    { skillId: 0, level: 0 },
  ];
  const bag = [
    { itemId: 2523506, amount: 1 }, // 野外稀
    { itemId: 2523406, amount: 1 }, // 族稀
    { itemId: 2503505, amount: 1 }, // 野外普
    { itemId: 2503406, amount: 1 }, // 族普
    { itemId: 2523606, amount: 1 }, // 负重稀
    { itemId: 2503606, amount: 1 }, // 负重普
  ];
  const plan = planAttach(items, g2, bag, SKILL_BOOK_FAMILIES[5], 20301);
  // 6 槽 ≠ 装 6 本：空槽只有 5 个（下标 1..5），表第 6 项（负重普）留在包里给下一队
  assert.equal(plan.fill.length, 5);
  assert.deepEqual(
    plan.fill.map((f) => f.index),
    [1, 2, 3, 4, 5],
  );
  assert.deepEqual(
    plan.fill.map((f) => f.itemId),
    [2523506, 2523406, 2503505, 2503406, 2523606],
  );
  assert.ok(plan.trace.join(' | ').includes('excl-dup skill=20301'), plan.trace.join(' | '));
});

test('planAttach：泰温 6 槽、专属格空着 → 专属书占第 0 格，其余 5 格补齐', () => {
  const items = makeItems();
  const g2 = [];
  for (let i = 0; i < 6; i++) g2.push({ skillId: 0, level: 0 });
  const bag = [
    { itemId: 2503805, amount: 1 }, // 泰温专属 Lv5
    { itemId: 2523506, amount: 1 },
    { itemId: 2523406, amount: 1 },
    { itemId: 2503505, amount: 1 },
    { itemId: 2503406, amount: 1 },
    { itemId: 2523606, amount: 1 },
  ];
  const plan = planAttach(items, g2, bag, SKILL_BOOK_FAMILIES[5], 20301);
  assert.equal(plan.fill.length, 6);
  assert.equal(plan.fill[0].excl, true);
  assert.equal(plan.fill[0].itemId, 2503805);
  assert.deepEqual(
    plan.fill.map((f) => f.index),
    [0, 1, 2, 3, 4, 5],
  );
});

test('planAttach：雷神 6 槽 → 表止于 4 项，第 5 格空着（不拿行军速度凑数）', () => {
  const items = makeItems();
  const g2 = [];
  for (let i = 0; i < 6; i++) g2.push({ skillId: 0, level: 0 });
  const bag = [
    { itemId: 2523506, amount: 1 }, // 野外稀
    { itemId: 2503505, amount: 1 }, // 野外普
    { itemId: 2523606, amount: 1 }, // 负重稀
    { itemId: 2503606, amount: 1 }, // 负重普
    { itemId: 2523206, amount: 1 }, // 金币稀：表外，有货也不装
  ];
  const plan = planAttach(items, g2, bag, SKILL_BOOK_FAMILIES[16], 0);
  assert.equal(plan.fill.length, 4);
  assert.deepEqual(
    plan.fill.map((f) => f.itemId),
    [2523506, 2503505, 2523606, 2503606],
  );
});

test('planAttach：组2 已挂同族更高档 → 不再补同族低档（equip001 规避）', () => {
  const items = makeItems();
  const g2 = [
    { skillId: 21205, level: 6 }, // 25235 族高档已挂
    { skillId: 0, level: 0 },
    { skillId: 0, level: 0 },
  ];
  const bag = [
    { itemId: 2523505, amount: 1 }, // 同族低档 → fams 占用排除
    { itemId: 2503505, amount: 1 },
  ];
  const plan = planAttach(items, g2, bag, SKILL_BOOK_FAMILIES[5], 0);
  assert.deepEqual(
    plan.fill.map((f) => f.itemId),
    [2503505],
  );
});

test('planAttach：库存不足（bag 空/Amount=0）→ fill 空；同款已被组2 挂载 → 排除', () => {
  const items = makeItems();
  const bag = [{ itemId: 2503805, amount: 1 }];
  const g2 = [
    { skillId: 20301, level: 5 }, // 2503805 的 para1 已挂
    { skillId: 0, level: 0 },
    { skillId: 0, level: 0 },
  ];
  const plan = planAttach(items, g2, bag, SKILL_BOOK_FAMILIES[5], 20301);
  assert.deepEqual(plan.fill, []);
  const plan2 = planAttach(
    items,
    G2_EMPTY,
    [{ itemId: 2523505, amount: 0 }],
    SKILL_BOOK_FAMILIES[5],
    0,
  );
  assert.deepEqual(plan2.fill, []);
});

test('同款多本：一个英雄同族只 1 本，但同队不同英雄可各装一本（逐本消账，库存耗尽才降级）', () => {
  const items = makeItems();
  const prefixes = SKILL_BOOK_FAMILIES[5];
  const bag = [{ itemId: 2523505, amount: 2 }]; // 2 本 Lv5 野外采集速度（稀有段 25235）

  // 规则 1：单英雄同族只 1 本——即使背包有 2 本，一位英雄的 fill 也只占 25235 一段
  const pA = planAttach(items, G2_EMPTY, bag, prefixes, 0);
  assert.equal(pA.fill.length, 1);
  assert.equal(pA.fill[0].itemId, 2523505);
  assert.equal(pA.fill[0].skillId, 21204);
  assert.equal(consumeBagBook(bag, 2523505), true);
  assert.equal(bag[0].amount, 1);

  // 规则 2：同队下一位英雄仍可拿到同款第二本（占用表逐英雄重建，不因队友装过就降级）
  const pB = planAttach(items, G2_EMPTY, bag, prefixes, 0);
  assert.equal(pB.fill.length, 1);
  assert.equal(pB.fill[0].itemId, 2523505);
  assert.equal(consumeBagBook(bag, 2523505), true);
  assert.equal(bag[0].amount, 0);

  // 第三本不存在 → 无货降级（不盲发包）
  const pC = planAttach(items, G2_EMPTY, bag, prefixes, 0);
  assert.deepEqual(pC.fill, []);
  assert.ok(pC.trace.join(' | ').includes('no-stock prefix=25235'), pC.trace.join(' | '));
  assert.equal(consumeBagBook(bag, 2523505), false);
  assert.equal(consumeBagBook(bag, 9999999), false);
  assert.equal(consumeBagBook(null, 2523505), false);
});

test('planDetachSlots：白名单内且快照没有 → 卸；快照同款与白名单外手装 → 留', () => {
  const items = makeItems();
  const g2 = [
    { skillId: 21106, level: 6 }, // fill 项（快照该槽空）
    { skillId: 21205, level: 6 }, // fill 项（快照该槽空）
    { skillId: 90001, level: 3 }, // 玩家手装（白名单外）
  ];
  const snap = [
    { skillId: 0, level: 0 },
    { skillId: 0, level: 0 },
    { skillId: 90001, level: 3 },
  ];
  const drop = planDetachSlots(items, g2, snap);
  assert.deepEqual(drop, [
    { index: 0, skillId: 21106 },
    { index: 1, skillId: 21205 },
  ]);
  // 玩家原有采集书（快照本就有）不动
  const drop2 = planDetachSlots(items, WENTAI_G2, WENTAI_G2);
  assert.deepEqual(drop2, []);
});

test('planDetachSlots：v2 台账丢失兜底——feat 补装的采集专属（25038/25042）可被卸回', () => {
  const items = makeItems();
  const drop = planDetachSlots(items, [{ skillId: 20301, level: 5 }], [{ skillId: 0, level: 0 }]);
  assert.deepEqual(drop, [{ index: 0, skillId: 20301 }]);
  // 玩家手装的变体段专属（26038 → 无采集属性）仍不在白名单：永不误卸
  const drop2 = planDetachSlots(items, [{ skillId: 21301, level: 5 }], [{ skillId: 0, level: 0 }]);
  assert.deepEqual(drop2, []);
});

test('collectSkillWhitelist：族表+专属段前缀的 para1 全收；变体段（26038）不收', () => {
  const items = makeItems();
  const wl = collectSkillWhitelist(items);
  assert.equal(wl['21205'], true);
  assert.equal(wl['20205'], true);
  assert.equal(wl['21106'], true);
  assert.equal(wl['90001'], undefined);
  assert.equal(wl['20301'], true); // v2：泰温采集专属（25038 段）在补装范围内
  assert.equal(wl['20305'], true); // 甘索（25042 段）
  assert.equal(wl['21301'], undefined); // 变体段不具采集属性
});

test('loadoutInfo：slot 未加载/无记录时同步安全返回 null（懒触发异步加载，不抛不挂）', () => {
  // 面板 get() 同步调它：首次必经未加载态，必须同步返回 null 且只触发后台 loadState
  assert.equal(mod.skillAttach.loadoutInfo(205), null);
  assert.equal(mod.skillAttach.loadoutInfo(0), null);
});

test('loadoutItems：结构化实装清单（空槽/空项跳过；表缺失时 name 占位、tag 空不炸）', () => {
  // 面板「队列技能」徽章数据源；桩环境下 hero_skill 表未注入，skillInfo 降级 name? 不阻塞
  const h = {
    _secondSkillList: [{ skillId: 21205, level: 6 }, null, { skillId: 0, level: 3 }],
  };
  const items = mod.skillAttach.loadoutItems(h, 2);
  assert.equal(items.length, 1);
  assert.equal(items[0].skillId, 21205);
  assert.equal(items[0].level, 6);
  assert.equal(typeof items[0].name, 'string');
  assert.equal(items[0].tag, '');
  // 组1 与空对象：都回空数组不抛
  assert.deepEqual(mod.skillAttach.loadoutItems({ _firstSkillList: [] }, 1), []);
  assert.deepEqual(mod.skillAttach.loadoutItems(null, 2), []);
});
