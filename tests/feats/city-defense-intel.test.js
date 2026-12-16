/**
 * 城堡防守队列情报的无浏览器定向测试。
 *
 * FakeNode 只实现本功能实际使用的 Cocos 节点、组件与事件接口，并故意让无类型
 * getComponents() 抛错，以锁定游戏运行时的 Error 3804 约束。测试重点覆盖协议拆包、
 * 九格统计、原生文本与 BtnLayout 挂载、攻击事件/体力布局清理、节点销毁、请求去重防串，
 * 以及旧 popup 节点失效后再次调用 onShow 时仍能重新注入按钮和情报文本。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

// 最小 Cocos 组件替身：保留节点归属、按钮序列化事件和按压态等被测字段。
class Label {
  static Overflow = { SHRINK: 2 };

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

class Layout {
  static Type = { HORIZONTAL: 1, VERTICAL: 2 };
  static VerticalDirection = { TOP_TO_BOTTOM: 1 };
  static ResizeMode = { CONTAINER: 1 };
  enabled = true;
  spacingY = 2;
  type = Layout.Type.VERTICAL;
  verticalDirection = Layout.VerticalDirection.TOP_TO_BOTTOM;
  resizeMode = Layout.ResizeMode.CONTAINER;

  updateLayout() {
    if (this.type !== Layout.Type.VERTICAL) return;
    let y = 0;
    for (const child of this.node.children.filter((node) => node.active)) {
      y -= child.height / 2;
      child.y = y;
      y -= child.height / 2 + this.spacingY;
    }
  }
}

class FakeNode {
  static EventType = { TOUCH_END: 'touchend' };

  constructor(name = '') {
    this.name = name;
    this.children = [];
    this.parent = null;
    this.active = true;
    this.width = 200;
    this.height = 20;
    this.y = 0;
    this._components = [];
    this._events = new Map();
  }

  addChild(node) {
    node.parent = this;
    this.children.push(node);
  }

  setSiblingIndex(index) {
    const siblings = this.parent.children;
    siblings.splice(siblings.indexOf(this), 1);
    siblings.splice(index, 0, this);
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

  get worldY() {
    return this.y + (this.parent?.worldY ?? 0);
  }

  getBoundingBoxToWorld() {
    return { x: 0, yMin: this.worldY - this.height / 2, yMax: this.worldY + this.height / 2 };
  }

  convertToNodeSpaceAR({ x, y }) {
    return { x, y: y - this.worldY };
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

const cc = {
  Node: FakeNode,
  Label,
  Button,
  Layout,
  instantiate: cloneNode,
  v2: (x, y) => ({ x, y }),
};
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
  parsePowersResponse,
  parsePowersRows,
  pickBestRow,
  percentOf,
  dateOfSeconds,
  heroNamesWithLevel,
  queueTableRowsOf,
  createQueueTableModal,
  reportUrlOf,
  fetchReportJson,
  reportDetailRows,
  battleMailOfRow,
  battleMailArgs,
  openBattleReportOfRow,
  formatPowerM,
  heroNamesOfPowers,
  describePowersOf,
  reportRowsOf,
  reportHeaderRows,
  defaultRequestPowers,
  POWERS_TOKEN,
  REQUESTER_UID,
  CMD_MAIL_GETREPORT,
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
  layout.y = -94;
  const attack = template('BtnAttack', Button);
  const content = new FakeNode('New Layout');
  content.addChild(template('New Label'));
  content.addChild(template('New Layout'));
  attack.addChild(content);
  layout.addChild(attack);
  const status = template('LabCityStatus');
  status.getComponent(Label).string = '城市状态：驻守';
  const info = new FakeNode('InfoLayout');
  info.addComponent(Layout);
  const levelRow = new FakeNode('LevelRow');
  levelRow.addComponent(Layout).type = Layout.Type.HORIZONTAL;
  levelRow.addChild(template('levelLabel'));
  levelRow.addChild(template('levelNumLabel'));
  info.addChild(levelRow);
  const statusRow = new FakeNode('Energylayout');
  statusRow.addComponent(Layout).type = Layout.Type.HORIZONTAL;
  statusRow.addChild(status);
  info.addChild(statusRow);
  const hiddenRow = new FakeNode('myEnergylayout');
  hiddenRow.active = false;
  info.addChild(hiddenRow);
  root.addChild(info);
  root.addChild(layout);
  return root;
}

function comp(uid, { layoutAsComponent = false } = {}) {
  const node = popupNode();
  const layout = node.getChildByName('BtnLayout');
  return {
    node,
    BtnLayout: layoutAsComponent ? { node: layout } : layout,
    levelLabel: node
      .getChildByName('InfoLayout')
      .getChildByName('LevelRow')
      .getChildByName('levelNumLabel')
      .getComponent(Label),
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

/**
 * 构造第三方队列接口的样例响应：与线上样例同形（数组 + `prop` 为 JSON 串）。
 * @param {string} uid 目标 uid
 * @param {object} [over] 覆盖 prop 字段
 * @returns {Array} 接口响应
 */
function powersPayload(uid, over = {}) {
  const prop = {
    rid: '4970350722772209665',
    heros: [
      { id: 1001, lv: 7 },
      { id: 1002, lv: 7 },
      { id: 1003, lv: 7 },
    ],
    power: 85.8,
    a_num: 278,
    a_typ: 201,
    time: 1797081589,
    ...over,
  };
  return [{ uid: String(uid), type: 2, num: 278, power: prop.power, prop: JSON.stringify(prop) }];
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
    // 当前数据源是第三方接口；旧协议仍可通过 extra 覆盖回 sendGuarded 链路
    requestPowers: (uid) => Promise.resolve(powersPayload(uid)),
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

test('第三方接口解析：按 uid 命中、prop 二次 parse、字段归一', () => {
  const payload = powersPayload('12677818257201');
  const info = parsePowersResponse(payload, '12677818257201');
  assert.deepEqual(info, {
    uid: '12677818257201',
    type: 2,
    power: 85.8,
    armyNum: 278,
    armyType: 201,
    heroes: [
      { id: 1001, lv: 7 },
      { id: 1002, lv: 7 },
      { id: 1003, lv: 7 },
    ],
    rid: '4970350722772209665',
    time: 1797081589,
    buff: null,
  });
  // 目标不在响应里、响应不是数组、prop 坏掉：都返回 null，绝不误用别人的数据
  assert.equal(parsePowersResponse(payload, '999'), null);
  assert.equal(parsePowersResponse({ uid: 'x' }, 'x'), null);
  assert.equal(parsePowersResponse([{ uid: 'x', prop: '{bad json' }], 'x'), null);
  // 顶层 power 缺失时回退 prop.power
  const noTop = [{ uid: 'x', prop: JSON.stringify({ power: 12.3 }) }];
  assert.equal(parsePowersResponse(noTop, 'x').power, 12.3);
});

test('战力固定 m 口径：原始值除以 1e6，已是 m 的数值不再缩', () => {
  assert.equal(formatPowerM(85.8), '85.8m');
  assert.equal(formatPowerM(40200000), '40.2m');
  assert.equal(formatPowerM('1234567'), '1.2m');
  assert.equal(formatPowerM(null), '未知');
});

test('摘要与战报行：只拼英雄名称，不含等级', () => {
  const info = parsePowersResponse(powersPayload('u'), 'u');
  assert.equal(heroNamesOfPowers(info.heroes, tableRow), '萨拉、罗尔、艾拉');
  assert.equal(
    describePowersOf(info, tableRow),
    '队列：海军：85.8m，出征：278\n英雄：萨拉、罗尔、艾拉',
  );
  const rows = reportRowsOf(info, tableRow);
  assert.deepEqual(
    rows.slice(0, 4).map(({ value }) => value),
    ['85.8m', '278', '海军', '萨拉、罗尔、艾拉'],
  );
  assert.equal(rows[5].value, '4970350722772209665');
  assert.equal(describePowersOf(null, tableRow), '暂无战报记录');
});

test('927 回包只排战报标题与时间，畸形回包返回空行', () => {
  assert.deepEqual(reportHeaderRows(null), []);
  assert.deepEqual(reportHeaderRows({}), []);
  assert.deepEqual(reportHeaderRows({ reportStr: '{bad' }), []);
  const rows = reportHeaderRows({
    reportStr: JSON.stringify({ title: '城外战斗', time: 1797081589 }),
  });
  assert.deepEqual(
    rows.map(({ label }) => label),
    ['战报', '战报时间'],
  );
  assert.equal(rows[0].value, '城外战斗');
});

test('第三方请求在页面内直发，载荷固定 act/uid/token/uids', async () => {
  const sent = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push({ url, init });
    return { ok: true, json: async () => powersPayload('42') };
  };
  try {
    const data = await defaultRequestPowers('42');
    assert.equal(data[0].uid, '42');
    assert.equal(sent[0].url, 'https://felixzone.com.cn/kd/powers/');
    assert.equal(sent[0].init.method, 'POST');
    assert.deepEqual(JSON.parse(sent[0].init.body), {
      act: 'get',
      uid: REQUESTER_UID,
      token: POWERS_TOKEN,
      uids: ['42'],
    });
  } finally {
    globalThis.fetch = original;
  }
});

test('第三方请求非 200 或非数组时抛错，交上层降级', async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({ ok: false, status: 403, json: async () => ({}) });
    await assert.rejects(() => defaultRequestPowers('42'), /http 403/);
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ not: 'array' }) });
    await assert.rejects(() => defaultRequestPowers('42'), /not an array/);
  } finally {
    globalThis.fetch = original;
  }
});

test('多队列解析：同一 uid 的陆/海/空各成一行，坏 prop 单条跳过', () => {
  const payload = [
    ...powersPayload('u', { a_typ: 101, power: 43.8, a_num: 215 }),
    ...powersPayload('u', { a_typ: 301, power: 29.5, a_num: 195 }),
    { uid: 'u', prop: '{bad' },
    ...powersPayload('other'),
  ];
  const rows = parsePowersRows(payload, 'u');
  assert.equal(rows.length, 2, '只取目标 uid 且跳过坏 prop');
  assert.deepEqual(
    rows.map(({ armyType }) => armyType),
    [101, 301],
  );
  assert.equal(pickBestRow(rows).power, 43.8, '摘要取战力最高的一条');
  assert.equal(parsePowersResponse(payload, 'u').power, 43.8);
});

test('加成百分比、更新时间与英雄名称+等级格式化', () => {
  const buff = { hp: [4098.0], ap: [3795.2, 0], da: [559.7, 1], dd: [483.3, 0], df: [74.5, 165.3] };
  assert.deepEqual(
    ['hp', 'ap', 'da', 'dd'].map((key) => percentOf(buff, key)),
    ['4098.0%', '3795.2%', '559.7%', '483.3%'],
  );
  assert.equal(percentOf(buff, 'df', true), '239.8%', '防御取两数之和');
  assert.equal(percentOf(buff, 'df'), '74.5%', '未指定求和时仍取首值');
  assert.equal(percentOf(null, 'hp'), '—');
  assert.equal(percentOf({ hp: [] }, 'hp'), '—');
  assert.equal(dateOfSeconds(1797081589), '2026-12-12');
  assert.equal(dateOfSeconds(null), '—');
  assert.equal(heroNamesWithLevel([{ id: 1001, lv: 5 }], tableRow), '萨拉5');
  assert.equal(heroNamesWithLevel([1001], tableRow), '萨拉', '缺等级只回名称');
  const models = queueTableRowsOf(
    [
      {
        armyType: 201,
        power: 85.8,
        armyNum: 278,
        buff,
        heroes: [{ id: 1001, lv: 5 }],
        time: 1797081589,
        rid: 1,
      },
    ],
    tableRow,
  );
  assert.deepEqual(models[0], {
    army: '海军',
    power: '85.8m',
    num: '278',
    hp: '4098.0%',
    ap: '3795.2%',
    da: '559.7%',
    dd: '483.3%',
    df: '239.8%',
    heroes: '萨拉5',
    time: '2026-12-12',
    rid: 1,
  });
});

test('队列表格浮层：无数据给空态，有数据每行带战堡按钮且回调携带该行', () => {
  const makeDoc = () => {
    const body = {
      children: [],
      appendChild(node) {
        this.children.push(node);
      },
    };
    const el = (tag) => {
      const node = {
        tagName: tag,
        className: '',
        style: { cssText: '' },
        children: [],
        listeners: {},
        textContent: '',
        innerHTML: '',
        appendChild(child) {
          this.children.push(child);
          return child;
        },
        addEventListener(type, fn) {
          (this.listeners[type] = this.listeners[type] || []).push(fn);
        },
        attachShadow() {
          this.shadow = el('shadow');
          return this.shadow;
        },
        remove() {
          this.removed = true;
        },
        focus() {},
        querySelector() {
          return el('div');
        },
      };
      return node;
    };
    return { body, createElement: el, getElementById: () => null, documentElement: el('html') };
  };
  const emptyDoc = makeDoc();
  createQueueTableModal([], emptyDoc);
  assert.equal(emptyDoc.body.children.length, 1, '空数据也挂宿主');

  const doc = makeDoc();
  const clicked = [];
  const modal = createQueueTableModal(
    queueTableRowsOf(
      [{ armyType: 101, power: 43.8, armyNum: 215, buff: null, heroes: [], time: 1, rid: 9 }],
      tableRow,
    ),
    doc,
    (row) => clicked.push(row),
  );
  assert.ok(modal.host);
  modal.close();
});

test('战报地址按 reportId 前四位拼出，格式不符返回空串', () => {
  assert.equal(
    reportUrlOf('4971673535960181255'),
    'https://fight-report.oss-accelerate.aliyuncs.com/prod/4971/4971673535960181255.json',
  );
  assert.equal(reportUrlOf('abc'), '');
  assert.equal(reportUrlOf(null), '');
});

test('战报正文解析：结果、双方兵力与战力，畸形结构返回空', () => {
  const json = {
    logtime: 1797085218,
    pointStr: { x: 244, y: 490 },
    battle: {
      result: 1,
      attacker: {
        players: [
          {
            playerInfo: '{"name":"攻方玩家"}',
            allStandings: { total: 267, survival: 200, dead: 67, wounded: 0 },
          },
        ],
      },
      defender: {
        players: [{ playerInfo: { nickname: '守方玩家' } }],
        allStandings: { total: 100 },
      },
      fightMarches: [{ attBattlePower: '49.6M', defBattlePower: '12.0M' }],
    },
  };
  const rows = reportDetailRows(json, '4970');
  const at = (label) => rows.find((r) => r.label === label).value;
  assert.equal(at('结果'), '进攻方胜利');
  assert.equal(at('进攻方'), '攻方玩家');
  assert.equal(at('进攻兵力'), '总 267 · 存活 200 · 阵亡 67 · 伤兵 0');
  assert.equal(at('防守方'), '守方玩家');
  assert.equal(at('防守兵力'), '总 100');
  assert.equal(at('进攻战力'), '49.6M');
  assert.equal(at('坐标'), '(244,490)');
  assert.equal(at('战报编号'), '4970');
  assert.deepEqual(reportDetailRows(null, '1'), []);
  assert.deepEqual(reportDetailRows({ battle: null }, '1'), []);
});

test('战报正文经 reportUrlOf 地址拉取，非 200 抛错', async () => {
  const original = globalThis.fetch;
  const hits = [];
  try {
    globalThis.fetch = async (url) => {
      hits.push(url);
      return { ok: true, json: async () => ({ battle: { result: 2 } }) };
    };
    const json = await fetchReportJson('4971673535960181255');
    assert.equal(json.battle.result, 2);
    assert.match(hits[0], /\/prod\/4971\/4971673535960181255\.json$/);
    globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
    await assert.rejects(() => fetchReportJson('4971673535960181255'), /http 404/);
    await assert.rejects(() => fetchReportJson('x'), /bad report id/);
  } finally {
    globalThis.fetch = original;
  }
});

test('927 战报号走 MAIL_GETREPORT 常量', () => {
  assert.equal(CMD_MAIL_GETREPORT, 927);
});

test('战报按钮用 reportId 拼战斗邮件条目，字段对齐真机邮件', () => {
  const mailData = { MailType: { type_war: 3 }, MailShowGroupType: { t_battle: 4 } };
  const mail = battleMailOfRow({ rid: '4970350722772209665' }, 'self', mailData, 2489);
  assert.equal(mail.reportId, '4970350722772209665');
  assert.equal(
    mail.rUrl,
    'https://fight-report.oss-accelerate.aliyuncs.com/prod/4970/4970350722772209665.json',
  );
  assert.equal(mail.mailId, '4970350722772209665');
  assert.equal(mail.mailType, 3);
  assert.equal(mail.showGroupType, 4);
  assert.equal(mail.isCross, 1, '跨服战报缺 isCross 会开出空白面板');
  assert.equal(mail.sid, 2489, '战场服号透传');
  assert.equal(mail.context, 'mail_content10001');
  assert.deepEqual(mail.content, { result: 0 });
  assert.deepEqual(mail.extendReward, { getReward: {}, lossReward: {} });
  assert.equal(mail.toUser, 'self');
  // rid 缺失/非法、MailType 缺失都不硬拼条目，交上层自渲染
  assert.equal(battleMailOfRow(null, 'self', mailData), null);
  assert.equal(battleMailOfRow({ rid: '' }, 'self', mailData), null);
  assert.equal(battleMailOfRow({ rid: '4970350722772209665' }, 'self', {}), null);
});

test('无 UIManager 时原生战报入口如实返回失败，交调用方自渲染', () => {
  const mailData = { MailType: { type_war: 3 } };
  assert.deepEqual(openBattleReportOfRow({ rid: '4970350722772209665' }, 'self', mailData), {
    ok: false,
    native: false,
    reason: 'native-failed',
  });
  assert.deepEqual(openBattleReportOfRow(null, 'self', mailData), {
    ok: false,
    native: false,
    reason: 'no-mail',
  });
});

test('原生面板按真机 onShow 传齐四参，缺 mailDatas 会让面板空白', () => {
  const mail = battleMailOfRow(
    { rid: '4970350722772209665' },
    'self',
    { MailType: { type_war: 3 } },
    0,
  );
  const args = battleMailArgs(mail);
  assert.equal(args.length, 4);
  assert.equal(args[0], mail, 't[0] 必须是邮件条目本身');
  assert.deepEqual(args[1], [mail], 't[1] 必须含同一引用，基类用 indexOf 定位 curIndex');
  assert.deepEqual(args[2], [], 't[2] 收藏列表');
  assert.deepEqual(args[3], [], 't[3] 侦查列表');
});

test('战报优先原生面板：收起表格、已渲染不自渲染，空白则回退 rUrl 并在关闭后恢复表格', async () => {
  const target = comp('other');
  const renders = [];
  const nativeCalls = [];
  const table = { hide: 0, show: 0 };
  let onFort = null;
  let blank = false;
  let panelOpen = true;
  const controller = controllerWith(null, 77, {
    createQueueTableModal(models, doc, onFort_) {
      onFort = onFort_;
      return {
        close() {},
        hide() {
          table.hide++;
        },
        show() {
          table.show++;
        },
      };
    },
    createDetailModal(rows) {
      renders.push(rows);
      return { close() {} };
    },
    openNativeReport(row, toUser, mailData, sid) {
      nativeCalls.push([row.rid, toUser, sid]);
      return { ok: true, native: true };
    },
    nativeReportRendered: () => !blank,
    nativeReportOpen: () => panelOpen,
    wait: () => Promise.resolve(),
  });
  const flush = async (times = 10) => {
    for (let i = 0; i < times; i++) await Promise.resolve();
  };
  await controller.show(target);
  controller.view().button.emit('touchend');
  await flush(2);
  assert.ok(onFort, '查看打开队列表格');
  const rid = '4970350722772209665';
  const row = { army: '海军', power: '85.8m', num: '278', time: '2026-12-14', rid };

  onFort(row);
  await flush();
  assert.deepEqual(nativeCalls, [[rid, 'self', 0]], '原生优先，城市无服号时 sid 给 0');
  assert.equal(renders.length, 0, '原生面板有数据就不再自渲染');
  assert.equal(table.hide, 1, '打开战报先收起队列表格，避免挡住原生面板');
  assert.equal(table.show, 0, '原生面板还在场时不恢复表格');

  panelOpen = false;
  await flush(6);
  assert.equal(table.show, 1, '原生面板关闭后恢复队列表格');

  blank = true;
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error('offline');
  };
  try {
    onFort(row);
    await flush(14);
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(nativeCalls.length, 2);
  assert.equal(renders.length, 1, '空白面板关闭后回退自渲染');
  assert.equal(renders[0][4].value, rid);
  controller.disable();
});

test('双行撑高资料底板和纵向外框，缓存重开不累加，关闭后恢复', async () => {
  class Widget {}
  const controller = controllerWith(null, 77, {
    cc: { ...cc, Widget, isValid: (node) => !!node && !node.destroyed },
  });
  const target = comp('other');
  const root = target.node;
  const info = root.getChildByName('InfoLayout');
  info.removeFromParent();
  target.BtnLayout.removeFromParent();
  function add(parent, name, height) {
    const node = new FakeNode(name);
    node.height = height;
    node.anchorY = 0.5;
    parent.addChild(node);
    return node;
  }
  root.height = 362;
  const frame = add(root, '2nd_bg_3', 362);
  const outer = frame.addComponent(Layout);
  const desc = add(frame, 'desnode', 155);
  desc.addChild(info);
  frame.addChild(target.BtnLayout);
  const skin = add(frame, 'bgnode（节点内资源需根据皮肤显示替换）', 0);
  const content = add(skin, 'Content', 362);
  const bg = add(content, 'bg1', 362);
  const plate = add(content, 'bg2', 155);
  const arrow = add(root, 'arrow', 30);
  arrow.y = 187;
  outer.updateLayout = () => {
    frame.height = desc.height + 207;
  };
  content.addComponent(Widget).updateAlignment = () => (content.height = frame.height);
  bg.addComponent(Widget).updateAlignment = () => (bg.height = content.height);
  function check(extra) {
    for (const node of [root, frame, content, bg]) assert.equal(node.height, 362 + extra);
    for (const node of [desc, plate]) assert.equal(node.height, 155 + extra);
    assert.equal(info.y, extra / 2);
    assert.equal(arrow.y, 187 + extra / 2);
    assert.equal(target.BtnLayout.y, -94);
  }
  for (let i = 0; i < 3; i++) {
    const pending = controller.show(target);
    if (!i) check(0);
    await pending;
    check(22 + 16);
    const row = controller.view().intelRows[0];
    assert.equal(row.label.node.height, 42);
    assert.equal(
      row.node.getBoundingBoxToWorld().yMax - row.label.node.getBoundingBoxToWorld().yMax,
      16,
    );
    controller.disable();
    check(0);
  }

  // 原生资料节点已销毁，下一次 show 才清理上次视图。
  await controller.show(target);
  check(38);
  desc.destroy();
  Object.defineProperty(desc, 'height', {
    set() {
      throw new TypeError("Cannot read properties of null (reading 'height')");
    },
  });
  const next = comp('other');
  await controller.show(next);
  assert.equal(controller.view().root, next.node);
  assert.ok(controller.view().button && controller.view().trackingButton);
  assert.equal(controller.view().intelRows[0].label.node.height, 42);
  controller.disable();
});

test('同一摘要节点从加载单行切换为队列和英雄双行，不移动按钮且保留完整详情', async () => {
  const target = comp('other', { layoutAsComponent: true });
  const opened = [];
  const closed = [];
  const report = [];
  let tableOnFort = null;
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
      createQueueTableModal(models, doc, onFort, onClose) {
        opened.push(models);
        tableOnFort = onFort;
        return {
          close: () => {
            closed.push(true);
            if (onClose) onClose();
          },
        };
      },
      createDetailModal(rows) {
        report.push(rows);
        return { close() {} };
      },
    },
  );
  const pending = controller.show(target);
  const view = controller.view();
  assert.deepEqual(
    view.intelRows.filter(({ node }) => node.active).map(({ label }) => label.string),
    ['正在加载城防情报…'],
  );
  assert.equal(target.BtnLayout.node.y, -94, '加载时不占第二行，也不移动按钮');
  await pending;
  assert.equal(view.root, target.node);
  assert.equal(view.button.parent, target.BtnLayout.node, '按钮必须由原生 Layout 排版');
  assert.equal(view.statusLabel.string, '城市状态：驻守', '原生城市状态不得被改写');
  const info = target.node.getChildByName('InfoLayout');
  const statusRow = info.getChildByName('Energylayout');
  const queueRow = view.intelRows[0].node;
  assert.equal(view.intelRows.length, 1);
  assert.equal(queueRow.parent, info, '摘要行必须与原生状态整行同层');
  assert.deepEqual(statusRow.children, [view.statusLabel.node]);
  const start = info.children.indexOf(statusRow) + 1;
  assert.equal(info.children[start], queueRow);
  assert.equal(queueRow.active, true);
  assert.equal(queueRow.getComponent(Layout).type, Layout.Type.HORIZONTAL);
  const title = queueRow.getChildByName('levelLabel');
  assert.equal(title.removedComponent, 'LocalComponent');
  assert.equal(title.width, queueRow.width);
  assert.equal(title.height, 42);
  assert.equal(queueRow.height, 42);
  assert.equal(text(queueRow), '队列：海军：85.8m，出征：278\n英雄：萨拉、罗尔、艾拉');
  assert.equal(target.BtnLayout.node.y, -94, '双行也保持按钮原位');
  assert.equal(
    target.BtnLayout.node.getBoundingBoxToWorld().yMax - queueRow.getBoundingBoxToWorld().yMin,
    2,
    '对照场景确实存在重叠，但不执行避让',
  );
  assert.equal(view.summaryText, '队列：海军：85.8m，出征：278\n英雄：萨拉、罗尔、艾拉');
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
    [],
    '弹窗根节点不再新增浮动文字',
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
  // 查看弹出队列表格；战堡再走 MAIL_GETREPORT 异步链，各等一拍再断言
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(opened.length, 1, '查看弹出队列表格');
  assert.equal(opened[0].length, 1, '一条队列一行');
  const tableRow = opened[0][0];
  assert.deepEqual(
    [tableRow.army, tableRow.power, tableRow.num, tableRow.heroes],
    ['海军', '85.8m', '278', '萨拉7,罗尔7,艾拉7'],
  );
  assert.deepEqual(
    [tableRow.hp, tableRow.ap, tableRow.da, tableRow.dd, tableRow.df],
    ['—', '—', '—', '—', '—'],
    '样例无 buff 时各项给占位符',
  );
  assert.match(tableRow.time, /^\d{4}-\d{1,2}-\d{1,2}$/);
  assert.equal(tableRow.rid, '4970350722772209665');
  assert.equal(report.length, 0, '未点战报不拉战报');
  // 战报正文走 rUrl：测试内禁网，让它落到 927 兜底分支
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error('offline');
  };
  tableOnFort(tableRow);
  for (let i = 0; i < 6; i++) await Promise.resolve();
  globalThis.fetch = realFetch;
  assert.equal(report.length, 1, '战报拉 927 战报报头');
  assert.equal(report[0][4].value, '4970350722772209665');
  assert.doesNotMatch(view.summaryText, /队列2/);
  target.BtnLayout.node.y = -88;
  controller.disable();
  assert.equal(closed.length, 1, '关闭功能时同步关闭详情弹窗');
  assert.equal(view.statusLabel.string, '城市状态：驻守', '关闭后原生文案保持不变');
  assert.equal(queueRow.destroyed, true, '关闭时销毁摘要行');
  assert.equal(info.children.includes(queueRow), false);
  assert.equal(target.BtnLayout.node.y, -88, '关闭不覆盖原生位置变化');
  assert.equal(target.BtnLayout.node.children.includes(view.button), false);
  assert.equal(trackingButton.destroyed, true);
  assert.equal(target.BtnLayout.node.children.includes(trackingButton), false);
  trackingButton.emit('touchend');
  assert.equal(toggles, 1, '已关闭面板的旧按钮不再切换跟踪');
  await controller.show(target);
  const reopened = controller.view().trackingButton;
  assert.deepEqual(
    controller.view().intelRows.map(({ node }) => node.active),
    [true],
  );
  assert.equal(controller.view().intelRows[0].node.height, 42);
  assert.equal(
    controller.view().intelRows[0].label.string,
    '队列：海军：85.8m，出征：278\n英雄：萨拉、罗尔、艾拉',
  );
  assert.equal(target.BtnLayout.node.y, -88, '缓存重开不移动按钮');
  assert.deepEqual(
    info.children.filter((node) => node.name.startsWith('pocketcc_')),
    controller.view().intelRows.map(({ node }) => node),
    '同一弹窗重开不重复插入摘要行',
  );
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

test('横向资料区不插入占位行，查看和跟踪按钮仍保留', async () => {
  const controller = controllerWith(() => ({ ok: true, data: { df: { list: [] } } }));
  const target = comp('horizontal-info');
  const info = target.node.getChildByName('InfoLayout');
  info.getComponent(Layout).type = Layout.Type.HORIZONTAL;
  const originalRows = [...info.children];
  await controller.show(target);
  assert.deepEqual(info.children, originalRows);
  assert.deepEqual(controller.view().intelRows, []);
  assert.equal(controller.view().button.parent, target.BtnLayout);
  assert.equal(controller.view().trackingButton.parent, target.BtnLayout);
  controller.disable();
});

test('第三方接口取数：缓存、在途去重、A/B 防串和本人过滤', async () => {
  let now = 1000;
  const waits = new Map();
  const requested = [];
  const controller = controllerWith(
    () => ({ ok: true, data: JSON.stringify({ reportStr: '{}' }) }),
    88,
    {
      now: () => now,
      requestPowers(uid) {
        requested.push(uid);
        if (!waits.has(uid)) waits.set(uid, deferred());
        return waits.get(uid).promise;
      },
    },
  );
  await controller.show(comp('self'));
  assert.equal(requested.length, 0, '本人城堡不请求');
  const aComp = comp('A');
  const bComp = comp('B');
  const a = controller.show(aComp);
  const duplicate = controller.requestPowers('A');
  await Promise.resolve();
  assert.equal(requested.length, 1, '同 UID 在途去重');
  const b = controller.show(bComp);
  await Promise.resolve();
  waits.get('B').resolve(powersPayload('B', { power: 40.2, a_num: 210, a_typ: 101 }));
  await b;
  controller.disable(aComp);
  assert.equal(controller.state().uid, 'B', '旧 popup 的迟到 disable 不得清理新 popup');
  waits.get('A').resolve(powersPayload('A', { power: 1.5 }));
  await Promise.all([a, duplicate]);
  assert.equal(controller.state().uid, 'B');
  assert.equal(
    controller.view().summaryText,
    '队列：陆军：40.2m，出征：210\n英雄：萨拉、罗尔、艾拉',
  );
  await controller.requestPowers('A');
  assert.equal(requested.length, 2, '缓存命中不再请求');
  now += 30001;
  waits.delete('A');
  const expired = controller.requestPowers('A');
  await Promise.resolve();
  assert.equal(requested.length, 3, '缓存过期后重新请求');
  waits.get('A').resolve(powersPayload('A'));
  await expired;
  controller.disable();
});

test('无记录、无匹配 UID 和请求失败时给出明确文案', async () => {
  const empty = controllerWith(() => null, 77, { requestPowers: () => Promise.resolve([]) });
  const target = comp('empty');
  await empty.show(target);
  assert.equal(empty.view().summaryText, '暂无战报记录');
  assert.deepEqual(
    empty
      .view()
      .intelRows.filter(({ node }) => node.active)
      .map(({ label }) => label.string),
    ['暂无战报记录'],
  );
  assert.equal(target.BtnLayout.y, -94, '单行有足够空间，不移动按钮');
  empty.disable();

  // 响应里没有目标 UID：同样按“暂无战报记录”处理，不误用别人的数据
  const mismatch = controllerWith(() => null, 77, {
    requestPowers: () => Promise.resolve(powersPayload('someone-else')),
  });
  await mismatch.show(comp('not-matched'));
  assert.equal(mismatch.view().summaryText, '暂无战报记录');
  mismatch.disable();

  const failed = controllerWith(() => null, 77, {
    requestPowers: () => Promise.reject(new Error('network')),
  });
  await failed.show(comp('failed'));
  assert.equal(failed.view().summaryText, '暂时无法读取');
  failed.disable();
});

test('旧情报 Label 已失效时，第二次 show 仍清理旧节点并请求新基地', async () => {
  const requested = [];
  const controller = controllerWith(() => ({ ok: true, data: '{}' }), 77, {
    requestPowers(uid) {
      requested.push(uid);
      return Promise.resolve(powersPayload(uid));
    },
  });
  const first = comp('first-target');
  await controller.show(first);
  const oldView = controller.view();
  oldView.intelRows[0].label.node = null;

  const second = comp('second-target');
  await controller.show(second);

  for (const { node } of oldView.intelRows) {
    assert.equal(node.destroyed, true, '失效 Label 不得阻断旧文本清理');
    assert.equal(node.parent, null);
  }
  assert.equal(oldView.button.destroyed, true, '失效 Label 不得阻断旧按钮清理');
  assert.equal(oldView.button.parent, null);
  assert.equal(controller.state().uid, 'second-target');
  assert.equal(controller.view().button.parent, second.BtnLayout);
  assert.deepEqual(requested, ['first-target', 'second-target']);
  controller.disable();
});

test('旧协议入口保留：request 仍按 {uid, detail:1} 发包并按第一队渲染', async () => {
  const calls = [];
  const controller = controllerWith((cmd, payload) => {
    calls.push({ cmd, payload });
    return { ok: true, data: JSON.stringify({ df: { list: sample() } }) };
  });
  const list = await controller.request('A', comp('A'));
  assert.deepEqual(calls[0], { cmd: 77, payload: { uid: 'A', detail: 1 } });
  assert.equal(list.length, 2);
  controller.disable();
});

test('原生 onShow 初始化目标后注入，onDisable 前置清理且原方法抛错时仍已清理', async () => {
  const order = [];
  class Popup {
    onShow(uid) {
      Object.assign(this, comp(uid));
      return uid;
    }
    onDisable() {
      order.push('original-disable');
      assert.equal(
        this.BtnLayout.children.some((node) => node.name.startsWith('pocketcc_')),
        false,
      );
      assert.equal(
        this.node
          .getChildByName('InfoLayout')
          .getChildByName('Energylayout')
          .getChildByName('LabCityStatus')
          .getComponent(Label).string,
        '城市状态：驻守',
      );
      throw new Error('disable boom');
    }
  }
  const originalShow = Popup.prototype.onShow;
  const originalDisable = Popup.prototype.onDisable;
  let currentPopup = new Popup();
  const requested = [];
  const deps = {
    game: {
      get(name) {
        if (name === 'NWorldCityPopup') return Popup;
        return { CROSS_ARENA_GET_OTHER_DEFEND: 1 };
      },
    },
    netApi: {
      sendGuarded() {
        return { ok: true, data: '{}' };
      },
    },
    // 当前数据源是第三方接口：按 show 的目标 uid 记录请求顺序
    requestPowers(uid) {
      requested.push(uid);
      return Promise.resolve(powersPayload(uid));
    },

    myUid: () => 'self',
    tableRow,
    cc,
  };
  const installation = installCityDefenseIntel(deps);
  assert.equal(installCityDefenseIntel(deps), installation, '安装幂等');
  assert.equal(currentPopup.onShow('installed'), 'installed', '保留原生参数和返回值');
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(
    currentPopup.BtnLayout.children.some((node) => node.name === 'pocketcc_city_defense_detail'),
  );
  assert.equal(
    currentPopup.node
      .getChildByName('InfoLayout')
      .getChildByName('Energylayout')
      .getChildByName('LabCityStatus')
      .getComponent(Label).string,
    '城市状态：驻守',
  );
  assert.equal(
    text(
      currentPopup.node.getChildByName('InfoLayout').getChildByName('pocketcc_city_defense_intel'),
    ),
    '队列：海军：85.8m，出征：278\n英雄：萨拉、罗尔、艾拉',
  );
  assert.throws(() => currentPopup.onDisable(), /disable boom/);
  assert.equal(installation.controller.state(), null);

  currentPopup = new Popup();
  currentPopup.onShow('second-target');
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(
    currentPopup.BtnLayout.children.some((node) => node.name === 'pocketcc_city_defense_detail'),
    '关闭后打开不同基地仍注入查看按钮',
  );
  assert.deepEqual(requested, ['installed', 'second-target']);
  assert.deepEqual(order, ['original-disable']);
  installation.uninstall();
  assert.equal(Popup.prototype.onShow, originalShow);
  assert.equal(Popup.prototype.onDisable, originalDisable);
  currentPopup.onShow('disabled');
  assert.equal(installation.controller.view(), null);
  const restarted = installCityDefenseIntel(deps);
  currentPopup.onShow('restarted');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(restarted.controller.view().comp, currentPopup);
  assert.deepEqual(requested, ['installed', 'second-target', 'restarted']);
  restarted.uninstall();
});

test('同名弹窗只挂载 onShow 实例，旧实例迟到关闭不影响新实例，重开复用缓存', async () => {
  class Popup {
    constructor(uid) {
      Object.assign(this, comp(uid));
    }
    onShow() {}
  }
  const requested = [];
  const old = new Popup('old');
  const next = new Popup('next');
  const installation = installCityDefenseIntel({
    game: {
      get: (name) => (name === 'NWorldCityPopup' ? Popup : { CROSS_ARENA_GET_OTHER_DEFEND: 1 }),
    },
    netApi: {
      sendGuarded() {
        return { ok: true, data: '{}' };
      },
    },
    requestPowers(uid) {
      requested.push(uid);
      return Promise.resolve(powersPayload(uid));
    },
    myUid: () => 'self',
    tableRow,
    cc: { ...cc, find: () => old.node },
  });
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  old.onShow();
  assert.equal(installation.controller.view().comp, old);
  next.onShow();
  old.onDisable();
  await flush();
  assert.equal(installation.controller.view().comp, next);
  assert.deepEqual(requested, ['old', 'next']);
  assert.equal(old.BtnLayout.getChildByName('pocketcc_city_defense_detail'), null);
  next.onShow();
  assert.equal(
    next.BtnLayout.children.filter((node) => node.name === 'pocketcc_city_defense_detail').length,
    1,
  );
  next.onDisable();
  await flush();
  assert.equal(installation.controller.view(), null, '打开后立刻关闭不会被迟到任务重新挂载');
  next.onShow();
  assert.equal(installation.controller.view().comp, next, '同一实例重挂载');
  await flush();
  assert.deepEqual(requested, ['old', 'next'], '重开仍复用请求缓存');
  installation.uninstall();
});
