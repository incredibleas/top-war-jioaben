// main 自用 APK 的独立正文构建配置与签名；不走扩展发布流程。
import { spawnSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  makeLatest,
  parseLatest,
  shaTag,
  verifyIntegrity,
} from '../../extension/src/core/update.js';

export const CUSTOM_BODY = 'custom-main';
export const CUSTOM_BODY_VERSION = '1.0.14';
export const CUSTOM_BODY_BASE =
  'https://czc-topwar-jiaoben-update.oss-cn-hangzhou.aliyuncs.com/mobile/body/custom/main/';
const PUBLIC_FINGERPRINT = 'd56a16985b62e9cf';

export function customBodyRequested(args) {
  const options = args.filter((a) => a === '--body-profile' || a.startsWith('--body-profile='));
  if (options.length === 0) return false;
  if (options.length !== 1 || options[0] !== `--body-profile=${CUSTOM_BODY}`) {
    throw new Error(`[mobile] 正文配置仅接受一次 --body-profile=${CUSTOM_BODY}`);
  }
  return true;
}

export function requireCustomBodyRelease(repoRoot, channel) {
  if (channel !== 'release') throw new Error('[mobile] custom-main 正文仅支持 release 通道');
  const git = spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  if (git.status !== 0 || git.stdout.trim() !== 'main') {
    throw new Error('[mobile] custom-main 正文仅允许在 main 分支构建');
  }
}

export function loadCustomBodyPublicKey(repoRoot) {
  const file = resolve(repoRoot, '..', 'keys', 'pocketcc-mobile-body-main-public.spki.b64');
  const spki = readFileSync(file, 'utf8').trim();
  if (createHash('sha256').update(spki).digest('hex').slice(0, 16) !== PUBLIC_FINGERPRINT) {
    throw new Error('[mobile] custom-main 正文公钥指纹不匹配');
  }
  const pub = createPublicKey({ key: Buffer.from(spki, 'base64'), format: 'der', type: 'spki' });
  if (pub.asymmetricKeyType !== 'ec' || pub.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('[mobile] custom-main 正文公钥必须是 ECDSA P-256');
  }
  return spki;
}

export async function signCustomBody(repoRoot, publicKey, body) {
  const keyFile = resolve(repoRoot, '..', 'keys', 'pocketcc-mobile-body-main-sign.pem');
  let privateKey;
  try {
    privateKey = createPrivateKey(readFileSync(keyFile));
  } catch {
    throw new Error('[mobile] 无法读取 custom-main 正文签名私钥');
  }
  const derived = createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
  if (derived.toString('base64') !== publicKey) {
    throw new Error('[mobile] custom-main 正文签名私钥与构建公钥不匹配');
  }

  const version = CUSTOM_BODY_VERSION;
  const sha256 = createHash('sha256').update(body).digest('hex');
  const file = `pocketcc-remote-${version}-${shaTag(sha256)}.js`;
  const sig = sign('sha256', Buffer.from(`${version}\n${sha256}`, 'utf8'), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64');
  const manifest = makeLatest({
    latest: version,
    file,
    sha256,
    sig,
    size: Buffer.byteLength(body, 'utf8'),
    publishedAt: new Date().toISOString(),
    added: [{ ver: version, file, sha256, sig }],
  });
  // 共享清单构造器保留旧扩展字段；自用正文不发布任何 HMAC 字段。
  delete manifest.hmac;
  for (const entry of manifest.versions) delete entry.hmac;
  const json = `${JSON.stringify(manifest, null, 2)}\n`;
  const parsed = parseLatest(json);
  if (!parsed || !(await verifyIntegrity(body, parsed.latest, parsed, publicKey)).ok) {
    throw new Error('[mobile] custom-main 正文清单回读验签失败');
  }
  return { file, json };
}
