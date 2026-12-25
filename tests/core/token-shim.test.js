// token-shim 每标签隔离单测：按 <html data-pcc-token / data-pcc-qqcode> 拦截 localStorage 读写，
// 防止并行标签共享 localStorage 覆盖 token / QQ 佐证导致串号；属性不存在时保持旧透传行为。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const KEY = 'topwar_app_serverToken';
const QQ_KEY = 'topwar_app_webgameqqCode';
const FLOW_KEY = 'topwar_app_loginFlowArgs';
const TOKEN_ATTR = 'data-pcc-token';
const QQ_ATTR = 'data-pcc-qqcode';
const QQ_CODE = JSON.stringify({ access_token: 'AT1234567890123456', openid: 'OID123', ret: 0 });

/**
 * 构造最小浏览器环境：独立 Storage 原型与 <html> 属性表。
 * @returns {{localStorage: any, sessionStorage: any, documentElement: any}}
 */
function installEnv() {
  class FakeStorage {
    constructor() {
      this.map = new Map();
    }
    getItem(k) {
      return this.map.has(k) ? this.map.get(k) : null;
    }
    setItem(k, v) {
      this.map.set(k, String(v));
    }
    removeItem(k) {
      this.map.delete(k);
    }
    clear() {
      this.map.clear();
    }
  }
  const localStorage = new FakeStorage();
  const sessionStorage = new FakeStorage();
  const attrs = new Map();
  const documentElement = {
    hasAttribute: (k) => attrs.has(k),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    setAttribute: (k, v) => attrs.set(k, String(v)),
    removeAttribute: (k) => attrs.delete(k),
  };
  globalThis.Storage = FakeStorage;
  globalThis.window = {
    __pccTokenShimInited: false,
    localStorage,
    sessionStorage,
    document: { documentElement },
  };
  globalThis.document = globalThis.window.document;
  globalThis.localStorage = localStorage;
  globalThis.sessionStorage = sessionStorage;
  return { localStorage, sessionStorage, documentElement };
}

test('token-shim：有目标属性时读取本 tab 值，忽略共享存储里的其它账号', async () => {
  const env = installEnv();
  await import('../../extension/src/token-shim.js?case=target');
  env.localStorage.map.set(KEY, JSON.stringify('shared-other-token'));
  env.localStorage.map.set(QQ_KEY, JSON.stringify('shared-other-code'));
  env.localStorage.map.set('topwar_other', 'x');
  env.documentElement.setAttribute(TOKEN_ATTR, 'tab-token');
  env.documentElement.setAttribute(QQ_ATTR, QQ_CODE);

  assert.equal(env.localStorage.getItem(KEY), JSON.stringify('tab-token'));
  assert.equal(env.localStorage.getItem(QQ_KEY), JSON.stringify(QQ_CODE));
  assert.equal(env.localStorage.getItem('topwar_other'), 'x');
  assert.equal(env.localStorage.map.get(KEY), JSON.stringify('shared-other-token'));
});

test('token-shim：属性为空串表示严格未命中，返回 null 并隔离兜底键', async () => {
  const env = installEnv();
  await import('../../extension/src/token-shim.js?case=miss');
  env.localStorage.map.set(KEY, JSON.stringify('shared-other-token'));
  env.localStorage.map.set(QQ_KEY, JSON.stringify('shared-other-code'));
  env.localStorage.map.set(FLOW_KEY, JSON.stringify({ serverInfoToken: 'shared-other-token' }));
  env.documentElement.setAttribute(TOKEN_ATTR, '');
  env.documentElement.setAttribute(QQ_ATTR, '');

  assert.equal(env.localStorage.getItem(KEY), null);
  assert.equal(env.localStorage.getItem(QQ_KEY), null);
  assert.equal(env.localStorage.getItem(FLOW_KEY), null);
});

test('token-shim：无目标属性时透传共享存储（旧行为/迁移兜底）', async () => {
  const env = installEnv();
  await import('../../extension/src/token-shim.js?case=legacy');
  env.localStorage.map.set(KEY, JSON.stringify('legacy-token'));
  env.localStorage.map.set(QQ_KEY, JSON.stringify('legacy-code'));
  const flow = JSON.stringify({ serverInfoToken: 'legacy-token' });
  env.localStorage.map.set(FLOW_KEY, flow);

  assert.equal(env.localStorage.getItem(KEY), JSON.stringify('legacy-token'));
  assert.equal(env.localStorage.getItem(QQ_KEY), JSON.stringify('legacy-code'));
  assert.equal(env.localStorage.getItem(FLOW_KEY), flow);
});

test('token-shim：写入同步回属性并写穿透共享，登出/清理同时清掉 QQ 属性', async () => {
  const env = installEnv();
  await import('../../extension/src/token-shim.js?case=write');

  env.localStorage.setItem(QQ_KEY, JSON.stringify(QQ_CODE));
  assert.equal(env.documentElement.getAttribute(QQ_ATTR), QQ_CODE);
  assert.equal(env.localStorage.map.get(QQ_KEY), JSON.stringify(QQ_CODE));

  env.localStorage.setItem(KEY, JSON.stringify('tab-token'));
  assert.equal(env.documentElement.getAttribute(TOKEN_ATTR), 'tab-token');
  assert.equal(env.localStorage.map.get(KEY), JSON.stringify('tab-token'));

  // sessionStorage 不受拦截
  env.sessionStorage.setItem(KEY, JSON.stringify('sess-token'));
  assert.equal(env.documentElement.getAttribute(TOKEN_ATTR), 'tab-token');

  // 游戏登出写 null → 清属性
  env.localStorage.setItem(QQ_KEY, 'null');
  assert.equal(env.documentElement.hasAttribute(QQ_ATTR), false);
  env.localStorage.setItem(QQ_KEY, JSON.stringify(QQ_CODE));
  env.localStorage.setItem(KEY, null);
  assert.equal(env.documentElement.hasAttribute(TOKEN_ATTR), false);
  assert.equal(env.documentElement.hasAttribute(QQ_ATTR), false);

  // removeItem：清 QQ key 只清 QQ 属性；清 token key 两个属性都清
  env.localStorage.setItem(KEY, JSON.stringify('tab-token'));
  env.localStorage.setItem(QQ_KEY, JSON.stringify(QQ_CODE));
  env.localStorage.removeItem(QQ_KEY);
  assert.equal(env.documentElement.hasAttribute(QQ_ATTR), false);
  assert.equal(env.documentElement.getAttribute(TOKEN_ATTR), 'tab-token');
  env.localStorage.setItem(QQ_KEY, JSON.stringify(QQ_CODE));
  env.localStorage.removeItem(KEY);
  assert.equal(env.documentElement.hasAttribute(TOKEN_ATTR), false);
  assert.equal(env.documentElement.hasAttribute(QQ_ATTR), false);

  // clear：属性与共享存储一起清空
  env.localStorage.setItem(KEY, JSON.stringify('tab-token'));
  env.localStorage.setItem(QQ_KEY, JSON.stringify(QQ_CODE));
  env.localStorage.clear();
  assert.equal(env.localStorage.map.size, 0);
  assert.equal(env.documentElement.hasAttribute(TOKEN_ATTR), false);
  assert.equal(env.documentElement.hasAttribute(QQ_ATTR), false);
});
