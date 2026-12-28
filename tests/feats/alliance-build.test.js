import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
  document: {},
};
globalThis.document = {
  createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  head: { appendChild() {} },
  body: { appendChild() {} },
  addEventListener() {},
  querySelector: () => null,
};
globalThis.chrome = {
  runtime: { id: 'test', sendMessage() {}, getURL: (s) => s, onMessage: { addListener() {} } },
};
const interval = globalThis.setInterval;
globalThis.setInterval = (...args) => interval(...args).unref();
const { reactor } = await import('../../extension/src/core/reactor.js');
let spec;
const register = reactor.register;
reactor.register = (value) => {
  spec = value;
};
const {
  normalizeCfg,
  presetArgs,
  pickCandidates,
  parseTerritoryBuildings,
  sumDefenders,
  shouldRecallMine,
  findAllianceMarch,
} = await import('../../extension/src/feats/alliance/alliance-build/index.js');
reactor.register = register;

test('默认关闭，参与建造默认开，建筑类型默认全选，分满撤回默认开', () => {
  assert.deepEqual(spec.defaults, {
    enabled: false,
    build: true,
    types: [106, 107, 108, 109],
    preset: 0,
    recallMine: 1,
  });
  assert.equal(spec.version, 2);
  assert.equal(spec.migrate({ recallMine: 0 }, 0).recallMine, 1);
  assert.equal(spec.migrate({ recallMine: 0 }, 1).recallMine, 1);
  assert.equal(spec.migrate({ recallMine: 0 }, 2).recallMine, 0);
  assert.equal(spec.id, 'allianceBuild');
  assert.deepEqual(
    spec.fields.map((f) => f.key),
    ['_abInfo', '_abState', 'build', 'types', 'preset', 'recallMine'],
  );
  const typeField = spec.fields.find((f) => f.key === 'types');
  assert.deepEqual(
    typeField.options.map((o) => o.value),
    [106, 107, 108, 109],
  );
  const presetField = spec.fields.find((f) => f.key === 'preset');
  assert.deepEqual(
    presetField.options.map((o) => o.value),
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
  );
  assert.equal(presetField.options[0].label, '单兵');
});

test('配置归一：类型只保留合法值并去重，预设默认单兵（0）且限 0~16，撤回默认 1', () => {
  assert.deepEqual(normalizeCfg({}), {
    build: true,
    types: [106, 107, 108, 109],
    preset: 0,
    recallMine: 1,
  });
  assert.deepEqual(normalizeCfg({ build: false, types: [109, '106', 109, 999, 0] }), {
    build: false,
    types: [109, 106],
    preset: 0,
    recallMine: 1,
  });
  assert.deepEqual(normalizeCfg({ types: [] }).types, []);
  assert.equal(normalizeCfg({ preset: 16 }).preset, 16);
  assert.equal(normalizeCfg({ preset: 0 }).preset, 0);
  assert.equal(normalizeCfg({ preset: '0' }).preset, 0);
  assert.equal(normalizeCfg({ preset: 17 }).preset, 0);
  assert.equal(normalizeCfg({ preset: 'x' }).preset, 0);
  assert.equal(normalizeCfg({ recallMine: 0 }).recallMine, 0);
  assert.equal(normalizeCfg({ recallMine: 1 }).recallMine, 1);
  assert.equal(normalizeCfg({ recallMine: 9 }).recallMine, 1);
  assert.equal(normalizeCfg({ recallMine: -1 }).recallMine, 0);
  assert.equal(spec.toModuleCfg({ build: false, preset: 99, recallMine: 2 }).preset, 0);
});

test('预设号 1~16 映射：1~8 战斗预设、9~16 采集预设；0/非法值不传预设（单兵）', () => {
  assert.deepEqual(presetArgs(1), { index: 1, type: 0 });
  assert.deepEqual(presetArgs(8), { index: 8, type: 0 });
  assert.deepEqual(presetArgs(9), { index: 1, type: 1 });
  assert.deepEqual(presetArgs(16), { index: 8, type: 1 });
  assert.equal(presetArgs(0), null);
  assert.equal(presetArgs('x'), null);
});

const base = [
  { typeId: 106, state: 3, x: 10, y: 20, serverId: 7 },
  { typeId: 107, state: 2, x: 11, y: 21, serverId: 7 },
  { typeId: 108, state: 2, x: 12, y: 22, serverId: 8 },
  { typeId: 109, state: 2, x: 0, y: 22, serverId: 7 },
  { typeId: 109, state: 4, x: 13, y: 23, serverId: 7 },
  { typeId: 105, state: 2, x: 14, y: 24, serverId: 7 },
];

test('候选筛选：只留本服、有效坐标、允许类型和状态；参与建造时在建优先', () => {
  const cfg = normalizeCfg({ build: true, recallMine: 0, types: [106, 107, 108, 109] });
  const list = pickCandidates({ buildings: base }, cfg, 7);
  assert.deepEqual(list, [
    { typeId: 107, state: 2, x: 11, y: 21, serverId: 7 },
    { typeId: 106, state: 3, x: 10, y: 20, serverId: 7 },
  ]);
  const only109 = pickCandidates({ buildings: base }, normalizeCfg({ types: [109] }), 7);
  assert.deepEqual(only109, []);
  assert.deepEqual(pickCandidates({ buildings: base }, cfg, 0), []);
  assert.deepEqual(pickCandidates(null, cfg, 7), []);
  assert.deepEqual(pickCandidates({ buildings: base }, normalizeCfg({ types: [] }), 7), []);
});

test('不参与建造只采已建；分满直接撤回开启且参与建造时跳过已建目标', () => {
  const gather = pickCandidates({ buildings: base }, normalizeCfg({ build: false }), 7);
  assert.deepEqual(gather, [{ typeId: 106, state: 3, x: 10, y: 20, serverId: 7 }]);
  const recall = pickCandidates({ buildings: base }, normalizeCfg({ recallMine: 1 }), 7);
  assert.deepEqual(recall, [{ typeId: 107, state: 2, x: 11, y: 21, serverId: 7 }]);
});

test('防御驻军兵力汇总只统计 defenseMarchList 下 armyInfoList.armyNum', () => {
  assert.equal(sumDefenders(null), 0);
  assert.equal(sumDefenders({}), 0);
  assert.equal(
    sumDefenders({
      defenseMarchList: [
        { armyInfoList: [{ armyNum: 12 }, { armyNum: '3' }] },
        { armyInfoList: [] },
        { armyInfoList: [{ armyNum: 0 }] },
      ],
    }),
    15,
  );
});

test('1154 领地应答解析：取值状态 2/3、有效坐标；已建缺 sid 按本服兜底', () => {
  const list = parseTerritoryBuildings(
    {
      infos: [
        { st: 3, id: 101, uuid: 1, info: { point: { x: 410, y: 410, id: 210126, pointType: 13 } } },
        {
          st: 2,
          id: 106,
          uuid: 2,
          sid: 3829,
          info: { point: { x: 386, y: 402, id: 206018, pointType: 40 } },
        },
        { st: 1, id: 107, uuid: 0 },
        { st: 2, id: 108, uuid: 3, sid: 9999, info: { point: { x: 5, y: 6 } } },
      ],
    },
    3829,
  );
  assert.deepEqual(list, [
    { typeId: 101, state: 3, x: 410, y: 410, serverId: 3829 },
    { typeId: 106, state: 2, x: 386, y: 402, serverId: 3829 },
    { typeId: 108, state: 2, x: 5, y: 6, serverId: 9999 },
  ]);
  assert.deepEqual(parseTerritoryBuildings(null, 3829), []);
});

test('活跃联盟行军判定：返程(3)/到家(4)不算进行中，在途/驻留(1/5/11)算', () => {
  const ms = [
    { id: 'a', type: 3, state: 5 },
    { id: 'b', type: 61, state: 3 },
    { id: 'c', type: 60, state: 4 },
    { id: 'd', type: 61, state: 11 },
    { id: 'e', type: 60, state: 5 },
  ];
  assert.equal(findAllianceMarch(ms, 61, 60).id, 'd');
  assert.equal(findAllianceMarch([{ id: 'b', type: 61, state: 3 }], 61, 60), null);
  assert.equal(findAllianceMarch(null, 61, 60), null);
});

test('分满撤回闸：需参与建造+分满直接撤回+有效上限且荣誉达标', () => {
  const on = normalizeCfg({ build: true, recallMine: 1 });
  assert.equal(shouldRecallMine(on, 100, 100), true);
  assert.equal(shouldRecallMine(on, 99, 100), false);
  assert.equal(shouldRecallMine(on, 100, 0), false);
  assert.equal(shouldRecallMine(normalizeCfg({ recallMine: 0 }), 100, 100), false);
  assert.equal(shouldRecallMine(normalizeCfg({ build: false, recallMine: 1 }), 100, 100), false);
});
