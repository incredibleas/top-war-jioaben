/**
 * KVK 赛季图只读探针 v1（控制台整段粘贴；只读：不发包、不写游戏数据、不设定时器）。
 *
 * 用途（M0 公共底座 · 上实机前先跑）：
 *   ① 核对当前是否在 KVK 形态（C4/C8/C8S2）与 worldState 归一是否一致；
 *   ② 逐项 dump core/acl/kvk.js 只读投影：形态位 / 开放位 / 表前缀 / 赛季 id /
 *      kvk_data_config 关键配置切片（130137 / 910032 / 140040 / 140041 / 140007）/ kvkWBAN /
 *      openStatus / starNum / ServerTime / SystemZeroTime / 体力 / 采集预设号 / 服号；
 *   ③ 核对表前缀与配置值在三种图上的差异（fr_ / 裸名 / er_），为 M1–M6 实施留下实机证据；
 *   ④ 同时给出 ACL 与游戏原始符号的对照（只读 getter），用于确认符号漂移与兜底路径。
 *
 * 用法：游戏页 DevTools Console（上下文 top；面板能打开即 remote world 已注入）→ 整段粘贴运行。
 *   输出同时挂到 window.__kvkProbe，可 `copy(JSON.stringify(__kvkProbe, null, 2))` 回贴。
 *   建议在「曙光四国 / 永恒八国 / 曙光八国 S2」图内各跑一次。
 *
 * 只读边界：仅调用 game.get / worldState.refresh / gameApi.kvk 的只读投影与表只读查询；
 *   不调用 net.sendPBV2 / sendPB / sendGuarded，不写 UserData 或配置表行，不改插件状态。
 * 判读口径：
 * - out.form：c4=曙光四国 / c8=永恒八国 / c8s2=曙光八国 S2；非 KVK 图回 ''（此时其余字段多为降级值）；
 * - out.acl.tablePrefix 与 out.acl.tableNames 对照：fr_ / 裸名 / er_ 三选一；
 * - out.acl.seasonId 与 out.raw 的赛季来源对照：SeasonMatch seasonData.seasonId 优先；
 * - out.configs[*].value 为按当前赛季切片后的值；configs[*].row 保留原表行便于核对切片；
 * - out.acl.openStatus >= 6 即 rewardOpen=true；
 * - out.raw.symbols 为游戏原始符号在场性；若 ACL 显示降级而此处某符号在场 → 探测路径漂移，请回贴。
 */
(() => {
  const P = window.pocketcc;
  const K = P && P.gameApi && P.gameApi.kvk;
  if (!P || !P.game || !P.gameApi || !K) {
    console.log(
      '[kvk-probe] window.pocketcc / gameApi.kvk 未就绪：Console 上下文选 top、扩展 remote 已注入（面板能打开即满足）',
    );
    return;
  }
  const safe = (fn) => {
    try {
      return { ok: true, v: fn() };
    } catch (e) {
      return { ok: false, err: String((e && e.message) || e) };
    }
  };
  const v = (r) => (r && r.ok ? r.v : null);
  const brief = (x) => {
    if (x == null) return x;
    const t = typeof x;
    if (t === 'string') return x.length > 160 ? x.slice(0, 160) + '…' : x;
    if (t === 'number' || t === 'boolean') return x;
    if (t === 'object') {
      try {
        const s = JSON.stringify(x);
        return s.length > 320 ? s.slice(0, 320) + '…' : s;
      } catch (e) {
        return '[object]';
      }
    }
    return '[' + t + ']';
  };
  const apiGet = (name) => v(safe(() => P.game.get(name)));

  // ── 1) 场景快照 + 形态 / 开放位 / 表前缀 ───────────────────────────────────
  const world = v(safe(() => P.worldState.refresh()));
  const acl = {
    form: safe(() => K.form()),
    formName: safe(() => K.formName()),
    kind: safe(() => K.kind()),
    isKVK: safe(() => K.isKVK()),
    isC4: safe(() => K.isC4()),
    isC8: safe(() => K.isC8()),
    isC8S2: safe(() => K.isC8S2()),
    eightServerType: safe(() => K.eightServerType()),
    isC4Open: safe(() => K.isC4Open()),
    isC8Open: safe(() => K.isC8Open()),
    isC8S2Open: safe(() => K.isC8S2Open()),
    tablePrefix: safe(() => K.tablePrefix()),
    tableNames: {
      kvk_data_config: safe(() => K.tableName('kvk_data_config')),
      user_item: safe(() => K.tableName('user_item')),
    },
    seasonId: safe(() => K.seasonId()),
    openStatus: safe(() => K.openStatus()),
    rewardOpen: safe(() => K.rewardOpen()),
    kvkWBAN: safe(() => K.kvkWBAN()),
    tableReady: v(safe(() => P.gameApi.l10n && P.gameApi.l10n.tableReady())),
  };

  // ── 2) kvk_data_config 关键配置切片（M1–M6 依赖 130137 / 910032 / 140040 / 140041 / 140007）──
  const CONFIG_IDS = [130137, 910032, 140040, 140041, 140007];
  const configs = {};
  for (const id of CONFIG_IDS) {
    configs[id] = {
      value: safe(() => K.dataConfigValue(id)),
      row: safe(() => brief(K.tableRow('kvk_data_config', id))),
    };
  }
  const rawRows = v(safe(() => K.tableRows('kvk_data_config'))) || [];
  const seasonId = v(acl.seasonId);
  const seasonRows = v(safe(() => K.dataConfigRows(rawRows))) || [];

  // ── 3) 星档 / 玩家只读态 ────────────────────────────────────────────────────
  const starCfg = v(safe(() => K.starConfig())) || [];
  const powers = [20, 21, 40, 41, 60, 61, 80, 81, 100, 101];
  const starNums = {};
  for (const n of powers) starNums[n] = safe(() => K.starNum(n));

  const energyTypes = ['Action', 'ELECTRICITY', 'SPECIAL_RESOURCE', 'kvk_alliance_tec_donate'];
  const energies = {};
  for (const name of energyTypes) {
    energies[name] = {
      type: safe(() => K.energyType(name)),
      value: safe(() => K.energy(name)),
    };
  }
  const state = {
    serverTime: safe(() => K.serverTime()),
    systemZeroTime: safe(() => K.systemZeroTime()),
    useGatherMarch: safe(() => K.useGatherMarch()),
    serverId: safe(() => K.serverId()),
    originServerId: safe(() => K.originServerId()),
  };

  // ── 4) 游戏原始符号在场性（只读对照；不写任何字段） ──────────────────────────
  const raw = {
    userData: (() => {
      const DC = apiGet('DataCenter');
      const UD = DC && DC.DATA && DC.DATA.UserData;
      if (!UD) return null;
      const pick = (k) => safe(() => UD[k]);
      return {
        eightServerType: pick('eightServerType'),
        _eightServerType: pick('_eightServerType'),
        kvkWBAN: pick('kvkWBAN'),
        _kvkWBAN: pick('_kvkWBAN'),
        ServerId: pick('ServerId'),
        OriginServerId: pick('OriginServerId'),
        _systemZeroTime: pick('_systemZeroTime'),
        SystemZeroTime: pick('SystemZeroTime'),
      };
    })(),
    symbols: {
      GameTools: !!apiGet('GameTools'),
      KVKTools: !!apiGet('KVKTools'),
      CrossUtils: !!apiGet('CrossUtils'),
      SeasonMatchController: !!apiGet('SeasonMatchController'),
      NEightCountryController: !!apiGet('NEightCountryController'),
      EightCountryController: !!apiGet('EightCountryController'),
      PresetMarchController: !!apiGet('PresetMarchController'),
      TableManager: !!apiGet('TableManager'),
      TableName: !!apiGet('TableName'),
      GameDefine: !!apiGet('GameDefine'),
    },
    seasonMatch: (() => {
      const M = apiGet('SeasonMatchController');
      const C = M && (M.SeasonMatchController || M.default);
      const inst = v(
        safe(() => (C && typeof C.getInstance === 'function' ? C.getInstance() : null)),
      );
      if (!inst) return { found: !!C, instance: false };
      return {
        found: true,
        instance: true,
        seasonData: brief(v(safe(() => inst.seasonData))) || null,
        isC4Marching: safe(() => inst.isC4Marching()),
        isC8Marching: safe(() => inst.isC8Marching()),
        isC8S2Marching: safe(() => inst.isC8S2Marching()),
      };
    })(),
  };

  // ── 5) 输出与判读 ──────────────────────────────────────────────────────────
  const out = {
    at: new Date().toISOString(),
    world: world
      ? {
          kind: world.kind,
          place: world.place,
          phase: world.phase,
          gen: world.gen,
          reason: world.reason,
          raw: brief(world.raw),
        }
      : null,
    acl: acl,
    configs: configs,
    tableRows: { total: rawRows.length, seasonId: seasonId, matched: seasonRows.length },
    stars: { config: starCfg, nums: starNums },
    energies: energies,
    state: state,
    raw: raw,
    notes: [
      'form: c4=曙光四国 / c8=永恒八国 / c8s2=曙光八国 S2；非 KVK 图回空串，其余字段属降级读数。',
      'tableNames.kvk_data_config 应为 fr_kvk_data_config / kvk_data_config / er_kvk_data_config（按当前图）。',
      'configs[id].value 已按 seasonId 切分号段；configs[id].row 为原表行（截断），可核对切段是否正确。',
      'tableRows.matched 是 season_id === seasonId 严格相等的行数；seasonId 来源见 raw.seasonMatch.seasonData 与 acl.seasonId。',
      'energies[*].value 为 UserData.getEnergy 投影；name 不存在时 type=null 属预期。',
      '若 acl 读数为降级值但 raw.symbols 对应项为 true，说明 ACL 探测路径与游戏导出形态不一致，请回贴本对象。',
    ],
  };

  const parts = [];
  parts.push('form=' + (v(acl.form) || '∅') + '(' + (v(acl.formName) || '未识别') + ')');
  parts.push('world=' + (world ? world.kind + '/' + world.place : 'n/a'));
  parts.push('prefix=' + JSON.stringify(v(acl.tablePrefix)));
  parts.push('season=' + String(seasonId) + '/rows=' + seasonRows.length + '/' + rawRows.length);
  parts.push('openStatus=' + String(v(acl.openStatus)) + '/reward=' + String(v(acl.rewardOpen)));
  parts.push('kvkWBAN=' + String(v(acl.kvkWBAN)));
  out.verdict = parts.join('；');

  window.__kvkProbe = out;
  console.log('[kvk-probe] ' + out.verdict);
  console.log(out);
  return out;
})();
