/**
 * activity/airdrop-supply · 协议号与口径常量
 *
 * 依据：20261215T211944 活动期实录，1024.infos 为完整对象，points 仅为地块编号；
 *   点位/分档/推送口径沿用「参考插件分析记忆」空投补给条目（荣誉助手高级增强版 13294–13680）。
 */

/** @type {number} GET_AIRDROP_INFO：活动轮次与开窗时间（start/end 服务器秒）；只读查询 */
export const CMD_GET_AIRDROP_INFO = 1024;

/** @type {number} 分档阈值：item>50 金色，0<item<=50 普通（与荣誉助手 onWorldAirDropUpdate 同口径） */
export const GOLD_ITEM_THRESHOLD = 50;

/** @type {number} 不限次数/不加速的哨兵值（荣誉助手面板 99999 口径；0 亦按不限处理） */
export const UNLIMITED = 99999;

/** @type {number} 活动窗内巡检周期（荣誉助手 setInterval 5000 同口径） */
export const POLL_MS = 5000;

/** @type {number} 复查视口宽（荣誉助手 search 请求体 width:21 同口径；901 只读） */
export const RECHECK_WIDTH = 21;

/** @type {number} 复查视口高（荣誉助手 search 请求体 height:30 同口径） */
export const RECHECK_HEIGHT = 30;

/** @type {number} 点击出征后等待 902 应答的上限毫秒（拿不到行军就当本次失败，不计次） */
export const MARCH_ACK_TIMEOUT_MS = 4000;

/** @type {number} PUSH_AIRDROP_DROP_CHANGE：新增或更新单个空投 */
export const CMD_PUSH_AIRDROP_DROP_CHANGE = 10181;

/** @type {number} 1024 全量刷新最小间隔，期间接收推送 */
export const INFO_QUERY_GAP_MS = 60000;
