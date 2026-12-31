// 字段类型 module 注册表 + 渲染/重刷查表 + 各类型事件级 dispatch 覆盖（架构审查候选 1 · T0 地基 → T5 终态）。
// 零 DOM 库：先最小桩化 window/document/chrome 再动态 import（同 tests/feats/secret-realm-pilot.test.js 范式）。
// 覆盖：registry API、buildFieldsHTML 分发（box/inline module + number 兜底）、refreshFieldBox（box module 重渲）、
//   各类型 module.events run 纯逻辑（T1 ranges / T2 huntlist·farmrules / T3 五容器 / T4 七内联 / T5 uid·tripick·ctrlrow·rallygrid）、
//   refreshText 钩子、findFieldOwner 路由、assembleCtx 解析、assemble/sync 编排。
// 边界：dispatcher 的 sel/on 匹配与 ctx 构造在 wire.js 内，渲染等价由 ui-snapshot 对拍证明；
//   commit()=saveFeature+applyFeature 管道收口 ctx.js baseCtx，此处以 ctx.commit 计数 spy 验证「每次提交恰调一次」契约。
// 注意：注册表是模块单例（index.js 装配即注册全 22 类型），本文件内测试按声明序串行，自定义类型用唯一 type 名避免污染。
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

const {
  registerType,
  getTypeModule,
  hasTypeModules,
  mountTypeModules,
  assembleTypeModules,
  syncTypeModules,
} = await import('../../../extension/src/core/ui/field-types/index.js');
const { rangesType } = await import('../../../extension/src/core/ui/field-types/ranges.js');
const { huntlistType } = await import('../../../extension/src/core/ui/field-types/huntlist.js');
const { farmrulesType } = await import('../../../extension/src/core/ui/field-types/farmrules.js');
const { bus, EVT } = await import('../../../extension/src/core/bus.js');
const { multioptsType } = await import('../../../extension/src/core/ui/field-types/multiopts.js');
const { minerulesType } = await import('../../../extension/src/core/ui/field-types/minerules.js');
const { timerangesType } = await import('../../../extension/src/core/ui/field-types/timeranges.js');
const { presetpoolType } = await import('../../../extension/src/core/ui/field-types/presetpool.js');
const { infogridType } = await import('../../../extension/src/core/ui/field-types/infogrid.js');
const { checkboxType } = await import('../../../extension/src/core/ui/field-types/checkbox.js');
const { numberType } = await import('../../../extension/src/core/ui/field-types/number.js');
const { selectType } = await import('../../../extension/src/core/ui/field-types/select.js');
const { stringType } = await import('../../../extension/src/core/ui/field-types/string.js');
const { buttonType } = await import('../../../extension/src/core/ui/field-types/button.js');
const { textType } = await import('../../../extension/src/core/ui/field-types/text.js');
const { noteType } = await import('../../../extension/src/core/ui/field-types/note.js');
const { uidlistType } = await import('../../../extension/src/core/ui/field-types/uidlist.js');
const { uidFormFields } = await import('../../../extension/src/core/ui/field-types/uid-core.js');
const { dynlistType } = await import('../../../extension/src/core/ui/field-types/dynlist.js');
const { itemlistType } = await import('../../../extension/src/core/ui/field-types/itemlist.js');
const { uidType } = await import('../../../extension/src/core/ui/field-types/uid.js');
const { tripickType } = await import('../../../extension/src/core/ui/field-types/tripick.js');
const { ctrlrowType } = await import('../../../extension/src/core/ui/field-types/ctrlrow.js');
const { rallygridType } = await import('../../../extension/src/core/ui/field-types/rallygrid.js');
const { dockslotsType, pickItemHTML } =
  await import('../../../extension/src/core/ui/field-types/dockslots.js');
const { baseCtx, assembleCtx } = await import('../../../extension/src/core/ui/field-types/ctx.js');
const { findFieldOwner } = await import('../../../extension/src/core/ui/dom.js');
const { buildFieldsHTML, refreshFieldBox } =
  await import('../../../extension/src/core/ui/fields.js');
const { configs } = await import('../../../extension/src/core/registry.js');
const { reactor } = await import('../../../extension/src/core/reactor.js');

// ───────────── registry API ─────────────
test('内置注册：ranges module 在表（T1 pilot），未命中类型返回 undefined', () => {
  assert.equal(hasTypeModules(), true);
  const mod = getTypeModule('ranges');
  assert.equal(mod, rangesType);
  assert.equal(mod.type, 'ranges');
  assert.equal(mod.kind, 'box');
  assert.equal(mod.cls, 'pc-rng');
  assert.equal(typeof mod.render, 'function');
  assert.equal(getTypeModule('no-such-type'), undefined);
});

test('registerType 拒绝缺 type/kind/render 的 module（不新增类型）', () => {
  assert.throws(() => registerType(null), /must declare/);
  assert.throws(() => registerType({ type: 'x' }), /must declare/);
  assert.throws(() => registerType({ type: 'x', kind: 'box' }), /must declare/);
  assert.throws(() => registerType({ type: 'x', kind: 'box', render: 'not-fn' }), /must declare/);
  assert.equal(getTypeModule('x'), undefined);
});

test('registerType + getTypeModule + hasTypeModules', () => {
  const mod = { type: 't-box', kind: 'box', cls: 'pc-tbox', render: () => '<i>box</i>' };
  registerType(mod);
  assert.equal(getTypeModule('t-box'), mod);
  assert.equal(hasTypeModules(), true);
});

test('同 type 重复注册即覆写', () => {
  const m1 = { type: 't-dup', kind: 'inline', render: () => '1' };
  const m2 = { type: 't-dup', kind: 'inline', render: () => '2' };
  registerType(m1);
  registerType(m2);
  assert.equal(getTypeModule('t-dup'), m2);
});

// ───────────── buildFieldsHTML 分发（module 注册表 + number 兜底） ─────────────
test('ranges 走 module 路径：pc-rng 外壳 + data-fkey + 行渲染', () => {
  configs['ft-rng'] = { rules: [{ from: 0, to: 10, count: 1 }] };
  const f = { fields: [{ key: 'rules', type: 'ranges', label: '区间' }] };
  const html = buildFieldsHTML('ft-rng', f);
  assert.match(html, /class="pc-rng"/);
  assert.match(html, /data-id="ft-rng"/);
  assert.match(html, /data-fkey="rules"/);
  assert.match(html, /pc-rngrow/);
});

test('uidlist 走 module 路径：pc-ulist 外壳 + data-fkey（T5 已注册）', () => {
  configs['ft-ulist'] = { friends: [] };
  const f = { fields: [{ key: 'friends', type: 'uidlist', label: '好友' }] };
  const html = buildFieldsHTML('ft-ulist', f);
  assert.match(html, /class="pc-ulist"/);
  assert.match(html, /data-fkey="friends"/);
});

test('已注册 box module 优先：module.render(val,fd,c,fid) + fieldBox 外壳', () => {
  registerType({
    type: 't-box2',
    kind: 'box',
    cls: 'pc-tbox2',
    render: (val, fd, c, fid) => `<b>${fid}:${fd.key}:${val}</b>`,
  });
  configs['ft-box'] = { k: 'V' };
  const f = { fields: [{ key: 'k', type: 't-box2' }] };
  assert.equal(
    buildFieldsHTML('ft-box', f),
    '<div class="pc-tbox2" data-id="ft-box" data-fkey="k"><b>ft-box:k:V</b></div>',
  );
});

test('已注册 inline module 优先：module.render 无外壳', () => {
  registerType({
    type: 't-inline',
    kind: 'inline',
    render: (val, fd, c, fid) => `<span>${fid}:${val}</span>`,
  });
  configs['ft-inline'] = { k: 7 };
  const f = { fields: [{ key: 'k', type: 't-inline' }] };
  assert.equal(buildFieldsHTML('ft-inline', f), '<span>ft-inline:7</span>');
});

test('checkbox 走 module 路径：pc-fchk（T4 已注册）', () => {
  configs['ft-chk'] = { flag: true };
  const f = { fields: [{ key: 'flag', type: 'checkbox', label: '开关' }] };
  assert.match(buildFieldsHTML('ft-chk', f), /class="pc-fchk"/);
});

test('checkbox hint：默认整行渲染在开关下方，hintInline 保留城市技能紧凑行', () => {
  const block = checkboxType.render(
    null,
    { key: 'flag', label: '撤田腾队列', hint: '行军队列不足时撤回下田采集行军' },
    { flag: true },
    'fid1',
  );
  assert.match(block, /<div class="pc-cbhint"><div class="pc-row">/);
  assert.match(
    block,
    /<label class="pc-rlab" for="pc-fid1-flag" title="撤田腾队列">撤田腾队列<\/label>/,
  );
  assert.match(block, /<input type="checkbox" id="pc-fid1-flag" class="pc-fchk"/);
  assert.match(block, /<div class="pc-rnghint">行军队列不足时撤回下田采集行军<\/div>/);
  assert.ok(!block.includes('pc-frow'));
  const compact = checkboxType.render(
    null,
    { key: 'g', label: '贪婪之触', hint: '冷却到点自动释放', hintInline: true },
    {},
    'fid1',
  );
  assert.match(compact, /class="pc-row pc-frow"/);
  assert.match(compact, /<label class="pc-flab" for="pc-fid1-g">/);
  assert.match(compact, /class="pc-fhint">冷却到点自动释放</);
  assert.ok(!compact.includes('pc-cbhint'));
});

test('number/select hint：fd.hint 时套 .pc-hintwrap 整行说明（与 checkbox 同构），无 hint 输出不变', () => {
  const hinted = numberType.render(
    null,
    { key: 'm', label: '组队超时（分钟）', min: 3, max: 15, step: 1, hint: '到点放弃点名回池' },
    { m: 5 },
    'fid1',
  );
  assert.match(hinted, /^<div class="pc-hintwrap"><div class="pc-row">/);
  assert.match(
    hinted,
    /<label class="pc-rlab" for="pc-fid1-m" title="组队超时（分钟）">组队超时（分钟）<\/label>/,
  );
  assert.match(hinted, /<div class="pc-rnghint">到点放弃点名回池<\/div><\/div>$/);
  const plain = numberType.render(null, { key: 'm', label: '数量', min: 0 }, { m: 1 }, 'fid1');
  assert.match(plain, /^<div class="pc-row">/);
  assert.ok(!plain.includes('pc-hintwrap'));
  const sel = selectType.render(
    null,
    {
      key: 's',
      label: '组队方式',
      cls: 'pc-fselw',
      options: [{ value: 'group', label: '群聊协商' }],
      hint: '房间名尾缀 #N',
    },
    { s: 'group' },
    'fid1',
  );
  assert.match(sel, /^<div class="pc-hintwrap"><div class="pc-row">/);
  assert.match(sel, /class="pc-fsel pc-fselw" id="pc-fid1-s"/);
  assert.match(sel, /<div class="pc-rnghint">房间名尾缀 #N<\/div><\/div>$/);
  const selPlain = selectType.render(
    null,
    { key: 's', label: '方式', options: [{ value: 'a', label: 'A' }] },
    { s: 'a' },
    'fid1',
  );
  assert.match(selPlain, /^<div class="pc-row">/);
  assert.match(selPlain, /<label class="pc-rlab" for="pc-fid1-s" title="方式">方式<\/label>/);
  assert.ok(!selPlain.includes('pc-hintwrap'));
});

test('无 type 顶层字段落 number module 兜底', () => {
  configs['ft-num'] = { n: 5 };
  const f = { fields: [{ key: 'n', label: '数量', min: 0, step: 1 }] };
  const html = buildFieldsHTML('ft-num', f);
  assert.match(html, /type="number"/);
  assert.match(html, /value="5"/);
});

test('secCollapsible / secCollapsed 支持函数 (cfg)：运行时决定可折叠与默认收起', () => {
  configs['ft-sec'] = { on: true };
  const f = {
    fields: [
      {
        key: 'note',
        type: 'note',
        section: '自动组队',
        secCollapsible: (c) => c.on === true,
        secCollapsed: () => true,
        secSummary: (c) => (c.on ? '印石季暂不支持' : ''),
        text: '暂未支持',
      },
      { key: 'flag', type: 'checkbox', label: '开关', section: '自动组队' },
    ],
  };
  const collapsed = buildFieldsHTML('ft-sec', f);
  assert.match(collapsed, /class="pc-fsec pc-fsectoggle"/);
  assert.match(collapsed, /aria-expanded="false"/);
  assert.match(
    collapsed,
    /<span class="pc-fsecsum" data-secsum="自动组队" data-secsumfid="ft-sec">印石季暂不支持<\/span>/,
  );
  assert.match(collapsed, /<div class="pc-fsec-body" hidden>/);
  configs['ft-sec'] = { on: false };
  const plain = buildFieldsHTML('ft-sec', f);
  assert.match(plain, /class="pc-fsec" data-sec="自动组队"/);
  assert.ok(!plain.includes('pc-fsectoggle'));
  assert.ok(!plain.includes('pc-fsecsum'));
});

// ───────────── refreshFieldBox（box module 重渲） ─────────────
test('refreshFieldBox 负路径：null / 功能未注册 → false', () => {
  assert.equal(refreshFieldBox(null), false);
  assert.equal(refreshFieldBox({ dataset: { id: 'nonexistent', fkey: 'k' } }), false);
});

test('refreshFieldBox：已注册 box module 优先重渲内层', () => {
  reactor.register({
    id: 'ft-refresh',
    label: '重刷测试',
    storageKey: 'pocketcc.ft-refresh.config',
    defaults: { k: [] },
    toModuleCfg: (cfg) => cfg,
    fields: [{ key: 'k', type: 't-box3' }],
  });
  registerType({
    type: 't-box3',
    kind: 'box',
    cls: 'pc-tbox3',
    render: (val) => `<u>${JSON.stringify(val)}</u>`,
  });
  configs['ft-refresh'] = { k: [1, 2] };
  const box = { dataset: { id: 'ft-refresh', fkey: 'k' }, innerHTML: '' };
  assert.equal(refreshFieldBox(box), true);
  assert.equal(box.innerHTML, '<u>[1,2]</u>');
});

test('refreshFieldBox：ranges 走 module 重渲内层（pc-rngrow）', () => {
  reactor.register({
    id: 'ft-refresh-rng',
    label: '区间重刷',
    storageKey: 'pocketcc.ft-refresh-rng.config',
    defaults: { rules: [] },
    toModuleCfg: (cfg) => cfg,
    fields: [{ key: 'rules', type: 'ranges', label: '区间' }],
  });
  configs['ft-refresh-rng'] = { rules: [{ from: 0, to: 5, count: 2 }] };
  const box = { dataset: { id: 'ft-refresh-rng', fkey: 'rules' }, innerHTML: '' };
  assert.equal(refreshFieldBox(box), true);
  assert.match(box.innerHTML, /pc-rngrow/);
});

test('refreshFieldBox：uidlist 走 module 重渲内层（pc-ulisttop，T5 已注册）', () => {
  reactor.register({
    id: 'ft-refresh-old',
    label: '旧表重刷',
    storageKey: 'pocketcc.ft-refresh-old.config',
    defaults: { friends: [] },
    toModuleCfg: (cfg) => cfg,
    fields: [{ key: 'friends', type: 'uidlist', label: '好友' }],
  });
  configs['ft-refresh-old'] = { friends: [] };
  const box = { dataset: { id: 'ft-refresh-old', fkey: 'friends' }, innerHTML: '' };
  assert.equal(refreshFieldBox(box), true);
  assert.match(box.innerHTML, /pc-ulisttop/);
});

// uidlist 是「行集 = 配置数组」的清单：assemble/sync 必须按当前数组整块重画。
// 回归：只绑现存行会把导入设置/降级补载换来的新行挡在屏外（组员名单导入后看着「没过去」）。
/** 最小 .pc-ulist 容器 stub：无子节点、无焦点（mountUidList 只做 innerHTML 重画 + 事件绑定） */
function makeUidListBox(id, fkey) {
  return {
    dataset: { id, fkey },
    innerHTML: '',
    querySelector: () => null,
    querySelectorAll: () => [],
    getRootNode: () => null,
    contains: () => false,
  };
}

test('uidlist sync（导入/降级补载回写）：按配置数组整块重画，旧占位被换掉', () => {
  reactor.register({
    id: 'ft-ulist-sync',
    label: '名单回写',
    storageKey: 'pocketcc.ft-ulist-sync.config',
    defaults: { friends: [] },
    toModuleCfg: (cfg) => cfg,
    fields: [{ key: 'friends', type: 'uidlist', max: 100, itemCheck: true }],
  });
  configs['ft-ulist-sync'] = {
    friends: [
      { uid: '15588957458672', name: '书院 JOY', on: true },
      { uid: '15591945081072', name: '书院 小北', on: true },
    ],
  };
  const box = makeUidListBox('ft-ulist-sync', 'friends');
  box.innerHTML = '<div class="pc-rnghint">无玩家，点右上＋添加</div>'; // 面板停在导入前的空态
  uidlistType.sync(box, { commit() {} });
  assert.doesNotMatch(box.innerHTML, /无玩家/);
  assert.equal((box.innerHTML.match(/class="pc-uidwrap pc-uli"/g) || []).length, 2);
  assert.match(box.innerHTML, /书院 小北/);
  assert.match(box.innerHTML, /checked/); // on:true 行勾选态随重画回来
});

test('uidlist sync：行内正在输入 UID 时不动 DOM（不打断编辑、不重复绑定）', () => {
  reactor.register({
    id: 'ft-ulist-editing',
    label: '名单编辑中',
    storageKey: 'pocketcc.ft-ulist-editing.config',
    defaults: { friends: [] },
    toModuleCfg: (cfg) => cfg,
    fields: [{ key: 'friends', type: 'uidlist' }],
  });
  configs['ft-ulist-editing'] = { friends: [{ uid: '1', name: '甲', on: true }] };
  const snapshot = '<div class="pc-rnghint">无玩家，点右上＋添加</div>';
  const box = makeUidListBox('ft-ulist-editing', 'friends');
  box.innerHTML = snapshot;
  box.getRootNode = () => ({ activeElement: { tagName: 'INPUT' } });
  box.contains = () => true;
  uidlistType.sync(box, { commit() {} });
  assert.equal(box.innerHTML, snapshot);
});

// ───────────── ranges 事件级 dispatch（T1：module.events run 纯逻辑 + commit 契约） ─────────────
// 直接调 rangesType.events[i].run(e, ctx)，ctx 用最小 stub（commit/refresh 计数 spy），
// 验证迁移后的交互时序与「每次提交恰调一次 commit」契约。行号靠 data-idx（列头行无此属性，防 off-by-one）。

/** 行内数字格 stub：closest('.pc-rngrow[data-idx]') 返回带 data-idx 的行 */
function rngInput(idx, part, value) {
  return {
    value,
    dataset: { part },
    closest: (sel) => (sel === '.pc-rngrow[data-idx]' ? { dataset: { idx: String(idx) } } : null),
  };
}
/** ranges ctx stub：c/fd 真实形状，commit/refresh 为计数 spy */
function rngCtx(list) {
  const calls = { commit: 0, refresh: 0 };
  return {
    ctx: {
      c: { rules: list },
      fd: { key: 'rules' },
      commit: () => calls.commit++,
      refresh: () => calls.refresh++,
    },
    calls,
  };
}
/** 增/删按钮 stub：closest 命中自身类时返回按钮自身（带 closest，照真实 DOM 语义），run 内再区分 del/add */
function rngButton(kind, idx) {
  const btn = {
    closest: (sel) => {
      if (sel === '.pc-rngdel') return kind === 'del' ? btn : null;
      if (sel === '.pc-rngadd') return kind === 'add' ? btn : null;
      if (sel === '.pc-rngrow[data-idx]') return { dataset: { idx: String(idx) } };
      return null;
    },
  };
  return btn;
}
const evOf = (on) => rangesType.events.find((e) => e.on === on);

test('ranges events 声明：input/change/click 三路 + sel 正确', () => {
  assert.equal(rangesType.events.length, 3);
  assert.equal(evOf('input').sel, '.pc-rngn');
  assert.equal(evOf('change').sel, '.pc-rngn');
  assert.equal(evOf('click').sel, '.pc-rngdel,.pc-rngadd');
});

test('ranges input：只 mutate 内存，不 commit 不 refresh（未失焦编辑保活）', () => {
  const list = [{ from: 0, to: 10, count: 1 }];
  const { ctx, calls } = rngCtx(list);
  evOf('input').run({ target: rngInput(0, 'to', '999') }, ctx);
  assert.equal(list[0].to, 999);
  assert.equal(calls.commit, 0);
  assert.equal(calls.refresh, 0);
});

test('ranges input：非法值（NaN/负）不写内存', () => {
  const list = [{ from: 0, to: 10, count: 1 }];
  const { ctx } = rngCtx(list);
  evOf('input').run({ target: rngInput(0, 'to', 'abc') }, ctx);
  evOf('input').run({ target: rngInput(0, 'from', '-5') }, ctx);
  assert.deepEqual(list[0], { from: 0, to: 10, count: 1 });
});

test('ranges change：钳制负值归 0 + 回写输入框 + commit 恰一次', () => {
  const list = [{ from: 0, to: 10, count: 1 }];
  const { ctx, calls } = rngCtx(list);
  const inp = rngInput(0, 'count', '-7');
  evOf('change').run({ target: inp }, ctx);
  assert.equal(list[0].count, 0);
  assert.equal(inp.value, 0);
  assert.equal(calls.commit, 1);
  assert.equal(calls.refresh, 0);
});

test('ranges click 增行：接上一档上界 + refresh + commit 恰一次', () => {
  const list = [{ from: 0, to: 300, count: 3 }];
  const { ctx, calls } = rngCtx(list);
  evOf('click').run({ target: rngButton('add', 0) }, ctx);
  assert.deepEqual(list[1], { from: 300, to: 0, count: 0 });
  assert.equal(calls.refresh, 1);
  assert.equal(calls.commit, 1);
});

test('ranges click 首档增行：from 从 0 起', () => {
  const list = [];
  const { ctx } = rngCtx(list);
  evOf('click').run({ target: rngButton('add', 0) }, ctx);
  assert.deepEqual(list[0], { from: 0, to: 0, count: 0 });
});

test('ranges click 删行：按 data-idx splice + refresh + commit 恰一次', () => {
  const list = [
    { from: 0, to: 100, count: 1 },
    { from: 100, to: 200, count: 2 },
  ];
  const { ctx, calls } = rngCtx(list);
  evOf('click').run({ target: rngButton('del', 0) }, ctx);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0], { from: 100, to: 200, count: 2 });
  assert.equal(calls.refresh, 1);
  assert.equal(calls.commit, 1);
});

test('ranges 行号越界：input/change 丢弃不写（防 off-by-one 末行越界）', () => {
  const list = [{ from: 0, to: 10, count: 1 }];
  const { ctx, calls } = rngCtx(list);
  evOf('input').run({ target: rngInput(5, 'to', '999') }, ctx);
  evOf('change').run({ target: rngInput(5, 'to', '999') }, ctx);
  assert.deepEqual(list[0], { from: 0, to: 10, count: 1 });
  assert.equal(calls.commit, 0);
});

test('ranges 数组初始化：c[key] 非数组时就地置 []（镜像旧 boxTarget）', () => {
  const calls = { commit: 0, refresh: 0 };
  const ctx = {
    c: {},
    fd: { key: 'rules' },
    commit: () => calls.commit++,
    refresh: () => calls.refresh++,
  };
  evOf('click').run({ target: rngButton('add', 0) }, ctx);
  assert.deepEqual(ctx.c.rules, [{ from: 0, to: 0, count: 0 }]);
});

// ───────────── huntlist 事件级 dispatch（T2：catalog 对齐 / key 反查 / 数量钳制 + commit 契约） ─────────────
// 直接调 huntlistType.events[i].run(e, ctx)。三路均 on:'change'，按 sel 区分（chk/sel/n）。
// 关键差异：alignCatalog 每次把 c[fd.key] 重建为新数组，故断言读 ctx.c.list（非传入引用）。

const HL_CATALOG = [
  {
    key: 'wolf',
    label: '狼',
    maxCount: 0,
    defaultCount: 0,
    defaultMode: 'normal',
    defaultOn: true,
  },
  {
    key: 'star',
    label: '星',
    maxCount: 10,
    defaultCount: 2,
    defaultMode: 'rally',
    defaultOn: false,
  },
];
/** huntlist ctx stub：fd.catalog 驱动行集，commit/refresh 计数 spy */
function hlCtx(stored) {
  const calls = { commit: 0, refresh: 0 };
  return {
    ctx: {
      c: { list: stored },
      fd: { key: 'list', catalog: HL_CATALOG },
      commit: () => calls.commit++,
      refresh: () => calls.refresh++,
    },
    calls,
  };
}
/** 行内控件 stub：closest('.pc-hlrow') 给 hkey（key 反查优先），closest('.pc-hlrow[data-idx]') 给 idx（回落） */
function hlEl(hkey, idx, part, props = {}) {
  return {
    dataset: { part },
    value: props.value,
    checked: props.checked,
    closest: (sel) => {
      if (sel === '.pc-hlrow') return hkey == null ? null : { dataset: { hkey } };
      if (sel === '.pc-hlrow[data-idx]') return { dataset: { idx: String(idx) } };
      return null;
    },
  };
}
const hlEv = (sel) => huntlistType.events.find((e) => e.sel === sel);

test('huntlist events 声明：三路 change（chk/sel/n）+ 两路 click（lvbtn/lvact）', () => {
  assert.equal(huntlistType.events.length, 5);
  const changes = huntlistType.events.filter((e) => e.on === 'change');
  assert.deepEqual(
    changes.map((e) => e.sel),
    ['.pc-hlchk', '.pc-hlsel', '.pc-hln'],
  );
  const clicks = huntlistType.events.filter((e) => e.on === 'click');
  assert.deepEqual(
    clicks.map((e) => e.sel),
    ['.pc-lvbtn', '[data-lvact]'],
  );
});

test('huntlist catalog 对齐：乱序保留已存值 / 补缺行 / 目录外历史行原样附在末尾', () => {
  // 存档：star 在前（乱序）+ ghost（当前目录里没有：切图/换季的旧行）+ 缺 wolf
  const stored = [
    { key: 'star', count: 5, mode: 'rally', on: true },
    { key: 'ghost', count: 9, mode: 'x', on: true },
  ];
  const { ctx, calls } = hlCtx(stored);
  hlEv('.pc-hlchk').run({ target: hlEl('wolf', 0, 'on', { checked: false }) }, ctx);
  const list = ctx.c.list;
  assert.deepEqual(
    list.map((r) => r.key),
    ['wolf', 'star', 'ghost'], // 目录行按目录序在前，历史行垫后
  );
  assert.equal(list[0].on, false); // 本次写入
  assert.deepEqual(list[1], { key: 'star', count: 5, mode: 'rally', on: true }); // 已存值保留
  assert.deepEqual(list[2], { key: 'ghost', count: 9, mode: 'x', on: true }); // 历史行不剔除（账号级设置）
  assert.equal(calls.commit, 1);
});

test('huntlist 换图/换季不刷走设置：目录换了一批行，旧行连同上限/勾选/等级仍在存档里', () => {
  // 上一季的 KVK 行（9201/9202）带用户设置；本季目录换成 9001/9002 + 难民营
  const stored = [
    { key: 'kvk:9201', count: 4, mode: 'single', on: true, lvMin: 2, lvMax: 3 },
    { key: 'kvk:9202', count: 2, mode: 'rally5', on: true },
  ];
  const cur = [
    { key: 'kvk:9001', defaultCount: 1, defaultMode: 'single', defaultOn: false },
    { key: 'refugeeCamp', defaultCount: 1, defaultMode: 'rally5', defaultOn: false },
  ];
  const ctx = {
    c: { list: stored },
    fd: { key: 'list', catalog: cur },
    commit() {},
    refresh() {},
  };
  hlEv('.pc-hlsel').run({ target: hlEl('kvk:9001', 0, 'mode', { value: 'single' }) }, ctx);
  const list = ctx.c.list;
  assert.deepEqual(
    list.map((r) => r.key),
    ['kvk:9001', 'refugeeCamp', 'kvk:9201', 'kvk:9202'],
  );
  assert.deepEqual(
    list.filter((r) => r.key.startsWith('kvk:92')),
    [
      { key: 'kvk:9201', count: 4, mode: 'single', on: true, lvMin: 2, lvMax: 3 },
      { key: 'kvk:9202', count: 2, mode: 'rally5', on: true },
    ],
  );
});

test('huntlist key 反查：DOM 行序与 catalog 错位时按 hkey 写对行', () => {
  const stored = [
    { key: 'wolf', count: 0, mode: 'normal', on: true },
    { key: 'star', count: 2, mode: 'rally', on: false },
  ];
  const { ctx, calls } = hlCtx(stored);
  // star 的 hkey 但 data-idx=0（目录刷新重排后视觉行序错位）
  hlEv('.pc-hlsel').run({ target: hlEl('star', 0, 'mode', { value: 'siege' }) }, ctx);
  const list = ctx.c.list;
  assert.equal(list[1].mode, 'siege'); // 写到 star（key 反查）而非 idx0 的 wolf
  assert.equal(list[0].mode, 'normal');
  assert.equal(calls.commit, 1);
});

test('huntlist 数量：超该行硬上限钳位 + 回写 + commit 一次', () => {
  const { ctx, calls } = hlCtx([]);
  const el = hlEl('star', 1, 'count', { value: '99' });
  hlEv('.pc-hln').run({ target: el }, ctx);
  assert.equal(ctx.c.list[1].count, 10); // star.maxCount=10
  assert.equal(el.value, 10);
  assert.equal(calls.commit, 1);
});

test('huntlist 数量：0/负归 0 且留空回写（placeholder 不限）；无上限不钳制', () => {
  const { ctx } = hlCtx([]);
  const zero = hlEl('wolf', 0, 'count', { value: '0' });
  hlEv('.pc-hln').run({ target: zero }, ctx);
  assert.equal(ctx.c.list[0].count, 0);
  assert.equal(zero.value, ''); // 0 留空
  const neg = hlEl('wolf', 0, 'count', { value: '-3' });
  hlEv('.pc-hln').run({ target: neg }, ctx);
  assert.equal(ctx.c.list[0].count, 0);
  assert.equal(neg.value, '');
  const big = hlEl('wolf', 0, 'count', { value: '99' });
  hlEv('.pc-hln').run({ target: big }, ctx);
  assert.equal(ctx.c.list[0].count, 99); // wolf.maxCount=0 → 无上限
  assert.equal(big.value, 99);
});

test('huntlist mode：字符串键就地写回 + commit 恰一次（不 refresh）', () => {
  const { ctx, calls } = hlCtx([]);
  hlEv('.pc-hlsel').run({ target: hlEl('wolf', 0, 'mode', { value: 'rally' }) }, ctx);
  assert.equal(ctx.c.list[0].mode, 'rally');
  assert.equal(calls.commit, 1);
  assert.equal(calls.refresh, 0);
});

test('huntlist on：bool 就地写回 + commit 恰一次', () => {
  const { ctx, calls } = hlCtx([]);
  hlEv('.pc-hlchk').run({ target: hlEl('star', 1, 'on', { checked: true }) }, ctx);
  assert.equal(ctx.c.list[1].on, true);
  assert.equal(calls.commit, 1);
});

test('huntlist 越界 hkey：resolveRow 返回 null，不写不 commit', () => {
  const { ctx, calls } = hlCtx([]);
  hlEv('.pc-hln').run({ target: hlEl('nonexistent', 99, 'count', { value: '5' }) }, ctx);
  assert.equal(calls.commit, 0);
  assert.equal(ctx.c.list.length, 2); // 仅对齐，无写入
});

test('huntlist 无 catalog：不对齐，按存档原序 key 反查（防御分支）', () => {
  const calls = { commit: 0, refresh: 0 };
  const stored = [{ key: 'wolf', count: 1, mode: 'normal', on: true }];
  const ctx = {
    c: { list: stored },
    fd: { key: 'list' }, // 无 catalog
    commit: () => calls.commit++,
    refresh: () => calls.refresh++,
  };
  hlEv('.pc-hlsel').run({ target: hlEl('wolf', 0, 'mode', { value: 'rally' }) }, ctx);
  assert.equal(ctx.c.list, stored); // 未重建（同一引用）
  assert.equal(stored[0].mode, 'rally');
  assert.equal(calls.commit, 1);
});

// ───────────── huntlist 双目（本服图/KVK 图）并集：渲染只出当前图，存档按并集对齐 ─────────────
// 目录随图变（KVK 图行集来自 auto_hunt×130137 派生）时，若仍用渲染目录对齐存档，切图就会把另一张图的行整批剔掉。

const HL_HOME_ROW = {
  key: 'h:warlord',
  label: '本服战锤',
  maxCount: 0,
  defaultCount: 1,
  defaultMode: 'rally5',
  defaultOn: false,
  levelMode: 'server',
};
const HL_KVK_ROW = {
  key: 'kvk:9101',
  label: 'KVK 星级怪',
  maxCount: 5,
  defaultCount: 1,
  defaultMode: 'single',
  defaultOn: false,
  levelMode: 'star',
  pointType: 1,
};
const HL_CAMP_ROW = {
  key: 'refugeeCamp',
  label: '难民营',
  maxCount: 0,
  defaultCount: 1,
  defaultMode: 'rally5',
  defaultOn: false,
  openItem: 1700039,
};

/** KVK 图上下文：渲染目录 = [KVK 行, 难民营]，对齐并集 = [本服行, KVK 行, 难民营] */
function hlKvkCtx(stored) {
  const calls = { commit: 0, refresh: 0 };
  return {
    ctx: {
      c: { list: stored },
      fd: {
        key: 'list',
        catalog: [HL_KVK_ROW, HL_CAMP_ROW],
        get storageCatalog() {
          return [HL_HOME_ROW, HL_KVK_ROW, HL_CAMP_ROW];
        },
      },
      commit: () => calls.commit++,
      refresh: () => calls.refresh++,
    },
    calls,
  };
}

test('huntlist 并集对齐：渲染只出当前图的行，另一张图的存档不丢', () => {
  const stored = [{ key: 'h:warlord', count: 3, mode: 'rally10', on: true }];
  const { ctx, calls } = hlKvkCtx(stored);
  hlEv('.pc-hlchk').run({ target: hlEl('kvk:9101', 0, 'on', { checked: true }) }, ctx);
  const list = ctx.c.list;
  assert.deepEqual(
    list.map((r) => r.key),
    ['h:warlord', 'kvk:9101', 'refugeeCamp'],
  );
  assert.equal(list[0].count, 3); // 本服行原值保留（切图不丢）
  assert.equal(list[0].mode, 'rally10');
  assert.equal(list[1].on, true); // 本次写入
  assert.equal(list[2].on, false); // 缺行按默认补齐
  assert.equal(calls.commit, 1);
});

test('huntlist 行目录按 key 查：对齐并集与渲染目录下标不同也不串行', () => {
  const { ctx } = hlKvkCtx([]);
  // 对齐后 kvk 行下标=1，而渲染目录下标 1 是难民营 → 若按 idx 取目录行，上限会取错（0=不限）
  const el = hlEl('kvk:9101', 0, 'count', { value: '9' });
  hlEv('.pc-hln').run({ target: el }, ctx);
  assert.equal(ctx.c.list[1].count, 5); // 命中 KVK 行自身 maxCount=5
  assert.equal(el.value, 5);
});

test('huntlist 星级行弹层文案：levelMode=star 用「星级」，其余仍「等级」', () => {
  const seen = { name: '', sub: '', hint: '' };
  const mkInput = () => {
    const el = {
      value: '',
      min: 0,
      max: 0,
      step: 0,
      placeholder: '',
      aria: '',
      setAttribute(k, v) {
        if (k === 'aria-label') this.aria = v;
      },
      removeAttribute() {},
      focus() {},
    };
    return el;
  };
  const from = mkInput();
  const to = mkInput();
  const dlg = {
    dataset: {},
    querySelector(sel) {
      if (sel === '.pc-lvfrom') return from;
      if (sel === '.pc-lvto') return to;
      if (sel === '.pc-lvname')
        return {
          set textContent(v) {
            seen.name = v;
          },
        };
      if (sel === '.pc-lvsub')
        return {
          set textContent(v) {
            seen.sub = v;
          },
        };
      if (sel === '.pc-lvhint')
        return {
          set textContent(v) {
            seen.hint = v;
          },
        };
      return null;
    },
    showModal() {},
    setAttribute() {},
  };
  const bounds = {
    min: 1,
    max: 5,
    defMin: 1,
    defMax: 5,
    step: 1,
    hint: '星级 1–5 · 按 910032 折算搜索等级',
  };
  const run = (mo) => {
    const ctx = {
      c: { list: [] },
      fd: { key: 'list', catalog: [mo], levelBounds: () => bounds },
      box: { querySelector: (sel) => (sel === '.pc-lvdlg' ? dlg : null) },
      commit() {},
      refresh() {},
    };
    const btn = {
      dataset: { lv: mo.key },
      closest: (sel) => {
        if (sel === '.pc-lvbtn') return btn;
        if (sel === '.pc-hlrow') return { dataset: { hkey: mo.key } };
        return null;
      },
    };
    hlEv('.pc-lvbtn').run({ target: btn }, ctx);
  };
  run(HL_KVK_ROW);
  assert.match(seen.name, /星级区间$/);
  assert.equal(from.aria, '起始星级');
  assert.equal(to.aria, '结束星级');
  assert.match(seen.sub, /910032/);
  assert.equal(from.value, 1); // 未自定义 → 预填系统默认
  run({ ...HL_HOME_ROW, pointType: 3 });
  assert.match(seen.name, /等级区间$/);
  assert.equal(from.aria, '起始等级');
});

// ───────────── farmrules 事件级 dispatch + mount 生命周期（T2：数据事件走 dispatcher / 浮层走 mount） ─────────────
// 数据事件直调 farmrulesType.events[i].run(e, ctx)；listOf 就地 mutate（不重建数组），故断言读传入 list。
// frEl.closest('.pc-frrow') 返回 null → syncRowGroupsUi 早退（数据级单测；UI 就地刷新由快照渲染等价覆盖）。
// mount 用最小 panel/document 桩验证：Popover 探测→类名、click/scroll(捕获) 注册、降级 debug。

const FR_FD = {
  key: 'frules',
  familyOptions: [
    { value: 7, label: '金矿', short: '金' },
    { value: 16, label: '雷神', short: '雷' },
  ],
  presetOptions: [
    { value: 1, label: '战斗1' },
    { value: 2, label: '战斗2' },
  ],
};
/** farmrules ctx stub：c 带 enabled/intentEnabled，box.closest('.pc-sec')→sec→enCb，commit/refresh/syncChecks 计数 spy */
function frCtx(list) {
  const calls = { commit: 0, refresh: 0, syncChecks: 0, syncChecksSec: null };
  const enCb = { checked: true };
  const sec = { querySelector: (sel) => (sel === '.pc-en[data-id="ft-fr"]' ? enCb : null) };
  const box = { closest: (sel) => (sel === '.pc-sec' ? sec : null) };
  return {
    ctx: {
      c: { frules: list, enabled: true, intentEnabled: true },
      fd: FR_FD,
      fid: 'ft-fr',
      box,
      commit: () => calls.commit++,
      refresh: () => calls.refresh++,
      syncChecks: (s) => {
        calls.syncChecks++;
        calls.syncChecksSec = s;
      },
    },
    calls,
    enCb,
    sec,
  };
}
/** 行内控件 stub（change 用）：closest('.pc-frrow[data-idx]') 给行号，'.pc-frrow' 返回 null 跳过 UI 刷新 */
function frEl(idx, part, props = {}) {
  return {
    dataset: { part },
    value: props.value,
    checked: props.checked,
    closest: (sel) => (sel === '.pc-frrow[data-idx]' ? { dataset: { idx: String(idx) } } : null),
  };
}
/** 增/删按钮 stub（click 用）：closest 命中自身类返回按钮自身（带 closest，照真实 DOM 语义） */
function frButton(kind, idx) {
  const btn = {
    closest: (sel) => {
      if (sel === '.pc-frdel') return kind === 'del' ? btn : null;
      if (sel === '.pc-fradd') return kind === 'add' ? btn : null;
      if (sel === '.pc-frrow[data-idx]') return { dataset: { idx: String(idx) } };
      return null;
    },
  };
  return btn;
}
const frEv = (sel) => farmrulesType.events.find((e) => e.sel === sel);

test('farmrules events 声明：change(frkin/frskillin/frsel) + click(增删/归还)，mount 为函数', () => {
  assert.equal(farmrulesType.events.length, 5);
  assert.equal(frEv('.pc-frkin').on, 'change');
  assert.equal(frEv('.pc-frskillin').on, 'change');
  assert.equal(frEv('.pc-frsel').on, 'change');
  assert.equal(frEv('.pc-frdel,.pc-fradd').on, 'click');
  assert.equal(frEv('.pc-frrestore').on, 'click');
  assert.equal(typeof farmrulesType.mount, 'function');
});

test('farmrules skill 位：布尔写回 + commit 恰一次（不 refresh，独立类名不走 frkin 分流）', () => {
  const list = [{ preset: 1, families: [7], kinds: ['tower'] }];
  const { ctx, calls } = frCtx(list);
  frEv('.pc-frskillin').run({ target: frEl(0, 'skill', { checked: true }) }, ctx);
  assert.equal(list[0].skill, true);
  assert.equal(calls.commit, 1);
  assert.equal(calls.refresh, 0);
  frEv('.pc-frskillin').run({ target: frEl(0, 'skill', { checked: false }) }, ctx);
  assert.equal(list[0].skill, false);
});

test('farmrules 归还按钮：发 bus 固定事件 FARM_SKILL_RESTORE + commit（core/ui 不反查 feat）', () => {
  const list = [{ preset: 1, families: [7], kinds: ['tower'] }];
  const { ctx, calls } = frCtx(list);
  const got = [];
  const off = bus.on(EVT.FARM_SKILL_RESTORE, (p) => got.push(p));
  try {
    frEv('.pc-frrestore').run({ target: {} }, ctx);
  } finally {
    off();
  }
  assert.equal(got.length, 1);
  assert.equal(calls.commit, 1);
});

test('farmrules family 勾选：families 存数字 + commit 恰一次（不 refresh）', () => {
  const list = [{ preset: 1, families: [7], kinds: ['tower'] }];
  const { ctx, calls } = frCtx(list);
  frEv('.pc-frkin').run({ target: frEl(0, 'family', { value: '16', checked: true }) }, ctx);
  assert.deepEqual(list[0].families, [7, 16]);
  assert.equal(calls.commit, 1);
  assert.equal(calls.refresh, 0);
});

test('farmrules kind 勾选/取消：kinds 存字符串，取消即移除', () => {
  const list = [{ preset: 1, families: [7], kinds: ['tower'] }];
  const { ctx } = frCtx(list);
  frEv('.pc-frkin').run({ target: frEl(0, 'kind', { value: 'relic', checked: true }) }, ctx);
  assert.deepEqual(list[0].kinds, ['tower', 'relic']);
  frEv('.pc-frkin').run({ target: frEl(0, 'kind', { value: 'tower', checked: false }) }, ctx);
  assert.deepEqual(list[0].kinds, ['relic']);
});

test('farmrules 只剩雷神(16)：保留已勾遗迹（金/雷无6级田但保留多选权利，由 feat 侧限定油/粮候选）', () => {
  const list = [{ preset: 1, families: [7, 16], kinds: ['relic', 'tower'] }];
  const { ctx } = frCtx(list);
  frEv('.pc-frkin').run({ target: frEl(0, 'family', { value: '7', checked: false }) }, ctx);
  assert.deepEqual(list[0].families, [16]);
  assert.deepEqual(list[0].kinds, ['relic', 'tower']); // relic 仍保留，勾选权不随只剩雷神被剥掉
});

test('farmrules preset 单选：写回整数 + refresh + commit 各恰一次', () => {
  const list = [{ preset: 1, families: [7], kinds: [] }];
  const { ctx, calls } = frCtx(list);
  frEv('.pc-frsel').run({ target: frEl(0, 'preset', { value: '2' }) }, ctx);
  assert.equal(list[0].preset, 2);
  assert.equal(calls.refresh, 1);
  assert.equal(calls.commit, 1);
});

test('farmrules 增行：取第一支空闲预设 + 关总开关 + 回写卡片勾选 + syncChecks', () => {
  const list = [{ preset: 1, families: [7], kinds: ['tower'] }];
  const { ctx, calls, enCb, sec } = frCtx(list);
  frEv('.pc-frdel,.pc-fradd').run({ target: frButton('add', 0) }, ctx);
  assert.deepEqual(list[1], { preset: 2, families: [7], kinds: ['tower', 'normal'] });
  assert.equal(ctx.c.enabled, false);
  assert.equal(ctx.c.intentEnabled, false);
  assert.equal(enCb.checked, false);
  assert.equal(calls.syncChecks, 1);
  assert.equal(calls.syncChecksSec, sec);
  assert.equal(calls.refresh, 1);
  assert.equal(calls.commit, 1);
});

test('farmrules 删行：按 data-idx splice + refresh + commit 各恰一次', () => {
  const list = [{ preset: 1 }, { preset: 2 }];
  const { ctx, calls } = frCtx(list);
  frEv('.pc-frdel,.pc-fradd').run({ target: frButton('del', 0) }, ctx);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0], { preset: 2 });
  assert.equal(calls.refresh, 1);
  assert.equal(calls.commit, 1);
});

test('farmrules 行号越界：change 丢弃不写不 commit', () => {
  const list = [{ preset: 1, families: [7], kinds: [] }];
  const { ctx, calls } = frCtx(list);
  frEv('.pc-frsel').run({ target: frEl(5, 'preset', { value: '2' }) }, ctx);
  assert.equal(list[0].preset, 1);
  assert.equal(calls.commit, 0);
});

test('farmrules 数组初始化：c[key] 非数组时增行就地置 []（镜像旧 boxTarget）', () => {
  const calls = { commit: 0, refresh: 0, syncChecks: 0 };
  const sec = { querySelector: () => null };
  const ctx = {
    c: { enabled: true, intentEnabled: true },
    fd: { key: 'frules' },
    fid: 'ft-fr',
    box: { closest: () => sec },
    commit: () => calls.commit++,
    refresh: () => calls.refresh++,
    syncChecks: () => calls.syncChecks++,
  };
  frEv('.pc-frdel,.pc-fradd').run({ target: frButton('add', 0) }, ctx);
  assert.deepEqual(ctx.c.frules, [{ preset: 1, families: [7], kinds: ['tower', 'normal'] }]);
});

test('farmrules mount：Popover 可用 → panel 加 pc-kindpop + 注册 beforetoggle/toggle/scroll(捕获)，不手写 click', () => {
  const added = [];
  const listeners = [];
  const panel = {
    classList: { add: (c) => added.push(c) },
    addEventListener: (on, fn, opts) => listeners.push({ on, opts }),
    querySelectorAll: () => [],
  };
  const origCreate = globalThis.document.createElement;
  globalThis.document.createElement = () => ({ showPopover() {}, hidePopover() {} });
  try {
    farmrulesType.mount(panel, { debug() {} });
  } finally {
    globalThis.document.createElement = origCreate;
  }
  assert.ok(added.includes('pc-kindpop'));
  // 开/关/点外/Esc 由 popovertarget + auto light dismiss 平台代劳，不再手写点击委托
  assert.ok(!listeners.some((l) => l.on === 'click'));
  for (const on of ['beforetoggle', 'toggle', 'scroll']) {
    const l = listeners.find((x) => x.on === on);
    assert.ok(l, `missing listener: ${on}`);
    // 捕获阶段：toggle/beforetoggle 不冒泡必须捕获，scroll 抓两层；兼容 true 简写与 {capture:true}
    assert.ok(l.opts === true || (l.opts && l.opts.capture === true));
  }
});

test('farmrules mount 降级：无 Popover API → 打 debug 且不加 pc-kindpop（流内撑开）', () => {
  const added = [];
  const logs = [];
  const panel = {
    classList: { add: (c) => added.push(c) },
    addEventListener: () => {},
    querySelectorAll: () => [],
  };
  const origCreate = globalThis.document.createElement;
  globalThis.document.createElement = () => ({}); // 无 showPopover/hidePopover
  try {
    farmrulesType.mount(panel, { debug: (m) => logs.push(m) });
  } finally {
    globalThis.document.createElement = origCreate;
  }
  assert.ok(!added.includes('pc-kindpop'));
  assert.equal(logs.length, 1);
});

test('mountTypeModules：装配期对声明 mount 的类型调一次（farmrules 浮层经此装配）', () => {
  const listeners = [];
  const panel = {
    classList: { add() {} },
    addEventListener: (on) => listeners.push(on),
    querySelectorAll: () => [],
  };
  const origCreate = globalThis.document.createElement;
  globalThis.document.createElement = () => ({ showPopover() {}, hidePopover() {} });
  try {
    mountTypeModules(panel, { debug() {} });
  } finally {
    globalThis.document.createElement = origCreate;
  }
  // farmrules.mount 注册了 beforetoggle/toggle/scroll；ranges/huntlist 无 mount 不贡献监听
  assert.ok(listeners.includes('beforetoggle'));
  assert.ok(listeners.includes('toggle'));
  assert.ok(listeners.includes('scroll'));
});

// ───────────── T3 内置注册（multiopts/minerules/timeranges/presetpool/infogrid 均 box 型） ─────────────
test('T3 内置注册：5 类型均在表且为 box 型（旧 FIELD_BOXES 已删，渲染走 module）', () => {
  assert.equal(getTypeModule('multiopts'), multioptsType);
  assert.equal(getTypeModule('minerules'), minerulesType);
  assert.equal(getTypeModule('timeranges'), timerangesType);
  assert.equal(getTypeModule('presetpool'), presetpoolType);
  assert.equal(getTypeModule('infogrid'), infogridType);
  for (const m of [multioptsType, minerulesType, timerangesType, presetpoolType, infogridType])
    assert.equal(m.kind, 'box');
});

// ───────────── multiopts 事件级 dispatch（T3：满额回弹只 refresh 不 commit / 全选退化取前 N） ─────────────
// 扁平 checkbox 栅格（无行下标）：change 读 e.target.value/checked，click 靠 closest 区分全选/清空。
const MO_OPTS = [
  { value: 1, label: '金' },
  { value: 2, label: '粮' },
  { value: 3, label: '油' },
];
/** multiopts ctx stub：c.opts 为选中 number[]，fd 带 options/maxSelect，commit/refresh 计数 spy */
function moCtx(list, fd) {
  const calls = { commit: 0, refresh: 0 };
  return {
    ctx: {
      c: { opts: list },
      fd: Object.assign({ key: 'opts', options: MO_OPTS }, fd),
      commit: () => calls.commit++,
      refresh: () => calls.refresh++,
    },
    calls,
  };
}
const moChk = (value, checked) => ({ value: String(value), checked });
function moButton(kind) {
  const btn = {
    closest: (sel) => {
      if (sel === '.pc-moptall') return kind === 'all' ? btn : null;
      if (sel === '.pc-moptnone') return kind === 'none' ? btn : null;
      return null;
    },
  };
  return btn;
}
const moEv = (on) => multioptsType.events.find((e) => e.on === on);

test('multiopts events 声明：change(moptchk) + click(全选/清空)', () => {
  assert.equal(multioptsType.events.length, 2);
  assert.equal(moEv('change').sel, '.pc-moptchk');
  assert.equal(moEv('click').sel, '.pc-moptall,.pc-moptnone');
});

test('multiopts 勾选/取消（无上限）：整批重存 + commit 一次，不 refresh', () => {
  const list = [1];
  const { ctx, calls } = moCtx(list);
  moEv('change').run({ target: moChk(2, true) }, ctx);
  assert.deepEqual(list, [1, 2]);
  moEv('change').run({ target: moChk(1, false) }, ctx);
  assert.deepEqual(list, [2]);
  assert.equal(calls.commit, 2);
  assert.equal(calls.refresh, 0);
});

test('multiopts 满额回弹：已达上限再勾 → 只 refresh 不 commit，配置不变', () => {
  const list = [1, 2];
  const { ctx, calls } = moCtx(list, { maxSelect: 2 });
  moEv('change').run({ target: moChk(3, true) }, ctx);
  assert.deepEqual(list, [1, 2]); // 不静默改配置
  assert.equal(calls.refresh, 1);
  assert.equal(calls.commit, 0);
});

test('multiopts 满额仍可取消已勾：splice + refresh + commit（只锁未勾的）', () => {
  const list = [1, 2];
  const { ctx, calls } = moCtx(list, { maxSelect: 2 });
  moEv('change').run({ target: moChk(1, false) }, ctx);
  assert.deepEqual(list, [2]);
  assert.equal(calls.refresh, 1);
  assert.equal(calls.commit, 1);
});

test('multiopts 未满勾选（有上限）：push + refresh + commit 各一次', () => {
  const list = [1];
  const { ctx, calls } = moCtx(list, { maxSelect: 3 });
  moEv('change').run({ target: moChk(2, true) }, ctx);
  assert.deepEqual(list, [1, 2]);
  assert.equal(calls.refresh, 1);
  assert.equal(calls.commit, 1);
});

test('multiopts 全选：无上限取全部 / 有上限退化取前 N + refresh + commit', () => {
  const a = moCtx([]);
  moEv('click').run({ target: moButton('all') }, a.ctx);
  assert.deepEqual(a.ctx.c.opts, [1, 2, 3]);
  assert.equal(a.calls.refresh, 1);
  assert.equal(a.calls.commit, 1);
  const b = moCtx([], { maxSelect: 2 });
  moEv('click').run({ target: moButton('all') }, b.ctx);
  assert.deepEqual(b.ctx.c.opts, [1, 2]); // 取前 2
});

test('multiopts 清空：list 归零 + refresh + commit', () => {
  const list = [1, 2];
  const { ctx, calls } = moCtx(list);
  moEv('click').run({ target: moButton('none') }, ctx);
  assert.deepEqual(list, []);
  assert.equal(calls.refresh, 1);
  assert.equal(calls.commit, 1);
});

test('multiopts options 函数形式 + 数组初始化：全选现扫 cfg / c[key] 非数组就地置 []', () => {
  const calls = { commit: 0, refresh: 0 };
  const ctx = {
    c: { pool: [{ value: 5 }, { value: 6 }] }, // 无 opts 键
    fd: { key: 'opts', options: (c) => c.pool },
    commit: () => calls.commit++,
    refresh: () => calls.refresh++,
  };
  moEv('click').run({ target: moButton('all') }, ctx);
  assert.deepEqual(ctx.c.opts, [5, 6]);
});

test('multiopts chips 渲染：4 列按钮块 + 隐藏 checkbox 包裹文字 + 满额置灰', () => {
  const html = multioptsType.render(
    [1],
    {
      key: 'team',
      label: '战斗预设',
      options: [
        { value: 1, label: '战斗1' },
        { value: 2, label: '战斗2' },
        { value: 3, label: '战斗3' },
      ],
      chips: true,
      maxSelect: 1,
    },
    { team: [1] },
  );
  assert.match(html, /class="pc-moptgrid pc-moptgridchips"/);
  assert.match(
    html,
    /<label class="pc-mopt pc-moptchip"><input type="checkbox" class="pc-moptchk" value="1" checked><span class="pc-moptlbl">战斗1<\/span><\/label>/,
  );
  assert.match(
    html,
    /<label class="pc-mopt pc-moptchip pc-moptdis"><input type="checkbox" class="pc-moptchk" value="2" disabled><span class="pc-moptlbl">战斗2<\/span><\/label>/,
  );
  assert.doesNotMatch(html, /grid-template-columns/);
  // 胶囊为默认形态：不声明 chips 也走按钮块；显式 chips:false 才退回勾选栅格
  assert.match(
    multioptsType.render([1], { key: 'ores', options: MO_OPTS }, {}),
    /class="pc-moptgrid pc-moptgridchips"/,
  );
  assert.match(
    multioptsType.render([1], { key: 'ores', options: MO_OPTS, chips: false }, {}),
    /<label class="pc-mopt">/,
  );
});

// ───────────── minerules 事件级 dispatch（T3：change 不重刷 / 星级也是下拉 / 加行关总开关） ─────────────
// 矿种/等级/星级 change 即落盘（原生 select 自持选中态，不 refresh）；增删行是结构变化，整块重刷。
const MR_FD = {
  key: 'mrules',
  options: [
    { value: 0, label: '不限' },
    { value: 1, label: '金矿' },
    { value: 2, label: '粮' },
  ],
  levelOptions: [{ value: 1 }, { value: 2 }, { value: 3 }],
  maxStar: 5,
};
/** minerules ctx stub：同 farmrules 口径（c 带 enabled/intentEnabled，box.closest('.pc-sec')→sec→enCb） */
function mrCtx(list) {
  const calls = { commit: 0, refresh: 0, syncChecks: 0, syncChecksSec: null };
  const enCb = { checked: true };
  const sec = { querySelector: (sel) => (sel === '.pc-en[data-id="ft-mr"]' ? enCb : null) };
  const box = { closest: (sel) => (sel === '.pc-sec' ? sec : null) };
  return {
    ctx: {
      c: { mrules: list, enabled: true, intentEnabled: true },
      fd: MR_FD,
      fid: 'ft-mr',
      box,
      commit: () => calls.commit++,
      refresh: () => calls.refresh++,
      syncChecks: (s) => {
        calls.syncChecks++;
        calls.syncChecksSec = s;
      },
    },
    calls,
    enCb,
    sec,
  };
}
function mrEl(idx, part, value) {
  return {
    value,
    dataset: { part },
    closest: (sel) => (sel === '.pc-mrrow[data-idx]' ? { dataset: { idx: String(idx) } } : null),
  };
}
function mrButton(kind, idx) {
  const btn = {
    closest: (sel) => {
      if (sel === '.pc-mrdel') return kind === 'del' ? btn : null;
      if (sel === '.pc-mradd') return kind === 'add' ? btn : null;
      if (sel === '.pc-mrrow[data-idx]') return { dataset: { idx: String(idx) } };
      return null;
    },
  };
  return btn;
}
const mrEv = (on) => minerulesType.events.find((e) => e.on === on);

test('minerules events 声明：change(mrsel) + click(增删)', () => {
  assert.equal(minerulesType.events.length, 2);
  assert.equal(mrEv('change').sel, '.pc-mrsel');
  assert.equal(mrEv('click').sel, '.pc-mrdel,.pc-mradd');
});

test('minerules 矿种/等级/星级 change：按 data-part 写维度 + commit 一次，不 refresh', () => {
  const list = [{ type: 0, level: 1, star: 0 }];
  const { ctx, calls } = mrCtx(list);
  mrEv('change').run({ target: mrEl(0, 'type', '2') }, ctx);
  assert.equal(list[0].type, 2);
  mrEv('change').run({ target: mrEl(0, 'level', '3') }, ctx);
  assert.equal(list[0].level, 3);
  mrEv('change').run({ target: mrEl(0, 'star', '4') }, ctx);
  assert.equal(list[0].star, 4);
  assert.equal(calls.commit, 3);
  assert.equal(calls.refresh, 0);
});

test('minerules change 非法值归 0（parseInt||0）', () => {
  const list = [{ type: 1, level: 1, star: 0 }];
  const { ctx } = mrCtx(list);
  mrEv('change').run({ target: mrEl(0, 'type', 'abc') }, ctx);
  assert.equal(list[0].type, 0);
});

test('minerules 星级 change：选具体星/不限 都直写 star，不走 toggle', () => {
  const list = [{ type: 1, level: 1, star: 0 }];
  const { ctx, calls } = mrCtx(list);
  mrEv('change').run({ target: mrEl(0, 'star', '3') }, ctx);
  assert.equal(list[0].star, 3);
  mrEv('change').run({ target: mrEl(0, 'star', '3') }, ctx); // 重复选同值仍直写，不做 toggle
  assert.equal(list[0].star, 3);
  mrEv('change').run({ target: mrEl(0, 'star', '0') }, ctx); // 0=不限
  assert.equal(list[0].star, 0);
  assert.equal(calls.commit, 3);
  assert.equal(calls.refresh, 0);
});

test('minerules 增行：默认矿种=第一个真实值/等级=最高/星=最高 + 关总开关 + syncChecks', () => {
  const list = [{ type: 1, level: 1, star: 1 }];
  const { ctx, calls, enCb, sec } = mrCtx(list);
  mrEv('click').run({ target: mrButton('add', 0) }, ctx);
  assert.deepEqual(list[1], { type: 1, level: 3, star: 5 });
  assert.equal(ctx.c.enabled, false);
  assert.equal(ctx.c.intentEnabled, false);
  assert.equal(enCb.checked, false);
  assert.equal(calls.syncChecks, 1);
  assert.equal(calls.syncChecksSec, sec);
  assert.equal(calls.refresh, 1);
  assert.equal(calls.commit, 1);
});

test('minerules 删行：按 data-idx splice + refresh + commit（不关总开关）', () => {
  const list = [{ type: 1 }, { type: 2 }];
  const { ctx, calls } = mrCtx(list);
  mrEv('click').run({ target: mrButton('del', 0) }, ctx);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0], { type: 2 });
  assert.equal(ctx.c.enabled, true); // 删行不暂停总开关
  assert.equal(calls.syncChecks, 0);
  assert.equal(calls.refresh, 1);
  assert.equal(calls.commit, 1);
});

test('minerules 行号越界：change 丢弃不写不 commit', () => {
  const list = [{ type: 1, level: 1, star: 0 }];
  const { ctx, calls } = mrCtx(list);
  mrEv('change').run({ target: mrEl(5, 'type', '2') }, ctx);
  assert.equal(list[0].type, 1);
  assert.equal(calls.commit, 0);
});

test('minerules 增行：options/levelOptions/maxStar 支持函数 + 数组初始化', () => {
  const calls = { commit: 0, refresh: 0, syncChecks: 0 };
  const sec = { querySelector: () => null };
  const ctx = {
    c: { enabled: true, intentEnabled: true, pool: [{ value: 9 }] }, // 无 mrules 键
    fd: {
      key: 'mrules',
      options: (c) => c.pool,
      levelOptions: () => [{ value: 4 }],
      maxStar: () => 3,
    },
    fid: 'ft-mr',
    box: { closest: () => sec },
    commit: () => calls.commit++,
    refresh: () => calls.refresh++,
    syncChecks: () => calls.syncChecks++,
  };
  mrEv('click').run({ target: mrButton('add', 0) }, ctx);
  assert.deepEqual(ctx.c.mrules, [{ type: 9, level: 4, star: 3 }]);
});

// ───────────── timeranges 事件级 dispatch（T3：input 只 mutate / change 提交不重刷 / 增行默认时段） ─────────────
function trCtx(list) {
  const calls = { commit: 0, refresh: 0 };
  return {
    ctx: {
      c: { trules: list },
      fd: { key: 'trules' },
      commit: () => calls.commit++,
      refresh: () => calls.refresh++,
    },
    calls,
  };
}
function trEl(idx, part, value) {
  return {
    value,
    dataset: { part },
    closest: (sel) => (sel === '.pc-trow[data-idx]' ? { dataset: { idx: String(idx) } } : null),
  };
}
function trButton(kind, idx) {
  const btn = {
    closest: (sel) => {
      if (sel === '.pc-tdel') return kind === 'del' ? btn : null;
      if (sel === '.pc-tradd') return kind === 'add' ? btn : null;
      if (sel === '.pc-trow[data-idx]') return { dataset: { idx: String(idx) } };
      return null;
    },
  };
  return btn;
}
const trEv = (on) => timerangesType.events.find((e) => e.on === on);

test('timeranges events 声明：input/change(tinp) + click(增删)', () => {
  assert.equal(timerangesType.events.length, 3);
  assert.equal(trEv('input').sel, '.pc-tinp');
  assert.equal(trEv('change').sel, '.pc-tinp');
  assert.equal(trEv('click').sel, '.pc-tdel,.pc-tradd');
});

test('timeranges input：只 mutate 内存（start/end），不 commit 不 refresh', () => {
  const list = [{ start: '09:00', end: '18:00' }];
  const { ctx, calls } = trCtx(list);
  trEv('input').run({ target: trEl(0, 'start', '08:30') }, ctx);
  trEv('input').run({ target: trEl(0, 'end', '20:00') }, ctx);
  assert.deepEqual(list[0], { start: '08:30', end: '20:00' });
  assert.equal(calls.commit, 0);
  assert.equal(calls.refresh, 0);
});

test('timeranges change：写回 + commit 一次，不 refresh（time 控件自持值）', () => {
  const list = [{ start: '09:00', end: '18:00' }];
  const { ctx, calls } = trCtx(list);
  trEv('change').run({ target: trEl(0, 'start', '10:00') }, ctx);
  assert.equal(list[0].start, '10:00');
  assert.equal(calls.commit, 1);
  assert.equal(calls.refresh, 0);
});

test('timeranges 增行：默认 09:00~18:00 + refresh + commit（不关总开关）', () => {
  const list = [];
  const { ctx, calls } = trCtx(list);
  trEv('click').run({ target: trButton('add', 0) }, ctx);
  assert.deepEqual(list[0], { start: '09:00', end: '18:00' });
  assert.equal(calls.refresh, 1);
  assert.equal(calls.commit, 1);
});

test('timeranges 删行 + 越界：splice / 越界 input 不写不 commit', () => {
  const list = [
    { start: '09:00', end: '18:00' },
    { start: '20:00', end: '22:00' },
  ];
  const { ctx, calls } = trCtx(list);
  trEv('click').run({ target: trButton('del', 0) }, ctx);
  assert.deepEqual(list, [{ start: '20:00', end: '22:00' }]);
  assert.equal(calls.commit, 1);
  trEv('input').run({ target: trEl(9, 'start', '01:00') }, ctx);
  assert.equal(calls.commit, 1); // 越界不新增提交
});

// ───────────── presetpool 事件级 dispatch（T3：跨行去重撞值回弹只 refresh 不 commit / 增行取空闲） ─────────────
function ppCtx(list, max) {
  const calls = { commit: 0, refresh: 0 };
  return {
    ctx: {
      c: { pp: list },
      fd: { key: 'pp', max },
      commit: () => calls.commit++,
      refresh: () => calls.refresh++,
    },
    calls,
  };
}
function ppEl(idx, value) {
  return {
    value,
    closest: (sel) => (sel === '.pc-pprow[data-idx]' ? { dataset: { idx: String(idx) } } : null),
  };
}
function ppButton(kind, idx) {
  const btn = {
    closest: (sel) => {
      if (sel === '.pc-ppdel') return kind === 'del' ? btn : null;
      if (sel === '.pc-ppadd') return kind === 'add' ? btn : null;
      if (sel === '.pc-pprow[data-idx]') return { dataset: { idx: String(idx) } };
      return null;
    },
  };
  return btn;
}
const ppEv = (on) => presetpoolType.events.find((e) => e.on === on);

test('presetpool events 声明：change(ppsel) + click(增删)', () => {
  assert.equal(presetpoolType.events.length, 2);
  assert.equal(ppEv('change').sel, '.pc-ppsel');
  assert.equal(ppEv('click').sel, '.pc-ppdel,.pc-ppadd');
});

test('presetpool 行号用「打野队列N」标识，不再用含义不明的 #N', () => {
  const html = presetpoolType.render(
    [1, 2],
    { label: '打野战斗预设池', max: 8 },
    { pp: [1, 2] },
    'fid',
  );
  assert.match(html, /<span class="pc-ppslot" title="打野队列顺序">打野队列1<\/span>/);
  assert.match(html, /<span class="pc-ppslot" title="打野队列顺序">打野队列2<\/span>/);
  assert.doesNotMatch(html, />#\d+</);
  assert.match(html, /aria-label="移出打野队列1"/);
});

test('presetpool 改选正常：写回 + refresh + commit 各一次', () => {
  const list = [1, 2];
  const { ctx, calls } = ppCtx(list, 8);
  ppEv('change').run({ target: ppEl(0, '3') }, ctx);
  assert.deepEqual(list, [3, 2]);
  assert.equal(calls.refresh, 1);
  assert.equal(calls.commit, 1);
});

test('presetpool 跨行去重：撞已占用值 → 只 refresh 不 commit，配置不变', () => {
  const list = [1, 2];
  const { ctx, calls } = ppCtx(list, 8);
  ppEv('change').run({ target: ppEl(0, '2') }, ctx); // 2 已被行1占用
  assert.deepEqual(list, [1, 2]);
  assert.equal(calls.refresh, 1);
  assert.equal(calls.commit, 0);
});

test('presetpool 选回本行当前值：不算去重（list[idx]===v）+ refresh + commit', () => {
  const list = [1, 2];
  const { ctx, calls } = ppCtx(list, 8);
  ppEv('change').run({ target: ppEl(0, '1') }, ctx);
  assert.deepEqual(list, [1, 2]);
  assert.equal(calls.refresh, 1);
  assert.equal(calls.commit, 1);
});

test('presetpool 增行：取第一空闲预设号 + refresh + commit', () => {
  const list = [1, 2];
  const { ctx, calls } = ppCtx(list, 8);
  ppEv('click').run({ target: ppButton('add', 0) }, ctx);
  assert.deepEqual(list, [1, 2, 3]);
  assert.equal(calls.refresh, 1);
  assert.equal(calls.commit, 1);
});

test('presetpool 增行达上限：忽略（＋已 disabled 兜底），不 refresh 不 commit', () => {
  const list = [1, 2];
  const { ctx, calls } = ppCtx(list, 2);
  ppEv('click').run({ target: ppButton('add', 0) }, ctx);
  assert.deepEqual(list, [1, 2]);
  assert.equal(calls.refresh, 0);
  assert.equal(calls.commit, 0);
});

test('presetpool 删行 + 数组初始化：splice / c[key] 非数组增行就地置 [1]', () => {
  const list = [1, 2, 3];
  const { ctx, calls } = ppCtx(list, 8);
  ppEv('click').run({ target: ppButton('del', 1) }, ctx);
  assert.deepEqual(list, [1, 3]);
  assert.equal(calls.commit, 1);
  const init = ppCtx(undefined, 8);
  init.ctx.c = {}; // 无 pp 键
  ppEv('click').run({ target: ppButton('add', 0) }, init.ctx);
  assert.deepEqual(init.ctx.c.pp, [1]);
});

// ───────────── infogrid（T3：纯只读无 events，行集来自 fd.rows(c)） ─────────────
test('infogrid 注册：box 型只读，无 events（纯展示不写配置）', () => {
  const mod = getTypeModule('infogrid');
  assert.equal(mod, infogridType);
  assert.equal(mod.cls, 'pc-igraphbox');
  assert.equal(mod.events, undefined);
  assert.equal(typeof mod.render, 'function');
});

test('infogrid render：行集来自 fd.rows(c)，固定列栅格 + 右对齐（不读 val）', () => {
  const fd = {
    label: '密所',
    columns: [{ label: '区' }, { label: '等级', align: 'right' }],
    rows: (c) => c.recs,
  };
  const html = infogridType.render(null, fd, {
    recs: [
      ['A', '3'],
      ['B', '5'],
    ],
  });
  assert.match(html, /pc-igraph/);
  assert.match(html, /grid-template-columns:repeat\(2,minmax\(0,max-content\)\)/);
  assert.match(html, /pc-igright/);
  assert.match(html, />A</);
  assert.match(html, />5</);
});

test('infogrid emptyText：字符串直用 / 函数形态随 c 求值 / 缺省「暂无记录」；有行不显空态', () => {
  const base = {
    label: '今日',
    columns: [{ label: '项目' }, { label: '次数', align: 'right' }],
    rows: () => [],
  };
  assert.match(infogridType.render(null, base, {}), /暂无记录/);
  assert.match(infogridType.render(null, { ...base, emptyText: '—' }, {}), />—</);
  const fdFn = { ...base, emptyText: (c) => (c.loaded ? '今日无记录' : '—') };
  assert.match(infogridType.render(null, fdFn, { loaded: false }), />—</);
  assert.match(infogridType.render(null, fdFn, { loaded: true }), /今日无记录/);
  const html = infogridType.render(
    null,
    { ...base, emptyText: '—', rows: () => [['到账', 3]] },
    {},
  );
  assert.doesNotMatch(html, /pc-ignone/);
  assert.match(html, />到账</);
});

// ───────────── T4 内联无状态型（checkbox/number/select/string/button/text/note） ─────────────
// 内联型 kind:'inline'：buildFieldsHTML 走 module 路径直出 inner（无 fieldBox 外壳）；
//   events 由 wire.js dispatcher 内联路径（e.target[data-id]+data-key/bkey，仅顶层字段）分发，此处直调 run(e,stubCtx) 验纯逻辑。
//   number 兼「无 type 顶层字段」兜底；双轨守卫（wireControls 跳过 module 拥有的顶层控件）在 wire.js 闭包内，渲染等价由 ui-snapshot 对拍证明。

test('T4 注册：7 内联 module 在表，kind 均为 inline', () => {
  for (const [type, mod] of [
    ['checkbox', checkboxType],
    ['number', numberType],
    ['select', selectType],
    ['string', stringType],
    ['button', buttonType],
    ['text', textType],
    ['note', noteType],
  ]) {
    assert.equal(getTypeModule(type), mod);
    assert.equal(mod.kind, 'inline');
    assert.equal(typeof mod.render, 'function');
  }
});

test('T4 buildFieldsHTML：checkbox 走 module 直出 inner（无 fieldBox 外壳）', () => {
  configs['ft-cb'] = { on: true };
  const f = { fields: [{ key: 'on', type: 'checkbox', label: '开关' }] };
  const html = buildFieldsHTML('ft-cb', f);
  assert.match(html, /class="pc-fchk"/);
  assert.match(html, /data-id="ft-cb"/);
  assert.match(html, /data-key="on"/);
  assert.match(html, /checked/);
  assert.doesNotMatch(html, /data-fkey/); // inline 无容器外壳
});

test('T4 buildFieldsHTML：无 type 顶层字段落 number module 兜底', () => {
  configs['ft-num'] = { n: 3 };
  const f = { fields: [{ key: 'n', label: '数量', min: 0, step: 1 }] };
  const html = buildFieldsHTML('ft-num', f);
  assert.match(html, /type="number"/);
  assert.match(html, /data-key="n"/);
  assert.match(html, /value="3"/);
});

test('T4 buildFieldsHTML：显式 type:number + zeroUnlimited（0 → 留空 + 不限）', () => {
  configs['ft-zu'] = { n: 0 };
  const f = {
    fields: [{ key: 'n', type: 'number', label: '上限', min: 0, step: 1, zeroUnlimited: true }],
  };
  const html = buildFieldsHTML('ft-zu', f);
  assert.match(html, /type="number"/);
  assert.match(html, /placeholder="不限"/);
  assert.match(html, /value=""/);
});

test('T4 buildFieldsHTML：number prefix/suffix 端点常显（完整地址包住可编辑端口）', () => {
  configs['ft-affix'] = { p: 7391 };
  const f = {
    fields: [
      {
        key: 'p',
        type: 'number',
        label: '本机端口',
        prefix: 'http://127.0.0.1:',
        suffix: '/log',
        min: 1,
        max: 65535,
        step: 1,
      },
    ],
  };
  const html = buildFieldsHTML('ft-affix', f);
  assert.match(html, /class="pc-row pc-affixrow"/);
  assert.match(html, /class="pc-affixwrap"/);
  assert.match(html, />http:\/\/127\.0\.0\.1:</);
  assert.match(html, />\/log</);
  assert.match(
    html,
    /input type="number" id="pc-ft-affix-p" data-id="ft-affix" data-key="p"[^>]*value="7391"/,
  );
});

// checkbox 事件级
function cbCtx(checked) {
  const calls = { commit: 0, refresh: 0 };
  return {
    ctx: {
      c: { on: checked },
      fd: { key: 'on' },
      commit: () => calls.commit++,
      refresh: () => calls.refresh++,
    },
    calls,
  };
}
const cbEv = (on) => checkboxType.events.find((e) => e.on === on);

test('checkbox events 声明：click(.pc-fchk) + change(.pc-fchk)', () => {
  assert.equal(checkboxType.events.length, 2);
  assert.equal(cbEv('click').sel, '.pc-fchk');
  assert.equal(cbEv('change').sel, '.pc-fchk');
});

test('checkbox change：写勾选态 + commit 一次，不 refresh', () => {
  const { ctx, calls } = cbCtx(false);
  cbEv('change').run({ target: { checked: true } }, ctx);
  assert.equal(ctx.c.on, true);
  assert.equal(calls.commit, 1);
  assert.equal(calls.refresh, 0);
});

test('checkbox change：fd.onChange 在 commit 前联动改写 cfg（缺省无回调形态不变）', () => {
  const { ctx, calls } = cbCtx(false);
  const seen = [];
  ctx.fd.onChange = (c, on) => {
    seen.push([c.on, on]);
    c.seed = on ? 'main' : 'helper'; // 模拟开关翻动时播种其它键
  };
  cbEv('change').run({ target: { checked: true } }, ctx);
  assert.deepEqual(seen, [[true, true]]); // 回调看到的是已落勾选态的 cfg
  assert.equal(ctx.c.seed, 'main');
  assert.equal(calls.commit, 1); // 联动改写随同一次 commit 落盘，不另开管道
  // 无 onChange：行为与旧版逐字一致
  const plain = cbCtx(false);
  cbEv('change').run({ target: { checked: true } }, plain.ctx);
  assert.equal(plain.ctx.c.on, true);
  assert.equal(plain.ctx.c.seed, undefined);
  assert.equal(plain.calls.commit, 1);
});

test('checkbox click：stopPropagation（不触发卡片折叠）', () => {
  let stopped = 0;
  cbEv('click').run({ stopPropagation: () => stopped++ }, cbCtx(false).ctx);
  assert.equal(stopped, 1);
});

// number 事件级
function numCtx(fd, c, defaults) {
  const calls = { commit: 0, refresh: 0 };
  return {
    ctx: {
      c,
      fd,
      f: { defaults: defaults || {} },
      commit: () => calls.commit++,
      refresh: () => calls.refresh++,
    },
    calls,
  };
}
const numEv = () => numberType.events.find((e) => e.on === 'change');

test('number events 声明：change(input[type=number])', () => {
  assert.equal(numberType.events.length, 1);
  assert.equal(numEv().sel, 'input[type=number]');
});

test('number change：钳制到 min + 回写控件值 + commit', () => {
  const input = { value: '3' };
  const { ctx, calls } = numCtx({ key: 'n', min: 5 }, { n: 0 });
  numEv().run({ target: input }, ctx);
  assert.equal(ctx.c.n, 5);
  assert.equal(input.value, 5);
  assert.equal(calls.commit, 1);
});

test('number：百分比显示上下界，保存时同步说明，重新渲染使用保存值', () => {
  const fd = {
    key: 'n',
    label: '兵力下限',
    min: 1,
    max: 100,
    step: 1,
    suffix: '%',
    note: (v) => `下限为 ${v}%`,
  };
  const note = { textContent: '' };
  const input = { value: '', closest: () => ({ nextElementSibling: note }) };
  const { ctx, calls } = numCtx(fd, { n: 80 }, { n: 80 });
  assert.match(
    numberType.render(80, fd, ctx.c, 'refill'),
    /min="1" max="100" step="1".*value="80"><span class="pc-affix">%<\/span>.*下限为 80%/,
  );
  for (const [value, expected] of [
    ['101', 100],
    ['0', 1],
    ['45.9', 45],
    ['', 80],
  ]) {
    input.value = value;
    numEv().run({ target: input }, ctx);
    assert.equal(input.value, expected);
    assert.equal(ctx.c.n, expected);
    assert.equal(note.textContent, `下限为 ${expected}%`);
    assert.match(
      numberType.render(expected, fd, ctx.c, 'refill'),
      new RegExp(`下限为 ${expected}%`),
    );
  }
  assert.equal(calls.commit, 4);
});

test('number change：钳制到 max（端口等有上限字段）', () => {
  const input = { value: '70000' };
  const { ctx } = numCtx({ key: 'n', min: 1, max: 65535 }, { n: 7391 });
  numEv().run({ target: input }, ctx);
  assert.equal(ctx.c.n, 65535);
  assert.equal(input.value, 65535);
});

test('number change：非法值回落 defaults', () => {
  const input = { value: 'abc' };
  const { ctx } = numCtx({ key: 'n', min: 0 }, { n: 0 }, { n: 7 });
  numEv().run({ target: input }, ctx);
  assert.equal(ctx.c.n, 7);
});

test('number change：zeroUnlimited 留空 → 0，控件回写留空', () => {
  const input = { value: '' };
  const { ctx, calls } = numCtx({ key: 'n', min: 0, zeroUnlimited: true }, { n: 5 });
  numEv().run({ target: input }, ctx);
  assert.equal(ctx.c.n, 0);
  assert.equal(input.value, '');
  assert.equal(calls.commit, 1);
});

test('number change：float 解析小数', () => {
  const input = { value: '2.5' };
  const { ctx } = numCtx({ key: 'n', min: 0, float: true }, { n: 0 });
  numEv().run({ target: input }, ctx);
  assert.equal(ctx.c.n, 2.5);
});

// select 事件级
function selCtx(fd, c, defaults) {
  const calls = { commit: 0, refresh: 0 };
  return {
    ctx: {
      c,
      fd,
      f: { defaults: defaults || {} },
      commit: () => calls.commit++,
      refresh: () => calls.refresh++,
    },
    calls,
  };
}
const selEv = () => selectType.events.find((e) => e.on === 'change');

test('select events 声明：change(.pc-fsel)', () => {
  assert.equal(selectType.events.length, 1);
  assert.equal(selEv().sel, '.pc-fsel');
});

test('select change：命中 option 保留原类型（字符串档不被 parseInt 成 NaN）', () => {
  const sel = { value: 'specify' };
  const fd = {
    key: 'mode',
    options: [
      { value: 'random', label: '随机' },
      { value: 'specify', label: '指定' },
    ],
  };
  const { ctx, calls } = selCtx(fd, { mode: 'random' });
  selEv().run({ target: sel }, ctx);
  assert.equal(ctx.c.mode, 'specify');
  assert.equal(sel.value, 'specify');
  assert.equal(calls.commit, 1);
});

test('select change：命中数字 option 取 number 原类型', () => {
  const sel = { value: '2' };
  const { ctx } = selCtx({ key: 'k', options: [{ value: 1 }, { value: 2 }] }, { k: 1 });
  selEv().run({ target: sel }, ctx);
  assert.equal(ctx.c.k, 2);
});

test('select change：没命中 option 走整数解析；非法值回落 defaults', () => {
  const a = { value: '9' };
  const ca = selCtx({ key: 'k', options: [{ value: 1 }] }, { k: 1 }, { k: 4 });
  selEv().run({ target: a }, ca.ctx);
  assert.equal(ca.ctx.c.k, 9);
  const b = { value: 'abc' };
  const cb = selCtx({ key: 'k', options: [{ value: 1 }] }, { k: 1 }, { k: 4 });
  selEv().run({ target: b }, cb.ctx);
  assert.equal(cb.ctx.c.k, 4);
});

test('select change：options 函数形式现扫 cfg', () => {
  const sel = { value: '6' };
  const fd = { key: 'k', options: (c) => c.pool };
  const { ctx } = selCtx(fd, { k: 5, pool: [{ value: 5 }, { value: 6 }] });
  selEv().run({ target: sel }, ctx);
  assert.equal(ctx.c.k, 6);
});

// string 事件级
const strEv = (on) => stringType.events.find((e) => e.on === on);

test('string events 声明：click(.pc-fstr) + change(.pc-fstr)', () => {
  assert.equal(stringType.events.length, 2);
  assert.equal(strEv('click').sel, '.pc-fstr');
  assert.equal(strEv('change').sel, '.pc-fstr');
});

test('string change：trim 后按字符串存档 + 回写控件 + commit', () => {
  const input = { value: '  abc  ' };
  const calls = { commit: 0 };
  const ctx = { c: { uid: '' }, fd: { key: 'uid' }, commit: () => calls.commit++ };
  strEv('change').run({ target: input }, ctx);
  assert.equal(ctx.c.uid, 'abc');
  assert.equal(input.value, 'abc');
  assert.equal(calls.commit, 1);
});

test('string click：stopPropagation', () => {
  let stopped = 0;
  strEv('click').run({ stopPropagation: () => stopped++ }, {});
  assert.equal(stopped, 1);
});

// button 事件级
const btnEv = () => buttonType.events.find((e) => e.on === 'click');
function btnStub(label) {
  const cls = new Set();
  const btn = {
    isConnected: true,
    disabled: false,
    textContent: label,
    classList: {
      add: (c) => cls.add(c),
      remove: (c) => cls.delete(c),
      contains: (c) => cls.has(c),
    },
    closest: (sel) => (sel === '.pc-fbtn' ? btn : null),
  };
  return btn;
}

test('button events 声明：click(.pc-fbtn)', () => {
  assert.equal(buttonType.events.length, 1);
  assert.equal(btnEv().sel, '.pc-fbtn');
});

test('button click：调 onClick + busy 态 + stopPropagation，Promise 完成后复原', async () => {
  const btn = btnStub('刷新');
  let stopped = 0;
  let clicked = 0;
  const fd = {
    key: 'act',
    label: '刷新',
    busyText: '处理中',
    onClick: () => {
      clicked++;
      return Promise.resolve();
    },
  };
  btnEv().run({ target: btn, stopPropagation: () => stopped++ }, { c: {}, fd });
  assert.equal(stopped, 1);
  assert.equal(clicked, 1);
  assert.equal(btn.disabled, true);
  assert.equal(btn.textContent, '处理中');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(btn.disabled, false);
  assert.equal(btn.textContent, '刷新');
});

test('button click：无 onClick 函数 → 早退（不进 busy 态）', () => {
  const btn = btnStub('刷新');
  btnEv().run(
    { target: btn, stopPropagation: () => {} },
    { c: {}, fd: { key: 'act', label: '刷新' } },
  );
  assert.equal(btn.disabled, false);
  assert.equal(btn.textContent, '刷新');
});

test('button click：onClick 同步抛错 → catch 复原', () => {
  const btn = btnStub('刷新');
  const fd = {
    key: 'act',
    label: '刷新',
    onClick: () => {
      throw new Error('boom');
    },
  };
  btnEv().run({ target: btn, stopPropagation: () => {} }, { c: {}, fd });
  assert.equal(btn.disabled, false);
  assert.equal(btn.textContent, '刷新');
});

test('button confirmLabel：首点只武装不触发 onClick，再点一次才执行', async () => {
  const btn = btnStub('清空全部');
  let clicked = 0;
  const fd = {
    key: 'clear',
    label: '清空全部',
    confirmLabel: '再点一次确认',
    confirmMs: 3000,
    busyText: '清理中',
    onClick: () => {
      clicked++;
      return Promise.resolve();
    },
  };
  const ev = { target: btn, stopPropagation: () => {} };
  btnEv().run(ev, { c: {}, fd });
  assert.equal(clicked, 0);
  assert.equal(btn.disabled, false);
  assert.equal(btn.textContent, '再点一次确认');
  btnEv().run(ev, { c: {}, fd });
  assert.equal(clicked, 1);
  assert.equal(btn.disabled, true);
  assert.equal(btn.textContent, '清理中');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(btn.disabled, false);
  assert.equal(btn.textContent, '清空全部');
});

test('button confirmLabel：武装后超时自动回退原标签且不执行，重新点击需再次确认', async () => {
  const btn = btnStub('清空全部');
  let clicked = 0;
  const fd = {
    key: 'clear',
    label: '清空全部',
    confirmLabel: '再点一次确认',
    confirmMs: 20,
    onClick: () => {
      clicked++;
    },
  };
  const ev = { target: btn, stopPropagation: () => {} };
  btnEv().run(ev, { c: {}, fd });
  assert.equal(clicked, 0);
  assert.equal(btn.textContent, '再点一次确认');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(btn.textContent, '清空全部');
  assert.equal(clicked, 0);
  btnEv().run(ev, { c: {}, fd });
  assert.equal(clicked, 0);
  assert.equal(btn.textContent, '再点一次确认');
  btnEv().run(ev, { c: {}, fd });
  assert.equal(clicked, 1);
});

// text refreshText 钩子 + note 静态
test('text：无 events，refreshText 按 fd.get 就地重算', () => {
  assert.equal(textType.events, undefined);
  const el = { textContent: 'old' };
  textType.refreshText(el, { fd: { get: (c) => c.v }, c: { v: 'new' } });
  assert.equal(el.textContent, 'new');
});

test('text refreshText：无 fd.get 不改文本', () => {
  const el = { textContent: 'keep' };
  textType.refreshText(el, { fd: {}, c: {} });
  assert.equal(el.textContent, 'keep');
});

test('text refreshText：fd.get 返回 0 时刷新为 "0"（不被空值吞掉）', () => {
  const el = { textContent: '—' };
  textType.refreshText(el, { fd: { get: () => 0 }, c: {} });
  assert.equal(el.textContent, '0');
});

test('text status 行：status:true 走 pc-statusrow，multiline 加 pc-statusblock；0 照写', () => {
  const fd = { key: '_quota', label: '今日探测', status: true, get: () => 0 };
  assert.equal(
    textType.render(null, fd, {}, 'fid1'),
    '<div class="pc-statusrow"><span class="pc-slabel">今日探测</span><span class="pc-sval pc-fval" data-fid="fid1" data-fkey="_quota">0</span></div>',
  );
  const block = textType.render(
    null,
    { ...fd, key: '_dmg', label: '各熊个人伤害', multiline: true },
    {},
    'fid1',
  );
  assert.match(block, /class="pc-statusrow pc-statusblock"/);
  assert.match(block, /data-fkey="_dmg">0</);
  assert.equal(
    textType.render(null, { ...fd, get: () => null }, {}, 'fid1').includes('>0<'),
    false,
  );
});

test('buildFieldsHTML：status 字段集中输出到顶部 pc-statuszone（忽略 section、无状态/设置小标题、showIf 带 data-dep）', () => {
  configs['ft-zone'] = { plain: true, stat: 'x', cond: 'y' };
  const f = {
    fields: [
      { key: 'plain', type: 'checkbox', label: '设置项', section: '设置段' },
      {
        key: 'stat',
        type: 'text',
        label: '状态项一',
        status: true,
        section: '任意段',
        get: () => '0',
      },
      {
        key: 'cond',
        type: 'text',
        label: '条件状态',
        status: true,
        showIf: (c) => !!c.cond,
        get: () => 'y',
      },
    ],
  };
  const html = buildFieldsHTML('ft-zone', f);
  const zoneStart = html.indexOf('<div class="pc-statuszone">');
  const zoneEnd = html.indexOf('<div class="pc-fsec"', zoneStart);
  assert.ok(zoneStart >= 0 && zoneEnd > zoneStart, '缺少 pc-statuszone');
  const zone = html.slice(zoneStart, zoneEnd);
  assert.ok(zone.includes('data-fkey="stat"'));
  assert.ok(zone.includes('data-fkey="cond"'));
  assert.ok(zone.includes('data-dep="cond"'));
  assert.ok(zone.includes('data-depfid="ft-zone"'));
  assert.ok(!zone.includes('data-key="plain"'));
  assert.ok(html.indexOf('data-key="plain"') > zoneEnd, '设置项应在状态区之后');
  assert.ok(!/>状态</.test(html), '不得输出「状态」小标题');
  assert.ok(!/>设置</.test(html), '不得输出「设置」小标题');
});

test('buildFieldsHTML：无 status 字段不渲染空 pc-statuszone', () => {
  configs['ft-nostatus'] = { flag: true };
  const html = buildFieldsHTML('ft-nostatus', {
    fields: [{ key: 'flag', type: 'checkbox', label: '开关' }],
  });
  assert.ok(!html.includes('pc-statuszone'));
});

test('note：无 events，render 输出转义说明横幅', () => {
  assert.equal(noteType.events, undefined);
  const html = noteType.render(null, { text: 'a<b>' });
  assert.match(html, /class="pc-fnote"/);
  assert.match(html, /a&lt;b&gt;/);
});

// ───────────── T5：有状态清单 + 子控件 module（注册形状 / events / refreshText / 路由 / 装配编排） ─────────────
// 直接调各 module.events[i].run(e, ctx)（commit 计数 spy），与 T1~T4 同范式。
// 子控件 handler 经 findFieldDescriptor 下探子描述符，故 ctx.f 须带真实 fields（tripick.parts / ctrlrow.cells / rallygrid.rows）。
// 真实 mount*（DOM 重）不在单测执行：渲染等价由 ui-snapshot 对拍证明，装配编排用自定义 spy module 隔离验证。

test('T5 注册：7 类型在表，kind/cls/assembleSel 形状正确', () => {
  assert.equal(getTypeModule('uidlist'), uidlistType);
  assert.equal(getTypeModule('dynlist'), dynlistType);
  assert.equal(getTypeModule('sortlist'), undefined);
  assert.equal(getTypeModule('itemlist'), itemlistType);
  assert.equal(getTypeModule('uid'), uidType);
  assert.equal(getTypeModule('tripick'), tripickType);
  assert.equal(getTypeModule('ctrlrow'), ctrlrowType);
  assert.equal(getTypeModule('rallygrid'), rallygridType);
  assert.equal(uidlistType.kind, 'box');
  assert.equal(uidlistType.cls, 'pc-ulist');
  assert.equal(uidlistType.assembleSel, '.pc-ulist');
  assert.equal(dynlistType.assembleSel, '.pc-dlist');
  assert.equal(dynlistType.cls, 'pc-dlist');
  assert.equal(itemlistType.assembleSel, '.pc-ilist');
  assert.equal(uidType.kind, 'inline');
  assert.equal(uidType.assembleSel, '.pc-uidwrap:not(.pc-uli)');
  // 子控件 inline 无 assembleSel（无闭包态，靠 dispatcher + syncControls 通用回写）
  assert.equal(tripickType.kind, 'inline');
  assert.equal(tripickType.assembleSel, undefined);
  assert.equal(ctrlrowType.assembleSel, undefined);
  assert.equal(rallygridType.assembleSel, undefined);
});

test('T5 装配钩子：三清单 assemble=sync（mount*），uid assemble/sync 分离（sync 只回显示态）', () => {
  assert.equal(uidlistType.assemble, uidlistType.sync);
  assert.equal(dynlistType.assemble, dynlistType.sync);
  assert.equal(itemlistType.assemble, itemlistType.sync);
  assert.equal(typeof uidType.assemble, 'function');
  assert.equal(typeof uidType.sync, 'function');
  assert.notEqual(uidType.assemble, uidType.sync); // assemble=bindUidScalar，sync=__pcUidRefresh，绝不重绑
});

test('dynlist sortable 档走 module：pc-dlist-box 容器 + ≡柄排序行（无 ×、无添加器）', () => {
  configs['ft-dlsort'] = { order: ['a', 'b'], off: ['b'] };
  const f = {
    fields: [
      {
        key: 'order',
        type: 'dynlist',
        sortable: true,
        checkable: true,
        offKey: 'off',
        label: '优先级',
      },
    ],
  };
  const html = buildFieldsHTML('ft-dlsort', f);
  assert.match(html, /class="pc-dlist-box"/);
  assert.match(html, /data-fkey="order"/);
  assert.match(html, /pc-dlist-srow/);
  assert.doesNotMatch(html, /pc-dlist-add/);
  assert.match(html, /pc-dlist-off/);
});

test('dynlist sortable 组合档（addNoun）：≡柄+🗑 行（无 ☑）+「共 N 项」计数 + ＋添加弹层（常用在前+展开全部，已添加置灰✓）', () => {
  configs['ft-dladd'] = { order: [1, 2] };
  const f = {
    fields: [
      {
        key: 'order',
        type: 'dynlist',
        sortable: true,
        addNoun: '物品',
        label: '目标物品',
        all: [1, 2, 3, 4, 5],
        common: [2, 1],
        resolve: (id) => [{ id: Number(id), name: '物品' + id }],
      },
    ],
  };
  const html = buildFieldsHTML('ft-dladd', f);
  assert.match(html, /pc-dlist-n">共 2 项</);
  assert.match(html, /pc-dlist-grip/);
  assert.match(html, /aria-label="删除「物品1」"><svg/);
  assert.doesNotMatch(html, /pc-dlist-ck/);
  assert.match(html, /class="pc-dlist-add"[^>]*>＋ 添加物品/);
  assert.match(html, /aria-label="添加目标物品"/);
  const bd = html.slice(html.indexOf('pc-dlist-bd'));
  assert.match(bd, /展开全部 5 项/);
  assert.ok(bd.indexOf('data-did="2"') < bd.indexOf('data-did="1"'), '常用按 common 序在前');
  assert.match(bd, /class="pc-dlist-item pc-dlist-on"[^>]*data-did="1"/); // 已添加置灰
});

test('dynlist 组合档装配：fd.all 不补尾（清单=已添加）、弹层候选点击追加/行内 🗑 移除即落盘', () => {
  reactor.register({
    id: 'ft-dladd-ev',
    label: '组合档',
    storageKey: 'pocketcc.ft-dladd-ev.config',
    defaults: { order: [1, 2] },
    toModuleCfg: (cfg) => cfg,
    fields: [
      {
        key: 'order',
        type: 'dynlist',
        sortable: true,
        addNoun: '物品',
        all: [1, 2, 3],
        resolve: (id) => [{ id: Number(id), name: '物品' + id }],
      },
    ],
  });
  configs['ft-dladd-ev'] = { order: [1] };
  const commits = [];
  const box = {
    dataset: { id: 'ft-dladd-ev', fkey: 'order' },
    innerHTML: '',
    classList: { add() {}, remove() {}, toggle: () => false },
    addEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
  };
  dynlistType.sync(box, {
    commit() {
      commits.push(1);
    },
  });
  assert.deepEqual(configs['ft-dladd-ev'].order, [1], '组合档跳过 fd.all 全量补尾');
  box.__pcDlistOps({
    closest: (sel) =>
      sel === '.pc-dlist-item'
        ? { dataset: { did: '3' }, classList: { contains: () => false } }
        : null,
  });
  assert.deepEqual(configs['ft-dladd-ev'].order, [1, 3]);
  assert.equal(commits.length, 1);
  box.__pcDlistOps({
    closest: (sel) =>
      sel === '.pc-dlist-x'
        ? { closest: (s2) => (s2 === '.pc-dlist-srow' ? { dataset: { dkey: '1' } } : null) }
        : null,
  });
  assert.deepEqual(configs['ft-dladd-ev'].order, [3]);
  assert.equal(commits.length, 2);
});

test('dynlist mount scroll 捕获：弹层内部滚动不收浮层，面板滚动照收（一滚即关回归）', () => {
  let hides = 0;
  const listeners = [];
  const root = {
    classList: { remove() {} },
    querySelector: (sel) =>
      sel === '.pc-dlist-pop'
        ? {
            hidePopover() {
              hides++;
            },
          }
        : null,
  };
  const panel = {
    classList: { add() {} },
    addEventListener: (on, fn, opts) => listeners.push({ on, fn, opts }),
    querySelectorAll: (sel) => (sel.includes('.pc-dlist.pc-open') ? [root] : []),
  };
  const origCreate = globalThis.document.createElement;
  globalThis.document.createElement = () => ({ showPopover() {}, hidePopover() {} });
  try {
    dynlistType.mount(panel, { debug() {} });
  } finally {
    globalThis.document.createElement = origCreate;
  }
  const scroll = listeners.find((l) => l.on === 'scroll');
  assert.ok(scroll && scroll.opts && scroll.opts.capture === true, 'scroll 必须捕获阶段注册');
  scroll.fn({ target: { closest: (sel) => (sel === '.pc-dlist-pop' ? root : null) } });
  assert.equal(hides, 0, '弹层内 .pc-dlist-bd 滚动不得收起浮层');
  scroll.fn({ target: { closest: () => null } });
  assert.equal(hides, 1, '面板自身滚动照旧收起（浮层跟丢锚点）');
});

test('dynlist mount 开层宽限：刚打开浮层带来的滚动不收（Android「一打开就消失」回归）', () => {
  let hides = 0;
  const listeners = [];
  const root = {
    classList: { remove() {} },
    querySelector: (sel) =>
      sel === '.pc-dlist-pop'
        ? {
            hidePopover() {
              hides++;
            },
          }
        : null,
  };
  const panel = {
    classList: { add() {} },
    addEventListener: (on, fn, opts) => listeners.push({ on, fn, opts }),
    querySelectorAll: (sel) => (sel.includes('.pc-dlist.pc-open') ? [root] : []),
  };
  const origCreate = globalThis.document.createElement;
  globalThis.document.createElement = () => ({ showPopover() {}, hidePopover() {} });
  try {
    dynlistType.mount(panel, { debug() {} });
  } finally {
    globalThis.document.createElement = origCreate;
  }
  const before = listeners.find((l) => l.on === 'beforetoggle');
  const scroll = listeners.find((l) => l.on === 'scroll');
  before.fn({
    newState: 'open',
    target: { matches: (s) => s === '.pc-dlist-pop', closest: () => null },
  });
  scroll.fn({ target: { closest: () => null } });
  assert.equal(hides, 0, '开层宽限期内面板滚动不得收起浮层');
  const now = Date.now;
  Date.now = () => now() + 1000;
  try {
    scroll.fn({ target: { closest: () => null } });
  } finally {
    Date.now = now;
  }
  assert.equal(hides, 1, '宽限期过后照旧按滚动收起');
});

test('dynlist 降级档点外收起：行尾 ✎ 是开层触发器，不得被同一次点击判成点外（Android「编辑点了没反应」回归）', () => {
  let removes = 0;
  const listeners = [];
  const add = { setAttribute() {} };
  const root = {
    classList: {
      add() {},
      remove() {
        removes++;
      },
    },
    querySelector: (sel) =>
      sel === '.pc-dlist-pop' ? { hidePopover() {} } : sel === '.pc-dlist-add' ? add : null,
  };
  const panel = {
    classList: { add() {} },
    addEventListener: (on, fn, opts) => listeners.push({ on, fn, opts }),
    querySelectorAll: (sel) => (sel.includes('.pc-dlist.pc-open') ? [root] : []),
  };
  const origCreate = globalThis.document.createElement;
  globalThis.document.createElement = () => ({});
  try {
    dynlistType.mount(panel, { debug() {} });
  } finally {
    globalThis.document.createElement = origCreate;
  }
  const click = listeners.find((l) => l.on === 'click');
  assert.ok(click && !click.opts, '降级档必须挂面板级点外收起');
  click.fn({ target: { closest: (sel) => (sel === '.pc-dlact' ? {} : null) } });
  assert.equal(removes, 0, '点 ✎ 开层后不得被面板级点外收起当场关掉');
  click.fn({ target: { closest: () => null } });
  assert.equal(removes, 1, '点空白处照旧收起');
});

test('dynlist 复杂档 chips 联动：就地改状态位，不整块重绘表单主体（Android 卡顿/丢点击回归）', () => {
  reactor.register({
    id: 'ft-dlinplace',
    label: '就地同步',
    storageKey: 'pocketcc.ft-dlinplace.config',
    defaults: { rules: [] },
    toModuleCfg: (cfg) => cfg,
    fields: [
      {
        key: 'rules',
        type: 'dynlist',
        label: '规则',
        form: [
          {
            key: 'kind',
            label: '种类',
            kind: 'chips',
            options: [
              { value: 1, label: '钢' },
              { value: 2, label: '铜' },
            ],
          },
        ],
        newRule: () => ({ kind: 1 }),
        summary: (r) => ({ name: '规则' + r.kind }),
      },
    ],
  });
  configs['ft-dlinplace'] = { rules: [] };
  const mkBtn = (fv) => ({
    dataset: { fv },
    textContent: '',
    disabled: false,
    classList: {
      on: null,
      toggle(_n, v) {
        this.on = v;
      },
    },
    setAttribute() {},
    removeAttribute() {},
  });
  const b1 = mkBtn('1');
  const b2 = mkBtn('2');
  let rebuilds = 0;
  const bd = {
    get innerHTML() {
      return this._h || '';
    },
    set innerHTML(v) {
      rebuilds++;
      this._h = v;
    },
    querySelector: () => null,
    querySelectorAll: (sel) => (String(sel).indexOf('pc-dlchip') >= 0 ? [b1, b2] : []),
  };
  const box = {
    dataset: { id: 'ft-dlinplace', fkey: 'rules' },
    innerHTML: '',
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {},
    querySelector: (sel) => (sel === '.pc-dlist-bd' ? bd : null),
    querySelectorAll: () => [],
    closest: () => null,
  };
  dynlistType.sync(box, { commit() {}, log: { debug() {} } });
  const before = rebuilds;
  const chipEl = {
    closest: (sel) =>
      sel === '.pc-dlchip' ? { disabled: false, dataset: { fk: 'kind', fv: '2' } } : null,
  };
  box.__pcDlistOps(chipEl);
  assert.equal(rebuilds, before, '点胶囊不得重刷表单主体 innerHTML');
  assert.equal(b2.classList.on, true, '选中态就地落到目标胶囊');
  assert.equal(b1.classList.on, false, '单选档其余胶囊就地取消');
});

test('dynlist 复杂档走 module：摘要行「名 …… 值 ✎ 🗑」+ 表单弹层（chips/下拉/添加态底栏，无删除钮）', () => {
  configs['ft-dlcplx'] = {
    rules: [
      { type: 1, level: 5 },
      { type: 2, level: 0 },
    ],
  };
  const f = {
    fields: [
      {
        key: 'rules',
        type: 'dynlist',
        label: '采集规则',
        addNoun: '规则',
        form: [
          {
            key: 'type',
            label: '矿种',
            kind: 'chips',
            options: [
              { value: 1, label: '铁' },
              { value: 2, label: '铜' },
            ],
          },
          {
            key: 'level',
            label: '等级',
            kind: 'select',
            options: [
              { value: 0, label: '不限' },
              { value: 5, label: '5级' },
            ],
          },
        ],
        newRule: () => ({ type: 1, level: 5 }),
        summary: (r) => ({
          name: r.type === 1 ? '铁矿' : '铜矿',
          val: r.level ? r.level + '级' : '不限',
        }),
      },
    ],
  };
  const html = buildFieldsHTML('ft-dlcplx', f);
  assert.match(html, /class="pc-dlist-row pc-dl-sum" data-didx="0">/); // 批次B：行无 tabindex（整行编辑入口退役）
  assert.match(html, /<span class="pc-dlval" title="5级">5级<\/span>/);
  assert.match(html, /<button type="button" class="pc-dlact" aria-label="编辑「铁矿」"><svg /); // 行尾铅笔=原生按钮（批次B 唯一编辑入口）
  assert.match(html, /aria-label="删除「铁矿」"><svg /); // 行尾垃圾桶（批次6 替换 ×）
  assert.match(html, /class="pc-dlchip on" aria-pressed="true" data-fk="type" data-fv="1">铁</);
  assert.match(html, /<select class="pc-fsel" id="pc-dlf-level" data-fk="level"/);
  assert.match(html, /<option value="5" selected>5级/);
  assert.match(html, /class="pc-dl-cancel">取消/);
  assert.match(html, /class="pc-dl-add">＋ 添加规则/);
  assert.doesNotMatch(html, /pc-dl-del/); // 初始渲染为添加态：编辑态「删除」钮由 mount 打开时回灌
});

test('dynlist 复杂档·两行式：徽标+sub 第二行 + multichips/check/置灰候选 + 标头小钮（批次4 farmrules 继任形态）', () => {
  configs['ft-dltwo'] = {
    rules: [{ preset: 5, families: [7, 16], kinds: ['tower'], skill: true }],
  };
  const f = {
    fields: [
      {
        key: 'rules',
        type: 'dynlist',
        label: '下田规则',
        addNoun: '队伍',
        form: [
          {
            key: 'preset',
            label: '预设',
            kind: 'select',
            options: () => [
              { value: 5, label: '战斗5' },
              { value: 9, label: '采集9', dis: true, title: '已被其它队伍占用' },
            ],
          },
          {
            key: 'families',
            label: '资源类型',
            kind: 'multichips',
            options: [
              { value: 7, label: '金' },
              { value: 16, label: '雷' },
            ],
          },
          {
            key: 'kinds',
            label: '资源种类',
            kind: 'multichips',
            options: [
              { value: 'relic', label: '遗', dis: true },
              { value: 'tower', label: '机' },
            ],
          },
          { key: 'skill', label: '技能', kind: 'check', text: '派兵前自动装配采集技能' },
        ],
        summary: (r) => ({
          name: '战斗' + r.preset,
          badge: r.skill ? '技' : '',
          sub: '金-雷 · 机',
        }),
        newRule: () => ({ preset: 5, families: [7], kinds: ['tower'], skill: true }),
        topBtn: { label: '归还技能组2', title: '清理残留', onClick: () => {} },
      },
    ],
  };
  const html = buildFieldsHTML('ft-dltwo', f);
  assert.match(html, /class="pc-dlist-row pc-dl-sum pc-dl-sum2" data-didx="0"/); // 两行式才挂 sum2（单行禁折的开关类）
  assert.match(html, /<span class="pc-dlbadge">技<\/span>/);
  assert.match(html, /<span class="pc-dlsub">金-雷 · 机<\/span>/);
  assert.doesNotMatch(html, /pc-dlval/); // 两行式不渲染单行值段
  assert.match(html, /class="pc-dl-topbtn" title="清理残留">归还技能组2/);
  assert.match(html, /class="pc-dlchip on" aria-pressed="true" data-fk="families" data-fv="7">金/);
  assert.match(
    html,
    /class="pc-dlchip" disabled aria-pressed="false" data-fk="kinds" data-fv="relic">遗/,
  );
  assert.match(html, /<input type="checkbox" data-fk="skill" checked>/);
  assert.match(html, /<option value="9" disabled title="已被其它队伍占用">采集9/);
});

// ───────────── dynlist uid 档（批次6 继任 uidlist，规范 §2.2/§2.6） ─────────────

test('uidFormFields 三件套：行对象仍是 {uid,name,on?}（§2.5 存储形状红线）', () => {
  const d = uidFormFields('执政官');
  assert.equal(d.addNoun, '执政官');
  assert.deepEqual(
    d.form.map((x) => x.kind),
    ['uid', 'text'],
  );
  assert.deepEqual(d.newRule(), { uid: '', name: '' });
  assert.deepEqual(uidFormFields('玩家', { check: true }).newRule(), {
    uid: '',
    name: '',
    on: true,
  });
  assert.deepEqual(d.summary({ uid: '1', name: '甲' }), { name: '1', val: '甲' });
  assert.deepEqual(d.summary({}), { name: '—', val: '' });
});

test('dynlist uidItem 预设：与 uidFormFields 展开逐字节同构（feat 侧零 import core/ui，arch 闸口径）', () => {
  configs['ft-dluid-p'] = { friends: [{ uid: '10086', name: '桃宝', on: true }] };
  const spread = {
    key: 'friends',
    type: 'dynlist',
    label: '好友清单',
    max: 3,
    rowCheck: true,
    ...uidFormFields('好友', { check: true }),
  };
  const preset = {
    key: 'friends',
    type: 'dynlist',
    label: '好友清单',
    max: 3,
    rowCheck: true,
    uidItem: '好友',
  };
  const h1 = buildFieldsHTML('ft-dluid-p', { fields: [spread] });
  const h2 = buildFieldsHTML('ft-dluid-p', { fields: [preset] });
  assert.equal(h2, h1);
  // 预设展开后 check 档随 rowCheck 派生：newRule 带 on:true，行对象存储形状不变
  assert.deepEqual(preset.newRule(), { uid: '', name: '', on: true });
  // 幂等：重复 render 不叠加
  const h3 = buildFieldsHTML('ft-dluid-p', { fields: [preset] });
  assert.equal(h3, h2);
});

test('dynlist uid 档渲染：UID 主体行 + rowCheck 勾选灰显 + kind:uid/text 表单 + max 计数 N/M 与置灰添加钮', () => {
  configs['ft-dluid'] = { friends: [{ uid: '10086', name: '桃宝', on: false }] };
  const mk = (max) => ({
    fields: [
      {
        key: 'friends',
        type: 'dynlist',
        label: '好友清单',
        max,
        rowCheck: true,
        ...uidFormFields('好友', { check: true }),
      },
    ],
  });
  const html = buildFieldsHTML('ft-dluid', mk(2));
  assert.match(html, /已添加 1\/2/);
  assert.match(
    html,
    /<input type="checkbox" class="pc-dlist-ck" data-dck="0" aria-label="启用「10086」"/,
  ); // on:false 未勾
  assert.doesNotMatch(html, /data-dck="0"[^>]*checked/);
  assert.match(html, /pc-dlist-row pc-dl-sum pc-dlist-off/);
  assert.match(
    html,
    /class="pc-dlinput pc-dluid" id="pc-dlf-uid" inputmode="numeric" maxlength="20" autocomplete="off" data-fk="uid"/,
  );
  assert.match(html, /class="pc-dlinput" id="pc-dlf-name" autocomplete="off" data-fk="name"/);
  assert.match(html, /昵称备注/);
  configs['ft-dluid'] = {
    friends: [
      { uid: '1', name: 'a' },
      { uid: '2', name: 'b' },
    ],
  };
  const full = buildFieldsHTML('ft-dluid', mk(2));
  assert.match(full, /pc-dlist-add"[^>]*disabled title="已达上限 2 项，先删除再加"/);
});

test('dynlist uid 档装配：空 UID 保存拦截、落盘剔内部键、rowCheck 写行对象 on', () => {
  reactor.register({
    id: 'ft-dluid-ev',
    label: 'uid事件',
    storageKey: 'pocketcc.ft-dluid-ev.config',
    defaults: { friends: [] },
    toModuleCfg: (cfg) => cfg,
    fields: [
      {
        key: 'friends',
        type: 'dynlist',
        label: '好友清单',
        max: 2,
        rowCheck: true,
        ...uidFormFields('好友', { check: true }),
      },
    ],
  });
  configs['ft-dluid-ev'] = { friends: [{ uid: '10086', name: '桃宝' }] };
  const commits = [];
  const box = {
    dataset: { id: 'ft-dluid-ev', fkey: 'friends' },
    innerHTML: '',
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
  };
  dynlistType.sync(box, {
    commit() {
      commits.push(1);
    },
  });
  const save = { closest: (sel) => (sel === '.pc-dl-save' ? {} : null) };
  box.__pcDlistOps(save);
  assert.equal(commits.length, 0); // 空 UID：保存被拦，不落死数据
  box.__pcDlistCpxText({ dataset: { fk: 'uid' }, value: '123', parentElement: null });
  box.__pcDlistOps(save);
  assert.equal(commits.length, 1);
  assert.deepEqual(configs['ft-dluid-ev'].friends[1], { uid: '123', name: '', on: true }); // 无 _lk/_lkQ 内部键，check 档缺省入池
  box.__pcDlistCpxInput({ dataset: { dck: '0' }, checked: false });
  assert.equal(configs['ft-dluid-ev'].friends[0].on, false);
  assert.equal(commits.length, 2);
});

test('dynlist 复杂档装配（批次B）：编辑弹层只由 ✎ 打开，点名称/值段不再进编辑', () => {
  reactor.register({
    id: 'ft-dlcplx-ev',
    label: '复杂事件',
    storageKey: 'pocketcc.ft-dlcplx-ev.config',
    defaults: { rules: [] },
    toModuleCfg: (cfg) => cfg,
    fields: [
      {
        key: 'rules',
        type: 'dynlist',
        label: '采集规则',
        form: [
          { key: 'level', kind: 'select', label: '等级', options: [{ value: 5, label: '5级' }] },
        ],
        summary: (it) => ({ name: it.name || '规则', val: it.level + '级' }),
      },
    ],
  });
  configs['ft-dlcplx-ev'] = { rules: [{ name: '金矿', level: 5 }] };
  let popOpen = 0;
  const pop = {
    showPopover() {
      popOpen++;
    },
    setAttribute() {},
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const box = {
    dataset: { id: 'ft-dlcplx-ev', fkey: 'rules' },
    innerHTML: '',
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {},
    querySelector: (sel) => (sel === '.pc-dlist-pop' ? pop : null),
    querySelectorAll: () => [],
    closest: () => null,
  };
  dynlistType.sync(box, { commit() {} });
  const mkRow = (on) => {
    const hit = on ? {} : null;
    if (hit) hit.closest = (sel) => (sel === '.pc-dl-sum' ? { dataset: { didx: '0' } } : null);
    return { closest: (sel) => (sel === on ? hit : null) };
  };
  box.__pcDlistOps(mkRow('.pc-dlname')); // 名称段：批次B 后不再命中编辑
  box.__pcDlistOps(mkRow('.pc-dlval')); // 值段同上
  assert.equal(popOpen, 0);
  box.__pcDlistOps(mkRow('.pc-dlact')); // ✎ 按钮：唯一编辑入口
  assert.equal(popOpen, 1);
});

test('itemlist 走 module：pc-ilist 外壳 + 池行', () => {
  configs['ft-ilist'] = { pool: {} };
  const f = {
    fields: [{ key: 'pool', type: 'itemlist', label: '物品', items: [{ id: 'x', label: 'X' }] }],
  };
  const html = buildFieldsHTML('ft-ilist', f);
  assert.match(html, /class="pc-ilist"/);
  assert.match(html, /data-fkey="pool"/);
  assert.match(html, /pc-irow/);
});

test('itemlist pickMode 渲染：dynlist 同款虚线添加钮+候选弹层（已添加置灰✓），无旧下拉、无 ↑↓ 按钮', () => {
  const fd = {
    key: 'pick',
    type: 'itemlist',
    label: '抢购物品',
    pickMode: true,
    sortable: true,
    orderKey: 'pickOrder',
    items: [
      { id: 'a', label: '甲' },
      { id: 'b', label: '乙' },
      { id: 'c', label: '丙' },
    ],
  };
  const c = { pick: { a: { on: 1 } }, pickOrder: ['a'] };
  const html = itemlistType.render(c.pick, fd, c, 'ft-ilev');
  assert.match(
    html,
    /<button type="button" class="pc-dlist-add"[^>]*popovertarget="pc-ilpop-ft-ilev-pick"/,
  );
  assert.match(html, /＋ 添加物品/);
  assert.match(html, /<div class="pc-dlist-pop" id="pc-ilpop-ft-ilev-pick" popover="auto"/);
  assert.match(html, /class="pc-dlist-item pc-dlist-on" data-did="a" aria-disabled="true"/);
  assert.match(html, /已添加 ✓/);
  assert.match(html, /class="pc-dlist-item" data-did="b"/);
  assert.doesNotMatch(html, /pc-ipisel|<select/);
  assert.doesNotMatch(html, /pc-rmvgrp|pc-rmv-up|pc-rmv-down/);
  assert.match(html, /data-ikey="a" tabindex="0"/);
});

test('itemlist pickMode 全添加：添加钮置灰带 title，弹层体全为置灰✓', () => {
  const fd = {
    key: 'pick',
    type: 'itemlist',
    label: '抢购物品',
    pickMode: true,
    items: [
      { id: 'a', label: '甲' },
      { id: 'b', label: '乙' },
    ],
  };
  const html = itemlistType.render({ a: { on: 1 }, b: { on: 1 } }, fd, {}, 'ft-ilev2');
  assert.match(html, /class="pc-dlist-add"[^>]*disabled title="候选已全部添加"/);
  assert.equal((html.match(/pc-dlist-item pc-dlist-on/g) || []).length, 2);
});

test('itemlist pickMode 装配：弹层点候选即登记 {on:1} 追加序尾并 commit；已添加项点击不重复加', () => {
  reactor.register({
    id: 'ft-ilev',
    label: '清单装配',
    storageKey: 'pocketcc.ft-ilev.config',
    defaults: { pick: {}, pickOrder: [] },
    toModuleCfg: (cfg) => cfg,
    fields: [
      {
        key: 'pick',
        type: 'itemlist',
        label: '抢购物品',
        pickMode: true,
        sortable: true,
        orderKey: 'pickOrder',
        items: [
          { id: 'a', label: '甲' },
          { id: 'b', label: '乙' },
          { id: 'c', label: '丙' },
        ],
      },
    ],
  });
  configs['ft-ilev'] = { pick: { a: { on: 1, max: 2 } }, pickOrder: ['a'] };
  const commits = [];
  const attrs = {};
  const box = {
    dataset: { id: 'ft-ilev', fkey: 'pick' },
    innerHTML: '',
    classList: { add() {}, remove() {}, toggle: () => false },
    addEventListener() {},
    setAttribute: (k, v) => {
      attrs[k] = v;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  itemlistType.sync(box, {
    commit() {
      commits.push(1);
    },
  });
  assert.ok('data-dpop-root' in attrs, 'pickMode 容器须挂 [data-dpop-root] 复用 dynlist 弹层基座');
  assert.equal(typeof box.__pcIlSortMove, 'function', 'orderKey 在场须有聚焦行 ↑/↓ 换位入口');
  box.__pcIlOps({
    closest: (sel) =>
      sel === '.pc-dlist-item'
        ? { dataset: { did: 'b' }, classList: { contains: () => false }, querySelector: () => null }
        : null,
  });
  assert.deepEqual(configs['ft-ilev'].pick.b, { on: 1 });
  assert.deepEqual(configs['ft-ilev'].pickOrder, ['a', 'b']);
  assert.equal(commits.length, 1);
  box.__pcIlOps({
    closest: (sel) =>
      sel === '.pc-dlist-item'
        ? { dataset: { did: 'a' }, classList: { contains: (c) => c === 'pc-dlist-on' } }
        : null,
  });
  assert.equal(commits.length, 1, '已添加项点击不得重复登记');
});

// uid 事件级（enableKey 勾选，dispatcher 内联路径经 findFieldOwner 路由）
const uidEv = (on) => uidType.events.find((e) => e.on === on);

test('uid events 声明：click(.pc-fchk) + change(.pc-fchk)', () => {
  assert.equal(uidType.events.length, 2);
  assert.equal(uidEv('click').sel, '.pc-fchk');
  assert.equal(uidEv('change').sel, '.pc-fchk');
});

test('uid click：stopPropagation（不触发卡片折叠）', () => {
  let stopped = 0;
  uidEv('click').run({ stopPropagation: () => stopped++ }, {});
  assert.equal(stopped, 1);
});

test('uid change：enableKey 写回 + commit 恰一次', () => {
  const calls = { commit: 0 };
  const ctx = { c: { en: false }, fd: { key: 'u' }, commit: () => calls.commit++ };
  uidEv('change').run({ target: { dataset: { key: 'en' }, checked: true } }, ctx);
  assert.equal(ctx.c.en, true);
  assert.equal(calls.commit, 1);
});

test('uid sync：调 __pcUidRefresh 回显示态（不重绑）；未装配不抛错', () => {
  let refreshed = 0;
  uidType.sync({ __pcUidRefresh: () => refreshed++ });
  assert.equal(refreshed, 1);
  uidType.sync({});
});

test('uid render：pc-uidwrap + data-ukey/nkey/ekey + enableKey 勾选 + 缓存名', () => {
  const fd = { key: 'u', nameKey: 'nm', enableKey: 'en', label: 'UID', placeholder: 'ph' };
  const html = uidType.render(null, fd, { u: '123', nm: '张三', en: true }, 'fid');
  assert.match(html, /class="pc-uidwrap"/);
  assert.match(html, /data-ukey="u"/);
  assert.match(html, /data-nkey="nm"/);
  assert.match(html, /data-ekey="en"/);
  assert.match(html, /<button type="button" class="pc-udisp"[^>]*aria-label="编辑目标 UID"/);
  assert.match(html, /data-key="en" aria-label="启用 UID" checked/);
  assert.match(html, /张三/);
});

// tripick 事件级（子下拉经 findFieldDescriptor 下探 parts）
function triCtx(parts, c, defaults) {
  const calls = { commit: 0 };
  return {
    ctx: {
      f: { fields: [{ key: 'tri', type: 'tripick', parts }], defaults: defaults || {} },
      fd: { key: 'tri', type: 'tripick', parts },
      c,
      commit: () => calls.commit++,
    },
    calls,
  };
}
const triEv = () => tripickType.events.find((e) => e.on === 'change');

test('tripick events 声明：change(.pc-fsel)', () => {
  assert.equal(tripickType.events.length, 1);
  assert.equal(triEv().sel, '.pc-fsel');
});

test('tripick change：下探 part 命中 option 保留原类型 + 回写控件 + commit', () => {
  const parts = [{ key: 'a', options: [{ value: 'x' }, { value: 'y' }] }];
  const { ctx, calls } = triCtx(parts, { a: 'x' });
  const sel = { value: 'y', dataset: { key: 'a' } };
  triEv().run({ target: sel }, ctx);
  assert.equal(ctx.c.a, 'y');
  assert.equal(sel.value, 'y');
  assert.equal(calls.commit, 1);
});

test('tripick change：数字 option 取 number 原类型', () => {
  const parts = [{ key: 'a', options: [{ value: 1 }, { value: 2 }] }];
  const { ctx } = triCtx(parts, { a: 1 });
  triEv().run({ target: { value: '2', dataset: { key: 'a' } } }, ctx);
  assert.equal(ctx.c.a, 2);
});

test('tripick change：没命中走整数解析；非法回落 defaults', () => {
  const parts = [{ key: 'a', options: [{ value: 1 }] }];
  const c1 = triCtx(parts, { a: 1 }, { a: 9 });
  triEv().run({ target: { value: '5', dataset: { key: 'a' } } }, c1.ctx);
  assert.equal(c1.ctx.c.a, 5);
  const c2 = triCtx(parts, { a: 1 }, { a: 9 });
  triEv().run({ target: { value: 'abc', dataset: { key: 'a' } } }, c2.ctx);
  assert.equal(c2.ctx.c.a, 9);
});

test('tripick change：options 函数形式现扫 cfg', () => {
  const parts = [{ key: 'a', options: (c) => c.pool }];
  const { ctx } = triCtx(parts, { a: 5, pool: [{ value: 5 }, { value: 6 }] });
  triEv().run({ target: { value: '6', dataset: { key: 'a' } } }, ctx);
  assert.equal(ctx.c.a, 6);
});

test('tripick change：未知子 key（findFieldDescriptor 落空）早退不 commit', () => {
  const parts = [{ key: 'a', options: [{ value: 1 }] }];
  const { ctx, calls } = triCtx(parts, { a: 1 });
  triEv().run({ target: { value: '2', dataset: { key: 'zzz' } } }, ctx);
  assert.equal(ctx.c.a, 1);
  assert.equal(calls.commit, 0);
});

// ctrlrow 事件级（子下拉经 findFieldDescriptor 下探 cells）
function crCtx(cells, c, defaults) {
  const calls = { commit: 0 };
  return {
    ctx: {
      f: { fields: [{ key: 'row', type: 'ctrlrow', cells }], defaults: defaults || {} },
      fd: { key: 'row', type: 'ctrlrow', cells },
      c,
      commit: () => calls.commit++,
    },
    calls,
  };
}
const crEv = () => ctrlrowType.events.find((e) => e.on === 'change');

test('ctrlrow events 声明：change(.pc-fsel)', () => {
  assert.equal(ctrlrowType.events.length, 1);
  assert.equal(crEv().sel, '.pc-fsel');
});

test('ctrlrow change：cell 下探 + 命中 option 原类型 + commit', () => {
  const cells = [{ key: 'lv', options: [{ value: 1 }, { value: 2 }] }];
  const { ctx, calls } = crCtx(cells, { lv: 1 });
  crEv().run({ target: { value: '2', dataset: { key: 'lv' } } }, ctx);
  assert.equal(ctx.c.lv, 2);
  assert.equal(calls.commit, 1);
});

test('ctrlrow render：非表格变体 label.pc-row + 子下拉 data-key（无容器外壳）', () => {
  const fd = {
    key: 'row',
    label: '行',
    cells: [{ key: 'lv', options: [{ value: 1, label: '一' }] }],
  };
  const html = ctrlrowType.render(null, fd, { lv: 1 }, 'fid');
  assert.match(html, /class="pc-row"/);
  assert.match(html, /data-key="lv"/);
  assert.doesNotMatch(html, /data-fkey/);
});

test('ctrlrow render：stackNarrow 仅追加窄屏纵排类', () => {
  const fd = {
    key: 'row',
    label: '顺序',
    stackNarrow: true,
    cells: [{ key: 'lv', options: [{ value: 1, label: '一' }] }],
  };
  const html = ctrlrowType.render(null, fd, { lv: 1 }, 'fid');
  assert.match(html, /class="pc-row pc-crstack"/);
});

test('ctrlrow render：fd.head 列头行与数据行同构（标签隐藏复刻等宽），无 head 形态不变', () => {
  const cells = [
    { key: 'a', options: [{ value: 'follow', label: '跟随' }] },
    { key: 'b', options: [{ value: 'main', label: '主跑' }] },
  ];
  const fd = { key: 'row', label: '周五', head: ['第一场', '第二场'], cells };
  const html = ctrlrowType.render(null, fd, { a: 'follow', b: 'main' }, 'fid');
  // 带列头单根包裹：showIf data-dep 只标首根，头行+数据行必须同在一个根内才能整块显隐
  assert.match(html, /^<div><div class="pc-row pc-crihead">/);
  assert.match(html, /<\/div><\/div>$/);
  assert.match(html, /class="pc-row pc-crihead"/);
  // 标签格隐藏复刻 fd.label 文本，保证与数据行等宽对齐
  assert.match(
    html,
    /<span class="pc-triolab" aria-hidden="true" style="visibility:hidden">周五<\/span>/,
  );
  assert.match(html, /<span>第一场<\/span><span>第二场<\/span>/);
  // 头行在数据行之前，且头行无控件（不携带 data-key）
  assert.ok(html.indexOf('pc-crihead') < html.indexOf('data-key="a"'));
  assert.doesNotMatch(html.split('pc-crihead')[1].split('</div>')[0], /data-key/);
  // 无 head 时形态与旧版一致
  const noHead = ctrlrowType.render(
    null,
    { key: 'row', label: '周五', cells },
    { a: 'follow', b: 'main' },
    'fid',
  );
  assert.doesNotMatch(noHead, /pc-crihead/);
});

test('ctrlrow render：表格变体 .pc-hl.pc-ct 带 data-fkey + text 只读格', () => {
  const fd = {
    key: 'row',
    table: true,
    cells: [
      { key: 'lv', options: [{ value: 1, label: '一' }] },
      { key: 'done', type: 'text', get: () => '3' },
    ],
  };
  const html = ctrlrowType.render(null, fd, { lv: 1 }, 'fid');
  assert.match(html, /class="pc-hl pc-ct"/);
  assert.match(html, /data-fkey="row"/);
  assert.match(html, /pc-hlstat/);
  assert.match(html, /data-fkey="done"/);
  assert.match(
    html,
    /grid-template-columns:minmax\(0,1fr\) minmax\(64px,1\.2fr\)/,
    '只读状态列留足宽度，避免 320 下「剩余 10 次」被胶囊裁切',
  );
});

// rallygrid 事件级（数字/勾选/删除四路，容器路径直接命中）
const rgEv = (on, sel) => rallygridType.events.find((e) => e.on === on && e.sel === sel);
const RG_ROWS = [
  {
    name: '目标',
    enableKey: 'en',
    delay: { key: 'd', min: 0 },
    limit: { key: 'l', min: 0, zeroUnlimited: true },
    count: { key: 'cnt', get: () => '5' },
  },
];
function rgCtx(rows, c, defaults) {
  const calls = { commit: 0 };
  return {
    ctx: {
      f: { fields: [{ key: 'grid', type: 'rallygrid', rows }], defaults: defaults || {} },
      fd: { key: 'grid', type: 'rallygrid', rows },
      c,
      commit: () => calls.commit++,
    },
    calls,
  };
}

test('rallygrid events 声明：rgin change / rgsel change / rgchk click+change / rgdel click', () => {
  assert.equal(rallygridType.events.length, 5);
  assert.equal(rgEv('change', '.pc-rgin').sel, '.pc-rgin');
  assert.equal(rgEv('change', '.pc-rgsel').sel, '.pc-rgsel');
  assert.equal(rgEv('click', '.pc-rgchk').sel, '.pc-rgchk');
  assert.equal(rgEv('change', '.pc-rgchk').sel, '.pc-rgchk');
  assert.equal(rgEv('click', '.pc-rgdel').sel, '.pc-rgdel');
});

test('rallygrid rgsel change：编队值 0~8 写回 + 越界回落单兵 + commit', () => {
  const calls = { commit: 0 };
  const ctx = { c: { p: 0 }, fd: { key: 'grid' }, commit: () => calls.commit++ };
  const ev = rgEv('change', '.pc-rgsel');
  ev.run({ target: { value: '3', dataset: { key: 'p' } } }, ctx);
  assert.equal(ctx.c.p, 3);
  ev.run({ target: { value: '9', dataset: { key: 'p' } } }, ctx);
  assert.equal(ctx.c.p, 0);
  ev.run({ target: { value: '', dataset: { key: 'p' } } }, ctx);
  assert.equal(ctx.c.p, 0);
  assert.equal(calls.commit, 3);
});

test('rallygrid rgin change：delay 整数解析 + min 钳制负值 + commit', () => {
  const { ctx, calls } = rgCtx(RG_ROWS, { d: 0 });
  const inp = { value: '-3', dataset: { key: 'd' } };
  rgEv('change', '.pc-rgin').run({ target: inp }, ctx);
  assert.equal(ctx.c.d, 0);
  assert.equal(inp.value, 0);
  assert.equal(calls.commit, 1);
});

test('rallygrid rgin change：limit zeroUnlimited 留空 → 0，控件回写留空', () => {
  const { ctx, calls } = rgCtx(RG_ROWS, { l: 5 });
  const inp = { value: '', dataset: { key: 'l' } };
  rgEv('change', '.pc-rgin').run({ target: inp }, ctx);
  assert.equal(ctx.c.l, 0);
  assert.equal(inp.value, '');
  assert.equal(calls.commit, 1);
});

test('rallygrid rgin change：非法值回落 defaults', () => {
  const { ctx } = rgCtx(RG_ROWS, { d: 0 }, { d: 7 });
  rgEv('change', '.pc-rgin').run({ target: { value: 'abc', dataset: { key: 'd' } } }, ctx);
  assert.equal(ctx.c.d, 7);
});

test('rallygrid rgin change：float 解析小数', () => {
  const rows = [{ delay: { key: 'd', float: true, min: 0 } }];
  const { ctx } = rgCtx(rows, { d: 0 });
  rgEv('change', '.pc-rgin').run({ target: { value: '2.5', dataset: { key: 'd' } } }, ctx);
  assert.equal(ctx.c.d, 2.5);
});

test('rallygrid rgchk click：stopPropagation', () => {
  let stopped = 0;
  rgEv('click', '.pc-rgchk').run({ stopPropagation: () => stopped++ }, {});
  assert.equal(stopped, 1);
});

test('rallygrid rgchk change：enableKey 写回 + commit', () => {
  const calls = { commit: 0 };
  const ctx = { c: { en: false }, fd: { key: 'grid' }, commit: () => calls.commit++ };
  rgEv('change', '.pc-rgchk').run({ target: { dataset: { key: 'en' }, checked: true } }, ctx);
  assert.equal(ctx.c.en, true);
  assert.equal(calls.commit, 1);
});

test('rallygrid rgdel click：stopPropagation + blur + onDeleteRow(rowkey)', () => {
  let stopped = 0;
  let blurred = 0;
  let deleted = null;
  const del = {
    dataset: { rowkey: 'item:1' },
    blur: () => blurred++,
    closest: (sel) => (sel === '.pc-rgdel' ? del : null),
  };
  const ctx = { fd: { onDeleteRow: (k) => (deleted = k) } };
  rgEv('click', '.pc-rgdel').run({ target: del, stopPropagation: () => stopped++ }, ctx);
  assert.equal(stopped, 1);
  assert.equal(blurred, 1);
  assert.equal(deleted, 'item:1');
});

test('rallygrid rgdel click：无 onDeleteRow → 早退（仍 stopPropagation，不 blur）', () => {
  let stopped = 0;
  let blurred = 0;
  const del = {
    dataset: { rowkey: 'x' },
    blur: () => blurred++,
    closest: (sel) => (sel === '.pc-rgdel' ? del : null),
  };
  rgEv('click', '.pc-rgdel').run({ target: del, stopPropagation: () => stopped++ }, { fd: {} });
  assert.equal(stopped, 1);
  assert.equal(blurred, 0);
});

test('rallygrid render：.pc-rg 容器带 data-fkey + 行内数字/勾选/计数格', () => {
  const fd = { key: 'grid', cols: ['目标', '延迟', '上限', '已打', ''], rows: RG_ROWS };
  const html = rallygridType.render(null, fd, { d: 3, l: 0, en: true }, 'fid');
  assert.match(html, /class="pc-rg"/);
  assert.match(html, /data-fkey="grid"/);
  assert.match(html, /class="pc-rgin" data-id="fid" data-key="d"/);
  assert.match(html, /pc-rgchk/);
  assert.match(html, /pc-rgcount/);
});

// refreshText 钩子（T5：hlstat/istock/ibought 三特例从 panel.refreshTexts 收编进 module）
test('huntlist refreshText：hlstat 格按 fd.todayText(key) 就地改文本', () => {
  const el = { textContent: 'old', dataset: { hlstat: 'wolf' } };
  huntlistType.refreshText(el, { fd: { todayText: (k) => (k === 'wolf' ? '7' : '') } });
  assert.equal(el.textContent, '7');
});

test('huntlist refreshText：无 todayText / 无 hlstat → 不改', () => {
  const el = { textContent: 'keep', dataset: { hlstat: 'wolf' } };
  huntlistType.refreshText(el, { fd: {} });
  assert.equal(el.textContent, 'keep');
  const el2 = { textContent: 'keep', dataset: {} };
  huntlistType.refreshText(el2, { fd: { todayText: () => '9' } });
  assert.equal(el2.textContent, 'keep');
});

test('itemlist refreshText：istock 按 stockText / ibought 按 boughtText 就地改文本', () => {
  const stock = { textContent: 'old', dataset: { istock: 'item:1' } };
  itemlistType.refreshText(stock, { fd: { stockText: (k) => (k === 'item:1' ? '12' : '') } });
  assert.equal(stock.textContent, '12');
  const bought = { textContent: 'old', dataset: { ibought: 'item:2' } };
  itemlistType.refreshText(bought, { fd: { boughtText: () => '3' } });
  assert.equal(bought.textContent, '3');
});

test('itemlist refreshText：无对应函数 / 无行 key → 不改', () => {
  const el = { textContent: 'keep', dataset: { istock: 'x' } };
  itemlistType.refreshText(el, { fd: {} });
  assert.equal(el.textContent, 'keep');
  const el2 = { textContent: 'keep', dataset: {} };
  itemlistType.refreshText(el2, { fd: { stockText: () => '9' } });
  assert.equal(el2.textContent, 'keep');
});

// findFieldOwner：dispatcher 内联路径路由（子控件 key → owning 顶层 fd，T5 下沉 dom.js）
const OWNER_F = {
  fields: [
    { key: 'top', type: 'number' },
    { key: 'tri', type: 'tripick', parts: [{ key: 'ta' }, { key: 'tb' }] },
    { key: 'row', type: 'ctrlrow', cells: [{ key: 'ca' }] },
    {
      key: 'grid',
      type: 'rallygrid',
      rows: [
        { enableKey: 'gen', delay: { key: 'gd' }, limit: { key: 'gl' }, count: { key: 'gc' } },
      ],
    },
    { key: 'u', type: 'uid', enableKey: 'uen', nameKey: 'unm' },
  ],
};

test('findFieldOwner：顶层 key 直接返回该 fd', () => {
  assert.equal(findFieldOwner(OWNER_F, 'top'), OWNER_F.fields[0]);
});

test('findFieldOwner：tripick part / ctrlrow cell → owning 顶层 fd', () => {
  assert.equal(findFieldOwner(OWNER_F, 'ta'), OWNER_F.fields[1]);
  assert.equal(findFieldOwner(OWNER_F, 'ca'), OWNER_F.fields[2]);
});

test('findFieldOwner：rallygrid 行 enableKey/delay/limit/count → owning rallygrid fd', () => {
  const grid = OWNER_F.fields[3];
  assert.equal(findFieldOwner(OWNER_F, 'gen'), grid);
  assert.equal(findFieldOwner(OWNER_F, 'gd'), grid);
  assert.equal(findFieldOwner(OWNER_F, 'gl'), grid);
  assert.equal(findFieldOwner(OWNER_F, 'gc'), grid);
});

test('findFieldOwner：uid enableKey/nameKey → owning uid fd', () => {
  assert.equal(findFieldOwner(OWNER_F, 'uen'), OWNER_F.fields[4]);
  assert.equal(findFieldOwner(OWNER_F, 'unm'), OWNER_F.fields[4]);
});

test('findFieldOwner：未知 key / 空 f / 空 key → null', () => {
  assert.equal(findFieldOwner(OWNER_F, 'zzz'), null);
  assert.equal(findFieldOwner(null, 'top'), null);
  assert.equal(findFieldOwner({ fields: [] }, 'top'), null);
  assert.equal(findFieldOwner(OWNER_F, null), null);
});

// assembleCtx / baseCtx（ctx.js 共享核：装配级解析 + commit 管道形状）
test('assembleCtx：data-fkey 解析顶层 fd + fid/commit 在位', () => {
  reactor.register({
    id: 'ft-asm',
    label: '装配',
    storageKey: 'pocketcc.ft-asm.config',
    defaults: { friends: [] },
    toModuleCfg: (c) => c,
    fields: [{ key: 'friends', type: 'uidlist' }],
  });
  configs['ft-asm'] = { friends: [] };
  const ctx = assembleCtx({ dataset: { id: 'ft-asm', fkey: 'friends' } });
  assert.equal(ctx.f.id, 'ft-asm');
  assert.equal(ctx.fd.key, 'friends');
  assert.equal(ctx.fid, 'ft-asm');
  assert.equal(typeof ctx.commit, 'function');
});

test('assembleCtx：extras 注入（syncChecks 由调用方传入，不破坏基座与 null 语义）', () => {
  const box = { dataset: { id: 'ft-asm', fkey: 'friends' } };
  const ctx = assembleCtx(box, { syncChecks: () => {} });
  assert.equal(typeof ctx.syncChecks, 'function', 'extras 成员挂到装配 ctx 上');
  assert.equal(typeof ctx.commit, 'function', 'extras 叠加不破坏 commit 基座');
  assert.equal(assembleCtx(box).syncChecks, undefined, '缺省不注入 extras');
  assert.equal(
    assembleCtx({ dataset: { id: 'nonexistent', fkey: 'k' } }, { syncChecks: () => {} }),
    null,
    '未注册功能仍 null，extras 不参与解析',
  );
});

test('assembleCtx：标量 UID 行 data-ukey 兜底（无 data-fkey）', () => {
  reactor.register({
    id: 'ft-asm-uid',
    label: 'UID装配',
    storageKey: 'pocketcc.ft-asm-uid.config',
    defaults: { u: '' },
    toModuleCfg: (c) => c,
    fields: [{ key: 'u', type: 'uid', nameKey: 'nm', enableKey: 'en' }],
  });
  configs['ft-asm-uid'] = { u: '' };
  const ctx = assembleCtx({ dataset: { id: 'ft-asm-uid', ukey: 'u' } });
  assert.equal(ctx.fd.key, 'u');
});

test('assembleCtx：功能未注册 → null（调用方跳过该容器）', () => {
  assert.equal(assembleCtx({ dataset: { id: 'nonexistent', fkey: 'k' } }), null);
});

test('baseCtx：透传 f/fd/c/fid/box/el + commit 为函数（管道收口 save+apply+log）', () => {
  const f = { id: 'ft-base' };
  const fd = { key: 'k' };
  const c = { k: 1 };
  const box = { dataset: {} };
  const el = {};
  const ctx = baseCtx(f, fd, c, box, el);
  assert.equal(ctx.f, f);
  assert.equal(ctx.fd, fd);
  assert.equal(ctx.c, c);
  assert.equal(ctx.fid, 'ft-base');
  assert.equal(ctx.box, box);
  assert.equal(ctx.el, el);
  assert.equal(typeof ctx.commit, 'function');
});

// assemble/sync 编排（index.js runAssembleHook：按 assembleSel 逐容器调钩子，makeCtx 解析失败跳过）
// 用自定义 spy module 隔离验证编排逻辑，不执行真实 mount*（DOM 重，渲染等价由快照证明）。
test('assembleTypeModules：按 assembleSel 逐容器调 assemble，makeCtx 解析失败跳过', () => {
  const seen = [];
  registerType({
    type: 't-asm',
    kind: 'box',
    cls: 'pc-tasm',
    render: () => '',
    assembleSel: '.pc-tasm',
    assemble: (box, ctx) => seen.push([box.dataset.id, ctx.fd.key]),
  });
  const root = {
    querySelectorAll: (sel) =>
      sel === '.pc-tasm' ? [{ dataset: { id: 'a' } }, { dataset: { id: 'b' } }] : [],
  };
  const makeCtx = (box) => (box.dataset.id === 'a' ? { fd: { key: 'ka' } } : null); // b 解析失败 → 跳过
  assembleTypeModules(root, makeCtx);
  assert.deepEqual(seen, [['a', 'ka']]);
});

test('syncTypeModules：按 assembleSel 逐容器调 sync（与 assemble 分离）', () => {
  const seen = [];
  registerType({
    type: 't-sync',
    kind: 'box',
    cls: 'pc-tsync',
    render: () => '',
    assembleSel: '.pc-tsync',
    assemble: () => {
      throw new Error('sync 不应调 assemble');
    },
    sync: (box) => seen.push(box.dataset.id),
  });
  const root = {
    querySelectorAll: (sel) => (sel === '.pc-tsync' ? [{ dataset: { id: 'x' } }] : []),
  };
  syncTypeModules(root, () => ({}));
  assert.deepEqual(seen, ['x']);
});

test('syncTypeModules：只声明 assemble 无 sync 的 module 被跳过', () => {
  let asm = 0;
  registerType({
    type: 't-asmonly',
    kind: 'box',
    cls: 'pc-tasmonly',
    render: () => '',
    assembleSel: '.pc-tasmonly',
    assemble: () => asm++,
  });
  const root = {
    querySelectorAll: (sel) => (sel === '.pc-tasmonly' ? [{ dataset: { id: 'z' } }] : []),
  };
  syncTypeModules(root, () => ({}));
  assert.equal(asm, 0); // 无 sync 钩子 → 不调 assemble
});

// ── queueskills（自动下田队列技能，只读 box） ───────────────────────────

// queueskills DOM 桩：外壳含 pc-fqhead（事件）与 pc-fqbody（渲染目标）；querySelectorAll 按正则从
// body.innerHTML 提取 img 占位（fillIcons 用），展开/收起由 click 监听器驱动，与真实交互同路径
function makeFqBox() {
  const head = {
    attrs: {},
    listeners: {},
    isOpen: false,
    classList: {
      add() {
        head.isOpen = true;
      },
      remove() {
        head.isOpen = false;
      },
    },
    setAttribute(k, v) {
      head.attrs[k] = v;
    },
    addEventListener(t, f) {
      head.listeners[t] = f;
    },
    click() {
      head.listeners.click && head.listeners.click();
    },
  };
  const body = {
    hidden: true,
    innerHTML: '',
    querySelectorAll(sel) {
      const imgs = [];
      if (sel === 'img[data-iconload]') {
        const re = /data-iconload="([^"]+)"/g;
        let m;
        while ((m = re.exec(body.innerHTML))) {
          imgs.push({
            dataset: { iconload: m[1] },
            removeAttribute() {},
            hidden: true,
            src: '',
          });
        }
      }
      return imgs;
    },
  };
  const box = {
    querySelector(sel) {
      if (sel === '.pc-fqhead') return head;
      if (sel === '.pc-fqbody') return body;
      return null;
    },
  };
  return { head, body, box };
}

const FQ_DATA = [
  {
    preset: 5,
    fam: '金',
    skill: true,
    heroes: [
      {
        hid: 205,
        name: '甘索',
        level: 120,
        star: 5, // 星级边框：≥5 金
        icon: 'image/hero_icon/hero_icon205',
        items: [
          {
            skillId: 2523506,
            name: '野外采集速度',
            tag: '稀',
            icon: 'image/hero_skill/skill_icon020',
            level: 6,
          },
          {
            skillId: 2523507,
            name: '部队负重增加',
            tag: '普', // 普通技：白边框（icon 空回退 lv 文字分支仍覆盖）
            icon: '',
            level: 5,
          },
        ],
        str: '',
      },
      {
        hid: 104,
        name: '泰温',
        level: 113,
        star: 4, // 星级边框：4 紫
        icon: '',
        items: null,
        str: '21205 野外采集速度[稀] lv6',
      },
    ],
  },
  { preset: 6, fam: '粮', skill: false, heroes: [] },
];

test('queueskillsType：render 收起骨架（零 fd.get 读取、零图标加载）+ 注册断言', async () => {
  const { queueskillsType } =
    await import('../../../extension/src/core/ui/field-types/queueskills.js');
  assert.equal(getTypeModule('queueskills'), queueskillsType); // index.js 装配即注册
  let reads = 0;
  const fd = {
    label: '队列技能',
    hint: '提示文案',
    get: () => {
      reads++;
      return FQ_DATA;
    },
  };
  const html = queueskillsType.render(undefined, fd, {});
  assert.equal(reads, 0); // 懒读取：render 收起态不调 fd.get
  assert.ok(html.includes('pc-fqhead')); // 可点击收起头
  assert.ok(html.includes('aria-expanded="false"'));
  assert.ok(html.includes('pc-fqbody" hidden')); // body 收起
  assert.ok(!html.includes('data-iconload')); // 零图标加载
  assert.ok(!html.includes('提示文案')); // hint 在 body 内，展开才见
});

test('queueskillsType：展开时才 fd.get 现算渲染（分节 + 等级角标 + 稀有度着色 + str 降级 + 图标占位）', async () => {
  const { queueskillsType } =
    await import('../../../extension/src/core/ui/field-types/queueskills.js');
  let reads = 0;
  const ctx = {
    fid: 'autoFarm._skillInfo.expand',
    fd: {
      label: '队列技能',
      hint: '提示文案',
      get: () => {
        reads++;
        return FQ_DATA;
      },
    },
    c: {},
  };
  const { head, body, box } = makeFqBox();
  queueskillsType.assemble(box, ctx);
  assert.equal(reads, 0); // 装配不读取
  head.click(); // 展开
  assert.equal(reads, 1); // 展开时才现算
  assert.equal(body.hidden, false);
  assert.ok(head.isOpen && head.attrs['aria-expanded'] === 'true');
  const html = body.innerHTML;
  assert.ok(html.includes('pc-fqsec'));
  assert.ok(html.includes('战斗5 · 金'));
  assert.ok(html.includes('pc-fqlv">120</span>')); // 英雄等级移为头像右下角标
  assert.ok(html.includes('pc-fqavwrap s5')); // 5 星头像金边框
  assert.ok(html.includes('pc-fqavwrap s4')); // 4 星头像紫边框
  assert.ok(html.includes('pc-fqskill rare')); // 稀有度着色（金边）
  assert.ok(html.includes('pc-fqskill plain')); // 普通技白边框
  assert.ok(html.includes('野外采集速度'));
  assert.ok(html.includes('pc-fqicolv">6</span>')); // 技能等级移为图标角标
  assert.ok(html.includes('pc-fqsklv">lv5')); // 无图标技能回退 lv 文字
  assert.ok(!html.includes('>甘索<')); // 名字不再占版面（hover title 展示）
  assert.ok(html.includes('title="甘索')); // 名字/编号移入头像 title
  assert.ok(html.includes('pc-fqlegacy')); // items 缺失 → str 文本降级
  assert.ok(html.includes('未启用技能装配')); // skill:false 标记
  assert.ok(html.includes('英雄集未就绪')); // heroes 空占位
  // 二期图标：icon 路径就绪 → hidden img 占位（data-iconload）+ 首字占位；icon 空 → 不出 img
  assert.ok(html.includes('data-iconload="image/hero_icon/hero_icon205"'));
  assert.ok(html.includes('pc-fqavph">甘</span>'));
  assert.ok(html.includes('data-iconload="image/hero_skill/skill_icon020"'));
  assert.ok(html.includes('pc-fqicowrap')); // 技能图标白底垫衬
  assert.ok(html.includes('pc-fqavwrap')); // 甘索有头像位；泰温 icon 空但恒出首字占位
  assert.ok(!html.includes('hero_icon104'));
  assert.ok(html.includes('提示文案')); // hint 在 body 内
  head.click(); // 收起
  assert.equal(body.hidden, true);
  assert.ok(!head.isOpen && head.attrs['aria-expanded'] === 'false');
});

test('queueskillsType：展开态跨 rebuild 恢复（assemble 直接展开+重渲）+ 无数据占位（桩环境 LM 缺失图标回退）', async () => {
  const { queueskillsType } =
    await import('../../../extension/src/core/ui/field-types/queueskills.js');
  // 无数据：展开后占位 + hint
  const ctxNull = {
    fid: 'autoFarm._skillInfo.null',
    fd: { label: '队列技能', hint: '提示文案', get: () => null },
    c: {},
  };
  const b1 = makeFqBox();
  queueskillsType.assemble(b1.box, ctxNull);
  b1.head.click();
  assert.ok(b1.body.innerHTML.includes('无下田规则行'));
  assert.ok(b1.body.innerHTML.includes('提示文案'));

  // 展开态恢复：同 fid 上一次展开后，rebuild（新 box）再 assemble 应直接展开并重渲
  let reads = 0;
  const ctxOpen = {
    fid: 'autoFarm._skillInfo.restore',
    fd: {
      label: '队列技能',
      get: () => {
        reads++;
        return FQ_DATA;
      },
    },
    c: {},
  };
  const first = makeFqBox();
  queueskillsType.assemble(first.box, ctxOpen);
  first.head.click();
  assert.equal(reads, 1);
  const rebuilt = makeFqBox(); // 模拟 UI_REFRESH rebuild：全新收起骨架 + 同 fid
  queueskillsType.assemble(rebuilt.box, ctxOpen);
  assert.equal(rebuilt.body.hidden, false); // 直接恢复展开
  assert.equal(reads, 2); // 恢复时重渲（新鲜数据）
  assert.ok(rebuilt.body.innerHTML.includes('战斗5 · 金'));

  // 图标失败回退：桩环境 loadManager 缺失 → heroIcon.load 回 '' → img 保持 hidden 露文字占位
  const imgs = rebuilt.body.querySelectorAll('img[data-iconload]');
  assert.ok(imgs.length >= 2); // 头像 + 技能图占位
  assert.equal(imgs[0].hidden, true);
  assert.equal(imgs[0].src, '');
});

// ───────────── dockslots：圆形图标网格（点选详情 + 角标 × + 圆形添加入口） ─────────────
test('dockslots 计数与添加入口：无 fd.max 不限槽、配置 fd.max 时满额隐藏 +', () => {
  const fdBase = {
    label: '坞槽',
    mechaList: () => [],
    troopList: () => [],
    metaOf: () => '',
    ringOf: () => ({ cur: 0, goal: 0, tone: 'off' }),
  };
  const arr = Array.from({ length: 6 }, (_, i) => ({
    id: 's' + (i + 1),
    kind: 'mecha',
    ref: 11 + i,
    enabled: true,
    target: 0,
  }));
  const unlimited = dockslotsType.render(arr, fdBase);
  assert.match(unlimited, /坞槽（6）</);
  assert.match(unlimited, /class="pc-daddslot"/);
  assert.doesNotMatch(unlimited, /坞槽（6\/6）/);
  // goal=0（未设目标）画空环，不冒充达标
  assert.match(unlimited, /--dp:0%/);
  const capped = dockslotsType.render(arr, { ...fdBase, max: 6 });
  assert.match(capped, /坞槽（6\/6）</);
  assert.equal(capped.includes('pc-daddslot'), false);
});

test('dockslots 图标与详情：序号角标、圆形 ×、无更换；选中槽展开目标编辑', () => {
  // 每次渲染候选/显示索引只投影一次（逐槽重复调 troopList 会放大成全表扫描 → 点选卡顿）
  let mechaCalls = 0;
  let troopCalls = 0;
  const fd = {
    label: '坞槽',
    mechaList: () => {
      mechaCalls++;
      return [{ ref: 11, name: '猛虎机甲', level: 30, iconPath: 'mecha/11' }];
    },
    troopList: () => {
      troopCalls++;
      return [
        { ref: 10101, name: '轻步兵', level: 100, iconPath: 'army/10101', type: 101, combat: 80 },
      ];
    },
    metaOf: (s) => (s.kind === 'mecha' ? '可战' : ''),
    ringOf: (s) =>
      s.kind === 'mecha' ? { cur: 1, goal: 1, tone: 'ok' } : { cur: 80, goal: 100, tone: 'warn' },
  };
  const html = dockslotsType.render(
    [
      { id: 's1', kind: 'mecha', ref: 11, enabled: true, target: 0 },
      { id: 's2', kind: 'troop', ref: 10101, enabled: true, target: 80 },
    ],
    fd,
  );
  // 每个槽：圆形图标 + 序号角标 + 圆形 ×；不再有「更换」
  assert.match(html, /class="pc-dslotwrap sel" data-skey="s1"/);
  assert.match(html, /class="pc-dnum">1</);
  assert.match(html, /class="pc-dnum">2</);
  assert.match(html, /class="pc-dxdot"/);
  assert.match(html, /aria-label="删除「猛虎机甲」"/);
  assert.equal(html.includes('更换'), false);
  // 选中槽详情：名称/类型/等级/序号 + 机甲状态；兵种槽不在详情里
  assert.match(html, /class="pc-dname">猛虎机甲</);
  assert.match(html, /class="pc-dsub">机甲 · Lv30 · 分组1 · 1号槽</);
  assert.match(html, /class="pc-dstatrow"><span>可战<\/span>/);
  assert.equal(html.includes('拥有目标'), false);
  // 兵种槽仍在网格中，aria-label 带序号
  assert.match(html, /aria-label="轻步兵，2号槽位"/);
  // 图标占位保留 bundle 路径（hydration 前显示首字）
  assert.match(html, /data-ipath="mecha\/11">猛</);
  assert.equal(mechaCalls, 1);
  assert.equal(troopCalls, 1);
});

test('dockslots 选中兵种：可战/目标/缺口 + 目标步进与 0 清除；空列表给添加提示', () => {
  const fd = {
    label: '坞槽',
    mechaList: () => [],
    troopList: () => [
      { ref: 10101, name: '轻步兵', level: 100, iconPath: '', type: 101, combat: 80 },
    ],
    metaOf: () => '',
    ringOf: () => ({ cur: 80, goal: 100, tone: 'warn' }),
  };
  const html = dockslotsType.render(
    [{ id: 's1', kind: 'troop', ref: 10101, enabled: false, target: 100 }],
    fd,
  );
  assert.match(html, /可战 <b>80<\/b>/);
  assert.match(html, /目标 <b>100<\/b>/);
  assert.match(html, /缺 20/);
  assert.match(html, /class="pc-dtarget" min="0" step="10" value="100"/);
  assert.match(html, /data-dq="cur">用当前</);
  assert.match(html, /data-dq="zero">清除</);
  // 启用勾选已移除：槽位恒启用（enabled:false 也不显示停用态）
  assert.equal(html.includes('pc-don'), false);
  assert.equal(html.includes('已停用'), false);
  assert.equal(html.includes('pc-dslotwrap off'), false);

  const empty = dockslotsType.render([], fd);
  assert.match(empty, /还没有坞槽，点分组里的 \+ 添加第一个/);
  assert.match(empty, /pc-daddslot/);
});

test('dockslots 分组候选：groups 只取一次，显示索引与添加器共用', () => {
  let groupCalls = 0;
  let legacyCalls = 0;
  const fd = {
    label: '坞槽',
    groups: () => {
      groupCalls++;
      return [
        {
          key: 'mecha',
          label: '机甲',
          items: [{ kind: 'mecha', ref: 11, name: '猛虎机甲', level: 30, iconPath: '' }],
        },
        {
          key: 'land',
          label: '陆军',
          items: [
            {
              kind: 'troop',
              ref: 10101,
              name: '轻步兵',
              level: 100,
              iconPath: '',
              type: 101,
              combat: 80,
            },
          ],
        },
      ];
    },
    mechaList: () => {
      legacyCalls++;
      return [];
    },
    troopList: () => {
      legacyCalls++;
      return [];
    },
    metaOf: () => '',
    ringOf: () => ({ cur: 1, goal: 1, tone: 'ok' }),
  };
  const html = dockslotsType.render(
    [
      { id: 's1', kind: 'mecha', ref: 11, enabled: true, target: 0 },
      { id: 's2', kind: 'troop', ref: 10101, enabled: true, target: 0 },
    ],
    fd,
  );
  assert.match(html, /猛虎机甲/);
  assert.match(html, /轻步兵/);
  assert.equal(groupCalls, 1);
  assert.equal(legacyCalls, 0);
});

test('dockslots 候选行模板：等级与名称同为正文样式（不被整体转义），人数弱化、名称转义', () => {
  const card = pickItemHTML(
    't10101',
    { name: '轻<步>兵', level: 97, combat: 2, iconPath: 'image/unit/a.png' },
    false,
  );
  assert.match(card, /<span class="pc-dlv">Lv97<\/span>/); // 曾整体 escAttr 成可见的 "<span …"
  assert.match(card, /<span class="pc-dsep">·<\/span><span class="pc-dcmb">2<\/span>/);
  assert.doesNotMatch(card, /&lt;span/);
  assert.match(card, /轻&lt;步&gt;兵/); // 名称仍然转义
  assert.match(card, /class="pc-dcheck">\+</);

  const used = pickItemHTML('t1', { name: '甲坦克', level: 0, combat: null, iconPath: '' }, true);
  assert.doesNotMatch(used, /pc-dlv|pc-dsep|pc-dcmb/); // 无等级/人数时不留空片段
  assert.match(used, /pc-dpickused/);
  assert.match(used, /class="pc-dtag">已占</);
});

test('dockslots 道具类槽位：护盾 src 区分同号道具/特技，详情给手动使用说明', () => {
  const fd = {
    label: '坞槽',
    groups: () => [
      {
        key: 'shield',
        label: '护盾',
        items: [
          { kind: 'shield', src: 'item', ref: 30001, name: '道具盾甲', level: 0, iconPath: '' },
          { kind: 'shield', src: 'skill', ref: 30001, name: '能量罩乙', level: 0, iconPath: '' },
        ],
      },
    ],
    metaOf: () => '护盾生效 · 剩余 1:00:00',
    ringOf: () => ({ cur: 1, goal: 1, tone: 'ok' }),
  };
  const html = dockslotsType.render(
    [
      { id: 's1', kind: 'shield', src: 'item', ref: 30001, enabled: true, target: 0 },
      { id: 's2', kind: 'shield', src: 'skill', ref: 30001, enabled: true, target: 0 },
    ],
    fd,
  );
  assert.match(html, /aria-label="道具盾甲，1号槽位"/);
  assert.match(html, /aria-label="能量罩乙，2号槽位"/);
  assert.match(html, /护盾 · 分组1 · 1号槽/);
  assert.match(html, /护盾生效 · 剩余 1:00:00/);
  assert.match(html, /点击坞槽手动确认使用，本坞不会自动释放/);
});

test('dockslots 分组卡片：一组一行、组内独立编号、添加落到该组；快捷键角标与详情键帽', () => {
  const fd = {
    label: '坞槽',
    groupsKey: 'slotGroups',
    groupList: () => [
      { id: 'g1', name: '分组1' },
      { id: 'g2', name: '第二组' },
    ],
    groups: () => [
      {
        key: 'mecha',
        label: '机甲',
        items: [
          { kind: 'mecha', ref: 11, name: '猛虎机甲', level: 30, iconPath: '' },
          { kind: 'mecha', ref: 12, name: '巨齿机甲', level: 30, iconPath: '' },
        ],
      },
    ],
    metaOf: () => '',
    ringOf: () => ({ cur: 1, goal: 1, tone: 'ok' }),
  };
  const cfg = {
    slots: [],
    slotGroups: [
      { id: 'g1', name: '分组1' },
      { id: 'g2', name: '第二组' },
    ],
  };
  const html = dockslotsType.render(
    [
      { id: 's1', kind: 'mecha', ref: 11, enabled: true, target: 0, group: 'g1', hotkey: 'KeyB' },
      { id: 's2', kind: 'mecha', ref: 12, enabled: true, target: 0, group: 'g2' },
    ],
    fd,
    cfg,
  );
  // 分组卡片按 groupList 顺序（一组一行），名称可编辑
  assert.match(html, /class="pc-dgroup" data-gid="g1"/);
  assert.match(html, /class="pc-dgroup" data-gid="g2"/);
  assert.match(html, /class="pc-dgtitle" value="分组1"/);
  assert.match(html, /class="pc-dgtitle" value="第二组"/);
  // 每组一个 + 添加入口，且带目标组；底部有添加分组
  assert.match(html, /class="pc-daddslot" data-gid="g1"/);
  assert.match(html, /class="pc-daddslot" data-gid="g2"/);
  assert.match(html, /class="pc-daddgroup"/);
  // 组内独立编号：两个组各有一个 1 号槽
  assert.equal((html.match(/class="pc-dnum">1</g) || []).length, 2);
  // 快捷键：图标左上角角标 + 详情捕获键帽 + 清空键（s1 选中）
  assert.match(html, /class="pc-dslotkhk" aria-hidden="true">B</);
  assert.match(html, /class="pc-dhkcap on"/);
  assert.match(html, /class="pc-dhkclr"/);
  assert.match(html, /<option value="g1" selected>分组1</);

  // 单组时上移/删除不可用；未知组回落首组
  const solo = dockslotsType.render(
    [{ id: 's1', kind: 'mecha', ref: 11, enabled: true, target: 0, group: 'nope' }],
    {
      label: '坞槽',
      groupList: () => [{ id: 'g1', name: '分组1' }],
      groups: () => [{ key: 'mecha', label: '机甲', items: [] }],
      metaOf: () => '',
      ringOf: () => ({ cur: 1, goal: 1, tone: 'ok' }),
    },
  );
  assert.match(solo, /class="pc-dgroup" data-gid="g1"/);
  assert.match(solo, /data-gact="up" title="上移分组" aria-label="上移分组" disabled/);
  assert.match(solo, /data-gact="del" title="删除分组（槽移到首个分组）" disabled/);
});
