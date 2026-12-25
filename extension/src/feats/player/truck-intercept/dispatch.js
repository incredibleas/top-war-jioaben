import { bits, gameData, l10n } from '../../../core/game-api.js';
import { storage } from '../../../core/storage.js';
import { createCycle } from '../../../core/cycle.js';
import { createLog } from '../../../core/log.js';
import { bus, EVT } from '../../../core/bus.js';
import { CMD_REFRESH } from './constants.js';
import { truckCommand } from './api.js';
import { chooseDispatch, dispatchTime } from './dispatch-plan.js';
import { dispatchTruck, truckRound } from './dispatch-troop.js';

const log = createLog('TRUCK-DISPATCH');
const KEY = 'truckIntercept.dispatch';
const TICKET = 63001001;
const SHOP = 68;
const DAY = 86400000;
const now = () => gameData.serverTime() * 1000;
const rules = () => l10n.tableRow('escort_truck_func_type', 1);
const maxDaily = () => Number(rules()?.escort_num_max_daily);
let ctx,
  config = {},
  revision = 0,
  owner,
  used,
  resetAt = 0,
  stats,
  status = '等待同步';
const alive = () => Boolean(config.enabled !== false && config.sendOn && ctx?.alive());

function sync(d) {
  if (d?.funcType !== 1 || !Number.isInteger(d.escortNum) || d.escortNum < 0) return;
  const reset = bits.int64ToNum(d.nextRefreshEscortNumTime);
  if (reset && reset < resetAt) return;
  if (reset && reset !== resetAt) {
    resetAt = reset;
    used = undefined;
  }
  // 同一服务日只增不减，防止旧的 6486/6472 应答盖掉先到的 21551。
  if (used != null && used > d.escortNum) return;
  if (used !== d.escortNum) {
    used = d.escortNum;
    bus.emit(EVT.UI_REFRESH);
  }
}

function report(text, delay = 60000) {
  status = text;
  bus.emit(EVT.UI_REFRESH);
  return delay;
}

// 6471 带本车剩余免费次数，6470 仅有 refreshNum；仅复用同车同刷新轮的回执。
const freeBySlot = new Map();
function rememberFree({ truck, refreshFreeNumLeft }) {
  if (truck?.truckId && Number.isInteger(refreshFreeNumLeft)) {
    freeBySlot.set(truck.truckPos, {
      id: bits.int64Key(truck.truckId),
      round: truck.refreshNum,
      left: refreshFreeNumLeft,
    });
  }
}
function freeLeft(t) {
  const receipt = freeBySlot.get(t.truckPos);
  return receipt &&
    receipt.round === t.refreshNum &&
    t.truckId &&
    receipt.id === bits.int64Key(t.truckId)
    ? receipt.left
    : undefined;
}

function resources() {
  return {
    tickets: gameData.itemAmount(TICKET),
    diamonds: gameData.resourceAmount(10),
    price: Number(l10n.tableRow('SHOP', SHOP)?.price_shop),
  };
}

async function tick() {
  const token = revision;
  const uid = gameData.myUidStr();
  const current = () => token === revision && alive() && gameData.myUidStr() === uid;
  const send = (cmd, body, protocol = 'sendPBV2') => ctx.net.sendGuarded(cmd, body, { protocol });
  const max = maxDaily();
  if (
    !uid ||
    !now() ||
    !Number.isInteger(max) ||
    max <= 0 ||
    gameData.level() < Number(rules().open_level)
  )
    return report('等待解锁或数据同步');
  const slots = Math.min(max, gameData.marchCount().max);
  if (!Number.isInteger(slots) || slots <= 0) return report('等待队列数量同步', 5000);
  if (resetAt <= now()) {
    const r = await send(CMD_REFRESH, { funcType: 1 });
    if (!current()) return 1000;
    if (r.ok) sync(r.data);
    if (resetAt <= now()) return report('等待发车次数同步', 5000);
  }
  const day = resetAt - DAY;
  const valid = () => current() && resetAt === day + DAY && now() >= day && now() < resetAt;
  if (!valid()) return report('等待服务器时间同步');
  const saved = await storage.data.get(KEY);
  if (!valid()) return 1000;
  stats =
    saved?.day === day && saved.uid === uid ? saved : { uid, day, free: 0, ticket: 0, diamond: 0 };
  if (used >= max && !config.claimOn) return report('今日发车已满', resetAt - now() + 1000);
  const time = dispatchTime(config, day);
  if (!config.claimOn && time > now())
    return report('等待 ' + config.sendTime + ' 发车', time - now() + 1000);
  // 每个动作前重新取车位，覆盖手动操作、跨端发车以及上轮请求应答丢失。
  const before = used;
  const list = await send(6470, { funcType: 1 });
  if (!valid() || before !== used) return 1000;
  const data = list.data;
  if (
    !list.ok ||
    data?.funcType !== 1 ||
    !Array.isArray(data.truckList) ||
    !Number.isInteger(data.escortNum) ||
    data.escortNum < 0
  )
    return report('车位同步失败');
  sync(data);
  if (!valid() || used !== data.escortNum) return report('等待车位与发车次数同步');
  const trucks = data.truckList.map((t) => ({
    ...t,
    freeLeft: freeLeft(t),
    end: t.escortTimeEnd == null ? NaN : bits.int64ToNum(t.escortTimeEnd),
    grade: Number(l10n.tableRow('escort_truck', t.truckSpecId)?.grade),
  }));
  if (
    trucks.some(
      (t) =>
        !Number.isSafeInteger(t.end) ||
        t.end < 0 ||
        !Number.isInteger(t.truckPos) ||
        t.truckPos < 1,
    )
  )
    return report('车位数据不完整');
  const state = {
    trucks,
    slots,
    stats,
    remaining: max - used,
    now: now(),
    start: day,
    ...resources(),
  };
  const { action, pos, text } = chooseDispatch(config, state);
  const held = stats.sending && trucks.find((t) => !t.end && truckRound(t) === stats.sending);
  if (held && action !== 'claim')
    return report(held.truckPos + ' 号车发车未确认，已暂停，请手动核对');
  if (action === 'wait') {
    const active = trucks.filter((t) => t.end > state.now);
    let wake = Math.min(resetAt, ...active.map((t) => t.end));
    // 每日额度与并发车位独立。只有全部有效车位在途，才跳过常规复查。
    const full =
      new Set(active.filter((t) => t.truckPos <= slots).map((t) => t.truckPos)).size === slots;
    if (full || used >= max)
      return report(full ? '车位已满，等待到站' : text, Math.max(1000, wake - now() + 1000));
    if (time > now() && used < max) wake = Math.min(wake, time);
    const interval = used >= max || time > now() ? 600000 : 60000;
    return report(text, Math.max(1000, Math.min(interval, wake - now() + 1000)));
  }
  const body = { funcType: 1, truckPos: pos };
  if (action === 'claim' || action === 'buy') {
    const request = truckCommand(action);
    if (!request)
      return report(action === 'claim' ? '未找到领取协议，请手动领取' : '未找到购券协议，暂停购买');
    if (action === 'claim') {
      const r = await send(request.cmd, body, request.protocol);
      return r.ok ? report('已领取 ' + pos + ' 号车奖励', 1500) : report('领取失败，请核对车况');
    }
    return consume(request.cmd, { shopId: SHOP, amount: 1 }, request.protocol);
  }
  if (action === 'send') {
    const sending = truckRound(trucks.find((t) => t.truckPos === pos));
    if (!sending) return report('等待车号同步');
    // 原生 startFight 不返回 6472 业务回执。先落盘，重进也须由 6470 证明车况已变才继续。
    const prior = stats;
    await storage.data.set(KEY, { ...prior, sending });
    const ready = () => valid() && used === data.escortNum && used < max;
    if (!ready() || !dispatchTruck(data, pos, ready)) {
      if (gameData.myUidStr() === uid) await storage.data.set(KEY, prior);
      return report('等待原生卡车编队就绪');
    }
    return report('等待确认 ' + pos + ' 号车发车结果', 1500);
  }
  if (action === 'init') {
    const r = await send(6471, { ...body, init: 1 });
    if (!r.ok || r.data?.truck?.truckPos !== pos) return report('初始化未确认');
    rememberFree(r.data);
    return report('已初始化 ' + pos + ' 号车', 1200);
  }
  return consume(6471, { ...body, init: 0 });

  async function consume(cmd, payload, protocol) {
    // 写前占位。超时、进程中断或库存未同步时，不在下一轮盲目重买、重刷。
    const prior = stats;
    stats = { ...prior, pending: action };
    await storage.data.set(KEY, stats);
    const fresh = resources();
    if (
      !valid() ||
      used !== data.escortNum ||
      fresh.tickets !== state.tickets ||
      (action === 'buy' && (fresh.price !== state.price || fresh.diamonds !== state.diamonds))
    ) {
      if (gameData.myUidStr() === uid) await storage.data.set(KEY, prior);
      return 1500;
    }
    const r = await send(cmd, payload, protocol);
    if (gameData.myUidStr() !== uid) return 1000;
    const old = trucks.find((t) => t.truckPos === pos);
    const confirmed =
      action === 'buy'
        ? gameData.itemAmount(TICKET) === state.tickets + 1 &&
          gameData.resourceAmount(10) === state.diamonds - state.price
        : r.data?.truck?.truckPos === pos &&
          r.data.truck.refreshNum === old.refreshNum + 1 &&
          gameData.itemAmount(TICKET) === state.tickets - (action === 'free' ? 0 : 1);
    if (!r.ok || !confirmed) return report('刷新或购买未确认，今日暂停消费');
    if (action !== 'buy') rememberFree(r.data);
    const next = { ...prior };
    if (action === 'buy') {
      next.diamond += state.price;
      next.bought = true;
    } else if (action === 'paid') next.bought = false;
    else next[action]++;
    await storage.data.set(KEY, next);
    stats = next;
    return report(action === 'buy' ? '已购入一张刷新券' : '已刷新 ' + pos + ' 号车', 1500);
  }
}

const cycle = createCycle({
  log,
  alive,
  fallback: 60000,
  async run() {
    const delay = await tick();
    return cycle.pending ? 1000 : delay;
  },
});

export const dispatch = {
  sync,
  onPush(data) {
    const previous = used;
    const reset = resetAt;
    sync(data);
    // 21551 也是拦截次数推送，只有护送次数或服务日变化才打断休眠。
    if (alive() && (used !== previous || resetAt !== reset)) cycle.kick();
  },
  run(context) {
    ctx = context;
    if (owner !== gameData.myUidStr()) {
      owner = gameData.myUidStr();
      used = undefined;
      resetAt = 0;
    }
    revision++;
    if (alive()) cycle.kick();
  },
  configure(c) {
    config = c;
    revision++;
    if (alive()) cycle.kick();
  },
  countText: () =>
    '已发车 ' + (used != null && resetAt > now() ? used : '—') + '/' + (maxDaily() || '—'),
  statusText: () => (!config.sendOn ? '未启用' : !alive() ? '已暂停' : status),
  statsText: () =>
    stats && stats.day + DAY > now() && stats.uid === gameData.myUidStr()
      ? `免费 ${stats.free} 次 · 券 ${stats.ticket} 张 · 钻石 ${stats.diamond}`
      : '—',
};
