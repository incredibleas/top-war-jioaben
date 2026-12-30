// 运行环境判据：远程体同一个 bundle 跑在两种宿主里，要能说清「壳」是哪一种。
// 安卓 App 由 MainActivity 注入 __pccNative（wv.addJavascriptInterface），壳随 APK 打包冻结，
// 换壳 = 换 APK；浏览器扩展没有这个注入对象，壳可单独替换（shell.json / 内置提醒负责）。
// 不拿 UA 当判据：安卓上的 Kiwi 浏览器同样能跑扩展，UA 不可靠；__pccShell__ 两边都有，分不出来。
// 用途：① 面板「运行环境」读数与壳版本标注；② 1.0.0 壳的内置提醒只对扩展宿主生效（安卓走 APK 更新）。
// 宿主身份（hostKind）与能力判据分开：iOS Orion 等移动浏览器扩展宿主仍是 'ext'，
// 但按触屏移动终端启用共享触控交互层，且没有本机 dashcam sink（面板骨架三端统一）。
/**
 * @returns {'android'|'ext'} 当前宿主：安卓 App / 浏览器扩展
 */
export function hostKind() {
  return typeof window !== 'undefined' && window.__pccNative ? 'android' : 'ext';
}

/**
 * 全局 matchMedia 包装（Node/测试桩环境无 window 或 matchMedia 时返回 null）。
 * @returns {((q:string)=>MediaQueryList)|null}
 */
function globalMatchMedia() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  return (q) => window.matchMedia(q);
}

/**
 * 是否触屏移动终端（仅用于 UI 形态/能力判定，不改变宿主身份）。
 * 识别 iPhone/iPad/iPod、iPadOS 桌面 UA（Macintosh + 多点触控）、Android，以及
 * 无细指针的粗指针设备兜底；Node 测试环境默认 UA 返回 false，不改变桌面快照。
 * @param {{userAgent?:string,maxTouchPoints?:number}|null} [nav]
 * @param {((q:string)=>MediaQueryList)|null} [mm]
 * @returns {boolean}
 */
export function isTouchMobileDevice(nav, mm) {
  const n = nav !== undefined ? nav : typeof navigator !== 'undefined' ? navigator : null;
  if (!n) return false;
  const ua = String(n.userAgent || '');
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  if (/Macintosh/i.test(ua) && Number(n.maxTouchPoints || 0) > 1) return true;
  if (/Android/i.test(ua)) return true;
  const match = mm !== undefined ? mm : globalMatchMedia();
  if (match) {
    try {
      if (match('(pointer: coarse)').matches && !match('(any-pointer: fine)').matches) return true;
    } catch (e) {
      /* matchMedia 异常按非移动终端处理 */
    }
  }
  return false;
}

/**
 * 是否「移动触控设备上的浏览器扩展宿主」（如 iOS Orion、Android Kiwi 装扩展）：
 * 仍走扩展壳/远程体链路，但不是 Android App，也没有本机 dashcam sink。
 * @param {{userAgent?:string,maxTouchPoints?:number}|null} [nav]
 * @param {((q:string)=>MediaQueryList)|null} [mm]
 * @param {'android'|'ext'} [kind]
 * @returns {boolean}
 */
export function isMobileTouchExtHost(nav, mm, kind) {
  const k = kind !== undefined ? kind : hostKind();
  return k === 'ext' && isTouchMobileDevice(nav, mm);
}

/**
 * 本机 dashcam（系统日志实时上报：报文录制 + 日志上送）是否可用：
 * 桌面扩展与 Android App 有本地 sink；移动触控扩展宿主（Orion 等）没有，相关入口应隐藏或禁用。
 * @param {{userAgent?:string,maxTouchPoints?:number}|null} [nav]
 * @param {((q:string)=>MediaQueryList)|null} [mm]
 * @param {'android'|'ext'} [kind]
 * @returns {boolean}
 */
export function dashcamAvailable(nav, mm, kind) {
  return !isMobileTouchExtHost(nav, mm, kind);
}

/**
 * CSS 能力判定包装：宿主/测试环境没有 CSS.supports 或查询语法过新时一律算「不支持」。
 * @param {string} cond CSS.supports 的条件串（如 'height:1dvh'、'selector(:has(a))'）
 * @returns {boolean}
 */
function cssSupports(cond) {
  try {
    return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && !!CSS.supports(cond);
  } catch (e) {
    return false;
  }
}

/** 内核能力下限：低于此版本 JS 私有字段（#x）直接 SyntaxError，整包不执行，表现为「按钮点不动」 */
export const MIN_CHROMIUM_MAJOR = 88;

/**
 * 内核能力探针：同一个 bundle 要跑在 Chromium 88+ 的各种 WebView 上，
 * 低版本不是「慢」而是整段语法失效（#private 84+、:is() 88+、dvh 108+），
 * 出问题时必须能一眼读出内核版本与缺哪个能力，别靠猜。
 * 版本取 UA 里的 Chrome/ 或 Chromium/：安卓 WebView、Chrome、Edge、Kiwi 都带这一段；取不到记 0。
 * @param {{userAgent?:string}|null} [nav]
 * @returns {{major:number,popover:boolean,is:boolean,has:boolean,dvh:boolean,flexGap:boolean,belowFloor:boolean}}
 */
export function webviewKernel(nav) {
  const n = nav !== undefined ? nav : typeof navigator !== 'undefined' ? navigator : null;
  const ua = n ? String(n.userAgent || '') : '';
  const m = /(?:Chrome|Chromium)\/(\d+)/.exec(ua);
  const major = m ? Number(m[1]) : 0;
  return {
    major,
    popover:
      typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function',
    is: cssSupports('selector(:is(a))'),
    has: cssSupports('selector(:has(a))'),
    dvh: cssSupports('height:1dvh'),
    // 弹性盒子 gap 无独立探测语法，按内核版本判定（Chromium 84 起支持）
    flexGap: major >= 84,
    belowFloor: major > 0 && major < MIN_CHROMIUM_MAJOR,
  };
}

/**
 * 行为日志浮窗（卡头「唤出」/ Ctrl+L）是否可用：
 * 行为日志独立于系统日志（dashcam）配置与本机 sink 能力，所有宿主恒可用。
 * 保留该函数供调用方表达语义；参数仅为兼容旧调用签名。
 * @returns {boolean}
 */
export function runLogOverlayAvailable() {
  return true;
}
