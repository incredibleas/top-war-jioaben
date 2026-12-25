/**
 * KVK 赛季 · 击败混乱之源协议与业务常量。
 * 5131 响应与 902 出征写路径已按 2026-12-24 C8S2 实机录制校准（手动单次攻击）；
 * 生产发包含闸已打开（未校准链路按用户决定跳过，保持未验证）。
 */

/** 混乱之源面板详情（请求空体；响应 {boss[], kvkBossCanFight:number, rewards[]}，字段见 registry/kvk.mjs） */
export const CMD_FR_WORLD_BOSS_PANEL = 5131;
/** 世界地图行军（原生 FR_WORLD_BOSS 出征同路） */
export const CMD_MARCH_WORLD_POINT = 902;
/** 体力变化推送 */
export const PUSH_ENERGY = 10021;
/** 用户通用数据增量推送（攻击后回写 kvkWBAN 已用次数，先于 902 响应到达） */
export const PUSH_USER_DATA_COMMON = 10053;

/** 行军类型 NMarchType.FR_WORLD_BOSS */
export const MARCH_TYPE_FR_WORLD_BOSS = 73;

/** ECDataConfig：kvk_boss_attack_num 每日攻击次数上限 */
export const CFG_WORLD_BOSS_DAILY_LIMIT = 140007;
/** ECDataConfig：kvk_boss_attack_cost_energy 单次体力消耗 */
export const CFG_WORLD_BOSS_ENERGY_COST = 140041;

/** 生产发包含闸：已打开；测试仍可注入 liveReady=false 验证 fail-closed */
export const WORLD_BOSS_LIVE_READY = true;

/** 节拍基准 30s + 0–15s 随机抖动 */
export const TICK_BASE_MS = 30000;
export const TICK_JITTER_MAX_MS = 15000;

/** 体力阻塞后的回体唤醒缓冲/上下限（与 auto-hunt 同源） */
export const ENERGY_WAKE_BUFFER_MS = 3000;
export const ENERGY_WAKE_MIN_MS = 5000;
export const ENERGY_WAKE_MAX_MS = 3600000;

/** 预设英雄被其它行军占用后的退避（与 source-of-war 同源） */
export const HERO_BUSY_COOLDOWN_MS = 180000;
export const ERR_HERO_BUSY = 'hero_mutually_exclusive_tip';

/** 服务器体力不足拒因键（与 source-of-war 同源） */
export const ENERGY_SHORT_KEYS = ['100182', 'army_123560', 'world_130507', 'battle_121508'];

/** 形态映射：kvk_boss.monster_broken → 面板三形态预设 */
export const BROKEN_ARMY = 101;
export const BROKEN_OCEAN = 201;
export const BROKEN_AIR = 301;
