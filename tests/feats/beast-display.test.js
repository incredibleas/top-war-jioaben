import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDisplay } from '../../extension/src/feats/player/beast-display/overlay.js';

class Node {
  constructor(name) {
    this.name = name;
    this.children = [];
    this.activeInHierarchy = this.isValid = true;
    this.anchorX = this.anchorY = 0.5;
    this.width = this.height = 150;
  }
  addChild(n) {
    this.children.push(n);
    n.parent = this;
  }
  path(path) {
    return path.split('/').reduce((p, name) => {
      const n = new Node(name);
      p.addChild(n);
      return n;
    }, this);
  }
  getChildByName(name) {
    return this.children.find((n) => n.name === name);
  }
  getComponent(name) {
    return this[name];
  }
  addComponent(name) {
    return (this[name] = name === 'graphics' ? { roundRect() {}, fill() {} } : {});
  }
  setPosition(x, y) {
    this.x = x;
    this.y = y;
  }
  destroy() {
    this.isValid = false;
    this.parent.children = this.parent.children.filter((n) => n !== this);
  }
}

function setup() {
  const root = new Node('Home');
  const pop = root.path('UICanvas/PopLayer');
  const bag = pop.path('UIFrameScreenWithBottom/CONTENT/EnigmaBeastListPanel');
  const card = bag.path('ScrollView/view/content/element/EnigmaBeastItem');
  const layout = pop.path(
    'UIFrameScreenNoBg/CONTENT/EnigmaBeastFieldMainPanel/filedContent/EnigmaBeastField_1',
  );
  const hole = layout.path('hole1/EnigmaBeastFieldHole');
  const hooks = new Set();
  const cc = {
    Node,
    Graphics: 'graphics',
    Label: 'label',
    LabelOutline: 'outline',
    Color: class {
      fromHEX(c) {
        return c;
      }
    },
    Director: { EVENT_AFTER_UPDATE: 'after' },
    director: { on: (_, fn) => hooks.add(fn), off: (_, fn) => hooks.delete(fn) },
    find: (path, n = root) => path.split('/').reduce((p, k) => p?.getChildByName(k), n),
  };
  const ids = ['9007199254740992', '9007199254740993'];
  const ctrl = {
    getMainAttrValue: () => 174.4,
    getBaseAttrValue: () => 200.56,
    _beast2filed: new Map([[ids[1], { fid: 1, hid: 1 }]]),
    _beastMapData: new Map(
      ids.map((strId, i) => [
        strId,
        {
          strId,
          data: {
            cfgId: 23,
            star: 5,
            level: 80,
            potential: 7874 + i,
            mainBuff: i + 1,
            baseBuff: [3, 4, 5],
          },
        },
      ]),
    ),
  };
  card.EnigmaBeastItem = { _strId: ids[0] };
  hole.EnigmaBeastHoleItem = { _hole: { beastId: { toString: () => ids[1] } } };
  const cfg = { bag: true, field: true, potential: true, main: true, sub: true };
  const l10n = {
    tableRow: (name, id) => {
      assert.equal(name, 'effect_buff');
      return { string: 'buff_' + id, value_type: 10000 };
    },
    text: (key) =>
      ({
        buff_6: '出征上限',
        buff_520031: '陆军防御能力提升',
        buff_520030: '全部单位防御能力提升',
        buff_520020: '全部单位伤害减免',
        buff_520011: '陆军伤害加深',
        buff_520021: '陆军伤害减免',
        buff_520022: '海军伤害减免',
        buff_520123: '空军生命加成',
      })[key] ||
      ['', '陆军伤害减免', '海军攻击增强', '陆军生命', '空军攻击', '全部单位伤害加深'][
        key.slice(5)
      ] ||
      key,
  };
  const display = createDisplay(
    cc,
    () => cfg,
    () => ctrl,
    l10n,
  );
  const tick = () => hooks.forEach((fn) => fn());
  return { display, tick, card, hole, bag, layout, ids, cfg, hooks, ctrl };
}
const text = (host) => host.children.flatMap((n) => n.children.map((c) => c.label.string)).join('');

test('背包同一行四列独立渲染，末行空位清理，滚动复用后恢复', () => {
  const { display, tick, card, ids, ctrl } = setup();
  const row = card.parent;
  const cards = [card];
  for (let i = 1; i < 4; i++) {
    const host = row.path('EnigmaBeastItem');
    const strId = String(100 + i);
    ctrl._beastMapData.set(strId, { strId, data: { cfgId: 23, potential: 7874 + i, mainBuff: 1 } });
    host.EnigmaBeastItem = { _strId: strId };
    cards.push(host);
  }
  display.start();
  tick();
  assert.deepEqual(
    cards.map((n) => text(n).slice(0, 5)),
    ['资7874', '资7875', '资7876', '资7877'],
  );
  cards[2].activeInHierarchy = false;
  cards[3].EnigmaBeastItem._strId = '';
  tick();
  assert.equal(text(cards[2]) + text(cards[3]), '');
  cards[2].activeInHierarchy = true;
  cards[3].EnigmaBeastItem._strId = ids[0];
  tick();
  assert.equal(text(cards[2]), '资7876陆军减伤');
  assert.equal(text(cards[3]), text(card));
  display.stop();
  assert.ok(cards.every((n) => n.children.length === 0));
});

test('同品种长 ID 不串，重绘、滚动复用、换宠、空位与切换领域', () => {
  const { display, tick, card, hole, layout, bag, ids, ctrl } = setup();
  display.start();
  tick();
  assert.equal(text(card), '资7874陆军减伤陆生·空攻·全增');
  assert.equal(text(hole), '海军攻击 +1.744%陆军生命 +2.006%空军攻击 +2.006%全军增伤 +2.006%');
  const layer = card.children[0];
  tick();
  assert.equal(card.children[0], layer);
  card.EnigmaBeastItem._strId = ids[1];
  hole.EnigmaBeastHoleItem._hole.beastId = ids[0];
  tick();
  assert.match(text(card), /^资7875/);
  assert.equal(text(hole), '陆军减伤 +1.744%陆军生命 +2.006%空军攻击 +2.006%全军增伤 +2.006%');
  layout.activeInHierarchy = bag.activeInHierarchy = false;
  tick();
  assert.equal(text(card) + text(hole), '');
  layout.activeInHierarchy = bag.activeInHierarchy = true;
  tick();
  assert.equal(text(hole), '陆军减伤 +1.744%陆军生命 +2.006%空军攻击 +2.006%全军增伤 +2.006%');
  hole.EnigmaBeastHoleItem._hole.beastId = '0';
  ctrl._beastMapData.delete(ids[1]);
  tick();
  assert.equal(text(card) + text(hole), '');
  display.stop();
});

test('领域按资质6964采集样本核对方法入参、四行数值、缩放和刷新', () => {
  const { display, tick, hole, cfg, ctrl, ids } = setup();
  const data = {
    cfgId: 29,
    potential: 6964,
    star: 5,
    level: 80,
    mainBuff: 520031,
    baseBuff: [520021, 520022, 520123],
  };
  ctrl._beastMapData.get(ids[1]).data = data;
  hole.scaleX = 1;
  hole.parent.scaleX = 0.5;
  const calls = [];
  ctrl.getMainAttrValue = (...args) => {
    calls.push(args);
    return 174.4;
  };
  ctrl.getBaseAttrValue = (...args) => {
    calls.push(args);
    return args[0] === 520123 ? 601.68 : 200.56;
  };
  display.start();
  tick();
  tick();
  assert.deepEqual(calls, [
    [520031, 29, 6964, 5],
    [520021, 29, 6964, 5, 80],
    [520022, 29, 6964, 5, 80],
    [520123, 29, 6964, 5, 80],
  ]);
  const panel = hole.children[0];
  assert.equal(panel.scale, 2);
  assert.deepEqual(
    panel.children.map((n) => n.label.string),
    ['陆军防御能力提升 +1.744%', '陆军减伤 +2.006%', '海军减伤 +2.006%', '空军生命 +6.017%'],
  );
  data.level = 81;
  tick();
  assert.equal(calls.at(-1)[4], 81);
  cfg.main = false;
  tick();
  assert.equal(hole.children[0].children.length, 3);
  cfg.main = true;
  cfg.sub = false;
  tick();
  assert.equal(text(hole), '陆军防御能力提升 +1.744%');
  display.stop();
  assert.equal(hole.children.length, 0);
});

test('背包增减防和出征保留，其他仅领域上阵时保留资质与居中副属性', () => {
  const { display, tick, card, ids, ctrl } = setup();
  const data = ctrl._beastMapData.get(ids[0]).data;
  display.start();
  data.baseBuff = [3, 99, 5];
  for (const [id, name] of [
    [6, '出征上限'],
    [520011, '陆军增伤'],
    [520022, '海军减伤'],
    [520031, '陆军防御'],
    [5, '全军增伤'],
    [520020, '全军减伤'],
    [520030, '全军防御'],
  ]) {
    data.mainBuff = id;
    tick();
    assert.equal(text(card), `资7874${name}陆生·全增`);
    const layer = card.children[0];
    assert.ok(layer.graphics.fillColor);
    assert.deepEqual(
      layer.children.slice(2).map((n) => n.x),
      [-23, 0, 23],
    );
    assert.ok(layer.children[1].y - layer.children[2].y > 26);
  }
  for (const id of [2, 520123]) {
    data.mainBuff = id;
    data.baseBuff = [0, 4, 99];
    tick();
    assert.equal(card.children.length, 0);
    ctrl._beast2filed.set(ids[0], { fid: 2, hid: 1 });
    tick();
    assert.equal(text(card), '资7874空攻');
    assert.equal(card.children[0].graphics, undefined);
    assert.equal(card.children[0].children[1].x, 0);
    ctrl._beast2filed.delete(ids[0]);
    tick();
    assert.equal(card.children.length, 0);
  }
  display.stop();
});

test('子项切换、未知属性、暂停清理与重新激活', () => {
  const { display, tick, card, hole, cfg, hooks, ctrl, ids } = setup();
  display.start();
  tick();
  cfg.bag = false;
  cfg.main = cfg.sub = false;
  tick();
  assert.equal(text(card), '');
  assert.equal(hole.children.length, 0);
  cfg.field = false;
  cfg.bag = cfg.main = true;
  cfg.potential = false;
  tick();
  assert.equal(text(hole), '');
  assert.equal(text(card), '陆军减伤');
  display.stop();
  assert.equal(hooks.size, 0);
  assert.equal(text(card), '');
  display.start();
  tick();
  assert.equal(text(card), '陆军减伤');
  ctrl._beastMapData.get(ids[0]).data.mainBuff = 99;
  tick();
  assert.equal(text(card), '');
  display.stop();
});
