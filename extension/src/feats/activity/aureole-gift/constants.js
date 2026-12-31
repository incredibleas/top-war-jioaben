/**
 * activity/aureole-gift · 协议号与活动常量。
 * 口径纪律：只收「服务器 ↔ 客户端契约」cmd 号；调参与面板项留在实现文件。
 * 注册表：scripts/protocol/（开发期单一真相）；改动后须重跑 npm run protocol:extract。
 */

/**
 * @type {number} NRequestIdV2.ACTIVITY_GOLD_BUY_ITEM，活动钻石购买项兑换（PBV2，{activityId, index}）。
 * 公开 H5 客户端 ActivityBuyGiftDiamondItem.onDiamondExchangeBtnClick：
 *   NET.sendPBV2(NRequestIdV2.ACTIVITY_GOLD_BUY_ITEM, {activityId, index}) → pbAckV2.data.reward。
 * 英雄大满贯（ActAureole1）的「英雄大满贯礼包」弹窗由 ActAureole1.openGiftPop 打开：
 *   OpenUI(ActivityBuyGiftPop, para6 兑换礼包, …, activityId, para4 钻石购买项)，
 *   钻石购买项逐条交给 ActivityBuyGiftDiamondItem 渲染并发本协议。
 */
export const CMD_ACTIVITY_GOLD_BUY_ITEM = 9849;

/** @type {string} 英雄大满贯 showUiType；礼包标题键 = 'act_gift_title_' + showUiType（源码 ActAureole1.openGiftPop） */
export const SHOW_UI_TYPE = 'ActAureole1';

/** @type {number} 每日刷新型 limitType（ActivityBuyGiftDiamondItem：1 → act_buy_gift_remain_01「今日剩余兑换次数」） */
export const LIMIT_TYPE_DAILY = 1;

/** @type {number} 目标礼包的钻石单价：截图实证「英雄大满贯钻石特惠礼包」100 钻石 → 1 次/日 */
export const GIFT_DIAMOND_PRICE = 100;
