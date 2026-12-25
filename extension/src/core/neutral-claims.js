/**
 * 中立区采集在途登记（core 共享，autoFarm 与 kvkGather 唯一去重真相）。
 *
 * 两个 feat 都会往同一张 KVK 世界图派 `GATHER_RESOURCE(3)`，且互相不能 import（架构闸：
 * feat 不得依赖其它 feat）。若不共享在途，autoFarm 会把自己的普通田账本与 kvkGather 的中立区队
 * 互相认领/撤回，kvkGather 也会把同一地块重复派两队。故把「坐标 -> 占领方/行军 id」登记在这里：
 *   - owner 是消费方命名空间（'autoFarm' / 'kvkGather'），查询时可指定「除自己以外」的占用；
 *   - 坐标键统一 `x,y` 整数（与 856 target / 906 应答同轴），未绑定 marchId 的先占位、拿到 marchId 后补绑；
 *   - 纯内存页级状态，跨会话不保留（run/reset 时 clear）。
 *
 * 依赖面 = 无（core 叶子模块），任何 feat 都可直接 import，不触游戏符号。
 */

/** @typedef {{x:number,y:number,owner:string,marchId:string,at:number}} Claim */
/** @type {Map<string, Claim>} 坐标键 `x,y` -> 登记项 */
const byPoint = new Map();
/** @type {Map<string, string>} marchId -> 坐标键（回城/结算时按 id 释放） */
const byMarch = new Map();

function coordKey(x, y) {
  return (x | 0) + ',' + (y | 0);
}

/**
 * 登记一个在途采集点（同点已登记时以最新调用覆盖）。
 * @param {{x:number,y:number,owner?:string,marchId?:string|number}} claim
 * @returns {boolean} 坐标合法即 true
 */
export function claim(claim) {
  if (!claim || typeof claim !== 'object') return false;
  const x = Number(claim.x);
  const y = Number(claim.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  const key = coordKey(x, y);
  const owner = claim.owner == null ? '' : String(claim.owner);
  const mid = claim.marchId == null ? '' : String(claim.marchId);
  const prev = byPoint.get(key);
  if (prev && prev.marchId) byMarch.delete(prev.marchId);
  byPoint.set(key, { x: x | 0, y: y | 0, owner, marchId: mid, at: Date.now() });
  if (mid) byMarch.set(mid, key);
  return true;
}

/**
 * 给已登记坐标补绑 marchId（902 成功后才拿得到 id）。
 * @param {number} x
 * @param {number} y
 * @param {string|number} marchId
 * @returns {boolean}
 */
export function bindMarch(x, y, marchId) {
  const key = coordKey(x, y);
  const prev = byPoint.get(key);
  if (!prev) return false;
  const mid = marchId == null ? '' : String(marchId);
  if (prev.marchId) byMarch.delete(prev.marchId);
  prev.marchId = mid;
  prev.at = Date.now();
  if (mid) byMarch.set(mid, key);
  return true;
}

/**
 * 释放登记（可按坐标或 marchId 之一）。
 * @param {{x?:number,y?:number,marchId?:string|number}} target
 * @returns {boolean} 是否释放到登记项
 */
export function release(target) {
  if (!target || typeof target !== 'object') return false;
  let key = '';
  if (target.marchId != null && target.marchId !== '') {
    key = byMarch.get(String(target.marchId)) || '';
  }
  if (!key && target.x != null && target.y != null) {
    const x = Number(target.x);
    const y = Number(target.y);
    if (Number.isFinite(x) && Number.isFinite(y)) key = coordKey(x, y);
  }
  if (!key) return false;
  const prev = byPoint.get(key);
  if (!prev) return false;
  if (prev.marchId) byMarch.delete(prev.marchId);
  byPoint.delete(key);
  return true;
}

/**
 * 该坐标是否被「其它 owner」占用（owner 为空视为全局占用；同 owner 自己的占用不算冲突）。
 * @param {number} x
 * @param {number} y
 * @param {string} [owner] 查询方命名空间
 * @returns {boolean}
 */
export function claimedByOther(x, y, owner) {
  const prev = byPoint.get(coordKey(x, y));
  if (!prev) return false;
  return !owner || prev.owner !== String(owner);
}

/**
 * 该坐标是否已有任何在途登记（含自己）。
 * @param {number} x
 * @param {number} y
 * @returns {boolean}
 */
export function claimed(x, y) {
  return byPoint.has(coordKey(x, y));
}

/**
 * 该 marchId 是否被「其它 owner」登记。
 * @param {string|number} marchId
 * @param {string} [owner]
 * @returns {boolean}
 */
export function marchClaimedByOther(marchId, owner) {
  if (marchId == null || marchId === '') return false;
  const key = byMarch.get(String(marchId));
  if (!key) return false;
  const prev = byPoint.get(key);
  return !!prev && (!owner || prev.owner !== String(owner));
}

/**
 * 读取 marchId 的登记 owner（无登记回 ''）。
 * @param {string|number} marchId
 * @returns {string}
 */
export function ownerOfMarch(marchId) {
  if (marchId == null || marchId === '') return '';
  const key = byMarch.get(String(marchId));
  const prev = key ? byPoint.get(key) : null;
  return prev ? prev.owner : '';
}

/**
 * 读取坐标的登记 owner（无登记回 ''）。
 * @param {number} x
 * @param {number} y
 * @returns {string}
 */
export function ownerOfPoint(x, y) {
  const prev = byPoint.get(coordKey(x, y));
  return prev ? prev.owner : '';
}

/**
 * 仅释放属于指定 owner 的登记（防异步失败路径误删期间被另一 feat 覆盖的在途）。
 * @param {{x?:number,y?:number,marchId?:string|number}} target
 * @param {string} owner
 * @returns {boolean}
 */
export function releaseOwned(target, owner) {
  if (!target || typeof target !== 'object') return false;
  let key = '';
  if (target.marchId != null && target.marchId !== '') {
    key = byMarch.get(String(target.marchId)) || '';
  }
  if (!key && target.x != null && target.y != null) {
    const x = Number(target.x);
    const y = Number(target.y);
    if (Number.isFinite(x) && Number.isFinite(y)) key = coordKey(x, y);
  }
  if (!key) return false;
  const prev = byPoint.get(key);
  if (!prev || prev.owner !== String(owner)) return false;
  if (prev.marchId) byMarch.delete(prev.marchId);
  byPoint.delete(key);
  return true;
}

/**
 * 释放某 owner 的全部登记（换图/本服模式复位时清理自家在途，绝不动其它 feat 的登记）。
 * @param {string} owner
 * @returns {number} 释放条数
 */
export function releaseOwner(owner) {
  const want = String(owner);
  let n = 0;
  byPoint.forEach((c, key) => {
    if (c.owner !== want) return;
    if (c.marchId) byMarch.delete(c.marchId);
    byPoint.delete(key);
    n++;
  });
  return n;
}

/**
 * 列出当前全部登记（只读快照，供诊断/测试）。
 * @returns {Claim[]}
 */
export function list() {
  return Array.from(byPoint.values()).map((c) => ({ ...c }));
}

/** 清空全部登记（run 复位/登出/换号）。 */
export function clear() {
  byPoint.clear();
  byMarch.clear();
}

export const neutralClaims = {
  claim,
  bindMarch,
  release,
  claimed,
  claimedByOther,
  marchClaimedByOther,
  ownerOfMarch,
  ownerOfPoint,
  releaseOwned,
  releaseOwner,
  list,
  clear,
};
