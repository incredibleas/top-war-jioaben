/**
 * 寻宝行会纯模型：严格筛选高级守卫、解析消息/地图实体、解码 server point id、
 * 构造与客户端一致的 902 载荷，并判定日限与重复行军。无 I/O、无游戏符号依赖。
 */
import { parseData } from '../../../core/util.js';
import {
  BOSS_MESSAGE_TYPE,
  DAILY_LIMIT,
  HIGH_QUALITY,
  TREASURE_MARCH_TYPE,
  TREASURE_POINT_TYPE,
} from './constants.js';

/** @type {number} 本服常规地图 point id 的位宽（gameXMax=816，ceil(log2(408))=9） */
const POINT_ID_BITS = 9;
/** @type {number} point id 低位掩码 */
const POINT_ID_MASK = (1 << POINT_ID_BITS) - 1;
/** @type {number} game 坐标横向格数（点号按 cols=408 编码） */
const POINT_ID_COLS = 512;
/** @type {number} 本服最大横向 game 坐标（合法范围 0..815） */
const GAME_X_MAX = 815;
/** @type {number} 本服最大纵向 game 坐标（合法范围 0..951） */
const GAME_Y_MAX = 951;

/**
 * 严格整数：只接受 number 或十进制数字串；拒绝布尔、数组、对象、浮点和空串。
 * @param {*} value
 * @param {number} [min]
 * @param {number} [max]
 * @returns {number|null}
 */
function strictInt(value, min, max) {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) return null;
  } else if (typeof value === 'string' && /^\d+$/.test(value)) {
    if (!Number.isSafeInteger(Number(value))) return null;
  } else {
    return null;
  }
  const n = Number(value);
  if (min != null && n < min) return null;
  if (max != null && n > max) return null;
  return n;
}

/**
 * 读 Int64/普通 id 的字符串形态；拒绝对象与精度已丢失的 number。
 * @param {*} value
 * @returns {string}
 */
export function stringId(value) {
  if (typeof value === 'string') return value.trim() === '' ? '' : value;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  return '';
}

/**
 * 归一化用户预设队列：保序、去重，只接受 1..8。
 * @param {*} raw
 * @returns {number[]}
 */
export function normalizePresets(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const value of raw) {
    const n = strictInt(value, 1, 8);
    if (n != null && out.indexOf(n) < 0) out.push(n);
  }
  return out;
}

/**
 * 坐标去重键；坐标是跨消息/推送稳定的目标识别键，守卫 id 则用于跨刷新去重。
 * @param {number} x
 * @param {number} y
 * @returns {string}
 */
export function coordinateKey(x, y) {
  return x + ':' + y;
}

/**
 * 地图实体 → 高级守卫候选。只有 pointType=32 且 tmwb.quality=2 才放行；
 * 缺少 tmwb/id/坐标或坐标越界一律拒绝，绝不用 power/配置怪物 id 猜品质。
 * 原始报文使用 point.tmwb；同时兼容地图封装对象的 m/extData 嵌套形态。
 * @param {*} point 901 pointList / 10018 pointInfos 原始项
 * @returns {{id:string,x:number,y:number,quality:number,pointId:string}|null}
 */
export function parseGuardPoint(point) {
  if (!point || typeof point !== 'object') return null;
  if (strictInt(point.pointType) !== TREASURE_POINT_TYPE) return null;
  const m = point.m && typeof point.m === 'object' ? point.m : null;
  const extData = point.extData && typeof point.extData === 'object' ? point.extData : null;
  const nestedExtData = m && m.extData && typeof m.extData === 'object' ? m.extData : null;
  const tmwb =
    point.tmwb ||
    (m && m.tmwb) ||
    (extData && extData.tmwb) ||
    (nestedExtData && nestedExtData.tmwb);
  if (!tmwb || typeof tmwb !== 'object') return null;
  if (strictInt(tmwb.quality) !== HIGH_QUALITY) return null;
  const id = stringId(tmwb.id);
  const x = strictInt(point.x, 0, GAME_X_MAX);
  const y = strictInt(point.y, 0, GAME_Y_MAX);
  if (!id || x == null || y == null) return null;
  return {
    id,
    x,
    y,
    quality: HIGH_QUALITY,
    pointId: stringId(point.id),
  };
}

/**
 * 解码服务端 point id（复刻 GameTools.getWorldPosByServerPointId 的常规地图分支）。
 * 先做安全整数与坐标范围校验，避免 Int64 或非法值被位运算静默截断；解码口径与客户端一致，
 * 不额外要求逆编码（奇偶行存在客户端同样接受的非规范点号）。
 * @param {*} serverPointId
 * @returns {{x:number,y:number}|null}
 */
export function decodeServerPointId(serverPointId) {
  const id = strictInt(serverPointId, 1, 0x7fffffff);
  if (id == null) return null;
  const shifted = id - 1;
  const y = Math.floor(shifted / POINT_ID_COLS);
  let x = (shifted & POINT_ID_MASK) * 2;
  if (y & 1) x += 1;
  if (x > GAME_X_MAX || y > GAME_Y_MAX) return null;
  return { x, y };
}

/**
 * 解析 1680 的 selfDataList/otherDataList，只保留未过期的高级守卫消息。
 * 消息 data 是 JSON 字符串；bossPt 先解成坐标，随后仍必须由 901 现场实体复核。
 * @param {*} outer parseData 后的 1680 应答
 * @param {number} nowSec 当前服务器秒（0 表示不做到期过滤）
 * @returns {Array<{x:number,y:number,key:string,bossPt:string,messageId:string}>}
 */
export function parseBossMessages(outer, nowSec) {
  if (!outer || typeof outer !== 'object') return [];
  const out = [];
  const lists = [outer.selfDataList, outer.otherDataList];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const message of list) {
      if (!message || typeof message !== 'object') continue;
      if (strictInt(message.type) !== BOSS_MESSAGE_TYPE) continue;
      const end = strictInt(message.endTime, 1);
      if (nowSec > 0 && (end == null || end <= nowSec)) continue;
      const data = parseData(message.data);
      if (!data || strictInt(data.quality) !== HIGH_QUALITY) continue;
      const pos = decodeServerPointId(data.bossPt);
      if (!pos) continue;
      out.push({
        ...pos,
        key: coordinateKey(pos.x, pos.y),
        bossPt: String(data.bossPt),
        messageId: stringId(message.id),
      });
    }
  }
  return out;
}

/**
 * 单条 10725/10726 消息按同一严格规则解析。
 * @param {*} payload 推送载荷
 * @param {number} nowSec
 * @returns {Array<{x:number,y:number,key:string,bossPt:string,messageId:string}>}
 */
export function parseBossMessagePush(payload, nowSec) {
  return parseBossMessages({ selfDataList: [payload] }, nowSec);
}

/**
 * 批量提取 10018 中的高级守卫；非数组/非高级项静默忽略。
 * 带 k 的推送必须属于当前服务器，避免跨区视口把别服坐标误当成本服候选。
 * @param {*} payload 推送载荷
 * @param {number} [serverId] 当前本服服号；传入时按推送 k 严格过滤
 * @returns {Array<{id:string,x:number,y:number,quality:number,pointId:string,key:string}>}
 */
export function parseTilePush(payload, serverId) {
  const data = parseData(payload);
  const list = data && data.pointInfos;
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const point of list) {
    if (serverId > 0 && point && point.k != null && strictInt(point.k) !== serverId) continue;
    const guard = parseGuardPoint(point);
    if (guard) out.push({ ...guard, key: coordinateKey(guard.x, guard.y) });
  }
  return out;
}

/**
 * 读取 1680 下一页游标；空串表示没有下一页。
 * 公开客户端用 otherDataList 末项 id 作为下一页 prePageLastId，不用 lastOtherDataId 作游标。
 * @param {*} outer
 * @returns {string}
 */
export function nextMessageCursor(outer) {
  if (!outer || typeof outer !== 'object' || !Array.isArray(outer.otherDataList)) return '';
  const last = outer.otherDataList[outer.otherDataList.length - 1];
  return last && typeof last === 'object' ? stringId(last.id) : '';
}

/**
 * 解析服务器每日攻击次数；字段缺失/非整数返回 null，调用方必须失败关闭。
 * @param {*} outer parseData 后的 1026 应答
 * @returns {number|null}
 */
export function parseAttackCount(outer) {
  if (!outer || typeof outer !== 'object') return null;
  return strictInt(outer.tmwbhrrn, 0, Number.MAX_SAFE_INTEGER);
}

/**
 * 是否还有额度：服务器值必须可读，且本地/服务器取较大者仍小于 20。
 * @param {number} localCount
 * @param {number|null} serverCount
 * @param {number} [limit]
 * @returns {boolean}
 */
export function withinDailyLimit(localCount, serverCount, limit = DAILY_LIMIT) {
  if (serverCount == null) return false;
  return Math.max(localCount, serverCount) < limit;
}

/**
 * 901 marchList 中是否已有占用行军槽的 36 型行军指向该坐标。
 * uid 可核验且不是本人时忽略；uid 缺失时保守视为重复，避免漏拦自己刚发出的行军。
 * @param {Array<*>} marches
 * @param {number} x
 * @param {number} y
 * @param {string} myUid
 * @returns {boolean}
 */
export function hasTreasureMarch(marches, x, y, myUid) {
  if (!Array.isArray(marches)) return false;
  for (const raw of marches) {
    if (!raw || typeof raw !== 'object') continue;
    const mi = raw.marchInfo && typeof raw.marchInfo === 'object' ? raw.marchInfo : null;
    if (
      strictInt(mi && mi.marchType != null ? mi.marchType : raw.marchType) !== TREASURE_MARCH_TYPE
    )
      continue;
    const uid = stringId(mi && mi.uid != null ? mi.uid : raw.uid);
    if (uid && myUid && uid !== myUid) continue;
    const state = strictInt(
      mi && mi.state != null ? mi.state : raw.marchState != null ? raw.marchState : raw.state,
    );
    // 与 core/march.isOccupying 同口径：仅返程(3)/到家(4)不占位；战斗 12 及未知状态保守占位。
    if (state === 3 || state === 4) continue;
    const target = mi && mi.target && typeof mi.target === 'object' ? mi.target : raw.target;
    const tx = strictInt(
      raw.target_tx != null ? raw.target_tx : target && target.tx != null ? target.tx : mi && mi.tx,
    );
    const ty = strictInt(
      raw.target_ty != null ? raw.target_ty : target && target.ty != null ? target.ty : mi && mi.ty,
    );
    if (tx === x && ty === y) return true;
  }
  return false;
}

/**
 * 构造高级守卫 902 请求，逐键复刻 WorldMapController.worldMapMarch 的宝藏分支。
 * @param {{x:number,y:number}} target
 * @param {{armyListNew:Array<*>,heroList:Array<*>,trapList:Array<*>,formationV2:number,extraArmy:object}} plan
 * @returns {object}
 */
export function buildAttackBody(target, plan) {
  return {
    marchType: TREASURE_MARCH_TYPE,
    x: target.x,
    y: target.y,
    armyList: plan.armyListNew,
    armyListNew: plan.armyListNew,
    heroList: plan.heroList,
    trapList: plan.trapList,
    break: 0,
    formation: 0,
    formationV2: plan.formationV2,
    extraArmy: plan.extraArmy,
    ext: { autoRH: 1 },
  };
}

/**
 * 攻击结果是否计入本地日账。成功计入；明确业务拒绝不计；CODE_NOT_SENT 只有在
 * req hook 证明包真上线时才按“结果不明”保留额度，避免超时后发出第 21 次。
 * @param {{ok?:boolean,code?:*}} ret
 * @param {boolean} [mayHaveSent] 本端 req hook 是否观察到对应 902 上线
 * @returns {boolean}
 */
export function shouldCountAttack(ret, mayHaveSent = false) {
  if (!ret) return true;
  if (ret.ok === true) return true;
  if (ret.code === -1) return mayHaveSent;
  return ret.code == null;
}
