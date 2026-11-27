import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CMD_CHANGE_COMPONENT_LOADOUT,
  CMD_GET_COMPONENT_LOADOUT,
  createComponentLoadout,
} from '../../extension/src/core/component-loadout.js';

test('component-loadout：先 228 权威读取，幂等时不发 227', async () => {
  const calls = [];
  const loadout = createComponentLoadout({
    async send(cmd, body) {
      calls.push({ cmd, body });
      return { ok: true, data: JSON.stringify({ nowIdx: 2, armyEquips: [] }) };
    },
  });
  const result = await loadout.switchTo(2);
  assert.equal(result.confirmed, true);
  assert.equal(result.via, 'current');
  assert.deepEqual(calls, [{ cmd: CMD_GET_COMPONENT_LOADOUT, body: {} }]);
});

test('component-loadout：227 仅严格接受 newIdx 等于目标', async () => {
  let actual = 0;
  const calls = [];
  const loadout = createComponentLoadout({
    async send(cmd, body) {
      calls.push({ cmd, body });
      if (cmd === CMD_GET_COMPONENT_LOADOUT) return { ok: true, data: { nowIdx: actual } };
      actual = 1;
      return { ok: true, data: { newIdx: actual } };
    },
  });
  const result = await loadout.switchTo(2);
  assert.equal(result.confirmed, false);
  assert.equal(result.status, 'unknown');
  assert.deepEqual(calls, [
    { cmd: CMD_GET_COMPONENT_LOADOUT, body: {} },
    { cmd: CMD_CHANGE_COMPONENT_LOADOUT, body: { index: 2 } },
  ]);
});

test('component-loadout：并发切换全局串行且拒绝失败关闭', async () => {
  let actual = 0;
  let release;
  const first = new Promise((resolve) => { release = resolve; });
  const events = [];
  const loadout = createComponentLoadout({
    async send(cmd, body) {
      events.push(cmd + ':' + (body.index == null ? '' : body.index));
      if (cmd === CMD_GET_COMPONENT_LOADOUT) return { ok: true, data: { nowIdx: actual } };
      if (body.index === 1) {
        await first;
        actual = 1;
        return { ok: true, data: { newIdx: 1 } };
      }
      return { ok: false, code: 3 };
    },
  });
  const a = loadout.switchTo(1);
  const b = loadout.switchTo(2);
  await Promise.resolve();
  assert.deepEqual(events, ['228:']);
  release();
  assert.equal((await a).confirmed, true);
  assert.equal((await b).status, 'rejected');
  assert.deepEqual(events, ['228:', '227:1', '228:', '227:2']);
});
