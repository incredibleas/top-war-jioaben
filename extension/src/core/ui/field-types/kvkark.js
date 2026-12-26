/**
 * KVK 方舟争夺 · 队列行字段（type:'kvkark'）。
 *
 * 一行 = 一支出征队：预设 0（单兵，可多行重复）/ 1–8（战斗预设，整表互斥）+ 目标方舟 1号–N号多选 + 删除。
 * 方舟数量随形态/赛季由 `core/kvk-ark-meta.deriveArks` 派生（表未就绪时 N=0，只回显已选序号，不丢设置）。
 * 多选浮层复用 farmrules 的 `.pc-frkinds/.pc-frkbtn/.pc-frkpop` 结构与 kindpop 面板级生命周期；
 * 目标全不选 = 该队不派兵（引擎同样按 arks.length 过滤）。
 */
import { escAttr } from '../dom.js';
import { kvk } from '../../game-api.js';
import { deriveArks } from '../../kvk-ark-meta.js';
import { presetLabel } from '../../preset-label.js';
import { mountKindPopover } from './kindpop.js';

const MAX_ROWS = 8;
const PRESET_MIN = 0;
const PRESET_MAX = 8;

function totalArks() {
  try {
    return deriveArks(kvk).length;
  } catch (e) {
    return 0;
  }
}

function rowsOf(ctx) {
  const c = ctx.c;
  const k = ctx.fd.key;
  if (!Array.isArray(c[k])) c[k] = [];
  return c[k];
}

function rowIdx(el) {
  const r = el && el.closest ? el.closest('.kvk-arow[data-idx]') : null;
  return r ? +r.dataset.idx : -1;
}

function resolveRow(ctx, el) {
  const list = rowsOf(ctx);
  const idx = rowIdx(el);
  if (idx < 0 || idx >= list.length) return null;
  return { list, idx, row: list[idx] };
}

/** 目标摘要：未指定 / 全部 N 座 / 前 3 个 +余数 */
export function arkSummary(picked, total) {
  const list = Array.isArray(picked) ? picked : [];
  if (!list.length) return '未指定';
  if (total > 0 && list.length >= total) return '全部 ' + total + ' 座';
  const head = list
    .slice(0, 3)
    .map((n) => n + '号')
    .join('/');
  return list.length > 3 ? head + ' +' + (list.length - 3) : head;
}

function arksCell(row, idx, total) {
  const picked = (Array.isArray(row && row.arks) ? row.arks : []).map(Number).filter(Boolean);
  // 已选但当前形态不存在（换形态/换季）的序号也回显，避免静默改设置
  const nums = [];
  for (let n = 1; n <= total; n++) nums.push(n);
  picked.forEach((n) => {
    if (nums.indexOf(n) === -1) nums.push(n);
  });
  nums.sort((a, b) => a - b);
  const optRows = nums.length
    ? nums
        .map((n) => {
          const has = picked.indexOf(n) !== -1;
          const extra = total > 0 && n > total ? '（当前形态无此号）' : '';
          return (
            `<label class="pc-frkopt" title="${escAttr(n + '号' + extra)}">` +
            `<input type="checkbox" class="pc-frkin kvk-arkin" data-part="ark" value="${n}"${has ? ' checked' : ''}>` +
            `<span>${n}号</span></label>`
          );
        })
        .join('')
    : '<div class="pc-rnghint">方舟表未就绪</div>';
  const title = '目标方舟（多选；全不勾 = 该队不派兵）';
  return (
    `<span class="pc-frkinds" data-grp="ark" data-total="${total}">` +
    `<button class="pc-frkbtn" type="button" title="${title}" popovertarget="kvk-apop-${idx}" aria-expanded="false" aria-controls="kvk-apop-${idx}">` +
    `<span class="pc-frksum">${escAttr(arkSummary(picked, total))}</span>` +
    `<span class="pc-frkcaret" aria-hidden="true">▾</span></button>` +
    `<span class="pc-frkpop" id="kvk-apop-${idx}" popover="auto" role="group" aria-label="${title}">${optRows}</span></span>`
  );
}

function rowsHTML(list) {
  const rows = Array.isArray(list) ? list : [];
  const total = totalArks();
  const used = {};
  rows.forEach((r) => {
    const p = Number(r && r.preset);
    if (Number.isInteger(p) && p !== 0) used[p] = true;
  });
  const opts = (sel) => {
    const out = [];
    for (let p = PRESET_MIN; p <= PRESET_MAX; p++) {
      const dis = used[p] && p !== sel ? ' disabled' : '';
      const label = p === 0 ? '单兵' : presetLabel(p);
      out.push(
        `<option value="${p}"${p === sel ? ' selected' : ''}${dis}>${escAttr(label)}</option>`,
      );
    }
    return out.join('');
  };
  const body = rows
    .map((r, i) => {
      const preset = Number(r && r.preset);
      const sel =
        Number.isInteger(preset) && preset >= PRESET_MIN && preset <= PRESET_MAX ? preset : 0;
      return (
        `<div class="kvk-arow pc-frrow" data-idx="${i}">` +
        `<div class="pc-frbox"><div class="pc-frline">` +
        `<select class="kvk-apreset pc-frsel" data-part="preset" title="出征预设：0 单兵（可多行）/ 1–8 战斗预设（整表内不可重复）">${opts(sel)}</select>` +
        arksCell(r, i, total) +
        `<button class="kvk-adel pc-frdel" type="button" title="删除这支队伍" aria-label="删除这支队伍">×</button>` +
        `</div></div></div>`
      );
    })
    .join('');
  return (
    `<div class="pc-fruletop">` +
    `<span class="pc-rngtitle">方舟队列</span>` +
    `<button class="kvk-aadd pc-fradd" type="button" title="添加一支方舟队伍" aria-label="添加一支方舟队伍">＋</button>` +
    `</div>` +
    (body ||
      '<div class="pc-rnghint">未添加队列 = 不派兵；点＋添加行，选预设与目标方舟后生效。</div>') +
    `<div class="pc-rnghint">一行一支队伍，同时只在一座方舟；目标全不选 = 该队不派。</div>`
  );
}

function syncRowArkUi(rowEl, row) {
  if (!rowEl || !rowEl.querySelectorAll) return;
  const picked = (Array.isArray(row.arks) ? row.arks : []).map(Number).filter(Boolean);
  rowEl.querySelectorAll('.kvk-arkin').forEach((cb) => {
    cb.checked = picked.indexOf(Number(cb.value)) !== -1;
  });
  const sum = rowEl.querySelector('.pc-frksum');
  if (sum) {
    const box = rowEl.querySelector('.pc-frkinds[data-total]');
    const total = box ? Number(box.dataset.total) || 0 : 0;
    sum.textContent = arkSummary(picked, total);
  }
}

export const kvkarkType = {
  type: 'kvkark',
  kind: 'box',
  cls: 'pc-kvkark',
  render: rowsHTML,
  events: [
    {
      on: 'change',
      sel: '.kvk-arkin',
      run(e, ctx) {
        const r = resolveRow(ctx, e.target);
        if (!r) return;
        const el = e.target;
        const n = Number(el.value);
        if (!Number.isInteger(n) || n < 1) return;
        const cur = Array.isArray(r.row.arks) ? r.row.arks.slice() : [];
        const pos = cur.indexOf(n);
        if (el.checked && pos === -1) cur.push(n);
        else if (!el.checked && pos !== -1) cur.splice(pos, 1);
        cur.sort((a, b) => a - b);
        r.row.arks = cur;
        syncRowArkUi(el.closest('.kvk-arow'), r.row);
        ctx.commit();
      },
    },
    {
      on: 'change',
      sel: '.kvk-apreset',
      run(e, ctx) {
        const r = resolveRow(ctx, e.target);
        if (!r) return;
        const preset = parseInt(e.target.value, 10);
        if (!Number.isInteger(preset) || preset < PRESET_MIN || preset > PRESET_MAX) return;
        const prev = r.row.preset;
        r.row.preset = preset;
        // 战斗预设整表互斥：与其它行撞车时等价交换（不产生重复编队）；单兵(0)不占编队，允许多行
        if (preset !== 0) {
          for (let i = 0; i < r.list.length; i++) {
            if (i !== r.idx && Number(r.list[i].preset) === preset) r.list[i].preset = prev;
          }
        }
        ctx.refresh();
        ctx.commit();
      },
    },
    {
      on: 'click',
      sel: '.kvk-adel,.kvk-aadd',
      run(e, ctx) {
        const el = e.target;
        const del = el && el.closest ? el.closest('.kvk-adel') : null;
        const add = el && el.closest ? el.closest('.kvk-aadd') : null;
        if (!del && !add) return;
        const list = rowsOf(ctx);
        if (del) {
          const idx = rowIdx(del);
          if (idx >= 0 && idx < list.length) list.splice(idx, 1);
        } else {
          if (list.length >= MAX_ROWS) return;
          const used = new Set(
            list.map((r) => Number(r && r.preset)).filter((p) => Number.isInteger(p) && p !== 0),
          );
          let free = -1;
          for (let p = PRESET_MIN; p <= PRESET_MAX && free < 0; p++) {
            if (!used.has(p)) free = p;
          }
          if (free < 0) return;
          list.push({ preset: free, arks: [] });
        }
        ctx.refresh();
        ctx.commit();
      },
    },
  ],
  mount(panel, log) {
    mountKindPopover(panel, log);
  },
};
