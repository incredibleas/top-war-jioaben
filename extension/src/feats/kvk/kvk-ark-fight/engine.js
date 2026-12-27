/**
 * KVK 赛季 · 参与方舟争夺引擎（可注入 env，Node 可直测）。
 *
 * 口径（§3.5）：队列行为主体，每行 = 一支预设队（0 单兵 / 1–8 战斗预设）+ 1号–N号方舟多选；
 * 派兵走 902 `marchType=41`，只在该方舟场次窗口「开战前 advanceSec ～ 战斗结束」内派；
 * 状态完全由 856 只读投影重建：占位（type 41 + 目标坐标命中方舟）→ 驻守；投影消失/返程 → 行空闲；
 * 投影读走 march 快照（856 播种 + 10019 边沿 + 8s TTL 兑底，稳态零发包），快节拍 ARK_TICK_JITTER 随机化；
 * `perRound` 每场结束（争夺间隙）主动 904 撤回、等投影确认回城再派下一座；`onReturn` 只等自然回城改派；
 * 无空名额时 `recallFarm` 勾选才撤 1 条普通田（不撤中立区/遗迹田）。不加速、不做百分比补兵/战力阈值召回。
 * liveReady 为假时零定时器零发包（测试注入）。
 */
import { createCycle } from '../../../core/cycle.js';
import { createLog } from '../../../core/log.js';
import { CODE_NOT_SENT, parseData, rejectText, sleep } from '../../../core/util.js';
import {
  ARK_FOLLOWUP_MS,
  ARK_IDLE_MS,
  ARK_MAX_SLEEP_MS,
  ARK_POS_TTL_MS,
  ARK_RECALL_RETRY_MS,
  ARK_RETRY_MS,
  ARK_TICK_MS,
  ARK_TICK_JITTER,
  ARK_ADVANCE_SEC,
  CMD_KVK_SMALL_MAP_INFO,
  CMD_MARCH_WORLD_POINT,
  MARCH_TYPE_TO_KVK_WORLD_BUILD,
} from './constants.js';
import * as logic from './logic.js';

/** 快节拍随机时长（ARK_TICK_JITTER 区间内均匀取整毫秒）：消除定频唤醒的机振指纹 */
function arkTickDelay() {
  var lo = ARK_TICK_JITTER[0];
  var hi = ARK_TICK_JITTER[1];
  return lo + Math.floor(Math.random() * (hi - lo + 1));
}

export class ArkFightEngine {
  constructor(env) {
    this.env = env || {};
    this.log = this.env.log || createLog('KVK-ARK-FIGHT');
    this.cfg = logic.normalizeCfg({});
    this.running = false;
    /** @type {object[]} 最近一次派生的方舟目录（状态卡/地图共用） */
    this.arks = [];
    this.reason = '';
    /** @type {Object<number,{preset:number,marchId:string,arkNo:number,at:number,miss?:number}>} 行序号 → 在外行军（单兵可多行，不能用 preset 做行身份） */
    this.out = {};
    /** @type {Object<string,number>} marchId → 上次 904 时刻（限频，防重复刷） */
    this.recalled = {};
    /** @type {Object<number,number>} 行序号 → 上次派驻序号（轮换基线） */
    this.lastArk = {};
    this._wakeAt = 0;
    this._cycle = null;
    this._offHome = null;
    this._tickInFlight = false;
    /** @type {Map<string,{x:number,y:number}>|null} 1461 服务器建筑位（方舟 tile 权威源） */
    this._arkPos = null;
    /** @type {number} 上次 1461 成功取数时刻（ms） */
    this._arkPosAt = 0;
  }

  isLiveReady() {
    var v = this.env.liveReady;
    return typeof v === 'function' ? !!v() : !!v;
  }

  isAlive() {
    var v = this.env.alive;
    return typeof v === 'function' ? !!v() : true;
  }

  now() {
    var v = this.env.now;
    var n = typeof v === 'function' ? Number(v()) : Number(v);
    return Number.isFinite(n) ? n : Date.now();
  }

  kvkApi() {
    var v = this.env.getKvk;
    return typeof v === 'function' ? v() : this.env.kvk || null;
  }

  marchApi() {
    var v = this.env.getMarch;
    return typeof v === 'function' ? v() : this.env.march || null;
  }

  battleCtor() {
    var v = this.env.getBattle;
    return typeof v === 'function' ? v() : this.env.Battle || null;
  }

  netApi() {
    var v = this.env.getNet;
    return typeof v === 'function' ? v() : this.env.net || null;
  }

  /** 当前地图档（mapType 口径，不是赛季位）：赛季位为真时人仍可能站在本服图 */
  mapKindApi() {
    try {
      return typeof this.env.mapKind === 'function' ? String(this.env.mapKind() || '') : '';
    } catch (e) {
      return '';
    }
  }

  getArks() {
    return this.arks;
  }

  getReason() {
    return this.reason;
  }

  wakeAt() {
    return this._wakeAt;
  }

  _note(reason) {
    this.reason = reason || '';
  }

  _emitUI() {
    try {
      if (typeof this.env.emitUI === 'function') this.env.emitUI();
    } catch (e) {}
  }

  _safeNumber(api, name) {
    if (!api || typeof api[name] !== 'function') return null;
    try {
      var v = api[name]();
      var n = Number(v);
      return Number.isFinite(n) ? n : null;
    } catch (e) {
      return null;
    }
  }

  _safeCall(api, name, args) {
    if (!api || typeof api[name] !== 'function') return null;
    try {
      return api[name].apply(api, args || []);
    } catch (e) {
      return null;
    }
  }

  _sleep(ms) {
    if (typeof this.env.sleep === 'function') return Promise.resolve(this.env.sleep(ms));
    return sleep(ms);
  }

  _freeSlots(march) {
    if (march && typeof march.freeSlots === 'function') {
      try {
        var n = Number(march.freeSlots());
        if (Number.isFinite(n)) return n > 0 ? Math.floor(n) : 0;
      } catch (e) {}
    }
    if (march && typeof march.canMarch === 'function') {
      try {
        return march.canMarch() === true ? 1 : 0;
      } catch (e) {}
    }
    return 0;
  }

  _ensureCycle() {
    if (this._cycle) return this._cycle;
    if (!this.isLiveReady()) return null;
    var self = this;
    var factory = typeof this.env.createCycle === 'function' ? this.env.createCycle : createCycle;
    this._cycle = factory({
      run: function () {
        return self.tickOnce();
      },
      alive: function () {
        return self.running && self.isAlive() && self.isLiveReady();
      },
      fallback: ARK_TICK_MS,
      log: this.log,
      label: 'kvk-ark-fight',
    });
    return this._cycle;
  }

  configure(cfg) {
    var next = logic.normalizeCfg(cfg);
    var prev = this.cfg;
    this.cfg = next;
    // 队列行/预设变化后旧的行↔行军归属不再可信：清空轮换基线，交只读投影重建
    var same =
      prev &&
      prev.rows.length === next.rows.length &&
      prev.rows.every(function (r, i) {
        var n = next.rows[i];
        return n && r.preset === n.preset;
      });
    if (!same) {
      this.out = {};
      this.recalled = {};
      this.lastArk = {};
    }
    if (this.running && this.isAlive() && this.isLiveReady()) {
      var cycle = this._ensureCycle();
      if (cycle) cycle.kick();
    }
    this._emitUI();
  }

  start() {
    this.running = true;
    this.reason = '';
    this.out = {};
    this.recalled = {};
    this.lastArk = {};
    this.arks = [];
    this._wakeAt = 0;
    if (!this.isLiveReady()) {
      this._note('live-gate-off');
      this.log.info('live send gate off, read-only idle; no packets/timers.');
      this._emitUI();
      return;
    }
    this._ensureCycle();
    var march = this.marchApi();
    if (march && typeof march.onHomeReturn === 'function') {
      if (this._offHome) {
        try {
          this._offHome();
        } catch (e) {}
        this._offHome = null;
      }
      var self = this;
      this._offHome = march.onHomeReturn(function () {
        self.handleHomeReturn();
      });
    }
    if (this._cycle) this._cycle.kick();
    this._emitUI();
  }

  stop() {
    this.running = false;
    if (this._offHome) {
      try {
        this._offHome();
      } catch (e) {}
      this._offHome = null;
    }
    if (this._cycle) {
      try {
        this._cycle.dispose();
      } catch (e) {}
      this._cycle = null;
    }
    this.out = {};
    this.recalled = {};
    this.lastArk = {};
    this._emitUI();
  }

  _triggerRescan(reason) {
    if (!this.running || !this.isAlive() || !this.isLiveReady()) return false;
    var cycle = this._cycle || this._ensureCycle();
    if (!cycle) return false;
    this.log.debug('rescan kick (%s).', reason || 'event');
    cycle.kick();
    return true;
  }

  handleHomeReturn() {
    return this._triggerRescan('home-return');
  }

  handleSessionHealthy() {
    return this._triggerRescan('session-healthy');
  }

  async tickOnce() {
    if (this._tickInFlight) {
      this.log.debug('tick already in flight, skip.');
      return arkTickDelay();
    }
    this._tickInFlight = true;
    try {
      var delay = await this._runTick();
      this._wakeAt = this.now() + (delay > 0 ? delay : arkTickDelay());
      return this._afterTickDelay(delay);
    } catch (err) {
      this._note('tick-error');
      this.log.warn('tick threw. %s', err && err.message ? err.message : String(err));
      this._emitUI();
      return ARK_RETRY_MS;
    } finally {
      this._tickInFlight = false;
    }
  }

  _afterTickDelay(delay) {
    var cycle = this._cycle;
    if (delay > 0 && cycle && cycle.pending) {
      this.log.debug('pending kick observed during tick, rescan immediately.');
      return 0;
    }
    return delay;
  }

  /**
   * 行军投影对账：把内存里的 out 映射贴回 856 投影（刷新/重连后由坐标占用重建归属）。
   * @param {object[]} arks
   * @param {Map<string,object>} occ 坐标 → 行军
   */
  _reconcileOut(arks, occ) {
    var rows = this.cfg.rows || [];
    var keys = Object.keys(this.out);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      var e = this.out[key];
      if (!e) continue;
      if (!rows[+key]) {
        delete this.out[key];
        continue;
      }
      if (!e.marchId) {
        // 902 应答没给 marchId：等投影出现该坐标上的行军再绑 id；连续两拍没有视为没派出去
        var arkSeen = logic.arkByNo(arks, e.arkNo);
        var seen = arkSeen ? occ.get(logic.arkKey(arkSeen)) : null;
        if (seen) {
          e.marchId = seen.id;
          e.miss = 0;
        } else {
          e.miss = (e.miss || 0) + 1;
          if (e.miss >= 2) delete this.out[key];
        }
        continue;
      }
      var arkE = logic.arkByNo(arks, e.arkNo);
      if (!arkE || !occ.has(logic.arkKey(arkE))) {
        // 投影已无该队（回城/被打出/被撤）：行恢复空闲，交由下一拍按时间窗重派
        delete this.out[key];
      }
    }
    // 认领：投影里未被内存映射认领的方舟行军（刷新后 out 为空时按行序恢复归属，防重复派兵）
    var claimed = {};
    keys = Object.keys(this.out);
    for (var c = 0; c < keys.length; c++) {
      var id = this.out[keys[c]] && this.out[keys[c]].marchId;
      if (id) claimed[id] = true;
    }
    var free = [];
    for (var f = 0; f < rows.length; f++) {
      if (!(f in this.out)) free.push({ idx: f, row: rows[f] });
    }
    for (var a = 0; a < arks.length; a++) {
      var ark = arks[a];
      var m = occ.get(logic.arkKey(ark));
      if (!m || claimed[m.id] || !free.length) continue;
      var idx = -1;
      for (var r = 0; r < free.length; r++) {
        if (free[r].row.arks.indexOf(ark.no) !== -1) {
          idx = r;
          break;
        }
      }
      if (idx < 0) idx = 0;
      var chosen = free.splice(idx, 1)[0];
      this.out[chosen.idx] = {
        preset: chosen.row.preset,
        marchId: m.id,
        arkNo: ark.no,
        at: this.now(),
        miss: 0,
      };
      this.lastArk[chosen.idx] = ark.no;
      claimed[m.id] = true;
      this.log.debug(
        'adopted march %s on ark #%d → row %d (preset %d)',
        m.id,
        ark.no,
        chosen.idx,
        chosen.row.preset,
      );
    }
  }

  /**
   * 构建一行队伍的出征计划（0 单兵 / 1–8 预设 + 英雄就绪与占用校验），失败给 reason。
   * @param {Function} BattleCtor
   * @param {number} preset
   * @param {object[]} marches
   * @returns {{ok:boolean,plan?:object,preset?:number,troops?:number,reason?:string}}
   */
  _buildPlan(BattleCtor, preset, marches) {
    var planner = null;
    var plan = null;
    try {
      if (preset === 0) {
        plan = new BattleCtor().plan().minimal().build();
      } else {
        planner = new BattleCtor().plan().preset(preset).adjust();
        plan = planner.build();
      }
    } catch (err) {
      this.log.warn(
        'plan build threw. preset=%d;err=%s',
        preset,
        err && err.message ? err.message : String(err),
      );
      return { ok: false, reason: 'plan-failed' };
    }
    if (!plan || typeof plan !== 'object') return { ok: false, reason: 'plan-empty' };
    var troops = logic.countTroops(plan);
    if (!(troops > 0)) return { ok: false, reason: 'plan-empty' };
    if (preset !== 0) {
      if (plan.presetHasHeroes && !(Array.isArray(plan.heroList) && plan.heroList.length > 0)) {
        return { ok: false, reason: 'heroes-unavailable' };
      }
      if (!planner || typeof planner.heroStatus !== 'function') {
        this.log.warn('plan heroStatus unavailable, fail closed. preset=%d', preset);
        return { ok: false, reason: 'hero-status-unavailable' };
      }
      var heroChk;
      try {
        heroChk = planner.heroStatus();
      } catch (err) {
        this.log.warn(
          'plan heroStatus threw, fail closed. preset=%d;err=%s',
          preset,
          err && err.message ? err.message : String(err),
        );
        return { ok: false, reason: 'hero-status-unavailable' };
      }
      if (heroChk != null) {
        if (typeof heroChk !== 'object' || !Array.isArray(heroChk.missing)) {
          this.log.warn('plan heroStatus malformed, fail closed. preset=%d', preset);
          return { ok: false, reason: 'hero-status-unreadable' };
        }
        if (heroChk.missing.length) {
          this.log.debug(
            'preset heroes not ready, skip. preset=%d;missing=%s',
            preset,
            heroChk.missing.join('/'),
          );
          return { ok: false, reason: 'heroes-missing' };
        }
      }
      var heroIds = Array.isArray(plan.presetHeroIds) ? plan.presetHeroIds : [];
      if (heroIds.length && logic.isPresetHeroBusy(marches, heroIds)) {
        this.log.debug('preset heroes busy in another march, skip. preset=%d', preset);
        return { ok: false, reason: 'hero-busy-march' };
      }
    }
    return { ok: true, plan: plan, preset: preset, troops: troops };
  }

  /**
   * 刷新 1461 服务器建筑位（TTL 缓存）：方舟 tile 权威源 = building.x/y（实测 = 表锚点 y+14），
   * 失败保留旧缓存（tile 一季固定）；成功后同步写 core 缓存供小地图点位共用。
   * @param {object|null} net net API
   */
  async _refreshArkPos(net) {
    var now = this.now();
    if (this._arkPos && now - this._arkPosAt < ARK_POS_TTL_MS) return;
    if (!net || typeof net.send !== 'function') return;
    try {
      var ret = await net.send(CMD_KVK_SMALL_MAP_INFO, {});
      if (!this.isAlive()) return;
      if (ret && ret.ok) {
        var map = logic.arkPosFromSmallMap(parseData(ret.data));
        if (map && map.size) {
          this._arkPos = map;
          this._arkPosAt = this.now();
          logic.setArkPosCache(map);
        }
      } else {
        this.log.debug('1461 rejected. code=%s', ret && ret.code);
      }
    } catch (err) {
      this.log.debug('1461 threw. %s', err && err.message ? err.message : String(err));
    }
  }

  /** 单拍主体：只读对账 → （每场轮换）撤回 → 时间窗内按行派兵；返回下一拍间隔 */
  async _runTick() {
    if (!this.cfg.enabled) {
      this._note('disabled');
      return ARK_IDLE_MS;
    }
    var kvk = this.kvkApi();
    if (!kvk || !this._safeCall(kvk, 'isKVK', [])) {
      this._note('kvk-off');
      return ARK_RETRY_MS;
    }
    var mapKind = this.mapKindApi();
    if (mapKind && mapKind.indexOf('kvk_') !== 0) {
      this._note('not-on-kvk-map');
      return arkTickDelay();
    }
    var open = this._safeNumber(kvk, 'openStatus');
    if (open == null || open < 0) {
      this._note('open-status-unreadable');
      return ARK_RETRY_MS;
    }
    if (open > 6) {
      this._note('season-ended');
      return ARK_IDLE_MS;
    }
    if (open === 6) {
      this._note('own-server-readonly');
      return ARK_IDLE_MS;
    }
    if (!this.cfg.rows.length) {
      this._note('no-queue-configured');
      return ARK_IDLE_MS;
    }

    var arks = logic.deriveArks(kvk);
    this.arks = arks;
    this._emitUI();
    if (!arks.length) {
      this._note('ark-table-unreadable');
      this.log.debug('ark list empty/unreadable, fail closed.');
      return ARK_RETRY_MS;
    }

    // 出征目标必须用服务器 tile（表 coordinate 是堡体锚点角，直接发会让拉线/落点偏出方舟，
    // 2026-12-27 实机：1461 building.x/y = 表坐标 y+14 = 1455 rpt）：1461 从未取到整拍停手不派兵。
    await this._refreshArkPos(this.netApi());
    if (!this.isAlive()) return arkTickDelay();
    if (!this._arkPos) {
      this._note('ark-pos-unreadable');
      this.log.debug('1461 ark pos unreadable, fail closed.');
      return ARK_RETRY_MS;
    }
    arks = logic.deriveArks(kvk, this._arkPos);
    if (!arks.length) {
      this._note('ark-not-on-map');
      this.log.debug('no ark row in 1461 building list, fail closed.');
      return ARK_RETRY_MS;
    }
    this.arks = arks;
    this._emitUI();

    var bt = this._safeCall(kvk, 'stage1', []);
    var et = this._safeCall(kvk, 'stageLast', []);
    var serverTime = this._safeNumber(kvk, 'serverTime');
    if (bt == null || et == null || serverTime == null || !(serverTime > 0)) {
      this._note('time-unreadable');
      this.log.debug('stages/serverTime unreadable (bt=%s;et=%s;now=%s).', bt, et, serverTime);
      return ARK_RETRY_MS;
    }

    var matches = {};
    var matchMissing = false;
    for (var mi = 0; mi < arks.length; mi++) {
      var p = arks[mi].param1;
      if (!p || Object.prototype.hasOwnProperty.call(matches, p)) continue;
      var row = this._safeCall(kvk, 'arkMatchRow', [p]);
      matches[p] = row && typeof row === 'object' ? row : null;
      if (!matches[p]) matchMissing = true;
    }
    if (matchMissing && arks.every((a) => !matches[a.param1])) {
      this._note('match-unreadable');
      this.log.debug('fr_kvk_ark_match unreadable for every batch, fail closed.');
      return ARK_RETRY_MS;
    }

    var windowOf = function (ark) {
      var m = matches[ark.param1];
      return logic.arkWindow(m, bt, et, serverTime, ARK_ADVANCE_SEC);
    };
    var anySelected = false;
    for (var si = 0; si < this.cfg.rows.length; si++) {
      if (this.cfg.rows[si].arks.length) {
        anySelected = true;
        break;
      }
    }
    if (!anySelected) {
      this._note('no-selected-ark');
      return ARK_IDLE_MS;
    }

    var march = this.marchApi();
    if (!march || typeof march.list !== 'function' || typeof march.attack !== 'function') {
      this._note('march-unreadable');
      this.log.warn('march api unavailable, fail closed.');
      return ARK_RETRY_MS;
    }
    var probe = null;
    try {
      // 快照读（10007/10019 边沿实时维护 + 8s TTL 兑底）：不再每拍打权威 856
      // （实证 2026-12-26 封号录制：169 次 1.0s 零抖动 856 轮询即此路）
      probe = await march.list({ cache: true, probe: true });
    } catch (err) {
      probe = null;
      this.log.warn('856 list threw. %s', err && err.message ? err.message : String(err));
    }
    if (!this.isAlive()) return arkTickDelay();
    if (!probe || probe.ok !== true || !Array.isArray(probe.list)) {
      this._note('march-unreadable');
      this.log.warn('856 list unreadable, fail closed.');
      return ARK_RETRY_MS;
    }
    var marches = probe.list;
    var occ = logic.arkOccupancy(marches);
    this._reconcileOut(arks, occ);

    // 每场轮换：争夺间隙（peace）/活动结束态主动 904；等投影确认回城后才重新派兵
    if (this.cfg.rotation === 'perRound') {
      var pendingRecall = false;
      var outKeys = Object.keys(this.out);
      for (var pi = 0; pi < outKeys.length; pi++) {
        var e = this.out[outKeys[pi]];
        if (!e || !e.marchId) continue;
        var arkR = logic.arkByNo(arks, e.arkNo);
        var winR = arkR ? windowOf(arkR) : null;
        if (!winR || winR.phase === 'fight' || winR.phase === 'before') continue;
        pendingRecall = true;
        var last = this.recalled[e.marchId] || 0;
        if (this.now() - last < ARK_RECALL_RETRY_MS) continue;
        this.recalled[e.marchId] = this.now();
        var rr = null;
        try {
          rr = await march.recall(e.marchId);
        } catch (err) {
          rr = null;
          this.log.warn(
            '904 threw. marchId=%s;err=%s',
            e.marchId,
            err && err.message ? err.message : String(err),
          );
        }
        if (!this.isAlive()) return arkTickDelay();
        if (rr && rr.ok) {
          this.log.info('recall ok. marchId=%s;ark=#%d', e.marchId, e.arkNo);
        } else {
          this.log.info(
            'recall rejected. marchId=%s;code=%s;data=%s',
            e.marchId,
            rr && rr.code,
            rejectText(rr) || '-',
          );
        }
      }
      if (pendingRecall) {
        this._note('recalling');
        this._emitUI();
        return arkTickDelay();
      }
    }

    var BattleCtor = this.battleCtor();
    if (typeof BattleCtor !== 'function') {
      this._note('battle-unavailable');
      this.log.warn('Battle unavailable, fail closed.');
      return ARK_RETRY_MS;
    }

    var net = this.netApi();
    var sending = function () {
      return !!(net && typeof net.isSending === 'function' && net.isSending(CMD_MARCH_WORLD_POINT));
    };
    var occupiedKeys = new Set(occ.keys());
    var outKeys2 = Object.keys(this.out);
    for (var oi = 0; oi < outKeys2.length; oi++) {
      var oe = this.out[outKeys2[oi]];
      var oa = oe ? logic.arkByNo(arks, oe.arkNo) : null;
      if (oa) occupiedKeys.add(logic.arkKey(oa));
    }
    var reserved = new Set();
    var dispatched = 0;
    var waitWindow = false;
    var lastReason = '';
    // 派兵循环内已给出的原因（名额不足/在途/被拒）优先于本拍末的兜底判定
    var loopReason = '';

    for (var ri = 0; ri < this.cfg.rows.length; ri++) {
      var rowCfg = this.cfg.rows[ri];
      if (ri in this.out) continue;
      if (!rowCfg.arks.length) continue;
      var picked = logic.pickArk(
        rowCfg,
        arks,
        occupiedKeys,
        reserved,
        this.lastArk[ri] || 0,
        windowOf,
      );
      if (!picked) {
        waitWindow = true;
        continue;
      }
      var built = this._buildPlan(BattleCtor, rowCfg.preset, marches);
      if (!built.ok) {
        lastReason = built.reason;
        continue;
      }
      if (!this.isAlive() || !this.isLiveReady()) {
        this._note('not-alive');
        this._emitUI();
        return arkTickDelay();
      }
      if (this._freeSlots(march) <= 0) {
        if (this.cfg.recallFarm) {
          var recalledIds = logic.pickRecallableFarm(
            marches,
            new Set(Object.keys(this.recalled)),
            1,
          );
          if (recalledIds.length) {
            var farmId = recalledIds[0];
            this.recalled[farmId] = this.now();
            var fr = null;
            try {
              fr = await march.recall(farmId);
            } catch (err) {
              fr = null;
            }
            if (!this.isAlive()) return arkTickDelay();
            this.log.info(
              'slots short, recall 1 farm march. marchId=%s;ok=%s',
              farmId,
              !!(fr && fr.ok),
            );
            this._note('recall-farm');
            loopReason = 'recall-farm';
          } else {
            this._note('no-free-slot');
            loopReason = 'no-free-slot';
            this.log.debug('no recallable farm march, wait for free slot.');
          }
        } else {
          this._note('no-free-slot');
          loopReason = 'no-free-slot';
          this.log.debug('no free march slot, wait next tick.');
        }
        break;
      }
      if (sending()) {
        this._note('march-sending');
        loopReason = 'march-sending';
        this.log.debug('902 already in flight, skip.');
        break;
      }
      if (dispatched > 0) {
        await this._sleep(ARK_FOLLOWUP_MS);
        if (!this.isAlive() || !this.isLiveReady()) {
          this._note('not-alive');
          this._emitUI();
          return arkTickDelay();
        }
      }
      var target = picked.ark;
      var ret = null;
      try {
        ret = await march.attack({
          marchType: MARCH_TYPE_TO_KVK_WORLD_BUILD,
          target: { x: target.x, y: target.y },
          data: built.plan,
        });
      } catch (err) {
        ret = null;
        this.log.warn(
          '902 attack threw. ark=#%d;x=%d;y=%d;err=%s',
          target.no,
          target.x,
          target.y,
          err && err.message ? err.message : String(err),
        );
      }
      if (!this.isAlive()) return arkTickDelay();
      if (ret && ret.ok) {
        var marchId = logic.marchIdOf(parseData(ret.data));
        this.out[ri] = {
          preset: rowCfg.preset,
          marchId: marchId,
          arkNo: target.no,
          at: this.now(),
          miss: 0,
        };
        this.lastArk[ri] = target.no;
        occupiedKeys.add(logic.arkKey(target));
        reserved.add(target.no);
        dispatched++;
        this._note('attack-ok');
        this.log.info(
          'attack ok. preset=%d;ark=#%d;x=%d;y=%d;troops=%d;marchId=%s',
          rowCfg.preset,
          target.no,
          target.x,
          target.y,
          built.troops,
          marchId || '-',
        );
      } else {
        this._note('attack-rejected');
        loopReason = 'attack-rejected';
        this.log.info(
          'attack rejected. preset=%d;ark=#%d;x=%d;y=%d;code=%s;data=%s',
          rowCfg.preset,
          target.no,
          target.x,
          target.y,
          ret && ret.code != null ? ret.code : CODE_NOT_SENT,
          rejectText(ret) || '-',
        );
        break; // 被拒就地停拍，交下一拍按投影重判（不在同拍继续撞）
      }
    }

    if (!dispatched) {
      var outCount = Object.keys(this.out).length;
      if (loopReason) this._note(loopReason);
      else if (lastReason) this._note(lastReason);
      else if (outCount > 0) this._note('occupied');
      else if (waitWindow) this._note('wait-window');
      else this._note('');
    }
    this._emitUI();
    if (dispatched > 0) return arkTickDelay();

    // 下一拍：最近一场的开战前 advanceSec（或当前争夺中的随机快节拍）
    var next = this._nextDelay(arks, windowOf);
    if (this.reason === 'wait-window' && next > ARK_TICK_MS) this._note('wait-window');
    return next;
  }

  /** 计算下一拍间隔：有场次可派 → 随机快节拍；否则睡到最近一场进入提前量窗口（分段上限 60s） */
  _nextDelay(arks, windowOf) {
    var min = null;
    for (var i = 0; i < arks.length; i++) {
      var win = null;
      try {
        win = windowOf(arks[i]);
      } catch (e) {
        win = null;
      }
      if (!win) continue;
      if (win.canDispatch) return arkTickDelay();
      if (win.phase === 'ended') continue;
      var ms = Math.max(0, (win.remain - ARK_ADVANCE_SEC) * 1000);
      if (min == null || ms < min) min = ms;
    }
    if (min == null) return ARK_IDLE_MS;
    return Math.max(ARK_TICK_MS, Math.min(ARK_MAX_SLEEP_MS, min));
  }
}
