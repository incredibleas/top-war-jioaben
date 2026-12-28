/**
 * KVK 赛季 · 参与方舟争夺常量。
 *
 * 依据 §3.5：新 SG 轨 `fr_kvk_building` / `kvk_building` / `er_kvk_building`（build_type=10）+ `kvk_ark_resource(type=1)`
 * + `fr_kvk_ark_match`（跨形态共享）；派兵走 `TO_KVK_WORLD_BUILD=41`（902 canonical 载荷，无时间/速度参数）；
 * 每场 `fight_duration` 3600s + `peace_time` 82800s 日周期；不加速、不做百分比补兵/战力阈值召回。
 * 生产发包含闸默认打开（与 M3/M4 同）：仅用户启用后才会按时间窗派兵；未实机校准的部分记录在状态卡。
 */

/** @type {number} 902 世界点出征（TO_KVK_WORLD_BUILD 同源） */
export const CMD_MARCH_WORLD_POINT = 902;
/** @type {number} 904 撤回行军（{marchId}） */
export const CMD_RECALL_MARCH = 904;
/** @type {number} 1461 KVK 小地图信息（游戏 HUD 小地图同源只读查询；building.x/y = 服务器权威 tile） */
export const CMD_KVK_SMALL_MAP_INFO = 1461;

/** @type {number} 1461 方舟位缓存 TTL（ms）：方舟 tile 一季固定，仅防跨季/换图后陈旧 */
export const ARK_POS_TTL_MS = 10 * 60 * 1000;

/** @type {number} TO_KVK_WORLD_BUILD（新 SG 方舟/世界建筑出征类型） */
export const MARCH_TYPE_TO_KVK_WORLD_BUILD = 41;

/** @type {number} 争夺窗口提前量（秒）：以 902 后 MARCH_INFO 实际到达时间校准，缺省不硬编码 15s */
export const ARK_ADVANCE_SEC = 30;

/** @type {number} 节拍基线（1s：倒计时/回城边沿/驻守校验的下限与 cycle fallback）；实际快节拍走 ARK_TICK_JITTER 随机化 */
export const ARK_TICK_MS = 1000;
/** @type {[number, number]} 快节拍随机区间（ms）：拍本身零发包（856 走快照，TTL 兑底 ≤1/8s），
 *  抖动消的是唤醒/事件包（902/904）与日志的定频机振指纹（实证 2026-12-26 封号录制：1.0s 零抖动轮询） */
export const ARK_TICK_JITTER = [2500, 5000];
/** @type {number} 同拍多条 902 之间的串行间隔 */
export const ARK_FOLLOWUP_MS = 1500;
/** @type {number} 只读表/行军读不到时的退避 */
export const ARK_RETRY_MS = 30 * 1000;
/** @type {number} 活动已结束/无可用目标时的休眠间隔 */
export const ARK_IDLE_MS = 60 * 1000;
/** @type {number} 单拍最长休眠（等待下一场开启时的分段唤醒上限） */
export const ARK_MAX_SLEEP_MS = 60 * 1000;
/** @type {number} 904 已发但要等投影确认回城的最小重发间隔（防重复刷 904） */
export const ARK_RECALL_RETRY_MS = 30 * 1000;

/** @type {number} 队列行上限 */
export const ARK_MAX_ROWS = 8;
/** @type {number} 战斗预设上限（1–8，0 = 单兵） */
export const ARK_PRESET_MAX = 8;

/** @type {number[]} 可撤让位的普通田行军类型（普通资源田 3 / 机械田 26） */
export const FARM_MARCH_TYPES = [3, 26];

/** @type {boolean} 生产发包含闸（用户启用后才会发 902/904） */
export const KVK_ARK_LIVE_READY = true;
