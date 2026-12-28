/**
 * feats/activity/cs-hunt/engine-round-chat.js —— 群聊协商组队（协议 V6）的收发状态机。
 *
 * 定位：**只做规划器**。本引擎负责轮次状态机（上报 R / 收 C / 组长算队发 C），把结果翻译成
 *   TeamEngine 的 cfg 覆盖（planCfg），组队建队/审批/入队/出征仍全部由 engine-team.js 承载——
 *   不重写任何游戏协议执行链。
 *
 * 角色映射（每轮命令段收敛一次，忙时沿用旧计划直到空闲）：
 *   - 被 C 点名为队长 → {mode:'main', rolePool:C 的陪跑, rejectOutsidePool:true, targetMemberNum:队大小, waitMin:2}；
 *   - 被 C 点名为陪跑 → {mode:'helper', rolePool:[队长UID]}（引擎按名单 630→7530→7522 找队入队，7520 op:2 表态）；
 *   - 本轮无 C 点名（或群模式未开/没进群） → {mode:'helper', rolePool:[]} = 什么都不做（陪跑空池不主动找队）。
 *
 * 陪跑身份（用户口径 2026-12-26）：本号配置 groupPacer 后，R 上报恒 `0,0`——
 *   各节点自然把它排除在队长候选外（次数/信标模式都按上报值筛）；即便被异常 C 点名为队长也拒绝执行（回退待命）。
 *
 * 时间基准（协议 §1）：轮次/归属一律服务器秒——csHunt.serverMs()（DataCenter.ServerTime）为主，
 *   取不到用最近一条群聊推送 t + 本地流逝校准，再兜底本地钟。发送时刻自己算，消息归属按推送 t。
 *
 * 场次闸（实证 2026-12-26：只判 open===1 会在休场时段照发 R/C——open 是赛季旗标整天为真）：
 *   发 R/发 C 一律走 env.hunt = engine-team.inPlayWindow（赛季开关 + 每日 3 个夺宝时段窗双闸，
 *   口径同 #gateActivity；状态未知一律不协商）。
 *
 * 验证实证（2026-12-26 双号探针）：CHANNELS.group=5；send 应答 success===1；自身回声 ~360ms；
 *   跨号实时到达 ±0.5s；**未进过群聊界面也收 push**；historyRooms 补收 ~76ms；两端钟差 −1s；
 *   连发 5×800ms 无频控。历史项文本字段名未定（探针样例无 m），按 m→content→text→msg 兜底取。
 *
 * 边界纪律（用户口径 2026-12-26）：
 *   规则 1 不具备出征条件不上报——presetPool 未配置（7519 必发不出兵）直接 skip，报名只会占坑拖垮全队；
 *   规则 2 组队期间不上报——活跃计划（captain/helper）未释放前占住报名资格，避免组队途中又被新一轮点名；
 *   规则 3 组队不成由队长解散——engine-team 群模式下凑人超时发 7525（见该文件 tick 召集段），所有人随之回空闲；
 *   规则 4 被踢/散队重新匹配——maintainPlan 双入口（tick + planCfg）同步维护：队换壳（解散后引擎另建新房号）
 *     或占用到「组队超时」硬顶即时释放，进过队再回到空闲（解散/踢出/跑完）也释放；释放即烧掉本轮，
 *     同轮 C 不二次采用（防幽灵队原地重建，真机 15975941083442 实证），下一轮重新报名、重新选举；
 *     从未进队的挂空计划同样靠面板「组队超时」（groupHoldMin，3~15 分钟默认 5）到期释放。
 *   规则 5 进不去队不死磕——组队引擎经 env.joinFail 报同一队长的确定性进队失败（瞬时 tips_011 不计），
 *     两次即对该队长冷却 JOIN_COOLDOWN_SEC 秒：拒接其点名（照常自报 R 给别人用），真正进过队即清账。
 *
 * 房间成队人数约定（用户口径 2026-12-26 二轮改严格）：房间名尾缀 `#N`（N=2~5，如「夺宝小分队#3」）= 本房每队必须恰好 N 人满编才成队，
 *   分组与 C 名单解析同用该值；无标记/非法回 5。规则挂在房间名上，全组同号自动同规则，轮内改名不跳变。
 *
 * 解散缺口（已由规则 3 闭合）：7525 报文体实证留档（feat-夺宝奇兵.md §7525），uid 两种候选语义
 *   （发起者自身 / 被解散队队长）在「队长解散自己的队」场景归一为 self，引擎只在该场景发，不再需要人工处理。
 */
import { chatApi } from '../../../core/chat.js';
import { gameData } from '../../../core/game-api.js';
import { createLog } from '../../../core/log.js';
import { csHunt } from './api.js';
import { ITEM_BEACON } from './constants.js';
import {
  ROUND_SEC,
  SPEAK_DEADLINE_SEC,
  COMMAND_FIRE_SEC,
  TEAM_MAX,
  roundOf,
  secInRound,
  belongsTo,
  parseR,
  parseC,
  electLeader,
  planTeams,
  buildCMessages,
  maintainPlan,
  holdSec,
  createJoinLedger,
  parseTeamMax,
} from './round-protocol.js';

/** @type {ReturnType<createLog>} 与 feat 同命名空间的日志器 */
const log = createLog('CSHUNT');

/** @type {number} 群聊频道号（CHANNELS.group=5，探针以真人流量实证） */
const CHANNEL_GROUP = 5;
/** @type {number} 上报窗起拍秒位：跳过轮边界头 2s，降低与上一轮收尾消息的互踩 */
const REPORT_FIRE_MIN = 2;
/** @type {number} 单轮 R/C 发送失败重试上限（窗内） */
const SEND_MAX_TRIES = 3;
/** @type {number} 多队 C 之间的发送间隔毫秒（探针 flood 5×800ms 全通过，无频控） */
const C_SEND_GAP_MS = 800;
/** @type {number} 队长计划等待陪跑进队的发车兜底（分钟）：命令窗止于轮内 50s，2 留足建队/进队余量 */
const CAPTAIN_WAIT_MIN = 2;
/** @type {number} 进不去队冷却时长（秒）：同队长两次确定性失败后拒接其点名的窗口（规则 5） */
const JOIN_COOLDOWN_SEC = 600;

/**
 * chat.send 应答判成功（send.js 头注口径：ret.ok 且 JSON.parse(ret.data).success===1；
 *   业务拒时 data 是裸文案键串，parse 得 null）。
 * @param {object} ret net.Ret
 * @returns {boolean}
 */
function sendAccepted(ret) {
  if (!ret || !ret.ok) return false;
  try {
    var j = JSON.parse(ret.data);
    return !!(j && j.success === 1);
  } catch (e) {
    return false;
  }
}

/**
 * 群聊协商引擎（轮次状态机 + R/C 收发 + 计划收敛）。生命周期由 index.js 装配层管：
 *   run 建、start 订阅、tick 驱动（createCycle）、pause 收；chat 是 socket.io 独立通道，退订自持。
 */
export class RoundChatEngine {
  /** @type {object} 运行底座：{alive(), cfg(), uid(), idle(), hunt(), count(), onWake()} */
  #env;
  /** @type {(() => void)|null} chatApi.on('push') 退订句柄（stop 摘除） */
  #unsub = null;
  /** @type {number} 正在跟踪的轮次号；-1=未进入 */
  #round = -1;
  /** @type {Map<string,{votes:number,beacons:number}>} 本轮发言表（uid 唯一，首条为准） */
  #reports = new Map();
  /** @type {Array<{sender:string, captain:string, helpers:string[]}>} 本轮收到的 C（按收序） */
  #cs = [];
  /** @type {Set<string>} 本轮已消费消息 uuid（防推送/回补双通道重复入表） */
  #seen = new Set();
  /** @type {'todo'|'sent'|'skip'|'fail'} 本端 R 状态 */
  #rState = 'todo';
  /** @type {number} 本端 R 已尝试次数 */
  #rTries = 0;
  /** @type {'todo'|'sent'|'none'|'skip'} 本端 C 状态（仅组长有意义：none=无队可发） */
  #cState = 'todo';
  /** @type {number} 本端 C 已尝试次数 */
  #cTries = 0;
  /**
   * 当前生效计划：null=未收敛；{kind:'idle'|'captain'|'helper', captain?:string, helpers?:string[],
   *   round:number, touched?:boolean, until?:number}（touched=组队期见过队伍，until=服务器秒到期线）。
   * 生命周期由 maintainPlan 统一维护（规则 2/4）：忙时保留并记 touched；队换壳/到期/回空闲且出过队即释放；
   *   释放即烧掉本轮（#burnedRound）：同轮 C 不再二次采用，下一轮重新报名、重新选举——
   *   设计要求「组解散/被踢/主动退/跑完 一律回归聊天重投」，同轮再吃同一条 C 只会原地重建幽灵队。
   * @type {object|null}
   */
  #plan = null;
  /** @type {number} 已消耗（释放过计划）的轮次；换轮复位，resolvePlan 见此轮已烧则不再收敛 */
  #burnedRound = -1;
  /**
   * 进队失败台账（规则 5，round-protocol.createJoinLedger）：组队引擎经 index.js joinFail 桥报
   *   确定性失败（7522 业务拒/整池反复空手），同队长两次 → JOIN_COOLDOWN_SEC 内拒接其点名。
   */
  #ledger = createJoinLedger(JOIN_COOLDOWN_SEC);
  /** @type {number} 最近一条群聊推送的（服务器秒, 本地毫秒）钟校准对 */
  #pushSec = 0;
  #pushAtMs = 0;
  /** @type {number} 本轮每队人数上限（房间名 `#N` 约定，0=未解析；换轮重解析，轮内改名不跳变） */
  #tmCache = 0;
  /** @type {number} 「协商不可用」warn 已留痕的轮次（每轮最多一条，防逐拍刷屏） */
  #unavRound = -1;
  /** @type {string} 上次接管形态描述（planCfg 每拍被读，仅跃迁时留痕；换轮清空重报一次） */
  #takeover = '';
  /** @type {boolean} 历史补收在飞标记 */
  #pulling = false;

  /**
   * @param {object} env 运行底座
   */
  constructor(env) {
    this.#env = env;
  }

  // ── 生命周期 ────────────────────────────────────────────────────────

  /** 挂载 chat 推送订阅并补收一次历史（未进群界面也收 push——探针实证，无需 join）。 */
  start() {
    if (this.#unsub || !chatApi || typeof chatApi.on !== 'function') return;
    this.#unsub = chatApi.on('push', (payload) => {
      var items = Array.isArray(payload) ? payload : [payload];
      var hit = false;
      for (var i = 0; i < items.length; i++) {
        if (this.#onPushItem(items[i])) hit = true;
      }
      if (hit && this.#env.onWake) this.#env.onWake();
    });
    this.#pullHistory();
  }

  /** 摘订阅、清全部轮次状态（幂等；pause 调）。 */
  stop() {
    if (this.#unsub) {
      try {
        this.#unsub();
      } catch (e) {
        /* 退订异常不阻断停摆 */
      }
      this.#unsub = null;
    }
    this.#round = -1;
    this.#reports.clear();
    this.#cs.length = 0;
    this.#seen.clear();
    this.#plan = null;
    this.#ledger = createJoinLedger(JOIN_COOLDOWN_SEC);
    this.#takeover = '';
    this.#unavRound = -1;
  }

  // ── 时钟 ────────────────────────────────────────────────────────────

  /**
   * 当前服务器秒：DataCenter.ServerTime 为主，缺失用最近推送 t + 本地流逝校准，再兜底本地钟。
   * @returns {number}
   */
  #serverSec() {
    var ms = csHunt.serverMs();
    if (ms > 0) return Math.floor(ms / 1000);
    if (this.#pushSec > 0 && this.#pushAtMs > 0) {
      return this.#pushSec + Math.floor((Date.now() - this.#pushAtMs) / 1000);
    }
    return Math.floor(Date.now() / 1000);
  }

  /** @returns {string} 引擎当前队 id（无队/无桥回空串），供 maintainPlan 判「计划队换壳」 */
  #teamId() {
    try {
      return String((this.#env.teamId && this.#env.teamId()) || '');
    } catch (e) {
      return '';
    }
  }

  /**
   * 计划生命周期统一维护入口（规则 2/4；tick 与 planCfg 双调用）：
   *   桥每拍都会经 planCfg 读引擎配置，解散后引擎若已另建新队（teamId 换壳），必须在这条同步链上
   *   先释放旧计划——否则幽灵队借点名无限续命、本号永不回归报名（真机 15975941083442 实证）。
   * @param {number} sec 服务器秒
   * @param {boolean} idleNow 引擎当前是否空闲
   */
  #maintain(sec, idleNow) {
    var prevPlan = this.#plan;
    this.#plan = maintainPlan(prevPlan, idleNow, sec, this.#teamId());
    if (prevPlan && prevPlan.kind !== 'idle' && (!this.#plan || this.#plan.kind === 'idle')) {
      this.#burnedRound = prevPlan.round; // 本轮点名已消耗：不再二次采用，回归下轮重新报名
      log.info(
        'gc: round %d plan (%s captain %s) released: %s',
        prevPlan.round,
        prevPlan.kind,
        prevPlan.captain || '?',
        !idleNow
          ? prevPlan.teamId
            ? 'plan team replaced'
            : 'hold timeout'
          : prevPlan.touched
            ? 'left team'
            : 'hold timeout',
      );
    }
  }

  // ── 入站 ────────────────────────────────────────────────────────────

  /**
   * 单条 chat 推送项：过滤群频道 + 目标房 + 严格格式后入表。
   * @param {object} item socket 原始项
   * @returns {boolean} 是否命中本协议消息（命中则唤醒 cycle 尽快收敛）
   */
  #onPushItem(item) {
    if (!this.#enabled() || !item || typeof item !== 'object') return false;
    if (Number(item.c) !== CHANNEL_GROUP) return false;
    var roomId = String(item.roomId || '');
    if (roomId && roomId !== this.#roomId()) return false;
    var n = chatApi.normalize(item, 'push');
    if (!n || n.isLink || typeof n.text !== 'string' || !n.text) return false;
    var uid = String((n.from && n.from.uid) || '');
    if (!uid) return false;
    var uuid = item.uuid != null ? String(item.uuid) : '';
    return this.#ingest(uid, n.text, n.time, uuid);
  }

  /**
   * 消息入表（推送与历史补收共用）：归属判定（§1/§2 按推送 t）、R/C 严格解析、轮内去重。
   * @param {string} uid 发送者 UID（服务器在推送里给出）
   * @param {string} text 消息原文
   * @param {number} tSec 推送携带的服务器秒
   * @param {string} uuid 消息 uuid（去重键，可空）
   * @returns {boolean} true=按协议消费了一条 R/C
   */
  #ingest(uid, text, tSec, uuid) {
    if (!(tSec > 0)) return false;
    this.#pushSec = tSec;
    this.#pushAtMs = Date.now();
    var cur = roundOf(this.#serverSec());
    var msgRound = Math.floor(tSec / ROUND_SEC);
    // 先按 t 的种别猜（r 只能落上报段，c 只能落命令段），归属不符一律丢（§2）
    var isR = /,\s*r\s*,/.test(text);
    if (!belongsTo(tSec, cur, isR ? 'r' : 'c')) return false;
    // 首拍前（#round=-1）历史补收先到：就地进轮，否则本轮消息全被「未定轮」丢掉
    if (this.#round !== cur) this.#enterRound(cur);
    if (uuid && this.#seen.has(uuid)) return false;
    if (isR) {
      var r = parseR(text);
      if (!r || r.round !== msgRound) return false;
      if (uuid) this.#seen.add(uuid);
      if (!this.#reports.has(uid)) {
        this.#reports.set(uid, { votes: r.votes, beacons: r.beacons });
        if (uid !== this.#env.uid())
          log.info(
            'gc: round %d recv R from %s: votes=%d beacons=%d',
            msgRound,
            uid,
            r.votes,
            r.beacons,
          );
      }
      return true;
    }
    var c = parseC(text, this.#teamMax());
    if (!c || c.round !== msgRound) return false;
    if (uuid) this.#seen.add(uuid);
    if (uid === this.#env.uid()) return true; // 自己发的 C 走直发路径，回声不重复消费
    log.info('gc: round %d recv C from %s: "%s"', msgRound, uid, text);
    this.#cs.push({ sender: uid, captain: c.captain, helpers: c.helpers });
    // 收到点名消息立即收敛一次计划（tick 兜底；避免多等一拍）
    this.#resolvePlan(cur);
    return true;
  }

  /**
   * 历史补收（§10：启动/换轮拉一次，兜推送缺口）：字段名按 m→content→text→msg 兜底
   *   （探针样例历史项无 m；proxy 注释「游戏侧预处理 fu=uid、m=content」）。
   */
  async #pullHistory() {
    if (this.#pulling || !this.#enabled() || !chatApi || typeof chatApi.historyRooms !== 'function')
      return;
    this.#pulling = true;
    try {
      var ret = await chatApi.historyRooms([this.#roomId()]);
      var list = (ret && ret.data && ret.data.data && ret.data.data.list) || [];
      var uid = this.#env.uid();
      for (var i = 0; i < list.length; i++) {
        var row = list[i] || {};
        var rowRoom = String(row.roomId || '');
        if (rowRoom && rowRoom !== this.#roomId()) continue;
        if (Number(row.c) !== CHANNEL_GROUP && row.c != null) continue;
        var text =
          row.m != null
            ? row.m
            : row.content != null
              ? row.content
              : row.text != null
                ? row.text
                : row.msg;
        if (typeof text !== 'string' || !text) continue;
        var fu = row.fu != null ? row.fu : row.uid;
        var fromUid = typeof fu === 'object' && fu ? String(fu.uid || '') : String(fu || '');
        if (!fromUid || fromUid === uid) continue; // 自己行跳过（自报走直发路径）
        this.#ingest(fromUid, text, +row.t, row.uuid != null ? String(row.uuid) : '');
      }
    } catch (e) {
      log.debug('group-chat history backfill failed: %s', String((e && e.message) || e));
    } finally {
      this.#pulling = false;
    }
  }

  // ── 轮次状态机 ──────────────────────────────────────────────────────

  /**
   * 主驱动（createCycle.run）：换轮 → 上报窗发 R → 命令窗组长发 C / 全员收敛计划。
   * @returns {number} 下次唤醒毫秒（窗内 ~2s 一拍，窗外睡到下个窗沿）
   */
  async tick() {
    if (!this.#enabled()) {
      // 面板选了群聊协商但引擎点不亮（房间没选/群模块缺席）时最容易被当成「协商没生效」——每轮留痕一次
      var rc = this.#env.cfg() || {};
      var rd = roundOf(this.#serverSec());
      if (rc.teamSource === 'group' && rd >= 0 && this.#unavRound !== rd) {
        this.#unavRound = rd;
        log.warn(
          'gc: group mode on but negotiation unavailable (room=%s, chatApi=%s)',
          this.#roomId() || '<none>',
          chatApi && typeof chatApi.send === 'function' ? 'ok' : 'missing',
        );
      }
      return 30000;
    }
    var sec = this.#serverSec();
    var round = roundOf(sec);
    if (round < 0) return 5000;
    // 计划维护先行（规则 2/4）：tick 与 planCfg 双入口同一套维护——散队后引擎重建新房号（换壳）
    // 立即释放，不再赌「空闲采样窗口」（真机 15975941083442：散队→重建仅 2 秒，空闲窗从未被采到）
    var idleNow = this.#env.idle();
    this.#maintain(sec, idleNow);
    // 规则 5：真正进过队 → 清该队长的失败台账（瞬时网络/返程抖动不该被误黑）
    if (!idleNow && this.#plan && this.#plan.kind !== 'idle' && this.#plan.captain)
      this.#ledger.touch(this.#plan.captain);
    if (round !== this.#round) this.#enterRound(round);
    var sir = secInRound(sec);
    var phase = Math.floor(sec / (ROUND_SEC / 2)) % 2;
    if (phase === 0) {
      if (sir >= REPORT_FIRE_MIN && sir <= SPEAK_DEADLINE_SEC && this.#rState === 'todo') {
        await this.#sendR(round);
      } else if (sir > SPEAK_DEADLINE_SEC && this.#rState === 'todo') {
        this.#rState = 'skip'; // 空窗过半才空闲到位：本轮不发言，下一轮再说（§3 跑完从下一轮上报段恢复）
        log.info('gc: round %d skip report: free only after speak deadline', round);
      }
    } else if (
      sir >= COMMAND_FIRE_SEC &&
      sir <= ROUND_SEC - 10 &&
      this.#cState === 'todo' &&
      this.#leader() === this.#env.uid()
    ) {
      await this.#sendCs(round);
    }
    // 计划收敛：空闲态每拍兜底重算（忙→闲切换、C 迟到、组长空令都能在一拍内落定）
    if (this.#env.idle()) this.#resolvePlan(round);
    return this.#nextWakeMs(sir);
  }

  /**
   * 换轮复位：清发言/命令表。**不清活跃计划**（规则 2/4）——组队跨轮进行，计划何时释放由 tick 的
   *   maintainPlan 判定（出队即释放 / PLAN_HOLD_SEC 超时释放），换轮清零会把组队中的号重新放回报名池。
   * @param {number} round 新轮次号
   */
  #enterRound(round) {
    this.#round = round;
    this.#takeover = ''; // 每轮重出一条 takeover 留痕：正向证据「桥在本拍真的在跑」
    this.#burnedRound = -1; // 上一轮消耗的点名随发言/命令表一并作废，新轮重新报名重新选举
    this.#reports.clear();
    this.#cs.length = 0;
    this.#seen.clear();
    this.#rState = 'todo';
    this.#rTries = 0;
    this.#cState = 'todo';
    this.#cTries = 0;
    this.#tmCache = 0;
    this.#pullHistory();
  }

  /**
   * 下个关注秒位（发 R 起点/上报截止/发令最早拍/命令截止）——窗内短睡、窗外直接睡到窗沿。
   * @param {number} sir 轮内秒
   * @returns {number}
   */
  #nextWakeMs(sir) {
    var marks = [REPORT_FIRE_MIN, SPEAK_DEADLINE_SEC, COMMAND_FIRE_SEC, ROUND_SEC - 10, ROUND_SEC];
    for (var i = 0; i < marks.length; i++) {
      if (marks[i] > sir) {
        var gap = (marks[i] - sir) * 1000;
        return gap > 5000 ? gap : Math.max(2000, gap);
      }
    }
    return 2000;
  }

  // ── 出站 ────────────────────────────────────────────────────────────

  /**
   * 发送本轮 R（§3/§4）：空闲、**场次窗内**（env.hunt 双闸）、**具备出征条件**（规则 1：presetPool 已配置，
   *   没预设发不出 7519，报名只会占坑拖垮全队）、**不在组队期**（规则 2：活跃计划未释放）才发言；
   *   陪跑身份恒报 0,0。成功即自入发言表（不等回声——回声按 uid 首条为准自然去重）；失败窗内有限重试。
   * @param {number} round 轮次号
   */
  async #sendR(round) {
    var uid = this.#env.uid();
    if (!uid || !this.#inHunt()) {
      this.#rState = 'skip';
      log.info('gc: round %d skip report: %s', round, !uid ? 'no uid' : 'not in hunt window');
      return;
    }
    if (this.#plan && this.#plan.kind !== 'idle') {
      this.#rState = 'skip'; // 规则 2：组队进行中不参与新一轮报名
      log.info(
        'gc: round %d skip report: %s plan still held (captain %s)',
        round,
        this.#plan.kind,
        this.#plan.captain || '?',
      );
      return;
    }
    var pcfg = this.#env.cfg() || {};
    if (!pcfg.presetPool || !pcfg.presetPool.length) {
      this.#rState = 'skip'; // 规则 1：未配出征预设=不具备出征条件
      log.info('gc: round %d skip report: no march preset configured', round);
      return;
    }
    if (!this.#env.idle() || this.#rTries >= SEND_MAX_TRIES) return; // 忙/重试超限：保持 todo 由截止线转 skip
    this.#rTries++;
    var pacer = !!(this.#env.cfg() || {}).groupPacer;
    var votes = pacer ? 0 : this.#env.count();
    var beacons = 0;
    if (!pacer) {
      try {
        beacons = Number(gameData.itemAmount(ITEM_BEACON)) || 0;
      } catch (e) {
        beacons = 0;
      }
    }
    var text = round + ',r,' + (votes > 0 ? votes : 0) + ',' + (beacons > 0 ? beacons : 0);
    this.#rState = 'sent';
    this.#reports.set(uid, { votes: r0(votes), beacons: r0(beacons) });
    try {
      var ret = await chatApi.send(text, { channel: 'group', group: this.#roomId() });
      if (sendAccepted(ret)) {
        log.info('gc: sent R "%s"', text);
      } else {
        this.#reports.delete(uid);
        if (this.#rTries >= SEND_MAX_TRIES) this.#rState = 'fail';
        else this.#rState = 'todo';
        log.warn(
          'gc: R send rejected (%s), %s',
          text,
          this.#rState === 'fail' ? 'giving up this round' : 'will retry',
        );
      }
    } catch (e) {
      this.#reports.delete(uid);
      this.#rState = this.#rTries >= SEND_MAX_TRIES ? 'fail' : 'todo';
      log.warn('gc: R send threw: %s', String((e && e.message) || e));
    }
  }

  /**
   * 组长发令（§5/§6/§7）：发言表 → planTeams → 逐队一条 C（间隔 C_SEND_GAP_MS）。
   * 无队可发也置 'none'（本轮不再尝试，天然进下一轮）。
   * @param {number} round 轮次号
   */
  async #sendCs(round) {
    if (this.#cTries >= SEND_MAX_TRIES) {
      this.#cState = 'fail';
      log.warn('gc: round %d leader gave up C after %d tries', round, this.#cTries);
      return;
    }
    if (!this.#inHunt()) {
      this.#cState = 'skip'; // 场次窗外/状态未知：即便有发言表（他人旧版本在报）也不发令
      log.info('gc: round %d leader skip C: not in hunt window', round);
      return;
    }
    if (this.#plan && this.#plan.kind !== 'idle') {
      this.#cState = 'skip'; // 规则 2：自己还在上一轮组队中，不兼任新一轮组长
      log.info('gc: round %d leader skip C: previous %s plan still held', round, this.#plan.kind);
      return;
    }
    this.#cTries++;
    var reports = [];
    this.#reports.forEach(function (v, k) {
      reports.push({ uid: k, votes: v.votes, beacons: v.beacons });
    });
    var plan = planTeams(reports, this.#teamMax());
    var msgs = buildCMessages(round, plan.teams);
    if (!msgs.length) {
      this.#cState = 'none';
      log.info('gc: round %d leader: %d report(s), no team to command', round, reports.length);
      this.#resolvePlan(round);
      return;
    }
    this.#cState = 'sent';
    var me = this.#env.uid();
    for (var i = 0; i < msgs.length; i++) {
      try {
        var ret = await chatApi.send(msgs[i], { channel: 'group', group: this.#roomId() });
        if (!sendAccepted(ret)) log.warn('gc: C send rejected: %s', msgs[i]);
        else {
          log.info('gc: leader sent C "%s"', msgs[i]);
          // 直发入表：自己发的 C 回声在 #ingest 被跳过，不入表则组长的 resolvePlan 恒空收敛——
          //   组长点到自己却永远不执行自家名单（真机 14179309129759 实证，2026-12-26 修）
          var t = plan.teams[i];
          this.#cs.push({ sender: me, captain: t.captain, helpers: t.helpers.slice() });
        }
      } catch (e) {
        log.warn('gc: C send threw: %s (%s)', msgs[i], String((e && e.message) || e));
      }
      if (i < msgs.length - 1) await sleepMs(C_SEND_GAP_MS);
    }
    // 组长的计划同样以本轮 C 为准（自己也被点名时按同一收敛路径）
    this.#resolvePlan(round);
  }

  /**
   * 本拍是否处于「组队夺宝进行中」：赛季旗标 + 每日 3 时段窗双闸（open=1 整天为真，单看它会在非夺宝时段误协商）。
   * 闸口径在装配层 env.hunt（engine-team.inPlayWindow），未知一律 false。
   * @returns {boolean}
   */
  #inHunt() {
    return !!(this.#env.hunt && this.#env.hunt());
  }

  // ── 计划收敛 ────────────────────────────────────────────────────────

  /**
   * 按 §5/§8 收敛本轮点名：accepted C = 组长（本端算出的最小发言 UID）发的；
   *   一条不合组长校验的都没有但确有 C（分脑视图）→ 取最小发送者的那批。
   *   每人只进一支队：按收序找第一条点名自己的；陪跑身份被点为队长则拒绝（回退继续找/待命）。
   * @param {number} round 轮次号
   */
  #resolvePlan(round) {
    if (round !== this.#round) return;
    if (!this.#env.idle() && this.#plan) return; // 忙时不覆盖在跑的计划
    if (this.#plan && this.#plan.kind !== 'idle') return; // 规则 2：组队未收口（未出队未超时）不接新点名
    if (round === this.#burnedRound) return; // 本轮计划已消耗（解散/被踢/换壳/超时释放）：同轮 C 不二次采用
    var me = this.#env.uid();
    if (!me) return;
    var leader = this.#leader();
    var accepted = leader
      ? this.#cs.filter(function (c) {
          return c.sender === leader;
        })
      : [];
    if (!accepted.length && this.#cs.length) {
      var minSender = electLeader(
        this.#cs.map(function (c) {
          return c.sender;
        }),
      );
      accepted = this.#cs.filter(function (c) {
        return c.sender === minSender;
      });
    }
    var pacer = !!(this.#env.cfg() || {}).groupPacer;
    var next = { kind: 'idle', round: round };
    var nowSec = this.#serverSec();
    for (var i = 0; i < accepted.length; i++) {
      var c = accepted[i];
      if (c.captain === me) {
        if (pacer) continue; // 陪跑身份不接队长点名
        next = { kind: 'captain', round: round, captain: me, helpers: c.helpers.slice() };
        break;
      }
      if (c.helpers.indexOf(me) >= 0) {
        if (this.#ledger.inCooldown(c.captain, nowSec)) continue; // 规则 5：进不去队的队长冷却期内拒接其点名（别的队照常）
        next = { kind: 'helper', round: round, captain: c.captain };
        break;
      }
    }
    if (next.kind !== 'idle') {
      next.touched = !this.#env.idle(); // 接单时已在队（罕见）也算占用
      // 规则 2：挂到出队或「组队超时」（面板 groupHoldMin，默认 5 分钟）到期才释放
      next.until = nowSec + holdSec((this.#env.cfg() || {}).groupHoldMin);
    }
    var prev = this.#plan;
    this.#plan = next;
    if (next.kind === 'captain' && (!prev || prev.kind !== 'captain'))
      log.info(
        'gc: round %d plan: captain self, helpers [%s]',
        round,
        (next.helpers || []).join(','),
      );
    else if (
      next.kind === 'helper' &&
      (!prev || prev.kind !== 'helper' || prev.captain !== next.captain)
    )
      log.info('gc: round %d plan: helper follow captain %s', round, next.captain);
  }

  /**
   * 本端视角的组长 UID（本轮发言表含自报的最小 UID）；无人发言回 null。
   * @returns {string|null}
   */
  #leader() {
    return electLeader(Array.from(this.#reports.keys()));
  }

  // ── 对外 ────────────────────────────────────────────────────────────

  /**
   * 面板配置 → TeamEngine 有效配置（群模式下完全接管 mode/rolePool/targetMemberNum/waitMin）。
   * 手动模式原样透传；群模式下无点名 = 陪跑空池（不建队、不找队、纯待命）。
   * @param {object} base 面板归一后的 modCfg
   * @returns {object} 有效配置（浅拷贝，绝不改 base 引用）
   */
  planCfg(base) {
    if (!base || base.teamSource !== 'group') {
      this.#takeover = ''; // 手动态静默清记忆：切回协商时首条 takeover 必留痕，不被旧值吞掉
      return base;
    }
    // 每次引擎读 cfg 都同步维护计划（真机 15975941083442）：散队→引擎另建新队只隔 2 秒，
    // 光靠 gc 自己的周期永远采不到空闲窗，幽灵队会借旧点名反复续命、本号不再回归报名
    this.#maintain(this.#serverSec(), this.#env.idle());
    var p = this.#plan;
    if (!p || p.kind === 'idle') {
      this.#logTakeover('idle→standby (helper, empty pool)');
      return Object.assign({}, base, {
        mode: 'helper',
        modeBySession: false,
        rolePool: [],
        rejectOutsidePool: false,
      });
    }
    if (p.kind === 'captain') {
      var size = Math.min(TEAM_MAX, 1 + (p.helpers || []).length);
      this.#logTakeover(
        'captain→main (pool ' + (p.helpers || []).length + ', target ' + size + ')',
      );
      return Object.assign({}, base, {
        mode: 'main',
        modeBySession: false,
        rolePool: (p.helpers || []).map(function (u) {
          return { uid: u, name: '' };
        }),
        targetMemberNum: size,
        waitMin: CAPTAIN_WAIT_MIN,
        rejectOutsidePool: true,
        // 信标模式兜底：上报有票但临场被耗/票数为 0 靠信标开跑，统一允许信标补次数
        useBeaconWhenShort: true,
        autoSwitchToHelper: false,
      });
    }
    this.#logTakeover('helper→follow captain ' + p.captain);
    return Object.assign({}, base, {
      mode: 'helper',
      modeBySession: false,
      rolePool: [{ uid: p.captain, name: '' }],
      rejectOutsidePool: false,
      useBeaconWhenShort: false,
      autoSwitchToHelper: false,
    });
  }

  /**
   * 接管留痕：只在接管形态跃迁时打一条（planCfg 每拍都被读，防刷屏）。「面板=协商但引擎在手动活」类
   *   疑案靠这条与 plan/发R 日志三方对照定位（takeover 序列里缺 standby 即桥未生效）。
   * @param {string} desc 本次接管形态描述
   */
  #logTakeover(desc) {
    if (this.#takeover === desc) return;
    this.#takeover = desc;
    log.info('gc: engine takeover: %s', desc);
  }

  /**
   * 面板状态行（只读）：只报「当前状态」一档——场外待命 / 匹配中 / 空闲等待 / 组队中（队长·陪跑）。
   * @returns {string}
   */
  statusText() {
    if (!this.#enabled()) return '—';
    if (!this.#inHunt()) return '场外待命';
    var p = this.#plan;
    if (p && p.kind === 'captain') return '组队中·队长';
    if (p && p.kind === 'helper') return '组队中·陪跑';
    return Math.floor(this.#serverSec() / (ROUND_SEC / 2)) % 2 === 0 ? '匹配中' : '空闲等待';
  }

  /**
   * 进队失败上报（规则 5，engine-team 经 env.joinFail 转来）：同一队长累计两次确定性失败
   *   进入限时冷却，期间拒接其点名；若当前计划正是被冷却队长的陪跑单，立即释放回报名池。
   * @param {string} uid 队长 UID
   */
  reportJoinFail(uid) {
    var fired = this.#ledger.report(String(uid || ''), this.#serverSec());
    if (!fired) return;
    log.info('gc: captain %s cooled %ds after repeated join failures', uid, JOIN_COOLDOWN_SEC);
    var p = this.#plan;
    if (p && p.kind === 'helper' && p.captain === String(uid)) this.#plan = null;
    if (this.#env.onWake) this.#env.onWake();
  }

  /** @returns {boolean} 群聊协商是否处于可用配置（源=group 且填了房间号、chat 底座在场） */
  #enabled() {
    var c = this.#env.cfg() || {};
    return (
      c.teamSource === 'group' &&
      !!this.#roomId() &&
      !!chatApi &&
      typeof chatApi.send === 'function'
    );
  }

  /** @returns {string} 协商群聊 roomId（面板配置） */
  #roomId() {
    var c = this.#env.cfg() || {};
    return String(c.groupRoomId || '');
  }

  /**
   * 本轮成队人数（房间名 `#N` 约定，用户口径 2026-12-26 二轮：恰好 N 人满编才成队）：从 chatHeads 取本房间显示名解析，
   *   轮内缓存（改名不跳变，下轮重解析）；无标记/非法一律 TEAM_MAX=5（无名房间也必须 5 人满队）。非默认值留一行日志便于对账。
   * @returns {number} 2~5
   */
  #teamMax() {
    if (this.#tmCache) return this.#tmCache;
    var name = '';
    try {
      var heads = chatApi && chatApi.chatHeads ? chatApi.chatHeads() : [];
      var rid = this.#roomId();
      for (var i = 0; i < heads.length; i++) {
        if (heads[i] && String(heads[i].id) === rid) {
          name = String(heads[i].name || '');
          break;
        }
      }
    } catch (e) {
      name = '';
    }
    this.#tmCache = parseTeamMax(name);
    if (this.#tmCache !== TEAM_MAX) {
      log.info('gc: room "%s" set team size to %d (exact)', name, this.#tmCache);
    }
    return this.#tmCache;
  }
}

/**
 * 发送节流用短睡（引擎自持节奏，非生命周期定时器，不走 ctx 托管）。
 * @param {number} ms 毫秒
 * @returns {Promise<void>}
 */
function sleepMs(ms) {
  return new Promise(function (res) {
    setTimeout(res, ms);
  });
}

/**
 * 计数段防脏：负数/NaN 归 0，上限截 999999999（协议 R 计数 ≤9 位）。
 * @param {number} n 原值
 * @returns {number}
 */
function r0(n) {
  var v = Number(n) || 0;
  return v < 0 ? 0 : Math.min(v, 999999999);
}
