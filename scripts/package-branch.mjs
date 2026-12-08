// 按当前 Git 分支生成固定位置的本地交付包。
import { existsSync } from 'node:fs';
import { readFile, writeFile, rm, mkdir, readdir, stat, rename } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  verify,
} from 'node:crypto';
import { fileURLToPath } from 'node:url';

const worktreeRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const node = process.execPath;

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd || worktreeRoot,
    encoding: options.capture ? 'utf8' : undefined,
    stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });
  if (result.status !== 0) {
    if (options.capture && result.stderr) process.stderr.write(result.stderr);
    throw new Error(`${command} 执行失败（exit ${result.status ?? 'unknown'}）`);
  }
  return options.capture ? String(result.stdout || '').trim() : '';
}

function git(args) {
  return run('git', args, { capture: true });
}

function extensionId(publicKeyDer) {
  return createHash('sha256')
    .update(publicKeyDer)
    .digest()
    .subarray(0, 16)
    .toString('hex')
    .replace(/[0-9a-f]/g, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)));
}

const branch = git(['branch', '--show-current']);
const commonGitDir = resolve(worktreeRoot, git(['rev-parse', '--git-common-dir']));
const primaryRoot = dirname(commonGitDir);
const rules = {
  dev: { channel: 'release', releaseDir: 'dev', name: '口袋控制中心（dev）' },
  dev2: { channel: 'release', releaseDir: 'current', name: '口袋控制中心（dev2）' },
  main: { channel: 'release', releaseDir: 'main', name: '口袋控制中心' },
};
const rule = rules[branch];
if (!rule) {
  throw new Error(`当前分支“${branch || 'detached HEAD'}”不允许打包，只支持 dev、dev2、main`);
}

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--init-key')) {
  throw new Error(`未知参数：${args.join(' ')}`);
}
const keyPath = join(dirname(primaryRoot), 'keys', `pocketcc-${branch}.pem`);
if (args[0] === '--init-key') {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  await mkdir(dirname(keyPath), { recursive: true });
  try {
    await writeFile(keyPath, privateKey, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error?.code === 'EEXIST') {
      throw new Error(`密钥已存在，拒绝覆盖：${keyPath}`, { cause: error });
    }
    throw error;
  }
  console.log(`[package-branch] 已生成私钥：${keyPath}`);
  console.log(`[package-branch] 扩展 ID：${extensionId(publicKey)}`);
  process.exit(0);
}

if (process.platform !== 'win32') {
  throw new Error('当前 ZIP 与 CRX 生成流程仅支持 Windows');
}

let privateKeyPem;
try {
  privateKeyPem = await readFile(keyPath, 'utf8');
} catch (error) {
  if (error?.code === 'ENOENT') {
    throw new Error(`缺少分支私钥：${keyPath}；请先运行 package-branch.mjs --init-key`, {
      cause: error,
    });
  }
  throw error;
}
if (!privateKeyPem.includes('-----BEGIN PRIVATE KEY-----')) {
  throw new Error(`分支私钥不是 PKCS#8 PEM：${keyPath}`);
}
const privateKey = createPrivateKey(privateKeyPem);
if (
  privateKey.asymmetricKeyType !== 'rsa' ||
  privateKey.asymmetricKeyDetails?.modulusLength !== 2048
) {
  throw new Error(`分支私钥必须是 RSA2048：${keyPath}`);
}
const publicKey = createPublicKey(privateKey);
const publicKeyDer = publicKey.export({ type: 'spki', format: 'der' });
const manifestKey = publicKeyDer.toString('base64');
const expectedId = extensionId(publicKeyDer);
const sourceManifest = JSON.parse(
  await readFile(join(worktreeRoot, 'extension', 'manifest.json'), 'utf8'),
);
if (sourceManifest.key !== manifestKey) {
  throw new Error(
    `源码 extension/manifest.json.key 与 ${keyPath} 不匹配（私钥对应扩展 ID：${expectedId}）`,
  );
}

function findChromium() {
  const override = process.env.POCKETCC_CHROME;
  const candidates = override
    ? [override]
    : [
        join(process.env.PROGRAMFILES || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(
          process.env['PROGRAMFILES(X86)'] || '',
          'Google',
          'Chrome',
          'Application',
          'chrome.exe',
        ),
        join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(process.env.PROGRAMFILES || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        join(
          process.env['PROGRAMFILES(X86)'] || '',
          'Microsoft',
          'Edge',
          'Application',
          'msedge.exe',
        ),
        join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        join(process.env.PROGRAMFILES || '', 'Chromium', 'Application', 'chrome.exe'),
        join(process.env.LOCALAPPDATA || '', 'Chromium', 'Application', 'chrome.exe'),
      ];
  for (const candidate of candidates) {
    if (!candidate || !existsSync(candidate)) continue;
    const probe = spawnSync(candidate, ['--version'], { stdio: 'ignore' });
    if (probe.status === 0) return candidate;
  }
  if (override) throw new Error(`POCKETCC_CHROME 指向的浏览器不可用：${override}`);
  throw new Error('未找到可用的 Chrome、Edge 或 Chromium；可通过 POCKETCC_CHROME 指定');
}

const chromium = findChromium();
const releaseDir = join(primaryRoot, 'release', rule.releaseDir);
const unpackedDir = join(releaseDir, 'unpacked');
const zipPath = join(releaseDir, 'pocketcc-extension.zip');
const crxPath = join(releaseDir, 'pocketcc-extension.crx');
const generatedCrxPath = `${unpackedDir}.crx`;

console.log(`[package-branch] 分支：${branch}`);
console.log(`[package-branch] 发布目录：${releaseDir}`);
await rm(releaseDir, { recursive: true, force: true });
await mkdir(releaseDir, { recursive: true });

run(node, [
  join(worktreeRoot, 'scripts', 'package-release.mjs'),
  `--channel=${rule.channel}`,
  `--out-dir=${unpackedDir}`,
  `--package-name=${rule.name}`,
  `--manifest-key=${manifestKey}`,
  '--oss-base=',
]);

const escapedSource = join(unpackedDir, '*').replace(/'/g, "''");
const escapedZip = zipPath.replace(/'/g, "''");
run('powershell.exe', [
  '-NoProfile',
  '-ExecutionPolicy',
  'Bypass',
  '-Command',
  `Compress-Archive -Path '${escapedSource}' -DestinationPath '${escapedZip}' -CompressionLevel Optimal -Force`,
]);
run(chromium, [
  `--pack-extension=${unpackedDir}`,
  `--pack-extension-key=${keyPath}`,
  '--no-message-box',
]);
if (!existsSync(generatedCrxPath)) {
  throw new Error(`浏览器未生成预期 CRX：${generatedCrxPath}`);
}
await rename(generatedCrxPath, crxPath);

const manifest = JSON.parse(await readFile(join(unpackedDir, 'manifest.json'), 'utf8'));
const pkg = JSON.parse(await readFile(join(worktreeRoot, 'package.json'), 'utf8'));
if (manifest.name !== rule.name) {
  throw new Error(`插件名称错误：期望“${rule.name}”，实际“${manifest.name}”`);
}
if (manifest.version !== pkg.version) {
  throw new Error(`插件版本错误：期望 ${pkg.version}，实际 ${manifest.version}`);
}
if (manifest.manifest_version !== 3) throw new Error('manifest_version 必须为 3');
if (manifest.key !== manifestKey) throw new Error('产物 manifest.key 与分支私钥不匹配');
if ((await stat(zipPath)).size <= 0) throw new Error('ZIP 文件为空');
if ((await stat(crxPath)).size <= 0) throw new Error('CRX 文件为空');

async function collectFiles(dir, base = dir) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await collectFiles(path, base)));
    else files.push(relative(base, path).replace(/\\/g, '/'));
  }
  return files;
}
const files = await collectFiles(unpackedDir);
if (!files.includes('manifest.json') || !files.some((file) => file.startsWith('dist/'))) {
  throw new Error('unpacked 缺少 manifest.json 或 dist 文件');
}
if (
  files.some(
    (file) =>
      file.toLowerCase().endsWith('.pem') ||
      file.endsWith('.map') ||
      file.endsWith('build-info.json'),
  )
) {
  throw new Error('发布包包含 PEM、sourcemap 或构建临时文件');
}

function readVarint(buffer, cursor) {
  let value = 0;
  let shift = 0;
  while (cursor.offset < buffer.length && shift <= 49) {
    const byte = buffer[cursor.offset++];
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return value;
    shift += 7;
  }
  throw new Error('CRX3 protobuf varint 无效');
}

function parseProto(buffer) {
  const fields = new Map();
  const cursor = { offset: 0 };
  while (cursor.offset < buffer.length) {
    const tag = readVarint(buffer, cursor);
    const field = Math.floor(tag / 8);
    const wire = tag & 7;
    let value;
    if (wire === 0) value = readVarint(buffer, cursor);
    else if (wire === 1) {
      value = buffer.subarray(cursor.offset, cursor.offset + 8);
      cursor.offset += 8;
    } else if (wire === 2) {
      const length = readVarint(buffer, cursor);
      value = buffer.subarray(cursor.offset, cursor.offset + length);
      cursor.offset += length;
    } else if (wire === 5) {
      value = buffer.subarray(cursor.offset, cursor.offset + 4);
      cursor.offset += 4;
    } else {
      throw new Error(`CRX3 protobuf wire type 不受支持：${wire}`);
    }
    if (cursor.offset > buffer.length) throw new Error('CRX3 protobuf 字段越界');
    const values = fields.get(field) || [];
    values.push(value);
    fields.set(field, values);
  }
  return fields;
}

const crx = await readFile(crxPath);
if (crx.length < 12 || crx.subarray(0, 4).toString('ascii') !== 'Cr24') {
  throw new Error('CRX magic 不是 Cr24');
}
if (crx.readUInt32LE(4) !== 3) throw new Error('CRX 版本不是 3');
const headerSize = crx.readUInt32LE(8);
if (headerSize <= 0 || 12 + headerSize >= crx.length) throw new Error('CRX3 header 长度无效');
const header = parseProto(crx.subarray(12, 12 + headerSize));
const signedHeaderData = header.get(10000)?.[0];
if (!signedHeaderData) throw new Error('CRX3 缺少 signed_header_data');
const rsaProofs = (header.get(2) || []).map(parseProto);
const proof = rsaProofs.find((item) => item.get(1)?.[0]?.equals(publicKeyDer));
if (!proof) throw new Error('CRX3 未包含分支私钥对应的 RSA 公钥');
const signature = proof.get(2)?.[0];
if (!signature) throw new Error('CRX3 RSA proof 缺少签名');
const signedData = parseProto(signedHeaderData);
const crxId = signedData.get(1)?.[0];
const expectedCrxId = createHash('sha256').update(publicKeyDer).digest().subarray(0, 16);
if (!crxId?.equals(expectedCrxId)) throw new Error('CRX3 SignedData.crx_id 与 RSA 公钥不匹配');
const signedSize = Buffer.alloc(4);
signedSize.writeUInt32LE(signedHeaderData.length);
const signedPayload = Buffer.concat([
  Buffer.from('CRX3 SignedData\0', 'ascii'),
  signedSize,
  signedHeaderData,
  crx.subarray(12 + headerSize),
]);
if (!verify('sha256', signedPayload, publicKey, signature)) {
  throw new Error('CRX3 SHA256-RSA 签名验证失败');
}
if (extensionId(publicKeyDer) !== expectedId) throw new Error('CRX3 扩展 ID 校验失败');

console.log('[package-branch] 扩展产物校验通过，开始构建固定身份 Release APK');
run(node, [
  join(worktreeRoot, 'mobile', 'scripts', 'build-apk.mjs'),
  `--channel=${rule.channel}`,
  '--variant=release',
]);
const apkPath = join(worktreeRoot, 'mobile', 'out', 'android', branch, 'pocketcc.apk');
if (!existsSync(apkPath) || (await stat(apkPath)).size <= 0) {
  throw new Error(`APK 构建未生成预期产物：${apkPath}`);
}
console.log(`[package-branch] APK 分支闸门：${branch === 'main' ? '生成 custom-main 待上传件' : '仅本地 APK'}`);
console.log(`[package-branch] APK：${apkPath}`);

console.log(`[package-branch] 插件名称：${manifest.name}`);
console.log(`[package-branch] 扩展 ID：${expectedId}`);
console.log(`[package-branch] 浏览器加载目录：${unpackedDir}`);
console.log(`[package-branch] ZIP：${zipPath}`);
console.log(`[package-branch] CRX：${crxPath}`);
