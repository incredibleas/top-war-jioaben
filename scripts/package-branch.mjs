// 按当前 Git 分支生成固定位置的本地交付包。
import { readFile, rm, mkdir, readdir, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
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

const releaseDir = join(primaryRoot, 'release', rule.releaseDir);
const unpackedDir = join(releaseDir, 'unpacked');
const zipPath = join(releaseDir, 'pocketcc-extension.zip');

console.log(`[package-branch] 分支：${branch}`);
console.log(`[package-branch] 发布目录：${releaseDir}`);
await rm(releaseDir, { recursive: true, force: true });
await mkdir(releaseDir, { recursive: true });

run(node, [
  join(worktreeRoot, 'scripts', 'package-release.mjs'),
  `--channel=${rule.channel}`,
  `--out-dir=${unpackedDir}`,
  `--package-name=${rule.name}`,
  '--oss-base=',
]);

if (process.platform !== 'win32') {
  throw new Error('当前 ZIP 生成流程仅支持 Windows PowerShell');
}
const escapedSource = join(unpackedDir, '*').replace(/'/g, "''");
const escapedZip = zipPath.replace(/'/g, "''");
run('powershell.exe', [
  '-NoProfile',
  '-ExecutionPolicy',
  'Bypass',
  '-Command',
  `Compress-Archive -Path '${escapedSource}' -DestinationPath '${escapedZip}' -CompressionLevel Optimal -Force`,
]);

const manifest = JSON.parse(await readFile(join(unpackedDir, 'manifest.json'), 'utf8'));
const pkg = JSON.parse(await readFile(join(worktreeRoot, 'package.json'), 'utf8'));
if (manifest.name !== rule.name) {
  throw new Error(`插件名称错误：期望“${rule.name}”，实际“${manifest.name}”`);
}
if (manifest.version !== pkg.version) {
  throw new Error(`插件版本错误：期望 ${pkg.version}，实际 ${manifest.version}`);
}
if (manifest.manifest_version !== 3) throw new Error('manifest_version 必须为 3');
if (!manifest.key) throw new Error('manifest 缺少固定扩展 ID 所需的 key');
if ((await stat(zipPath)).size <= 0) throw new Error('ZIP 文件为空');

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
if (files.some((file) => file.endsWith('.map') || file.endsWith('build-info.json'))) {
  throw new Error('发布包包含 sourcemap 或构建临时文件');
}

console.log(`[package-branch] 插件名称：${manifest.name}`);
console.log(`[package-branch] 浏览器加载目录：${unpackedDir}`);
console.log(`[package-branch] ZIP：${zipPath}`);
