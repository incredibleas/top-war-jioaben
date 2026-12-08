/**
 * 寻宝行会·高级宝藏守卫协议与玩法常量。
 * 协议号来自公开 H5 客户端 RequestId/ResponseId；高级品质来自 DATACONFIG 48301。
 */

/** @type {number} GET_TREASURE_MAP_DATA_BY_TYPE，按消息类型查询寻宝行会消息；type=2 为守卫消息 */
export const CMD_GET_TREASURE_MAP_DATA_BY_TYPE = 1680;
/** @type {number} GET_JION_ALL_RCTIME，查询每日计数；tmwbhrrn 为宝藏守卫今日攻击次数 */
export const CMD_GET_JION_ALL_RCTIME = 1026;
/** @type {number} GET_WORLD_INFO，派兵前定点复核地图实体与在途行军 */
export const CMD_GET_WORLD_INFO = 901;
/** @type {number} MARCH_WORLD_POINT，向高级宝藏守卫派兵 */
export const CMD_MARCH_WORLD_POINT = 902;
/** @type {number} PUSH_TILEINFO，视口地块增量；pointInfos 与 901 pointList 同形 */
export const PUSH_TILEINFO = 10018;
/** @type {number} 寻宝行会消息新增推送（载荷为单条消息） */
export const PUSH_TREASURE_MAP_DATA_ADD = 10725;
/** @type {number} 寻宝行会消息更新推送（载荷为单条消息） */
export const PUSH_TREASURE_MAP_DATA_UPDATE = 10726;

/** @type {number} NWorldMapEntityType.TREASURE_MAP_WORLD_BOSS */
export const TREASURE_POINT_TYPE = 32;
/** @type {number} BattleType.ATTACK_TREASURE_MAP_WORLD_BOSS */
export const TREASURE_BATTLE_TYPE = 43;
/** @type {number} MarchType.ATTACK_TREASURE_MAP_WORLD_BOSS */
export const TREASURE_MARCH_TYPE = 36;
/** @type {number} 高级品质：ChooseBossPanel 按 48301 数组下标发送 quality，第三档下标为 2 */
export const HIGH_QUALITY = 2;
/** @type {number} 用户要求的每日硬上限，同时受服务器 tmwbhrrn 权威值约束 */
export const DAILY_LIMIT = 20;
/** @type {number} 守卫消息类型 TreasureMapMsgType.BOSS */
export const BOSS_MESSAGE_TYPE = 2;

/** @type {number} 无候选时的兜底发现间隔（毫秒）；推送到达时立即唤醒，不等待此间隔 */
export const DISCOVERY_INTERVAL_MS = 5000;
/** @type {number} 刚成功派兵后的短间隔（毫秒），尽快使用剩余行军槽 */
export const AFTER_ATTACK_INTERVAL_MS = 1000;
/** @type {number} 本地日账未读回时的重试间隔（毫秒）；读回前绝不发写请求 */
export const STORAGE_RETRY_MS = 1000;
/** @type {number} 每日达到上限后的低频复查间隔（毫秒），用于跨日自动恢复 */
export const DAILY_CAP_INTERVAL_MS = 60000;
/** @type {number} 单轮最多翻页数，避免低品质消息过多时阻塞实时派兵 */
export const MAX_MESSAGE_PAGES = 5;
/** @type {number} 单个坐标被服务器拒绝后的短暂冷却（毫秒），避免逐拍重试同一失效目标 */
export const REJECT_COOLDOWN_MS = 30000;
