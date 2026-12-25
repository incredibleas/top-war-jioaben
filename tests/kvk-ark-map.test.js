// KVK 方舟争夺 · 方舟位置小地图（type:'kvkarkmap'）单测：坐标投影/覆盖口径/只读骨架/收起记忆/类型注册。
// 表未就绪（无 KVK 形态）时只验证 fail-closed 文案；真实点位由 ui-snapshot 的 feat-kvk-ark-fight-fields 夹具对拍。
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

const { kvkarkmapType, mapPct, arkCoverage, mapImgHTML, MAP_TEX } =
  await import('../extension/src/core/ui/field-types/kvkarkmap.js');
await import('../extension/src/core/ui/field-types/index.js');
const { getTypeModule } = await import('../extension/src/core/ui/field-types/index.js');

test('mapPct：双轴独立百分比，越界钳到 0/100，非法输入回 0', () => {
  assert.equal(mapPct(640, 1280), 50);
  assert.equal(mapPct(572, 1144), 50);
  // C8 竖图：x/y 各自按自己的轴归一，不共享边长
  assert.equal(mapPct(384, 768), 50);
  assert.equal(mapPct(768, 1536), 50);
  assert.equal(mapPct(31, 1280), (31 / 1280) * 100);
  assert.equal(mapPct(-5, 1280), 0);
  assert.equal(mapPct(9999, 1280), 100);
  assert.equal(mapPct(NaN, 1280), 0);
  assert.equal(mapPct('x', 1280), 0);
  assert.equal(mapPct(10, 0), 0);
  assert.equal(mapPct(10, undefined), 0);
});

test('arkCoverage：同图多队叠加、单兵命名、越界与非法序号丢弃、预设缺失标注', () => {
  const cov = arkCoverage(
    [
      { preset: 1, arks: [1, 2] },
      { preset: 2, arks: [2] },
      { preset: 0, arks: [3] },
      { preset: 9, arks: [4] },
      { preset: undefined, arks: [4] },
      { preset: 3, arks: [0, 5, 2.5, '3'] },
    ],
    4,
  );
  assert.deepEqual(cov[1], ['战斗1']);
  assert.deepEqual(cov[2], ['战斗1', '战斗2']);
  // preset 0 = 单兵；预设缺失的坐标同样要算「已指定」
  assert.deepEqual(cov[3], ['单兵', '战斗3']);
  assert.deepEqual(cov[4], ['采集9', '未指定预设']);
  // 越界（5）/非整数（2.5）/0 不进覆盖
  assert.equal(Object.keys(cov).length, 4);
  assert.equal(arkCoverage([{ preset: 1, arks: [1] }], 0)['1'], undefined);
  assert.equal(Object.keys(arkCoverage(null, 3)).length, 0);
});

test('render：无 KVK 形态时 fail-closed，仍保留可收起骨架（只读、无点击点位）', () => {
  const html = kvkarkmapType.render(undefined, { key: '_arkMap' }, { rows: [] }, 'kvkArkFight');
  assert.match(html, /<span class="pc-rngtitle">方舟位置<\/span>/);
  assert.match(html, /覆盖 —/);
  assert.match(html, /方舟位置不可用/);
  assert.match(html, /class="kvk-mtoggle"[^>]*aria-expanded="true"/);
  assert.equal(html.includes('kvk-arkdot'), false);
  // 只读约束：点位不出现 button/a 标签，收起按钮是唯一的交互元素
  assert.equal(
    /<button/.test(html.replace(/<button type="button" class="kvk-mtoggle"[\s\S]*?<\/button>/, '')),
    false,
  );
});

test('mapImgHTML：三种形态各取游戏 HUD 小地图贴图路径，未取到时只出空位 img', () => {
  // 路径照抄游戏 NWorldMapUIComponent.setBgNode：改版换图不用动代码
  assert.equal(MAP_TEX.c4, 'image/world_common/minimapc4');
  assert.equal(MAP_TEX.c8, 'image/world_common/minimapkvk');
  assert.equal(MAP_TEX.c8s2, 'image/world_common/minimapkvkS2');
  assert.equal(mapImgHTML(''), '');
  assert.equal(mapImgHTML('c9'), '');
  const html = mapImgHTML('c8');
  assert.match(html, /^<img class="kvk-mapbg"[^>]*data-tex="image\/world_common\/minimapkvk"/);
  // 桩环境没有 cc/LoadManager：贴图取不到时不能塞 src，让坐标网格兜底
  assert.equal(html.includes('src='), false);
  assert.equal(html.includes('data:image'), false);
});

test('收起：事件切换 hidden 并按 fid 记忆（重渲染后仍是收起态），不触发配置提交', () => {
  let committed = 0;
  const fid = 'specMapCollapse';
  const body = { hidden: false };
  const btn = {
    attrs: { 'aria-expanded': 'true' },
    title: '收起地图',
    textContent: '▾',
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
  };
  const box = {
    querySelector(sel) {
      if (sel === '.kvk-mapbody') return body;
      if (sel === '.kvk-mtoggle') return btn;
      return null;
    },
  };
  const target = { closest: (sel) => (sel === '.pc-kvkmap' ? box : null) };
  const ev = kvkarkmapType.events.find((x) => x.on === 'click');
  assert.equal(ev.sel, '.kvk-mtoggle');
  ev.run({ target }, { fid, commit: () => committed++ });
  assert.equal(body.hidden, true);
  assert.equal(btn.attrs['aria-expanded'], 'false');
  assert.equal(committed, 0);
  // 收起态重渲染：body hidden + 箭头/文案切换
  const html = kvkarkmapType.render({}, { key: '_arkMap' }, { rows: [] }, fid);
  assert.match(html, /class="kvk-mapbody"[^>]*hidden/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /展开地图/);
  // 再点一次展开
  ev.run({ target }, { fid, commit: () => committed++ });
  assert.equal(body.hidden, false);
  assert.equal(btn.attrs['aria-expanded'], 'true');
  assert.equal(committed, 0);
});

test('类型注册：kvkarkmap 已进注册表，容器类/只读定位在 module 内', () => {
  assert.equal(kvkarkmapType.type, 'kvkarkmap');
  assert.equal(kvkarkmapType.kind, 'box');
  assert.equal(kvkarkmapType.cls, 'pc-kvkmap');
  assert.equal(getTypeModule('kvkarkmap'), kvkarkmapType);
  // 只读投影：无 mount（不注册面板级监听）；assemble 仅记面板根（shadow root），
  //   供异步贴图到达后回填 img，不碰数据提交
  assert.equal(kvkarkmapType.mount, undefined);
  assert.equal(kvkarkmapType.assembleSel, '.pc-kvkmap');
  assert.equal(typeof kvkarkmapType.assemble, 'function');
  const root = { querySelectorAll: () => [] };
  kvkarkmapType.assemble({ getRootNode: () => root }); // 桩根：不抛错即可
});
