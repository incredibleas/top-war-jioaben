/** 空投补给：游戏点位、地图控制器和原生自动配队适配。 */
import { game } from '../../../core/game.js';
import { createAcl } from '../../../core/acl-engine.js';

const { log, probe, SYM, userData, registerCaps } = createAcl('AIRDROPAPI');

function panelClass() {
  return probe('AirDropPanel.default', () => {
    var m = game.get('AirDropPanel');
    var C = m && (m.default || m.AirDropPanel);
    return typeof C === 'function' ? C : null;
  });
}

function eventName() {
  return probe('EventId.WorldAirDropUpdate', () => {
    var v = game.get('EventId')?.EventId?.WorldAirDropUpdate;
    return typeof v === 'string' && v ? v : null;
  });
}

function normalizePoint(p) {
  if (!p || typeof p !== 'object') return null;
  var id = p.id ?? p.Id;
  if (id == null || id === '') return null;
  return {
    id: String(id),
    point: Number(p.point ?? p.Point) || 0,
    item: Number(p.item ?? p.Item) || 0,
    state: Number(p.state ?? p.State) || 0,
  };
}

function airDropInfo() {
  var d = userData()?.AirDropData;
  if (!d) return null;
  var list = Array.isArray(d.Points) ? d.Points : [];
  return {
    start: Number(d.Start ?? d.start) || 0,
    end: Number(d.End ?? d.end) || 0,
    points: list.map(normalizePoint).filter(Boolean),
  };
}

function decodePointId(pid) {
  var id = Number(pid);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  try {
    var m = game.get(SYM.modules.gameTools);
    var tools = m?.default || m?.GameTools || m;
    var pos = tools?.getWorldPosByServerPointId?.(id);
    var x = Number(pos?.x);
    var y = Number(pos?.y);
    if (Number.isInteger(x) && Number.isInteger(y) && x > 0 && y > 0) return { x, y };
  } catch (err) {
    log.debug('airdrop native decode unavailable. id=%d', id, err);
  }
  // 20261215 两批本服 1024.infos ↔ 901.ad.uuid：编号从 1 开始，每行 512 格，奇数行右移一格。
  // 仅定位查询窗口，派遣前仍须核对 901 的 id、uuid 和坐标。
  var row = Math.floor((id - 1) / 512);
  var col = ((id - 1) % 512) * 2 + (row % 2);
  return row > 0 && row < 1024 && col > 0 ? { x: col, y: row } : null;
}

function tileInfoAt(point) {
  var ctrl = game.get('NWorldMapController')?.default?.instance;
  if (!ctrl?.updateTileInfo || !ctrl.getTileInfoByCoord) return null;
  ctrl.updateTileInfo(point, 0);
  return ctrl.getTileInfoByCoord(point.x, point.y, point.k, 0) || null;
}

/**
 * 调用原生空投面板的出征回调；成功返回 null，失败返回可观测原因串。
 * @param {object} tile 901/地图控制器得到的 tileInfo
 * @returns {string|null}
 */
function fightClick(tile) {
  var Panel = panelClass();
  if (!Panel) return 'airdrop-panel-unavailable';
  if (!tile) return 'tile-unavailable';
  var panel = new Panel();
  Object.assign(panel, { _tileInfo: tile });
  if (typeof panel.onFightClick !== 'function') return 'airdrop-panel-method-missing';
  try {
    panel.onFightClick();
  } catch (err) {
    log.warn('airdrop onFightClick threw', err);
    return 'airdrop-panel-fight-threw';
  }
  return null;
}

function battlePanel() {
  if (typeof cc === 'undefined') return null;
  var node = cc.find?.('UICanvas/PopLayer/NBattleMain/ui/BattlePanel');
  return node?.activeInHierarchy ? node.getComponent('BattleEmPanel') : null;
}

function singleArmy(armies) {
  var candidates = armies.filter((a) => !a.battleMechaData);
  if (!candidates.length && armies.length) {
    var mod = game.get('MechaController');
    var ctrl = mod.MechaController.getInstance();
    candidates = armies.filter((a) => {
      var mecha = ctrl.getMyMechaList(a.battleMechaData.mechaId)[0];
      return mecha && ctrl.getMechaStateByMecha(mecha) === mod.MechaState.CanFight;
    });
  }
  return candidates.reduce(
    (best, a) => (!best || a.ArmyData.power < best.ArmyData.power ? a : best),
    null,
  );
}

function formatTeam(model, data, preset, level) {
  model.myMaxArmysNum = game.get('NBattlePositionBiz').NBattlePositionBiz.getPositionCount(level);
  data.Attacker.armys ||= [];
  if (preset === -1) {
    var army = singleArmy(data.Attacker.armys);
    if (!army) return false;
    if (army.battleMechaData) model.setAtttackmechaId(army.battleMechaData.mechaId, true);
    model.createAttackArmyByCount([army]);
  } else if (preset === 0) {
    if (game.get('QuickArmyEnterBtn').default.prototype.onClick() === false) return false;
  } else if (Number.isInteger(preset) && preset >= 1 && preset <= 9) {
    var index = preset - 1;
    var list = game.get('PresetMarchController').default.instance.getPreMarchDataByType(0);
    var team = list?.getPreMarchByIndex(index);
    if (!team) return false;
    var formation = list.getFormationV2ByIndex(index);
    if (
      !game.get('FightFormationAdvController').default.Instance.getAdvFormationMarching(formation)
    ) {
      data.otherData.formationData = formation ? { formationV2: formation } : null;
      model.updateEmStageFormations();
    }
    var Panel = game.get('BattleEmPanel').default;
    var panel = new Panel();
    Object.assign(panel, { _PresetMarchNum: index });
    panel.InitPresetMarchHeroAndArmys();
    var mecha = team.Armys.find((a) => a.isMecha);
    if (mecha && model.attackers[mecha.Pos]?.length === 1) {
      var slot = model.attackers[mecha.Pos];
      model.attackers[mecha.Pos] = Array(model.getMaxCoutByPos(mecha.Pos)).fill(slot[0]);
    }
  } else return false;
  return model.attackerArmyCount > 0;
}

/**
 * 取原生 RealNBattleModel 单例：兼容模块导出 {NBattleModel:{instance}} / {default:{instance}} / {instance}。
 * 游戏模块包装随版本可能变化，缺 instance 时尝试 getInstance()，仍缺由调用方软失败并留诊断。
 * @returns {object|null}
 */
function battleModel() {
  var mod = game.get('NBattleModel');
  if (!mod) return null;
  var holder = mod.NBattleModel || mod.default || mod;
  var inst = holder?.instance || mod.instance || null;
  if (!inst && typeof holder?.getInstance === 'function') {
    try {
      inst = holder.getInstance();
    } catch (err) {
      log.debug('airdrop battle model getInstance failed.', err);
    }
  }
  return inst || null;
}

// 原生初始化会改写共享模型；只在本次同步调用栈中隔离，不能跨越等待 902 的时间。
function dispatch(point, preset, valid) {
  if (battlePanel()) return 'battle-panel-busy';
  var tile = tileInfoAt(point);
  if (!tile) return 'tile-unavailable';
  var ctrl = game.get('NWorldMapMarchController')?.default?.instance;
  if (!ctrl?.connect) return 'march-controller-unavailable';
  ctrl.connect();
  var center = game.get('DataCenter')?.DATA;
  if (!center) return 'data-center-unavailable';
  var model = battleModel();
  if (!model?.startFight) {
    log.debug(
      'airdrop battle model unavailable. moduleKeys=%s',
      (() => {
        try {
          var m = game.get('NBattleModel');
          return m ? Object.keys(m).join(',') : 'null';
        } catch (e) {
          return 'err';
        }
      })(),
    );
    return 'battle-model-unavailable';
  }
  // CurBattleData 是战斗面板才写的残留态；首次进图尚未开过战斗面板时可能不存在。
  // 这里临时建空白对象走同一套原生初始化；原生 onFightClick 也可能整体替换 CurBattleData，
  // 因此初始化后以 center.CurBattleData 当前对象为准，finally 必须按原属性描述恢复，避免污染游戏数据。
  var originDesc = Object.getOwnPropertyDescriptor(center, 'CurBattleData');
  var data = center.CurBattleData;
  if (!data || typeof data !== 'object') {
    data = {};
    center.CurBattleData = data;
  }
  var restore = [];
  function isolate(obj, values, whole = false) {
    if (!obj) return;
    var keys = Object.keys(values);
    var before = Object.getOwnPropertyDescriptors(obj);
    restore.push(() => {
      var changed = whole
        ? new Set([...Object.keys(before), ...Object.getOwnPropertyNames(obj)])
        : keys;
      for (var k of changed) {
        if (Object.hasOwn(before, k)) Object.defineProperty(obj, k, before[k]);
        else delete obj[k];
      }
    });
    Object.assign(obj, values);
  }
  try {
    isolate(
      data,
      { Type: -1, Attacker: {}, Defender: {}, defenders: [], extraArmy: {}, otherData: {} },
      true,
    );
    isolate(
      model,
      {
        attackers: [],
        attackerHeros: [],
        attackMechaList: [],
        attackerTraps: [],
        defenders: [],
        replenishAttackers: {},
      },
      true,
    );
    isolate(game.get('NBattleDisplayObjectFacade'), { allArmys: new Map() });
    var ui = game.get('UIManager')?.default?.Instance?.();
    var silent = () => {};
    isolate(ui, { OpenUI: silent, CloseUI: silent });
    isolate(game.get('NBattleMsgs'), { send: silent });
    isolate(game.get('MvcMsgs'), { send: silent });
    var clickErr = fightClick(tile);
    if (clickErr) return clickErr;
    var active = center.CurBattleData;
    if (!active || typeof active !== 'object') return 'battle-init-failed';
    if (active.Type == null || !(active.Type >= 0)) {
      log.debug('airdrop battle init invalid. type=%s;same=%s', active.Type, active === data);
      return 'battle-init-failed';
    }
    var other = active.otherData;
    var target = other?.targetPos;
    if (
      (other?.marchType != null && +other.marchType !== 20) ||
      (target && (+target.x !== +point.x || +target.y !== +point.y))
    )
      return 'battle-target-mismatch';
    if (!formatTeam(model, active, preset, center.UserData.Level)) return 'no-available-army';
    if (!valid()) return 'dispatch-cancelled';
    return model.startFight({}) === false ? 'battle-start-failed' : null;
  } finally {
    for (var undo of restore.reverse()) {
      try {
        undo();
      } catch (err) {
        log.debug('airdrop battle restore failed.', err);
      }
    }
    try {
      if (originDesc) Object.defineProperty(center, 'CurBattleData', originDesc);
      else delete center.CurBattleData;
    } catch (err) {
      log.debug('airdrop CurBattleData restore failed.', err);
    }
  }
}

registerCaps({ airDropSupply: () => !!userData()?.AirDropData });

export const airDropApi = {
  eventName,
  airDropInfo,
  dispatch,
  normalizePoint,
  decodePointId,
  myPos() {
    var c = userData()?.[SYM.dataProps.worldCoord];
    return c && c.x != null && c.y != null ? { x: c.x | 0, y: c.y | 0 } : null;
  },
  serverId() {
    var u = userData();
    return Number(u?.ServerId ?? u?.s) || 0;
  },
};
