/**
 * UI_REFRESH 早到缓冲：模块求值时先订阅，mountUI 挂好 handler 后再按序回放。
 *
 * 启动期 startFeatures() 早于 mountUI()：配置应用/异步读盘/目录恢复可能先广播
 * EVT.UI_REFRESH(rebuild)，而总线没有回放。缓存 payload 直到 attach(handler)，
 * 保证早期 rebuild 不丢；handler 抛错只上报，不阻断后续事件。
 */
/**
 * @param {function(Error):void} [onError] handler 抛错时的上报回调
 * @returns {{push:function(*):void, attach:function(function(*)):void}}
 */
export function createRefreshBuffer(onError) {
  let handler = null;
  const queue = [];
  let draining = false;

  function report(err) {
    if (typeof onError !== 'function') return;
    try {
      onError(err);
    } catch {
      // 日志器自身抛错不能打断回放
    }
  }

  function drain() {
    if (draining || !handler) return;
    draining = true;
    try {
      while (queue.length) {
        const payload = queue.shift();
        try {
          handler(payload);
        } catch (err) {
          report(err);
        }
      }
    } finally {
      draining = false;
    }
  }

  return {
    push(payload) {
      queue.push(payload);
      drain();
    },
    attach(fn) {
      handler = typeof fn === 'function' ? fn : null;
      drain();
    },
  };
}
