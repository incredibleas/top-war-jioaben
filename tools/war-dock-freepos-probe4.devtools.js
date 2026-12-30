/* global __require */
/**
 * 战备坞训练落点核查 v4（纯游戏 API，只读，不发包）
 *
 * v3 疑点：GroundPoints=197 ≈ 落兵池 195+2。v4 验证「兵只能落 GroundPoints」，
 * 并核对仓库兵口径（470 落地 → 场上只剩 330，140 只去哪了、仓库兵占不占格）。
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
  var TM = req('TableManager');
  var T = TM && TM.TABLE;
  var TNm = req('TableName');
  var TN = (TNm && (TNm.TableName || (TNm.default && TNm.default.TableName))) || {};
  if (!live || !UD) {
    say('ABORT', 'live=' + !!live + ';ud=' + !!UD);
    return;
  }

  // 1) 集合关系：池 ⊆ GroundPoints？GroundPoints 里被占了几格？
  var occ = [];
  var pool = [];
  for (var u = 0; u < 800; u++) {
    var pid = live.GetFreePosForArmy(CAMP_POS, ARMY_ID, occ);
    if (!(pid > 0) || pid === CAMP_POS) break;
    pool.push(pid);
    occ.push(pid);
  }
  var gp = UD.GroundPoints || {};
  var gpKeys = Object.keys(gp).map(Number);
  var poolInGp = pool.filter(function (p) {
    return gp[p] != null;
  }).length;
  var gpOccupied = gpKeys.filter(function (p) {
    return (UD.HomeItemPoints || {})[p] != null;
  }).length;
  say('pool.size', pool.length);
  say('ground.total', gpKeys.length);
  say('pool⊆ground', poolInGp + '/' + pool.length);
  say('ground∩item(被占)', gpOccupied);
  say('ground−item−pool 差额', gpKeys.length - gpOccupied - poolInGp);
  // 差额的格子是什么（若有）：列出不在池也不被占的 ground 格样本
  var poolSet = Object.create(null);
  pool.forEach(function (p) {
    poolSet[p] = 1;
  });
  var gpFreeNotPool = gpKeys.filter(function (p) {
    return (UD.HomeItemPoints || {})[p] == null && !poolSet[p];
  });
  say('ground空但选不出的样本', JSON.stringify(gpFreeNotPool.slice(0, 10)));

  // 2) ARMY 行 point_type + 相关判定源码
  try {
    var row = T && T.getTableDataById(TN.ARMY || 'army', String(ARMY_ID));
    say('army.point_type', row ? String(row.point_type) : 'row not found');
  } catch (e) {
    say('army.point_type', 'err ' + e.message);
  }
  ['checkBoxTypeLegal', 'checkBoxLegal', 'checkHomeBoxLegal'].forEach(function (fn) {
    try {
      say('src.' + fn, String(HMU[fn]).slice(0, 1600));
    } catch (e) {
      say('src.' + fn, 'err ' + e.message);
    }
  });

  // 3) 兵分布全口径：图上 / 各仓库 / 行军中 / 重伤 / 维修
  var dist = { onMap: 0, store: {}, march: 0, hurt: 0, repairing: 0, other: 0 };
  try {
    UD.userArmyForEach(function (a) {
      if (!a || (Number(a.ArmyId) || 0) !== ARMY_ID) return;
      var st = Number(a.State) || 0;
      var mc = Number(a.March) || 0;
      var wh = a.WarehouseId == null ? 0 : Number(a.WarehouseId) || 0;
      if (st === 1) dist.hurt++;
      else if (st === 2) dist.repairing++;
      if (mc !== 0) dist.march++;
      else if (wh !== 0) dist.store[wh] = (dist.store[wh] || 0) + 1;
      else if (st === 0) dist.onMap++;
      else dist.other++;
    });
    var storeTotal = Object.keys(dist.store).reduce(function (s, k) {
      return s + dist.store[k];
    }, 0);
    say(
      '10100.dist',
      'onMap=' +
        dist.onMap +
        '; store=' +
        storeTotal +
        '; march=' +
        dist.march +
        '; hurt=' +
        dist.hurt +
        '; repairing=' +
        dist.repairing +
        '; other=' +
        dist.other,
    );
    say('10100.store.byWarehouse', JSON.stringify(dist.store));
  } catch (e) {
    say('10100.dist', 'err ' + e.message);
  }

  // 4) 仓库容量口径：兵库存量上限从哪来（找 Warehouse/ArmyBox 相关字段名）
  try {
    var keys = Object.keys(UD).filter(function (k) {
      return /warehouse|armybox|capacity/i.test(k);
    });
    say('ud.warehouseKeys', JSON.stringify(keys));
  } catch (e) {}

  console.log('—— v4 核查完毕，输出整段发回 ——');
})();
