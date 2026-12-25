// KVK 赛季 · 击败混乱之源 M1 单测：配置/只读状态投影/纯逻辑/引擎闸门/descriptor。
// 仅以假 env 驱动引擎（零真实定时器、零真实网络、零游戏符号），不修改游戏本地数据/配额。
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

const { reactor } = await import('../extension/src/core/reactor.js');
await import('../extension/src/feats/kvk/kvk-world-boss/index.js');
const constants = await import('../extension/src/feats/kvk/kvk-world-boss/constants.js');
const logic = await import('../extension/src/feats/kvk/kvk-world-boss/logic.js');
const { WorldBossEngine } = await import('../extension/src/feats/kvk/kvk-world-boss/engine.js');

const DEFAULT_PANEL = {
  kvkBossCanFight: 5,
  boss: [{ extData: { state: 1, endTime: 123, sid: 100, lv: 1, area_id: 1 } }],
};

function silentLog() {
  return { debug() {}, info() {}, warn() {}, error() {} };
}

function makeCycleFactory() {
  const cycles = [];
  const options = [];
  function factory(opt) {
    options.push(opt);
    const c = {
      kickCount: 0,
      disposeCount: 0,
      wakeAt: 0,
      kick() {
        this.kickCount++;
      },
      dispose() {
        this.disposeCount++;
      },
    };
    cycles.push(c);
    return c;
  }
  return { factory, cycles, options };
}

function makeNet(handlers) {
  const table = handlers || {};
  const net = {
    calls: [],
    sending: {},
    isSending(cmd) {
      return !!net.sending[cmd];
    },
    async sendGuarded(cmd, body, opts) {
      net.calls.push({ cmd, body, opts });
      if (Object.prototype.hasOwnProperty.call(table, cmd)) {
        const h = table[cmd];
        return typeof h === 'function' ? h({ cmd, body, opts }) : h;
      }
      if (cmd === 5131) return { ok: true, code: 0, data: DEFAULT_PANEL };
      return { ok: true, code: 0, data: {} };
    },
  };
  return net;
}

function makeKvk(overrides) {
  const rows = {
    kvk_boss: [
      { season_id: 2, lv: 1, monster_broken: 101 },
      { season_id: 2, lv: 2, monster_broken: 201 },
      { season_id: 2, lv: 25, monster_broken: 201 },
    ],
    kvk_boss_area: [{ id: 11, area_id: 1, season_id: 2, coordinate: '100,200' }],
  };
  return Object.assign(
    {
      isKVK: () => true,
      formName: () => '永恒八国',
      seasonId: () => 2,
      openStatus: () => 1,
      originServerId: () => 100,
      dataConfigValue: (id) => (id === 140007 ? '5' : id === 140041 ? '10' : ''),
      kvkWBANOptional: () => 2,
      energyType: (name) => (name === 'Action' ? 1 : null),
      energy: (t) => (t === 1 ? { point: 100, pointMax: 100, nextRecoverSec: 0 } : null),
      tableRows: (key) => rows[key] || [],
    },
    overrides || {},
  );
}

function makeBattleFactory(opt) {
  const o = opt || {};
  const state = { constructs: 0, presets: [], adjustCalls: 0, builds: 0, plan: null };
  class FakeBattle {
    constructor() {
      state.constructs++;
    }
    plan() {
      return this;
    }
    preset(p) {
      state.presets.push(p);
      return this;
    }
    adjust() {
      state.adjustCalls++;
      return this;
    }
    build() {
      state.builds++;
      if (o.buildThrow) throw new Error('build boom');
      state.plan = o.plan || {
        armyListNew: [{ armyPos: 1, armyNum: 100 }],
        heroList: [{ id: 1 }],
        trapList: [],
        formationV2: 0,
        extraArmy: {},
        presetHasHeroes: false,
        presetHeroIds: [],
      };
      return state.plan;
    }
    heroStatus() {
      if (o.heroStatusThrow) throw new Error('heroStatus boom');
      if (typeof o.heroStatus === 'function') return o.heroStatus();
      if ('heroStatus' in o) return o.heroStatus;
      return null;
    }
  }
  if (o.noHeroStatus) delete FakeBattle.prototype.heroStatus;
  return { Battle: FakeBattle, state };
}

function makeMarch(opt) {
  const o = opt || {};
  const march = {
    calls: { attack: [], list: [], recall: 0, speedUp: 0 },
    homeHandlers: [],
    offHomeCalls: 0,
    canMarch() {
      return o.canMarch === undefined ? true : o.canMarch;
    },
    async list(arg) {
      march.calls.list.push(arg);
      if (o.list) return typeof o.list === 'function' ? o.list(arg) : o.list;
      return { ok: true, list: [] };
    },
    onHomeReturn(cb) {
      march.homeHandlers.push(cb);
      return () => {
        march.offHomeCalls++;
      };
    },
    async attack(args) {
      march.calls.attack.push(args);
      if (o.attack) return typeof o.attack === 'function' ? o.attack(args) : o.attack;
      return { ok: true, code: 0, data: {} };
    },
    recall() {
      march.calls.recall++;
      return Promise.resolve({ ok: true, code: 0 });
    },
    speedUp() {
      march.calls.speedUp++;
      return Promise.resolve({ ok: true, code: 0 });
    },
  };
  if (o.noCanMarch) delete march.canMarch;
  if (o.noAttack) delete march.attack;
  return march;
}

function setup(overrides) {
  const o = overrides || {};
  const kvk = o.kvk === undefined ? makeKvk() : o.kvk;
  const net = o.net === undefined ? makeNet() : o.net;
  const march = o.march === undefined ? makeMarch() : o.march;
  const battle = o.battle === undefined ? makeBattleFactory() : o.battle;
  const cycle = o.cycle === undefined ? makeCycleFactory() : o.cycle;
  const env = {
    getNet: o.getNet || (() => net),
    getKvk: o.getKvk || (() => kvk),
    getMarch: o.getMarch || (() => march),
    getBattle: o.getBattle || (() => battle.Battle),
    marchTroopCount:
      o.marchTroopCount ||
      ((p) =>
        (p.armyListNew || []).reduce((s, a) => s + ((a && a.armyNum) || 0), 0) > 0
          ? (p.armyListNew || []).reduce((s, a) => s + ((a && a.armyNum) || 0), 0) +
            ((p.extraArmy && p.extraArmy.armyNum) || 0)
          : (p.extraArmy && p.extraArmy.armyNum) || 0),
    liveReady: o.liveReady === undefined ? () => true : o.liveReady,
    alive: o.alive || (() => true),
    now: o.now || (() => 1000000),
    mapKind: o.mapKind,
    random: o.random || (() => 0),
    emitUI: o.emitUI || (() => {}),
    log: silentLog(),
    createCycle: o.createCycle || cycle.factory,
  };
  const engine = new WorldBossEngine(env);
  if (o.cfg !== null) {
    engine.configure(o.cfg || { enabled: true, armyPreset: 2, oceanPreset: 3, airPreset: 4 });
  }
  return { engine, env, kvk, net, march, battle, cycle };
}

function panelFor(boss) {
  return { kvkBossCanFight: 5, boss: [boss] };
}

function panelResp(boss) {
  return { ok: true, code: 0, data: panelFor(boss) };
}

function targetOf(ext, extra) {
  return Object.assign(
    { extData: Object.assign({ state: 1, endTime: 10, sid: 100 }, ext) },
    extra || {},
  );
}

const statusFields = () => {
  const spec = reactor.list().find((s) => s.id === 'kvkWorldBoss');
  return spec.fields.filter((f) => f.status === true);
};

test('默认配置：buildDefaults 精确 4 键且每次返回新对象；normalizeCfg 丢弃历史键并夹取预设', () => {
  const a = logic.buildDefaults();
  assert.deepEqual(a, {
    enabled: false,
    armyPreset: 0,
    oceanPreset: 0,
    airPreset: 0,
  });
  const b = logic.buildDefaults();
  assert.notEqual(a, b);
  b.enabled = true;
  assert.equal(a.enabled, false);

  assert.deepEqual(
    logic.normalizeCfg({
      enabled: 1,
      armyPreset: 2.9,
      oceanPreset: 99,
      airPreset: -3,
      autoRefill: 'yes',
      presets: { army: 1 },
      count: 5,
      strict: true,
      energy: 10,
      equip: true,
      skin: true,
    }),
    { enabled: true, armyPreset: 2, oceanPreset: 8, airPreset: 0 },
  );
  assert.deepEqual(logic.normalizeCfg(null), logic.buildDefaults());
  assert.equal(logic.clampPreset('x'), 0);
  assert.equal(logic.clampPreset(Infinity), 0);
  assert.equal(logic.clampPreset(NaN), 0);
});

test('只读数值解析/展示：未读回 —，真实 0 照写 0，重置倒计时严格计算', () => {
  assert.equal(logic.parseConfigNumber(0), 0);
  assert.equal(logic.parseConfigNumber(' 5 '), 5);
  assert.equal(logic.parseConfigNumber(''), null);
  assert.equal(logic.parseConfigNumber('   '), null);
  assert.equal(logic.parseConfigNumber(null), null);
  assert.equal(logic.parseConfigNumber(undefined), null);
  assert.equal(logic.parseConfigNumber(-1), null);
  assert.equal(logic.parseConfigNumber(NaN), null);
  assert.equal(logic.parseConfigNumber(Infinity), null);
  assert.equal(logic.parseConfigNumber(true), null);
  assert.equal(logic.parseConfigNumber({}), null);

  assert.equal(logic.formatLimit(null), '—');
  assert.equal(logic.formatLimit(0), '0 次');
  assert.equal(logic.formatLimit(5), '5 次');
  assert.equal(logic.formatCost(null), '—');
  assert.equal(logic.formatCost(0), '0 体力');
  assert.equal(logic.formatCost(10), '10 体力');
  assert.equal(logic.formatRemaining(5, 2), '剩余 3/5 次');
  assert.equal(logic.formatRemaining(5, 5), '剩余 0/5 次');
  assert.equal(logic.formatRemaining(5, 9), '剩余 0/5 次');
  assert.equal(logic.formatRemaining(0, 0), '剩余 0/0 次');
  assert.equal(logic.formatRemaining(5, null), '—');
  assert.equal(logic.formatRemaining(null, 2), '—');
  assert.equal(logic.formatRemaining(-1, 0), '—');

  assert.equal(logic.resetCountdown(1000 + 43200, 1000), 43200);
  assert.equal(logic.formatReset(43200), '12:00:00 后重置');
  assert.equal(logic.resetCountdown(null, 1000), null);
  assert.equal(logic.resetCountdown(1000, 0), null);
  assert.equal(logic.resetCountdown(1000 + 90000, 1000), 0);
  assert.equal(logic.formatReset(null), '—');
  assert.equal(logic.formatReset(86400), '24:00:00 后重置');

  assert.equal(
    logic.kvkSeasonText({ isKVK: () => true, formName: () => '曙光四国', seasonId: () => 1 }),
    '曙光四国 · 第 1 季',
  );
  assert.equal(logic.kvkSeasonText({ isKVK: () => false }), '—');
  assert.equal(
    logic.kvkSeasonText({
      isKVK: () => {
        throw new Error('x');
      },
    }),
    '—',
  );
});

test('descriptor：7 行只读状态顺序/label 精确，未读全 —，运行状态诚实', () => {
  const spec = reactor.list().find((s) => s.id === 'kvkWorldBoss');
  assert.ok(spec);
  assert.equal(spec.label, '击败混乱之源');
  assert.deepEqual(spec.defaults, logic.buildDefaults());
  assert.deepEqual(spec.toModuleCfg({ armyPreset: 99, count: 3 }), {
    enabled: false,
    armyPreset: 8,
    oceanPreset: 0,
    airPreset: 0,
  });

  const fields = statusFields();
  assert.deepEqual(
    fields.map((f) => f.label),
    [
      'KVK 赛季',
      '每日次数上限',
      '今日剩余次数',
      '每次体力消耗',
      '当前状态',
      '每日重置',
      '运行状态',
    ],
  );
  assert.deepEqual(
    fields.map((f) => f.key),
    [
      '_kvkSeason',
      '_dailyLimit',
      '_remaining',
      '_energyCost',
      '_targetState',
      '_dailyReset',
      '_runStatus',
    ],
  );
  for (const f of fields.slice(0, 6)) {
    assert.equal(f.get({}), '—', f.key + ' 未读应显示 —');
    assert.equal(f.get({ enabled: true }), '—', f.key + ' 无游戏数据应显示 —');
  }
  assert.equal(fields[6].get({}), '已停用');
  assert.equal(fields[6].get({ enabled: true }), '运行中');
});

test('descriptor：仅 3 形态预设 select，无说明 note/复选框，无自动补药/撤回/装备/皮肤配置', () => {
  const spec = reactor.list().find((s) => s.id === 'kvkWorldBoss');
  const fields = spec.fields;
  const settings = fields.filter((f) => !f.status);
  assert.equal(settings.length, 3);
  const selects = settings.filter((f) => f.type === 'select');
  assert.deepEqual(
    selects.map((f) => f.key),
    ['armyPreset', 'oceanPreset', 'airPreset'],
  );
  assert.deepEqual(
    selects.map((f) => f.label),
    ['陆军形态', '海军形态', '空军形态'],
  );
  const expectedOpts = [{ value: 0, label: '不攻打' }];
  for (let i = 1; i <= 8; i++) expectedOpts.push({ value: i, label: '战斗' + i });
  for (const s of selects) assert.deepEqual(s.options, expectedOpts);

  assert.equal(
    fields.some((f) => f.type === 'note'),
    false,
  );
  assert.equal(
    fields.some((f) => f.key === 'autoRefill'),
    false,
  );
  assert.equal(
    fields.some((f) => f.type === 'checkbox'),
    false,
  );

  const forbidden = fields.filter((f) =>
    /recall|equip|skin|strict|count|hero|refill/i.test(f.key || ''),
  );
  assert.equal(forbidden.length, 0);
  const labels = fields.map((f) => f.label || '').join('|');
  assert.ok(!/撤回|装备|皮肤|英雄|自动补药/.test(labels));
});

test('5131 载荷解析：实机 kvkBossCanFight 为数字（5=剩余次数），兼容布尔；兼容一层 data/JSON 串/附加 rewards，畸形 fail-closed', () => {
  const real = {
    kvkBossCanFight: 5,
    boss: [
      {
        bossId: 130,
        monsterId: 402130,
        lv: 30,
        id: 1,
        state: 1,
        endTime: 1798000684,
        powers: [],
        sid: 100,
      },
    ],
    rewards: [{ rewardId: 2802501, lv: 1, id: 101, state: 2 }],
  };
  const parsedReal = logic.parsePanelData(real);
  assert.deepEqual(parsedReal, { kvkBossCanFight: 5, boss: real.boss });
  assert.notEqual(parsedReal.boss, real.boss);
  assert.equal(logic.panelCanFight(parsedReal), true);
  assert.equal(logic.panelCanFight(logic.parsePanelData({ kvkBossCanFight: 0, boss: [] })), false);
  const p = { kvkBossCanFight: true, boss: [{ sid: 1 }] };
  const a = logic.parsePanelData(p);
  assert.deepEqual(a, p);
  assert.notEqual(a.boss, p.boss);
  assert.deepEqual(logic.parsePanelData(JSON.stringify(p)), p);
  assert.deepEqual(logic.parsePanelData({ data: p }), p);
  assert.equal(logic.panelCanFight({ kvkBossCanFight: false }), false);
  assert.equal(logic.panelCanFight({ kvkBossCanFight: '5' }), false);
  assert.equal(logic.panelCanFight(null), false);
  assert.equal(logic.parsePanelData(null), null);
  assert.equal(logic.parsePanelData([]), null);
  assert.equal(logic.parsePanelData('{bad'), null);
  assert.equal(logic.parsePanelData({ kvkBossCanFight: -1, boss: [] }), null);
  assert.equal(logic.parsePanelData({ kvkBossCanFight: '5', boss: [] }), null);
  assert.equal(logic.parsePanelData({ kvkBossCanFight: true, boss: {} }), null);
  assert.equal(logic.parsePanelData({ data: { kvkBossCanFight: 'true', boss: [] } }), null);
});

test('2026-12-24 实机 5131 形状：平铺 boss 行（无 extData/坐标）、id→kvk_boss_area.area_id 与 kvk_boss.level', () => {
  const realBoss = {
    bossId: 130,
    monsterId: 402130,
    lv: 30,
    id: 1,
    state: 1,
    endTime: 1798000684,
    powers: [{ p: 12, v: '1.91630588885946816E17', i: '3.0294144647490144E17' }],
    sid: 100,
  };
  const panel = { kvkBossCanFight: 5, boss: [realBoss] };
  assert.equal(logic.bossState(realBoss), 'alive');
  assert.equal(logic.bossSid(realBoss), 100);
  assert.equal(logic.bossLevel(realBoss), 30);
  const picked = logic.pickOwnTarget(panel.boss, 100);
  assert.equal(picked.ok, true);
  assert.equal(picked.target, realBoss);
  const areas = [{ id: 1, area_id: 1, season_id: 2, coordinate: '320,60', boss_width: 2 }];
  assert.deepEqual(logic.resolveBossCoord(picked.target, areas, 2), { x: 320, y: 60 });
  assert.equal(
    logic.monsterBrokenOf([{ season_id: 2, level: 30, monster_broken: 201 }], 2, 30),
    201,
  );
});

test('目标归属/状态解析：extData 优先，击破/不可读/非本服均不可攻击', () => {
  assert.equal(logic.bossState({ extData: JSON.stringify({ state: 1, endTime: 0 }) }), 'alive');
  assert.equal(logic.bossState({ extData: { state: 1, endTime: -1 } }), 'broken');
  assert.equal(logic.bossState({ extData: { state: 0, endTime: 5 } }), 'broken');
  assert.equal(logic.bossState({ extData: '{bad' }), 'unknown');
  assert.equal(logic.bossState({ extData: { endTime: 5 } }), 'unknown');
  assert.equal(logic.bossState({ extData: { state: 1, endTime: 'x' } }), 'unknown');
  assert.equal(logic.bossState({ state: 1 }), 'alive');
  assert.equal(logic.bossSid({ sid: 5, extData: { sid: 9 } }), 9);
  assert.equal(logic.bossSid({ sid: 5 }), 5);
  assert.equal(logic.bossSid({ sid: 0 }), null);
  assert.equal(logic.bossLevel({ lv: 4, extData: { lv: 7 } }), 7);
  assert.equal(logic.bossLevel({ level: 6 }), 6);
  assert.equal(logic.bossLevel({ lv: 2.5 }), null);
  assert.equal(logic.bossLevel({ lv: 0 }), null);

  const aliveOwn = targetOf({ lv: 1 });
  const aliveOther = targetOf({ sid: 200, lv: 1 });
  let pick = logic.pickOwnTarget([aliveOther, aliveOwn], 100);
  assert.equal(pick.ok, true);
  assert.equal(pick.target, aliveOwn);
  assert.equal(logic.pickOwnTarget([aliveOwn], 0).reason, 'origin-unreadable');
  assert.equal(logic.pickOwnTarget([aliveOther], 100).reason, 'no-own-target');
  assert.equal(
    logic.pickOwnTarget([aliveOwn, targetOf({ lv: 2 })], 100).reason,
    'multiple-own-targets',
  );
  pick = logic.pickOwnTarget([targetOf({ state: 0, endTime: -1 })], 100);
  assert.equal(pick.ok, false);
  assert.equal(pick.reason, 'target-broken');
  assert.equal(pick.state, 'broken');
  assert.equal(logic.bossState({ extData: { state: 9, endTime: 1 } }), 'broken');
  assert.equal(
    logic.pickOwnTarget([{ extData: { sid: 100, endTime: 10 } }], 100).reason,
    'target-state-unknown',
  );
});

test('当前状态/运行状态展示：按 openStatus + 面板 + 本服归属诚实说明', () => {
  const okPanel = { kvkBossCanFight: 5, boss: [targetOf({})] };
  assert.equal(logic.describeCurrentStatus(-1, okPanel, 100), '—');
  assert.equal(logic.describeCurrentStatus(7, okPanel, 100), '赛季已结束 · 不可攻击');
  assert.equal(logic.describeCurrentStatus(6, okPanel, 100), '本服只读 · 不可攻击');
  assert.equal(logic.describeCurrentStatus(1, null, 100), '—');
  assert.equal(
    logic.describeCurrentStatus(1, { kvkBossCanFight: 0, boss: [] }, 100),
    '当前不可攻击',
  );
  assert.equal(logic.describeCurrentStatus(1, okPanel, 100), '可攻击 · 目标存活');
  assert.equal(
    logic.describeCurrentStatus(1, { kvkBossCanFight: 5, boss: [targetOf({ state: 0 })] }, 100),
    '目标已击破 · 等待复活',
  );
  assert.equal(
    logic.describeCurrentStatus(1, { kvkBossCanFight: 5, boss: [targetOf({ sid: 200 })] }, 100),
    '无本服目标',
  );
  assert.equal(logic.describeCurrentStatus(1, okPanel, 0), '本服号未读 · 不可攻击');
  assert.equal(
    logic.describeCurrentStatus(
      1,
      { kvkBossCanFight: 5, boss: [targetOf({}), targetOf({ lv: 2 })] },
      100,
    ),
    '本服目标异常 · 不可攻击',
  );
  assert.equal(
    logic.describeCurrentStatus(
      1,
      { kvkBossCanFight: 5, boss: [{ extData: { sid: 100, endTime: 10 } }] },
      100,
    ),
    '目标状态不可读',
  );

  assert.equal(logic.formatRunningStatus({ enabled: false }), '已停用');
  assert.equal(
    logic.formatRunningStatus({ enabled: true, liveReady: false }),
    '待实机校准 · 不发包',
  );
  assert.equal(
    logic.formatRunningStatus({ enabled: true, liveReady: true, wakeAt: 118000, now: 100000 }),
    '运行中 · 下一拍 18s',
  );
  assert.equal(
    logic.formatRunningStatus({ enabled: true, liveReady: true, wakeAt: 0, now: 100 }),
    '运行中',
  );
});

test('monster_broken 动态映射：严格 season+lv 唯一，不用 (lv-1)%3；101/201/301 → 三形态预设', () => {
  const rows = [
    { season_id: 2, lv: 1, monster_broken: 101 },
    { season_id: 2, lv: 2, monster_broken: 201 },
    { season_id: 2, lv: 3, monster_broken: 301 },
    { season_id: 2, lv: 25, monster_broken: 201 },
    { season_id: 3, lv: 1, monster_broken: 301 },
  ];
  assert.equal(logic.monsterBrokenOf(rows, 2, 1), 101);
  assert.equal(logic.monsterBrokenOf(rows, 2, 2), 201);
  assert.equal(logic.monsterBrokenOf(rows, 2, 3), 301);
  assert.equal(logic.monsterBrokenOf(rows, 2, 4), null);
  assert.equal(logic.monsterBrokenOf(rows, 2, 25), 201);
  assert.equal(logic.monsterBrokenOf(rows, 3, 1), 301);
  assert.equal(logic.monsterBrokenOf(rows, 1, 1), null);
  assert.equal(logic.monsterBrokenOf(rows, '2', 1), null);
  assert.equal(logic.monsterBrokenOf(rows, null, 1), null);
  assert.equal(
    logic.monsterBrokenOf(
      [
        { season_id: 2, lv: 5, monster_broken: 101 },
        { season_id: 2, lv: 5, monster_broken: 201 },
      ],
      2,
      5,
    ),
    null,
  );
  assert.equal(logic.monsterBrokenOf([{ season_id: 2, lv: 5, monster_broken: 'x' }], 2, 5), null);

  const cfg = { armyPreset: 2, oceanPreset: 3, airPreset: 4 };
  assert.equal(logic.presetForBroken(cfg, 101), 2);
  assert.equal(logic.presetForBroken(cfg, 201), 3);
  assert.equal(logic.presetForBroken(cfg, 301), 4);
  assert.equal(logic.presetForBroken(cfg, 0), null);
  assert.equal(logic.presetForBroken(cfg, 999), null);
});

test('坐标解析：优先目标 x/y，否则严格赛季匹配 kvk_boss_area（含实机 boss.id 回退），多匹配/畸形一律 null', () => {
  const areaRows = [
    { id: 11, area_id: 1, season_id: 2, coordinate: '100,200' },
    { id: 12, area_id: 2, season_id: 3, coordinate: '300,400' },
    { id: 13, area_id: 3, season_id: 2, coordinate: '10,20' },
    { id: 14, area_id: 3, season_id: 2, coordinate: '30,40' },
  ];
  assert.deepEqual(logic.resolveBossCoord({ x: 5, y: 6 }, [], 2), { x: 5, y: 6 });
  assert.equal(logic.resolveBossCoord({ x: 5 }, [], 2), null);
  assert.deepEqual(logic.resolveBossCoord({ extData: { area_id: 1 } }, areaRows, 2), {
    x: 100,
    y: 200,
  });
  assert.deepEqual(logic.resolveBossCoord({ area_id: 1 }, areaRows, 2), { x: 100, y: 200 });
  assert.deepEqual(logic.resolveBossCoord({ area: 11 }, areaRows, 2), { x: 100, y: 200 });
  assert.deepEqual(logic.resolveBossCoord({ id: 1 }, areaRows, 2), { x: 100, y: 200 });
  assert.equal(logic.resolveBossCoord({ id: 2 }, areaRows, 2), null);
  assert.deepEqual(logic.resolveBossCoord({ id: 3, area_id: 1 }, areaRows, 2), { x: 100, y: 200 });
  assert.equal(logic.resolveBossCoord({ area_id: 2 }, areaRows, 2), null);
  assert.deepEqual(logic.resolveBossCoord({ area_id: 2 }, areaRows, 3), { x: 300, y: 400 });
  assert.equal(logic.resolveBossCoord({ area_id: 3 }, areaRows, 2), null);
  assert.equal(
    logic.resolveBossCoord(
      { area_id: 1 },
      [{ id: 1, area_id: 1, season_id: 2, coordinate: 'bad' }],
      2,
    ),
    null,
  );
  assert.equal(logic.resolveBossCoord({}, areaRows, 2), null);
});

test('拒因/预检/唤醒/节拍纯函数：与 source-of-war / auto-hunt 同口径', () => {
  assert.equal(logic.isEnergyShort({ ok: false, code: 1, reason: 'army_123560' }), true);
  assert.equal(logic.isEnergyShort({ ok: false, code: 1, data: { key: '100182' } }), true);
  assert.equal(logic.isEnergyShort({ ok: false, code: 1, reason: 'other' }), false);
  assert.equal(logic.isEnergyShort({ ok: true, code: 0, reason: '100182' }), false);
  assert.equal(logic.isHeroBusy({ ok: false, code: 1, data: 'hero_mutually_exclusive_tip' }), true);
  assert.equal(logic.isHeroBusy({ ok: false, code: 1, reason: 'other' }), false);

  const heroIds = [7, 8];
  assert.equal(logic.isPresetHeroBusy([], heroIds), false);
  assert.equal(
    logic.isPresetHeroBusy([{ state: 4, raw: { heroStateInfo: { heroIds: [7] } } }], heroIds),
    false,
  );
  assert.equal(
    logic.isPresetHeroBusy([{ state: 1, raw: { heroStateInfo: { heroIds: [7] } } }], heroIds),
    true,
  );
  assert.equal(
    logic.isPresetHeroBusy([{ state: 3, raw: { heroInfoList: [{ id: 8 }] } }], heroIds),
    true,
  );
  assert.equal(
    logic.isPresetHeroBusy([{ state: 1, raw: { heroInfoList: [{ id: 9 }] } }], heroIds),
    false,
  );
  assert.equal(logic.isPresetHeroBusy(null, heroIds), false);

  assert.equal(logic.energyWakeMs(10, 30000), 13000);
  assert.equal(logic.energyWakeMs(0, 30000), 30000);
  assert.equal(logic.energyWakeMs(null, 0), 30000);
  assert.equal(logic.energyWakeMs(0.1, 30000), 5000);
  assert.equal(logic.energyWakeMs(999999, 30000), 3600000);

  assert.equal(
    logic.worldBossTickDelay(() => 0),
    30000,
  );
  assert.equal(
    logic.worldBossTickDelay(() => 0.5),
    37500,
  );
  assert.equal(
    logic.worldBossTickDelay(() => 1),
    44999,
  );
  assert.equal(
    logic.worldBossTickDelay(() => -1),
    30000,
  );
  assert.equal(
    logic.worldBossTickDelay(() => NaN),
    30000,
  );
});

test('生产发包含闸：WORLD_BOSS_LIVE_READY=true；注入 false 时引擎启用也零定时器/零 home 订阅/零 5131/902', async () => {
  assert.equal(constants.WORLD_BOSS_LIVE_READY, true);
  const cycle = makeCycleFactory();
  const net = makeNet();
  const march = makeMarch();
  const emit = [];
  const { engine } = setup({
    cycle,
    net,
    march,
    liveReady: () => false,
    emitUI: () => emit.push(1),
    cfg: { enabled: true, armyPreset: 1, oceanPreset: 2, airPreset: 3 },
  });
  engine.start();
  assert.equal(engine.running, true);
  assert.equal(cycle.cycles.length, 0);
  assert.equal(march.homeHandlers.length, 0);
  assert.equal(engine.wakeAt(), 0);
  engine.handleEnergyPush();
  engine.handleHomeReturn();
  const delay = await engine.tickOnce();
  assert.equal(delay, 30000);
  assert.equal(engine.getReason(), 'live-gate-off');
  assert.equal(net.calls.length, 0);
  assert.equal(march.calls.attack.length, 0);
  assert.equal(march.calls.recall, 0);
  assert.equal(march.calls.speedUp, 0);
  assert.equal(cycle.cycles.length, 0);
  engine.stop();
  assert.equal(cycle.cycles.length, 0);
  assert.ok(emit.length > 0);
});

test('start/stop 生命周期（liveReady=true）：单 cycle、home 订阅/退订、唤醒节拍与 stop 清理', () => {
  const cycle = makeCycleFactory();
  const march = makeMarch();
  const { engine } = setup({ cycle, march, cfg: null });
  engine.configure({ enabled: true, armyPreset: 1, oceanPreset: 0, airPreset: 0 });
  engine.start();
  assert.equal(cycle.cycles.length, 1);
  assert.equal(cycle.options[0].fallback, 30000);
  assert.equal(cycle.options[0].label, 'kvk-world-boss');
  assert.equal(cycle.options[0].alive(), true);
  assert.equal(cycle.cycles[0].kickCount, 1);
  assert.equal(march.homeHandlers.length, 1);
  assert.equal(engine.wakeAt(), 0);
  cycle.cycles[0].wakeAt = 12345;
  assert.equal(engine.wakeAt(), 12345);
  engine.configure({ enabled: true, armyPreset: 2, oceanPreset: 0, airPreset: 0 });
  assert.equal(cycle.cycles[0].kickCount, 2);
  engine.handleEnergyPush();
  assert.equal(cycle.cycles[0].kickCount, 3);
  engine.handleHomeReturn();
  assert.equal(cycle.cycles[0].kickCount, 4);
  engine.stop();
  assert.equal(cycle.cycles[0].disposeCount, 1);
  assert.equal(march.offHomeCalls, 1);
  assert.equal(engine.running, false);
  assert.equal(engine.wakeAt(), 0);
  engine.handleEnergyPush();
  engine.handleHomeReturn();
  assert.equal(cycle.cycles[0].kickCount, 4);
});

test('handlePanelResp：兼容 ev.data 与直传对象，畸形载荷 fail-closed 清空面板', () => {
  const emit = [];
  const { engine } = setup({ emitUI: () => emit.push(1), cfg: null });
  const boss = targetOf({ lv: 2 });
  engine.handlePanelResp({ data: { kvkBossCanFight: 5, boss: [boss] } });
  assert.deepEqual(engine.getPanel(), { kvkBossCanFight: 5, boss: [boss] });
  engine.handlePanelResp({ kvkBossCanFight: 0, boss: [] });
  assert.deepEqual(engine.getPanel(), { kvkBossCanFight: 0, boss: [] });
  engine.handlePanelResp({ data: { bad: true } });
  assert.equal(engine.getPanel(), null);
  assert.equal(engine.getReason(), 'panel-unreadable');
  assert.ok(emit.length >= 3);
});

test('10053 kvkWBAN 推送只刷新只读状态：兼容对象/JSON 串，无关或畸形推送忽略且零发包', () => {
  const emit = [];
  const net = makeNet();
  const { engine } = setup({ net, emitUI: () => emit.push(1), cfg: null });
  engine.handleUserDataPush({ data: { kvkWBAN: '1' } });
  assert.equal(emit.length, 1);
  engine.handleUserDataPush({ cmd: 10053, data: '{"kvkWBAN":"1"}' });
  assert.equal(emit.length, 2);
  engine.handleUserDataPush('{"kvkWBAN":0}');
  assert.equal(emit.length, 3);
  engine.handleUserDataPush({ data: { kvkWBAN: null } });
  assert.equal(emit.length, 4);
  engine.handleUserDataPush({ data: { danceRec: {} } });
  engine.handleUserDataPush({ data: 'not json' });
  engine.handleUserDataPush(null);
  assert.equal(emit.length, 4);
  assert.equal(net.calls.length, 0);
  assert.equal(engine.getReason(), '');
});

test('descriptor run 注册 10053/10021/5131 回调并安全启停（默认未启用零发包）', () => {
  const spec = reactor.list().find((s) => s.id === 'kvkWorldBoss');
  const pushes = [];
  const resps = [];
  const ctx = {
    net: { install: () => true },
    on: {
      push(cmd, fn) {
        pushes.push({ cmd, fn });
      },
      resp(cmd, fn) {
        resps.push({ cmd, fn });
      },
    },
    alive: () => true,
  };
  spec.run(ctx);
  assert.ok(pushes.some((x) => x.cmd === constants.PUSH_USER_DATA_COMMON));
  assert.ok(pushes.some((x) => x.cmd === constants.PUSH_ENERGY));
  assert.ok(resps.some((x) => x.cmd === constants.CMD_FR_WORLD_BOSS_PANEL));
  const handler = pushes.find((x) => x.cmd === constants.PUSH_USER_DATA_COMMON).fn;
  assert.equal(typeof handler, 'function');
  assert.doesNotThrow(() => handler({ data: { kvkWBAN: '1' } }));
  assert.doesNotThrow(() => handler({ data: 'not json' }));
  spec.pause();
});

test('不可攻击/不可读闸门：openStatus/kvk 状态/无预设/配额/体力配置任一异常均零发包', async () => {
  const cases = [
    { name: 'kvk-off', kvk: makeKvk({ isKVK: () => false }), reason: 'kvk-off' },
    // 赛季开着但人切回了本服图（永恒八国整季可来回切）：地图门整拍停手
    { name: 'off kvk map', mapKind: () => 'homeland', reason: 'not-on-kvk-map' },
    {
      name: 'open unreadable',
      kvk: makeKvk({ openStatus: () => -1 }),
      reason: 'open-status-unreadable',
    },
    {
      name: 'open read-only',
      kvk: makeKvk({ openStatus: () => 6 }),
      reason: 'own-server-readonly',
    },
    { name: 'open ended', kvk: makeKvk({ openStatus: () => 7 }), reason: 'season-ended' },
    {
      name: 'no preset',
      kvk: makeKvk(),
      cfg: { enabled: true, armyPreset: 0, oceanPreset: 0, airPreset: 0 },
      reason: 'no-preset-configured',
    },
    {
      name: 'limit unreadable',
      kvk: makeKvk({ dataConfigValue: (id) => (id === 140007 ? '' : '10') }),
      reason: 'quota-unreadable',
    },
    {
      name: 'used unreadable',
      kvk: makeKvk({ kvkWBANOptional: () => null }),
      reason: 'quota-unreadable',
    },
    {
      name: 'limit zero',
      kvk: makeKvk({ dataConfigValue: (id) => (id === 140007 ? '0' : '10') }),
      reason: 'quota-exhausted',
    },
    {
      name: 'quota used up',
      kvk: makeKvk({ kvkWBANOptional: () => 5 }),
      reason: 'quota-exhausted',
    },
    {
      name: 'quota over',
      kvk: makeKvk({ kvkWBANOptional: () => 9 }),
      reason: 'quota-exhausted',
    },
    {
      name: 'cost unreadable',
      kvk: makeKvk({ dataConfigValue: (id) => (id === 140007 ? '5' : '') }),
      reason: 'energy-unreadable',
    },
    {
      name: 'energy type missing',
      kvk: makeKvk({ energyType: () => null }),
      reason: 'energy-unreadable',
    },
    {
      name: 'energy missing',
      kvk: makeKvk({ energy: () => null }),
      reason: 'energy-unreadable',
    },
    {
      name: 'energy point NaN',
      kvk: makeKvk({ energy: () => ({ point: NaN, nextRecoverSec: 0 }) }),
      reason: 'energy-unreadable',
    },
  ];
  for (const c of cases) {
    const net = makeNet();
    const march = makeMarch();
    const { engine } = setup({ kvk: c.kvk, net, march, cfg: c.cfg, mapKind: c.mapKind });
    const delay = await engine.tickOnce();
    assert.equal(delay, 30000, c.name + ' 应返回基础节拍');
    assert.equal(net.calls.length, 0, c.name + ' 不应发包');
    assert.equal(march.calls.attack.length, 0, c.name + ' 不应出征');
    assert.equal(engine.getReason(), c.reason, c.name + ' 原因');
  }
});

test('net/alive/march 不可用：fail-closed 不发包，不抛出', async () => {
  {
    const { engine } = setup({ alive: () => false });
    const d = await engine.tickOnce();
    assert.equal(d, 30000);
    assert.equal(engine.getReason(), 'not-alive');
  }
  {
    const net = makeNet();
    const { engine } = setup({ getNet: () => null, net });
    await engine.tickOnce();
    assert.equal(engine.getReason(), 'net-unavailable');
    assert.equal(net.calls.length, 0);
  }
  {
    const { engine } = setup({ getKvk: () => null });
    await engine.tickOnce();
    assert.equal(engine.getReason(), 'kvk-api-missing');
  }
  {
    const net = makeNet();
    net.sending[5131] = true;
    const { engine } = setup({ net });
    await engine.tickOnce();
    assert.equal(engine.getReason(), 'panel-sending');
    assert.equal(net.calls.length, 0);
  }
});

test('体力不足：零发包并按回体时间或 fallback 休眠，不自动补药（遗留 autoRefill 配置也无 815）', async () => {
  {
    const kvk = makeKvk({ energy: () => ({ point: 5, nextRecoverSec: 20 }) });
    const net = makeNet();
    let itemLookups = 0;
    const { engine, env } = setup({
      kvk,
      net,
      cfg: { enabled: true, armyPreset: 2, oceanPreset: 0, airPreset: 0 },
    });
    env.getItem = () => {
      itemLookups++;
      return { pickMostHeld: () => ({ itemId: 600002, amount: 2 }) };
    };
    const d = await engine.tickOnce();
    assert.equal(d, 23000);
    assert.equal(net.calls.length, 0);
    assert.equal(itemLookups, 0);
    assert.equal(engine.getReason(), 'energy-insufficient');
  }
  {
    const kvk = makeKvk({ energy: () => ({ point: 5, nextRecoverSec: 0 }) });
    const net = makeNet();
    const { engine } = setup({
      kvk,
      net,
      cfg: { enabled: true, armyPreset: 2, autoRefill: true },
    });
    const d = await engine.tickOnce();
    assert.equal(d, 30000);
    assert.equal(net.calls.length, 0);
    assert.equal(engine.getReason(), 'energy-insufficient');
  }
});

test('5131 失败/畸形/不可攻击/目标异常：绝不发 902，清空或保留面板并给出原因', async () => {
  const cases = [
    { handler: { ok: false, code: 42, data: 'x', reason: 'r' }, reason: 'panel-rejected' },
    { handler: { ok: false, code: -1, data: null, reason: null }, reason: 'panel-not-sent' },
    {
      handler: { ok: true, code: 0, data: { kvkBossCanFight: 'yes', boss: [] } },
      reason: 'panel-unreadable',
    },
    {
      handler: { ok: true, code: 0, data: { kvkBossCanFight: 0, boss: [] } },
      reason: 'panel-not-fightable',
    },
    {
      handler: {
        ok: true,
        code: 0,
        data: { kvkBossCanFight: 5, boss: [targetOf({ sid: 200 })] },
      },
      reason: 'no-own-target',
    },
    {
      handler: {
        ok: true,
        code: 0,
        data: { kvkBossCanFight: 5, boss: [targetOf({ state: 0 })] },
      },
      reason: 'target-broken',
    },
    {
      handler: {
        ok: true,
        code: 0,
        data: { kvkBossCanFight: 5, boss: [targetOf({}), targetOf({ lv: 2 })] },
      },
      reason: 'multiple-own-targets',
    },
    {
      handler: {
        ok: true,
        code: 0,
        data: { kvkBossCanFight: 5, boss: [{ extData: { sid: 100, endTime: 10 } }] },
      },
      reason: 'target-state-unknown',
    },
    {
      handler: {
        ok: true,
        code: 0,
        data: {
          kvkBossCanFight: 5,
          boss: [{ extData: { state: 1, endTime: 10, sid: 100, area_id: 1 } }],
        },
      },
      reason: 'level-unreadable',
      kvk: makeKvk({ originServerId: () => 100 }),
    },
  ];
  for (const c of cases) {
    const net = makeNet({ 5131: c.handler });
    const march = makeMarch();
    const { engine } = setup({ net, march, kvk: c.kvk });
    const d = await engine.tickOnce();
    assert.equal(d, 30000, c.reason);
    assert.deepEqual(
      net.calls.map((x) => x.cmd),
      [5131],
      c.reason + ' 仅发 5131 探详情',
    );
    assert.equal(march.calls.attack.length, 0, c.reason);
    assert.equal(engine.getReason(), c.reason);
    if (
      c.reason === 'panel-rejected' ||
      c.reason === 'panel-not-sent' ||
      c.reason === 'panel-unreadable'
    ) {
      assert.equal(engine.getPanel(), null);
    } else {
      assert.ok(engine.getPanel(), c.reason + ' 应保留最近 5131 快照');
    }
  }
  {
    const net = makeNet();
    const { engine } = setup({ net, kvk: makeKvk({ originServerId: () => 0 }) });
    await engine.tickOnce();
    assert.equal(net.calls.length, 1);
    assert.equal(net.calls[0].cmd, 5131);
    assert.equal(engine.getReason(), 'origin-unreadable');
  }
});

test('形态表/坐标异常：kvk_boss 缺失/未知/多行或坐标不可读时 fail-closed 不发 902', async () => {
  const cases = [
    {
      name: 'table season mismatch',
      kvk: makeKvk({
        tableRows: (key) =>
          key === 'kvk_boss'
            ? [{ season_id: 9, lv: 1, monster_broken: 101 }]
            : [{ id: 11, area_id: 1, season_id: 2, coordinate: '100,200' }],
      }),
      reason: 'monster-broken-unreadable',
    },
    {
      name: 'unknown broken',
      kvk: makeKvk({
        tableRows: (key) =>
          key === 'kvk_boss'
            ? [{ season_id: 2, lv: 1, monster_broken: 999 }]
            : [{ id: 11, area_id: 1, season_id: 2, coordinate: '100,200' }],
      }),
      reason: 'monster-broken-unknown',
    },
    {
      name: 'coord season mismatch',
      kvk: makeKvk({
        tableRows: (key) =>
          key === 'kvk_boss'
            ? [{ season_id: 2, lv: 1, monster_broken: 101 }]
            : [{ id: 11, area_id: 1, season_id: 9, coordinate: '100,200' }],
      }),
      reason: 'coordinate-unreadable',
    },
    {
      name: 'coord multiple match',
      kvk: makeKvk({
        tableRows: (key) =>
          key === 'kvk_boss'
            ? [{ season_id: 2, lv: 1, monster_broken: 101 }]
            : [
                { id: 11, area_id: 1, season_id: 2, coordinate: '100,200' },
                { id: 12, area_id: 1, season_id: 2, coordinate: '300,400' },
              ],
      }),
      reason: 'coordinate-unreadable',
    },
  ];
  for (const c of cases) {
    const net = makeNet();
    const march = makeMarch();
    const battle = makeBattleFactory();
    const { engine } = setup({ kvk: c.kvk, net, march, battle });
    await engine.tickOnce();
    assert.deepEqual(
      net.calls.map((x) => x.cmd),
      [5131],
      c.name + ' 不应发 902',
    );
    assert.equal(march.calls.attack.length, 0, c.name);
    assert.equal(battle.state.constructs, 0, c.name + ' 不应构建战斗计划');
    assert.equal(engine.getReason(), c.reason, c.name);
  }
});

test('预设 0（不攻打形态）跳过：匹配到配置 0 不构建计划不发 902', async () => {
  const net = makeNet();
  const march = makeMarch();
  const battle = makeBattleFactory();
  const { engine } = setup({
    net,
    march,
    battle,
    cfg: { enabled: true, armyPreset: 0, oceanPreset: 3, airPreset: 4 },
  });
  await engine.tickOnce();
  assert.deepEqual(
    net.calls.map((x) => x.cmd),
    [5131],
  );
  assert.equal(battle.state.constructs, 0);
  assert.equal(march.calls.attack.length, 0);
  assert.equal(engine.getReason(), 'preset-skip');
});

test('队列/英雄/Battle 闸：无空位不撤田不加速、在途 902、计划异常/空兵/英雄缺失/856 占用均不发 902', async () => {
  {
    const net = makeNet();
    const march = makeMarch({ canMarch: false });
    const battle = makeBattleFactory();
    const { engine } = setup({ net, march, battle });
    await engine.tickOnce();
    assert.deepEqual(
      net.calls.map((x) => x.cmd),
      [5131],
    );
    assert.equal(battle.state.constructs, 0);
    assert.equal(march.calls.recall, 0);
    assert.equal(march.calls.speedUp, 0);
    assert.equal(engine.getReason(), 'no-free-slot');
  }
  {
    const net = makeNet();
    const march = makeMarch({ noCanMarch: true });
    const { engine } = setup({ net, march });
    await engine.tickOnce();
    assert.equal(net.calls.length, 1);
    assert.equal(engine.getReason(), 'march-unavailable');
  }
  {
    const net = makeNet();
    net.sending[902] = true;
    const march = makeMarch();
    const battle = makeBattleFactory();
    const { engine } = setup({ net, march, battle });
    await engine.tickOnce();
    assert.equal(net.calls.length, 1);
    assert.equal(battle.state.constructs, 0);
    assert.equal(engine.getReason(), 'march-sending');
  }
  {
    const net = makeNet();
    const march = makeMarch();
    const battle = makeBattleFactory({ buildThrow: true });
    const { engine } = setup({ net, march, battle });
    await engine.tickOnce();
    assert.equal(net.calls.length, 1);
    assert.equal(march.calls.attack.length, 0);
    assert.equal(engine.getReason(), 'plan-failed');
  }
  {
    const net = makeNet();
    const march = makeMarch();
    const battle = makeBattleFactory({
      plan: {
        armyListNew: [{ armyNum: 0 }],
        heroList: [],
        extraArmy: {},
        presetHasHeroes: false,
        presetHeroIds: [],
      },
    });
    const { engine } = setup({ net, march, battle });
    await engine.tickOnce();
    assert.equal(net.calls.length, 1);
    assert.equal(march.calls.attack.length, 0);
    assert.equal(engine.getReason(), 'plan-empty');
  }
  {
    const net = makeNet();
    const march = makeMarch();
    const battle = makeBattleFactory({
      plan: {
        armyListNew: [{ armyNum: 100 }],
        heroList: [],
        extraArmy: {},
        presetHasHeroes: true,
        presetHeroIds: [7],
      },
    });
    const { engine } = setup({ net, march, battle });
    await engine.tickOnce();
    assert.equal(net.calls.length, 1);
    assert.equal(march.calls.attack.length, 0);
    assert.equal(engine.getReason(), 'heroes-unavailable');
  }
  {
    const net = makeNet();
    const march = makeMarch();
    const battle = makeBattleFactory({ noHeroStatus: true });
    const { engine } = setup({ net, march, battle });
    await engine.tickOnce();
    assert.equal(net.calls.length, 1);
    assert.equal(march.calls.attack.length, 0);
    assert.equal(engine.getReason(), 'hero-status-unavailable');
  }
  {
    const net = makeNet();
    const march = makeMarch();
    const battle = makeBattleFactory({ heroStatusThrow: true });
    const { engine } = setup({ net, march, battle });
    await engine.tickOnce();
    assert.equal(net.calls.length, 1);
    assert.equal(march.calls.attack.length, 0);
    assert.equal(engine.getReason(), 'hero-status-threw');
  }
  {
    const net = makeNet();
    const march = makeMarch();
    const battle = makeBattleFactory({ heroStatus: { expected: 2, ready: 1, missing: [9] } });
    const { engine } = setup({ net, march, battle });
    await engine.tickOnce();
    assert.equal(net.calls.length, 1);
    assert.equal(march.calls.attack.length, 0);
    assert.equal(engine.getReason(), 'heroes-missing');
  }
  {
    const net = makeNet();
    const march = makeMarch();
    const battle = makeBattleFactory({ heroStatus: {} });
    const { engine } = setup({ net, march, battle });
    await engine.tickOnce();
    assert.equal(net.calls.length, 1);
    assert.equal(march.calls.attack.length, 0);
    assert.equal(engine.getReason(), 'hero-status-unreadable');
  }
});

test('856 预设英雄预检：忙则跳过；已到家/856 不可读/探针抛错允许交服务器兜底', async () => {
  const heroPlan = {
    armyListNew: [{ armyNum: 100 }],
    heroList: [{ id: 7 }],
    extraArmy: {},
    presetHasHeroes: true,
    presetHeroIds: [7],
    trapList: [],
    formationV2: 0,
  };
  {
    const net = makeNet();
    const march = makeMarch({
      list: { ok: true, list: [{ state: 1, raw: { heroStateInfo: { heroIds: [7] } } }] },
    });
    const battle = makeBattleFactory({ plan: heroPlan });
    const { engine } = setup({ net, march, battle });
    await engine.tickOnce();
    assert.deepEqual(
      net.calls.map((x) => x.cmd),
      [5131],
    );
    assert.equal(march.calls.attack.length, 0);
    assert.equal(march.calls.list.length, 1);
    assert.deepEqual(march.calls.list[0], { probe: true });
    assert.equal(engine.getReason(), 'hero-busy-march');
  }
  const passCases = [
    {
      name: 'arrived home ignored',
      list: { ok: true, list: [{ state: 4, raw: { heroStateInfo: { heroIds: [7] } } }] },
    },
    { name: '856 unreadable fallback', list: { ok: false, list: [] } },
    { name: 'probe throws fallback', list: () => Promise.reject(new Error('856')) },
  ];
  for (const c of passCases) {
    const net = makeNet();
    const march = makeMarch({ list: c.list });
    const battle = makeBattleFactory({ plan: heroPlan });
    const { engine } = setup({ net, march, battle });
    await engine.tickOnce();
    assert.deepEqual(
      net.calls.map((x) => x.cmd),
      [5131],
      c.name,
    );
    assert.equal(march.calls.attack.length, 1, c.name);
    assert.equal(engine.getReason(), 'attack-ok', c.name);
  }
});

test('原生出征成功：5131→Battle().plan().preset(动态形态).adjust().build()→march.attack(marchType 73, target, plan)', async () => {
  const net = makeNet();
  const march = makeMarch();
  const battle = makeBattleFactory();
  const kvk = makeKvk();
  const { engine } = setup({ kvk, net, march, battle });
  const d = await engine.tickOnce();
  assert.equal(d, 30000);
  assert.deepEqual(
    net.calls.map((x) => x.cmd),
    [5131],
  );
  assert.deepEqual(net.calls[0].body, {});
  assert.deepEqual(battle.state.presets, [2]);
  assert.equal(march.calls.attack.length, 1);
  const atk = march.calls.attack[0];
  assert.equal(atk.marchType, 73);
  assert.deepEqual(atk.target, { x: 100, y: 200 });
  assert.equal(atk.data, battle.state.plan);
  assert.ok(Array.isArray(atk.data.armyListNew));
  assert.equal(march.calls.recall, 0);
  assert.equal(march.calls.speedUp, 0);
  assert.equal(engine.getReason(), 'attack-ok');
  assert.equal(engine.getPanel().kvkBossCanFight, 5);
  assert.deepEqual(kvk.kvkWBANOptional(), 2);
});

test('实机平铺 5131 + id 战区坐标 + kvk_boss.level 动态形态：engine 走通 902', async () => {
  const flatBoss = {
    bossId: 130,
    monsterId: 402130,
    lv: 30,
    id: 1,
    state: 1,
    endTime: 1798000684,
    powers: [],
    sid: 100,
  };
  const net = makeNet({
    5131: {
      ok: true,
      code: 0,
      data: { kvkBossCanFight: 5, boss: [flatBoss], rewards: [] },
    },
  });
  const march = makeMarch();
  const battle = makeBattleFactory();
  const kvk = makeKvk({
    tableRows: (key) => {
      if (key === 'kvk_boss') return [{ season_id: 2, level: 30, monster_broken: 201 }];
      if (key === 'kvk_boss_area') {
        return [{ id: 1, area_id: 1, season_id: 2, coordinate: '320,60', boss_width: 2 }];
      }
      return [];
    },
  });
  const { engine } = setup({
    net,
    march,
    battle,
    kvk,
    cfg: { enabled: true, armyPreset: 1, oceanPreset: 7, airPreset: 4 },
  });
  await engine.tickOnce();
  assert.deepEqual(battle.state.presets, [7]);
  assert.equal(march.calls.attack.length, 1);
  assert.deepEqual(march.calls.attack[0].target, { x: 320, y: 60 });
  assert.equal(engine.getReason(), 'attack-ok');
  assert.equal(engine.getPanel().kvkBossCanFight, 5);
});

test('动态形态映射：lv25 表行 monster_broken=201 选 oceanPreset（非 (lv-1)%3）；目标直接坐标优先', async () => {
  const boss = { extData: { state: 1, endTime: 1, sid: 100, lv: 25, x: 55, y: 66 } };
  const net = makeNet({ 5131: panelResp(boss) });
  const march = makeMarch();
  const battle = makeBattleFactory();
  const { engine } = setup({
    net,
    march,
    battle,
    cfg: { enabled: true, armyPreset: 1, oceanPreset: 7, airPreset: 4 },
  });
  await engine.tickOnce();
  assert.deepEqual(battle.state.presets, [7]);
  assert.deepEqual(march.calls.attack[0].target, { x: 55, y: 66 });
  assert.equal(engine.getReason(), 'attack-ok');
});

test('902 服务器结果：体力不足按回体唤醒、英雄互斥退避 3 分钟、通用拒绝/未发不伪造成功', async () => {
  {
    const kvk = makeKvk({ energy: () => ({ point: 100, nextRecoverSec: 12 }) });
    const net = makeNet({ 902: { ok: false, code: 12, data: '', reason: 'world_130507' } });
    const march = makeMarch({ attack: { ok: false, code: 12, data: '', reason: 'world_130507' } });
    const { engine } = setup({ kvk, net, march });
    const d = await engine.tickOnce();
    assert.equal(d, 15000);
    assert.equal(march.calls.attack.length, 1);
    assert.equal(engine.getReason(), 'energy-insufficient-server');
  }
  {
    let clock = 1000000;
    const net = makeNet();
    const march = makeMarch({
      attack: { ok: false, code: 13, data: 'hero_mutually_exclusive_tip', reason: null },
    });
    const { engine } = setup({ net, march, now: () => clock });
    let d = await engine.tickOnce();
    assert.equal(d, 30000);
    assert.equal(march.calls.attack.length, 1);
    assert.equal(engine.getReason(), 'hero-busy-server');
    d = await engine.tickOnce();
    assert.equal(d, 30000);
    assert.equal(march.calls.attack.length, 1, '冷却期内不得再发 902');
    assert.equal(engine.getReason(), 'hero-busy-cooldown');
    clock += 180001;
    await engine.tickOnce();
    assert.equal(march.calls.attack.length, 2, '冷却结束后恢复');
  }
  {
    const net = makeNet();
    const march = makeMarch({ attack: { ok: false, code: 500, data: 'foo', reason: 'bar' } });
    const { engine } = setup({ net, march });
    await engine.tickOnce();
    assert.equal(march.calls.attack.length, 1);
    assert.equal(engine.getReason(), 'attack-rejected');
  }
  {
    const net = makeNet();
    const march = makeMarch({ attack: { ok: false, code: -1, data: null, reason: null } });
    const { engine } = setup({ net, march });
    await engine.tickOnce();
    assert.equal(march.calls.attack.length, 1);
    assert.equal(engine.getReason(), 'attack-not-sent');
  }
  {
    const net = makeNet();
    const march = makeMarch({ attack: () => Promise.reject(new Error('boom')) });
    const { engine } = setup({ net, march });
    await engine.tickOnce();
    assert.equal(march.calls.attack.length, 1);
    assert.equal(engine.getReason(), 'attack-not-sent');
  }
});

test('单飞：上一拍未结束时并发 tick 不再发包，回落后恢复', async () => {
  let release;
  let sendCount = 0;
  const net = {
    isSending() {
      return false;
    },
    sendGuarded(cmd) {
      sendCount++;
      if (cmd === 5131 && sendCount === 1) {
        return new Promise((resolve) => {
          release = resolve;
        });
      }
      return Promise.resolve({ ok: false, code: 42, data: null, reason: null });
    },
  };
  const { engine } = setup({ net });
  const p1 = engine.tickOnce();
  const d2 = await engine.tickOnce();
  assert.equal(d2, 30000);
  assert.equal(sendCount, 1);
  assert.equal(typeof release, 'function');
  release({ ok: false, code: 42, data: null, reason: null });
  await p1;
  assert.equal(engine.getReason(), 'panel-rejected');
  await engine.tickOnce();
  assert.equal(sendCount, 2);
});

test('tick 内部异常不冒泡（cycle 安全），返回基础节拍并记录原因', async () => {
  const kvk = makeKvk({
    dataConfigValue: () => {
      throw new Error('boom');
    },
  });
  // safeCall 会兜底 → quota-unreadable；另用 kvk API getter 抛错验证 tick catch
  const { engine } = setup({
    getKvk: () => {
      throw new Error('getter boom');
    },
  });
  const d = await engine.tickOnce();
  assert.equal(d, 30000);
  assert.equal(engine.getReason(), 'tick-error');
  const net = makeNet();
  const { engine: e2 } = setup({ kvk, net });
  const d2 = await e2.tickOnce();
  assert.equal(d2, 30000);
  assert.equal(e2.getReason(), 'quota-unreadable');
  assert.equal(net.calls.length, 0);
});
