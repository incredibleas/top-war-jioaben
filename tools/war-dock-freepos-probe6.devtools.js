/* global __require */
/**
 * 战备坞训练落点核查 v6（纯游戏 API，只读，不发包）
 *
 * v5 源码结论：落兵格 = HomeFreePoints ∧ ¬Obstacle ∧ ¬GroundPoints ∧ ¬Item ∧ 地形isGround。
 * v6 用正确传参复测样本格，并全图扫描把四类计数算平：
 *   ground 格总量 / 被占 / 真空 → 真空应≈195，坐实「机制上限」。
 *
 * 用法：主城界面 → F12 Console → 整段粘贴 → 输出全部发回。
 */
(function () {
  var ARMY_ID = 10100;
  var CAMP_POS = 11009;

  function req(n) {
    try {
      return typeof __require === 'function'
        ? __require(n)
        : window.pocketcc && window.pocketcc.game
          ? window.pocketcc.game.get(n)
          : null;
    } catch (e) {
      return null;
    }
  }
  var ns = function (m) {
    return m && m.__esModule && m.default != null ? m.default : m;
  };
  function say(k, v) {
    console.log(k + ': ' + v);
  }

  var UM = ns(req('UIManager'));
  var live = UM && UM.Instance ? UM.Instance().HomeMap : null;
  var HMU = ns(req('HomeMapUtils'));
  var DC = req('DataCenter');
  var UD = DC && DC.DATA && DC.DATA.UserData;
  var NHT = ns(req('NHomeMapTmx'));
  var HMC = ns(req('HomeMapCommon'));
  var GD = ns(req('GameDefine'));
  if (!live || !UD || !HMU) {
    say('ABORT', 'live=' + !!live + ';ud=' + !!UD + ';hmu=' + !!HMU);
    return;
  }
  var PAGE = (NHT && NHT.NHomeMapDataPage) || (GD && GD.NHomeMapDataPage) || null;
  // checkArmyLegalInPoint 用的占地块表（游戏源码里挂在某个常量模块 n 上，逐源探测）
  var BLK =
    (HMC && HMC.HomeMapTileBlockTypeTable) ||
    (GD && GD.HomeMapTileBlockTypeTable) ||
    (NHT && NHT.HomeMapTileBlockTypeTable) ||
    (HMU && HMU.HomeMapTileBlockTypeTable) ||
    (live.constructor && live.constructor.HomeMapTileBlockTypeTable) ||
    null;
  say('hasTmx', !!NHT + '; hasPage=' + !!PAGE + '; page.Terrain=' + (PAGE ? PAGE.Terrain : '?'));
  say('hasBlockTbl', !!BLK + (BLK ? '; entries=' + Object.keys(BLK).length : ''));
  var W = HMC && HMC.WidthCount;
  var H = HMC && HMC.HeightCount;
  say('grid.WxH', W + 'x' + H);

  // 1) 正确传参复测（这几道闸收 posId）
  function probe(p) {
    var r = {};
    try {
      r.typeLegal = HMU.checkPointTypeLegal(p, 1);
    } catch (e) {
      r.typeLegal = 'err ' + e.message;
    }
    try {
      r.pointLegal = HMU.checkPointLegal(p, -1, []);
    } catch (e) {
      r.pointLegal = 'err ' + e.message;
    }
    try {
      r.armyLegal = HMU.checkArmyLegalInPoint(ARMY_ID, p);
    } catch (e) {
      r.armyLegal = 'err ' + e.message;
    }
    return JSON.stringify(r);
  }
  say('cell 52(池内)', probe(52));
  say('cell 2(空但选不出)', probe(2));

  // 2) 收池
  var occ = [];
  var pool = [];
  for (var u = 0; u < 800; u++) {
    var pid = live.GetFreePosForArmy(CAMP_POS, ARMY_ID, occ);
    if (!(pid > 0) || pid === CAMP_POS) break;
    pool.push(pid);
    occ.push(pid);
  }
  say('pool.size', pool.length);

  // 3) 全图扫描算账
  var itemPts = UD.HomeItemPoints || {};
  var freePts = UD.HomeFreePoints || {};
  var obsPts = UD.HomeObstaclePoints || {};
  var gpPts = UD.GroundPoints || {};
  var poolSet = Object.create(null);
  pool.forEach(function (p) {
    poolSet[p] = 1;
  });
  var n = {
    cells: 0,
    ground: 0,
    blocked: 0,
    gItem: 0,
    gObs: 0,
    gGp: 0,
    gNotFree: 0,
    gBlockTbl: 0,
    gFree: 0,
    gFreeInPool: 0,
    gFreeMiss: 0,
  };
  var missSample = [];
  for (var x = 0; x < W; x++) {
    for (var y = 0; y < H; y++) {
      var p = HMU.getPosIdByMapPos(x, y);
      if (!(p > 0)) continue;
      n.cells++;
      var isG = false;
      try {
        var tp = NHT.getTilePos(x, y);
        if (NHT.isBlocked(tp.x, tp.y)) {
          n.blocked++;
          continue;
        }
        var tv = NHT.getTileValue(tp.x, tp.y, PAGE ? PAGE.Terrain : 0);
        isG = !!NHT.isGround(tv);
      } catch (e) {
        continue;
      }
      if (!isG) continue;
      n.ground++;
      // 原生口径（Board 通道）：item 异型占 / obstacle / 非 HomeFree 各归一类；
      // GroundPoints 对兵不构成排除，单列 gGp 观察池是否避开它
      if (itemPts[p] != null) {
        n.gItem++;
        continue;
      }
      if (obsPts[p] != null) {
        n.gObs++;
        continue;
      }
      if (freePts[p] != 1) {
        n.gNotFree++;
        continue;
      }
      // checkArmyLegalInPoint 闸：HomeMapTileBlockTypeTable[posId] < 1
      if (BLK && !(BLK[p] < 1)) {
        n.gBlockTbl++;
        continue;
      }
      if (gpPts[p] != null) n.gGp++;
      n.gFree++;
      if (poolSet[p]) n.gFreeInPool++;
      else {
        n.gFreeMiss++;
        if (missSample.length < 10)
          missSample.push(p + '@' + x + ',' + y + (gpPts[p] != null ? '(gp)' : ''));
      }
    }
  }
  say('scan', JSON.stringify(n));
  say('missSample', JSON.stringify(missSample));

  // 4) 兵占格是否计入 HomeItemPoints（合账：groundFree 应 = pool）
  var armyItems = 0;
  Object.keys(itemPts).forEach(function (k) {
    var it = itemPts[k];
    if (it && Number(it.itemType) === 1) armyItems++;
  });
  say('itemPts.itemType1.count', armyItems + ' / itemPts.total=' + Object.keys(itemPts).length);
  try {
    say('src.isGround', String(NHT.isGround).slice(0, 800));
  } catch (e) {}

  console.log('—— v6 核查完毕，输出整段发回 ——');
})();
