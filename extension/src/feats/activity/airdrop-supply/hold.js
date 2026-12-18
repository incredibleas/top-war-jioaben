/**
 * 空投补给 · 活动期自动撤队与模块暂停的纯策略层（无游戏/浏览器依赖，便于单测）
 *
 * 口径：
 *   - 只撤自动下田的非 6 级田/悬赏采集、自动打野/战锤集结、联盟集结加入队；
 *   - 6 级遗迹田（targetType=38）、空投运输队（marchType=20）、返程/到家、其他活动队不撤；
 *   - 有自动撤队且活动窗内存在当前档位可处理的 state=0 空投点时保持暂停，
 *     次数打满、可行动候选为空、活动结束或功能停用即解除暂停。
 */
import { normalizeAccelMode } from '../../../core/march-accel.js';
import { pickTier, candidates } from './pick.js';

/** @type {string[]} 活动期临时暂停的模块 id（用户确认仅下田/打野/集结） */
export const WITHHOLD_MODULE_IDS = ['autoFarm', 'autoHunt', 'allianceRally'];

/** @type {number} 普通资源田采集行军类型 */
const MT_FARM = 3;
/** @type {number} 机械田采集行军类型 */
const MT_TOWER = 26;
/** @type {number} 空投运输行军类型 */
const MT_AIRDROP = 20;
/** @type {number} 6 级遗迹田 targetType */
const TT_RELIC_FIELD = 38;
/** @type {Set<number>} 打野单打/五连、普通/超级集结、加入集结请求等行军形态 */
const MT_HUNT_RALLY = new Set([5, 8, 9, 10, 42]);

/**
 * 该行军是否属于自动撤队范围。
 * @param {object} m core/march.js decode 产出的归一化 March
 * @returns {boolean}
 */
export function shouldWithdrawMarch(m) {
  if (!m || !m.id) return false;
  if (m.isOccupying === false) return false;
  var type = m.type | 0;
  if (type === MT_AIRDROP) return false;
  var target = m.target || {};
  if (type === MT_FARM) {
    // 6 级遗迹田不要动；普通资源田（含悬赏）撤
    if ((target.targetType | 0) === TT_RELIC_FIELD) return false;
    return true;
  }
  if (type === MT_TOWER) return true;
  return MT_HUNT_RALLY.has(type);
}

/**
 * 是否允许对这趟空投使用 920 加速道具：面板总开关关闭时一律不加速。
 * @param {object} cfg 模块配置
 * @param {number} seconds 档位配置的“加速至剩余(秒)”
 * @param {number} arriveSec 当前预计到达剩余秒
 * @returns {boolean}
 */
export function shouldAccelerate(cfg, seconds, arriveSec) {
  return !!(cfg && normalizeAccelMode(cfg.accelMode) && seconds > 0 && arriveSec > 0);
}

/**
 * 是否应保持活动期暂停/撤队状态。
 * @param {object} o 判定入参
 * @param {boolean} o.autoWithdraw 面板是否勾选自动撤队
 * @param {boolean} o.windowActive 当前是否在空投活动窗内
 * @param {boolean} o.snapshotReady 是否已拿到本轮点位快照（防启动首拍误判无点）
 * @param {Array<object>} o.settings 两档设置 [普通, 金色]
 * @param {{normal:number,gold:number}} o.counts 今日已派次数
 * @param {Array<object>} o.points 点位集合
 * @param {Set<string>} o.handledIds 本会话已处理点位 id
 * @returns {boolean}
 */
export function shouldHoldModules(o) {
  if (!o || !o.autoWithdraw || !o.windowActive || !o.snapshotReady) return false;
  var counts = o.counts || { normal: 0, gold: 0 };
  var tier = pickTier(o.settings, [counts.normal, counts.gold]);
  if (tier < 0) return false; // 已启用档位都打满 / 未启用任何档位
  return candidates(o.points || [], o.handledIds || new Set(), tier).length > 0;
}
