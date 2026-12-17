/**
 * 自动下田：6 级遗迹田政策纯函数（无网络/浏览器依赖，供 priority / lvl6-scanner / index 与单测共用）。
 *
 * 2026-12-17 用户定稿口径：
 * - 只有石油(1)/粮食(5)有 6 级遗迹田；金矿(7)/雷神(16) 保留面板勾选权，但永远不产生 6 级候选。
 * - 6 级田永远优先于任何非 6 级田；6 级田内部 油 > 粮，同族按距本城最近（再到期早/坐标序兜底）。
 * - 正在采 6 级田时，仅当「剩余采集时间 < 阈值（默认 12h，面板可配置）」且存在可用新 6 级田才撤换；>=阈值或未知保留旧田。
 * - 正在采任意非 6 级田（机械/普通，任何家族）时，只要出现可用 6 级田即可触发撤回。
 * - 多支等田队伍按预设号升序分配，每队只从自己可选、未被前面队伍占用的 6 级田里取最近。
 */

/** @type {number[]} 有 6 级遗迹田的家族（油 > 粮）：金矿/雷神没有 6 级田 */
export const RELIC_FAMILIES = [1, 5];
/** @type {number} 旧 6 级田允许换新田的默认剩余采集时间阈值（秒）：严格小于本值才换，默认 12h（面板可自定义） */
export const RELIC_SWAP_REMAIN_SEC = 12 * 3600;
/** @type {number} 遗迹刷新/待扫图期间暂停非 6 级新派兵的最长时长（毫秒）：超时恢复，防扫图异常卡死空转 */
export const RELIC_SCAN_HOLD_MAX_MS = 60 * 1000;

/**
 * 家族入参归一为去重数字数组（保持输入顺序）。
 * @param {number|number[]|null|undefined} families 单值或数组
 * @returns {number[]}
 */
export function normalizeFamilies(families) {
  var src = Array.isArray(families) ? families : families == null ? [] : [families];
  var out = [];
  for (var i = 0; i < src.length; i++) {
    var f = src[i] | 0;
    if (f && out.indexOf(f) < 0) out.push(f);
  }
  return out;
}

/**
 * 该家族是否有 6 级遗迹田（仅油/粮）。
 * @param {number} family 面板家族编码
 * @returns {boolean}
 */
export function isRelicFamily(family) {
  var f = family | 0;
  return f === 1 || f === 5;
}

/**
 * 本行勾选家族里是否含油/粮（决定遗迹选项是否真的有用；含金/雷神的行仍有其他种类可下）。
 * @param {number|number[]} families 家族编码或数组
 * @returns {boolean}
 */
export function hasRelicFamily(families) {
  var arr = normalizeFamilies(families);
  for (var i = 0; i < arr.length; i++) if (isRelicFamily(arr[i])) return true;
  return false;
}

/**
 * 6 级遗迹田可选家族排序：固定 油(1) 在 粮(5) 前，并去掉金矿/雷神。
 * @param {number|number[]} families 行勾选家族
 * @returns {number[]} 有序家族列表（仅含勾选中的 1/5）
 */
export function sortRelicFamilies(families) {
  var arr = normalizeFamilies(families);
  var out = [];
  for (var i = 0; i < RELIC_FAMILIES.length; i++) {
    if (arr.indexOf(RELIC_FAMILIES[i]) >= 0) out.push(RELIC_FAMILIES[i]);
  }
  return out;
}

/**
 * 规则行下标按预设号升序排（预设号相同按原行序），用于多队 6 级田分配与换田的固定顺序。
 * @param {Array<{preset?:number}>} rules 规则行
 * @returns {number[]} 行下标有序数组
 */
export function orderRowsByPreset(rules) {
  var list = Array.isArray(rules) ? rules : [];
  var idxs = [];
  for (var i = 0; i < list.length; i++) idxs.push(i);
  idxs.sort(function (a, b) {
    var pa = (list[a] && list[a].preset) | 0;
    var pb = (list[b] && list[b].preset) | 0;
    return pa - pb || a - b;
  });
  return idxs;
}

/** @type {number} core/march State.GATHERING：只有该状态下 returnStartTime 才是「采集结束」时刻 */
const GATHER_STATE = 5;

/**
 * 计算当前采集行军剩余采集时间（秒）。
 * 2026-12-17 新报文（10019 USER_MARCH_INFO 刚开采 + 856）实证：
 *   - state=5 采集态：returnStartTime = ceil(gatherStartTime + last_storage / gatherspeed)
 *     （如 gatherStartTime=1797501012、last_storage=6300000、gatherspeed=68.6925 → returnStartTime=1797592726）；
 *   - state=3 返程 / state=4 到家：returnStartTime 是「开始返程」时刻而非采集结束，不能拿来算采集剩余；
 *   - 因此只对采集态（state=5，或旧数据/单测未带 state）消费 returnStartTime；
 *     缺失时回退 `gatherStartTime + gatherCap / gatherSpeed`（与游戏一致向上取整），都缺回 null（不猜）。
 * @param {object|null} march fetchMyFarmMarches() 条目或 core/march 归一化 March
 * @param {number} serverTime 服务器 epoch 秒
 * @returns {number|null} 剩余秒数（>=0）；非采集态或无法确定回 null
 */
export function remainingGatherSec(march, serverTime) {
  if (!march) return null;
  var srv = Number(serverTime) || 0;
  if (!(srv > 0)) return null;
  // 带了 state 且不是采集态：returnStartTime/gather 字段的时间语义已变，不返回伪剩余时间
  if (march.state != null && march.state !== '' && (march.state | 0) !== GATHER_STATE) return null;
  var end = Number(march.returnStartTime) || 0;
  if (end > 0) return Math.max(0, end - srv);
  var gst = Number(march.gatherStartTime) || 0;
  var spd = Number(march.gatherSpeed) || 0;
  var cap = Number(march.gatherCap) || 0;
  if (gst > 0 && spd > 0 && cap > 0) return Math.max(0, Math.ceil(gst + cap / spd - srv));
  return null;
}

/**
 * 当前田是否允许因出现 6 级遗迹田而撤换：
 * 非 6 级田（机械/普通，任意家族）恒允许；6 级田仅在剩余采集时间明确且小于阈值时允许。
 * 阈值由面板自定义（秒），缺省/非法回退默认 12h；面板勾选关闭时调用方直接跳过换田，不调用本函数。
 * @param {string} curKind 当前田种类（priority.KIND）
 * @param {number|null} remainSec 当前剩余采集时间（秒，null=未知）
 * @param {number} [thresholdSec] 自定义剩余阈值（秒），缺省 12h
 * @returns {boolean}
 */
export function shouldSwapForRelic(curKind, remainSec, thresholdSec) {
  if (curKind !== 'relic') return true;
  if (remainSec == null || !isFinite(remainSec)) return false;
  var th =
    thresholdSec == null || !isFinite(Number(thresholdSec))
      ? RELIC_SWAP_REMAIN_SEC
      : Number(thresholdSec);
  return remainSec < th;
}

/**
 * 6 级田候选比较：油(1) > 粮(5)；同族距离近优先；同距离到期早优先；再按坐标稳定排序。
 * @param {{family:number,x:number,y:number,dist:number,expireTime?:number}} a
 * @param {{family:number,x:number,y:number,dist:number,expireTime?:number}} b
 * @returns {number}
 */
export function compareRelicCandidates(a, b) {
  var ra = a && a.family === 1 ? 0 : a && a.family === 5 ? 1 : 9;
  var rb = b && b.family === 1 ? 0 : b && b.family === 5 ? 1 : 9;
  if (ra !== rb) return ra - rb;
  var da = Number(a && a.dist) || 0;
  var db = Number(b && b.dist) || 0;
  if (da !== db) return da - db;
  var ea = Number(a && a.expireTime) || 0;
  var eb = Number(b && b.expireTime) || 0;
  if (ea !== eb) return ea - eb;
  var ax = (a && a.x) | 0;
  var bx = (b && b.x) | 0;
  if (ax !== bx) return ax - bx;
  return ((a && a.y) | 0) - ((b && b.y) | 0);
}
