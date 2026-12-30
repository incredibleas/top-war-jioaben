// 游戏模块访问 hub：集中 MAIN world 的 __require，消除各文件重复直引。
// 保持 thin —— __require 自身就是游戏的模块缓存，这里不再二次缓存。
// 软失败语义：缺失返回 null + 一条 debug（模块名记在这里；调用方 install 的 missing 清单才是 warn 级业务结论）。
//   ready      游戏 bundle（`__require`）是否已就位（探测口径，区分「加载时序」与「符号漂移」）。
//   bizReady   核心业务模块（哨兵=DataCenter）是否已注册：bundle 就位与业务就位之间还有登录窗口。
//   get        单取。直链 .X 的调用点（main/session/ui）模块保证在场，不另加 null 守卫，真缺失即崩。
//   requireAll 批量取成 {name: module|null}，供各功能 install 组 missing 清单。
// 调试面：window.pocketcc.game.get('DataCenter') 直接在控制台取游戏单例。
import { createLog } from './log.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=GAME） */
const log = createLog('GAME');

/**
 * 游戏模块注册表是否已就位：内容脚本（document_idle）求值可以早于游戏 Script bundle 把 `__require` 挂上全局，
 * 那个窗口里任何模块名都取不到 —— 属**加载时序**、不是改版符号漂移（probe 的「symbol drift」警报靠本判定不响）。
 * 用 `typeof` 探全局：未定义时不抛 ReferenceError。
 * @returns {boolean} true=已可取游戏模块
 */
function isReady() {
  return typeof __require === 'function';
}

/** @type {boolean} 业务模块就位位（DataCenter 首次取到后钉死，见 bizReady） */
let bizOk = false;

/** @type {Set<string>} 已记过 require 失败 debug 的模块名（页面生命周期内每模块只记一次，防登录窗口刷屏） */
const requireFailedLogged = new Set();

/**
 * 游戏业务模块注册表是否已就位（哨兵=DataCenter）：`__require` 在场只代表 bundle 加载完，
 * 实证登录/进主城的加载窗口里 bundle 先就位、DataCenter/GameTools 等核心业务模块后注册，
 * 该窗口任何符号解析都属**加载时序**（与 bundle 未就位同口径），不是符号漂移。
 * DataCenter 是游戏数据中枢单例，注册后整页生命周期在场，故命中一次即钉死模块就位位。
 * @returns {boolean} true=核心业务模块已可取
 */
function bizReady() {
  if (bizOk) return true;
  if (!isReady()) return false;
  try {
    bizOk = !!__require('DataCenter');
  } catch (e) {
    bizOk = false;
  }
  return bizOk;
}

/**
 * 单取游戏模块（软失败）：__require 抛错时记 debug 并返回 null
 * @param {string} name 游戏模块名
 * @returns {object|null} 模块导出，缺失为 null
 */
function requireOne(name) {
  // 空/非字符串模块名直接返回 null：__require(undefined) 会在游戏内部对 name 调 .split 抛错，
  // 打出带整条调用栈的「require module failed」噪声（SYM 键名笔误曾触发，此处从源头拦截）。
  if (typeof name !== 'string' || !name) return null;
  // bundle 未就位时不调 `__require`：否则每取必抛 ReferenceError，把加载时序伪装成符号缺失（实证：面板求值期读到 __require 未定义）
  if (!isReady()) {
    log.debug('game bundle not loaded yet, module skipped. module=%s', name);
    return null;
  }
  try {
    return __require(name);
  } catch (err) {
    // 同模块只记一条带栈 debug：登录窗口里周期读（世界相/watching、目录并集等）会反复取未注册模块，
    // 全栈每次重打就是刷屏；真漂移的结论由调用方 probe 的 once-warn / install missing 清单给出。
    if (!requireFailedLogged.has(name)) {
      requireFailedLogged.add(name);
      log.debug('require module failed. module=%s', name, err);
    }
    return null;
  }
}

/** 游戏模块访问入口，挂到 window.pocketcc.game（调试面可直接控制台取单例） */
export const game = {
  /** 游戏模块注册表是否已就位（只探 `__require` 在场，不保证某模块已注册） */
  ready: isReady,
  /** 核心业务模块（哨兵=DataCenter）是否已注册：bundle 就位≠业务就位，登录窗口里的解析失败属加载时序 */
  bizReady: bizReady,
  /** 单取模块，缺失返回 null */
  get: requireOne,
  /**
   * 批量取模块成 {name: module|null}，供各功能 install 组 missing 清单
   * @param {string[]} names 模块名列表
   * @returns {Object<string, object|null>}
   */
  requireAll: function (names) {
    var mods = {};
    for (var i = 0; i < names.length; i++) {
      mods[names[i]] = requireOne(names[i]);
    }
    return mods;
  },
};
