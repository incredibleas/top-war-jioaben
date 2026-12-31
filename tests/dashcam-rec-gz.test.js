// dashcam 归档（.ndjson.gz）分析侧兼容：entries() 透明解压 + 缺原文件回退 + logSegments 收录 .gz 段。
// 服务端会把超龄 .ndjson 压成同名 .gz 并删原文件；分析原语必须对此无感。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { entries, logSegments } from '../dashcam/lib/rec.js';

const kept = [];
const mk = (name, text) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dashcam-gz-'));
  kept.push(dir);
  const file = path.join(dir, name);
  writeFileSync(file, text);
  return { dir, file };
};

test('entries 直接读取 .ndjson.gz 并逐行产出', async () => {
  const lines = Array.from({ length: 5 }, (_, i) => JSON.stringify({ ts: i, msg: 'x'.repeat(40) }));
  const { file } = mk(
    'dashcam-rec-20260101T000000-a.ndjson.gz',
    gzipSync(Buffer.from(lines.join('\n') + '\n')),
  );
  const got = [];
  for await (const o of entries(file)) got.push(o);
  assert.equal(got.length, 5);
  assert.deepEqual(
    got.map((o) => o.ts),
    [0, 1, 2, 3, 4],
  );
});

test('entries 传 .ndjson 但只剩 .gz 时自动回退解压', async () => {
  const lines = JSON.stringify({ ts: 1, cmd: 906 }) + '\n' + JSON.stringify({ ts: 2, cmd: 315 });
  const { dir } = mk('seed.txt', 'x');
  const gone = path.join(dir, 'dashcam-rec-20260101T000000-a.ndjson');
  writeFileSync(gone + '.gz', gzipSync(Buffer.from(lines)));
  const got = [];
  for await (const o of entries(gone)) got.push(o);
  assert.equal(got.length, 2);
  assert.equal(got[0].cmd, 906);
});

test('entries 普通文件仍原样读取（未归档不受影响）', async () => {
  const lines = JSON.stringify({ ts: 9 }) + '\n';
  const { file } = mk('plain.ndjson', lines);
  const got = [];
  for await (const o of entries(file)) got.push(o);
  assert.equal(got.length, 1);
  assert.equal(got[0].ts, 9);
});

test('logSegments 收录 .gz 段且排序与序号正确', () => {
  const { dir } = mk('seed.txt', 'x');
  writeFileSync(path.join(dir, 'dashcam-log-20261104.ndjson.gz'), gzipSync(Buffer.from('{}\n')));
  writeFileSync(path.join(dir, 'dashcam-log-20261104-01.ndjson'), '{}\n');
  writeFileSync(path.join(dir, 'dashcam-log-20261104-02.ndjson.gz'), gzipSync(Buffer.from('{}\n')));
  writeFileSync(path.join(dir, 'dashcam-log-20261105.ndjson'), '{}\n');
  const all = logSegments(dir, null);
  assert.deepEqual(
    all.map((p) => path.basename(p)),
    [
      'dashcam-log-20261104.ndjson.gz',
      'dashcam-log-20261104-01.ndjson',
      'dashcam-log-20261104-02.ndjson.gz',
      'dashcam-log-20261105.ndjson',
    ],
  );
  const day = logSegments(dir, '20261104');
  assert.equal(day.length, 3);
  assert.ok(day.every((p) => path.basename(p).includes('20261104')));
});

process.on('exit', () => {
  for (const d of kept) rmSync(d, { recursive: true, force: true });
});
