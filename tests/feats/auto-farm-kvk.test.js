// autoFarm KVK 扩展单测：kinds、地图级字段显隐（不是赛季级）、farmrules 只灰遗迹、1463/1029/共享在途静态闸。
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

const { MENU } = await import('../../extension/src/core/menu.js');
const { reactor } = await import('../../extension/src/core/reactor.js');
const { kvk } = await import('../../extension/src/core/game-api.js');
const { neutralClaims } = await import('../../extension/src/core/neutral-claims.js');
const { farmrulesType } = await import('../../extension/src/core/ui/field-types/farmrules.js');
const { worldState } = await import('../../extension/src/core/world/state.js');
await import('../../extension/src/feats/player/auto-farm/index.js');

function getSpec() {
  return reactor.list().find((s) => s.id === 'autoFarm');
}

/**
 * 地图口径桩：'kvk_c8' = 站在 KVK 图上，'homeland' = 站在本服图上（恒八国整季可来回切，两者与赛季位无关）。
 * @param {string} kind worldState.KIND 档名
 * @param {function():any} fn 被测回调
 * @returns {any}
 */
function withMap(kind, fn) {
  const saved = worldState.mapKind;
  worldState.mapKind = () => kind;
  try {
    return fn();
  } finally {
    worldState.mapKind = saved;
  }
}

/** 赛季位桩（eightServerType）：1029 与 RESOURCE 可见口径走这条轴，不是地图门 */
function withKvkSeason(on, fn) {
  const saved = kvk.isKVK;
  kvk.isKVK = () => on;
  try {
    return fn();
  } finally {
    kvk.isKVK = saved;
  }
}

function fieldByKey(spec, key) {
  return spec.fields.find((f) => f.key === key);
}

test('autoFarm 的 KVK 闸按地图口径：只有站在 KVK 图上才收窄字段', () => {
  const spec = getSpec();
  assert.ok(spec);
  assert.deepEqual(spec.kinds, ['homeland', 'kvk']);
  const menu = MENU.find((n) => n.id === 'player');
  assert.ok(menu);
  assert.ok(menu.children.some((c) => c.id === 'autoFarm'));

  withMap('kvk_c8', () => {
    assert.equal(fieldByKey(spec, 'rules').kvkMap, true);
    for (const k of [
      'mechBuildEnabled',
      'mechBuildFamilies',
      'bountyFarmEnabled',
      '_bountyFarmInfo',
      'timeWindowEnabled',
      'timeRanges',
    ]) {
      assert.equal(
        fieldByKey(spec, k).showIf({
          mechBuildEnabled: true,
          bountyFarmEnabled: true,
          timeWindowEnabled: true,
        }),
        false,
      );
    }
    assert.equal(fieldByKey(spec, '_skillInfo').showIf, undefined);
  });

  // 赛季开着但人回了本服图：本服玩法（遗迹扫图/机械建造/悬赏/时段）照常可用
  withKvkSeason(true, () => {
    withMap('homeland', () => {
      assert.equal(fieldByKey(spec, 'rules').kvkMap, false);
      assert.equal(fieldByKey(spec, 'mechBuildEnabled').showIf({}), true);
      assert.equal(fieldByKey(spec, 'mechBuildFamilies').showIf({ mechBuildEnabled: true }), true);
      assert.equal(fieldByKey(spec, 'bountyFarmEnabled').showIf({}), true);
      assert.equal(fieldByKey(spec, 'timeWindowEnabled').showIf({}), true);
      assert.equal(fieldByKey(spec, 'timeRanges').showIf({ timeWindowEnabled: true }), true);
    });
  });

  // 地图读不出来（mapType 表外/未就绪）：按本服处理，派前 901 复验兜底
  withMap('', () => {
    assert.equal(fieldByKey(spec, 'rules').kvkMap, false);
    assert.equal(fieldByKey(spec, 'mechBuildEnabled').showIf({}), true);
  });
});

test('farmrules KVK 图：只灰遗迹，机械/普通可选 + 说明', () => {
  const fd = {
    key: 'rules',
    label: '下田规则',
    kvkMap: true,
    familyOptions: [{ value: 7, label: '金矿', short: '金' }],
    presetOptions: [{ value: 1, label: '战斗1' }],
  };
  const html = farmrulesType.render([{ preset: 1, families: [7], kinds: [] }], fd);
  assert.ok(html.includes('KVK 图无遗迹田，遗迹不可选'));
  assert.match(html, /value="relic" disabled/);
  assert.ok(!/value="tower" disabled/.test(html));
  assert.ok(!/value="normal" disabled/.test(html));
  // 已勾的遗迹仍可取消（置灰不得锁死取消路径）
  const keepChecked = farmrulesType.render([{ preset: 1, families: [7], kinds: ['relic'] }], fd);
  assert.ok(!/value="relic" checked disabled/.test(keepChecked));
  // 本服图：三个种类都可用（只剩雷神时遗迹照旧置灰）
  const home = farmrulesType.render([{ preset: 1, families: [7], kinds: [] }], {
    ...fd,
    kvkMap: false,
  });
  assert.ok(!/value="relic" disabled/.test(home));
  assert.ok(!home.includes('KVK 图无遗迹田'));
});

test('neutralClaims：ownerOfPoint / releaseOwned 按 owner 安全释放', () => {
  neutralClaims.clear();
  neutralClaims.claim({ x: 10, y: 20, owner: 'kvkGather', marchId: 'k1' });
  assert.equal(neutralClaims.ownerOfPoint(10, 20), 'kvkGather');
  assert.equal(neutralClaims.releaseOwned({ x: 10, y: 20 }, 'autoFarm'), false);
  assert.equal(neutralClaims.ownerOfPoint(10, 20), 'kvkGather');
  assert.equal(neutralClaims.releaseOwned({ marchId: 'k1' }, 'kvkGather'), true);
  assert.equal(neutralClaims.claimed(10, 20), false);
  neutralClaims.clear();
});

test('autoFarm KVK 静态链路：1463 只读前置、1029 补状态、共享在途认领/过滤', () => {
  const src = fs.readFileSync(
    new URL('../../extension/src/feats/player/auto-farm/index.js', import.meta.url),
    'utf8',
  );
  assert.ok(src.includes('CMD_KVK_JUDGE_CITY_IS_CONNECT'));
  assert.ok(src.includes('CMD_SEARCH_HAMMER_MAXLEVEL'));
  // 1029 补状态双通道（用户 20261230 定案 A+B）：嗅游戏自己的应答优先，嗅不到补一发；
  // 旧 isOriginServer 外层闸与形态位互斥（进 KVK 连世界服）是死锁，必须不在本函数体内
  assert.ok(src.includes('ctx.on.resp(CMD_SEARCH_HAMMER_MAXLEVEL, onHammerResp)'));
  const hammerFn = src.match(/function ensureKvkSearchInfo\(\)[\s\S]*?\n}/);
  assert.ok(hammerFn, 'ensureKvkSearchInfo 在场');
  assert.ok(!hammerFn[0].includes('isOriginServer'), '1029 补发不再被老服闸挡死');
  assert.ok(src.includes('judgeKvkConnect(cand.x, cand.y)'));
  assert.ok(src.includes('ensureKvkSearchInfo()'));
  assert.ok(src.includes("owner: 'autoFarm'"));
  assert.ok(src.includes("ownerOfMarch(hit.marchId) === 'kvkGather'"));
  assert.ok(src.includes("marchClaimedByOther(mid, 'autoFarm')"));
  assert.ok(src.includes('homeAliveFn'));
  assert.ok(src.includes("releaseOwner('autoFarm')"));
  const normalSrc = fs.readFileSync(
    new URL('../../extension/src/feats/player/auto-farm/normal-scan.js', import.meta.url),
    'utf8',
  );
  assert.ok(normalSrc.includes('neutralClaims.claimed'));
  // 906 发包收敛：档间最小间隔、丢包同档补发（不降档）、服务端明确无点的档位缓存
  assert.ok(normalSrc.includes('SEARCH_MIN_GAP_MS'));
  assert.ok(normalSrc.includes('DROP_RETRY'));
  assert.ok(normalSrc.includes('r.answered && !r.hasRaw'));
  assert.ok(normalSrc.includes('markEmptyLevel(family, lv)'));
  // 856 必须走 probe 口径：超时≠无在途，否则账本被假性清空
  const indexSrc = fs.readFileSync(
    new URL('../../extension/src/feats/player/auto-farm/index.js', import.meta.url),
    'utf8',
  );
  assert.ok(indexSrc.includes('march.list({ probe: true })'));
  assert.ok(indexSrc.includes('if (!marches) {'));
});
