/**
 * alliance/alliance-rally · 单目标连续失败退避 + 被动探测
 *
 * 目的：同一集结目标连续业务失败（服务器拒绝，code≠0）时，不再让后续每条 12003 立刻再发 1204，
 *   避免「延迟入队总被更快的人抢先」演变成整晚高频失败请求。
 *
 * 状态机（按目标 key 独立）：
 *   - 连续失败达到 failThreshold（默认 3）→ 开冷却，首次 30s；
 *   - 冷却到点后不主动重试：下一条真实 12003 推送才放行一次「探测」（同一目标同时只允许一个探测在飞）；
 *   - 探测仍业务失败 → 冷却时长 +10s，封顶 120s；探测成功 → 清零恢复；
 *   - 本地未发包（code=-1）与发送前放弃不算失败也不消耗探测，由调用方只在业务拒绝时调 onBusinessFailure。
 *
 * 冷却/探测在飞期间的 12003 推送直接跳过：跳过日志按目标节流（30s 一条 info，其余降 debug）。
 * 本模块只用注入的时钟做纯状态判定，不发包、不挂定时器。
 */

/** @type {number} 连续业务失败达到该次数后开启冷却 */
export const BREAKER_FAIL_THRESHOLD = 3;
/** @type {number} 首次冷却时长（ms） */
export const BREAKER_BASE_COOLDOWN_MS = 30000;
/** @type {number} 探测再失败时冷却递增量（ms） */
export const BREAKER_BACKOFF_STEP_MS = 10000;
/** @type {number} 冷却时长封顶（ms） */
export const BREAKER_MAX_COOLDOWN_MS = 120000;
/** @type {number} 探测在飞锁的陈旧保护（ms）：大于 1204 发送超时，防止异常路径把锁卡死 */
export const BREAKER_PROBE_STALE_MS = 25000;
/** @type {number} 同一目标跳过日志节流间隔（ms） */
export const BREAKER_SKIP_LOG_INTERVAL_MS = 30000;

/**
 * 取正数选项，非法时回落默认值。
 * @param {*} v 入参
 * @param {number} def 默认值
 * @returns {number}
 */
function numOpt(v, def) {
  var n = Number(v);
  return isFinite(n) && n > 0 ? n : def;
}

/**
 * 创建单目标退避状态机。
 * @param {{now?:function():number, failThreshold?:number, baseCooldownMs?:number, backoffStepMs?:number, maxCooldownMs?:number, probeStaleMs?:number, skipLogIntervalMs?:number}} [opts] 测试注入项
 * @returns {object} {pushGate, tryAcquire, release, onSuccess, onBusinessFailure, get}
 */
export function createBreaker(opts) {
  var o = opts || {};
  var nowFn = typeof o.now === 'function' ? o.now : Date.now;
  var threshold = Math.floor(numOpt(o.failThreshold, BREAKER_FAIL_THRESHOLD));
  var baseMs = numOpt(o.baseCooldownMs, BREAKER_BASE_COOLDOWN_MS);
  var stepMs = numOpt(o.backoffStepMs, BREAKER_BACKOFF_STEP_MS);
  var maxMs = numOpt(o.maxCooldownMs, BREAKER_MAX_COOLDOWN_MS);
  var probeStaleMs = numOpt(o.probeStaleMs, BREAKER_PROBE_STALE_MS);
  var skipLogMs = numOpt(o.skipLogIntervalMs, BREAKER_SKIP_LOG_INTERVAL_MS);

  /** @type {Map<string,{failStreak:number,cooldownMs:number,openUntil:number,probeInFlight:boolean,probeAt:number,lastSkipLogAt:number}>} */
  var states = new Map();

  /**
   * 取/建目标状态。
   * @param {string} key 目标 key
   * @returns {object}
   */
  function stateOf(key) {
    var k = String(key);
    var st = states.get(k);
    if (!st) {
      st = {
        failStreak: 0,
        cooldownMs: 0,
        openUntil: 0,
        probeInFlight: false,
        probeAt: 0,
        lastSkipLogAt: 0,
      };
      states.set(k, st);
    }
    return st;
  }

  /**
   * 陈旧探测锁自愈：正常路径 try/finally 必释放；超出 stale 窗口仍未释放则视作丢失。
   * @param {object} st 目标状态
   * @param {number} now 当前时刻
   */
  function cleanProbe(st, now) {
    if (st.probeInFlight && now - st.probeAt >= probeStaleMs) {
      st.probeInFlight = false;
      st.probeAt = 0;
    }
  }

  /**
   * 跳过日志节流：窗口内首条返回 true，其余 false。
   * @param {object} st 目标状态
   * @param {number} now 当前时刻
   * @returns {boolean}
   */
  function skipThrottle(st, now) {
    if (now - st.lastSkipLogAt >= skipLogMs) {
      st.lastSkipLogAt = now;
      return true;
    }
    return false;
  }

  /**
   * 12003 推送入池前的退避闸：冷却中或已有探测在飞则拦下；冷却到点且无探测在飞则放行（真正探测锁在发包前 tryAcquire）。
   * @param {string} key 目标 key
   * @returns {{allowed:boolean, reason:string, retryInMs:number, logSkip:boolean}}
   */
  function pushGate(key) {
    var st = stateOf(key);
    var now = nowFn();
    cleanProbe(st, now);
    if (!st.openUntil) return { allowed: true, reason: '', retryInMs: 0, logSkip: false };
    if (now < st.openUntil) {
      return {
        allowed: false,
        reason: 'cooldown',
        retryInMs: st.openUntil - now,
        logSkip: skipThrottle(st, now),
      };
    }
    if (st.probeInFlight) {
      return { allowed: false, reason: 'probe-busy', retryInMs: 0, logSkip: skipThrottle(st, now) };
    }
    return { allowed: true, reason: '', retryInMs: 0, logSkip: false };
  }

  /**
   * 发送前原子占闸：健康目标直接放行（无锁）；冷却到点的已触发目标只放行一条探测并持锁直到 release/结算。
   * @param {string} key 目标 key
   * @returns {{ok:boolean, probe?:boolean, ticket?:object|null, reason?:string, retryInMs?:number}}
   */
  function tryAcquire(key) {
    var st = stateOf(key);
    var now = nowFn();
    cleanProbe(st, now);
    if (!st.openUntil) return { ok: true, probe: false, ticket: null };
    if (now < st.openUntil) {
      return { ok: false, reason: 'cooldown', retryInMs: st.openUntil - now };
    }
    if (st.probeInFlight) return { ok: false, reason: 'probe-busy', retryInMs: 0 };
    st.probeInFlight = true;
    st.probeAt = now;
    return { ok: true, probe: true, ticket: { probe: true, at: now } };
  }

  /**
   * 释放探测锁（finally 调用）：仅释放本次持有的 ticket，不对健康目标的 ticket=null 做任何事。
   * @param {string} key 目标 key
   * @param {{probe:boolean,at:number}|null} ticket tryAcquire 返回的票据
   */
  function release(key, ticket) {
    if (!ticket || !ticket.probe) return;
    var st = states.get(String(key));
    if (!st) return;
    if (st.probeInFlight && st.probeAt === ticket.at) {
      st.probeInFlight = false;
      st.probeAt = 0;
    }
  }

  /**
   * 业务成功结算：清零失败串、冷却与探测锁。
   * @param {string} key 目标 key
   * @returns {{recovered:boolean, prevFailStreak:number}}
   */
  function onSuccess(key) {
    var st = stateOf(key);
    var prevFailStreak = st.failStreak;
    var recovered = prevFailStreak >= threshold || st.openUntil > 0;
    st.failStreak = 0;
    st.cooldownMs = 0;
    st.openUntil = 0;
    st.probeInFlight = false;
    st.probeAt = 0;
    return { recovered: recovered, prevFailStreak: prevFailStreak };
  }

  /**
   * 业务失败结算（仅 code≠0 的服务器拒绝）：累加失败串；达到阈值开首冷 30s，此后每次 +10s、封顶 120s。
   * @param {string} key 目标 key
   * @returns {{opened:boolean, extended:boolean, failStreak:number, cooldownMs:number, openUntil:number}}
   */
  function onBusinessFailure(key) {
    var st = stateOf(key);
    var now = nowFn();
    st.failStreak++;
    st.probeInFlight = false;
    st.probeAt = 0;
    if (st.failStreak < threshold) {
      return {
        opened: false,
        extended: false,
        failStreak: st.failStreak,
        cooldownMs: 0,
        openUntil: 0,
      };
    }
    if (st.failStreak === threshold) {
      st.cooldownMs = baseMs;
      st.openUntil = now + st.cooldownMs;
      return {
        opened: true,
        extended: false,
        failStreak: st.failStreak,
        cooldownMs: st.cooldownMs,
        openUntil: st.openUntil,
      };
    }
    st.cooldownMs = Math.min((st.cooldownMs || baseMs) + stepMs, maxMs);
    st.openUntil = now + st.cooldownMs;
    return {
      opened: false,
      extended: true,
      failStreak: st.failStreak,
      cooldownMs: st.cooldownMs,
      openUntil: st.openUntil,
    };
  }

  /**
   * 诊断快照（副本；未知目标返回 null）。
   * @param {string} key 目标 key
   * @returns {object|null}
   */
  function get(key) {
    var st = states.get(String(key));
    return st ? Object.assign({}, st) : null;
  }

  return {
    pushGate: pushGate,
    tryAcquire: tryAcquire,
    release: release,
    onSuccess: onSuccess,
    onBusinessFailure: onBusinessFailure,
    get: get,
  };
}
