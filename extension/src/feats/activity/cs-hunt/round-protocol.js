/**
 * feats/activity/cs-hunt/round-protocol.js —— 群聊协商组队协议 V6 的纯函数层（零 import，可 node 直测）。
 *
 * 协议真相源：《feat-夺宝奇兵-群聊组队协议.md》（V6：60 秒一轮，前 30s 上报段、后 30s 命令段）。本模块只做「算」：
 *   轮次/阶段归属、R/C 严格解析、UID 无符号比较、组长选举、§6 分组算法、C 报文生成——
 *   所有时间一律用服务器秒（推送 t 或 DataCenter.ServerTime），不读游戏符号、不碰网络。
 *   收发与状态机在 engine-round-chat.js。
 */

/** @type {number} 轮次长度（秒）：60 秒一轮 = 前 30s 上报段、后 30s 命令段（§2，V6 提速：真机实测执行周期 ~127s，空转大头是等偶数分钟对齐） */
export const ROUND_SEC = 60;
/** @type {number} 发言窗上沿（轮内第 2~25 秒发言，25~30 静默缓冲，§2/§9） */
export const SPEAK_DEADLINE_SEC = 25;
/** @type {number} 组长发令的最早秒位（轮内 30+3：给迟到的 R 留 3s 收口窗） */
export const COMMAND_FIRE_SEC = 33;
/** @type {number} 每队人数上限/下限（1 队长 + 1~4 陪跑，§4） */
export const TEAM_MAX = 5;
export const TEAM_MIN = 2;
/**
 * @type {number} 点名计划的组队占用上限（秒，规则 2/3 兜底，用户口径 2026-12-26）：
 *   队长 waitMin=2 分钟到点解散 + 建队/审批/派兵/解散传播的余量。组队期不上报；
 *   已入过队的计划不靠它释放（散队即出队，见 maintainPlan），它只兜「建队始终没成」的挂空计划。
 */
export const PLAN_HOLD_SEC = 300;

/**
 * 计划生命周期维护（规则 2/4，用户口径 2026-12-26 二轮补强）：每拍调用一次，返回维护后的计划。
 *   - 空/待命计划 → null（不占报名资格）；
 *   - 计划对应队已换壳（解散后引擎又建了新房号）→ 立即释放——真机 15975941083442 实证：
 *     散队与重建只隔 2 秒，「等空闲采样」的出口永远抓不到，幽灵队借旧计划反复续命、不再报名；
 *   - 引擎忙（在队/等回城）→ 记 touched 并绑定/核对 teamId；占用到「组队超时」硬顶也释放
 *     （超时是本玩法对报名池的承诺，不能因队没散就无限期占坑）；
 *   - 引擎回到空闲：touched（真正进过队——散队/被踢/主动退/正常跑完都走这个出口）或已到期 → 释放为 null，
 *     下一轮重新报名；未进过队且未到期（建队还没落地）→ 继续保留。
 * @param {object|null} plan {kind:'idle'|'captain'|'helper', touched?:boolean, until?:number, teamId?:string}
 * @param {boolean} idle 引擎 isIdle（无队且不在等散队闸内）
 * @param {number} nowSec 服务器秒（到期比较基准）
 * @param {string} [teamId] 当前队 id（无队传 ''/缺省）
 * @returns {object|null} 维护后的计划（null=释放）
 */
export function maintainPlan(plan, idle, nowSec, teamId) {
  if (!plan || plan.kind === 'idle') return null;
  var tid = teamId != null ? String(teamId) : '';
  if (!idle) {
    plan.touched = true;
    if (tid && plan.teamId && tid !== plan.teamId) return null; // 计划队已被替换（解散后另起新队）
    if (tid && !plan.teamId) plan.teamId = tid;
    if (plan.until != null && nowSec >= plan.until) return null; // 组队超时硬顶
    return plan;
  }
  if (plan.touched || (plan.until != null && nowSec >= plan.until)) return null;
  return plan;
}

/**
 * 面板「组队超时」（分钟）→ 占用秒数（规则 2，用户口径 2026-12-26 追加：时长交给玩家）。
 *   下限 3 = 队长 waitMin(2) + 解散传播，再低会在组队仍有效时提前放回报名池；上限 15 防挂死一轮活动。
 * @param {*} min 面板原值（number/numeric string/空）
 * @returns {number} 占用秒数（非法回默认 PLAN_HOLD_SEC）
 */
export function holdSec(min) {
  var m = Math.round(Number(min));
  if (!(m >= 3)) m = PLAN_HOLD_SEC / 60;
  if (m > 15) m = 15;
  return m * 60;
}

/**
 * 「队员进不去队」失败台账（规则 5，用户口径 2026-12-26）：同一队长累计两次**确定性**进队失败
 *   （7522 业务拒因 / 名单整池反复空手，瞬时拒因 ava_team_tips_011 由发包侧过滤不报）→ 进入限时冷却：
 *   期间拒接该队长的点名（不跟单队死磕，照常自报 R 给别的队长用）；真正进过队即清账（网络抖动不误黑）。
 * 纯状态容器，时钟一律外灌服务器秒（内核零依赖纪律）。
 * @param {number} cooldownSec 冷却时长（秒）
 * @returns {{report: (uid: string, nowSec: number) => boolean, inCooldown: (uid: string, nowSec: number) => boolean, touch: (uid: string|null) => void, any: (nowSec: number) => boolean}}
 */
export function createJoinLedger(cooldownSec) {
  /** @type {Map<string, number>} uid → 已记失败次数（满 2 转冷却） */
  var strikes = new Map();
  /** @type {Map<string, number>} uid → 冷却到期服务器秒 */
  var cool = new Map();
  return {
    /** 记一次确定性失败；第二次触发冷却回 true（次数即清） */
    report: function (uid, nowSec) {
      if (!uid) return false;
      var n = (strikes.get(uid) || 0) + 1;
      if (n < 2) {
        strikes.set(uid, n);
        return false;
      }
      strikes.delete(uid);
      cool.set(uid, nowSec + (cooldownSec || 600));
      return true;
    },
    /** uid 是否仍在冷却（到期惰性清除） */
    inCooldown: function (uid, nowSec) {
      var until = cool.get(uid);
      if (until == null) return false;
      if (nowSec >= until) {
        cool.delete(uid);
        return false;
      }
      return true;
    },
    /** 进队成功：失败次数与冷却一并清账 */
    touch: function (uid) {
      if (uid == null) return;
      strikes.delete(uid);
      cool.delete(uid);
    },
    /** 是否仍有未到期冷却（诊断用；顺带清过期项） */
    any: function (nowSec) {
      var hit = false;
      cool.forEach(function (until, uid) {
        if (nowSec < until) hit = true;
        else cool.delete(uid);
      });
      return hit;
    },
  };
}

/**
 * 从房间名尾部 `#N` 约定解析本房间成队人数（用户口径 2026-12-26 二轮：恰好 N 人满编才成队，不足解散重投）：
 *   「夺宝小分队#3」→ 3；无标记/非法值一律回落 TEAM_MAX(5)（即无名房间也必须 5 人满队）。成队规则属于房间本身，
 *   名字是全组共享状态——选了同一房间就自动同规则，无需逐号配置。
 * @param {*} name 房间显示名
 * @returns {number} 2~TEAM_MAX 的成队人数
 */
export function parseTeamMax(name) {
  var m = String(name || '')
    .trim()
    .match(/#([2-9])\s*$/);
  if (!m) return TEAM_MAX;
  var n = Number(m[1]);
  return n >= TEAM_MIN && n <= TEAM_MAX ? n : TEAM_MAX;
}

/**
 * 服务器秒 → 轮次号（所有节点同算，不需要任何人推进，§2；60 秒一轮）。
 * @param {number} sec 服务器秒
 * @returns {number} 轮次号；sec 非法回 -1
 */
export function roundOf(sec) {
  return sec > 0 ? Math.floor(sec / ROUND_SEC) : -1;
}

/**
 * 一条消息按推送服务器时间 t 的归属判定（§2「消息归属判定」）：
 *   t 与当前轮同号且 30 秒段奇偶匹配消息种别才算有效（偶数段=上报、奇数段=命令）；旧轮/串窗一律丢弃。
 * @param {number} tSec 推送携带的服务器秒（msg.t）
 * @param {number} curRound 本地算出的当前轮次号
 * @param {'r'|'c'} kind 消息种别
 * @returns {boolean} true=归属本轮且阶段匹配，可入表
 */
export function belongsTo(tSec, curRound, kind) {
  if (!(tSec > 0) || !(curRound >= 0)) return false;
  if (Math.floor(tSec / ROUND_SEC) !== curRound) return false;
  var segmentParity = Math.floor(tSec / (ROUND_SEC / 2)) % 2;
  return kind === 'r' ? segmentParity === 0 : segmentParity === 1;
}

/**
 * 轮内秒位（0~59），用于窗口判断；非法回 -1。
 * @param {number} sec 服务器秒
 * @returns {number}
 */
export function secInRound(sec) {
  return sec > 0 ? sec % ROUND_SEC : -1;
}

/**
 * UID 无符号整数比较（协议 §4：不按字符串字典序）。15 位十进制已贴 2^53 边缘，走 BigInt 保真。
 * @param {string|number} a
 * @param {string|number} b
 * @returns {number} a<b 负 / a>b 正 / 等 0
 */
export function cmpUid(a, b) {
  var x = BigInt(String(a));
  var y = BigInt(String(b));
  return x < y ? -1 : x > y ? 1 : 0;
}

/** @type {RegExp} UID 段：1~20 位十进制 */
const UID_RE = /^\d{1,20}$/;
/** @type {RegExp} 计数段：0~9 位十进制（票数/信标数） */
const CNT_RE = /^\d{1,9}$/;

/**
 * 严格解析 R 行 `<round>,r,<票数>,<信标数>`（§4：不符合格式的普通聊天消息直接忽略）。
 * @param {string} text 消息原文
 * @returns {{kind:'r', round:number, votes:number, beacons:number}|null}
 */
export function parseR(text) {
  if (typeof text !== 'string') return null;
  var p = text.trim().split(',');
  if (p.length !== 4 || !/^\d{1,12}$/.test(p[0]) || p[1] !== 'r') return null;
  if (!CNT_RE.test(p[2]) || !CNT_RE.test(p[3])) return null;
  return { kind: 'r', round: Number(p[0]), votes: Number(p[2]), beacons: Number(p[3]) };
}

/**
 * 严格解析 C 行 `<round>,c,<队长UID>,<陪跑UID>,...`（2~teamMax 人：1 队长 + 1~teamMax-1 陪跑）。
 *   teamMax 由房间名 `#N` 约定得出（parseTeamMax），超限名单视为不符合本房规则整行丢弃。
 * @param {string} text 消息原文
 * @param {number} [teamMax] 每队人数上限（缺省 TEAM_MAX=5）
 * @returns {{kind:'c', round:number, captain:string, helpers:string[]}|null}
 */
export function parseC(text, teamMax) {
  if (typeof text !== 'string') return null;
  var tm = teamMax >= TEAM_MIN && teamMax <= TEAM_MAX ? teamMax : TEAM_MAX;
  var p = text.trim().split(',');
  if (p.length < 3 || p.length > 2 + tm) return null;
  if (!/^\d{1,12}$/.test(p[0]) || p[1] !== 'c') return null;
  for (var i = 2; i < p.length; i++) if (!UID_RE.test(p[i])) return null;
  var captain = p[2];
  var helpers = p.slice(3);
  if (helpers.length < 1 || helpers.length > tm - 1) return null;
  if (helpers.indexOf(captain) >= 0) return null;
  if (new Set(helpers).size !== helpers.length) return null;
  return { kind: 'c', round: Number(p[0]), captain: captain, helpers: helpers };
}

/**
 * 组长选举（§5）：本轮发言表中 UID 最小的发言者（含陪跑身份者——只影响能否当队长，不影响当选组长）。
 * @param {string[]} uids 发言者 UID 列表（已去重）
 * @returns {string|null} 组长 UID；无人回 null
 */
export function electLeader(uids) {
  var best = null;
  for (var i = 0; i < (uids || []).length; i++) {
    var u = String(uids[i] || '');
    if (!u) continue;
    if (best === null || cmpUid(u, best) < 0) best = u;
  }
  return best;
}

/**
 * §6 分组算法（严格满编，用户口径 2026-12-26 二轮：房间 `#N`=恰好 N 人成队，少则不组）：
 *   模式：任一发言者票数>0 → 次数模式（队长候选=有票者）；全员票数=0 且有人信标>0 → 信标模式；否则不组队。
 *   排序：次数=票数降序→UID 升序；信标=信标数降序→UID 升序。
 *   队伍数 T = min(候选数, floor(K/N))——只组恰好 N 人的满队；不足 N 的余数不入任何队，本轮待命下一轮重投。
 *   队长=候选排序前 T 名；每队陪跑 N-1 人按排序轮转分配。
 * @param {Array<{uid:string, votes:number, beacons:number}>} reports 本轮发言表（uid 唯一）
 * @param {number} [teamMax] 每队成队人数（房间名 `#N` 约定，缺省 TEAM_MAX=5 即必须 5 人满队；越界回 5）
 * @returns {{mode:'count'|'beacon'|null, teams:Array<{captain:string, helpers:string[]}>, standby:string[]}}
 */
export function planTeams(reports, teamMax) {
  var tm = teamMax >= TEAM_MIN && teamMax <= TEAM_MAX ? teamMax : TEAM_MAX;
  var out = { mode: null, teams: [], standby: [] };
  var arr = (reports || []).filter(function (r) {
    return r && r.uid;
  });
  if (arr.length < 2) return out; // §5：发言者少于 2 人不产生 C
  var anyVotes = arr.some(function (r) {
    return r.votes > 0;
  });
  var anyBeacons = arr.some(function (r) {
    return r.beacons > 0;
  });
  var mode = anyVotes ? 'count' : anyBeacons ? 'beacon' : null;
  if (!mode) return out;
  out.mode = mode;
  var key = function (r) {
    return mode === 'count' ? r.votes : r.beacons;
  };
  var sorted = arr.slice().sort(function (a, b) {
    var d = key(b) - key(a);
    return d !== 0 ? d : cmpUid(a.uid, b.uid);
  });
  var candidates = sorted.filter(function (r) {
    return key(r) > 0;
  });
  // 严格满编：不足一整队的余数不组（K=4、N=5 → 0 队，全员下一轮重投）
  var T = Math.min(candidates.length, Math.floor(sorted.length / tm));
  if (T < 1) {
    out.standby = sorted.map(function (r) {
      return r.uid;
    });
    out.mode = null; // 不足一整队不产生 C（与「无队则 mode 归 null」同口径）
    return out;
  }
  var inUse = sorted.slice(0, T * tm);
  out.standby = sorted.slice(T * tm).map(function (r) {
    return r.uid;
  });
  var captains = candidates.slice(0, T);
  var capSet = new Set(
    captains.map(function (c) {
      return c.uid;
    }),
  );
  var teams = captains.map(function (c) {
    return { captain: c.uid, helpers: [], size: tm };
  });
  var helperOrder = inUse
    .filter(function (r) {
      return !capSet.has(r.uid);
    })
    .map(function (r) {
      return r.uid;
    });
  // 轮流进「当前人数最少（并列取队序靠前）」的队：每队恰好 tm-1 名陪跑，确定性分配
  for (var hi = 0; hi < helperOrder.length; hi++) {
    var pick = -1;
    for (var ti = 0; ti < teams.length; ti++) {
      if (teams[ti].helpers.length >= tm - 1) continue;
      if (pick === -1 || teams[ti].helpers.length < teams[pick].helpers.length) pick = ti;
    }
    if (pick === -1) {
      out.standby.push(helperOrder[hi]);
      continue;
    }
    teams[pick].helpers.push(helperOrder[hi]);
  }
  out.teams = teams
    .filter(function (t) {
      return t.helpers.length === tm - 1; // 满编闸：任何一支不满 N 人的队都不发
    })
    .map(function (t) {
      return { captain: t.captain, helpers: t.helpers };
    });
  if (!out.teams.length) out.mode = null;
  return out;
}

/**
 * 生成一轮的 C 报文序列（一队一条，§4）。
 * @param {number} round 轮次号
 * @param {Array<{captain:string, helpers:string[]}>} teams planTeams 产物
 * @returns {string[]}
 */
export function buildCMessages(round, teams) {
  return (teams || []).map(function (t) {
    return round + ',c,' + [t.captain].concat(t.helpers).join(',');
  });
}
