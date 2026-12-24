// 面板「今日」行跨日刷新：本地 0 点后广播一次 EVT.UI_REFRESH，让开着的面板就地重算状态区。
// 背景：feat 的日账/日切判据（todayStr 系，见 core/util.js）都在本地 0 点翻日；没有这个定时器时
//   面板只在手动开面板或功能侧推送时重排，0 点驻留的面板会整夜显示昨日旧账（战争之源「今日已打 5/5」事故）。
// 口径：只发 UI_REFRESH（面板关着时 core/ui 的监听早退，零 DOM 开销），不直接读任何 feat 状态；
//   各 feat 的 get() 走读路径判日（读前踢 roll/日界滚清），收到广播即收敛到新一天。

/** @type {number} 日界后余量（毫秒）：避开整点瞬时，确保触发时 todayStr 已翻到新一天 */
const DAY_ROLL_DELAY_MS = 500;

/**
 * 距下一次本地日界（次日 0 点 + 余量）的毫秒数。本地日历的「明天 0 点」由 Date 构造器按本地时区展开，
 * 夏令时切换日也按真实经过毫秒返回。
 * @param {number} [nowMs] 参考时刻（毫秒，缺省 Date.now()）
 * @returns {number} 毫秒（≥1）
 */
export function msToNextDayRoll(nowMs) {
  const now = new Date(nowMs == null ? Date.now() : nowMs);
  const next = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    0,
    0,
    0,
    DAY_ROLL_DELAY_MS,
  );
  return Math.max(1, next.getTime() - now.getTime());
}

/**
 * 安装日界刷新定时器：每次到点广播一次 UI_REFRESH 并重排下一次（休眠/后台节流导致迟到也照样广播并重排）。
 * @param {{emit:function():void, setTimeout?:Function, clearTimeout?:Function, now?:function():number}} deps
 * @returns {function():void} 卸载函数（清掉未到点的定时器）
 */
export function installDayRefresh(deps) {
  const schedule = deps.setTimeout || setTimeout;
  const cancel = deps.clearTimeout || clearTimeout;
  const now = deps.now || Date.now;
  let timer = null;
  const arm = () => {
    timer = schedule(() => {
      timer = null;
      try {
        deps.emit();
      } finally {
        arm(); // 广播抛错也不丢下一次重排（否则一次异常就永久停摆）
      }
    }, msToNextDayRoll(now()));
    // 供退订使用：回调里已置 null 自清（退订后到点不会再触发，因 clearTimeout 已清）
  };
  arm();
  return () => {
    if (timer != null) cancel(timer);
    timer = null;
  };
}
