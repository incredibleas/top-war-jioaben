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
  var NET = pick(req('NetMgr'), 'NET');
  var RIDm = req('RequestId');
  var RID = (RIDm && (RIDm.RequestId || (RIDm.default && RIDm.RequestId))) || RIDm || {};
  function parse(d) {
    try {
      return typeof d === 'string' ? JSON.parse(d) : d;
    } catch (e) {
      return { _raw: String(d).slice(0, 400) };
    }
  }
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
  var arkIds = [
    '6004201',
    '6004202',
    '6004203',
    '6004204',
    '6004205',
    '6004206',
    '6004207',
    '6004208',
    '6004209',
    '6004210',
  ];
  var r = await sendAsync(RID.KVK_SMALL_MAP_INFO, {});
  var sd = parse(r.d);
  out.smallMapS = r.s;
  out.arkOnMap = ((sd && sd.building) || [])
    .filter(function (b) {
      return arkIds.indexOf(String(b.id)) !== -1;
    })
    .map(function (b) {
      return { id: String(b.id), x: b.x, y: b.y, owner: b.owner, sid: b.sid };
    });
  out.my = sd && sd.my ? sd.my : null;
  // 两座方舟的 1455 完整 pt/rpt（含中心熔火 6004209 对照）
  out.details = [];
  for (var i = 0; i < out.arkOnMap.length; i++) {
    var b = out.arkOnMap[i];
    if (b.id !== '6004201' && b.id !== '6004209') continue;
    var d = await sendAsync(RID.KVK_ALLIANCE_BUILDING_DETAIL, {
      id: (
        sd.building.filter(function (x) {
          return String(x.id) === b.id;
        })[0] || {}
      ).uuid,
    });
    var dd = parse(d.d);
    out.details.push({
      id: b.id,
      s: d.s,
      pt: dd && dd.pt,
      rpt: dd && dd.rpt,
      st: dd && dd.st,
      st2: dd && dd.st2,
    });
  }
  var tableCoord = { 6004201: '572;82', 6004209: '408;400' };
  out.diff = out.details.map(function (x) {
    var tc = (tableCoord[x.id] || '').split(';');
    return {
      id: x.id,
      table: tc,
      pt: x.pt,
      rpt: x.rpt,
      pt_minus_table: x.pt ? [x.pt.x - Number(tc[0]), x.pt.y - Number(tc[1])] : null,
      rpt_minus_pt: x.rpt && x.pt ? [x.rpt.x - x.pt.x, x.rpt.y - x.pt.y] : null,
    };
  });
  var s = JSON.stringify(out);
  console.log(s);
  copy(s);
  ('PROBE3_DONE — 已 copy');
})();
