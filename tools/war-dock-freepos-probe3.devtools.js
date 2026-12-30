/* global __require */
/**
 * 战备坞训练落点核查 v3（纯游戏 API，只读，不发包）
 *
 * v2 结论：47 个营地共享同一个 ~195 格落兵池（全图口径，非单营半径）。
 * v3 钉死池的构成：HomeFreePoints 有效格集 − 已在场兵 = 195？
 *   若成立，则「主城看着有空」的空格不在游戏认可的可落格集合内，800 目标超出地图承载，属游戏机制上限。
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
  if (!live || !UD) {
    say('ABORT', 'live=' + !!live + ';ud=' + !!UD);
    return;
  }

  // 1) 登录占位集合的真实结构（v1 显示是对象不是数组）
  ['HomeFreePoints', 'HomeItemPoints', 'HomeObstaclePoints', 'GroundPoints'].forEach(function (k) {
    var a = UD[k];
    if (a == null) {
      say('ud.' + k, 'null');
      return;
    }
    if (Array.isArray(a)) {
      say('ud.' + k, 'array len=' + a.length + ' sample=' + JSON.stringify(a.slice(0, 4)));
      return;
    }
    var keys = Object.keys(a);
    var vals = keys.slice(0, 4).map(function (x) {
      return x + '=>' + JSON.stringify(a[x]);
    });
    say('ud.' + k, 'object keys=' + keys.length + ' sample=[' + vals.join(', ') + ']');
  });

  // 2) checkNearByPos 源码（看它到底排除什么：建筑/障碍/兵/point_type）
  try {
    say('src.checkNearByPos', String(live.checkNearByPos).slice(0, 3500));
  } catch (e) {
    say('src.checkNearByPos', 'err ' + e.message);
  }

  // 3) 场上兵实例：总数 + 按规格分布 + 占地 posId 集合
  var bySpec = {};
  var mapPosIds = [];
  var sampleFields = null;
  try {
    UD.userArmyForEach(function (a) {
      if (!a) return;
      if (!sampleFields)
        sampleFields = Object.keys(a)
          .filter(function (k) {
            return /pos|Pos|grid|Grid|x$|y$/.test(k);
          })
          .map(function (k) {
            return k + '=' + JSON.stringify(a[k]);
          });
      var st = Number(a.State) || 0;
      var mc = Number(a.March) || 0;
      var wh = a.WarehouseId == null ? 0 : Number(a.WarehouseId) || 0;
      if (st !== 0 || mc !== 0 || wh !== 0) return; // 只数「图上可战」
      var id = Number(a.ArmyId) || 0;
      bySpec[id] = (bySpec[id] || 0) + 1;
      var p = a.Pos != null ? Number(a.Pos) : a.pos != null ? Number(a.pos) : 0;
      if (p > 0) mapPosIds.push(p);
    });
    var total = Object.keys(bySpec).reduce(function (s, k) {
      return s + bySpec[k];
    }, 0);
    say('army.onMap.total', total);
    say('army.onMap.bySpec', JSON.stringify(bySpec));
    say('army.posField.sample', JSON.stringify(sampleFields));
    say('army.posIds.collected', mapPosIds.length);
  } catch (e) {
    say('army.onMap', 'err ' + e.message);
  }

  // 4) 收 195 池的格子，对照场上兵占地：池∩兵=0 则池=真空格
  var occ = [];
  var pool = [];
  for (var u = 0; u < 800; u++) {
    var pid = live.GetFreePosForArmy(CAMP_POS, ARMY_ID, occ);
    if (!(pid > 0) || pid === CAMP_POS) break;
    pool.push(pid);
    occ.push(pid);
  }
  say('pool.size', pool.length);
  var posSet = Object.create(null);
  mapPosIds.forEach(function (p) {
    posSet[p] = 1;
  });
  var overlap = pool.filter(function (p) {
    return posSet[p];
  }).length;
  say('pool∩场上兵占地', overlap);

  // 5) 池格子坐标分布（发回后我在地图上目测对照）
  try {
    var pts = pool
      .slice(0, 40)
      .map(function (p) {
        var m = HMU.getMapPosByPosId(p);
        return m ? m.x + ',' + m.y : '?';
      })
      .join(' ');
    say('pool.first40', pts);
  } catch (e) {
    say('pool.first40', 'err ' + e.message);
  }

  console.log('—— v3 核查完毕，输出整段发回 ——');
})();
