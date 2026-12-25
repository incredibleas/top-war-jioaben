// KVK M1 前置清理与中立区采集占位单测：菜单 4 卡片/夺宝运输删除/gather 精确默认值与 4 行只读状态。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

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

const { MENU } = await import('../extension/src/core/menu.js');
const { reactor } = await import('../extension/src/core/reactor.js');
const { kvk } = await import('../extension/src/core/game-api.js');
await import('../extension/src/feats/kvk/kvk-gather/index.js');
const logic = await import('../extension/src/feats/kvk/kvk-gather/logic.js');

function getGatherSpec() {
  return reactor.list().find((s) => s.id === 'kvkGather');
}

function makeRows(seasonId, type, count) {
  const rows = [];
  for (let i = 0; i < count; i++) {
    rows.push({ id: i + 1, season_id: seasonId, type: type, num: i + 1 });
  }
  return rows;
}

function patchKvk(overrides) {
  const saved = {};
  for (const key of Object.keys(overrides)) {
    saved[key] = kvk[key];
    kvk[key] = overrides[key];
  }
  return () => {
    for (const key of Object.keys(saved)) kvk[key] = saved[key];
  };
}

test('菜单清理：KVK TAB 恰好 4 张卡片且顺序/label 精确，夺宝运输已移除', () => {
  const kvkMenu = MENU.find((n) => n.id === 'kvk');
  assert.ok(kvkMenu);
  assert.equal(kvkMenu.label, 'KVK 设置');
  assert.equal(kvkMenu.gate, 'kvkOpen');
  assert.deepEqual(
    kvkMenu.children.map((c) => c.id),
    ['kvkWorldBoss', 'kvkAllianceTower', 'kvkGather', 'kvkArkFight'],
  );
  assert.deepEqual(
    kvkMenu.children.map((c) => c.label),
    ['击败混乱之源', '堡垒电站', '中立区采集', '参与方舟争夺'],
  );
  for (const c of kvkMenu.children) {
    assert.equal(c.kind, 'feature');
    assert.equal(c.showFields, true);
  }

  const remote = fs.readFileSync(
    new URL('../extension/src/remote.entry.js', import.meta.url),
    'utf8',
  );
  assert.ok(!remote.includes('kvk-treasure-car'));
  assert.ok(!remote.includes('kvkTreasureCar'));
  assert.ok(
    !fs.existsSync(new URL('../extension/src/feats/kvk/kvk-treasure-car', import.meta.url)),
  );
  assert.equal(getGatherSpec().label, '中立区采集');
});

test('gather defaults 精确且 normalizeCfg 深拷贝/清洗 rows、类型与速度（areas 已废弃）', () => {
  const spec = getGatherSpec();
  assert.deepEqual(spec.defaults, {
    enabled: false,
    rows: [{ team: 9, types: [], speed: 0 }],
  });
  assert.equal(spec.storageKey, 'pocketcc.feat.kvk_gather');
  assert.notEqual(spec.toModuleCfg({}), spec.toModuleCfg({}));

  const c = spec.toModuleCfg({
    enabled: 1,
    areas: [' b ', 'A'],
    rows: [
      { team: 12, types: ['7', '7', '99', '5', '1', '10'], speed: 2.9 },
      { team: 12, types: ['20'], speed: -5 },
      { team: 1, types: ['1'], speed: 1000 },
      { team: 16, types: ['x', '7'], speed: 0 },
    ],
    recallFarm: 1,
    legacy: 'drop',
  });
  assert.deepEqual(c, {
    enabled: true,
    rows: [
      { team: 12, types: ['7', '5', '1', '10'], speed: 2 },
      { team: 9, types: ['20'], speed: 0 },
      { team: 1, types: ['1'], speed: 999 },
      { team: 16, types: ['7'], speed: 0 },
    ],
  });
  assert.ok(!('legacy' in c));
  assert.ok(!('recallFarm' in c));
  assert.ok(!('areas' in c));

  assert.deepEqual(spec.toModuleCfg({ areas: 'bad', rows: 'bad' }), {
    enabled: false,
    rows: [{ team: 9, types: [], speed: 0 }],
  });

  const manyRows = [];
  for (let i = 0; i < 12; i++) manyRows.push({ team: 9 + i, types: ['7'], speed: i });
  const limited = spec.toModuleCfg({ rows: manyRows });
  assert.equal(limited.rows.length, 8);
  assert.deepEqual(
    limited.rows.map((r) => r.team),
    [9, 10, 11, 12, 13, 14, 15, 16],
  );

  const input = { enabled: true, rows: [{ team: 9, types: ['7'], speed: 1 }] };
  const out = spec.toModuleCfg(input);
  out.rows[0].types.push('5');
  assert.deepEqual(input.rows[0].types, ['7']);
});

test('gather 4 行只读状态顺序/label 精确 + 设置区字段，未读/停用/启用文案诚实', () => {
  const spec = getGatherSpec();
  const status = spec.fields.filter((f) => f.status === true);
  assert.deepEqual(
    status.map((f) => f.key),
    ['_kvkSeason', '_areaOpen', '_target', '_runStatus'],
  );
  assert.deepEqual(
    status.map((f) => f.label),
    ['KVK 赛季', '资源区状态', '目标区域', '运行状态'],
  );
  assert.deepEqual(
    spec.fields.map((f) => f.key),
    ['_kvkSeason', '_areaOpen', '_target', '_runStatus', 'rows'],
  );
  assert.deepEqual(
    spec.fields.filter((f) => !f.status).map((f) => f.type),
    ['kvkgather'],
  );
  assert.ok(!spec.fields.some((f) => f.type === 'note'));
  assert.ok(!spec.fields.some((f) => f.type === 'kvkmap'));

  const restore = patchKvk({
    isKVK: () => false,
    form: () => '',
    formName: () => '',
    seasonId: () => 0,
    tableRows: () => [],
  });
  try {
    assert.equal(status[0].get({}), '—');
    assert.equal(status[1].get({}), '—');
    assert.equal(status[2].get({}), '—');
    assert.equal(status[3].get({}), '已停用');
    // 启用后未跑首拍：既未选区也还谈不上归属判定
    assert.equal(status[3].get({ enabled: true }), '已启用 · 待下一拍');
    // 归属不可判定（形态缺几何）：只扫描，绝不发 902/920
    const { formatRunStatus } = logic;
    assert.equal(
      formatRunStatus({ enabled: true }, { liveReady: true, reason: 'attribution-unavailable' }),
      '仅扫描 · 地块归属不可判定（不发包）',
    );
    // 行数额度用满（N 行配置已有 N 支在采）：等归队再加派
    assert.equal(
      formatRunStatus({ enabled: true }, { liveReady: true, reason: 'rows-busy' }),
      '队伍已满 · 等待归队',
    );
    // 赛季开着但人切回了本服图：地图门整拍停手（不是赛季门）
    assert.equal(
      formatRunStatus({ enabled: true }, { liveReady: true, reason: 'not-on-kvk-map' }),
      '已切离 KVK 地图 · 待命',
    );
  } finally {
    restore();
  }
});

test('资源区状态按形态全量统计：开放列表/无开放/全不可读/total 取表行数；目标区域只给区编号', () => {
  const spec = getGatherSpec();
  const areaStatus = spec.fields.find((f) => f.key === '_areaOpen');
  const target = spec.fields.find((f) => f.key === '_target');

  const stateOf = (open) =>
    patchKvk({
      isKVK: () => true,
      form: () => 'c4',
      formName: () => '曙光四国',
      seasonId: () => 1,
      tableRows: () => makeRows(1, 2, 8),
      districtStateFor: (area) =>
        open.indexOf(area) === -1 ? { state: 0, leastTime: 60 } : { state: 1, leastTime: 3600 },
    });

  // 全开：只给数量，不列区域编号
  {
    const restore = stateOf('ABCDEFGH');
    try {
      assert.equal(areaStatus.get({}), '开放 8/8');
    } finally {
      restore();
    }
  }

  // 部分开：同样只给数量
  {
    const restore = stateOf('AB');
    try {
      assert.equal(areaStatus.get({}), '开放 2/8');
    } finally {
      restore();
    }
  }

  // 全关 vs 全不可读：两种都诚实区分
  {
    const restore = stateOf('');
    try {
      assert.equal(areaStatus.get({}), '无已开放区（共 8 区）');
    } finally {
      restore();
    }
    const restoreNull = patchKvk({
      isKVK: () => true,
      form: () => 'c4',
      seasonId: () => 1,
      tableRows: () => makeRows(1, 2, 8),
      districtStateFor: () => null,
    });
    try {
      assert.equal(areaStatus.get({}), '开放状态不可读');
    } finally {
      restoreNull();
    }
  }

  // total 以表内严格过滤行数为准；部分区状态不可读时另标未知数
  {
    const restore = patchKvk({
      isKVK: () => true,
      form: () => 'c4',
      seasonId: () => 1,
      tableRows: () => makeRows(1, 2, 3),
      districtStateFor: (area) =>
        area === 'B' ? null : { state: area === 'A' ? 1 : 0, leastTime: 60 },
    });
    try {
      assert.equal(areaStatus.get({}), '开放 1/3（1 区未知）');
    } finally {
      restore();
    }
  }

  // 表空回退形态字母数；无效形态 —
  {
    const restore = patchKvk({
      isKVK: () => true,
      form: () => 'c8s2',
      seasonId: () => 2,
      tableRows: () => [],
      districtStateFor: (area) => ({ state: area === 'R' || area === 'S' ? 1 : 0, leastTime: 60 }),
    });
    try {
      assert.equal(areaStatus.get({}), '开放 2/18');
    } finally {
      restore();
    }
    // 开放区清单不再出现在资源区状态里（编号映射只用于目标区域）
    const restoreRing = patchKvk({
      isKVK: () => true,
      form: () => 'c8s2',
      seasonId: () => 2,
      tableRows: () => [],
      districtStateFor: (area) =>
        area === 'A' || area === 'J' || area === 'R'
          ? { state: 1, leastTime: 3600 }
          : { state: 0, leastTime: 60 },
    });
    try {
      assert.equal(areaStatus.get({}), '开放 3/18');
    } finally {
      restoreRing();
    }
    const restoreBad = patchKvk({ isKVK: () => true, form: () => '', seasonId: () => 1 });
    try {
      assert.equal(areaStatus.get({}), '—');
    } finally {
      restoreBad();
    }
  }

  // 目标区域文案：只给区编号（档位/距离/窗口数只进日志）；未选址回 —
  const { formatTarget } = logic;
  assert.equal(target.get({}), '—'); // 引擎还没选址
  assert.equal(formatTarget({ isKVK: () => true }, null), '—');
  assert.equal(
    formatTarget(
      { isKVK: () => true },
      { target: { area: 'J', page: 3, dist: 143.4, windows: 4 } },
    ),
    'J 区',
  );
  assert.equal(
    formatTarget({ isKVK: () => true }, { target: { area: 'A', page: 1, dist: 0, windows: 4 } }),
    'A 区',
  );
  assert.equal(
    formatTarget({ isKVK: () => false }, { target: { area: 'J', page: 3, dist: 1, windows: 4 } }),
    '—',
  );
  // 地图编号同源：C8S2 用 A2/H2，C4/C8 与中心 R/S 保持字母
  assert.equal(
    formatTarget(
      { isKVK: () => true, form: () => 'c8s2' },
      { target: { area: 'J', page: 2, dist: 132, windows: 4 } },
    ),
    'A2 区',
  );
  assert.equal(
    formatTarget(
      { isKVK: () => true, form: () => 'c8s2' },
      { target: { area: 'Q', page: 2, dist: 0, windows: 9 } },
    ),
    'H2 区',
  );
  assert.equal(
    formatTarget(
      { isKVK: () => true, form: () => 'c8s2' },
      { target: { area: 'S', page: 3, dist: 40, windows: 9 } },
    ),
    'S 区',
  );
});

test('gather M3 descriptor：install 走 net.install，configure/pause 可安全调用', () => {
  const src = fs.readFileSync(
    new URL('../extension/src/feats/kvk/kvk-gather/index.js', import.meta.url),
    'utf8',
  );
  // M3 真实链路拆到 engine.js；index 只做装配，不直接发包
  assert.ok(!/sendGuarded|net\.send|march\.attack|speedUp\(/.test(src));
  assert.ok(src.includes("from './engine.js'"));
  const spec = getGatherSpec();
  const net = { install: () => true };
  assert.equal(spec.install({ net }), true);
  assert.doesNotThrow(() => {
    spec.configure({});
    spec.pause();
  });
});
