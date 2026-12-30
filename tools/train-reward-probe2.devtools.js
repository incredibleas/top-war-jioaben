/**
 * 雪原列车「品级→奖池」配置取证探针 v2（只读：不发包、不写游戏数据）。
 *
 * v1 遗留缺口（本轮补齐）：
 *   ① series_frost_train 整组枚举为空 → 改用 getTableDataById 逐行取（游戏就是这么读的），
 *      先取当前车 specId，再兜底扫 1001..1010；命中行整行原样导出（找品级名列/奖池引用列）。
 *   ② 品级名：客户端面板纯贴图（U[grade-1] 精灵），无文本键 → 看表行里有没有 name 类列；
 *      顺带翻译面板周边全部候选文本键，人工比对哪条像品级名。
 *   ③ 每品级完整物品宇宙：预览走 REWARD 表（52000030→行），本轮把 52082600..52082700
 *      区间的 REWARD 行全扫一遍（各品级预览可能各占一行），列内 itemId 全部翻译成名称。
 *   ④ 钻石余额读取修正：改走 gameData.diamondTotal()（v1 的 DataCenter 路径取不到）。
 *
 * 用法：游戏页 DevTools Console（上下文选 top、扩展面板能打开即满足）整段粘贴运行；
 *   输出同时挂到 window.__trainProbe2，回贴用：
 *   copy(JSON.stringify(window.__trainProbe2, null, 2))
 *
 * 只读边界：只调 l10n.tableRows/tableRow/text、gameConf.dataConfig、gameData 只读方法与内存字段，
 *   不触碰 net.sendPBV2 / requestMainData 等任何发包路径。
 */
(() => {
  const P = window.pocketcc;
  if (!P || !P.gameApi || !P.gameApi.l10n) {
    console.log('[train-probe2] window.pocketcc 未就绪：Console 上下文选 top，确认扩展已注入');
    return;
  }
  const L = P.gameApi.l10n;
  const GC = P.gameApi.gameConf;
  const C = P.gameApi.gameData;
  const safe = (fn) => {
    try {
      return { ok: true, v: fn() };
    } catch (e) {
      return { ok: false, err: String((e && e.message) || e) };
    }
  };
  const v = (r) => (r && r.ok ? r.v : null);
  const rowsOf = (name) => v(safe(() => L.tableRows(name))) || [];

  // ── 1) 当前车 specId（series_frost_train 主键 = baseInfo.specId）────────
  const td = v(safe(() => (C && C._cq26Transport ? C._cq26Transport() : null)));
  const ct = td && td.td && td.td.mainData ? td.td.mainData.curTrain : null;
  const specId = ct && ct.baseInfo ? String(ct.baseInfo.specId || '') : '';

  // ── 2) series_frost_train：specId 直取 + 1001..1010 兜底扫，整行导出 ────
  const trainRowHits = {};
  const tryTrainRow = (id) => {
    if (!id || trainRowHits[id]) return;
    const row = v(safe(() => L.tableRow('series_frost_train', String(id))));
    if (row) trainRowHits[id] = JSON.parse(JSON.stringify(row));
  };
  tryTrainRow(specId);
  for (let i = 1001; i <= 1010; i++) tryTrainRow(String(i));
  // 整组枚举兜底（v1 为空，若面板打开后游戏按需加载了组数据则此轮可命中）
  const trainGroupRows = rowsOf('series_frost_train');

  // ── 3) 预览 REWARD 行区间扫描（各品级预览可能各占一行）──────────────────
  const rewardHits = {};
  const cfgPreviewId = v(safe(() => String(GC.dataConfig(52000030))));
  for (let id = 52082600; id <= 52082700; id++) {
    const row = v(safe(() => L.tableRow('REWARD', String(id))));
    if (row) rewardHits[id] = JSON.parse(JSON.stringify(row));
  }

  // ── 4) 候选文本键翻译（面板区 harvested keys，人工比对哪条像品级名）──────
  const TEXT_KEYS = [
    'series_frost_silo411',
    'series_frost_silo427',
    'series_frost_silo431',
    'series_frost_silo440',
    'series_frost_silo452',
    'series_frost_silo453',
    'series_frost_silo455',
    'series_frost_soil2_text_102',
    'TransferServer420',
    'series_frost_train_1',
    'series_frost_train_2',
    'series_frost_train_3',
    'series_frost_train_4',
    'series_frost_train_5',
    'series_frost_train_name_1',
    'series_frost_train_name_2',
    'series_frost_train_name_3',
    'series_frost_train_name_4',
    'series_frost_train_name_5',
  ];
  const texts = {};
  TEXT_KEYS.forEach((k) => {
    const t = v(safe(() => L.text(k)));
    if (t != null && t !== '') texts[k] = t;
  });

  // ── 5) 涉及 itemId 全集：v1 实录 + 本轮表行里扫到的，全部翻译 ────────────
  const OBSERVED = [
    41142, 41141, 69159, 69359, 23044402, 2300003, 1700402, 1700403, 62908, 1000005, 1000006,
    820015, 820016,
  ];
  const itemIds = new Set(OBSERVED);
  const collectNums = (row) => {
    if (!row || typeof row !== 'object') return;
    for (const k of Object.keys(row)) {
      for (const p of String(row[k]).split(/[|,;/]/)) {
        const n = Number(p);
        if (Number.isFinite(n) && n > 1000 && n < 1e9) itemIds.add(n);
      }
    }
  };
  Object.values(trainRowHits).forEach(collectNums);
  trainGroupRows.forEach(collectNums);
  Object.values(rewardHits).forEach(collectNums);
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

  // ── 6) 实时态 + 钻石余额（diamondTotal 修正版）──────────────────────────
  const live = {
    specId,
    state: ct ? (ct.state != null ? ct.state : null) : null,
    rewardGrade: ct ? ct.rewardGrade : null,
    refreshNum: ct ? ct.selfRewardRefreshNum : null,
    baseReward:
      ct && ct.selfBaseReward
        ? ct.selfBaseReward.map((x) => ({ itemId: x.itemId, itemCount: x.itemCount }))
        : null,
    shareReward:
      ct && ct.selfShareReward
        ? ct.selfShareReward.map((x) => ({ itemId: x.itemId, itemCount: x.itemCount }))
        : null,
    diamond: v(safe(() => (C && C.diamondTotal ? C.diamondTotal() : null))),
  };

  const out = {
    train: { specId, rowHits: trainRowHits, groupRows: trainGroupRows },
    preview: { cfgRewardId: cfgPreviewId, rewardHits },
    texts,
    items,
    live,
  };
  window.__trainProbe2 = out;
  console.log(
    '[train-probe2] done. trainRows=' +
      Object.keys(trainRowHits).length +
      ' groupRows=' +
      trainGroupRows.length +
      ' rewardHits=' +
      Object.keys(rewardHits).length +
      ' texts=' +
      Object.keys(texts).length,
  );
  console.log('回贴：copy(JSON.stringify(window.__trainProbe2, null, 2))');
  return out;
})();
