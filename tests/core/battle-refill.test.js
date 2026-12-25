// battle.js「缺格补兵 autoFill / 英雄闸 heroStatus」单测（docs/core/battle.md §3.1/§5/§6 的可执行契约）。
// 覆盖：① 默认开启与显式关闭/覆盖；② 空缺格用本队军种最高级补满；③ 规格表缺失默认排除雷神，
// allowThor 显式覆盖时参与；④ 无英雄不设军种优先、按全局参考照常补；④b 雷神默认按预设顶部推导
// （不设等级封顶：取同军种最高等级可派兵，顶部是雷神才默认允许雷神，跨军种/无英雄取各自最高级）；⑤ minimal 与满编快照不受影响；
// ⑥ heroStatus 可派差集五形态；
// ⑦ 军种投票（票数/平票比战力/再平按军种号）；⑧ 本队军种无兵跨军种兜底（cross=true）；
// ⑨ 预设 num<=0 的格不补；⑩ 多格空缺按 pos 升序定案且重复 build 结果确定。
// 桩法：先挂 globalThis.__require 假游戏模块，再动态 import battle.js——acl-engine 的 probe 成功即缓存、
// 失败自愈，故本文件共用一个可变 world（fake 壳引用固定，状态在每个用例开头 resetWorld()）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

/**
 * 当前用例的假游戏态。fake 模块壳的引用固定（probe 成功后页面级缓存），可变状态全挂在这里——
 * resetWorld() 换掉各字段即完成用例隔离。
 */
const world = {
  /** @type {object[]} PresetMarchController.getPreMarchByIndex 返回的预设 */
  presets: [],
  /** @type {object|null} HeroController.getInstance() 的返回值（null=控制器不可用） */
  heroCtl: null,
  /** @type {object[]} getHaveHeroCanMarchList() 的可派英雄（元素含 _id） */
  heroMarchable: [],
  /** @type {Object<string, Object<string, object>>} 配置表：表名 → {行 id → 行} */
  tables: {},
  /** @type {Object<number, number>} 兵池：armyId → 在家可派数（0=全部在外） */
  pool: {},
  /** @type {object[]} userArmyForEach 的部队清单 */
  armies: [],
  /** @type {Object<number, number>} 英雄战力：heroId → Power */
  heroPower: {},
  /** @type {number} 重算器单格容量（发满语义的上限） */
  cellCap: 100,
  /** @type {number} 狂鲨军阵补位格(pos30)容量（0=无补位容量/非狂鲨） */
  extraCap: 0,
  /** @type {Object<number, boolean>} 在途军阵：formationV2 → true */
  formationMarching: {},
  /** @type {Object<number, boolean>} 预设槽号(0 起) → 军阵 formationV2 */
  presetFormationV2: {},
  /** @type {boolean} true=重算器不可用（marchStorage 探针拿不到实例，走降级过滤） */
  recalcUnavailable: false,
  /** @type {boolean} true=假重算器不按在途军阵清 formationV2（专测 build 本地兜底清 extraArmy） */
  recalcKeepFormation: false,
  /** @type {number} 第 N 次 checkPreMarchExtraList 调用抛错（0=不注入失败；用于中途 recalc 失败回滚） */
  recalcFailAt: 0,
  /** @type {number} checkPreMarchExtraList 调用计数（resetWorld 清零） */
  recalcCalls: 0,
};

/** PresetMarchController.instance 形态的固定壳（读 world.presets） */
const presetCtlShell = {
  getPreMarchByIndex(index) {
    return world.presets[index] || null;
  },
  getFormationV2ByIndex(index) {
    return world.presetFormationV2[index] || 0;
  },
};

/** TableManager.TABLE 形态的固定壳（读 world.tables） */
const tableShell = {
  getTableDataById(tableName, id) {
    const t = world.tables[tableName];
    return (t && t[String(id)]) || null;
  },
};

/**
 * 重算器假实现（checkPreMarchExtraList 语义）：兵池是**单次调用的局部副本**（重算只读、不改写游戏数据），
 * 按传入数组序逐格扣池、发满到格容量（min(cellCap, 可派数)），num<=0 / 可派 0 的条目被剔；
 * 补位格 pos30：entry.extraArmy 存在且有军阵补位名额(world.extraCap)时按 min(extraCap, 可派数) 发满，
 * 无容量/兵在外则置 null；军阵在途（checkMarch=true 且 world.formationMarching）时 formationV2 打回 0；
 * checkMarch=true 时把 heroIds 截断为可派名单。不自己排序——数组序就是 battle.js 承诺的 pos 升序。
 */
const marchStorageShell = {
  getMaxCoutByPos(pos, formationV2, heroIds) {
    if (pos === 30) return formationV2 && world.extraCap > 0 ? world.extraCap : 0;
    return world.readCapacity(pos, formationV2, heroIds);
  },
  checkPreMarchExtraList(entries, opts) {
    world.recalcCalls += 1;
    if (world.recalcFailAt > 0 && world.recalcCalls >= world.recalcFailAt) {
      throw new Error('fake recalc failure');
    }
    const checkMarch = !opts || opts.checkMarch !== false;
    const can =
      checkMarch && world.heroCtl
        ? new Set(world.heroCtl.getHaveHeroCanMarchList().map((h) => h && h._id))
        : null;
    const pool = Object.assign({}, world.pool);
    entries.forEach((entry) => {
      if (
        !world.recalcKeepFormation &&
        checkMarch &&
        entry.formationV2 > 0 &&
        world.formationMarching &&
        world.formationMarching[entry.formationV2]
      ) {
        entry.formationV2 = 0;
      }
      const out = [];
      (entry.armyInfo || []).forEach((a) => {
        if ((a.num | 0) <= 0) return; // 预设空格不参与重算（与游戏侧一致，整条被剔）
        const avail = pool[a.armyId] | 0;
        if (avail <= 0) return; // 该兵种全部在外 → 整格被剔
        const take = Math.min(world.cellCap, avail);
        pool[a.armyId] = avail - take;
        out.push({ armyId: a.armyId, num: take, pos: a.pos, heroCap: a.heroCap || 0 });
      });
      entry.armyInfo = out;
      if (entry.extraArmy && entry.extraArmy.armyId) {
        const avail = pool[entry.extraArmy.armyId] | 0;
        const take = entry.formationV2 && world.extraCap > 0 ? Math.min(world.extraCap, avail) : 0;
        if (take > 0) {
          pool[entry.extraArmy.armyId] = avail - take;
          entry.extraArmy = { armyId: entry.extraArmy.armyId, armyNum: take };
        } else {
          entry.extraArmy = null;
        }
      }
      if (can) entry.heroIds = (entry.heroIds || []).filter((id) => can.has(id));
    });
  },
};

/** DataCenter.DATA.UserData 的固定壳（读 world；Heros 每次现组装，模拟游戏实时读） */
const userDataShell = {
  userArmyForEach(cb) {
    (world.armies || []).forEach((a) => cb(a));
  },
  getCanUseArmyLenByArmyId(id) {
    return world.pool[id] | 0;
  },
  get Heros() {
    const out = {};
    Object.keys(world.heroPower).forEach((id) => {
      out[id] = { Power: world.heroPower[id] };
    });
    return out;
  },
};

const dataCenterShell = {
  get DATA() {
    return { UserData: userDataShell };
  },
};

// 先布桩、后动态 import：battle.js 的 acl 依赖在调用时经 __require 取模块（probe 成功会缓存引用）。
globalThis.__require = function (name) {
  switch (name) {
    case 'PresetMarchController':
      return { default: { instance: presetCtlShell } };
    case 'DataCenter':
      return dataCenterShell;
    case 'HeroController':
      return { HeroController: { getInstance: () => world.heroCtl } };
    case 'MarchStorageController':
      return {
        MarchStorageController: {
          getInstance: () => (world.recalcUnavailable ? null : marchStorageShell),
        },
      };
    case 'TableManager':
      return { TABLE: tableShell };
    case 'TableName':
      return { TableName: {} };
    case 'FightFormationAdvController':
      return {
        default: {
          Instance: {
            getAdvFormationMarching: (code) =>
              !!(world.formationMarching && world.formationMarching[code]),
          },
        },
      };
    default:
      return null;
  }
};

const { Battle, marchTroopCount } = await import('../../extension/src/core/battle.js');
const { reprobe } = await import('../../extension/src/core/acl-engine.js');

/** 重置假游戏态（用例隔离） */
function resetWorld() {
  world.presets = [];
  world.heroMarchable = [];
  world.heroCtl = { getHaveHeroCanMarchList: () => world.heroMarchable.slice() };
  world.tables = {};
  world.pool = {};
  world.armies = [];
  world.heroPower = {};
  world.cellCap = 100;
  world.readCapacity = () => world.cellCap;
  world.extraCap = 0;
  world.formationMarching = {};
  world.presetFormationV2 = {};
  world.recalcUnavailable = false;
  world.recalcKeepFormation = false;
  world.recalcFailAt = 0;
  world.recalcCalls = 0;
  reprobe('MarchStorageController.instance');
}

/**
 * 造一条 userArmyForEach 部队对象（Normal && CanBattle 的三军种部队）。
 * @param {number} armyId 兵种 id
 * @param {{type?:number, level?:number, power?:number, thor?:boolean}} [o] type 缺省 101（陆）
 * @returns {object}
 */
function army(armyId, o) {
  o = o || {};
  return {
    ArmyId: armyId,
    Normal: true,
    CanBattle: true,
    Data: {
      type: o.type == null ? 101 : o.type,
      level: o.level | 0,
      power: o.power | 0,
      thor_group: o.thor ? 1 : 0,
      glorious_science_group: 0,
    },
  };
}

/**
 * 造一份预设（PresetMarchController.getPreMarchByIndex 的返回形态）。
 * @param {{armyId:number, num:number, pos:number}[]} armys 战斗预设（pos 为 grid 0..8）
 * @param {number[]} heroIds 预设英雄
 * @param {object|object[]|null} [extraArmy] 预设补位兵（原样存进 extraArmy，可为 Armys 风格数组或接口风格对象）
 * @returns {object}
 */
function preset(armys, heroIds, extraArmy) {
  return {
    Armys: armys.map((a) => ({ ArmyId: a.armyId, Num: a.num, Pos: a.pos })),
    HeroIds: heroIds.slice(),
    extraArmy: extraArmy || null,
  };
}

/** 造 ARMY 规格行（arc.spec 推导用）：type 101/201/301、level、thor=true → thor_group=1 */
function specRow(type, level, thor) {
  return {
    type,
    level,
    thor_group: thor ? 1 : 0,
    glorious_science_group: 0,
  };
}

/** 把规格行写进假 ARMY 表（语义表名 'ARMY' → { 行 id: 行 }） */
function armyTable(map) {
  const t = {};
  Object.keys(map).forEach((id) => {
    t[String(id)] = map[id];
  });
  world.tables.ARMY = t;
}

/**
 * 观测军种投票结果的场景：预设两格（格 1 的兵种全在外 → 空缺），候选充足，返回 autoFillInfo.branch。
 * @param {number[]} heroIds 出征英雄
 * @param {Object<string, object>} rows hero 表行（表名 hero）
 * @param {Object<number, number>} powers 英雄战力
 * @returns {number}
 */
function branchOf(heroIds, rows, powers) {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 11, num: 100, pos: 0 },
        { armyId: 12, num: 100, pos: 1 },
      ],
      heroIds,
    ),
  ];
  world.armies = [army(11, { level: 5 }), army(12, { level: 4 }), army(13, { level: 9 })];
  world.pool = { 11: 100, 12: 0, 13: 100 };
  world.heroMarchable = heroIds.map((id) => ({ _id: id }));
  world.tables = { hero: rows };
  world.heroPower = powers || {};
  return new Battle().plan().preset(1).adjust().autoFill().build().autoFillInfo.branch;
}

function refillFixture(armys = [{ armyId: 11, num: 3, pos: 0 }]) {
  resetWorld();
  world.cellCap = 23;
  world.presets = [preset(armys, [1, 2])];
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101 }, 2: { army_type: 201 } } };
  world.armies = [
    army(11, { level: 3 }),
    army(12, { level: 10 }),
    army(13, { level: 8 }),
    army(14, { type: 201, level: 20 }),
  ];
  world.pool = { 11: 17, 12: 1, 13: 23, 14: 23 };
  return (minPercent, allowThor = false) =>
    new Battle().plan().preset(1).adjust().autoFill({ minPercent, allowThor }).build();
}

test('不满换兵：23 满格的 1/80/100% 门槛为 1/18/23，使用实际出征英雄及格位', () => {
  const build = refillFixture([{ armyId: 11, num: 3, pos: 1 }]);
  world.readCapacity = (pos, formation, heroes) => {
    assert.equal(pos, 1);
    assert.equal(formation, 0);
    assert.deepEqual(heroes, [1]);
    return world.cellCap;
  };
  for (const [percent, threshold] of [
    [1, 1],
    [80, 18],
    [100, 23],
  ]) {
    world.pool[11] = threshold - 1;
    assert.equal(build(percent).armyListNew[0].armyId, percent === 1 ? 12 : 13);
    world.pool[11] = threshold;
    assert.equal(build(percent).armyListNew[0].armyId, 11);
  }
  assert.equal(world.presets[0].Armys[0].Num, 3);
});

test('不满换兵：同军种只有一兵也不跨军种，确认用尽后才跨军种', () => {
  const build = refillFixture();
  world.pool[11] = 0;
  world.pool[13] = 0;
  assert.deepEqual(build(80).armyListNew, [{ pos: 1, armyId: 12, armyNum: 1 }]);
  world.pool[12] = 0;
  assert.deepEqual(build(80).armyListNew, [{ pos: 1, armyId: 14, armyNum: 23 }]);
});

test('不满换兵：按位置消耗兵池，不把超过 12 个候选当成同军种无兵', () => {
  const build = refillFixture([
    { armyId: 11, num: 1, pos: 1 },
    { armyId: 11, num: 1, pos: 0 },
  ]);
  world.pool[11] = 2;
  for (let id = 20; id < 34; id++) {
    world.armies.push(army(id, { level: 12 }));
    world.pool[id] = 1;
  }
  const expected = [
    { pos: 1, armyId: 13, armyNum: 23 },
    { pos: 2, armyId: 33, armyNum: 1 },
  ];
  assert.deepEqual(build(80).armyListNew, expected);
  assert.deepEqual(build(80).armyListNew, expected);
});

test('不满换兵：容量不可用只补空格；机甲和未配置格不参与', () => {
  const build = refillFixture([
    { armyId: 11, num: 2, pos: 0 },
    { armyId: 15, num: 1, pos: 1 },
    { armyId: 16, num: 0, pos: 2 },
    { armyId: 17, num: 1, pos: 3 },
  ]);
  world.presets[0].Armys[3].isMecha = true;
  world.presets[0].Armys[3].mechaId = 1004;
  world.pool[17] = 1;
  world.readCapacity = () => null;
  assert.deepEqual(
    build(80).armyListNew.map((a) => a.armyId),
    [11, 12, 17],
  );
  world.readCapacity = () => 23;
  const result = build(80);
  assert.equal(result.armyListNew.find((a) => a.pos === 11)?.armyId, 17);
  assert.ok(result.armyListNew.every((a) => a.pos !== 3));
});

test('不满换兵：雷神候选受两类雷神识别约束', () => {
  const build = refillFixture();
  world.armies[1].Data.glorious_science_group = 1;
  world.armies.push(army(15, { level: 20 }));
  world.tables.army = { 15: { quality: 5 } };
  world.pool[12] = 23;
  world.pool[15] = 23;
  assert.equal(build(80).armyListNew[0].armyId, 13);
  assert.equal(build(80, true).armyListNew[0].armyId, 15);
});

// ── ① 默认开启补位 / 显式关闭零回归 ─────────────────────────────────
test('adjust() 默认开启统一补位：挂 autoFillInfo；adjust({autoFill:false}) 零补位且不挂', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 11, num: 100, pos: 0 },
        { armyId: 12, num: 100, pos: 1 },
      ],
      [1],
    ),
  ];
  world.armies = [army(11, { level: 5 }), army(12, { level: 4 })];
  world.pool = { 11: 100, 12: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };

  const d = new Battle().plan().preset(1).adjust().build();
  assert.deepEqual(d.armyListNew, [
    { pos: 1, armyId: 11, armyNum: 100 },
    { pos: 2, armyId: 12, armyNum: 100 },
  ]);
  assert.deepEqual(d.heroList, [1]);
  assert.equal(d.presetHasHeroes, true);
  assert.deepEqual(d.presetHeroIds, [1]);
  assert.deepEqual(d.extraArmy, {});
  assert.deepEqual(d.autoFillInfo, { branch: 0, filled: [], skipped: [] });

  const off = new Battle().plan().preset(1).adjust({ autoFill: false }).build();
  assert.deepEqual(off.armyListNew, d.armyListNew);
  assert.deepEqual(off.extraArmy, {});
  assert.ok(!('autoFillInfo' in off), 'autoFill:false 不得挂 autoFillInfo');

  world.pool[12] = 0;
  world.armies.push(army(13, { level: 9 }));
  world.pool[13] = 100;
  const refilled = [
    { pos: 1, armyId: 11, armyNum: 100 },
    { pos: 2, armyId: 13, armyNum: 100 },
  ];
  assert.deepEqual(new Battle().plan().preset(1).adjust().build().armyListNew, refilled);
  assert.deepEqual(new Battle().plan().preset(1).adjust({ autoFill: false }).build().armyListNew, [
    { pos: 1, armyId: 11, armyNum: 100 },
  ]);
  for (const plan of [
    new Battle().plan().preset(1).adjust({ autoFill: false }).autoFill(),
    new Battle().plan().preset(1).autoFill().adjust({ autoFill: false }),
  ]) {
    assert.deepEqual(
      plan.build().armyListNew,
      refilled,
      '显式 autoFill() 覆盖关闭，与链式顺序无关',
    );
  }
});

// ── ② 空缺格 → 本队军种最高级、发满 ──────────────────────────────────
test('空缺格：用本队军种（陆军）等级最高的闲置部队补满', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 11, num: 100, pos: 0 },
        { armyId: 12, num: 100, pos: 1 },
      ],
      [1],
    ),
  ];
  world.armies = [army(11, { level: 5 }), army(12, { level: 4 }), army(13, { level: 9 })];
  world.pool = { 11: 100, 12: 0, 13: 100 }; // 12 全在外 → 格 pos1 被重算剔除
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };

  const d = new Battle().plan().preset(1).adjust().autoFill().build();
  assert.deepEqual(d.armyListNew, [
    { pos: 1, armyId: 11, armyNum: 100 },
    { pos: 2, armyId: 13, armyNum: 100 }, // 补位格发满（格容量 100）
  ]);
  assert.deepEqual(d.autoFillInfo, {
    branch: 101,
    filled: [{ pos: 2, armyId: 13, cross: false }],
    skipped: [],
  });
});

// ── ③ 雷神兵默认排除 / allowThor 参与 ────────────────────────────────
test('雷神兵：默认不参与补位，allowThor 时按等级优先选中', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 11, num: 100, pos: 0 },
        { armyId: 12, num: 100, pos: 1 },
      ],
      [1],
    ),
  ];
  world.armies = [
    army(11, { level: 5 }),
    army(12, { level: 4 }),
    army(13, { level: 9 }),
    army(91, { level: 12, thor: true }), // 雷神·陆军 12 级（等级最高）
  ];
  world.pool = { 11: 100, 12: 0, 13: 100, 91: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };

  const off = new Battle().plan().preset(1).adjust().autoFill().build();
  assert.equal(off.autoFillInfo.filled[0].armyId, 13, '默认排除雷神，取普通兵最高级');

  const on = new Battle().plan().preset(1).adjust().autoFill({ allowThor: true }).build();
  assert.equal(on.autoFillInfo.filled[0].armyId, 91, 'allowThor 后雷神按等级优先');
});

// ④ 无英雄（军种判不出）→ 不设军种优先，按全局参考照常补（规格表缺失时回落旧口径：不补雷神、不封顶）
test('无英雄：军种判不出时仍按全局参考补位（不猜军种优先）', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 11, num: 100, pos: 0 },
        { armyId: 12, num: 100, pos: 1 },
      ],
      [],
    ),
  ];
  world.armies = [army(11, { level: 5 }), army(12, { level: 4 }), army(13, { level: 9 })];
  world.pool = { 11: 100, 12: 0, 13: 100 };
  world.heroMarchable = [];
  world.tables = {}; // hero 表缺失 → army_type/hero_type 都读不到 → 军种 0

  const d = new Battle().plan().preset(1).adjust().autoFill().build();
  assert.deepEqual(d.armyListNew, [
    { pos: 1, armyId: 11, armyNum: 100 },
    { pos: 2, armyId: 13, armyNum: 100 },
  ]);
  assert.deepEqual(d.autoFillInfo, {
    branch: 0,
    filled: [{ pos: 2, armyId: 13, cross: true }],
    skipped: [],
  });
});

// ── ④b 雷神默认按预设顶部推导；补位候选不按预设等级封顶 ───────────────
test('不上雷神且预设顶部为普通兵：雷神不参与，补本队军种最高等级普通兵（不按预设等级封顶）', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 21, num: 100, pos: 0 }, // 陆 20 级（预设顶部）
        { armyId: 22, num: 100, pos: 1 }, // 陆 18 级，全在外 → 空缺
      ],
      [1],
    ),
  ];
  world.armies = [
    army(21, { level: 20 }),
    army(22, { level: 18 }),
    army(23, { level: 19 }),
    army(24, { level: 30 }), // 本队军种最高等级普通兵 → 应补入
    army(25, { level: 19, thor: true }), // 顶部是普通兵 → 雷神仍不参与
  ];
  world.pool = { 21: 100, 22: 0, 23: 100, 24: 100, 25: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };
  armyTable({ 21: specRow(101, 20), 22: specRow(101, 18) });

  const d = new Battle().plan().preset(1).adjust().autoFill().build();
  assert.deepEqual(d.autoFillInfo.filled, [{ pos: 2, armyId: 24, cross: false }]);
  assert.deepEqual(d.armyListNew, [
    { pos: 1, armyId: 21, armyNum: 100 },
    { pos: 2, armyId: 24, armyNum: 100 },
  ]);
});

test('预设推导：本队军种顶部是雷神 → 默认允许雷神参与，取本队军种最高等级可派兵', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 31, num: 100, pos: 0 }, // 雷神·陆 25 级（预设顶部）
        { armyId: 32, num: 100, pos: 1 }, // 陆 20 级，全在外 → 空缺
      ],
      [1],
    ),
  ];
  world.armies = [
    army(31, { level: 25, thor: true }),
    army(32, { level: 20 }),
    army(33, { level: 22, thor: true }),
    army(34, { level: 18 }),
  ];
  world.pool = { 31: 100, 32: 0, 33: 100, 34: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };
  armyTable({ 31: specRow(101, 25, true), 32: specRow(101, 20) });

  const d = new Battle().plan().preset(1).adjust().autoFill().build();
  assert.deepEqual(d.autoFillInfo.filled, [{ pos: 2, armyId: 33, cross: false }]);
});

test('跨军种兜底：不设预设等级上限，取跨军种最高等级可派兵', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 21, num: 100, pos: 0 }, // 陆 20 级（本队军种顶部）
        { armyId: 22, num: 100, pos: 1 }, // 陆 18 级，全在外 → 空缺
      ],
      [1],
    ),
  ];
  world.armies = [
    army(21, { level: 20 }),
    army(22, { level: 18 }),
    army(41, { type: 201, level: 25 }), // 海军最高等级 → 跨军种兜底优先选它
    army(42, { type: 201, level: 17 }),
  ];
  world.pool = { 21: 100, 22: 0, 41: 100, 42: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };
  armyTable({ 21: specRow(101, 20), 22: specRow(101, 18) });

  const d = new Battle().plan().preset(1).adjust().autoFill().build();
  assert.deepEqual(d.autoFillInfo.filled, [{ pos: 2, armyId: 41, cross: true }]);
});

test('无英雄：不设军种优先与等级上限，取全局最高等级可派兵', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 21, num: 100, pos: 0 }, // 陆 20 级
        { armyId: 61, num: 100, pos: 1 }, // 空 10 级，全在外 → 空缺
      ],
      [],
    ),
  ];
  world.armies = [
    army(21, { level: 20 }),
    army(51, { type: 301, level: 25 }), // 全局最高等级 → 应补入
    army(52, { type: 301, level: 18 }),
    army(53, { level: 15 }),
  ];
  world.pool = { 21: 100, 61: 0, 51: 100, 52: 100, 53: 100 };
  world.heroMarchable = [];
  world.tables = {};
  armyTable({ 21: specRow(101, 20), 61: specRow(301, 10) });

  const d = new Battle().plan().preset(1).adjust().autoFill().build();
  assert.deepEqual(d.autoFillInfo, {
    branch: 0,
    filled: [{ pos: 2, armyId: 51, cross: true }],
    skipped: [],
  });
});

// ── ⑤ minimal / 满编快照不受影响 ─────────────────────────────────────
test('minimal() 与 preset(n).build()（满编快照）不受 autoFill 影响', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 11, num: 80, pos: 0 },
        { armyId: 12, num: 0, pos: 1 },
      ],
      [],
    ),
  ];
  world.armies = [army(11, { level: 5 }), army(12, { level: 4 })];
  world.pool = { 11: 0, 12: 0 }; // 全在外

  const min = new Battle().plan().minimal().build();
  assert.deepEqual(min.armyListNew, [{ pos: 1, armyId: 12, armyNum: 1 }]); // 最低级 1 支
  assert.ok(!('autoFillInfo' in min));

  const raw = new Battle().plan().preset(1).autoFill({ allowThor: true }).build();
  assert.deepEqual(raw.armyListNew, [
    { pos: 1, armyId: 11, armyNum: 80 },
    { pos: 2, armyId: 12, armyNum: 0 },
  ]); // 满编原样：不 filter 不重算
  assert.ok(!('autoFillInfo' in raw), '无 adjust 时 autoFill 静默无效');
});

// ── ⑥ heroStatus：可派差集（唯一英雄闸口径） ────────────────────────
test('heroStatus()：可派差集五形态（全可派/部分缺/全缺/无英雄与控制器不可用/非 preset）', () => {
  resetWorld();
  world.presets = [preset([{ armyId: 11, num: 100, pos: 0 }], [1, 2])];
  world.armies = [army(11, { level: 5 })];
  world.pool = { 11: 100 };

  world.heroMarchable = [{ _id: 1 }, { _id: 2 }];
  assert.deepEqual(new Battle().plan().preset(1).heroStatus(), {
    expected: 2,
    ready: 2,
    missing: [],
  });

  world.heroMarchable = [{ _id: 1 }];
  assert.deepEqual(new Battle().plan().preset(1).heroStatus(), {
    expected: 2,
    ready: 1,
    missing: [2],
  });

  world.heroMarchable = [];
  assert.deepEqual(new Battle().plan().preset(1).heroStatus(), {
    expected: 2,
    ready: 0,
    missing: [1, 2],
  });

  world.presets = [preset([{ armyId: 11, num: 100, pos: 0 }], [])];
  assert.equal(new Battle().plan().preset(1).heroStatus(), null, '预设没配英雄不拦');

  world.presets = [preset([{ armyId: 11, num: 100, pos: 0 }], [1])];
  world.heroCtl = null;
  assert.equal(new Battle().plan().preset(1).heroStatus(), null, 'HeroController 不可用不拦');

  assert.equal(new Battle().plan().minimal().heroStatus(), null, '非 preset 源无英雄闸');
});

// ── ⑦ 军种投票：票数优先、平票比战力、再平按军种号 ──────────────────
test('军种投票：2:1 取多数、1:1:1 取战力最高英雄军种、2:2 取并列军中最高战力英雄所属', () => {
  // 2:1 → 陆军
  assert.equal(
    branchOf(
      [1, 2, 3],
      { 1: { army_type: 101 }, 2: { army_type: 101 }, 3: { army_type: 201 } },
      {},
    ),
    101,
  );
  // 1:1:1 → 全体战力最高英雄（空 30）的军种
  assert.equal(
    branchOf(
      [1, 2, 3],
      { 1: { army_type: 101 }, 2: { army_type: 201 }, 3: { army_type: 301 } },
      { 1: 10, 2: 20, 3: 30 },
    ),
    301,
  );
  // 2:2 → 并列军种内最高战力英雄：海 20 > 陆 15
  assert.equal(
    branchOf(
      [1, 2, 3, 4],
      {
        1: { army_type: 101 },
        2: { army_type: 101 },
        3: { army_type: 201 },
        4: { army_type: 201 },
      },
      { 1: 10, 2: 15, 3: 20, 4: 9 },
    ),
    201,
  );
  // 战力再相等 → 军种号小者（101）兜底，保证确定性
  assert.equal(
    branchOf([1, 2], { 1: { army_type: 201 }, 2: { army_type: 101 } }, { 1: 20, 2: 20 }),
    101,
  );
});

// ── ⑧ 跨军种兜底 ─────────────────────────────────────────────────────
test('跨军种兜底：本队军种无兵时用其它军种最高级，autoFillInfo.filled[].cross=true', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 11, num: 100, pos: 0 },
        { armyId: 12, num: 100, pos: 1 },
      ],
      [1],
    ),
  ];
  world.armies = [
    army(11, { level: 5 }), // 陆（本队军种），格 0 正在用
    army(12, { level: 4 }), // 陆，全在外 → 格 1 空缺
    army(21, { type: 201, level: 7 }), // 海
    army(31, { type: 301, level: 8 }), // 空（跨军种里等级最高）
  ];
  world.pool = { 11: 100, 12: 0, 21: 100, 31: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };

  const d = new Battle().plan().preset(1).adjust().autoFill().build();
  assert.deepEqual(d.autoFillInfo.filled, [{ pos: 2, armyId: 31, cross: true }]);
  assert.deepEqual(d.armyListNew[1], { pos: 2, armyId: 31, armyNum: 100 });
});

// ── ⑨ 预设 num<=0 的格不算预设格 ────────────────────────────────────
test('预设里 num<=0 的格不被补（loadPreset 不过滤 Num，空缺识别限定 num>0）', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 11, num: 100, pos: 0 },
        { armyId: 12, num: 0, pos: 1 },
      ],
      [1],
    ),
  ];
  world.armies = [army(11, { level: 5 }), army(12, { level: 4 }), army(13, { level: 9 })];
  world.pool = { 11: 100, 12: 100, 13: 100 }; // 有兵也不补 num=0 的格
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };

  const d = new Battle().plan().preset(1).adjust().autoFill().build();
  assert.deepEqual(d.armyListNew, [{ pos: 1, armyId: 11, armyNum: 100 }]);
  assert.deepEqual(d.autoFillInfo, { branch: 0, filled: [], skipped: [] });
});

// ── ⑩ 多格空缺：pos 升序定案 + 确定性 ───────────────────────────────
test('多格空缺：按 pos 升序逐格定案（后格只能吃剩余），重复 build 结果一致', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 11, num: 100, pos: 0 },
        { armyId: 12, num: 100, pos: 1 },
        { armyId: 13, num: 100, pos: 2 },
      ],
      [1],
    ),
  ];
  world.armies = [
    army(11, { level: 5 }),
    army(12, { level: 4 }),
    army(13, { level: 3 }), // 三格预设兵全在外
    army(21, { type: 201, level: 9 }),
    army(22, { type: 201, level: 8 }),
    army(23, { type: 201, level: 7 }),
  ];
  world.pool = { 11: 0, 12: 0, 13: 0, 21: 100, 22: 100, 23: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 201, power: 10 } } }; // 本队军种=海

  const build = () => new Battle().plan().preset(1).adjust().autoFill().build();
  const d = build();
  assert.deepEqual(d.armyListNew, [
    { pos: 1, armyId: 21, armyNum: 100 },
    { pos: 2, armyId: 22, armyNum: 100 },
    { pos: 3, armyId: 23, armyNum: 100 },
  ]);
  assert.deepEqual(d.autoFillInfo, {
    branch: 201,
    filled: [
      { pos: 1, armyId: 21, cross: false },
      { pos: 2, armyId: 22, cross: false },
      { pos: 3, armyId: 23, cross: false },
    ],
    skipped: [],
  });
  assert.deepEqual(build().armyListNew, d.armyListNew, '同一 fake 重复 build 结果确定');
});

// ── ⑪ 补位格 pos30：统一补位（仅预设已配置 + 有补位容量 + 被剔空时） ─────
test('grid 满 + 接口形态补位格空缺 → 补 pos30（extraArmy live 发满，filled.pos=30）', () => {
  resetWorld();
  world.presets = [preset([{ armyId: 11, num: 100, pos: 0 }], [1], { armyId: 12, armyNum: 100 })];
  world.presetFormationV2 = { 0: 9001 };
  world.extraCap = 30;
  world.armies = [
    army(11, { level: 4, power: 10 }),
    army(12, { level: 4, power: 20 }),
    army(13, { level: 4, power: 30 }),
  ];
  world.pool = { 11: 100, 12: 0, 13: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };
  armyTable({
    11: specRow(101, 4),
    12: specRow(101, 4),
    13: specRow(101, 4),
  });

  const d = new Battle().plan().preset(1).adjust().build();
  assert.deepEqual(d.armyListNew, [{ pos: 1, armyId: 11, armyNum: 100 }]);
  assert.deepEqual(d.extraArmy, { armyId: 13, armyNum: 30 });
  assert.deepEqual(d.autoFillInfo, {
    branch: 101,
    filled: [{ pos: 30, armyId: 13, cross: false }],
    skipped: [],
  });
  assert.equal(d.formationV2, 9001);

  const off = new Battle().plan().preset(1).adjust({ autoFill: false }).build();
  assert.deepEqual(off.extraArmy, {});
  assert.ok(!('autoFillInfo' in off));
  world.pool[12] = 15;
  const original = new Battle().plan().preset(1).adjust().build();
  assert.deepEqual(original.extraArmy, { armyId: 12, armyNum: 15 });
  assert.deepEqual(original.autoFillInfo, { branch: 0, filled: [], skipped: [] });
});

test('九宫格与补位格同时空缺：先九宫格（pos 升序）后补位格，live 采纳补位容量上限', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 11, num: 100, pos: 0 },
        { armyId: 12, num: 100, pos: 1 },
      ],
      [1],
      [{ ArmyId: 14, Pos: 30, Num: 100 }],
    ),
  ];
  world.presetFormationV2 = { 0: 9001 };
  world.extraCap = 20; // 小于预设/配置数量 100 → 采纳 live 20
  world.armies = [
    army(11, { level: 5, power: 5 }),
    army(12, { level: 4, power: 4 }),
    army(14, { level: 3, power: 3 }),
    army(21, { type: 101, level: 5, power: 30 }),
    army(22, { type: 101, level: 4, power: 20 }),
    army(23, { type: 101, level: 3, power: 10 }),
  ];
  world.pool = { 11: 0, 12: 0, 14: 0, 21: 100, 22: 100, 23: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };
  armyTable({
    11: specRow(101, 5),
    12: specRow(101, 4),
    14: specRow(101, 3),
  });

  const d = new Battle().plan().preset(1).adjust().build();
  assert.deepEqual(d.armyListNew, [
    { pos: 1, armyId: 21, armyNum: 100 },
    { pos: 2, armyId: 22, armyNum: 100 },
  ]);
  assert.deepEqual(d.extraArmy, { armyId: 23, armyNum: 20 });
  assert.deepEqual(d.autoFillInfo, {
    branch: 101,
    filled: [
      { pos: 1, armyId: 21, cross: false },
      { pos: 2, armyId: 22, cross: false },
      { pos: 30, armyId: 23, cross: false },
    ],
    skipped: [],
  });
  assert.equal(marchTroopCount(d), 220);
});

test('补位参考含 extraRaw：更高等级的普通补位兵盖过九宫格雷神顶部，仍排除雷神候选', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 11, num: 100, pos: 0 },
        { armyId: 12, num: 100, pos: 1 },
      ],
      [1],
      [{ ArmyId: 14, Pos: 30, Num: 100 }],
    ),
  ];
  world.armies = [
    army(11, { level: 5, power: 10 }),
    army(12, { level: 4, power: 5 }),
    army(13, { level: 15, power: 20 }),
    army(91, { level: 18, power: 99, thor: true }),
  ];
  world.pool = { 11: 100, 12: 0, 13: 100, 91: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };
  armyTable({
    11: specRow(101, 5, true),
    12: specRow(101, 4),
    14: specRow(101, 20),
  });

  const d = new Battle().plan().preset(1).adjust().build();
  // 若只看九宫格，顶部为雷神 → 91 优先；计入普通补位兵后只允许普通候选 13。
  assert.deepEqual(d.autoFillInfo, {
    branch: 101,
    filled: [{ pos: 2, armyId: 13, cross: false }],
    skipped: [],
  });
});

test('补位参考含 extraRaw：补位兵本身是雷神 → 雷神准入（对象形 extraArmy 字段名兼容）', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 11, num: 100, pos: 0 },
        { armyId: 12, num: 100, pos: 1 },
      ],
      [1],
      { armyId: 14, armyNum: 100 }, // 接口风格对象形态
    ),
  ];
  world.armies = [
    army(11, { level: 5, power: 10 }),
    army(12, { level: 4, power: 5 }),
    army(13, { level: 15, power: 20 }),
    army(91, { level: 18, power: 99, thor: true }),
  ];
  world.pool = { 11: 100, 12: 0, 13: 100, 91: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };
  armyTable({
    11: specRow(101, 5),
    12: specRow(101, 4),
    14: specRow(101, 25, true),
  });

  const d = new Battle().plan().preset(1).adjust().build();
  assert.deepEqual(d.autoFillInfo, {
    branch: 101,
    filled: [{ pos: 2, armyId: 91, cross: false }],
    skipped: [],
  });
});

test('补位格军种优先：先补原补位兵军种，等级/战力更高的其它军种排后', () => {
  resetWorld();
  world.presets = [
    preset([{ armyId: 11, num: 100, pos: 0 }], [1], [{ ArmyId: 14, Pos: 30, Num: 100 }]),
  ];
  world.presetFormationV2 = { 0: 9001 };
  world.extraCap = 40;
  world.armies = [
    army(11, { type: 101, level: 5, power: 10 }),
    army(14, { type: 201, level: 20, power: 5 }),
    army(71, { type: 201, level: 15, power: 50 }),
    army(72, { type: 301, level: 19, power: 120 }),
    army(73, { type: 101, level: 9, power: 99 }),
  ];
  world.pool = { 11: 100, 14: 0, 71: 100, 72: 100, 73: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };
  armyTable({
    11: specRow(101, 5),
    14: specRow(201, 20),
  });

  const d = new Battle().plan().preset(1).adjust().build();
  assert.deepEqual(d.extraArmy, { armyId: 71, armyNum: 40 });
  assert.deepEqual(d.autoFillInfo.filled, [{ pos: 30, armyId: 71, cross: false }]);
});

test('预设未配置的格/补位格不补：有容量也不凭空补', () => {
  resetWorld();
  world.presets = [preset([{ armyId: 11, num: 100, pos: 0 }], [1], null)];
  world.presetFormationV2 = { 0: 9001 };
  world.extraCap = 30;
  world.armies = [army(11, { level: 5 }), army(13, { level: 4 })];
  world.pool = { 11: 100, 13: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };
  armyTable({ 11: specRow(101, 5) });

  const d = new Battle().plan().preset(1).adjust().build();
  assert.deepEqual(d.armyListNew, [{ pos: 1, armyId: 11, armyNum: 100 }], '未配置的 8 个格不补');
  assert.deepEqual(d.extraArmy, {}, '未配置补位兵不补');
  assert.deepEqual(d.autoFillInfo, { branch: 0, filled: [], skipped: [] });
});

test('extraCap=0 与军阵在途：不尝试补位格、不写 skipped=30', () => {
  // extraCap=0（非狂鲨）
  resetWorld();
  world.presets = [
    preset([{ armyId: 11, num: 100, pos: 0 }], [1], [{ ArmyId: 14, Pos: 30, Num: 100 }]),
  ];
  world.presetFormationV2 = { 0: 9001 };
  world.extraCap = 0;
  world.armies = [army(11, { level: 5 }), army(14, { level: 4 }), army(13, { level: 4 })];
  world.pool = { 11: 100, 14: 0, 13: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };
  armyTable({
    11: specRow(101, 5),
    14: specRow(101, 4),
  });

  let d = new Battle().plan().preset(1).adjust().build();
  assert.deepEqual(d.extraArmy, {});
  assert.deepEqual(d.autoFillInfo, { branch: 0, filled: [], skipped: [] });

  // 军阵在途 → 重算器把 formationV2 打回 0 → 补位名额视为 0
  resetWorld();
  world.presets = [
    preset([{ armyId: 11, num: 100, pos: 0 }], [1], [{ ArmyId: 14, Pos: 30, Num: 100 }]),
  ];
  world.presetFormationV2 = { 0: 9001 };
  world.extraCap = 30;
  world.formationMarching = { 9001: true };
  world.armies = [army(11, { level: 5 }), army(14, { level: 4 }), army(13, { level: 4 })];
  world.pool = { 11: 100, 14: 0, 13: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };
  armyTable({
    11: specRow(101, 5),
    14: specRow(101, 4),
  });

  d = new Battle().plan().preset(1).adjust().build();
  assert.equal(d.formationV2, 0);
  assert.deepEqual(d.extraArmy, {});
  assert.deepEqual(d.autoFillInfo, { branch: 0, filled: [], skipped: [] });
});

test('候选全部失败：skipped=[30]，九宫格补位保留；未尝试候选不刷 skipped', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 11, num: 100, pos: 0 },
        { armyId: 12, num: 100, pos: 1 },
      ],
      [1],
      [{ ArmyId: 14, Pos: 30, Num: 100 }],
    ),
  ];
  world.presetFormationV2 = { 0: 9001 };
  world.extraCap = 20;
  world.armies = [
    army(11, { level: 4, power: 30 }),
    army(12, { level: 4, power: 20 }),
    army(14, { level: 4, power: 10 }),
    army(13, { level: 4, power: 40 }),
  ];
  world.pool = { 11: 100, 12: 0, 14: 0, 13: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };
  armyTable({
    11: specRow(101, 4),
    12: specRow(101, 4),
    14: specRow(101, 4),
  });

  const d = new Battle().plan().preset(1).adjust().build();
  assert.deepEqual(d.armyListNew, [
    { pos: 1, armyId: 11, armyNum: 100 },
    { pos: 2, armyId: 13, armyNum: 100 },
  ]);
  assert.deepEqual(d.extraArmy, {});
  assert.deepEqual(d.autoFillInfo, {
    branch: 101,
    filled: [{ pos: 2, armyId: 13, cross: false }],
    skipped: [30],
  });
});

test('补位格试配中途 recalc 失败：回滚到补位前快照（fail closed）', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 11, num: 100, pos: 0 },
        { armyId: 12, num: 100, pos: 1 },
      ],
      [1],
      [{ ArmyId: 14, Pos: 30, Num: 100 }],
    ),
  ];
  world.presetFormationV2 = { 0: 9001 };
  world.extraCap = 20;
  world.armies = [
    army(11, { level: 4, power: 30 }),
    army(12, { level: 4, power: 20 }),
    army(14, { level: 4, power: 10 }),
    army(13, { level: 4, power: 40 }),
  ];
  world.pool = { 11: 100, 12: 0, 14: 0, 13: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };
  armyTable({
    11: specRow(101, 4),
    12: specRow(101, 4),
    14: specRow(101, 4),
  });
  world.recalcFailAt = 3; // 1=首次校准；2=九宫格补位试配；3=补位格试配 → 失败

  const d = new Battle().plan().preset(1).adjust().build();
  assert.deepEqual(d.armyListNew, [{ pos: 1, armyId: 11, armyNum: 100 }], '九宫格补位也被回滚');
  assert.deepEqual(d.extraArmy, {});
  assert.deepEqual(d.autoFillInfo, { branch: 0, filled: [], skipped: [] });
  assert.equal(d.formationV2, 9001);
});

test('九宫格无候选但补位格有候选仍能补；只有补位兵时 marchTroopCount 不为 0', () => {
  resetWorld();
  world.presets = [
    preset([{ armyId: 51, num: 100, pos: 0 }], [1], [{ ArmyId: 60, Pos: 30, Num: 100 }]),
  ];
  world.presetFormationV2 = { 0: 9001 };
  world.extraCap = 50;
  world.armies = [
    army(51, { type: 101, level: 10, power: 10 }),
    army(60, { type: 201, level: 30, power: 10, thor: true }),
    army(61, { type: 201, level: 35, power: 50, thor: true }),
  ];
  world.pool = { 51: 0, 60: 0, 61: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };
  armyTable({
    51: specRow(101, 10),
    60: specRow(201, 30, true),
  });

  const d = new Battle().plan().preset(1).adjust().build();
  assert.deepEqual(d.armyListNew, []);
  assert.deepEqual(d.extraArmy, { armyId: 61, armyNum: 50 });
  assert.deepEqual(d.autoFillInfo, {
    branch: 101,
    filled: [{ pos: 30, armyId: 61, cross: false }],
    skipped: [],
  });
  assert.equal(marchTroopCount(d), 50);
});

test('B1 build 本地兜底清军阵时同步清 out.extraArmy', () => {
  resetWorld();
  world.recalcKeepFormation = true; // 模拟重算器未校验在途军阵，走 build 本地 guard
  world.presets = [
    preset([{ armyId: 11, num: 100, pos: 0 }], [1], [{ ArmyId: 14, Pos: 30, Num: 40 }]),
  ];
  world.presetFormationV2 = { 0: 9001 };
  world.extraCap = 30;
  world.formationMarching = { 9001: true };
  world.armies = [army(11, { level: 5 }), army(14, { level: 4 })];
  world.pool = { 11: 100, 14: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };
  armyTable({
    11: specRow(101, 5),
    14: specRow(101, 4),
  });

  const d = new Battle().plan().preset(1).adjust().build();
  assert.equal(d.formationV2, 0);
  assert.deepEqual(d.extraArmy, {});
});

test('B2 filterFallback：军阵在途清 extraArmy；按 remaining 扣减截断', () => {
  const fallbackBuild = (setup) => {
    resetWorld();
    setup();
    world.recalcUnavailable = true;
    reprobe('MarchStorageController.instance');
    return new Battle().plan().preset(1).adjust().build();
  };

  // 军阵在途 → formationV2=0 + extraArmy {}
  let d = fallbackBuild(() => {
    world.presets = [
      preset([{ armyId: 11, num: 100, pos: 0 }], [1], [{ ArmyId: 14, Pos: 30, Num: 40 }]),
    ];
    world.presetFormationV2 = { 0: 9001 };
    world.formationMarching = { 9001: true };
    world.pool = { 11: 100, 14: 100 };
    world.heroMarchable = [{ _id: 1 }];
  });
  assert.equal(d.recalcDegraded, true);
  assert.equal(d.formationV2, 0);
  assert.deepEqual(d.extraArmy, {});

  // 同兵种：九宫格扣完 remaining → 补位格不能再发
  d = fallbackBuild(() => {
    world.presets = [
      preset([{ armyId: 11, num: 100, pos: 0 }], [1], [{ ArmyId: 11, Pos: 30, Num: 30 }]),
    ];
    world.presetFormationV2 = { 0: 9001 };
    world.pool = { 11: 60 };
    world.heroMarchable = [{ _id: 1 }];
  });
  assert.deepEqual(d.armyListNew, [{ pos: 1, armyId: 11, armyNum: 60 }]);
  assert.deepEqual(d.extraArmy, {});

  // 异兵种：按 remaining 截断补位兵数量
  d = fallbackBuild(() => {
    world.presets = [
      preset([{ armyId: 11, num: 100, pos: 0 }], [1], [{ ArmyId: 14, Pos: 30, Num: 40 }]),
    ];
    world.presetFormationV2 = { 0: 9001 };
    world.pool = { 11: 100, 14: 15 };
    world.heroMarchable = [{ _id: 1 }];
  });
  assert.deepEqual(d.extraArmy, { armyId: 14, armyNum: 15 });
});

test('B3 marchTroopCount：armyListNew 之和 + extraArmy.armyNum', () => {
  assert.equal(marchTroopCount(null), 0);
  assert.equal(marchTroopCount({ armyListNew: [], extraArmy: {} }), 0);
  assert.equal(
    marchTroopCount({
      armyListNew: [{ armyNum: 30 }, { armyNum: 20 }],
      extraArmy: { armyId: 14, armyNum: 15 },
    }),
    65,
  );
});
