/**
 * KVK 赛季 · 击败混乱之源（kvkWorldBoss）M1 实现。
 * 状态区 7 行只读（读系统配置 / 状态，无本地次数配置与本地配额真相）；
 * 设置区 3 形态预设（0 不攻打 / 1–8 战斗N）；无自动补药、无自动撤田。
 * 生产发包含闸已打开；测试仍可注入 liveReady:false 验证 fail-closed。
 * 不自动撤田/不撤回、不换装换皮肤、不写本地配额。
 */
import { reactor } from '../../../core/reactor.js';
import { kvk } from '../../../core/game-api.js';
import { worldState } from '../../../core/world/state.js';
import { bus, EVT } from '../../../core/bus.js';
import { createLog } from '../../../core/log.js';
import { netApi } from '../../../core/net.js';
import { march } from '../../../core/march.js';
import { Battle, marchTroopCount } from '../../../core/battle.js';
import { battlePresetOptions } from '../../../core/preset-label.js';
import {
  CFG_WORLD_BOSS_DAILY_LIMIT,
  CFG_WORLD_BOSS_ENERGY_COST,
  CMD_FR_WORLD_BOSS_PANEL,
  PUSH_ENERGY,
  PUSH_USER_DATA_COMMON,
  WORLD_BOSS_LIVE_READY,
} from './constants.js';
import * as logic from './logic.js';
import { WorldBossEngine } from './engine.js';

const log = createLog('KVK-WORLD-BOSS');

var ctxRef = null;
var installed = false;
var MCFG = logic.normalizeCfg({});

function safeCall(fn, fallback) {
  try {
    var v = fn();
    return v === undefined ? fallback : v;
  } catch (e) {
    return fallback;
  }
}

function readLimit() {
  return logic.parseConfigNumber(
    safeCall(function () {
      return kvk.dataConfigValue(CFG_WORLD_BOSS_DAILY_LIMIT);
    }, null),
  );
}

function readUsed() {
  return safeCall(function () {
    return kvk.kvkWBANOptional();
  }, null);
}

function readCost() {
  return logic.parseConfigNumber(
    safeCall(function () {
      return kvk.dataConfigValue(CFG_WORLD_BOSS_ENERGY_COST);
    }, null),
  );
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
  // 地图级判据（不是赛季位）：永恒八国整季都能切回本服图，站错图的扫描/派兵由引擎整拍停手
  mapKind: function () {
    return worldState.mapKind();
  },
  marchTroopCount: marchTroopCount,
  liveReady: function () {
    return WORLD_BOSS_LIVE_READY;
  },
  alive: function () {
    return ctxRef ? ctxRef.alive() : false;
  },
  now: function () {
    return Date.now();
  },
  random: function () {
    return Math.random();
  },
  emitUI: function () {
    bus.emit(EVT.UI_REFRESH, {});
  },
  log: log,
};

const engine = new WorldBossEngine(env);

function install(ctx) {
  ctxRef = ctx;
  if (installed) return true;
  var n = ctx && ctx.net;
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
  ctx.on.push(PUSH_ENERGY, function () {
    engine.handleEnergyPush();
  });
  ctx.on.push(PUSH_USER_DATA_COMMON, function (ev) {
    engine.handleUserDataPush(ev);
  });
  ctx.on.resp(CMD_FR_WORLD_BOSS_PANEL, function (ev) {
    engine.handlePanelResp(ev);
  });
  engine.start();
}

function pause() {
  engine.stop();
}

function buildDefaults() {
  return logic.buildDefaults();
}

function buildFields() {
  var options = battlePresetOptions('不攻打');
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
      key: '_dailyLimit',
      type: 'text',
      label: '每日次数上限',
      status: true,
      get: function () {
        return logic.formatLimit(readLimit());
      },
    },
    {
      key: '_remaining',
      type: 'text',
      label: '今日剩余次数',
      status: true,
      get: function () {
        return logic.formatRemaining(readLimit(), readUsed());
      },
    },
    {
      key: '_energyCost',
      type: 'text',
      label: '每次体力消耗',
      status: true,
      get: function () {
        return logic.formatCost(readCost());
      },
    },
    {
      key: '_targetState',
      type: 'text',
      label: '当前状态',
      status: true,
      get: function () {
        return logic.describeCurrentStatus(
          safeCall(function () {
            return kvk.openStatus();
          }, null),
          engine.getPanel(),
          safeCall(function () {
            return kvk.originServerId();
          }, null),
        );
      },
    },
    {
      key: '_dailyReset',
      type: 'text',
      label: '每日重置',
      status: true,
      get: function () {
        var sec = logic.resetCountdown(
          safeCall(function () {
            return kvk.serverTime();
          }, null),
          safeCall(function () {
            return kvk.systemZeroTime();
          }, null),
        );
        return logic.formatReset(sec);
      },
    },
    {
      key: '_runStatus',
      type: 'text',
      label: '运行状态',
      status: true,
      get: function (c) {
        return logic.formatRunningStatus({
          enabled: !!(c && c.enabled),
          liveReady: WORLD_BOSS_LIVE_READY,
          reason: engine.getReason(),
          wakeAt: engine.wakeAt(),
          now: Date.now(),
        });
      },
    },
    {
      key: 'armyPreset',
      label: '陆军形态',
      type: 'select',
      options: options,
    },
    {
      key: 'oceanPreset',
      label: '海军形态',
      type: 'select',
      options: options,
    },
    {
      key: 'airPreset',
      label: '空军形态',
      type: 'select',
      options: options,
    },
  ];
}

reactor.register({
  id: 'kvkWorldBoss',
  label: '击败混乱之源',
  storageKey: 'pocketcc.feat.kvk_world_boss',
  symbols: [],
  kinds: ['kvk'],
  places: ['base', 'world'],
  offInCombat: true,
  available: function () {
    return kvk.isKVK() ? true : { ok: false, reason: 'KVK 赛季未开启' };
  },
  defaults: buildDefaults(),
  fields: buildFields(),
  toModuleCfg: logic.normalizeCfg,
  install: install,
  configure: configure,
  run: run,
  pause: pause,
});
