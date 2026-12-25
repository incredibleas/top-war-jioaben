/**
 * KVK 赛季 · 击败混乱之源自动攻击引擎（可注入 env，Node 可直测）。
 * 约束：
 *   - 只在 liveReady 为真时才会创建 cycle/发送任何包；注入 false 时 fail-closed（零定时器零发包）。
 *   - 次数上限/剩余只读 ECDataConfig 140007 与 UserData.kvkWBAN，不设本地次数配置、不写本地配额/存储。
 *   - 仅 openStatus < 6 且本服存活目标才尝试攻击；非本服/只读/结束/击破/不可读一律跳过并说明原因。
 *   - 原生出征写路径为 902 MARCH_WORLD_POINT（marchType=73）：Battle().plan().preset(preset).adjust().build() + 英雄/队列闸 + march.attack。
 *   - 10053 的 kvkWBAN 推送只刷新只读 UI，不本地记账/不发包；不调用 recall/speedUp；无空队列本拍不派；体力不足只停手等自然回体，不自动补药。
 */
import { createCycle } from '../../../core/cycle.js';
import { createLog } from '../../../core/log.js';
import { CODE_NOT_SENT, rejectText, safeStringify } from '../../../core/util.js';
import {
  CFG_WORLD_BOSS_DAILY_LIMIT,
  CFG_WORLD_BOSS_ENERGY_COST,
  CMD_FR_WORLD_BOSS_PANEL,
  CMD_MARCH_WORLD_POINT,
  HERO_BUSY_COOLDOWN_MS,
  MARCH_TYPE_FR_WORLD_BOSS,
  TICK_BASE_MS,
} from './constants.js';
import * as logic from './logic.js';

function pushPayload(ev) {
  var raw = ev;
  if (ev && typeof ev === 'object') {
    if (ev.data !== undefined) raw = ev.data;
    else if (ev.d !== undefined) raw = ev.d;
  }
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw;
}

export class WorldBossEngine {
  constructor(env) {
    this.env = env || {};
    this.log = this.env.log || createLog('KVK-WORLD-BOSS');
    this.cfg = logic.normalizeCfg({});
    this.running = false;
    this.panel = null;
    this.panelAt = 0;
    this.reason = '';
    this.heroBusyUntil = 0;
    this._cycle = null;
    this._offHome = null;
    this._tickInFlight = false;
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

  random() {
    var v = this.env.random;
    return typeof v === 'function' ? v() : Math.random();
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

  wakeAt() {
    return this._cycle && Number.isFinite(this._cycle.wakeAt) ? this._cycle.wakeAt : 0;
  }

  getPanel() {
    return this.panel;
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
    var self = this;
    return logic.worldBossTickDelay(function () {
      return self.random();
    });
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
      fallback: TICK_BASE_MS,
      log: this.log,
      label: 'kvk-world-boss',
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
    this.panel = null;
    this.panelAt = 0;
    this.reason = '';
    this.heroBusyUntil = 0;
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
    this._emitUI();
  }

  handleEnergyPush() {
    if (!this.running || !this.isAlive() || !this.isLiveReady()) return;
    if (!this._cycle) return;
    this._cycle.kick();
  }

  handleHomeReturn() {
    if (!this.running || !this.isAlive() || !this.isLiveReady()) return;
    if (!this._cycle) return;
    this._cycle.kick();
  }

  handleUserDataPush(ev) {
    if (!this.isAlive()) return;
    var d = pushPayload(ev);
    if (!d || !Object.prototype.hasOwnProperty.call(d, 'kvkWBAN')) return;
    this.log.debug('push 10053 kvkWBAN=%s, refresh UI.', d.kvkWBAN);
    this._emitUI();
  }

  handlePanelResp(ev) {
    var raw = ev;
    if (ev && typeof ev === 'object') {
      if (ev.data !== undefined) raw = ev.data;
      else if (ev.d !== undefined) raw = ev.d;
    }
    var parsed = logic.parsePanelData(raw);
    this.panel = parsed;
    this.panelAt = this.now();
    if (!parsed) {
      this._note('panel-unreadable');
      this.log.warn('5131 panel payload unreadable, fail closed. data=%s', safeStringify(raw));
    }
    this._emitUI();
  }

  async tickOnce() {
    if (this._tickInFlight) {
      this.log.debug('tick already in flight, skip.');
      return this._nextDelay();
    }
    this._tickInFlight = true;
    try {
      return await this._runTick();
    } catch (err) {
      this._note('tick-error');
      this.log.warn('tick threw. %s', err && err.message ? err.message : String(err));
      this._emitUI();
      return TICK_BASE_MS;
    } finally {
      this._tickInFlight = false;
    }
  }

  async _runTick() {
    var delay = this._nextDelay();
    if (!this.isLiveReady()) {
      this._note('live-gate-off');
      this.log.debug('live gate off, skip tick.');
      return delay;
    }
    if (!this.cfg.enabled) {
      this._note('disabled');
      return delay;
    }
    if (!this.isAlive()) {
      this._note('not-alive');
      return delay;
    }
    var kvk = this.kvkApi();
    if (!kvk) {
      this._note('kvk-api-missing');
      this.log.warn('kvk acl unavailable, fail closed.');
      return delay;
    }
    var net = this.netApi();
    if (!net || typeof net.sendGuarded !== 'function') {
      this._note('net-unavailable');
      this.log.warn('net api unavailable, fail closed.');
      return delay;
    }

    if (!this._safeBool(kvk, 'isKVK')) {
      this._note('kvk-off');
      this.log.debug('not in KVK season, skip.');
      return delay;
    }
    // 地图门：赛季位为真不等于站在 KVK 图上（永恒八国整季可来回切），正确认在别的图上就整拍停手，
    // 否则会拿混乱之源的坐标在别的图上发 902
    var mapKind = this.mapKindApi();
    if (mapKind && mapKind.indexOf('kvk_') !== 0) {
      this._note('not-on-kvk-map');
      this.log.debug('not on KVK map (%s), skip.', mapKind);
      return delay;
    }
    var open = this._safeNumber(kvk, 'openStatus');
    if (open == null || open < 0) {
      this._note('open-status-unreadable');
      this.log.debug('getKVKOpenStatus unreadable (%s), skip.', open);
      return delay;
    }
    if (open > 6) {
      this._note('season-ended');
      this.log.debug('KVK state ended (openStatus=%s), skip.', open);
      this._emitUI();
      return delay;
    }
    if (open === 6) {
      this._note('own-server-readonly');
      this.log.debug('own server read-only (openStatus=6), skip.');
      this._emitUI();
      return delay;
    }
    if (!(this.cfg.armyPreset > 0) && !(this.cfg.oceanPreset > 0) && !(this.cfg.airPreset > 0)) {
      this._note('no-preset-configured');
      this.log.debug('all three form presets are 0 (not attack), skip.');
      return delay;
    }

    // 次数额度只读系统配置 + UserData.kvkWBAN：不本地配置、不本地维护真相、不写存储
    var limit = logic.parseConfigNumber(
      this._safeCall(kvk, 'dataConfigValue', [CFG_WORLD_BOSS_DAILY_LIMIT], null),
    );
    var used = this._safeCall(kvk, 'kvkWBANOptional', [], null);
    if (limit == null || used == null || !Number.isFinite(used) || used < 0) {
      this._note('quota-unreadable');
      this.log.debug('quota unreadable (limit=%s;used=%s), skip.', limit, used);
      this._emitUI();
      return delay;
    }
    if (limit <= 0) {
      this._note('quota-exhausted');
      this.log.debug('daily limit %s <= 0, skip.', limit);
      this._emitUI();
      return delay;
    }
    if (used >= limit) {
      this._note('quota-exhausted');
      this.log.debug('daily quota exhausted (used=%d;limit=%d), skip.', used, limit);
      this._emitUI();
      return delay;
    }

    // 体力消耗只读 ECDataConfig 140041 + EnergyType.Action
    var cost = logic.parseConfigNumber(
      this._safeCall(kvk, 'dataConfigValue', [CFG_WORLD_BOSS_ENERGY_COST], null),
    );
    var energyType = this._safeCall(kvk, 'energyType', ['Action'], null);
    var energy = energyType == null ? null : this._safeCall(kvk, 'energy', [energyType], null);
    if (
      cost == null ||
      energyType == null ||
      !energy ||
      typeof energy !== 'object' ||
      !Number.isFinite(energy.point) ||
      energy.point < 0
    ) {
      this._note('energy-unreadable');
      this.log.debug('energy/cost unreadable (cost=%s;energy=%s), skip.', cost, energy);
      this._emitUI();
      return delay;
    }
    if (cost > 0 && energy.point < cost) {
      this._note('energy-insufficient');
      this.log.debug(
        'energy %d < cost %d, wait recovery, wake=%dms; nextRecoverSec=%s.',
        energy.point,
        cost,
        logic.energyWakeMs(energy.nextRecoverSec, delay),
        energy.nextRecoverSec,
      );
      this._emitUI();
      return logic.energyWakeMs(energy.nextRecoverSec, delay);
    }

    // 5131 只读面板详情
    if (typeof net.isSending === 'function' && net.isSending(CMD_FR_WORLD_BOSS_PANEL)) {
      this._note('panel-sending');
      this.log.debug('5131 already in flight, skip.');
      return delay;
    }
    var self2 = this;
    var panelRet = null;
    try {
      panelRet = await net.sendGuarded(
        CMD_FR_WORLD_BOSS_PANEL,
        {},
        {
          onError: function (err) {
            self2.log.warn('5131 send error. %s', err && err.message ? err.message : String(err));
          },
        },
      );
    } catch (err) {
      panelRet = null;
      this.log.warn('5131 send threw. %s', err && err.message ? err.message : String(err));
    }
    if (!this.isAlive()) return delay;
    if (!panelRet || !panelRet.ok) {
      this.panel = null;
      this.panelAt = this.now();
      if (!panelRet || panelRet.code === CODE_NOT_SENT) {
        this._note('panel-not-sent');
        this.log.warn('5131 not sent. code=%s', panelRet && panelRet.code);
      } else {
        this._note('panel-rejected');
        this.log.info('5131 rejected. code=%s;reason=%s', panelRet.code, rejectText(panelRet));
      }
      this._emitUI();
      return delay;
    }
    var parsed = logic.parsePanelData(panelRet.data);
    this.panel = parsed;
    this.panelAt = this.now();
    if (!parsed) {
      this._note('panel-unreadable');
      this.log.warn('5131 response unreadable, fail closed. data=%s', safeStringify(panelRet.data));
      this._emitUI();
      return delay;
    }
    if (!logic.panelCanFight(parsed)) {
      this._note('panel-not-fightable');
      this.log.debug('5131 kvkBossCanFight=%s (<=0), skip.', parsed.kvkBossCanFight);
      this._emitUI();
      return delay;
    }
    var originSid = this._safeCall(kvk, 'originServerId', [], null);
    var picked = logic.pickOwnTarget(parsed.boss, originSid);
    if (!picked.ok) {
      this._note(picked.reason || 'no-own-target');
      this.log.debug(
        'no attackable own target. reason=%s;originSid=%s',
        picked.reason || 'no-own-target',
        originSid,
      );
      this._emitUI();
      return delay;
    }
    var target = picked.target;
    var lv = logic.bossLevel(target);
    if (lv == null) {
      this._note('level-unreadable');
      this.log.warn('target level unreadable, fail closed.');
      this._emitUI();
      return delay;
    }
    var seasonId = this._safeCall(kvk, 'seasonId', [], null);
    var bossRows = this._safeCall(kvk, 'tableRows', ['kvk_boss'], []);
    var broken = logic.monsterBrokenOf(bossRows, seasonId, lv);
    if (broken == null) {
      this._note('monster-broken-unreadable');
      this.log.warn('kvk_boss monster_broken unreadable. season=%s;lv=%d', seasonId, lv);
      this._emitUI();
      return delay;
    }
    var preset = logic.presetForBroken(this.cfg, broken);
    if (preset == null) {
      this._note('monster-broken-unknown');
      this.log.warn('unknown monster_broken=%s;lv=%d, fail closed.', broken, lv);
      this._emitUI();
      return delay;
    }
    if (!(preset > 0)) {
      this._note('preset-skip');
      this.log.debug('monster_broken=%d maps to preset 0 (not attack), lv=%d, skip.', broken, lv);
      this._emitUI();
      return delay;
    }
    var areaRows = this._safeCall(kvk, 'tableRows', ['kvk_boss_area'], []);
    var coord = logic.resolveBossCoord(target, areaRows, seasonId);
    if (!coord) {
      this._note('coordinate-unreadable');
      this.log.warn('boss coordinate unreadable. lv=%d;season=%s', lv, seasonId);
      this._emitUI();
      return delay;
    }

    if (this.heroBusyUntil > this.now()) {
      this._note('hero-busy-cooldown');
      this.log.debug('hero busy cooldown until %d, skip.', this.heroBusyUntil);
      return delay;
    }
    var march = this.marchApi();
    if (!march || typeof march.attack !== 'function' || typeof march.canMarch !== 'function') {
      this._note('march-unavailable');
      this.log.warn('march api unavailable, fail closed.');
      return delay;
    }
    var can = false;
    try {
      can = march.canMarch();
    } catch (err) {
      can = false;
    }
    if (can !== true) {
      this._note('no-free-slot');
      this.log.debug('no free march slot, wait next tick (no auto recall).');
      this._emitUI();
      return delay;
    }
    if (typeof net.isSending === 'function' && net.isSending(CMD_MARCH_WORLD_POINT)) {
      this._note('march-sending');
      this.log.debug('902 already in flight, skip.');
      return delay;
    }

    var BattleCtor = this.battleCtor();
    if (typeof BattleCtor !== 'function') {
      this._note('battle-unavailable');
      this.log.warn('Battle unavailable, fail closed.');
      return delay;
    }
    var planner = null;
    var plan = null;
    try {
      planner = new BattleCtor().plan().preset(preset).adjust();
      plan = planner.build();
    } catch (err) {
      this._note('plan-failed');
      this.log.warn(
        'plan build threw. preset=%d;err=%s',
        preset,
        err && err.message ? err.message : String(err),
      );
      this._emitUI();
      return delay;
    }
    if (!plan || typeof plan !== 'object') {
      this._note('plan-empty');
      this.log.debug('preset %d plan empty, skip.', preset);
      this._emitUI();
      return delay;
    }
    var troopCount = null;
    try {
      troopCount =
        typeof this.env.marchTroopCount === 'function' ? this.env.marchTroopCount(plan) : null;
    } catch (err) {
      troopCount = null;
    }
    if (!(typeof troopCount === 'number' && Number.isFinite(troopCount) && troopCount > 0)) {
      this._note('plan-empty');
      this.log.debug('preset %d has no dispatchable troop, skip.', preset);
      this._emitUI();
      return delay;
    }
    if (plan.presetHasHeroes && !(Array.isArray(plan.heroList) && plan.heroList.length > 0)) {
      this._note('heroes-unavailable');
      this.log.debug('preset %d heroes unavailable, skip.', preset);
      this._emitUI();
      return delay;
    }
    if (!planner || typeof planner.heroStatus !== 'function') {
      this._note('hero-status-unavailable');
      this.log.warn('plan heroStatus unavailable, fail closed. preset=%d', preset);
      return delay;
    }
    var heroChk;
    try {
      heroChk = planner.heroStatus();
    } catch (err) {
      this._note('hero-status-threw');
      this.log.warn(
        'plan heroStatus threw, fail closed. preset=%d;err=%s',
        preset,
        err && err.message ? err.message : String(err),
      );
      return delay;
    }
    if (heroChk != null) {
      if (typeof heroChk !== 'object' || !Array.isArray(heroChk.missing)) {
        this._note('hero-status-unreadable');
        this.log.warn('plan heroStatus malformed, fail closed. preset=%d', preset);
        return delay;
      }
      if (heroChk.missing.length) {
        this._note('heroes-missing');
        this.log.debug(
          'preset heroes not ready, skip. preset=%d;expected=%d;ready=%d;missing=%s',
          preset,
          heroChk.expected,
          heroChk.ready,
          heroChk.missing.join('/'),
        );
        this._emitUI();
        return delay;
      }
    }
    var heroIds = Array.isArray(plan.presetHeroIds) ? plan.presetHeroIds : [];
    if (heroIds.length) {
      var probe = null;
      try {
        probe = typeof march.list === 'function' ? await march.list({ probe: true }) : null;
      } catch (err) {
        probe = null;
      }
      if (!this.isAlive()) return delay;
      if (probe && probe.ok === true && logic.isPresetHeroBusy(probe.list, heroIds)) {
        this._note('hero-busy-march');
        this.log.debug(
          'preset heroes busy in another march, skip. preset=%d;heroes=%s',
          preset,
          heroIds.join('/'),
        );
        this._emitUI();
        return delay;
      }
    }

    if (!this.isAlive() || !this.isLiveReady()) {
      this._note('not-alive');
      return delay;
    }
    if (typeof net.isSending === 'function' && net.isSending(CMD_MARCH_WORLD_POINT)) {
      this._note('march-sending');
      this.log.debug('902 already in flight before attack, skip.');
      return delay;
    }
    var attackRet = null;
    try {
      attackRet = await march.attack({
        marchType: MARCH_TYPE_FR_WORLD_BOSS,
        target: { x: coord.x, y: coord.y },
        data: plan,
      });
    } catch (err) {
      attackRet = null;
      this.log.warn(
        '902 attack threw. lv=%d;x=%d;y=%d;err=%s',
        lv,
        coord.x,
        coord.y,
        err && err.message ? err.message : String(err),
      );
    }
    if (!this.isAlive()) return delay;
    if (attackRet && attackRet.ok) {
      this.heroBusyUntil = 0;
      this._note('attack-ok');
      this.log.info(
        'attack ok. lv=%d;monsterBroken=%d;preset=%d;x=%d;y=%d',
        lv,
        broken,
        preset,
        coord.x,
        coord.y,
      );
      this._emitUI();
      return delay;
    }
    if (logic.isEnergyShort(attackRet)) {
      this._note('energy-insufficient-server');
      this.log.info(
        'attack energy short. lv=%d;preset=%d;code=%s;reason=%s',
        lv,
        preset,
        attackRet && attackRet.code,
        rejectText(attackRet),
      );
      this._emitUI();
      return logic.energyWakeMs(energy.nextRecoverSec, delay);
    }
    if (logic.isHeroBusy(attackRet)) {
      this.heroBusyUntil = this.now() + HERO_BUSY_COOLDOWN_MS;
      this._note('hero-busy-server');
      this.log.info(
        'attack hero busy, back off %ds. lv=%d;preset=%d;heroes=%s',
        Math.round(HERO_BUSY_COOLDOWN_MS / 1000),
        lv,
        preset,
        heroIds.join('/') || '-',
      );
      this._emitUI();
      return delay;
    }
    if (!attackRet || attackRet.code === CODE_NOT_SENT) {
      this._note('attack-not-sent');
      this.log.warn(
        '902 not sent. lv=%d;x=%d;y=%d;code=%s',
        lv,
        coord.x,
        coord.y,
        attackRet && attackRet.code,
      );
      this._emitUI();
      return delay;
    }
    this._note('attack-rejected');
    this.log.info(
      'attack rejected. lv=%d;preset=%d;x=%d;y=%d;code=%s;reason=%s',
      lv,
      preset,
      coord.x,
      coord.y,
      attackRet.code,
      rejectText(attackRet),
    );
    this._emitUI();
    return delay;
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
    var v = this._safeCall(obj, method, [], null);
    var n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
}
