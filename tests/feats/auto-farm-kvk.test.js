// autoFarm KVK 扩展单测：kinds、地图级只灰遗迹（机械/悬赏/时段不按图收窄，20261230 更正）、rules 字段 dynlist 两行式、1463/1029/共享在途静态闸。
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

/**
 * feat spec rules 字段（dynlist 复杂档）kind 候选里遗迹的置灰位：
 * KVK 图恒灰；本服图仅草稿只剩雷神时灰（口径同 normalizeRules）。
 * @param {object} draft 弹层草稿
 * @returns {boolean}
 */
function relicDis(draft) {
  const fd = fieldByKey(getSpec(), 'rules');
  const f2 = fd.form.find((x) => x.key === 'kinds');
  const opts = f2.options({}, { arr: [], idx: -1, draft: draft || {} });
  return !!opts.find((o) => o.value === 'relic').dis;
}

test('autoFarm 的 KVK 闸按地图口径：KVK 图只灰遗迹，机械/悬赏/时段字段照常可见', () => {
  const spec = getSpec();
  assert.ok(spec);
  assert.deepEqual(spec.kinds, ['homeland', 'kvk']);
  const menu = MENU.find((n) => n.id === 'player');
  assert.ok(menu);
  assert.ok(menu.children.some((c) => c.id === 'autoFarm'));

  withMap('kvk_c8', () => {
    assert.equal(fieldByKey(spec, 'rules').type, 'dynlist');
    assert.equal(relicDis({}), true);
    assert.equal(relicDis({ families: [7] }), true);
    // 机械建塔/悬赏/时段在 KVK 图同样有玩法（用户 20261230 更正，实证 C8 实录 pt=24 瓦片 + 1031 分服受理）：
    // 六字段不再按图收窄，只剩「勾选联动」这一层显隐。
    for (const k of ['mechBuildEnabled', 'bountyFarmEnabled', 'timeWindowEnabled']) {
      assert.equal(fieldByKey(spec, k).showIf, undefined, k + ' 不再被 KVK 图隐藏');
    }
    for (const k of ['mechBuildFamilies', '_bountyFarmInfo', 'timeRanges']) {
      assert.equal(
        fieldByKey(spec, k).showIf({
          mechBuildEnabled: true,
          bountyFarmEnabled: true,
          timeWindowEnabled: true,
        }),
        true,
      );
    }
    assert.equal(fieldByKey(spec, '_skillInfo').showIf, undefined);
  });

  // 赛季开着但人回了本服图：本服玩法（遗迹扫图/机械建造/悬赏/时段）照常可用
  withKvkSeason(true, () => {
    withMap('homeland', () => {
      assert.equal(relicDis({}), false);
      assert.equal(relicDis({ families: [16] }), false); // 金矿/雷神无 6 级田但保留遗迹勾选权（本地口径，候选由 feat 限定油/粮）
      assert.equal(fieldByKey(spec, 'mechBuildEnabled').showIf, undefined);
      assert.equal(fieldByKey(spec, 'mechBuildFamilies').showIf({ mechBuildEnabled: true }), true);
      assert.equal(fieldByKey(spec, 'bountyFarmEnabled').showIf, undefined);
      assert.equal(fieldByKey(spec, 'timeWindowEnabled').showIf, undefined);
      assert.equal(fieldByKey(spec, 'timeRanges').showIf({ timeWindowEnabled: true }), true);
    });
  });

  // 地图读不出来（mapType 表外/未就绪）：按本服处理，派前 901 复验兜底
  withMap('', () => {
    assert.equal(relicDis({}), false);
    assert.equal(fieldByKey(spec, 'mechBuildEnabled').showIf, undefined);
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
  // 批次③（20261230）：mech/bounty 写请求前的 KVK 前置闸走宿主同一套 kvkHost（本服图直通、零影响）
  assert.ok(src.includes('kvk: kvkHost'));
  assert.ok(src.includes('async function kvkPass(x, y)'));
  const mechSrc = fs.readFileSync(
    new URL('../../extension/src/feats/player/auto-farm/mech-build.js', import.meta.url),
    'utf8',
  );
  // 选地：在途登记点跳过 + 1463 不通 5min 短黑降级；1033 受理后按 marchId 认领；换图边沿脏 1031 TTL
  // ⑦（20261230 KVK 落点）：KVK 图选地走 1083 领地铺窗 → 候选池；在途/1463 闸移到取点环节（kvkPopCandidate）
  // 铺窗复用 core/kvk-area-select（与 kvk-gather 同源：角锚点窗 + 最少相位），不自己按 bbox 铺中心点
  assert.ok(mechSrc.includes('fetchMixTerritory(net,'));
  assert.ok(mechSrc.includes('districtWindows(flat, KVK_SCAN_W, KVK_SCAN_H)'));
  assert.ok(mechSrc.includes('orderWindows(list, KVK_SCAN_W, KVK_SCAN_H, home)'));
  assert.ok(mechSrc.includes('map.fetchWindow(net, w.x, w.y'));
  // 901 的 x/y 是窗中心（报文实证：应答 bbox 中心偏移≈0、覆盖面只由 viewLevel 定），角锚点窗必须换算成中心再发，
  // 否则整片覆盖南移/东移，最近的有效田落在窗外（20261230 UID 11981629951662：最近田 (694,460) 未被扫到）
  assert.ok(mechSrc.includes('ordered[m].x + KVK_SCAN_W / 2'));
  // 1083 的 k 必须为正：selfServerId 在世界数据就绪前回 -1，发出去 world_130512 param is error（游戏 UI 每次弹 toast）
  assert.ok(mechSrc.includes('!(k > 0)'));
  const mapSrc = fs.readFileSync(
    new URL('../../extension/src/core/map.js', import.meta.url),
    'utf8',
  );
  assert.ok(mapSrc.includes('!((k | 0) > 0)'));
  assert.ok(mechSrc.includes('kvk.claims.claimed(c.x, c.y)'));
  assert.ok(mechSrc.includes('await kvk.pass(c.x, c.y)'));
  assert.ok(mechSrc.includes('kvkPoolWant'));
  assert.ok(mechSrc.includes('kvk_info_053'));
  assert.ok(mechSrc.includes("owner: 'autoFarm', marchId: marchId"));
  assert.ok(mechSrc.includes('if (lastKvkMap !== null && lastKvkMap !== onKvk) {'));
  const bountySrc = fs.readFileSync(
    new URL('../../extension/src/feats/player/auto-farm/bounty-farm.js', import.meta.url),
    'utf8',
  );
  // 902 前：claimed 点让路 + 1463 不通短黑换点；受理后带 marchId 认领（复用宿主到家边沿释放链）
  assert.ok(bountySrc.includes('kvk.claims.claimed(pt.x, pt.y)'));
  assert.ok(bountySrc.includes('await kvk.pass(pt.x, pt.y)'));
  assert.ok(bountySrc.includes("owner: 'autoFarm', marchId: mid"));
  // 批次②口径更正（20261230）：机械/悬赏子引擎只随总开关存活（homeAliveFn 仅留遗迹线）；
  // 时段闸 KVK 同样生效；recallAllFarms 用 kvkGather 归属闸豁免中立区队；换图边沿踢活两个子引擎周期。
  assert.match(src, /mechBuild\.install\(\{[\s\S]*?alive: aliveFn,/);
  assert.match(src, /bountyFarm\.install\(\{[\s\S]*?alive: aliveFn,/);
  const winFn = src.match(/function windowActive\(\)[\s\S]*?\n}/);
  assert.ok(winFn, 'windowActive 在场');
  assert.ok(!winFn[0].includes('onKvkMap'), '时段闸不再被 KVK 图短路');
  assert.ok(src.includes("neutralClaims.ownerOfMarch(m.marchId) === 'kvkGather'"));
  assert.ok(src.includes("neutralClaims.ownerOfPoint(m.x, m.y) === 'kvkGather'"));
  assert.ok(src.includes("mechBuild.kick('map-edge')"));
  assert.ok(src.includes("bountyFarm.kick('map-edge')"));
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
