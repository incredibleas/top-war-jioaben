/**
 * activity/aureole-gift · 纯判据层（无浏览器全局、无游戏符号，单测直驱）。
 *
 * 三件事：
 *   ① 活动窗口判定（841 快照 begintime/endtime + 服务器秒）；
 *   ② 解析英雄大满贯活动 para4 的钻石购买项，定位「100 钻石特惠礼包」下标：
 *      游戏 ActivityBuyGiftPop/ActivityBuyGiftDiamondItem 按逗号拆条目、按 `|` 拆字段：
 *      `[rewardId, limitType, 未知, 钻石价格, 展示百分比, 标题语言键]`；
 *      limitType=1 为每日限购（act_buy_gift_remain_01「今日剩余兑换次数：{0}」）。
 *   ③ 读取剩余次数：游戏同口径 `extra.diamondBuyCount || extra.diamondBuyCountMap[idx] || 0`，
 *      并区分「字段未下发（未知，不盲发）」与「明确为 0（今日已兑）」。
 */
import { GIFT_DIAMOND_PRICE, LIMIT_TYPE_DAILY } from './constants.js';

/**
 * 活动窗口判定。
 * @param {object} a 841 活动对象
 * @param {number} nowSec 当前服务器秒（0=不可判，放行）
 * @returns {boolean}
 */
export function activityWindowOpen(a, nowSec) {
  if (!a || typeof a !== 'object') return false;
  var n = Number(nowSec) || 0;
  var begin = Number(a.begintime) || 0;
  var end = Number(a.endtime) || 0;
  if (n > 0 && begin > 0 && n < begin) return false;
  if (n > 0 && end > 0 && n >= end) return false;
  return true;
}

/**
 * 解析活动 para4 的钻石购买项列表（保留原始条目下标，与游戏 index 对齐）。
 * @param {*} para4 活动 para4 原值
 * @returns {Array<{index:number, rewardId:number, limitType:number, diamondPrice:number, percent:number, titleKey:string}>}
 */
export function parseGiftEntries(para4) {
  var raw = para4 == null ? '' : String(para4).trim();
  if (!raw) return [];
  var segs = raw.split(',');
  var out = [];
  for (var i = 0; i < segs.length; i++) {
    var seg = segs[i] == null ? '' : String(segs[i]).trim();
    if (!seg) continue;
    var p = seg.split('|');
    var rewardId = Number(p[0]);
    var limitType = Number(p[1]);
    var diamondPrice = Number(p[3]);
    var percent = Number(p[4]);
    out.push({
      index: i,
      rewardId: Number.isFinite(rewardId) ? rewardId : 0,
      limitType: Number.isFinite(limitType) ? limitType : 0,
      diamondPrice: Number.isFinite(diamondPrice) ? diamondPrice : 0,
      percent: Number.isFinite(percent) ? percent : 0,
      titleKey: p[5] != null ? String(p[5]).trim() : '',
    });
  }
  return out;
}

/**
 * 在钻石购买项中挑出「英雄大满贯钻石特惠礼包」：每日限购 + 指定钻石单价。
 * 同价多条取下标最小的一条；无命中回 null（不猜价格，宁可不买也不误购其它档）。
 * @param {Array<object>|*} para4 para4 原值或已解析条目数组
 * @returns {object|null} 命中的条目（含 index）
 */
export function pickDailyGiftEntry(para4) {
  var entries = Array.isArray(para4) ? para4 : parseGiftEntries(para4);
  for (var i = 0; i < entries.length; i++) {
    var e = entries[i];
    if (!e || e.limitType !== LIMIT_TYPE_DAILY) continue;
    if (e.diamondPrice === GIFT_DIAMOND_PRICE) return e;
  }
  return null;
}

/**
 * 读取某条目的今日剩余兑换次数。
 * 游戏同口径：`extra.diamondBuyCount || extra.diamondBuyCountMap[idx] || 0`；
 * 两个字段都没下发时回 known=false（未知，不盲目发 9849）。
 * @param {object} activity 活动快照
 * @param {number} index 条目下标
 * @returns {{known:boolean, count:number}}
 */
export function readRemaining(activity, index) {
  var extra = activity && activity.extra;
  if (!extra || typeof extra !== 'object') return { known: false, count: 0 };
  var sharedRaw = extra.diamondBuyCount;
  var map = extra.diamondBuyCountMap;
  var hasShared = sharedRaw !== undefined && sharedRaw !== null;
  var mapVal = map && typeof map === 'object' ? map[index] : undefined;
  var hasMap = mapVal !== undefined && mapVal !== null;
  if (!hasShared && !hasMap) return { known: false, count: 0 };
  var shared = Number(sharedRaw);
  var per = Number(mapVal);
  var n = (Number.isFinite(shared) && shared) || (Number.isFinite(per) && per) || 0;
  return { known: true, count: Math.max(0, n) };
}
