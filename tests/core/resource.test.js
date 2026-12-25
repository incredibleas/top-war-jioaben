// core/resource.js 双轴映射单测（fieldGroupOf / familyOfFieldGroup）：
// 面板家族码（1 油/5 粮/7 金/16 雷神）与田组码 floor(itemId/100)（1 金/5 油/7 粮/16 雷神）
// 在金/油/粮三族完全错位，历史 bug：把面板码直接当组码扫 RESOURCE 表，「粮食」任务派兵去采了石油田
// （实录：family=5 → groupTypeFor(5,5) → 506 石油田，10001 采集实测 oila 涨、soil 不动）。
// 本测钉住两轴换算真值与往返一致性，防止再次把面板码当组码用。
// 纯函数无外部依赖（不触 l10n 表查询），module 顶层 import 安全。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { fieldGroupOf, familyOfFieldGroup, resource } from '../../extension/src/core/resource.js';

test('fieldGroupOf：面板家族码 → 田组码的真值表（金/油/粮三族错位）', () => {
  assert.equal(fieldGroupOf(1), 5, '面板石油 → 田组 5xx');
  assert.equal(fieldGroupOf(5), 7, '面板粮食 → 田组 7xx（曾错成 5xx=石油田）');
  assert.equal(fieldGroupOf(7), 1, '面板金矿 → 田组 1xx');
  assert.equal(fieldGroupOf(16), 16, '雷神两轴同号');
});

test('fieldGroupOf：未知/非法面板码回 0（调用方据此跳过发包，不误扫他族）', () => {
  assert.equal(fieldGroupOf(0), 0);
  assert.equal(fieldGroupOf(99), 0);
  assert.equal(fieldGroupOf(undefined), 0);
  assert.equal(fieldGroupOf('5'), 7, '字符串数字按 |0 归一');
});

test('familyOfFieldGroup：田组码 → 面板家族码的真值表（resourceMeta 反查口径）', () => {
  assert.equal(familyOfFieldGroup(5), 1, '506 石油田 → 面板石油 1');
  assert.equal(familyOfFieldGroup(7), 5, '706 粮食田 → 面板粮食 5');
  assert.equal(familyOfFieldGroup(1), 7, '106 金矿田 → 面板金矿 7');
  assert.equal(familyOfFieldGroup(16), 16, '雷神两轴同号');
  assert.equal(familyOfFieldGroup(15), 0, '遗迹田组 15 不是资源田组（不归属任何面板族）');
  assert.equal(familyOfFieldGroup(0), 0);
});

test('双向映射往返一致：四族往返回原值（单一真相自洽）', () => {
  for (const family of [1, 5, 7, 16]) {
    assert.equal(familyOfFieldGroup(fieldGroupOf(family)), family, `面板码 ${family} 往返`);
  }
  for (const group of [1, 5, 7, 16]) {
    assert.equal(fieldGroupOf(familyOfFieldGroup(group)), group, `田组码 ${group} 往返`);
  }
});

test('回归钉：粮食面板码 5 绝不能映射回田组 5（那正是石油田）', () => {
  assert.notEqual(fieldGroupOf(5), 5, '面板 5=粮食，田组 5=石油——历史 bug 的错位点');
  assert.notEqual(fieldGroupOf(1), 1, '面板 1=石油，田组 1=金矿');
  assert.notEqual(fieldGroupOf(7), 7, '面板 7=金矿，田组 7=粮食');
});

test('单例与具名导出同源（resource.fieldGroupOf === fieldGroupOf）', () => {
  assert.equal(resource.fieldGroupOf, fieldGroupOf);
  assert.equal(resource.familyOfFieldGroup, familyOfFieldGroup);
});

// ── M3：KVK 资源可见性 / resource_type 归族 / 雷神门 / 1341 最低等级门槛 ──
import {
  resourceTypeOfFamily,
  resourceTypeOfFieldGroup,
  familyOfResourceType,
  resourceVisibleFlag,
  minLevelForFamily,
  maxLevelForFamily,
  groupTypeFor,
  resourceMeta,
  resetCache,
} from '../../extension/src/core/resource.js';
import { l10n, kvk, gameData } from '../../extension/src/core/game-api.js';

const KVK_ROWS = [
  // 本服可见（is_visible=1）
  { id: 101, level: 1, resource_type: 1, is_visible: 0 },
  { id: 102, level: 1, resource_type: 1, is_visible: 1 },
  { id: 106, level: 5, resource_type: 1, is_visible: 1 },
  { id: 501, level: 1, resource_type: 5, is_visible: 0 },
  { id: 506, level: 5, resource_type: 5, is_visible: 1 },
  { id: 701, level: 1, resource_type: 7, is_visible: 0 },
  { id: 706, level: 5, resource_type: 7, is_visible: 1 },
  { id: 1603, level: 3, resource_type: 20, is_visible: 1, show_need_level: 80 },
  // C4 / C8S2（is_visible=3）
  { id: 1701, level: 1, resource_type: 5, is_visible: 3, show_group: 1 },
  { id: 1702, level: 2, resource_type: 5, is_visible: 3, show_group: 1 },
  { id: 1703, level: 3, resource_type: 5, is_visible: 3, show_group: 1 },
  { id: 1801, level: 1, resource_type: 7, is_visible: 3, show_group: 2 },
  { id: 1803, level: 3, resource_type: 7, is_visible: 3, show_group: 2 },
  { id: 1901, level: 1, resource_type: 1, is_visible: 3, show_group: 3 },
  { id: 1902, level: 2, resource_type: 1, is_visible: 3, show_group: 3 },
  { id: 1903, level: 3, resource_type: 1, is_visible: 3, show_group: 3 },
  { id: 2001, level: 1, resource_type: 10, is_visible: 3, show_group: 0 },
  { id: 2101, level: 1, resource_type: 20, is_visible: 3, show_need_level: 80 },
  { id: 2103, level: 3, resource_type: 20, is_visible: 3, show_need_level: 80 },
  // C8（is_visible=2）
  { id: 1201, level: 1, resource_type: 1, is_visible: 2 },
  { id: 1205, level: 1, resource_type: 5, is_visible: 2 },
  { id: 1207, level: 1, resource_type: 7, is_visible: 2 },
  { id: 1304, level: 1, resource_type: 20, is_visible: 2, show_need_level: 80 },
  // 遗迹行（组 15，不归属面板族）
  { id: 1501, level: 6, resource_type: 5, is_visible: 0 },
];

function withResourceEnv(opt, fn) {
  const o = opt || {};
  const saved = {
    tableRows: l10n.tableRows,
    tableRow: l10n.tableRow,
    isC4: kvk.isC4,
    isC8: kvk.isC8,
    isC8S2: kvk.isC8S2,
    thorMineShowTag: kvk.thorMineShowTag,
    searchHammerInfo: kvk.searchHammerInfo,
    isOriginServer: kvk.isOriginServer,
    rssTypeLimited: kvk.rssTypeLimited,
    level: gameData.level,
  };
  l10n.tableRows = (name) => (name === 'RESOURCE' ? KVK_ROWS : []);
  l10n.tableRow = (name, id) =>
    name === 'RESOURCE' ? KVK_ROWS.find((r) => String(r.id) === String(id)) || null : null;
  kvk.isC4 = () => o.form === 'c4';
  kvk.isC8 = () => o.form === 'c8';
  kvk.isC8S2 = () => o.form === 'c8s2';
  kvk.thorMineShowTag = () => !!o.thor;
  kvk.searchHammerInfo = () => (o.hammer === undefined ? null : o.hammer);
  kvk.isOriginServer = () => !!o.origin;
  kvk.rssTypeLimited = (rt) => (o.limited || []).includes(rt);
  gameData.level = () => (o.level === undefined ? 0 : o.level);
  resetCache();
  try {
    return fn();
  } finally {
    l10n.tableRows = saved.tableRows;
    l10n.tableRow = saved.tableRow;
    kvk.isC4 = saved.isC4;
    kvk.isC8 = saved.isC8;
    kvk.isC8S2 = saved.isC8S2;
    kvk.thorMineShowTag = saved.thorMineShowTag;
    kvk.searchHammerInfo = saved.searchHammerInfo;
    kvk.isOriginServer = saved.isOriginServer;
    kvk.rssTypeLimited = saved.rssTypeLimited;
    gameData.level = saved.level;
    resetCache();
  }
}

test('resource_type 三向映射真值表与未知值回 0', () => {
  assert.equal(resourceTypeOfFamily(1), 5);
  assert.equal(resourceTypeOfFamily(5), 7);
  assert.equal(resourceTypeOfFamily(7), 1);
  assert.equal(resourceTypeOfFamily(16), 20);
  assert.equal(resourceTypeOfFamily(0), 0);
  assert.equal(resourceTypeOfFamily(99), 0);

  assert.equal(resourceTypeOfFieldGroup(1), 1);
  assert.equal(resourceTypeOfFieldGroup(5), 5);
  assert.equal(resourceTypeOfFieldGroup(7), 7);
  assert.equal(resourceTypeOfFieldGroup(16), 20);
  assert.equal(resourceTypeOfFieldGroup(15), 0);

  assert.equal(familyOfResourceType(1), 7);
  assert.equal(familyOfResourceType(5), 1);
  assert.equal(familyOfResourceType(7), 5);
  assert.equal(familyOfResourceType(20), 16);
  assert.equal(familyOfResourceType(10), 0);
  assert.equal(resource.resourceVisibleFlag, resourceVisibleFlag);
});

test('本服口径：is_visible=1 过滤隐藏行，最高等级与 groupType 取可见行', () => {
  withResourceEnv({ form: '' }, () => {
    assert.equal(resourceVisibleFlag(), 1);
    assert.equal(maxLevelForFamily(1), 5);
    assert.equal(maxLevelForFamily(5), 5);
    assert.equal(maxLevelForFamily(7), 5);
    assert.equal(maxLevelForFamily(16), 3);
    assert.equal(groupTypeFor(1, 5), 106);
    assert.equal(groupTypeFor(1, 1), 102, '隐藏行 101 不参与 groupType');
    assert.equal(groupTypeFor(5, 5), 506);
    assert.equal(groupTypeFor(7, 5), 706);
    assert.equal(groupTypeFor(16, 3), 1603);
    assert.equal(groupTypeFor(16, 4), 0);
    assert.equal(groupTypeFor(15, 6), 0);
  });
});

test('KVK C4/C8S2：is_visible=3 仅取 KVK 可见行，按 resource_type 归族与反查', () => {
  withResourceEnv({ form: 'c4', thor: false, level: 80 }, () => {
    assert.equal(resourceVisibleFlag(), 3);
    assert.equal(maxLevelForFamily(1), 3);
    assert.equal(maxLevelForFamily(5), 3);
    assert.equal(maxLevelForFamily(7), 3);
    assert.equal(maxLevelForFamily(16), 0, '雷神门未开（1029.rs=false）→ 不可用');
    assert.equal(groupTypeFor(1, 3), 1903);
    assert.equal(groupTypeFor(1, 4), 0);
    assert.equal(groupTypeFor(5, 2), 1702);
    assert.equal(groupTypeFor(7, 1), 1801);
    assert.equal(groupTypeFor(16, 1), 0, '雷神门关闭时不下发 2101');
    assert.deepEqual(resourceMeta(1902), { family: 7, level: 2 });
    assert.deepEqual(resourceMeta(1701), { family: 1, level: 1 });
    assert.deepEqual(resourceMeta(1803), { family: 5, level: 3 });
    assert.deepEqual(resourceMeta(2001), { family: 0, level: 1 }, '钻石不归四族');
    assert.deepEqual(resourceMeta(1501), { family: 0, level: 6 }, '遗迹行不归面板族');
  });

  withResourceEnv({ form: 'c8s2', thor: true, level: 80 }, () => {
    assert.equal(resourceVisibleFlag(), 3);
    assert.equal(maxLevelForFamily(16), 3);
    assert.equal(groupTypeFor(16, 1), 2101);
    assert.equal(groupTypeFor(16, 3), 2103);
    assert.deepEqual(resourceMeta(2101), { family: 16, level: 1 });
  });

  withResourceEnv({ form: 'c4', thor: true, level: 79 }, () => {
    assert.equal(maxLevelForFamily(16), 0);
    assert.equal(groupTypeFor(16, 1), 0);
  });
});

test('KVK C8：is_visible=2 最高 1 级；雷神受 show_need_level 与 1029.rs 双门控', () => {
  withResourceEnv({ form: 'c8', thor: false, level: 80 }, () => {
    assert.equal(resourceVisibleFlag(), 2);
    assert.equal(maxLevelForFamily(1), 1);
    assert.equal(maxLevelForFamily(5), 1);
    assert.equal(maxLevelForFamily(7), 1);
    assert.equal(maxLevelForFamily(16), 0);
    assert.equal(groupTypeFor(1, 1), 1201);
    assert.equal(groupTypeFor(1, 2), 0);
    assert.equal(groupTypeFor(5, 1), 1205);
    assert.equal(groupTypeFor(7, 1), 1207);
    assert.equal(groupTypeFor(16, 1), 0);
    assert.deepEqual(resourceMeta(1201), { family: 7, level: 1 });
  });
  withResourceEnv({ form: 'c8', thor: true, level: 80 }, () => {
    assert.equal(maxLevelForFamily(16), 1);
    assert.equal(groupTypeFor(16, 1), 1304);
    assert.deepEqual(resourceMeta(1304), { family: 16, level: 1 });
  });
  withResourceEnv({ form: 'c8', thor: true, level: 79 }, () => {
    assert.equal(maxLevelForFamily(16), 0);
    assert.equal(groupTypeFor(16, 1), 0);
  });
});

test('minLevelForFamily：仅 KVK 老服且 1341 含该类型生效，1029 未加载 fail-closed', () => {
  assert.equal(
    withResourceEnv({ form: '' }, () => minLevelForFamily(1)),
    1,
    '本服恒为 1',
  );
  assert.equal(
    withResourceEnv(
      { form: 'c4', origin: false, limited: [5], hammer: { rs: true, rsMinLevel: 3 } },
      () => minLevelForFamily(1),
    ),
    1,
    '非老服不生效',
  );
  assert.equal(
    withResourceEnv(
      { form: 'c4', origin: true, limited: [5], hammer: { rs: true, rsMinLevel: 3 } },
      () => minLevelForFamily(1),
    ),
    3,
    '面板油(1)→resource_type=5 命中 1341，取 1029.rsMinLevel',
  );
  assert.equal(
    withResourceEnv(
      { form: 'c4', origin: true, limited: [5], hammer: { rs: true, rsMinLevel: 3 } },
      () => minLevelForFamily(5),
    ),
    1,
    '面板粮(5)→resource_type=7 不在 1341 → 不生效',
  );
  assert.equal(
    withResourceEnv(
      { form: 'c4', origin: true, limited: [5], hammer: { rs: true, rsMinLevel: 3 } },
      () => minLevelForFamily(16),
    ),
    1,
    '雷神(20) 不在 1341 → 不生效',
  );
  assert.equal(
    withResourceEnv({ form: 'c4', origin: true, limited: [5], hammer: undefined }, () =>
      minLevelForFamily(1),
    ),
    6,
    '1341 生效但 1029 未加载 → fail-closed(6)',
  );
  assert.equal(
    withResourceEnv(
      { form: 'c4', origin: true, limited: [5], hammer: { rs: true, rsMinLevel: 0 } },
      () => minLevelForFamily(1),
    ),
    1,
    'rsMinLevel=0 视作最低 1',
  );
  assert.equal(
    withResourceEnv({ form: 'c4', origin: false }, () => minLevelForFamily(99)),
    6,
    'KVK 未知家族统一 fail-closed',
  );
});
