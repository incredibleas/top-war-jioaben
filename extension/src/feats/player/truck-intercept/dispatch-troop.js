import { bits } from '../../../core/game-api.js';
import { nativeTruckFight } from './api.js';

export function truckRound(t) {
  return t.truckId && `${t.truckPos}:${bits.int64Key(t.truckId)}:${t.refreshNum}`;
}

export function dispatchTruck(data, pos, valid) {
  // 不能把残缺的在途快照交给一键上阵，否则可能重新选中占用中的英雄或部队。
  for (const t of data.truckList) {
    if (!bits.int64ToNum(t.escortTimeEnd)) continue;
    const heroes = t.troopView?.heroViewList;
    const cells = t.troopView?.armyPosViewList;
    if (!Array.isArray(heroes) || !heroes.length || heroes.some((h) => !(h?.heroId > 0)))
      return false;
    if (
      !Array.isArray(cells) ||
      !cells.length ||
      cells.some((a) => !(a?.armyId > 0 && a.armyNum > 0))
    )
      return false;
  }
  return nativeTruckFight(data, pos, valid);
}
