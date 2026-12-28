import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign, webcrypto } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const BASE =
  'https://czc-topwar-jiaoben-update.oss-cn-hangzhou.aliyuncs.com/mobile/body/custom/main/';
const LEGACY_BASE = 'https://pocketcc.oss-cn-beijing.aliyuncs.com/extension/release/';
const CACHE = 'pccupd:bundle';
const CUSTOM_CACHE = `${CACHE}:mobile-custom-main`;
const CUSTOM_STATE = 'pccupd:state:mobile-custom-main';
const CUSTOM_PREF = 'pccupd:pref:mobile-custom-main';
const BUSINESS = 'pocketcc.u12.settings';
const KEYS = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const OTHER_KEYS = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

function record(ver, text, key = KEYS.privateKey) {
  const sha256 = createHash('sha256').update(text).digest('hex');
  const sig = sign('sha256', Buffer.from(`${ver}\n${sha256}`), {
    key,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64');
  return { ver, text, sha256, sig };
}

async function compile(custom, key) {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('../../mobile/js/bridge-mobile.js', import.meta.url))],
    bundle: true,
    write: false,
    format: 'iife',
    define: {
      __PCC_CHANNEL__: '"release"',
      __OSS_BASE__: JSON.stringify(custom ? BASE : LEGACY_BASE),
      __UPDATE_PUBKEY__: JSON.stringify(
        key.export({ type: 'spki', format: 'der' }).toString('base64'),
      ),
      ...(custom ? { __PCC_MOBILE_CUSTOM_BODY__: 'true' } : {}),
    },
  });
  return outputFiles[0].text;
}

const customCode = await compile(true, KEYS.publicKey);
const rotatedCode = await compile(true, OTHER_KEYS.publicKey);
const legacyCode = await compile(false, KEYS.publicKey);

function start(code, data, respond = () => [false, 'offline']) {
  const urls = [];
  const pending = new Map();
  let seq = 0;
  let listener;
  let done;
  let abortWrite = false;
  const prefetch = new Promise((resolve) => {
    done = resolve;
  });
  const request = (action) => {
    const req = {};
    queueMicrotask(() => {
      req.result = action();
      req.onsuccess?.();
    });
    return req;
  };
  const db = {
    transaction() {
      const tx = {
        objectStore: () => ({
          transaction: tx,
          get: (key) => request(() => structuredClone(data.get(key))),
          put: (value, key) =>
            request(() => {
              if (key === CUSTOM_CACHE && abortWrite) {
                tx.error = new Error('transaction aborted');
                queueMicrotask(() => tx.onabort?.());
                return;
              }
              data.set(key, structuredClone(value));
              queueMicrotask(() => tx.oncomplete?.());
            }),
          delete: (key) => request(() => data.delete(key)),
        }),
      };
      return tx;
    },
  };
  const window = {
    addEventListener: (_, fn) => {
      listener = fn;
    },
    postMessage(msg) {
      assert.equal(msg.__ns, 'pocketcc');
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    },
    __pccNative: {
      getAsset: (name) =>
        name === 'remote.js' ? 'unexpected baseline' : '{"version":"1.2.0","channel":"release"}',
      httpGet(url, id) {
        urls.push(url);
        const [ok, text] = respond(url);
        queueMicrotask(() => window.__pccHttpDone(id, ok, text));
      },
      perfMark: (event) => {
        if (event === 'prefetch:done') done();
      },
    },
  };
  runInNewContext(code, {
    window,
    indexedDB: { open: () => request(() => db), databases: async () => [] },
    setTimeout,
    clearTimeout,
    setInterval: () => {},
    console: { info() {}, warn() {} },
    crypto: webcrypto,
    atob,
    TextEncoder,
  });
  return {
    urls,
    prefetch,
    abortCacheWrites: () => {
      abortWrite = true;
    },
    send: (op, args = {}) =>
      new Promise((resolve) => {
        const id = `test${++seq}`;
        pending.set(id, resolve);
        listener({
          source: window,
          data: { __ns: 'pocketcc', dir: 'main->bridge', id, op, ...args },
        });
      }),
  };
}

const old = { ver: '9.0.0', text: 'old Beijing bundle' };
const v1 = record('1.2.3', 'signed body 第一版');
const v2 = record('1.2.4', 'signed body 第二版');
const fileFor = ({ ver, sha256 }) => `pocketcc-remote-${ver}-${sha256.slice(0, 8)}.js`;
const manifestFor = ({ ver, sha256, sig }, file = fileFor({ ver, sha256 })) =>
  JSON.stringify({ latest: ver, file, sha256, sig });
const bundle = (page) => page.send('update-bundle', { prefer: 'ready' });

function existingData() {
  return new Map([
    [CACHE, old],
    ['pccupd:state', { failCount: 8 }],
    ['pccupd:pref', { autoCheck: false }],
    [BUSINESS, { enabled: true }],
  ]);
}

test('杭州正文首次下载；通信用 release，状态与旧缓存分离，清除正文不清业务', async () => {
  const data = existingData();
  const page = start(customCode, data, (url) => [
    true,
    url.includes('latest.json') ? manifestFor(v1) : v1.text,
  ]);
  assert.equal((await bundle(page)).result.text, v1.text);
  await page.prefetch;
  assert.equal(page.urls.length, 2);
  assert.match(page.urls[0].slice(BASE.length), /^latest\.json\?_t=\d+$/);
  assert.equal(page.urls[1], BASE + fileFor(v1));
  assert.equal(data.get(CUSTOM_CACHE).sig, v1.sig);
  assert.equal('failCount' in data.get(CUSTOM_STATE), false);
  const restarted = start(customCode, data);
  assert.equal((await bundle(restarted)).result.text, v1.text);
  await restarted.prefetch;
  assert.equal(restarted.urls.length, 1);
  assert.deepEqual((await page.send('get', { key: BUSINESS })).result, { enabled: true });
  await page.send('update-cmd', { cmd: 'auto', value: true });
  assert.equal(data.get(CUSTOM_PREF).autoCheck, true);
  await page.send('update-cmd', { cmd: 'clear' });
  assert.equal(data.has(CUSTOM_CACHE), false);
  assert.deepEqual(data.get(CACHE), old);
  assert.deepEqual(data.get('pccupd:state'), { failCount: 8 });
  assert.deepEqual(data.get('pccupd:pref'), { autoCheck: false });
  assert.deepEqual(data.get(BUSINESS), { enabled: true });
});

test('冷启动并发取包只交付复验过的缓存；离线、验签失败或写入中止不替换原缓存', async () => {
  const data = new Map([[CUSTOM_CACHE, v1]]);
  const offline = start(customCode, data);
  const results = await Promise.all([bundle(offline), bundle(offline)]);
  for (const res of results) assert.equal(res.result.text, v1.text);
  await offline.prefetch;
  assert.equal(offline.urls.length, 1);

  const online = start(customCode, data, (url) => [
    true,
    url.includes('latest.json') ? manifestFor(v2) : `${v2.text}!`,
  ]);
  await online.prefetch;
  assert.equal((await online.send('update-cmd', { cmd: 'state' })).result.reason, 'sha-mismatch');
  assert.equal((await bundle(online)).result.text, v1.text);

  const abort = start(customCode, data, (url) => [
    true,
    url.includes('latest.json') ? manifestFor(v2) : v2.text,
  ]);
  abort.abortCacheWrites();
  await abort.prefetch;
  assert.equal(
    (await abort.send('update-cmd', { cmd: 'state' })).result.lastErr,
    'transaction aborted',
  );
  assert.equal((await bundle(abort)).result.text, v1.text);
  assert.deepEqual(data.get(CUSTOM_CACHE), v1);
});

test('冷启动不交付错钥、篡改、缺签、旧通道缓存或包内正文', async () => {
  for (const [code, value] of [
    [rotatedCode, v1],
    [customCode, { ...v1, text: 'tampered' }],
    [customCode, { ...v1, sig: '' }],
    [customCode, undefined],
  ]) {
    const data = existingData();
    if (value) data.set(CUSTOM_CACHE, value);
    const page = start(code, data);
    assert.equal((await bundle(page)).error, 'remote bundle unavailable');
    assert.match(
      (await page.send('update-bundle', { prefer: 'baseline' })).error,
      /no packaged bundle/,
    );
    await page.prefetch;
    assert.equal(page.urls.length, 1);
  }
});

test('清单声明的正文文件名必须与版本和完整性标记匹配；未定义编译常量时保留旧缓存行为', async () => {
  const data = existingData();
  const wrong = start(customCode, data, () => [
    true,
    manifestFor(v1, 'pocketcc-remote-1.2.3-deadbeef.js'),
  ]);
  assert.equal((await bundle(wrong)).error, 'remote bundle unavailable');
  assert.equal(wrong.urls.length, 1);
  const legacy = start(legacyCode, data);
  assert.equal((await bundle(legacy)).result.text, old.text);
  await legacy.prefetch;
  assert.equal(legacy.urls.length, 1);
  assert.ok(legacy.urls[0].startsWith(LEGACY_BASE));
});
