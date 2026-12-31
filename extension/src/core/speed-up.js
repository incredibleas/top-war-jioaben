/**
 * core/speed-up.js —— 行军加速道具选型（地图轴）
 *
 * 为什么需要单点收口：920 的 itemId 不是全局常量。本服图用 520001（普通 25%）/520002（高级 50%），
 * KVK 图用 kvk_data_config 140005 的专属池（按形态表前缀 + 赛季切片，C4 5200044|5200045、
 * C8 6200035|6200036，顺序即普通/高级）。两套池子互不通用：拿本服池去打 KVK 图上派出的行军用错道具。
 *
 * 地图判据只认 mapKind（mapType 口径，「此刻渲染的是哪张图」），不认 isKVK 形态位——永恒八国整季
 * 都能在本服图与 KVK 图之间来回切，形态位为真不代表站在 KVK 图上（同 kvk-gather 引擎门控口径）。
 *
 * 读不到就停手：站在 KVK 图但 140005 解析不出 → 返回 normal/advanced 全 0，调用方整轮不发 920，
 * 绝不回落到本服池（与 kvk-gather `speed-items-unreadable` 同一纪律）。
 * mapKind 为空串（mapType 表外/登录未就绪）时按本服池放行：此刻两个方向都是猜，沿用既有行为
 * 以免本服图用户被无谓停掉加速；这是已知取舍，不是覆盖 KVK 的兜底。
 */
import { createLog } from './log.js';
import { march } from './march.js';
import { worldState } from './world/state.js';
import { kvk } from './acl/kvk.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=SPEEDUP） */
const log = createLog('SPEEDUP');

/**
 * 地图档是否为 KVK 图（kvk_c4 / kvk_c8 / kvk_c8s2）。
 * @param {string} mk worldState.mapKind() 值
 * @returns {boolean}
 */
export function isKvkMap(mk) {
  return String(mk || '').indexOf('kvk_') === 0;
}

/**
 * 纯函数：按地图档与 KVK 道具池选普通/高级道具。
 * @param {string} mk 地图档（worldState.mapKind() 口径）
 * @param {Array<{id:number}|number>|null} pool 140005 解析结果（kvk.kvkSpeedItems()）
 * @returns {{normal:number, advanced:number, kvk:boolean}} 0 = 不可用（调用方不发 920）
 */
export function pickSpeedUpItems(mk, pool) {
  if (!isKvkMap(mk)) {
    return {
      normal: march.ITEM_SPEED_UP_NORMAL,
      advanced: march.ITEM_SPEED_UP_ADVANCED,
      kvk: false,
    };
  }
  var ids = [];
  if (Array.isArray(pool)) {
    for (var i = 0; i < pool.length; i++) {
      var v = pool[i];
      var id = v && typeof v === 'object' ? Number(v.id) : Number(v);
      if (!(id > 0)) continue;
      id = id | 0;
      if (ids.indexOf(id) < 0) ids.push(id);
    }
  }
  if (!ids.length) return { normal: 0, advanced: 0, kvk: true };
  // 池里只有一支时普通/高级同用这一支（不臆造第二支）；顺序=普通在前、高级在后
  return { normal: ids[0], advanced: ids.length > 1 ? ids[1] : ids[0], kvk: true };
}

/** @type {string} 已告警过的地图档（同一档只刷一行，避免每支行军一条 warn） */
var warnedMapKind = '';

/**
 * 读当前 KVK 专属加速池（表未就绪/符号缺失回 []）。
 * @returns {Array<{type:number,id:number}>}
 */
function readKvkPool() {
  try {
    var pool = kvk.kvkSpeedItems();
    return Array.isArray(pool) ? pool : [];
  } catch (e) {
    return [];
  }
}

/** @returns {string} 当前地图档（读不出回 ''） */
function currentMapKind() {
  try {
    return String(worldState.mapKind() || '');
  } catch (e) {
    return '';
  }
}

/**
 * 此刻该用的加速道具（普通/高级）。
 * @returns {{normal:number, advanced:number, kvk:boolean}}
 */
export function speedUpItems() {
  var mk = currentMapKind();
  var onKvk = isKvkMap(mk);
  var sel = pickSpeedUpItems(mk, onKvk ? readKvkPool() : null);
  if (onKvk && !sel.normal && warnedMapKind !== mk) {
    warnedMapKind = mk;
    log.warn('on kvk map but 140005 speed items unreadable; acceleration skipped. map=%s', mk);
  }
  return sel;
}

/**
 * 当日加速日账键要汇总的道具 id：本服常量的同档，再加上「当前 KVK 池」里同档那一支。
 * 日账仍按 `accel<itemId>` 逐道具记（920 受理即扣），面板按本函数求和即可跨两套池子读数。
 * 池里只有一支（普通）时只计入普通行，不在高级行重复计同一笔。
 * @param {'normal'|'advanced'} kind 加速档
 * @returns {number[]}
 */
export function speedUpLedgerIds(kind) {
  var advanced = kind === 'advanced';
  var out = [advanced ? march.ITEM_SPEED_UP_ADVANCED : march.ITEM_SPEED_UP_NORMAL];
  var ids = [];
  var pool = readKvkPool();
  for (var i = 0; i < pool.length; i++) {
    var id = pool[i] && Number(pool[i].id) > 0 ? Number(pool[i].id) | 0 : 0;
    if (id > 0 && ids.indexOf(id) < 0) ids.push(id);
  }
  var kvkId = advanced ? (ids.length > 1 ? ids[1] : 0) : ids.length ? ids[0] : 0;
  if (kvkId > 0 && out.indexOf(kvkId) < 0) out.push(kvkId);
  return out;
}
