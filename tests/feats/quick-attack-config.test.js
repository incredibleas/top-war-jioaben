import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const sourcePath = fileURLToPath(
  new URL('../../extension/src/feats/battle/quick-attack/index.js', import.meta.url),
);
const source = readFileSync(sourcePath, 'utf8');

function blockBetween(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.notEqual(from, -1, `缺少起始标记：${start}`);
  assert.notEqual(to, -1, `缺少结束标记：${end}`);
  return source.slice(from, to);
}

test('迁城攻击：严格大于阈值、道具专用、确认落地才放行', async () => {
  const target = { x: 10, y: 10, serverId: 1 };
  const spot = { x: 11, y: 11 };
  let pos = { x: 4, y: 10 };
  let amount = 1;
  let candidate = spot;
  let reply = { ok: true };
  let refresh = true;
  let clock = 0;
  let searches = 0;
  const requests = [];
  const notices = [];
  const gate = runInNewContext(
    'var relocationPending = false;\n' +
      blockBetween('async function prepareCastleRelocation(', 'function actionEnergy()') +
      '\nprepareCastleRelocation',
    {
      gameData: { myWorldPos: () => pos, itemAmount: () => amount },
      worldMap: { selfServerId: () => 1, viewServerId: () => 1 },
      CITY_BTN_ENEMY: 0,
      currentAccount: () => 'me',
      castlePid: () => 'enemy',
      readCityTarget: () => target,
      flowAlive: () => true,
      ui: { toast: (message) => notices.push(message) },
      cfg: { relocateDistance: 6, relocateBeforeAttack: true },
      march: { canMarch: () => true },
      defense: { ITEM_MOVE_CITY: 42, findRelocatableSpot: async () => (++searches, candidate) },
      CMD_MOVE_CITY_POSITION: 911,
      net: {
        isSending: () => false,
        sendGuarded: async (cmd, body) => (requests.push([cmd, { ...body }]), reply),
      },
      Date: { now: () => clock },
      sleep: async (ms) => {
        clock += ms;
        if (refresh) pos = spot;
      },
    },
  );
  assert.equal(await gate(target, { _btnType: 0 }, 1), true);
  assert.equal(searches, 0, '距离恰等于阈值不迁城');
  pos = { x: 3, y: 10 };
  amount = 0;
  assert.equal(await gate(target, { _btnType: 0 }, 1), false);
  amount = 1;
  candidate = null;
  assert.equal(await gate(target, { _btnType: 0 }, 1), false);
  assert.deepEqual(requests, []);
  candidate = spot;
  reply = { ok: false };
  assert.equal(await gate(target, { _btnType: 0 }, 1), false);
  reply = { ok: true };
  refresh = false;
  assert.equal(await gate(target, { _btnType: 0 }, 1), false, '成功回执不能代替坐标更新');
  assert.match(notices.at(-1), /未确认迁城落地/);
  requests.length = 0;
  refresh = true;
  assert.equal(await gate(target, { _btnType: 0 }, 1), true);
  assert.deepEqual(requests, [[911, { itemId: 42, amount: 1, isPurchase: 0, ...spot }]]);
  const flow = blockBetween('async function attackFlow(', 'function configure(');
  assert.equal(flow.match(/prepareCastleRelocation\(/g).length, 1);
  assert.ok(flow.indexOf('prepareCastleRelocation(') < flow.indexOf('runNativeAutoStep('));
});

test('手动跟踪：只响应匹配 PID 的坐标和战区变化，换号清空', () => {
  let account = 'me';
  const jumps = [];
  const state = runInNewContext(
    "var trackedCastle = { account: 'me', pid: '42', x: 1, y: 2, z: 3 };\n" +
      blockBetween('function onTrackedTiles(', 'var castleTrackingControls =') +
      '\n({ update: (tile) => onTrackedTiles({ data: { pointInfos: [tile] } }), active: () => trackedCastle })',
    {
      aliveFn: () => true,
      parseData: (data) => data,
      currentAccount: () => account,
      setCityTrackingControls() {},
      castleTrackingControls: {},
      nav: { flyTo: (point) => jumps.push({ ...point }) },
    },
  );
  state.update({ p: { pid: 42 }, x: 1, y: 2, k: 3 });
  state.update({ p: { pid: 43 }, x: 9, y: 9, k: 3 });
  state.update({ p: { pid: 42 }, x: 1, y: 2, k: 4 });
  state.update({ p: { pid: 42 }, x: 1, y: 2, k: 4 });
  state.update({ p: { pid: 42 }, x: 2, y: 3, k: 4 });
  assert.deepEqual(jumps, [
    { x: 1, y: 2, z: 4, click: false },
    { x: 2, y: 3, z: 4, click: false },
  ]);
  account = 'other';
  state.update({ p: { pid: 42 }, x: 3, y: 3, k: 4 });
  assert.equal(state.active(), null);
  assert.equal(jumps.length, 2);
});

test('不满换兵：字段默认 80%，热更进入下一波 autoFill；雷神勾选=强制允许，未勾选=回落预设推导', () => {
  const fields = blockBetween('const REFILL_FIELDS = [', 'reactor.register({');
  assert.match(
    fields,
    /key: 'refillMinPercent'[\s\S]*?section: '不满换兵'[\s\S]*?min: 1,\s*max: 100,\s*step: 1/,
  );
  assert.match(source, /const DEFAULT_REFILL_MIN_PERCENT = 80/);
  assert.match(source, /refillMinPercent: DEFAULT_REFILL_MIN_PERCENT/);
  assert.match(source, /refillMinPercent: normalizeRefillMinPercent\(c.refillMinPercent\)/);
  assert.match(
    source,
    /cfg.refillMinPercent = normalizeRefillMinPercent\(partial.refillMinPercent\)/,
  );
  // 雷神三态：skipLeiShen 强制排除；勾选 refillThor 强制允许；未勾选不传 allowThor（由 core/battle.js 按预设推导）
  assert.match(source, /var fillOpts = \{ minPercent: cfg\.refillMinPercent \};/);
  assert.match(source, /if \(cfg\.battleStrategy\.skipLeiShen\) fillOpts\.allowThor = false;/);
  assert.match(source, /else if \(cfg\.refillThor\) fillOpts\.allowThor = true;/);
  assert.match(source, /plan\.autoFill\(fillOpts\);/);
  assert.doesNotMatch(source, /allowThor: cfg\.refillThor/);
});

test('城堡快攻三档：默认值、字段和十项方案完整且无重复', () => {
  const optionsBlock = blockBetween(
    'const CASTLE_QUICK_ATTACK_PLAN_OPTIONS = [',
    'const CASTLE_QUICK_ATTACK_FIELDS = [',
  );
  const pairs = Array.from(
    optionsBlock.matchAll(/\{ value: '([^']+)', label: '([^']+)' \}/g),
    (match) => ({ value: match[1], label: match[2] }),
  );

  assert.equal(pairs.length, 10);
  assert.deepEqual(
    pairs.map((item) => item.value),
    [
      'preset:1',
      'preset:2',
      'preset:3',
      'preset:4',
      'preset:5',
      'preset:6',
      'preset:7',
      'preset:8',
      'minimal',
      'auto',
    ],
  );
  assert.deepEqual(
    pairs.map((item) => item.label),
    ['编队1', '编队2', '编队3', '编队4', '编队5', '编队6', '编队7', '编队8', '单兵', '一键上阵'],
  );
  assert.equal(new Set(pairs.map((item) => item.value)).size, 10);
  assert.equal(new Set(pairs.map((item) => item.label)).size, 10);

  for (const slot of [1, 2, 3]) {
    assert.match(
      source,
      new RegExp(
        `key: 'castleQuickAttack${slot}Plan'[\\s\\S]*?options: CASTLE_QUICK_ATTACK_PLAN_OPTIONS`,
      ),
    );
    assert.match(source, new RegExp(`castleQuickAttack${slot}Plan: 'preset:${slot}'`));
  }
});

test('城堡快攻配置进入运行时且 auto 不降级为 minimal', () => {
  const buildModuleCfg = blockBetween(
    'function buildModuleCfg(',
    '/** @type {ReturnType<createLog>}',
  );
  assert.match(buildModuleCfg, /castleQuickAttackPlans/);
  assert.match(buildModuleCfg, /castleQuickAttack1Plan/);
  assert.match(buildModuleCfg, /castleQuickAttack2Plan/);
  assert.match(buildModuleCfg, /castleQuickAttack3Plan/);

  const descriptor = source.slice(source.indexOf('reactor.register({'));
  assert.match(
    descriptor,
    /fields: CASTLE_QUICK_ATTACK_FIELDS\.concat\(PVP_ARMY_FIELDS, SKIN_SWAP_FIELDS\)/,
  );
  assert.doesNotMatch(source, /['"]auto['"]\s*:\s*['"]minimal['"]/);
  assert.match(source, /runNativeAutoStep\(spec, comp, session, i \+ 1\)/);
});

test('快攻自动补药默认关闭，并在首波前按整批总消耗逐枚补足', () => {
  const descriptor = source.slice(source.indexOf('reactor.register({'));
  const refill = blockBetween('async function ensureActionEnergy(', 'function findNamedNode(');
  const flow = blockBetween('async function attackFlow(', 'function configure(');

  assert.match(descriptor, /quickAttackAutoRefillStamina: false/);
  assert.match(source, /key: 'quickAttackAutoRefillStamina'[\s\S]*?type: 'checkbox'/);
  assert.match(source, /autoRefillStamina: !!c\.quickAttackAutoRefillStamina/);
  assert.match(refill, /item\.pickMostHeld\(STAMINA_POTS\)/);
  assert.match(refill, /CMD_ITEM_USE, \{ itemid: pot\.itemId, amount: 1 \}/);
  assert.match(refill, /if \(!ret \|\| !ret\.ok\)/);
  assert.match(refill, /var cost = perWave \* Math\.max\(1, Number\(waves\) \|\| 1\)/);
  assert.match(refill, /waitEnergyIncrease\(current, session\)/);
  assert.match(flow, /energyWaveCount\+\+/);
  assert.match(flow, /if \(planList\[p\]\.kind === 'auto'\) break/);
  assert.match(flow, /ensureActionEnergy\(spec, key, session, energyWaveCount\)/);
  assert.equal(
    (flow.match(/ensureActionEnergy\(spec, key, session, energyWaveCount\)/g) || []).length,
    1,
    '包含 auto 的整批也只应在首波前按总波数补一次体力',
  );
});

test('PVP 机甲、军阵与不上雷神配置进入构造策略并归一', () => {
  const descriptor = source.slice(source.indexOf('reactor.register({'));
  for (const key of [
    'PvpMecha1',
    'PvpMecha2',
    'PvpMecha3',
    'PvpAdvFormation1',
    'PvpAdvFormation2',
    'PvpAdvFormation3',
  ]) {
    assert.match(descriptor, new RegExp(`${key}: 0`));
    assert.match(source, new RegExp(`key: '${key}'[\\s\\S]*?options: PVP_`));
  }

  const mechaOptions = blockBetween(
    'const PVP_MECHA_OPTIONS = [',
    'const PVP_FORMATION_OPTIONS = [',
  );
  assert.deepEqual(
    Array.from(mechaOptions.matchAll(/\{ value: (\d+), label: '([^']+)' \}/g), (match) => [
      Number(match[1]),
      match[2],
    ]),
    [
      [0, '不指定'],
      [1008, '重装航母'],
      [1007, '刃天使'],
      [1006, '流光骑士'],
      [1005, '噩运锯刃'],
      [1004, '破浪突袭者'],
      [1003, '赤色疾风'],
      [1002, '震地者'],
    ],
  );
  const formationOptions = blockBetween(
    'const PVP_FORMATION_OPTIONS = [',
    'const PVP_ARMY_FIELDS = [',
  );
  assert.deepEqual(
    Array.from(formationOptions.matchAll(/\{ value: (\d+), label: '([^']+)' \}/g), (match) => [
      Number(match[1]),
      match[2],
    ]),
    [
      [0, '不指定'],
      [1001, '狂鲨'],
      [1002, '毒蝎'],
      [1003, '战鹰'],
    ],
  );

  assert.match(descriptor, /PvpSkipLeiShenArmy: false/);
  const fields = blockBetween('const CASTLE_QUICK_ATTACK_FIELDS = [', 'function skinOptions()');
  assert.ok(
    fields.indexOf("key: 'PvpSkipLeiShenArmy'") < fields.indexOf("key: '_castleQuickAttackNote'"),
  );
  assert.match(fields, /key: 'PvpSkipLeiShenArmy'[\s\S]*?label: '不上雷神'/);
  const pvpFields = blockBetween('const PVP_ARMY_FIELDS = [', 'const SKIN_SWAP_FIELDS = [');
  assert.equal((pvpFields.match(/type: 'ctrlrow'/g) || []).length, 2);
  assert.equal((pvpFields.match(/stackNarrow: true/g) || []).length, 2);
  assert.match(
    source,
    /mechas: \[c\.PvpMecha1, c\.PvpMecha2, c\.PvpMecha3\]\.map\(normalizePvpId\)/,
  );
  assert.match(source, /preset\(step\.index, 0, cfg\.battleStrategy\)\.adjust\(\)/);
  assert.match(source, /minimal\(cfg\.battleStrategy\)/);
});

test('auto 构造 PVP BattleData 并等待原生 BattleEmPanel，结构漂移 fail-closed', () => {
  const dispatch = blockBetween('function dispatchPlans(', 'function onPanelButton(');
  const nativeAuto = blockBetween('async function runNativeAutoStep(', 'function mountButtons(');
  assert.doesNotMatch(dispatch, /planList\.some/);
  for (const moduleName of [
    'BattleEmPanel',
    'NWorldMapModel',
    'NWorldMapMarchCommon',
    'WorldUtils',
    'BattleData',
  ]) {
    assert.match(nativeAuto, new RegExp(`game\\.get\\('${moduleName}'\\)`));
  }
  assert.match(nativeAuto, /getCityInfoByTileId\(tile\.id\)/);
  assert.match(nativeAuto, /nativeAutoArmies\(WorldUtils, cfg\.battleStrategy\.skipLeiShen\)/);
  assert.match(nativeAuto, /if \(!attackerArmies\.length\)/);
  const nativeAutoArmies = blockBetween('function nativeAutoArmies(', '/**\n * 一键上阵只走');
  assert.match(nativeAutoArmies, /WorldUtils\.getAttackerMyArmys\(\)/);
  assert.match(nativeAutoArmies, /item && item\.ArmyData/);
  assert.match(nativeAutoArmies, /army\.quality != null \? army\.quality : army\.Quality/);
  assert.match(nativeAutoArmies, /!== 5/);
  assert.equal((nativeAuto.match(/new BattleItemData\(/g) || []).length, 2);
  assert.match(nativeAuto, /targetPos: cc\.v2\(tile\.tileX, tile\.tileY\)/);
  assert.match(nativeAuto, /marchType: marchType\.ATTACK_PLAYER/);
  assert.match(nativeAuto, /new BattleData\(BattleType\.PVP, attacker, defender, otherData\)/);
  assert.match(nativeAuto, /WorldUtils\.startBattleWithCampMarchCheck\(battleData\)/);
  assert.match(nativeAuto, /wrapProto\(BattleEmPanel\.prototype, 'onShow'/);
  assert.match(nativeAuto, /Promise\.race/);
  assert.match(nativeAuto, /NATIVE_AUTO_PANEL_TIMEOUT_MS/);
  assert.match(nativeAuto, /panel\.QuickArmyEnterBtnNode/);
  assert.match(nativeAuto, /quickNode\._components\[0\]/);
  assert.match(nativeAuto, /typeof quick\.onClick !== 'function'/);
  assert.match(nativeAuto, /typeof panel\.StartFight !== 'function'/);
  assert.equal((nativeAuto.match(/quick\.onClick\.call\(quick\)/g) || []).length, 1);
  assert.equal((nativeAuto.match(/panel\.StartFight\.call\(panel\)/g) || []).length, 1);
  assert.match(nativeAuto, /sleep\(NATIVE_AUTO_CONFIRM_DELAY_MS\)/);
  assert.match(nativeAuto, /confirm\.MarkToggle\.isChecked = true/);
  assert.equal((nativeAuto.match(/confirm\.OnSureClick\(\)/g) || []).length, 1);
  assert.doesNotMatch(nativeAuto, /march\.(attack|defend)|\.minimal\(/);
});

test('auto 无论成功失败均结束整串，首步绕过 PocketCC march 前置链', () => {
  const attackFlow = blockBetween('async function attackFlow(', '/**\n * 同面板多实体分流');
  assert.match(
    attackFlow,
    /if \(planList\.length && planList\[0\]\.kind === 'auto'\) \{[\s\S]*?await runNativeAutoStep\(spec, comp, session, 1\);[\s\S]*?return;/,
  );
  assert.ok(attackFlow.indexOf("planList[0].kind === 'auto'") < attackFlow.indexOf('marchTypes'));
  assert.match(
    attackFlow,
    /if \(step\.kind === 'auto'\) \{[\s\S]*?await runNativeAutoStep\(spec, comp, session, i \+ 1\);[\s\S]*?return;/,
  );
  assert.doesNotMatch(source, /一键上阵暂不可用|step\.kind === 'auto'[\s\S]{0,200}minimal/);
});

test('方案归一只接受八个编队、单兵和 auto，非法值按槽位回默认', async () => {
  const mod = await import('../../extension/src/feats/battle/quick-attack/plans.js');
  assert.equal(mod.normalizeCastleQuickAttackPlan('preset:8', 1), 'preset:8');
  assert.equal(mod.normalizeCastleQuickAttackPlan('minimal', 2), 'minimal');
  assert.equal(mod.normalizeCastleQuickAttackPlan('auto', 3), 'auto');
  assert.equal(mod.normalizeCastleQuickAttackPlan('preset:9', 2), 'preset:2');
  assert.deepEqual(mod.buildButtonPlanList(['preset:3', 'minimal', 'preset:1']), [
    { kind: 'preset', index: 3 },
    { kind: 'minimal' },
    { kind: 'preset', index: 1 },
  ]);
});

test('原生 auto 过渡隐藏不自取消，但目标切换与 pause 仍取消会话', () => {
  const cancelBlock = blockBetween('function cancelDispatch()', 'function findNamedNode(');
  const disableBlock = blockBetween('function onPanelDisable(', '/**\n * 用一个原型方法包装');
  const pauseBlock = blockBetween('function pause()', '// ── 面板 descriptor');
  assert.match(cancelBlock, /dispatchSession\+\+/);
  assert.match(cancelBlock, /dispatchBusy = false/);
  assert.match(cancelBlock, /session === dispatchSession/);
  assert.match(disableBlock, /nativeAutoTransition\.comp === comp/);
  assert.match(disableBlock, /nativeAutoTransition\.session === dispatchSession/);
  assert.match(disableBlock, /if \(!nativeTransition\) cancelDispatch\(\)/);
  assert.match(source, /if \(!activePanel \|\| activePanel\.comp !== comp\) cancelDispatch\(\)/);
  assert.match(pauseBlock, /cancelDispatch\(\)/);
  assert.ok((source.match(/flowAlive\(session\)/g) || []).length >= 8);
});

test('四按钮控制器：挂载、忙态、目标切换和共存节点生命周期', async () => {
  const { createPanelButtonsController } =
    await import('../../extension/src/feats/battle/quick-attack/panel-buttons.js');
  class Node {
    constructor(name) {
      this.name = name;
      this.children = [];
      this.handlers = {};
      this.active = true;
    }
    addChild(node) {
      node.parent = this;
      this.children.push(node);
    }
    removeChild(node) {
      this.children = this.children.filter((item) => item !== node);
      node.parent = null;
    }
    removeFromParent() {
      this.parent.removeChild(this);
    }
    getChildByName(name) {
      return this.children.find((node) => node.name === name) || null;
    }
    getComponent(type) {
      return type === Button ? this.button || null : type === Label ? this.label || null : null;
    }
    on(type, fn) {
      this.handlers[type] = fn;
    }
    off() {
      this.handlers = {};
    }
    destroy() {
      this.destroyed = true;
    }
  }
  class Button {}
  class Label {}
  function makeButton(text = '') {
    const root = new Node('BtnAttack');
    root.button = { clickEvents: [{}], interactable: true };
    const content = new Node('New Layout');
    const labelNode = new Node('New Label');
    labelNode.label = { string: text, node: labelNode };
    labelNode.removeComponent = function (name) {
      this.removed = name;
    };
    const cost = new Node('New Layout');
    content.addChild(labelNode);
    content.addChild(cost);
    root.addChild(content);
    return root;
  }
  const layout = new Node('BtnLayout');
  const coexist = new Node('pocketcc_city_tracking');
  layout.addChild(coexist);
  const actions = [];
  const controller = createPanelButtonsController({
    cc: {
      instantiate: () => makeButton(),
      Button,
      Label,
      Node: { EventType: { TOUCH_END: 'touchend' } },
    },
    onAction: (index) => actions.push(index),
  });
  const first = {};
  assert.equal(controller.show(first, layout, makeButton()), true);
  assert.equal(layout.children.length, 5);
  assert.deepEqual(
    layout.children.slice(1).map((node) => node.children[0].children[0].label.string),
    ['快攻1', '快攻2', '快攻3', '一键三连'],
  );
  assert.ok(
    layout.children.slice(1, 4).every((node) => node.children[0].children[1].name === 'New Layout'),
  );
  assert.equal(layout.children[4].children[0].children.length, 1);
  controller.setBusy(true);
  assert.ok(layout.children.slice(1).every((node) => node.button.interactable === false));
  layout.children[1].handlers.touchend();
  assert.deepEqual(actions, []);
  controller.setBusy(false);
  layout.children[1].handlers.touchend();
  assert.deepEqual(actions, [0]);
  controller.show({}, layout, makeButton());
  assert.equal(layout.children.length, 5);
  assert.equal(layout.children[0], coexist);
  controller.hide();
  assert.deepEqual(layout.children, [coexist]);
});

test('城堡跟踪：只导航至手动选择的单个目标，支持取消、换号和停用', () => {
  const flights = [];
  let account = 'me';
  let controls = null;
  let onPush;
  const { start, stop } = runInNewContext(
    blockBetween('var trackedCastle =', 'async function prepareCastleRelocation(') +
      blockBetween('function pause() {', '  disarmSkinSwap();') +
      `}
      ({ start: function (ctx) {
        ${blockBetween('  ctx.on.push(PUSH_TILEINFO,', '  // 新版遗迹')}
      }, stop: pause })`,
    {
      game: { get: () => ({ DATA: { UserData: { UID: account } } }) },
      aliveFn: () => true,
      CITY_BTN_ENEMY: 0,
      readCityTarget: (comp) => comp.tileInfo,
      worldMap: { viewServerId: () => 1 },
      nav: { flyTo: (pos) => flights.push({ ...pos }) },
      parseData: (data) => (typeof data === 'string' ? JSON.parse(data) : data),
      setCityTrackingControls: (value) => (controls = value),
    },
  );
  const ctx = {
    on: {
      push(cmd, callback) {
        assert.equal(cmd, 10018);
        onPush = callback;
      },
    },
  };
  const update = (...pointInfos) => onPush({ data: { pointInfos } });
  const castle = (pid, type = 0) => ({
    _btnType: type,
    cityInfo: { pid },
    node: { activeInHierarchy: true },
    tileInfo: { x: 0, y: 2, serverId: 1 },
  });
  const tile = (pid, x = 1, k = 1) => ({ x, y: 2, k, p: { pid } });
  const a = castle('A');
  const b = castle('B');
  assert.equal(controls, null);
  start(ctx);
  assert.equal(controls.status(castle('ally', 2)), null);
  assert.equal(controls.status(a), false);
  update(tile('A'));
  controls.toggle(a);
  assert.equal(controls.status(a), true);
  onPush({ data: {} });
  update(tile('B'), tile('A', 0), { ...tile('A'), k: null });
  assert.deepEqual(flights, [], '不跟随其他城堡、未改变的位置或缺字段的更新');
  onPush({ data: JSON.stringify({ pointInfos: [tile('B'), tile('A', 0, 2)] }) });
  assert.deepEqual(flights, [{ x: 0, y: 2, z: 2, click: false }]);
  update(tile('A', 0, 2));
  assert.equal(flights.length, 1, '重复更新不导航');
  controls.toggle(b);
  assert.equal(controls.status(a), false);
  assert.equal(controls.status(b), true);
  update(tile('A'));
  update(tile('B'));
  assert.equal(flights.length, 2);
  assert.deepEqual(flights[1], { x: 1, y: 2, z: 1, click: false });
  controls.toggle(b);
  update(tile('B', 2));
  controls.toggle(a);
  account = 'other';
  update(tile('A'));
  account = 'me';
  assert.equal(controls.status(a), false);
  controls.toggle(a);
  stop();
  update(tile('A'));
  assert.equal(controls, null);
  onPush = null;
  start(ctx);
  const reopened = castle('A');
  assert.equal(controls.status(reopened), false);
  assert.equal(flights.length, 2);
  controls.toggle(reopened);
  update(tile('A'));
  assert.equal(flights.length, 3);
});
