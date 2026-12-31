/**
 * cq26/cb-chest · 协议号常量。
 * 口径纪律：只收「服务器 ↔ 客户端契约」cmd 号；调参与面板项留在实现文件。
 * 注册表：scripts/protocol/（开发期单一真相）；改动后须重跑 npm run protocol:extract。
 */

// ── 常量 ──────────────────────────────────────────────────────────────
/** SERIES_FROST_MONSTER_CLEANUP_GLORY_CHEST_CLAIM：唯一出网的写动作，载荷 `{pointId}`（源码 onClickGetReward 逐字） */
export const CMD_CLAIM = 2213;
/** push 22005 SERIES_FROST_MONSTER_CLEANUP_GLORY_WORLD：可领箱全量快照 `{pos:[{x,y}]}`（只带坐标，不含 pointId） */
export const PUSH_REWARD_WORLD = 22005;
/** 901 GET_WORLD_INFO：306 地块（`pointId/sid/expireTime/rewardId`）唯一可取通道，经 core/map.js fetchWindow */
export const CMD_WORLD_INFO = 901;
/** push 10018 PUSH_TILEINFO：单 tile 变更（写入即推，顺带刷新 306 地块真相） */
export const PUSH_TILE = 10018;
