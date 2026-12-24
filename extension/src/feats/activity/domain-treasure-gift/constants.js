/**
 * activity/domain-treasure-gift · 协议号与活动常量。
 * 口径纪律：只收「服务器 ↔ 客户端契约」cmd 号；调参与面板项留在实现文件。
 * 注册表：scripts/protocol/（开发期单一真相）；改动后须重跑 npm run protocol:extract。
 */

/**
 * @type {number} NRequestIdV2.ACTIVITY_GOLD_BUY_ITEM，活动钻石购买项兑换（PBV2，{activityId, index}）。
 * 公开 H5 客户端 ActivityBuyGiftDiamondItem.onDiamondExchangeBtnClick：
 *   NET.sendPBV2(NRequestIdV2.ACTIVITY_GOLD_BUY_ITEM, {activityId, index}) → pbAckV2.data.reward。
 * 领域寻宝「限购礼包」弹窗里的 200 钻石免费礼包即本协议的钻石购买项（见 ActivityDomainTreasureMain 的
 *   ActivityBuyGiftPop 入口传 type_para3）；尚无该活动 dashcam 报文实证，落地后需真机复核。
 */
export const CMD_ACTIVITY_GOLD_BUY_ITEM = 9849;

/** @type {number} 领域寻宝活动 type（与 showUiType="domainTreasure" 同指一个活动，实证见 domain-treasure feat） */
export const ACTIVITY_TYPE_DOMAIN_TREASURE = 279;
