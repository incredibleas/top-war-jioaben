/**
 * 联盟集结 · 服务器 1026 GET_JION_ALL_RCTIME 每日次数映射与合并（纯函数，便于离线测试）。
 *
 * 口径（实证 + 参考插件同源）：
 *   - 战锤 44：rallyNum = 今日总加入次数；rallyRewardNum 仅统计有奖励次数（封顶 50），不用来判总上限。
 *   - 难民营 12：num = 今日总加入次数；rewardNum 为有奖励次数（封顶 10）。
 *   - 惧星 9100：thorRallyNum = 今日总加入次数；thorRallyRewardNum 为有奖励次数（封顶 10）。
 *   - 砰砰 6（pointType 14）：1026 未返回总量字段，只有 aprilBossRewardNum（参考插件按该值 <50 判满；
 *     本 feat 用它对账 砰砰 的已加入次数）。
 * 缺字段/非法值一律跳过，不把未知当 0；合并只升不降，保留本地乐观计数，避免服务端响应滞后时放宽上限。
 */

/** @type {Object<string,string>} 面板目标 key → 1026 应答字段 */
export const SERVER_COUNT_FIELDS = {
  warHammer: 'rallyNum',
  refugeeCamp: 'num',
  fearStar: 'thorRallyNum',
  pengPeng: 'aprilBossRewardNum',
};

export const REWARD_FIELDS = {
  warHammer: 'rallyRewardNum',
  refugeeCamp: 'rewardNum',
  fearStar: 'thorRallyRewardNum',
};
export const REWARD_CAPS = { warHammer: 50, refugeeCamp: 10, fearStar: 10 };

export function limitReached(day, key, limit, sending = 0) {
  if (!(limit > 0)) return false;
  if (limit <= REWARD_CAPS[key]) {
    const pending = Object.values(day.pending).filter((entry) => entry.key === key).length;
    return day.rewards[key] == null || day.rewards[key] + pending + sending >= limit;
  }
  return (day.counts[key] || 0) + sending >= limit;
}

// 856/10019 参团行军去程 itemId 常为 0，必须按外层 teamId 关联。
export function finishedTeams(pending, marches, now) {
  if (!marches) return [];
  const active = new Set(marches.filter((m) => m.isOccupying).map((m) => String(m.raw.teamId)));
  return Object.entries(pending).filter(([id, entry]) => now - entry.at >= 5000 && !active.has(id));
}

export function todayText(day, key) {
  const joined = day.counts[key] || 0;
  return REWARD_CAPS[key] ? `${day.rewards[key] ?? '-'}/${joined}` : String(joined);
}

/**
 * 是否为可用的非负安全整数次数。
 * @param {*} v 原始字段值
 * @returns {boolean}
 */
function validCount(v) {
  return (
    typeof v === 'number' &&
    Number.isFinite(v) &&
    v >= 0 &&
    v <= Number.MAX_SAFE_INTEGER &&
    Math.floor(v) === v
  );
}

/**
 * 解析 1026 应答为 {目标key: 今日总加入次数}；只保留映射表内的字段，非法/缺失忽略。
 * @param {*} data parseData 后的 1026 应答
 * @returns {Object<string,number>|null} null=应答不可解析
 */
export function parseServerCounts(data, fields = SERVER_COUNT_FIELDS) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  var out = {};
  Object.keys(fields).forEach(function (key) {
    var v = data[fields[key]];
    if (validCount(v)) out[key] = v;
  });
  return out;
}

/**
 * 把服务器计数并入本地当日计数：同一目标取 Math.max，保证服务端/本地都见过的次数不会被降回去。
 * @param {Object<string,number>} local 本地当日 counts（会被原地更新）
 * @param {Object<string,number>} server parseServerCounts 的结果
 * @returns {boolean} 是否有计数发生变化
 */
export function mergeServerCounts(local, server) {
  if (!local || typeof local !== 'object' || !server || typeof server !== 'object') return false;
  var changed = false;
  Object.keys(server).forEach(function (key) {
    var v = server[key];
    if (!validCount(v)) return;
    if ((Number(local[key]) | 0) < v) {
      local[key] = v;
      changed = true;
    }
  });
  return changed;
}
