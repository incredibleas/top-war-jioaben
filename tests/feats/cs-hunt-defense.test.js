import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FlowEngine } from '../../extension/src/feats/activity/cs-hunt/engine-flow.js';
import { csHunt } from '../../extension/src/feats/activity/cs-hunt/api.js';
import { HUNT_STATUS } from '../../extension/src/feats/activity/cs-hunt/constants.js';

function defense(ids) {
  const calls = [];
  const skills = [...ids];
  const backpack = () => ({ teamSkillInfoList: skills.map((skillSpecId) => ({ skillSpecId })) });
  const host = {
    alive: () => true,
    team: () => ({ treasureId: 123, maxMemberPower: 100 }),
    cfg: () => ({ mode: 'main' }),
    isLeader: () => true,
    async sendPB(cmd, body) {
      if (cmd === 7550)
        return {
          ok: true,
          payload: { crossTreasureSkillBackpackOpen: { skillBackpack: backpack() } },
        };
      if (cmd !== 7551) return { ok: true };
      const id = body.skillSpecId;
      calls.push(id);
      const ix = skills.indexOf(id);
      assert.notEqual(ix, -1);
      skills.splice(ix, 1);
      return { ok: true, payload: { crossTreasureSkillUse: { skillBackpack: backpack() } } };
    },
  };
  const engine = new FlowEngine(host);
  const enter = (round) => engine.onHuntInfo({ round, status: HUNT_STATUS.EVENT });
  enter(3);
  return {
    host,
    calls,
    engine,
    enter,
    raid: async () => {
      engine.onRaid({ marchSize: 1 });
      await engine.tick();
    },
  };
}

for (const [ids, expected] of [
  [
    [11, 2, 26, 10],
    [10, 11],
  ],
  [
    [11, 2, 26],
    [26, 11],
  ],
  [
    [11, 2],
    [2, 11],
  ],
  [[11], [11]],
  [[10, 26, 2], [10]],
  [
    [1, 11],
    [1, 11],
  ],
]) {
  test(`来袭：持有 ${ids} 时依次使用 ${expected}`, async () => {
    const { raid, calls } = defense(ids);
    await raid();
    assert.deepEqual(calls, expected);
  });
}

test('主动侦察先隐形再闪现，同回合被动预警可连续用次数盾但不重复闪现，下一回合恢复', async (t) => {
  const { host, calls, engine, enter, raid } = defense([10, 26, 26, 11, 11]);
  t.mock.method(csHunt, 'readState', () => ({ info: { tInfo: { x: 1, y: 2, sid: 3 } } }));
  t.mock.method(csHunt, 'serverMs', () => 100000);
  host.worldMarches = async () => [
    {
      marchType: 138,
      state: 1,
      target: { tx: 1, ty: 2 },
      uid: 50,
      marchId: 1,
      marchArrive: 190000,
    },
  ];
  host.playerPower = async () => 200;
  await engine.tick();
  assert.deepEqual(calls, [10, 11]);
  await raid();
  await raid();
  assert.deepEqual(calls, [10, 11, 26, 26]);
  enter(4);
  await raid();
  assert.deepEqual(calls, [10, 11, 26, 26, 11]);
});

test('即时技能应答前已跨回合，不追加旧预警的闪现', async () => {
  const { host, calls, enter, raid } = defense([10, 11]);
  const send = host.sendPB;
  host.sendPB = async (cmd, body) => {
    if (cmd === 7551) enter(4);
    return send(cmd, body);
  };
  await raid();
  assert.deepEqual(calls, [10]);
});
