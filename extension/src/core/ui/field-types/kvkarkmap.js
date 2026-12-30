/**
 * KVK 方舟争夺 · 方舟位置小地图（type:'kvkarkmap'，只读）。
 *
 * 点位：方舟坐标来自 core/kvk-ark-meta.deriveArks（表派生，未就绪回空、不猜坐标），
 *   自身坐标来自 kvk.selfPos()（UserData.WorldCoord），且只在人站 KVK 图时画 —— 本服坐标投到 KVK 图上没有意义。
 * 归一化与设计稿同口径：left = x / world[0]、top = y / world[1]（双轴独立百分比），
 *   画布比例取 worldPx（真实世界像素），故点位不随视口变形、只是整体缩放。
 * 圆点与自身标记都是 span：可悬停看坐标，但不绑任何点击（不选点、不跳图）；整卡可收起，收起态按功能 id 记忆。
 * 队列行改动后由 panel.refreshTexts 的 .pc-kvkmap 分支重刷，高亮与「覆盖 X/N 座」跟着走。
 *
 * 底图：运行期取游戏自己的 HUD 小地图贴图（不随版本把地图美术写死进包）。路径照抄游戏
 *   NWorldMapUIComponent.setBgNode：C4 'image/world_common/minimapc4'、C8 'image/world_common/minimapkvk'、
 *   C8S2 'image/world_common/minimapkvkS2'。经 acl/hero-icon 的 loadSpriteFrame→dataURL 原语取帧
 *   （游戏世界图开着时命中的是引擎已加载缓存），贴图未到前先显示坐标网格占位。
 */
import { escAttr } from '../dom.js';
import { kvk } from '../../game-api.js';
import { deriveArks, getArkPosCache } from '../../kvk-ark-meta.js';
import { KVK_FORMS } from '../../kvk-gather-meta.js';
import { worldState } from '../../world/state.js';
import { presetLabel } from '../../preset-label.js';
import { heroIcon } from '../../acl/hero-icon.js';

/** 画布高度上限（px）：按 worldPx 比例反推最大宽度，避免 C8 竖图在窄面板里撑出半屏 */
const MAP_MAX_H = 220;

/** 收起态（fid → true）：只记本页会话，不落盘 */
const COLLAPSED = Object.create(null);

/** 形态 → 游戏 HUD 小地图贴图 bundle 路径（游戏侧按形态固定，改版换图无需动这里） */
export const MAP_TEX = {
  c4: 'image/world_common/minimapc4',
  c8: 'image/world_common/minimapkvk',
  c8s2: 'image/world_common/minimapkvkS2',
};

const TEX_URL = Object.create(null); // path → 已取到的 dataURL
const TEX_ASKED = Object.create(null); // path → 已挂加载（防重渲重复 load）
const TEX_FAIL = Object.create(null); // path → true（本会话上次没取到，露未就绪提示）
const TEX_RETRY_AT = Object.create(null); // path → 可重探时间（失败退避：面板 1Hz 重刷不重发转换）
const TEX_RETRY_MS = 30000;

/** 面板根（shadow root）：面板在 Shadow DOM 里，document.querySelectorAll 穿不进去，靠 assemble 记一次根 */
let scope = null;

/** 贴图到达后回填所有在册占位 img（面板重渲换过节点批次也认当前那批） */
function sweepTex(path, url) {
  const root = scope || (typeof document === 'undefined' ? null : document);
  if (!root || !root.querySelectorAll) return;
  root.querySelectorAll('img.kvk-mapbg').forEach(function (el) {
    if (el.dataset && el.dataset.tex === path) el.src = url;
  });
}

/** 取贴图 dataURL（未就绪回 ''，并挂一次加载）：成功落缓存；失败放开闸门但退避 30s 再重探（资源包晚就绪自愈） */
function texOf(path) {
  const url = TEX_URL[path];
  if (url) return url;
  if (!TEX_ASKED[path] && !(TEX_RETRY_AT[path] > Date.now())) {
    TEX_ASKED[path] = true;
    heroIcon.load(
      path,
      function (u) {
        if (u) {
          TEX_URL[path] = u;
          delete TEX_FAIL[path];
          delete TEX_RETRY_AT[path];
          sweepTex(path, u);
        } else {
          TEX_ASKED[path] = false;
          TEX_FAIL[path] = true;
          TEX_RETRY_AT[path] = Date.now() + TEX_RETRY_MS;
        }
      },
      { retry: true },
    );
  }
  return '';
}

/**
 * 底图 img HTML（无贴图时只留空位，网格兜底；未知形态回 ''）
 * @param {string} form KVK 形态
 * @returns {string}
 */
export function mapImgHTML(form) {
  const path = MAP_TEX[form];
  if (!path) return '';
  const url = texOf(path);
  return (
    '<img class="kvk-mapbg" alt="" draggable="false" data-tex="' +
    escAttr(path) +
    '"' +
    (url ? ' src="' + escAttr(url) + '"' : '') +
    '>'
  );
}

function safe(fn, dflt) {
  try {
    const v = fn();
    return v === undefined ? dflt : v;
  } catch (e) {
    return dflt;
  }
}

function formOf() {
  return safe(() => String(kvk.form() || ''), '');
}

function arksOf() {
  // 服务器位缓存（引擎 1461 写入）在场时点位与出征同源；未就绪回退表坐标锚点（仅展示）
  const list = safe(() => deriveArks(kvk, getArkPosCache()), []);
  return Array.isArray(list) ? list : [];
}

/** 自身坐标：只在 KVK 图上有效（本服坐标系与 KVK 图不同源） */
function selfOnKvkMap() {
  const mk = safe(() => String(worldState.mapKind() || ''), '');
  if (mk !== 'kvk_c4' && mk !== 'kvk_c8' && mk !== 'kvk_c8s2') return null;
  const p = safe(() => kvk.selfPos(), null);
  if (!p || typeof p !== 'object') return null;
  const x = Number(p.x);
  const y = Number(p.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: x, y: y };
}

export function mapPct(v, span) {
  const s = Number(span);
  const n = Number(v);
  if (!Number.isFinite(s) || s <= 0 || !Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, (n / s) * 100));
}

/** 方舟序号 → 指定它的预设队名（只算 1–N 内的有效序号） */
export function arkCoverage(rows, total) {
  const map = Object.create(null);
  if (!Array.isArray(rows) || total <= 0) return map;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const p = Number(r && r.preset);
    const who = p === 0 ? '单兵' : Number.isInteger(p) && p >= 1 ? presetLabel(p) : '未指定预设';
    const list = Array.isArray(r && r.arks) ? r.arks : [];
    for (let j = 0; j < list.length; j++) {
      const no = Number(list[j]);
      if (!Number.isInteger(no) || no < 1 || no > total) continue;
      if (!map[no]) map[no] = [];
      map[no].push(who);
    }
  }
  return map;
}

function dotsHTML(arks, cov, world) {
  return arks
    .map((a) => {
      const who = cov[a.no];
      const name = a.name ? ' ' + a.name : '';
      const state = who ? '已被 ' + who.join(' / ') + ' 指定' : '未被队列指定';
      const title = a.no + '号' + name + ' · 坐标 ' + a.x + ',' + a.y + ' · ' + state;
      return (
        `<span class="kvk-arkdot${who ? ' is-on' : ''}"` +
        ` style="left:${mapPct(a.x, world[0]).toFixed(2)}%;top:${mapPct(a.y, world[1]).toFixed(2)}%"` +
        ` title="${escAttr(title)}">${a.no}</span>`
      );
    })
    .join('');
}

function selfHTML(me, world) {
  if (!me) return '';
  const title = '我的位置 · 坐标 ' + me.x + ',' + me.y;
  return (
    `<span class="kvk-memk"` +
    ` style="left:${mapPct(me.x, world[0]).toFixed(2)}%;top:${mapPct(me.y, world[1]).toFixed(2)}%"` +
    ` title="${escAttr(title)}"></span>`
  );
}

function bodyHTML(cfg) {
  const form = formOf();
  const meta = KVK_FORMS[form];
  if (!meta) return '<div class="pc-rnghint">方舟位置不可用：未识别到 KVK 形态。</div>';
  const arks = arksOf();
  const world = meta.world;
  const cov = arkCoverage(cfg && cfg.rows, arks.length);
  const me = selfOnKvkMap();
  const wp = meta.worldPx;
  const maxW = Math.round((MAP_MAX_H * wp[0]) / wp[1]);
  const legend =
    '<div class="kvk-mlegend">' +
    '<span><i class="kvk-mlg-dot is-on" aria-hidden="true"></i>方舟点位</span>' +
    '<span><i class="kvk-mlg-self" aria-hidden="true"></i>我的位置 <b>' +
    (me ? me.x + ',' + me.y : '—') +
    '</b></span>' +
    '</div>';
  const cap =
    '<div class="kvk-mcap">' +
    escAttr(meta.short) +
    ' · 真实世界 ' +
    wp[0] +
    '×' +
    wp[1] +
    ' px · 底图取游戏地图贴图 · 圆点编号 = 方舟编号，高亮 = 已有队列指定' +
    (me ? '' : ' · 切到 KVK 地图后显示我的位置') +
    '</div>';
  const hint = arks.length
    ? ''
    : '<div class="pc-rnghint">方舟表未就绪：表加载后自动出现点位。</div>';
  const texHint = TEX_FAIL[MAP_TEX[form]]
    ? '<div class="pc-rnghint">游戏地图贴图未就绪：先用坐标网格占位，稍后自动补上。</div>'
    : '';
  return (
    // aspect-ratio 要 Chromium 88+；低版本内核由 CSS 的 @supports 兜底用 padding 撑高（见 panel-css .kvk-mapwrap）
    `<div class="kvk-mapwrap" style="--kvk-pad:${((wp[1] / wp[0]) * 100).toFixed(3)}%;aspect-ratio:${wp[0]} / ${wp[1]};max-width:${maxW}px">` +
    mapImgHTML(form) +
    dotsHTML(arks, cov, world) +
    selfHTML(me, world) +
    '</div>' +
    legend +
    hint +
    texHint +
    cap
  );
}

function render(val, fd, c, fid) {
  const form = formOf();
  const meta = KVK_FORMS[form];
  const arks = meta ? arksOf() : [];
  const cov = arkCoverage(c && c.rows, arks.length);
  const covered = arks.filter((a) => cov[a.no]).length;
  const count = arks.length ? '覆盖 ' + covered + '/' + arks.length + ' 座' : '覆盖 —';
  const collapsed = !!COLLAPSED[fid];
  const bodyId = 'kvk-mapbody-' + fid;
  return (
    '<div class="kvk-maphead">' +
    '<span class="pc-rngtitle">方舟位置</span>' +
    `<span class="kvk-mcount">${count}</span>` +
    `<button type="button" class="kvk-mtoggle" aria-expanded="${collapsed ? 'false' : 'true'}"` +
    ` aria-controls="${escAttr(bodyId)}" aria-label="${collapsed ? '展开地图' : '收起地图'}" title="${collapsed ? '展开地图' : '收起地图'}">${collapsed ? '▸' : '▾'}</button>` +
    '</div>' +
    `<div class="kvk-mapbody" id="${escAttr(bodyId)}"${collapsed ? ' hidden' : ''}>` +
    bodyHTML(c) +
    '</div>'
  );
}

export const kvkarkmapType = {
  type: 'kvkarkmap',
  kind: 'box',
  cls: 'pc-kvkmap',
  render: render,
  // 装配只做一件事：记住面板所在根（Shadow DOM），贴图异步到达时才找得到在册占位 img
  assembleSel: '.pc-kvkmap',
  assemble(box) {
    try {
      const r = box && box.getRootNode ? box.getRootNode() : null;
      if (r && r.querySelectorAll) scope = r;
    } catch (e) {
      /* 桩环境/异常 DOM：保持上一次的根，不影响渲染 */
    }
  },
  events: [
    {
      on: 'click',
      sel: '.kvk-mtoggle',
      run(e, ctx) {
        const box = e.target && e.target.closest ? e.target.closest('.pc-kvkmap') : null;
        const body = box && box.querySelector('.kvk-mapbody');
        if (!body) return;
        const open = body.hidden;
        body.hidden = !open;
        COLLAPSED[ctx.fid] = !open;
        const btn = box.querySelector('.kvk-mtoggle');
        if (btn) {
          btn.setAttribute('aria-expanded', open ? 'true' : 'false');
          btn.title = open ? '收起地图' : '展开地图';
          btn.textContent = open ? '▾' : '▸';
        }
      },
    },
  ],
};
