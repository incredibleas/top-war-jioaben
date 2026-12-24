// 自动补位（core/battle.js autoFill）调用点契约离线守卫：
//   ① 会破坏既有语义的调用点必须显式 opt-out（adjust({ autoFill: false })）——
//      采集/反击/轮询/联盟集结靠「整队在外→空」判占用或要求残阵拒发，补位会破坏判据；
//   ② 其余默认派兵点的空兵闸统一按 marchTroopCount（armyListNew 之和 + 补位格 extraArmy.armyNum），
//      避免「仅补位兵在场」被误判无兵；truck-intercept 投影 6476 时必须带 extraArmyPos；
//   ③ alliance-rally 1204 载荷须条件附 extraArmy（对齐游戏 RealNBattleModel.Join_PVP_AllianceAssembly）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FEAT = 'extension/src/feats/';

function readCode(rel) {
  const raw = readFileSync(path.join(ROOT, FEAT, rel), 'utf8');
  // 去块注释与整行注释，避免文档/注释里的示例写法干扰源码断言
  return raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

function bodyOf(code, sig) {
  const at = code.indexOf(sig);
  assert.ok(at >= 0, '缺少函数定义：' + sig);
  let i = code.indexOf('{', at);
  let depth = 0;
  for (let j = i; j < code.length; j++) {
    if (code[j] === '{') depth += 1;
    else if (code[j] === '}') {
      depth -= 1;
      if (depth === 0) return code.slice(i, j + 1);
    }
  }
  throw new Error('函数体未闭合：' + sig);
}

test('显式 opt-out：占用/满编/轮询/集结判据不自动补位', () => {
  const cases = [
    ['player/auto-farm/index.js', 2],
    ['battle/auto-defense/index.js', 2],
    ['player/auto-hunt/index.js', 1],
    ['player/fear-star-rally/index.js', 1],
    ['activity/cs-hunt/engine-team.js', 1],
    ['alliance/alliance-rally/index.js', 1],
  ];
  for (const [rel, minCount] of cases) {
    const code = readCode(rel);
    const hits = code.match(/\.adjust\(\{\s*autoFill:\s*false\s*\}\)/g) || [];
    assert.ok(
      hits.length >= minCount,
      `${rel} 须显式 .adjust({ autoFill: false }) ≥ ${minCount} 处，实际 ${hits.length}`,
    );
    assert.equal(
      /\.adjust\(\s*\)/.test(code),
      false,
      `${rel} 不应存在无参 .adjust()（会默认开启补位）`,
    );
    assert.equal(/\.autoFill\(/.test(code), false, `${rel} 不应显式开启 .autoFill()`);
  }
  // 需要按 marchTroopCount 判空兵/判需求的模块同时引入 marchTroopCount（auto-defense 仍按九宫格残阵判据）
  for (const rel of ['player/auto-farm/index.js', 'alliance/alliance-rally/index.js']) {
    assert.match(
      readCode(rel),
      /import\s*\{\s*Battle\s*,\s*marchTroopCount\s*\}\s*from\s*'[^']*core\/battle\.js'/,
      `${rel} 须同时引入 marchTroopCount`,
    );
  }
});

test('auto-farm：marchTroops 复用 core 口径 marchTroopCount（补位兵计入需求数）', () => {
  const code = readCode('player/auto-farm/index.js');
  const body = bodyOf(code, 'function marchTroops(');
  assert.match(body, /return marchTroopCount\(plan\);/);
  // 采集占用判据保持「九宫格无兵即占用」，不被补位填满绕过
  assert.match(code, /if \(!plan\.armyListNew\.length\)/);
});

test('alliance-rally：1204 载荷条件附 extraArmy；空兵闸用 marchTroopCount；日志 leadArmyId 兜底补位兵', () => {
  const code = readCode('alliance/alliance-rally/index.js');
  const sendBody = bodyOf(code, 'async function sendJoin(');
  assert.match(sendBody, /if \(marchData\.extraArmy && marchData\.extraArmy\.armyId\)/);
  assert.match(sendBody, /body\.extraArmy = \{/);
  assert.match(sendBody, /armyId: marchData\.extraArmy\.armyId/);
  assert.match(sendBody, /armyNum: marchData\.extraArmy\.armyNum \| 0/);
  assert.match(code, /if \(marchTroopCount\(marchData\) <= 0\)/);
  assert.match(code, /marchData\.extraArmy\.armyId\) \|\| 0/);
});

test('truck-intercept：空兵闸走 marchTroopCount 且投影带 extraArmyPos', () => {
  const raw = readFileSync(path.join(ROOT, FEAT, 'player/truck-intercept/index.js'), 'utf8');
  const code = readCode('player/truck-intercept/index.js');
  const body = bodyOf(code, 'export function troopFromPlan(');
  assert.match(body, /if \(!data \|\| marchTroopCount\(data\) <= 0\) return null;/);
  assert.match(body, /troop\.extraArmyPos = \{/);
  assert.match(body, /armyId: data\.extraArmy\.armyId/);
  assert.match(body, /armyNum: data\.extraArmy\.armyNum \| 0/);
  // 头部协议注释同步补位字段
  assert.match(raw, /extraArmyPos:\{pos:0,armyId,armyNum\}/);
});

test('默认派兵点：空兵闸统一改为 marchTroopCount（仅补位兵在场也放行）', () => {
  const gates = [
    ['player/source-of-war/attack.js', /if \(marchTroopCount\(plan\) <= 0\)/],
    ['battle/quick-attack/index.js', /if \(marchTroopCount\(marchData\) <= 0\)/],
    ['alliance/alliance-boss/index.js', /if \(marchTroopCount\(plan\) <= 0\)/],
    ['battle/imperial-decree/index.js', /if \(marchTroopCount\(marchData\) <= 0\)/],
    ['cq26/ark-energy/index.js', /if \(!plan \|\| marchTroopCount\(plan\) <= 0\)/],
    ['cq26/mammoth/index.js', /if \(!plan \|\| marchTroopCount\(plan\) <= 0\)/],
    ['player/radar-task/index.js', /if \(marchTroopCount\(plan\) <= 0\) return null;/],
    ['cq26/train/index.js', /if \(!data \|\| marchTroopCount\(data\) <= 0\) return null;/],
    ['cq26/wl-beast/index.js', /if \(!plan \|\| marchTroopCount\(plan\) <= 0\)/],
    [
      'player/sandbox-drill/api.js',
      /if \(!data \|\| marchTroopCount\(data\) <= 0\) return \{ ok: false, reason: 'empty-army' \};/,
    ],
  ];
  for (const [rel, re] of gates) {
    const code = readCode(rel);
    assert.match(code, re, rel + ' 空兵闸未改用 marchTroopCount');
    assert.match(
      code,
      /import\s*\{\s*Battle\s*,\s*marchTroopCount\s*\}\s*from\s*'[^']*core\/battle\.js'/,
      rel + ' 须引入 marchTroopCount',
    );
  }
});

test('默认派兵点保持 autoFill 开启（quick-attack 显式 .autoFill()，其余默认 adjust()）', () => {
  const code = readCode('battle/quick-attack/index.js');
  const attackFlow = bodyOf(code, 'async function attackFlow(');
  assert.match(attackFlow, /plan\.preset\(step\.index, 0, cfg\.battleStrategy\)\.adjust\(\)/);
  assert.match(attackFlow, /fillOpts\s*=\s*\{ minPercent: cfg\.refillMinPercent \}/);
  assert.match(attackFlow, /plan\.autoFill\(fillOpts\)/);
  const defaults = [
    ['player/source-of-war/attack.js', /\.preset\(preset\)\.adjust\(\)/],
    ['alliance/alliance-boss/index.js', /\.adjust\(\)\.build\(\)/],
    ['battle/imperial-decree/index.js', /\.adjust\(\)\.build\(\)/],
    ['cq26/ark-energy/index.js', /\.adjust\(\)\.build\(\)/],
    ['cq26/mammoth/index.js', /\.adjust\(\)\.build\(\)/],
    ['player/radar-task/index.js', /\.adjust\(\)\.build\(\)/],
    ['cq26/wl-beast/index.js', /\.adjust\(\)\.build\(\)/],
  ];
  for (const [rel, re] of defaults) {
    const c = readCode(rel);
    assert.match(c, re, rel + ' 应保留默认 adjust()（autoFill 默认开启）');
    assert.equal(/autoFill:\s*false/.test(c), false, rel + ' 不应显式关闭补位');
  }
});
