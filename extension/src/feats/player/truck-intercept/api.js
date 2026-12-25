import { game } from '../../../core/game.js';

// 与空投相同，原生战斗初始化和一键上阵只能在同步隔离区内运行。
export function nativeTruckFight(data, pos, valid) {
  if (globalThis.cc?.find?.('UICanvas/PopLayer/NBattleMain/ui/BattlePanel')?.activeInHierarchy)
    return false;
  const mod = game.get('TruckController');
  const holder = mod?.TruckController ?? mod?.default ?? mod;
  const truck = holder?.instance ?? holder?.Instance ?? holder?.getInstance?.() ?? holder;
  const map = truck?.truckBaseInfoMap;
  const center = game.get('DataCenter')?.DATA;
  const march = game.get('NWorldMapMarchController')?.default?.instance;
  const battle = game.get('NBattleModel');
  const model = (battle?.NBattleModel ?? battle?.default ?? battle)?.instance;
  const quick = game.get('QuickArmyEnterBtn')?.default?.prototype;
  const positions = game.get('NBattlePositionBiz')?.NBattlePositionBiz;
  if (
    !map?.set ||
    !truck.startTruckFight ||
    truck.getEscortTruckFuncType?.() !== 1 ||
    !center?.UserData ||
    !march?.connect ||
    !model?.startFight ||
    !quick?.onClick ||
    !positions?.getPositionCount ||
    !valid()
  )
    return false;
  march.connect();
  const undo = [];
  function isolate(obj, fields, whole = false) {
    if (!obj) return;
    const before = Object.getOwnPropertyDescriptors(obj);
    undo.push(() => {
      const keys = whole
        ? new Set([...Object.keys(before), ...Object.getOwnPropertyNames(obj)])
        : Object.keys(fields);
      for (const key of keys) {
        if (Object.hasOwn(before, key)) Object.defineProperty(obj, key, before[key]);
        else delete obj[key];
      }
    });
    Object.assign(obj, fields);
  }
  const had = map.has(1);
  const previous = map.get(1);
  try {
    // 6470 由插件查询，游戏控制器缓存可能尚未初始化或仍是上一辆车的状态。
    map.set(1, data);
    isolate(center, {
      CurBattleData: {
        Type: -1,
        Attacker: {},
        Defender: {},
        defenders: [],
        extraArmy: {},
        otherData: {},
      },
    });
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
    const silent = () => {};
    isolate(game.get('UIManager')?.default?.Instance?.(), { OpenUI: silent, CloseUI: silent });
    isolate(game.get('NBattleMsgs'), { send: silent });
    isolate(game.get('MvcMsgs'), { send: silent });
    if (truck.startTruckFight(1, pos) === false) return false;
    const active = center.CurBattleData;
    if (
      !(active?.Type >= 0) ||
      !active.Attacker ||
      (active.otherData?.truckPos != null && active.otherData.truckPos !== pos)
    )
      return false;
    model.myMaxArmysNum = positions.getPositionCount(center.UserData.Level);
    active.Attacker.armys ||= [];
    if (quick.onClick() === false || !(model.attackerArmyCount > 0) || !valid()) return false;
    // 返回值仅表示已尝试，不能将同步返回值当成服务端回执并解除防重。
    model.startFight({});
    return true;
  } finally {
    if (had) map.set(1, previous);
    else map.delete(1);
    for (const restore of undo.reverse()) restore();
  }
}

// 领取、购券没有本批实录的数字编号。只使用客户端明确提供的同名协议。
export function truckCommand(action) {
  const v2 = game.get('NRequestIdV2');
  const names = v2?.NRequestIdV2 || v2;
  const cmd =
    action === 'claim'
      ? names?.ESCORT_TRUCK_GET_REWARD
      : (names?.GoldBuyItem ?? names?.GOLD_BUY_ITEM);
  if (Number.isInteger(cmd) && cmd > 0) return { cmd, protocol: 'sendPBV2' };
  if (action === 'buy') {
    const v1 = game.get('RequestId');
    const legacy = (v1?.RequestId || v1)?.GoldBuyItem;
    if (Number.isInteger(legacy) && legacy > 0) return { cmd: legacy, protocol: 'send' };
  }
  return null;
}
