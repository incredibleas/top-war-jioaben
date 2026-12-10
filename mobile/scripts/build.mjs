// 默认按目标通道重建扩展产物，再同步壳资产并打包移动 bridge。
// --body-profile=custom-main 在独立目录构建 release 壳和签名正文，不写扩展产物或 manifest。
// dev 调试包内置正文；snapshot/release 的正文从 OSS 下载并验签。
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UPDATE_PUBKEY_SPKI } from '../../extension/src/core/update-keys.js';
import {
  CUSTOM_BODY,
  CUSTOM_BODY_BASE,
  CUSTOM_BODY_VERSION,
  customBodyRequested,
  loadCustomBodyPublicKey,
  requireCustomBodyRelease,
  signCustomBody,
} from './custom-body.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(here, '..');
const repoRoot = resolve(mobileRoot, '..');
const distDir = resolve(repoRoot, 'extension', 'dist');
const defaultAssets = resolve(mobileRoot, 'android', 'app', 'src', 'main', 'assets', 'pcc');
const customBody = customBodyRequested(process.argv.slice(2));
const profileDir = resolve(mobileRoot, 'out', 'body', CUSTOM_BODY);
const outDir = customBody ? resolve(profileDir, 'assets', 'pcc') : defaultAssets;

/** @type {string[]} 从 extension/dist 原样同步的壳产物（page-boot 在 App 内不需要；远程体仅 dev 通道带） */
const SHELL_ARTIFACTS = ['anti-throttle.js', 'shell.js'];

/**
 * 读取 --name=value 形式的构建参数。
 * @param {string} name 参数名（不含 --）
 * @returns {string|undefined} 未提供时返回 undefined
 */
function argVal(name) {
  const p = process.argv.find((a) => a.startsWith(`--${name}=`));
  return p === undefined ? undefined : p.slice(2 + name.length + 1);
}

/**
 * 读扩展本次构建的通道 / 升级基址 / 版本。
 * esbuild.config.mjs 的 --print-update-config 是纯读取模式：不写盘、不构建，只回一行 JSON。
 * @param {'dev'|'snapshot'|'release'} channel 目标通道
 * @returns {{version:string, channel:string, ossBase:string, pubkeyConfigured:boolean}}
 */
function extensionConfig(channel) {
  const r = spawnSync(
    process.execPath,
    ['esbuild.config.mjs', '--print-update-config', `--channel=${channel}`],
    { cwd: repoRoot, encoding: 'utf8' },
  );
  if (r.status !== 0) {
    throw new Error(`读取扩展构建配置失败：${r.stderr || r.stdout || 'unknown error'}`);
  }
  const line = String(r.stdout || '')
    .trim()
    .split('\n')
    .pop();
  try {
    return JSON.parse(line);
  } catch (e) {
    throw new Error(`无法解析扩展构建配置输出：${line}`, { cause: e });
  }
}

/**
 * 解析 esbuild 模块：优先本工程 node_modules，缺失时回落到仓库根的（根已有 esbuild 即可跑通）。
 * @returns {Promise<typeof import('esbuild')>}
 */
async function loadEsbuild() {
  try {
    return await import('esbuild');
  } catch {
    // 本工程未 npm install：复用根 devDependencies 的 esbuild，避免为一次打包装第二份
    return createRequire(resolve(repoRoot, 'package.json'))('esbuild');
  }
}

/** @type {'dev'|'snapshot'|'release'} 手机壳目标通道（缺省 dev，与扩展一致） */
const channel = (function pickChannel() {
  const c = String(argVal('channel') ?? (customBody ? 'release' : 'dev')).trim();
  if (c !== 'dev' && c !== 'snapshot' && c !== 'release') {
    console.error(`[mobile] --channel 只认 dev / snapshot / release，收到「${c}」`);
    process.exit(1);
  }
  return c;
})();

if (customBody) requireCustomBodyRelease(repoRoot, channel);
const body = customBody
  ? { version: CUSTOM_BODY_VERSION, ossBase: CUSTOM_BODY_BASE }
  : extensionConfig(channel);
const { version } = body;
const ossBase = channel === 'dev' ? '' : String(body.ossBase || '').trim();
const publicKey = customBody ? loadCustomBodyPublicKey(repoRoot) : UPDATE_PUBKEY_SPKI;
const APK_CHANNEL = 'custom-main';
const APK_BASE =
  'https://czc-topwar-jiaoben-update.oss-cn-hangzhou.aliyuncs.com/mobile/android/custom/main/';

if (channel !== 'dev' && ossBase && !publicKey) {
  console.error(
    '[mobile] 远程升级通道缺验签公钥：先跑 node scripts/gen-update-sign-key.mjs' +
      '（公钥写进 extension/src/core/update-keys.js 后随壳分发）。',
  );
  process.exit(1);
}
if (channel !== 'dev' && !ossBase) {
  console.error(
    `[mobile] 扩展侧 ${channel} 通道未配升级基址（esbuild.config.mjs 的 UPDATE_BASES），无法启用远程升级。`,
  );
  process.exit(1);
}

/**
 * 按目标通道重建扩展产物（单一命令链的一部分）。
 * 不信任「现有 dist 恰好是目标通道」：NS（postMessage 命名空间/存储前缀）由 __PCC_CHANNEL__ 派生，
 * 错配时壳发的消息无人应答，功能整片静默失效——宁可多跑几秒 esbuild。
 * @param {'dev'|'snapshot'|'release'} ch 目标通道
 */
function buildExtension(ch) {
  const args = ['esbuild.config.mjs', `--channel=${ch}`];
  if (ch !== 'dev') args.push('--release');
  const r = spawnSync(process.execPath, args, {
    cwd: repoRoot,
    stdio: 'inherit',
    env: Object.assign({}, process.env),
  });
  if (r.status !== 0) {
    console.error(`[mobile] 扩展 ${ch} 通道构建失败（见上方输出）`);
    process.exit(1);
  }
}

if (!customBody) {
  buildExtension(channel);
  const missing = SHELL_ARTIFACTS.filter((f) => !existsSync(resolve(distDir, f)));
  if (missing.length > 0) {
    console.error(`[mobile] 扩展构建后仍缺产物：${missing.join(', ')}`);
    process.exit(1);
  }
}

mkdirSync(outDir, { recursive: true });

const esbuild = await loadEsbuild();
const common = {
  bundle: true,
  format: 'iife',
  target: ['chrome110'],
  sourcemap: false,
  legalComments: 'eof',
  logLevel: 'info',
  // 同一组 release 常量用于移动 bridge、壳和正文，保留原有 postMessage 及业务存储命名空间。
  define: {
    __PCC_CHANNEL__: JSON.stringify(channel),
    __PCC_VERSION__: JSON.stringify(version),
    __OSS_BASE__: JSON.stringify(ossBase),
    ...(customBody ? { __UPDATE_PUBKEY__: JSON.stringify(publicKey) } : {}),
  },
};
await esbuild.build({
  ...common,
  entryPoints: [
    resolve(mobileRoot, 'js', 'bridge-mobile.js'),
    resolve(mobileRoot, 'js', 'mobile-ui.js'),
  ],
  outdir: outDir,
  define: {
    ...common.define,
    __PCC_MOBILE_CUSTOM_BODY__: JSON.stringify(customBody),
  },
});

if (customBody) {
  const srcDir = resolve(repoRoot, 'extension', 'src');
  const releaseBundle = {
    ...common,
    minify: true,
    legalComments: 'none',
    define: { ...common.define, __DEVTOOLS__: 'false' },
  };
  await esbuild.build({
    ...releaseBundle,
    entryPoints: SHELL_ARTIFACTS.map((file) => resolve(srcDir, file)),
    outdir: outDir,
  });
  copyFileSync(resolve(defaultAssets, 'warmup.html'), resolve(outDir, 'warmup.html'));

  const { outputFiles } = await esbuild.build({
    ...releaseBundle,
    entryPoints: [resolve(srcDir, 'remote.entry.js')],
    write: false,
  });
  const remote = outputFiles[0].text;
  const { file, json } = await signCustomBody(repoRoot, publicKey, remote);
  const ossOut = resolve(profileDir, 'oss');
  mkdirSync(ossOut, { recursive: true });
  writeFileSync(resolve(ossOut, file), remote);
  writeFileSync(resolve(ossOut, 'latest.json'), json);
  console.log(`[mobile] 已验签的正文待上传件 → ${ossOut}（${file} → latest.json）`);
} else {
  for (const file of SHELL_ARTIFACTS) {
    copyFileSync(resolve(distDir, file), resolve(outDir, file));
  }
}

// dev 调试包带本体作包内基线；snapshot/release 不带，并清掉旧构建残留的 remote.js，
// 免得 getAsset 读到过期基线（正式包的本体只能来自 OSS，且必过验签）
const baselineFile = resolve(outDir, 'remote.js');
if (channel === 'dev') {
  copyFileSync(resolve(distDir, 'remote.js'), baselineFile);
} else if (existsSync(baselineFile)) {
  rmSync(baselineFile, { force: true });
}

// build-info 仅记录公开构建事实，不记录任何密钥。
writeFileSync(
  resolve(outDir, 'build-info.json'),
  `${JSON.stringify(
    {
      version,
      // 兼容已有 build-info 消费者；APK 配置只存在于独立 apk 节点。
      channel,
      ossBase,
      pubkeyConfigured: !!publicKey,
      body: {
        channel,
        ossBase,
        pubkeyConfigured: !!publicKey,
        ...(customBody ? { profile: CUSTOM_BODY } : {}),
      },
      apk: {
        channel: APK_CHANNEL,
        base: APK_BASE,
      },
      builtAt: new Date().toISOString(),
    },
    null,
    2,
  )}\n`,
);

console.log(
  `[mobile] 资产就绪 → ${outDir}\n` +
    `         通道 ${channel} · 版本 ${version} · 远程升级 ${ossBase && publicKey ? `启用（${ossBase}）` : '未启用'}\n` +
    `         验签公钥 ${publicKey ? '已内置（ECDSA P-256）' : '未配置'}\n` +
    `         包内本体 ${channel === 'dev' ? '有（调试用）' : '无（启动时从 OSS 拉取）'}\n` +
    `         产物 ${SHELL_ARTIFACTS.concat('bridge-mobile.js', 'mobile-ui.js', 'build-info.json').join(', ')}`,
);
