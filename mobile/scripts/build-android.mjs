// 手机 APK 一键出包：按正文通道构建资产，再用仓库外固定签名生成 release APK。
// APK 更新配置始终是 custom-main，与正文 dev/snapshot/release 配置相互独立。
// dev/dev2 只归档本地 APK；仅 main 额外生成摘要 .apk.bin 与 apk.json 待手动上传。
//
// 用法：node scripts/build-android.mjs [--channel=<dev|snapshot|release>] [--body-profile=custom-main] [--variant=release] [--gradle=<path>] [--notes=<更新说明>] [--offline]
// main 正式发布件固定使用 custom-main 正文；显式指定正文配置时仅生成独立本地 APK。
// 正文通道默认 release；禁止 debug 及签名缺失回退。
// offline：gradle 加 --offline，纯用 GRADLE_USER_HOME 缓存解析依赖（断网出包；新机器首次构建不要用）。
// 远程通道只靠内置的验签公钥（extension/src/core/update-keys.js）：APK 里不含任何签名密钥。
// 通道只在这里和 build.mjs 解析一次，gradle 侧不关心通道——资产已写好，同一 applicationId 覆盖安装。

import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CUSTOM_BODY, customBodyRequested } from './custom-body.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(here, '..');
const repoRoot = resolve(mobileRoot, '..');
const androidDir = resolve(mobileRoot, 'android');

/**
 * 读取 --name=value 形式的参数。
 * @param {string} name 参数名
 * @returns {string} 参数值（缺省为空串）
 */
function argVal(name) {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : '';
}

const localCustomBody = customBodyRequested(process.argv.slice(2));
const channel = argVal('channel') || 'release';
if (!['dev', 'snapshot', 'release'].includes(channel)) {
  console.error(`[mobile:android] 未知通道: ${channel}（可选 dev|snapshot|release）`);
  process.exit(1);
}
if (localCustomBody && channel !== 'release') {
  console.error('[apk] custom-main 正文仅支持 release 通道');
  process.exit(1);
}

const propsFile = resolve(repoRoot, '..', 'keys', 'pocketcc-mobile.properties');
const storeFile = resolve(repoRoot, '..', 'keys', 'pocketcc-mobile.jks');
const expectedApplicationId = 'com.incredibleas.pocketcc';
const expectedAlias = 'pocketcc-mobile';
const expectedCertSha256 = '1114a3615c4995179e6c21e64f063dcb3823a2cd8666c017863834a16a3b5d4b';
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

const explicitVariant = argVal('variant');
if (explicitVariant && explicitVariant !== 'release') {
  console.error('[apk] 自用 APK 只允许 release variant');
  process.exit(1);
}
const releaseAvailable = existsSync(propsFile) && existsSync(storeFile);
const variant = 'release';
if (!releaseAvailable) {
  console.error('[apk] 缺少仓库外固定签名：先运行 node scripts/init-release-key.mjs');
  process.exit(1);
}
const keyProps = readProperties(propsFile);
if (
  keyProps.keyAlias !== expectedAlias ||
  !keyProps.storePassword ||
  !keyProps.keyPassword ||
  resolve(dirname(propsFile), keyProps.storeFile || '') !== storeFile
) {
  console.error('[apk] 固定签名 properties 的路径、alias 或密码字段无效');
  process.exit(1);
}

const branchProbe = spawnSync('git', ['branch', '--show-current'], {
  cwd: repoRoot,
  encoding: 'utf8',
});
if (branchProbe.status !== 0) {
  console.error('[apk] 无法读取当前 Git 分支');
  process.exit(1);
}
const branch = String(branchProbe.stdout || '').trim();
if (!['dev', 'dev2', 'main'].includes(branch)) {
  console.error(`[apk] 当前分支 ${branch || '(detached)'} 不允许构建自用 APK`);
  process.exit(1);
}
if (localCustomBody && branch !== 'main') {
  console.error('[apk] custom-main 正文仅允许在 main 分支构建');
  process.exit(1);
}
const mainApk =
  branch === 'main'
    ? JSON.parse(readFileSync(resolve(mobileRoot, 'package.json'), 'utf8')).pccMainApk
    : null;
const pkg = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8'));
const publishApk = branch === 'main' && channel === 'release' && !localCustomBody;
const customBody = localCustomBody || publishApk;
const version = String(mainApk?.version ?? pkg.version ?? '');
const versionParts = version.split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : NaN));
if (
  versionParts.length > 3 ||
  versionParts.some((part) => !Number.isInteger(part) || part < 0 || part > 99)
) {
  console.error(`[apk] Android 版本必须包含 1–3 个 0..99 的数字段：${version}`);
  process.exit(1);
}
const [major, minor = 0, patch = 0] = versionParts;
const versionCode = major * 10000 + minor * 100 + patch;
const branchOut = resolve(mobileRoot, 'out', 'android', branch);
const outDir = localCustomBody ? resolve(branchOut, CUSTOM_BODY) : branchOut;

/**
 * 定位 gradle：显式参数 > GRADLE_HOME > PATH > 本机常见安装位（gradle-dist）。
 * 返回的 cmd 统一交给 shell 解释（Windows 下裸 `gradle` / `gradle.bat` 都能解析）。
 * @returns {{cmd:string}|null}
 */
function findGradle() {
  const explicit = argVal('gradle');
  if (explicit) return { cmd: `"${explicit}"` };
  const home = process.env.GRADLE_HOME;
  if (home) {
    const p = resolve(home, 'bin', process.platform === 'win32' ? 'gradle.bat' : 'gradle');
    if (existsSync(p)) return { cmd: `"${p}"` };
  }
  const probe = spawnSync('gradle', ['--version'], { stdio: 'ignore', shell: true });
  if (probe.status === 0) return { cmd: 'gradle' };
  // 常见手装位置：~/gradle-dist 或 ~/.gradle/manual 下的 gradle-<版本>。
  const distRoots = [resolve(homedir(), 'gradle-dist'), resolve(homedir(), '.gradle', 'manual')];
  for (const distRoot of distRoots) {
    if (!existsSync(distRoot)) continue;
    const versions = readdirSync(distRoot)
      .filter((d) => /^gradle-[\d.]+$/.test(d))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const v of versions) {
      const p = resolve(distRoot, v, 'bin', process.platform === 'win32' ? 'gradle.bat' : 'gradle');
      if (existsSync(p)) return { cmd: `"${p}"` };
    }
  }
  return null;
}

/**
 * 算文件 sha256（流式，APK 有十几 MB）。
 * @param {string} file 文件路径
 * @returns {Promise<string>}
 */
function sha256File(file) {
  return new Promise((resolveHash, reject) => {
    const h = createHash('sha256');
    createReadStream(file)
      .on('data', (chunk) => h.update(chunk))
      .on('end', () => resolveHash(h.digest('hex')))
      .on('error', reject);
  });
}

// ① 资产：交给 build.mjs；custom-main 只写独立的正文和壳资产目录。
const assetArgs = [resolve(here, 'build.mjs'), `--channel=${channel}`];
if (customBody) assetArgs.push(`--body-profile=${CUSTOM_BODY}`);
const asset = spawnSync(process.execPath, assetArgs, {
  cwd: mobileRoot,
  stdio: 'inherit',
  env: process.env,
});
if (asset.status !== 0) process.exit(asset.status || 1);

// ② gradle：JAVA_HOME 无效时依次探测常见 JDK 位置（Android Studio JBR / C:/opt/jdk / PATH java）
const gradle = findGradle();
if (!gradle) {
  console.error('[mobile:android] 找不到 gradle：用 --gradle=<path> 或设 GRADLE_HOME / PATH');
  process.exit(1);
}
const javaExe = process.platform === 'win32' ? 'java.exe' : 'java';

/**
 * 判断目录是否是可用 JDK/JRE 根（bin/java 存在）。
 * @param {string|undefined} home JAVA_HOME 候选
 * @returns {boolean}
 */
function isValidJavaHome(home) {
  return Boolean(home) && existsSync(resolve(home, 'bin', javaExe));
}

/**
 * 找一个可用 JAVA_HOME：环境变量 > 常见安装目录 > PATH 里的 java 反推。
 * @returns {string} 找不到时返回空串（交给 PATH）
 */
function findJdkHome() {
  if (isValidJavaHome(process.env.JAVA_HOME)) return process.env.JAVA_HOME;
  const roots = [
    'C:/Program Files/Android/Android Studio/jbr',
    'C:/opt/jdk',
    'C:/Program Files/Java',
    process.env.LOCALAPPDATA
      ? resolve(process.env.LOCALAPPDATA, 'Programs/Android Studio/jbr')
      : '',
  ];
  for (const root of roots) {
    if (!root) continue;
    if (isValidJavaHome(root)) return root;
    if (!existsSync(root)) continue;
    let entries;
    try {
      entries = readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const candidate = resolve(root, entry.name);
      if (isValidJavaHome(candidate)) return candidate;
    }
  }
  const where = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['java'], {
    encoding: 'utf8',
    shell: true,
  });
  const first = (where.stdout || '').split(/\r?\n/)[0].trim();
  if (first) {
    const home = resolve(dirname(first), '..');
    if (isValidJavaHome(home)) return home;
  }
  return '';
}

function findAndroidBuildTools() {
  const roots = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    process.env.LOCALAPPDATA ? resolve(process.env.LOCALAPPDATA, 'Android', 'Sdk') : '',
  ].filter(Boolean);
  for (const root of roots) {
    const buildTools = resolve(root, 'build-tools');
    if (!existsSync(buildTools)) continue;
    const versions = readdirSync(buildTools)
      .filter((name) => /^\d+(?:\.\d+)+(?:-.+)?$/.test(name))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const versionName of versions) {
      const dir = resolve(buildTools, versionName);
      const aapt2 = resolve(dir, process.platform === 'win32' ? 'aapt2.exe' : 'aapt2');
      const apksigner = resolve(dir, process.platform === 'win32' ? 'apksigner.bat' : 'apksigner');
      if (existsSync(aapt2) && existsSync(apksigner)) return { aapt2, apksigner };
    }
  }
  return null;
}

function certificateSha256(keytool) {
  const exported = spawnSync(
    keytool,
    [
      '-exportcert',
      '-keystore',
      storeFile,
      '-storepass',
      keyProps.storePassword,
      '-alias',
      expectedAlias,
      '-keypass',
      keyProps.keyPassword,
    ],
    { encoding: 'buffer', maxBuffer: 1024 * 1024 },
  );
  if (exported.status !== 0 || !exported.stdout?.length) {
    console.error('[apk] 无法从固定 JKS 导出签名证书');
    process.exit(1);
  }
  return createHash('sha256').update(exported.stdout).digest('hex');
}

function verifyApk(apk, env) {
  const tools = findAndroidBuildTools();
  if (!tools) {
    console.error('[apk] 缺少 Android build-tools 的 aapt2 或 apksigner，无法执行产物硬校验');
    process.exit(1);
  }
  const jdkHome = env.JAVA_HOME || findJdkHome();
  const keytool = jdkHome
    ? resolve(jdkHome, 'bin', process.platform === 'win32' ? 'keytool.exe' : 'keytool')
    : '';
  if (!keytool || !existsSync(keytool)) {
    console.error('[apk] 缺少 JDK keytool，无法核对固定 JKS 证书');
    process.exit(1);
  }

  const badging = spawnSync(tools.aapt2, ['dump', 'badging', apk], {
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  });
  if (badging.status !== 0) {
    console.error('[apk] aapt2 无法读取 APK manifest');
    process.exit(1);
  }
  const packageLine = String(badging.stdout || '')
    .split(/\r?\n/)
    .find((line) => line.startsWith('package:'));
  const applicationId = packageLine?.match(/\bname='([^']+)'/)?.[1] || '';
  const actualVersionCode = packageLine?.match(/\bversionCode='([^']+)'/)?.[1] || '';
  const actualVersionName = packageLine?.match(/\bversionName='([^']+)'/)?.[1] || '';
  if (
    applicationId !== expectedApplicationId ||
    actualVersionName !== version ||
    actualVersionCode !== String(versionCode)
  ) {
    console.error(
      `[apk] manifest 核对失败：applicationId=${applicationId} versionName=${actualVersionName} versionCode=${actualVersionCode}`,
    );
    process.exit(1);
  }

  const signed = spawnSync(tools.apksigner, ['verify', '--verbose', '--print-certs', apk], {
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
    env,
    shell: process.platform === 'win32',
  });
  const signerText = `${signed.stdout || ''}\n${signed.stderr || ''}`;
  if (signed.status !== 0) {
    console.error('[apk] apksigner 验签失败');
    process.exit(1);
  }
  if (/Android Debug/i.test(signerText)) {
    console.error('[apk] 拒绝 Android Debug 证书签名的 APK');
    process.exit(1);
  }
  const apkCert = signerText
    .match(/SHA-256[^:\r\n]*:\s*([0-9a-f:]{64,95})/i)?.[1]
    ?.replace(/:/g, '')
    .toLowerCase();
  const fixedCert = certificateSha256(keytool);
  if (fixedCert !== expectedCertSha256 || apkCert !== fixedCert) {
    console.error('[apk] APK 签名证书 SHA-256 与固定 JKS 不一致');
    process.exit(1);
  }
  return {
    applicationId,
    versionName: actualVersionName,
    versionCode: actualVersionCode,
    cert: fixedCert,
  };
}

const env = Object.assign({}, process.env);
if (!isValidJavaHome(env.JAVA_HOME)) {
  const home = findJdkHome();
  if (home) env.JAVA_HOME = home;
  else delete env.JAVA_HOME;
}
console.log(
  `[mobile:android] 通道=${channel} · variant=${variant} · 正式签名=${releaseAvailable ? '有' : '无'} · gradle=${gradle.cmd} · JAVA_HOME=${env.JAVA_HOME || '(自带)'}`,
);
// 参数都是本文件内的字面量，拼成一条命令交给 shell（避免 spawnSync 的 shell+args 弃用告警）
const gradleTask = variant === 'release' ? 'assembleRelease' : 'assembleDebug';
// --offline：跳过 google()/mavenCentral() 元数据刷新，纯用 GRADLE_USER_HOME 缓存解析依赖（断网出包用；
// 依赖未缓存过的新机器上会构建失败，去掉该参数联网跑一次即可）。
const gradleOffline = process.argv.includes('--offline') ? ' --offline' : '';
const gradleProfile = customBody ? ` -PpccBodyProfile=${CUSTOM_BODY}` : '';
const built = spawnSync(
  `${gradle.cmd} ${gradleTask} --console=plain${gradleProfile}${gradleOffline}`,
  {
    cwd: androidDir,
    stdio: 'inherit',
    env: env,
    shell: true,
  },
);
if (built.status !== 0) process.exit(built.status || 1);

// ③ 产物归档：先反查 manifest 与签名并硬校验，再复制到分支本地目录。
const gradleBuildDir = customBody
  ? resolve(branchOut, CUSTOM_BODY, 'gradle')
  : resolve(androidDir, 'app', 'build');
const apkDir = resolve(gradleBuildDir, 'outputs', 'apk', variant);
const apk = resolve(apkDir, variant === 'release' ? 'app-release.apk' : 'app-debug.apk');
if (!existsSync(apk)) {
  const unsigned = resolve(apkDir, 'app-release-unsigned.apk');
  if (existsSync(unsigned)) {
    console.error('[mobile:android] Release 产物未签名：先运行 node scripts/init-release-key.mjs');
  } else {
    console.error(`[mobile:android] 构建完成但找不到产物: ${apk}`);
  }
  process.exit(1);
}
const verified = verifyApk(apk, env);
mkdirSync(outDir, { recursive: true });
const dest = resolve(outDir, 'pocketcc.apk');
copyFileSync(apk, dest);
const sha = await sha256File(dest);
const mb = (statSync(dest).size / 1024 / 1024).toFixed(2);
console.log(`[apk] ${dest}`);
console.log(`[apk] applicationId ${verified.applicationId}`);
console.log(`[apk] versionName ${verified.versionName} · versionCode ${verified.versionCode}`);
console.log(`[apk] 签名证书 SHA-256 ${verified.cert.toUpperCase().match(/../g).join(':')}`);
console.log(`[apk] ${mb} MB · APK SHA-256 ${sha}`);

// ④ 只有 main 正式发布构建生成待上传件。
if (publishApk) {
  const ossOut = resolve(outDir, 'oss');
  mkdirSync(ossOut, { recursive: true });
  const shaTag = sha.slice(0, 8);
  const apkName = `pocketcc-${version}-${shaTag}.apk.bin`;
  const manifestFile = resolve(ossOut, 'apk.json');

  // custom-main 同号按摘要识别新包，但不能用较低版本覆盖现有待上传清单。
  if (existsSync(manifestFile)) {
    const previous = JSON.parse(readFileSync(manifestFile, 'utf8'));
    if (versionCode < previous.versionCode) {
      console.error(`[apk] custom-main 版本 ${version} 低于现有待上传件，请提高版本号`);
      process.exit(1);
    }
  }

  for (const name of readdirSync(ossOut)) {
    if (name.startsWith('pocketcc-') && name !== apkName) rmSync(resolve(ossOut, name));
  }
  const released = resolve(ossOut, apkName);
  copyFileSync(dest, released);
  const notes = argVal('notes').trim();
  const manifest = {
    channel: 'custom-main',
    version,
    versionCode,
    apk: apkName,
    sha256: sha,
    size: statSync(released).size,
    ...(notes ? { notes } : {}),
    publishedAt: new Date().toISOString(),
  };
  writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`[apk] custom-main 发布件 → ${ossOut}`);
  console.log(`[apk] 身份 ${version}@${shaTag} · 上传顺序 ${apkName} → apk.json`);
} else {
  console.log(
    `[apk] ${customBody ? CUSTOM_BODY : branch} 仅生成本地 APK，不生成 apk.json 或 .apk.bin`,
  );
}
