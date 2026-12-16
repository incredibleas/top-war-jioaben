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

function fightClick(tile) {
  var Panel = panelClass();
  if (!Panel || !tile) return false;
  var panel = new Panel();
  Object.assign(panel, { _tileInfo: tile });
  if (typeof panel.onFightClick !== 'function') return false;
  panel.onFightClick();
  return true;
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

// 原生初始化会改写共享模型；只在本次同步调用栈中隔离，不能跨越等待 902 的时间。
function dispatch(point, preset, valid) {
  if (battlePanel()) return 'battle-panel-busy';
  var tile = tileInfoAt(point);
  if (!tile) return 'tile-unavailable';
  var ctrl = game.get('NWorldMapMarchController')?.default?.instance;
  if (!ctrl?.connect) return 'march-controller-unavailable';
  ctrl.connect();
  var center = game.get('DataCenter')?.DATA;
  var data = center?.CurBattleData;
  var model = game.get('NBattleModel')?.NBattleModel?.instance;
  if (!data || !model?.startFight) return 'battle-model-unavailable';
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
    if (
      !fightClick(tile) ||
      center.CurBattleData !== data ||
      data.Type == null ||
      !(data.Type >= 0)
    )
      return 'battle-init-failed';
    var other = data.otherData;
    var target = other?.targetPos;
    if (
      (other?.marchType != null && +other.marchType !== 20) ||
      (target && (+target.x !== +point.x || +target.y !== +point.y))
    )
      return 'battle-target-mismatch';
    if (!formatTeam(model, data, preset, center.UserData.Level)) return 'no-available-army';
    if (!valid()) return 'dispatch-cancelled';
    return model.startFight({}) === false ? 'battle-start-failed' : null;
  } finally {
    for (var undo of restore.reverse()) undo();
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
