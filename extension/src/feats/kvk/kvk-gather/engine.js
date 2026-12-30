/**
 * KVK 赛季 · 中立区采集引擎（可注入 env，Node 可直测）。
 *
 * 安全边界：
 *   - 只有 liveReady 且用户启用才建 cycle/发包；否则 fail-closed（零定时器/零发包）。
 *   - 地块归属按目标区多边形判定（core/kvk-area-select.js）：坐标在区内（含 1 格贴边容差）才派 902；
 *     无几何/坐标不可读一律不派。测试可用 env.areaResolver（或 areaAttributionReady）覆盖该判定。
 *   - 行数即额度：N 行配置最多 N 支在采，856 里区内的 GATHER_RESOURCE(3) 行军都占额度，额度满不再加派。
 *     行=预设：该行在采时英雄随军在外，本拍跳过并让后面的行顶上；绝不把「有兵无英雄」的裸队当新队伍派出去。
 *   - 地图门：赛季位为真还要确认「此刻站在 KVK 图上」（env.mapKind，mapType 口径）。永恒八国整季都能在本服图与
 *     KVK 图之间来回切，站在本服图时整拍停手（reason=not-on-kvk-map），免得拿错图的坐标去扫 901/派 902；
 *     地图档读不出（''）时才沿用几何归属与 1463 连通判兜底。
 *   - 920 只在该行 speed>0 且已拿到 marchId、140005 可解析出 itemId 时发送；选档/秒数未校准，不伪造加速结果。
 */
import { createCycle } from '../../../core/cycle.js';
import { createLog } from '../../../core/log.js';
import { CODE_NOT_SENT, parseData, rejectText, sleep } from '../../../core/util.js';
import { neutralClaims } from '../../../core/neutral-claims.js';
import {
  AREA_ATTRIBUTION_READY,
  AREA_EDGE_TOLERANCE,
  ATTACK_GAP_MS,
  CMD_KVK_JUDGE_CITY_IS_CONNECT,
  CMD_SEARCH_HAMMER_MAXLEVEL,
  ERROR_BACKOFF_MS,
  KVK_GATHER_LIVE_READY,
  MARCH_TYPE_GATHER_RESOURCE,
  NOT_CONNECTED_BACKOFF_MS,
  SCAN_CACHE_MS,
  SCAN_HEIGHT,
  SCAN_MAX_PER_TICK,
  SCAN_WIDTH,
  TICK_BUSY_MS,
  TICK_DISPATCH_MS,
  TICK_IDLE_MS,
} from './constants.js';
import * as logic from './logic.js';
import { validLettersFor } from '../../../core/kvk-gather-meta.js';
import {
  areaOfPoint,
  distToPoly,
  districtPoly,
  pickTarget,
} from '../../../core/kvk-area-select.js';

const OWNER = 'kvkGather';

/** 英雄闸未过：该行视同已在采（跳过本拍，换下一行），不按派兵失败处理 */
const HERO_GATE_REASONS = new Set([
  'heroes-unavailable',
  'hero-status-unavailable',
  'hero-status-threw',
  'hero-status-unreadable',
  'heroes-missing',
  'hero-busy-march',
]);

export class KvkGatherEngine {
  constructor(env) {
    this.env = env || {};
    this.log = this.env.log || createLog('KVK-GATHER');
    this.cfg = logic.normalizeCfg({});
    this.running = false;
    this.reason = '';
    this.scanOnly = false;
    this.candidates = [];
    this.candidatesAt = 0;
    this._cycle = null;
    this._offHome = null;
    this._tickInFlight = false;
    this._scanCursor = 0;
    this._speedTried = new Set();
    this.target = null;
    this._targetKey = '';
    this._notConnectedUntil = new Map();
    this._errorBackoffUntil = 0;
    this._hammerAt = 0;
    this._claims = this.env.claims || neutralClaims;
  }

  isLiveReady() {
    var v = this.env.liveReady;
    if (v === undefined) return !!KVK_GATHER_LIVE_READY;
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

  mapApi() {
    var v = this.env.getMap;
    return typeof v === 'function' ? v() : this.env.map || null;
  }

  battleCtor() {
    var v = this.env.getBattle;
    return typeof v === 'function' ? v() : this.env.Battle || null;
  }

  _playerPos() {
    var raw = null;
    try {
      if (typeof this.env.getPlayerPos === 'function') raw = this.env.getPlayerPos();
      else if (this.kvkApi() && typeof this.kvkApi().selfPos === 'function')
        raw = this.kvkApi().selfPos();
    } catch (e) {
      raw = null;
    }
    if (!raw || typeof raw !== 'object') return null;
    var x = Number(raw.x);
    var y = Number(raw.y);
    return Number.isFinite(x) && Number.isFinite(y) ? { x: x, y: y } : null;
  }

  _attributionReady() {
    if (typeof this.env.areaResolver === 'function') return true;
    var v = this.env.areaAttributionReady;
    if (v !== undefined) return !!v;
    if (!AREA_ATTRIBUTION_READY) return false;
    // 还没有选区时先按就绪处理（首拍会立刻选定目标）；选定后无几何就只扫描
    var area = this.target && this.target.area;
    return area ? !!districtPoly(this._form(), area) : true;
  }

  wakeAt() {
    return this._cycle && Number.isFinite(this._cycle.wakeAt) ? this._cycle.wakeAt : 0;
  }

  getReason() {
    return this.reason;
  }

  getState() {
    return {
      running: this.running,
      liveReady: this.isLiveReady(),
      reason: this.reason,
      wakeAt: this.wakeAt(),
      now: this.now(),
      target: this.target ? Object.assign({}, this.target) : null,
      scanOnly: this.scanOnly || !this._attributionReady(),
    };
  }

  getCandidates() {
    return this.candidates.slice();
  }

  _note(reason) {
    this.reason = reason || '';
  }

  /**
   * 当前地图档（mapType 口径，不是赛季位）：永恒八国整季都能在本服图与 KVK 图之间来回切，
   * 站在别的图上扫 901 / 派 902 都是拿错图的坐标在说话。
   * @returns {string} 'kvk_c4'/'kvk_c8'/'kvk_c8s2'/'homeland'/… ；'' = 读不出（沿用几何归属兜底）
   */
  _mapKind() {
    try {
      var fn = this.env.mapKind;
      return typeof fn === 'function' ? String(fn() || '') : '';
    } catch (e) {
      return '';
    }
  }

  _emitUI() {
    try {
      if (typeof this.env.emitUI === 'function') this.env.emitUI();
    } catch (e) {}
  }

  _nextDelay() {
    return TICK_IDLE_MS;
  }

  /**
   * 无已开放区时的下一拍：对齐最早开区时刻（leastTime 为服务器秒，+2s 缓冲防时钟漂移），
   * 下限 1s 防空转；封顶 5 分钟，防锚点/表数据中途变化后长睡错过。不可读回常规轮询。
   * @param {number} nextOpenMs 各未开区 leastTime 换算毫秒的最小值（不可读为 Infinity）
   */
  _nextOpenDelay(nextOpenMs) {
    if (!Number.isFinite(nextOpenMs) || nextOpenMs <= 0) return TICK_IDLE_MS;
    return Math.min(Math.max(nextOpenMs + 2000, 1000), 5 * 60 * 1000);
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
      fallback: TICK_IDLE_MS,
      log: this.log,
      label: 'kvk-gather',
    });
    return this._cycle;
  }

  configure(cfg) {
    this.cfg = logic.normalizeCfg(cfg);
    // 选区变化后旧候选窗口不再可信
    this.candidates = [];
    this.candidatesAt = 0;
    this.target = null;
    this._targetKey = '';
    if (this.running && this.isAlive() && this.isLiveReady()) {
      var cycle = this._ensureCycle();
      if (cycle) cycle.kick();
    }
    this._emitUI();
  }

  start() {
    this.running = true;
    this.reason = '';
    this.scanOnly = false;
    this.candidates = [];
    this.candidatesAt = 0;
    this.target = null;
    this._targetKey = '';
    this._scanCursor = 0;
    this._speedTried.clear();
    this._notConnectedUntil.clear();
    this._errorBackoffUntil = 0;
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

  _triggerRescan(reason) {
    if (!this.running || !this.isAlive() || !this.isLiveReady()) return false;
    var cycle = this._cycle || this._ensureCycle();
    if (!cycle) return false;
    this.log.debug('rescan kick (%s).', reason || 'event');
    cycle.kick();
    return true;
  }

  handleHomeReturn() {
    // 回城可能腾出名额，旧候选仍有效，只 kick 不强制重扫
    return this._triggerRescan('home-return');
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
      return TICK_IDLE_MS;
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

  _form() {
    var k = this.kvkApi();
    try {
      return k && typeof k.form === 'function' ? k.form() : '';
    } catch (e) {
      return '';
    }
  }

  _seasonId() {
    var k = this.kvkApi();
    try {
      return k && typeof k.seasonId === 'function' ? k.seasonId() : null;
    } catch (e) {
      return null;
    }
  }

  _freeSlots(march) {
    if (march && typeof march.freeSlots === 'function') {
      var v;
      try {
        v = march.freeSlots();
      } catch (e) {
        return 0;
      }
      var n = Number(v);
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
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

  async _fetchMarches(march) {
    if (!march || typeof march.list !== 'function') return null;
    try {
      var ret = await march.list({ probe: true });
      if (!ret || ret.ok !== true || !Array.isArray(ret.list)) return null;
      return ret.list;
    } catch (e) {
      return null;
    }
  }

  _takenFromMarches(marches) {
    var set = new Set();
    for (var i = 0; i < (marches || []).length; i++) {
      var m = marches[i];
      if (!m || m.isOccupying === false) continue;
      var t = m.target || {};
      var key = logic.pointKey({ x: t.x, y: t.y });
      if (key) set.add(key);
    }
    return set;
  }

  /**
   * 已在采的行军数（行数额度口径）：856 里 `marchType=3` 且目标落在本形态任一 KVK 区内的行军。
   * 不区分是谁派的（手动/autoFarm/kvkGather 都算占一行）；坐标判不了按在采计——宁可少派，不重复派。
   * @param {Array<object>} marches `march.list()` 归一化行军
   * @param {string} form
   * @returns {number}
   */
  _inField(marches, form) {
    var list = Array.isArray(marches) ? marches : [];
    var letters = validLettersFor(form, this._seasonId());
    var polys = [];
    for (var i = 0; i < letters.length; i++) {
      var poly = districtPoly(form, letters[i]);
      if (poly) polys.push(poly);
    }
    var n = 0;
    for (var j = 0; j < list.length; j++) {
      var m = list[j];
      if (!m || Number(m.type) !== MARCH_TYPE_GATHER_RESOURCE) continue;
      var t = m.target || {};
      var x = Number(t.x);
      var y = Number(t.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        n++;
        continue;
      }
      for (var p = 0; p < polys.length; p++) {
        if (distToPoly(polys[p], x, y) <= AREA_EDGE_TOLERANCE) {
          n++;
          break;
        }
      }
    }
    return n;
  }

  _selectedTypes(rows) {
    var set = [];
    for (var i = 0; i < rows.length; i++) {
      var types = Array.isArray(rows[i].types) ? rows[i].types : [];
      for (var j = 0; j < types.length; j++) {
        var t = String(types[j]);
        if (set.indexOf(t) === -1) set.push(t);
      }
    }
    return set;
  }

  _allowType(k, type) {
    if (String(type) !== '20') return true;
    try {
      return !!(k && typeof k.thorMineShowTag === 'function' && k.thorMineShowTag());
    } catch (e) {
      return false;
    }
  }

  async _ensureHammer(k, net) {
    if (!k || typeof k.searchHammerInfo !== 'function') return;
    if (k.searchHammerInfo()) return;
    var now = this.now();
    if (this._hammerAt && now - this._hammerAt < 60 * 1000) return;
    this._hammerAt = now;
    if (!net || typeof net.sendGuarded !== 'function') return;
    var ret = await net.sendGuarded(CMD_SEARCH_HAMMER_MAXLEVEL, {}, {});
    if (!ret || !ret.ok) {
      this.log.debug('1029 read failed, thor gate stays closed.');
      return;
    }
    var data = parseData(ret.data);
    if (!data || typeof k.setSearchHammerInfo !== 'function') return;
    if (!k.setSearchHammerInfo(data)) this.log.debug('1029 payload malformed, ignored.');
  }

  _openAreas(k, form, seasonId, areas) {
    var open = [];
    var unreadable = 0;
    var nextOpenMs = Infinity;
    for (var i = 0; i < areas.length; i++) {
      var area = areas[i];
      var st;
      if (typeof this.env.getAreaState === 'function') {
        try {
          st = this.env.getAreaState(area);
        } catch (e) {
          st = null;
        }
      } else if (typeof this.env.areaOpen === 'function') {
        var ok;
        try {
          ok = !!this.env.areaOpen(area);
        } catch (e) {
          ok = false;
        }
        st = ok ? { state: 1, leastTime: 0 } : { state: 0, leastTime: 0 };
      } else {
        st = logic.areaState(k, form, seasonId, area);
      }
      if (!st || !Number.isFinite(Number(st.state))) {
        unreadable++;
        continue;
      }
      if (Number(st.state) === 1) {
        open.push(area);
      } else {
        var lt = Number(st.leastTime);
        if (Number.isFinite(lt) && lt > 0) nextOpenMs = Math.min(nextOpenMs, lt * 1000);
      }
    }
    return { open: open, unreadable: unreadable, nextOpenMs: nextOpenMs };
  }

  _scanWindows(form, area, self) {
    return logic.buildScanWindows(form, [area], self);
  }

  _enrich(p) {
    if (!p || p.resourceType) return p;
    var k = this.kvkApi();
    if (!p.itemId) return p;
    try {
      var l10n = this.env.l10n || (k && k.l10n);
      var row =
        l10n && typeof l10n.tableRow === 'function'
          ? l10n.tableRow('RESOURCE', String(p.itemId))
          : null;
      var rt = row ? Number(row.resource_type) : NaN;
      if (Number.isFinite(rt)) p.resourceType = rt | 0;
    } catch (e) {}
    return p;
  }

  async _scanOnce(map, k, windows, types, taken) {
    if (!windows.length) return 0;
    var form = this._form();
    if (this._scanCursor >= windows.length) this._scanCursor = 0;
    var max = Math.min(SCAN_MAX_PER_TICK, windows.length);
    var added = 0;
    for (var i = 0; i < max; i++) {
      var w = windows[this._scanCursor % windows.length];
      this._scanCursor++;
      var res;
      try {
        res = await map.fetchWindow(netOf(this), w.x, w.y, {
          k: serverIdOf(k),
          width: SCAN_WIDTH,
          height: SCAN_HEIGHT,
          marchInfo: true,
          viewLevel: 1,
        });
      } catch (e) {
        res = null;
      }
      if (!res || !res.ok) {
        this._note('scan-failed');
        this.log.debug(
          '901 scan failed. area=%s;x=%d;y=%d;code=%s',
          w.area,
          w.x,
          w.y,
          res && res.code,
        );
        continue;
      }
      var pts = Array.isArray(res.points) ? res.points : [];
      for (var j = 0; j < pts.length; j++) {
        var p = logic.normalizeCandidate(pts[j], w.area);
        if (!p) continue;
        // 窗口可能压在相邻区上：有几何数据时按多边形改判归属，避免把邻区资源记成本区
        var own = areaOfPoint(form, p.x, p.y);
        if (own) p.area = own;
        this._enrich(p);
        if (!this._allowType(k, p.resourceType)) continue;
        if (
          !logic.isCandidate(p, {
            types: types,
            taken: taken,
            claimed: function (x, y) {
              return this._claims.claimedByOther(x, y, OWNER);
            }.bind(this),
          })
        )
          continue;
        this.candidates.push(p);
        added++;
      }
    }
    if (added) {
      this.candidates = logic.sortCandidates(
        logic.dedupePoints(this.candidates),
        this._playerPos(),
      );
      this.candidatesAt = this.now();
    }
    return added;
  }

  _freshCandidates(types, taken) {
    if (!this.candidates.length || this.now() - this.candidatesAt > SCAN_CACHE_MS) return [];
    var out = [];
    for (var i = 0; i < this.candidates.length; i++) {
      var p = this.candidates[i];
      if (!this._allowType(this.kvkApi(), p.resourceType)) continue;
      if (types.length && types.map(String).indexOf(String(p.resourceType)) === -1) continue;
      var key = logic.pointKey(p);
      if (taken && taken.has(key)) continue;
      if (this._claims.claimedByOther(p.x, p.y, OWNER)) continue;
      out.push(p);
    }
    return out;
  }

  _attributed(p, area) {
    if (typeof this.env.areaResolver === 'function') {
      var v;
      try {
        v = this.env.areaResolver(p, area);
      } catch (e) {
        v = null;
      }
      return v === true;
    }
    // 几何归属：坐标落在目标区多边形内才算；多边形按 1 格简化，贴边留 1 格容差
    var target = area || (this.target && this.target.area) || '';
    if (!target || !p) return false;
    var poly = districtPoly(this._form(), target);
    if (!poly) return false;
    var x = Number(p.x);
    var y = Number(p.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    return distToPoly(poly, x, y) <= AREA_EDGE_TOLERANCE;
  }

  async _judgeConnect(net, p) {
    if (!net || typeof net.sendGuarded !== 'function') return false;
    var ret;
    try {
      ret = await net.sendGuarded(CMD_KVK_JUDGE_CITY_IS_CONNECT, { x: p.x, y: p.y }, {});
    } catch (e) {
      return false;
    }
    if (!ret) return false;
    if (ret.code === CODE_NOT_SENT) return false;
    var data = parseData(ret.data);
    if (data && typeof data === 'object' && data.s != null && Number(data.s) !== 0) return false;
    return ret.ok === true || ret.code === 0;
  }

  /**
   * 行=预设：该行在采时它的英雄随军在外，build 出来是有兵无英雄的裸队。裸队不是「待派的队伍」，
   * 而是同一行已经出去了——本拍跳过，让后面还没出去的行顶上（856 行军列表尚未刷新时，
   * 只靠行数额度会把首行反复派成裸队，正是「派错队伍」的来源）。
   * 英雄闸两级同口径：本地可派名单（plan.heroList / heroStatus 差集）+ 856 行军英雄占用。
   */
  _buildPlan(BattleCtor, row, k, marches) {
    if (typeof BattleCtor !== 'function') return { ok: false, reason: 'battle-unavailable' };
    var args = logic.presetArgsForTeam(row.team, k && k.useGatherMarch ? k.useGatherMarch() : 0);
    var planner;
    var plan;
    try {
      planner = new BattleCtor().plan().preset(args.index, args.type);
      if (planner && typeof planner.adjust === 'function') planner.adjust({ autoFill: false });
      plan = planner.build();
    } catch (e) {
      this.log.debug('gather plan threw. team=%d;preset=%d', row.team, args.index);
      return { ok: false, reason: 'plan-failed', preset: args.index };
    }
    if (!plan || typeof plan !== 'object')
      return { ok: false, reason: 'plan-empty', preset: args.index };
    if (!Array.isArray(plan.armyListNew) || !plan.armyListNew.length)
      return { ok: false, reason: 'plan-empty', preset: args.index };
    if (plan.presetHasHeroes && !(Array.isArray(plan.heroList) && plan.heroList.length > 0))
      return { ok: false, reason: 'heroes-unavailable', preset: args.index };
    if (!planner || typeof planner.heroStatus !== 'function')
      return { ok: false, reason: 'hero-status-unavailable', preset: args.index };
    var chk;
    try {
      chk = planner.heroStatus();
    } catch (e) {
      this.log.warn(
        'plan heroStatus threw, fail closed. preset=%d;err=%s',
        args.index,
        e && e.message,
      );
      return { ok: false, reason: 'hero-status-threw', preset: args.index };
    }
    if (chk != null) {
      if (typeof chk !== 'object' || !Array.isArray(chk.missing))
        return { ok: false, reason: 'hero-status-unreadable', preset: args.index };
      if (chk.missing.length) return { ok: false, reason: 'heroes-missing', preset: args.index };
    }
    if (logic.isPresetHeroBusy(marches, plan.presetHeroIds))
      return { ok: false, reason: 'hero-busy-march', preset: args.index };
    return { ok: true, plan: plan, preset: args.index };
  }

  async _dispatchRow(march, k, row, p, key, taken, marches) {
    var built = this._buildPlan(this.battleCtor(), row, k, marches);
    if (!built.ok) {
      this.log.debug(
        'row plan unavailable. team=%d;preset=%d;reason=%s',
        row.team,
        built.preset,
        built.reason,
      );
      return { ok: false, heroBusy: HERO_GATE_REASONS.has(built.reason) };
    }
    this._claims.claim({ x: p.x, y: p.y, owner: OWNER });
    var ret;
    try {
      ret = await march.attack({
        marchType: MARCH_TYPE_GATHER_RESOURCE,
        target: { x: p.x, y: p.y },
        data: built.plan,
      });
    } catch (e) {
      ret = null;
    }
    if (!ret || !ret.ok) {
      this._claims.release({ x: p.x, y: p.y });
      this._errorBackoffUntil = this.now() + ERROR_BACKOFF_MS;
      this._note('march-rejected');
      this.log.warn(
        'gather 902 rejected. team=%d;x=%d;y=%d;code=%s;reason=%s',
        row.team,
        p.x,
        p.y,
        ret && ret.code,
        ret ? rejectText(ret) || '' : 'no-ret',
      );
      return { ok: false, heroBusy: false };
    }
    var marchId = logic.parseMarchId(ret.data);
    if (marchId) this._claims.bindMarch(p.x, p.y, marchId);
    taken.add(key);
    this.candidates = this.candidates.filter((x) => logic.pointKey(x) !== key);
    this.log.info(
      'gather dispatched. team=%d;preset=%d;x=%d;y=%d;type=%s;marchId=%s',
      row.team,
      built.preset,
      p.x,
      p.y,
      p.resourceType,
      marchId || '?',
    );
    if (row.speed > 0) await this._speedUp(march, k, row, p, marchId);
    return { ok: true, heroBusy: false };
  }

  async _speedUp(march, k, row, p, marchId) {
    if (!marchId) {
      this._note('speed-items-unreadable');
      this.log.warn('speed>0 but marchId unavailable; skip 920 (no guessing).');
      return false;
    }
    if (this._speedTried.has(marchId)) return false;
    var items;
    try {
      items = k && typeof k.kvkSpeedItems === 'function' ? k.kvkSpeedItems() : [];
    } catch (e) {
      items = [];
    }
    var itemId = 0;
    if (Array.isArray(items) && items.length && items[0] && items[0].id != null)
      itemId = Number(items[0].id) | 0;
    if (!(itemId > 0)) {
      this._note('speed-items-unreadable');
      this.log.warn('140005 speed items unreadable; skip 920. x=%d;y=%d', p.x, p.y);
      return false;
    }
    this._speedTried.add(marchId);
    var ret;
    try {
      ret = await march.speedUp(marchId, { itemId: itemId });
    } catch (e) {
      ret = null;
    }
    if (!ret || !ret.ok) {
      this.log.warn('920 failed. marchId=%s;itemId=%d;code=%s', marchId, itemId, ret && ret.code);
      return false;
    }
    this.log.info(
      '920 sent. marchId=%s;itemId=%d;target=%ds (tier/seconds mapping uncalibrated)',
      marchId,
      itemId,
      row.speed,
    );
    return true;
  }

  async _runTick() {
    var k = this.kvkApi();
    var net = this.netApi();
    var march = this.marchApi();
    var map = this.mapApi();
    if (!this.isLiveReady()) {
      this._note('live-gate-off');
      return TICK_IDLE_MS;
    }
    if (!this.cfg.enabled) return TICK_IDLE_MS;
    if (!this.isAlive()) return TICK_IDLE_MS;
    if (!k || !net || !march || !map) {
      this._note('api-unavailable');
      return TICK_IDLE_MS;
    }
    if (
      typeof k.isKVK !== 'function' ||
      typeof k.form !== 'function' ||
      typeof k.districtRows !== 'function' ||
      typeof k.serverTime !== 'function' ||
      typeof map.fetchWindow !== 'function' ||
      typeof march.list !== 'function' ||
      typeof march.attack !== 'function'
    ) {
      this._note('api-unavailable');
      return TICK_IDLE_MS;
    }
    if (!k.isKVK()) {
      this._note('kvk-off');
      return TICK_IDLE_MS;
    }
    // 赛季位为真不等于站在 KVK 图上（永恒八国整季可来回切）：正确认在别的图上就整拍停手，
    // 读不出（''）才沿用几何归属与 1463 连通判兜底
    var mapKind = this._mapKind();
    if (mapKind && mapKind.indexOf('kvk_') !== 0) {
      this._note('not-on-kvk-map');
      return TICK_IDLE_MS;
    }
    var open;
    try {
      open = k.openStatus();
    } catch (e) {
      open = null;
    }
    if (open == null || Number(open) < 0) {
      this._note('open-status-unreadable');
      return TICK_IDLE_MS;
    }
    if (Number(open) > 6) {
      this._note('season-ended');
      return TICK_IDLE_MS;
    }
    if (Number(open) === 6) {
      this._note('own-server-readonly');
      return TICK_IDLE_MS;
    }
    if (!(k.serverTime() > 0)) {
      this._note('server-time-unreadable');
      return TICK_IDLE_MS;
    }

    var form = this._form();
    var seasonId = this._seasonId();
    var letters = logic.formAreas(form, seasonId);
    if (!letters.length) {
      this._note('no-areas');
      return TICK_IDLE_MS;
    }
    var rows = this.cfg.rows.filter((r) => r && Array.isArray(r.types) && r.types.length);
    if (!rows.length) {
      this._note('no-rows');
      return TICK_IDLE_MS;
    }
    rows.sort((a, b) => a.team - b.team);

    var areaState = this._openAreas(k, form, seasonId, letters);
    if (!areaState.open.length) {
      this._note(
        areaState.unreadable === letters.length ? 'area-state-unreadable' : 'no-open-area',
      );
      this.target = null;
      this._targetKey = '';
      return this._nextOpenDelay(areaState.nextOpenMs);
    }

    // 自动选址：已开放区中取最高档，同档取离自身最近（自身坐标不可读则不猜，待下一拍）
    var self = this._playerPos();
    var picked = pickTarget(form, seasonId, areaState.open, self);
    if (!picked.area) {
      this._note(picked.reason || 'no-open-area');
      this.target = null;
      this._targetKey = '';
      return TICK_IDLE_MS;
    }
    var windows = this._scanWindows(form, picked.area, self);
    this.target = {
      area: picked.area,
      page: picked.page,
      dist: picked.dist,
      windows: windows.length,
      open: areaState.open.slice(),
    };
    var targetKey = picked.area + ':' + picked.page + ':' + windows.length;
    if (targetKey !== this._targetKey) {
      this._targetKey = targetKey;
      // 换区就作废上一区的候选与扫描游标，避免把邻区缓存点当本区目标派兵
      this.candidates = [];
      this.candidatesAt = 0;
      this._scanCursor = 0;
      this.log.info(
        'target district. form=%s;area=%s;tier=%d;dist=%d;windows=%d;open=%s',
        form,
        picked.area,
        picked.page,
        Math.round(picked.dist),
        windows.length,
        areaState.open.join(''),
      );
    }

    var types = this._selectedTypes(rows);
    if (types.indexOf('20') !== -1) await this._ensureHammer(k, net);

    var marches = await this._fetchMarches(march);
    if (!marches) {
      this._note('marches-unreadable');
      return TICK_IDLE_MS;
    }
    var taken = this._takenFromMarches(marches);

    // 行数 = 同时在采上限：N 行配置最多 N 支在外，已在采的队伍（不管是谁派的）都占一行额度
    var quota = rows.length - this._inField(marches, form);
    if (quota <= 0) {
      this._note('rows-busy');
      this._emitUI();
      return TICK_IDLE_MS;
    }

    var list = this._freshCandidates(types, taken);
    if (!list.length) {
      await this._scanOnce(map, k, windows, types, taken);
      list = this._freshCandidates(types, taken);
      if (!list.length) {
        this._note(this.reason === 'scan-failed' ? 'scan-failed' : 'no-candidate');
        this._emitUI();
        // 开区抢点：本区还有窗没铺到时空扫节拍收紧到补扫档，不等满 20s；901 本身失败仍保守退常规轮询
        return this.reason === 'scan-failed' ? TICK_IDLE_MS : TICK_BUSY_MS;
      }
    }

    // 归属判不了（形态无几何/多边形缺失）：只读扫描到此为止，绝不发 902/920
    if (!this._attributionReady()) {
      this.scanOnly = true;
      this._note('attribution-unavailable');
      this.log.debug('area attribution unavailable; scan-only, no 902. candidates=%d', list.length);
      this._emitUI();
      return TICK_IDLE_MS;
    }
    this.scanOnly = false;

    var now = this.now();
    if (this._errorBackoffUntil > now) {
      this._note('march-rejected');
      return TICK_BUSY_MS;
    }

    var dispatched = 0;
    var used = new Set();
    var notConnected = false;
    var heroBusy = false;
    for (var ri = 0; ri < rows.length; ri++) {
      var row = rows[ri];
      if (dispatched >= quota) break;
      if (this._freeSlots(march) <= 0) {
        this._note('no-free-slot');
        break;
      }
      var chosen = null;
      for (var ci = 0; ci < list.length; ci++) {
        var p = list[ci];
        var key = logic.pointKey(p);
        if (!key || used.has(key)) continue;
        if (row.types.map(String).indexOf(String(p.resourceType)) === -1) continue;
        // 只派落在目标区内的点：窗口可能压在邻区上，扫回来的邻区点不能当本区目标
        if (!this._attributed(p, this.target && this.target.area)) continue;
        if (this._notConnectedUntil.get(key) > now) {
          notConnected = true;
          continue;
        }
        if (!(await this._judgeConnect(net, p))) {
          this._notConnectedUntil.set(key, now + NOT_CONNECTED_BACKOFF_MS);
          notConnected = true;
          continue;
        }
        chosen = p;
        break;
      }
      if (!chosen) continue;
      var res = await this._dispatchRow(
        march,
        k,
        row,
        chosen,
        logic.pointKey(chosen),
        taken,
        marches,
      );
      if (res.ok) {
        used.add(logic.pointKey(chosen));
        dispatched++;
        await this._sleep(ATTACK_GAP_MS);
      } else if (res.heroBusy) {
        heroBusy = true;
      }
    }

    if (dispatched > 0) {
      if (this.reason !== 'speed-items-unreadable') this._note('');
      this._emitUI();
      return this._freeSlots(march) > 0 && this.candidates.length ? TICK_DISPATCH_MS : TICK_IDLE_MS;
    }
    if (notConnected) this._note('not-connected');
    else if (heroBusy) this._note('rows-busy');
    else if (!this.reason) this._note('no-candidate');
    this._emitUI();
    return notConnected ? TICK_BUSY_MS : TICK_IDLE_MS;
  }
}

function netOf(engine) {
  return engine.netApi();
}

function serverIdOf(k) {
  try {
    return k && typeof k.serverId === 'function' ? k.serverId() | 0 : 0;
  } catch (e) {
    return 0;
  }
}
