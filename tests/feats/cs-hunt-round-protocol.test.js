// 夺宝奇兵「群聊协商组队」纯协议层测试（round-protocol.js，协议 V6 §2/§4/§5/§6）。
// 零 DOM/游戏依赖：round-protocol.js 无 import，node 直测。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  roundOf,
  secInRound,
  belongsTo,
  parseR,
  parseC,
  cmpUid,
  electLeader,
  planTeams,
  buildCMessages,
  maintainPlan,
  holdSec,
  createJoinLedger,
  parseTeamMax,
} from '../../extension/src/feats/activity/cs-hunt/round-protocol.js';

// ── §2 轮次与阶段归属 ──────────────────────────────────────────────────
test('roundOf/secInRound：60 秒一轮，边界归下轮；非正秒数视为无效', () => {
  assert.equal(roundOf(0), -1);
  assert.equal(roundOf(59), 0);
  assert.equal(roundOf(60), 1);
  assert.equal(roundOf(-5), -1);
  assert.equal(secInRound(65), 5);
  assert.equal(secInRound(0), -1);
});

test('belongsTo：R 只认上报段（轮内前 30s）、C 只认命令段（后 30s），跨轮丢弃', () => {
  // 轮 7：t ∈ [420,480)；上报段 420~449，命令段 450~479
  assert.equal(belongsTo(425, 7, 'r'), true);
  assert.equal(belongsTo(449, 7, 'r'), true);
  assert.equal(belongsTo(451, 7, 'r'), false); // 命令段的 r → 丢
  assert.equal(belongsTo(451, 7, 'c'), true);
  assert.equal(belongsTo(479, 7, 'c'), true);
  assert.equal(belongsTo(480, 7, 'c'), false); // 已是轮 8 上报段
  assert.equal(belongsTo(425, 7, 'c'), false);
  assert.equal(belongsTo(0, 7, 'r'), false);
});

// ── §4 严格解析 ───────────────────────────────────────────────────────
test('parseR：形状/进位严格，脏数据全拒', () => {
  assert.deepEqual(parseR('12345,r,5,0'), { kind: 'r', round: 12345, votes: 5, beacons: 0 });
  assert.deepEqual(parseR(' 12345,r,0,12 '), { kind: 'r', round: 12345, votes: 0, beacons: 12 });
  assert.equal(parseR('12345,r,5'), null); // 缺段
  assert.equal(parseR('12345,R,5,0'), null); // 大小写严格
  assert.equal(parseR('12345,r,-1,0'), null); // 负数
  assert.equal(parseR('12345,r,5.5,0'), null); // 小数
  assert.equal(parseR('hello world'), null);
  assert.equal(parseR(''), null);
  assert.equal(parseR(null), null);
});

test('parseC：1 队长 + 1~4 陪跑、去重、队长不入陪跑', () => {
  const c = parseC('12345,c,14179309129759,15589884924144,15970694074674');
  assert.deepEqual(c, {
    kind: 'c',
    round: 12345,
    captain: '14179309129759',
    helpers: ['15589884924144', '15970694074674'],
  });
  assert.equal(parseC('12345,c,1001'), null); // 无陪跑（每队 ≥2 人）
  assert.equal(parseC('12345,c,1001,1002,1003,1004,1005,1006'), null); // 6 陪跑超上限
  assert.equal(parseC('12345,c,1001,1001'), null); // 队长重复入陪跑
  assert.equal(parseC('12345,c,1001,1002,1002'), null); // 陪跑重复
  assert.equal(parseC('12345,c,1001,abc'), null); // 非数字 UID
});

// ── §4/§5 UID 无符号比较与组长选举 ────────────────────────────────────
test('cmpUid：按无符号整数而非字典序（14 位 > 15 位串小的陷阱）', () => {
  assert.ok(cmpUid('14179309129759', '15974094573874') < 0);
  assert.ok(cmpUid('99999999999999', '100000000000000') < 0); // 14 位全 9 < 15 位
  assert.equal(cmpUid('1001', '1001'), 0);
});

test('electLeader：最小 UID 当选，无人回 null', () => {
  assert.equal(electLeader(['15974094573874', '14179309129759', '9999']), '9999');
  assert.equal(electLeader([]), null);
  assert.equal(electLeader(['', '123']), '123');
});

// ── §6 分组算法 ───────────────────────────────────────────────────────
const U = (n) => String(1000 + n);

test('planTeams：文档示例（5 发言 u1:5,u2:5,u3:1,u4:3,u5:2 → 1 队 5 人，u1 队长）', () => {
  const reports = [
    { uid: U(1), votes: 5, beacons: 0 },
    { uid: U(2), votes: 5, beacons: 0 },
    { uid: U(3), votes: 1, beacons: 0 },
    { uid: U(4), votes: 3, beacons: 0 },
    { uid: U(5), votes: 2, beacons: 0 },
  ];
  const out = planTeams(reports);
  assert.equal(out.mode, 'count');
  assert.equal(out.teams.length, 1);
  assert.equal(out.teams[0].captain, U(1)); // 票数降序 → UID 升序：u1 在前
  // 陪跑集合一致（顺序按排序轮转，只校验成员）
  assert.deepEqual(new Set(out.teams[0].helpers), new Set([U(2), U(4), U(5), U(3)]));
  assert.equal(out.standby.length, 0);
});

test('planTeams：严格满编（缺省=恰好 5）K<5 不组 / K=5 一队 / K=10 两队，余数一律待命', () => {
  const mk = (K) => Array.from({ length: K }, (_, i) => ({ uid: U(i), votes: 1, beacons: 0 }));
  for (const K of [2, 3, 4, 6, 7, 9, 11]) {
    const out = planTeams(mk(K));
    const T = Math.floor(K / 5);
    assert.equal(out.teams.length, T, 'K=' + K + ' 队数');
    if (!T) assert.equal(out.mode, null, 'K=' + K + ' 不足满编不产生 C');
    assert.equal(out.standby.length, K - T * 5, 'K=' + K + ' 待命数');
  }
  for (const K of [5, 10, 20]) {
    const out = planTeams(mk(K));
    const T = K / 5;
    assert.equal(out.mode, 'count', 'K=' + K);
    assert.equal(out.teams.length, T, 'K=' + K + ' 队数');
    for (const t of out.teams) assert.equal(t.helpers.length, 4, 'K=' + K + ' 每队恰好 5 人');
    assert.equal(out.standby.length, 0);
  }
});

test('planTeams：K>5T 只取靠前 5T 人，其余待命（候选队长不足）', () => {
  const reports = [
    { uid: '1001', votes: 9, beacons: 0 }, // 唯一有票者
  ];
  for (let i = 2; i <= 11; i++) reports.push({ uid: U(i), votes: 0, beacons: 0 });
  const out = planTeams(reports);
  assert.equal(out.mode, 'count');
  assert.equal(out.teams.length, 1);
  assert.equal(out.teams[0].captain, '1001');
  assert.equal(out.teams[0].helpers.length, 4); // 满队截 5 人
  assert.equal(out.standby.length, 6);
});

test('planTeams：信标模式（全员票数 0 有人信标>0），队长=信标降序→UID 升序（#2 房恰好 2 人队）', () => {
  const out = planTeams(
    [
      { uid: '2002', votes: 0, beacons: 1 },
      { uid: '2001', votes: 0, beacons: 3 },
      { uid: '2003', votes: 0, beacons: 0 },
    ],
    2,
  );
  assert.equal(out.mode, 'beacon');
  assert.equal(out.teams.length, 1);
  assert.equal(out.teams[0].captain, '2001');
  assert.deepEqual(out.teams[0].helpers, ['2002']); // 恰好 2 人满编：排序前 2 入队
  assert.deepEqual(out.standby, ['2003']);
});

test('planTeams：不可组队场景全回 mode=null', () => {
  assert.equal(planTeams([]).mode, null); // 无人
  assert.equal(planTeams([{ uid: '1001', votes: 5, beacons: 5 }]).mode, null); // <2 发言
  assert.equal(
    planTeams([
      { uid: '1001', votes: 0, beacons: 0 },
      { uid: '1002', votes: 0, beacons: 0 },
    ]).mode,
    null,
  ); // 无可用队长
});

test('buildCMessages：一队一条且可被 parseC 原样读回', () => {
  const teams = [
    { captain: '14179309129759', helpers: ['15589884924144'] },
    { captain: '1001', helpers: ['1002', '1003'] },
  ];
  const msgs = buildCMessages(12345, teams);
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0], '12345,c,14179309129759,15589884924144');
  assert.deepEqual(parseC(msgs[1]), {
    kind: 'c',
    round: 12345,
    captain: '1001',
    helpers: ['1002', '1003'],
  });
});

// ── 规则 2/4：组队期计划生命周期（用户口径 2026-12-26） ────────────────
test('maintainPlan：忙时占用并记 touched；出队即释放；挂空计划按到期线兜底', () => {
  const mk = (kind, over) => Object.assign({ kind, round: 1, touched: false, until: 1000 }, over);
  assert.equal(maintainPlan(null, true, 900), null);
  assert.equal(maintainPlan({ kind: 'idle' }, false, 900), null);
  // 引擎忙（在队）：保留并打 touched 标记（真正进过队）
  const busy = mk('captain');
  assert.equal(maintainPlan(busy, false, 900), busy);
  assert.equal(busy.touched, true);
  // 规则 4：进过队又回到空闲（解散/被踢/跑完）→ 立即释放，下一轮重新报名
  assert.equal(maintainPlan(mk('helper', { touched: true }), true, 900), null);
  // 未进过队（建队始终没落地）：到期前保留、到期释放（规则 2 的组队占用兜底线）
  const fresh = mk('captain');
  assert.equal(maintainPlan(fresh, true, 999), fresh);
  assert.equal(maintainPlan(fresh, true, 1000), null);
});

test('maintainPlan：忙时也要放行——计划队换壳（散队后另建新队）与占用到期硬顶（真机 15975941083442）', () => {
  const mk = (over) =>
    Object.assign({ kind: 'captain', round: 1, touched: false, until: 1000 }, over);
  // 首次忙拍绑定 teamId，同号续占保留
  const p = mk({});
  assert.equal(maintainPlan(p, false, 900, 'T1'), p);
  assert.equal(p.teamId, 'T1');
  assert.equal(maintainPlan(p, false, 950, 'T1'), p);
  // 解散后引擎 2 秒内另建新房号：不再等空闲采样，忙态立即释放
  assert.equal(maintainPlan(p, false, 960, 'T2'), null);
  // 换壳判定只在双方都有队号时生效：中途快照读空不误杀
  const q = mk({ teamId: 'T1' });
  assert.equal(maintainPlan(q, false, 900, ''), q);
  // 组队超时硬顶：忙态到期同样释放（占坑不能无限期堵报名池）
  assert.equal(maintainPlan(mk({ teamId: 'T1' }), false, 1000, 'T1'), null);
});

test('holdSec：面板分钟数 → 占用秒，3~15 钳位、非法回默认 5 分钟', () => {
  assert.equal(holdSec(5), 300);
  assert.equal(holdSec('8'), 480); // 数字串照收
  assert.equal(holdSec(2), 300); // 低于下限回默认（下限 3=队长 waitMin 2+解散传播，再低会拆正在成形的队）
  assert.equal(holdSec(20), 900); // 超上限钳到 15
  assert.equal(holdSec(3.4), 180); // 取整后 3 合法保留
  assert.equal(holdSec(undefined), 300);
  assert.equal(holdSec('abc'), 300);
  assert.equal(holdSec(0), 300);
});

test('createJoinLedger：同队长两次确定性失败进冷却，到期自动放行，进队成功即清账', () => {
  const ledger = createJoinLedger(600);
  // 第一次只记数不触发
  assert.equal(ledger.report('7001', 1000), false);
  assert.equal(ledger.inCooldown('7001', 1000), false);
  // 第二次触发冷却
  assert.equal(ledger.report('7001', 1010), true);
  assert.equal(ledger.inCooldown('7001', 1010), true);
  assert.equal(ledger.any(1010), true);
  // 别的队长不受影响
  assert.equal(ledger.inCooldown('7002', 1010), false);
  // 冷却到期惰性放行
  assert.equal(ledger.inCooldown('7001', 1609), true);
  assert.equal(ledger.inCooldown('7001', 1610), false);
  assert.equal(ledger.any(1610), false);
  // 出冷却后重新记数（不是直接再触发）
  assert.equal(ledger.report('7001', 1700), false);
  // 进队成功清账：次数与冷却一并抹掉（网络抖动不误黑）
  ledger.touch('7001');
  assert.equal(ledger.report('7001', 1800), false);
  assert.equal(ledger.inCooldown('7001', 1800), false);
  // 双失败中途 touch：旧账作废
  ledger.report('7003', 2000);
  ledger.touch('7003');
  assert.equal(ledger.report('7003', 2100), false);
  assert.equal(ledger.inCooldown('7003', 2100), false);
  // 空 uid 不记账
  assert.equal(ledger.report('', 2200), false);
});

test('parseTeamMax：房间名尾缀 #N 约定，无标记/非法回落 5', () => {
  assert.equal(parseTeamMax('夺宝小分队#3'), 3);
  assert.equal(parseTeamMax('夺宝小分队#2'), 2);
  assert.equal(parseTeamMax('夺宝小分队#5'), 5);
  assert.equal(parseTeamMax('夺宝小分队#3  '), 3); // 尾随空白容忍
  assert.equal(parseTeamMax('夺宝小分队'), 5);
  assert.equal(parseTeamMax(''), 5);
  assert.equal(parseTeamMax(null), 5);
  assert.equal(parseTeamMax('夺宝#1'), 5); // 低于 2 非法
  assert.equal(parseTeamMax('夺宝#6'), 5); // 超上限非法
  assert.equal(parseTeamMax('夺宝#10'), 5); // 非单数字
  assert.equal(parseTeamMax('夺宝#3人齐'), 5); // 标记不在尾部不算
  assert.equal(parseTeamMax('夺宝#x'), 5);
});

test('planTeams：#N 严格成队（4 人 #2 → 两队各 2；缺省 5 不满编不组；7 人 #3 → 2×3 余 1 待命）', () => {
  const rs = [
    { uid: '101', votes: 1, beacons: 0 },
    { uid: '102', votes: 1, beacons: 0 },
    { uid: '103', votes: 1, beacons: 0 },
    { uid: '104', votes: 1, beacons: 0 },
  ];
  const d = planTeams(rs);
  assert.equal(d.teams.length, 0); // 缺省=必须 5 人满编，4 人不产生 C（下一轮重投）
  assert.equal(d.mode, null);
  assert.deepEqual(d.standby, ['101', '102', '103', '104']);
  const t2 = planTeams(rs, 2);
  assert.equal(t2.teams.length, 2);
  assert.deepEqual(t2.teams, [
    { captain: '101', helpers: ['103'] },
    { captain: '102', helpers: ['104'] },
  ]);
  // 7 人 #3 → 恰好 2 队各 3 人，余 1 人待命（旧均衡口径 3+2+2 已废）
  const rs7 = [];
  for (let i = 0; i < 7; i++) rs7.push({ uid: String(200 + i), votes: 1, beacons: 0 });
  const t3 = planTeams(rs7, 3);
  assert.equal(t3.teams.length, 2);
  assert.deepEqual(
    t3.teams.map((t) => 1 + t.helpers.length),
    [3, 3],
  );
  assert.deepEqual(t3.standby, ['206']);
  // 越界参数回 5（与缺省同形）
  assert.deepEqual(planTeams(rs, 9), d);
});

test('parseC：段数上限随 teamMax 收紧（#3 房收到 4 陪跑名单整行丢弃）', () => {
  const five = '7,c,101,102,103,104,105';
  assert.ok(parseC(five)); // 缺省 5 人队照收
  assert.equal(parseC(five, 3), null);
  assert.ok(parseC('7,c,101,102,103', 3)); // 队长+2 陪跑=3 人正好
  assert.ok(parseC('7,c,101,102', 2)); // #2 房最低形态
  assert.ok(parseC('7,c,101,102', 9)); // 越界参数回 5，不误伤合法短名单
});
