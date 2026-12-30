/* global __require */
/**
 * 印石 · 猛犸突袭驻守玩家列表导出 CSV（游戏页控制台只读片段，纯游戏 API，不依赖 pocketcc）
 *
 * 用法：打开猛犸突袭「驻守」部队面板 → 游戏页控制台整段粘贴运行 → 自动下载 CSV。
 * 数据源：2177 SERIES_FROST_MONSTER_STRIKE_DEF_TROOP_INFO_OPEN，req `{}`，
 *   应答 `defTroopInfoList[]` 一条 = 一支驻守行军（实证 12-28 录制 20261228T020649：41~45 条/帧）。
 * 游戏原生件：__require('NetMgr').NET.sendPBV2（同 CQ26DBTroopsInfoPanel 发包口径）、
 *   __require('NRequestIdV2') 取协议号、__require('NumUtils').NumUtils.getLargeNumberShow 战力缩写
 *   （即面板「125M」同款换算）、__require('DataCenter').DATA.UserData.ServerId 取区号。
 * 口径：每玩家一行，按队列战力降序；列 = 日期时间(取数时刻, YYYY-MM-DD HH:mm:ss)/分组/UID/玩家名/队列战力/出征数(各槽 armyNum 求和)。
 *   UID 为 Int64（{_low,_high}），BigInt 拼接防精度丢失；只发这一条读协议，不触碰写动作。
 *   分组取自 tools/cq26/cq26-groups.devtools.js 装载的 window.CQ26_GROUPS（按玩家名精确匹配），未装载或查不到则留空。
 * 文件名：<区号>-猛犸突袭-<YYYYMMDD_HHMMSS>.csv
 */
(() => {
  if (typeof __require !== 'function') {
    console.error('游戏模块注册表 __require 不在场：等游戏加载完再跑');
    return;
  }

  const NET = __require('NetMgr') && __require('NetMgr').NET;
  if (!NET || typeof NET.sendPBV2 !== 'function') {
    console.error('NetMgr.NET 不可用');
    return;
  }
  const CMD =
    __require('NRequestIdV2').NRequestIdV2.SERIES_FROST_MONSTER_STRIKE_DEF_TROOP_INFO_OPEN; // 2177
  const fmtLarge = (v) => __require('NumUtils').NumUtils.getLargeNumberShow(v);

  let serverId = 0;
  try {
    const dc = __require('DataCenter');
    serverId = (dc && dc.DATA && dc.DATA.UserData && dc.DATA.UserData.ServerId) | 0;
  } catch (e) {
    /* 取不到区号时文件名落 unknown */
  }

  NET.sendPBV2(CMD, {}, null, (t) => {
    const ack = t && t.pbAckV2;
    const header = (ack && ack.header) || {};
    if (!ack || header.s !== 0) {
      console.error('2177 被拒 s=%s reason=%s', header.s, header.d);
      return;
    }
    let data = ack.data;
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data);
      } catch (e) {
        data = null;
      }
    }
    const list = (data && data.defTroopInfoList) || [];
    if (!list.length) {
      console.error('应答无 defTroopInfoList（当前无驻守或不在场次期）');
      return;
    }

    const i64 = (v) => {
      if (v == null) return '';
      if (typeof v === 'number') return String(v);
      return String((BigInt(v._high) << 32n) | (BigInt(v._low) & 0xffffffffn));
    };

    // 行军条目 → 玩家聚合
    const byPlayer = new Map();
    for (const march of list) {
      const uid = i64(march.uid);
      let info = {};
      try {
        info =
          typeof march.playerInfo === 'string'
            ? JSON.parse(march.playerInfo)
            : march.playerInfo || {};
      } catch (e) {
        /* 保留空 info */
      }
      const tv = march.troopView || {};
      const slots = (tv.armyPosViewList || []).filter((s) => s && s.armyNum > 0);
      if (tv.extraArmyPosView && tv.extraArmyPosView.armyNum > 0) slots.push(tv.extraArmyPosView);
      let row = byPlayer.get(uid);
      if (!row) {
        row = { name: info.username || '玩家' + uid, power: 0, troops: 0 };
        byPlayer.set(uid, row);
      }
      row.power += Number(tv.battlePower) || 0;
      for (const s of slots) row.troops += Number(s.armyNum) || 0;
    }

    const pad = (x) => String(x).padStart(2, '0');
    const d = new Date();
    const dateStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    const fileStamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

    const GROUPS = window.CQ26_GROUPS || {};
    const rows = [...byPlayer.entries()]
      .sort((a, b) => b[1].power - a[1].power)
      .map(([uid, r]) => [dateStr, GROUPS[r.name] ?? '', uid, r.name, fmtLarge(r.power), r.troops]);

    const esc = (x) => {
      const s = String(x);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const header2 = ['日期时间', '分组', 'UID', '玩家名', '队列战力', '出征数'];
    const csv = '\uFEFF' + [header2, ...rows].map((r) => r.map(esc).join(',')).join('\r\n');

    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${serverId || 'unknown'}-猛犸突袭-${fileStamp}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    const hit = rows.filter((r) => r[2] !== '').length;
    console.log(
      `已下载 ${a.download}：驻守行军 ${list.length} 支 / 玩家 ${rows.length} 人 / 命中分组 ${hit} 人${Object.keys(GROUPS).length ? '' : '（分组字典未装载，先跑 cq26-groups.devtools.js）'}`,
    );
  });
})();
