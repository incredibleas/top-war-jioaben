/**
 * WORK 相位按点型策略（三-4：从 pilot.#enterWork/#workTick 抽出的纯决策层，离线可测）。
 *
 * 按点型执行驻留策略：
 *   • 172 野怪 → 固定驻留 driveStayMonsterMs，等拍宠/交战结算；
 *   • 173 井 → 全员领空即走，否则按剩余件数动态驻留，在途领取可有界续留；
 *   • 163 掉落箱 → 全员领空立即走；队长领完开启队员拾取窗口，受从到点起的绝对上限约束；
 *   • 161 商店 → 给队友保留面板窗口，不因补货止损提前结束，也不因静态缺口续留；
 *   • 其余（176/177/178/174…）→ dwell：driveWorkDwellMs；BOSS 相关点加三条提前离点判据
 *     （现场瓦片判死/投喂交接、全图无窗且本点无活、拍宠让路），分段轮询不睡满。
 *
 * 分层口径：本文件**纯函数**——不读 tuning/env/时钟，全部事实由调用方经 `f` 喂入；
 *   返回「状态补丁」（enter）或「离点决策 + 待落日志」（tick），副作用（kickShop/复拉 21535/
 *   账本写入/日志输出）归 pilot 执行。改驻留判据只改这里，pilot 不再有点型 if 链。
 */
import {
  PAB_SHOP,
  PAB_MONSTER,
  PAB_RESOURCE,
  PAB_DROP,
  PAB_BOSS,
  PAB_BOSS_GUARD,
  PAB_BOSS_PLANE,
} from './constants.js';

const RESOURCE_MIN_MS = 2000;
const RESOURCE_DEFAULT_MS = 8000;

/**
 * 点型是否 BOSS 相关（与 pilot.isBossish 同口径；本文件自带一份避免反向 import pilot）。
 * @param {number} pt 点型
 * @returns {boolean}
 */
function bossish(pt) {
  return pt === PAB_BOSS || pt === PAB_BOSS_GUARD || pt === PAB_BOSS_PLANE;
}

/**
 * 到点进驻留：按点型算状态补丁（pilot Object.assign 到引擎字段；shop 档另带账本/冷却副作用位）。
 * @param {number} pt 到达点型（pilot 已锁存 #workPt）
 * @param {object} f 事实包：
 *   now 毫秒；key 点位键；d 面板 drive 配置；t tuning；
 *   fleeStop 本点位是避让落点（只挪开、不常规驻留，`driveEvadeDwellMs` 短确认窗）；
 *   sausageHave/sausageTarget 香肠持有与目标（shop 动态驻留用）；
 *   shopLedgerEntry 该店现有账本行（无则 null）
 * @returns {object} 补丁：必含 workMode/workUntil/workDeadline；
 *   shop 档附 shopErrandDone/shopLastAt/shopCoolUntil/shopLedgerEntry/kickShop
 */
export function enter(pt, f) {
  const now = f.now;
  const t = f.t;
  const d = f.d || {};
  const patch = { workMode: 'dwell', workUntil: 0, workDeadline: 0 };
  if (pt === PAB_MONSTER) {
    // 到 172 后本拍不重路由，等拍宠/交战把点数结算完
    patch.workUntil = now + (Number(t.driveStayMonsterMs) || 0);
  } else if (pt === PAB_RESOURCE) {
    patch.workMode = 'empty';
    patch.workUntil = now + RESOURCE_MIN_MS;
    const limit = Number.isFinite(d.resourceDwellMs) ? d.resourceDwellMs : RESOURCE_DEFAULT_MS;
    patch.workDeadline = now + Math.max(RESOURCE_MIN_MS, limit);
  } else if (pt === PAB_DROP) {
    patch.workMode = 'empty';
    patch.workDeadline = now + t.driveWorkMaxMs;
  } else if (pt === PAB_SHOP) {
    const baseMs = Number.isFinite(d.shopDwellMs) ? d.shopDwellMs : t.driveShopDwellMs;
    patch.workUntil = now + baseMs;
    patch.shopErrandDone = true;
    patch.shopLastAt = now;
    // 账本：到店就记 time（秒）+ visited=1（真到店，锚点建账播的初值不算）
    const led = f.shopLedgerEntry || { time: 0, sausage: 0, piece: 0, visited: 0, sausageShelf: 0 };
    led.time = Math.floor(now / 1000);
    led.visited = 1;
    patch.shopLedgerEntry = led;
    // 去重窗 + 路由锁：到店后 driveShopStayMs 内整条链不重评，取 max(3000, driveShopStayMs)
    patch.shopCoolUntil = now + Math.max(3000, Number(t.driveShopStayMs) || 0);
    // 到店第一件事：把商店引擎从 10 分钟轮巡里叫醒（不叫醒就是「到店也不买货」）
    patch.kickShop = true;
  } else if (f.fleeStop) {
    // 避让落点只做「挪开」不做驻留：受击后逃到营帐/平台等安全点，等威胁解除就回原目标，
    //   旧实现按普通点 dwell 45s，实测避让后要空等 40s+。此处只留一个短确认窗。
    patch.workUntil = now + (Number(t.driveEvadeDwellMs) || 5000);
  } else {
    patch.workUntil = now + t.driveWorkDwellMs;
  }
  return patch;
}

/**
 * WORK 相位一拍推进（纯决策）：返回离点决策与待落日志，副作用归 pilot。
 * @param {number} pt 锁存点型（#workPt）
 * @param {object} s 相位状态 {workMode,workUntil,workDeadline}
 * @param {object} f 事实包：
 *   now 毫秒；key 点位键；d 面板 drive 配置；t tuning；
 *   isEmpty 可靠的全员判空；unclaimed 本次资源井明细中的无归属物品数；
 *   pickupPending 井有在途领取；
 *   captainDone 掉落箱本轮无队长可领候选；mateUntil 队员窗口截止时刻；
 *   captureBusy/bossLeaveWhy/bossWin/bossLiveHere（BOSS 档提前离点判据，pilot 预先算好；
 *   empty 档只喂 bossWin：BOSS 窗中断，问题21②）；
 *   sausageHave/sausageTarget（shop 缺口续留）；shopGiveUp（刷店止损信号，四-2：true 时缺口也不续留）
 * @returns {{leave:boolean,sleep:number,log?:{tpl:string,args:Array}}}
 */
export function tick(pt, s, f) {
  const now = f.now;
  const t = f.t;
  if (s.workMode === 'empty') {
    // BOSS 窗中断（问题21②）：井/掉落箱采集中 BOSS 窗开了（open/lead，pilot 预算 f.bossWin，
    //   仅 teamType>0 且方案含 BOSS 档 && !captureBusy 时喂入）→ 立即离点让路，不等判空/天花板。
    if (f.bossWin) {
      return {
        leave: true,
        sleep: 0,
        log: {
          tpl: 'pilot: %s BOSS window opened (mode=%s), interrupt gathering and leave. reason=boss_window',
          args: [f.key, f.bossWin.mode],
        },
      };
    }
    let deadline = s.workDeadline;
    if (pt === PAB_RESOURCE) {
      // 领取宽限仍以面板上限为基准，不因剩余件数减少而截断在途请求。
      if (f.pickupPending && now < deadline + t.driveScanMs * 2) {
        return { leave: false, sleep: Math.min(t.driveScanMs, deadline + t.driveScanMs * 2 - now) };
      }
      if (!f.isEmpty && now < s.workUntil) {
        return { leave: false, sleep: Math.min(t.driveScanMs, s.workUntil - now) };
      }
      // 从到达时刻起算。仅剩增益或明细未知时保留配置上限，不把零件数当成全员领空。
      if (f.unclaimed > 0) {
        const arrivedAt = s.workUntil - RESOURCE_MIN_MS;
        deadline = Math.min(
          deadline,
          arrivedAt + Math.max(RESOURCE_MIN_MS, f.unclaimed * 800 + 1100),
        );
      }
    }
    if (f.isEmpty) return { leave: true, sleep: 0 };
    if (now >= deadline) {
      return {
        leave: true,
        sleep: 0,
        log: {
          tpl: 'pilot: %s hit pickup ceiling, leave point. reason=empty_ceiling',
          args: [f.key],
        },
      };
    }
    if (pt === PAB_DROP && f.captainDone) {
      if (now >= f.mateUntil) {
        return {
          leave: true,
          sleep: 0,
          log: {
            tpl: 'pilot: %s teammate pickup window ended, leave point. reason=mate_window_done',
            args: [f.key],
          },
        };
      }
      return { leave: false, sleep: Math.min(t.driveScanMs, deadline - now, f.mateUntil - now) };
    }
    return { leave: false, sleep: Math.min(t.driveScanMs, deadline - now) };
  }
  if (pt === PAB_MONSTER && (f.captureBusy || f.pveBusy)) {
    return { leave: false, sleep: t.driveScanMs };
  }
  // dwell 相位：BOSS 点提前离点（不等满驻留）——现场瓦片判死或投喂窗且无石头可领
  if (bossish(pt)) {
    if (!f.captureBusy) {
      // 拍宠中不赶车（同威胁块的让路语义）；其余先判提前离点两条
      if (f.bossLeaveWhy) {
        return {
          leave: true,
          sleep: 0,
          log: {
            tpl: 'pilot: boss point %s %s, leave early before dwell ceiling. reason=boss_over',
            args: [f.key, f.bossLeaveWhy],
          },
        };
      }
      // 平台无窗即时出口（B1-3）：全图判不出任何 BOSS 窗且本点无活 → 当拍离点。
      //   ⚠ 只判 win=null：win 为别区 open 时不能据此赶车；win=null 也不等于本点无事可做
      //   （投喂窗 state23/被顺延的 state22 由 bossLiveHere 兜闸）。
      if (!f.bossWin && !f.bossLiveHere) {
        return {
          leave: true,
          sleep: 0,
          log: {
            tpl: 'pilot: boss point %s has no open BOSS window, leave now (no dwell wait). reason=no-window',
            args: [f.key],
          },
        };
      }
    }
    // 分段轮询而非一次睡满：21535 阶段切换不推、10018 到达也不 kick，睡满驻留窗就没人来判「提前离点」
    if (s.workUntil && now < s.workUntil) {
      return { leave: false, sleep: Math.min(t.driveScanMs, s.workUntil - now) };
    }
  } else if (s.workUntil && now < s.workUntil) {
    return { leave: false, sleep: s.workUntil - now };
  }
  if (pt === PAB_SHOP && f.shopPending && now < s.workUntil + t.driveScanMs * 2) {
    return { leave: false, sleep: Math.min(t.driveScanMs, s.workUntil + t.driveScanMs * 2 - now) };
  }
  return { leave: true, sleep: 0 };
}
