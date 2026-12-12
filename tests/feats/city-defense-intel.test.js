/**
 * 城堡防守队列情报的无浏览器定向测试。
 *
 * FakeNode 只实现本功能实际使用的 Cocos 节点、组件与事件接口，并故意让无类型
 * getComponents() 抛错，以锁定游戏运行时的 Error 3804 约束。测试重点覆盖协议拆包、
 * 九格统计、原生文本与 BtnLayout 挂载、攻击事件/体力布局清理、节点销毁、请求去重防串，
 * 以及旧 popup 节点失效后再次收到 OpenUIEvent 时仍能重新注入按钮和情报文本。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

// 最小 Cocos 组件替身：保留节点归属、按钮序列化事件和按压态等被测字段。
class Label {
  constructor() {
    this._string = '';
  }

  get string() {
    return this._string;
  }

  set string(value) {
    if (this.node === null)
      throw new TypeError("Cannot read properties of null (reading 'getComponent')");
    this._string = value;
  }
}

class Button {
  constructor() {
    this.clickEvents = [{ handler: 'old' }];
    this.interactable = true;
    this.enabled = true;
    this._pressed = true;
  }
}

class FakeNode {
  static EventType = { TOUCH_END: 'touchend' };

  constructor(name = '') {
    this.name = name;
    this.children = [];
    this.parent = null;
    this.active = true;
    this._components = [];
    this._events = new Map();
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
    if (this.parent) this.parent.removeChild(this);
  }

  destroy() {
    this.destroyed = true;
  }

  getChildByName(name) {
    return this.children.find((node) => node.name === name) || null;
  }

  addComponent(Type) {
    const component = new Type();
    component.node = this;
    this._components.push(component);
    return component;
  }

  getComponent(Type) {
    return this._components.find((component) => component instanceof Type) || null;
  }

  getComponents() {
    throw new Error('Cocos getComponents requires a component type');
  }

  removeComponent(type) {
    this.removedComponent = type;
  }

  on(type, fn) {
    if (!this._events.has(type)) this._events.set(type, []);
    this._events.get(type).push(fn);
  }

  off() {
    this._events.clear();
  }

  emit(type) {
    for (const fn of this._events.get(type) || []) fn();
  }

  setPosition(x, y) {
    this.x = x;
    this.y = y;
  }
}

function cloneNode(source) {
  const copy = new FakeNode(source.name);
  copy.active = source.active;
  copy._components = source._components.map((component) => {
    const cloned = Object.assign(
      Object.create(Object.getPrototypeOf(component)),
      component,
      component.clickEvents ? { clickEvents: [...component.clickEvents] } : {},
    );
    cloned.node = copy;
    return cloned;
  });
  for (const child of source.children) copy.addChild(cloneNode(child));
  copy._events = new Map([...source._events].map(([key, value]) => [key, [...value]]));
  return copy;
}

const cc = { Node: FakeNode, Label, Button, instantiate: cloneNode };
globalThis.cc = cc;
globalThis.window = { cc, location: { href: '' }, addEventListener() {} };
globalThis.document = {};
globalThis.chrome = {
  runtime: {
    id: 'test',
    sendMessage() {},
    getURL: (value) => value,
    onMessage: { addListener() {} },
  },
};

const {
  resolveRequestId,
  parseDefenseResponse,
  formatCompactNumber,
  formatFullNumber,
  armyTotalOf,
  mainArmyOf,
  describeDefense,
  detailRowsOf,
  uidOf,
  createIntelController,
  installCityDefenseIntel,
} = await import('../../extension/src/feats/battle/city-defense-intel/index.js');

const rows = {
  ARMY: {
    11: { type: 101, army_type: 301 },
    12: { type: 101 },
    21: { type: 201 },
    31: { type: 301 },
    99: { army_type: 101 },
  },
  HERO: {
    1001: { name: '萨拉' },
    1002: { name: '罗尔' },
    1003: { name: '艾拉' },
  },
};
const tableCalls = [];
const tableRow = (table, id) => {
  tableCalls.push([table, String(id)]);
  return rows[table]?.[String(id)] || null;
};

function sample(power = '40200000') {
  return [
    {
      power,
      heroList: [{ heroId: 1001 }, 1002, { id: 1003 }],
      armyListNew: [
        { armyId: 11, armyNum: '100', pos: 1 },
        { armyId: 12, armyNum: '80', pos: 23 },
        { armyId: 21, armyNum: '30', pos: 2 },
      ],
      extraArmy: { armyId: 11, armyNum: '999999999' },
    },
    {
      power: '1234',
      heroList: [],
      armyListNew: [{ armyId: 31, armyNum: '88', pos: 11 }],
    },
  ];
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((ok, bad) => {
    resolve = ok;
    reject = bad;
  });
  return { promise, resolve, reject };
}

function template(name, Component = Label) {
  const node = new FakeNode(name);
  node.addComponent(Component);
  node.on('touchend', () => {});
  return node;
}

// 构造与 NWorldCityPopup 关键层级同名的节点树，验证插件只能挂入原生 BtnLayout。
function popupNode() {
  const root = new FakeNode('NWorldCityPopup');
  const layout = new FakeNode('BtnLayout');
  const attack = template('BtnAttack', Button);
  const content = new FakeNode('New Layout');
  content.addChild(template('New Label'));
  content.addChild(template('New Layout'));
  attack.addChild(content);
  layout.addChild(attack);
  const status = template('LabCityStatus');
  status.getComponent(Label).string = '城市状态：驻守';
  root.addChild(status);
  root.addChild(layout);
  return root;
}

function comp(uid, { layoutAsComponent = false } = {}) {
  const node = popupNode();
  const layout = node.getChildByName('BtnLayout');
  return {
    node,
    BtnLayout: layoutAsComponent ? { node: layout } : layout,
    cityInfo: {
      pid: uid,
      aid: '400918021',
      playerInfo: JSON.stringify({ username: 'CN❤番茄喵' }),
    },
    _btnType: 0,
  };
}

function text(node) {
  const own = node.getComponent(Label);
  if (own) return own.string;
  for (const child of node.children) {
    const found = text(child);
    if (found !== undefined) return found;
  }
  return undefined;
}

function controllerWith(sendGuarded, requestId = 77, extra = {}) {
  return createIntelController({
    game: {
      get: () =>
        requestId == null ? {} : { RequestId: { CROSS_ARENA_GET_OTHER_DEFEND: requestId } },
    },
    netApi: { sendGuarded },
    myUid: () => 'self',
    tableRow,
    cc,
    ...extra,
  });
}

test('解析动态 RequestId 和原生响应协议', () => {
  assert.equal(resolveRequestId({ CROSS_ARENA_GET_OTHER_DEFEND: 11 }), 11);
  assert.equal(resolveRequestId({ default: { CROSS_ARENA_GET_OTHER_DEFEND: 12 } }), 12);
  assert.equal(resolveRequestId({ RequestId: { CROSS_ARENA_GET_OTHER_DEFEND: 13 } }), 13);
  assert.equal(
    resolveRequestId({ default: { RequestId: { CROSS_ARENA_GET_OTHER_DEFEND: 14 } } }),
    14,
  );
  assert.equal(resolveRequestId({}), null);
  const list = sample();
  assert.deepEqual(
    parseDefenseResponse({ ok: true, data: JSON.stringify({ df: { list } }) }),
    list,
  );
  assert.deepEqual(
    parseDefenseResponse({ ok: true, data: { d: JSON.stringify({ df: { list } }) } }),
    list,
  );
  assert.equal(parseDefenseResponse({ ok: true, data: { list } }), null);
  assert.deepEqual(parseDefenseResponse({ ok: true, data: null }), []);
  assert.deepEqual(parseDefenseResponse({ ok: true, data: {} }), []);
  assert.deepEqual(parseDefenseResponse({ ok: true, data: { df: {} } }), []);
  assert.equal(parseDefenseResponse({ ok: false, data: { df: { list } } }), null);
});

test('严格使用 ARMY.type 聚合九格，排除 extraArmy，并锁定紧凑数字', () => {
  assert.equal(formatCompactNumber(53123967), '53M');
  assert.equal(formatCompactNumber(40200000), '40.2M');
  assert.equal(formatFullNumber('900719925474099312345'), '900,719,925,474,099,312,345');
  const aggregated = {
    armyListNew: [
      { armyId: 11, armyNum: '53123960' },
      { armyId: 12, armyNum: '7' },
      { armyId: 21, armyNum: '9' },
    ],
    extraArmy: { armyId: 11, armyNum: '999999999' },
  };
  assert.equal(armyTotalOf(aggregated), '53123976');
  assert.deepEqual(mainArmyOf(aggregated, tableRow), { type: '101', count: '53123967' });
  assert.deepEqual(mainArmyOf({ armyListNew: [{ armyId: 99, armyNum: 4 }] }, tableRow), {
    type: '未知',
    count: '4',
  });
  assert.equal(uidOf({ cityInfo: { pid: '9007199254740993', uid: 'wrong' } }), '9007199254740993');
});

test('摘要和详情只使用第一队，详情行包含玩家、联盟、出征与英雄', () => {
  tableCalls.length = 0;
  const result = describeDefense(sample(), tableRow);
  assert.equal(result.summary, '陆军，出征：210\n英雄：萨拉、罗尔、艾拉');
  assert.equal(result.detail, '陆军，出征：210，英雄：萨拉、罗尔、艾拉');
  assert.doesNotMatch(result.summary, /40\.2M|40200000/);
  assert.doesNotMatch(result.detail, /队列2|空军|位置|extraArmy|999,999,999/);
  assert.deepEqual(detailRowsOf(comp('9676468587692'), sample(), tableRow), [
    { label: '玩家', value: 'CN❤番茄喵（识别码：9676468587692）' },
    { label: '联盟ID', value: '400918021' },
    { label: '出征', value: '210（主力军种：陆军）' },
    { label: '英雄', value: '萨拉、罗尔、艾拉' },
  ]);
  const tileTarget = comp('690747582230');
  delete tileTarget.cityInfo.playerInfo;
  tileTarget.tileInfo = {
    extData: { playerInfo: JSON.stringify({ username: 'CN❤️骑🐷' }) },
  };
  assert.equal(
    detailRowsOf(tileTarget, sample(), tableRow)[0].value,
    'CN❤️骑🐷（识别码：690747582230）',
  );
  assert.ok(tableCalls.some(([table, id]) => table === 'HERO' && id === '1001'));
});

test('克隆原生 Label 显示摘要，并由查看按钮打开第一队详情弹窗', async () => {
  const target = comp('other', { layoutAsComponent: true });
  const opened = [];
  const closed = [];
  let tracked = false;
  let toggles = 0;
  let account = 'self';
  const controller = controllerWith(
    () => ({
      ok: true,
      data: JSON.stringify({ df: { list: sample() } }),
    }),
    77,
    {
      myUid: () => account,
      trackingControls: {
        status: () => tracked,
        toggle(comp) {
          assert.equal(comp, target);
          toggles++;
          tracked = !tracked;
        },
      },
      createDetailModal(rows, doc, onClose) {
        opened.push(rows);
        return {
          close: () => {
            closed.push(true);
            if (onClose) onClose();
          },
        };
      },
    },
  );
  await controller.show(target);
  const view = controller.view();
  assert.equal(view.root, target.node);
  assert.equal(view.button.parent, target.BtnLayout.node, '按钮必须由原生 Layout 排版');
  assert.equal(view.statusLabel.string, '城市状态：驻守', '原生城市状态不得被改写');
  assert.equal(view.intelNode.parent, target.node, '情报文本必须与原生城市状态同层');
  assert.equal(view.intelNode.name, 'pocketcc_city_defense_intel');
  assert.equal(view.intelNode.removedComponent, 'LocalComponent');
  assert.equal(view.intelNode.y, -28, '克隆文本与城市状态保留一行加 8px 间距');
  assert.equal(view.intelLabel.string, '陆军，出征：210\n英雄：萨拉、罗尔、艾拉');
  assert.doesNotMatch(view.intelLabel.string, /40\.2M|40200000/);
  assert.deepEqual(view.button.getComponent(Button).clickEvents, []);
  assert.equal(view.button._events.get('touchend').length, 1, '只保留新触摸处理');
  assert.equal(view.button.getChildByName('New Layout').getChildByName('New Layout'), null);
  assert.equal(
    view.button.getChildByName('New Layout').getChildByName('New Label').removedComponent,
    'LocalComponent',
  );
  assert.equal(text(view.button), '查看');
  assert.deepEqual(
    target.node.children.filter((node) => node.name.startsWith('pocketcc_')),
    [view.intelNode],
    '弹窗内容区只新增独立情报文本',
  );
  const trackingButton = view.trackingButton;
  assert.equal(trackingButton.parent, view.button.parent);
  assert.equal(trackingButton.active, true);
  assert.equal(text(trackingButton), '跟踪');
  assert.deepEqual(trackingButton.getComponent(Button).clickEvents, []);
  assert.equal(trackingButton._events.get('touchend').length, 1);
  trackingButton.emit('touchend');
  assert.equal(text(trackingButton), '停止跟踪');
  assert.equal(opened.length, 0);
  view.button.emit('touchend');
  assert.equal(text(view.button), '查看');
  assert.equal(view.button.getComponent(Button)._pressed, false);
  assert.equal(opened.length, 1);
  assert.deepEqual(opened[0], [
    { label: '玩家', value: 'CN❤番茄喵（识别码：other）' },
    { label: '联盟ID', value: '400918021' },
    { label: '出征', value: '210（主力军种：陆军）' },
    { label: '英雄', value: '萨拉、罗尔、艾拉' },
  ]);
  assert.doesNotMatch(view.intelLabel.string, /队列2/);
  controller.disable();
  assert.equal(closed.length, 1, '关闭功能时同步关闭详情弹窗');
  assert.equal(view.statusLabel.string, '城市状态：驻守', '关闭后原生文案保持不变');
  assert.equal(view.intelNode.destroyed, true, '关闭时销毁情报文本');
  assert.equal(target.node.children.includes(view.intelNode), false);
  assert.equal(target.BtnLayout.node.children.includes(view.button), false);
  assert.equal(trackingButton.destroyed, true);
  assert.equal(target.BtnLayout.node.children.includes(trackingButton), false);
  trackingButton.emit('touchend');
  assert.equal(toggles, 1, '已关闭面板的旧按钮不再切换跟踪');
  await controller.show(target);
  const reopened = controller.view().trackingButton;
  assert.equal(text(reopened), '停止跟踪');
  assert.equal(
    target.BtnLayout.node.children.filter((node) => node.name === trackingButton.name).length,
    1,
  );
  reopened.emit('touchend');
  assert.equal(text(reopened), '跟踪');
  account = 'another';
  reopened.emit('touchend');
  assert.equal(toggles, 2, '换号后旧面板不能发起跟踪');
  controller.refreshTracking();
  assert.equal(reopened.getComponent(Button).interactable, false);
  controller.disable();
});

test('缺少原生 BtnLayout 或 BtnAttack 时不创建地图浮层', async () => {
  const controller = controllerWith(() => ({ ok: true, data: { df: { list: [] } } }));
  const noLayout = { node: new FakeNode('bare'), cityInfo: { pid: 'bare' }, _btnType: 0 };
  await controller.show(noLayout);
  assert.equal(controller.view(), null);
  assert.equal(noLayout.node.children.length, 0);

  const noTemplate = comp('no-template');
  noTemplate.BtnLayout.removeChild(noTemplate.BtnLayout.getChildByName('BtnAttack'));
  await controller.show(noTemplate);
  assert.equal(controller.view(), null);
  assert.equal(
    noTemplate.node.children.some((node) => node.name.startsWith('pocketcc_')),
    false,
  );
  controller.disable();
});

test('payload 带 detail:1，保留缓存、在途去重、A/B 防串和本人过滤', async () => {
  let now = 1000;
  const waits = new Map();
  const calls = [];
  const controller = controllerWith(
    (cmd, payload, options) => {
      calls.push({ cmd, payload, options });
      if (!waits.has(payload.uid)) waits.set(payload.uid, deferred());
      return waits.get(payload.uid).promise;
    },
    88,
    { now: () => now },
  );
  await controller.show(comp('self'));
  assert.equal(calls.length, 0);
  const aComp = comp('A');
  const bComp = comp('B');
  const a = controller.show(aComp);
  const duplicate = controller.request('A', aComp);
  await Promise.resolve();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].payload, { uid: 'A', detail: 1 });
  const b = controller.show(bComp);
  await Promise.resolve();
  waits.get('B').resolve({ ok: true, data: { df: { list: sample('40200000') } } });
  await b;
  controller.disable(aComp);
  assert.equal(controller.state().uid, 'B', '旧 popup 的迟到 disable 不得清理新 popup');
  waits.get('A').resolve({ ok: true, data: { df: { list: sample('123') } } });
  await Promise.all([a, duplicate]);
  assert.equal(controller.state().uid, 'B');
  assert.equal(controller.view().intelLabel.string, '陆军，出征：210\n英雄：萨拉、罗尔、艾拉');
  assert.doesNotMatch(controller.view().intelLabel.string, /40\.2M|40200000/);
  await controller.request('A', aComp);
  assert.equal(calls.length, 2, '缓存命中不发包');
  now += 30001;
  waits.delete('A');
  const expired = controller.request('A', aComp);
  await Promise.resolve();
  assert.equal(calls.length, 3);
  waits.get('A').resolve({ ok: true, data: { df: { list: [] } } });
  await expired;
  controller.disable();
});

test('空列表、命令缺失和失败状态明确，缺失命令不发包', async () => {
  let calls = 0;
  const empty = controllerWith(() => ({ ok: true, data: { df: { list: [] } } }));
  await empty.show(comp('empty'));
  assert.equal(empty.view().intelLabel.string, '暂无队列信息');
  empty.disable();

  const absent = controllerWith(() => ({ ok: true, data: null }));
  await absent.show(comp('not-ranked'));
  assert.equal(absent.view().intelLabel.string, '暂无队列信息');
  absent.disable();

  const missing = controllerWith(() => calls++, null);
  await missing.show(comp('missing'));
  assert.equal(missing.view().intelLabel.string, '当前版本暂不支持城防情报');
  assert.equal(calls, 0);
  missing.disable();

  const failed = controllerWith(() => Promise.reject(new Error('network')));
  await failed.show(comp('failed'));
  assert.equal(failed.view().intelLabel.string, '暂时无法读取城防情报');
  failed.disable();
});

test('旧情报 Label 已失效时，第二次 show 仍清理旧节点并请求新基地', async () => {
  const requested = [];
  const controller = controllerWith((cmd, payload) => {
    requested.push(payload.uid);
    return { ok: true, data: { df: { list: sample() } } };
  });
  const first = comp('first-target');
  await controller.show(first);
  const oldView = controller.view();
  oldView.intelLabel.node = null;

  const second = comp('second-target');
  await controller.show(second);

  assert.equal(oldView.intelNode.destroyed, true, '失效 Label 不得阻断旧文本清理');
  assert.equal(oldView.intelNode.parent, null);
  assert.equal(oldView.button.destroyed, true, '失效 Label 不得阻断旧按钮清理');
  assert.equal(oldView.button.parent, null);
  assert.equal(controller.state().uid, 'second-target');
  assert.equal(controller.view().button.parent, second.BtnLayout);
  assert.deepEqual(requested, ['first-target', 'second-target']);
  controller.disable();
});

test('每次 OpenUIEvent 都重新注入，onDisable 前置清理且原方法抛错时仍已清理', async () => {
  const order = [];
  const listeners = new Map();
  const eventApi = {
    on(name, fn) {
      listeners.set(name, fn);
      return () => listeners.delete(name);
    },
  };
  class Popup {
    constructor(uid) {
      Object.assign(this, comp(uid));
    }
    onDisable() {
      order.push('original-disable');
      assert.equal(
        this.BtnLayout.children.some((node) => node.name.startsWith('pocketcc_')),
        false,
      );
      assert.equal(
        this.node.getChildByName('LabCityStatus').getComponent(Label).string,
        '城市状态：驻守',
      );
      throw new Error('disable boom');
    }
  }
  let currentPopup = new Popup('installed');
  const requested = [];
  const deps = {
    game: {
      get(name) {
        if (name === 'NWorldCityPopup') return Popup;
        return { CROSS_ARENA_GET_OTHER_DEFEND: 1 };
      },
    },
    netApi: {
      sendGuarded(cmd, payload) {
        requested.push(payload.uid);
        return { ok: true, data: { df: { list: sample() } } };
      },
    },
    eventApi,
    findPopup: () => currentPopup,
    setTimeout: (fn) => fn(),
    myUid: () => 'self',
    tableRow,
    cc,
  };
  const installation = installCityDefenseIntel(deps);
  assert.equal(installCityDefenseIntel(deps), installation, '安装幂等');
  listeners.get('OpenUIEvent')('OtherPopup');
  assert.equal(installation.controller.state(), null, '忽略其他原生弹窗');
  listeners.get('OpenUIEvent')('NWorldCityPopup');
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(
    currentPopup.BtnLayout.children.some((node) => node.name === 'pocketcc_city_defense_detail'),
  );
  assert.equal(
    currentPopup.node.getChildByName('LabCityStatus').getComponent(Label).string,
    '城市状态：驻守',
  );
  assert.equal(
    currentPopup.node.getChildByName('pocketcc_city_defense_intel').getComponent(Label).string,
    '陆军，出征：210\n英雄：萨拉、罗尔、艾拉',
  );
  assert.throws(() => currentPopup.onDisable(), /disable boom/);
  assert.equal(installation.controller.state(), null);

  currentPopup = new Popup('second-target');
  listeners.get('OpenUIEvent')('NWorldCityPopup');
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(
    currentPopup.BtnLayout.children.some((node) => node.name === 'pocketcc_city_defense_detail'),
    '关闭后打开不同基地仍注入查看按钮',
  );
  assert.deepEqual(requested, ['installed', 'second-target']);
  assert.deepEqual(order, ['original-disable']);
  installation.uninstall();
  assert.equal(listeners.has('OpenUIEvent'), false, '卸载时退订全局事件');
});
