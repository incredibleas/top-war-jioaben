// 折叠头摘要实时回写契约（实证：勾选段内开关后摘要仍显示旧「开/关」，须刷页才更新——
// 摘要在 buildFieldsHTML 一次性渲染，refreshFieldVisibility 的 change 委托/刷新一拍须把它按当前 cfg 重算）。
// 零 DOM 库：最小桩化 window/document/chrome 后动态 import（同 field-types.test.js 范式）。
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

const { configs } = await import('../../../extension/src/core/registry.js');
const { reactor } = await import('../../../extension/src/core/reactor.js');
const { buildFieldsHTML } = await import('../../../extension/src/core/ui/fields.js');
const { refreshFieldVisibility } = await import('../../../extension/src/core/ui/panel.js');

const FIELDS = [
  {
    key: 'on',
    type: 'checkbox',
    label: '开关',
    section: '测试段',
    secCollapsible: true,
    secCollapsed: true,
    secSummary: (c) => (c && c.on ? '开' : '关'),
  },
];
configs['ft-sum'] = { on: true };
reactor.register({
  id: 'ft-sum',
  label: '摘要回写桩',
  storageKey: 'pocketcc.ft-sum.config',
  defaults: { on: true },
  fields: FIELDS,
});

/** 只支持摘要选择器的假 root（refreshFieldVisibility 对空集合段是 no-op） */
function fakeRoot(sumEls) {
  return { querySelectorAll: (sel) => (sel === '[data-secsum]' ? sumEls : []) };
}

test('buildFieldsHTML：声明 secSummary 的折叠头渲染带 data-secsum/data-secsumfid 的摘要 span', () => {
  const html = buildFieldsHTML('ft-sum', { fields: FIELDS });
  assert.match(
    html,
    /<span class="pc-fsecsum" data-secsum="测试段" data-secsumfid="ft-sum">开<\/span>/,
  );
});

test('refreshFieldVisibility：cfg 翻转后摘要就地回写；未知 fid 静默跳过', () => {
  const el = { dataset: { secsum: '测试段', secsumfid: 'ft-sum' }, textContent: '开' };
  const root = fakeRoot([el]);
  configs['ft-sum'] = { on: false };
  refreshFieldVisibility(root);
  assert.equal(el.textContent, '关', '取消勾选后摘要应立即变「关」');
  configs['ft-sum'] = { on: true };
  refreshFieldVisibility(root);
  assert.equal(el.textContent, '开', '重新勾选应立即变「开」');
  const orphan = { dataset: { secsum: '无', secsumfid: 'nope' }, textContent: '原' };
  refreshFieldVisibility(fakeRoot([orphan]));
  assert.equal(orphan.textContent, '原');
});
