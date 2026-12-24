// auto-login 登录模式下的 QQ code 捕获回归（真机实证 2026-12-24）：
// 登录模式(pcc_login=1)首次 QQ 登录成功后，网页重开走免密回放时 ServerList 卡 99% 弹 pubilc904，
// 根因是 LOGIN_MODE 提前 return 挡在 `if (param.code)` 之前，新鲜的 QQ code 从未写入 app_webgameqqCode。
// 纪律：LOGIN_MODE 只跳过「回放缓存 token」，不能跳过「存下新鲜 code」。
import { test } from 'node:test';
import assert from 'node:assert/strict';

/** @type {Function[]} storage.js 模块级只注册一次 message 监听，跨用例共享入口 */
const messageHandlers = [];
/** @type {((msg: object) => void)|null} 当前用例的 bridge 回执桩 */
let onPostMessage = null;

/**
 * 模拟 bridge 回执：让 storage.js 的 pending 请求拿到结果。
 * @param {object} msg 已发出的 main->bridge 请求
 * @param {*} result 回执结果
 */
function replyBridge(msg, result) {
  const event = {
    source: globalThis.window,
    data: { __ns: msg.__ns, dir: 'bridge->main', id: msg.id, result },
  };
  for (const h of messageHandlers) h(event);
}

/**
 * 构造无浏览器环境下的最小全局桩；window.location.search 决定 auto-login 的 LOGIN_MODE。
 * @param {{search?: string}} [opt]
 * @returns {{localStore: object, core: object}}
 */
function installEnv(opt) {
  const o = opt || {};
  const store = new Map();
  const localStore = {
    get(k) {
      const raw = store.get('topwar_' + k);
      return raw === undefined ? undefined : JSON.parse(raw);
    },
    set(k, v) {
      store.set('topwar_' + k, JSON.stringify(v));
    },
    del(k) {
      store.delete('topwar_' + k);
    },
  };
  const core = {
    saveServerToken() {},
    setServerListParam() {},
    setLoginParam() {},
    canUserLogout() {
      return false;
    },
    userLogout() {},
  };
  const search = o.search || '';
  globalThis.window = {
    location: { search, href: 'https://warh5.rivergame.net/webgame/index.html' + search },
    addEventListener(type, fn) {
      if (type === 'message') messageHandlers.push(fn);
    },
    confirm() {
      return false;
    },
    postMessage(msg) {
      if (onPostMessage) onPostMessage(msg);
    },
  };
  globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  globalThis.localStorage = { length: 0, key: () => null };
  globalThis.CryptoJS = {
    enc: {
      Base64: { parse: (t) => Buffer.from(t, 'base64') },
      Utf8: { stringify: (buf) => buf.toString('utf8') },
    },
  };
  globalThis.__require = (name) =>
    ({ PlatformCore: { instance: core }, LocalStorageUtils: localStore })[name] || null;
  return { localStore, core };
}

test('登录模式：新鲜 param.code 存入 app_webgameqqCode，且不回放缓存 token', async () => {
  const env = installEnv({ search: '?pcc_login=1' });
  env.localStore.set('app_serverToken', 'cached-token-must-not-replay');
  const mod = await import('../../extension/src/core/auto-login.js?case=login');
  mod.installAutoLogin();
  const code = JSON.stringify({ access_token: 'at', openid: 'oid', ret: 0 });
  const param = { code, platform: 'webgameqq' };
  env.core.setServerListParam(param);
  assert.equal(env.localStore.get('app_webgameqqCode'), code);
  assert.equal(param.token, undefined, '登录模式不得用缓存 token 覆写');
  assert.equal(param.platform, 'webgameqq');
});

test('正常标签回放：webgameqq token 自动补上缓存的 app_webgameqqCode', async () => {
  const env = installEnv({ search: '' });
  const token = Buffer.from('30201,webgameqq,acct,issued', 'utf8').toString('base64');
  const code = JSON.stringify({ access_token: 'at', openid: 'oid', ret: 0 });
  env.localStore.set('app_webgameqqCode', code);
  env.localStore.set('app_serverToken', token);
  const mod = await import('../../extension/src/core/auto-login.js?case=replay');
  mod.installAutoLogin();
  const param = {};
  env.core.setServerListParam(param);
  assert.equal(param.token, token);
  assert.equal(param.platform, 'webgameqq');
  assert.equal(param.code, code);
});

test('cred-refresh：QQ 登录带 webgameqqCode，非 QQ 新鲜登录清空旧 code', async () => {
  const env = installEnv({ search: '?pcc_login=1' });
  const sent = [];
  let replied = 0;
  onPostMessage = (msg) => {
    if (msg.op !== 'cred-refresh') return;
    sent.push(msg);
    replied++;
    replyBridge(msg, { changed: true, uid: '14179309129759', serverId: 4402 });
  };
  try {
    const mod = await import('../../extension/src/core/auto-login.js?case=cred-refresh');
    mod.installAutoLogin();
    const qqCode = JSON.stringify({ access_token: 'AT1234567890123456', openid: 'OID123', ret: 0 });
    const qqToken = Buffer.from('4402,webgameqq,acct,issued', 'utf8').toString('base64');
    env.core.setServerListParam({ code: qqCode, platform: 'webgameqq' });
    env.core.saveServerToken(qqToken);
    await mod.syncCredentialToken();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].token, qqToken);
    assert.equal(sent[0].qqCode, qqCode);

    const webToken = Buffer.from('4402,webgame,acct,issued', 'utf8').toString('base64');
    env.core.setServerListParam({ code: 'phone-sms-code-123456', platform: 'webgame' });
    env.core.saveServerToken(webToken);
    await mod.syncCredentialToken();
    assert.equal(sent.length, 2);
    assert.equal(sent[1].token, webToken);
    assert.equal('qqCode' in sent[1], false, '非 QQ 登录不得携带旧 QQ code');
    assert.equal(replied, 2);
  } finally {
    onPostMessage = null;
  }
});

test('cred-refresh：正常回放带上缓存 code， replay 读不到 code 时不携带旧快照', async () => {
  const env = installEnv({ search: '' });
  const token = Buffer.from('30201,webgameqq,acct,issued', 'utf8').toString('base64');
  const code = JSON.stringify({ access_token: 'AT1234567890123456', openid: 'OID123', ret: 0 });
  env.localStore.set('app_webgameqqCode', code);
  env.localStore.set('app_serverToken', token);
  const sent = [];
  onPostMessage = (msg) => {
    if (msg.op !== 'cred-refresh') return;
    sent.push(msg);
    replyBridge(msg, { changed: true, uid: '14179309129759', serverId: 4402 });
  };
  try {
    const mod = await import('../../extension/src/core/auto-login.js?case=replay-cred');
    mod.installAutoLogin();
    env.core.setServerListParam({});
    env.core.saveServerToken(token);
    await mod.syncCredentialToken();
    assert.equal(sent[0].qqCode, code);

    env.localStore.del('app_webgameqqCode');
    const param = {};
    env.core.setServerListParam(param);
    assert.equal(param.code, undefined);
    env.core.saveServerToken(token);
    await mod.syncCredentialToken();
    assert.equal('qqCode' in sent[1], false, '读不到 code 时不得残留上一账号的快照');
  } finally {
    onPostMessage = null;
  }
});
