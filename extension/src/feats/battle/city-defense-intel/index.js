/**
 * 城堡防守队列情报
 *
 * 数据来源（2026-12-14 起）：第三方只读接口 `POST https://felixzone.com.cn/kd/powers/`，
 * 由 background service worker 代理（扩展自有源 + host_permissions，绕开游戏页 CORS/connect-src）。
 * 返回是按 uid 归组的战报快照，`prop` 为 JSON 串，含战力、出征数、军种、英雄与战报 id。
 * 旧的游戏协议取数（CROSS_ARENA_GET_OTHER_DEFEND）代码保留但已停用，只需把 show() 的取数调用换回
 * request() 即可恢复，不再作为当前数据源。
 *
 * 展示方式：队列摘要克隆原生等级行，由资料区纵向 Layout 排版；“查看”按钮克隆
 * BtnLayout/BtnAttack 后清除攻击事件、体力布局和本地化组件，再由原生 Layout 排版。点击某行
 * “战报”先用 prop.rid 拼战斗邮件条目交原生战报面板（与游戏邮件入口同源）；原生打不开或开出
 * 空白面板时自动回退到自渲染（rUrl 正文 → 927 报头），保证任何情况下都有可见结果。
 *
 * 并发约束：同 UID 请求在途去重并短时缓存；generation 隔离旧弹窗的迟到响应，避免 A 城数据
 * 写入 B 城。原生 onShow 返回后直接使用本次显示的组件，避免同名节点指向旧弹窗。
 */
import { game } from '../../../core/game.js';
import { gameData, l10n, ui } from '../../../core/game-api.js';
import { netApi } from '../../../core/net.js';
import { createLog } from '../../../core/log.js';

const log = createLog('CITY_DEFENSE_INTEL');
const CACHE_MS = 30000;
const RETRY_MS = 1000;
const SELF_BTN_TYPE = 1;
const DETAIL_BUTTON_NAME = 'pocketcc_city_defense_detail';
const INTEL_LABEL_NAME = 'pocketcc_city_defense_intel';
const DETAIL_HOST_ID = 'pocketcc-city-defense-detail-host';
/** 战报浮层独立宿主 id：与队列表格同时存在时不互相顶掉 */
const REPORT_HOST_ID = 'pocketcc-city-defense-report-host';

/**
 * 第三方队列接口（非游戏官方，只读查询）。端点与凭据集中在此处，替换真实值只改这一段。
 * 注意：token/uid 会被打包进 unpacked/ZIP/CRX，可被任何拿到产物的人读取，不要放高权限凭据。
 */
export const POWERS_ENDPOINT = 'https://felixzone.com.cn/kd/powers/';
/** 请求者 uid 占位值：未替换为真实值前，服务端可能不返回目标数据。 */
export const REQUESTER_UID = 12676036235057;
/** 接口 token 占位值：未替换为真实值前，服务端可能拒绝或返回空。 */
export const POWERS_TOKEN =
  'ECTjxBF9yJ65+PYFFvA+OdHW84t15sawc+KFblqix0pD/4MgEC8jDZABNcRT+24rWISj3w4iHC63LZlmRDzs1RVGa1t4kzuk5kJUd3zbTzywXvqxDokBE6IMV0a3zt0V0TbNKG4qxfAJb7yOYYSYJNqXRZlOSAFjE/82Wr5F4vAgZOkGtar4uVng3XsS8Z/wiIfrGVHW8sICk9qePExjF+owuQ05zApyihkxSAIlwkwQMG7Q0l7RtaAIoXMqEXpGUcEDb5go/s6y6G1qk90D+4D3YAsk4niSDP6YMtxm1P5iNQT30rOwYR70Su0s+sP2BVN7IQ2IdnZj4VgbNuPB+XTOT8Vsr7dga2D4epJXPnO4iJKlajqLLMjMrETO6DqOiQiM8p1gjzLe5M5WohZIyKSFG8NrsvJ4c7KfBVFJck0jQDsMgRIOm4GzOy7jYaBU';
/** @type {number} RequestId.MAIL_GETREPORT：按 reportId 拉战报（与 truck-intercept 同源） */
export const CMD_MAIL_GETREPORT = 927;
/** @type {number} 第三方接口单次超时（ms）：超时即降级为“暂时无法读取”，不让摘要行一直转圈 */
const POWERS_TIMEOUT_MS = 8000;
/** @type {string} 战报资源基址（933 回包 rUrl 同源，匿名可读） */
const FIGHT_REPORT_BASE = 'https://fight-report.oss-accelerate.aliyuncs.com/prod/';
/** @type {number} 原生战报面板渲染探测间隔：两拍后仍无数字文本即判定空白并回退自渲染 */
const NATIVE_PROBE_MS = 1200;
/** @type {number} 渲染探测次数（含首拍，共等 1.2s/2.4s 两拍） */
const NATIVE_PROBE_TIMES = 2;
/** @type {number} 让位后等面板挂进数据池的宽限时间（ms） */
const WATCH_GRACE_MS = 600;
/** @type {number} 原生战报关闭轮询间隔：连续两拍（约 200ms）探测不到面板即复位浮层 */
const NATIVE_CLOSE_POLL_MS = 100;

const DETAIL_CSS = `
  *{box-sizing:border-box;}
  .pcd-mask{position:fixed;inset:0;z-index:var(--pcd-z,2147483646);display:grid;place-items:center;padding:24px;
    background:rgba(0,0,0,.52);opacity:var(--pcd-opacity,1);transition:opacity .16s ease;
    font:14px/1.4 "Helvetica Neue",Helvetica,"PingFang SC","Microsoft YaHei",Arial,sans-serif;}
  .pcd-panel{width:min(710px,calc(100vw - 48px));min-height:360px;max-height:min(550px,calc(100vh - 48px));
    overflow:hidden;color:#333;border-radius:8px;background:#fff;box-shadow:0 4px 16px rgba(0,0,0,.3);}
  .pcd-head{display:flex;align-items:center;justify-content:space-between;height:58px;padding:0 20px;
    border-bottom:1px solid #e5e8ec;}
  .pcd-title{margin:0;color:#333;font-size:18px;font-weight:600;}
  .pcd-close{padding:6px 12px;color:#666;border:1px solid #d9dde3;border-radius:4px;background:#fff;cursor:pointer;}
  .pcd-close:hover{color:#333;border-color:#b7bdc6;background:#f7f8fa;}
  .pcd-body{max-height:calc(min(550px,100vh - 48px) - 58px);padding:14px 20px 24px;overflow-y:auto;}
  .pcd-row{display:flex;align-items:baseline;min-height:46px;padding:12px 4px;border-bottom:1px dashed #eee;
    font-size:14px;line-height:1.5;}
  .pcd-label{flex:0 0 120px;color:#999;}
  .pcd-value{min-width:0;color:#333;word-break:break-all;}
  .pcd-scroll{width:100%;overflow-x:auto;}
  .pcd-table{width:100%;border-collapse:collapse;font-size:12px;white-space:nowrap;}
  .pcd-table th,.pcd-table td{padding:6px 8px;text-align:right;border-bottom:1px solid #eceff3;
    border-right:1px solid #eef1f5;}
  .pcd-table th{position:sticky;top:0;color:#333;font-weight:700;border-bottom:2px solid #d8dde4;background:#eef1f5;}
  .pcd-table th:first-child,.pcd-table td:first-child{text-align:left;}
  .pcd-table th:last-child,.pcd-table td:last-child{text-align:center;border-right:none;}
  .pcd-table td.pcd-hero{max-width:190px;overflow:hidden;text-overflow:ellipsis;text-align:left;}
  .pcd-fort{padding:3px 8px;color:#2d6cdf;border:1px solid #9db8e8;border-radius:3px;background:#fff;cursor:pointer;}
  .pcd-fort:hover{background:#eaf1fd;}
  .pcd-fort[disabled]{color:#b9bec7;border-color:#dfe3e8;cursor:default;background:#fafbfc;}
  .pcd-empty{padding:28px 4px;color:#999;text-align:center;}
  @media(max-width:560px){
    .pcd-mask{padding:14px;}.pcd-panel{width:calc(100vw - 28px);min-height:0;max-height:calc(100vh - 28px);}
    .pcd-head{height:52px;padding:0 16px;}.pcd-body{max-height:calc(100vh - 80px);padding:8px 16px 18px;}
    .pcd-row{min-height:44px;padding:11px 2px;}.pcd-label{flex-basis:78px;}
  }
`;

function firstValue(obj, keys) {
  if (!obj) return null;
  for (var i = 0; i < keys.length; i++) {
    var value = obj[keys[i]];
    if (value != null && value !== '') return value;
  }
  return null;
}

/** 从游戏运行时兼容解析不同打包形态下的 RequestId，避免硬编码随版本漂移。 */
export function resolveRequestId(mod) {
  var roots = [
    mod,
    mod && mod.default,
    mod && mod.RequestId,
    mod && mod.default && mod.default.RequestId,
  ];
  for (var i = 0; i < roots.length; i++) {
    var value = roots[i] && roots[i].CROSS_ARENA_GET_OTHER_DEFEND;
    if (typeof value === 'number' || (typeof value === 'string' && value !== '')) return value;
  }
  return null;
}

/**
 * 统一拆解 netApi 返回值及服务端 d 包装层。
 * 返回 null 表示请求/协议异常；返回空数组表示玩家没有跨战区演习防守队列。
 */
export function parseDefenseResponse(ret) {
  if (!ret || ret.ok === false) return null;
  var data = ret.data;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch (e) {
      return null;
    }
  }
  if (data && typeof data.d === 'string') {
    try {
      data = JSON.parse(data.d);
    } catch (e) {
      return null;
    }
  } else if (data && data.d && typeof data.d === 'object') {
    data = data.d;
  }
  var list = data && data.df && data.df.list;
  if (Array.isArray(list)) return list;
  if (data == null) return [];
  if (typeof data === 'object' && Object.keys(data).length === 0) return [];
  if (data.df && data.df.list == null) return [];
  return null;
}

export function formatFullNumber(value) {
  if (value == null || value === '') return '未知';
  var string = typeof value === 'bigint' ? value.toString() : String(value);
  var match = string.match(/^(-?)(\d+)(\.\d+)?$/);
  if (!match) return string;
  return match[1] + match[2].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (match[3] || '');
}

export function formatCompactNumber(value) {
  if (value == null || value === '') return '未知';
  var number = Number(value);
  if (!Number.isFinite(number)) return String(value);
  var units = [
    { size: 1e12, suffix: 'T' },
    { size: 1e9, suffix: 'B' },
    { size: 1e6, suffix: 'M' },
    { size: 1e3, suffix: 'K' },
  ];
  for (var i = 0; i < units.length; i++) {
    if (Math.abs(number) >= units[i].size) {
      var scaled = number / units[i].size;
      var exactTenth = number % (units[i].size / 10) === 0;
      return String(exactTenth ? Number(scaled.toFixed(1)) : Math.round(scaled)) + units[i].suffix;
    }
  }
  return String(number);
}

function armyType(armyId, tableRow) {
  var row = tableRow('ARMY', armyId) || tableRow('army', armyId);
  var type = row && row.type;
  return type === 101 ||
    type === 201 ||
    type === 301 ||
    type === '101' ||
    type === '201' ||
    type === '301'
    ? String(type)
    : '未知';
}

function addDecimal(a, b) {
  try {
    return (BigInt(String(a)) + BigInt(String(b))).toString();
  } catch (e) {
    return String(a);
  }
}

function categoryName(type) {
  return { 101: '陆军', 201: '海军', 301: '空军' }[String(type)] || '未知';
}

function armyUnits(queue) {
  return Array.isArray(queue && queue.armyListNew) ? queue.armyListNew : [];
}

/** 九个上阵位置的士兵总和；extraArmy 不属于用户要求的队列统计口径。 */
export function armyTotalOf(queue) {
  return armyUnits(queue).reduce(function (total, unit) {
    return addDecimal(total, unit.armyNum || 0);
  }, '0');
}

/** 按 ARMY.type 聚合九格士兵数量，以数量最多的 101/201/301 作为主力军种。 */
export function mainArmyOf(queue, tableRow) {
  tableRow = tableRow || l10n.tableRow.bind(l10n);
  var totals = Object.create(null);
  armyUnits(queue).forEach(function (unit) {
    var type = armyType(unit.armyId, tableRow);
    totals[type] = addDecimal(totals[type] || '0', unit.armyNum || 0);
  });
  var best = null;
  Object.keys(totals).forEach(function (type) {
    if (!best || BigInt(totals[type]) > BigInt(best.count)) {
      best = { type: type, count: totals[type] };
    }
  });
  return best;
}

function heroNames(queue, tableRow) {
  tableRow = tableRow || l10n.tableRow.bind(l10n);
  var heroes = Array.isArray(queue && queue.heroList) ? queue.heroList : [];
  return heroes.map(function (hero) {
    var id = typeof hero === 'object' ? firstValue(hero, ['heroId', 'id']) : hero;
    var row = tableRow('HERO', id);
    return row && row.name != null ? l10n.text(String(row.name)) : String(id);
  });
}

function heroText(queue, tableRow) {
  return heroNames(queue, tableRow).join('、') || '无';
}

function describeQueue(queue, tableRow) {
  var main = mainArmyOf(queue, tableRow);
  return (
    (main ? categoryName(main.type) : '未知') +
    '，出征：' +
    formatCompactNumber(armyTotalOf(queue)) +
    '，英雄：' +
    heroText(queue, tableRow)
  );
}

export function describeDefense(list, tableRow) {
  tableRow = tableRow || l10n.tableRow.bind(l10n);
  if (!list.length) return { summary: '暂无队列信息', detail: '暂无队列信息' };
  return {
    summary: describeQueue(list[0], tableRow).replace('，英雄：', '\n英雄：'),
    detail: describeQueue(list[0], tableRow),
  };
}

/**
 * 解析第三方接口响应：数组 → 按 uid 命中 → 取该 uid 的第一条记录。
 * `prop` 是 JSON 字符串，需二次 parse；任何形状不符都返回 null（交上层显示“暂无战报记录”）。
 * @param {*} payload background 回传的 `data`（应为数组）
 * @param {string|number} uid 目标玩家 uid
 * @returns {Array<object>} 队列记录数组
 */
export function parsePowersRows(payload, uid) {
  if (!Array.isArray(payload)) return [];
  var target = String(uid);
  var rows = [];
  for (var i = 0; i < payload.length; i++) {
    var item = payload[i];
    if (!item || String(item.uid) !== target) continue;
    var prop = item.prop;
    if (typeof prop === 'string') {
      try {
        prop = JSON.parse(prop);
      } catch (e) {
        continue;
      }
    }
    if (!prop || typeof prop !== 'object') continue;
    rows.push({
      uid: target,
      type: item.type,
      power: item.power != null ? item.power : prop.power,
      armyNum: prop.a_num,
      armyType: prop.a_typ,
      heroes: Array.isArray(prop.heros) ? prop.heros : [],
      rid: prop.rid,
      time: prop.time,
      buff: prop.buff || null,
    });
  }
  return rows;
}

/**
 * 取战力最高的一条队列（摘要行展示用）。
 * @param {Array<object>} rows parsePowersRows 结果
 * @returns {object|null}
 */
export function pickBestRow(rows) {
  if (!Array.isArray(rows) || !rows.length) return null;
  return rows.reduce(function (best, row) {
    return Math.abs(Number(row.power) || 0) > Math.abs(Number(best.power) || 0) ? row : best;
  }, rows[0]);
}

/**
 * 单条记录（取战力最高的一条），供原生资料区摘要行使用。
 * @param {*} payload 接口响应
 * @param {string|number} uid 目标 uid
 * @returns {object|null}
 */
export function parsePowersResponse(payload, uid) {
  return pickBestRow(parsePowersRows(payload, uid));
}

/**
 * 战报 JSON 的公开地址：报文实证 `prod/{reportId 前 4 位}/{reportId}.json`
 * （dashcam 20261214T181825 的 rUrl 字段，匿名 GET 返回 200），故只要 reportId 就能拼出别人战报的地址。
 * @param {string|number} reportId 战报 id
 * @returns {string} 完整 URL；格式不符时返回空串
 */
export function reportUrlOf(reportId) {
  var id = reportId == null ? '' : String(reportId);
  if (!/^\d{6,}$/.test(id)) return '';
  return FIGHT_REPORT_BASE + id.slice(0, 4) + '/' + id + '.json';
}

/**
 * 用战报 id 拼一条「战斗邮件」交给原生战报面板。
 * 字段取自真机挂钩实录（mm.getUIPanelInfoByData 入参，2026-12-14）：
 * `isCross`/`sid` 是跨服战报定位战场的必备项，缺了就只会开出空白面板；`extendReward` 缺失会导致奖励区异常。
 * mailType 运行时从 MailType 取，不写死数值。
 * @param {object} row queueTableRowsOf 结果中的一行
 * @param {string} [toUser] 本人 uid
 * @param {object} [mailData] MailData 替身（测试注入）
 * @param {number} [sid] 战场服务器 id（缺省 0）
 * @returns {object|null}
 */
export function battleMailOfRow(row, toUser, mailData, sid) {
  if (!row || row.rid == null) return null;
  var url = reportUrlOf(row.rid);
  if (!url) return null;
  var data = mailData || game.get('MailData') || {};
  var types = data.MailType || {};
  var mailType = types.type_war != null ? types.type_war : types.type_new_battle_report;
  if (mailType == null) return null;
  var groups = data.MailShowGroupType || {};
  return {
    reportId: String(row.rid),
    rUrl: url,
    rrid: 1,
    isCross: 1,
    sid: Number(sid) || 0,
    mailId: String(row.rid),
    mailType: mailType,
    showGroupType: groups.t_battle != null ? groups.t_battle : 4,
    context: 'mail_content10001',
    title: '战报',
    content: { result: 0 },
    extendReward: { getReward: {}, lossReward: {} },
    fromUser: '0',
    fromUserInfo: '{}',
    toUser: String(toUser || ''),
    toUserInfo: '{}',
    rewardStatus: 1,
    rewardId: 0,
    reward_limit: 0,
    isFavorites: 0,
    status: 1,
    sendTime: Math.floor(Date.now() / 1000),
    xmlId: 0,
  };
}

/**
 * 原生战报面板的完整调用参数（真机 `onShow(t)` 源码实证）：
 * t[0]=邮件条目、t[1]=邮件列表、t[2]=收藏列表、t[3]=侦查列表。
 * 面板 onShow 会读 `mailDatas.length`，缺 t[1] 会抛 TypeError 中断在取战报正文之前 → 空白面板；
 * 基类用 `mailDatas.indexOf(mailData)` 定位 curIndex，故列表里必须是同一个对象引用。
 * @param {object} mail 战斗邮件条目
 * @returns {Array} 四参数
 */
export function battleMailArgs(mail) {
  return [mail, [mail], [], []];
}

/**
 * 用真实邮件条目（本地有这封邮件时）或按上述形状构造的条目调起原生战报面板。
 * @param {object} row queueTableRowsOf 结果中的一行
 * @param {string} [toUser] 本人 uid
 * @param {object} [mailData] MailData 替身（测试注入）
 * @param {number} [sid] 战场服务器 id
 * @returns {{ok:boolean, native:boolean, reason?:string}}
 */
export function openBattleReportOfRow(row, toUser, mailData, sid) {
  var mail = battleMailOfRow(row, toUser, mailData, sid);
  if (!mail) return { ok: false, native: false, reason: 'no-mail' };
  var opened = ui.openBattleReportMail.apply(ui, battleMailArgs(mail));
  if (opened && opened.ok) return { ok: true, native: true };
  log.warn('native battle report unavailable. err=%s', opened && opened.err);
  return { ok: false, native: false, reason: 'native-failed' };
}

/**
 * 战力格式化：单位固定 M。≥1e6 视为原始值需除以 1e6（与游戏 df.list[0].power 口径一致），
 * 小于 1e6 视为接口已按 M 返回（如 85.8 → 85.8M），避免把已是 M 的数值再缩一次。
 * @param {*} value 原始战力
 * @returns {string} 形如 85.8M / 40.2M
 */
export function formatPowerM(value) {
  if (value == null || value === '') return '未知';
  var number = Number(value);
  if (!isFinite(number)) return '未知';
  var scaled = Math.abs(number) >= 1e6 ? number / 1e6 : number;
  return (Math.round(scaled * 10) / 10).toFixed(1) + 'm';
}

/**
 * 英雄 id 列表 → 名称串（只取名称，不拼等级；查不到回退 id）。
 * @param {Array} heroes `prop.heros`（[{id,lv}] 或裸 id）
 * @param {Function} [tableRow] 表读取器（测试注入）
 * @returns {string}
 */
export function heroNamesOfPowers(heroes, tableRow) {
  var read = tableRow || l10n.tableRow.bind(l10n);
  return (Array.isArray(heroes) ? heroes : [])
    .map(function (hero) {
      var id = typeof hero === 'object' ? firstValue(hero, ['id', 'heroId']) : hero;
      var row = read('HERO', id);
      return row && row.name != null ? l10n.text(String(row.name)) : String(id);
    })
    .join('、');
}

/**
 * 队列摘要（原生资料区一行）：战力、出征数、军种与英雄；英雄前显式换行以复用现有渲染逻辑。
 * @param {object|null} info parsePowersResponse 结果
 * @param {Function} [tableRow] 表读取器
 * @returns {string} 无数据时返回“暂无战报记录”
 */
export function describePowersOf(info, tableRow) {
  if (!info) return '暂无战报记录';
  var names = heroNamesOfPowers(info.heroes, tableRow) || '无';
  return (
    '队列：' +
    categoryName(info.armyType) +
    '：' +
    formatPowerM(info.power) +
    '，出征：' +
    formatCompactNumber(info.armyNum) +
    '\n英雄：' +
    names
  );
}

/**
 * 战报浮层的队列详情行（点“查看”时展示）。时间按本地时区格式化，便于判断快照新旧。
 * @param {object|null} info parsePowersResponse 结果
 * @param {Function} [tableRow] 表读取器
 * @returns {Array<{label:string, value:string}>}
 */
export function reportRowsOf(info, tableRow) {
  if (!info) return [{ label: '队列', value: '暂无战报记录' }];
  var rows = [
    { label: '战力', value: formatPowerM(info.power) },
    { label: '出征', value: formatCompactNumber(info.armyNum) },
    { label: '军种', value: categoryName(info.armyType) },
    { label: '英雄', value: heroNamesOfPowers(info.heroes, tableRow) || '无' },
  ];
  if (info.time != null) {
    var at = new Date(Number(info.time) * 1000);
    rows.push({
      label: '记录时间',
      value: isNaN(at.getTime()) ? String(info.time) : at.toLocaleString(),
    });
  }
  if (info.rid != null) rows.push({ label: '战报编号', value: String(info.rid) });
  return rows;
}

function textValue(value, fallback) {
  return value == null || value === '' ? fallback : String(value);
}

/**
 * 拉取战报正文 JSON（rUrl 为公开对象，匿名可读）。
 * @param {string|number} rid 战报 id
 * @returns {Promise<object>} 战报正文
 */
export function fetchReportJson(rid) {
  var url = reportUrlOf(rid);
  if (!url) return Promise.reject(new Error('bad report id'));
  return fetch(url, { method: 'GET' }).then(function (response) {
    if (!response.ok) throw new Error('http ' + response.status);
    return response.json();
  });
}

/** @type {Object<number,string>} battle.result → 文案（1=攻方胜、2=守方胜） */
const REPORT_RESULT_TEXT = { 1: '进攻方胜利', 2: '防守方胜利' };

/**
 * 从战报正文取一方展示信息：名字取 players[0].playerInfo，兵力取 allStandings。
 * @param {object} side battle.attacker / battle.defender
 * @returns {{name:string, total:*, survival:*, dead:*, wounded:*}}
 */
function reportSideOf(side) {
  var player = side && Array.isArray(side.players) ? side.players[0] : null;
  var info = player && player.playerInfo;
  if (typeof info === 'string') {
    try {
      info = JSON.parse(info);
    } catch (e) {
      info = null;
    }
  }
  var stand = (player && player.allStandings) || (side && side.allStandings) || {};
  return {
    name: textValue(firstValue(info, ['name', 'nickname', 'username']), '未知'),
    total: stand.total,
    survival: stand.survival,
    dead: stand.dead,
    wounded: stand.wounded,
  };
}

/**
 * 战报正文 → 浮层行（结果/时间/坐标 + 攻守双方兵力与战力）。
 * 结构缺失时逐项降级为 —，不抛错；整份无法解析时返回空数组交调用方走 927 回退。
 * @param {object} json 战报正文
 * @param {string|number} rid 战报 id
 * @returns {Array<{label:string, value:string}>}
 */
export function reportDetailRows(json, rid) {
  var battle = json && json.battle;
  if (!battle) return [];
  var march = Array.isArray(battle.fightMarches) ? battle.fightMarches[0] || {} : {};
  var att = reportSideOf(battle.attacker);
  var def = reportSideOf(battle.defender);
  var rows = [
    { label: '结果', value: REPORT_RESULT_TEXT[battle.result] || '未知' },
    { label: '进攻方', value: att.name },
    {
      label: '进攻兵力',
      value: armyLineOf(att),
    },
    { label: '进攻战力', value: textValue(march.attBattlePower, '—') },
    { label: '防守方', value: def.name },
    {
      label: '防守兵力',
      value: armyLineOf(def),
    },
    { label: '防守战力', value: textValue(march.defBattlePower, '—') },
  ];
  var point = json.pointStr;
  if (point && (point.x != null || point.y != null)) {
    rows.push({
      label: '坐标',
      value: '(' + textValue(point.x, '?') + ',' + textValue(point.y, '?') + ')',
    });
  }
  if (json.logtime != null) {
    var at = new Date(Number(json.logtime) * 1000);
    rows.push({
      label: '时间',
      value: isNaN(at.getTime()) ? String(json.logtime) : at.toLocaleString(),
    });
  }
  rows.push({ label: '战报编号', value: String(rid) });
  return rows;
}

/**
 * 一方兵力 → 「总 267 · 存活 267 · 阵亡 0 · 伤兵 0」。
 * @param {{total:*, survival:*, dead:*, wounded:*}} side reportSideOf 结果
 * @returns {string}
 */
function armyLineOf(side) {
  var parts = [];
  if (side.total != null) parts.push('总 ' + formatCompactNumber(side.total));
  if (side.survival != null) parts.push('存活 ' + formatCompactNumber(side.survival));
  if (side.dead != null) parts.push('阵亡 ' + formatCompactNumber(side.dead));
  if (side.wounded != null) parts.push('伤兵 ' + formatCompactNumber(side.wounded));
  return parts.length ? parts.join(' · ') : '—';
}

function playerNameOf(comp) {
  var city = comp && comp.cityInfo;
  var tile = comp && comp.tileInfo;
  var sources = [city, tile && tile.extData, tile];
  for (var i = 0; i < sources.length; i++) {
    var info = sources[i];
    var player = firstValue(info, ['playerInfo', 'player']);
    if (typeof player === 'string') {
      try {
        player = JSON.parse(player);
      } catch (e) {
        player = null;
      }
    }
    var name =
      firstValue(player, ['username', 'name']) || firstValue(info, ['username', 'playerName']);
    if (name != null && name !== '') return String(name);
  }
  return '未知玩家';
}

function allianceIdOf(comp) {
  var info = comp && comp.cityInfo;
  return textValue(firstValue(info, ['aid', 'allianceId']), '无');
}

export function detailRowsOf(comp, list, tableRow) {
  var uid = textValue(uidOf(comp), '未知');
  var rows = [
    { label: '玩家', value: playerNameOf(comp) + '（识别码：' + uid + '）' },
    { label: '联盟ID', value: allianceIdOf(comp) },
  ];
  if (!list.length) {
    rows.push({ label: '出征', value: '暂无队列信息' });
    rows.push({ label: '英雄', value: '无' });
    return rows;
  }
  var queue = list[0];
  var main = mainArmyOf(queue, tableRow || l10n.tableRow.bind(l10n));
  rows.push({
    label: '出征',
    value: formatFullNumber(armyTotalOf(queue)) + '（主力军种：' + categoryName(main.type) + '）',
  });
  rows.push({ label: '英雄', value: heroNames(queue, tableRow).join('、') || '无' });
  return rows;
}

/** 移除浮层宿主并回调（两套浮层共用，避免关闭逻辑各写一份） */
function closeHost(host, onClose) {
  if (host.remove) host.remove();
  else if (host.parentNode) host.parentNode.removeChild(host);
  if (onClose) onClose();
}

function createDetailModal(rows, doc, onClose, hostId) {
  doc = doc || document;
  hostId = hostId || DETAIL_HOST_ID;
  var old = doc.getElementById && doc.getElementById(hostId);
  if (old && old.remove) old.remove();
  var host = doc.createElement('div');
  host.id = hostId;
  host.style.cssText = 'all:initial;';
  var root = host.attachShadow({ mode: 'open' });
  var style = doc.createElement('style');
  style.textContent = DETAIL_CSS;
  root.appendChild(style);
  var mask = doc.createElement('div');
  mask.className = 'pcd-mask';
  mask.innerHTML =
    '<section class="pcd-panel" role="dialog" aria-modal="true" aria-labelledby="pcd-title">' +
    '<header class="pcd-head"><h1 class="pcd-title" id="pcd-title">信息</h1>' +
    '<button class="pcd-close" type="button">关闭</button></header><div class="pcd-body"></div></section>';
  root.appendChild(mask);
  var body = mask.querySelector('.pcd-body');
  rows.forEach(function (row) {
    var line = doc.createElement('div');
    line.className = 'pcd-row';
    var label = doc.createElement('div');
    label.className = 'pcd-label';
    label.textContent = row.label;
    var value = doc.createElement('div');
    value.className = 'pcd-value';
    value.textContent = row.value;
    line.appendChild(label);
    line.appendChild(value);
    body.appendChild(line);
  });
  function close() {
    closeHost(host, onClose);
  }
  mask.addEventListener('click', close);
  mask.querySelector('.pcd-panel').addEventListener('click', function (event) {
    event.stopPropagation();
  });
  mask.querySelector('.pcd-close').addEventListener('click', close);
  doc.body.appendChild(host);
  mask.querySelector('.pcd-close').focus();
  return { host: host, close: close };
}

/**
 * buff 数组 → 百分比文本（默认取首值；sum 为真时累加全部，如 df=[74.5,165.3] → 239.8%；取不到给 —）。
 * @param {object|null} buff `prop.buff`
 * @param {string} key hp/ap/da/dd/df
 * @param {boolean} [sum] 是否累加数组全部数值
 * @returns {string}
 */
export function percentOf(buff, key, sum) {
  var raw = buff && buff[key];
  var value = Array.isArray(raw) ? (sum ? sumNumbers(raw) : raw[0]) : raw;
  if (value == null) return '—';
  var number = Number(value);
  return isFinite(number) ? (Math.round(number * 10) / 10).toFixed(1) + '%' : '—';
}

/**
 * 数组数值求和（跳过非数字项，全空回 null 以便上层显示 —）。
 * @param {Array} list 原始数值数组
 * @returns {number|null}
 */
function sumNumbers(list) {
  var total = null;
  for (var i = 0; i < list.length; i++) {
    var number = Number(list[i]);
    if (!isFinite(number)) continue;
    total = (total || 0) + number;
  }
  return total;
}

/**
 * 英雄 id+等级 → 名称紧跟等级（对齐参考界面“艾拉5,萨拉5”），查不到名称回退 id。
 * @param {Array} heroes `prop.heros`
 * @param {Function} [tableRow] 表读取器
 * @returns {string}
 */
export function heroNamesWithLevel(heroes, tableRow) {
  var read = tableRow || l10n.tableRow.bind(l10n);
  return (Array.isArray(heroes) ? heroes : [])
    .map(function (hero) {
      var id = typeof hero === 'object' ? firstValue(hero, ['id', 'heroId']) : hero;
      var level = typeof hero === 'object' ? firstValue(hero, ['lv', 'level']) : null;
      var row = read('HERO', id);
      var name = row && row.name != null ? l10n.text(String(row.name)) : String(id);
      return level == null ? name : name + level;
    })
    .join(',');
}

/**
 * 秒级时间戳 → YYYY-MM-DD（参考界面“更新时间”列格式）；无效值原样回显。
 * @param {*} value 秒级时间戳
 * @returns {string}
 */
export function dateOfSeconds(value) {
  if (value == null || value === '') return '—';
  var at = new Date(Number(value) * 1000);
  if (isNaN(at.getTime())) return String(value);
  var month = at.getMonth() + 1;
  var day = at.getDate();
  return at.getFullYear() + '-' + month + '-' + day;
}

/**
 * 队列记录 → 表格行模型（军种/战力/出征/生命/攻击/增伤/减伤/防御/英雄/更新时间/战报 id）。
 * @param {Array<object>} rows parsePowersRows 结果
 * @param {Function} [tableRow] 表读取器
 * @returns {Array<object>}
 */
export function queueTableRowsOf(rows, tableRow) {
  return (Array.isArray(rows) ? rows : []).map(function (row) {
    return {
      army: categoryName(row.armyType),
      power: formatPowerM(row.power),
      num: formatCompactNumber(row.armyNum),
      hp: percentOf(row.buff, 'hp'),
      ap: percentOf(row.buff, 'ap'),
      da: percentOf(row.buff, 'da'),
      dd: percentOf(row.buff, 'dd'),
      df: percentOf(row.buff, 'df', true),
      heroes: heroNamesWithLevel(row.heroes, tableRow) || '无',
      time: dateOfSeconds(row.time),
      rid: row.rid,
    };
  });
}

/** 表格列头（顺序与参考界面一致） */
const TABLE_COLUMNS = [
  '军种',
  '战力',
  '出征',
  '生命',
  '攻击',
  '增伤',
  '减伤',
  '防御',
  '英雄',
  '更新时间',
  '战报',
];

/**
 * 队列表格浮层（Shadow DOM，与游戏原生 UI 隔离）。
 * @param {Array<object>} rows queueTableRowsOf 结果
 * @param {Document} [doc] 文档替身（测试注入）
 * @param {Function} [onFort] 点击某行“战堡”回调，入参为该行模型
 * @param {Function} [onClose] 关闭回调
 * @returns {{host:object, close:Function}}
 */
export function createQueueTableModal(rows, doc, onFort, onClose) {
  doc = doc || document;
  var old = doc.getElementById && doc.getElementById(DETAIL_HOST_ID);
  if (old && old.remove) old.remove();
  var host = doc.createElement('div');
  host.id = DETAIL_HOST_ID;
  host.style.cssText = 'all:initial;';
  var root = host.attachShadow({ mode: 'open' });
  var style = doc.createElement('style');
  style.textContent = DETAIL_CSS;
  root.appendChild(style);
  var mask = doc.createElement('div');
  mask.className = 'pcd-mask';
  mask.innerHTML =
    '<section class="pcd-panel" role="dialog" aria-modal="true">' +
    '<header class="pcd-head"><h1 class="pcd-title">队列战报</h1>' +
    '<button class="pcd-close" type="button">关闭</button></header>' +
    '<div class="pcd-body"><div class="pcd-scroll"><table class="pcd-table"><thead><tr>' +
    TABLE_COLUMNS.map(function (name) {
      return '<th>' + name + '</th>';
    }).join('') +
    '</tr></thead><tbody></tbody></table></div></div></section>';
  root.appendChild(mask);
  var body = mask.querySelector('.pcd-body');
  var tbody = mask.querySelector('tbody');
  if (!rows || !rows.length) {
    body.innerHTML = '<div class="pcd-empty">暂无战报记录</div>';
  } else {
    rows.forEach(function (row) {
      var tr = doc.createElement('tr');
      [row.army, row.power, row.num, row.hp, row.ap, row.da, row.dd, row.df].forEach(
        function (value) {
          var td = doc.createElement('td');
          td.textContent = value;
          tr.appendChild(td);
        },
      );
      var heroCell = doc.createElement('td');
      heroCell.className = 'pcd-hero';
      heroCell.textContent = row.heroes;
      heroCell.title = row.heroes;
      tr.appendChild(heroCell);
      var timeCell = doc.createElement('td');
      timeCell.textContent = row.time;
      tr.appendChild(timeCell);
      var fortCell = doc.createElement('td');
      var fort = doc.createElement('button');
      fort.type = 'button';
      fort.className = 'pcd-fort';
      fort.textContent = '战报';
      fort.disabled = row.rid == null;
      fort.addEventListener('click', function (event) {
        event.stopPropagation();
        if (onFort && row.rid != null) onFort(row);
      });
      fortCell.appendChild(fort);
      tr.appendChild(fortCell);
      tbody.appendChild(tr);
    });
  }
  function close() {
    closeHost(host, onClose);
  }
  mask.addEventListener('click', close);
  mask.querySelector('.pcd-panel').addEventListener('click', function (event) {
    event.stopPropagation();
  });
  mask.querySelector('.pcd-close').addEventListener('click', close);
  doc.body.appendChild(host);
  /**
   * 让位/复位：原生战报绘制在游戏画布内，DOM 浮层天然盖在画布之上，
   * 无法让画布内容盖住 DOM。所以打开战报时只把浮层退到画布之后（保留 DOM、节点与滚动位置），
   * 战报关闭后立刻复位并淡入，避免“浮层消失又出现”的突兀。
   * @param {boolean} visible 是否回到画布之上
   */
  function setVisible(visible) {
    host.style.setProperty('--pcd-z', visible ? '2147483646' : '-1');
    host.style.setProperty('--pcd-opacity', visible ? '1' : '0');
    host.style.pointerEvents = visible ? '' : 'none';
  }
  return {
    host: host,
    close: close,
    hide: function () {
      setVisible(false);
    },
    show: function () {
      setVisible(true);
    },
  };
}

export function uidOf(comp) {
  var city = comp && comp.cityInfo;
  var pid = firstValue(city, ['pid']);
  if (pid != null) return String(pid);
  var sources = [city, comp && comp.tileInfo, comp && comp._cityInfo, comp && comp._tileInfo, comp];
  for (var i = 0; i < sources.length; i++) {
    var uid = firstValue(sources[i], ['uid', 'UID', 'playerUid', 'targetUid']);
    if (uid != null) return String(uid);
  }
  return '';
}

function child(node, name) {
  if (!node) return null;
  if (node.getChildByName) return node.getChildByName(name);
  var children = node.children || [];
  for (var i = 0; i < children.length; i++) if (children[i].name === name) return children[i];
  return null;
}

function findNamed(root, name) {
  if (!root) return null;
  if (root.name === name) return root;
  var children = root.children || [];
  for (var i = 0; i < children.length; i++) {
    var found = findNamed(children[i], name);
    if (found) return found;
  }
  return null;
}

function cloneNode(ccApi, template, name) {
  if (!template || !ccApi || typeof ccApi.instantiate !== 'function') return null;
  var node = ccApi.instantiate(template);
  if (!node) return null;
  node.name = name;
  node.active = true;
  return node;
}

function buttonComponent(node, ccApi) {
  return node && node.getComponent && ccApi && ccApi.Button
    ? node.getComponent(ccApi.Button)
    : null;
}

function prepareButton(node, ccApi) {
  if (!node) return;
  if (typeof node.off === 'function') node.off();
  var button = buttonComponent(node, ccApi);
  if (button) button.clickEvents = [];
  var content = child(node, 'New Layout');
  var labelNode = content && child(content, 'New Label');
  if (labelNode && typeof labelNode.removeComponent === 'function') {
    labelNode.removeComponent('LocalComponent');
  }
  var cost = content && child(content, 'New Layout');
  if (cost) content.removeChild(cost);
}

function labelOf(node, ccApi) {
  if (!node || !ccApi || !ccApi.Label) return null;
  var label = node.getComponent && node.getComponent(ccApi.Label);
  if (label) return label;
  var children = node.children || [];
  for (var i = 0; i < children.length; i++) {
    label = labelOf(children[i], ccApi);
    if (label) return label;
  }
  return node.addComponent ? node.addComponent(ccApi.Label) : null;
}

function setText(node, text, ccApi) {
  var label = labelOf(node, ccApi);
  if (label) label.string = text;
}

function findLabelContaining(root, ccApi, text) {
  if (!root || !ccApi || !ccApi.Label) return null;
  var label = root.getComponent && root.getComponent(ccApi.Label);
  if (label && String(label.string || '').indexOf(text) !== -1) return label;
  var children = root.children || [];
  for (var i = 0; i < children.length; i++) {
    var found = findLabelContaining(children[i], ccApi, text);
    if (found) return found;
  }
  return null;
}

function layoutNodeOf(comp) {
  var layout = comp && comp.BtnLayout;
  if (layout && layout.node) layout = layout.node;
  if (layout && typeof layout.addChild === 'function') return layout;
  return findNamed(comp && comp.node, 'BtnLayout');
}

var trackingControls = null;

export function setCityTrackingControls(controls) {
  trackingControls = controls;
  if (installed) installed.controller.refreshTracking();
}

/**
 * 直接请求第三方队列接口（在游戏页面世界内发 fetch）。
 * 不走 background：feat 运行在页面世界（MAIN），那里没有 chrome.runtime（shell.js 判据），
 * 经 SW 代理会在 sendMessage 前就抛 runtime unavailable；而该接口本身允许游戏页 Origin
 * （样例请求 Origin=https://warh5.rivergame.net 可成功），故页面内直连即可。
 * @param {string|number} uid 目标玩家 uid
 * @returns {Promise<Array>} 接口返回的队列数组
 */
export function defaultRequestPowers(uid) {
  var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  var timer = ctrl
    ? setTimeout(function () {
        ctrl.abort();
      }, POWERS_TIMEOUT_MS)
    : 0;
  return fetch(POWERS_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      act: 'get',
      uid: REQUESTER_UID,
      token: POWERS_TOKEN,
      uids: [String(uid)],
    }),
    signal: ctrl ? ctrl.signal : undefined,
  })
    .then(function (response) {
      if (!response.ok) throw new Error('http ' + response.status);
      return response.json();
    })
    .then(function (json) {
      if (!Array.isArray(json)) throw new Error('response is not an array');
      return json;
    })
    .finally(function () {
      if (timer) clearTimeout(timer);
    });
}

/**
 * 927 回包 → 战报报头行（只排标题/时间这类稳定字段，不逐条 dump 原始键）。
 * @param {object|null} data 927 回包 data（可能含 reportStr 字符串）
 * @returns {Array<{label:string, value:string}>}
 */
export function reportHeaderRows(data) {
  if (!data || typeof data !== 'object') return [];
  var report = data.reportStr;
  if (typeof report === 'string') {
    try {
      report = JSON.parse(report);
    } catch (e) {
      report = null;
    }
  }
  if (!report || typeof report !== 'object') report = data;
  var rows = [];
  var title = firstValue(report, ['title', 'reportName', 'name', 'subject']);
  if (title) rows.push({ label: '战报', value: String(title) });
  var time = firstValue(report, ['time', 'reportTime', 'battleTime']);
  if (time != null) {
    var at = new Date(Number(time) * 1000);
    rows.push({
      label: '战报时间',
      value: isNaN(at.getTime()) ? String(time) : at.toLocaleString(),
    });
  }
  return rows;
}

/**
 * 原生战报面板的战场服号：取城市信息里的服号字段（面板“战场 Sxxx”用），取不到给 0。
 * @param {object} comp 原生城防弹窗组件
 * @returns {number}
 */
function sidOf(comp) {
  var number = Number(firstValue(comp && comp.cityInfo, ['sid', 'serverId']));
  return isFinite(number) && number > 0 ? number : 0;
}

/**
 * 延时（原生面板渲染探测用；测试注入同步版避免真等）。
 * @param {number} ms 毫秒
 * @returns {Promise<void>}
 */
function defaultWait(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

/**
 * 管理单个活动城市弹窗的请求、缓存、节点挂载与还原。
 * deps 可注入游戏 API、Cocos 和时钟，既隔离运行时漂移，也便于测试完整生命周期。
 */
export function createIntelController(deps) {
  var api = deps.netApi;
  var gameApi = deps.game;
  var ccApi = deps.cc || globalThis.cc;
  var mine = deps.myUid || gameData.myUidStr;
  var now = deps.now || Date.now;
  var tableRow = deps.tableRow || l10n.tableRow.bind(l10n);
  var openDetailModal = deps.createDetailModal || createDetailModal;
  var openTableModal = deps.createQueueTableModal || createQueueTableModal;
  var askPowers = deps.requestPowers || defaultRequestPowers;
  var cache = new Map();
  var inFlight = new Map();
  var generation = 0;
  var active = null;
  var view = null;
  var detailModal = null;
  var reportModal = null;

  function hide(comp) {
    if (comp && active && active.comp !== comp) return;
    generation++;
    active = null;
    if (detailModal) detailModal.close();
    detailModal = null;
    if (reportModal) reportModal.close();
    reportModal = null;
    var previous = view;
    view = null;
    if (!previous) return;
    try {
      for (var row of previous.intelRows) {
        row.node.removeFromParent();
        row.node.destroy();
      }
    } finally {
      for (var button of [previous.button, previous.trackingButton]) {
        if (!button) continue;
        if (button.parent) {
          button.removeFromParent ? button.removeFromParent() : button.parent.removeChild(button);
        }
        if (button.destroy) button.destroy();
      }
      resizeSummary(previous, 0);
    }
  }

  function showDetail() {
    if (!view || detailModal) return;
    var rows = view.rows || [];
    if (!rows.length) return;
    openTable(rows);
    var button = buttonComponent(view.button, ccApi);
    if (button) button._pressed = false;
  }

  /**
   * 点“查看”：弹出多队列表格（军种/战力/出征/各项加成/英雄/更新时间/战报）。
   * @param {Array<object>} rows parsePowersRows 结果
   */
  function openTable(rows) {
    var sid = sidOf(view && view.comp);
    detailModal = openTableModal(
      queueTableRowsOf(rows, tableRow),
      deps.document,
      function (row) {
        openReport(row, sid);
      },
      function () {
        detailModal = null;
      },
    );
  }

  /**
   * 点某行“战报”：先用战报 id + rUrl 拼战斗邮件条目调原生战报面板（与游戏邮件入口同源），
   * 原生打不开、或开出后两拍仍无任何数据文本（空白面板）时回退到自渲染，绝不静默失败。
   * @param {object} row queueTableRowsOf 结果中的一行
   * @param {number} sid 战场服号（原生面板“战场 Sxxx”用，取不到为 0）
   */
  function openReport(row, sid) {
    var rid = row && row.rid;
    var rows = [
      { label: '军种', value: row.army },
      { label: '战力', value: row.power },
      { label: '出征', value: row.num },
      { label: '更新时间', value: row.time },
      { label: '战报编号', value: String(rid) },
    ];
    var finish = function (extra) {
      if (reportModal) return;
      reportModal = openDetailModal(
        extra && extra.length ? extra : rows,
        deps.document,
        function () {
          reportModal = null;
          showTable();
        },
        REPORT_HOST_ID,
      );
    };
    if (rid == null) {
      finish(null);
      return;
    }
    if (tryNativeReport(row, sid)) {
      hideTable();
      watchNativeReportClosed();
      settleNative(row, rows, finish);
      return;
    }
    hideTable();
    renderReport(rid, rows, finish);
  }

  /** 让位队列表格：原生战报在游戏画布内，只能让浮层退到画布之后，DOM 与滚动位置都保留。 */
  function hideTable() {
    if (detailModal && detailModal.hide) detailModal.hide();
  }

  /** 复位队列表格（战报关闭或被兜底替换后），带淡入，避免“消失又出现”的突兀。 */
  function showTable() {
    if (detailModal && detailModal.show) detailModal.show();
  }

  /**
   * 原生战报关闭后把队列表格复位：先给 600ms 让面板挂进数据池，
   * 之后每 100ms 探一次，连续两拍（约 200ms）看不到面板节点即认定已关闭并立即复位；
   * 若表格已被用户关掉或已切到自渲染浮层则不再处理，最长等 2 分钟后强制复位。
   */
  function watchNativeReportClosed() {
    var opened =
      deps.nativeReportOpen ||
      function () {
        return ui.battleReportOpen();
      };
    var wait = deps.wait || defaultWait;
    var absent = 0;
    var ticks = 0;
    var tick = function () {
      if (!detailModal || reportModal) return;
      ticks++;
      if (opened()) absent = 0;
      else absent++;
      if (absent >= 2 || ticks > 240) {
        showTable();
        return;
      }
      wait(NATIVE_CLOSE_POLL_MS).then(tick);
    };
    wait(WATCH_GRACE_MS).then(tick);
  }

  /**
   * 原生战报面板入口（测试可注入，避免单测触 UIManager）。
   * @param {object} row 表格行
   * @param {number} sid 战场服号
   * @returns {boolean} OpenUI 是否受理
   */
  function tryNativeReport(row, sid) {
    var open = deps.openNativeReport || openBattleReportOfRow;
    try {
      var result = open(row, mine(), undefined, sid);
      return !!(result && result.ok);
    } catch (e) {
      log.warn('native report open threw. err=%s', e && e.message);
      return false;
    }
  }

  /**
   * 原生面板空白兜底：条目是按战报 id 拼的，取不到正文时原生会开出全空面板，
   * 故在 1.2s / 2.4s 两拍确认面板里仍没有任何数字文本，就关掉它改自渲染。
   * @param {object} row 表格行
   * @param {Array} rows 队列自身信息行
   * @param {Function} finish 展示回调
   */
  function settleNative(row, rows, finish) {
    var rendered =
      deps.nativeReportRendered ||
      function () {
        return ui.battleReportRendered();
      };
    var wait = deps.wait || defaultWait;
    var attempt = 0;
    var check = function () {
      if (rendered()) return;
      attempt++;
      if (attempt < NATIVE_PROBE_TIMES) {
        wait(NATIVE_PROBE_MS).then(check);
        return;
      }
      log.warn('native report blank, fallback to rUrl. rid=%s', row && row.rid);
      try {
        ui.closeTop();
      } catch (e) {
        log.debug('close blank report failed: %s', e && e.message);
      }
      renderReport(row && row.rid, rows, finish);
    };
    wait(NATIVE_PROBE_MS).then(check);
  }

  /**
   * 自渲染兜底：拉 rUrl 战报正文，正文取不到（无 rid / 网络失败 / 畸形）再退回 927 报头。
   * @param {string|number} rid 战报 id
   * @param {Array} rows 队列自身信息行
   * @param {Function} finish 展示回调
   */
  function renderReport(rid, rows, finish) {
    if (rid == null) {
      finish(null);
      return;
    }
    fetchReportJson(rid)
      .then(function (json) {
        var detail = reportDetailRows(json, rid);
        finish(detail.length ? detail : null);
      })
      .catch(function (error) {
        log.warn(
          'report fetch failed, fallback to 927. rid=%s err=%s',
          rid,
          error && error.message,
        );
        fallbackReport(rid, rows, finish);
      });
  }

  /**
   * rUrl 取不到时的兜底：发 927 MAIL_GETREPORT 读报头，仅补标题与时间。
   * @param {string|number} rid 战报 id
   * @param {Array<{label:string,value:string}>} rows 队列自身信息行
   * @param {Function} finish 展示回调
   */
  function fallbackReport(rid, rows, finish) {
    if (!api || typeof api.sendGuarded !== 'function') {
      finish(null);
      return;
    }
    Promise.resolve()
      .then(function () {
        return api.sendGuarded(CMD_MAIL_GETREPORT, { reportId: String(rid) });
      })
      .then(function (ret) {
        var data = ret && ret.data;
        if (typeof data === 'string') {
          try {
            data = JSON.parse(data);
          } catch (e) {
            data = null;
          }
        }
        finish(reportHeaderRows(data));
      })
      .catch(function (error) {
        log.warn('report query failed. rid=%s', rid, error);
        finish(null);
      });
  }

  function trackingFor(panel) {
    if (view !== panel || panel.account !== mine() || panel.uid !== uidOf(panel.comp)) return null;
    return deps.trackingControls || trackingControls;
  }

  function refreshTracking() {
    if (!view || !view.trackingButton) return;
    var controls = trackingFor(view);
    var status = controls && controls.status(view.comp);
    setText(view.trackingButton, status ? '停止跟踪' : '跟踪', ccApi);
    var button = buttonComponent(view.trackingButton, ccApi);
    if (button) button.interactable = status != null;
  }

  function mount(comp, uid, gen) {
    var activeMatch = !!(
      active &&
      active.comp === comp &&
      active.uid === uid &&
      generation === gen
    );
    var root = comp && comp.node;
    var layout = layoutNodeOf(comp);
    var buttonTemplate = child(layout, 'BtnAttack');
    if (!activeMatch || !root || !layout || !ccApi || !ccApi.Node) return false;
    var button = cloneNode(ccApi, buttonTemplate, DETAIL_BUTTON_NAME);
    if (!button) return false;
    var levelRow = comp.levelLabel?.node?.parent;
    var infoGroup = levelRow?.parent;
    var Layout = ccApi.Layout;
    var infoLayout = Layout && infoGroup?.getComponent(Layout);
    var statusLabel = null;
    var intelRows = [];
    if (
      infoLayout?.enabled &&
      infoLayout.type === Layout.Type.VERTICAL &&
      infoLayout.verticalDirection === Layout.VerticalDirection.TOP_TO_BOTTOM &&
      infoLayout.resizeMode === Layout.ResizeMode.CONTAINER
    ) {
      // 仅在已验证的布局中追加：城市状态必须是资料区最后一个可见行。
      var statusRow = infoGroup.children.filter((row) => row.active).at(-1);
      statusLabel = findLabelContaining(statusRow, ccApi, '城市状态');
      if (statusRow && statusRow !== levelRow && statusLabel) {
        var rowIndex = infoGroup.children.indexOf(statusRow) + 1;
        var node = cloneNode(ccApi, levelRow, INTEL_LABEL_NAME);
        if (node) {
          var title = child(node, 'levelLabel');
          var value = child(node, 'levelNumLabel');
          var label = title?.getComponent(ccApi.Label);
          if (!label || !value) {
            node.destroy();
          } else {
            title.removeComponent('LocalComponent');
            value.removeFromParent();
            value.destroy();
            label.overflow = ccApi.Label.Overflow.SHRINK;
            label.enableWrapText = false;
            title.width = node.width;
            node.active = true;
            infoGroup.addChild(node);
            node.setSiblingIndex(rowIndex);
            intelRows.push({
              node,
              label,
              height: node.height,
              textHeight: title.height,
              textY: title.y,
            });
          }
        }
      }
    }
    prepareButton(button, ccApi);
    var detailButton = buttonComponent(button, ccApi);
    if (detailButton && ccApi.Color) {
      var darkGreen = new ccApi.Color(25, 145, 55, 255);
      detailButton.normalColor = darkGreen;
      (detailButton.target || button).color = darkGreen;
    }
    layout.addChild(button);
    setText(button, '查看', ccApi);
    var trackingButton = cloneNode(ccApi, button, 'pocketcc_city_tracking');
    var touch = ccApi.Node.EventType ? ccApi.Node.EventType.TOUCH_END : 'touchend';
    if (button.on) button.on(touch, showDetail);
    var panel = {
      comp: comp,
      uid: uid,
      account: mine(),
      root: root,
      layout: layout,
      button: button,
      trackingButton: trackingButton,
      statusLabel: statusLabel,
      intelRows: intelRows,
      infoLayout: infoLayout,
      summaryText: '正在加载城防情报…',
      list: null,
      rows: [],
    };
    view = panel;
    if (trackingButton) {
      layout.addChild(trackingButton);
      trackingButton.on(touch, function () {
        var controls = trackingFor(panel);
        if (!controls) return;
        controls.toggle(comp);
        refreshTracking();
      });
      refreshTracking();
    }
    renderSummary();
    return true;
  }

  // desnode 参与纵向排版，皮肤底板 bg2 只有顶部约束，不能靠外框拉伸。
  function resizeSummary(panel, extra) {
    if (!extra && !panel.sizing) return;
    if (!panel.sizing) {
      var frame = child(panel.root, '2nd_bg_3');
      var desc = child(frame, 'desnode');
      var outer = frame?.getComponent(ccApi.Layout);
      if (!desc || !outer?.enabled || outer.type !== ccApi.Layout.Type.VERTICAL) return;
      if (outer.resizeMode !== ccApi.Layout.ResizeMode.CONTAINER) return;
      var skin = findNamed(frame, 'bgnode（节点内资源需根据皮肤显示替换）');
      var content = child(skin, 'Content');
      var plate = child(content, 'bg2');
      var arrow = child(panel.root, 'arrow');
      panel.sizing = {
        desc,
        outer,
        plate,
        arrow,
        height: desc.height,
        plateHeight: plate?.height,
        rootHeight: panel.root.height,
        arrowY: arrow?.y,
        widgets: [content, child(content, 'bg1'), plate, child(panel.root, 'New Node')]
          .map((node) => node?.getComponent(ccApi.Widget))
          .filter(Boolean),
        // 中心锚点增高后，保持无 Widget 的原生资料相对顶边不动。
        items: desc.children
          .filter((node) => !node.getComponent(ccApi.Widget)?.enabled)
          .map((node) => ({ node, y: node.y })),
      };
    }
    var size = panel.sizing;
    // 下次 show 才清理旧视图时，原生节点可能已被销毁或正在等待帧末销毁。
    if (!ccApi.isValid(panel.root, true) || !ccApi.isValid(size.desc, true)) return;
    size.desc.height = size.height + extra;
    for (var item of size.items) {
      if (!ccApi.isValid(item.node, true) || item.node.parent !== size.desc) continue;
      item.node.y = item.y + extra * (1 - size.desc.anchorY);
    }
    if (ccApi.isValid(size.plate, true)) size.plate.height = size.plateHeight + extra;
    panel.root.height = size.rootHeight + extra;
    if (ccApi.isValid(size.arrow, true)) {
      size.arrow.y = size.arrowY + extra * (size.arrowY < 0 ? -1 : 1) * 0.5;
    }
    if (ccApi.isValid(size.outer, true)) size.outer.updateLayout();
    for (var widget of size.widgets) {
      if (ccApi.isValid(widget, true)) widget.updateAlignment();
    }
  }

  function renderSummary() {
    var { intelRows, infoLayout, layout } = view;
    if (!intelRows.length) return;
    // 原生资料区始终只增加一个子节点，英雄信息通过显式换行显示。
    var row = intelRows[0];
    var hasHeroes = view.summaryText.includes('\n');
    var extra = hasHeroes ? row.height + infoLayout.spacingY : 0;
    // 城皮预览会盖住出征数量。只在可撑高的弹窗内给双行摘要留上边距。
    var gap = hasHeroes && child(view.root, '2nd_bg_3') ? 16 : 0;
    row.node.height = row.height + extra + gap;
    row.label.node.height = row.textHeight + extra;
    row.label.node.y = row.textY - gap / 2;
    row.label.string = view.summaryText;
    infoLayout.updateLayout();
    layout.getComponent(ccApi.Layout)?.updateLayout();
    resizeSummary(view, extra + gap);
  }

  function update(status, list) {
    if (!view) return;
    if (status === 'success') {
      var described = describeDefense(list, tableRow);
      view.summaryText = described.summary;
      view.list = list;
    } else if (status === 'missing') {
      view.summaryText = '当前版本暂不支持城防情报';
      view.list = null;
    } else {
      view.summaryText = '暂时无法读取城防情报';
      view.list = null;
    }
    renderSummary();
  }

  /** 新数据源的展示入口：rows 为 parsePowersRows 结果；摘要取战力最高的一条。 */
  function updatePowers(status, rows) {
    if (!view) return;
    if (status === 'success' && rows && rows.length) {
      view.summaryText = describePowersOf(pickBestRow(rows), tableRow);
      view.rows = rows;
    } else {
      view.summaryText = status === 'empty' ? '暂无战报记录' : '暂时无法读取';
      view.rows = [];
    }
    renderSummary();
  }

  /**
   * 第三方接口取数（当前数据源）：按 UID 30s 缓存 + 在途去重，返回该 UID 的全部队列。
   * @param {string} uid 目标玩家 uid
   * @returns {Promise<Array<object>>} parsePowersRows 结果
   */
  function requestPowers(uid) {
    var hit = cache.get(uid);
    if (hit && now() - hit.time < CACHE_MS) return Promise.resolve(hit.rows);
    if (inFlight.has(uid)) return inFlight.get(uid);
    var promise = Promise.resolve()
      .then(function () {
        return askPowers(uid);
      })
      .then(function (payload) {
        var rows = parsePowersRows(payload, uid);
        if (!rows.length) {
          var empty = new Error('no queue record');
          empty.code = 'EMPTY';
          throw empty;
        }
        cache.set(uid, { time: now(), rows: rows });
        return rows;
      })
      .finally(function () {
        inFlight.delete(uid);
      });
    inFlight.set(uid, promise);
    return promise;
  }

  /**
   * 旧数据源：跨战区演习防守队列（CROSS_ARENA_GET_OTHER_DEFEND）。
   * 2026-12-14 起停用，仅保留代码用于回退：把 show() 里的 requestPowers 换回本函数即可恢复。
   */
  function request(uid, comp) {
    var hit = cache.get(uid);
    if (hit && now() - hit.time < CACHE_MS) return Promise.resolve(hit.list);
    if (inFlight.has(uid)) return inFlight.get(uid);
    var cmd = resolveRequestId(gameApi.get('RequestId'));
    if (cmd == null) {
      var unavailable = new Error('CROSS_ARENA_GET_OTHER_DEFEND unavailable');
      unavailable.code = 'REQUEST_ID_MISSING';
      return Promise.reject(unavailable);
    }
    var promise = Promise.resolve()
      .then(function () {
        return api.sendGuarded(cmd, { uid: uid, detail: 1 }, { nativeTarget: comp });
      })
      .then(function (ret) {
        var list = parseDefenseResponse(ret);
        if (!list) throw new Error('invalid defense response');
        cache.set(uid, { time: now(), list: list });
        return list;
      })
      .finally(function () {
        inFlight.delete(uid);
      });
    inFlight.set(uid, promise);
    return promise;
  }

  function show(comp) {
    var uid = uidOf(comp);
    if (!uid || !comp.node || comp.node.activeInHierarchy === false) return null;
    if (Number(comp._btnType) === SELF_BTN_TYPE || uid === String(mine() || '')) {
      hide();
      return Promise.resolve(null);
    }
    hide();
    var gen = generation;
    active = { comp: comp, uid: uid };
    if (!mount(comp, uid, gen)) {
      active = null;
      return null;
    }
    // 当前数据源为第三方接口；回退旧协议时把 requestPowers 换成 request(uid, comp)。
    return requestPowers(uid)
      .then(function (info) {
        if (active && active.comp === comp && active.uid === uid && generation === gen) {
          updatePowers('success', info);
        }
        return info;
      })
      .catch(function (error) {
        if (active && active.comp === comp && active.uid === uid && generation === gen) {
          updatePowers(error && error.code === 'EMPTY' ? 'empty' : 'failure');
          log.warn('powers request failed. uid=%s;err=%s', uid, error && error.message);
        }
        return null;
      });
  }

  return {
    show: show,
    disable: hide,
    refreshTracking: refreshTracking,
    request: request,
    requestPowers: requestPowers,
    // 旧协议展示入口（回退用）：与 request 配套，改回 show() 的取数调用即可恢复
    update: update,
    cache: cache,
    inFlight: inFlight,
    state: function () {
      return active;
    },
    view: function () {
      return view;
    },
  };
}

function wrapBefore(proto, name, before) {
  var hadOwn = Object.prototype.hasOwnProperty.call(proto, name);
  var original = typeof proto[name] === 'function' ? proto[name] : null;
  var wrapper = function () {
    before(this);
    return original ? original.apply(this, arguments) : undefined;
  };
  proto[name] = wrapper;
  return restore(proto, name, hadOwn, original, wrapper);
}

function restore(proto, name, hadOwn, original, wrapper) {
  return function () {
    if (proto[name] !== wrapper) return;
    if (hadOwn) proto[name] = original;
    else delete proto[name];
  };
}

// 同一游戏类原型只安装一次，显示后挂载，关闭前清理。
var installationByPrototype = new WeakMap();
export function installCityDefenseIntel(deps) {
  var mod = deps.game.get('NWorldCityPopup');
  var Klass = mod && (mod.default || mod);
  if (typeof Klass?.prototype?.onShow !== 'function') return null;
  var existing = installationByPrototype.get(Klass.prototype);
  if (existing) return existing;
  var controller = createIntelController(deps);
  var proto = Klass.prototype;
  var hadShow = Object.prototype.hasOwnProperty.call(proto, 'onShow');
  var originalShow = proto.onShow;
  var alive = true;
  function onShow() {
    var result = originalShow.apply(this, arguments);
    if (alive) {
      try {
        controller.show(this);
      } catch (error) {
        log.warn('NWorldCityPopup onShow wrapper threw.', error);
      }
    }
    return result;
  }
  proto.onShow = onShow;
  var restores = [
    restore(proto, 'onShow', hadShow, originalShow, onShow),
    wrapBefore(proto, 'onDisable', function (comp) {
      if (alive) controller.disable(comp);
    }),
  ];
  var installation = {
    controller: controller,
    uninstall: function () {
      alive = false;
      controller.disable();
      restores.forEach(function (restoreFn) {
        restoreFn();
      });
      if (installationByPrototype.get(Klass.prototype) === installation) {
        installationByPrototype.delete(Klass.prototype);
      }
    },
  };
  installationByPrototype.set(Klass.prototype, installation);
  return installation;
}

var installed = null;
var retry = setInterval(function () {
  if (installed || !netApi) return;
  if (typeof netApi.install === 'function' && !netApi.install()) return;
  installed = installCityDefenseIntel({ game: game, netApi: netApi });
  if (installed) clearInterval(retry);
}, RETRY_MS);
if (retry && typeof retry.unref === 'function') retry.unref();
