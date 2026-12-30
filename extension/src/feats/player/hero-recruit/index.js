/**
 * 英雄招募每日免费领取和自动用券（reactor 说明书形态，直发不碰 UI）
 *
 * 玩法：每个游戏日内，普通招募按「当日剩余免费次数」、高级招募按「免费冷却到点」、技能研究按
 *   「当日已用次数 < 每日上限」判断是否可免费单抽，循环领取，不花钻石或招募券。
 *   免费与用券独立配置；用券默认关闭，仅以单抽消耗对应招募券，始终 useDiamond:false。
 *
 * 协议（报文实证 dashcam rec/11819197501063/dashcam-rec-20261204T181949-英雄招募.ndjson）：
 *   861 HERO_GET_DATA，V1 send（dir=req:send），请求体恒 {} → 应答（JSON）携全部免费态字段；
 *   862 HERO_RECRUIT，V1 send，请求体 {extractId,num:1,useDiamond:false,isFree:true,useHaveNum:false}
 *     → 应答 {rewards:[…]}；录制里 extractId=4(技能)/2(高级)/1(普通) 各领一次全部成功。
 *   池号 extractId：普通=1、高级=2、技能研究=4（doRecruit 第一参，即 EXTRACT 表主键）。
 *   发包池号非裸池号：游戏客户端 heroRecruit 发 UserData.getHeroPickConfig(池号)——该区若收到
 *     10921 PUSH_HERO_PICK_CONFIG 特殊池替换（实证 4402 区 1→111/2→121/4→131，itemId 不变），
 *     裸池号被服务器判 system_131823「数据错误」；本 feat 发前现读映射（pickSendId），无替换区原样。
 *   客户端限频：MsgIdSettings 对 862 配 cdTime=200ms，同命令连发不足间隔 NET.send 直接返回 false
 *     （4402 区实录 35ms 连发全被拦）；claimOnce 统一按 RECRUIT_SEND_GAP_MS  pacing。
 *
 * 可领判据（逐字复刻游戏 HeroController.doRecruit 的 r=免费可用 分支，num=1 口径）：
 *   普通(1/200)：hero1FreeTodayNum>0 && hero1FreeEndTime<ServerTime；
 *   高级(2)：hero2FreeEndTime<ServerTime；
 *   技能(4)：DATACONFIG["20009"].value - heroSkillFreeTodayNum>0 && heroSkillFreeEndTime<ServerTime。
 *   三个 EndTime 均为 epoch 秒（客户端 `_heroSkillFreeEndTime=getProperty(e,…)` 直接与 ServerTime 比较，
 *   无 ×1000）。录制实证（rec/11981629951662，11-11 连领）：每领一次该池服务器把 EndTime 推到
 *   now+300s（普通/技能 5 分钟冷却）、now+86400s（高级）；无冷却时为哨兵 300（远小于 epoch，恒判已过点）。
 *
 * 「关闭领取界面」：本 feat 经 pocketcc.net 直发，target=null、不带游戏 per-request 回调，
 *   游戏不会打开招募面板 / 结果弹窗（弹窗由打开面板那次请求的回调触发，我们没走那条路），
 *   因此无需额外关窗；这是最干净的合规路径（只读 + 发包，不 OpenUI、不改写游戏本地数据）。
 *
 * 调度（A 族 createCycle，全本地可重放读 + 每拍先查 861 再领）：
 *   - 每轮先 861 现读权威免费态（服务端为准，手动领/冷却回写都自然反映），据此排空；
 *     现读后即 pokePanel，把含冷却态的快照刷进面板，不因「无领可排」的轮次停在旧快照；
 *   - 本轮领到/被拒 → CLAIM_GAP_MS 短间隔再读续领（旧快照可能已过时，以新 861 认冷却）；
 *     领取成功后先再现读一次 861 取「领后权威态」刷新状态行，再排下一拍；
 *   - 无可领 → 睡到「三池冷却到点」与「本地日界」最早者：普通/技能每次领取后 5 分钟冷却，
 *     余量未用完时按各自 EndTime 逐拍唤醒（当日 5 次 / 上限内逐次领完），高级 24h，日界兜底；
 *     某池仍有额度却读不到未来冷却点（epoch 缺失/漂移）→ IDLE 巡检兜底，绝不睡成整天空转；
 *   - 861 读不到（数据未就绪 / 被拒）→ IDLE 巡检；连续被拒 3 次 → 退 IDLE×2；
 *     861 在途（含玩家手点开招募面板时游戏自发）→ BUSY_RETRY_MS 短重试，不与读取失败同待遇。
 *   不行军不参战，offInCombat:false（领免费是商店侧动作，战斗语义无需下线）。
 *
 * 已知边界：技能研究每日上限取 DATACONFIG["20009"]；若该配置缺读（cap=0）则技能池判「不可判定」不自动领
 *   （宁可不领，绝不误发），其余两池不受影响。免费仅覆盖普通/高级/技能研究，PK 池/优先池不领。
 *   高级用券只按 861 的 hero2Today 判断，含手动用券；其余池保留按账号和游戏日的本地记录。
 */
import { CODE_NOT_SENT, rejectText, safeParse, sleep, todayStr } from '../../../core/util.js';
import { createLog } from '../../../core/log.js';
import { gameData, gameConf } from '../../../core/game-api.js';
import { userData } from '../../../core/acl-engine.js';
import { reactor } from '../../../core/reactor.js';
import { createCycle } from '../../../core/cycle.js';
import { bus, EVT } from '../../../core/bus.js';
import { storage } from '../../../core/storage.js';
import {
  CMD_HERO_GET_DATA,
  CMD_HERO_RECRUIT,
  EXTRACT_NORMAL,
  EXTRACT_ADVANCED,
  EXTRACT_SKILL,
  CONFIG_SKILL_FREE_CAP,
  SUPPORTED_EXTRACTS,
} from './constants.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=HERO-RECRUIT） */
const log = createLog('HERO-RECRUIT');

/** @type {number} 本轮领到后的续领短间隔（毫秒）：留给服务端回写今日剩余，再现读排空 */
const CLAIM_GAP_MS = 1000 * 5;

/** @type {number} 数据未就绪 / 无可领兜底时的巡检间隔（毫秒） */
const IDLE_TICK_MS = 1000 * 60 * 15;

/** @type {number} 861 在途时的短重试间隔（毫秒）：等在手请求收尾，不当作数据未就绪大睡 */
const BUSY_RETRY_MS = 1000 * 30;

/** @type {number} 池冷却到点后额外缓冲（毫秒），避开服务器结算时序 */
const COOLDOWN_BUFFER_MS = 1000 * 20;

/** @type {number} 相邻两次 862 发包最小间隔（毫秒）：游戏 MsgIdSettings 对 862 配 cdTime=200，
 *   同命令间隔不足时 NetMgr.send 直接返回 false（报文不上线），4402 区实录实证 35ms 连发全被拦 */
const RECRUIT_SEND_GAP_MS = 260;

/** @type {number} 日切唤醒缓冲（毫秒），对齐矿洞/每日补给的日界留白口径 */
const DAY_ROLL_BUFFER_MS = 1000 * 60 * 5;

/** @type {number} 普通招募每日免费总次数（hero1FreeTodayNum 满值口径；竞品 doRecruit 以 M==5 判满，实证 5 次/日） */
const NORMAL_FREE_DAILY = 5;

/** @type {number} 单睡上界（毫秒）：长冷却/长日界切成多拍，每拍只做一次 861 权威复核（读接口、零写操作），防超长定时器漂移 */
const WAIT_CAP_MS = IDLE_TICK_MS * 8;

/** @type {number} 用券未决标记的存活上限（毫秒）：超过即视为应答丢失，按券库存复核，避免一次失败锁死一整天 */
const PENDING_TTL_MS = 1000 * 60 * 5;

/** @type {object|null} 网络底座（promise 封装 pocketcc.net） */
var net = null;

/** @type {object|null} reactor 上下文；alive() 反映运行态 */
var ctxRef = null;

/** @type {{normal:boolean,advanced:boolean,skill:boolean}} 运行态模块配置（configure 灌入 toModuleCfg 产物） */
var mcfg = { normal: true, advanced: true, skill: true };

/** @type {number} 连续被服务器拒绝次数，达阈值后退巡检；任一成功即清零 */
var rejectStreak = 0;

/** @type {Object<number,number>} 各池连续被服务器拒绝次数（key=extractId），仅用于日志降噪；任一成功即清该池计数 */
var rejectByPool = {};

/** @type {number} 单池连拒超过此数后，被拒日志降为 debug（不再 info 刷屏；排程不靠它，冷却 epoch 已精确唤醒） */
const REJECT_LOG_ESCALATE = 3;

/** @type {{day:string,n:number}} 本游戏日累计成功领取数（内存态，仅面板反馈，跨 reload 清零） */
var claimed = { day: '', n: 0 };

/** @type {object|null} 最近一次 861 应答解析结果（供面板只读行现算，零额外发包） */
var lastInfo = null;

/** @type {number} 轮次序号：判断 lastInfo 是否本拍现读，跨拍旧快照不作为扣券依据 */
var cycleSeq = 0;

/** @type {number} lastInfo 所属轮次；与 cycleSeq 不一致即视为过期 */
var infoSeq = -1;
let infoDay = null;

/**
 * 功能是否仍在运行（cycle 与在飞流程的存活判定）
 * @returns {boolean}
 */
function aliveFn() {
  return !!ctxRef && ctxRef.alive() && (freeEnabled() || !!mcfg.tickets);
}

/** 面板只读行就地重算（不带 rebuild；面板关着时早退，零开销，口径同 mine-cave pokePanel） */
function pokePanel() {
  bus.emit(EVT.UI_REFRESH);
}

// ── 纯判据（无副作用，可单测；now=服务器秒、cap=技能每日上限）─────────────
/**
 * 数值安全取（缺字段/NaN → 0）。
 * @param {*} v 原值
 * @returns {number}
 */
function num(v) {
  var n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * 向下取整并夹进 [lo, hi]（NaN 按 lo 处理）。
 * @param {*} v
 * @param {number} lo
 * @param {number} hi
 * @returns {number}
 */
function clampInt(v, lo, hi) {
  var n = Math.floor(num(v));
  return n < lo ? lo : n > hi ? hi : n;
}

/**
 * 面板原始配置 → 归一化运行时配置（toModuleCfg 产出；configure 只整体赋值、绝不二次归一）。
 * 三池默认开（缺键/非法回落 true，与 defaults 一致）；enabled 由 registry 追加、此处不读。
 * @param {object} [raw] 面板 cfg
 * @returns {{normal:boolean,advanced:boolean,skill:boolean}}
 */
function normalize(raw) {
  var c = raw || {};
  const free = c.claimFree !== false;
  const cfg = {
    normal: free && c.normal !== false,
    advanced: free && c.advanced !== false,
    skill: free && c.skill !== false,
  };
  // 旧 allowTickets 只是预设，不代表用户已授权实际消耗招募券。
  if (c.autoUseTickets === true) {
    const targets = Object.fromEntries(ticketPools.map(([key]) => [key, ticketCount(c[key])]));
    const week =
      c.advancedWeekEnabled === true
        ? advancedWeek.map(([key, , count]) => ticketCount(c[key] ?? count))
        : null;
    if (week) targets.advancedTickets = 0;
    if (Object.values(targets).some(Boolean) || week?.some(Boolean))
      cfg.tickets = { targets, week };
  }
  return cfg;
}

/**
 * 组装一次招募单抽；免费与用券只切换 isFree，禁止钻石代付。
 * @param {number} extractId 池号
 * @param {boolean} [isFree=true] 是否免费
 * @returns {{extractId:number,num:number,useDiamond:boolean,isFree:boolean,useHaveNum:boolean}}
 */
function recruitBody(extractId, isFree = true) {
  return {
    extractId: extractId,
    num: 1,
    useDiamond: false,
    isFree: isFree,
    useHaveNum: false,
  };
}

/**
 * 普通招募有免费：当日剩余次数>0 且（复刻游戏）免费时刻已过。
 * @param {object} d 861 应答
 * @param {number} now 服务器秒
 * @returns {boolean}
 */
function normalReady(d, now) {
  return num(d.hero1FreeTodayNum) > 0 && num(d.hero1FreeEndTime) < now;
}

/**
 * 高级招募有免费：hero2FreeEndTime（epoch 秒）落在过去 → 冷却已过。
 * 要求 >0：缺字段/0 视作不可判定，宁可不领。
 * @param {object} d 861 应答
 * @param {number} now 服务器秒
 * @returns {boolean}
 */
function advancedReady(d, now) {
  var v = num(d.hero2FreeEndTime);
  return v > 0 && v < now;
}

/**
 * 技能研究有免费：cap>0 且 今日已用 < 上限 且（复刻游戏）免费时刻已过。
 * @param {object} d 861 应答
 * @param {number} now 服务器秒
 * @param {number} cap DATACONFIG 20009 每日上限
 * @returns {boolean}
 */
function skillReady(d, now, cap) {
  return cap > 0 && num(d.heroSkillFreeTodayNum) < cap && num(d.heroSkillFreeEndTime) < now;
}

/**
 * 池行为表：extractId → 面板开关键/标签/可领判据。遍历顺序走 constants 的 SUPPORTED_EXTRACTS，
 * 单点维护池覆盖集，避免「加池只补常量忘加判据」或两处顺序漂移。
 * @type {Object<number, {key:string, label:string, ready:function(object, number, number):boolean}>}
 */
const POOL_BEHAVIOR = {
  [EXTRACT_NORMAL]: { key: 'normal', label: '普通', ready: normalReady },
  [EXTRACT_ADVANCED]: { key: 'advanced', label: '高级', ready: advancedReady },
  [EXTRACT_SKILL]: { key: 'skill', label: '技能研究', ready: skillReady },
};

/**
 * 明日 0 点 epoch 秒（服务器时钟按本地日历取整）；高级「今日已领」判据的日界锚。
 * @returns {number}
 */
function nextDayStartSec() {
  var d = new Date(gameData.serverTime() * 1000);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime() / 1000;
}

/**
 * 今日「已领/应领」额度文案（纯函数，单测直驱）。
 *   应领 = 普通 NORMAL_FREE_DAILY + 技能 cap + 高级 1（冷却制一天至多一次）；只计启用中的池。
 *   已领 = 普通 (满值-剩余) + 技能已用 + 高级（下次免费时刻落在明日 0 点后 ⇒ 今日的 1 次已用掉）。
 *   快照未到 / 技能上限缺读 → '—'（不拿 0 冒充进度）。
 * @param {object} d 861 应答
 * @param {number} cap 技能每日上限（DATACONFIG 20009）
 * @param {number} nextDaySec 明日 0 点 epoch 秒
 * @param {{normal:boolean, advanced:boolean, skill:boolean}} enabled 启用中的池
 * @returns {string}
 */
export function claimQuota(d, cap, nextDaySec, enabled) {
  if (!d) return '—';
  if (enabled.skill && cap <= 0) return '—'; // 技能上限读不到：分母不可信，整行不出数
  var total = 0;
  var done = 0;
  if (enabled.normal) {
    total += NORMAL_FREE_DAILY;
    done += clampInt(NORMAL_FREE_DAILY - num(d.hero1FreeTodayNum), 0, NORMAL_FREE_DAILY);
  }
  if (enabled.skill) {
    total += cap;
    done += clampInt(num(d.heroSkillFreeTodayNum), 0, cap);
  }
  if (enabled.advanced) {
    total += 1;
    var end = num(d.hero2FreeEndTime);
    if (end > 0 && end >= nextDaySec) done += 1; // 冷却推到明日的免费：今日的 1 次已用
  }
  return '已领 ' + done + '/' + total;
}

/**
 * 据模块配置 + 权威免费态，按 SUPPORTED_EXTRACTS 顺序列出本轮该领的池（已开且判可领）。
 * @param {{normal:boolean, advanced:boolean, skill:boolean}} cfg 模块配置
 * @param {object} d 861 应答
 * @param {number} now 服务器秒
 * @param {number} cap 技能每日上限
 * @returns {Array<{extractId:number,label:string}>}
 */
function planPools(cfg, d, now, cap) {
  var out = [];
  if (!d) return out;
  SUPPORTED_EXTRACTS.forEach(function (id) {
    var def = POOL_BEHAVIOR[id];
    if (def && cfg[def.key] && def.ready(d, now, cap))
      out.push({ extractId: id, label: def.label });
  });
  return out;
}

/**
 * 指定池的冷却剩余毫秒（供择时；无冷却/不可判定/余量已领完 → 0 不参与）。
 *   录制实证：每次领取后服务器把该池 EndTime 推到 now+300s（普通/技能）或 now+86400s（高级）。
 *   normal 还要求当日剩余次数>0、skill 要求已用<上限——余量领完只等日界，不再空醒。
 * @param {object} d 861 应答
 * @param {number} now 服务器秒
 * @param {number} cap 技能每日上限
 * @param {'normal'|'advanced'|'skill'} key 池键
 * @returns {number} 毫秒
 */
function poolCooldownMs(d, now, cap, key) {
  var v;
  if (key === 'normal') {
    if (num(d && d.hero1FreeTodayNum) <= 0) return 0;
    v = num(d.hero1FreeEndTime);
  } else if (key === 'skill') {
    if (cap <= 0 || num(d && d.heroSkillFreeTodayNum) >= cap) return 0;
    v = num(d.heroSkillFreeEndTime);
  } else {
    v = num(d && d.hero2FreeEndTime);
  }
  return v > now ? (v - now) * 1000 + COOLDOWN_BUFFER_MS : 0;
}

/**
 * 是否「已开池仍有今日额度，却读不到未来冷却点」（epoch 缺失/0/漂移）→ 须 IDLE 巡检兜底而非长睡。
 * 高级不在此列：到点即领、无次数列，缺数据交由日界重读自然反映。
 * 仅在 idleDelay 无任何冷却候选时调用：此时仍有额度 ⇒ 该池 epoch 必不在未来，属缺读。
 * @param {{normal:boolean,advanced:boolean,skill:boolean}} cfg 模块配置
 * @param {object} d 861 应答
 * @param {number} cap 技能每日上限
 * @returns {boolean}
 */
function hasQuotaButNoEpoch(cfg, d, cap) {
  if (!d) return false;
  if (cfg.normal && num(d.hero1FreeTodayNum) > 0) return true;
  if (cfg.skill && cap > 0 && num(d.heroSkillFreeTodayNum) < cap) return true;
  return false;
}

/**
 * 睡到下一个日界 + 缓冲（普通/技能的日切重置点）；封顶 26h 防时钟异常超睡。
 *   与 claimed.day（todayStr(serverTime)）、nextDayStartSec 同锚：服务器时钟按本地日历取整，
 *   不读本地墙钟——本机时钟偏差时三者不会错位。
 * @returns {number} 毫秒
 */
function dayRollDelay() {
  var now = gameData.serverTime() * 1000;
  var d = new Date(now);
  var next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0);
  var ms = next.getTime() - now + DAY_ROLL_BUFFER_MS;
  return Math.min(Math.max(ms, IDLE_TICK_MS), 1000 * 60 * 60 * 26);
}

/**
 * 无可领时的择时：取「三池冷却到点」与「本地日界」最早者，封顶 WAIT_CAP_MS（纯本地读零发包）。
 *   普通/技能余量未用完时按各自 EndTime 唤醒（≈5min/次逐拍领完），高级按 24h 冷却，日界兜底重置；
 *   读不到任何未来冷却点但仍有额度的池（epoch 缺失/漂移）→ IDLE 巡检兜底，不睡成整天空转。
 * @param {{normal:boolean,advanced:boolean,skill:boolean}} cfg 模块配置
 * @param {object} d 861 应答
 * @param {number} now 服务器秒
 * @param {number} cap 技能每日上限
 * @returns {number} 毫秒
 */
function idleDelay(cfg, d, now, cap) {
  var cands = [];
  ['normal', 'advanced', 'skill'].forEach(function (key) {
    if (!cfg[key]) return;
    var cd = poolCooldownMs(d, now, cap, key);
    if (cd > 0) cands.push(cd);
  });
  if (cands.length) {
    cands.push(dayRollDelay());
    return Math.min(Math.min.apply(null, cands), WAIT_CAP_MS);
  }
  var probe = hasQuotaButNoEpoch(cfg, d, cap) ? IDLE_TICK_MS : dayRollDelay();
  return Math.min(probe, WAIT_CAP_MS);
}

// ── 配置读 ────────────────────────────────────────────────────────────
/**
 * 读技能研究每日免费上限（DATACONFIG["20009"]，兼容 "N"/"N|…" 串）；缺读返 0（判不可判定，不领）。
 * @returns {number}
 */
function readSkillCap() {
  var raw;
  try {
    raw = gameConf.dataConfig(CONFIG_SKILL_FREE_CAP);
  } catch (e) {
    return 0;
  }
  var s = String(raw == null ? '' : raw)
    .split(/[|,]/)[0]
    .trim();
  var n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// ── 发包 ──────────────────────────────────────────────────────────────
/**
 * 现读一次 861 权威免费态。V1 send 应答 data 可能是 JSON 串，自行解析；不可得返 null。
 *   861 在途（含玩家手点开招募面板时游戏自发）→ 返回 {__busy:true}：这是「等对方收尾」而非
 *   「数据未就绪」，cycleRun 短重试，不得与读取失败一起走 15 分钟巡检。
 * @returns {Promise<object|null>} 业务应答；{__busy:true} 表示在途；null 读不到
 */
async function fetchFreeInfo() {
  if (net.isSending(CMD_HERO_GET_DATA)) return { __busy: true };
  var ret;
  try {
    ret = await net.send(CMD_HERO_GET_DATA, {});
  } catch (e) {
    log.warn('cmd 861 send threw: %s', e && e.message);
    return null;
  }
  if (!ret || !ret.ok) {
    if (ret) log.debug('861 not ok code=%s reason=%s', ret.code, rejectText(ret) || '-');
    return null;
  }
  var d = typeof ret.data === 'string' ? safeParse(ret.data) : ret.data;
  return d && typeof d === 'object' ? d : null;
}

/**
 * 特殊替换期的发包池号：服务器经 10921 PUSH_HERO_PICK_CONFIG 下发池替换表（EXTRACT.type → spId，
 *   实证 4402 区 1→111/2→121/4(type3)→131）后，游戏客户端 heroRecruit 一律发 getHeroPickConfig(池号)；
 *   发裸池号服务器判 system_131823「数据错误」。无替换区 getHeroPickConfig 原样回池号，天然兼容。
 *   现读不缓存：替换表随推送热更，且跨区迁城时 UserData 整对象替换。取不到/异常回落裸池号。
 * @param {number} extractId 本地池号（1/2/4）
 * @returns {number} 实际应上线的池号
 */
function pickSendId(extractId) {
  try {
    var u = userData();
    if (u && typeof u.getHeroPickConfig === 'function') {
      var v = Number(u.getHeroPickConfig(extractId));
      if (Number.isFinite(v) && v > 0) return v;
    }
  } catch (e) {
    /* 业务模块未就位：回落裸池号 */
  }
  return extractId;
}

/** @type {number} 上一次 862 发包后允许再发的时刻（Date.now 毫秒，见 RECRUIT_SEND_GAP_MS） */
var nextSendAt = 0;

/**
 * 发一次免费单抽（862）。永不 reject；ret.ok 即服务器接受本次免费领。
 *   池号经 pickSendId 现映射；相邻两包按 RECRUIT_SEND_GAP_MS 限速（sleep 被 pause 打断则不发包）。
 * @param {number} extractId 池号
 * @returns {Promise<{claimed:boolean, code:number, reason?:string}>}
 */
async function claimOnce(extractId) {
  var wait = nextSendAt - Date.now();
  if (wait > 0) await sleep(wait, ctxRef && ctxRef.signal);
  if (!aliveFn()) return { claimed: false, code: CODE_NOT_SENT };
  var body = recruitBody(extractId);
  var sendBody = body;
  var sid = pickSendId(body.extractId);
  if (sid !== body.extractId) {
    sendBody = Object.assign({}, body);
    sendBody.extractId = sid; // 键位/键序不变，仅池号换成替换生效后的 spId
  }
  nextSendAt = Date.now() + RECRUIT_SEND_GAP_MS;
  var ret;
  try {
    ret = await net.send(CMD_HERO_RECRUIT, sendBody);
  } catch (e) {
    log.warn('cmd 862 send threw (extractId=%d): %s', sendBody.extractId, e && e.message);
    return { claimed: false, code: CODE_NOT_SENT };
  }
  if (!ret) return { claimed: false, code: CODE_NOT_SENT };
  var d = typeof ret.data === 'string' ? safeParse(ret.data) : ret.data;
  var ok = !!ret.ok && !!d;
  return { claimed: ok, code: ret.code, reason: ret.reason };
}

// ── 主流程 ────────────────────────────────────────────────────────────
function freeEnabled() {
  return mcfg.normal || mcfg.advanced || mcfg.skill;
}

async function cycleRun() {
  cycleSeq++;
  const freeDelay = freeEnabled() ? await freeRound() : WAIT_CAP_MS;
  if (!aliveFn() || cycle.pending) return 0;
  const ticketDelay = mcfg.tickets ? await ticketRound() : WAIT_CAP_MS;
  return cycle.pending ? 0 : Math.min(freeDelay, ticketDelay);
}

/** 免费单轮：现读 861 → 领本轮可领的池（每池一次）→ 按新态/冷却排下拍。 */
async function freeRound() {
  var now = gameData.serverTime();
  var day = todayStr(now);
  if (day !== claimed.day) {
    claimed.day = day;
    claimed.n = 0;
    rejectByPool = {};
  }
  var cap = readSkillCap();
  var d = await fetchFreeInfo();
  if (!aliveFn() || !freeEnabled()) return WAIT_CAP_MS;
  if (d && d.__busy) {
    log.debug('861 in flight, retry in %ds.', BUSY_RETRY_MS / 1000);
    return BUSY_RETRY_MS;
  }
  if (!d) {
    lastInfo = null;
    return rejectStreak >= 3 ? IDLE_TICK_MS * 2 : IDLE_TICK_MS;
  }
  lastInfo = d;
  infoDay = gameData.serverDayStartMs(now * 1000);
  infoSeq = cycleSeq;
  pokePanel(); // 每轮现读后即把权威免费态（含各池冷却 epoch）刷进面板，避免「无领可排」的轮次里状态停在旧快照

  var pools = planPools(mcfg, d, now, cap);
  if (!pools.length) return idleDelay(mcfg, d, now, cap);

  var claimedAny = false;
  for (var i = 0; i < pools.length; i++) {
    var p = pools[i];
    if (!mcfg[POOL_BEHAVIOR[p.extractId].key]) continue;
    var r = await claimOnce(p.extractId);
    if (!aliveFn()) return 0;
    if (r.claimed) {
      claimedAny = true;
      delete rejectByPool[p.extractId];
      rejectStreak = 0;
      claimed.n++;
      log.info(
        'hero-recruit 领取 %s(extractId=%d) 成功，今日累计 %d。',
        p.label,
        p.extractId,
        claimed.n,
      );
    } else if (r.code === CODE_NOT_SENT) {
      // 未上线（限速被打断/在途折叠/通道异常）：既非服务器拒绝也不该计连拒，下拍自然重试
      log.debug('hero-recruit %s(extractId=%d) 本拍未发包，不计连拒。', p.label, p.extractId);
    } else {
      rejectStreak++;
      var rk = (rejectByPool[p.extractId] = (rejectByPool[p.extractId] || 0) + 1);
      var rejectMsg = 'hero-recruit %s(extractId=%d) 免费被拒(本池连拒 #%d). code=%s;reason=%s';
      if (rk >= REJECT_LOG_ESCALATE)
        log.debug(rejectMsg, p.label, p.extractId, rk, r.code, rejectText(r) || '-');
      else log.info(rejectMsg, p.label, p.extractId, rk, r.code, rejectText(r) || '-');
    }
  }

  // 领取后即时刷新：再现读一次 861 取「领后权威态」（剩余次数已减、*FreeEndTime 已推到未来冷却点），
  //   让状态行从「领前快照」当场翻成领后口径，不必等下一拍。读不到（在飞/结算时序）保留旧快照，
  //   由下方 CLAIM_GAP 续拍再读纠偏。
  if (claimedAny) {
    var fresh = await fetchFreeInfo();
    if (!aliveFn() || !freeEnabled()) return WAIT_CAP_MS;
    if (fresh && !fresh.__busy) {
      lastInfo = fresh;
      infoSeq = cycleSeq;
    }
    pokePanel();
    return CLAIM_GAP_MS;
  }
  // 本轮无成功、有池被拒（旧快照可能已过时）→ 短间隔再读 861 认冷却；
  // 连续被拒 3 次视为口径不明，退 30min 巡检。
  if (rejectStreak < 3) return CLAIM_GAP_MS;
  return IDLE_TICK_MS * 2;
}

const cycle = createCycle({ log: log, alive: aliveFn, run: cycleRun, fallback: IDLE_TICK_MS });

/**
 * 安装：取网络底座。缺失即失败（reactor 不会激活）。
 * @param {object} ctx reactor 上下文
 * @returns {boolean}
 */
function install(ctx) {
  ctxRef = ctx;
  net = ctx.net;
  if (!net || !net.install()) {
    log.warn('install failed: pocketcc.net unavailable');
    net = null;
    return false;
  }
  log.info('installed.');
  return true;
}

/**
 * 配置灌入：整体接收 toModuleCfg 归一化产物（绝不二次归一）；运行中即时唤醒一轮重判范围。
 * @param {object} cfg 模块配置
 */
function configure(cfg) {
  mcfg = cfg;
  if (!freeEnabled()) lastInfo = null;
  log.debug('configured: normal=%s advanced=%s skill=%s', mcfg.normal, mcfg.advanced, mcfg.skill);
  if (aliveFn()) cycle.kick();
  else lastInfo = null;
}

/**
 * 运行：复位在飞态 → 立即判一拍。日切/手动领取均靠每轮现读 861 反映，无需订阅推送。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  rejectStreak = 0;
  rejectByPool = {};
  lastInfo = null;
  log.info('started.');
  cycle.kick();
}

/** 暂停：清在飞只读快照（下轮 run 重新现读），无托管定时器/弹窗需额外收。 */
function pause() {
  lastInfo = null;
}

// 862 用券实录：陆、海、空各算目标，但共用一份三军招募券库存。
const ticketPools = [
  ['normalTickets', '普通招募', EXTRACT_NORMAL, 2100001],
  ['advancedTickets', '高级招募', EXTRACT_ADVANCED, 2100002],
  ['skillTickets', '技能研究', EXTRACT_SKILL, 2560001],
  ['landTickets', '陆军招募', 5, 2100005],
  ['navyTickets', '海军招募', 6, 2100005],
  ['airTickets', '空军招募', 7, 2100005],
];
const advancedWeek = [
  ['advancedMon', '周一', 15],
  ['advancedTue', '周二', 15],
  ['advancedWed', '周三', 30],
  ['advancedThu', '周四', 2],
  ['advancedFri', '周五', 2],
  ['advancedSat', '周六', 2],
  ['advancedSun', '周日', 2],
];
const weekSection = '高级招募 · 按星期设置';

/**
 * 服务器权威「今日已用券次数」字段（861 应答）。
 * 实证：rec/12677818257201 → dashcam-rec-20261215T152614-招募1次.ndjson，手动用 1 张高级券抽 1 次后
 *   hero2Today 0→1、hero2Num 92→93；而当天已领的免费高级并未使 hero2Today 变化，故它只统计付费招募。
 * 三军池 5/6/7 无对应字段 → 返回 null，只能回落到本地计次。该计数跨设备、跨刷新，是防重复扣券的权威口径。
 * @type {Object<number,string>}
 */
const SERVER_TODAY_FIELD = {
  [EXTRACT_NORMAL]: 'hero1Today',
  [EXTRACT_ADVANCED]: 'hero2Today',
  [EXTRACT_SKILL]: 'heroSkillLotteryTodayNum',
};

/**
 * 读服务器口径的今日已用券次数。
 * @param {number} extractId 池号
 * @param {object|null} info 本轮现读的 861 应答
 * @returns {number|null} null 表示该池没有服务器字段可依据
 */
function serverDone(extractId, info) {
  const field = SERVER_TODAY_FIELD[extractId];
  if (!field || !info) return null;
  if (extractId === EXTRACT_ADVANCED) {
    const raw = info[field];
    const count = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw;
    return Number.isSafeInteger(count) && count >= 0 ? count : null;
  }
  const value = num(info[field]);
  return value >= 0 ? Math.floor(value) : null;
}

function ticketCount(value) {
  return clampInt(value, 0, Number.MAX_SAFE_INTEGER);
}

function weekIndex(now) {
  return 7 - Math.ceil((gameData.nextWeeklyResetTs(now) - now) / 86400);
}

function ticketTarget(key, now) {
  const cfg = mcfg.tickets;
  if (!cfg) return 0;
  if (key === 'advancedTickets' && cfg.week) {
    return cfg.week[weekIndex(now)];
  }
  return cfg.targets[key];
}

async function ticketRound() {
  const uid = gameData.myUidStr();
  const now = gameData.serverTime();
  const day = gameData.serverDayStartMs(now * 1000);
  const locks = globalThis.navigator?.locks;
  if (!uid || !day || !locks) return IDLE_TICK_MS;
  const accountKey = 'pocketcc.heroRecruit.tickets.' + uid;

  return locks.request(accountKey, { ifAvailable: true }, async (lock) => {
    if (!lock) return BUSY_RETRY_MS;
    // 服务器计数只认本轮现读的 861：上一拍的旧快照可能还没包含别的设备刚抽的次数。
    // 免费轮已在本拍读过就直接复用，避免多打一次只读请求。
    let info = infoSeq === cycleSeq && infoDay === day ? lastInfo : null;
    if (!info) {
      const fresh = await fetchFreeInfo();
      if (fresh && !fresh.__busy) {
        lastInfo = fresh;
        infoSeq = cycleSeq;
        info = fresh;
        infoDay = day;
        pokePanel();
      }
    }
    const usedItems = new Set();
    let delay = IDLE_TICK_MS;
    for (const [key, label, extractId, itemId] of ticketPools) {
      if (!aliveFn() || cycle.pending || !mcfg.tickets) break;
      if (!ticketTarget(key, now) || usedItems.has(itemId)) continue;
      const recordKey = accountKey + '.' + extractId;
      // 高招只认本轮服务器次数，不读取旧设备记录，也不以库存变化推算次数。
      const serverOnly = extractId === EXTRACT_ADVANCED;
      const srv = serverDone(extractId, info);
      const saved = serverOnly ? null : await storage.getRaw(recordKey);
      if (saved?.day > day) continue;
      let done = serverOnly ? srv : saved?.day === day ? saved.done : 0;
      if (!Number.isSafeInteger(done) || done < 0) continue;
      const srvDecided = !serverOnly && srv != null && srv > done;
      if (srvDecided) {
        done = srv;
        await storage.setRaw(recordKey, { day, done, pending: false });
      }
      if (!srvDecided && saved?.day === day && saved.pending) {
        // 未决标记只拦截「可能仍在飞」的请求。超过 TTL 说明应答已丢失：按券库存判断上次是否真扣券，
        // 扣了就补记一次，没扣就解除标记重排，绝不让一次失败把该池锁到明天。
        const ageSec = gameData.serverTime() - num(saved.pendingAt);
        if (ageSec <= PENDING_TTL_MS / 1000) continue;
        const before = num(saved.pendingNum);
        const left = num(gameData.itemAmount(itemId));
        if (before > 0 && left < before) {
          done += 1;
          await storage.setRaw(recordKey, { day, done, pending: false });
          log.warn('hero-recruit %s 上次用券应答丢失但券已扣减，按已抽 1 次补记。', label);
        } else {
          await storage.setRaw(recordKey, { day, done, pending: false });
          log.warn('hero-recruit %s 上次用券未扣券，解除未决标记重新排队。', label);
        }
      }

      const canSend = () => {
        const time = gameData.serverTime();
        return (
          aliveFn() &&
          !cycle.pending &&
          gameData.myUidStr() === uid &&
          gameData.serverDayStartMs(time * 1000) === day &&
          done < ticketTarget(key, time) &&
          gameData.itemAmount(itemId) >= 1 &&
          !net.isSending(CMD_HERO_RECRUIT)
        );
      };
      if (!canSend()) continue;
      const wait = nextSendAt - Date.now();
      if (wait > 0) await sleep(wait, ctxRef && ctxRef.signal);
      if (!canSend()) continue;

      if (!serverOnly) {
        await storage.setRaw(recordKey, {
          day,
          done,
          pending: true,
          pendingAt: gameData.serverTime(),
          pendingNum: num(gameData.itemAmount(itemId)),
        });
        const written = await storage.getRaw(recordKey);
        if (written?.day !== day || written.done !== done || written.pending !== true) break;
        if (!canSend()) {
          await storage.setRaw(recordKey, { day, done, pending: false });
          continue;
        }
      }

      usedItems.add(itemId);
      const body = recruitBody(extractId, false);
      const sid = pickSendId(body.extractId);
      if (sid !== body.extractId) body.extractId = sid;
      nextSendAt = Date.now() + RECRUIT_SEND_GAP_MS;
      let ret;
      try {
        ret = await net.send(CMD_HERO_RECRUIT, body);
      } catch (e) {
        log.warn('hero-recruit %s 用券应答未收到，稍后复核。', label);
        continue;
      }
      const data = typeof ret?.data === 'string' ? safeParse(ret.data) : ret?.data;
      if (!ret?.ok || ret.code !== 0 || !Array.isArray(data?.rewards) || !data.rewards.length) {
        if (serverOnly) {
          log.warn('hero-recruit %s 用券未确认成功，下轮重新读取服务器次数。', label);
        } else if (typeof ret?.code === 'number') {
          // 服务器已明确应答但未成功：本次没扣券，解除未决标记，下轮重排而不是当天停摆。
          await storage.setRaw(recordKey, { day, done, pending: false });
          log.warn('hero-recruit %s 用券未确认成功，下轮重试。code=%s', label, ret.code);
        } else {
          // 无可用应答（超时/底层失败）：券是否已扣不可知，保留未决标记等 TTL 对账，绝不立即重发。
          log.warn('hero-recruit %s 用券应答缺失，稍后按券库存复核。', label);
        }
        continue;
      }
      if (!serverOnly) await storage.setRaw(recordKey, { day, done: done + 1, pending: false });
      log.info('hero-recruit %s 自动用券成功，今日累计 %d。', label, done + 1);
      delay = CLAIM_GAP_MS;
    }
    return delay;
  });
}

reactor.register({
  id: 'heroRecruit',
  label: '英雄招募',
  storageKey: 'pocketcc.feat.heroRecruit',
  symbols: ['dataCenter', 'tableManager', 'tableUtils'],
  places: ['base', 'world'],
  kinds: ['homeland', 'kvk'],
  offInCombat: false,
  defaults: {
    enabled: false,
    claimFree: true,
    normal: true,
    advanced: true,
    skill: true,
    autoUseTickets: false,
    advancedWeekEnabled: false,
    ...Object.fromEntries(ticketPools.map(([key]) => [key, 0])),
    ...Object.fromEntries(advancedWeek.map(([key, , count]) => [key, count])),
  },
  fields: [
    {
      key: 'quota',
      type: 'text',
      cardStatus: true,
      get: function (cfg) {
        const quota =
          cfg.enabled && cfg.claimFree !== false
            ? claimQuota(lastInfo, readSkillCap(), nextDayStartSec(), mcfg)
            : '—';
        const status = quota === '—' ? '今日免费已领 —' : '今日免费' + quota;
        if (cfg.advancedWeekEnabled !== true) return status;
        const now = gameData.serverTime();
        const [key, , fallback] = advancedWeek[weekIndex(now)];
        const target = ticketCount(cfg[key] ?? fallback);
        const used =
          infoDay === gameData.serverDayStartMs(now * 1000) && lastInfo?.hero2Today != null
            ? serverDone(EXTRACT_ADVANCED, lastInfo)
            : null;
        return `${status} 高招已用${used ?? '—'}/${target}`;
      },
    },
    { key: 'claimFree', type: 'checkbox', label: '领取免费招募' },
    { key: 'autoUseTickets', type: 'checkbox', label: '允许自动使用招募券', section: '自动用券' },
    {
      type: 'note',
      section: '自动用券',
      text: '填写各档每日自动用券目标，0 表示不抽。免费和手动招募不计入，不消耗钻石。',
    },
    ...ticketPools.map(([key, label]) => ({
      key,
      label,
      type: 'number',
      section: '自动用券',
      gridColumns: 3,
      min: 0,
      step: 1,
      suffix: '次',
    })),
    {
      key: 'advancedWeekEnabled',
      type: 'checkbox',
      label: '启用周计划',
      section: weekSection,
      secCollapsible: true,
      secCollapsed: true,
    },
    {
      type: 'note',
      section: weekSection,
      text: '启用后，当天目标替代上方高级招募次数；已用券次数不重置。',
    },
    ...advancedWeek.map(([key, label]) => ({
      key,
      label,
      type: 'number',
      section: weekSection,
      gridColumns: 4,
      min: 0,
      step: 1,
    })),
  ],
  toModuleCfg: normalize,
  install: install,
  configure: configure,
  run: run,
  pause: pause,
});

// 单测导出（仅供 tests/feats/hero-recruit.test.js 断言判据；运行期无消费方）
export {
  normalize,
  recruitBody,
  normalReady,
  advancedReady,
  skillReady,
  planPools,
  poolCooldownMs,
  idleDelay,
};
