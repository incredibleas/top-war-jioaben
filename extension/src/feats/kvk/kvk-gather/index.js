/**
 * KVK 赛季 · 中立区采集（kvkGather）M3 实现。
 *
 * 状态区 4 行只读（目标区由引擎自动选址后回填）；设置区只有采集队伍行（kvkgather，行内含加速档位）。
 * 选区不再由用户勾选：运行期按「已开放 → 最高档 → 离自身最近」自动选一个中立区。
 * 生产发包含闸已打开（901 只读扫描 + 902/920 派兵）；902 只派坐标落在目标区多边形内的资源点，
 * 判不了（形态无几何/坐标不可读）一律不派；N 行配置最多 N 支在采（区内 GATHER_RESOURCE 行军占额度），
 * 测试可注入 areaResolver/areaAttributionReady 覆盖判定。
 * 引擎可经 tests 注入 liveReady:false 验证零发包、零定时器。
 * 运行期另有一道地图门（worldState.mapKind）：赛季位为真但人切回了本服图时整拍停手——永恒八国整季都能来回切图。
 */
import { reactor } from '../../../core/reactor.js';
import { kvk, l10n } from '../../../core/game-api.js';
import { worldState } from '../../../core/world/state.js';
import { bus, EVT } from '../../../core/bus.js';
import { createLog } from '../../../core/log.js';
import { netApi } from '../../../core/net.js';
import { march } from '../../../core/march.js';
import { Battle } from '../../../core/battle.js';
import * as map from '../../../core/map.js';
import { KVK_GATHER_LIVE_READY } from './constants.js';
import * as logic from './logic.js';
import { KvkGatherEngine } from './engine.js';

const log = createLog('KVK-GATHER');

let ctxRef = null;
let installed = false;
let offSession = null;
let MCFG = logic.normalizeCfg({});

function safeCall(fn, fallback) {
  try {
    const v = fn();
    return v === undefined ? fallback : v;
  } catch (e) {
    return fallback;
  }
}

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
  getMap: function () {
    return map;
  },
  getPlayerPos: function () {
    return safeCall(function () {
      return kvk.selfPos();
    }, null);
  },
  // 地图级判据（不是赛季位）：永恒八国整季都能切回本服图，站错图的扫描/派兵由引擎整拍停手
  mapKind: function () {
    return worldState.mapKind();
  },
  l10n: l10n,
  liveReady: function () {
    return KVK_GATHER_LIVE_READY;
  },
  alive: function () {
    return ctxRef ? ctxRef.alive() : false;
  },
  now: function () {
    return Date.now();
  },
  emitUI: function () {
    bus.emit(EVT.UI_REFRESH, {});
  },
  log: log,
};

const engine = new KvkGatherEngine(env);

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
      key: '_areaOpen',
      type: 'text',
      label: '资源区状态',
      status: true,
      get: function () {
        return logic.formatAreaOpen(kvk);
      },
    },
    {
      key: '_target',
      type: 'text',
      label: '目标区域',
      status: true,
      get: function () {
        return logic.formatTarget(kvk, engine.getState());
      },
    },
    {
      key: '_runStatus',
      type: 'text',
      label: '运行状态',
      status: true,
      get: function (c) {
        return logic.formatRunStatus(c, engine.getState());
      },
    },
    {
      key: 'rows',
      label: '采集队伍',
      type: 'kvkgather',
    },
  ];
}

reactor.register({
  id: 'kvkGather',
  label: '中立区采集',
  storageKey: 'pocketcc.feat.kvk_gather',
  symbols: [],
  kinds: ['kvk'],
  places: ['base', 'world'],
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
