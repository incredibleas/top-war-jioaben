// 战斗预设控制器投影/元信息/候选纯投影（不触达游戏网络）：projectSlot 槽未配置回退与已配置投影。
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

const { createPreset } = await import('../../extension/src/feats/battle/war-dock/preset/index.js');

test('projectSlot：未配置战斗预设回退「战斗N」名称与空投影', () => {
  const ctl = createPreset({
    refresh() {},
    marchList: () => [],
    pullMarches() {},
  });
  const env = { presets: {}, marches: [], available: {} };
  const m = ctl.projectSlot({ id: 's1', kind: 'presetQueue', ref: 4 }, env, true);
  assert.equal(m.kind, 'presetQueue');
  assert.equal(m.key, 'q4');
  assert.equal(m.presetIndex, 4);
  assert.equal(m.name, '战斗4');
  assert.equal(m.fallbackText, '战');
  assert.equal(m.target, 0);
  assert.equal(m.covered, 0);
  assert.equal(m.gap, 0);
  assert.equal(m.meta, '未配置');
  assert.equal(m.ready, true);
  assert.equal(m.marching, false);
  assert.equal(m.heroMissing, 0);
  assert.deepEqual(m.marches, []);
  assert.deepEqual(m.iconPaths, []);
  assert.deepEqual(m.formation, { id: 0, name: '', iconPath: '' });
  assert.deepEqual(m.extra, { hasSlot: false, configured: false, slotCap: 0, cell: null });
});

test('projectSlot：已配置战斗预设匹配行军按战损口径投影并回加自身兵员', () => {
  const ctl = createPreset({
    refresh() {},
    marchList: () => [],
    pullMarches() {},
  });
  const raw = {
    index: 1,
    name: '战斗1',
    armys: [{ armyId: 10, num: 100, isMecha: false, mechaId: 0, pos: 0 }],
    heroIds: [5],
    extraArmy: null,
    formationV2: 3,
  };
  const march = {
    id: 'm1',
    marchId: 'm1',
    marchType: 1,
    st: 1,
    tx: 50,
    ty: 60,
    bx: 0,
    by: 0,
    startAt: 0,
    arriveAt: 0,
    retStart: 0,
    retArrive: 0,
    heroIds: [5],
    armies: [{ armyId: 10, armyNum: 100 }],
  };
  const env = {
    presets: { 1: raw },
    marches: [march],
    assigned: { 1: march },
    available: { 10: 0 },
  };
  const m = ctl.projectSlot({ id: 's1', kind: 'presetQueue', ref: 1 }, env, true);
  assert.equal(m.name, '战斗1');
  assert.equal(m.fallbackText, '战');
  assert.equal(m.presetIndex, 1);
  assert.equal(m.target, 100);
  // 匹配行军的有效兵员即战损口径覆盖 → 无缺口
  assert.equal(m.covered, 100);
  assert.equal(m.gap, 0);
  assert.equal(m.marching, true);
  assert.equal(m.marches.length, 1);
  assert.equal(m.marches[0].id, 'm1');
  assert.equal(m.marches[0].tx, 50);
  assert.equal(m.meta, '行军 100 / 出征 100');
  // 军阵图标同游戏军阵选择格（FightFormationAdvSelectNode 实证）；测试环境无配置表故名称为空
  assert.equal(m.formation.id, 3);
  assert.equal(m.formation.iconPath, 'image/fightFormationAdv/item/icon_3');
  assert.equal(m.formation.name, '');

  const partial = ctl.projectSlot(
    { id: 's1', kind: 'presetQueue', ref: 1 },
    { presets: { 1: raw }, marches: [], assigned: {}, available: { 10: 40 } },
    true,
  );
  assert.equal(partial.marching, false);
  assert.equal(partial.covered, 40);
  assert.equal(partial.gap, 60);
  assert.equal(partial.meta, '可派 40 / 目标 100 · 缺 60');
});

test('projectSlot：行军战损（PowerLack 扣 1）直接进入环与文案', () => {
  const ctl = createPreset({
    refresh() {},
    marchList: () => [],
    pullMarches() {},
  });
  const raw = {
    index: 1,
    name: '战斗1',
    armys: [{ armyId: 10, num: 100, pos: 1 }],
    heroIds: [5],
    extraArmy: null,
  };
  const march = {
    id: 'm1',
    marchId: 'm1',
    st: 1,
    heroIds: [5],
    armies: [{ armyId: 10, armyNum: 100, powerLack: 1 }],
  };
  const env = {
    presets: { 1: raw },
    marches: [march],
    assigned: { 1: march },
    available: { 10: 0 },
  };
  const m = ctl.projectSlot({ id: 's1', kind: 'presetQueue', ref: 1 }, env, true);
  assert.equal(m.covered, 99);
  assert.equal(m.gap, 1);
  assert.equal(m.meta, '行军 99 / 出征 100 · 缺 1');
});

test('projectSlot：无英雄预设不匹配行军，缺口只按可派数统计', () => {
  const ctl = createPreset({
    refresh() {},
    marchList: () => [],
    pullMarches() {},
  });
  const raw = {
    index: 2,
    name: '战斗2',
    armys: [{ armyId: 10, num: 100, isMecha: false, mechaId: 0, pos: 0 }],
    heroIds: [],
    extraArmy: null,
  };
  const env = {
    presets: { 2: raw },
    marches: [
      {
        id: 'm2',
        marchId: 'm2',
        marchType: 1,
        st: 1,
        tx: 0,
        ty: 0,
        heroIds: [],
        armies: [{ armyId: 10, armyNum: 100 }],
      },
    ],
    available: { 10: 30 },
  };
  const m = ctl.projectSlot({ id: 's1', kind: 'presetQueue', ref: 2 }, env, true);
  assert.equal(m.iconPath, '');
  assert.deepEqual(m.marches, []);
  assert.equal(m.marching, false);
  assert.equal(m.covered, 30);
  assert.equal(m.gap, 70);
});

test('projectSlot：extra 投影受军阵补位容量约束（无容量不展示不计目标；有容量展示并带 extraNeed）', () => {
  const ctl = createPreset({
    refresh() {},
    marchList: () => [],
    pullMarches() {},
  });
  const raw = {
    index: 1,
    name: '战斗1',
    armys: [{ armyId: 10, num: 100, isMecha: false, mechaId: 0, pos: 0 }],
    heroIds: [],
    extraArmy: { armyId: 20, armyNum: 20 },
    formationV2: 9001,
  };
  const env = { presets: { 1: raw }, marches: [], assigned: {}, available: { 10: 100, 20: 0 } };

  // 无补位容量（非狂鲨/符号不可用）：旧补位配置不展示、不计目标/缺口
  const off = ctl.projectSlot({ id: 's1', kind: 'presetQueue', ref: 1 }, env, true);
  assert.equal(off.target, 100);
  assert.equal(off.gap, 0);
  assert.deepEqual(off.extra, { hasSlot: false, configured: false, slotCap: 0, cell: null });

  const prev = globalThis.__require;
  globalThis.__require = function (name) {
    if (name === 'MarchStorageController') {
      return {
        MarchStorageController: {
          getInstance: () => ({
            checkPreMarchExtraList() {},
            getMaxCoutByPos: (pos, fid) => (pos === 30 && fid === 9001 ? 30 : 0),
          }),
        },
      };
    }
    return null;
  };
  try {
    const on = ctl.projectSlot({ id: 's1', kind: 'presetQueue', ref: 1 }, env, true);
    assert.equal(on.target, 120);
    assert.equal(on.covered, 100);
    assert.equal(on.gap, 20);
    assert.equal(on.extra.hasSlot, true);
    assert.equal(on.extra.configured, true);
    assert.equal(on.extra.slotCap, 30);
    assert.equal(on.extra.cell.armyId, 20);
    assert.equal(on.extra.cell.num, 20);
    assert.equal(on.extra.cell.name, '兵种 20');
    assert.equal(on.deficient[0].armyId, 20);
    assert.equal(on.deficient[0].extraNeed, 20);

    // 狂鲨有容量但预设未配置补位兵：虚线占位态，不增加目标
    const unset = ctl.projectSlot(
      { id: 's1', kind: 'presetQueue', ref: 1 },
      {
        presets: { 1: Object.assign({}, raw, { extraArmy: null }) },
        marches: [],
        assigned: {},
        available: { 10: 100 },
      },
      true,
    );
    assert.equal(unset.target, 100);
    assert.equal(unset.extra.hasSlot, true);
    assert.equal(unset.extra.configured, false);
    assert.equal(unset.extra.cell, null);
  } finally {
    globalThis.__require = prev;
  }
});
