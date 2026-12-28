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
  var KT = req('KVKTools');
  KT = KT && (KT.default || KT);
  var NET = pick(req('NetMgr'), 'NET');
  var RIDm = req('RequestId');
  var RID = (RIDm && (RIDm.RequestId || (RIDm.default && RIDm.RequestId))) || RIDm || {};
  var GT = req('GameTools');
  GT = GT && (GT.default || GT);
  out.isC8S2 = GT && GT.isC8S2 ? GT.isC8S2() : null;
  out.isC4 = GT && GT.isC4 ? GT.isC4() : null;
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
  // 1) 1450 GET_KVK_INFOS 全量（截断防超大）
  var r1450 = await sendAsync(RID.GET_KVK_INFOS, {});
  out.kvkInfos = { s: r1450.s, err: r1450.err, d: parse(r1450.d) };
  // 2) 1461 KVK_SMALL_MAP_INFO：building 条目完整字段（前3条）
  var r1461 = await sendAsync(RID.KVK_SMALL_MAP_INFO, {});
  var sd = parse(r1461.d);
  out.smallMap = {
    s: r1461.s,
    buildings: ((sd && sd.building) || []).slice(0, 3),
    keys: sd ? Object.keys(sd) : [],
  };
  // 3) 1455 单座方舟完整应答（取 6004201 的 uuid）
  var ark = ((sd && sd.building) || []).filter(function (b) {
    return String(b.id) === '6004201';
  })[0];
  if (ark) {
    var r1455 = await sendAsync(RID.KVK_ALLIANCE_BUILDING_DETAIL, { id: ark.uuid });
    out.detail6004201 = { s: r1455.s, d: parse(r1455.d) };
  } else {
    out.detail6004201 = 'ark not in smallmap';
  }
  // 4) 自身坐标（对照）
  try {
    var DC = req('DataCenter');
    var DATA = DC && (DC.DATA || (DC.default && DC.default.DATA));
    var u = DATA && DATA.UserData;
    var wc = u && u.WorldCoord;
    out.self = wc ? { x: wc.x, y: wc.y } : null;
  } catch (e) {
    out.errors.push('self: ' + e.message);
  }
  // 5) 在途方舟行军（marchType=41）目标点：游戏侧行军列表
  try {
    var MSC = req('MarchStorageController');
    MSC = MSC && (MSC.default || MSC);
    var mi = MSC && (MSC.instance || (MSC.getInstance && MSC.getInstance()));
    var list = mi && (mi.marchList || mi._marchList || (mi.getData && mi.getData()));
    out.marchRawType = Object.prototype.toString.call(list);
    if (Array.isArray(list)) {
      out.arkMarches = list
        .filter(function (m) {
          return m && (m.marchType === 41 || (m.marchInfo && m.marchInfo.marchType === 41));
        })
        .map(function (m) {
          return {
            target_tx: m.target_tx,
            target_ty: m.target_ty,
            mi: m.marchInfo && {
              tx: m.marchInfo.tx,
              ty: m.marchInfo.ty,
              target: m.marchInfo.target,
            },
          };
        });
    }
  } catch (e) {
    out.errors.push('marches: ' + e.message);
  }
  var s = JSON.stringify(out);
  console.log(s.length > 40000 ? s.slice(0, 40000) + '...[TRUNCATED]' : s);
  copy(s);
  ('PROBE2_DONE — 已 copy');
})();
