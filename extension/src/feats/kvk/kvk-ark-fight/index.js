/**
 * KVK 赛季 · 参与方舟争夺（kvkArkFight）M5 实现。
 *
 * 状态区 3 行只读（KVK 赛季 / 当前阶段 / 运行状态；覆盖数只在地图抬头）；设置区 = 方舟位置只读小地图（kvkarkmap，
 * 按真实坐标投影、方舟点位 + 我的位置、不绑点击、可收起）、队列行（dynlist 复杂档：预设 + 目标方舟多选）、
 * 轮换策略下拉（败退轮换 onReturn 默认 / 每场轮换 perRound）、队列不够时撤普通田单勾选（recallFarm 默认未勾）。
 * 引擎按 §3.5 的时间窗（stages + fr_kvk_ark_match）派 902 `marchType=41`；目标/场次/表读不到一律整拍停手。
 * 测试可注入 liveReady:false 验证零发包、零定时器。
 */
import { reactor } from '../../../core/reactor.js';
import { kvk } from '../../../core/game-api.js';
import { worldState } from '../../../core/world/state.js';
import { bus, EVT } from '../../../core/bus.js';
import { createLog } from '../../../core/log.js';
import { netApi } from '../../../core/net.js';
import { march } from '../../../core/march.js';
import { Battle } from '../../../core/battle.js';
import { KVK_ARK_LIVE_READY, ARK_MAX_ROWS, ARK_PRESET_MAX } from './constants.js';
import { presetLabel } from '../../../core/preset-label.js';
import { deriveArks } from '../../../core/kvk-ark-meta.js';
import * as logic from './logic.js';
import { ArkFightEngine } from './engine.js';

const log = createLog('KVK-ARK-FIGHT');

let ctxRef = null;
let installed = false;
let offSession = null;
let MCFG = logic.normalizeCfg({});

const env = {
  getNet: function () {
    return (ctxRef && ctxRef.net) || netApi || null;
  },
  getKvk: function () {
    return kvk;
  },
  getMarch: function () {
    return march;
  },
  getBattle: function () {
    return Battle;
  },
  // 地图级判据：赛季位为真但人切回本服图时整拍停手（KVK 图的方舟坐标在别的图上不成立）
  mapKind: function () {
    return worldState.mapKind();
  },
  liveReady: function () {
    return KVK_ARK_LIVE_READY;
  },
  alive: function () {
    return ctxRef ? ctxRef.alive() : false;
  },
  emitUI: function () {
    bus.emit(EVT.UI_REFRESH, {});
  },
  log: log,
};

const engine = new ArkFightEngine(env);

function install(ctx) {
  ctxRef = ctx;
  if (installed) return true;
  const n = ctx && ctx.net;
  if (!n || typeof n.install !== 'function') {
    log.warn('install failed. missing=pocketcc.net');
    return false;
  }
  if (!n.install()) {
    log.warn('install failed: net.install returned false');
    return false;
  }
  installed = true;
  log.info('installed.');
  return true;
}

function configure(cfg) {
  MCFG = logic.normalizeCfg(cfg);
  engine.configure(MCFG);
  return MCFG;
}

function run(ctx) {
  ctxRef = ctx;
  engine.configure(MCFG);
  if (offSession) {
    try {
      offSession();
    } catch (e) {}
    offSession = null;
  }
  offSession = bus.on(EVT.SESSION_HEALTHY, function () {
    engine.handleSessionHealthy();
  });
  engine.start();
}

function pause() {
  engine.stop();
  if (offSession) {
    try {
      offSession();
    } catch (e) {}
    offSession = null;
  }
}

/** 当前形态方舟数（表未就绪 0：只回显已选序号，不丢设置）。迁自旧 kvkark 字段类型，2026-12-30 添加器统一 */
function arkTotal() {
  try {
    return deriveArks(kvk).length;
  } catch (e) {
    return 0;
  }
}

/** 目标摘要：未指定 / 全部 N 座 / 前 3 个 +余数 */
function arkSummaryOf(picked, total) {
  const list = Array.isArray(picked) ? picked : [];
  if (!list.length) return '未指定';
  if (total > 0 && list.length >= total) return '全部 ' + total + ' 座';
  const head = list
    .slice(0, 3)
    .map((n) => n + '号')
    .join('/');
  return list.length > 3 ? head + ' +' + (list.length - 3) : head;
}

/** 预设候选：0 单兵（可多行）/ 1–8 战斗预设整表互斥，占用置灰防呆（替代旧「等价交换」） */
function arkPresetOptions(_c, q) {
  const arr = (q && q.arr) || [];
  const idx = q && typeof q.idx === 'number' ? q.idx : -1;
  const used = {};
  arr.forEach((r, i) => {
    const p = Number(r && r.preset);
    if (i !== idx && Number.isInteger(p) && p !== 0) used[p] = true;
  });
  const out = [];
  for (let p = 0; p <= ARK_PRESET_MAX; p++) {
    const label = p === 0 ? '单兵' : presetLabel(p);
    out.push(
      used[p]
        ? { value: p, label: label, dis: true, title: '已被其它队伍占用，先释放或换一支' }
        : { value: p, label: label },
    );
  }
  return out;
}

/** 方舟候选：1–N + 草稿已选越界序号回显（换形态/换季不静默改设置） */
function arkTargetOptions(_c, q) {
  const total = arkTotal();
  const d = (q && q.draft) || {};
  const picked = (Array.isArray(d.arks) ? d.arks : []).map(Number).filter(Boolean);
  const nums = [];
  for (let n = 1; n <= total; n++) nums.push(n);
  picked.forEach((n) => {
    if (nums.indexOf(n) === -1) nums.push(n);
  });
  nums.sort((a, b) => a - b);
  if (!nums.length) return [{ value: 0, label: '方舟表未就绪', dis: true }];
  return nums.map((n) => ({
    value: n,
    label: n + '号',
    title: total > 0 && n > total ? '当前形态无此号（保留原设置）' : undefined,
  }));
}

/** 行摘要：名 = 预设名（0=单兵），值 = 目标方舟摘要 */
function arkRowSummary(row) {
  const p = Number(row && row.preset);
  return {
    name: p === 0 ? '单兵' : p > 0 ? presetLabel(p) : '未选预设',
    val: arkSummaryOf(Array.isArray(row && row.arks) ? row.arks : [], arkTotal()),
  };
}

/** 新行默认：单兵（旧 kvkark 加行口径——单兵不占互斥，首行即单兵再自行换预设） */
function arkNewRule() {
  return { preset: 0, arks: [] };
}

function buildFields() {
  return [
    {
      key: '_kvkSeason',
      type: 'text',
      label: 'KVK 赛季',
      status: true,
      get: function () {
        return logic.kvkSeasonText(kvk);
      },
    },
    {
      key: '_phase',
      type: 'text',
      label: '当前阶段',
      status: true,
      get: function () {
        return logic.formatPhase(kvk, Date.now());
      },
    },
    {
      key: '_runStatus',
      type: 'text',
      label: '运行状态',
      status: true,
      get: function (c) {
        return logic.formatRunStatus({
          enabled: !!(c && c.enabled),
          liveReady: KVK_ARK_LIVE_READY,
          reason: engine.getReason(),
          wakeAt: engine.wakeAt(),
          now: Date.now(),
        });
      },
    },
    {
      key: '_arkMap',
      label: '方舟位置',
      type: 'kvkarkmap',
    },
    {
      key: 'rotation',
      label: '队列轮换',
      type: 'select',
      options: [
        { value: 'onReturn', label: '败退轮换' },
        { value: 'perRound', label: '每场轮换' },
      ],
      hint: '败退轮换：驻守期间不主动撤回，被打败或自动回城后改派下一座；每场轮换：每场结束撤回并等回城确认后派下一座',
    },
    {
      key: 'rows',
      label: '方舟队列',
      type: 'dynlist',
      // 复杂档（2026-12-30 由旧 kvkark 行编辑器迁统一添加器）：行=「预设名 | 目标方舟摘要」+ ✎ 弹层表单；
      // 存储形状与旧档同形 {preset,arks}，零迁移；引擎 normalizeRows 兜底不变
      addNoun: '队伍',
      max: ARK_MAX_ROWS,
      form: [
        { key: 'preset', label: '出征预设', kind: 'select', options: arkPresetOptions },
        { key: 'arks', label: '目标方舟', kind: 'multichips', options: arkTargetOptions },
      ],
      summary: arkRowSummary,
      newRule: arkNewRule,
      hint: '一行一支队伍，同时只在一座方舟；0 单兵可多行、战斗 1–8 整表互斥（占用置灰），目标全不选 = 该队不派。',
    },
    {
      key: 'recallFarm',
      type: 'checkbox',
      label: '队列不够时撤普通田',
      hint: '仅在没有空闲队列时撤回 1 支普通田采集队让位；不撤中立区采集队，默认不勾',
    },
  ];
}

reactor.register({
  id: 'kvkArkFight',
  label: '参与方舟争夺',
  storageKey: 'pocketcc.feat.kvk_ark_fight',
  symbols: [],
  kinds: ['kvk'],
  places: ['base', 'world'],
  offInCombat: true,
  available: function () {
    return kvk.isKVK() ? true : { ok: false, reason: 'KVK 赛季未开启' };
  },
  defaults: logic.buildDefaults(),
  fields: buildFields(),
  toModuleCfg: logic.normalizeCfg,
  install: install,
  configure: configure,
  run: run,
  pause: pause,
});
