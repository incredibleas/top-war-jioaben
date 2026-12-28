/**
 * 群聊协商组队 · 前置验证探针 v1（控制台整段粘贴；除显式 send/flood 外全只读）
 *
 * 验证目标（对应 feat-夺宝奇兵-群聊组队协议 的四个不确定项）：
 *   V1 roomId 发现：chatHeads() 能否枚举到群聊(channel=5)房间；status().rooms 是否含该房。
 *   V2 群聊发送：send(text,{channel:'group',group:roomId}) 真机应答是否 success===1
 *      （CHANNELS.group=5 来源是枚举推断，未经流量验证——本探针是第一份实证）。
 *   V3 推送到达性：①发送者自己的回声是否经 chatpush 推回（c=5、from.uid、t 齐全）；
 *      ②同群另一账号标签页常驻 watch 后能否实时收到（不发消息的号也收得到）；
 *      ③【未在游戏里打开过群聊界面】的标签页是否仍收 push（rooms 不含该房时的行为）。
 *   V4 历史补收：historyRooms([roomId]) / unread({roomId}) 在未收 push 的标签页能否补到
 *      当前轮次 R/C；记录请求耗时评估轮询可行性。
 *   V5 时钟一致性：本地 Date.now()/1000 − DataCenter.ServerTime − 推送 t 三方对照
 *      （轮次归属全押在服务器秒上，跨节点偏差>2s 就要重新设计缓冲窗）。
 *   V6 频控（可选，显式触发）：连发 N 条看服务器是否拒发/限速。
 *
 * 用法（需要至少两个同群账号标签页，设 A=发起端 B=接收端）：
 *   0) 在游戏里手动进一次目标群聊界面（任一标签页），保证 roomId 可被发现；
 *   1) A、B 各整段粘贴本脚本 → __gcProbe.discover() 查看房间枚举（记下 roomId）；
 *   2) B 跑 __gcProbe.watch() 常驻；
 *   3) A 跑 __gcProbe.send() —— 看应答 success、自身回声延迟；
 *   4) 回 B 看 __gcProbe.seen 是否出现 A 的消息及推送延迟（out.receiveLog）；
 *   5) B 跑 __gcProbe.pull() 验证 historyRooms 补收同一条 nonce；
 *   6) 两端各跑 __gcProbe.clock()；
 *   7) 需要时 A 跑 __gcProbe.flood(5)（会给群里刷 5 条测试消息，确认可接受再跑）；
 *   8) 两端各 __gcProbe.report() → copy(JSON.stringify(__gcProbe.report(),null,2)) 回贴。
 *
 * 只读边界：discover/watch/pull/clock 不发包；send 每轮仅 1 条测试消息（格式即协议 R 行，
 *   round 位填 nonce 便于对号）；flood 显式调用才连发。不动游戏任何状态。
 */
(() => {
  const P = window.pocketcc;
  const C = P && P.chat;
  if (!P || !C) {
    console.log('[gc-probe] window.pocketcc.chat 未就绪：Console 上下文选 top、确认扩展已注入');
    return;
  }
  const nowMs = () => Date.now();
  const safe = (fn) => {
    try {
      return { ok: true, v: fn() };
    } catch (e) {
      return { ok: false, err: String((e && e.message) || e) };
    }
  };
  const brief = (x, n = 200) => {
    if (x == null) return x;
    try {
      const s = typeof x === 'string' ? x : JSON.stringify(x);
      return s && s.length > n ? s.slice(0, n) + '…' : s;
    } catch (e) {
      return '[object]';
    }
  };

  /** 探针共享状态（report 序列化面） */
  const S = {
    startedAt: new Date().toISOString(),
    uid: safe(() => {
      const dc = P.game && P.game.get('DataCenter');
      const u = dc && dc.DATA && dc.DATA.UserData;
      return u && u.UID ? String(u.UID) : '';
    }),
    roomId: null, // discover 命中唯一群聊房时自动填；也可手工 __gcProbe.roomId='102_x_xxxx'
    nonce: null, // send 时生成的协议 round 位
    sendResult: null,
    echo: null, // 自身回声 {matchedText, echoMs, recvLocalMs, pushT}
    seen: [], // watch 收到的群聊消息（归一后精简）
    receiveLog: [],
    pullResult: null,
    clockResult: null,
    floodResult: null,
    watchOn: false,
  };
  window.__gcProbe = S;

  const groupHeads = () => (C.chatHeads() || []).filter((h) => h.channel === 5);

  /** 判定 chat.send 应答成功（send.js 头注口径：ret.ok && parse(ret.data).success===1） */
  const sendOk = (ret) => {
    if (!ret || !ret.ok) return { ok: false, why: 'net-ret-not-ok', data: brief(ret && ret.data) };
    const j = safe(() => JSON.parse(ret.data));
    if (!j.ok) return { ok: false, why: 'resp-not-json(业务拒?)', data: brief(ret.data) };
    return {
      ok: j.v && j.v.success === 1,
      why: j.v && j.v.success === 1 ? null : 'success!=1',
      data: brief(ret.data),
    };
  };

  // ── V1 roomId 发现 ──────────────────────────────────────────────────────
  S.discover = async function () {
    const heads = safe(() => groupHeads());
    const st = safe(() => C.status());
    const summaryR =
      heads.ok && heads.v.length
        ? await safeAsync(() => C.summary(heads.v.map((h) => h.id)))
        : { ok: false, err: 'no group heads' };
    S.lastDiscover = {
      heads: heads.ok ? heads.v : heads,
      status: st.ok ? st.v : st,
      roomInJoined:
        heads.ok && st.ok
          ? heads.v.map((h) => ({ id: h.id, inRooms: st.v.rooms.indexOf(h.id) >= 0 }))
          : null,
      summary: summaryR.ok
        ? safe(() => {
            const d = summaryR.v.data && summaryR.v.data.data;
            return d ? brief(d.list || d, 400) : brief(summaryR.v.data, 200);
          })
        : summaryR,
    };
    if (heads.ok && heads.v.length === 1) S.roomId = heads.v[0].id;
    console.log('[gc-probe] discover →', S.lastDiscover);
    if (!S.roomId)
      console.log(
        '[gc-probe] 未自动锁定 roomId：群聊界面没打开过(chatHeads 枚举不到)或多个群。先手动 __gcProbe.roomId = "<id>"',
      );
    return S.lastDiscover;
  };

  function safeAsync(fn) {
    return Promise.resolve()
      .then(fn)
      .then((v) => ({ ok: true, v }))
      .catch((e) => ({ ok: false, err: String((e && e.message) || e) }));
  }

  // ── V3 推送订阅（接收端常驻） ───────────────────────────────────────────
  S.watch = function () {
    if (S.watchOn) return console.log('[gc-probe] watch 已在跑');
    const off = C.on('push', (payload) => {
      const recvMs = nowMs();
      const items = Array.isArray(payload) ? payload : [payload];
      for (const it of items) {
        const n = C.normalize(it, 'push');
        if (!n) continue;
        const chan = n.channel != null ? +n.channel : it && it.c;
        const rec = {
          channel: chan,
          roomId: (it && it.roomId) || null,
          fromUid: n.from && n.from.uid,
          isSelf: n.isSelf,
          text: brief(n.text, 120),
          pushT: n.time,
          recvLocalMs: recvMs,
          // 推送 t 是服务器秒：recvMs/1000 − t ≈ 网络延迟 + 本地-服务器钟差（clock 再拆开）
          approxLatencyS: n.time != null ? +(recvMs / 1000 - n.time).toFixed(1) : null,
        };
        S.seen.push(rec);
        if (S.seen.length > 200) S.seen.shift();
        if (+chan === 5) S.receiveLog.push(rec);
        if (
          S.nonce &&
          +chan === 5 &&
          rec.isSelf &&
          typeof n.text === 'string' &&
          n.text.indexOf(S.nonce) === 0 &&
          !S.echo
        ) {
          S.echo = {
            matchedText: brief(n.text, 120),
            recvLocalMs: recvMs,
            pushT: n.time,
            echoMs: S.sentAt ? recvMs - S.sentAt : null,
          };
          console.log('[gc-probe] ★ 自身回声命中，往返', S.echo.echoMs, 'ms');
        }
        if (rec.isLink) rec.note = 'link-ignored';
      }
    });
    S.watchOn = true;
    S._watchOff = off;
    console.log('[gc-probe] watch 已挂载（channel=5 入 receiveLog）；退订 __gcProbe.unwatch()');
  };
  S.unwatch = function () {
    if (S._watchOff) S._watchOff();
    S.watchOn = false;
  };

  // ── V2 发送（发起端） ───────────────────────────────────────────────────
  S.send = async function (roomId) {
    const room = roomId || S.roomId;
    if (!room) return console.log('[gc-probe] send：先 discover 或手工设 __gcProbe.roomId');
    // 回声靠 push 事件命中，订阅必须先于发送挂上
    if (!S.watchOn) S.watch();
    S.nonce = '9' + String(nowMs()).slice(-8); // 15 位以内数字串，占协议 round 位便于全群对号
    const round = safe(() => Math.floor(serverSec() / 120)).v || 0;
    const text = S.nonce + ',r,5,0'; // 协议 R 行形状（真·round 放尾注里对照）
    S.sentAt = nowMs();
    const r = await safeAsync(() => C.send(text, { channel: 'group', group: room }));
    S.sendResult = r.ok
      ? Object.assign(
          { sentAt: S.sentAt, text: S.nonce + ',r,5,0 (realRound=' + round + ')' },
          sendOk(r.v),
        )
      : { ok: false, why: 'threw', err: r.err };
    console.log('[gc-probe] send →', S.sendResult);
    // 等自身回声最多 8s
    for (let i = 0; i < 16 && !S.echo; i++) await new Promise((res) => setTimeout(res, 500));
    console.log('[gc-probe] echo →', S.echo || '8s 内未收到自身回声（V3① 不成立，记录待查）');
    return { send: S.sendResult, echo: S.echo };
  };

  // ── V4 历史补收 ─────────────────────────────────────────────────────────
  S.pull = async function (roomId) {
    const room = roomId || S.roomId;
    if (!room) return console.log('[gc-probe] pull：先设 roomId');
    const t0 = nowMs();
    const r = await safeAsync(() => C.historyRooms([room]));
    const cost = nowMs() - t0;
    if (!r.ok) {
      S.pullResult = { ok: false, err: r.err, costMs: cost };
      return console.log('[gc-probe] pull 失败 →', S.pullResult);
    }
    // proxy 应答口径（proxy.js 头注）：Ret.data 是完整应答对象 {code,data}，列表在 data.data.list
    const list = (r.v && r.v.data && r.v.data.data && r.v.data.data.list) || [];
    const hit = S.nonce
      ? list.filter((m) => typeof m.m === 'string' && m.m.indexOf(S.nonce) === 0)
      : [];
    const unreadR = await safeAsync(() => C.unread({ roomId: room }));
    S.pullResult = {
      ok: true,
      costMs: cost,
      count: list.length,
      nonceHit: hit.length,
      sample: list
        .slice(-3)
        .map((m) => ({ c: m.c, roomId: m.roomId, fu: m.fu || m.uid, t: m.t, m: brief(m.m, 80) })),
      unread: unreadR.ok ? safe(() => brief(unreadR.v.data && unreadR.v.data.data, 300)) : unreadR,
    };
    console.log('[gc-probe] pull →', S.pullResult);
    return S.pullResult;
  };

  // ── V5 时钟对照 ─────────────────────────────────────────────────────────
  function serverSec() {
    const dc = P.game && P.game.get('DataCenter');
    const st = dc && dc.DATA && dc.DATA.ServerTime;
    return st != null ? Math.floor(+st) : 0;
  }
  S.clock = function () {
    const local = Math.floor(nowMs() / 1000);
    const srv = serverSec();
    const lastPush = S.seen.length ? S.seen[S.seen.length - 1] : null;
    S.clockResult = {
      localSec: local,
      serverSec: srv,
      skewSec: srv ? local - srv : null, // 本地-服务器：|x|>2 即需要重估 10s 缓冲是否够
      lastPushT: lastPush ? lastPush.pushT : null,
      lastPushRecv: lastPush ? lastPush.recvLocalMs : null,
      lastPushLatencyS: lastPush ? lastPush.approxLatencyS : null,
    };
    console.log('[gc-probe] clock →', S.clockResult);
    return S.clockResult;
  };

  // ── V6 频控（显式触发，会给群里刷消息） ─────────────────────────────────
  S.flood = async function (n = 5, gapMs = 800) {
    const room = S.roomId;
    if (!room) return console.log('[gc-probe] flood：先设 roomId');
    console.log('[gc-probe] flood：将向群聊连发 ' + n + ' 条（间隔 ' + gapMs + 'ms）');
    const out = [];
    for (let i = 0; i < n; i++) {
      const t = '99' + String(nowMs()).slice(-7) + '_' + i + ',r,5,0';
      const r = await safeAsync(() => C.send(t, { channel: 'group', group: room }));
      out.push({ i, text: t, result: r.ok ? sendOk(r.v) : { ok: false, err: r.err } });
      await new Promise((res) => setTimeout(res, gapMs));
    }
    S.floodResult = out;
    console.log(
      '[gc-probe] flood →',
      out.map((o) => (o.result.ok ? '✓' : '✗ ' + o.result.why)).join(' '),
    );
    return out;
  };

  // ── 收口 ────────────────────────────────────────────────────────────────
  S.report = function () {
    const rep = {
      startedAt: S.startedAt,
      uid: S.uid,
      roomId: S.roomId,
      nonce: S.nonce,
      discover: S.lastDiscover,
      sendResult: S.sendResult,
      echo: S.echo,
      receiveLog: S.receiveLog.slice(-30),
      pullResult: S.pullResult,
      clockResult: S.clockResult,
      floodResult: S.floodResult,
      verdict: {
        V1_room_discovery: S.lastDiscover ? (S.roomId ? 'pass' : 'check-heads') : 'not-run',
        V2_group_send: S.sendResult
          ? S.sendResult.ok
            ? 'pass'
            : 'FAIL: ' + S.sendResult.why
          : 'not-run',
        V3_self_echo: S.echo
          ? 'pass (' + S.echo.echoMs + 'ms)'
          : S.sendResult && S.sendResult.ok
            ? 'FAIL/待查'
            : 'not-run',
        V3_peer_receive: S.receiveLog.some((r) => !r.isSelf) ? 'pass' : 'not-run(需接收端 watch)',
        V4_history_backfill: S.pullResult
          ? S.pullResult.ok && S.pullResult.nonceHit > 0
            ? 'pass'
            : 'check'
          : 'not-run',
        V5_clock:
          S.clockResult && S.clockResult.skewSec != null
            ? Math.abs(S.clockResult.skewSec) <= 2
              ? 'pass'
              : 'WARN skew=' + S.clockResult.skewSec
            : 'not-run',
        V6_flood: S.floodResult
          ? S.floodResult.every((o) => o.result.ok)
            ? 'pass'
            : 'FAIL@' + S.floodResult.findIndex((o) => !o.result.ok)
          : 'not-run',
      },
    };
    console.log('[gc-probe] report →  copy(JSON.stringify(__gcProbe.report(),null,2)) 回贴');
    return rep;
  };

  console.log(
    '[gc-probe] 已装载。顺序：discover() → watch()(接收端) → send()(发起端) → pull() → clock() → report()',
  );
})();
