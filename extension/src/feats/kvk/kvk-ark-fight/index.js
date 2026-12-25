/**
 * KVK 赛季 · 参与方舟争夺（kvkArkFight）M5 实现。
 *
 * 状态区 3 行只读（KVK 赛季 / 当前阶段 / 运行状态；覆盖数只在地图抬头）；设置区 = 方舟位置只读小地图（kvkarkmap，
 * 按真实坐标投影、方舟点位 + 我的位置、不绑点击、可收起）、队列行（kvkark：预设 + 目标方舟多选）、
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
import { KVK_ARK_LIVE_READY } from './constants.js';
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
      type: 'kvkark',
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
