/**
 * 快捷战斗面板受限诊断 v3（控制台整段粘贴；默认只读）。
 *
 * 用途：核对快捷键链路，并受限采集旧版 WorldSitePanelV4、新版 WorldRuinedbuildPanel、
 *   NWorldCityPopup 与已由游戏原生“攻击”按钮打开的 BattleEmPanel 结构。
 *   默认不调用面板动作；只有显式执行 window.__runQaAutoProbe() 才会调用一次
 *   QuickArmyEnterBtn.onClick()，且绝不调用 StartFight()。
 *
 * 用法（顺序很重要）：
 *   1) 游戏里点开敌方玩家城并用原生“攻击”按钮进入编队面板，但不要点出征；
 *   2) Console 上下文 = top，整段粘贴，先检查 window.__qaCheck.nativeAuto.ready===true；
 *   3) 仅在确认目标正确后执行一次 await window.__runQaAutoProbe()；
 *   4) 输出挂在 window.__qaCheck，可 copy(JSON.stringify(__qaCheck, null, 2)) 回贴。
 *
 * 判读：先看 out.verdict，再看 nativeAuto 的 before/after/network。探针会观察 1500ms 后恢复网络
 * 计数包装；它只计数、不拦截请求。getEventListeners 仅 DevTools console 可用。
 */
/* global __PCC_VERSION__, getEventListeners */
(() => {
  const P = window.pocketcc;
  if (!P || !P.worldState || !P.worldSignals || !P.reactor || !P.game) {
    console.log(
      '[qa-check] window.pocketcc 未就绪：确认 Console 上下文选 top、扩展 remote world 已注入（面板能打开即满足）、已登录',
    );
    return;
  }

  const safe = (fn, tag) => {
    try {
      return { ok: true, v: fn() };
    } catch (e) {
      return { ok: false, err: (tag ? tag + ': ' : '') + (e && e.message ? e.message : String(e)) };
    }
  };
  const val = (r, dflt) => (r && r.ok ? r.v : dflt);
  const typeName = (value) => {
    if (value == null) return String(value);
    const ctor = value.constructor;
    return (ctor && ctor.name) || typeof value;
  };
  const shallowScalars = (value, limit) => {
    const result = {};
    if (!value || (typeof value !== 'object' && typeof value !== 'function')) return result;
    const keys = Object.keys(value).slice(0, limit || 40);
    for (const key of keys) {
      const r = safe(() => value[key], 'field(' + key + ')');
      if (!r.ok) result[key] = 'THREW(' + r.err + ')';
      else if (r.v == null || ['string', 'number', 'boolean'].includes(typeof r.v))
        result[key] = r.v;
      else result[key] = '[' + typeName(r.v) + ']';
    }
    return result;
  };
  const nodePath = (node) => {
    const parts = [];
    let cursor = node;
    while (cursor && parts.length < 16) {
      parts.unshift(cursor.name || '?');
      cursor = cursor.parent;
    }
    return parts.join('/');
  };
  const arrayShape = (value) => {
    if (!Array.isArray(value)) return null;
    return {
      length: value.length,
      items: value.slice(0, 12).map((item) => ({
        type: typeName(item),
        fields: shallowScalars(item, 20),
      })),
    };
  };
  const battleSnapshot = (comp) => {
    if (!comp) return null;
    const data = comp.CurBattleData || comp.curBattleData || comp._battleData || comp.BattleData;
    const result = {
      componentType: typeName(comp),
      nodePath: nodePath(comp.node),
      componentFields: shallowScalars(comp, 80),
      battleDataType: typeName(data),
      battleDataFields: shallowScalars(data, 80),
      arrays: {},
    };
    if (data && typeof data === 'object') {
      for (const key of Object.keys(data).slice(0, 80)) {
        const shape = arrayShape(data[key]);
        if (shape) result.arrays[key] = shape;
      }
    }
    return result;
  };

  const out = {
    at: new Date().toISOString(),
    href: location.href,
    runtime: null,
    world: null,
    signals: null,
    reactor: null,
    panel: null,
    ruinedPanel: null,
    nativeAuto: null,
    keydown: null,
    config: null,
    verdict: [],
  };

  // ── 1) 运行时版本：跑的到底是不是「kinds 已放行 csb」的新代码 ─────────────────
  const specs = val(
    safe(() => P.reactor.list(), 'reactor.list'),
    [],
  );
  const qa = (specs || []).find((s) => s && s.id === 'quickAttack') || null;
  out.runtime = {
    quickAttackRegistered: !!qa,
    kinds: qa && Array.isArray(qa.kinds) ? qa.kinds.slice() : null,
    kindsHasCsb: !!(qa && Array.isArray(qa.kinds) && qa.kinds.indexOf('csb') !== -1),
    places: qa && Array.isArray(qa.places) ? qa.places.slice() : null,
    version: typeof __PCC_VERSION__ !== 'undefined' ? __PCC_VERSION__ : null,
  };

  // ── 2) 世界态：kindOf 是否落 csb ─────────────────────────────────────────────
  const snap = val(
    safe(() => P.worldState.refresh(), 'worldState.refresh'),
    null,
  );
  out.world = snap
    ? {
        kind: snap.kind,
        place: snap.place,
        phase: snap.phase,
        gen: snap.gen,
        reason: snap.reason,
        crossMap: snap.crossMap,
        watching: snap.watching,
        ready: snap.ready,
      }
    : { error: 'refresh failed' };

  const S = P.worldSignals;
  const sigNames = [
    'crossLogin',
    'serverId',
    'originServerId',
    'serverState',
    'serverStateName',
    'fightServerId',
    'crossFightZone',
    'crossBattle',
    'mapType',
    'mapTypeName',
    'sceneName',
    'sceneSemantic',
  ];
  out.signals = {};
  for (const n of sigNames) {
    const r = safe(() => S[n](), n);
    out.signals[n] = r.ok ? r.v : 'THREW(' + r.err + ')';
  }

  // ── 3) reactor 活跃：quickAttack 是否 running（pause 时面板不登记、按键全静默）────
  out.reactor = {};
  for (const id of ['quickAttack', 'autoDefense', 'quickRepair', 'imperialDecree']) {
    const r = safe(() => P.reactor.isRunning(id), 'isRunning(' + id + ')');
    out.reactor[id] = r.ok ? r.v : 'THREW(' + r.err + ')';
  }

  // ── 4) 面板类解析 + onShow 包装痕迹（启发式，仅辅助）─────────────────────────
  const mod = val(
    safe(() => P.game.get('WorldSitePanelV4'), 'game.get(WorldSitePanelV4)'),
    null,
  );
  // quick-attack 的 hookSpec 只认 mod.default（游戏模块为 ES 命名空间导出）；这里同步核对形状，避免「类在但取不到」
  const modKeys = mod && typeof mod === 'object' ? Object.keys(mod).slice(0, 12) : null;
  const Klass = (mod && mod.default) || null;
  let onShowSrc = '';
  if (Klass && Klass.prototype && typeof Klass.prototype.onShow === 'function') {
    onShowSrc = String(Klass.prototype.onShow);
  }
  out.panel = {
    moduleKeys: modKeys,
    defaultFound: !!Klass,
    // wrapper 由 wrapProto 生成，压缩后仍保留显式 apply(this, arguments) 调用
    onShowWrappedHint: /apply\(this,\s*arguments\)/.test(onShowSrc),
    onShowSourceHead: onShowSrc ? onShowSrc.slice(0, 120) : null,
  };

  // 新版遗迹只做结构采集：不调用方法、不展开完整对象、不发包。
  const ruinedMod = val(
    safe(() => P.game.get('WorldRuinedbuildPanel'), 'game.get(WorldRuinedbuildPanel)'),
    null,
  );
  const RuinedKlass =
    (ruinedMod && ruinedMod.default) ||
    (typeof ruinedMod === 'function' ? ruinedMod : null) ||
    (ruinedMod && ruinedMod.WorldRuinedbuildPanel) ||
    null;
  const ruinedProto = RuinedKlass && RuinedKlass.prototype;
  out.ruinedPanel = {
    moduleType: typeName(ruinedMod),
    moduleKeys:
      ruinedMod && typeof ruinedMod === 'object' ? Object.keys(ruinedMod).slice(0, 20) : null,
    classFound: !!RuinedKlass,
    className: RuinedKlass ? RuinedKlass.name || null : null,
    prototypeMethods: ruinedProto
      ? Object.getOwnPropertyNames(ruinedProto)
          .filter((key) => {
            const descriptor = Object.getOwnPropertyDescriptor(ruinedProto, key);
            return !!descriptor && typeof descriptor.value === 'function';
          })
          .slice(0, 40)
      : [],
    lifecycle: ruinedProto
      ? {
          onShow: typeof ruinedProto.onShow === 'function',
          onDisable: typeof ruinedProto.onDisable === 'function',
          onDestroy: typeof ruinedProto.onDestroy === 'function',
        }
      : null,
    instances: [],
  };

  // ── 5) 按键监听：监听在 feat 运行期常驻（window 捕获，run 挂 / pause 摘）；老版本曾挂 document，两处都收
  // 识别特征：onKeyDown 源码里独有的日志字面量（压缩后字符串保留）。
  const keyMark = 'attack blocked by panel gate';
  const kd = { available: false, listeners: [] };
  try {
    if (typeof getEventListeners === 'function') {
      kd.available = true;
      const collect = (target, name) => {
        const ls = getEventListeners(target).keydown || [];
        return ls.map((l) => {
          const src = String(l.listener || '');
          return {
            target: name,
            capture: !!l.useCapture,
            quickAttack: src.indexOf(keyMark) !== -1,
            head: src.slice(0, 80),
          };
        });
      };
      kd.listeners = collect(window, 'window').concat(collect(document, 'document'));
    }
  } catch (e) {
    kd.error = '' + e;
  }
  kd.quickAttackAttached = kd.listeners.some((l) => l.quickAttack);
  out.keydown = kd;

  // ── 6) 面板实例检测（cc 场景树，只读）：面板是否在场、_siteData 是否有坐标、onShow 是否走包装
  // 组件引用只留 IIFE 局部变量（cc 组件带循环引用，绝不能进 JSON 输出）。
  const stage = { sceneName: null, panels: [], activeSite: null, cities: [], err: '' };
  let stageComp = null;
  let stageSite = null;
  let battlePanelComp = null;
  let quickArmyComp = null;
  try {
    const scene = cc && cc.director && cc.director.getScene ? cc.director.getScene() : null;
    stage.sceneName = scene ? scene.name : null;
    const stack = scene ? [scene] : [];
    while (stack.length) {
      const n = stack.pop();
      const comps =
        n._components || (typeof n.getComponents === 'function' ? n.getComponents() : []);
      for (let i = 0; i < comps.length; i++) {
        const c = comps[i];
        if (!c) continue;
        const ctorName = c.constructor && c.constructor.name ? c.constructor.name : '';
        const active = !!(n && n.activeInHierarchy);
        if (active && !battlePanelComp && typeof c.StartFight === 'function') {
          battlePanelComp = c;
        }
        if (
          active &&
          !quickArmyComp &&
          typeof c.onClick === 'function' &&
          /QuickArmyEnterBtn/i.test(((n && n.name) || '') + ' ' + ctorName)
        ) {
          quickArmyComp = c;
        }
        if (active && /NWorldCityPopup/i.test((n && n.name) || '')) {
          stage.cities.push({
            componentType: ctorName || typeName(c),
            nodePath: nodePath(n),
            fields: shallowScalars(c, 60),
          });
        }
        const isRuined =
          (RuinedKlass && c instanceof RuinedKlass) || /WorldRuinedbuildPanel/i.test(ctorName);
        if (isRuined && out.ruinedPanel.instances.length < 4) {
          const buttons = [];
          const nodes = [n];
          while (nodes.length && buttons.length < 30) {
            const candidate = nodes.pop();
            if (
              /btn|attack|fight|march|army|reinforce|go|出征|攻击|增援/i.test(candidate.name || '')
            ) {
              const candidateComps =
                candidate._components ||
                (typeof candidate.getComponents === 'function' ? candidate.getComponents() : []);
              const buttonComp = candidateComps.find(
                (item) => item && item.constructor && /Button/i.test(item.constructor.name || ''),
              );
              buttons.push({
                path: nodePath(candidate),
                active: !!candidate.active,
                activeInHierarchy: !!candidate.activeInHierarchy,
                componentTypes: candidateComps.map(typeName).slice(0, 8),
                interactable:
                  buttonComp && typeof buttonComp.interactable === 'boolean'
                    ? buttonComp.interactable
                    : null,
              });
            }
            const candidateChildren = candidate.children || [];
            for (let j = 0; j < candidateChildren.length; j++) nodes.push(candidateChildren[j]);
          }
          out.ruinedPanel.instances.push({
            className: ctorName || typeName(c),
            nodePath: nodePath(n),
            active: !!n.activeInHierarchy,
            fields: shallowScalars(c, 60),
            buttons,
          });
        }
        const sd = c._siteData || c.SiteData;
        if (!sd) continue;
        const rec = {
          node: n.name,
          active: !!n.activeInHierarchy,
          viewType: c._ViewType != null ? c._ViewType : null,
          x: sd.X != null ? sd.X : null,
          y: sd.Y != null ? sd.Y : null,
          pointId: sd.PointId != null ? sd.PointId : null,
          state: sd.State,
          csbopt: sd.Csbopt,
          ownerAid: sd.Owner ? sd.Owner.Aid : null,
          initParams: c._initParams
            ? { siteId: c._initParams.siteId, serverId: c._initParams.serverId }
            : null,
          onShowIsProtoWrapped: !!(Klass && c.onShow === Klass.prototype.onShow),
        };
        if (stage.panels.length < 8) stage.panels.push(rec);
        if (!stage.activeSite && rec.active && rec.viewType == null) {
          stage.activeSite = rec;
          stageComp = c;
          stageSite = sd;
        }
      }
      const ch = n.children || [];
      for (let i = 0; i < ch.length; i++) stack.push(ch[i]);
    }
  } catch (e) {
    stage.err = '' + e;
  }
  out.stage = stage;

  // ── 6.1) 原生一键上阵受限探针：默认只登记，显式调用时只执行一次 onClick ──────────
  out.nativeAuto = {
    ready: !!(battlePanelComp && quickArmyComp),
    battlePanel: battlePanelComp
      ? {
          type: typeName(battlePanelComp),
          nodePath: nodePath(battlePanelComp.node),
          startFightPresent: typeof battlePanelComp.StartFight === 'function',
          startFightSourceHead:
            typeof battlePanelComp.StartFight === 'function'
              ? String(battlePanelComp.StartFight).slice(0, 160)
              : null,
        }
      : null,
    quickArmyButton: quickArmyComp
      ? {
          type: typeName(quickArmyComp),
          nodePath: nodePath(quickArmyComp.node),
          fields: shallowScalars(quickArmyComp, 50),
          onClickSourceHead: String(quickArmyComp.onClick).slice(0, 160),
        }
      : null,
    invoked: false,
    before: battleSnapshot(battlePanelComp),
    after: null,
    network: null,
    error: null,
  };

  window.__runQaAutoProbe = async () => {
    const result = out.nativeAuto;
    if (!result.ready) throw new Error('未找到活动 BattleEmPanel 或 QuickArmyEnterBtn');
    if (result.invoked) throw new Error('本页受限探针已执行过一次，拒绝重复调用');
    if (!battlePanelComp.node || !battlePanelComp.node.activeInHierarchy)
      throw new Error('BattleEmPanel 已关闭，拒绝调用');
    if (!quickArmyComp.node || !quickArmyComp.node.activeInHierarchy)
      throw new Error('QuickArmyEnterBtn 不可见，拒绝调用');

    result.invoked = true;
    result.before = battleSnapshot(battlePanelComp);
    const network = { total: 0, events: [] };
    const record = (kind, payload) => {
      network.total += 1;
      if (network.events.length < 20) {
        network.events.push({
          at: Date.now(),
          kind,
          payloadType: typeName(payload),
          byteLength:
            payload && typeof payload.byteLength === 'number'
              ? payload.byteLength
              : typeof payload === 'string'
                ? payload.length
                : null,
        });
      }
    };
    const wsProto = window.WebSocket && window.WebSocket.prototype;
    const xhrProto = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
    const originalWsSend = wsProto && wsProto.send;
    const originalXhrSend = xhrProto && xhrProto.send;
    const originalFetch = window.fetch;
    try {
      if (wsProto && typeof originalWsSend === 'function') {
        wsProto.send = function (payload) {
          record('websocket', payload);
          return originalWsSend.apply(this, arguments);
        };
      }
      if (xhrProto && typeof originalXhrSend === 'function') {
        xhrProto.send = function (payload) {
          record('xhr', payload);
          return originalXhrSend.apply(this, arguments);
        };
      }
      if (typeof originalFetch === 'function') {
        window.fetch = function (input) {
          record('fetch', input);
          return originalFetch.apply(this, arguments);
        };
      }
      quickArmyComp.onClick();
      await new Promise((resolve) => setTimeout(resolve, 1500));
    } catch (e) {
      result.error = e && e.message ? e.message : String(e);
    } finally {
      if (wsProto && originalWsSend) wsProto.send = originalWsSend;
      if (xhrProto && originalXhrSend) xhrProto.send = originalXhrSend;
      if (originalFetch) window.fetch = originalFetch;
    }
    result.after = battleSnapshot(battlePanelComp);
    result.network = network;
    console.log('[qa-auto-probe] ' + JSON.stringify(result, null, 2));
    return result;
  };

  // ── 6.2) 前置闸预判：用面板块直接复算 siteGate（等价于按键那一刻的拦截面）──────
  const gateSim = {
    inAlliance: null,
    allianceAid: null,
    battleOfRelics: null,
    mine: null,
    block: null,
  };
  try {
    if (stageSite && stageComp) {
      const dc = P.game.get('DataCenter');
      const ud = dc && dc.DATA ? dc.DATA.UserData : null;
      const al = ud && ud.Alliance;
      if (ud) {
        try {
          gateSim.inAlliance =
            al && typeof al.isInAlliance === 'function' ? !!al.isInAlliance() : null;
        } catch (e) {
          gateSim.inAlliance = 'THREW';
        }
        gateSim.allianceAid = al ? al.Aid : null;
        try {
          gateSim.battleOfRelics = P.gameApi.gameData.functionOnValue('Battle_of_relics');
        } catch (e) {
          gateSim.battleOfRelics = 'THREW';
        }
        const mine =
          gateSim.inAlliance === true &&
          stageSite.Owner &&
          String(stageSite.Owner.Aid) === String(al.Aid);
        gateSim.mine = !!mine;
        if (gateSim.inAlliance === false) gateSim.block = 'not-in-alliance';
        else if (mine && gateSim.battleOfRelics === false && stageSite.State !== 1)
          gateSim.block = 'relics-off-not-fight';
        else if (
          !mine &&
          stageSite.State === 2 &&
          stageSite.Owner &&
          String(stageSite.Owner.Aid) !== String(al.Aid)
        )
          gateSim.block = 'peace-not-ours';
      }
    }
  } catch (e) {
    gateSim.error = '' + e;
  }
  out.gateSim = gateSim;

  // ── 7) 配置：功能开关（defaults.enabled=false，用户需在面板里打开）──────────────
  const finish = () => {
    // ── 结论：按链路顺序给唯一断点结论 ──────────────────────────────────────
    const v = out.verdict;
    if (!out.runtime.kindsHasCsb) {
      v.push('① 运行的是旧代码（quickAttack.kinds 不含 csb）→ 重载扩展 + 刷新游戏页，两者缺一不可');
    }
    if (out.world.kind !== 'csb') {
      v.push(
        '② 世界态未落 csb（kind=' +
          out.world.kind +
          ', reason=' +
          out.world.reason +
          '）→ 回贴 out.signals 与 out.world；crossBattle/crossFightZone 是主判据',
      );
    }
    if (out.reactor.quickAttack !== true) {
      v.push('③ quickAttack 未运行（reactor 门控 pause 或功能开关未开）→ 看面板开关与 world 日志');
    }
    if (
      out.reactor.quickAttack === true &&
      out.keydown.available &&
      !out.keydown.quickAttackAttached
    ) {
      v.push(
        '④ 遗迹面板未登记且无按键监听（window/document 都没有 quick-attack 监听）→ 要么 feat 未运行（reactor 坑），要么跑的本脚本时面板没开；新版本按键时还有懒登记兜底，正常应能自愈',
      );
    }
    const sp = out.stage && out.stage.activeSite;
    if (!sp && out.keydown.available && !out.keydown.quickAttackAttached) {
      v.push('⑥ cc 场景树里没有已激活的遗迹面板实例（面板没开或已关）→ 先点开面板再跑本脚本');
    }
    if (sp) {
      if (sp.x == null || sp.y == null) {
        v.push(
          '⑥ 面板在，但 _siteData 缺 X/Y（x=' +
            sp.x +
            ', y=' +
            sp.y +
            '）→ readSiteTarget 返回 null，必然不登记',
        );
      }
      if (sp.onShowIsProtoWrapped === false) {
        v.push('⑥ 面板实例的 onShow 不是插件的包装（被实例属性遮蔽）→ 钩子失效，需要换挂法');
      }
      if (
        sp.x != null &&
        sp.y != null &&
        out.keydown.available &&
        !out.keydown.quickAttackAttached
      ) {
        v.push(
          '⑥ 面板在且有坐标，但没挂按键监听 → 看 onPanelShow 出口：新 build 日志 "panel active." / "panel shown while paused" / "panel shown without tile coords"',
        );
      }
      if (out.gateSim && out.gateSim.block) {
        v.push(
          '⑦ 预案：就算登记成功，按键也会被前置闸拦（reason=' +
            out.gateSim.block +
            '）→ gateSim 全量见输出（mine/battleOfRelics/state）',
        );
      }
    }
    if (out.ruinedPanel.classFound && !out.ruinedPanel.instances.length) {
      v.push(
        '⑧ 已解析 WorldRuinedbuildPanel 类，但场景树中没有活动实例 → 保持新版遗迹面板打开后重新运行',
      );
    }
    if (!out.ruinedPanel.classFound) {
      v.push(
        '⑧ 当前运行时未解析到 WorldRuinedbuildPanel → 需先打开新版遗迹触发 activity 子包加载后重新运行',
      );
    }
    if (out.nativeAuto.ready) {
      v.push(
        '⑨ 已定位活动 BattleEmPanel 与 QuickArmyEnterBtn → 核对目标后仅执行一次 await __runQaAutoProbe()；探针不会调用 StartFight',
      );
    } else {
      v.push('⑨ 未定位原生编队面板 → 从敌方玩家城点原生“攻击”进入编队面板后重新运行');
    }
    if (
      out.runtime.kindsHasCsb &&
      out.world.kind === 'csb' &&
      out.reactor.quickAttack === true &&
      (!out.keydown.available || out.keydown.quickAttackAttached)
    ) {
      v.push(
        '⑤ 链路已就绪 → 现在按 1-8，日志应出现上述任一：attack ok / attack rejected / attack blocked by panel gate / no free march slot',
      );
    }
    if (!v.length) v.push('链路各环未见异常，回贴完整 JSON 与操作后的日志再判');

    console.log('[qa-check] ' + JSON.stringify(out, null, 2));
    console.log('[qa-check] 结论：\n- ' + out.verdict.join('\n- '));
    window.__qaCheck = out;
  };

  safe(() => {
    P.storage
      .get('pocketcc.feat.quickAttack')
      .then((c) => {
        out.config = c
          ? { enabled: c.enabled === true, skinSwapEnabled: c.skinSwapEnabled === true }
          : null;
      })
      .catch((e) => {
        out.config = { error: '' + e };
      })
      .then(finish);
    return null;
  }, 'storage.get');
})();
