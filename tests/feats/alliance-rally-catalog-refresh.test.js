// 联盟集结 · 目录恢复重推守卫。
// 动机：启动期 startFeatures 早于 mountUI、table/自学习目标晚于首次 toModuleCfg 就绪时，
//   早到的 UI_REFRESH(rebuild) 若丢失，运行时 cfg.targets 会永久缺行（pt74 已勾却 not enabled）。
//   本测试锁定：自学习读回/表回落恢复/回落短 TTL 自愈都会广播 rebuild，且 run 挂载自愈定时器。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = readFileSync(
  path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../extension/src/feats/alliance/alliance-rally/index.js',
  ),
  'utf8',
);

test('ensureTargetsLoaded 读回学习目标后必须 emit rebuild:allianceRally', () => {
  const at = src.indexOf('function ensureTargetsLoaded(');
  assert.ok(at > 0);
  const body = src.slice(at, src.indexOf('function learnTarget('));
  assert.match(body, /catalogCache = null/);
  assert.match(body, /bus\.emit\(EVT\.UI_REFRESH,\s*\{\s*rebuild:\s*'allianceRally'\s*\}\)/);
});

test('ensureTableConsulted：从回落目录恢复到表行时必须 emit rebuild:allianceRally', () => {
  const at = src.indexOf('function ensureTableConsulted(');
  assert.ok(at > 0);
  const body = src.slice(at, src.indexOf('function scheduleCatalogRecovery('));
  assert.match(body, /wasFallback/);
  assert.match(body, /fellBack/);
  assert.match(body, /bus\.emit\(EVT\.UI_REFRESH,\s*\{\s*rebuild:\s*'allianceRally'\s*\}\)/);
});

test('scheduleCatalogRecovery：回落态短 TTL 自愈走 ctx.setTimeout，恢复后 emit rebuild', () => {
  const at = src.indexOf('function scheduleCatalogRecovery(');
  assert.ok(at > 0);
  const body = src.slice(at, src.indexOf('function syncTargets('));
  assert.match(body, /ctx\.setTimeout\(/);
  assert.match(body, /CATALOG_RETRY_MS/);
  assert.match(body, /catalogCache\s*=\s*null/);
  assert.match(body, /bus\.emit\(EVT\.UI_REFRESH,\s*\{\s*rebuild:\s*'allianceRally'\s*\}\)/);
  assert.match(body, /CATALOG_RECOVERY_MAX_ATTEMPTS/);
});

test('run() 挂载 ensureTargetsLoaded 与 scheduleCatalogRecovery', () => {
  const at = src.indexOf('function run(ctx)');
  assert.ok(at > 0);
  const body = src.slice(at, src.indexOf('function buildRallyRows('));
  assert.match(body, /ensureTargetsLoaded\(\)/);
  assert.match(body, /scheduleCatalogRecovery\(ctx\)/);
});
