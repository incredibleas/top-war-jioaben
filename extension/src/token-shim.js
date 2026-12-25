// 每标签 token / webgameqq 登录佐证读取隔离（MAIN world，document_start）。
// 背景：游戏 token 存 localStorage，而 localStorage 同源共享——两个账号标签并行加载时，后写入者会
// 覆盖先写入者，远程体在 document_idle 读到的可能是别人的 token（串号）。page-boot 在 ISOLATED 世界
// 按 URL uid 把目标 token 写到 <html data-pcc-token>；本脚本钩住 Storage 的读写，让本 tab 内所有
// topwar_app_serverToken 的读取都返回本 tab 的目标值，与共享存储的最终值无关。
// webgameqq 登录佐证 topwar_app_webgameqqCode 同理：page-boot 按 uid 写 <html data-pcc-qqcode>，
// 这里优先返回本 tab 属性值（空串=严格未命中返回 null），读写同步回属性；属性不存在时透传共享
// localStorage（旧 webgameqq 记录无库内 code 的迁移兜底、无 uid 裸页旧行为）。
// 页面内写入（remote 预热 / 游戏登录成功 / 登出）会同步回属性，保证「同 tab 换号」后读取立即跟随。
// 无 uid 的裸 URL 不写属性，全部透传共享存储（旧行为）。
(() => {
  // 幂等守卫：manifest 注入与 page-boot 兜底注入可能并存，只允许装一次
  if (window.__pccTokenShimInited) return;
  window.__pccTokenShimInited = true;
  document.documentElement.setAttribute('data-pcc-shim', '1');

  /** @type {string} 回放源真键（游戏 LocalStorageUtils 的真键带 topwar_ 前缀） */
  const KEY = 'topwar_app_serverToken';

  /** @type {string} 登录参数兜底键：auto-login 在回放键为空时取它的 serverInfoToken 重放 */
  const FLOW_KEY = 'topwar_app_loginFlowArgs';

  /** @type {string} webgameqq 登录佐证键（QQ 回放 ServerList 必须与 token 同账号配对） */
  const QQ_KEY = 'topwar_app_webgameqqCode';

  /** @type {string} page-boot 写入的目标 token 属性（存在即表示本 tab 有明确目标，空串=严格未命中） */
  const ATTR = 'data-pcc-token';

  /** @type {string} page-boot 写入的 webgameqq code 属性（存在含空串=按属性隔离；不存在=透传共享） */
  const QQ_ATTR = 'data-pcc-qqcode';

  const proto = Storage.prototype;
  const origGet = proto.getItem;
  const origSet = proto.setItem;
  const origRemove = proto.removeItem;
  const origClear = proto.clear;

  /**
   * 只拦 localStorage：Storage.prototype 同时被 sessionStorage 继承，而后者本就按标签隔离。
   * @param {Storage} store 调用方
   * @returns {boolean}
   */
  const isLocal = (store) => {
    try {
      return store === window.localStorage;
    } catch (e) {
      return false;
    }
  };

  /**
   * 本 tab 是否有明确目标：属性存在（含空串）→ 拦截；不存在（无 uid）→ 旧行为透传。
   * @returns {boolean}
   */
  const hasTarget = () => document.documentElement.hasAttribute(ATTR);

  /**
   * 从写入值解析裸字符串：游戏 LocalStorageUtils 落盘时包一层 JSON 字符串壳；
   * 游戏登出走 set(key, null)，落盘为字符串 "null"，这里必须归成空。
   * token 与 webgameqq code 同为字符串凭证、同一落盘口径，共用此函数。
   * @param {unknown} value setItem 的原始值
   * @returns {string} 裸值；非字符串/空值/JSON null 返回空串
   */
  const bareString = (value) => {
    if (typeof value !== 'string' || !value) return '';
    try {
      const inner = JSON.parse(value);
      if (inner == null) return '';
      return typeof inner === 'string' ? inner : '';
    } catch (e) {
      return value;
    }
  };

  proto.getItem = function (key) {
    if (isLocal(this)) {
      if (key === QQ_KEY && document.documentElement.hasAttribute(QQ_ATTR)) {
        const code = document.documentElement.getAttribute(QQ_ATTR) || '';
        // 空串表示本 tab 明确没有该 uid 的 QQ 佐证（非 QQ / 未命中 / 登录模式初始态）：返回 null，
        // 绝不透传共享值；属性不存在才走原始读取（旧记录迁移兜底 / 无 uid 裸页）
        return code ? JSON.stringify(code) : null;
      }
      if (hasTarget()) {
        const token = document.documentElement.getAttribute(ATTR) || '';
        // 空串表示「本 tab 明确没有该 uid 的凭证」：返回 null 让远程体走正常登录，绝不透传别人的 token
        if (key === KEY) return token ? JSON.stringify(token) : null;
        // 未命中时兜底键同样必须为空：否则 auto-login 会从 loginFlowArgs.serverInfoToken 捞出旧账号
        if (key === FLOW_KEY && !token) return null;
      }
    }
    return origGet.call(this, key);
  };

  proto.setItem = function (key, value) {
    if (isLocal(this)) {
      if (key === KEY) {
        // 本 tab 内的写入同步回属性：同 tab 换号/登出后，后续读取立即跟随，不被共享值带偏；
        // 清 token（登出/换号）时一并清 QQ 佐证，不残留旧账号 code
        const token = bareString(value);
        if (token) {
          document.documentElement.setAttribute(ATTR, token);
        } else {
          document.documentElement.removeAttribute(ATTR);
          document.documentElement.removeAttribute(QQ_ATTR);
        }
      } else if (key === QQ_KEY) {
        // 登录捕获/回放写入的 code 同步回属性：本 tab 后续读取（含回放、popup 捕获）立即跟随新值；
        // 仍透传写共享 key，保老壳兼容与旧记录迁移兜底
        const code = bareString(value);
        if (code) document.documentElement.setAttribute(QQ_ATTR, code);
        else document.documentElement.removeAttribute(QQ_ATTR);
      }
    }
    return origSet.call(this, key, value);
  };

  proto.removeItem = function (key) {
    // 登出可能走 removeItem 而非 set(null)：属性不清会让本 tab 继续读回旧凭证
    if (isLocal(this) && key === KEY) {
      document.documentElement.removeAttribute(ATTR);
      document.documentElement.removeAttribute(QQ_ATTR);
    }
    if (isLocal(this) && key === QQ_KEY) document.documentElement.removeAttribute(QQ_ATTR);
    return origRemove.call(this, key);
  };

  proto.clear = function () {
    if (isLocal(this)) {
      document.documentElement.removeAttribute(ATTR);
      document.documentElement.removeAttribute(QQ_ATTR);
    }
    return origClear.call(this);
  };
})();
