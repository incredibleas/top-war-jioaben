/**
 * 空投补给 · 活动结束领奖与兑换商城的纯策略层（无游戏/浏览器依赖，便于单测）
 *
 * 协议实证（20261217 记录）：
 *   - 841/10904 ActivityAirDrop(id=58)：
 *       delete_activity_item='4400019'（空投币）；tableInfo='convert'；
 *       atarget[] 行 id=101~111，num=当日已兑换次数、state=0 可兑、rewardXml 给奖励道具。
 *   - 领奖：1172 Receive_Alliance_Chat_Reward {id:0} → items 4400019×2000（用户确认即空投奖励）。
 *   - 兑换：860 GET_CONVERT_REWARD {aid,tid,convertNum} → resp {num,aid,tid,reward}；
 *       CONVERT 表按行 id 读 times（每日上限）/needItem（消耗串），与惊喜折扣商城同源。
 */

export const AIRDROP_UI_TYPE = 'ActivityAirDrop';
export const AIRDROP_CURRENCY_ITEM = 4400019;

/** @type {number} 服务器日跨度（毫秒） */
const DAY_MS = 86400000;

/** @type {number[]} 商城 11 行默认兑换优先级（按服务器 atarget 展示顺序；可持续拖拽调整） */
export const AIRDROP_EXCHANGE_IDS = [101, 102, 103, 111, 104, 105, 106, 107, 108, 109, 110];

/** @type {Object<number,{index:number,item:number,num:number,rewardId:string}>} 行 id → 静态奖励元数据（面板展示用） */
export const AIRDROP_EXCHANGE_META = {
  101: { index: 1, item: 2100005, num: 1, rewardId: '9002313' },
  102: { index: 2, item: 2300003, num: 1, rewardId: '9002301' },
  103: { index: 3, item: 2300003, num: 1, rewardId: '9002301' },
  111: { index: 4, item: 1600029, num: 1, rewardId: '913520' },
  104: { index: 5, item: 2100002, num: 1, rewardId: '9002302' },
  105: { index: 6, item: 2300002, num: 1, rewardId: '9002303' },
  106: { index: 7, item: 2400005, num: 1, rewardId: '9002304' },
  107: { index: 8, item: 2400004, num: 2, rewardId: '9002305' },
  108: { index: 9, item: 2100001, num: 1, rewardId: '9002306' },
  109: { index: 10, item: 3300001, num: 10, rewardId: '9002307' },
  110: { index: 11, item: 1800001, num: 1, rewardId: '9002308' },
};

/**
 * sortlist → 生效有序行 id：按拖拽序剔除未勾选、非法、重复项（保留优先级序）。
 * @param {*} order 面板 cfg 的 order 数组
 * @param {*} off 未勾选数组
 * @returns {number[]}
 */
export function activeExchangeOrder(order, off) {
  var offSet = new Set((Array.isArray(off) ? off : []).map(String));
  var arr = Array.isArray(order) ? order : [];
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    var n = Number(arr[i]);
    if (!(n > 0) || offSet.has(String(n)) || out.indexOf(n) >= 0) continue;
    out.push(n);
  }
  return out;
}

/**
 * 把 841/10904 的 ActivityAirDrop 活动对象归一成领奖/兑换所需快照。
 * @param {object|null} act 活动对象
 * @returns {{aid:number,currency:number,start:number,end:number,rows:Array<object>}|null}
 */
export function parseAirdropActivity(act) {
  if (!act || typeof act !== 'object' || act.showUiType !== AIRDROP_UI_TYPE) return null;
  var aid = Number(act.id) || 0;
  if (!(aid > 0)) return null;
  var rows = [];
  var rawRows = Array.isArray(act.atarget) ? act.atarget : [];
  for (var i = 0; i < rawRows.length; i++) {
    var r = rawRows[i];
    if (!r || !(Number(r.id) > 0)) continue;
    var xml = r.rewardXml && typeof r.rewardXml === 'object' ? r.rewardXml : {};
    rows.push({
      tid: Number(r.id),
      index: Number(r.index) || i + 1,
      num: Math.max(0, Number(r.num) || 0),
      state: r.state === 0 || r.state === '0' ? 0 : Number(r.state) || -1,
      rewardItem: Number(xml.item) || 0,
      rewardNum: Math.max(1, Number(xml.num) || 1),
    });
  }
  return {
    aid: aid,
    currency: Number(act.delete_activity_item) || AIRDROP_CURRENCY_ITEM,
    start: Number(act.begintime) || 0,
    end: Number(act.endtime) || 0,
    rows: rows,
  };
}

/**
 * 拆分配置表「道具|数量」串（needItem 可为逗号分隔多组）。
 * @param {*} needItem CONVERT.needItem
 * @returns {Array<{id:string,count:number}>}
 */
export function parseNeedList(needItem) {
  var out = [];
  var segs = String(needItem == null ? '' : needItem).split(',');
  for (var i = 0; i < segs.length; i++) {
    var parts = segs[i].split('|');
    if (parts.length < 2) continue;
    var id = Number(parts[0]);
    var count = Number(parts[1]);
    if (!(id > 0) || !(count > 0)) continue;
    out.push({ id: String(id), count: count });
  }
  return out;
}

/**
 * 只取今天或昨天的真实空投窗口，同日优先本次观测。先选最新窗口再校验，避免未结束时回退领奖。
 * 商城有效期仅用于校验，不能据此推断空投窗口。
 * @param {object} o 输入
 * @param {number} o.now 当前服务器秒
 * @param {number} o.today 当前服务器日界毫秒键（serverDayStartMs）
 * @param {number} [o.obsDay] 本次运行观察到的窗口归属日（毫秒日键）
 * @param {number} [o.obsEnd] 本次运行观察到的窗口结束秒
 * @param {number} [o.stateDay] 持久态中最近窗口归属日（毫秒日键）
 * @param {number} [o.stateEnd] 持久态中最近窗口结束秒
 * @param {number} [o.actStart] ActivityAirDrop.begintime（秒）
 * @param {number} [o.actEnd] ActivityAirDrop.endtime（秒）
 * @returns {{day:number,end:number,source:string}|null} 目标窗口；null=暂无已结束可处理窗口
 */
export function resolveRewardWindow(o) {
  o = o || {};
  var now = Number(o.now) || 0;
  var today = Number(o.today) || 0;
  if (!(now > 0) || !(today > 0)) return null;
  var actStart = Number(o.actStart);
  var actEnd = Number(o.actEnd);
  if (!(actStart > 0 && now < actEnd)) return null;

  function realWindow(day) {
    if (Number(o.obsDay) === day && Number(o.obsEnd) > 0) {
      return { day: day, end: Number(o.obsEnd), source: 'observed' };
    }
    if (Number(o.stateDay) === day && Number(o.stateEnd) > 0) {
      return { day: day, end: Number(o.stateEnd), source: 'state' };
    }
    return null;
  }

  var target = realWindow(today) || realWindow(today - DAY_MS);
  return target && actStart <= target.end && target.end <= now ? target : null;
}

/**
 * 按背包余额算最多可兑换次数（多组消耗取最小）。
 * @param {Array<{id:string,count:number}>} needList 消耗清单
 * @param {Object<string,number>} amountsById 道具 id → 余额
 * @returns {number}
 */
export function maxAffordable(needList, amountsById) {
  if (!needList || !needList.length) return 0;
  var min = Infinity;
  for (var i = 0; i < needList.length; i++) {
    var n = needList[i];
    var amt = Number(amountsById && amountsById[n.id]) || 0;
    var times = Math.floor(amt / (n.count > 0 ? n.count : 1));
    if (times < min) min = times;
  }
  return min === Infinity ? 0 : Math.max(0, min);
}

/**
 * 计算某行本次可兑换计划。
 * @param {object|null} row 活动 atarget 行
 * @param {object|null} cfgRow CONVERT 表行（times/needItem）
 * @param {Object<string,number>} amountsById 消耗道具余额
 * @param {number} [localNum] 本端已累计兑换数（补齐快照推送延迟）
 * @returns {{tid:number,limit:number,exchanged:number,remaining:number,affordable:number,num:number,needList:Array<object>}|null}
 */
export function exchangeStep(row, cfgRow, amountsById, localNum) {
  if (!row || Number(row.state) !== 0) return null;
  if (!cfgRow) return null;
  // parseAirdropActivity 归一后的行为 tid；兼容原始 atarget 行（id）便于单测直接传原始行
  var tid = Number(row.tid != null ? row.tid : row.id);
  var limit = Number(cfgRow.times) || 0;
  if (!(tid > 0) || !(limit > 0)) return null;
  var exchanged = Math.max(Math.max(0, Number(row.num) || 0), Math.max(0, Number(localNum) || 0));
  var remaining = Math.max(0, limit - exchanged);
  if (remaining <= 0) return null;
  var needList = parseNeedList(cfgRow.needItem);
  if (!needList.some((need) => need.id === String(AIRDROP_CURRENCY_ITEM))) return null;
  var affordable = maxAffordable(needList, amountsById);
  return {
    tid: tid,
    limit: limit,
    exchanged: exchanged,
    remaining: remaining,
    affordable: affordable,
    num: Math.min(remaining, affordable),
    needList: needList,
  };
}
