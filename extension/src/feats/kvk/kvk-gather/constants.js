/**
 * KVK 中立区采集协议与调度常量。
 *
 * 生产发包含闸：901/902/920 都是真实写/读链路，默认打开（仅用户启用后运行）。
 * 区域多边形已由客户端 nmap 地图 Area 层派生（core/kvk-area-geo.js），选区/最小窗口/点位归属同一套几何：
 * AREA_ATTRIBUTION_READY=true 后，902 只派「坐标落在当前目标区多边形内（含 1 格贴边容差）」的资源点，
 * 判不了（形态无几何、点不可读）一律不派；金牌 1463 连通判定仍在派兵前逐点执行。
 * 测试可用 env.areaResolver / env.areaAttributionReady 覆盖该判定。
 */

/** @type {number} 901 世界窗口（同竞品 60×90） */
export const CMD_GET_WORLD_INFO = 901;
/** @type {number} 902 世界点出征（GATHER_RESOURCE 同源） */
export const CMD_MARCH_WORLD_POINT = 902;
/** @type {number} 920 行军加速 */
export const CMD_MARCH_SPEED_UP = 920;
/** @type {number} 904 撤回行军 */
export const CMD_RECALL_MARCH = 904;
/** @type {number} 1463 KVK 连点判定（NWorldResourcePopup.onAttackBtnClick 前置） */
export const CMD_KVK_JUDGE_CITY_IS_CONNECT = 1463;
/** @type {number} 1029 资源搜索最低等级/雷神门（只读） */
export const CMD_SEARCH_HAMMER_MAXLEVEL = 1029;

/** @type {number} GATHER_RESOURCE 出征类型 */
export const MARCH_TYPE_GATHER_RESOURCE = 3;

/** @type {number} 901 窗口宽（格） */
export const SCAN_WIDTH = 60;
/** @type {number} 901 窗口高（格） */
export const SCAN_HEIGHT = 90;
/** @type {number} 每拍最多发的 901 窗口数（限流，不刷包） */
export const SCAN_MAX_PER_TICK = 1;
/** @type {number} 候选点缓存有效期（避免每拍重复扫同一窗） */
export const SCAN_CACHE_MS = 90 * 1000;
/** @type {number} 常规调度间隔 */
export const TICK_IDLE_MS = 20 * 1000;
/** @type {number} 有候选/缺名额时的补扫间隔 */
export const TICK_BUSY_MS = 6 * 1000;
/** @type {number} 派兵成功后仍有空位+候选时的补派间隔（比补扫更紧，行军占位以 856 实查为准） */
export const TICK_DISPATCH_MS = 4 * 1000;
/** @type {number} 902 与 920 之间的最短间隔（同拍串行） */
export const ATTACK_GAP_MS = 1200;
/** @type {number} 1463 未连通退避 */
export const NOT_CONNECTED_BACKOFF_MS = 30 * 1000;
/** @type {number} 902 拒绝/异常退避 */
export const ERROR_BACKOFF_MS = 15 * 1000;

/** @type {number} 队伍/预设边界（1–8 战斗预设，9–16 采集预设） */
export const TEAM_MIN = 1;
export const TEAM_MAX = 16;
export const MAX_ROWS = 8;

/** @type {string[]} 资源类型白名单（resource_type） */
export const RESOURCE_TYPES = ['7', '5', '1', '20', '10'];

/** @type {boolean} 生产发包含闸（用户启用后 901 可发） */
export const KVK_GATHER_LIVE_READY = true;
/** @type {boolean} 902 派兵归属闸：按目标区多边形判定（无几何/判不了则 fail-closed 不派） */
export const AREA_ATTRIBUTION_READY = true;
/** @type {number} 多边形归属贴边容差（游戏坐标；多边形按 1 格=2 坐标简化，边界最多偏 1 格） */
export const AREA_EDGE_TOLERANCE = 4;
