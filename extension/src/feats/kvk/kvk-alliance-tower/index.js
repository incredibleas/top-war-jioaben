/**
 * KVK 赛季 · 堡垒电站（kvkAllianceTower）M2 实现。
 * 状态区 3 行只读；设置区双派兵模式 single/preset（mode / maxTeams / more / team / prior，more/prior 两模式均可见）。
 * 生产发包含闸已打开；测试仍可注入 liveReady:false 验证 fail-closed。
 * 引擎逻辑可经 tests 注入 liveReady 离线验证。不查 5151 配额、无 time/replenish、不写本地配额、不自动加速。
 * 联盟聊天放置推送（kvk_alliance_info_001 电力站/联盟堡垒）与 13201/10452 一样只触发只读重扫。
 */
import { reactor } from '../../../core/reactor.js';
import { kvk, gameData } from '../../../core/game-api.js';
import { worldState } from '../../../core/world/state.js';
import { bus, EVT } from '../../../core/bus.js';
import { createLog } from '../../../core/log.js';
import { netApi } from '../../../core/net.js';
import { march } from '../../../core/march.js';
import { Battle, marchTroopCount } from '../../../core/battle.js';
import { battlePresetOptions } from '../../../core/preset-label.js';
import {
  ALLIANCE_TOWER_LIVE_READY,
  PUSH_ALLIANCE_RECORD,
  PUSH_KVK_ALLIANCE_BUILDING_STATUS_CHANGE,
} from './constants.js';
import * as logic from './logic.js';
import { AllianceTowerEngine } from './engine.js';

const log = createLog('KVK-ALLIANCE-TOWER');

var ctxRef = null;
var installed = false;
var offSession = null;
var MCFG = logic.normalizeCfg({});

function safeCall(fn, fallback) {
  try {
    var v = fn();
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
  getPlayerPos: function () {
    return safeCall(function () {
      return gameData.myWorldPos();
    }, null);
  },
  // 地图级判据（不是赛季位）：永恒八国整季都能切回本服图，站错图的扫描/派兵由引擎整拍停手
  mapKind: function () {
    return worldState.mapKind();
  },
  marchTroopCount: marchTroopCount,
  liveReady: function () {
    return ALLIANCE_TOWER_LIVE_READY;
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

const engine = new AllianceTowerEngine(env);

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
  if (offSession) {
    try {
      offSession();
    } catch (e) {}
    offSession = null;
  }
  offSession = bus.on(EVT.SESSION_HEALTHY, function () {
    engine.handleSessionHealthy();
  });
  ctx.on.push(PUSH_KVK_ALLIANCE_BUILDING_STATUS_CHANGE, function () {
    engine.handleTowerPush();
  });
  ctx.on.push(PUSH_ALLIANCE_RECORD, function () {
    engine.handleAllianceRecordPush();
  });
  ctx.on.chat('push', function (p) {
    engine.handleChatPush(p);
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

function buildDefaults() {
  return logic.buildDefaults();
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
      key: '_towerStatus',
      type: 'text',
      label: '可入驻电站',
      status: true,
      get: function () {
        return logic.formatTowerCount(engine.getTowerCount());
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
          liveReady: ALLIANCE_TOWER_LIVE_READY,
          reason: engine.getReason(),
          wakeAt: engine.wakeAt(),
          now: Date.now(),
        });
      },
    },
    {
      key: 'mode',
      label: '派兵模式',
      type: 'select',
      options: [
        { value: 'single', label: '单兵' },
        { value: 'preset', label: '指定队列' },
      ],
    },
    {
      key: 'maxTeams',
      label: '最多派几队',
      type: 'number',
      min: 1,
      max: 20,
      step: 1,
      title: '本功能在电站同时占用的队列总数上限（在途 + 已入驻），1–20。',
      showIf: function (c) {
        return !!c && c.mode === 'single';
      },
    },
    {
      key: 'more',
      label: '允许同站多队',
      type: 'checkbox',
      hint: '开启时按容量允许同站多队；关闭时每站只留 1 队',
    },
    {
      key: 'team',
      label: '战斗预设',
      type: 'multiopts',
      options: battlePresetOptions(),
      chips: true,
      showIf: function (c) {
        return !!c && c.mode === 'preset';
      },
    },
    {
      key: 'prior',
      label: '候选站优先级',
      type: 'select',
      options: [
        { value: 0, label: '剩余时间最多优先' },
        { value: 1, label: '距离最近优先' },
      ],
    },
  ];
}

reactor.register({
  id: 'kvkAllianceTower',
  label: '堡垒电站',
  storageKey: 'pocketcc.feat.kvk_alliance_tower',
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
