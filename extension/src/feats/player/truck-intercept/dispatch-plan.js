// 单次只选择一个动作；每次应答后按新车况重新决策，不预排后续消费。
export function rewardScore(items, cfg) {
  if (cfg.anyReward) return { rank: 0, amount: 0 };
  const wanted = cfg.sendOrder.filter((id) => !cfg.sendOff.includes(id));
  const totals = wanted.map(() => 0);
  for (const item of items || []) {
    const id = Number(item.itemId);
    let rank = wanted.indexOf(id);
    // 精确命中优先；高阶催化剂最多归入一个已选档。
    if (rank < 0 && (id === 820016 || id === 820017)) {
      rank = wanted.findIndex((v) => v === 820015 || v === 820016);
    }
    if (rank >= 0) totals[rank] += Number(item.itemCount) || 0;
  }
  const rank = totals.findIndex((n) => n > 0);
  return rank < 0 ? { rank: Infinity, amount: 0 } : { rank, amount: totals[rank] };
}

export function dispatchTime(c, start) {
  if (!c.timed) return start;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(c.sendTime)) return NaN;
  const [h, m] = c.sendTime.split(':').map(Number);
  return start + (h * 60 + m) * 60000;
}

export function chooseDispatch(c, state) {
  const { trucks, now, start, slots, remaining, stats, tickets, diamonds, price } = state;
  const stop = (text) => ({ action: 'wait', text });
  const due = trucks.find((t) => t.end > 0 && t.end <= now);
  if (due && c.claimOn) return { action: 'claim', pos: due.truckPos };
  if (remaining <= 0) return stop('今日发车已满');
  const time = dispatchTime(c, start);
  if (!Number.isFinite(time)) return stop('请设置发车时间');
  if (now < time) return stop('等待 ' + c.sendTime + ' 发车');
  if (!c.anyReward && !c.sendOrder.some((id) => !c.sendOff.includes(id))) return stop('请勾选奖励');
  if (!(c.minGrade >= 1 && c.minGrade <= 5)) return stop('请设置最低品质');
  const waiting = trucks.filter((t) => t.end === 0 && t.truckPos <= slots);
  if (waiting.length < remaining) {
    for (let pos = 1; pos <= slots; pos++) {
      if (!trucks.some((t) => t.truckPos === pos)) return { action: 'init', pos };
    }
  }
  if (!waiting.length) return stop(due ? '等待手动领取' : '等待空车位');
  if (
    waiting.some(
      (t) =>
        !(t.grade >= 1 && t.grade <= 5) ||
        !Number.isInteger(t.refreshNum) ||
        t.refreshNum < 0 ||
        !Array.isArray(t.lootRewardResult),
    )
  )
    return stop('等待车况同步');
  const ranked = waiting
    .map((t) => ({ ...t, ...rewardScore(t.lootRewardResult, c) }))
    .sort(
      (a, b) =>
        a.rank - b.rank || b.grade - a.grade || b.amount - a.amount || a.truckPos - b.truckPos,
    );
  const send = (t) => ({ action: 'send', pos: t.truckPos });
  const hit = ranked.find((t) => t.grade >= c.minGrade && Number.isFinite(t.rank));
  if (hit) return send(hit);
  if (stats.pending) return stop('刷新或购买结果未确认，暂停消费');
  const byGrade = waiting.sort((a, b) => a.grade - b.grade || a.truckPos - b.truckPos);
  const free = byGrade.find((t) => (t.freeLeft == null ? t.refreshNum === 0 : t.freeLeft > 0));
  if (free) return { action: 'free', pos: free.truckPos };
  const pos = byGrade[0].truckPos;
  if (stats.bought) return tickets > 0 ? { action: 'paid', pos } : stop('等待购券到账');
  if (c.ticketOn && tickets > 0 && (Number(c.ticketLimit) === 0 || stats.ticket < c.ticketLimit))
    return { action: 'ticket', pos };
  if (c.diamondOn && c.diamondLimit > stats.diamond) {
    if (!Number.isSafeInteger(price) || price <= 0) return stop('无法确认购券价格');
    if (
      stats.diamond + price <= c.diamondLimit &&
      c.diamondReserve >= 0 &&
      diamonds - price >= c.diamondReserve
    )
      return { action: 'buy', pos };
  }
  const fallback =
    c.fallback === 'best'
      ? ranked[0]
      : c.fallback === 'grade' && ranked.find((t) => t.grade >= c.minGrade);
  return fallback ? send(fallback) : stop('未达标，刷新额度或资源不足');
}
