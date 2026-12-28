/**
 * 联盟建造（allianceBuild）：联盟领地建筑自动参与建造 / 已建采集（参考荣誉助手 misc.allianceBuild 静态实现）。
 *
 * 玩法口径（用户确认）：
 *   - 独立卡片默认关；参与建造默认开；建筑类型可多选（106 科技资料库 / 107 核心资料库 / 108 联盟农场 / 109 联盟油田）；
 *   - 在建 State=2 → 单兵最简编队参与建造（荣誉助手同口径 preset=-1）；已建 State=3 → 按采集预设出征（可选单兵或 1~16 预设，默认单兵）；
 *   - 分满直接撤回默认开（1；0=建完继续采集）：仅当参与建造 && recallMine>0 && 当前日荣誉 AlBuildDailyHonor
 *     >= dataConfig(3500009) 时，撤回本人联盟采集/在建行军并停止派兵；
 *   - 行军队列满时不撤已有采集（用户口径，区别于荣誉助手 recallGather），等有队列再发；
 *   - 同一时刻只保留一条联盟采集/在建行军（荣誉助手同口径）；存在在途/驻留即本拍不发；
 *   - 服务器日切后首小时不执行（荣誉助手 SystemZeroTime+3600 同口径）；仅本服图、本服建筑、本服服号。
 * 协议链路：
 *   - 901 世界视口探针（core/map.fetchWindow）在领地坐标 point.y+2 取地块点，从主子对象 b 取 bid；
 *   - 上限 cap 取 ALLIANCE_BUILDING[bid].force_capacity；
 *   - 1005 GET_WORLD_POINT_MARCH {pointId} 读 defenseMarchList[].armyInfoList[].armyNum 汇总当前驻军 q；
 *   - State=2 且 q>=cap（cap>0）视为满员跳过；
 *   - 902 march.attack 发兵：marchType 优先取 MarchType.Alliance_Mine_Build / Alliance_Mine，
 *     符号取不到时回落 constants.js 兜底值（61 已实机验证；60 为推断值）。
 *   - 活跃联盟行军只看仍在建筑上的（state 非 3/4）；返程/到家的不再阻塞下一轮派兵（2026-12-28 实机验证通过）。
 * 约束：每轮单发，等回包；被拒/结果不明停止本轮，下一拍再判；关闭即停。
 */
import { createLog } from '../../../core/log.js';
import { reactor } from '../../../core/reactor.js';
import { gameData, gameConf, l10n, march as marchApi } from '../../../core/game-api.js';
import { Battle } from '../../../core/battle.js';
import { march } from '../../../core/march.js';
import { createCycle } from '../../../core/cycle.js';
import { createDailyLedger } from '../../../core/daily-stats.js';
import { fetchWindow, CMD_GET_WORLD_INFO, pickSub } from '../../../core/map.js';
import { worldState } from '../../../core/world/state.js';
import { CODE_NOT_SENT, parseData, rejectText } from '../../../core/util.js';

import {
  CMD_ALLIANCE_GET_TERRITORY,
  CMD_GET_WORLD_POINT_MARCH,
  CMD_PUSH_USER_MARCH_INFO,
  BUILDING_TYPES,
  BUILDING_LABELS,
  DATA_CONFIG_BUILD_HONOR_CAP,
  DEFAULT_PRESET,
  DEFAULT_RECALL_MINE,
  MARCH_TYPE_ALLIANCE_MINE_BUILD,
  MARCH_TYPE_ALLIANCE_MINE,
} from './constants.js';

/** @type {ReturnType<typeof createLog>} */
const log = createLog('ALLIANCE_BUILD');

/** reactor 功能 id（菜单挂载见 core/menu.js 联盟分类） */
const FEAT_ID = 'allianceBuild';

/** 常规巡检间隔毫秒（荣誉助手 120s 同频） */
const IDLE_MS = 120 * 1000;
/**
 * 无候选/快照未就绪时的本地重查间隔：只读本地内存，不发网络请求；
 * 避免登录时联盟领地数据尚未载入，却按 120s 睡过头（实测录制即此场景）。
 */
const WAIT_MS = 15 * 1000;
/** 临时被 901/1005/902 单飞占住时的短等待（避免错过其他 feat 刚释放的窗口） */
const BUSY_MS = 30 * 1000;
/** 异常/读失败后的兜底等待 */
const BACKOFF_MS = 60 * 1000;
/**
 * 1154 远程领地快照复用/再拉间隔：本地 territoryData 未载入时按此节流，
 * 避免每个 15s 轻查都打 1154；本地已有候选时不发 1154。
 */
const TERRITORY_TTL_MS = 60 * 1000;

/** @type {object} 运行时配置（归一化后） */
var MCFG = normalizeCfg({});
/** @type {object|null} net 实例 */
var net = null;
/** @type {boolean} 安装标志 */
var installed = false;
/** @type {Array<{typeId:number,state:number,x:number,y:number,serverId:number}>|null} 1154 远程快照 */
var remoteBuildings = null;
/** @type {number} 上次尝试拉取 1154 的时间戳（含失败，用于节流） */
var remoteAt = 0;
/** @type {string} 最近一次巡检结论（面板「状态」字段展示，便于无控制台定位） */
var lastNote = '待检查';

/** @param {string} s 巡检结论摘要 */
function setNote(s) {
  lastNote = s;
}

/**
 * 今日联盟建造成功次数（按角色+服务日滚存，经 inlineStatus 内联到卡片）。
 * @type {import('../../../core/daily-stats.js').DailyLedger}
 */
const dailyLedger = createDailyLedger('pocketcc.daily.allianceBuild');

/**
 * 配置归一：合法建筑类型去重；预设 0=单兵 / 1~16；recallMine 0/1；build 默认开。
 * @param {object} raw 原始配置
 * @returns {{build:boolean,types:number[],preset:number,recallMine:number}}
 */
export function normalizeCfg(raw) {
  var c = raw || {};
  var types = BUILDING_TYPES.slice();
  if (Array.isArray(c.types)) {
    var seen = {};
    types = [];
    for (var i = 0; i < c.types.length; i++) {
      var v = Number(c.types[i]);
      if (BUILDING_TYPES.indexOf(v) >= 0 && !seen[v]) {
        seen[v] = 1;
        types.push(v);
      }
    }
  }
  var preset = parseInt(c.preset, 10);
  // 0=单兵（与参与建造同编队），1~16=预设；其余非法值回落默认预设
  if (!(preset === 0 || (preset >= 1 && preset <= 16))) preset = DEFAULT_PRESET;
  var recall =
    c.recallMine === undefined || c.recallMine === null ? DEFAULT_RECALL_MINE : c.recallMine;
  return {
    build: c.build !== false,
    types: types,
    preset: preset,
    recallMine: Number(recall) > 0 ? 1 : 0,
  };
}

/**
 * 面板预设号 1~16 → Battle 预设 (index,type)：1~8 战斗预设，9~16 采集预设（同 auto-farm 口径）；
 * 0=单兵，不走预设编队，由调用方改用最简单兵编队（返回 null）。
 * @param {number} p 面板预设号
 * @returns {{index:number,type:number}|null}
 */
export function presetArgs(p) {
  var n = parseInt(p, 10);
  if (!(n >= 1 && n <= 16)) return null;
  if (n >= 9) return { index: n - 8, type: 1 };
  return { index: n, type: 0 };
}

/**
 * 从领地快照筛出本轮候选建筑（保持原顺序，但开启参与建造时在建 State=2 优先）。
 * 仅本服、坐标有效、选中类型、符合建造/采集模式。
 * @param {object|null} snap gameData.allianceBuild() 快照
 * @param {object} cfg 归一配置
 * @param {number} serverId 当前服号
 * @returns {Array<{typeId:number,state:number,x:number,y:number,serverId:number}>}
 */
export function pickCandidates(snap, cfg, serverId) {
  var out = [];
  if (!snap || !Array.isArray(snap.buildings)) return out;
  var sid = Number(serverId) || 0;
  if (!(sid > 0)) return out;
  var allow = cfg.types || [];
  for (var i = 0; i < snap.buildings.length; i++) {
    var b = snap.buildings[i];
    if (!b) continue;
    if (!(Number(b.x) > 0) || !(Number(b.y) > 0)) continue;
    if (Number(b.serverId) !== sid) continue;
    var st = Number(b.state);
    if (st !== 2 && st !== 3) continue;
    if (allow.indexOf(Number(b.typeId)) < 0) continue;
    if (!cfg.build && st === 2) continue;
    if (cfg.build && cfg.recallMine > 0 && st === 3) continue;
    out.push({
      typeId: Number(b.typeId),
      state: st,
      x: Number(b.x),
      y: Number(b.y),
      serverId: Number(b.serverId),
    });
  }
  if (cfg.build) {
    // 参与建造模式下优先在建目标，避免已有可采建筑时一直不参与建造
    out.sort(function (a, b) {
      return (a.state === 2 ? 0 : 1) - (b.state === 2 ? 0 : 1);
    });
  }
  return out;
}

/**
 * 解析 1154 ALLIANCE_GET_TERRITORY 应答为领地快照列表。
 * 实测结构：resp.infos[] {st, id(101-109), uuid, sid(在建时带), info.point{x,y,id,pointType}}；
 * 已建条目通常不带 sid，按本服兜底；只保留状态 2/3 且坐标有效的建筑。
 * @param {object} data 1154 业务体
 * @param {number} serverId 当前服号
 * @returns {Array<{typeId:number,state:number,x:number,y:number,serverId:number}>}
 */
export function parseTerritoryBuildings(data, serverId) {
  var d = data && typeof data === 'object' ? data : {};
  var list = Array.isArray(d.infos) ? d.infos : [];
  var sid = Number(serverId) || 0;
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var it = list[i];
    if (!it) continue;
    var typeId = Number(it.id) || 0;
    var st = Number(it.st) || 0;
    if (!(typeId > 0) || (st !== 2 && st !== 3)) continue;
    var info = it.info || {};
    var pt = info.point || {};
    var x = Number(pt.x) || 0;
    var y = Number(pt.y) || 0;
    if (!(x > 0) || !(y > 0)) continue;
    var rawSid = Number(it.sid) || 0;
    out.push({
      typeId: typeId,
      state: st,
      x: x,
      y: y,
      serverId: rawSid > 0 ? rawSid : sid,
    });
  }
  return out;
}

/**
 * 汇总 1005 应答中当前驻军兵力（defenseMarchList[].armyInfoList[].armyNum）。
 * @param {object} data 1005 业务体
 * @returns {number}
 */
export function sumDefenders(data) {
  var d = data && typeof data === 'object' ? data : {};
  var list = Array.isArray(d.defenseMarchList) ? d.defenseMarchList : [];
  var sum = 0;
  for (var i = 0; i < list.length; i++) {
    var arr = (list[i] && list[i].armyInfoList) || [];
    for (var j = 0; j < arr.length; j++) {
      sum += Number(arr[j] && arr[j].armyNum) || 0;
    }
  }
  return sum;
}

/**
 * 分满撤回闸：参与建造开启 && 分满直接撤回启用 && 上限有效 && 当日荣誉已达上限。
 * @param {object} cfg 归一配置
 * @param {number} honor 当日联盟建造荣誉
 * @param {number} cap dataConfig(3500009) 上限
 * @returns {boolean}
 */
export function shouldRecallMine(cfg, honor, cap) {
  return !!(cfg && cfg.build && cfg.recallMine > 0 && cap > 0 && honor >= cap);
}

/**
 * 从 856 行军列表找当前仍占着建筑的联盟采集/在建行军。
 * 返程（state=3）与已到家（state=4）已离开建筑、不应再算「进行中」阻塞派兵，
 * 也不应被分满撤回分支重复 904（实测 14:13:55 撤回后返程行军曾误判为进行中，等到到家推送才放行）。
 * @param {object[]} ms 856 归一化行军列表
 * @param {number} mtBuild Alliance_Mine_Build 数值
 * @param {number} mtMine Alliance_Mine 数值
 * @returns {object|null}
 */
export function findAllianceMarch(ms, mtBuild, mtMine) {
  if (!Array.isArray(ms)) return null;
  for (var i = 0; i < ms.length; i++) {
    var m = ms[i];
    if (!m || (m.type !== mtBuild && m.type !== mtMine)) continue;
    if (m.state === 3 || m.state === 4) continue;
    return m;
  }
  return null;
}

/** @returns {boolean} 功能是否仍在运行 */
function aliveFn() {
  return reactor.isRunning(FEAT_ID) && !!net;
}

// ── 生命周期 ──────────────────────────────────────────────────────────
/**
 * 安装：只取网络底座（运行期按需发 856/901/1005/902）。
 * @param {object} ctx reactor 上下文
 * @returns {boolean}
 */
function install(ctx) {
  if (installed) return true;
  net = ctx.net;
  if (!net.install()) {
    net = null;
    log.warn('install failed. missing=net');
    return false;
  }
  installed = true;
  log.info('installed.');
  return true;
}

/**
 * 配置灌入：翻开关/改选项即抢跑一拍。
 * @param {object} partial toModuleCfg 产出
 * @returns {object}
 */
function configure(partial) {
  MCFG = normalizeCfg(partial);
  if (installed && reactor.isRunning(FEAT_ID)) cycle.kick();
  return MCFG;
}

/**
 * 10019 本人行军推送：仅作唤醒源（退订由 reactor 托管）。
 * 行军到达/返程/队列释放后尽快重判，不等待 120s 周期。
 */
function onUserMarchPush() {
  if (installed && reactor.isRunning(FEAT_ID)) cycle.kick();
}

/**
 * 运行：确保日账已加载，订阅行军推送唤醒并立即点火。
 * @param {object} [ctx] reactor 上下文
 */
function run(ctx) {
  dailyLedger.ensureLoaded();
  if (ctx && ctx.on && typeof ctx.on.push === 'function') {
    ctx.on.push(CMD_PUSH_USER_MARCH_INFO, onUserMarchPush);
  }
  log.info('started.');
  cycle.kick();
}

/** 停用：清掉远程领地缓存，仅日账保留。 */
function pause() {
  remoteBuildings = null;
  remoteAt = 0;
}

/**
 * 读地块实体（901 世界视口探针）：以 (x,y) 为窗心小窗查，取坐标精确命中的点。
 * @param {number} x 目标地块 game x
 * @param {number} y 目标地块 game y（领地 point.y+2）
 * @param {number} serverId 本服服号
 * @returns {Promise<{status:'ok',point:object}|{status:'busy'}|{status:'miss'}>}
 */
async function probeTile(x, y, serverId) {
  if (!net || net.isSending(CMD_GET_WORLD_INFO)) return { status: 'busy' };
  var res = await fetchWindow(net, x, y, { k: serverId, width: 20, height: 20, viewLevel: 1 });
  if (!aliveFn()) return { status: 'busy' };
  if (!res || !res.ok) return { status: 'miss' };
  var pts = res.points || [];
  for (var i = 0; i < pts.length; i++) {
    var p = pts[i];
    if (!p) continue;
    if (Number(p.x) === x && Number(p.y) === y && p.id != null) return { status: 'ok', point: p };
  }
  return { status: 'miss' };
}

/**
 * 查 1005 当前驻军兵力；读不到回 null（本候选跳过，不猜 0 强行发兵）。
 * @param {number|string} pointId 地块点号
 * @returns {Promise<number|null>}
 */
async function readDefenders(pointId) {
  if (!net || net.isSending(CMD_GET_WORLD_POINT_MARCH)) return null;
  var ret = await net.sendGuarded(CMD_GET_WORLD_POINT_MARCH, { pointId: pointId });
  if (!aliveFn()) return null;
  if (!ret || !ret.ok) return null;
  var d = parseData(ret.data);
  if (!d || typeof d !== 'object') return null;
  return sumDefenders(d);
}

/**
 * 单个候选尝试：探地块 → 容量/驻军闸 → 组编队 → 902。
 * @param {object} cand 候选建筑
 * @param {object} cur 归一配置
 * @param {number} serverId 本服服号
 * @param {number} mtBuild Alliance_Mine_Build 数值
 * @param {number} mtMine Alliance_Mine 数值
 * @returns {Promise<'skip'|'busy'|'sent'|'reject'>}
 */
async function tryCandidate(cand, cur, serverId, mtBuild, mtMine) {
  var tx = Math.round(cand.x);
  var ty = Math.round(cand.y + 2);
  if (!(tx > 0) || !(ty > 0)) return 'skip';
  var tile = await probeTile(tx, ty, serverId);
  if (!aliveFn()) return 'busy';
  if (tile.status === 'busy') return 'busy';
  if (tile.status !== 'ok') {
    log.debug('tile not found. x=%d y=%d typeId=%d', tx, ty, cand.typeId);
    return 'skip';
  }
  var pt = tile.point;
  var subs = ['b', 'm', 't', 'p', 'r'];
  var bid = Number(pickSub(pt, subs, ['bid'])) || 0;
  if (!(bid > 0)) {
    log.debug('tile bid unreadable. x=%d y=%d pointType=%s', tx, ty, pt.pointType);
    return 'skip';
  }
  // 以地块实时状态为准（本地/1154 快照可能滞后于直接 902 后的服务端状态）
  var tileSt = Number(pickSub(pt, subs, ['st'])) || 0;
  var st = tileSt === 2 || tileSt === 3 ? tileSt : cand.state;
  if (!cur.build && st === 2) {
    log.debug('building state=2 but build mode off, skip. bid=%d', bid);
    return 'skip';
  }
  if (cur.build && cur.recallMine > 0 && st === 3) {
    log.debug('building state=3 but recallMine mode, skip. bid=%d', bid);
    return 'skip';
  }
  var row = l10n.tableRow('ALLIANCE_BUILDING', bid);
  var cap = row ? Number(row.force_capacity) || 0 : 0;
  if (!(cap > 0)) {
    log.debug('ALLIANCE_BUILDING.force_capacity unavailable. bid=%d', bid);
    return 'skip';
  }
  if (st === 2) {
    var q = await readDefenders(pt.id);
    if (!aliveFn()) return 'busy';
    if (q == null) {
      log.debug('1005 defenders unknown, skip candidate. pointId=%s', pt.id);
      return 'skip';
    }
    if (q > 0 && q >= cap) {
      log.debug('building full, skip. bid=%d q=%d cap=%d', bid, q, cap);
      return 'skip';
    }
  }
  var data;
  var single = st === 2 || cur.preset === 0;
  if (single) {
    data = new Battle().plan().minimal().build();
  } else {
    var pa = presetArgs(cur.preset);
    data = new Battle().plan().preset(pa.index, pa.type).adjust({ autoFill: false }).build();
    if (data && data.presetHasHeroes && (!data.heroList || !data.heroList.length)) {
      log.debug('gather preset heroes unavailable, skip. preset=%d', cur.preset);
      return 'skip';
    }
  }
  if (!data || !Array.isArray(data.armyListNew) || !data.armyListNew.length) {
    log.debug('no dispatchable troops, skip. state=%d preset=%d', st, cur.preset);
    return 'skip';
  }
  var ret = await march.attack({
    marchType: st === 2 ? mtBuild : mtMine,
    target: { x: tx, y: ty },
    data: data,
  });
  if (!aliveFn()) return 'busy';
  if (ret && ret.ok) {
    dailyLedger.bump('build', 1);
    setNote(st === 2 ? '已派单兵参与建造' : '已派兵采集联盟建筑');
    log.info(
      'dispatched. state=%d typeId=%d bid=%d x=%d y=%d preset=%s',
      st,
      cand.typeId,
      bid,
      tx,
      ty,
      single ? 'single' : String(cur.preset),
    );
    return 'sent';
  }
  if (ret && ret.code === CODE_NOT_SENT) {
    setNote('902 未发出（闸门/发送失败）');
    log.warn('902 not sent (gate/send error). state=%d x=%d y=%d', st, tx, ty);
    return 'busy';
  }
  setNote('902 被拒绝：' + rejectText(ret));
  log.info(
    '902 rejected. code=%s reason=%s state=%d bid=%d x=%d y=%d',
    ret ? ret.code : '?',
    rejectText(ret),
    st,
    bid,
    tx,
    ty,
  );
  return 'reject';
}

/**
 * 主动拉取 1154 联盟领地列表并缓存（本地 territoryData 未载入或本地无候选时使用）。
 * 失败也记录 remoteAt 做节流，不在每个 15s 轻查里反复重试。
 * @param {number} serverId 本服服号
 * @returns {Promise<boolean>} 是否刷新成功
 */
async function refreshRemoteTerritory(serverId) {
  if (!net || net.isSending(CMD_ALLIANCE_GET_TERRITORY)) return false;
  remoteAt = Date.now();
  var ret = await net.sendGuarded(CMD_ALLIANCE_GET_TERRITORY, {});
  if (!aliveFn()) return false;
  if (!ret || !ret.ok) {
    remoteBuildings = null;
    log.debug('1154 territory failed. code=%s reason=%s', ret ? ret.code : '?', rejectText(ret));
    return false;
  }
  var d = parseData(ret.data);
  // 容忍一层 {data:...} / {d:...} 包装
  if (d && typeof d === 'object' && !Array.isArray(d.infos)) {
    var wrapped = parseData(d.data || d.d);
    if (wrapped && typeof wrapped === 'object' && Array.isArray(wrapped.infos)) d = wrapped;
  }
  if (!d || typeof d !== 'object') {
    remoteBuildings = null;
    log.debug('1154 territory body unreadable.');
    return false;
  }
  remoteBuildings = parseTerritoryBuildings(d, serverId);
  log.debug('1154 territory refreshed. buildings=%d', remoteBuildings.length);
  return true;
}

/**
 * 单拍：基本闸 → 行军快照 → 分满撤回或目标派兵。
 * @returns {Promise<number>} 下拍延迟毫秒
 */
async function cyclePass() {
  if (!net) return IDLE_MS;
  // 仅本服图：领地坐标属于本服世界图，跨服图下探点/发兵会指向错误目标
  var mk = worldState.mapKind();
  if (mk !== worldState.KIND.homeland) {
    log.debug('not homeland map (kind=%s), hold.', mk);
    return IDLE_MS;
  }
  var nowSec = Math.floor(gameData.serverTime() || 0);
  if (!(nowSec > 0)) {
    log.warn('server time unreadable, skip pass.');
    return BACKOFF_MS;
  }
  var zeroMs = gameData.serverDayStartMs(nowSec * 1000);
  if (!(zeroMs > 0)) {
    log.debug('server day zero unreadable, skip pass.');
    return IDLE_MS;
  }
  // 日切首小时不执行（荣誉助手 SystemZeroTime+3600 同口径）
  if (nowSec - zeroMs / 1000 <= 3600) {
    log.debug('first hour after server day reset, hold.');
    return IDLE_MS;
  }
  var cur = normalizeCfg(MCFG);
  var snap = gameData.allianceBuild();
  if (!snap || !(snap.serverId > 0)) {
    // 登录初期角色数据可能尚未载入：本地短等，不提前打 856/901
    setNote('角色数据未就绪');
    log.debug('alliance building meta unavailable, quick wait.');
    return WAIT_MS;
  }
  var cands = snap.buildings ? pickCandidates(snap, cur, snap.serverId) : [];
  if (!cands.length) {
    // 本地 territoryData 可能未载入（实测登录后不开联盟界面就没有 1154）；
    // 用 1154 远程快照兜底，按 TTL 节流，空档期只做 15s 本地轻查
    var nowMs = Date.now();
    if (!remoteBuildings || nowMs - remoteAt >= TERRITORY_TTL_MS) {
      await refreshRemoteTerritory(snap.serverId);
      if (!aliveFn()) return IDLE_MS;
    }
    if (remoteBuildings && remoteBuildings.length) {
      cands = pickCandidates({ buildings: remoteBuildings }, cur, snap.serverId);
    }
  }
  var capHonor = Number(gameConf.dataConfig(DATA_CONFIG_BUILD_HONOR_CAP)) || 0;
  var recallPossible = shouldRecallMine(cur, snap.honor, capHonor);
  if (!cands.length && !recallPossible) {
    // 无候选（远程也未拉到目标/全部处理完）：只读缓存短查，不发 856/901
    if (remoteBuildings === null) setNote('1154 领地读取失败');
    else setNote('暂无可处理的联盟建筑（领地 ' + remoteBuildings.length + ' 条）');
    log.debug('no eligible alliance building, quick wait.');
    return WAIT_MS;
  }
  // 运行时枚举可能因符号漂移取不到，使用实录/推断兜底值（见 constants.js）
  var mtBuild = marchApi.typeOf('allianceMineBuild', MARCH_TYPE_ALLIANCE_MINE_BUILD);
  var mtMine = marchApi.typeOf('allianceMine', MARCH_TYPE_ALLIANCE_MINE);
  var ms = await march.confirmedList();
  if (!aliveFn()) return IDLE_MS;
  if (!ms) {
    setNote('856 行军列表读取失败');
    log.debug('856 march list unreadable, skip pass.');
    return BACKOFF_MS;
  }
  var b = findAllianceMarch(ms, mtBuild, mtMine);
  if (b) {
    if (recallPossible) {
      var rr = await march.recall(b.id);
      if (!aliveFn()) return IDLE_MS;
      if (rr && rr.ok) {
        setNote('荣誉已满，已撤回联盟行军');
        log.info('recalled alliance march (honor full). id=%s', b.id);
      } else {
        setNote('荣誉已满，904 撤回失败');
        log.info('904 recall failed (honor full). id=%s', b.id);
      }
      return IDLE_MS;
    }
    setNote('已有联盟行军进行中');
    log.debug('alliance mine/build march active (id=%s type=%s), hold.', b.id, b.type);
    return IDLE_MS;
  }
  // 荣誉已满：即使当前没有联盟行军，也必须停止本轮派兵（荣誉助手同口径）
  if (recallPossible) {
    setNote('荣誉已满，停止派兵');
    log.debug('honor cap reached, stop dispatch.');
    return IDLE_MS;
  }
  if (!cands.length) return IDLE_MS;
  // 队列满不撤已有采集（用户口径），等有队列再发（10019 推送会提前唤醒）
  if (!march.canMarch(1)) {
    setNote('行军队列已满');
    log.debug('no free march slot, hold.');
    return IDLE_MS;
  }
  for (var j = 0; j < cands.length; j++) {
    var res = await tryCandidate(cands[j], cur, snap.serverId, mtBuild, mtMine);
    if (!aliveFn()) return IDLE_MS;
    if (res === 'busy') return BUSY_MS;
    if (res === 'sent' || res === 'reject') return IDLE_MS;
  }
  setNote('目标均跳过（满员/不可派/状态变化）');
  return IDLE_MS;
}

/** 个拍异常兜底：把错误摘要写到面板状态，再交给 createCycle 记日志/退避。 */
async function cyclePassGuarded() {
  try {
    return await cyclePass();
  } catch (e) {
    setNote('执行异常：' + (e && e.message ? e.message : String(e)));
    throw e;
  }
}

const cycle = createCycle({
  log: log,
  alive: aliveFn,
  run: cyclePassGuarded,
  fallback: BACKOFF_MS,
});

// ── 面板 fields ───────────────────────────────────────────────────────
/**
 * @returns {object[]}
 */
function buildFields() {
  var presetOptions = [{ value: 0, label: '单兵' }];
  for (var i = 1; i <= 16; i++) presetOptions.push({ value: i, label: '预设 ' + i });
  var typeOptions = BUILDING_TYPES.map(function (id) {
    return { value: id, label: BUILDING_LABELS[id] };
  });
  return [
    {
      key: '_abInfo',
      type: 'text',
      label: '今日',
      get: function () {
        if (!dailyLedger.loaded()) return '—';
        return '参与建造 ' + dailyLedger.get('build') + ' 次';
      },
    },
    {
      key: '_abState',
      type: 'text',
      label: '状态',
      get: function () {
        return lastNote;
      },
    },
    {
      key: 'build',
      label: '参与建造',
      type: 'checkbox',
      hint: '开启后对在建（State=2）的联盟领地建筑派单兵参与建造，满员自动跳过；关闭后仅采集已建建筑。固定单兵最简编队。',
    },
    {
      key: 'types',
      label: '建筑类型',
      type: 'multiopts',
      options: typeOptions,
      hint: '仅处理所选类型的联盟领地建筑；取消全部则不处理任何目标。',
    },
    {
      key: 'preset',
      label: '采集编队',
      type: 'select',
      options: presetOptions,
      hint: '仅对已建（State=3）建筑采集时使用，默认单兵（最简编队）；1~8 为战斗预设、9~16 为采集预设。参与建造始终使用单兵最简编队。',
    },
    {
      key: 'recallMine',
      label: '分满直接撤回',
      type: 'select',
      options: [
        { value: 0, label: '建完继续采集' },
        { value: 1, label: '分满直接撤回' },
      ],
      hint: '开启参与建造时生效：当日联盟建造荣誉达到上限后，撤回本人联盟采集/在建行军并停止派兵。行军队列已满时不会撤回其他采集队。',
    },
  ];
}

// ── 注册 ──────────────────────────────────────────────────────────────
reactor.register({
  id: FEAT_ID,
  label: '联盟建造',
  storageKey: 'pocketcc.feat.allianceBuild',
  symbols: [
    'dataCenter',
    'tableManager',
    'tableName',
    'marchType',
    'presetMarch',
    'heroController',
    'formationAdv',
    'marchStorage',
  ],
  places: ['base', 'world'],
  // homeland + kvk 赛季内允许运行，但 cycle 内只在本服图（mapKind===homeland）动作
  kinds: ['homeland', 'kvk'],
  offInCombat: true,
  defaults: {
    enabled: false,
    build: true,
    types: BUILDING_TYPES.slice(),
    preset: DEFAULT_PRESET,
    recallMine: DEFAULT_RECALL_MINE,
  },
  fields: buildFields(),
  toModuleCfg: function (c) {
    return normalizeCfg(c);
  },
  // v2：分满直接撤回改为默认开启（旧版默认 0 的存档一并迁移，用户仍可手动改回建完继续采集）
  version: 2,
  migrate: function (c, from) {
    var out = Object.assign({}, c);
    if (!(from >= 2)) out.recallMine = DEFAULT_RECALL_MINE;
    return out;
  },
  install: install,
  configure: configure,
  run: run,
  pause: pause,
});
