/**
 * 领域寻宝礼包「已兑」误判取证探针 v1（控制台整段粘贴；只读：只发 841/3103 查询，绝不发 9849）。
 *
 * 用法：登录出问题的号并进入游戏页面（Console 上下文 = top）→ 整段粘贴 → 把输出的 JSON 全部贴回。
 * 前置：dev 构建（window.pocketcc 在场）+ 已登录；release 构建无调试面。
 *
 * 核对目标（回答「服务器数据能否区分昨天/今天」）：
 * - live       = 游戏自己的 ActivityController 数据（游戏 UI「今日剩余N次」读的就是它）；
 * - full841    = 841 全量快照（扩展 activityHub 的同源数据）；
 * - single3103 = 3103 单活动权威重查（候选的新鲜度信号）。
 * 每个源分别看 quotaShared(extra.diamondBuyCount) / quotaMap(extra.diamondBuyCountMap)：
 * - hasField=false → 该源没下发配额字段（扩展按未知处理；hub 浅合并会留着旧值不洗掉）；
 * - 若 3103 带配额字段且与 live 一致 → 「先 3103 复核再信配额=0」方案可行；
 * - 若 3103 也不带该字段 → 配额字段本身不可作跨日判据，只能靠本地成功日戳。
 * stamp = 扩展落盘的 domainTreasureGift.resolved 日戳（误锁的直接证据）。
 */
(() => {
  const P = window.pocketcc;
  if (!P || !P.net || !P.gameApi) {
    console.log(
      '[dt-gift-diag] window.pocketcc 未就绪：需要 dev 构建 + 游戏页 top 上下文 + 已登录',
    );
    return;
  }
  const GD = P.gameApi.gameData;
  const TYPE = 279;
  const out = { at: new Date().toISOString() };
  window.pocketcc.lastDtGiftDiag = out;

  const parseData = function (d) {
    if (d == null) return null;
    if (typeof d === 'object') return d;
    try {
      return JSON.parse(d);
    } catch (e) {
      return null;
    }
  };
  const summarize = function (a) {
    if (!a) return null;
    const extra = a.extra && typeof a.extra === 'object' ? a.extra : null;
    const shared = extra ? extra.diamondBuyCount : undefined;
    const map = extra ? extra.diamondBuyCountMap : undefined;
    return {
      id: a.id != null ? String(a.id) : null,
      type: a.type,
      begintime: a.begintime,
      endtime: a.endtime,
      typePara3: a.type_para3 != null ? String(a.type_para3) : null,
      extraKeys: extra ? Object.keys(extra) : [],
      quotaShared: shared === undefined ? '<absent>' : shared,
      hasShared: shared !== undefined && shared !== null,
      quotaMap: map === undefined ? '<absent>' : map,
      hasMap: map !== undefined && map !== null,
      snakeBuyCount:
        extra && extra.diamond_buy_count !== undefined ? extra.diamond_buy_count : '<absent>',
      drawNum: extra && extra.draw_num !== undefined ? extra.draw_num : '<absent>',
      nowRound: extra && extra.now_round !== undefined ? extra.now_round : '<absent>',
    };
  };
  // type_para3 复刻 model.js 拆法：逗号拆条目、| 拆字段 [rewardId,limitType,?,钻石价,百分比,标题键]
  const dailyEntries = function (typePara3) {
    const raw = typePara3 == null ? '' : String(typePara3).trim();
    if (!raw) return [];
    return raw
      .split(',')
      .map(function (seg, i) {
        const p = seg.split('|');
        return {
          index: i,
          limitType: Number(p[1]),
          diamondPrice: Number(p[3]),
          titleKey: p[5] != null ? String(p[5]).trim() : '',
        };
      })
      .filter(function (e) {
        return e.limitType === 1;
      });
  };

  (async function () {
    out.serverTime = GD.serverTime();
    out.nextDailyReset = GD.nextDailyResetTs();
    out.gameDay = Math.floor((out.serverTime - 57600) / 86400);

    // ① 扩展落盘日戳（误锁证据）
    try {
      out.stamp = await P.storage.data.get('domainTreasureGift.resolved');
    } catch (e) {
      out.stamp = '<read failed: ' + (e && e.message) + '>';
    }

    // ② 游戏 live 数据（UI 口径）
    try {
      const m = P.gameApi.game.get('ActivityController');
      const ctrl = m && m.ActivityController && m.ActivityController.Instance;
      const list =
        ctrl && typeof ctrl.getActivityList === 'function' ? ctrl.getActivityList() : null;
      out.live = summarize(
        (list || []).find(function (a) {
          return Number(a && a.type) === TYPE;
        }),
      );
    } catch (e) {
      out.live = '<threw: ' + (e && e.message) + '>';
    }

    // ③ 841 全量快照（hub 同源）
    try {
      const r841 = await P.net.sendGuarded(841, {}, { protocol: 'send', gate: false });
      out.r841 = { ok: !!(r841 && r841.ok), code: r841 ? r841.code : '?' };
      const d841 = parseData(r841 && r841.data);
      const alist = d841 && Array.isArray(d841.alist) ? d841.alist : null;
      out.full841 = summarize(
        (alist || []).find(function (a) {
          return Number(a && a.type) === TYPE;
        }),
      );
    } catch (e) {
      out.full841 = '<threw: ' + (e && e.message) + '>';
    }

    // ④ 3103 单活动权威重查（用上面拿到的 id）
    const aid = (out.live && out.live.id) || (out.full841 && out.full841.id) || null;
    if (!aid) {
      out.single3103 = '<no activity id found (type=279 不在期?)>';
    } else {
      try {
        const r3103 = await P.net.sendGuarded(3103, { id: aid }, { protocol: 'send', gate: false });
        out.r3103 = { ok: !!(r3103 && r3103.ok), code: r3103 ? r3103.code : '?' };
        out.single3103 = summarize(parseData(r3103 && r3103.data));
      } catch (e) {
        out.single3103 = '<threw: ' + (e && e.message) + '>';
      }
    }

    // ⑤ 每日限购条目（含各源在该下标上的配额读数）
    const src =
      out.single3103 && out.single3103.typePara3
        ? out.single3103
        : out.full841 && out.full841.typePara3
          ? out.full841
          : out.live;
    out.dailyEntries = src ? dailyEntries(src.typePara3) : [];

    // ⑥ 人话结论
    const q = function (s) {
      if (!s || s.id == null) return 'missing';
      if (!s.hasShared && !s.hasMap) return 'no-field';
      const n =
        (s.hasShared && Number(s.quotaShared)) ||
        (s.hasMap && Number(s.quotaMap && s.quotaMap[0])) ||
        0;
      return 'remain=' + n;
    };
    out.verdict = {
      live: q(out.live),
      full841: q(out.full841),
      single3103: q(out.single3103),
      conclusion:
        out.single3103 && q(out.single3103) !== 'no-field'
          ? '3103 带配额字段：可作新鲜度信号（remain 与 live 是否一致见上）'
          : '3103 不带配额字段：配额不可跨日判据，「已兑」只能靠本地成功日戳',
    };

    console.log('[dt-gift-diag] ' + JSON.stringify(out, null, 2));
  })();
})();
