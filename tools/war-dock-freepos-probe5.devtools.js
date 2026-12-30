/* global __require */
/**
 * 战备坞训练落点核查 v5（纯游戏 API，只读，不发包）
 *
 * v4 证伪 GroundPoints 假设。落兵判定链剩两个未看的闸：
 *   checkPointTypeLegal(cell, point_type=1) 与 checkArmyLegalInPoint(armyId, posId)
 * 外加 checkPointLegal（占用口径）与 getMapPosList（格子格式）。
 * 并直接拿「空但选不出」的格子做单点试验，看是哪道闸拦的。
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
  if (!live || !UD || !HMU) {
    say('ABORT', 'live=' + !!live + ';ud=' + !!UD + ';hmu=' + !!HMU);
    return;
  }

  // 1) 四道闸的源码
  ['checkPointTypeLegal', 'checkArmyLegalInPoint', 'checkPointLegal', 'getMapPosList'].forEach(
    function (fn) {
      try {
        say('src.' + fn, String(HMU[fn]).slice(0, 2200));
      } catch (e) {
        say('src.' + fn, 'err ' + e.message);
      }
    },
  );

  // 2) 收池子 + 找对照样本格
  var occ = [];
  var pool = [];
  for (var u = 0; u < 800; u++) {
    var pid = live.GetFreePosForArmy(CAMP_POS, ARMY_ID, occ);
    if (!(pid > 0) || pid === CAMP_POS) break;
    pool.push(pid);
    occ.push(pid);
  }
  say('pool.size', pool.length);
  var poolSet = Object.create(null);
  pool.forEach(function (p) {
    poolSet[p] = 1;
  });

  var itemPts = UD.HomeItemPoints || {};
  var freePts = UD.HomeFreePoints || {};
  var samples = { inPool: [], freeNotPool: [], item: [] };
  Object.keys(freePts).forEach(function (k) {
    var p = Number(k);
    if (itemPts[p] != null) return; // 被占
    if (poolSet[p]) {
      if (samples.inPool.length < 3) samples.inPool.push(p);
    } else if (samples.freeNotPool.length < 8) samples.freeNotPool.push(p);
  });
  say('sample.inPool', JSON.stringify(samples.inPool));
  say('sample.freeNotPool', JSON.stringify(samples.freeNotPool));

  // 3) 单点过闸试验：对每类样本格逐闸调用（口径按源码签名，失败记 err）
  function probeCell(p) {
    var m = HMU.getMapPosByPosId(p);
    if (!m) return 'no map pos';
    var r = {};
    try {
      r.typeLegal = HMU.checkPointTypeLegal(m, 1);
    } catch (e) {
      r.typeLegal = 'err ' + e.message;
    }
    try {
      r.armyLegal = HMU.checkArmyLegalInPoint(ARMY_ID, p);
    } catch (e) {
      r.armyLegal = 'err ' + e.message;
    }
    try {
      r.pointLegal = HMU.checkPointLegal(m, -1, []);
    } catch (e) {
      r.pointLegal = 'err ' + e.message;
    }
    return JSON.stringify(r);
  }
  samples.inPool.forEach(function (p) {
    say('cell ' + p + '(池内)', probeCell(p));
  });
  samples.freeNotPool.forEach(function (p) {
    say('cell ' + p + '(空但选不出)', probeCell(p));
  });

  // 4) 仓库口径：_wareHouseList 结构（容量/已用），评估「入仓」出路
  try {
    var wl = UD._wareHouseList;
    var arr = Array.isArray(wl) ? wl : wl && wl.list ? wl.list : null;
    if (arr) {
      say(
        'warehouse',
        JSON.stringify(
          arr.slice(0, 6).map(function (w) {
            return w;
          }),
        ).slice(0, 1800),
      );
    } else {
      say('warehouse.keys', JSON.stringify(Object.keys(wl || {})).slice(0, 600));
    }
  } catch (e) {
    say('warehouse', 'err ' + e.message);
  }

  console.log('—— v5 核查完毕，输出整段发回 ——');
})();
