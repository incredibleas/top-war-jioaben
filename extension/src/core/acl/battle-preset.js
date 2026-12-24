/**
 * ACL 域切片 · 出征档案实时重算（core/acl/battle-preset.js）
 * 原 core/game-api.js 的 battlePreset 区段，按域拆分片4逐字迁出（行为零变化）。
 * 只改写调用方自建的 entry 副本，不触碰游戏数据（只读+调用红线）。
 */
import { createLog } from '../log.js';
import { marchStorage } from '../acl-engine.js';

/** @type {ReturnType<createLog>} 沿用拆分前 tag=GAMEAPI，日志口径零漂移 */
const log = createLog('GAMEAPI');

/**
 * 出征档案实时重算能力：把「每格能派多少兵」这件事交回游戏自己算。
 * 游戏侧公式（RealMarchStorageController.getMaxCoutByPos，实证）：
 *   普通格 = 1 + floor(add/cells) + (add % cells > pos ? 1 : 0)，
 *     add = Buff(BattleArmyAddNum=153) 全量聚合（城皮/VIP/科技等一律收敛于此）
 *         + HeroController.getMarchHeroArmyAdd(heroIds)（英雄统率×配置20006 + 技能 153 加成）
 *     cells = FunctionOn(monster_battle_replace) ? 按等级查 960600/960601 : 5
 *   补位格(pos=30) = 军阵 buff ReplenishArmyCount(useFormationV2Id=formationV2)
 * 之所以用它而不是自己套公式：加成因素（城皮技能、英雄技能、VIP、科技、活动…）穷举不完，
 * 而该路径不读 CurBattleData / myMaxArmysNum（这两个是战斗面板打开时才写的残留态），Home 场景同样准。
 */
export const battlePreset = {
  /** 重算能力是否可用（subpack2 已接管且方法在场） */
  ok() {
    return !!marchStorage();
  },
  /**
   * 让游戏重算一份出征档案的每格上阵数。**只改写传入的 entry（必须是自建副本）**，不触碰游戏数据。
   * entry 会被就地改写：armyInfo[].num 重写为实时值（num<=0 的条目被剔除）、heroIds 截断为可派遣名单、
   * 军阵在途名额用尽时 formationV2 打回 0、extraArmy 无补位容量时置 null。
   * @param {object} entry {armyInfo:[{armyId,num,pos,heroCap}], heroIds:[id], formationV2, extraArmy:{armyId,armyNum}|null}
   * @param {boolean} [checkMarch=true] true=按可派遣口径（兵不在外征战、英雄可派、军阵有剩余名额）
   * @returns {object|null} 改写后的 entry；符号缺失或游戏抛错返回 null（调用方自行降级）
   */
  recalc(entry, checkMarch) {
    var inst = marchStorage();
    if (!inst || !entry) return null;
    try {
      inst.checkPreMarchExtraList([entry], { checkMarch: checkMarch !== false });
      return entry;
    } catch (e) {
      log.warn(
        'battlePreset.recalc threw: expedition preset recalculator unavailable (symbol drift?); caller will use degraded path',
        e,
      );
      return null;
    }
  },
  /** 普通格满编容量；使用重算后的实际出征英雄，不受持有数或在途兵池影响。 */
  posMax(pos, formationV2, heroIds) {
    var inst = marchStorage();
    if (!inst || typeof inst.getMaxCoutByPos !== 'function') return null;
    try {
      // 旧适配器（59f95b0）口径：0 基格位、军阵 ID、实际出征英雄 ID。
      var cap = inst.getMaxCoutByPos(pos, formationV2, heroIds.slice());
      return Number.isSafeInteger(cap) && cap > 0 ? cap : null;
    } catch {
      return null;
    }
  },
  /**
   * 军阵补位格（pos=30）名额：Buff ReplenishArmyCount(useFormationV2Id=formationV2)。
   * 非狂鲨/无军阵/符号不可用/抛错一律 0（调用方据此判断补位格是否存在，不展示不计目标）。
   * @param {number} formationV2 军阵 id（0=无军阵）
   * @returns {number} 补位格上限（0=无补位容量）
   */
  extraCapacity(formationV2) {
    var fid = formationV2 | 0;
    if (!fid) return 0;
    var inst = marchStorage();
    if (!inst || typeof inst.getMaxCoutByPos !== 'function') return 0;
    try {
      var n = inst.getMaxCoutByPos(30, fid, []) | 0;
      return n > 0 ? n : 0;
    } catch (e) {
      log.warn(
        'battlePreset.extraCapacity threw: replenish slot capacity unavailable; treat as 0.',
        e,
      );
      return 0;
    }
  },
  /**
   * 多队列共享资源批量重算（秘境三槽）。**必须一次喂完整数组**：游戏会按数组顺序消耗
   * 同一份兵力池、英雄名单和军阵名额；拆成三次 recalc 会让三个槽各自都判成“资源可用”而超发。
   * 与 recalc 一样只改写调用方自建副本，空数组直接回空、不调用游戏方法。
   * @param {object[]} entries 自建 entry 副本数组（允许重复预设，槽位身份由调用方保留）
   * @param {boolean} [checkMarch=true] true=排除在途；false=活动/秘境全量池
   * @returns {object[]|null} 原数组引用；符号缺失或游戏抛错返回 null
   */
  recalcMany(entries, checkMarch) {
    var inst = marchStorage();
    if (!inst || !Array.isArray(entries)) return null;
    if (!entries.length) return entries;
    try {
      inst.checkPreMarchExtraList(entries, { checkMarch: checkMarch !== false });
      return entries;
    } catch (e) {
      log.warn(
        'battlePreset.recalcMany threw: multi-queue preset recalculator unavailable (symbol drift?); caller will use degraded path',
        e,
      );
      return null;
    }
  },
};
