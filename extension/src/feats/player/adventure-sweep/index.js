import { gameData } from '../../../core/game-api.js';
import { createCycle } from '../../../core/cycle.js';
import { createLog } from '../../../core/log.js';
import { reactor } from '../../../core/reactor.js';
import { bus, EVT } from '../../../core/bus.js';
import { safeParse } from '../../../core/util.js';

const SWEEP = 1634;
const DAILY_PUSH = 10053;
const ONE_CLICK = 5685;
const IDLE = 30000;
// 1634 请求体为空，不能指定免费或封顶价。只允许已经核实的档位。
const prices = [0, 50, 100];
const log = createLog('ADVENTURE');

function count(value) {
  return /^(?:0|[1-6])$/.test(String(value)) && ['number', 'string'].includes(typeof value)
    ? Number(value)
    : null;
}

function target(cfg) {
  const paid = count(cfg.paid);
  return paid !== null && paid <= 5 ? paid + 1 : 1;
}

function responseCount(data) {
  return count((typeof data === 'string' ? safeParse(data) : data)?.rcidle);
}

// 缓存服务器确认的次数，不自增。仅本模块直发成功时补原生回调，旁听手动操作不重复通知。
export function createSweep(data) {
  const snapshots = new Map();
  function read() {
    const uid = data.myUidStr();
    const day = data.serverDayStartMs();
    if (!uid || uid === '0' || !day) return null;
    const local = data.adventureSweep();
    let state = snapshots.get(uid);
    if (!state || state.day !== day) {
      // 跨日不能把昨日残留的付费档位当作今日进度，等日更推送或本地归零。
      state = { day, used: null, waiting: !!state, blocked: false, stale: null };
      snapshots.set(uid, state);
    }
    const used = count(local.used);
    if (used === 0) state.waiting = false;
    if (used !== state.stale) state.stale = null;
    if (
      !state.waiting &&
      used !== null &&
      used !== state.stale &&
      (state.used === null || used > state.used)
    ) {
      state.used = used;
    }
    return { state, ...local, used: used === null ? null : state.used };
  }

  function sync(event) {
    const used = responseCount(event.data);
    const current = read();
    if (!current || used === null || (event.cmd === SWEEP && event.status !== 0)) return;
    const { state } = current;
    // 入站通知可能早于游戏更新本地对象，不能再合入昨天的旧值。
    if (state.waiting) state.stale = count(data.adventureSweep().used);
    state.waiting = false;
    if (state.used === null || used > state.used) state.used = used;
    bus.emit(EVT.UI_REFRESH);
  }

  async function step(net, limit) {
    const current = read();
    if (!current?.open || current.used === null) return IDLE;
    const { state, used, diamonds } = current;
    const cost = prices[used];
    if (state.blocked || used >= limit || cost == null) return IDLE;
    if (cost && (!/^\d+$/.test(String(diamonds)) || Number(diamonds) < cost)) return IDLE;
    if (net.isSending(SWEEP) || net.isSending(ONE_CLICK)) return 1500;

    // 关闭、重开和超时均不能解除占位；只有本次应答明确推进一档才可续发。
    state.blocked = true;
    try {
      const ret = await net.send(SWEEP, {});
      const confirmed = ret?.ok ? responseCount(ret.data) : null;
      if (confirmed !== null) state.used = Math.max(state.used, confirmed);
      state.blocked = confirmed !== used + 1 || state.used !== confirmed;
      if (state.blocked) log.warn('远征次数未按预期推进，当日停止，code=%s', ret?.code);
      else {
        // 界面刷新失败不改变已确认的战斗结果，也不重发请求。
        try {
          const latest = read();
          if (
            latest?.state === state &&
            latest.used === confirmed &&
            !data.applyAdventureSweep(confirmed)
          ) {
            log.warn('远征已完成，原生刷新接口不可用');
          }
        } catch (error) {
          log.warn('远征已完成，原生刷新失败：%s', error.message);
        }
      }
    } catch (error) {
      log.warn('远征结果不明，当日停止：%s', error.message);
    }
    bus.emit(EVT.UI_REFRESH);
    return state.blocked ? IDLE : 1500;
  }
  return { read, sync, step };
}

const sweep = createSweep(gameData);
let context;
let limit = 1;
const cycle = createCycle({
  log,
  alive: () => !!context?.alive(),
  run: () => sweep.step(context.net, limit),
  fallback: IDLE,
});

reactor.register({
  id: 'adventureSweep',
  label: '远征行动',
  storageKey: 'pocketcc.feat.adventureSweep',
  symbols: ['dataCenter', 'tableManager', 'tableUtils'],
  places: ['base', 'world'],
  kinds: ['homeland'],
  offInCombat: false,
  defaults: { enabled: false, paid: 0 },
  fields: [
    {
      key: 'progress',
      type: 'text',
      cardStatus: true,
      get(cfg) {
        const current = sweep.read();
        return `今日已用 ${current?.used ?? '—'}/6 · 目标 ${target(cfg)} 次`;
      },
    },
    {
      key: 'paid',
      type: 'select',
      label: '钻石刷新次数',
      options: [
        '仅免费',
        '累计 50 钻',
        '累计 150 钻',
        '费用待确认',
        '费用待确认',
        '费用待确认',
      ].map((label, value) => ({ value, label: `${value} 次（${label}）` })),
    },
    { type: 'note', text: '快速战斗含手动次数。第 3～5 次付费价格未核实，当前最多自动付费 2 次。' },
  ],
  toModuleCfg: (cfg) => ({ limit: target(cfg) }),
  install: (ctx) => !!ctx.net?.install(),
  configure(cfg) {
    limit = cfg.limit;
    if (context && cfg.enabled) cycle.kick();
  },
  run(ctx) {
    context = ctx;
    ctx.on.resp(SWEEP, sweep.sync);
    ctx.on.push(DAILY_PUSH, sweep.sync);
    cycle.kick();
  },
  pause() {
    context = null;
  },
});
