/* global __require */
/**
 * 印石 · 保卫能量（蓄能塔）驻守玩家列表导出 CSV（游戏页控制台只读片段，纯游戏 API，不依赖 pocketcc）
 *
 * 用法：打开蓄能塔-保卫能量面板 → 点「部队详情」让游戏侧收到过 22007 状态帧 → 游戏页控制台整段粘贴运行 → 自动下载 CSV。
 * 数据源（实录 12-30 录制 14179309129759/20261230）：
 *   2335 SERIES_FROST_ARK_TRIAL_MARCH_LIST_GET，req `{cid}`，应答 `infos[]` 一条 = 一名驻守玩家
 *     （playerInfo JSON 串含 username/level、uid、power 战力原值、serverId）；
 *   2334 SERIES_FROST_ARK_TRIAL_MARCH_DETAIL，req `{cid, uid}`（uid 字符串），应答 `armys[]`
 *     （pos/armyId/num）——出征数 = 各槽 num 求和，逐人串行补取（只读协议，约 100ms/人间隔）。
 * 游戏原生件：__require('NetMgr').NET.sendPBV2、__require('NRequestIdV2') 取协议号、
 *   __require('NumUtils').NumUtils.getLargeNumberShow 战力缩写（面板「97M」同款换算）、
 *   __require('CQ26Controller').getInstance().arkData.cid 取赛季 cid（源码 CQ26ArkData.updateData 逐字存 push 的 cid）、
 *   __require('DataCenter').DATA.UserData.ServerId 取区号。
 * 口径：每玩家一行，按战力降序；列 = 日期时间(取数时刻)/分组/UID/玩家名/队列战力/出征数。
 *   只发 2335 + 逐人 2334 两类读协议，不触碰写动作。
 *   分组取自 tools/cq26/cq26-groups.devtools.js 装载的 window.CQ26_GROUPS（按玩家名精确匹配），未装载或查不到则留空。
 * 文件名：<区号>-保卫能量-<YYYYMMDD_HHMMSS>.csv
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
  const REQ = __require('NRequestIdV2').NRequestIdV2;
  const CMD_LIST = REQ.SERIES_FROST_ARK_TRIAL_MARCH_LIST_GET || 2335;
  const CMD_DETAIL = REQ.SERIES_FROST_ARK_TRIAL_MARCH_DETAIL || 2334;
  const fmtLarge = (v) => __require('NumUtils').NumUtils.getLargeNumberShow(v);

  let cid = 0;
  try {
    const m = __require('CQ26Controller');
    const C = m && (m.CQ26Controller || m.default);
    const inst = C && (C.getInstance ? C.getInstance() : C.Instance);
    cid = (inst && inst.arkData && Number(inst.arkData.cid)) || 0;
  } catch (e) {
    /* 控制器不可用时下方统一报错 */
  }
  if (!cid) {
    console.error(
      '取不到 arkData.cid：先打开保卫能量面板（点一次「部队详情」）让 22007 状态帧到达再跑',
    );
    return;
  }

  let serverId = 0;
  try {
    const dc = __require('DataCenter');
    serverId = (dc && dc.DATA && dc.DATA.UserData && dc.DATA.UserData.ServerId) | 0;
  } catch (e) {
    /* 取不到区号时文件名落 unknown */
  }

  /** 发一条只读 PBV2，回 Promise<应答 data>；被拒/解析失败 reject */
  const ask = (cmd, body) =>
    new Promise((resolve, reject) => {
      NET.sendPBV2(cmd, body, null, (t) => {
        const ack = t && t.pbAckV2;
        const header = (ack && ack.header) || {};
        if (!ack || header.s !== 0) {
          reject(new Error(cmd + ' 被拒 s=' + header.s + ' reason=' + header.d));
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
        if (!data) reject(new Error(cmd + ' 应答不可解析'));
        else resolve(data);
      });
    });

  /** Int64 三形态（number/string/{_low,_high}）→ 十进制字符串 */
  const i64 = (v) => {
    if (v == null) return '';
    if (typeof v === 'number' || typeof v === 'string') return String(v);
    return String((BigInt(v._high) << 32n) | (BigInt(v._low) & 0xffffffffn));
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  ask(CMD_LIST, { cid })
    .then((data) => {
      const list = data.infos || [];
      if (!list.length) throw new Error('应答无 infos（当前无驻守或不在场次期）');
      console.log('驻守列表 %d 人，逐人取 2334 出征数…', list.length);

      const rows = list.map((e) => {
        let info = {};
        try {
          info = typeof e.playerInfo === 'string' ? JSON.parse(e.playerInfo) : e.playerInfo || {};
        } catch (err) {
          /* 保留空 info */
        }
        return {
          uid: i64(e.uid),
          name: info.username || '玩家' + i64(e.uid),
          power: Number(e.power) || 0,
          troops: 0,
        };
      });

      // 逐人串行补出征数，单人失败只记 0 不中断
      const fill = rows.reduce(
        (chain, row) =>
          chain
            .then(() => ask(CMD_DETAIL, { cid, uid: row.uid }))
            .then((d) => {
              for (const a of d.armys || []) row.troops += Number(a.num) || 0;
            })
            .catch(() => {})
            .then(() => sleep(100)),
        Promise.resolve(),
      );

      return fill.then(() => rows);
    })
    .then((rows) => {
      const pad = (x) => String(x).padStart(2, '0');
      const d = new Date();
      const dateStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
      const fileStamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

      const GROUPS = window.CQ26_GROUPS || {};
      rows.sort((a, b) => b.power - a.power);
      const table = rows.map((r) => [
        dateStr,
        GROUPS[r.name] ?? '',
        r.uid,
        r.name,
        fmtLarge(r.power),
        r.troops,
      ]);

      const esc = (x) => {
        const s = String(x);
        return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      };
      const header = ['日期时间', '分组', 'UID', '玩家名', '队列战力', '出征数'];
      const csv = '\uFEFF' + [header, ...table].map((r) => r.map(esc).join(',')).join('\r\n');

      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${serverId || 'unknown'}-保卫能量-${fileStamp}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      const hit = table.filter((r) => r[1] !== '').length;
      console.log(
        `已下载 ${a.download}：驻守玩家 ${rows.length} 人 / 命中分组 ${hit} 人${Object.keys(GROUPS).length ? '' : '（分组字典未装载，先跑 cq26-groups.devtools.js）'}`,
      );
    })
    .catch((err) => console.error('导出失败：', err.message));
})();
