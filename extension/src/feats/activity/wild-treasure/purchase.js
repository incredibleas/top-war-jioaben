import { payloadOf } from '../../../core/net-payload.js';
import { STORAGE_ROOT } from '../../../core/constants.js';

// 锁和记录绑定同一账号，异步请求期间切号也不能把结果写到新账号。
export function purchaseKey(uid) {
  return `${STORAGE_ROOT}.u${uid}.wildTreasure`;
}

// 9849 的 index 按 841 的配置顺序；后两档同价，不允许仅凭价格匹配。
const prices = [10, 1000, 3000, 3000];
const limits = [1, 1, 1, 7];
const gloves = [1, 10, 30, 20];
const offers = prices
  .map((price, i) => `${83100023 + i}|1|${limits[i]}|${price}||search_lottery_001`)
  .join(',');

export function plan(cfg) {
  const { small, medium, large, repeat, reserve } = cfg;
  if (
    ![small, medium, large].every((v) => typeof v === 'boolean') ||
    !Number.isSafeInteger(repeat) ||
    repeat < 0 ||
    repeat > 7 ||
    !Number.isSafeInteger(reserve) ||
    reserve < 0
  )
    return null;
  const targets = [+small, +medium, +large, repeat];
  return {
    targets,
    reserve,
    autoRefill: cfg.autoRefill === true,
    cost: targets.reduce((sum, n, i) => sum + n * prices[i], 0),
  };
}

function progress(a) {
  if (a.type_para3 !== '83100000|1|80' || a.type_para4 !== offers) return null;
  return counts(a.extra?.diamondBuyCountMap);
}

function counts(left) {
  if (
    !left ||
    Object.keys(left).length !== 4 ||
    !limits.every((max, i) => Number.isInteger(left[i]) && left[i] >= 0 && left[i] <= max)
  )
    return null;
  return limits.map((max, i) => max - left[i]);
}

// 只从活动快照和同一期的剩余次数推送更新显示，不把发单前的预期值当成已买。
export function dailyProgress() {
  let snapshot;
  function valid({ uid, day, now }) {
    return snapshot && snapshot.uid === uid && snapshot.day === day && now < snapshot.end;
  }
  return {
    refresh(list, { uid, day, now }) {
      const active = Array.isArray(list) ? list.filter((a) => open(a, now)) : [];
      const a = active[0];
      const bought = active.length === 1 && progress(a);
      snapshot = uid && day && bought ? { uid, day, id: a.id, end: a.endtime, bought } : null;
    },
    push(data, clock) {
      const left = data?.extra?.diamondBuyCountMap;
      if (valid(clock) && data?.aid === snapshot.id && left !== undefined)
        snapshot.bought = counts(left);
    },
    text(cfg, clock) {
      const sum = (values) => values.reduce((total, n) => total + n, 0);
      const target = plan(cfg);
      const actual = valid(clock) && snapshot.bought ? sum(snapshot.bought) : '—';
      return `${actual}/${target ? sum(target.targets) : '—'}`;
    },
  };
}

function open(a, now) {
  return (
    a?.type === 349 &&
    a.showUiType === 'FloorLottery' &&
    a.name === 'activity_name_83100000' &&
    a.onoff === 1 &&
    Number.isSafeInteger(a.id) &&
    a.id > 0 &&
    Number.isSafeInteger(a.begintime) &&
    Number.isSafeInteger(a.endtime) &&
    a.begintime <= now &&
    now < a.endtime
  );
}

// 在账号锁内每轮只发一笔。发前持久化预期进度，防止超时、重载或旧快照导致重发。
export async function purchase(ctx, config, store, key, day, current, now, balance, refill) {
  const saved = await store.getRaw(key);
  if (!current() || saved?.day > day) return '已暂停';
  const state = saved?.day === day ? saved : null;
  if (state?.blocked) return state.blocked;
  const snapshot = await ctx.net.sendGuarded(841, {}, { protocol: 'send' });
  const list = snapshot?.ok && payloadOf(snapshot.data)?.alist;
  if (!Array.isArray(list)) return '活动查询失败';
  const active = list.filter((a) => open(a, now()));
  if (!active.length) return '等待活动开启';
  const a = active[0];
  const bought = progress(a);
  if (active.length !== 1 || !bought || (state && state.id !== a.id))
    return '活动配置异常，暂停购买';
  if (state && bought.some((n, i) => n < state.expected[i])) return '等待服务器确认，暂停补购';
  const index = bought.findIndex((n, i) => n < config.targets[i]);
  if (index < 0) return '今日目标已完成';
  const enough = () => {
    const gold = balance();
    return Number.isSafeInteger(gold) && gold - prices[index] >= config.reserve;
  };
  if (!current()) return '已暂停';
  if (!enough()) {
    if (!config.autoRefill || !Number.isSafeInteger(balance())) return '余额不足或已暂停';
    const valid = () => current() && open(a, now());
    const reason = await refill(prices[index] + config.reserve, valid);
    if (reason) return reason;
    if (!valid() || !enough()) return '补钻后余额或活动状态变化';
    // 补钻期间可能发生手动购买。只允许继续同一期、同一档、同一次购买。
    const fresh = await ctx.net.sendGuarded(841, {}, { protocol: 'send' });
    const rows = fresh?.ok && payloadOf(fresh.data)?.alist;
    const matches = Array.isArray(rows) && rows.filter((row) => open(row, now()));
    const latest = matches?.length === 1 && matches[0].id === a.id && progress(matches[0]);
    if (!valid() || !latest || !latest.every((n, i) => n === bought[i]) || !enough())
      return '补钻后活动或次数变化，等待核对';
  }
  const expected = bought.slice();
  expected[index]++;
  const pending = { day, id: a.id, expected };
  await store.setRaw(key, pending);
  const check = await store.getRaw(key);
  if (
    check?.day !== day ||
    check.id !== a.id ||
    !expected.every((n, i) => check.expected?.[i] === n)
  )
    return '记录写入失败，暂停购买';
  if (!current() || !open(a, now()) || !enough()) {
    await store.setRaw(key, { ...pending, expected: bought });
    return '余额不足或已暂停';
  }
  const ret = await ctx.net.sendGuarded(
    9849,
    { activityId: a.id, index },
    { protocol: 'sendPBV2' },
  );
  if (!ret?.ok) return '购买未确认，等待服务器核对';
  const items = ret.data?.reward?.items;
  if (
    !Array.isArray(items) ||
    items.length !== 1 ||
    items[0]?.itemId !== 83100000 ||
    items[0].itemCount !== gloves[index]
  ) {
    const blocked = '手套奖励异常，今日停购';
    await store.setRaw(key, { ...pending, blocked });
    return blocked;
  }
  return `已购 ${gloves[index]} 个手套（${prices[index]} 钻）`;
}
