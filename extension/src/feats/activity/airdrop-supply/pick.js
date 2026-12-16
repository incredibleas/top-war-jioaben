/**
 * 空投补给 · 纯策略层（无游戏/浏览器依赖，便于单测）
 *
 * 口径对齐「参考插件分析记忆」空投补给条目：
 *   - 金档 item>50、普通档 0<item<=50，轮询只认 state=0 的未处理点；
 *   - 金色严格优先：金档启用且当日次数未满时，即使场上有普通点也等待，不跑普通；
 *   - 同档按「离本人主城距离」取最近点（荣誉助手 execute 的 sort 同口径）。
 */
import { GOLD_ITEM_THRESHOLD, UNLIMITED } from './constants.js';

/** @type {number} 普通空投档位（设置数组下标 0） */
export const TIER_NORMAL = 0;
/** @type {number} 金色空投档位（设置数组下标 1） */
export const TIER_GOLD = 1;

/**
 * 按 item 值分档。
 * @param {*} item 点位 item 原值
 * @returns {number} TIER_GOLD / TIER_NORMAL / -1（非正数无法分档）
 */
export function tierOfItem(item) {
  var n = Number(item);
  if (!(n > 0)) return -1;
  return n > GOLD_ITEM_THRESHOLD ? TIER_GOLD : TIER_NORMAL;
}

/**
 * 该档今日是否还有剩余次数（启用 + 未达上限）。0/99999 一律按不限处理。
 * @param {object} setting 单档设置 {active,count}
 * @param {number} done 该档今日已派次数
 * @returns {boolean}
 */
export function tierRemaining(setting, done) {
  if (!setting || !setting.active) return false;
  var limit = Number(setting.count);
  if (!(limit > 0) || limit >= UNLIMITED) return true;
  return limit > (Number(done) || 0);
}

/**
 * 本轮该跑哪一档。
 * 金色启用且未满 → 严格走金色（普通即使可跑也等待）；金色未启用或已满 → 普通。
 * @param {Array<object>} settings [普通, 金色] 两档设置
 * @param {Array<number>} counts [普通已派, 金色已派]
 * @returns {number} TIER_GOLD / TIER_NORMAL / -1（都不该跑）
 */
export function pickTier(settings, counts) {
  var normal = settings && settings[TIER_NORMAL];
  var gold = settings && settings[TIER_GOLD];
  var normalDone = counts && counts[TIER_NORMAL];
  var goldDone = counts && counts[TIER_GOLD];
  // 金档启用且未满：本轮只做金色（普通即使可跑也等待）
  if (tierRemaining(gold, goldDone)) return TIER_GOLD;
  if (tierRemaining(normal, normalDone)) return TIER_NORMAL;
  return -1;
}

/**
 * 该档的候选点：state=0、未被本会话处理过、item 落在该档。
 * @param {Array<object>} points 点位列表（{id,state,item,point}）
 * @param {Set<string>} handledIds 本会话已处理点 id
 * @param {number} tier 目标档位
 * @returns {Array<object>}
 */
export function candidates(points, handledIds, tier) {
  var out = [];
  var list = points || [];
  for (var i = 0; i < list.length; i++) {
    var p = list[i];
    if (!p || Number(p.state) !== 0) continue;
    if (tierOfItem(p.item) !== tier) continue;
    if (handledIds && handledIds.has(String(p.id))) continue;
    out.push(p);
  }
  return out;
}

/**
 * 取离原点最近的候选点。
 * @param {Array<object>} list candidates() 结果
 * @param {function(object):({x:number,y:number}|null)} posOf 点 → 世界坐标
 * @param {{x:number,y:number}|null} origin 本人主城坐标（null 时取首个可解码点）
 * @returns {object|null}
 */
export function nearest(list, posOf, origin) {
  var best = null;
  var bestD = Infinity;
  for (var i = 0; i < (list || []).length; i++) {
    var p = list[i];
    var pos = posOf && posOf(p);
    if (!pos) continue;
    if (!origin) return p;
    var dx = pos.x - origin.x;
    var dy = pos.y - origin.y;
    var d = dx * dx + dy * dy;
    if (!(d < bestD)) continue;
    bestD = d;
    best = p;
  }
  return best;
}

/**
 * 下一支加速道具：普通 520001 缩短剩余 25%（剩 75%），高级 520002 缩短 50%（剩 50%）。
 * 普通一发可达标就用普通（更省），否则用高级逼近；都无货返回 0（停手，绝不走钻石）。
 * @param {number} remainSec 当前剩余秒
 * @param {number} targetSec 目标剩余秒（<=0 表示不加速）
 * @param {boolean} hasNormal 背包有普通加速
 * @param {boolean} hasAdvanced 背包有高级加速
 * @returns {'normal'|'advanced'|0}
 */
export function nextAccelItem(remainSec, targetSec, hasNormal, hasAdvanced) {
  var target = Number(targetSec) || 0;
  var remain = Number(remainSec) || 0;
  if (!(target > 0) || !(remain > target)) return 0;
  if (hasNormal && remain * 0.75 <= target) return 'normal';
  if (hasAdvanced) return 'advanced';
  if (hasNormal) return 'normal';
  return 0;
}
