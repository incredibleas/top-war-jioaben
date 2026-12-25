// 快捷攻击 · 八国联盟领地建筑（电力站/堡垒）场景接入。
// 动机：地图上 KVK_ALLIANCE_FLAG / KVK_ALLIANCE_FORTRESS 点开的是 NEightCountryCanBuildingPop
//   （耐久度/状态/联盟/战区 + 侦察/攻击/集结/超级集结），注册表原先只登记了固定建筑那张
//   NEightCountryFixedBuildingPop，于是「电力站」面板一开快捷攻击全无反应。
// 该模块 import 即 reactor.register（有副作用），故与其余 feat 同口径走源码切片锁定契约。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = readFileSync(
  path.join(root, 'extension/src/feats/battle/quick-attack/index.js'),
  'utf8',
);
const engine = readFileSync(path.join(root, 'extension/src/core/acl-engine.js'), 'utf8');

/** 取一段源码做断言（找不到起点即失败，避免切片静默为空） */
function slice(from, to) {
  const at = src.indexOf(from);
  assert.ok(at > 0, from + ' not found');
  return src.slice(at, src.indexOf(to, at + from.length));
}

test('注册表：电力站面板 NEightCountryCanBuildingPop 已登记，攻/支援同号 40 + 枚举成员名', () => {
  const spec = slice("key: 'kvkAllianceBuild'", 'key: ').replace(/\s+/g, ' ');
  assert.match(spec, /cls: 'NEightCountryCanBuildingPop'/);
  // 攻击（别盟）/支援（本盟领地点 btnAssistance）同走 40：游戏 AttackCityinfo 与 kvk_Assembly 都是这个号
  assert.match(spec, /marchTypes: \{ attack: 40, reinforce: 40 \}/);
  assert.match(
    spec,
    /marchMembers: \{ attack: 'toKvkAllianceBuild', reinforce: 'toKvkAllianceBuild' \}/,
  );
  // 坐标与固定建筑同源（extData.rpt || extData.pt），故直接复用同一 read 适配器
  assert.match(spec, /read: readKvkBuildTarget/);
  assert.match(spec, /branchOf: kvkAllianceBuildBranch/);
  assert.match(spec, /gate: kvkAllianceBuildGate/);
  assert.match(spec, /uniqueTarget: true/);
  // 游戏在途闸只认 marchType 同为 40 的行军，故在途闸按成员名收窄
  assert.match(spec, /uniqueTypes: \['toKvkAllianceBuild'\]/);
  // 支援 = 驻留型（到达后驻守建筑，不自己返程）
  assert.match(spec, /return branch === 'reinforce'/);
  // AttackCityinfo 的 40 是常数、不按地块类型分流，且游戏对入驻不做容量裁剪，故不挂 capacity
  assert.equal(/capacity/.test(spec), false);
});

test('分支：支援看 btnAssistance、攻击看 btnAttack，迷你地图（btnNode 整块关）回 null', () => {
  const branch = slice('function kvkAllianceBuildBranch(', '\n}').replace(/\s+/g, ' ');
  assert.match(branch, /box\.active === false\) return null/);
  assert.match(branch, /btnAssistance\.active === true\) return 'reinforce'/);
  assert.match(branch, /btnAttack\.active === true\) return 'attack'/);
});

test('注册表：八国领地出兵界面 WorldSiteDetailPanel ViewType=5 归到 territory 分支', () => {
  assert.match(src, /const SITE_DETAIL_VIEW_TERRITORY = 5;/);
  const branch = slice('function siteDetailBranch(', '\n}').replace(/\s+/g, ' ');
  assert.match(branch, /vt === SITE_DETAIL_VIEW_TERRITORY\) return 'territory'/);
  const read = slice('function readKvkTerritoryTarget(', '\n}').replace(/\s+/g, ' ');
  // 目标逐字照抄 kvk_Assembly：extData.rpt（新地图系统）优先，否则 pt
  assert.match(read, /ext\.rpt \|\| ext\.pt/);
  const spec = slice("key: 'siteDetail'", "key: 'tower'").replace(/\s+/g, ' ');
  assert.match(spec, /marchTypes: \{ relic: 17, fort: 30, territory: 40 \}/);
  assert.match(spec, /territory: 'toKvkAllianceBuild'/);
  // 在途闸口径按分支给：领地只认同地块同类 40，堡垒维持全图 any
  assert.match(spec, /branch === 'territory' \? \['toKvkAllianceBuild'\] : \['alMonsterDefense'\]/);
  assert.match(spec, /branch === 'territory' \? 'tile' : 'any'/);
  // 支援/驻军 = 驻留型
  assert.match(spec, /return branch === 'fort' \|\| branch === 'territory'/);
});

test('枚举：TO_KVK_ALLIANCE_BUILD(40) 与固定建筑 TO_KVK_WORLD_BUILD(41) 是两个成员名', () => {
  assert.match(engine, /toKvkAllianceBuild: 'TO_KVK_ALLIANCE_BUILD'/);
  assert.match(engine, /toKvkWorldBuild: 'TO_KVK_WORLD_BUILD'/);
});

test('闸门：无 detail 拦、攻本盟拦、支援别盟拦、键未点亮拦', () => {
  const gate = slice('function kvkAllianceBuildGate(', '\n}').replace(/\s+/g, ' ');
  assert.match(gate, /if \(!d\) return 'no-detail-data'/);
  // 支援分支必须是本盟领地（读不到 Aid 按非本盟处理）
  assert.match(gate, /if \(!own\) return 'not-own-alliance'/);
  assert.match(gate, /return 'assist-hidden'/);
  // 攻击分支：本盟拦 + 攻击键未点亮拦（迷你地图/本盟面板都不发）
  assert.match(gate, /if \(own\) return 'own-alliance'/);
  assert.match(gate, /return 'attack-hidden'/);
  // 归属判据与面板 updateView 同源：_detailData.aid 对 UserData.Alliance.Aid
  const own = slice('function kvkOwnAllianceBuild(', '\n}').replace(/\s+/g, ' ');
  assert.match(own, /dataCenter && dataCenter\.UserData/);
  assert.match(own, /ud && ud\.Alliance/);
  assert.match(own, /d\.aid/);
});
