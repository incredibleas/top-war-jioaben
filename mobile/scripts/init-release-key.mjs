// 初始化或验证三分支共用的仓库外 Android release 签名。
// 用法：node scripts/init-release-key.mjs

import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const keysDir = resolve(repoRoot, '..', 'keys');
const keystoreFile = resolve(keysDir, 'pocketcc-mobile.jks');
const propsFile = resolve(keysDir, 'pocketcc-mobile.properties');
const alias = 'pocketcc-mobile';

function fail(message) {
  console.error(`[key] ${message}`);
  process.exit(1);
}

function findKeytool() {
  const exe = process.platform === 'win32' ? 'keytool.exe' : 'keytool';
  const candidates = [];
  if (process.env.JAVA_HOME) candidates.push(resolve(process.env.JAVA_HOME, 'bin', exe));
  candidates.push('C:/Program Files/Android/Android Studio/jbr/bin/keytool.exe');
  for (const path of candidates) {
    if (existsSync(path)) return path;
  }
  const probe = spawnSync('keytool', ['-help'], { stdio: 'ignore', shell: true });
  return probe.status === 0 ? 'keytool' : null;
}

function readProperties(file) {
  return Object.fromEntries(
    readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line && !line.startsWith('#') && line.includes('='))
      .map((line) => {
        const index = line.indexOf('=');
        return [line.slice(0, index).trim(), line.slice(index + 1).trim()];
      }),
  );
}

function certificateSha256(keytool, storePassword, keyPassword) {
  const exported = spawnSync(
    keytool,
    [
      '-exportcert',
      '-keystore',
      keystoreFile,
      '-storepass',
      storePassword,
      '-alias',
      alias,
      '-keypass',
      keyPassword,
    ],
    { encoding: 'buffer', maxBuffer: 1024 * 1024 },
  );
  if (exported.status !== 0 || !exported.stdout?.length) {
    fail('固定 JKS、密码或 alias 验证失败。');
  }
  return createHash('sha256').update(exported.stdout).digest('hex').toUpperCase();
}

function formatFingerprint(hex) {
  return hex.match(/../g).join(':');
}

const keytool = findKeytool();
if (!keytool) fail('找不到 keytool：请设置 JAVA_HOME，或安装 Android Studio。');

const hasStore = existsSync(keystoreFile);
const hasProps = existsSync(propsFile);
if (hasStore || hasProps) {
  if (!hasStore || !hasProps) fail('签名材料不完整，拒绝生成或覆盖；请恢复缺失文件。');
  const props = readProperties(propsFile);
  const configuredStore = props.storeFile
    ? resolve(dirname(propsFile), props.storeFile)
    : '';
  if (configuredStore !== keystoreFile) fail(`storeFile 必须指向 ${keystoreFile}`);
  if (props.keyAlias !== alias) fail(`keyAlias 必须是 ${alias}`);
  if (!props.storePassword || !props.keyPassword) fail('properties 缺少签名密码。');
  const fingerprint = certificateSha256(keytool, props.storePassword, props.keyPassword);
  console.log(`[key] 固定签名材料验证通过：${keystoreFile}（alias ${alias}）`);
  console.log(`[key] 证书 SHA-256：${formatFingerprint(fingerprint)}`);
  process.exit(0);
}

const password = randomBytes(24).toString('base64url');
mkdirSync(keysDir, { recursive: true });
const generated = spawnSync(
  keytool,
  [
    '-genkeypair',
    '-v',
    '-keystore',
    keystoreFile,
    '-alias',
    alias,
    '-keyalg',
    'RSA',
    '-keysize',
    '2048',
    '-validity',
    '10000',
    '-storepass',
    password,
    '-keypass',
    password,
    '-dname',
    'CN=PocketCC, OU=Mobile, O=PocketCC, L=Hangzhou, ST=Zhejiang, C=CN',
  ],
  { stdio: 'inherit' },
);
if (generated.status !== 0) fail('keytool 生成失败。');

writeFileSync(
  propsFile,
  [
    '# PocketCC 三分支共用的仓库外 Android release 签名。',
    'storeFile=pocketcc-mobile.jks',
    `storePassword=${password}`,
    `keyAlias=${alias}`,
    `keyPassword=${password}`,
    '',
  ].join('\n'),
  { encoding: 'utf8', mode: 0o600, flag: 'wx' },
);
console.log(`[key] 已初始化固定签名：${keystoreFile}`);
console.log(`[key] 配置：${propsFile}`);
console.log(`[key] alias：${alias}`);
console.log(`[key] 证书 SHA-256：${formatFingerprint(certificateSha256(keytool, password, password))}`);
console.log('[key] 请离线备份两份文件，禁止提交或放入发布产物。');
