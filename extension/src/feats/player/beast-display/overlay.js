// 仅从当前可见卡片和本地控制器取值。背包复用节点时不能沿用上一次的兽或按物种匹配。
const colors = { 陆: '#76FF83', 海: '#67C6FF', 空: '#FFA347', 全: '#DE98FF' };
const stats = [
  [/受到.*伤害.*降低|伤害减免|减伤|伤害降低|伤害减免率/, '减伤', '减'],
  [/伤害加深|增伤|伤害增加|伤害提升|伤害加成|造成.*伤害/, '增伤', '增'],
  [/生命|血量/, '生命', '生'],
  [/攻击/, '攻击', '攻'],
  [/防御/, '防御', '防'],
];

function attribute(id, l10n) {
  const row = l10n.tableRow('effect_buff', id);
  const key = row?.string;
  if (!key) return null;
  const text = l10n.text(key).replace(/<[^>]*>/g, '');
  const army = text.match(
    /陆军|海军|空军|全军|全部单位|所有兵种|全部兵种|所有部队|全兵种|全体部队/,
  )?.[0];
  const stat = stats.find(([pattern]) => pattern.test(text));
  const expedition = text.includes('出征') ? text.replace('全部单位', '全军').trim() : '';
  if (!army || !stat) return expedition ? { expedition } : null;
  const prefix = army.endsWith('军') ? army[0] : '全';
  const full = prefix + '军' + stat[1];
  const condition = text.match(/^(进攻时|防守时|防御时)/)?.[0] || '';
  const fieldName = condition + full + (text.includes('防御能力提升') ? '能力提升' : '');
  return {
    full,
    short: prefix + stat[2],
    color: colors[prefix],
    fieldName,
    unit: row.value_type,
    expedition,
  };
}

function lookup(ctrl, value) {
  if (value == null || (typeof value === 'number' && !Number.isSafeInteger(value))) return;
  const id = String(value);
  if (!/^[1-9]\d*$/.test(id)) return;
  const row = ctrl._beastMapData?.get(id) ?? ctrl._beastData?.find((b) => b.strId === id);
  if (row && String(row.strId) === id) return row.data;
}

function label(cc, parent, text, color, x, y, size, outlined = true) {
  const node = new cc.Node('BeastText');
  node.setPosition(x, y);
  node.color = new cc.Color().fromHEX(color);
  const font = node.addComponent(cc.Label);
  font.fontSize = size;
  font.lineHeight = size + 3;
  font.string = text;
  if (outlined) {
    const outline = node.addComponent(cc.LabelOutline);
    outline.color = cc.Color.BLACK;
    outline.width = 2;
  } else font.isBold = true;
  parent.addChild(node);
}

function remove(node) {
  if (node?.isValid) {
    node.active = false;
    node.destroy();
  }
}

export function createDisplay(cc, config, controller, l10n) {
  const layers = new Map();
  const attrs = new Map();
  function resolve(id) {
    if (!id) return null;
    if (!attrs.has(id)) {
      const value = attribute(id, l10n);
      if (value) attrs.set(id, value);
      return value;
    }
    return attrs.get(id);
  }

  function drawField(host, data, cfg, ctrl) {
    const { cfgId, potential, star, level, mainBuff, baseBuff = [] } = data;
    if (!star || !cfgId || potential == null || (!cfg.main && !cfg.sub)) return;
    const scale = Math.abs(host.parent.scaleX * host.scaleX) || 1;
    const key = [
      cfgId,
      potential,
      star,
      level,
      mainBuff,
      ...baseBuff,
      cfg.main,
      cfg.sub,
      scale,
    ].join('|');
    const old = layers.get(host);
    if (old?.key === key && old.node.isValid && (!old.retry || Date.now() < old.retry)) {
      old.visible = true;
      return;
    }
    const lines = [];
    const ink = { 陆: '#176C24', 海: '#155DA7', 空: '#A74805', 全: '#201B19' };
    let complete = true;
    // 槽位的 _beastAttr 为领域强化，不是宠物四条属性。原生方法内部已经计算资质系数。
    for (const [i, id] of [mainBuff, ...baseBuff.slice(0, 3)].entries()) {
      if (!id || !(i ? cfg.sub : cfg.main)) continue;
      const attr = resolve(id);
      if (!attr || attr.unit !== 10000) {
        complete = false;
        continue;
      }
      const value = i
        ? ctrl.getBaseAttrValue?.(id, cfgId, potential, star, level)
        : ctrl.getMainAttrValue?.(id, cfgId, potential, star);
      if (!Number.isFinite(value)) {
        complete = false;
        continue;
      }
      const percent = Math.round(value * 10) / 1000;
      lines.push({
        text: `${attr.fieldName} ${value >= 0 ? '+' : ''}${percent}%`,
        color: ink[attr.full[0]],
      });
    }
    if (!lines.length) return;
    remove(old?.node);
    const node = new cc.Node('PocketCCBeastDisplay');
    node.zIndex = 1000;
    // 消除外围槽位的缩放，底板上边缘固定在模型脚下。
    node.scale = 1 / scale;
    const height = 8 + lines.length * 19;
    const width =
      Math.max(...lines.map(({ text }) => text.replace(/[^\x00-\xff]/g, 'xx').length)) * 8.5 + 14;
    node.setPosition(
      (0.5 - host.anchorX) * host.width,
      -host.anchorY * host.height - height / (2 * scale),
    );
    const bg = node.addComponent(cc.Graphics);
    bg.fillColor = new cc.Color(255, 248, 229, 206);
    bg.roundRect(-width / 2, -height / 2, width, height, 5);
    bg.fill();
    lines.forEach(({ text, color }, i) => {
      label(cc, node, text, color, 0, ((lines.length - 1) / 2 - i) * 19, 16, false);
    });
    host.addChild(node);
    layers.set(host, { key, retry: complete ? 0 : Date.now() + 2000, node, visible: true });
  }

  function drawBag(host, data, cfg, ctrl, id) {
    // 筛选只看实际主属性，关闭主属性文字不影响资质和副属性的显示资格。
    const attr = resolve(data.mainBuff);
    const name =
      attr?.expedition || (/^[陆海空全]军(增伤|减伤|防御)$/.test(attr?.full) ? attr.full : '');
    if (!name && !ctrl._beast2filed?.has(String(id))) return;
    const main = cfg.main && name;
    const sub = cfg.sub
      ? (data.baseBuff || [])
          .slice(0, 3)
          .map(resolve)
          .filter((a) => a?.short)
      : [];
    const potential = cfg.potential && data.potential != null ? '资' + data.potential : '';
    if (!potential && !main && !sub.length) return;
    const key = [potential, main, ...sub.map((a) => a.short)].join('|');
    const old = layers.get(host);
    if (old?.key === key && old.node.isValid) {
      old.visible = true;
      return;
    }
    remove(old?.node);
    // 普通 Node + Label 不注册触摸事件，沿用原生滚动遮罩和坐标变换。
    const node = new cc.Node('PocketCCBeastDisplay');
    node.zIndex = 1000;
    node.setPosition((0.5 - host.anchorX) * host.width, (0.5 - host.anchorY) * host.height);
    if (potential) label(cc, node, potential, '#FFDE67', 0, 91, 20);
    if (main) {
      const ink = { 陆: '#176C24', 海: '#155DA7', 空: '#A74805', 全: '#773598' };
      const bg = node.addComponent(cc.Graphics);
      bg.fillColor = new cc.Color(255, 255, 255, 192);
      const width = Math.min(132, Math.max(100, main.length * 20 + 12));
      bg.roundRect(-width / 2, 0, width, 32, 9);
      bg.fill();
      const size = Math.min(20, Math.floor((width - 12) / main.length));
      label(cc, node, main, ink[main.match(/[陆海空全]军/)?.[0][0]] || ink.全, 0, 16, size, false);
    }
    sub.forEach((a, i) => {
      const x = (i - (sub.length - 1) / 2) * 46;
      if (i) label(cc, node, '·', '#FFFFFF', x - 23, -20, 17);
      label(cc, node, a.short, a.color, x, -20, 18);
    });
    host.addChild(node);
    layers.set(host, { key, node, visible: true });
  }

  function refresh() {
    const cfg = config();
    const pop = cc.find('UICanvas/PopLayer');
    for (const item of layers.values()) item.visible = false;
    for (const frame of pop?.children || []) {
      if (!frame.activeInHierarchy) continue;
      const content = frame.getChildByName('CONTENT');
      if (!content) continue;
      const bag = cfg.bag && content.getChildByName('EnigmaBeastListPanel');
      const field = cfg.field && content.getChildByName('EnigmaBeastFieldMainPanel');
      if (!bag?.activeInHierarchy && !field?.activeInHierarchy) continue;
      const ctrl = controller();
      if (!ctrl) continue;
      if (bag?.activeInHierarchy) {
        const list = cc.find('ScrollView/view/content', bag);
        for (const cell of list?.children || []) {
          // 一行可复用多张同名卡片，按组件取值，不能只取首个同名节点。
          for (const host of cell.children) {
            if (!host.activeInHierarchy) continue;
            const item = host.getComponent('EnigmaBeastItem');
            if (!item) continue;
            const data = lookup(ctrl, item._strId);
            if (data) drawBag(host, data, cfg, ctrl, item._strId);
          }
        }
      }
      if (field?.activeInHierarchy) {
        for (const layout of field.getChildByName('filedContent')?.children || []) {
          if (!layout.activeInHierarchy) continue;
          for (const slot of layout.children) {
            const host = slot.getChildByName('EnigmaBeastFieldHole');
            if (!host?.activeInHierarchy) continue;
            const item = host.getComponent('EnigmaBeastHoleItem');
            if (!item?._hole || item._isOtherData || item._hole.isOther) continue;
            const data = lookup(ctrl, item._hole.beastId);
            if (data) drawField(host, data, cfg, ctrl);
          }
        }
      }
    }
    for (const [host, item] of layers) {
      if (!item.visible) {
        remove(item.node);
        layers.delete(host);
      }
    }
  }

  return {
    start() {
      cc.director.on(cc.Director.EVENT_AFTER_UPDATE, refresh);
    },
    stop() {
      cc.director.off(cc.Director.EVENT_AFTER_UPDATE, refresh);
      for (const item of layers.values()) remove(item.node);
      layers.clear();
      attrs.clear();
    },
  };
}
