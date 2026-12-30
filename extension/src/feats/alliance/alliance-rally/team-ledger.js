/**
 * alliance/alliance-rally · 集结队伍上限账本
 *
 * 口径：同时参与集结的队伍 = 本人 marchType ∈ {8 普通集结主行军, 9 加入集结行军, 10 超级集结主行军}，
 *   且状态不是 RETURNING(3) / ARRIVED_HOME(4) 的行军；返程/到家即释放名额。
 *
 * 数据来源：
 *   ① seed(list)：march.list({cache:true, probe:true}) 权威快照全量播种/对账（清幽灵）；
 *   ② ingest(m)：run() 订阅 10019 推送、1204 成功响应里的 marchInfo 实时入账；
 *   ③ tryReserve/release/commit：发送前原子预占名额，发完释放或转正为正式条目，堵住并发窗口。
 *
 * 上限 0 = 不限（tryReserve 仍发不放行的票据，便于调用方统一走 commit/release）。
 * 是否放行只看 active + reserved 与 limit；调小上限不撤回已出发队伍，仅挡后续加入。
 * 本模块只维护内存账本与对账节流状态，不直接发包（856 由 feat 调 march.list 发起）。
 */

/** @type {Object<number,boolean>} 计入集结队伍的 marchType：8 普通集结 / 9 加入集结 / 10 超级集结 */
const RALLY_MARCH_TYPES = { 8: true, 9: true, 10: true };
/** @type {number} MarchState.RETURNING：返程即释放名额 */
const STATE_RETURNING = 3;
/** @type {number} MarchState.ARRIVED_HOME：到家释放名额 */
const STATE_ARRIVED_HOME = 4;

/** @type {number} 权威对账最小间隔（ms）：仅在上限已满且持续有推送时触发最多一次 856 */
export const RECONCILE_INTERVAL_MS = 120000;

/**
 * 上限归一：非数字 / 负数 / 0 → 0（不限），其余向下取整。
 * @param {*} limit 面板/配置值
 * @returns {number}
 */
function normalizeLimit(limit) {
  var n = Number(limit);
  if (!isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

/**
 * 是否集结队伍类行军。
 * @param {object} m 解码后的 March（或带 type/marchType 的对象）
 * @returns {boolean}
 */
function isRallyMarch(m) {
  if (!m || typeof m !== 'object') return false;
  var type = Number(m.type != null ? m.type : m.marchType);
  return !!RALLY_MARCH_TYPES[type];
}

/**
 * 取行军 id（统一字符串，避免 Int64 精度差）。
 * @param {object} m 行军条目
 * @returns {string}
 */
function idOf(m) {
  var id = m.id != null ? m.id : m.marchId;
  return id != null && id !== '' ? String(id) : '';
}

/**
 * 取行军状态数值。
 * @param {object} m 行军条目
 * @returns {number}
 */
function stateOf(m) {
  var s = m.state != null ? m.state : m.marchState;
  return Number(s) | 0;
}

/**
 * 取行军类型数值。
 * @param {object} m 行军条目
 * @returns {number}
 */
function typeOf(m) {
  return Number(m.type != null ? m.type : m.marchType) | 0;
}

/**
 * 创建集结队伍上限账本。
 * @param {{now?:function():number, reconcileIntervalMs?:number}} [opts] 测试注入项
 * @returns {object} 账本方法集
 */
export function createTeamLedger(opts) {
  var o = opts || {};
  var nowFn = typeof o.now === 'function' ? o.now : Date.now;
  var intervalMs =
    Number(o.reconcileIntervalMs) > 0 ? Number(o.reconcileIntervalMs) : RECONCILE_INTERVAL_MS;

  /** @type {Map<string,{type:number,state:number}>} 当前占位的集结队伍（id → 类型/状态） */
  var entries = new Map();
  /** @type {number} 已预占但尚未拿到响应的名额数（发送并发窗口） */
  var reserved = 0;
  /** @type {boolean} 权威读是否在飞（单飞） */
  var authInFlight = false;
  /** @type {number} 上次发起权威读的本地时刻（ms；失败也推进，用于对账节流） */
  var lastAuthAt = 0;
  /** @type {boolean} 是否成功播种过权威快照 */
  var seeded = false;

  /**
   * 用权威快照全量替换账本（自动清幽灵；只计集结类型且非返程/到家）。
   * @param {object[]} list march.list() 返回的 March[]
   */
  function seed(list) {
    entries.clear();
    if (Array.isArray(list)) {
      for (var i = 0; i < list.length; i++) {
        var m = list[i];
        if (!m || !isRallyMarch(m)) continue;
        var id = idOf(m);
        if (!id) continue;
        var state = stateOf(m);
        if (state === STATE_RETURNING || state === STATE_ARRIVED_HOME) continue;
        entries.set(id, { type: typeOf(m), state: state });
      }
    }
    seeded = true;
  }

  /**
   * 实时入账一条行军状态：返程/到家删除，其余 upsert；非集结类型忽略。
   * @param {object} m march.decode() 产出的 March
   * @returns {boolean} 账本是否发生变化
   */
  function ingest(m) {
    if (!m || !isRallyMarch(m)) return false;
    var id = idOf(m);
    if (!id) return false;
    var state = stateOf(m);
    if (state === STATE_RETURNING || state === STATE_ARRIVED_HOME) {
      return entries.delete(id);
    }
    var type = typeOf(m);
    var prev = entries.get(id);
    if (prev && prev.type === type && prev.state === state) return false;
    entries.set(id, { type: type, state: state });
    return true;
  }

  /**
   * 当前占位队伍数（权威/推送维护）。
   * @returns {number}
   */
  function activeCount() {
    return entries.size;
  }

  /**
   * 当前预占名额数（在飞发送）。
   * @returns {number}
   */
  function reservedCount() {
    return reserved;
  }

  /**
   * 当前总占用 = 占位队伍 + 预占。
   * @returns {number}
   */
  function total() {
    return entries.size + reserved;
  }

  /**
   * 是否还能再参与一支集结（limit<=0 恒 true）。
   * @param {number} limit 上限
   * @returns {boolean}
   */
  function canAccept(limit) {
    var n = normalizeLimit(limit);
    return n <= 0 || entries.size + reserved < n;
  }

  /**
   * 发送前原子预占：上限已满返回 null；limit<=0 或有余量返回票据（同一时刻并发调用只有一个能拿到最后一个名额）。
   * @param {number} limit 上限
   * @returns {{counted:boolean, active:boolean}|null}
   */
  function tryReserve(limit) {
    var n = normalizeLimit(limit);
    if (n > 0 && entries.size + reserved >= n) return null;
    var counted = n > 0;
    if (counted) reserved++;
    return { counted: counted, active: true };
  }

  /**
   * 释放预占（幂等；未计数票据/已释放票据不重复扣减）。
   * @param {{counted:boolean, active:boolean}|null} ticket tryReserve 返回的票据
   * @returns {boolean} 本次是否实际释放
   */
  function releaseReservation(ticket) {
    if (!ticket || !ticket.active) return false;
    ticket.active = false;
    if (ticket.counted) reserved = Math.max(0, reserved - 1);
    return true;
  }

  /**
   * 发送成功结算：先释放预占，再如果响应带回 marchInfo 则立即入账（与后续 10019 幂等）。
   * @param {{counted:boolean, active:boolean}|null} ticket 预占票据
   * @param {object|null} marchEntry 1204 响应解码出的 March（可为 null）
   */
  function commitReservation(ticket, marchEntry) {
    if (!ticket || !ticket.active) return;
    releaseReservation(ticket);
    if (marchEntry) ingest(marchEntry);
  }

  /**
   * 开始一次权威读（单飞 + 节流）：force=true 用于 run()/上限启用时播种；false 用于满额时的 120 秒对账。
   * 返回 true 才应去发 856，并在落定后调 endAuth。
   * @param {boolean} force 是否绕过对账间隔
   * @returns {boolean}
   */
  function beginAuth(force) {
    if (authInFlight) return false;
    var now = nowFn();
    if (!force && lastAuthAt > 0 && now - lastAuthAt < intervalMs) return false;
    authInFlight = true;
    lastAuthAt = now;
    return true;
  }

  /**
   * 结束权威读：成功则 seed 全量替换并标记已播种；失败保留原账本（fail-open 由调用方按 canAccept 自然放行）。
   * @param {boolean} ok 权威读是否成功（probe.ok）
   * @param {object[]} [list] 成功时的 March[]
   * @returns {boolean} 是否成功应用
   */
  function endAuth(ok, list) {
    authInFlight = false;
    if (!ok || !Array.isArray(list)) return false;
    seed(list);
    return true;
  }

  /**
   * 是否成功播种过。
   * @returns {boolean}
   */
  function isSeeded() {
    return seeded;
  }

  /**
   * 某条行军是否在账本内（诊断/测试）。
   * @param {string|number} id 行军 id
   * @returns {boolean}
   */
  function has(id) {
    return entries.has(String(id));
  }

  return {
    seed: seed,
    ingest: ingest,
    activeCount: activeCount,
    reservedCount: reservedCount,
    total: total,
    canAccept: canAccept,
    tryReserve: tryReserve,
    releaseReservation: releaseReservation,
    commitReservation: commitReservation,
    beginAuth: beginAuth,
    endAuth: endAuth,
    isSeeded: isSeeded,
    has: has,
  };
}
