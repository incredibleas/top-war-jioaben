import { reactor } from '../../../core/reactor.js';
import { game } from '../../../core/game.js';
import { gameData } from '../../../core/game-api.js';
import { storage } from '../../../core/storage.js';
import { createLog } from '../../../core/log.js';
import { payloadOf } from '../../../core/net-payload.js';
import { dailyProgress, plan, purchase, purchaseKey } from './purchase.js';

import { refillKey, reviewDiamonds, refillDiamonds } from '../../../core/diamond-refill.js';

const today = dailyProgress();
let reviewStatus = '可查看并核对当前库存';
let reviewUid;
async function review() {
  const uid = gameData.myUidStr();
  const locks = globalThis.navigator?.locks;
  reviewUid = uid;
  if (!uid || !locks) {
    reviewStatus = '等待账号或补钻锁';
    return;
  }
  reviewStatus = await locks.request(refillKey(uid), () => {
    if (uid !== gameData.myUidStr()) return '账号已切换，请重新核对';
    return reviewDiamonds(
      uid,
      gameData.diamondInventory(),
      storage,
      (message) => uid === gameData.myUidStr() && window.confirm(message),
      log,
    );
  });
}
function clock() {
  return { uid: gameData.myUidStr(), day: gameData.serverDayStartMs(), now: gameData.serverTime() };
}

const log = createLog('WILD_TREASURE');
let config = null;
let status = '未启用';
let nextScan = 0;
let busy = false;

function balance() {
  const gold = game.get('DataCenter')?.DATA?.UserData?.Resource?.Gold;
  return gold == null || gold === '' ? NaN : Number(gold);
}

function activityOpen() {
  return gameData.activityIsOpen('showUiType', 'FloorLottery');
}

async function tick(ctx) {
  const settings = config;
  const signal = ctx.signal;
  if (busy || signal.aborted || !ctx.alive()) return;
  if (!settings?.cost) {
    status = settings ? '未选择档位' : '设置异常，暂停购买';
    return;
  }
  const open = activityOpen();
  if (open !== true) {
    status = open === false ? '等待活动开启' : '等待活动状态同步';
    nextScan = 0;
    return;
  }
  const uid = gameData.myUidStr();
  const day = gameData.serverDayStartMs();
  const now = () => gameData.serverTime();
  const locks = globalThis.navigator?.locks;
  if (!uid || !day || !locks) {
    status = '等待账号、服务器时间或购买锁';
    return;
  }
  if (now() < nextScan) return;
  const key = purchaseKey(uid);
  const current = () =>
    !signal.aborted &&
    ctx.alive() &&
    settings === config &&
    uid === gameData.myUidStr() &&
    day === gameData.serverDayStartMs() &&
    activityOpen() === true;
  busy = true;
  try {
    const result = await locks.request(key, () =>
      locks.request(refillKey(uid), async () => {
        if (await storage.getRaw(refillKey(uid))) return '补钻未确认，请核对背包钻石明细';
        return purchase(ctx, settings, storage, key, day, current, now, balance, (target, valid) =>
          refillDiamonds({
            uid,
            target,
            current: valid,
            store: storage,
            net: ctx.net,
            inventory: () => gameData.diamondInventory(),
            balance,
          }),
        );
      }),
    );
    if (!current()) return;
    status = result;
    if (result.startsWith('已购')) log.info('%s', result);
    else nextScan = Math.min(now() + 300, day / 1000 + 86400);
  } catch (err) {
    log.warn('荒野寻宝检查失败：%s', err.message);
    if (current()) {
      status = '检查失败，等待核对';
      nextScan = now() + 300;
    }
  } finally {
    busy = false;
  }
}

reactor.register({
  id: 'wildTreasure',
  label: '荒野寻宝',
  storageKey: 'pocketcc.feat.wildTreasure',
  symbols: ['dataCenter'],
  offInCombat: false,
  available() {
    return activityOpen() === false ? { ok: false, reason: '荒野寻宝活动未开启' } : true;
  },
  defaults: {
    enabled: false,
    small: false,
    medium: false,
    large: false,
    repeat: 0,
    reserve: 0,
    autoRefill: false,
  },
  fields: [
    { key: 'small', type: 'checkbox', label: '10 钻 · 1 个手套（每日 1 次）' },
    { key: 'medium', type: 'checkbox', label: '1000 钻 · 10 个手套（每日 1 次）' },
    { key: 'large', type: 'checkbox', label: '3000 钻 · 30 个手套（每日 1 次）' },
    {
      key: 'repeat',
      type: 'number',
      label: '3000 钻 · 20 个手套（每日 0–7 次）',
      min: 0,
      max: 7,
      step: 1,
    },
    { key: 'reserve', type: 'number', label: '钻石保留量', min: 0, step: 1 },
    {
      key: '_reviewDiamonds',
      type: 'button',
      label: '核对背包钻石明细（不消耗）',
      onClick: review,
    },
    {
      key: '_reviewStatus',
      type: 'text',
      label: '钻石核对',
      get: () => (reviewUid === gameData.myUidStr() ? reviewStatus : '可查看并核对当前库存'),
    },
    { key: 'autoRefill', type: 'checkbox', label: '钻石不足时自动使用已核对的背包钻石' },
    {
      key: '_cost',
      type: 'text',
      label: '预计每日消耗',
      get(c) {
        const p = plan(c);
        return p ? `${p.cost} 钻（含手动购买）` : '请检查设置';
      },
    },
    {
      key: '_today',
      type: 'text',
      cardStatus: true,
      get: (c) => `今日已买 ${today.text(c, clock())}`,
    },
    { key: '_status', type: 'text', label: '购买状态', get: () => status },
  ],
  toModuleCfg: (c) => ({ ...c }),
  install: (ctx) => ctx.net.install(),
  configure(c) {
    config = plan(c);
    nextScan = 0;
  },
  run(ctx) {
    status = '检查中';
    nextScan = 0;
    ctx.on.resp(841, (ev) =>
      today.refresh(ev.status === 0 ? payloadOf(ev.data)?.alist : null, clock()),
    );
    ctx.on.push(10912, (ev) => today.push(payloadOf(ev.data), clock()));
    ctx.setInterval(() => tick(ctx), 15000);
    tick(ctx);
  },
  pause() {
    today.refresh(null, clock());
    status = '未启用';
  },
});
