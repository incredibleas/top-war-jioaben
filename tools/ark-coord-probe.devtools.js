/* global __require */
(async () => {
  var out = { errors: [] };
  function req(n) {
    try {
      return __require(n);
    } catch (e) {
      out.errors.push('req ' + n + ': ' + e.message);
      return null;
    }
  }
  function pick(m, k) {
    if (!m) return null;
    if (m[k]) return m[k];
    if (m.default && m.default[k]) return m.default[k];
    return null;
  }
  var TM = pick(req('TableManager'), 'TABLE');
  var KT = req('KVKTools');
  KT = KT && (KT.default || KT);
  var TNm = req('TableName');
  var TN = (TNm && (TNm.TableName || (TNm.default && TNm.default.TableName))) || {};
  var NET = pick(req('NetMgr'), 'NET');
  var RIDm = req('RequestId');
  var RID = (RIDm && (RIDm.RequestId || (RIDm.default && RIDm.RequestId))) || RIDm || {};
  out.SMALL_ID = RID.KVK_SMALL_MAP_INFO;
  out.DETAIL_ID = RID.KVK_ALLIANCE_BUILDING_DETAIL;
  var season = null;
  try {
    var SM = req('SeasonMatchController');
    SM = SM && (SM.default || SM);
    var si = SM && SM.getInstance && SM.getInstance();
    season = si && si.seasonData && si.seasonData.seasonId;
  } catch (e) {}
  try {
    if (season == null) {
      var NE = req('NEightCountryController');
      NE = NE && (NE.default || NE);
      var ni = NE && (NE.instance || (NE.getInstance && NE.getInstance()));
      season = ni && ni.KvkData && ni.KvkData.info && ni.KvkData.info.season;
    }
  } catch (e) {}
  out.season = season;
  var btName = KT && TN.KVK_BUILDING ? KT.getTableNameByKey(TN.KVK_BUILDING) : null;
  out.buildingTable = btName;
  var rows = btName && TM && TM.getTableGroupArray ? TM.getTableGroupArray(btName) || [] : [];
  var arks = rows
    .filter(function (r) {
      return r && Number(r.build_type) === 10;
    })
    .map(function (r) {
      return {
        id: String(r.id),
        name: r.name,
        coordinate: r.coordinate,
        param1: r.param1,
        season_id: r.season_id,
        width: r.width,
      };
    });
  out.arks = arks;
  function sendAsync(cmd, data) {
    return new Promise(function (res) {
      var done = false;
      function fin(v) {
        if (!done) {
          done = true;
          res(v);
        }
      }
      try {
        NET.send(cmd, data, null, function (ret) {
          fin(ret);
        });
      } catch (e) {
        fin({ err: String(e) });
      }
      setTimeout(function () {
        fin({ err: 'timeout' });
      }, 8000);
    });
  }
  var sm = await sendAsync(RID.KVK_SMALL_MAP_INFO, {});
  var sd = null;
  try {
    sd = typeof sm.d === 'string' ? JSON.parse(sm.d) : sm.d;
  } catch (e) {
    out.smallMapParseErr = String(e);
  }
  out.smallMapS = sm.s;
  out.smallMapErr = sm.err;
  var blist = (sd && sd.building) || [];
  var byId = {};
  arks.forEach(function (a) {
    byId[a.id] = a;
  });
  out.details = [];
  for (var i = 0; i < blist.length; i++) {
    var b = blist[i];
    if (!byId[String(b.id)]) continue;
    var r = await sendAsync(RID.KVK_ALLIANCE_BUILDING_DETAIL, { id: b.uuid });
    var d = null;
    try {
      d = typeof r.d === 'string' ? JSON.parse(r.d) : r.d;
    } catch (e) {}
    out.details.push({
      id: String(b.id),
      name: byId[String(b.id)].name,
      tableCoord: byId[String(b.id)].coordinate,
      s: r.s,
      err: r.err,
      pt: d && d.pt ? { x: d.pt.x, y: d.pt.y } : null,
    });
  }
  console.log(JSON.stringify(out, null, 1));
  copy(JSON.stringify(out));
  ('PROBE_DONE — 结果已 copy 到剪贴板');
})();
