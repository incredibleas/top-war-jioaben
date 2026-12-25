// page-boot 凭证预置单测：按 URL uid 从凭证库写 <html data-pcc-token / data-pcc-qqcode>，
// 覆盖 webgameqq code 命中/旧记录无 code/非 QQ/未命中/非法 uid/登录模式等分支。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOGIN_MODE_KEY } from '../../extension/src/core/constants.js';

const SESSION_UID_KEY = 'pocketcc.tabUid';
const TOKEN_ATTR = 'data-pcc-token';
const QQ_ATTR = 'data-pcc-qqcode';
const REPLAY_KEY = 'topwar_app_serverToken';
const SHARED_QQ_KEY = 'topwar_app_webgameqqCode';
const UID = '14179309129759';
const QQ_CODE = JSON.stringify({ access_token: 'AT1234567890123456', openid: 'OID123', ret: 0 });

/**
 * 搭最小 DOM/chrome 桩并执行 page-boot（定时器置空避免脚本注入分支），返回观察面。
 * @param {{doc?: object, href?: string, session?: Map<string,string>, store?: Map<string,string>}} opt
 * @returns {Promise<{attrs: Map<string,string>, store: Map<string,string>, session: Map<string,string>}>}
 */
async function bootEnv(opt) {
  const o = opt || {};
  const attrs = new Map([
    ['data-pcc-shim', '1'],
    ['data-pcc-at', '1'],
    ['data-pcc-shell', '1'],
  ]);
  const store = o.store || new Map();
  const session = o.session || new Map();
  const documentElement = {
    hasAttribute: (k) => attrs.has(k),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    setAttribute: (k, v) => attrs.set(k, String(v)),
    removeAttribute: (k) => attrs.delete(k),
  };
  const href = o.href || `https://warh5.rivergame.net/webgame/index.html?uid=${UID}`;
  const loc = new URL(href);
  const location = { search: loc.search, href };
  globalThis.window = {
    __pccPageBootInited: false,
    location,
    addEventListener() {},
  };
  globalThis.document = {
    documentElement,
    readyState: 'complete',
    addEventListener() {},
  };
  globalThis.location = location;
  globalThis.history = { state: null, replaceState() {} };
  globalThis.sessionStorage = {
    getItem: (k) => (session.has(k) ? session.get(k) : null),
    setItem: (k, v) => session.set(k, String(v)),
    removeItem: (k) => session.delete(k),
  };
  globalThis.localStorage = {
    get length() {
      return store.size;
    },
    key: (i) => [...store.keys()][i] ?? null,
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  globalThis.chrome = {
    storage: { local: { get: (key, cb) => cb({ [key]: o.doc }) } },
    runtime: { getURL: (p) => `chrome-extension://test/${p}`, sendMessage() {} },
  };
  const realSetTimeout = globalThis.setTimeout;
  try {
    globalThis.setTimeout = () => ({ unref() {} });
    await import(`../../extension/src/page-boot.js?case=${Math.random()}`);
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
  return { attrs, store, session };
}

test('page-boot：webgameqq 命中带 code，写 token/qq 属性且不写共享 QQ key，清旧凭证键', async () => {
  const store = new Map([
    ['topwar_app_loginFlowArgs', '{"serverInfoToken":"old"}'],
    ['topwar_web_serverToken', '"old"'],
    [SHARED_QQ_KEY, '"legacy-code"'],
  ]);
  const env = await bootEnv({
    doc: {
      v: 2,
      entries: {
        [UID]: { serverInfoToken: 'TAB_TOKEN', platform: 'webgameqq', webgameqqCode: QQ_CODE },
      },
    },
    store,
  });
  assert.equal(env.attrs.get(TOKEN_ATTR), 'TAB_TOKEN');
  assert.equal(env.attrs.get(QQ_ATTR), QQ_CODE);
  assert.equal(env.store.get(REPLAY_KEY), JSON.stringify('TAB_TOKEN'));
  assert.equal(env.session.get(SESSION_UID_KEY), UID);
  assert.equal(env.store.has('topwar_app_loginFlowArgs'), false);
  assert.equal(env.store.has('topwar_web_serverToken'), false);
  assert.equal(env.store.get(SHARED_QQ_KEY), '"legacy-code"', 'page-boot 不写也不删共享 QQ key');
});

test('page-boot：webgameqq 旧记录无 code 时不设 QQ 属性（共享键透传兜底）', async () => {
  const env = await bootEnv({
    doc: {
      v: 2,
      entries: { [UID]: { serverInfoToken: 'TAB_TOKEN', platform: 'webgameqq' } },
    },
  });
  assert.equal(env.attrs.get(TOKEN_ATTR), 'TAB_TOKEN');
  assert.equal(env.attrs.has(QQ_ATTR), false);
});

test('page-boot：非 webgameqq 账号把 QQ 属性显式置空（隔离共享旧 code）', async () => {
  const env = await bootEnv({
    doc: {
      v: 2,
      entries: {
        [UID]: { serverInfoToken: 'WEB_TOKEN', platform: 'webgame', webgameqqCode: QQ_CODE },
      },
    },
  });
  assert.equal(env.attrs.get(TOKEN_ATTR), 'WEB_TOKEN');
  assert.equal(env.attrs.get(QQ_ATTR), '');
});

test('page-boot：uid 未命中时置空属性并清旧 token 键', async () => {
  const store = new Map([
    [REPLAY_KEY, '"old"'],
    ['topwar_app_loginFlowArgs', '{"serverInfoToken":"old"}'],
    ['topwar_web_serverToken', '"old"'],
    [SHARED_QQ_KEY, '"legacy-code"'],
  ]);
  const env = await bootEnv({ doc: { v: 2, entries: {} }, store });
  assert.equal(env.attrs.get(TOKEN_ATTR), '');
  assert.equal(env.attrs.get(QQ_ATTR), '');
  assert.equal(env.store.has(REPLAY_KEY), false);
  assert.equal(env.store.has('topwar_app_loginFlowArgs'), false);
  assert.equal(env.store.has('topwar_web_serverToken'), false);
  assert.equal(env.store.get(SHARED_QQ_KEY), '"legacy-code"');
});

test('page-boot：非法 uid 按未命中清 token 并清标签记忆', async () => {
  const session = new Map([[SESSION_UID_KEY, UID]]);
  const env = await bootEnv({
    doc: {
      v: 2,
      entries: { [UID]: { serverInfoToken: 'TAB_TOKEN', platform: 'webgame' } },
    },
    href: 'https://warh5.rivergame.net/webgame/index.html?uid=abc',
    session,
  });
  assert.equal(env.attrs.get(TOKEN_ATTR), '');
  assert.equal(env.attrs.get(QQ_ATTR), '');
  assert.equal(env.session.has(SESSION_UID_KEY), false);
});

test('page-boot：登录模式不预置 token/code，属性显式空串并写会话标记', async () => {
  const store = new Map([[REPLAY_KEY, '"old-token"']]);
  const env = await bootEnv({
    doc: {
      v: 2,
      entries: {
        [UID]: { serverInfoToken: 'TAB_TOKEN', platform: 'webgameqq', webgameqqCode: QQ_CODE },
      },
    },
    href: `https://warh5.rivergame.net/webgame/index.html?pcc_login=1&uid=${UID}`,
    store,
  });
  assert.equal(env.attrs.get(TOKEN_ATTR), '');
  assert.equal(env.attrs.get(QQ_ATTR), '');
  assert.equal(env.session.get(LOGIN_MODE_KEY), '1');
  assert.equal(env.store.get(REPLAY_KEY), '"old-token"', '登录模式不预置也不清共享存储');
});
