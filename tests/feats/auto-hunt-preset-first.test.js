// 自动打野 · 普通行「先挑预设、再搜索」（离线源码闸）。
// 动机：2026-12-24 实录 23 分钟内 28 发 906、只成 6 发 902，其余全是「池里没兵可派」后的空搜。
// 口径：池里没有能出发的预设时整拍不搜；挑了预设但没搜到点时，把预设记回池给同拍其它行。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = readFileSync(path.join(root, 'extension/src/feats/player/auto-hunt/index.js'), 'utf8');

test('普通行派发：挑预设（pickPlan）先于 906 搜索', () => {
  const at = src.indexOf('var sendCmd = seg.rally');
  const end = src.indexOf('var ck = cand.x', at);
  assert.ok(at >= 0 && end > at, '普通行派发段缺失');
  const body = src.slice(at, end);
  const pickAt = body.indexOf('pickPlan(MCFG.presets, presetsUsed)');
  const searchAt = body.indexOf('searchPoint(seg, taken)');
  assert.ok(pickAt >= 0, '必须先挑预设（pickPlan）');
  assert.ok(searchAt >= 0, '906 搜索（searchPoint）缺失');
  assert.ok(pickAt < searchAt, '挑预设必须先于搜索：无可用预设时不得空发 906');
  assert.ok(
    !/buildPlanFromPool\(MCFG\.presets, presetsUsed\)/.test(body),
    '普通行不得再在搜索后补挑预设（会把空搜留在链路里）',
  );
});

test('普通行派发：搜不到点时预设要让回本轮池', () => {
  const at = src.indexOf('var sendCmd = seg.rally');
  const end = src.indexOf('var ck = cand.x', at);
  const body = src.slice(at, end);
  assert.ok(
    /if \(!cand\) \{[\s\S]{0,160}presetsUsed\.delete\(picked\.preset\);/.test(body),
    '没搜到点不算占用：必须把刚挑的预设从本轮池里撤掉',
  );
  assert.ok(/var plan = picked\.plan;/.test(body), '派发必须复用已挑中的 plan（不得二次挑预设）');
});
