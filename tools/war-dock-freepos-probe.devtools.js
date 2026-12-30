/* global __require */
/**
 * 战备坞训练落点核查（纯游戏 API，只读，不发包）
 *
 * 背景：20261228 UID 11981629951662 补员停在 470/800，执行侧每轮报
 *   `freePos: no free spot. camp=11009;army=10100;posId=-1;occ=195`
 * 但玩家目测主城仍有空地。本脚本直接问游戏原生选点，区分三种可能：
 *   A. 营地周边确实无空位（原生 fresh 调用也返回 -1）
 *   B. 原生能选点，是我们累计 occupied 的占地换算过宽（occ 推演比原生口径多占格）
 *   C. 活组件态（_homeLagCache 等）残留导致误判满
 *
 * 用法：人在主城（基地）界面 → F12 Console → 整段粘贴执行 → 把输出全部发回。
 * 若日志里营地 Pos/规格不同，改下面三个常量再跑。
 */
(function () {
  var CAMP_POS = 11009; // 日志中的营地实例 Pos（posId）
  var ARMY_ID = 10100; // 训练产物规格
  var WANT = 235; // 计划侧本轮想补的兵数（occ 推演上限）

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
  var out = [];
  function say(k, v) {
    var line = k + ': ' + v;
    out.push(line);
    console.log(line);
  }

  var UM = ns(req('UIManager'));
  var live = null;
  try {
    live = UM && UM.Instance ? UM.Instance().HomeMap : null;
  } catch (e) {}
  var HMU = ns(req('HomeMapUtils'));
  var DC = req('DataCenter');
  var UD = DC && DC.DATA && DC.DATA.UserData;
  var TM = req('TableManager');
  var T = TM && TM.TABLE;
  var TNm = req('TableName');
  var TN = (TNm && (TNm.TableName || (TNm.default && TNm.default.TableName))) || {};

  say('liveHomeMap', !!live);
  say('hasGetFreePosForArmy', !!(live && typeof live.GetFreePosForArmy === 'function'));
  say('hasHomeMapUtils', !!(HMU && HMU.getMapPosByPosId && HMU.getPosIdByMapPos));
  say('hasUserData', !!UD);
  if (!live || !UD) {
    say('ABORT', '活 HomeMap 或 UserData 取不到：请确认当前在主城界面后重跑');
    return out.join('\n');
  }

  // 1) 登录占位数组（原生选点的数据源）
  ['HomeFreePoints', 'HomeItemPoints', 'HomeObstaclePoints', 'GroundPoints'].forEach(function (k) {
    var a = UD[k];
    say(
      'ud.' + k,
      Array.isArray(a) ? a.length + ' [' + JSON.stringify(a.slice(0, 3)) + ']' : String(a),
    );
  });

  // 2) 待落地缓存（活组件本地态，残留会挤掉空位 → 判据 C）
  try {
    var lag = live._homeLagCache || {};
    var keys = Object.keys(lag);
    say('lagCache.size', keys.length);
    if (keys.length) say('lagCache.sample', JSON.stringify(keys.slice(0, 5)));
  } catch (e) {
    say('lagCache', 'err ' + e.message);
  }

  // 3) ARMY 表占地（我们补 occ 用的 width/height 口径）
  try {
    var row = T && T.getTableDataById(TN.ARMY || 'army', String(ARMY_ID));
    say('army.wh', row ? (row.width || '?') + 'x' + (row.height || '?') : 'row not found');
  } catch (e) {
    say('army.wh', 'err ' + e.message);
  }

  function mp(posId) {
    try {
      var p = HMU.getMapPosByPosId(posId);
      return p ? p.x + ',' + p.y : 'null';
    } catch (e) {
      return 'err';
    }
  }

  // 4) 判据 A：不带任何累计，原生单次选点
  var first = live.GetFreePosForArmy(CAMP_POS, ARMY_ID, []);
  say('native.fresh', 'posId=' + first + ' map=' + mp(first));

  // 5) 判据 B：复刻我们执行侧的累计方式，看第几兵开始选不出
  var occ = [];
  var got = 0;
  var last = null;
  for (var i = 0; i < WANT; i++) {
    var pid = live.GetFreePosForArmy(CAMP_POS, ARMY_ID, occ);
    if (!(pid > 0) || pid === CAMP_POS) {
      say('sim.stopAt', '第' + (i + 1) + '兵; occ=' + occ.length + '; pid=' + pid);
      break;
    }
    got++;
    last = pid;
    var p = HMU.getMapPosByPosId(pid);
    if (p && HMU.getPosIdByMapPos) {
      var w = Math.max(1, Number(row && row.width) || 1);
      var h = Math.max(1, Number(row && row.height) || 1);
      for (var a = 0; a < h; a++)
        for (var b = 0; b < w; b++) {
          var q = HMU.getPosIdByMapPos(p.x - a + b, p.y + a + b);
          if (q > 0 && occ.indexOf(q) < 0) occ.push(q);
        }
    }
    if (i === WANT - 1) say('sim.stopAt', '跑满 ' + WANT + ' 兵未中断');
  }
  say('sim.got', got + '; lastPosId=' + last + ' map=' + mp(last));

  // 6) 对照：每次传空 occ（原生不自选自记的话会反复给同一点位）
  var c1 = live.GetFreePosForArmy(CAMP_POS, ARMY_ID, []);
  var c2 = live.GetFreePosForArmy(CAMP_POS, ARMY_ID, []);
  say(
    'native.repeat',
    c1 + ' / ' + c2 + (c1 === c2 ? '（同点，原生不自记占用）' : '（不同点，原生有内部占用态）'),
  );

  // 7) 原生选点源码留档（半径/避让逻辑核对用）
  try {
    say('src.GetFreePosForArmy', String(live.GetFreePosForArmy).slice(0, 2500));
  } catch (e) {
    say('src.GetFreePosForArmy', 'err ' + e.message);
  }

  console.log('—— 核查完毕，请把以上输出整段发回 ——');
  return out.join('\n');
})();
