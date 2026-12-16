import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CMD_CHANGE_HERO_SKILLS_INDEX,
  PUSH_HERO_INFO,
  createHeroLoadout,
  readHeroSkillsIndex,
} from '../../extension/src/core/hero-loadout.js';

function install(loadout) {
  let handler = null;
  loadout.install({
    on: {
      push(cmd, fn) {
        assert.equal(cmd, PUSH_HERO_INFO);
        handler = fn;
      },
    },
  });
  return function push(hero) {
    handler({ data: { hero: hero } });
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('hero-loadout：先注册 waiter 再发送，能接住早于响应的同步 push', async () => {
  let push;
  const calls = [];
  const loadout = createHeroLoadout({
    send(cmd, body) {
      calls.push({ cmd, body });
      push({ id: body.heroId, skillsIndex: body.skillsIndex });
      return Promise.resolve({ ok: true });
    },
  });
  push = install(loadout);

  const result = await loadout.switchSkillsIndex(101, 2);
  assert.deepEqual(calls, [
    { cmd: CMD_CHANGE_HERO_SKILLS_INDEX, body: { heroId: 101, skillsIndex: 2 } },
  ]);
  assert.equal(result.ok, true);
  assert.equal(result.confirmed, true);
  assert.equal(result.via, 'push');
});

test('hero-loadout：同 heroId 串行，不同 heroId 可并行', async () => {
  const first = deferred();
  const calls = [];
  const deps = {
    timeoutMs: 0,
    send(cmd, body) {
      calls.push(body.heroId + ':' + body.skillsIndex);
      if (body.heroId === 101 && body.skillsIndex === 1) return first.promise;
      return Promise.resolve({ ok: true });
    },
  };
  const loadout = createHeroLoadout(deps);
  const otherClient = createHeroLoadout(deps);
  install(loadout);
  install(otherClient);

  const a = loadout.switchSkillsIndex(101, 1);
  const b = otherClient.switchSkillsIndex(101, 2);
  const c = otherClient.switchSkillsIndex(202, 2);
  await Promise.resolve();
  assert.deepEqual(calls, ['101:1', '202:2'], '同英雄第二次切换必须等待，另一英雄不受阻塞');

  first.resolve({ ok: true });
  await Promise.all([a, b, c]);
  assert.deepEqual(calls, ['101:1', '202:2', '101:2']);
});

test('hero-loadout：push 超时后复核权威本地 skillsIndex', async () => {
  let local = 1;
  const loadout = createHeroLoadout({
    timeoutMs: 0,
    readSkillsIndex() {
      return local;
    },
    async send() {
      local = 2;
      return { ok: true };
    },
  });
  install(loadout);

  const result = await loadout.switchSkillsIndex(101, 2);
  assert.equal(result.ok, true);
  assert.equal(result.confirmed, true);
  assert.equal(result.via, 'local');
});

test('hero-loadout：受理但 push 与本地态均未确认时显式返回 unconfirmed，供严格调用方 fail-closed', async () => {
  const loadout = createHeroLoadout({
    timeoutMs: 0,
    readSkillsIndex() {
      return 1;
    },
    async send() {
      return { ok: true };
    },
  });
  install(loadout);

  const result = await loadout.switchSkillsIndex(101, 2);
  assert.deepEqual(
    {
      ok: result.ok,
      confirmed: result.confirmed,
      via: result.via,
      skillsIndex: result.skillsIndex,
    },
    { ok: true, confirmed: false, via: 'unconfirmed', skillsIndex: 1 },
  );
});

test('hero-loadout：pause 立即放行在途 waiter', async () => {
  const sent = deferred();
  const loadout = createHeroLoadout({
    timeoutMs: 60_000,
    readSkillsIndex() {
      return 1;
    },
    send() {
      return sent.promise;
    },
  });
  install(loadout);

  const switching = loadout.switchSkillsIndex(101, 2);
  await Promise.resolve();
  sent.resolve({ ok: true });
  await Promise.resolve();
  loadout.pause();
  const result = await switching;
  assert.equal(result.ok, true);
  assert.equal(result.confirmed, false);
  assert.equal(result.via, 'unconfirmed');
});

test('hero-loadout：服务器拒绝后同一英雄进入冷却，不再连发（抑制错误框风暴）', async () => {
  const calls = [];
  const loadout = createHeroLoadout({
    send(cmd, body) {
      calls.push(body);
      return Promise.resolve({ ok: false, code: 3 });
    },
  });
  install(loadout);

  const first = await loadout.switchSkillsIndex(301, 1);
  assert.equal(first.ok, false);
  assert.equal(first.via, 'rejected');
  // 冷却期内重试直接失败，不发第二次请求。
  const second = await loadout.switchSkillsIndex(301, 1);
  assert.equal(second.ok, false);
  assert.equal(second.via, 'cooldown');
  assert.equal(calls.length, 1);
  // 冷却按英雄隔离：另一个英雄仍可正常尝试一次。
  const other = await loadout.switchSkillsIndex(302, 1);
  assert.equal(other.via, 'rejected');
  assert.equal(calls.length, 2);
});

test('hero-loadout：本地已在目标组时不发原地切组请求（服务器会判参数错误）', async () => {
  const calls = [];
  const loadout = createHeroLoadout({
    readSkillsIndex() {
      return 1;
    },
    send(cmd, body) {
      calls.push(body);
      return Promise.resolve({ ok: false, code: 3 });
    },
  });
  install(loadout);

  const same = await loadout.switchSkillsIndex(169, 1);
  assert.equal(same.ok, true);
  assert.equal(same.confirmed, true);
  assert.equal(same.via, 'noop');
  assert.equal(calls.length, 0);
});

test('readHeroSkillsIndex：0 与 1 都是合法组号，读不到才返回 null', () => {
  assert.equal(readHeroSkillsIndex({ _skillsIndex: 0 }), 0);
  assert.equal(readHeroSkillsIndex({ _skillsIndex: 1 }), 1);
  assert.equal(readHeroSkillsIndex({ _skillsIndex: 2 }), 2);
  assert.equal(readHeroSkillsIndex({ _skillsIndex: undefined }), null);
  assert.equal(readHeroSkillsIndex(null), null);
});
