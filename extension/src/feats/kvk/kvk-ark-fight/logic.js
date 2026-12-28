/**
 * KVK 赛季 · 参与方舟争夺纯逻辑层：配置归一、方舟目录派生、场次时间窗、队列目标选择、状态文案。
 *
 * 无网络/无定时器；游戏数据一律只读，读不到 fail-closed（回空/—/null），不猜、不伪造成功。
 * 方舟目录口径（§3.5）：`kvk_ark_resource(season_id, type=1).target_id` → `kvk_building.build_type=10`，
 * 按建筑 id 升序编号 1号–N号；场次参数 `kvk_building.param1` → `fr_kvk_ark_match`（跨形态共享表）。
 */
import {
  ARK_ADVANCE_SEC,
  ARK_MAX_ROWS,
  ARK_PRESET_MAX,
  FARM_MARCH_TYPES,
  MARCH_TYPE_TO_KVK_WORLD_BUILD,
} from './constants.js';
import {
  arkKey,
  arkPosFromSmallMap,
  deriveArks,
  getArkPosCache,
  parseCoord,
  setArkPosCache,
} from '../../../core/kvk-ark-meta.js';
import { isRelicTarget } from '../../../core/resource.js';

export { arkKey, arkPosFromSmallMap, deriveArks, getArkPosCache, parseCoord, setArkPosCache };

/**
 * 配置默认值（严格 4 键，rows 每次新数组）。空队列 = 不派兵，需用户显式添加。
 * @returns {{enabled:boolean,rotation:string,rows:Array<{preset:number,arks:number[]}>,recallFarm:boolean}}
 */
export function buildDefaults() {
  return {
    enabled: false,
    rotation: 'onReturn',
    rows: [],
    recallFarm: false,
  };
}

/** 安全调用只读 API（异常回 fallback） */
function safe(fn, fallback) {
  try {
    var v = fn();
    return v === undefined ? fallback : v;
  } catch (e) {
    return fallback;
  }
}

/** 有限数（null/空串/布尔/NaN 回 null） */
function num(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  var n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * 队列行归一：最多 8 行；1–8 战斗预设整表互斥（一支编队不能同时派两座方舟），
 * 0 单兵不占编队、允许多行重复；冲突/越界回退单兵；
 * arks 取正整数序号去重升序（全不选保留空数组 = 该队不派）。
 * @param {*} rows
 * @returns {Array<{preset:number,arks:number[]}>}
 */
export function normalizeRows(rows) {
  if (!Array.isArray(rows)) return [];
  var out = [];
  var used = {};
  for (var i = 0; i < rows.length && out.length < ARK_MAX_ROWS; i++) {
    var r = rows[i];
    if (!r || typeof r !== 'object') continue;
    var preset = num(r.preset);
    if (
      preset == null ||
      !Number.isInteger(preset) ||
      preset < 0 ||
      preset > ARK_PRESET_MAX ||
      (preset !== 0 && used[preset])
    ) {
      preset = 0;
    }
    if (preset !== 0) used[preset] = true;
    var arks = [];
    if (Array.isArray(r.arks)) {
      var seen = {};
      for (var j = 0; j < r.arks.length; j++) {
        var no = num(r.arks[j]);
        if (no == null || !Number.isInteger(no) || no < 1 || seen[no]) continue;
        seen[no] = true;
        arks.push(no);
      }
      arks.sort(function (a, b) {
        return a - b;
      });
    }
    out.push({ preset: preset, arks: arks });
  }
  return out;
}

/**
 * 配置归一（严格 4 键，深拷贝队列行）；rotation 只认 onReturn / perRound（缺省 onReturn）。
 * @param {*} c
 * @returns {{enabled:boolean,rotation:string,rows:Array<{preset:number,arks:number[]}>,recallFarm:boolean}}
 */
export function normalizeCfg(c) {
  var raw = c && typeof c === 'object' ? c : {};
  return {
    enabled: !!raw.enabled,
    rotation: raw.rotation === 'perRound' ? 'perRound' : 'onReturn',
    rows: normalizeRows(raw.rows),
    recallFarm: !!raw.recallFarm,
  };
}

/** 按序号取方舟（1-based；无命中回 null） */
export function arkByNo(arks, no) {
  if (!Array.isArray(arks)) return null;
  var n = num(no);
  if (n == null) return null;
  for (var i = 0; i < arks.length; i++) if (arks[i] && arks[i].no === n) return arks[i];
  return null;
}

/**
 * 场次时间窗（与 `EightCountryController._frHotSpringRound` / `FrHotSpringActivityPanelPointCtrl` 同构）：
 * `r0 = stages[1] + first_time`；`fight_duration` 战斗 + `peace_time` 休战为一个日周期。
 * `now >= stages[last]` → 结束；`now < r0` → 未开；否则按周期滚动。
 * 派兵闸：`now >= 本场 start - advanceSec`（争夺中恒可派；备战场次开前 advanceSec 内可提前派）。
 * @param {object} match fr_kvk_ark_match 行（first_time/fight_duration/peace_time）
 * @param {number} stageStart stages[1]
 * @param {number} stageEnd stages[last]
 * @param {number} nowSec 服务器时间（秒）
 * @param {number} [advanceSec]
 * @returns {{phase:string,round:number,start:number,end:number,remain:number,canDispatch:boolean}|null}
 */
export function arkWindow(match, stageStart, stageEnd, nowSec, advanceSec) {
  if (!match || typeof match !== 'object') return null;
  var first = num(match.first_time);
  var fight = num(match.fight_duration);
  var peace = num(match.peace_time);
  var bt = num(stageStart);
  var et = num(stageEnd);
  var now = num(nowSec);
  if (first == null || fight == null || peace == null) return null;
  if (!(fight > 0) || peace < 0 || bt == null || et == null || now == null) return null;
  var adv = num(advanceSec);
  if (adv == null || adv < 0) adv = ARK_ADVANCE_SEC;
  if (now >= et) {
    return { phase: 'ended', round: 0, start: 0, end: 0, remain: 0, canDispatch: false };
  }
  var r0 = bt + first;
  if (now < r0) {
    return {
      phase: 'before',
      round: 1,
      start: r0,
      end: r0 + fight,
      remain: r0 - now,
      canDispatch: r0 - now <= adv,
    };
  }
  var cycle = fight + peace;
  var rounds = Math.floor((now - r0) / cycle);
  var start = r0 + rounds * cycle;
  var offset = now - start;
  if (offset < fight) {
    return {
      phase: 'fight',
      round: rounds + 1,
      start: start,
      end: start + fight,
      remain: start + fight - now,
      canDispatch: true,
    };
  }
  var next = start + cycle;
  return {
    phase: 'peace',
    round: rounds + 1,
    start: next,
    end: next + fight,
    remain: next - now,
    canDispatch: next - now <= adv,
  };
}

/** 秒 → HH:MM:SS（负/非法归 00:00:00） */
export function hhmmss(sec) {
  var n = num(sec);
  if (n == null || n < 0) n = 0;
  n = Math.floor(n);
  var h = Math.floor(n / 3600);
  var m = Math.floor((n % 3600) / 60);
  var s = n % 60;
  var pad = function (v) {
    return v < 10 ? '0' + v : String(v);
  };
  return pad(h) + ':' + pad(m) + ':' + pad(s);
}

/**
 * 场次窗口文案（状态卡第二行；单行短文案）。
 * @param {object|null} win arkWindow 结果
 * @returns {string}
 */
export function phaseText(win) {
  if (!win || typeof win !== 'object') return '—';
  if (win.phase === 'ended') return '活动已结束';
  if (win.phase === 'fight') return '第 ' + win.round + ' 场争夺中 · 剩 ' + hhmmss(win.remain);
  return '第 ' + win.round + ' 场 ' + hhmmss(win.remain) + ' 后开启';
}

/**
 * 全形态/批次聚合的阶段文案：优先正在争夺的批次，其次最早开启的一场；全不可读回 —。
 * @param {object} k kvk API
 * @param {number} nowMs 本地时刻（ms）
 * @returns {string}
 */
export function formatPhase(k, nowMs) {
  var arks = deriveArks(k);
  if (!arks.length) return '—';
  var bt = safe(function () {
    return k.stage1();
  }, null);
  var et = safe(function () {
    return k.stageLast();
  }, null);
  var nowSec = Math.floor(Number(nowMs) / 1000);
  if (!(nowSec > 0))
    nowSec = safe(function () {
      return k.serverTime();
    }, 0);
  var seen = {};
  var bestFight = null;
  var bestNext = null;
  var anyWindow = false;
  for (var i = 0; i < arks.length; i++) {
    var p = arks[i].param1;
    if (!p || seen[p]) continue;
    seen[p] = true;
    var match = safe(function () {
      return k.arkMatchRow(p);
    }, null);
    var win = arkWindow(match, bt, et, nowSec);
    if (!win) continue;
    anyWindow = true;
    if (win.phase === 'fight') {
      if (!bestFight || win.remain < bestFight.remain) bestFight = win;
    } else if (win.phase !== 'ended') {
      if (!bestNext || win.start < bestNext.start) bestNext = win;
    }
  }
  if (bestFight) return phaseText(bestFight);
  if (bestNext) return phaseText(bestNext);
  if (!anyWindow) return '—';
  return '活动已结束';
}

/** KVK 赛季文案（未开启/形态不可读回 —） */
export function kvkSeasonText(k) {
  var api = k || {};
  if (
    !safe(function () {
      return !!api.isKVK();
    }, false)
  )
    return '—';
  var name = safe(function () {
    return api.formName();
  }, '');
  if (!name) return '—';
  var season = safe(function () {
    return api.seasonId();
  }, 0);
  return season ? name + ' · 第 ' + season + ' 季' : name;
}

/**
 * 方舟坐标占用投影：marchType=41 且在途/驻守（非返程/到家）的行军，按目标坐标建索引。
 * @param {object[]} marches march.list() 结果
 * @returns {Map<string,object>}
 */
export function arkOccupancy(marches) {
  var map = new Map();
  if (!Array.isArray(marches)) return map;
  for (var i = 0; i < marches.length; i++) {
    var m = marches[i];
    if (!m || typeof m !== 'object') continue;
    if ((m.type | 0) !== MARCH_TYPE_TO_KVK_WORLD_BUILD) continue;
    if (!m.isOccupying) continue;
    var key = arkKey(m.target);
    if (!key || map.has(key)) continue;
    map.set(key, m);
  }
  return map;
}

/**
 * 选本行本拍的目标方舟：只在行内 arks 中挑未被占用/未被同拍其它行预留、且场次窗口可派的；
 * 轮换取「序号大于上次派驻序号」的第一个（回头再取最小），无可派回 null。
 * @param {{preset:number,arks:number[]}} row 队列行
 * @param {object[]} arks 派生方舟
 * @param {Map<string,object>} occupied 占用投影
 * @param {Set<number>} reserved 同拍已分配序号
 * @param {number} lastNo 本行上次派驻序号（0=未知）
 * @param {function(object):object} windowOf 方舟 → arkWindow
 * @returns {object|null}
 */
export function pickArk(row, arks, occupied, reserved, lastNo, windowOf) {
  if (!row || !Array.isArray(row.arks) || !Array.isArray(arks)) return null;
  var avail = [];
  for (var i = 0; i < row.arks.length; i++) {
    var ark = arkByNo(arks, row.arks[i]);
    if (!ark) continue;
    if (reserved && reserved.has(ark.no)) continue;
    var key = arkKey(ark);
    if (!key || (occupied && occupied.has(key))) continue;
    var win = null;
    try {
      win = windowOf ? windowOf(ark) : null;
    } catch (e) {
      win = null;
    }
    if (!win || !win.canDispatch) continue;
    avail.push({ ark: ark, win: win });
  }
  if (!avail.length) return null;
  var last = num(lastNo) || 0;
  for (var j = 0; j < avail.length; j++) if (avail[j].ark.no > last) return avail[j];
  return avail[0];
}

/**
 * 取至多 limit 条可撤的普通田行军（让出名额）：marchType 3/26，排除遗迹田与待撤集合；
 * 优先去程在途（浪费最少、返家最快）。
 * @param {object[]} marches march.list() 结果
 * @param {Set<string>|object} pendingRecall 待撤 marchId 集合
 * @param {number} [limit=1]
 * @returns {string[]}
 */
export function pickRecallableFarm(marches, pendingRecall, limit) {
  var cap = num(limit);
  if (cap == null || cap < 1) cap = 1;
  var transit = [];
  var harvesting = [];
  if (!Array.isArray(marches)) return [];
  for (var i = 0; i < marches.length; i++) {
    var m = marches[i];
    if (!m || typeof m !== 'object') continue;
    var mt = m.type | 0;
    if (FARM_MARCH_TYPES.indexOf(mt) === -1) continue;
    if (mt === 3 && isRelicTarget(m.target)) continue;
    var id = m.id == null ? '' : String(m.id);
    if (!id) continue;
    if (pendingRecall && typeof pendingRecall.has === 'function' && pendingRecall.has(id)) continue;
    if ((m.state | 0) === 1) transit.push(id);
    else harvesting.push(id);
  }
  return transit.concat(harvesting).slice(0, cap);
}

/**
 * 902 应答里的 marchId（`marchInfo.marchId` 十进制字符串，>2^53 安全）；取不到回 ''（调用方不得盲发 904）。
 * @param {*} data net.Ret.data（已 parse 的对象）
 * @returns {string}
 */
export function marchIdOf(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return '';
  var mi = data.marchInfo && typeof data.marchInfo === 'object' ? data.marchInfo : data;
  var raw = mi.marchId != null ? mi.marchId : null;
  if (raw == null) return '';
  var s = String(raw).trim();
  return s && s !== '0' ? s : '';
}

/** 战斗计划是否至少带 1 个兵（空计划不派） */
export function countTroops(plan) {
  if (!plan || typeof plan !== 'object') return 0;
  var total = 0;
  var list = plan.armyListNew;
  if (Array.isArray(list)) {
    for (var i = 0; i < list.length; i++) {
      var a = list[i];
      total += (a && a.armyNum) | 0;
    }
  }
  if (plan.extraArmy) total += plan.extraArmy.armyNum | 0;
  return total > 0 ? total : 0;
}

/**
 * 预设英雄是否已被其它在途 marching 占用（同一份英雄不能同时出征两队）。
 * @param {object[]} marches march.list() 结果
 * @param {number[]} heroIds 预设英雄 id
 * @returns {boolean}
 */
export function isPresetHeroBusy(marches, heroIds) {
  if (!Array.isArray(marches) || !Array.isArray(heroIds) || !heroIds.length) return false;
  var want = new Set();
  for (var i = 0; i < heroIds.length; i++) {
    var id = num(heroIds[i]);
    if (id != null) want.add(id);
  }
  if (!want.size) return false;
  for (var j = 0; j < marches.length; j++) {
    var march = marches[j];
    if (!march || typeof march !== 'object') continue;
    if ((march.state | 0) === 4) continue;
    var raw = march.raw || {};
    var hsi = raw.heroStateInfo;
    if (hsi && Array.isArray(hsi.heroIds)) {
      for (var a = 0; a < hsi.heroIds.length; a++) {
        if (want.has(num(hsi.heroIds[a]))) return true;
      }
    }
    if (Array.isArray(raw.heroInfoList)) {
      for (var b = 0; b < raw.heroInfoList.length; b++) {
        var h = raw.heroInfoList[b];
        if (h && h.id != null && want.has(num(h.id))) return true;
      }
    }
  }
  return false;
}

/** 运行原因 → 文案（未列出的按「运行中」展示，具体原因留在日志） */
var REASON_TEXT = {
  'no-queue-configured': '未配置队列',
  'no-selected-ark': '队列未指定方舟',
  'ark-table-unreadable': '方舟表未就绪',
  'match-unreadable': '场次表未就绪',
  'time-unreadable': '活动时间未就绪',
  'march-unreadable': '行军数据未就绪',
  'not-on-kvk-map': '已切离 KVK 地图 · 待命',
  'kvk-off': '非 KVK 赛季',
  'season-ended': '赛季已结束',
  'own-server-readonly': '本服只读 · 待命',
  'open-status-unreadable': '赛季状态未知',
  'wait-window': '等待争夺开启',
  occupied: '驻守中',
  recalling: '撤回中 · 等回城',
  'recall-farm': '名额不足 · 已撤普通田',
  'no-free-slot': '名额不足 · 等待空位',
  'march-sending': '出征在途',
  'attack-ok': '已派兵',
  'attack-rejected': '派兵被拒',
  'plan-empty': '预设无可用部队',
  'plan-failed': '预设构建失败',
  'heroes-unavailable': '预设英雄不可用',
  'heroes-missing': '预设英雄未就绪',
  'hero-busy-march': '预设英雄在外',
  'hero-status-unavailable': '英雄状态未就绪',
  'hero-status-unreadable': '英雄状态不可读',
  'battle-unavailable': '战斗模块未就绪',
  'not-alive': '已停止',
  'tick-error': '运行异常',
};

/**
 * 运行状态文案（状态卡第四行）。
 * @param {{enabled:boolean,liveReady:boolean,reason:string,wakeAt:number,now:number}} opt
 * @returns {string}
 */
export function formatRunStatus(opt) {
  var o = opt || {};
  if (!o.enabled) return '已停用';
  if (!o.liveReady) return '待实机校准 · 不发包';
  var text = REASON_TEXT[o.reason] || '运行中';
  if (
    (o.reason === 'wait-window' || !o.reason) &&
    Number.isFinite(o.wakeAt) &&
    Number.isFinite(o.now) &&
    o.wakeAt > o.now
  ) {
    return text + ' · 下一拍 ' + Math.ceil((o.wakeAt - o.now) / 1000) + 's';
  }
  return text;
}
