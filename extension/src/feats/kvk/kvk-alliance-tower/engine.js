/**
 * KVK 赛季 · 堡垒电站自动入驻引擎（可注入 env，Node 可直测）。
 * 约束：
 *   - 只在 liveReady 为真时才会创建 cycle/订阅回城/发送任何包；注入 false 时 fail-closed（零定时器零发包）。
 *   - 1453 候选 + 856 行军/占用只读；不查 5151 配额、无 time/replenish、不写本地配额/配置、不主动发 1193。
 *   - 单兵模式 plan().minimal().build() 固定 1 支；指定队列 preset(p).adjust().build()；发 902 前自动裁剪到剩余容量。
 *   - 残军出征：预设英雄不在家不整队跳过，按 plan 实际可派英雄带出（heroList 为空即裸队出征，与单兵同口径）；
 *     英雄互斥以 902 服务端拒因为准（180s 退避），不做本地预检跳队。
 *   - 单拍一次 1453+856 快照，拍内按空闲名额批量派兵（单兵受 maxTeams 剩余名额约束；指定队列每预设每拍至多一次并做英雄去重），
 *     902 串行 await（拍内第 2 条起间隔 TOWER_FOLLOWUP_MS）；902 拒单不中止整拍——被拒站进入站级 TOWER_RETRY_MS 冷却，
 *     当拍跳过该站、后续队列继续派；队列不足时不撤采集队，记录 no-free-slot 等下一拍或回城/事件重扫。
 *   - 回城/13201/10452/chat 放置消息/config
 *     在飞期间合并为 cycle.pending，本轮正常结束立即补扫。不加速；服务端英雄互斥拒因退避 180s。
 *   - 弹回检测（2026-12-30 玩家日志实证）：watched 派兵记录到达后被拒收/弹回（返程或余量恒不降）计入站点
 *     弹回账本，连续达阈值（默认 2 次）冷却 15 分钟不再选该站；频控拒因（march_time_control_info001）
 *     按拍内递增间隔重试一次，仍失败停止本批。
 */
import { createCycle } from '../../../core/cycle.js';
import { createLog } from '../../../core/log.js';
import { CODE_NOT_SENT, rejectText, safeStringify, sleep } from '../../../core/util.js';
import {
  CMD_KVK_ALLIANCE_BUILDING,
  CMD_MARCH_WORLD_POINT,
  DEFAULT_FORCE_CAPACITY,
  HERO_BUSY_COOLDOWN_MS,
  MARCH_TYPE_TO_KVK_ALLIANCE_BUILD,
  TOWER_BOUNCE_COOLDOWN_MS,
  TOWER_BOUNCE_THRESHOLD,
  TOWER_FOLLOWUP_MS,
  TOWER_PENDING_TTL_MS,
  TOWER_RATE_RETRY_MAX_MS,
  TOWER_RATE_RETRY_MS,
  TOWER_RETRY_MS,
  TOWER_TICK_MS,
  TOWER_WATCH_MS,
} from './constants.js';
import * as logic from './logic.js';

export class AllianceTowerEngine {
  constructor(env) {
    this.env = env || {};
    this.log = this.env.log || createLog('KVK-ALLIANCE-TOWER');
    this.cfg = logic.normalizeCfg({});
    this.running = false;
    this.towerCount = null;
    this.towerAt = 0;
    this.reason = '';
    this.heroBusyUntil = 0;
    this.pending = [];
    this.watched = [];
    this.towerCooldowns = {};
    this._cycle = null;
    this._offHome = null;
    this._tickInFlight = false;
    this._rejectAt = Object.create(null);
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

  netApi() {
    var v = this.env.getNet;
    return typeof v === 'function' ? v() : this.env.net || null;
  }

  marchApi() {
    var v = this.env.getMarch;
    return typeof v === 'function' ? v() : this.env.march || null;
  }

  /**
   * 当前地图档（mapType 口径，不是赛季位）：永恒八国整季都能在本服图与 KVK 图之间来回切。
   * @returns {string} 'kvk_c4'/'kvk_c8'/'kvk_c8s2'/'homeland'/… ；'' = 读不出（沿用后续只读校验兜底）
   */
  mapKindApi() {
    var v = this.env.mapKind;
    try {
      return typeof v === 'function' ? String(v() || '') : '';
    } catch (e) {
      return '';
    }
  }

  battleCtor() {
    var v = this.env.getBattle;
    return typeof v === 'function' ? v() : this.env.Battle || null;
  }

  _playerPos() {
    var raw = null;
    try {
      if (typeof this.env.getPlayerPos === 'function') raw = this.env.getPlayerPos();
    } catch (e) {
      raw = null;
    }
    return logic.normalizePos(raw);
  }

  wakeAt() {
    return this._cycle && Number.isFinite(this._cycle.wakeAt) ? this._cycle.wakeAt : 0;
  }

  getTowerCount() {
    return this.towerCount;
  }

  getTowerAt() {
    return this.towerAt;
  }

  getReason() {
    return this.reason;
  }

  _note(reason) {
    this.reason = reason || '';
  }

  _emitUI() {
    try {
      if (typeof this.env.emitUI === 'function') this.env.emitUI();
    } catch (e) {}
  }

  _nextDelay() {
    return TOWER_TICK_MS;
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
      fallback: TOWER_TICK_MS,
      log: this.log,
      label: 'kvk-alliance-tower',
    });
    return this._cycle;
  }

  configure(cfg) {
    this.cfg = logic.normalizeCfg(cfg);
    if (this.running && this.isAlive() && this.isLiveReady()) {
      var cycle = this._ensureCycle();
      if (cycle) cycle.kick();
    }
    this._emitUI();
  }

  start() {
    this.running = true;
    this.towerCount = null;
    this.towerAt = 0;
    this.reason = '';
    this.heroBusyUntil = 0;
    this.pending = [];
    this.watched = [];
    this.towerCooldowns = {};
    this._rejectAt = Object.create(null);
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
      this._offHome = march.onHomeReturn(function (m) {
        self.handleHomeReturn(m);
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
    this.pending = [];
    this.watched = [];
    this.towerCooldowns = {};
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

  handleTowerPush() {
    return this._triggerRescan('13201');
  }

  handleAllianceRecordPush() {
    return this._triggerRescan('10452');
  }

  handleChatPush(raw) {
    if (!logic.isTowerPlaceChatPush(raw)) return false;
    this.log.debug('chat tower place push observed, rescan.');
    return this._triggerRescan('chat-place');
  }

  handleSessionHealthy() {
    return this._triggerRescan('session-healthy');
  }

  async tickOnce() {
    if (this._tickInFlight) {
      this.log.debug('tick already in flight, skip.');
      return this._nextDelay();
    }
    this._tickInFlight = true;
    try {
      var delay = await this._runTick();
      return this._afterTickDelay(delay);
    } catch (err) {
      this._note('tick-error');
      this.log.warn('tick threw. %s', err && err.message ? err.message : String(err));
      this._emitUI();
      return TOWER_TICK_MS;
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

  _sleep(ms) {
    if (typeof this.env.sleep === 'function') return Promise.resolve(this.env.sleep(ms));
    return sleep(ms);
  }

  _heroesBusy(busySet, ids) {
    if (!Array.isArray(ids) || !ids.length) return false;
    for (var i = 0; i < ids.length; i++) {
      var n = logic.toFiniteNumber(ids[i]);
      if (n != null && busySet.has(n)) return true;
    }
    return false;
  }

  _addBusyHeroes(busySet, ids) {
    if (!Array.isArray(ids)) return;
    for (var i = 0; i < ids.length; i++) {
      var n = logic.toFiniteNumber(ids[i]);
      if (n != null) busySet.add(n);
    }
  }

  _troopCount(plan) {
    var fn = this.env.marchTroopCount;
    if (typeof fn === 'function') {
      var v;
      try {
        v = fn(plan);
      } catch (e) {
        return 0;
      }
      v = logic.toFiniteNumber(v);
      return v != null && v > 0 ? v : 0;
    }
    return logic.countTroops(plan);
  }

  _freeSlots(march) {
    if (march && typeof march.freeSlots === 'function') {
      var v;
      try {
        v = march.freeSlots();
      } catch (e) {
        return 0;
      }
      var n = logic.toFiniteNumber(v);
      if (n == null) return 0;
      n = Math.floor(n);
      return n > 0 ? n : 0;
    }
    if (march && typeof march.canMarch === 'function') {
      try {
        return march.canMarch() === true ? 1 : 0;
      } catch (e) {
        return 0;
      }
    }
    return 0;
  }

  _buildSinglePlan(BattleCtor) {
    var plan = null;
    try {
      plan = new BattleCtor().plan().minimal().build();
    } catch (err) {
      this.log.warn('minimal plan threw. err=%s', err && err.message ? err.message : String(err));
      return { ok: false, reason: 'plan-failed' };
    }
    if (!plan || typeof plan !== 'object') return { ok: false, reason: 'plan-empty' };
    var count = this._troopCount(plan);
    if (!(count > 0)) return { ok: false, reason: 'plan-empty' };
    return { ok: true, preset: 0, plan: plan, troops: count, heroIds: [] };
  }

  _buildPresetTeams(BattleCtor, now) {
    if (this.heroBusyUntil > now) {
      this.log.debug('hero busy cooldown until %d, skip.', this.heroBusyUntil);
      return { ok: false, reason: 'hero-busy-cooldown' };
    }
    var teams = [];
    var lastReason = '';
    for (var i = 0; i < this.cfg.team.length; i++) {
      var preset = this.cfg.team[i];
      var plan = null;
      try {
        plan = new BattleCtor().plan().preset(preset).adjust().build();
      } catch (err) {
        lastReason = 'plan-failed';
        this.log.warn(
          'plan build threw. preset=%d;err=%s',
          preset,
          err && err.message ? err.message : String(err),
        );
        continue;
      }
      if (!plan || typeof plan !== 'object') {
        lastReason = 'plan-empty';
        this.log.debug('preset %d plan empty, skip.', preset);
        continue;
      }
      var count = this._troopCount(plan);
      if (!(count > 0)) {
        lastReason = 'plan-empty';
        this.log.debug('preset %d has no dispatchable troop, skip.', preset);
        continue;
      }
      var heroIds = this._marchingHeroIds(plan);
      var presetHeroes = Array.isArray(plan.presetHeroIds) ? plan.presetHeroIds.length : 0;
      if (heroIds.length < presetHeroes) {
        this.log.debug(
          'preset %d remnant march, heroes not all home. heroes=%d/%d;troops=%d',
          preset,
          heroIds.length,
          presetHeroes,
          count,
        );
      }
      teams.push({ preset: preset, plan: plan, troops: count, heroIds: heroIds });
    }
    if (!teams.length) return { ok: false, reason: lastReason || 'plan-empty' };
    return { ok: true, teams: teams };
  }

  // battle.js 投影里 heroList 是纯 id 数字数组；兼容 {id} 对象形态
  _marchingHeroIds(plan) {
    var list = plan && Array.isArray(plan.heroList) ? plan.heroList : [];
    var ids = [];
    for (var i = 0; i < list.length; i++) {
      var h = list[i];
      var n = logic.toFiniteNumber(typeof h === 'object' && h ? h.id : h);
      if (n != null) ids.push(n);
    }
    return ids;
  }

  _rejectCooldownKey(candidate) {
    return candidate.x + ',' + candidate.y;
  }

  _pruneRejects(now) {
    for (var k in this._rejectAt) {
      if (!(this._rejectAt[k] > now)) delete this._rejectAt[k];
    }
  }

  _buildAssignments(mode, candidates, single, teams, maxTeams, pending) {
    var assignments = [];
    var remainingTeams = mode === 'preset' ? teams.slice() : [];
    var maxAssign = mode === 'single' ? Math.max(0, maxTeams) : remainingTeams.length;
    var pendingList = Array.isArray(pending) ? pending : [];
    var busyHeroes = new Set();
    for (var pi = 0; pi < pendingList.length; pi++) {
      this._addBusyHeroes(busyHeroes, pendingList[pi] && pendingList[pi].heroIds);
    }
    var allowMulti = this.cfg.more !== false;
    var pool = [];
    for (var ci = 0; ci < (candidates || []).length; ci++) {
      var cand = candidates[ci];
      if (!cand || typeof cand !== 'object') continue;
      var baseRem = logic.toFiniteNumber(cand.remaining);
      if (baseRem == null) continue;
      var reserved = allowMulti ? logic.pendingTroopsAt(pendingList, cand.x, cand.y) : 0;
      var remaining = baseRem - reserved;
      if (Math.floor(remaining) < 1) {
        this.log.debug('clip empty. tower=%s;remaining=%s', cand.id, remaining);
        continue;
      }
      pool.push({ cand: cand, remaining: remaining, used: false });
    }
    var heroBlocked = false;
    while (assignments.length < maxAssign) {
      var avail = [];
      for (var pi2 = 0; pi2 < pool.length; pi2++) {
        var slot = pool[pi2];
        if (slot.used || Math.floor(slot.remaining) < 1) continue;
        avail.push({
          id: slot.cand.id,
          x: slot.cand.x,
          y: slot.cand.y,
          bEnd: slot.cand.bEnd,
          remaining: slot.remaining,
          capacity: slot.cand.capacity,
          slot: slot,
        });
      }
      if (!avail.length) break;
      // 每队派遣前按当前可派站重新排序，最近优先会持续落到同一最近站直到容量不足
      var ranked = logic.sortCandidates(avail, this.cfg.prior, this._playerPos());
      var picked = null;
      if (mode === 'single') {
        for (var ri = 0; ri < ranked.length; ri++) {
          var view = ranked[ri];
          var budget = Math.min(1, view.remaining);
          var clipped = logic.clipPlan(single.plan, budget);
          var troops = clipped ? this._troopCount(clipped) : 0;
          if (!clipped || !(troops > 0) || troops > Math.floor(view.remaining)) {
            this.log.debug(
              'clip invalid. tower=%s;remaining=%s;troops=%s',
              view.id,
              view.remaining,
              troops,
            );
            continue;
          }
          picked = {
            slot: view.slot,
            plan: clipped,
            troops: troops,
            preset: single.preset,
            heroIds: [],
          };
          break;
        }
      } else {
        for (var rj = 0; rj < ranked.length && !picked; rj++) {
          var vc = ranked[rj];
          var chosenIdx = -1;
          var chosenClip = null;
          var chosenTroops = 0;
          for (var ti = 0; ti < remainingTeams.length; ti++) {
            var team = remainingTeams[ti];
            if (this._heroesBusy(busyHeroes, team.heroIds)) {
              heroBlocked = true;
              continue;
            }
            var clip = logic.clipPlan(team.plan, vc.remaining);
            var tc = clip ? this._troopCount(clip) : 0;
            if (!clip || !(tc > 0) || tc > Math.floor(vc.remaining)) {
              this.log.debug(
                'clip invalid. tower=%s;remaining=%s;troops=%s;preset=%d',
                vc.id,
                vc.remaining,
                tc,
                team.preset,
              );
              continue;
            }
            chosenIdx = ti;
            chosenClip = clip;
            chosenTroops = tc;
            break;
          }
          if (chosenIdx === -1) continue;
          var pickedTeam = remainingTeams.splice(chosenIdx, 1)[0];
          picked = {
            slot: vc.slot,
            plan: chosenClip,
            troops: chosenTroops,
            preset: pickedTeam.preset,
            heroIds: pickedTeam.heroIds.slice(),
          };
        }
      }
      if (!picked) break;
      assignments.push({
        candidate: Object.assign({}, picked.slot.cand, { remaining: picked.slot.remaining }),
        plan: picked.plan,
        troops: picked.troops,
        preset: picked.preset,
        heroIds: picked.heroIds,
      });
      picked.slot.remaining -= picked.troops;
      if (!allowMulti) picked.slot.used = true;
      if (mode === 'preset') this._addBusyHeroes(busyHeroes, picked.heroIds);
    }
    if (!assignments.length) {
      return {
        ok: false,
        reason: mode === 'preset' && heroBlocked ? 'hero-busy-pending' : 'clip-empty',
      };
    }
    return { ok: true, assignments: assignments };
  }

  async _runTick() {
    var baseDelay = this._nextDelay();
    if (!this.isLiveReady()) {
      this._note('live-gate-off');
      this.log.debug('live gate off, skip tick.');
      return baseDelay;
    }
    if (!this.cfg.enabled) {
      this._note('disabled');
      return baseDelay;
    }
    if (!this.isAlive()) {
      this._note('not-alive');
      return baseDelay;
    }
    var kvk = this.kvkApi();
    if (!kvk) {
      this._note('kvk-api-missing');
      this.log.warn('kvk acl unavailable, fail closed.');
      return baseDelay;
    }
    var net = this.netApi();
    if (!net || typeof net.sendGuarded !== 'function') {
      this._note('net-unavailable');
      this.log.warn('net api unavailable, fail closed.');
      return baseDelay;
    }
    var march = this.marchApi();
    if (!march || typeof march.list !== 'function' || typeof march.attack !== 'function') {
      this._note('march-unavailable');
      this.log.warn('march api unavailable, fail closed.');
      return baseDelay;
    }

    if (!this._safeBool(kvk, 'isKVK')) {
      this._note('kvk-off');
      this.log.debug('not in KVK season, skip.');
      return baseDelay;
    }
    // 地图门：赛季位为真不等于站在 KVK 图上（永恒八国整季可来回切），正确认在别的图上就整拍停手，
    // 否则会拿 KVK 图的建筑坐标在别的图上发 902
    var mapKind = this.mapKindApi();
    if (mapKind && mapKind.indexOf('kvk_') !== 0) {
      this._note('not-on-kvk-map');
      this.log.debug('not on KVK map (%s), skip.', mapKind);
      return baseDelay;
    }
    var open = this._safeNumber(kvk, 'openStatus');
    if (open == null || open < 0) {
      this._note('open-status-unreadable');
      this.log.debug('getKVKOpenStatus unreadable (%s), skip.', open);
      return baseDelay;
    }
    if (open > 6) {
      this._note('season-ended');
      this.log.debug('KVK state ended (openStatus=%s), skip.', open);
      this._emitUI();
      return baseDelay;
    }
    if (open === 6) {
      this._note('own-server-readonly');
      this.log.debug('own server read-only (openStatus=6), skip.');
      this._emitUI();
      return baseDelay;
    }
    if (this.cfg.mode === 'preset' && this.cfg.team.length === 0) {
      this._note('no-preset-configured');
      this.log.debug('preset mode with empty team, skip.');
      return baseDelay;
    }

    if (typeof net.isSending === 'function' && net.isSending(CMD_KVK_ALLIANCE_BUILDING)) {
      this._note('tower-list-sending');
      this.log.debug('1453 already in flight, skip.');
      return baseDelay;
    }
    var self = this;
    var listRet = null;
    try {
      listRet = await net.sendGuarded(
        CMD_KVK_ALLIANCE_BUILDING,
        {},
        {
          onError: function (err) {
            self.log.warn('1453 send error. %s', err && err.message ? err.message : String(err));
          },
        },
      );
    } catch (err) {
      listRet = null;
      this.log.warn('1453 send threw. %s', err && err.message ? err.message : String(err));
    }
    if (!this.isAlive()) return baseDelay;
    if (!listRet || !listRet.ok) {
      if (!listRet || listRet.code === CODE_NOT_SENT) {
        this._note('tower-list-not-sent');
        this.log.warn('1453 not sent. code=%s', listRet && listRet.code);
      } else {
        this._note('tower-list-rejected');
        this.log.info('1453 rejected. code=%s;reason=%s', listRet.code, rejectText(listRet));
      }
      this._emitUI();
      return TOWER_RETRY_MS;
    }
    var rows = logic.parseTowerList(listRet.data);
    if (!rows) {
      this._note('tower-list-unreadable');
      this.log.warn('1453 response unreadable, fail closed. data=%s', safeStringify(listRet.data));
      this._emitUI();
      return TOWER_RETRY_MS;
    }

    var probe = null;
    try {
      probe = await march.list({ probe: true });
    } catch (err) {
      probe = null;
      this.log.warn('856 list threw. %s', err && err.message ? err.message : String(err));
    }
    if (!this.isAlive()) return baseDelay;
    if (!probe || probe.ok !== true || !Array.isArray(probe.list)) {
      this._note('march-unreadable');
      this.log.warn('856 list unreadable, fail closed.');
      this._emitUI();
      return TOWER_RETRY_MS;
    }
    var marches = probe.list;

    var serverTime = this._safeNumber(kvk, 'serverTime');
    if (serverTime == null || serverTime <= 0) {
      this._note('server-time-unreadable');
      this.log.warn('ServerTime unreadable (%s), skip.', serverTime);
      this._emitUI();
      return TOWER_RETRY_MS;
    }
    var seasonId = this._safeNumber(kvk, 'seasonId');
    var buildingRows = this._safeCall(kvk, 'tableRows', ['kvk_building'], null);
    if (!Array.isArray(buildingRows)) {
      buildingRows = null;
      this.log.debug(
        'kvk_building table unreadable, capacity fallback %d.',
        DEFAULT_FORCE_CAPACITY,
      );
    }
    var candidates = logic.buildCandidates(rows, {
      buildingRows: buildingRows,
      seasonId: seasonId,
      serverTime: serverTime,
    });
    this.towerCount = candidates.length;
    this.towerAt = this.now();
    this._emitUI();

    var now = this.now();
    this.pending = logic.reconcilePending(this.pending, marches, now, TOWER_PENDING_TTL_MS);
    // 弹回结算：watched 独立观察窗（pending 会被在途占位提前清掉，撑不到返程）；
    // 余量下降=服务端已接收即弃，返程/到家铁证或超窗余量恒不降=记一次弹回，达阈值冷却该站
    var scanMap = logic.buildScanMap(rows, { buildingRows: buildingRows, seasonId: seasonId });
    var bounceRes = logic.settlePendingBounces(this.watched, marches, scanMap, now, TOWER_WATCH_MS);
    this.watched = bounceRes.kept;
    var cooled = false;
    for (var bi = 0; bi < bounceRes.bounced.length; bi++) {
      var bp = bounceRes.bounced[bi];
      var bId = bp.towerId;
      if (bId == null || bId === '') continue;
      this.towerCooldowns = logic.recordTowerBounce(this.towerCooldowns, bId, now);
      var rec = this.towerCooldowns[String(bId)];
      this.log.info(
        'tower bounce observed. tower=%s;x=%s;y=%s;count=%s;troops=%s',
        bId,
        bp.x,
        bp.y,
        rec ? rec.count : '-',
        bp.troops,
      );
      if (
        logic.towerCooldownActive(
          this.towerCooldowns,
          bId,
          now,
          TOWER_BOUNCE_THRESHOLD,
          TOWER_BOUNCE_COOLDOWN_MS,
        )
      ) {
        cooled = true;
        this.log.info(
          'tower bounced %d times, cooldown %ds. tower=%s',
          TOWER_BOUNCE_THRESHOLD,
          Math.round(TOWER_BOUNCE_COOLDOWN_MS / 1000),
          bId,
        );
      }
    }
    var occupied =
      logic.countTowerOccupancy(marches, MARCH_TYPE_TO_KVK_ALLIANCE_BUILD) + this.pending.length;
    var maxTeamsLeft = this.cfg.maxTeams - occupied;
    if (this.cfg.mode === 'single' && maxTeamsLeft <= 0) {
      this._note('max-teams-reached');
      this.log.debug('maxTeams reached (occupied=%d;max=%d), skip.', occupied, this.cfg.maxTeams);
      return baseDelay;
    }
    var freeSlots = this._freeSlots(march);
    if (freeSlots <= 0) {
      this._note('no-free-slot');
      this.log.debug('no free march slot, wait next tick.');
      return baseDelay;
    }
    var filtered = logic.filterCandidatesByMore(candidates, marches, this.cfg.more, this.pending);
    // 弹回冷却中的站整段剔除；本拍确有弹回时立即重扫，让剩余候选无缝接上
    if (Object.keys(this.towerCooldowns).length) {
      filtered = filtered.filter(
        function (c) {
          return !logic.towerCooldownActive(
            this.towerCooldowns,
            c.id,
            now,
            TOWER_BOUNCE_THRESHOLD,
            TOWER_BOUNCE_COOLDOWN_MS,
          );
        }.bind(this),
      );
    }
    var sorted = logic.sortCandidates(filtered, this.cfg.prior, this._playerPos());
    if (!sorted.length) {
      this._note(cooled ? 'tower-bounced' : 'no-candidate');
      this.log.debug(
        'no candidate tower. total=%d;filtered=%d;occupied=%d',
        candidates.length,
        filtered.length,
        occupied,
      );
      return cooled ? TOWER_FOLLOWUP_MS : baseDelay;
    }

    if (typeof net.isSending === 'function' && net.isSending(CMD_MARCH_WORLD_POINT)) {
      this._note('march-sending');
      this.log.debug('902 already in flight, skip.');
      return baseDelay;
    }
    var BattleCtor = this.battleCtor();
    if (typeof BattleCtor !== 'function') {
      this._note('battle-unavailable');
      this.log.warn('Battle unavailable, fail closed.');
      return baseDelay;
    }
    var single = null;
    var teams = null;
    if (this.cfg.mode === 'single') {
      single = this._buildSinglePlan(BattleCtor);
      if (!single || !single.ok) {
        var singleReason = single && single.reason ? single.reason : 'plan-empty';
        this._note(singleReason);
        this.log.debug('plan not available (%s), skip.', singleReason);
        this._emitUI();
        return baseDelay;
      }
    } else {
      var built = this._buildPresetTeams(BattleCtor, now);
      if (!built || !built.ok) {
        var presetReason = built && built.reason ? built.reason : 'plan-empty';
        this._note(presetReason);
        this.log.debug('plan not available (%s), skip.', presetReason);
        this._emitUI();
        return baseDelay;
      }
      teams = built.teams;
    }
    var assignRes = this._buildAssignments(
      this.cfg.mode,
      sorted,
      single,
      teams,
      maxTeamsLeft,
      this.pending,
    );
    if (!assignRes || !assignRes.ok) {
      var assignReason = assignRes && assignRes.reason ? assignRes.reason : 'clip-empty';
      this._note(assignReason);
      this.log.debug('no candidate dispatchable after clip (%s), skip.', assignReason);
      this._emitUI();
      return baseDelay;
    }
    var assignments = assignRes.assignments;

    var slotsLeft = freeSlots;
    var succeeded = 0;
    var rejected = 0;
    var cooldownSkipped = 0;
    var batchBlocked = false;
    // 频控自适应：拍内 902 间隔从 TOWER_FOLLOWUP_MS 起步，命中服务端「操作过快」后抬升重试间隔
    var rateLimited = false;
    var gap = TOWER_FOLLOWUP_MS;
    this._pruneRejects(this.now());
    for (var ai = 0; ai < assignments.length; ai++) {
      if (!(slotsLeft >= 1)) break;
      var asg = assignments[ai];
      var chosen = asg.candidate;
      var rejectKey = this._rejectCooldownKey(chosen);
      var stationRejectAt = this._rejectAt[rejectKey] || 0;
      if (stationRejectAt > this.now()) {
        cooldownSkipped++;
        this.log.debug(
          'tower in reject cooldown, skip. tower=%s;x=%d;y=%d;until=%d',
          chosen.id,
          chosen.x,
          chosen.y,
          stationRejectAt,
        );
        continue;
      }
      if (!this.isAlive() || !this.isLiveReady()) {
        this._note('not-alive');
        this._emitUI();
        return baseDelay;
      }
      if (typeof net.isSending === 'function' && net.isSending(CMD_MARCH_WORLD_POINT)) {
        this._note('march-sending');
        this.log.debug('902 already in flight before attack, skip.');
        this._emitUI();
        return succeeded > 0 ? gap : baseDelay;
      }
      if (succeeded + rejected > 0) {
        await this._sleep(gap);
        if (!this.isAlive() || !this.isLiveReady()) {
          this._note('not-alive');
          this._emitUI();
          return baseDelay;
        }
      }
      if (this.cfg.mode === 'single' && succeeded > 0) {
        var fresh = this._buildSinglePlan(BattleCtor);
        if (!fresh || !fresh.ok) {
          var freshReason = fresh && fresh.reason ? fresh.reason : 'plan-empty';
          this.log.debug('single plan not available after dispatch (%s), stop batch.', freshReason);
          batchBlocked = true;
          break;
        }
        var freshClip = logic.clipPlan(fresh.plan, chosen.remaining);
        var freshTroops = freshClip ? this._troopCount(freshClip) : 0;
        if (!freshClip || !(freshTroops > 0) || freshTroops > Math.floor(chosen.remaining)) {
          this.log.debug(
            'single clip invalid after dispatch. tower=%s;remaining=%s;troops=%s',
            chosen.id,
            chosen.remaining,
            freshTroops,
          );
          batchBlocked = true;
          break;
        }
        asg = {
          candidate: asg.candidate,
          plan: freshClip,
          troops: freshTroops,
          preset: fresh.preset,
          heroIds: asg.heroIds,
        };
      }
      var attackRet = await this._sendTowerAttack(march, asg, chosen);
      if (!this.isAlive()) {
        this._note('not-alive');
        this._emitUI();
        return baseDelay;
      }
      if (logic.isMarchRateTooFast(attackRet)) {
        var retryMs = Math.min(Math.max(TOWER_RATE_RETRY_MS, gap * 2), TOWER_RATE_RETRY_MAX_MS);
        this.log.info(
          '902 rate-limited, retry in %dms. mode=%s;tower=%s;x=%d;y=%d',
          retryMs,
          this.cfg.mode,
          chosen.id,
          chosen.x,
          chosen.y,
        );
        gap = retryMs;
        await this._sleep(retryMs);
        if (!this.isAlive() || !this.isLiveReady()) {
          this._note('not-alive');
          this._emitUI();
          return baseDelay;
        }
        attackRet = await this._sendTowerAttack(march, asg, chosen);
        if (!this.isAlive()) {
          this._note('not-alive');
          this._emitUI();
          return baseDelay;
        }
        if (logic.isMarchRateTooFast(attackRet)) {
          rateLimited = true;
          this._note('march-rate-limited');
          this.log.info(
            '902 rate-limited twice, stop batch. mode=%s;tower=%s;dispatched=%d',
            this.cfg.mode,
            chosen.id,
            succeeded,
          );
          this._emitUI();
          break;
        }
      }
      if (attackRet && attackRet.ok) {
        this.heroBusyUntil = 0;
        var baseObserved =
          logic.countTowerOccupancyAt(
            marches,
            chosen.x,
            chosen.y,
            MARCH_TYPE_TO_KVK_ALLIANCE_BUILD,
          ) + logic.countPendingAt(this.pending, chosen.x, chosen.y);
        this.pending.push({
          x: chosen.x,
          y: chosen.y,
          at: this.now(),
          baseObserved: baseObserved,
          preset: asg.preset,
          heroIds: asg.heroIds.slice(),
          troops: asg.troops,
        });
        this.watched.push({
          towerId: chosen.id,
          x: chosen.x,
          y: chosen.y,
          at: this.now(),
          troops: asg.troops,
          serverRemaining: chosen.remaining,
        });
        slotsLeft--;
        succeeded++;
        this._note('attack-ok');
        this.log.info(
          'attack ok. mode=%s;preset=%d;tower=%s;x=%d;y=%d;troops=%d;heroes=%d;remaining=%s;capacity=%d;occupied=%d;pending=%d;watched=%d',
          this.cfg.mode,
          asg.preset,
          chosen.id,
          chosen.x,
          chosen.y,
          asg.troops,
          asg.heroIds.length,
          chosen.remaining,
          chosen.capacity,
          occupied,
          this.pending.length,
          this.watched.length,
        );
        continue;
      }
      if (logic.isHeroBusy(attackRet)) {
        this.heroBusyUntil = this.now() + HERO_BUSY_COOLDOWN_MS;
        this._note('hero-busy-server');
        this.log.info(
          'attack hero busy, back off %ds. mode=%s;preset=%d;tower=%s;x=%d;y=%d;heroes=%s',
          Math.round(HERO_BUSY_COOLDOWN_MS / 1000),
          this.cfg.mode,
          asg.preset,
          chosen.id,
          chosen.x,
          chosen.y,
          asg.heroIds.join('/') || '-',
        );
        this._emitUI();
        return baseDelay;
      }
      if (!attackRet || attackRet.code === CODE_NOT_SENT) {
        this._note('attack-not-sent');
        this.log.warn(
          '902 not sent. mode=%s;tower=%s;x=%d;y=%d;code=%s',
          this.cfg.mode,
          chosen.id,
          chosen.x,
          chosen.y,
          attackRet && attackRet.code,
        );
        this._emitUI();
        return TOWER_RETRY_MS;
      }
      this._note('attack-rejected');
      rejected++;
      this._rejectAt[rejectKey] = this.now() + TOWER_RETRY_MS;
      this.log.info(
        'attack rejected, station cooldown %ds. mode=%s;preset=%d;tower=%s;x=%d;y=%d;code=%s;reason=%s',
        Math.round(TOWER_RETRY_MS / 1000),
        this.cfg.mode,
        asg.preset,
        chosen.id,
        chosen.x,
        chosen.y,
        attackRet.code,
        rejectText(attackRet),
      );
      this._emitUI();
      continue;
    }

    if (rateLimited) {
      return succeeded > 0 ? Math.max(TOWER_FOLLOWUP_MS, gap) : TOWER_RETRY_MS;
    }
    if (succeeded > 0) {
      this._note('attack-ok');
      this.log.info(
        'dispatch batch done. mode=%s;dispatched=%d;occupied=%d;pending=%d',
        this.cfg.mode,
        succeeded,
        occupied,
        this.pending.length,
      );
      this._emitUI();
    }
    if (batchBlocked) {
      return succeeded > 0 ? TOWER_FOLLOWUP_MS : baseDelay;
    }
    if (succeeded > 0) return TOWER_FOLLOWUP_MS;
    if (rejected > 0 || cooldownSkipped > 0) return TOWER_RETRY_MS;
    this._note('no-free-slot');
    this._emitUI();
    return baseDelay;
  }

  async _sendTowerAttack(march, asg, chosen) {
    try {
      return await march.attack({
        marchType: MARCH_TYPE_TO_KVK_ALLIANCE_BUILD,
        target: { x: chosen.x, y: chosen.y },
        data: asg.plan,
      });
    } catch (err) {
      this.log.warn(
        '902 attack threw. tower=%s;x=%d;y=%d;err=%s',
        chosen.id,
        chosen.x,
        chosen.y,
        err && err.message ? err.message : String(err),
      );
      return null;
    }
  }

  _safeCall(obj, method, args, fallback) {
    try {
      if (!obj || typeof obj[method] !== 'function') return fallback;
      var v = obj[method].apply(obj, args || []);
      return v === undefined ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }

  _safeBool(obj, method) {
    return this._safeCall(obj, method, [], false) === true;
  }

  _safeNumber(obj, method) {
    return logic.toFiniteNumber(this._safeCall(obj, method, [], null));
  }
}
