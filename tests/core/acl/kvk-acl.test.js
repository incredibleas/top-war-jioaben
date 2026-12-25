// KVK 只读 ACL 投影的离线单测：
//   ① 纯函数：形态位判定 / 赛季分段与过滤 / 星级档解析 / 表前缀选择；
//   ② 投影：三形态（C4/C8/C8S2）与 GameTools 兜底、表前缀主路与降级、赛季 id、kvk_data_config 只读浅拷贝、
//      kvkWBAN / openStatus / rewardOpen / 星档 / ServerTime / SystemZeroTime / 体力 / 采集预设 / 服号；
//   ③ 符号缺失或抛错一律保守降级、不冒泡、不改写游戏数据。
// 符号桩法同 tests/core/acl/coin-machine-free.test.js：__require 桩 + reprobe() 前后清探针缓存。
import { test } from 'node:test';
import assert from 'node:assert/strict';

// ── 浏览器全局最小桩（模块加载期需要，函数体不触碰）─────────────────────
globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '', reload() {} },
  document: {},
};
globalThis.document = globalThis.document || {
  createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  head: { appendChild() {} },
  body: { appendChild() {} },
  addEventListener() {},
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

const {
  kvk,
  judgeKVK,
  formFromServerType,
  formLabel,
  sliceSeasonConfig,
  filterSeasonRows,
  parseStarConfig,
  starNumFrom,
  chooseTablePrefix,
} = await import('../../../extension/src/core/acl/kvk.js');
const { reprobe } = await import('../../../extension/src/core/acl-engine.js');

/**
 * 挂 __require 桩执行 fn，前后清探针缓存。
 * @param {object} opt 桩配置（省略则 DataCenter 默认在场、无游戏模块）
 * @param {Function} fn 待测调用
 * @returns {*} fn 返回值
 */
function withStub(opt, fn) {
  const o = opt || {};
  const modules = {};
  if (!o.noDataCenter) {
    modules.DataCenter = {
      DATA: {
        ServerTime: o.serverTime == null ? 1000 : o.serverTime,
        UserData: o.user === undefined ? {} : o.user,
      },
    };
  }
  if (o.table) modules.TableManager = { TABLE: o.table };
  if (o.tableName) modules.TableName = { TableName: o.tableName };
  modules.GameDefine =
    o.gameDefine === undefined ? { EnergyType: { Action: 1, SPECIAL_RESOURCE: 10 } } : o.gameDefine;
  Object.assign(modules, o.modules || {});
  reprobe();
  globalThis.__require = (name) => modules[name] || null;
  try {
    return fn();
  } finally {
    delete globalThis.__require;
    reprobe();
  }
}

/**
 * 配置表最小桩：按 `${表名}|${id}` 或 `id` 查行，记录调用表名。
 * @param {Object<string, *>} byKey 行映射（可为对象或整表数组）
 */
function makeTable(byKey) {
  const calls = { row: [], rows: [] };
  return {
    calls,
    TABLE: {
      getTableDataById(tn, id) {
        calls.row.push([tn, id]);
        const hit = byKey[tn + '|' + id];
        return hit !== undefined ? hit : byKey[id] || null;
      },
      getTableGroupArray(tn) {
        calls.rows.push(tn);
        const hit = byKey[tn];
        return Array.isArray(hit) ? hit : [];
      },
    },
  };
}

// ── 纯函数 ─────────────────────────────────────────────────────────────

test('纯函数：judgeKVK / formFromServerType / formLabel', () => {
  assert.equal(judgeKVK(8, 8), true);
  assert.equal(judgeKVK(4, 4), true);
  assert.equal(judgeKVK(6, 6), true);
  assert.equal(judgeKVK(8, 4), false);
  assert.equal(judgeKVK(4, 8), false);
  assert.equal(judgeKVK(8, null), false);
  assert.equal(judgeKVK(8, 'x'), false);

  assert.equal(formFromServerType(8), 'c4');
  assert.equal(formFromServerType('8'), 'c4');
  assert.equal(formFromServerType(4), 'c8');
  assert.equal(formFromServerType(6), 'c8s2');
  assert.equal(formFromServerType(0), '');
  assert.equal(formFromServerType(null), '');

  assert.equal(formLabel('c4'), '曙光四国');
  assert.equal(formLabel('c8'), '永恒八国');
  assert.equal(formLabel('c8s2'), '曙光八国 S2');
  assert.equal(formLabel(''), '');
  assert.equal(formLabel('nope'), '');
});

test('纯函数：sliceSeasonConfig / filterSeasonRows', () => {
  assert.equal(sliceSeasonConfig('a;b;c', 0), 'a');
  assert.equal(sliceSeasonConfig('a;b;c', 1), 'b');
  assert.equal(sliceSeasonConfig('a;b;c', '2'), 'c');
  assert.equal(sliceSeasonConfig('a;b;c', 5), 'a');
  assert.equal(sliceSeasonConfig('a;;c', 1), 'a');
  assert.equal(sliceSeasonConfig('only', 3), 'only');
  assert.equal(sliceSeasonConfig(null, 0), '');
  assert.equal(sliceSeasonConfig('', 0), '');

  const rows = [
    { season_id: 1, id: 'a' },
    { season_id: '1', id: 'b' },
    { season_id: 2, id: 'c' },
    null,
    { id: 'd' },
  ];
  assert.deepEqual(filterSeasonRows(rows, 1), [{ season_id: 1, id: 'a' }]);
  assert.deepEqual(filterSeasonRows(rows, '1'), [{ season_id: '1', id: 'b' }]);
  assert.deepEqual(filterSeasonRows(null, 1), []);
  assert.deepEqual(filterSeasonRows({ length: 1 }, 1), []);
});

test('纯函数：parseStarConfig / starNumFrom（默认档与畸形段保序）', () => {
  const cfg = parseStarConfig(kvk.KVK_STAR_DEFAULT);
  assert.deepEqual(cfg, [
    { min: 1, max: 20 },
    { min: 21, max: 40 },
    { min: 41, max: 60 },
    { min: 61, max: 80 },
    { min: 81, max: 100 },
  ]);
  assert.equal(starNumFrom(cfg, 1), 1);
  assert.equal(starNumFrom(cfg, 20), 1);
  assert.equal(starNumFrom(cfg, 21), 2);
  assert.equal(starNumFrom(cfg, 40), 2);
  assert.equal(starNumFrom(cfg, 41), 3);
  assert.equal(starNumFrom(cfg, 81), 5);
  assert.equal(starNumFrom(cfg, 100), 5);
  assert.equal(starNumFrom(cfg, 101), 1);
  assert.equal(starNumFrom(cfg, NaN), 1);
  assert.equal(starNumFrom(null, 10), 1);

  // 畸形段不跳过，保持下标与游戏段序一致
  const bad = parseStarConfig('x|2,21,40');
  assert.ok(Number.isNaN(bad[0].min));
  assert.equal(starNumFrom(bad, 25), 2);
  assert.deepEqual(parseStarConfig(null), []);
  assert.deepEqual(parseStarConfig(''), []);
});

test('纯函数：chooseTablePrefix（三形态优先、全不可判定按形态兜底、默认 er_）', () => {
  assert.equal(chooseTablePrefix({ c4: true, c8: true, c8s2: true }), 'fr_');
  assert.equal(chooseTablePrefix({ c4: false, c8: true, c8s2: true }), '');
  assert.equal(chooseTablePrefix({ c4: false, c8: false, c8s2: true }), 'er_');
  assert.equal(chooseTablePrefix({ c4: false, c8: false, c8s2: false }), 'er_');
  assert.equal(chooseTablePrefix({ c4: null, c8: null, c8s2: null, form: 'c4' }), 'fr_');
  assert.equal(chooseTablePrefix({ c4: null, c8: null, c8s2: null, form: 'c8' }), '');
  assert.equal(chooseTablePrefix({ c4: null, c8: null, c8s2: null, form: 'c8s2' }), 'er_');
  assert.equal(chooseTablePrefix({ c4: null, c8: false, c8s2: null, form: 'c4' }), 'er_');
  assert.equal(chooseTablePrefix(null), 'er_');
});

// ── 形态与赛季期判定 ───────────────────────────────────────────────────

test('形态：三形态 serverType 投影与 UserData 优先于 GameTools', () => {
  const c4 = withStub({ user: { eightServerType: 8 } }, () => ({
    form: kvk.form(),
    name: kvk.formName(),
    kind: kvk.kind(),
    isKVK: kvk.isKVK(),
    isC4: kvk.isC4(),
    isC8: kvk.isC8(),
    isC8S2: kvk.isC8S2(),
    t: kvk.eightServerType(),
  }));
  assert.deepEqual(c4, {
    form: 'c4',
    name: '曙光四国',
    kind: 'kvk_c4',
    isKVK: true,
    isC4: true,
    isC8: false,
    isC8S2: false,
    t: 8,
  });

  const c8 = withStub({ user: { eightServerType: 4 } }, () => ({
    form: kvk.form(),
    name: kvk.formName(),
    kind: kvk.kind(),
    isKVK: kvk.isKVK(),
    isC8: kvk.isC8(),
  }));
  assert.deepEqual(c8, {
    form: 'c8',
    name: '永恒八国',
    kind: 'kvk_c8',
    isKVK: true,
    isC8: true,
  });

  const c8s2 = withStub({ user: { eightServerType: 6 } }, () => ({
    form: kvk.form(),
    name: kvk.formName(),
    kind: kvk.kind(),
    isKVK: kvk.isKVK(),
    isC8S2: kvk.isC8S2(),
  }));
  assert.deepEqual(c8s2, {
    form: 'c8s2',
    name: '曙光八国 S2',
    kind: 'kvk_c8s2',
    isKVK: true,
    isC8S2: true,
  });

  const nonKvk = withStub({ user: { eightServerType: 0 } }, () => ({
    form: kvk.form(),
    name: kvk.formName(),
    kind: kvk.kind(),
    isKVK: kvk.isKVK(),
    t: kvk.eightServerType(),
  }));
  assert.deepEqual(nonKvk, { form: '', name: '', kind: '', isKVK: false, t: 0 });

  // UserData 有形态位时优先，不被 GameTools 反口覆盖
  const userWins = withStub(
    {
      user: { eightServerType: 8 },
      modules: { GameTools: { default: { isC8: () => true, isKVK: () => true } } },
    },
    () => ({ form: kvk.form(), isC8: kvk.isC8(), isC4: kvk.isC4() }),
  );
  assert.deepEqual(userWins, { form: 'c4', isC8: false, isC4: true });

  // 无形态位时退回 GameTools
  const fallback = withStub(
    { user: {}, modules: { GameTools: { default: { isC4: () => true, isKVK: () => true } } } },
    () => ({ form: kvk.form(), isKVK: kvk.isKVK(), t: kvk.eightServerType() }),
  );
  assert.deepEqual(fallback, { form: 'c4', isKVK: true, t: 0 });
});

test('形态：符号缺失/抛错保守降级（isKVK false、不冒泡）', () => {
  const none = withStub({ user: null, noDataCenter: true }, () => ({
    form: kvk.form(),
    isKVK: kvk.isKVK(),
    kind: kvk.kind(),
    t: kvk.eightServerType(),
  }));
  assert.deepEqual(none, { form: '', isKVK: false, kind: '', t: 0 });

  const throwing = withStub(
    {
      user: {},
      modules: {
        GameTools: {
          default: {
            isKVK() {
              throw new Error('boom');
            },
            isC4() {
              throw new Error('boom');
            },
          },
        },
      },
    },
    () => ({ form: kvk.form(), isKVK: kvk.isKVK() }),
  );
  assert.deepEqual(throwing, { form: '', isKVK: false });
});

test('开放位：KVKTools 主路优先，缺位时 CrossUtils || SeasonMatchController 兜底，不可判定不冒充 false', () => {
  const main = withStub(
    {
      modules: {
        KVKTools: {
          default: {
            isC4Open: () => true,
            isC8Open: () => false,
            isC8S2Open: () => false,
          },
        },
      },
    },
    () => ({
      c4: kvk.isC4Open(),
      c8: kvk.isC8Open(),
      c8s2: kvk.isC8S2Open(),
      prefix: kvk.tablePrefix(),
    }),
  );
  assert.deepEqual(main, { c4: true, c8: false, c8s2: false, prefix: 'fr_' });

  const seasonFallback = withStub(
    {
      modules: {
        KVKTools: {
          default: {
            isC4Open: () => undefined,
            isC8Open: () => null,
            isC8S2Open: () => false,
          },
        },
        CrossUtils: { default: { isC4Open: () => false } },
        SeasonMatchController: {
          SeasonMatchController: {
            getInstance: () => ({ isC4Marching: () => true }),
          },
        },
      },
    },
    () => ({ c4: kvk.isC4Open(), prefix: kvk.tablePrefix() }),
  );
  assert.deepEqual(seasonFallback, { c4: true, prefix: 'fr_' });

  // 三形态开启位全不可判定 → 按形态位兜底前缀
  const undecided = withStub({ user: { eightServerType: 4 } }, () => ({
    c4: kvk.isC4Open(),
    c8: kvk.isC8Open(),
    c8s2: kvk.isC8S2Open(),
    prefix: kvk.tablePrefix(),
  }));
  assert.deepEqual(undecided, { c4: false, c8: false, c8s2: false, prefix: '' });

  const undeclaredC8S2 = withStub({ user: { eightServerType: 6 } }, () => kvk.tablePrefix());
  assert.equal(undeclaredC8S2, 'er_');

  const throwing = withStub(
    {
      user: { eightServerType: 8 },
      modules: {
        KVKTools: {
          default: {
            isC4Open() {
              throw new Error('boom');
            },
          },
        },
        CrossUtils: {
          default: {
            isC4Open() {
              throw new Error('boom');
            },
          },
        },
      },
    },
    () => ({ c4: kvk.isC4Open(), prefix: kvk.tablePrefix() }),
  );
  assert.deepEqual(throwing, { c4: false, prefix: 'fr_' });
});

// ── 配置表读取（只读） ─────────────────────────────────────────────────

test('表名与查表：三形态前缀、只读调用、降级', () => {
  const table = makeTable({
    'fr_kvk_data_config|1': { id: 1, value: 'v' },
    'kvk_data_config|1': { id: 1, value: 'v' },
    'er_kvk_data_config|1': { id: 1, value: 'v' },
  });
  const rowsMap = { fr_kvk_data_config: [{ id: 1 }] };
  table.TABLE.getTableGroupArray = (tn) => {
    table.calls.rows.push(tn);
    return rowsMap[tn] || [];
  };

  const c4 = withStub(
    { table: table.TABLE, modules: { KVKTools: { default: { isC4Open: () => true } } } },
    () => ({
      prefix: kvk.tablePrefix(),
      name: kvk.tableName('kvk_data_config'),
      empty: kvk.tableName(''),
      row: kvk.tableRow('kvk_data_config', 1),
      rows: kvk.tableRows('kvk_data_config'),
    }),
  );
  assert.equal(c4.prefix, 'fr_');
  assert.equal(c4.name, 'fr_kvk_data_config');
  assert.equal(c4.empty, '');
  assert.deepEqual(c4.row, { id: 1, value: 'v' });
  assert.deepEqual(c4.rows, [{ id: 1 }]);
  assert.deepEqual(table.calls.row.at(-1), ['fr_kvk_data_config', '1']);
  assert.equal(table.calls.rows.at(-1), 'fr_kvk_data_config');

  const c8 = withStub(
    { table: table.TABLE, modules: { KVKTools: { default: { isC8Open: () => true } } } },
    () => ({ name: kvk.tableName('kvk_data_config'), row: kvk.tableRow('kvk_data_config', 1) }),
  );
  assert.equal(c8.name, 'kvk_data_config');
  assert.deepEqual(c8.row, { id: 1, value: 'v' });
  assert.deepEqual(table.calls.row.at(-1), ['kvk_data_config', '1']);

  const c8s2 = withStub(
    { table: table.TABLE, modules: { KVKTools: { default: { isC8S2Open: () => true } } } },
    () => ({ name: kvk.tableName('kvk_data_config'), row: kvk.tableRow('kvk_data_config', 1) }),
  );
  assert.equal(c8s2.name, 'er_kvk_data_config');
  assert.deepEqual(c8s2.row, { id: 1, value: 'v' });
  assert.deepEqual(table.calls.row.at(-1), ['er_kvk_data_config', '1']);

  // 表未就绪降级
  const down = withStub({}, () => ({
    row: kvk.tableRow('kvk_data_config', 1),
    rows: kvk.tableRows('kvk_data_config'),
  }));
  assert.deepEqual(down, { row: null, rows: [] });

  // 查表抛错降级
  const boom = withStub(
    {
      table: {
        getTableDataById() {
          throw new Error('boom');
        },
        getTableGroupArray() {
          throw new Error('boom');
        },
      },
    },
    () => ({
      row: kvk.tableRow('kvk_data_config', 1),
      rows: kvk.tableRows('kvk_data_config'),
    }),
  );
  assert.deepEqual(boom, { row: null, rows: [] });
});

test('seasonId：SeasonMatch 优先 → 总控实例兜底 → 0', () => {
  const fromSeason = withStub(
    {
      modules: {
        SeasonMatchController: {
          SeasonMatchController: { getInstance: () => ({ seasonData: { seasonId: 3 } }) },
        },
        NEightCountryController: {
          NEightCountryController: { instance: { KvkData: { info: { season: 9 } } } },
        },
      },
    },
    () => kvk.seasonId(),
  );
  assert.equal(fromSeason, 3);

  const fromCtrl = withStub(
    {
      modules: {
        SeasonMatchController: {
          SeasonMatchController: { getInstance: () => ({ seasonData: {} }) },
        },
        NEightCountryController: {
          NEightCountryController: { instance: { KvkData: { info: { season: 9 } } } },
        },
      },
    },
    () => kvk.seasonId(),
  );
  assert.equal(fromCtrl, 9);

  // 门面未注入时兜底真实控制器 EightCountryController.Instance
  const fromReal = withStub(
    {
      modules: {
        NEightCountryController: { NEightCountryController: { instance: null } },
        EightCountryController: { default: { Instance: { KvkData: { info: { season: 7 } } } } },
      },
    },
    () => kvk.seasonId(),
  );
  assert.equal(fromReal, 7);

  const none = withStub({}, () => kvk.seasonId());
  assert.equal(none, 0);

  const throwing = withStub(
    {
      modules: {
        SeasonMatchController: {
          SeasonMatchController: {
            getInstance() {
              throw new Error('boom');
            },
          },
        },
      },
    },
    () => kvk.seasonId(),
  );
  assert.equal(throwing, 0);
});

test('kvk_data_config：按赛季切片、浅拷贝不改原行、过滤与空行降级', () => {
  const row = { id: 130137, season_id: 1, value: 'seg0;seg1;seg2' };
  const table = makeTable({
    'fr_kvk_data_config|130137': row,
    'fr_kvk_data_config|910032': { id: 910032, value: '1,1,20;9,1,10' },
    'fr_kvk_data_config|empty': { id: 'empty', value: '' },
  });
  const opt = {
    user: { eightServerType: 8 },
    table: table.TABLE,
    modules: {
      KVKTools: { default: { isC4Open: () => true } },
      SeasonMatchController: {
        SeasonMatchController: { getInstance: () => ({ seasonData: { seasonId: 1 } }) },
      },
    },
  };

  const out = withStub(opt, () => ({
    sliced: kvk.dataConfig(130137),
    value: kvk.dataConfigValue(130137),
    empty: kvk.dataConfig('empty'),
    missing: kvk.dataConfig(999),
    missingValue: kvk.dataConfigValue(999),
    star: kvk.starConfig(),
    starNum: kvk.starNum(10),
  }));
  assert.deepEqual(out.sliced, { id: 130137, season_id: 1, value: 'seg1' });
  assert.equal(out.value, 'seg1');
  assert.equal(out.empty, null);
  assert.equal(out.missing, null);
  assert.equal(out.missingValue, '');
  assert.deepEqual(out.star, [{ min: 1, max: 10 }]);
  assert.equal(out.starNum, 1);
  // 游戏原表行绝不被切片写回
  assert.equal(row.value, 'seg0;seg1;seg2');

  const filtered = withStub(
    {
      modules: {
        SeasonMatchController: {
          SeasonMatchController: { getInstance: () => ({ seasonData: { seasonId: 2 } }) },
        },
      },
    },
    () =>
      kvk.dataConfigRows([
        { season_id: 1, id: 'a' },
        { season_id: 2, id: 'b' },
        { season_id: '2', id: 'c' },
      ]),
  );
  assert.deepEqual(filtered, [{ season_id: 2, id: 'b' }]);
});

test('星级档：910032 读不到退回默认串', () => {
  const out = withStub({}, () => ({
    cfg: kvk.starConfig(),
    n1: kvk.starNum(20),
    n2: kvk.starNum(21),
    n5: kvk.starNum(81),
    nOut: kvk.starNum(101),
  }));
  assert.equal(out.cfg.length, 5);
  assert.equal(out.n1, 1);
  assert.equal(out.n2, 2);
  assert.equal(out.n5, 5);
  assert.equal(out.nOut, 1);
});

// ── 玩家只读态 ─────────────────────────────────────────────────────────

test('kvkWBAN：getter / 下划线兜底 / 缺失 0', () => {
  assert.equal(
    withStub({ user: { kvkWBAN: 2 } }, () => kvk.kvkWBAN()),
    2,
  );
  assert.equal(
    withStub({ user: { _kvkWBAN: 5 } }, () => kvk.kvkWBAN()),
    5,
  );
  assert.equal(
    withStub({ user: {} }, () => kvk.kvkWBAN()),
    0,
  );
  assert.equal(
    withStub({ noDataCenter: true }, () => kvk.kvkWBAN()),
    0,
  );
});

test('kvkWBANOptional：保留真实 0 / 主字段优先 / 空白兜底 / 非法与缺失回 null', () => {
  assert.equal(
    withStub({ user: { kvkWBAN: 0, _kvkWBAN: 7 } }, () => kvk.kvkWBANOptional()),
    0,
  );
  assert.equal(
    withStub({ user: { kvkWBAN: 2, _kvkWBAN: 5 } }, () => kvk.kvkWBANOptional()),
    2,
  );
  assert.equal(
    withStub({ user: { kvkWBAN: '', _kvkWBAN: 5 } }, () => kvk.kvkWBANOptional()),
    5,
  );
  assert.equal(
    withStub({ user: { kvkWBAN: '   ', _kvkWBAN: 4 } }, () => kvk.kvkWBANOptional()),
    4,
  );
  assert.equal(
    withStub({ user: { _kvkWBAN: 0 } }, () => kvk.kvkWBANOptional()),
    0,
  );
  assert.equal(
    withStub({ user: {} }, () => kvk.kvkWBANOptional()),
    null,
  );
  assert.equal(
    withStub({ user: { kvkWBAN: -1, _kvkWBAN: 3 } }, () => kvk.kvkWBANOptional()),
    null,
  );
  assert.equal(
    withStub({ user: { kvkWBAN: NaN, _kvkWBAN: 3 } }, () => kvk.kvkWBANOptional()),
    null,
  );
  assert.equal(
    withStub({ user: { kvkWBAN: Infinity } }, () => kvk.kvkWBANOptional()),
    null,
  );
  assert.equal(
    withStub({ user: { kvkWBAN: 'abc' } }, () => kvk.kvkWBANOptional()),
    null,
  );
  assert.equal(
    withStub({ user: { kvkWBAN: '3' } }, () => kvk.kvkWBANOptional()),
    3,
  );
  assert.equal(
    withStub({ noDataCenter: true }, () => kvk.kvkWBANOptional()),
    null,
  );
});

test('openStatus / rewardOpen：GameTools 主路 → 控制器兜底 → -1', () => {
  const main = withStub(
    { modules: { GameTools: { default: { getKVKOpenStatus: () => 6 } } } },
    () => ({ s: kvk.openStatus(), r: kvk.rewardOpen() }),
  );
  assert.deepEqual(main, { s: 6, r: true });

  const low = withStub(
    { modules: { GameTools: { default: { getKVKOpenStatus: () => 5 } } } },
    () => ({ s: kvk.openStatus(), r: kvk.rewardOpen() }),
  );
  assert.deepEqual(low, { s: 5, r: false });

  const ctrl = withStub(
    {
      modules: {
        NEightCountryController: { NEightCountryController: { instance: { openStaus: 6 } } },
      },
    },
    () => ({ s: kvk.openStatus(), r: kvk.rewardOpen() }),
  );
  assert.deepEqual(ctrl, { s: 6, r: true });

  const ctrlUnder = withStub(
    {
      modules: {
        NEightCountryController: { NEightCountryController: { instance: { _openStaus: 1 } } },
      },
    },
    () => ({ s: kvk.openStatus(), r: kvk.rewardOpen() }),
  );
  assert.deepEqual(ctrlUnder, { s: 1, r: false });

  const real = withStub(
    {
      modules: {
        NEightCountryController: { NEightCountryController: { instance: null } },
        EightCountryController: { default: { Instance: { openStaus: 6 } } },
      },
    },
    () => kvk.openStatus(),
  );
  assert.equal(real, 6);

  const none = withStub({}, () => ({ s: kvk.openStatus(), r: kvk.rewardOpen() }));
  assert.deepEqual(none, { s: -1, r: false });

  const throwing = withStub(
    {
      modules: {
        GameTools: {
          default: {
            getKVKOpenStatus() {
              throw new Error('boom');
            },
          },
        },
      },
    },
    () => kvk.openStatus(),
  );
  assert.equal(throwing, -1);
});

test('serverTime / systemZeroTime：纯读推进不回写游戏字段', () => {
  const t0 = withStub({ serverTime: 2000, user: { _systemZeroTime: 0 } }, () => ({
    st: kvk.serverTime(),
    zt: kvk.systemZeroTime(),
  }));
  assert.deepEqual(t0, { st: 2000, zt: 0 });

  const user = { _systemZeroTime: 1000 };
  const advanced = withStub({ serverTime: 87400, user }, () => kvk.systemZeroTime());
  assert.equal(advanced, 1000 + 86400);
  assert.equal(user._systemZeroTime, 1000);

  const notYet = withStub({ serverTime: 87399, user: { _systemZeroTime: 1000 } }, () =>
    kvk.systemZeroTime(),
  );
  assert.equal(notYet, 1000);

  const fallback = withStub({ serverTime: 88000, user: { SystemZeroTime: 1600 } }, () =>
    kvk.systemZeroTime(),
  );
  assert.equal(fallback, 1600 + 86400);

  const none = withStub({ noDataCenter: true }, () => ({
    st: kvk.serverTime(),
    zt: kvk.systemZeroTime(),
  }));
  assert.deepEqual(none, { st: 0, zt: 0 });
});

test('energyType / energy：枚举按名取值、固定数值直通、异常降级', () => {
  const seen = [];
  const user = {
    getEnergy(t) {
      seen.push(t);
      return { Point: 5, PointMax: 10, NextPointRecoverTime: 30 };
    },
  };
  const named = withStub({ user }, () => ({
    t: kvk.energyType('Action'),
    fixed: kvk.energyType(7),
    badNum: kvk.energyType(NaN),
    unknown: kvk.energyType('Nope'),
    e: kvk.energy('Action'),
    eFixed: kvk.energy(7),
  }));
  assert.equal(named.t, 1);
  assert.equal(named.fixed, 7);
  assert.equal(named.badNum, null);
  assert.equal(named.unknown, null);
  assert.deepEqual(named.e, { point: 5, pointMax: 10, nextRecoverSec: 30 });
  assert.deepEqual(named.eFixed, { point: 5, pointMax: 10, nextRecoverSec: 30 });
  assert.deepEqual(seen, [1, 7]);

  const noType = withStub({ user, gameDefine: {} }, () => ({
    t: kvk.energyType('Action'),
    e: kvk.energy('Action'),
  }));
  assert.deepEqual(noType, { t: null, e: null });

  const throwing = withStub(
    {
      user: {
        getEnergy() {
          throw new Error('boom');
        },
      },
    },
    () => kvk.energy(1),
  );
  assert.equal(throwing, null);

  const noEnergy = withStub({ user: {} }, () => kvk.energy(1));
  assert.equal(noEnergy, null);
});

test('useGatherMarch / serverId / originServerId：取值与缺失降级', () => {
  const preset = withStub(
    { modules: { PresetMarchController: { default: { instance: { useGatherMarch: 10 } } } } },
    () => kvk.useGatherMarch(),
  );
  assert.equal(preset, 10);
  assert.equal(
    withStub({}, () => kvk.useGatherMarch()),
    0,
  );

  const ids = withStub({ user: { ServerId: 4336, OriginServerId: 4001 } }, () => ({
    s: kvk.serverId(),
    o: kvk.originServerId(),
  }));
  assert.deepEqual(ids, { s: 4336, o: 4001 });

  const under = withStub({ user: { _serverId: 11, _originServerId: 12 } }, () => ({
    s: kvk.serverId(),
    o: kvk.originServerId(),
  }));
  assert.deepEqual(under, { s: 11, o: 12 });

  const none = withStub({ noDataCenter: true }, () => ({
    s: kvk.serverId(),
    o: kvk.originServerId(),
  }));
  assert.deepEqual(none, { s: 0, o: 0 });
});

// ── M3：资源区 / 加速道具 / 自身位置 / 1341 ───────────────────────────

const {
  parseSpeedItems,
  parseRssTypeLimit,
  hasRssTypeLimit,
  districtState,
  arkResourceRows,
  resolveDistrictRow,
} = await import('../../../extension/src/core/acl/kvk.js');

test('纯函数：parseSpeedItems 解析 140005 道具池（保留顺序/去重/过滤非法）', () => {
  assert.deepEqual(parseSpeedItems('5200044|5200045'), [
    { type: 1, id: 5200044 },
    { type: 1, id: 5200045 },
  ]);
  assert.deepEqual(parseSpeedItems(' 6200035 | 6200035 | x | -1 | 0 | 1.5 | 6200036 '), [
    { type: 1, id: 6200035 },
    { type: 1, id: 6200036 },
  ]);
  assert.deepEqual(parseSpeedItems(''), []);
  assert.deepEqual(parseSpeedItems(null), []);
  assert.deepEqual(parseSpeedItems(undefined), []);
  assert.deepEqual(parseSpeedItems('|'), []);
});

test('纯函数：parseRssTypeLimit / hasRssTypeLimit（1341 资源类型限制）', () => {
  assert.deepEqual(parseRssTypeLimit('1|5|7'), [1, 5, 7]);
  assert.deepEqual(parseRssTypeLimit(' 7 | x | 7 | 20 '), [7, 20]);
  assert.deepEqual(parseRssTypeLimit(''), []);
  assert.deepEqual(parseRssTypeLimit(null), []);
  assert.equal(hasRssTypeLimit('1|5|7', 1), true);
  assert.equal(hasRssTypeLimit('1|5|7', '7'), true);
  assert.equal(hasRssTypeLimit('1|5|7', 20), false);
  assert.equal(hasRssTypeLimit('', 1), false);
  assert.equal(hasRssTypeLimit('1|5|7', null), false);
  assert.equal(hasRssTypeLimit('1|5|7', true), false);
});

test('纯函数：districtState 状态机（未到首开/开放/关闭/循环）与 fail-closed', () => {
  const row = { first_open: 100, open_time: 1000, close_time: 2000 };
  assert.deepEqual(districtState(row, 500, 599), { state: 0, leastTime: 1 });
  assert.deepEqual(districtState(row, 500, 600), { state: 1, leastTime: 1000 });
  assert.deepEqual(districtState(row, 500, 1599), { state: 1, leastTime: 1 });
  assert.deepEqual(districtState(row, 500, 1600), { state: 0, leastTime: 2000 });
  assert.deepEqual(districtState(row, 500, 3599), { state: 0, leastTime: 1 });
  assert.deepEqual(districtState(row, 500, 3600), { state: 1, leastTime: 1000 });
  assert.deepEqual(districtState(row, 500, 4000), { state: 1, leastTime: 600 });

  assert.equal(districtState(null, 500, 600), null);
  assert.equal(districtState(row, null, 600), null);
  assert.equal(districtState(row, undefined, 600), null);
  assert.equal(districtState(row, 500, null), null);
  assert.equal(districtState({ first_open: 100, open_time: 0, close_time: 0 }, 500, 600), null);
  assert.equal(districtState({ first_open: 100, open_time: -1, close_time: 2 }, 500, 600), null);
  assert.equal(districtState({ first_open: 100, open_time: 1 }, 500, 600), null);
  assert.equal(districtState({ first_open: 'x', open_time: 1, close_time: 1 }, 500, 600), null);
  assert.equal(districtState(row, 500, NaN), null);
});

test('纯函数：arkResourceRows 严格 season/type2；resolveDistrictRow 唯一匹配 fail-closed', () => {
  const rows = [
    {
      season_id: 2,
      type: 2,
      target_id: 21,
      district_refresh_arena: 21,
      first_open: 1,
      open_time: 1,
      close_time: 1,
    },
    { season_id: '2', type: 2, target_id: 22 },
    { season_id: 2, type: 1, target_id: 23 },
    null,
  ];
  assert.deepEqual(arkResourceRows(rows, 2), [rows[0]]);
  assert.deepEqual(arkResourceRows(rows, '2'), [rows[1]]);
  assert.deepEqual(arkResourceRows(rows, null), []);
  assert.deepEqual(arkResourceRows('bad', 2), []);

  const districts = [
    { season_id: 2, id: 20, district_refresh_arena: 21, first_open: 1 },
    { season_id: 2, id: 21, district_refresh_arena: 21, first_open: 2 },
    { season_id: 2, id: 22, district_refresh_arena: 23, open_time: 1 },
    { season_id: 3, id: 23, district_refresh_arena: 23, open_time: 1 },
  ];
  assert.equal(resolveDistrictRow(districts, 21, 2), null, '重复歧义 fail-closed');
  assert.equal(resolveDistrictRow(districts, '23', 2), districts[2]);
  assert.equal(resolveDistrictRow(districts, 23, 3), districts[3]);
  assert.equal(resolveDistrictRow(districts, 99, 2), null);
  assert.equal(resolveDistrictRow(districts, '', 2), null);
  assert.equal(resolveDistrictRow(null, 23, 2), null);
  assert.equal(resolveDistrictRow(districts, 23, null), null);
});

test('运行时：kvkSpeedItems 按形态表名与赛季切片读取 140005', () => {
  const table = {
    'fr_kvk_data_config|140005': { id: 140005, value: '5200044|5200045;5200050|5200051' },
  };
  const c4 = withStub(
    { user: { eightServerType: 8 }, serverTime: 500, table: makeTable(table).TABLE },
    () => ({ items: kvk.kvkSpeedItems(), value: kvk.dataConfigValue(140005) }),
  );
  assert.deepEqual(c4.items, [
    { type: 1, id: 5200044 },
    { type: 1, id: 5200045 },
  ]);

  const c8 = withStub(
    {
      user: { eightServerType: 4 },
      table: makeTable({ 'kvk_data_config|140005': { id: 140005, value: '6200035|6200036' } })
        .TABLE,
    },
    () => kvk.kvkSpeedItems(),
  );
  assert.deepEqual(c8, [
    { type: 1, id: 6200035 },
    { type: 1, id: 6200036 },
  ]);

  const missing = withStub({ user: { eightServerType: 8 }, table: makeTable({}).TABLE }, () =>
    kvk.kvkSpeedItems(),
  );
  assert.deepEqual(missing, []);
});

test('运行时：1341 列表/限制、isOriginServer、selfPos', () => {
  const table = makeTable({
    'DATACONFIG|1341': { id: 1341, value: '1|5|7' },
  }).TABLE;
  const r = withStub(
    { user: { eightServerType: 8, ServerId: 4336, OriginServerId: 4336 }, table },
    () => ({
      list: kvk.rssTypeLimitList(),
      yes: kvk.rssTypeLimited(5),
      no: kvk.rssTypeLimited(20),
      origin: kvk.isOriginServer(),
    }),
  );
  assert.deepEqual(r, { list: [1, 5, 7], yes: true, no: false, origin: true });

  const notOrigin = withStub({ user: { ServerId: 4336, OriginServerId: 4001 }, table }, () =>
    kvk.isOriginServer(),
  );
  assert.equal(notOrigin, false);
  const noOrigin = withStub({ user: { ServerId: 4336 }, table }, () => kvk.isOriginServer());
  assert.equal(noOrigin, false);
  const noTable = withStub({ user: { eightServerType: 8 }, table: makeTable({}).TABLE }, () => ({
    list: kvk.rssTypeLimitList(),
    limited: kvk.rssTypeLimited(1),
  }));
  assert.deepEqual(noTable, { list: [], limited: false });

  const pos = withStub({ user: { WorldCoord: { x: 572, y: 572 } } }, () => kvk.selfPos());
  assert.deepEqual(pos, { x: 572, y: 572 });
  const badPos = withStub({ user: { WorldCoord: { x: 'x', y: 2 } } }, () => kvk.selfPos());
  assert.equal(badPos, null);
  const noPos = withStub({ user: {} }, () => kvk.selfPos());
  assert.equal(noPos, null);
  const noUserPos = withStub({ noDataCenter: true }, () => kvk.selfPos());
  assert.equal(noUserPos, null);
});

test('运行时：stage1 / districtRows / currentArkResourceRows / districtStateFor，缺 stage 或表 fail-closed', () => {
  const table = makeTable({
    fr_kvk_ark_resource: [
      { season_id: 2, type: 2, target_id: 21, page: 1 },
      { season_id: 2, type: 1, target_id: 99 },
    ],
    fr_kvk_district: [
      {
        season_id: 2,
        district_refresh_arena: 21,
        first_open: 100,
        open_time: 1000,
        close_time: 2000,
      },
    ],
  });
  const c4Stub = {
    eightServerType: 8,
    serverTime: 500,
  };
  const modules = {
    NEightCountryController: {
      default: { KvkData: { info: { season: 2, stages: [0, 500] } } },
    },
  };
  const ok = withStub(
    { user: { eightServerType: 8 }, serverTime: 600, table: table.TABLE, modules },
    () => ({
      s1: kvk.stage1(),
      rows: kvk.currentArkResourceRows().length,
      st: kvk.districtStateFor(21),
      miss: kvk.districtStateFor(99),
    }),
  );
  assert.equal(ok.s1, 500);
  assert.equal(ok.rows, 1);
  assert.deepEqual(ok.st, { state: 1, leastTime: 1000 });
  assert.equal(ok.miss, null);

  const noStage = withStub(
    {
      user: c4Stub,
      serverTime: 500,
      table: table.TABLE,
      modules: { NEightCountryController: { default: { KvkData: { info: { season: 2 } } } } },
    },
    () => ({ s1: kvk.stage1(), st: kvk.districtStateFor(21) }),
  );
  assert.deepEqual(noStage, { s1: null, st: null });

  const noTable = withStub(
    {
      user: c4Stub,
      serverTime: 500,
      table: makeTable({}).TABLE,
      modules,
    },
    () => ({
      rows: kvk.currentArkResourceRows(),
      districts: kvk.districtRows(),
      st: kvk.districtStateFor(21),
    }),
  );
  assert.deepEqual(noTable, { rows: [], districts: [], st: null });
});

test('纯函数与运行时：1029 雷神矿可见标记 rs 与 rsMinLevel（未加载 fail-closed）', () => {
  kvk.resetSearchHammerInfo();
  assert.equal(kvk.thorMineShowTag(), false);
  assert.equal(kvk.rsMinLevel(), 0);
  assert.equal(kvk.searchHammerInfo(), null);

  assert.deepEqual(kvk.parseSearchHammerInfo({ rs: true, rsMinLevel: 3 }), {
    rs: true,
    rsMinLevel: 3,
  });
  assert.deepEqual(kvk.parseSearchHammerInfo({ rs: 0, rsMinLevel: '5' }), {
    rs: false,
    rsMinLevel: 5,
  });
  assert.deepEqual(kvk.parseSearchHammerInfo({ rsMinLevel: -2 }), { rs: false, rsMinLevel: 0 });
  assert.equal(kvk.parseSearchHammerInfo(null), null);
  assert.equal(kvk.parseSearchHammerInfo([]), null);
  assert.equal(kvk.parseSearchHammerInfo('x'), null);

  assert.equal(kvk.setSearchHammerInfo(null), false);
  assert.equal(kvk.thorMineShowTag(), false);
  assert.equal(kvk.setSearchHammerInfo({ rs: true, rsMinLevel: 2 }), true);
  assert.equal(kvk.thorMineShowTag(), true);
  assert.equal(kvk.rsMinLevel(), 2);
  assert.deepEqual(kvk.searchHammerInfo(), { rs: true, rsMinLevel: 2 });
  // 浅拷贝：外部改写不回写内部状态
  kvk.searchHammerInfo().rs = false;
  assert.equal(kvk.thorMineShowTag(), true);
  // 非法入参不覆盖旧值
  kvk.setSearchHammerInfo('bad');
  assert.equal(kvk.thorMineShowTag(), true);
  kvk.resetSearchHammerInfo();
  assert.equal(kvk.thorMineShowTag(), false);
  assert.equal(kvk.rsMinLevel(), 0);
});
