import { STORAGE_ROOT } from './constants.js';
import { payloadOf } from './net-payload.js';

export function refillKey(uid) {
  return `${STORAGE_ROOT}.u${uid}.diamondRefill`;
}

// 每种道具只从上一轮的组合转移。达到缺口就停止扩展，超额相同时比较件数、请求数。
export function refillPlan(items, gap) {
  if (!Number.isSafeInteger(gap) || gap <= 0 || !items?.length) return null;
  if (items.reduce((n, i) => n + i.face * i.count, 0) < gap) return null;
  const states = new Map([[0, { pieces: 0, batches: [] }]]);
  let best = Infinity;
  let work = 0;
  for (const { id, face, count } of [...items].sort((a, b) => b.face - a.face)) {
    for (const [sum, prev] of [...states]) {
      const limit = Math.min(count, Math.ceil((gap - sum) / face));
      for (let amount = 1; amount <= limit; amount++) {
        const value = sum + amount * face;
        if (value > best) break;
        // 保留量可手填，极端输入拒绝执行，不让规划阻塞游戏主线程。
        if (++work > 1000000 || states.size > 50000) return null;
        const old = states.get(value);
        const pieces = prev.pieces + amount;
        if (
          old &&
          (old.pieces < pieces ||
            (old.pieces === pieces && old.batches.length <= prev.batches.length + 1))
        )
          continue;
        states.set(value, { pieces, batches: [...prev.batches, { id, face, amount }] });
        if (value >= gap) best = value;
      }
    }
  }
  return states.get(best)?.batches ?? null;
}

// 核对只记录 ID 与单件面额，不把当前库存当成下次可用量。
export async function reviewDiamonds(uid, items, store, confirm, log) {
  if (!uid || !items) return '背包数据未就绪';
  const key = refillKey(uid);
  const pending = await store.getRaw(key);
  const detail = items.map((i) => `${i.id}：${i.face} 钻 × ${i.count}`).join('\n');
  log.info('背包钻石明细：%s', detail);
  const warning = pending
    ? `上次补钻未确认（${pending.id} × ${pending.amount}），请先核实到账和库存。确认后解除暂停。\n`
    : '';
  if (
    !confirm(
      `${warning}请对照背包核对以下面额和数量：\n${detail}\n确认记录这些面额？本操作不使用道具。`,
    )
  )
    return '已取消核对';
  await store.setRaw(key + '.faces', Object.fromEntries(items.map((i) => [i.id, i.face])));
  if (pending) await store.removeRaw(key);
  return `已核对 ${items.length} 种钻石道具`;
}

// 调用方持有 refillKey(uid) 的账号锁。发送前留痕，未知结果只允许人工核对后恢复。
export async function refillDiamonds({ uid, store, net, inventory, balance, current, target }) {
  const key = refillKey(uid);
  const uncertain = '补钻未确认，请核对背包钻石明细';
  if (await store.getRaw(key)) return uncertain;
  const faces = await store.getRaw(key + '.faces');
  if (!current()) return '已暂停';
  let gold = balance();
  if (!Number.isSafeInteger(gold) || gold < 0 || !Number.isSafeInteger(target))
    return '余额或目标异常';
  if (gold >= target) return null;
  const items = inventory();
  if (!items) return '背包数据未就绪';
  const eligible = items.filter((i) => faces?.[i.id] === i.face);
  const batches = refillPlan(eligible, target - gold);
  if (!batches) return '已核对库存不足或无法规划，请核对背包钻石明细';
  for (const { id, face, amount } of batches) {
    const before = eligible.find((i) => i.id === id).count;
    const readCount = () => {
      const live = inventory();
      if (!live) return null;
      const row = live.find((i) => i.id === id);
      return !row ? 0 : row.face === face ? row.count : null;
    };
    if (!current() || balance() !== gold || readCount() !== before) return '补钻条件变化，已暂停';
    const pending = { id, amount, gold, before, face };
    await store.setRaw(key, pending);
    const saved = await store.getRaw(key);
    if (!Object.keys(pending).every((k) => saved?.[k] === pending[k])) return '补钻记录写入失败';
    if (!current() || balance() !== gold || readCount() !== before) {
      await store.removeRaw(key);
      return '补钻条件变化，已暂停';
    }
    const ret = await net.sendGuarded(815, { itemid: id, amount }, { protocol: 'send' });
    const data = ret?.ok && payloadOf(ret.data);
    gold += face * amount;
    if (
      !current() ||
      data?.itemId !== id ||
      data.amount !== before - amount ||
      data.resource?.gold !== face * amount ||
      balance() !== gold ||
      readCount() !== before - amount
    )
      return uncertain;
    await store.removeRaw(key);
  }
  return null;
}
