/**
 * 联盟建造（allianceBuild）常量与协议号。
 *
 * 参考实现：荣誉助手 misc.allianceBuild（静态核对，未运行）。PocketCC 无对应实录报文，
 * 真实 1005/902 交互需实机验证；协议注册表：scripts/protocol/registry/alliance.mjs。
 */

/** 世界点查询（GET_WORLD_POINT_MARCH）：req {pointId} → resp.defenseMarchList[].armyInfoList[].armyNum */
export const CMD_GET_WORLD_POINT_MARCH = 1005;

/**
 * 联盟领地列表（ALLIANCE_GET_TERRITORY）：req {} →
 * resp.infos[] {st, id(101-109), uuid, sid(在建时有), info.point{x,y,id,pointType}}。
 * 登录后本地 territoryData 未必载入（实测第二次录制全程无 1154，本地无候选），需主动拉取。
 */
export const CMD_ALLIANCE_GET_TERRITORY = 1154;

/**
 * 联盟建造/采集行军类型兜底值：
 * - Build=61：2026-12-28 实录手动 902（x386,y404 bid106 st2 在建）服务器受理 s=0 实证；
 * - Mine=60：按枚举相邻与荣誉助手先 Mine 后 Mine_Build 声明顺序推断，尚未实机验证；
 * 运行时优先取 WorldMapCommon.MarchType 符号值，符号缺失/改名时才回落这里。
 */
export const MARCH_TYPE_ALLIANCE_MINE_BUILD = 61;
export const MARCH_TYPE_ALLIANCE_MINE = 60;

/** 建筑配置 id（territoryData type2 条目的 _id；同时作为 ALLIANCE_BUILDING 表主键与地块 extData.bid） */
export const BUILDING_TYPES = [106, 107, 108, 109];

/** 建筑类型面板文案（顺序与 BUILDING_TYPES 对齐） */
export const BUILDING_LABELS = {
  106: '科技资料库',
  107: '核心资料库',
  108: '联盟农场',
  109: '联盟油田',
};

/** 荣誉助手 dataConfig id：每日联盟建造荣誉上限（分满直接撤回闸） */
export const DATA_CONFIG_BUILD_HONOR_CAP = 3500009;

/** 默认已建采集预设号：0=单兵（用户口径，默认单兵最简编队；1~16 为可选预设） */
export const DEFAULT_PRESET = 0;

/** 默认分满直接撤回：1（用户口径，当日荣誉达上限后撤回并停止派兵） */
export const DEFAULT_RECALL_MINE = 1;

/** 本人行军推送（USER_MARCH_INFO）：仅作唤醒源，不解析业务字段（行军/队列变化后尽快重判） */
export const CMD_PUSH_USER_MARCH_INFO = 10019;
