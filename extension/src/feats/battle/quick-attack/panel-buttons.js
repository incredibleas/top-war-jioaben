const NODE_PREFIX = 'pocketcc_quick_attack_';
const LABELS = ['快攻1', '快攻2', '快攻3', '一键三连'];

function child(node, name) {
  if (!node) return null;
  if (node.getChildByName) return node.getChildByName(name);
  var children = node.children || [];
  for (var i = 0; i < children.length; i++) if (children[i].name === name) return children[i];
  return null;
}

function buttonOf(node, ccApi) {
  return node && node.getComponent && ccApi && ccApi.Button
    ? node.getComponent(ccApi.Button)
    : null;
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
  return null;
}

function prepare(node, ccApi, index) {
  if (typeof node.off === 'function') node.off();
  var button = buttonOf(node, ccApi);
  if (button) button.clickEvents = [];
  var content = child(node, 'New Layout');
  var labelNode = content && child(content, 'New Label');
  if (labelNode && typeof labelNode.removeComponent === 'function') {
    labelNode.removeComponent('LocalComponent');
  }
  // 单次快攻保留原生消耗；一键三连由三波分别结算，避免显示一个容易误解的单波数字。
  if (index === 3) {
    var cost = content && child(content, 'New Layout');
    if (cost && content.removeChild) content.removeChild(cost);
  }
}

function removeNode(node) {
  if (!node) return;
  if (node.parent) {
    if (node.removeFromParent) node.removeFromParent();
    else if (node.parent.removeChild) node.parent.removeChild(node);
  }
  if (node.destroy) node.destroy();
}

/** 管理目标弹窗上的四个快捷出兵按钮，只销毁自身前缀节点。 */
export function createPanelButtonsController(deps) {
  deps = deps || {};
  var ccApi = deps.cc || globalThis.cc;
  var onAction = deps.onAction || function () {};
  var view = null;
  var busy = false;

  function hide(comp) {
    if (comp && view && view.comp !== comp) return;
    var old = view;
    view = null;
    if (!old) return;
    old.nodes.forEach(removeNode);
  }

  function setBusy(value) {
    busy = !!value;
    if (!view) return;
    view.buttons.forEach(function (button) {
      if (button) button.interactable = !busy;
    });
  }

  function show(comp, layout, template) {
    hide();
    if (!comp || !layout || !template || !ccApi || typeof ccApi.instantiate !== 'function')
      return false;
    var nodes = [];
    var buttons = [];
    for (var i = 0; i < LABELS.length; i++) {
      var node = ccApi.instantiate(template);
      if (!node) {
        nodes.forEach(removeNode);
        return false;
      }
      node.name = NODE_PREFIX + (i + 1);
      node.active = true;
      prepare(node, ccApi, i);
      var label = labelOf(node, ccApi);
      if (label) label.string = LABELS[i];
      var button = buttonOf(node, ccApi);
      if (button) button.interactable = !busy;
      buttons.push(button);
      (function (index, targetNode) {
        var touch =
          ccApi.Node && ccApi.Node.EventType ? ccApi.Node.EventType.TOUCH_END : 'touchend';
        if (targetNode.on)
          targetNode.on(touch, function () {
            if (!busy) onAction(index);
          });
      })(i, node);
      layout.addChild(node);
      nodes.push(node);
    }
    view = { comp: comp, layout: layout, nodes: nodes, buttons: buttons };
    return true;
  }

  return {
    show: show,
    hide: hide,
    setBusy: setBusy,
    isMounted: function (comp) {
      return !!(view && (!comp || view.comp === comp));
    },
  };
}
