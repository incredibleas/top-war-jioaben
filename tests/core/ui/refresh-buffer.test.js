// core/ui/refresh-buffer 单测：mountUI 之前的 UI_REFRESH(rebuild) 不得丢失，
//   attach 后按到达顺序回放；handler 抛错隔离；源码闸锁定 index.js 在模块求值期订阅。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { createRefreshBuffer } = await import('../../../extension/src/core/ui/refresh-buffer.js');

const uiIndexPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../extension/src/core/ui/index.js',
);

test('createRefreshBuffer：attach 前的 payload 先缓存，attach 后按序回放且不丢', () => {
  const buf = createRefreshBuffer();
  buf.push({ rebuild: 'allianceRally' });
  buf.push(undefined);
  buf.push({ rebuild: 'cq26Shop' });
  const seen = [];
  buf.attach((p) => seen.push(p));
  assert.deepEqual(seen, [{ rebuild: 'allianceRally' }, undefined, { rebuild: 'cq26Shop' }]);

  // attach 之后的新事件同步直通
  buf.push({ rebuild: 'later' });
  assert.equal(seen.length, 4);
  assert.deepEqual(seen[3], { rebuild: 'later' });
});

test('createRefreshBuffer：回放期间 handler 重入 push 也按 FIFO 排后面', () => {
  const buf = createRefreshBuffer();
  buf.push('a');
  buf.push('b');
  const seen = [];
  buf.attach((p) => {
    seen.push(p);
    if (p === 'a') buf.push('c');
  });
  assert.deepEqual(seen, ['a', 'b', 'c']);
});

test('createRefreshBuffer：单条 handler 抛错只上报，后续队列与后续事件继续处理', () => {
  const errors = [];
  const buf = createRefreshBuffer((err) => errors.push(err.message));
  buf.push('boom');
  buf.push('ok');
  const seen = [];
  buf.attach((p) => {
    if (p === 'boom') throw new Error('handler failed');
    seen.push(p);
  });
  assert.deepEqual(seen, ['ok']);
  assert.deepEqual(errors, ['handler failed']);

  buf.push('after');
  assert.deepEqual(seen, ['ok', 'after']);
});

test('createRefreshBuffer：onError 自身抛错也不阻断回放', () => {
  const buf = createRefreshBuffer(() => {
    throw new Error('logger failed');
  });
  buf.push(1);
  buf.push(2);
  const seen = [];
  buf.attach((p) => {
    if (p === 1) throw new Error('handler failed');
    seen.push(p);
  });
  assert.deepEqual(seen, [2]);
});

test('源码闸：core/ui/index.js 在 mountUI 之前订阅 UI_REFRESH 缓冲，mountUI 内 attach', () => {
  const src = readFileSync(uiIndexPath, 'utf8');
  const mountAt = src.indexOf('export async function mountUI');
  assert.ok(mountAt > 0, '缺少 mountUI 定义');

  const subscribeMatch = src.match(/bus\.on\(EVT\.UI_REFRESH,\s*function\s*\(payload\)/);
  assert.ok(subscribeMatch, '模块顶层必须订阅 EVT.UI_REFRESH');
  assert.ok(
    subscribeMatch.index < mountAt,
    'EVT.UI_REFRESH 订阅必须在 mountUI 之前（模块求值期），否则 startFeatures 早期 rebuild 会丢',
  );
  assert.equal(
    (src.match(/bus\.on\(EVT\.UI_REFRESH/g) || []).length,
    1,
    '只应注册一处 UI_REFRESH 订阅（统一经 refreshBuffer.push）',
  );
  assert.match(src, /refreshBuffer\.push\(payload\)/);

  const attachAt = src.indexOf('refreshBuffer.attach(handleUIRefresh)');
  assert.ok(attachAt > mountAt, 'mountUI 内必须 attach(handleUIRefresh) 回放缓存事件');
  assert.match(src, /function\s+handleUIRefresh\s*\(payload\)/);

  const handlerAt = src.indexOf('function handleUIRefresh(');
  const applyAt = src.indexOf('applyFeature(f)', handlerAt);
  const hiddenAt = src.indexOf('if (panel.hidden) return;', handlerAt);
  assert.ok(
    applyAt > handlerAt && applyAt < hiddenAt,
    'applyFeature 必须位于 panel.hidden 闸门之前',
  );
});
