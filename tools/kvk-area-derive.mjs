#!/usr/bin/env node
/**
 * 从客户端 nmap 地图文件派生 KVK 中立区几何（Area 层逐格区域 id → 简化多边形）。
 *
 * 地图文件从游戏 CDN 获取（native 资源，扩展名 .map）：
 *   https://warh5.rivergame.net/webgame/assets/resources/native/<uuid前2位>/<uuid>.<nativeVer>.map
 * uuid/nativeVer 见客户端 assets/resources/config.<hash>.json 的 paths/uuids/versions.native。
 * 三形态文件：C4 = nmap/SGMap，C8 = nmap/kvkmap，C8S2 = nmap/KVKS2Map。
 *
 * 用法：
 *   node tools/kvk-area-derive.mjs --c4 SGMap.map --c8 kvkmap.map --c8s2 KVKS2Map.map \
 *        -o extension/src/core/kvk-area-geo.js
 *
 * 自检：AREA_POINTS 的区点位必须落在对应区多边形内（C4 8/8、C8 10/10、C8S2 18/18），否则退出码 2。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import prettier from 'prettier';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const EPS = 2.5; // 简化容差（tmx 格）；面积误差实测 ≤3%
const N8 = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
];

function parseArgs(argv) {
  const out = { out: 'extension/src/core/kvk-area-geo.js' };
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === '-o') out.out = v;
    else if (k.startsWith('--')) out[k.slice(2)] = v;
  }
  return out;
}

// NWorldMapFileLoader.parseMapFile / parseBlockNew / parseLevel
export function decodeNmap(buf) {
  let o = 0;
  const u8 = () => buf[o++];
  const u16 = () => {
    const v = buf[o] | (buf[o + 1] << 8);
    o += 2;
    return v;
  };
  const take = (n) => {
    const s = buf.subarray(o, o + n);
    o += n;
    return s;
  };
  const ver = u8();
  const blocks = u8();
  const res = [];
  for (let bi = 0; bi < blocks; bi++) {
    const cols = u16();
    const rows = u16();
    u8(); // posMode
    const nArgs = u16();
    take(nArgs * 2);
    const nLevels = u8();
    const levels = [];
    for (let li = 0; li < nLevels; li++) {
      const zoom = u8();
      const n = Math.floor(cols / zoom) * Math.floor(rows / zoom);
      const lv = { zoom, n, cells: {} };
      for (const nm of ['terrain', 'block', 'addon', 'area']) {
        if (!u8()) continue;
        lv.cells[nm] = take(nm === 'block' ? Math.floor(n / 8) : n);
      }
      levels.push(lv);
    }
    res.push({ ver, cols, rows, levels });
  }
  return res;
}

function trace(grid, cols, rows) {
  const at = (x, y) => x >= 0 && y >= 0 && x < cols && y < rows && grid[y * cols + x] === 1;
  let start = null;
  for (let y = 0; y < rows && !start; y++)
    for (let x = 0; x < cols; x++)
      if (at(x, y)) {
        start = [x, y];
        break;
      }
  if (!start) return null;
  const contour = [start];
  let [cx, cy] = start;
  let bx = start[0] - 1;
  let by = start[1];
  for (let guard = 0; guard < cols * rows * 8; guard++) {
    const bi = N8.findIndex(([dx, dy]) => bx === cx + dx && by === cy + dy);
    let nb = null;
    let nbx = bx;
    let nby = by;
    for (let k = 1; k <= 8; k++) {
      const i = (bi + k) % 8;
      const nx = cx + N8[i][0];
      const ny = cy + N8[i][1];
      if (at(nx, ny)) {
        nb = [nx, ny];
        nbx = cx + N8[(i + 7) % 8][0];
        nby = cy + N8[(i + 7) % 8][1];
        break;
      }
      nbx = nx;
      nby = ny;
    }
    if (!nb) break;
    bx = nbx;
    by = nby;
    [cx, cy] = nb;
    if (cx === start[0] && cy === start[1]) break;
    contour.push([cx, cy]);
  }
  return contour;
}

function rdp(pts, eps) {
  if (pts.length < 3) return pts;
  const [x1, y1] = pts[0];
  const [x2, y2] = pts[pts.length - 1];
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  let maxD = 0;
  let idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = Math.abs(dy * pts[i][0] - dx * pts[i][1] + x2 * y1 - y2 * x1) / len;
    if (d > maxD) {
      maxD = d;
      idx = i;
    }
  }
  if (maxD <= eps) return [pts[0], pts[pts.length - 1]];
  return rdp(pts.slice(0, idx + 1), eps)
    .slice(0, -1)
    .concat(rdp(pts.slice(idx), eps));
}

export function pointInPoly(poly, x, y) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = resolve(import.meta.dirname, '..');
  const meta = await import(
    pathToFileURL(resolve(root, 'extension/src/core/kvk-gather-meta.js')).href
  );
  const AREA_POINTS = meta.AREA_POINTS;

  const forms = [
    ['c4', args.c4, 'nmap/SGMap'],
    ['c8', args.c8, 'nmap/kvkmap'],
    ['c8s2', args.c8s2, 'nmap/KVKS2Map'],
  ];

  const out = {};
  const problems = [];
  for (const [form, file, src] of forms) {
    if (!file) {
      problems.push(`${form}: 缺少 --${form} 地图文件`);
      continue;
    }
    const blocks = decodeNmap(readFileSync(file));
    const blk = blocks[0];
    const lv = blk.levels.find((l) => l.cells.area && l.zoom === 1);
    if (!lv) {
      problems.push(`${form}: 未找到 zoom=1 的 Area 层`);
      continue;
    }
    const cols = blk.cols;
    const rows = blk.rows;
    const area = lv.cells.area;
    // 区 id → 字母：用 live 区点位反查（点所在的 id 即该字母的区）
    const letters = {};
    const ids = {};
    for (const p of AREA_POINTS[form] || []) {
      const tx = Math.floor((p.y % 2 ? p.x - 1 : p.x) / 2);
      const id = area[p.y * cols + tx];
      if (id === undefined || id === 0) {
        problems.push(`${form}/${p.area}: 点位 (${p.x},${p.y}) 落在 Area=0`);
        continue;
      }
      if (ids[p.area] !== undefined && ids[p.area] !== id)
        problems.push(`${form}/${p.area}: id 不一致`);
      ids[p.area] = id;
      letters[id] = p.area;
    }
    if (Object.keys(ids).length !== (AREA_POINTS[form] || []).length) continue;
    if (new Set(Object.values(ids)).size !== Object.keys(ids).length) {
      problems.push(`${form}: 区 id 有重复，点位无法唯一定位`);
      continue;
    }
    const districts = {};
    for (const [idStr, letter] of Object.entries(letters)) {
      const id = Number(idStr);
      const grid = new Uint8Array(cols * rows);
      for (let i = 0; i < area.length; i++) if (area[i] === id) grid[i] = 1;
      const c = trace(grid, cols, rows);
      if (!c) {
        problems.push(`${form}/${letter}: 无轮廓`);
        continue;
      }
      const poly = rdp(c, EPS).map(([tx, ty]) => [2 * tx + (ty % 2 ? 1 : 0), ty]);
      const pt = (AREA_POINTS[form] || []).find((p) => p.area === letter);
      if (pt && !pointInPoly(poly, pt.x, pt.y))
        problems.push(`${form}/${letter}: 自检失败，点位不在多边形内`);
      districts[letter] = poly;
    }
    out[form] = { mapW: 2 * cols, mapH: rows, native: args[`${form}Ver`] || '', src, districts };
    console.log(
      `${form}: ${Object.keys(districts).length} 区, ${Object.values(districts).reduce((a, p) => a + p.length, 0)} 顶点, 网格 ${2 * cols}x${rows}`,
    );
  }

  if (problems.length) {
    for (const p of problems) console.error('自检失败:', p);
    process.exit(2);
  }

  const body = Object.entries(out)
    .map(([form, f]) => {
      const ds = Object.entries(f.districts)
        .map(
          ([letter, poly]) => `      ${letter}: [${poly.map(([x, y]) => `${x},${y}`).join(',')}],`,
        )
        .join('\n');
      return `  ${form}: {\n    mapW: ${f.mapW},\n    mapH: ${f.mapH},\n    src: '${f.src}',\n    native: '${f.native}',\n    districts: {\n${ds}\n    },\n  },`;
    })
    .join('\n');

  const js = `/**
 * KVK 中立区几何（派生数据，勿手改；由 tools/kvk-area-derive.mjs 生成）。
 *
 * 来源：客户端 nmap 地图文件的 Area 层（逐格区域 id），三形态分别取自
 * c4=nmap/SGMap、c8=nmap/kvkmap、c8s2=nmap/KVKS2Map；native 为派生时客户端资源版本号。
 * 坐标为游戏世界坐标（与 kvk-gather-meta.js 的 AREA_POINTS 同系），顶点为 [x,y] 交替展开。
 * 精度：轮廓按 1 tmx 格提取后简化（容差 2.5 格），实测面积误差 ≤3%。
 */
export const KVK_AREA_GEO = {
${body}
};
`;
  const outFile = resolve(root, args.out);
  // 过一遍 prettier：派生输出随仓库格式闸门保持一致，反复重生成也不会引入格式 diff
  writeFileSync(outFile, await prettier.format(js, { filepath: outFile }));
  console.log('written', outFile);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
