/**
 * KVK 中立区几何选用（纯函数）：多边形归属、点到多边形距离、按区生成最少 901 窗口、自动选址。
 *
 * 几何来自 kvk-area-geo.js（客户端 nmap 地图 Area 层派生），等级口径 = kvk-gather-meta.js 的
 * AREA_POINTS.page（区域分页 1/2/3 → 低/中/高档）。本模块只读数据，不碰网络/DOM/定时器；
 * 形态未知、无多边形、坐标非法一律回 null/[]，由调用方 fail-closed 决定降级或待机。
 */
import { KVK_AREA_GEO } from './kvk-area-geo.js';
import { AREA_POINTS, validLettersFor } from './kvk-gather-meta.js';

/** 窗口相位数（每轴），取窗数最少的那个相位 */
const PHASE_STEPS = 6;

/**
 * 某区多边形（游戏坐标，[x,y] 交替展开）；无该形态/该区回 null。
 * @param {string} form
 * @param {string} area
 * @returns {number[]|null}
 */
export function districtPoly(form, area) {
  const g = KVK_AREA_GEO[form];
  if (!g || !g.districts) return null;
  const poly = g.districts[area];
  return Array.isArray(poly) && poly.length >= 6 ? poly : null;
}

/**
 * 某区等级档（AREA_POINTS.page，1 最低）；读不到回 0。
 * @param {string} form
 * @param {string} area
 * @returns {number}
 */
export function pageOf(form, area) {
  const rows = AREA_POINTS[form] || [];
  for (let i = 0; i < rows.length; i++) if (rows[i].area === area) return Number(rows[i].page) || 0;
  return 0;
}

/**
 * 射线法点在多边形内（边界点结果不保证，取边界精度 1 tmx 格）。
 * @param {number[]} flat
 * @param {number} x
 * @param {number} y
 * @returns {boolean}
 */
export function pointInPoly(flat, x, y) {
  if (!Array.isArray(flat) || flat.length < 6) return false;
  let inside = false;
  const n = flat.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = flat[i * 2];
    const yi = flat[i * 2 + 1];
    const xj = flat[j * 2];
    const yj = flat[j * 2 + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * 点到多边形的最短距离（区内为 0）；多边形非法回 Infinity。
 * @param {number[]} flat
 * @param {number} x
 * @param {number} y
 * @returns {number}
 */
export function distToPoly(flat, x, y) {
  if (!Array.isArray(flat) || flat.length < 6) return Infinity;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return Infinity;
  if (pointInPoly(flat, x, y)) return 0;
  let best = Infinity;
  const n = flat.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++)
    best = Math.min(
      best,
      segDist(x, y, flat[j * 2], flat[j * 2 + 1], flat[i * 2], flat[i * 2 + 1]),
    );
  return best;
}

/**
 * 坐标归属的区字母（多边形命中第一个即返回 '' 之外的值）；无几何数据/未命中回 ''。
 * @param {string} form
 * @param {number} x
 * @param {number} y
 * @returns {string}
 */
export function areaOfPoint(form, x, y) {
  const g = KVK_AREA_GEO[form];
  if (!g || !g.districts) return '';
  const keys = Object.keys(g.districts);
  for (let i = 0; i < keys.length; i++) if (pointInPoly(g.districts[keys[i]], x, y)) return keys[i];
  return '';
}

function bbox(flat) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < flat.length; i += 2) {
    x0 = Math.min(x0, flat[i]);
    x1 = Math.max(x1, flat[i]);
    y0 = Math.min(y0, flat[i + 1]);
    y1 = Math.max(y1, flat[i + 1]);
  }
  return { x0: x0, y0: y0, x1: x1, y1: y1 };
}

function crossSign(p, q, r) {
  return Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
}

function segmentsCross(a, b, c, d) {
  return crossSign(a, b, c) !== crossSign(a, b, d) && crossSign(c, d, a) !== crossSign(c, d, b);
}

/** 矩形与多边形是否相交：中心在内 / 顶点在矩形内 / 边相交（细长斜区靠这一步才不漏窗） */
function rectHits(flat, x, y, w, h) {
  if (pointInPoly(flat, x + w / 2, y + h / 2)) return true;
  const n = flat.length / 2;
  for (let i = 0; i < n; i++) {
    const px = flat[i * 2];
    const py = flat[i * 2 + 1];
    if (px >= x && px <= x + w && py >= y && py <= y + h) return true;
  }
  const corners = [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ];
  for (let i = 0; i < n; i++) {
    const a = [flat[i * 2], flat[i * 2 + 1]];
    const b = [flat[((i + 1) % n) * 2], flat[((i + 1) % n) * 2 + 1]];
    for (let k = 0; k < 4; k++)
      if (segmentsCross(a, b, corners[k], corners[(k + 1) % 4])) return true;
  }
  return false;
}

/**
 * 覆盖一个区的最少 901 窗口（网格对齐，尺寸 = 单窗覆盖，整幅语义）。
 * 窗口按 lattice 铺满区包围盒，只保留与多边形相交的格子；在所有相位里取窗数最少的那个。
 * 因为 lattice 铺满平面，任一相位下并集都覆盖整个区，取最少只影响开销不影响正确性。
 * @param {number[]} flat
 * @param {number} w 单窗宽（格）
 * @param {number} h 单窗高（格）
 * @returns {Array<{x:number,y:number}>}
 */
export function districtWindows(flat, w, h) {
  if (!Array.isArray(flat) || flat.length < 6) return [];
  if (!(w > 0) || !(h > 0)) return [];
  const b = bbox(flat);
  let best = null;
  for (let ix = 0; ix < PHASE_STEPS; ix++) {
    const ox = (w * ix) / PHASE_STEPS;
    for (let iy = 0; iy < PHASE_STEPS; iy++) {
      const oy = (h * iy) / PHASE_STEPS;
      const list = [];
      const i0 = Math.floor((b.x0 - ox) / w);
      const i1 = Math.ceil((b.x1 - ox) / w);
      const j0 = Math.floor((b.y0 - oy) / h);
      const j1 = Math.ceil((b.y1 - oy) / h);
      for (let i = i0; i <= i1; i++) {
        for (let j = j0; j <= j1; j++) {
          const x = Math.round(ox + i * w);
          const y = Math.round(oy + j * h);
          if (rectHits(flat, x, y, w, h)) list.push({ x: x, y: y });
        }
      }
      if (!best || list.length < best.length) best = list;
    }
  }
  return best || [];
}

/**
 * 窗口按到自身位置的远近排序（无自身位置时按 x/y 定序，保证确定）。
 * @param {Array<{x:number,y:number}>} wins
 * @param {number} w
 * @param {number} h
 * @param {{x:number,y:number}|null} self
 * @returns {Array<{x:number,y:number}>}
 */
export function orderWindows(wins, w, h, self) {
  const arr = (wins || []).slice();
  const sx = self && Number.isFinite(self.x) ? self.x : null;
  const sy = self && Number.isFinite(self.y) ? self.y : null;
  arr.sort((a, b) => {
    if (sx != null) {
      const da = (a.x + w / 2 - sx) ** 2 + (a.y + h / 2 - sy) ** 2;
      const db = (b.x + w / 2 - sx) ** 2 + (b.y + h / 2 - sy) ** 2;
      if (da !== db) return da - db;
    }
    if (a.y !== b.y) return a.y - b.y;
    return a.x - b.x;
  });
  return arr;
}

/**
 * 自动选址：已开放区中取最高档（page 最大），同档取到多边形最近。
 * 只考虑当前形态有效且有多边形数据的区；自身坐标不可读时返回 self-unknown（不猜）。
 * @param {string} form
 * @param {*} seasonId
 * @param {string[]} openAreas 已开放区字母
 * @param {{x:number,y:number}|null} self
 * @returns {{area:string,page:number,dist:number}|{area:string,reason:string}}
 */
export function pickTarget(form, seasonId, openAreas, self) {
  const valid = validLettersFor(form, seasonId);
  if (!valid) return { area: '', reason: 'no-areas' };
  const opened = Array.isArray(openAreas) ? openAreas : [];
  const cands = [];
  for (let i = 0; i < valid.length; i++) {
    const letter = valid.charAt(i);
    if (opened.indexOf(letter) === -1) continue;
    const poly = districtPoly(form, letter);
    if (!poly) continue;
    cands.push({ area: letter, page: pageOf(form, letter), poly: poly });
  }
  if (!cands.length) return { area: '', reason: opened.length ? 'no-geo' : 'no-open-area' };
  const sx = self && Number.isFinite(Number(self.x)) ? Number(self.x) : null;
  const sy = self && Number.isFinite(Number(self.y)) ? Number(self.y) : null;
  if (sx == null || sy == null) return { area: '', reason: 'self-unknown' };
  let bestPage = 0;
  for (let i = 0; i < cands.length; i++) bestPage = Math.max(bestPage, cands[i].page);
  let best = null;
  for (let i = 0; i < cands.length; i++) {
    const c = cands[i];
    if (c.page !== bestPage) continue;
    const d = distToPoly(c.poly, sx, sy);
    if (!best || d < best.dist) best = { area: c.area, page: c.page, dist: d };
  }
  return best;
}
