/**
 * battle.js —— 行军发包载荷构造（只造数据，不发起行军）。
 * 模型：plan() 持有一个 raw「数据完备集」，preset()/minimal() 覆盖式装载整份来源（二者互斥），
 *   adjust() 只记校准意图，build() 单点把完备集投影成请求 MarchData（armyListNew/heroList/trapList/formationV2/extraArmy + presetHasHeroes/presetHeroIds）。
 *   完备集内部存预设 0 起格子 pos，战斗位编码（toBattlePos）统一在投影时做，避免重算器与投影口径打架。
 * 三场景：快速派兵 plan().minimal().build()；普通派兵 plan().preset(n).adjust().build()（校准+排除在途）；
 *   活动派兵 plan().preset(n).adjust({ignoreMarched:true}).build()（校准+不排除，快照战斗如卡车掠夺）。
 * 未指定来源/读取失败 → 派空；重算符号不可用时按口径降级（普通=手写过滤，活动=满编原样）。详见 docs/core/battle.md。
 *
 * 两个可选能力（不调则行为逐字节不变）：
 *   autoFill(opts) —— 缺格补兵：adjust 校准后对「预设 num>0 但整格被剔」的空缺格（以及传入 minPercent 时
 *     按满格容量百分比未达标的普通兵格）补预设普通兵。补位范围由预设推导：以本队军种（出征英雄军种投票，
 *     平票看战力）最高等级的非机甲兵为上限，从该等级向下找可派部队补满；该最高级是雷神时才允许雷神参与
 *     （opts.allowThor 显式 true/false 可覆盖，缺省按预设推导）。无英雄（军种判不出）按全部预设兵种的最高级
 *     为上限。本军种无兵退其它军种（同受上限约束）；预设兵种表读不到时回落旧口径（不封顶、不补雷神）。
 *   heroStatus() —— 预设英雄可派差集（同步只读、零发包），出征前「英雄是否全部归队」闸的唯一口径；
 *     不得用 build() 后 heroList 长度比较（那是可派遣+数量上限双重截断，会把上阵名额缩减误报成英雄外出）。
 *
 * 依赖游戏运行时模块经 core/game.js 软获取，缺失即 null，各入口自行降级。
 */
import { game } from './game.js';
import { battlePreset, l10n, army as armyApi } from './game-api.js';
import { createLog } from './log.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=BATTLE） */
const log = createLog('BATTLE');

/**
 * 预设类型（对应 PresetMarchType）：0 默认战斗，1 采集
 * @type {{BATTLE:number, GATHER:number}}
 */
const PRESET_TYPE = {
  BATTLE: 0,
  GATHER: 1,
};

/** @type {number} 最简行军放兵的战斗位（grid 索引发 0，投影时 toBattlePos(0)=1） */
const MINIMAL_GRID_POS = 0;

/**
 * 缺格补兵单格试配轮数上限（候选链跨军种后可能拉长，防极端账号拖慢 build）。
 * 超限即放弃该格（保持空缺照常发车），不影响其它格。
 * @type {number}
 */
const AUTO_FILL_MAX_TRIES = 12;

/**
 * 机甲可随军出征状态（游戏 MechaState.CAN_FIGHT）；其余状态（未开放/不可战/已出征/损坏）均不可
 * @type {number}
 */
const MECHA_CAN_FIGHT = 3;

/**
 * 降级告警是否已打过（重算器恢复后复位）。
 * 必要性：重算器符号不可用时 `build()` 会退回手写过滤/满编原样，而旧实现**一行日志都不打**
 *   （`recalcData` 首句 `if (!battlePreset.ok()) return null` 静默，ACL 层只在**抛错**时才 warn），
 *   事后对着被拒报文根本看不出「这份载荷没经游戏实时校准」。只警一条是防热路径（auto-farm 等逐拍造数）刷屏。
 * @type {boolean}
 */
var degradeWarned = false;

/**
 * 记一条「本次投影未经游戏重算器校准」的告警（恢复后最多再一条）。
 * @param {boolean} excludeMarched 走的哪条降级分支：true=手写过滤（仍排除在途、容量用预设 Num）/ false=满编原样
 */
function noteDegrade(excludeMarched) {
  if (degradeWarned) return;
  degradeWarned = true;
  log.warn(
    'preset recalc unavailable, degraded to %s (per-cell numbers NOT game-calibrated: an over-stock preset goes out as-is).',
    excludeMarched ? 'filterFallback' : 'projectRaw',
  );
}

// ── 战斗位编码 ──────────────────────────────────────────────────────────
/**
 * 把预设 9 宫格索引（0..8，行优先）映射成请求里的战斗位 pos。
 * 口径与 RealNBattleModel.startFight 一致：
 *   索引 0/1/2 → 1/2/3；3/4/5 → 11/12/13；6/7/8 → 21/22/23
 * @param {number} index 阵型索引（0 起）
 * @returns {number} 战斗位 pos
 */
function toBattlePos(index) {
  if (index < 3) return index + 1;
  var col = (index + 1) % 3 || 3;
  if (index < 6) return 10 + col;
  if (index < 9) return 20 + col;
  return index + 1; // 越界兜底：极少见，保持不丢兵
}

/**
 * 单条预设兵种 → 请求 army 条目 {pos, armyId, armyNum[, heroCap][, skinId]}
 * 只带请求需要的字段；isMecha / mechaId 属预设内部标记，不进请求（机甲以其 ArmyId 体现）。
 * @param {object} item 预设 Armys 元素 {ArmyId, Pos, Num, heroCap, skinId?}
 * @returns {object}
 */
function toArmyEntry(item) {
  var entry = {
    pos: toBattlePos(item.Pos | 0),
    armyId: item.ArmyId,
    armyNum: item.Num | 0,
  };
  if (item.heroCap) entry.heroCap = item.heroCap;
  if (item.skinId) entry.skinId = item.skinId;
  return entry;
}

/**
 * 英雄 id 列表 → 请求 heroList：纯 id 数字数组 [id, ...]（不是 {heroId} 对象数组）。
 * 口径：游戏 heroList 直接取 attackerHeros（RealNBattleModel attackerHeros = o.heroIds），
 * 902 start_commonMarch 与 1204 ALLIANCE_Assembly_Join 都发 `heroList: this.attackerHeros`——英雄 id 数字数组。
 * @param {number[]} ids
 * @returns {number[]}
 */
function toHeroList(ids) {
  return (ids || []).slice();
}

/**
 * 预设 extraArmy（数组）→ 请求 extraArmy（对象 {armyId, armyNum}，无则 {}）。
 * 与 RealNBattleModel 里 CurBattleData.extraArmy 的 {armyId, armyNum} 口径一致。
 * @param {object[]|object} extra 预设 _extraArmy
 * @returns {object}
 */
function toExtraArmy(extra) {
  var list = extra;
  if (!list) return {};
  if (!Array.isArray(list)) list = [list];
  if (!list.length) return {};
  var armyNum = 0;
  for (var i = 0; i < list.length; i++) {
    armyNum += list[i].Num | 0;
  }
  return { armyId: list[0].ArmyId, armyNum: armyNum };
}

// ── 预设部队读取 ────────────────────────────────────────────────────────
/**
 * PresetMarchController 单例（缺失时记日志并返回 null）
 * @returns {object|null}
 */
function presetMarchCtl() {
  var m = game.get('PresetMarchController');
  var inst = m && m.default && m.default.instance;
  if (!inst) log.warn('PresetMarchController.instance unavailable.');
  return inst || null;
}

// ── 运行时依赖 ──────────────────────────────────────────────────────
/** @returns {object|null} UserData 数据面（DataCenter.DATA.UserData） */
function userData() {
  var dc = game.get('DataCenter');
  return (dc && dc.DATA && dc.DATA.UserData) || null;
}
/** @returns {object|null} HeroController 单例 */
function heroCtl() {
  var m = game.get('HeroController');
  return (m && m.HeroController && m.HeroController.getInstance()) || null;
}
/** @returns {object|null} MechaController 单例 */
function mechaCtl() {
  var m = game.get('MechaController');
  return (m && m.MechaController && m.MechaController.getInstance()) || null;
}

/**
 * 指定兵种可用（战斗可派）总数
 * @param {number} armyId 兵种 id
 * @returns {number}
 */
function getAvailableArmyNum(armyId) {
  var u = userData();
  return (u && u.getCanUseArmyLenByArmyId(armyId)) || 0;
}
/**
 * 从"当前可派遣部队"里挑等级最低的一支（供最简行军按 1 数量派遣）。
 * 可派遣判据与 getCanUseArmyLenByArmyId 一致：army.Normal && army.CanBattle；等级取 army.Data.level。
 * @returns {{armyId:number, level:number}|null} 无可用部队时返回 null
 */
function armyConfig(armyId) {
  return l10n.tableRow('ARMY', armyId) || l10n.tableRow('army', armyId);
}
function armyType(armyId) {
  var row = armyConfig(armyId);
  return row && Number(row.type != null ? row.type : row.Type);
}
function isLeiShenArmy(armyId) {
  var row = armyConfig(armyId);
  return !!row && Number(row.quality != null ? row.quality : row.Quality) === 5;
}
function findLowestLevelAvailableArmy(skipLeiShen) {
  var u = userData();
  if (!u || typeof u.userArmyForEach !== 'function') return null;
  var best = null;
  u.userArmyForEach(function (army) {
    if (!army || !army.ArmyId) return;
    if (!army.Normal || !army.CanBattle) return; // 与 getCanUseArmyLenByArmyId 同判据
    if (skipLeiShen && isLeiShenArmy(army.ArmyId)) return;
    var level = (army.Data && army.Data.level) | 0;
    if (!best || level < best.level) best = { armyId: army.ArmyId, level: level };
  });
  return best;
}
/** 可派遣英雄列表（原始对象数组，元素含 _id） */
function getMarchableHeroes() {
  var inst = heroCtl();
  return (inst && inst.getHaveHeroCanMarchList()) || [];
}
/**
 * 我方机甲列表
 * @param {number} mechaId 机甲 cfg id（如 1004）
 * @returns {object[]} 机甲数组，实际只用 [0]
 */
function getMyMechaList(mechaId) {
  var inst = mechaCtl();
  return (inst && inst.getMyMechaList(mechaId)) || [];
}
/**
 * 机甲战斗状态：0 未开放 / 1 当前样本语义未知 / 2 不能战斗 / 3 可战斗 / 4 已出征(行军中) / 5 损坏。
 * 仅 3 可用；未知值、控制器缺失及未拥有均按不可上阵处理。
 * @param {object} mecha 机甲对象（非 cfg id）
 * @returns {number}
 */
function getMechaState(mecha) {
  var inst = mechaCtl();
  return (inst && mecha && inst.getMechaStateByMecha(mecha)) || 0;
}
/** 军阵是否已在出征 */
function isFormationMarching(formationCode) {
  var m = game.get('FightFormationAdvController');
  var inst = m && m.default && m.default.Instance;
  return !!(inst && inst.getAdvFormationMarching(formationCode));
}

/**
 * 机甲是否可随军出征：必须已拥有、服务器明确标记 marching=false，且运行时状态为可战斗。
 * marching 缺失/非 false 或状态不是 CAN_FIGHT(3) 均按不可用处理。
 * @param {number} mechaId 机甲 cfg id
 * @returns {boolean}
 */
function isMechaCanFight(mechaId) {
  if (!mechaId) return false;
  var mecha = getMyMechaList(mechaId)[0];
  if (!mecha) return false;
  var sd = mecha.mechaServerData;
  if (!sd || sd.marching !== false) return false; // 仅接受服务器明确标记为未出征
  return getMechaState(mecha) === MECHA_CAN_FIGHT;
}

/**
 * 过滤已派出的英雄：仅保留在"可派遣英雄"名单（getHaveHeroCanMarchList）内的 id
 * @param {number[]} heroIds 预设 HeroIds
 * @returns {number[]} 可出征的英雄 id
 */
function filterHeroIds(heroIds) {
  var set = new Set();
  getMarchableHeroes().forEach(function (h) {
    if (h) set.add(h._id);
  });
  return (heroIds || []).filter(function (id) {
    return set.has(id);
  });
}

// ── 缺格补兵（autoFill）判据与选种 ─────────────────────────────────────
/**
 * 英雄 → 军种（hero 表行）：army_type（101 陆/201 海/301 空）优先，兜底 hero_type（0/1/2 → 101/201/301，
 * 源码 QuickArmyEnterBtn 同口径：100*(hero_type+1)+1），非法/读不到 → 0。
 * @param {number} id 英雄 id
 * @returns {number} 101/201/301 或 0
 */
function heroBranch(id) {
  var row = l10n.tableRow('hero', id);
  if (!row) return 0;
  var t = row.army_type | 0;
  if (t === 101 || t === 201 || t === 301) return t;
  var ht = row.hero_type;
  if (ht != null) {
    var n = ht | 0;
    if (n >= 0 && n <= 2) return 100 * (n + 1) + 1;
  }
  return 0;
}

/**
 * 英雄战力（平票裁决用）：UserData.Heros[id].Power（游戏 HeroData 实例，源码同源）→
 * hero 表 power 列兜底 → 0。
 * @param {number} id 英雄 id
 * @returns {number}
 */
function heroPower(id) {
  var u = userData();
  var h = u && u.Heros && u.Heros[id];
  if (h && h.Power != null) {
    var p = Number(h.Power);
    if (isFinite(p)) return p;
  }
  var row = l10n.tableRow('hero', id);
  var tp = row && Number(row.power);
  return isFinite(tp) ? tp : 0;
}

/**
 * 队伍军种：出征英雄军种投票——票数唯一最多取之；并列时取「并列军种内最高战力英雄」战力更大者
 * （三英雄三军种即全体战力最高英雄的军种）；再相等按军种号小者（101<201<301）保确定性。
 * 全部判不出 → 0（调用方不补位，绝不猜）。
 * @param {number[]} heroIds 实际出征英雄 id（重算截断后的 entry.heroIds）
 * @returns {number} 101/201/301 或 0
 */
function queueBranch(heroIds) {
  var cnt = {};
  var bestPower = {};
  var order = [];
  (heroIds || []).forEach(function (id) {
    var b = heroBranch(id);
    if (!b) return;
    if (!cnt[b]) {
      cnt[b] = 0;
      order.push(b);
    }
    cnt[b] += 1;
    var p = heroPower(id);
    if (bestPower[b] == null || p > bestPower[b]) bestPower[b] = p;
  });
  var topCnt = 0;
  order.forEach(function (b) {
    if (cnt[b] > topCnt) topCnt = cnt[b];
  });
  if (!topCnt) return 0;
  var winners = order.filter(function (b) {
    return cnt[b] === topCnt;
  });
  if (winners.length === 1) return winners[0];
  winners.sort(function (a, b) {
    return bestPower[b] - bestPower[a] || a - b;
  });
  return winners[0];
}

/**
 * 是否雷神系部队（quick-repair/classify.js 同口径）：Data.thor_group>0 || Data.glorious_science_group>0。
 * @param {object} army userArmyForEach 部队对象
 * @returns {boolean}
 */
function isThorArmy(army) {
  var d = army && army.Data;
  if (!d) return false;
  return (Number(d.thor_group) || 0) > 0 || (Number(d.glorious_science_group) || 0) > 0;
}

/**
 * 补位雷神参考（预设推导）：预设里 num>0 的非机甲兵按 ARMY 规格表取等级，branch>0 时只认该军种；
 * 返回其中最高等级条目及「最高级是否雷神」（是雷神才默认允许雷神参与补位）。
 * 只用于推导默认雷神开关，不再作为补位候选的等级上限：候选始终按同军种最高等级可派兵选取。
 * 无可用条目/表读不到返回 null，调用方回落不补雷神。
 * @param {object} d raw 完备集
 * @param {number} branch 本队军种（0=无英雄，按全局参考）
 * @returns {{level:number, allowThor:boolean}|null}
 */
function presetFillRef(d, branch) {
  var best = null;
  (d.armyInfo || []).forEach(function (it) {
    if (!it || it.isMecha || (it.num | 0) <= 0) return;
    var s = armyApi.spec(it.armyId);
    if (!s) return;
    if (branch && s.type !== branch) return;
    if (!best || s.level > best.level) best = { level: s.level, allowThor: s.tier === 'thor' };
    else if (s.level === best.level && s.tier === 'thor') best.allowThor = true;
  });
  return best;
}

/**
 * 补位候选（全序、含所有军种）：只收 Normal && CanBattle 且在营的三军种部队；未 allowThor 时排除雷神；
 * 不按预设等级封顶，始终按「本队军种最高等级可派兵」排序（同等级比战力、再比 ArmyId）。
 * 排除在途口径下预筛「可派额度>0」（仅初筛，最终由重算器逐格裁决）。
 * 排序：本队军种优先（0/1）→ 等级降序 → 战力降序 → ArmyId 降序
 * （本军种由高到低，再接其它军种由高到低）。
 * @param {number} branch 本队军种（0=无英雄，不设军种优先）
 * @param {{allowThor:boolean}} opts autoFill 意图
 * @param {boolean} excludeMarched 与重算同口径（true 时预筛可派额度）
 * @returns {{armyId:number, type:number, level:number, power:number}[]}
 */
function collectFillCandidates(branch, opts, excludeMarched) {
  var u = userData();
  if (!u || typeof u.userArmyForEach !== 'function') return [];
  var allowThor = !!(opts && opts.allowThor);
  var cands = [];
  u.userArmyForEach(function (army) {
    if (!army || !army.ArmyId) return;
    if (!army.Normal || !army.CanBattle) return; // 与 getCanUseArmyLenByArmyId 同判据
    var type = (army.Data && army.Data.type) | 0;
    if (type !== 101 && type !== 201 && type !== 301) return; // 只认三军种（机甲/异常部队不进候选）
    if (army.isMecha || army.mechaId || (army.Data && (army.Data.isMecha || army.Data.mechaId)))
      return;
    if (!allowThor && (isThorArmy(army) || isLeiShenArmy(army.ArmyId))) return;
    if (excludeMarched && getAvailableArmyNum(army.ArmyId) <= 0) return;
    cands.push({
      armyId: army.ArmyId,
      type: type,
      level: (army.Data && army.Data.level) | 0,
      power: (army.Data && army.Data.power) | 0,
    });
  });
  cands.sort(function (a, b) {
    var am = a.type === branch ? 0 : 1;
    var bm = b.type === branch ? 0 : 1;
    if (am !== bm) return am - bm;
    if (a.level !== b.level) return b.level - a.level;
    if (a.power !== b.power) return b.power - a.power;
    return b.armyId - a.armyId;
  });
  return cands;
}

/**
 * 缺格补兵：对「预设 num>0 但首次重算后整格被剔（live<=0）」的空缺格逐格试配候选；传入 opts.minPercent 时，
 * 另对「普通兵格仍有兵但 live 低于格容量该百分比」的未达标格换兵（门槛只在容量可用且 >=live 时生效，
 * 容量缺失/矛盾时不换兵、空格仍照常补）。
 * 候选范围：不按预设等级封顶，取可派的三军种非机甲部队，本队军种优先、同军种内等级降序（用户口径：
 * 除雷神外最高等级的同军种兵）；无英雄（军种判不出）不设军种优先。雷神开关默认按预设推导
 * （预设本队军种最高级条目是雷神才允许），opts.allowThor 显式 true/false 可覆盖。
 * 机甲格与越界格不参与（预设只是机甲占位，不换普通兵）。
 * 约束（docs/core/battle.md §5/§6）：按 pos 升序定案（重算器按数组序扣池，后格只能吃剩余，
 * 已定案格份额不会被反噬）；每轮从 raw 重建 entry.armyInfo 并 sort(pos) 后喂重算器（重算会就地剔除
 * num<=0 条目，不能复用）；中途 recalc 失败 → 回滚到补位前快照（fail closed，不补位）。
 * @param {object} entry 已完成首次 recalc 的自建 entry（就地改写）
 * @param {object} d raw 完备集
 * @param {{allowThor?:boolean, minPercent?:number}} opts autoFill 意图（allowThor 缺省按预设推导；
 *   minPercent 未传时只补空缺格，传入时另按满格容量百分比替换未达标普通兵格）
 * @param {boolean} excludeMarched 与首次 recalc 同口径
 * @returns {{branch:number, filled:{pos:number,armyId:number,cross:boolean}[], skipped:number[]}|null}
 *   null = 无可补（无空缺 / 无候选），此时 entry 未被改写；filled/skipped 的 pos 为战斗位编码
 */
function fillVacantCells(entry, d, opts, excludeMarched) {
  var raw = d.armyInfo.filter(function (it) {
    return (it.num | 0) > 0;
  });
  raw.sort(function (a, b) {
    return a.pos - b.pos;
  });
  var branch = queueBranch(entry.heroIds); // 0 = 无英雄：不设军种优先
  var ref = presetFillRef(d, branch);
  var eff = {
    allowThor:
      opts && typeof opts.allowThor === 'boolean' ? opts.allowThor : !!(ref && ref.allowThor),
  };
  var minPercent = opts && opts.minPercent != null ? opts.minPercent : null;

  // 补位前快照（中途 recalc 失败时回滚，保证 fail closed）
  var baseArmyInfo = (entry.armyInfo || []).map(function (a) {
    return { armyId: a.armyId, num: a.num | 0, pos: a.pos, heroCap: a.heroCap || 0 };
  });
  var baseExtra = entry.extraArmy
    ? { armyId: entry.extraArmy.armyId, armyNum: entry.extraArmy.armyNum | 0 }
    : null;
  var baseFormationV2 = entry.formationV2 | 0;

  var info = { branch: branch, filled: [], skipped: [] };
  var assigned = {}; // pos -> {armyId, type}（已定案格，后续轮次冻结）
  var cands = null; // 候选链只与 branch/eff 有关，首次需要时算一次

  var checkMarch = excludeMarched !== false;
  for (var ri0 = 0; ri0 < raw.length; ri0++) {
    var cell = raw[ri0];
    var pos = cell.pos;
    if (cell.isMecha || pos < 0 || pos > 8) continue; // 机甲/越界格不参与
    var live = 0;
    for (var li = 0; li < (entry.armyInfo || []).length; li++) {
      if (entry.armyInfo[li].pos === pos) live = entry.armyInfo[li].num | 0;
    }
    // 未达标门槛：仅传 minPercent 且格容量可用（cap >= live，与重算结果不矛盾）时生效
    var threshold = 0;
    if (minPercent != null) {
      var cap = battlePreset.posMax(pos, entry.formationV2, entry.heroIds);
      if (cap != null && cap >= live) threshold = Math.max(1, Math.floor((cap * minPercent) / 100));
    }
    if (live > 0 && (!threshold || live >= threshold)) continue;
    if (!cands) {
      cands = collectFillCandidates(branch, eff, excludeMarched);
      if (!cands.length) {
        log.debug(
          'autoFill skip: no candidate army. branch=%d;thor=%s;pos=%d',
          branch,
          eff.allowThor ? 'y' : 'n',
          pos,
        );
        return null;
      }
    }

    // 本格试配前状态（未定案/被拒时恢复，确保失败不污染已定案结果）
    var prevArmyInfo = (entry.armyInfo || []).map(function (a) {
      return { armyId: a.armyId, num: a.num | 0, pos: a.pos, heroCap: a.heroCap || 0 };
    });
    var prevExtra = entry.extraArmy
      ? { armyId: entry.extraArmy.armyId, armyNum: entry.extraArmy.armyNum | 0 }
      : null;
    var prevFormationV2 = entry.formationV2 | 0;

    var chosen = null;
    var fallback = null;
    var limit = threshold ? cands.length : Math.min(cands.length, AUTO_FILL_MAX_TRIES);
    for (var ci = 0; ci < limit; ci++) {
      var candidate = cands[ci];
      if (candidate.type !== branch && fallback) break;
      var rebuilt = [];
      for (var ri = 0; ri < d.armyInfo.length; ri++) {
        var it = d.armyInfo[ri];
        if ((it.num | 0) <= 0) continue;
        var asg = assigned[it.pos];
        rebuilt.push({
          armyId: asg ? asg.armyId : it.pos === pos ? candidate.armyId : it.armyId,
          num: it.num | 0,
          pos: it.pos,
          heroCap: it.heroCap || 0,
        });
      }
      rebuilt.sort(function (a, b) {
        return a.pos - b.pos;
      });
      entry.armyInfo = rebuilt;
      if (battlePreset.recalc(entry, checkMarch) === null) {
        entry.armyInfo = baseArmyInfo;
        entry.extraArmy = baseExtra;
        entry.formationV2 = baseFormationV2;
        log.warn('autoFill aborted: recalc failed mid-iteration, keep original payload.');
        return null;
      }
      var count = 0;
      for (var li2 = 0; li2 < (entry.armyInfo || []).length; li2++) {
        if (entry.armyInfo[li2].pos === pos) count = entry.armyInfo[li2].num | 0;
      }
      if (count <= 0) continue;
      if (candidate.type !== branch || count >= threshold) {
        chosen = candidate;
        break;
      }
      if (!fallback) {
        fallback = {
          candidate: candidate,
          armyInfo: (entry.armyInfo || []).map(function (a) {
            return { armyId: a.armyId, num: a.num | 0, pos: a.pos, heroCap: a.heroCap || 0 };
          }),
          extraArmy: entry.extraArmy
            ? { armyId: entry.extraArmy.armyId, armyNum: entry.extraArmy.armyNum | 0 }
            : null,
          formationV2: entry.formationV2 | 0,
        };
      }
    }
    if (!chosen && fallback) {
      chosen = fallback.candidate;
      entry.armyInfo = fallback.armyInfo;
      entry.extraArmy = fallback.extraArmy;
      entry.formationV2 = fallback.formationV2;
    }
    if (!chosen) {
      entry.armyInfo = prevArmyInfo;
      entry.extraArmy = prevExtra;
      entry.formationV2 = prevFormationV2;
      info.skipped.push(toBattlePos(pos));
    } else if (chosen.armyId !== cell.armyId) {
      assigned[pos] = { armyId: chosen.armyId, type: chosen.type };
      info.filled.push({
        pos: toBattlePos(pos),
        armyId: chosen.armyId,
        cross: chosen.type !== branch,
      });
    } else {
      entry.armyInfo = prevArmyInfo;
      entry.extraArmy = prevExtra;
      entry.formationV2 = prevFormationV2;
    }
  }
  if (!info.filled.length && !info.skipped.length) return null;
  log.info(
    'autoFill. branch=%d;thor=%s;min=%s;filled=%s;skipped=%s',
    info.branch,
    eff.allowThor ? 'y' : 'n',
    minPercent != null ? String(minPercent) : '-',
    info.filled.length
      ? info.filled
          .map(function (f) {
            return f.pos + ':' + f.armyId + (f.cross ? '*' : '');
          })
          .join(',')
      : '-',
    info.skipped.length ? info.skipped.join(',') : '-',
  );
  return info;
}

/**
 * 校准：对整份 raw 完备集交游戏重算器实时算每格可派数（含可派兵池逐格消耗、英雄可派截断、补位容量）。
 * 预设 num 只是保存那一刻的容量快照，真实上限由 Buff 池+英雄统率+可派兵池逐格消耗动态决定，手写公式复现不出来。
 * 关键约束（详见 docs/core/battle.md §2.1/§6）：每格直接采纳重算器实时值（与游戏出兵面板「发满」一致，
 *   容量提升后出兵数随之上涨，不被预设快照封顶；超发防线在重算器内部：格容量∧持有数∧可派兵池逐只扣）、
 *   按 pos 升序喂入（兵池按数组序消耗）、只喂自建副本（重算器就地改写）。
 * @param {object} d raw 完备集（{armyInfo(grid pos), heroIds, formationV2, extraRaw}）
 * @param {boolean} excludeMarched true=排除在途（普通）/ false=全量池（活动）
 * @param {{allowThor?:boolean}|null} [autoFillOpts] 补位意图（MarchPlan#autoFill）；不传则零影响
 * @returns {object|null} MarchData；重算能力不可用返回 null（调用方降级）
 */
function recalcData(d, excludeMarched, autoFillOpts) {
  if (!battlePreset.ok()) return null;
  var srcByPos = {};
  var armyInfo = [];
  d.armyInfo.forEach(function (it) {
    srcByPos[it.pos] = it; // 重算后按 pos 找回原条目，带回 skinId/heroCap 等游戏不认的字段
    armyInfo.push({ armyId: it.armyId, num: it.num | 0, pos: it.pos, heroCap: it.heroCap || 0 });
  });
  if (!armyInfo.length) return null;
  armyInfo.sort(function (a, b) {
    return a.pos - b.pos;
  });
  var extra = toExtraArmy(d.extraRaw);
  var entry = {
    index: 0,
    formation: 0,
    formationV2: d.formationV2 | 0,
    heroIds: d.heroIds.slice(),
    armyInfo: armyInfo,
    extraArmy: extra.armyId ? extra : null,
  };
  // excludeMarched=true → checkMarch=true（排除在途）；false → checkMarch=false（全部持有池，容量校准恒做）
  if (battlePreset.recalc(entry, excludeMarched !== false) === null) return null;

  // 缺格补兵（可选意图）：首次校准后执行；null=无可补，entry 保持首次结果（摘要日志在 fillVacantCells 内打）
  var fillInfo = autoFillOpts ? fillVacantCells(entry, d, autoFillOpts, excludeMarched) : null;
  var fillMap = {}; // pos -> true（补位格：机甲皮肤不落到普通兵）
  if (fillInfo) {
    fillInfo.filled.forEach(function (f) {
      fillMap[f.pos] = true;
    });
  }

  var armys = [];
  (entry.armyInfo || []).forEach(function (a) {
    var src = srcByPos[a.pos];
    var live = a.num | 0; // 发满语义：实时值直接采纳（可高于预设快照），src 只用于找回原条目带回 skinId/heroCap
    if (live <= 0) return;
    var skinId = src && src.skinId;
    armys.push(
      toArmyEntry({
        ArmyId: a.armyId, // 机甲条目的 armyId 会被游戏按当前 armyType 换算，取返回值
        Pos: a.pos,
        Num: live,
        heroCap: src && src.heroCap,
        skinId: skinId,
      }),
    );
  });
  var extraArmy = {};
  if (entry.extraArmy && entry.extraArmy.armyId) {
    var liveExtra = entry.extraArmy.armyNum | 0; // 无补位容量时游戏已把 extraArmy 置 null；有容量则直接发满
    if (liveExtra > 0) extraArmy = { armyId: entry.extraArmy.armyId, armyNum: liveExtra };
  }
  var out = {
    armyListNew: armys,
    heroList: toHeroList(entry.heroIds), // 游戏已按"可派遣 + 数量上限"截断
    trapList: [],
    formationV2: entry.formationV2 | 0,
    extraArmy: extraArmy,
    presetHasHeroes: d.heroIds.length > 0,
    // 非报文位（与 presetHasHeroes 同列）：预设原始英雄集，未经可派过滤，供调用方做行军身份比对
    presetHeroIds: d.heroIds.slice(),
  };
  if (autoFillOpts) {
    // 非报文位：补位摘要（供 feat 打 QUICK_ATTACK tag 日志，跨 tag 可诊断）；未调 autoFill 时不挂此字段
    out.autoFillInfo = fillInfo || { branch: 0, filled: [], skipped: [] };
  }
  return out;
}

/**
 * 多队列共享资源批量校准（秘境固定三槽）。与单条 recalcData 的差别只在资源口径：
 * 三份自建 entry 一次交重算器，兵池/英雄/军阵按槽序共同消耗，不逐槽独立判可用。
 * 任一槽无兵则不产出可发送队列；重算器不可用/抛错一律返回 null，调用方**宁可不发也不降级超发**。
 * @param {object[]} list raw 完备集数组
 * @returns {object[]|null} 每槽 MarchData（含 formation / formationV2）
 */
function recalcManyData(list) {
  if (!battlePreset.ok() || !list.length) return null;
  var entries = [];
  var sources = [];
  list.forEach(function (d, index) {
    var srcByPos = {};
    var armyInfo = [];
    (d.armyInfo || []).forEach(function (it) {
      srcByPos[it.pos] = it;
      armyInfo.push({ armyId: it.armyId, num: it.num | 0, pos: it.pos, heroCap: it.heroCap || 0 });
    });
    armyInfo.sort(function (a, b) {
      return a.pos - b.pos;
    });
    var extra = toExtraArmy(d.extraRaw);
    entries.push({
      index: index,
      formation: d.formation | 0,
      formationV2: d.formationV2 | 0,
      heroIds: (d.heroIds || []).slice(),
      armyInfo: armyInfo,
      extraArmy: extra.armyId ? extra : null,
    });
    sources.push(srcByPos);
  });
  if (battlePreset.recalcMany(entries, false) === null) return null;
  return entries.map(function (entry, index) {
    var d = list[index];
    var srcByPos = sources[index];
    var armyListNew = [];
    (entry.armyInfo || []).forEach(function (a) {
      var src = srcByPos[a.pos];
      var live = a.num | 0;
      if (live <= 0) return;
      armyListNew.push(
        toArmyEntry({
          ArmyId: a.armyId,
          Pos: a.pos,
          Num: live,
          heroCap: src && src.heroCap,
          skinId: src && src.skinId,
        }),
      );
    });
    var extraArmy = {};
    if (entry.extraArmy && entry.extraArmy.armyId) {
      var liveExtra = entry.extraArmy.armyNum | 0;
      if (liveExtra > 0) extraArmy = { armyId: entry.extraArmy.armyId, armyNum: liveExtra };
    }
    return {
      armyListNew: armyListNew,
      heroList: toHeroList(entry.heroIds),
      trapList: [],
      formation: entry.formation | 0,
      formationV2: entry.formationV2 | 0,
      extraArmy: extraArmy,
      presetHasHeroes: (d.heroIds || []).length > 0,
      presetHeroIds: (d.heroIds || []).slice(),
    };
  });
}

/**
 * 读预设原始数据（loadPreset 用）。
 * 预设对象既有 getter（Armys/HeroIds/extraArmy）也有下划线私有字段，二者取其一兜底。
 * @param {number} index 预设索引（0 起）
 * @param {number} type  预设类型：0 战斗 / 1 采集
 * @returns {{rawArmys:object[], rawHeroIds:number[], rawExtra:object[]|object, formationV2:number}|null}
 */
function readPreset(index, type) {
  var ctl = presetMarchCtl();
  if (!ctl) return null;
  var preset = ctl.getPreMarchByIndex(index, type);
  if (!preset) return null;
  return {
    rawArmys: preset.Armys || preset._Armys,
    rawHeroIds: preset.HeroIds || preset._HeroIds,
    rawExtra: preset.extraArmy || preset._extraArmy,
    formation: (ctl.getFormationByIndex && ctl.getFormationByIndex(index, type)) || 0,
    formationV2: (ctl.getFormationV2ByIndex && ctl.getFormationV2ByIndex(index, type)) || 0,
  };
}

// ── 装载：来源 → raw 完备集（存 grid pos，不编码、不重算、不过滤）───────
/**
 * 装载某个预设队伍为 raw 完备集（覆盖式来源选择）。
 * @param {number} index 预设索引（0 起）
 * @param {number} type  预设类型：0 战斗 / 1 采集
 * @returns {object|null} {source,armyInfo,heroIds,formationV2,extraRaw}；读取失败返回 null
 */
function strategyIds(values) {
  return (Array.isArray(values) ? values : [])
    .map(function (value) {
      return Number(value) | 0;
    })
    .filter(function (value) {
      return value > 0;
    });
}
function availableNormalArmyPool(skipLeiShen) {
  var u = userData();
  var pool = [];
  if (!u || typeof u.userArmyForEach !== 'function') return pool;
  u.userArmyForEach(function (army) {
    if (!army || !army.ArmyId || !army.Normal || !army.CanBattle) return;
    if (army.isMecha || army.mechaId || (army.Data && (army.Data.isMecha || army.Data.mechaId)))
      return;
    if (skipLeiShen && (isThorArmy(army) || isLeiShenArmy(army.ArmyId))) return;
    pool.push({
      ArmyId: army.ArmyId,
      type: armyType(army.ArmyId),
      level: (army.Data && army.Data.level) | 0,
      power: (army.Data && army.Data.power) | 0,
    });
  });
  // 与补兵候选同序：等级降序 → 战力降序 → ArmyId 降序。
  // 雷神槽替换必须先拿最高等级普通兵，不能按 userArmyForEach 遍历顺序取首条（会把 100 级排在 101 级前）。
  pool.sort(function (a, b) {
    if (a.level !== b.level) return b.level - a.level;
    if (a.power !== b.power) return b.power - a.power;
    return b.ArmyId - a.ArmyId;
  });
  return pool;
}
function firstArmyByType(pool, wantedType) {
  for (var i = 0; i < pool.length; i++) {
    if (pool[i].type === wantedType) return pool[i];
  }
  return pool[0] || null;
}
function mechaArmyId(mechaId) {
  var u = userData();
  if (!u) return 0;
  var rows = l10n.tableRows('army') || [];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (row && row.mecha_id === mechaId && row.level === u.Level && row.type === 101) return row.id;
  }
  return 0;
}
function loadPreset(index, type, strategy) {
  var rp = readPreset(index, type);
  if (!rp) return null;
  strategy = strategy || {};
  var skipLeiShen = !!strategy.skipLeiShen;
  var normalPool = availableNormalArmyPool(skipLeiShen);
  if (skipLeiShen && !normalPool.length) return null;

  var mechaIds = strategyIds(strategy.mechas);
  var customMecha = mechaIds.length > 0;
  var chosenMecha = null;
  for (var mechaIndex = 0; mechaIndex < mechaIds.length; mechaIndex++) {
    var mechaId = mechaIds[mechaIndex];
    var mecha = getMyMechaList(mechaId)[0];
    if (!mecha || !isMechaCanFight(mechaId)) continue;
    var selectedArmyId = mechaArmyId(mechaId);
    if (!selectedArmyId) continue;
    chosenMecha = { id: mechaId, armyId: selectedArmyId };
    break;
  }
  var armyInfo = [];
  (rp.rawArmys || []).forEach(function (item) {
    if (!item || !item.ArmyId) return;
    var selected = item;
    var presetMechaId = Number(item.mechaId) || 0;
    if (customMecha && (item.isMecha || presetMechaId)) {
      if (chosenMecha) {
        selected = {
          ...item,
          ArmyId: chosenMecha.armyId,
          mechaId: chosenMecha.id,
          isMecha: true,
        };
      } else selected = firstArmyByType(normalPool, armyType(item.ArmyId));
    } else if (skipLeiShen && isLeiShenArmy(item.ArmyId)) {
      selected = firstArmyByType(normalPool, armyType(item.ArmyId));
    }
    if (!selected) return;
    armyInfo.push({
      armyId: selected.ArmyId,
      num: item.Num | 0,
      pos: item.Pos | 0,
      heroCap: item.heroCap || 0,
      skinId: item.skinId,
      mechaId: selected.mechaId || 0,
      isMecha: !!(selected.isMecha || selected.mechaId),
    });
  });
  var formationV2 = rp.formationV2 | 0;
  var formations = strategyIds(strategy.formations);
  var customFormation = formations.length > 0;
  if (customFormation) {
    formationV2 = 0;
    for (var i = 0; i < formations.length; i++) {
      if (!isFormationMarching(formations[i])) {
        formationV2 = formations[i];
        break;
      }
    }
  }
  var extraRaw = rp.rawExtra;
  var extraList = Array.isArray(extraRaw) ? extraRaw : extraRaw ? [extraRaw] : [];
  if (skipLeiShen && extraList[0] && isLeiShenArmy(extraList[0].ArmyId)) {
    var extraReplacement = firstArmyByType(normalPool, armyType(extraList[0].ArmyId));
    extraRaw = extraReplacement ? [{ ...extraList[0], ArmyId: extraReplacement.ArmyId }] : null;
    extraList = extraRaw || [];
  }
  var requireSharkExtra = customFormation && formationV2 === 1001;
  if (requireSharkExtra && !(extraList[0] && extraList[0].ArmyId)) {
    var extraSeed = armyInfo
      .slice()
      .sort(function (a, b) {
        return a.pos - b.pos;
      })
      .find(function (item) {
        return item.armyId && !item.isMecha;
      });
    extraRaw = extraSeed ? [{ ArmyId: extraSeed.armyId, Num: 1 }] : null;
  }
  return {
    source: 'preset',
    armyInfo: armyInfo,
    heroIds: (rp.rawHeroIds || []).slice(),
    formation: rp.formation | 0,
    formationV2: formationV2,
    extraRaw: extraRaw,
    requireSharkExtra: requireSharkExtra,
  };
}

/**
 * 装载最简出征为 raw 完备集：最低级可派遣部队 1 支放 grid0，其余全零；无可用部队则 armyInfo 为空。
 * 不查在途额度（快速派兵语义）。
 * @returns {object} 完备集
 */
function loadMinimal(strategy) {
  var found = findLowestLevelAvailableArmy(strategy && strategy.skipLeiShen);
  return {
    source: 'minimal',
    armyInfo: found ? [{ armyId: found.armyId, num: 1, pos: MINIMAL_GRID_POS }] : [],
    heroIds: [],
    formationV2: 0,
    extraRaw: null,
  };
}

// ── 投影：raw 完备集 → 请求 MarchData ─────────────────────────────────
/**
 * 满编原样投影：armyNum 取完备集保存值，不 filter 不重算（不消耗真实行军池的快照场景用，如卡车掠夺）。
 * @param {object} d raw 完备集
 * @returns {object} MarchData
 */
function projectRaw(d) {
  return {
    armyListNew: d.armyInfo.map(function (it) {
      return toArmyEntry({
        ArmyId: it.armyId,
        Pos: it.pos,
        Num: it.num,
        heroCap: it.heroCap,
        skinId: it.skinId,
      });
    }),
    heroList: toHeroList(d.heroIds),
    trapList: [],
    formationV2: d.formationV2 | 0,
    extraArmy: toExtraArmy(d.extraRaw),
    presetHasHeroes: d.heroIds.length > 0,
    presetHeroIds: d.heroIds.slice(),
  };
}

/**
 * 降级投影（游戏符号不可用 + 普通口径）：手写过滤剔除已派出部队/英雄、军阵在途置 0；容量用预设 num，不重算。
 * @param {object} d raw 完备集
 * @returns {object} MarchData
 */
function filterFallback(d) {
  var remaining = {}; // armyId -> 该兵种剩余可派额度（懒查一次）
  var armys = [];
  d.armyInfo.forEach(function (it) {
    if (it.isMecha) {
      // 机甲走战斗状态判定
      if (isMechaCanFight(it.mechaId))
        armys.push(
          toArmyEntry({
            ArmyId: it.armyId,
            Pos: it.pos,
            Num: it.num,
            heroCap: it.heroCap,
            skinId: it.skinId,
          }),
        );
      return;
    }
    if (remaining[it.armyId] === undefined) remaining[it.armyId] = getAvailableArmyNum(it.armyId);
    var take = Math.min(it.num | 0, remaining[it.armyId]);
    if (take <= 0) return; // 该兵种已全部派出
    remaining[it.armyId] -= take;
    armys.push(
      toArmyEntry({
        ArmyId: it.armyId,
        Pos: it.pos,
        Num: take,
        heroCap: it.heroCap,
        skinId: it.skinId,
      }),
    );
  });
  var formationV2 = d.formationV2;
  if (formationV2 && isFormationMarching(formationV2)) {
    formationV2 = 0; // 军阵在途 → 置 0（游戏/服务器不认非法在途军阵）
  }
  return {
    armyListNew: armys,
    heroList: toHeroList(filterHeroIds(d.heroIds)),
    trapList: [],
    formationV2: formationV2,
    extraArmy: toExtraArmy(d.extraRaw),
    presetHasHeroes: d.heroIds.length > 0,
    presetHeroIds: d.heroIds.slice(),
  };
}

/**
 * 空部队行军数据：armyListNew 为空，其余字段归零。
 * 用于"未指定任何数据来源"或"预设读取失败"的派空场景。
 * @returns {object} MarchData
 */
function emptyMarchData() {
  return {
    armyListNew: [],
    heroList: [],
    trapList: [],
    formationV2: 0,
    extraArmy: {},
    presetHasHeroes: false,
    presetHeroIds: [],
  };
}

/**
 * 行军计划构造器（由 Battle#plan 创建）：链式操作一个 raw 数据完备集，build() 单点投影成请求字段。
 * preset()/minimal() 是互斥的整份覆盖式装载；adjust() 只记校准意图、延迟到 build() 执行（避免顺序陷阱）。
 * 三场景与组合矩阵详见 docs/core/battle.md §3.3。
 */
class MarchPlan {
  /** @type {object|null} raw 数据完备集；null=尚未选源或读取失败 */
  #data = null;
  /** @type {{excludeMarched:boolean}|null} 校准意图（adjust 设置、build 执行）；null=不校准 */
  #recalc = null;
  /** @type {{allowThor?:boolean}|null} 缺格补兵意图（autoFill 设置、build 执行）；null=不补位 */
  #autoFill = null;
  /** @type {object[]|null} 多队列 raw 完备集；presets 与单队列来源互斥 */
  #many = null;

  /**
   * 覆盖式装载预设队伍为完备集（来源选择，与 minimal 互斥）。
   * @param {number} [index=1] 预设队伍号（1 起，内部减 1）
   * @param {number|boolean} [type] 预设类型：0 战斗（默认）/ 1 采集；传 true 等价采集
   * @returns {MarchPlan} this
   */
  preset(index, type, strategy) {
    var idx = (index == null ? 1 : index | 0) - 1;
    var t = type == null ? PRESET_TYPE.BATTLE : type === true ? PRESET_TYPE.GATHER : type | 0;
    this.#data = loadPreset(idx, t, strategy);
    this.#many = null;
    return this;
  }

  /**
   * 批量装载多个预设槽（秘境三槽）。保留顺序与重复项，不与 presetpool 一样跨行去重。
   * @param {number[]} indexes 预设队伍号数组（1 起；0/非法项由调用方先剔除）
   * @returns {MarchPlan} this
   */
  presets(indexes) {
    this.#many = (Array.isArray(indexes) ? indexes : []).map(function (index) {
      return loadPreset((index | 0) - 1, PRESET_TYPE.BATTLE);
    });
    this.#data = null;
    return this;
  }

  /**
   * 覆盖式装载最简出征为完备集（0 英雄/0 军阵/0 陷阱，最低级可派遣部队 1 个；无可用则派空）
   * @returns {MarchPlan} this
   */
  minimal(strategy) {
    this.#data = loadMinimal(strategy);
    this.#many = null;
    return this;
  }

  /**
   * 记「按可派口径校准」意图：build() 时对完备集整份重算（容量校准恒做，与是否排除在途无关）。
   * 默认排除已外派的部队/英雄/军阵名额（普通派兵）；传 { ignoreMarched: true } 则不排除在途
   * （活动/快照派兵，如卡车掠夺），对应游戏 checkPreMarchExtraList 的 checkMarch=false。
   * 仅对 preset 源有意义（minimal 只发 1 支最低级兵、本就是快速派兵，不查额度也不重算）。
   * @param {object} [opts] { ignoreMarched?:boolean } true=不排除在途（活动派兵）
   * @returns {MarchPlan} this
   */
  adjust(opts) {
    this.#recalc = { excludeMarched: !(opts && opts.ignoreMarched) };
    return this;
  }

  /**
   * 记「缺格补兵」意图（与 adjust 同为意图记录，延迟到 build 执行）：校准后对「预设有兵但整格被剔」
   * 的空缺格，以预设中本队军种（出征英雄军种投票，平票看战力）最高级非机甲兵为上限，从该等级向下找
   * 可派部队补满；该最高级是雷神才允许雷神参与；无英雄按全部预设兵种的最高级为上限。本军种无兵退其它军种。
   * 仅对 preset+adjust 路径有效（补位依赖重算器给的每格容量；无 adjust 时静默无效）。
   * @param {{allowThor?:boolean, minPercent?:number}} [opts] allowThor: true=强制雷神参与 / false=强制排除 /
   *   缺省（或非 boolean）按预设推导；minPercent 未传时只补空缺格，传入时另按满格容量百分比替换未达标普通兵格
   * @returns {MarchPlan} this
   */
  autoFill(opts) {
    var o = {};
    if (opts && typeof opts.allowThor === 'boolean') o.allowThor = opts.allowThor;
    if (opts && opts.minPercent != null) o.minPercent = opts.minPercent;
    this.#autoFill = o;
    return this;
  }

  /**
   * 预设英雄可派状态（同步只读、零发包）：出征前「英雄是否全部归队」闸的唯一口径。
   * 判定 = 预设原始 heroIds 与当前可派名单（getHaveHeroCanMarchList）的差集。
   * **不要**用 build() 后 heroList 的长度比较——那是「可派遣+数量上限」双重截断，
   * 会把上阵名额缩减误报成英雄外出。
   * @returns {{expected:number, ready:number, missing:number[]}|null}
   *   null = 非 preset 源 / 预设没配英雄（不需要闸）/ HeroController 不可用（不误拦）
   */
  heroStatus() {
    var d = this.#data;
    if (!d || d.source !== 'preset') return null;
    var ids = d.heroIds || [];
    if (!ids.length) return null;
    if (!heroCtl()) return null;
    var ready = filterHeroIds(ids);
    var set = new Set(ready);
    var missing = ids.filter(function (id) {
      return !set.has(id);
    });
    return { expected: ids.length, ready: ready.length, missing: missing };
  }

  /**
   * 单点投影：把完备集转成请求 MarchData（5 字段）。未选源/读取失败 → 派空。
   * minimal 与不校准走满编原样；preset+校准走重算，符号不可用时按口径降级（普通=手写过滤，活动=满编）。
   * @returns {object} MarchData；**因重算器不可用而降级**时额外带一个非报文位 `recalcDegraded:true`
   *   （与 `presetHasHeroes` 同列，不进请求；调用方若宁可不发也要能识别。预设本就无兵的派空不贴此标记）
   */
  build() {
    if (this.#many) return emptyMarchData(); // 多队列必须走 buildMany，不能把第一槽当单队列误发
    var d = this.#data;
    if (!d) return emptyMarchData();
    if (d.requireSharkExtra && !this.#recalc) return emptyMarchData();
    if (d.source === 'minimal' || !this.#recalc) return projectRaw(d);
    var excl = this.#recalc.excludeMarched;
    var out = recalcData(d, excl, this.#autoFill);
    if (out) {
      degradeWarned = false; // 重算器已在：解锁下一条降级告警
      // 重算器不校验非法/在途军阵，排除口径下本地兜一层；活动口径不兜（名额由池来源决定）
      if (excl && out.formationV2 && isFormationMarching(out.formationV2)) {
        out.formationV2 = 0; // 军阵在途 → 置 0（活动口径 excl=false 不兜，名额由池来源决定）
      }
      if (
        d.requireSharkExtra &&
        (out.formationV2 !== 1001 || !out.extraArmy.armyId || out.extraArmy.armyNum <= 0)
      )
        return emptyMarchData();
      return out;
    }
    if (d.requireSharkExtra) return emptyMarchData();
    // 有兵却没走成重算器才算真降级；完备集本就空属「无兵可派」，不贴降级标记
    var degraded = !!(d.armyInfo && d.armyInfo.length);
    if (degraded && !battlePreset.ok()) noteDegrade(excl); // 抛错分支已在 ACL 层 warn，此处只补「静默不可用」这一路
    var fb = excl ? filterFallback(d) : projectRaw(d); // 符号不可用降级：普通→手写过滤，活动→满编
    if (degraded) fb.recalcDegraded = true;
    return fb;
  }

  /**
   * 多队列共享资源投影。固定走活动口径 checkMarch=false；重算不可用返回空数组（fail closed），
   * 绝不把三个“各自满编”的独立副本拼成超发请求。未调 presets 或任一预设读取失败同样回空。
   * @returns {object[]} 与输入槽位等长的 MarchData 数组
   */
  buildMany() {
    var list = this.#many;
    if (
      !Array.isArray(list) ||
      !list.length ||
      list.some(function (d) {
        return !d;
      })
    )
      return [];
    var out = recalcManyData(list);
    if (out) {
      degradeWarned = false;
      return out;
    }
    if (!battlePreset.ok()) noteDegrade(false);
    return [];
  }
}

/**
 * 战斗工具入口：new Battle().plan() 开始一份行军计划（用法见 MarchPlan / docs/core/battle.md §4）。
 */
export { heroBranch, queueBranch, presetFillRef, collectFillCandidates };

export class Battle {
  /** 开始一份行军计划 @returns {MarchPlan} */
  plan() {
    return new MarchPlan();
  }
}
