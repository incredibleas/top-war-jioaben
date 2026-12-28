/**
 * activity/city-award · 协议号与活动常量（服务器 ↔ 客户端契约）。
 * 口径纪律：只收服务器合同号与 showUiType；调参/队列阈值留在实现文件。
 */

/**
 * @type {number} NRequestIdV2.CITY_GET_REWARD
 * 城市庆典宝箱领取：sendPBV2，body {activityId, targetUidStr} → {reward:{...}}。
 * 无前置坐标查询（9655 不走），点击城市气泡即发。
 */
export const CMD_CITY_GET_REWARD = 9657;

/**
 * @type {number} NRequestIdV2.MECHA_CHIP_OVER_CLOCK_GET_HAPPY_REWARD
 * 芯片祝福城市宝箱领取：sendPBV2，body {activityId, uid} → {reward:{...}}。
 * 与 9657 同组件不同协议；已领列表是 extra.happy_reward_received_list。
 * 报文实证 dashcam-rec-20261228T000000（真人点击气泡 00:47:13，同秒 10912 权威回写）。
 */
export const CMD_CHIP_HAPPY_REWARD = 9605;

/** @type {string} 芯片祝福 showUiType（复用城市庆典领奖组件的同构活动） */
export const SHOW_UI_TYPE_CHIP_BLESSING = 'CHIP_BLESSING';

/** @type {string} 胜利庆典（钢铁对决）showUiType，额外要求 extra.state===3 才出领奖按钮 */
export const SHOW_UI_TYPE_KING_DUEL = 'DragonKingDuel';
/** @type {string} 军事演习 showUiType */
export const SHOW_UI_TYPE_JM_FIRST_PART = 'JMFirstPart';
/** @type {string} 势力检阅 showUiType */
export const SHOW_UI_TYPE_REVIEW_TROOPS = 'ActReviewTroops';

/**
 * @type {string[]} 复用 ActivityWorldCityAwardNode 的已知活动集合（官方组件按
 * extra.can_receive_uid_list / 已领列表 数据驱动，无活动专属分支）。
 * 用途仅限面板可用性判断与日志展示；识别按 extra 形态签名自动覆盖同构活动
 * （见 rules.awardFamily），新增同构活动无需在此登记。
 * CHIP_BLESSING 走 9605 家族（已领列表 happy_reward_received_list），其余三个走 9657。
 */
export const CITY_AWARD_UI_TYPES = [
  SHOW_UI_TYPE_KING_DUEL,
  SHOW_UI_TYPE_JM_FIRST_PART,
  SHOW_UI_TYPE_REVIEW_TROOPS,
  SHOW_UI_TYPE_CHIP_BLESSING,
];
