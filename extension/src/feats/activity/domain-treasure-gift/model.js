/**
 * activity/domain-treasure-gift · 纯判据层（无浏览器全局、无游戏符号，单测直驱）。
 *
 * 三件事：
 *   ① 活动窗口判定（841 快照 begintime/endtime + 服务器秒）；
 *   ② 解析领域寻宝活动 type_para3 的钻石购买项，定位「免费礼包」下标：
 *      游戏 ActivityBuyGiftPop/ActivityBuyGiftDiamondItem 按逗号拆条目、按 `|` 拆字段：
 *      `[rewardId, limitType, 未知, 钻石价格, 展示百分比, 标题语言键]`；
 *      limitType=1 为每日限购（文案键 act_buy_gift_remain_01「今日剩余…」）；
 *      免费礼包 = 每日限购 + 200 钻石（优先按标题含「免费」命中，标题未译时按唯一 200 钻石日限项兜底）。
 *   ③ 读取剩余次数：游戏同口径 `extra.diamondBuyCount || extra.diamondBuyCountMap[idx] || 0`，
 *      并区分「字段未下发（未知，不盲发）」与「明确为 0（今日已兑）」。
 */

/** @type {number} 免费礼包的钻石价格（截图实证：领域寻宝免费礼包 200 钻石 → 铲子×1） */
export const FREE_GIFT_PRICE = 200;

/** @type {number} 每日刷新型 limitType（游戏 ActivityBuyGiftDiamondItem：1 → act_buy_gift_remain_01） */
export const LIMIT_TYPE_DAILY = 1;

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
 * 解析活动 type_para3 的钻石购买项列表（保留原始条目下标，与游戏 index 对齐）。
 * @param {*} typePara3 活动 type_para3 原值
 * @returns {Array<{index:number, rewardId:number, limitType:number, diamondPrice:number, percent:number, titleKey:string}>}
 */
export function parseGiftEntries(typePara3) {
  var raw = typePara3 == null ? '' : String(typePara3).trim();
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
 * 在钻石购买项中挑出「领域寻宝免费礼包」条目。
 * 优先命中每日限购 + 200 钻石 + 标题含「免费」；标题未本地化（或未传 titleOf）时，
 * 若每日 200 钻石候选唯一则取它，否则不猜（回 null，由调用方等待/记日志）。
 * @param {*|Array<object>} typePara3 活动 type_para3 原值或已解析条目数组
 * @param {function(object):string} [titleOf] 标题语言键 → 当前语言文本
 * @returns {object|null} 命中的条目（含 index）
 */
export function pickFreeGiftEntry(typePara3, titleOf) {
  var entries = Array.isArray(typePara3) ? typePara3 : parseGiftEntries(typePara3);
  var daily = [];
  for (var i = 0; i < entries.length; i++) {
    var e = entries[i];
    if (!e || e.limitType !== LIMIT_TYPE_DAILY) continue;
    daily.push(e);
  }
  if (!daily.length) return null;
  if (typeof titleOf === 'function') {
    for (var j = 0; j < daily.length; j++) {
      var text;
      try {
        text = String(titleOf(daily[j]) || '');
      } catch (err) {
        text = '';
      }
      if (text.indexOf('免费') >= 0) return daily[j];
    }
  }
  var priced = daily.filter(function (e) {
    return e.diamondPrice === FREE_GIFT_PRICE;
  });
  if (priced.length === 1) return priced[0];
  return daily.length === 1 ? daily[0] : null;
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
