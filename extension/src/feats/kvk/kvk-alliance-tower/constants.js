/**
 * KVK 赛季 · 堡垒电站（kvkAllianceTower）协议与业务常量。
 * 1453/13201/10452 与入驻路线基于客户端静态源码核对；联盟聊天放置消息模板 kvk_alliance_info_001 来自线上本地化表；
 * 1453 实机字段、902 入驻载荷与裁剪接受性、13201/10452/chatpush 实际载荷时机仍待实机校准。生产发包含闸已打开（未校准链路按用户决定跳过，保持未验证）。
 */

/** 联盟领地建筑列表（请求空体，响应 {list:[...]}，字段见 registry/kvk.mjs） */
export const CMD_KVK_ALLIANCE_BUILDING = 1453;
/** 世界地图行军（原生 kvk_Assembly 入驻同路） */
export const CMD_MARCH_WORLD_POINT = 902;
/** KVK 联盟建筑状态变化推送（收到即触发只读重扫，不解析载荷） */
export const PUSH_KVK_ALLIANCE_BUILDING_STATUS_CHANGE = 13201;
/** 联盟记录增量推送（收到即触发只读重扫，不解析载荷） */
export const PUSH_ALLIANCE_RECORD = 10452;

/** 联盟聊天系统消息模板：{0}在坐标({1},{2})放置了{3}，快来建造（电力站/联盟堡垒放置首响） */
export const CHAT_TEMPLATE_KVK_ALLIANCE_PLACE = 'kvk_alliance_info_001';

/** 行军类型 NMarchType.TO_KVK_ALLIANCE_BUILD（原生 1453 列表中的堡垒/电力站入驻走 40；41 分流待实机） */
export const MARCH_TYPE_TO_KVK_ALLIANCE_BUILD = 40;

/** 生产发包含闸：已打开；测试仍可注入 liveReady=false 验证 fail-closed */
export const ALLIANCE_TOWER_LIVE_READY = true;

/** kvk_building.force_capacity 不可读/无匹配行时的兜底容量（源码口径 maxNum = force_capacity || 1200） */
export const DEFAULT_FORCE_CAPACITY = 1200;

/** 候选站过滤：b_end - ServerTime 必须严格大于该安全边界（秒） */
export const SAFETY_MARGIN_SEC = 600;

/**
 * 成功派人后的串行跟随拍 / 拍内第 2 条及之后 902 的最小间隔。
 * 2026-12-30 玩家日志实证：2s 间隔的跟随 902 会触发服务端频控 `march_time_control_info001`，上调到 3s；
 * 命中频控仍按 TOWER_RATE_RETRY_MS 递增重试（902→902 精确边界待实机）。
 */
export const TOWER_FOLLOWUP_MS = 3000;
/** 只读/列表/攻势失败后的退避（不把半成品写配置） */
export const TOWER_RETRY_MS = 30000;
/** 常规刷新兜底周期（180s） */
export const TOWER_TICK_MS = 180000;
/** 单次入驻在途 902 的待确认占位 TTL */
export const TOWER_PENDING_TTL_MS = 120000;

/** 预设英雄被其它行军占用后的退避（与服务端 hero_mutually_exclusive_tip 同源） */
export const HERO_BUSY_COOLDOWN_MS = 180000;
export const ERR_HERO_BUSY = 'hero_mutually_exclusive_tip';

/** 服务端行军频控拒因（2026-12-30 玩家日志实证：跟随 902 间隔过短即触发「操作过快」） */
export const ERR_MARCH_RATE_CONTROL = 'march_time_control_info001';
/** 命中频控后的最小重试间隔基数（拍内递增，翻倍封顶到 TOWER_RATE_RETRY_MAX_MS） */
export const TOWER_RATE_RETRY_MS = 4000;
/** 频控重试间隔的封顶值 */
export const TOWER_RATE_RETRY_MAX_MS = 8000;

/** 弹回判定：pending 超过 TTL 仍未见该站余量下降，且行军已到家/消失 → 记一次弹回 */
export const TOWER_BOUNCE_THRESHOLD = 2;
/** 派兵弹回观察窗：army_size 实时计在途，派兵后该站余量应很快下降；超窗未降且未见在途/入驻 → 判弹回（2026-12-30 拍板，待实机校准） */
export const TOWER_WATCH_MS = 300000;
/** 达到弹回阈值后该站冷却时长（冷却期内不再作为候选；2026-12-30 拍板，待实机校准） */
export const TOWER_BOUNCE_COOLDOWN_MS = 900000;
