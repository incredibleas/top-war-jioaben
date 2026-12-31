/**
 * 雪原列车「品级→奖池」配置取证探针 v1（只读：不发包、不写游戏数据）。
 *
 * 目的（一次跑完四项）：
 *   ① series_frost_train 全行原样导出（品级定义/奖池引用列，判读"同品级池是否固定"）；
 *   ② series_frost_train_refresh 全行原样导出（刷新费用阶梯：refreshNum → cost_item）；
 *   ③ 列车奖池出现过的全部 itemId 的 ITEM 行 + 译文名（69159/69359 是否两项，一并判清）；
 *   ④ 当前车实时态：rewardGrade / selfBaseReward / selfShareReward / 已刷次数 / 钻石余额。
 *
 * 用法：游戏页 DevTools Console（上下文选 top、扩展面板能打开即满足）整段粘贴运行；
 *   输出同时挂到 window.__trainProbe，回贴用：
 *   copy(JSON.stringify(window.__trainProbe, null, 2))
 *
 * 只读边界：只调 l10n.tableRows/tableRow/text、gameConf.dataConfig 与内存字段读取，
 *   不触碰 net.sendPBV2 / requestMainData 等任何发包路径。
 */
(() => {
  const P = window.pocketcc;
  if (!P || !P.gameApi || !P.gameApi.l10n) {
    console.log('[train-probe] window.pocketcc 未就绪：Console 上下文选 top，确认扩展已注入');
    return;
  }
  const L = P.gameApi.l10n;
  const GC = P.gameApi.gameConf;
  const safe = (fn) => {
    try {
      return { ok: true, v: fn() };
    } catch (e) {
      return { ok: false, err: String((e && e.message) || e) };
    }
  };
  const v = (r) => (r && r.ok ? r.v : null);

  // ── 1) 两张配置表原样导出 ──────────────────────────────────────────────
  const rowsOf = (name) => v(safe(() => L.tableRows(name))) || [];
  const trainRows = rowsOf('series_frost_train');
  const refreshRows = rowsOf('series_frost_train_refresh');

  // ── 2) 奖池涉及 itemId：表里扫到的 + 实录出现过的，统一解析 ITEM 行与译文 ──
  const OBSERVED = [
    41142, 41141, 69159, 69359, 23044402, 2300003, 1700402, 1700403, 62908, 1000005, 1000006,
    820015, 820016,
  ];
  const itemIds = new Set(OBSERVED);
  const collectNums = (row) => {
    if (!row || typeof row !== 'object') return;
    for (const k of Object.keys(row)) {
      const val = row[k];
      const parts = String(val).split(/[|,]/);
      for (const p of parts) {
        const n = Number(p);
        if (Number.isFinite(n) && n > 1000 && n < 1e9) itemIds.add(n);
      }
    }
  };
  trainRows.forEach(collectNums);
  const items = {};
  for (const id of itemIds) {
    const row = v(safe(() => L.tableRow('item', String(id))));
    if (row) {
      items[id] = {
        name: row.name,
        text: v(safe(() => L.text(String(row.name)))),
        quality: row.quality != null ? row.quality : row.color,
        type: row.type,
        para1: row.para1,
      };
    }
  }

  // ── 3) 预览奖池配置（游戏 getPreviewRewardItems 用的 52000030 → REWARD 行）──
  const previewCfgId = 52000030;
  const previewId = v(safe(() => String(GC.dataConfig(previewCfgId))));
  const previewReward = previewId
    ? v(safe(() => L.tableRow('REWARD', String(Number(previewId)))))
    : null;

  // ── 4) 当前车实时态（同帧拆标量，不外泄游戏对象引用）──────────────────
  const live = v(
    safe(() => {
      const C = P.gameApi.gameData;
      const md = C && C.cq26TrainMainData ? C.cq26TrainMainData() : null;
      const td =
        P.gameApi.gameData && P.gameApi.gameData._cq26Transport
          ? P.gameApi.gameData._cq26Transport()
          : null;
      const ct = td && td.td && td.td.mainData ? td.td.mainData.curTrain : null;
      const gold = v(
        safe(() => {
          const DC = P.game.get('DataCenter');
          return DC && DC.DATA && DC.DATA.UserData ? DC.DATA.UserData.Resource.Gold : null;
        }),
      );
      return {
        mainDataPresent: !!md,
        state: md ? md.state : null,
        rewardGrade: md ? md.rewardGrade : null,
        refreshNum: md ? md.refreshNum : null,
        selfOn: md ? md.selfOn : null,
        gold: gold && gold.ok ? gold.v : null,
        baseReward:
          ct && ct.selfBaseReward
            ? ct.selfBaseReward.map((x) => ({ itemId: x.itemId, itemCount: x.itemCount }))
            : null,
        shareReward:
          ct && ct.selfShareReward
            ? ct.selfShareReward.map((x) => ({ itemId: x.itemId, itemCount: x.itemCount }))
            : null,
        towerInfo4: (() => {
          const info = td && td.ctrl ? td.ctrl.info : null;
          const t =
            info && info.towerInfoList
              ? info.towerInfoList.find((x) => Number(x.towerId) === 4)
              : null;
          return {
            ctrlInfoLoaded: !!info,
            status: td && td.ctrl && td.ctrl.status ? td.ctrl.status.status : null,
            tower4: t ? { status: t.status, progressPercent: t.progressPercent } : null,
          };
        })(),
      };
    }),
  );

  const out = {
    trainRows,
    refreshRows,
    items,
    preview: { cfgId: previewCfgId, rewardId: previewId, rewardRow: previewReward },
    live,
  };
  window.__trainProbe = out;
  console.log(
    '[train-probe] done. trainRows=' + trainRows.length + ' refreshRows=' + refreshRows.length,
  );
  console.log('回贴：copy(JSON.stringify(window.__trainProbe, null, 2))');
  return out;
})();
