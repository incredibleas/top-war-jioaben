/**
 * 次元矿洞日常自动化 —— spec 装配层。
 *
 * 本 feat 由「两大功能」构成，共享同一套采集规则（矿种/等级/星级 + 勾选生效）：
 *   ① 挖矿（MiningEngine，mining.js）      ：自家矿脉 + 盟友列表，只占领/回收/探测，不封存。
 *   ② 盗窃与封存（StealEngine，steal-pack.js）：裂隙矿场，偷取/封存/加速帮忙。
 * 两者刷新预算与节奏不同，故各有独立队列/drain/定时器；本层只做：
 *   - 安装共享底座（net/data/ctx）、提供 env（ask/cfgSeg/alive/getRules/getData/inAlliance/myUid）
 *   - 解析并分发 rules 给两引擎
 *   - 生命周期：run 起两引擎、configure 变更后各自重扫
 * 单一总开关（reactor enabled）驱动两引擎一起起停。
 * 面板状态：卡片顶部 3 行只读 text（探测/矿点/裂隙额度，两引擎 panelStatus() 快照），快照变更经 pokePanel
 *   （EVT.UI_REFRESH，不带 rebuild）就地重算；面板打开/展开/切 TAB 时亦由 refreshTexts 兜底。
 * 全部「只读+发包」：不改写游戏本地数据、不 OpenUI、不模拟点击。
 */
import { createLog } from '../../../core/log.js';
import { bus, EVT } from '../../../core/bus.js';
import { game } from '../../../core/game.js';
import { reactor } from '../../../core/reactor.js';
import { l10n, gameData, gameConf } from '../../../core/game-api.js';
import { MiningEngine } from './mining.js';
import { StealEngine } from './steal-pack.js';

const log = createLog('MINE-CAVE');

// ─────────── 共享运行时 ───────────
var MCFG = { rules: [] }; // 采集规则：每条 {type,level,star}；行存在即生效（已无行级 enabled 草稿门）
var net,
  data,
  ctxRef = null;
var installed = false;

function aliveFn() {
  return ctxRef ? ctxRef.alive() : false;
}

function inAlliance() {
  var a = data && data.UserData && data.UserData.Alliance;
  return !!(a && typeof a.isInAlliance === 'function' && a.isInAlliance());
}
function myUid() {
  var u = data && data.UserData;
  return u ? Number(u.UID) || 0 : 0;
}

// 面板只读行重算：刻意不带 rebuild（行集不随快照变，整卡重渲染会拆掉用户正在操作的规则行）；
// 面板关着时 UI_REFRESH 早退，零开销（口径同 cq26/shop pokePanel）。
function pokePanel() {
  bus.emit(EVT.UI_REFRESH);
}

/**
 * 取引擎面板快照（纯读不发包）；引擎未装配/求值抛错时返 null，状态行显「—」不炸面板。
 * @param {{panelStatus:function():object}} engine 两引擎之一
 * @returns {object|null}
 */
function statusOf(engine) {
  try {
    return engine.panelStatus();
  } catch (e) {
    return null;
  }
}

// dataConfig 分隔符实为 '|'（历史踩坑：split(',') 致额度读成 0），两者都兼容。
function cfgSeg(id, idx) {
  var raw;
  try {
    raw = gameConf.dataConfig(id);
  } catch (e) {
    raw = '';
  }
  if (raw == null || raw === '') return 0;
  var p = String(raw).split(/[|,]/);
  return parseInt(p[idx], 10) || 0;
}

// 统一发包壳：同号在途则跳过，异常兜底为 CODE_NOT_SENT。
async function ask(cmd, payload, label) {
  return net.sendGuarded(cmd, payload, {
    protocol: 'sendPBV2',
    onError: function (err) {
      log.warn('%s send error.', label, err);
    },
  });
}

// ─────────── 注入两引擎的共享底座 ───────────
const env = {
  ask,
  cfgSeg,
  alive: aliveFn,
  getRules: () => MCFG.rules,
  getData: () => data,
  inAlliance,
  myUid,
  pokePanel,
  tuning: {
    // 跨引擎共享的领域调参（非用户设置）：hotSlots = 每日热点时段 [start,end) 小时。
    // 仅 ① 盟友刷新频率使用；② 裂隙刷新已改为按自动刷新倒计时驱动，不再读。
    hotSlots: [
      [0, 1],
      [12, 13],
      [17, 18],
    ],
  },
};
const mining = new MiningEngine(env);
const steal = new StealEngine(env);

// ─────────── 生命周期 ───────────
function install(ctx) {
  ctxRef = ctx;
  if (installed) return true;
  var missing = [];
  net = ctx.net;
  if (!net.install()) {
    missing.push('pocketcc.net');
    net = null;
  }
  var dc = game.get('DataCenter');
  data = (dc && dc.DATA) || null;
  if (!data) missing.push('DataCenter');
  if (missing.length) {
    net = null;
    data = null;
    log.warn('install failed. missing=%s', missing.join(';'));
    return false;
  }
  installed = true;
  log.info('installed.');
  return true;
}

function configure(partial) {
  if (!partial) return MCFG;
  if (partial.rules != null) MCFG.rules = Array.isArray(partial.rules) ? partial.rules : [];
  if (installed && aliveFn()) {
    mining.kick();
    steal.kick();
  } // 规则变更：两引擎各重扫一轮以生效
  return MCFG;
}

function run(ctx) {
  ctxRef = ctx;
  mining.start(ctx);
  steal.start(ctx);
  log.info('started (mining + steal-pack).');
}

// ─────────── dynlist 复杂档表单选项（矿种/等级/星级候选，读 mineCave 表；迁自旧 minerules fd） ───────────

/** 矿种选项：type 去重升序，label 走翻译表 */
function mineTypeOptions() {
  var specs = gameData.mineSpecs();
  var list = [];
  if (!specs || !specs.length) return list;
  var seen = {},
    keys = [];
  for (var i = 0; i < specs.length; i++) {
    var t = Number(specs[i].type);
    if (seen[t] == null) {
      seen[t] = specs[i];
      keys.push(t);
    }
  }
  keys.sort(function (a, b) {
    return a - b;
  });
  for (var k = 0; k < keys.length; k++) {
    var tt = keys[k];
    list.push({ value: tt, label: l10n.text(seen[tt].name) || '矿种' + tt });
  }
  return list;
}

/** 等级选项：0=不限 + 表内等级去重升序 */
function mineLevelOptions() {
  var specs = gameData.mineSpecs();
  var list = [{ value: 0, label: '不限' }];
  if (!specs || !specs.length) return list;
  var seen = {},
    keys = [];
  for (var i = 0; i < specs.length; i++) {
    var l = Number(specs[i].level);
    if (l > 0 && seen[l] == null) {
      seen[l] = 1;
      keys.push(l);
    }
  }
  keys.sort(function (a, b) {
    return a - b;
  });
  for (var k = 0; k < keys.length; k++) list.push({ value: keys[k], label: keys[k] + '级' });
  return list;
}

/** 星级上限（表内最大 star，缺数据回 5） */
function mineMaxStar() {
  var specs = gameData.mineSpecs();
  var m = 0;
  if (specs)
    for (var i = 0; i < specs.length; i++) {
      var s = Number(specs[i].star) || 0;
      if (s > m) m = s;
    }
  return m > 0 ? m : 5;
}

/** 星级选项：0=不限 + 1..maxStar 胶囊 */
function mineStarOptions() {
  var list = [{ value: 0, label: '不限' }];
  for (var s = 1; s <= mineMaxStar(); s++) list.push({ value: s, label: s + '★' });
  return list;
}

// ─────────── 注册 ───────────
reactor.register({
  id: 'mineCave',
  label: '次元矿洞',
  storageKey: 'pocketcc.feat.mineCave',
  symbols: ['dataCenter', 'tableManager', 'tableUtils'],
  places: ['base', 'world'],
  kinds: ['homeland', 'kvk'],
  offInCombat: true,
  defaults: { enabled: false, rules: [] },
  fields: [
    // ── 状态区（纯读两引擎快照，零额外请求；值随 UI_REFRESH/开面板就地重算；每项数据独立一行）──
    {
      key: '_probeQuota',
      type: 'text',
      label: '今日探测',
      status: true,
      get: function () {
        var s = statusOf(mining);
        if (!s) return '—';
        if (!aliveFn()) return '未启动';
        if (!s.hasSnap) return s.running ? '扫描中…' : '待首轮 7428 应答';
        return '已用 ' + s.refreshUsed + (s.refreshMax > 0 ? '/' + s.refreshMax : '');
      },
    },
    {
      key: '_mineQuota',
      type: 'text',
      label: '今日矿点挖掘',
      status: true,
      get: function () {
        var s = statusOf(mining);
        if (!s) return '—';
        if (!aliveFn()) return '未启动';
        if (!s.hasSnap) return s.running ? '扫描中…' : '待首轮 7428 应答';
        return '已挖 ' + s.occUsed + (s.occMax > 0 ? '/' + s.occMax : '');
      },
    },
    {
      key: '_minePending',
      type: 'text',
      label: '待领矿点',
      status: true,
      get: function () {
        var s = statusOf(mining);
        if (!s) return '—';
        if (!aliveFn()) return '未启动';
        if (!s.hasSnap) return s.running ? '扫描中…' : '待首轮 7428 应答';
        return s.pending + ' 处';
      },
    },
    {
      key: '_stealQuota',
      type: 'text',
      label: '今日裂隙盗采',
      status: true,
      get: function () {
        var s = statusOf(steal);
        if (!s) return '—';
        if (!aliveFn()) return '未启动';
        if (!s.hasSnap) return s.running ? '读池中…' : '待首轮 7415 应答';
        return '已偷 ' + s.stealDone + '/' + s.stealMax;
      },
    },
    {
      key: '_stealPack',
      type: 'text',
      label: '今日裂隙封印',
      status: true,
      get: function () {
        var s = statusOf(steal);
        if (!s) return '—';
        if (!aliveFn()) return '未启动';
        if (!s.hasSnap) return s.running ? '读池中…' : '待首轮 7415 应答';
        return '已封 ' + s.packDone + '/' + s.packMax;
      },
    },
    {
      key: '_stealRefresh',
      type: 'text',
      label: '今日裂隙刷新',
      status: true,
      get: function () {
        var s = statusOf(steal);
        if (!s) return '—';
        if (!aliveFn()) return '未启动';
        if (!s.hasSnap) return s.running ? '读池中…' : '待首轮 7415 应答';
        return '剩余 ' + s.refreshLeft + (s.refreshMax > 0 ? '/' + s.refreshMax : '');
      },
    },
    {
      key: 'rules',
      label: '采集规则',
      type: 'dynlist',
      section: '筛选',
      hint: '每条精确匹配：矿种（必选）+ 等级 + 星级（等级/星级可选「不限」）；不添加规则=不采，行存在即生效；加行会暂停总开关，需手动恢复',
      addNoun: '规则',
      // dynlist 复杂档（规范 §2.2）：单行摘要 + 表单弹层；存储仍是 [{type,level,star}] 对象数组，旧档零迁移（§2.5）
      form: [
        { key: 'type', label: '矿种', kind: 'chips', options: mineTypeOptions },
        { key: 'level', label: '等级', kind: 'select', options: mineLevelOptions },
        { key: 'star', label: '星级', kind: 'chips', options: mineStarOptions },
      ],
      // 新行默认取具体值而非「不限」（矿种=第一个真实矿种、等级=最高、星级=最高），同旧 minerules 口径
      newRule: function () {
        var first = mineTypeOptions().find(function (o) {
          return Number(o.value) > 0;
        });
        var maxLv = 0;
        var lv = mineLevelOptions();
        for (var i = 0; i < lv.length; i++) {
          var v = Number(lv[i].value) || 0;
          if (v > maxLv) maxLv = v;
        }
        return { type: first ? Number(first.value) : 0, level: maxLv, star: mineMaxStar() };
      },
      summary: function (r) {
        var type = Number((r && r.type) || 0);
        var hit = mineTypeOptions().find(function (o) {
          return Number(o.value) === type;
        });
        var lv = Number((r && r.level) || 0);
        var st = Number((r && r.star) || 0);
        return {
          name: hit ? hit.label : '矿种' + type,
          val: (lv ? lv + '级' : '不限') + ' · ' + (st ? st + '★' : '不限'),
        };
      },
      // 加行即暂停总开关：清 enabled/intentEnabled + 回写卡片勾选与组级联（新行未配好即生效会误采，语义迁自旧 minerules）
      onAdd: function (c, ctx) {
        c.enabled = false;
        c.intentEnabled = false;
        var sec = ctx.box.closest ? ctx.box.closest('.pc-sec') : null;
        var enCb = sec ? sec.querySelector('.pc-en[data-id="' + ctx.fid + '"]') : null;
        if (enCb) enCb.checked = false;
        if (sec) ctx.syncChecks(sec);
      },
    },
  ],
  toModuleCfg: function (c) {
    var raw = Array.isArray(c.rules) ? c.rules : [];
    var rules = [];
    for (var i = 0; i < raw.length; i++) {
      var r = raw[i] || {};
      rules.push({
        type: Math.max(0, r.type | 0),
        level: Math.max(0, r.level | 0),
        star: Math.max(0, r.star | 0),
      });
    }
    return { rules: rules };
  },
  install: install,
  configure: configure,
  run: run,
});
