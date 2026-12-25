/**
 * KVK 赛季 · 中立区采集纯逻辑层：配置归一、区域状态文案、901 点筛选/排序、预设映射。
 * 无 core 网络/DOM/定时器依赖；异常一律 fail-closed（返回空/—/null），不伪造成功。
 */
import {
  MAX_ROWS,
  RESOURCE_TYPES,
  SCAN_HEIGHT,
  SCAN_WIDTH,
  TEAM_MAX,
  TEAM_MIN,
} from './constants.js';
import {
  areaLabel,
  areaPoints,
  presetArgsForTeam,
  validLettersFor,
} from '../../../core/kvk-gather-meta.js';
import { districtPoly, districtWindows, orderWindows } from '../../../core/kvk-area-select.js';

/**
 * 配置默认值（严格 2 键，rows 独立新对象）。选区不再由用户勾选：目标区每次运行期自动选址。
 * @returns {{enabled:boolean,rows:Array<{team:number,types:string[],speed:number}>}}
 */
export function buildDefaults() {
  return {
    enabled: false,
    rows: [{ team: 9, types: [], speed: 0 }],
  };
}

/**
 * 队伍行归一：最多 8 行、team 1–16 互斥（1–8 战斗预设 / 9–16 采集预设），
 * 冲突/越界先补 9–16 最小空闲、再补 1–8；types 白名单 7/5/1/20/10 去重保序、
 * speed 非有限/≤0 归 0，否则 floor 夹到 999。
 * @param {*} rows
 * @returns {Array<{team:number,types:string[],speed:number}>}
 */
export function normalizeRows(rows) {
  if (!Array.isArray(rows)) return buildDefaults().rows;
  const out = [];
  const used = {};
  for (let i = 0; i < rows.length && out.length < MAX_ROWS; i++) {
    const r = rows[i];
    if (!r || typeof r !== 'object') continue;
    let team = Number(r.team);
    if (!Number.isInteger(team) || team < TEAM_MIN || team > TEAM_MAX || used[team]) {
      team = 0;
      for (let t = 9; t <= TEAM_MAX && !team; t++) if (!used[t]) team = t;
      for (let t = TEAM_MIN; t < 9 && !team; t++) if (!used[t]) team = t;
      if (!team) break;
    }
    used[team] = true;
    const types = [];
    if (Array.isArray(r.types)) {
      for (let j = 0; j < r.types.length && types.length < RESOURCE_TYPES.length; j++) {
        const code = String(r.types[j]).trim();
        if (RESOURCE_TYPES.indexOf(code) !== -1 && types.indexOf(code) === -1) types.push(code);
      }
    }
    let speed = Number(r.speed);
    if (!Number.isFinite(speed) || speed <= 0) speed = 0;
    else {
      speed = Math.floor(speed);
      if (speed > 999) speed = 999;
    }
    out.push({ team: team, types: types, speed: speed });
  }
  return out;
}

/**
 * 配置归一（严格 2 键，深拷贝数组）。旧的 areas 勾选随选区地图一并废弃，读到时直接丢弃。
 * @param {*} c
 * @returns {{enabled:boolean,rows:Array<{team:number,types:string[],speed:number}>}}
 */
export function normalizeCfg(c) {
  const raw = c && typeof c === 'object' ? c : {};
  return {
    enabled: !!raw.enabled,
    rows: normalizeRows(raw.rows),
  };
}

/** 安全调用只读 API（异常回 fallback） */
function safe(fn, fallback) {
  try {
    const v = fn();
    return v === undefined ? fallback : v;
  } catch (e) {
    return fallback;
  }
}

/**
 * KVK 赛季文案（未开启/形态不可读回 `—`）。
 * @param {object} [k] kvk API
 * @returns {string}
 */
export function kvkSeasonText(k) {
  const api = k || {};
  if (!safe(() => !!api.isKVK(), false)) return '—';
  const name = safe(() => api.formName(), '');
  if (!name) return '—';
  const season = safe(() => api.seasonId(), 0);
  return season ? name + ' · 第 ' + season + ' 季' : name;
}

/**
 * `kvk_ark_resource` 中当前赛季 type=2 行数（严格 season_id 与 type；读不到 0）。
 * @param {object} k kvk API
 * @param {*} seasonId
 * @returns {number}
 */
export function areaTotal(k, seasonId) {
  const rows = safe(() => k.tableRows('kvk_ark_resource'), []);
  if (!Array.isArray(rows) || seasonId == null || typeof seasonId === 'boolean') return 0;
  let count = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.season_id !== seasonId) continue;
    if (Number(row.type) !== 2) continue;
    count++;
  }
  return count;
}

/**
 * 当前形态全量候选区字母（有效字母数组；形态未知回 []）。
 * 选区不再由用户勾选，引擎从这里出发做开放状态过滤与自动选址。
 * @param {string} form
 * @param {*} seasonId
 * @returns {string[]}
 */
export function formAreas(form, seasonId) {
  const valid = validLettersFor(form, seasonId);
  return valid ? valid.split('') : [];
}

/** 秒 → 紧凑时长（`1d2h` / `3h05m` / `12m` / `45s`） */
export function formatLeast(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return '00:00';
  let s = Math.floor(n);
  const d = Math.floor(s / 86400);
  s %= 86400;
  const h = Math.floor(s / 3600);
  s %= 3600;
  const m = Math.floor(s / 60);
  s %= 60;
  if (d > 0) return d + 'd' + h + 'h';
  if (h > 0) return h + 'h' + String(m).padStart(2, '0') + 'm';
  if (m > 0) return m + 'm';
  return s + 's';
}

/** 从 kvk_district 行读世界坐标（position "x,y" 或 pos_x/pos_y） */
function districtCoord(row) {
  if (!row || typeof row !== 'object') return null;
  const position = row.position;
  if (typeof position === 'string') {
    const m = position.trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
    if (m) {
      const x = Number(m[1]);
      const y = Number(m[2]);
      if (Number.isFinite(x) && Number.isFinite(y)) return { x: x, y: y };
    }
  }
  const x = Number(row.pos_x);
  const y = Number(row.pos_y);
  if (Number.isFinite(x) && Number.isFinite(y)) return { x: x, y: y };
  return null;
}

/** 同一赛季判定：容忍表内 season_id 为字符串（getResouceDistrictState 即 String 比较） */
function sameSeason(a, b) {
  if (a == null || b == null || typeof a === 'boolean' || typeof b === 'boolean') return false;
  return String(a) === String(b);
}

/**
 * 按区域坐标配对 kvk_district 行（真实表只有区点位、无多边形；ark_id_v1 存在错位，坐标是稳定键）。
 * 只在当前赛季行内找最近点，距离平方 ≤ 25 才接受，避免错配。
 * @param {object} k kvk API
 * @param {string} form
 * @param {*} seasonId
 * @param {string} area
 * @returns {object|null}
 */
export function districtRowForArea(k, form, seasonId, area) {
  const api = k || {};
  const list = safe(() => api.districtRows(), []);
  if (!Array.isArray(list)) return null;
  const target = areaPoints(form).find((p) => p.area === area);
  if (!target) return null;
  let best = null;
  let bestD = Infinity;
  for (let i = 0; i < list.length; i++) {
    const row = list[i];
    if (!row || typeof row !== 'object') continue;
    if (!sameSeason(row.season_id, seasonId)) continue;
    const c = districtCoord(row);
    if (!c) continue;
    const dx = c.x - target.x;
    const dy = c.y - target.y;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = row;
    }
  }
  if (!best || bestD > 25) return null;
  return best;
}

/** 某形态区域点（未知形态回 []） */
function getAreaPoints(form) {
  return areaPoints(form);
}

/**
 * 单区开放状态：优先纯函数 `districtState(row, stage1, serverTime)`，其次 `districtStateFor(targetId)`；
 * 缺表/缺时间/映射不到一律 null（fail-closed）。
 * @param {object} k kvk API
 * @param {string} form
 * @param {*} seasonId
 * @param {string} area
 * @returns {{state:number,leastTime:number}|null}
 */
export function areaState(k, form, seasonId, area) {
  const api = k || {};
  const row = districtRowForArea(api, form, seasonId, area);
  if (row && typeof api.districtState === 'function') {
    const st = safe(() => api.districtState(row, api.stage1(), api.serverTime()), null);
    if (st && typeof st === 'object') return st;
  }
  if (row && typeof api.districtStateFor === 'function') {
    const target = row.district_refresh_arena != null ? row.district_refresh_arena : row.target_id;
    if (target != null) {
      const st = safe(() => api.districtStateFor(target), null);
      if (st && typeof st === 'object') return st;
    }
  }
  // 兜底：测试/调用方可直接按字母注入状态查询
  if (typeof api.districtStateFor === 'function') {
    const st = safe(() => api.districtStateFor(area), null);
    if (st && typeof st === 'object') return st;
  }
  return null;
}

/**
 * 「资源区状态」文案：`开放 3/10 · A C J`；全不可读 `开放状态不可读`；无开放 `无已开放区（共 N 区）`。
 * 口径是当前形态全部有效区，不再受用户勾选影响。
 * @param {object} [k]
 * @returns {string}
 */
export function formatAreaOpen(k) {
  const api = k || {};
  if (!safe(() => !!api.isKVK(), false)) return '—';
  const form = safe(() => api.form(), '');
  const seasonId = safe(() => api.seasonId(), null);
  const letters = formAreas(form, seasonId);
  if (!letters.length) return '—';
  let total = areaTotal(api, seasonId);
  if (!(total > 0)) total = letters.length;
  const open = [];
  let unknown = 0;
  for (let i = 0; i < letters.length; i++) {
    const st = areaState(api, form, seasonId, letters[i]);
    if (!st || !Number.isFinite(Number(st.state))) {
      unknown++;
      continue;
    }
    if (Number(st.state) === 1) open.push(letters[i]);
  }
  if (!open.length)
    return unknown === letters.length ? '开放状态不可读' : '无已开放区（共 ' + total + ' 区）';
  return '开放 ' + open.length + '/' + total + (unknown ? '（' + unknown + ' 区未知）' : '');
}

/**
 * 「目标区域」文案：只给区编号（如 `A2 区`）。
 * 档位/距离/窗口数只进日志（引擎换区时记一行 `target district. area/tier/dist/windows/open`），
 * 面板窄屏一行放不下，也不再和「资源区状态」重复挤占宽度。
 * 选址结果由引擎每拍写入 state.target；未选址/原因不可读时回 `—`，不编造。
 * @param {object} [k]
 * @param {{target?:{area?:string,page?:number,dist?:number,windows?:number,reason?:string}}} [st]
 * @returns {string}
 */
export function formatTarget(k, st) {
  const api = k || {};
  if (!safe(() => !!api.isKVK(), false)) return '—';
  const t = (st || {}).target;
  if (!t || !t.area) return '—';
  return (
    areaLabel(
      safe(() => api.form(), ''),
      t.area,
    ) + ' 区'
  );
}

/**
 * 运行状态文案（诚实区分闸门/几何判定/下一拍；未知原因不编造）。
 * @param {object} cfg
 * @param {{running?:boolean,liveReady?:boolean,reason?:string,wakeAt?:number,now?:number,scanOnly?:boolean}} [st]
 * @returns {string}
 */
export function formatRunStatus(cfg, st) {
  const o = st || {};
  if (!cfg || !cfg.enabled) return '已停用';
  if (o.liveReady === false) return '未开启发包含闸 · 只读待机';
  const reason = o.reason || '';
  if (reason === 'attribution-unavailable' || o.scanOnly)
    return '仅扫描 · 地块归属不可判定（不发包）';
  if (reason === 'kvk-off') return '非 KVK 赛季';
  if (reason === 'not-on-kvk-map') return '已切离 KVK 地图 · 待命';
  if (reason === 'season-ended') return '赛季已结束';
  if (reason === 'own-server-readonly') return '本服只读';
  if (reason === 'no-areas') return '区域表不可读 · 待下一拍';
  if (reason === 'no-rows') return '未配置可下田队伍';
  if (reason === 'no-open-area') return '无已开放区 · 待下一拍';
  if (reason === 'area-state-unreadable') return '区域开放状态不可读 · 待下一拍';
  if (reason === 'self-unknown') return '自身坐标不可读 · 待下一拍';
  if (reason === 'no-geo') return '该形态缺少区几何数据 · 待下一拍';
  if (reason === 'no-free-slot') return '队列已满 · 等待空位';
  if (reason === 'rows-busy') return '队伍已满 · 等待归队';
  if (reason === 'not-connected') return '地块连通性未通过 · 退避中';
  if (reason === 'speed-items-unreadable') return '加速道具不可读 · 仅正常采集';
  if (o.running === false) return '已启用 · 待下一拍';
  const wake = Number(o.wakeAt);
  const now = Number(o.now);
  if (Number.isFinite(wake) && Number.isFinite(now) && wake > now)
    return '运行中 · 下一拍 ' + Math.ceil((wake - now) / 1000) + 's';
  return '运行中';
}

/** 点坐标键 */
export function pointKey(p) {
  if (!p) return '';
  const x = Number(p.x);
  const y = Number(p.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return '';
  return (x | 0) + ',' + (y | 0);
}

function parseMaybeObject(v) {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  if (typeof v === 'string' && v.trim()) {
    try {
      const o = JSON.parse(v);
      return o && typeof o === 'object' && !Array.isArray(o) ? o : null;
    } catch (e) {
      return null;
    }
  }
  return null;
}

/**
 * 901 原始点 → 归一候选；非资源点/无 r/无坐标回 null。
 * resourceType 优先直读 r.resource_type/resourceType/resType；缺失留 0，由引擎用 itemId 反查补齐。
 * @param {object} raw
 * @param {string} [area] 扫描窗口归属区字母
 * @returns {{x:number,y:number,area:string,pointType:number,ownerId:string,amount:number,itemId:number,resourceType:number,raw:object}|null}
 */
export function normalizeCandidate(raw, area) {
  if (!raw || typeof raw !== 'object') return null;
  const r = parseMaybeObject(raw.r);
  if (!r) return null;
  const x = Number(raw.x);
  const y = Number(raw.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const pointType = Number(raw.pointType != null ? raw.pointType : r.pointType);
  const itemId = Number(r.itemId != null ? r.itemId : r.id);
  let resourceType = Number(
    r.resource_type != null ? r.resource_type : r.resourceType != null ? r.resourceType : r.resType,
  );
  if (!Number.isFinite(resourceType)) resourceType = 0;
  const amount = Number(r.amount);
  return {
    x: x | 0,
    y: y | 0,
    area: area || '',
    pointType: Number.isFinite(pointType) ? pointType : 0,
    ownerId: r.ownerId == null ? '' : String(r.ownerId),
    amount: Number.isFinite(amount) ? amount : 0,
    itemId: Number.isFinite(itemId) ? itemId | 0 : 0,
    resourceType: resourceType | 0,
    raw: raw,
  };
}

/**
 * 中立区候选筛选（纯谓词）：资源点 + 选中资源类型 + 无主 + 未在途/未占用 + 非遗迹特殊点。
 * @param {object} p normalizeCandidate 结果
 * @param {{types?:string[],taken?:Set<string>|Object<string,boolean>,claimed?:function(number,number):boolean}} opt
 * @returns {boolean}
 */
export function isCandidate(p, opt) {
  if (!p) return false;
  const o = opt || {};
  const types = (Array.isArray(o.types) ? o.types : []).map(String);
  if (!types.length || types.indexOf(String(p.resourceType)) === -1) return false;
  if (p.ownerId !== '0') return false;
  // 普通资源点 pointType=4；38/24 是遗迹/资源塔，不属中立区普通采集
  if (p.pointType && p.pointType !== 4) return false;
  const key = pointKey(p);
  if (o.taken && (typeof o.taken.has === 'function' ? o.taken.has(key) : !!o.taken[key]))
    return false;
  if (typeof o.claimed === 'function' && o.claimed(p.x, p.y)) return false;
  return true;
}

/**
 * 去除重复坐标并保留首次出现（前者通常来自更早/更近的窗口）。
 * @param {object[]} points
 * @returns {object[]}
 */
export function dedupePoints(points) {
  const seen = {};
  const out = [];
  for (let i = 0; i < (points || []).length; i++) {
    const p = points[i];
    const key = pointKey(p);
    if (!key || seen[key]) continue;
    seen[key] = true;
    out.push(p);
  }
  return out;
}

/**
 * 按距自身位置由近到远排序（无自身位置时保持原序）；同距按区字母顺序。
 * @param {object[]} points
 * @param {{x:number,y:number}|null} self
 * @returns {object[]}
 */
export function sortCandidates(points, self) {
  const arr = (points || []).slice();
  if (!self || !Number.isFinite(self.x) || !Number.isFinite(self.y)) return arr;
  arr.sort((a, b) => {
    const da = (a.x - self.x) * (a.x - self.x) + (a.y - self.y) * (a.y - self.y);
    const db = (b.x - self.x) * (b.x - self.x) + (b.y - self.y) * (b.y - self.y);
    if (da !== db) return da - db;
    return String(a.area).localeCompare(String(b.area));
  });
  return arr;
}

/**
 * 某区 901 窗口序列：按区多边形生成网格对齐的最少窗口（单窗 60×90 整幅），
 * 再按到自身位置的远近排序（无自身位置时按坐标定序）；调用方按 tick 轮转、命中即停。
 * 无几何数据（老形态/数据缺失）时退回绕区点位的 9 宫格，保证仍能扫到该区。
 * @param {string} form
 * @param {string[]} areas 已按有效顺序过滤
 * @param {{x:number,y:number}|null} [self] 自身世界坐标
 * @returns {Array<{x:number,y:number,width:number,height:number,area:string}>}
 */
export function buildScanWindows(form, areas, self) {
  const arr = Array.isArray(areas) ? areas : [];
  const out = [];
  const seen = {};
  for (let i = 0; i < arr.length; i++) {
    const area = arr[i];
    const poly = districtPoly(form, area);
    let list;
    if (poly) {
      list = orderWindows(
        districtWindows(poly, SCAN_WIDTH, SCAN_HEIGHT),
        SCAN_WIDTH,
        SCAN_HEIGHT,
        self,
      );
    } else {
      list = fallbackWindows(form, area);
    }
    for (let j = 0; j < list.length; j++) {
      const key = list[j].x + ',' + list[j].y;
      if (seen[key]) continue;
      seen[key] = true;
      out.push({ x: list[j].x, y: list[j].y, width: SCAN_WIDTH, height: SCAN_HEIGHT, area: area });
    }
  }
  return out;
}

/** 无多边形兜底：绕区中心点位的 9 宫格（旧的保守铺法） */
function fallbackWindows(form, area) {
  const p = getAreaPoints(form).find((x) => x.area === area);
  if (!p) return [];
  const hw = SCAN_WIDTH / 2;
  const offsets = [
    [0, 0],
    [0, -SCAN_HEIGHT],
    [0, SCAN_HEIGHT],
    [-hw, 0],
    [hw, 0],
    [hw, -SCAN_HEIGHT],
    [-hw, -SCAN_HEIGHT],
    [hw, SCAN_HEIGHT],
    [-hw, SCAN_HEIGHT],
  ];
  return offsets.map((o) => ({ x: Math.round(p.x + o[0]), y: Math.round(p.y + o[1]) }));
}

/**
 * 826/902 应答中解析 marchId（平铺或 marchInfo 一层包装）。
 * @param {*} data
 * @returns {string}
 */
export function parseMarchId(data) {
  const d = parseMaybeObject(data);
  if (!d) return '';
  const info = parseMaybeObject(d.marchInfo);
  const id =
    info && info.marchId != null
      ? info.marchId
      : d.marchId != null
        ? d.marchId
        : d.id != null
          ? d.id
          : '';
  const s = id == null ? '' : String(id).trim();
  return s && s !== '0' ? s : '';
}

/** 从候选集合中为一行取首个类型匹配点（调用方负责再次校验占用/归属）。 */
export function pickForRow(row, candidates) {
  if (!row || !Array.isArray(row.types) || !row.types.length) return null;
  const types = row.types.map(String);
  for (let i = 0; i < (candidates || []).length; i++) {
    const p = candidates[i];
    if (types.indexOf(String(p.resourceType)) !== -1) return p;
  }
  return null;
}

/**
 * 预设英雄是否仍挂在未到家的行军上（856 权威读；state=4 已到家=英雄已释放）。
 * 与 kvk-world-boss / kvk-alliance-tower 同口径。
 * @param {object[]} marches march.list() 结果（带 raw）
 * @param {number[]} heroIds 预设原始英雄集（plan.presetHeroIds）
 * @returns {boolean}
 */
export function isPresetHeroBusy(marches, heroIds) {
  if (!Array.isArray(marches) || !Array.isArray(heroIds) || !heroIds.length) return false;
  const want = new Set();
  for (let i = 0; i < heroIds.length; i++) {
    const id = Number(heroIds[i]);
    if (Number.isFinite(id)) want.add(id);
  }
  if (!want.size) return false;
  for (let m = 0; m < marches.length; m++) {
    const march = marches[m];
    if (!march || typeof march !== 'object') continue;
    if (Number(march.state) === 4) continue;
    const raw = march.raw || {};
    const hsi = raw.heroStateInfo;
    if (hsi && Array.isArray(hsi.heroIds)) {
      for (let a = 0; a < hsi.heroIds.length; a++) {
        if (want.has(Number(hsi.heroIds[a]))) return true;
      }
    }
    if (Array.isArray(raw.heroInfoList)) {
      for (let b = 0; b < raw.heroInfoList.length; b++) {
        const h = raw.heroInfoList[b];
        if (h && h.id != null && want.has(Number(h.id))) return true;
      }
    }
  }
  return false;
}

/** 采集预设参数（team → {index,type:1}） */
export { presetArgsForTeam };
