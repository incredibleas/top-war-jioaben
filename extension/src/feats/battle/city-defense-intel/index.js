/**
 * 城堡防守队列情报
 *
 * 数据来源：跨战区演习的“查看他人防守队列”协议。只有满足游戏参赛条件的玩家才有队列；
 * 成功响应中缺少队列属于正常业务状态，展示“暂无队列信息”，不能当成网络或协议错误。
 *
 * 展示方式：摘要使用“城市状态”Label 的克隆节点独立展示；“查看”按钮克隆
 * BtnLayout/BtnAttack 后清除攻击事件、体力布局和本地化组件，再由原生 Layout 排版。点击查看
 * 使用 Shadow DOM 打开第一队详情遮罩，弹窗关闭、目标切换或功能停用时统一销毁插件视图。
 *
 * 并发约束：同 UID 请求在途去重并短时缓存；generation 隔离旧弹窗的迟到响应，避免 A 城数据
 * 写入 B 城。每次打开以 OpenUIEvent 为准，不能只依赖仅在首次实例化时进入的组件 onShow。
 */
import { game } from '../../../core/game.js';
import { gameData, l10n } from '../../../core/game-api.js';
import { netApi } from '../../../core/net.js';
import { eventApi } from '../../../core/event.js';
import { createLog } from '../../../core/log.js';

const log = createLog('CITY_DEFENSE_INTEL');
const CACHE_MS = 30000;
const RETRY_MS = 1000;
const SELF_BTN_TYPE = 1;
const DETAIL_BUTTON_NAME = 'pocketcc_city_defense_detail';
const INTEL_LABEL_NAME = 'pocketcc_city_defense_intel';
const DETAIL_HOST_ID = 'pocketcc-city-defense-detail-host';
const INTEL_LABEL_GAP = 8;
const DETAIL_CSS = `
  *{box-sizing:border-box;}
  .pcd-mask{position:fixed;inset:0;z-index:2147483646;display:grid;place-items:center;padding:24px;
    background:rgba(0,0,0,.52);font:14px/1.4 "Helvetica Neue",Helvetica,"PingFang SC","Microsoft YaHei",Arial,sans-serif;}
  .pcd-panel{width:min(710px,calc(100vw - 48px));min-height:360px;max-height:min(550px,calc(100vh - 48px));
    overflow:hidden;color:#333;border-radius:8px;background:#fff;box-shadow:0 4px 16px rgba(0,0,0,.3);}
  .pcd-head{display:flex;align-items:center;justify-content:space-between;height:58px;padding:0 20px;
    border-bottom:1px solid #e5e8ec;}
  .pcd-title{margin:0;color:#333;font-size:18px;font-weight:600;}
  .pcd-close{padding:6px 12px;color:#666;border:1px solid #d9dde3;border-radius:4px;background:#fff;cursor:pointer;}
  .pcd-close:hover{color:#333;border-color:#b7bdc6;background:#f7f8fa;}
  .pcd-body{max-height:calc(min(550px,100vh - 48px) - 58px);padding:14px 20px 24px;overflow-y:auto;}
  .pcd-row{display:flex;align-items:baseline;min-height:46px;padding:12px 4px;border-bottom:1px dashed #eee;
    font-size:14px;line-height:1.5;}
  .pcd-label{flex:0 0 120px;color:#999;}
  .pcd-value{min-width:0;color:#333;word-break:break-all;}
  @media(max-width:560px){
    .pcd-mask{padding:14px;}.pcd-panel{width:calc(100vw - 28px);min-height:0;max-height:calc(100vh - 28px);}
    .pcd-head{height:52px;padding:0 16px;}.pcd-body{max-height:calc(100vh - 80px);padding:8px 16px 18px;}
    .pcd-row{min-height:44px;padding:11px 2px;}.pcd-label{flex-basis:78px;}
  }
`;

function firstValue(obj, keys) {
  if (!obj) return null;
  for (var i = 0; i < keys.length; i++) {
    var value = obj[keys[i]];
    if (value != null && value !== '') return value;
  }
  return null;
}

/** 从游戏运行时兼容解析不同打包形态下的 RequestId，避免硬编码随版本漂移。 */
export function resolveRequestId(mod) {
  var roots = [
    mod,
    mod && mod.default,
    mod && mod.RequestId,
    mod && mod.default && mod.default.RequestId,
  ];
  for (var i = 0; i < roots.length; i++) {
    var value = roots[i] && roots[i].CROSS_ARENA_GET_OTHER_DEFEND;
    if (typeof value === 'number' || (typeof value === 'string' && value !== '')) return value;
  }
  return null;
}

/**
 * 统一拆解 netApi 返回值及服务端 d 包装层。
 * 返回 null 表示请求/协议异常；返回空数组表示玩家没有跨战区演习防守队列。
 */
export function parseDefenseResponse(ret) {
  if (!ret || ret.ok === false) return null;
  var data = ret.data;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch (e) {
      return null;
    }
  }
  if (data && typeof data.d === 'string') {
    try {
      data = JSON.parse(data.d);
    } catch (e) {
      return null;
    }
  } else if (data && data.d && typeof data.d === 'object') {
    data = data.d;
  }
  var list = data && data.df && data.df.list;
  if (Array.isArray(list)) return list;
  if (data == null) return [];
  if (typeof data === 'object' && Object.keys(data).length === 0) return [];
  if (data.df && data.df.list == null) return [];
  return null;
}

export function formatFullNumber(value) {
  if (value == null || value === '') return '未知';
  var string = typeof value === 'bigint' ? value.toString() : String(value);
  var match = string.match(/^(-?)(\d+)(\.\d+)?$/);
  if (!match) return string;
  return match[1] + match[2].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (match[3] || '');
}

export function formatCompactNumber(value) {
  if (value == null || value === '') return '未知';
  var number = Number(value);
  if (!Number.isFinite(number)) return String(value);
  var units = [
    { size: 1e12, suffix: 'T' },
    { size: 1e9, suffix: 'B' },
    { size: 1e6, suffix: 'M' },
    { size: 1e3, suffix: 'K' },
  ];
  for (var i = 0; i < units.length; i++) {
    if (Math.abs(number) >= units[i].size) {
      var scaled = number / units[i].size;
      var exactTenth = number % (units[i].size / 10) === 0;
      return String(exactTenth ? Number(scaled.toFixed(1)) : Math.round(scaled)) + units[i].suffix;
    }
  }
  return String(number);
}

function armyType(armyId, tableRow) {
  var row = tableRow('ARMY', armyId) || tableRow('army', armyId);
  var type = row && row.type;
  return type === 101 ||
    type === 201 ||
    type === 301 ||
    type === '101' ||
    type === '201' ||
    type === '301'
    ? String(type)
    : '未知';
}

function addDecimal(a, b) {
  try {
    return (BigInt(String(a)) + BigInt(String(b))).toString();
  } catch (e) {
    return String(a);
  }
}

function categoryName(type) {
  return { 101: '陆军', 201: '海军', 301: '空军' }[String(type)] || '未知';
}

function armyUnits(queue) {
  return Array.isArray(queue && queue.armyListNew) ? queue.armyListNew : [];
}

/** 九个上阵位置的士兵总和；extraArmy 不属于用户要求的队列统计口径。 */
export function armyTotalOf(queue) {
  return armyUnits(queue).reduce(function (total, unit) {
    return addDecimal(total, unit.armyNum || 0);
  }, '0');
}

/** 按 ARMY.type 聚合九格士兵数量，以数量最多的 101/201/301 作为主力军种。 */
export function mainArmyOf(queue, tableRow) {
  tableRow = tableRow || l10n.tableRow.bind(l10n);
  var totals = Object.create(null);
  armyUnits(queue).forEach(function (unit) {
    var type = armyType(unit.armyId, tableRow);
    totals[type] = addDecimal(totals[type] || '0', unit.armyNum || 0);
  });
  var best = null;
  Object.keys(totals).forEach(function (type) {
    if (!best || BigInt(totals[type]) > BigInt(best.count)) {
      best = { type: type, count: totals[type] };
    }
  });
  return best;
}

function heroNames(queue, tableRow) {
  tableRow = tableRow || l10n.tableRow.bind(l10n);
  var heroes = Array.isArray(queue && queue.heroList) ? queue.heroList : [];
  return heroes.map(function (hero) {
    var id = typeof hero === 'object' ? firstValue(hero, ['heroId', 'id']) : hero;
    var row = tableRow('HERO', id);
    return row && row.name != null ? l10n.text(String(row.name)) : String(id);
  });
}

function heroText(queue, tableRow) {
  return heroNames(queue, tableRow).join('、') || '无';
}

function describeQueue(queue, tableRow) {
  var main = mainArmyOf(queue, tableRow);
  return (
    (main ? categoryName(main.type) : '未知') +
    '，出征：' +
    formatCompactNumber(armyTotalOf(queue)) +
    '，英雄：' +
    heroText(queue, tableRow)
  );
}

export function describeDefense(list, tableRow) {
  tableRow = tableRow || l10n.tableRow.bind(l10n);
  if (!list.length) return { summary: '暂无队列信息', detail: '暂无队列信息' };
  return {
    summary: describeQueue(list[0], tableRow).replace('，英雄：', '\n英雄：'),
    detail: describeQueue(list[0], tableRow),
  };
}

function textValue(value, fallback) {
  return value == null || value === '' ? fallback : String(value);
}

function playerNameOf(comp) {
  var city = comp && comp.cityInfo;
  var tile = comp && comp.tileInfo;
  var sources = [city, tile && tile.extData, tile];
  for (var i = 0; i < sources.length; i++) {
    var info = sources[i];
    var player = firstValue(info, ['playerInfo', 'player']);
    if (typeof player === 'string') {
      try {
        player = JSON.parse(player);
      } catch (e) {
        player = null;
      }
    }
    var name =
      firstValue(player, ['username', 'name']) || firstValue(info, ['username', 'playerName']);
    if (name != null && name !== '') return String(name);
  }
  return '未知玩家';
}

function allianceIdOf(comp) {
  var info = comp && comp.cityInfo;
  return textValue(firstValue(info, ['aid', 'allianceId']), '无');
}

export function detailRowsOf(comp, list, tableRow) {
  var uid = textValue(uidOf(comp), '未知');
  var rows = [
    { label: '玩家', value: playerNameOf(comp) + '（识别码：' + uid + '）' },
    { label: '联盟ID', value: allianceIdOf(comp) },
  ];
  if (!list.length) {
    rows.push({ label: '出征', value: '暂无队列信息' });
    rows.push({ label: '英雄', value: '无' });
    return rows;
  }
  var queue = list[0];
  var main = mainArmyOf(queue, tableRow || l10n.tableRow.bind(l10n));
  rows.push({
    label: '出征',
    value: formatFullNumber(armyTotalOf(queue)) + '（主力军种：' + categoryName(main.type) + '）',
  });
  rows.push({ label: '英雄', value: heroNames(queue, tableRow).join('、') || '无' });
  return rows;
}

function createDetailModal(rows, doc, onClose) {
  doc = doc || document;
  var old = doc.getElementById && doc.getElementById(DETAIL_HOST_ID);
  if (old && old.remove) old.remove();
  var host = doc.createElement('div');
  host.id = DETAIL_HOST_ID;
  host.style.cssText = 'all:initial;';
  var root = host.attachShadow({ mode: 'open' });
  var style = doc.createElement('style');
  style.textContent = DETAIL_CSS;
  root.appendChild(style);
  var mask = doc.createElement('div');
  mask.className = 'pcd-mask';
  mask.innerHTML =
    '<section class="pcd-panel" role="dialog" aria-modal="true" aria-labelledby="pcd-title">' +
    '<header class="pcd-head"><h1 class="pcd-title" id="pcd-title">信息</h1>' +
    '<button class="pcd-close" type="button">关闭</button></header><div class="pcd-body"></div></section>';
  root.appendChild(mask);
  var body = mask.querySelector('.pcd-body');
  rows.forEach(function (row) {
    var line = doc.createElement('div');
    line.className = 'pcd-row';
    var label = doc.createElement('div');
    label.className = 'pcd-label';
    label.textContent = row.label;
    var value = doc.createElement('div');
    value.className = 'pcd-value';
    value.textContent = row.value;
    line.appendChild(label);
    line.appendChild(value);
    body.appendChild(line);
  });
  function close() {
    if (host.remove) host.remove();
    else if (host.parentNode) host.parentNode.removeChild(host);
    if (onClose) onClose();
  }
  mask.addEventListener('click', close);
  mask.querySelector('.pcd-panel').addEventListener('click', function (event) {
    event.stopPropagation();
  });
  mask.querySelector('.pcd-close').addEventListener('click', close);
  doc.body.appendChild(host);
  mask.querySelector('.pcd-close').focus();
  return { host: host, close: close };
}

export function uidOf(comp) {
  var city = comp && comp.cityInfo;
  var pid = firstValue(city, ['pid']);
  if (pid != null) return String(pid);
  var sources = [city, comp && comp.tileInfo, comp && comp._cityInfo, comp && comp._tileInfo, comp];
  for (var i = 0; i < sources.length; i++) {
    var uid = firstValue(sources[i], ['uid', 'UID', 'playerUid', 'targetUid']);
    if (uid != null) return String(uid);
  }
  return '';
}

function child(node, name) {
  if (!node) return null;
  if (node.getChildByName) return node.getChildByName(name);
  var children = node.children || [];
  for (var i = 0; i < children.length; i++) if (children[i].name === name) return children[i];
  return null;
}

function findNamed(root, name) {
  if (!root) return null;
  if (root.name === name) return root;
  var children = root.children || [];
  for (var i = 0; i < children.length; i++) {
    var found = findNamed(children[i], name);
    if (found) return found;
  }
  return null;
}

function cloneNode(ccApi, template, name) {
  if (!template || !ccApi || typeof ccApi.instantiate !== 'function') return null;
  var node = ccApi.instantiate(template);
  if (!node) return null;
  node.name = name;
  node.active = true;
  return node;
}

function buttonComponent(node, ccApi) {
  return node && node.getComponent && ccApi && ccApi.Button
    ? node.getComponent(ccApi.Button)
    : null;
}

function prepareButton(node, ccApi) {
  if (!node) return;
  if (typeof node.off === 'function') node.off();
  var button = buttonComponent(node, ccApi);
  if (button) button.clickEvents = [];
  var content = child(node, 'New Layout');
  var labelNode = content && child(content, 'New Label');
  if (labelNode && typeof labelNode.removeComponent === 'function') {
    labelNode.removeComponent('LocalComponent');
  }
  var cost = content && child(content, 'New Layout');
  if (cost) content.removeChild(cost);
}

function labelOf(node, ccApi) {
  if (!node || !ccApi || !ccApi.Label) return null;
  var label = node.getComponent && node.getComponent(ccApi.Label);
  if (label) return label;
  var children = node.children || [];
  for (var i = 0; i < children.length; i++) {
    label = labelOf(children[i], ccApi);
    if (label) return label;
  }
  return node.addComponent ? node.addComponent(ccApi.Label) : null;
}

function setText(node, text, ccApi) {
  var label = labelOf(node, ccApi);
  if (label) label.string = text;
}

function findLabelContaining(root, ccApi, text) {
  if (!root || !ccApi || !ccApi.Label) return null;
  var label = root.getComponent && root.getComponent(ccApi.Label);
  if (label && String(label.string || '').indexOf(text) !== -1) return label;
  var children = root.children || [];
  for (var i = 0; i < children.length; i++) {
    var found = findLabelContaining(children[i], ccApi, text);
    if (found) return found;
  }
  return null;
}

function layoutNodeOf(comp) {
  var layout = comp && comp.BtnLayout;
  if (layout && layout.node) layout = layout.node;
  if (layout && typeof layout.addChild === 'function') return layout;
  return findNamed(comp && comp.node, 'BtnLayout');
}

var trackingControls = null;

export function setCityTrackingControls(controls) {
  trackingControls = controls;
  if (installed) installed.controller.refreshTracking();
}

/**
 * 管理单个活动城市弹窗的请求、缓存、节点挂载与还原。
 * deps 可注入游戏 API、Cocos 和时钟，既隔离运行时漂移，也便于测试完整生命周期。
 */
export function createIntelController(deps) {
  var api = deps.netApi;
  var gameApi = deps.game;
  var ccApi = deps.cc || globalThis.cc;
  var mine = deps.myUid || gameData.myUidStr;
  var now = deps.now || Date.now;
  var tableRow = deps.tableRow || l10n.tableRow.bind(l10n);
  var openDetailModal = deps.createDetailModal || createDetailModal;
  var cache = new Map();
  var inFlight = new Map();
  var generation = 0;
  var active = null;
  var view = null;
  var detailModal = null;

  function renderIntel(text) {
    if (!view || !view.intelLabel) return;
    view.intelLabel.string = text;
  }

  function hide(comp) {
    if (comp && active && active.comp !== comp) return;
    generation++;
    active = null;
    if (detailModal) detailModal.close();
    detailModal = null;
    var previous = view;
    view = null;
    if (!previous) return;
    try {
      if (previous.intelNode && previous.intelNode.parent) {
        previous.intelNode.removeFromParent
          ? previous.intelNode.removeFromParent()
          : previous.intelNode.parent.removeChild(previous.intelNode);
      }
      if (previous.intelNode && previous.intelNode.destroy) previous.intelNode.destroy();
    } finally {
      for (var button of [previous.button, previous.trackingButton]) {
        if (!button) continue;
        if (button.parent) {
          button.removeFromParent ? button.removeFromParent() : button.parent.removeChild(button);
        }
        if (button.destroy) button.destroy();
      }
    }
  }

  function showDetail() {
    if (!view || !view.list || detailModal) return;
    detailModal = openDetailModal(
      detailRowsOf(view.comp, view.list, tableRow),
      deps.document,
      function () {
        detailModal = null;
      },
    );
    var button = buttonComponent(view.button, ccApi);
    if (button) button._pressed = false;
  }

  function trackingFor(panel) {
    if (view !== panel || panel.account !== mine() || panel.uid !== uidOf(panel.comp)) return null;
    return deps.trackingControls || trackingControls;
  }

  function refreshTracking() {
    if (!view || !view.trackingButton) return;
    var controls = trackingFor(view);
    var status = controls && controls.status(view.comp);
    setText(view.trackingButton, status ? '停止跟踪' : '跟踪', ccApi);
    var button = buttonComponent(view.trackingButton, ccApi);
    if (button) button.interactable = status != null;
  }

  function mount(comp, uid, gen) {
    var activeMatch = !!(
      active &&
      active.comp === comp &&
      active.uid === uid &&
      generation === gen
    );
    var root = comp && comp.node;
    var layout = layoutNodeOf(comp);
    var buttonTemplate = child(layout, 'BtnAttack');
    if (!activeMatch || !root || !layout || !ccApi || !ccApi.Node) return false;
    var button = cloneNode(ccApi, buttonTemplate, DETAIL_BUTTON_NAME);
    if (!button) return false;
    var statusLabel = findLabelContaining(root, ccApi, '城市状态');
    var statusNode = statusLabel && statusLabel.node;
    var intelNode = cloneNode(ccApi, statusNode, INTEL_LABEL_NAME);
    var intelLabel = labelOf(intelNode, ccApi);
    if (!statusNode || !statusNode.parent || !intelNode || !intelLabel) {
      if (button.destroy) button.destroy();
      if (intelNode && intelNode.destroy) intelNode.destroy();
      return false;
    }
    if (typeof intelNode.removeComponent === 'function')
      intelNode.removeComponent('LocalComponent');
    var lineHeight = Number(
      statusLabel.lineHeight || statusLabel.fontSize || statusNode.height || 20,
    );
    if (!Number.isFinite(lineHeight) || lineHeight <= 0) lineHeight = 20;
    var originalWidth = Number(statusNode.width || 0);
    var availableWidth = Math.max(originalWidth, Number(layout.width || root.width || 0));
    var intelX = Number(statusNode.x || 0);
    var intelY = Number(statusNode.y || 0) - lineHeight - INTEL_LABEL_GAP;
    intelX += Number(statusNode.anchorX || 0) * (availableWidth - originalWidth);
    if (ccApi.v2 && statusNode.parent.convertToWorldSpaceAR && root.convertToNodeSpaceAR) {
      var worldPosition = statusNode.parent.convertToWorldSpaceAR(ccApi.v2(intelX, intelY));
      var localPosition = root.convertToNodeSpaceAR(worldPosition);
      intelX = localPosition.x;
      intelY = localPosition.y;
    }
    intelNode.width = availableWidth;
    if (ccApi.Label && ccApi.Label.Overflow) intelLabel.overflow = ccApi.Label.Overflow.SHRINK;
    if (intelNode.setPosition) intelNode.setPosition(intelX, intelY);
    else {
      intelNode.x = intelX;
      intelNode.y = intelY;
    }
    root.addChild(intelNode);
    prepareButton(button, ccApi);
    var detailButton = buttonComponent(button, ccApi);
    if (detailButton && ccApi.Color) {
      var darkGreen = new ccApi.Color(25, 145, 55, 255);
      detailButton.normalColor = darkGreen;
      (detailButton.target || button).color = darkGreen;
    }
    layout.addChild(button);
    setText(button, '查看', ccApi);
    var trackingButton = cloneNode(ccApi, button, 'pocketcc_city_tracking');
    var touch = ccApi.Node.EventType ? ccApi.Node.EventType.TOUCH_END : 'touchend';
    if (button.on) button.on(touch, showDetail);
    var panel = {
      comp: comp,
      uid: uid,
      account: mine(),
      root: root,
      layout: layout,
      button: button,
      trackingButton: trackingButton,
      statusLabel: statusLabel,
      intelNode: intelNode,
      intelLabel: intelLabel,
      summaryText: '正在加载城防情报…',
      list: null,
    };
    view = panel;
    if (trackingButton) {
      layout.addChild(trackingButton);
      trackingButton.on(touch, function () {
        var controls = trackingFor(panel);
        if (!controls) return;
        controls.toggle(comp);
        refreshTracking();
      });
      refreshTracking();
    }
    renderIntel(view.summaryText);
    return true;
  }

  function update(status, list) {
    if (!view) return;
    if (status === 'success') {
      var described = describeDefense(list, tableRow);
      view.summaryText = described.summary;
      view.list = list;
    } else if (status === 'missing') {
      view.summaryText = '当前版本暂不支持城防情报';
      view.list = null;
    } else {
      view.summaryText = '暂时无法读取城防情报';
      view.list = null;
    }
    renderIntel(view.summaryText);
  }

  function request(uid, comp) {
    var hit = cache.get(uid);
    if (hit && now() - hit.time < CACHE_MS) return Promise.resolve(hit.list);
    if (inFlight.has(uid)) return inFlight.get(uid);
    var cmd = resolveRequestId(gameApi.get('RequestId'));
    if (cmd == null) {
      var unavailable = new Error('CROSS_ARENA_GET_OTHER_DEFEND unavailable');
      unavailable.code = 'REQUEST_ID_MISSING';
      return Promise.reject(unavailable);
    }
    var promise = Promise.resolve()
      .then(function () {
        return api.sendGuarded(cmd, { uid: uid, detail: 1 }, { nativeTarget: comp });
      })
      .then(function (ret) {
        var list = parseDefenseResponse(ret);
        if (!list) throw new Error('invalid defense response');
        cache.set(uid, { time: now(), list: list });
        return list;
      })
      .finally(function () {
        inFlight.delete(uid);
      });
    inFlight.set(uid, promise);
    return promise;
  }

  function show(comp) {
    hide();
    var uid = uidOf(comp);
    if (!uid || Number(comp._btnType) === SELF_BTN_TYPE || uid === String(mine() || '')) {
      return Promise.resolve(null);
    }
    var gen = generation;
    active = { comp: comp, uid: uid };
    mount(comp, uid, gen);
    return request(uid, comp)
      .then(function (list) {
        if (active && active.comp === comp && active.uid === uid && generation === gen) {
          update('success', list);
        }
        return list;
      })
      .catch(function (error) {
        if (active && active.comp === comp && active.uid === uid && generation === gen) {
          update(error && error.code === 'REQUEST_ID_MISSING' ? 'missing' : 'failure');
          if (!error || error.code !== 'REQUEST_ID_MISSING') {
            log.warn('defense request failed. uid=%s', uid, error);
          }
        }
        return null;
      });
  }

  return {
    show: show,
    disable: hide,
    refreshTracking: refreshTracking,
    request: request,
    cache: cache,
    inFlight: inFlight,
    state: function () {
      return active;
    },
    view: function () {
      return view;
    },
  };
}

function wrapBefore(proto, name, before) {
  var hadOwn = Object.prototype.hasOwnProperty.call(proto, name);
  var original = typeof proto[name] === 'function' ? proto[name] : null;
  var wrapper = function () {
    before(this);
    return original ? original.apply(this, arguments) : undefined;
  };
  proto[name] = wrapper;
  return restore(proto, name, hadOwn, original, wrapper);
}

function restore(proto, name, hadOwn, original, wrapper) {
  return function () {
    if (proto[name] !== wrapper) return;
    if (hadOwn) proto[name] = original;
    else delete proto[name];
  };
}

// 同一游戏类原型只安装一次；打开信号走游戏全局事件，关闭清理由组件生命周期兜底。
var installationByPrototype = new WeakMap();
export function installCityDefenseIntel(deps) {
  var mod = deps.game.get('NWorldCityPopup');
  var Klass = mod && (mod.default || mod);
  var events = deps.eventApi || eventApi;
  if (!Klass || !Klass.prototype || !events || typeof events.on !== 'function') return null;
  var existing = installationByPrototype.get(Klass.prototype);
  if (existing) return existing;
  var controller = createIntelController(deps);
  var ccRuntime = deps.cc || globalThis.cc;
  var schedule = deps.setTimeout || globalThis.setTimeout;
  var openToken = 0;
  var alive = true;

  function currentPopup() {
    if (typeof deps.findPopup === 'function') return deps.findPopup();
    if (!ccRuntime || typeof ccRuntime.find !== 'function') return null;
    var node = ccRuntime.find('UICanvas/PopLayer/UIFrameNone/CONTENT/NWorldCityPopup');
    if (!node || typeof node.getComponent !== 'function') return null;
    return node.getComponent(Klass) || node.getComponent('NWorldCityPopup');
  }

  function onOpen(name) {
    if (name !== 'NWorldCityPopup') return;
    var token = ++openToken;
    var attempts = 0;
    function mountWhenReady() {
      if (!alive || token !== openToken) return;
      var comp = currentPopup();
      if (comp) {
        controller.show(comp);
        return;
      }
      attempts++;
      if (attempts < 20) schedule(mountWhenReady, 50);
      else log.warn('NWorldCityPopup node was not ready after OpenUIEvent.');
    }
    schedule(mountWhenReady, 50);
  }

  var offOpen = events.on('OpenUIEvent', onOpen);
  var restores = [
    wrapBefore(Klass.prototype, 'onDisable', function (comp) {
      openToken++;
      controller.disable(comp);
    }),
  ];
  var installation = {
    controller: controller,
    uninstall: function () {
      alive = false;
      openToken++;
      if (typeof offOpen === 'function') offOpen();
      controller.disable();
      restores.forEach(function (restoreFn) {
        restoreFn();
      });
      if (installationByPrototype.get(Klass.prototype) === installation) {
        installationByPrototype.delete(Klass.prototype);
      }
    },
  };
  installationByPrototype.set(Klass.prototype, installation);
  return installation;
}

var installed = null;
var retry = setInterval(function () {
  if (installed || !netApi) return;
  if (typeof netApi.install === 'function' && !netApi.install()) return;
  installed = installCityDefenseIntel({ game: game, netApi: netApi });
  if (installed) clearInterval(retry);
}, RETRY_MS);
if (retry && typeof retry.unref === 'function') retry.unref();
