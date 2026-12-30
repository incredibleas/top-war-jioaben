/* global __require */
/**
 * 战备坞训练落点核查 v2（纯游戏 API，只读，不发包）
 *
 * v1 结论：GetFreePosForArmy 只在营地周边有限半径内选点，camp=11009 圈内仅剩 ~195 格。
 * v2 目的：
 *   1) dump getPosNearBy 源码，确认参数 40 的语义（半径？）
 *   2) 对全部能产 10100 的营地逐圈推演容量，确认是否存在「A 营满、B 营还有大片空圈」
 *      （引擎现状：任一营 fail 即整渠道放弃，不会挪给别的营）
 *
 * 用法：主城界面 → F12 Console → 整段粘贴 → 输出全部发回。
 */
(function () {
  var ARMY_ID = 10100;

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
  if (!live || !UD || !T) {
    say('ABORT', 'live=' + !!live + ';ud=' + !!UD + ';table=' + !!T);
    return;
  }

  // 1) getPosNearBy 源码（确认 40 的语义与搜索方式）
  try {
    say('src.getPosNearBy', String(live.getPosNearBy).slice(0, 3500));
  } catch (e) {
    say('src.getPosNearBy', 'err ' + e.message);
  }

  // 2) 找全部能产 ARMY_ID 的营地（Data.para 命中，或已在产队列含该规格）
  var camps = [];
  var bl = UD.Buildings || [];
  for (var i = 0; i < bl.length; i++) {
    var b = bl[i];
    var d = b && b.Data;
    if (!d) continue;
    var para = Number(d.para) || 0;
    if (para !== ARMY_ID) continue;
    camps.push({ id: b.Id || b.id || '?', pos: Number(b.Pos) || 0 });
  }
  say('camps.count', camps.length);

  // 3) 逐营推演：fresh 单点 + 累计 occ 到选不出为止（上限 800，army.wh=1x1 每兵占 1 格）
  for (var c = 0; c < camps.length; c++) {
    var camp = camps[c];
    if (!(camp.pos > 0)) {
      say('camp[' + c + ']', 'pos 无效');
      continue;
    }
    var occ = [];
    var got = 0;
    var stop = '';
    for (var u = 0; u < 800; u++) {
      var pid;
      try {
        pid = live.GetFreePosForArmy(camp.pos, ARMY_ID, occ);
      } catch (e) {
        stop = 'throw ' + e.message;
        break;
      }
      if (!(pid > 0) || pid === camp.pos) {
        stop = 'pid=' + pid;
        break;
      }
      got++;
      occ.push(pid);
    }
    var p0 = HMU.getMapPosByPosId(camp.pos);
    say(
      'camp[' + c + ']',
      'pos=' + camp.pos + '@' + (p0 ? p0.x + ',' + p0.y : '?') + '; 圈内可落=' + got + '; ' + stop,
    );
  }

  // 4) 全图空格总量（对照「主城明明还有空间」：空间在圈外）
  try {
    var HMC = ns(req('HomeMapCommon'));
    var W = HMC && HMC.WidthCount;
    var H = HMC && HMC.HeightCount;
    if (W > 0 && H > 0) {
      var freeAll = 0;
      var near11009 = 0;
      var c0 = HMU.getMapPosByPosId(11009);
      for (var x = 0; x < W; x++) {
        for (var y = 0; y < H; y++) {
          var pid2 = HMU.getPosIdByMapPos(x, y);
          if (!(pid2 > 0)) continue;
          // 用带占用推演不可行（无全局占用 API），这里只统计格子存在性口径参考
          if (c0 && Math.abs(x - c0.x) + Math.abs(y - c0.y) <= 40) near11009++;
          freeAll++;
        }
      }
      say('grid', 'WxH=' + W + 'x' + H + '; 11009 菱形40半径格数=' + near11009);
    } else {
      say('grid', 'HomeMapCommon 尺寸缺失');
    }
  } catch (e) {
    say('grid', 'err ' + e.message);
  }

  console.log('—— v2 核查完毕，输出整段发回 ——');
})();
