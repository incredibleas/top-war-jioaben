/**
 * KVK 中立区采集队伍行字段（type:'kvkgather'）。
 *
 * 一行 = 一支预设队（1–8 战斗 / 9–16 采集，整表互斥）+ 资源类型多选 + 加速档位 + 删除。
 * 多选浮层复用 farmrules 的 `.pc-frkinds/.pc-frkbtn/.pc-frkpop` 结构与 kindpop 面板级生命周期。
 * 资源类型全不选 = 该行不派兵（引擎同样按 types.length 过滤）；加速档 0 = 不加速、不发送 920。
 */
import { escAttr } from '../dom.js';
import { GATHER_TYPES, typesSummary } from '../../kvk-gather-meta.js';
import { presetLabel } from '../../preset-label.js';
import { mountKindPopover } from './kindpop.js';

const TEAM_MIN = 1;
const TEAM_MAX = 16;
const MAX_ROWS = 8;

/** 加速档位（值 = 目标缩短秒数；0 = 不加速、不发 920） */
const SPEED_OPTS = [
  { value: 0, label: '不加速' },
  { value: 5, label: '5 秒' },
  { value: 15, label: '15 秒' },
  { value: 30, label: '30 秒' },
  { value: 60, label: '1 分钟' },
];

function rowsOf(ctx) {
  const c = ctx.c;
  const k = ctx.fd.key;
  if (!Array.isArray(c[k])) c[k] = [];
  return c[k];
}

function rowIdx(el) {
  const r = el && el.closest ? el.closest('.kvk-grow[data-idx]') : null;
  return r ? +r.dataset.idx : -1;
}

function resolveRow(ctx, el) {
  const list = rowsOf(ctx);
  const idx = rowIdx(el);
  if (idx < 0 || idx >= list.length) return null;
  return { list, idx, row: list[idx] };
}

function typesCell(row, idx) {
  const picked = (Array.isArray(row && row.types) ? row.types : []).map(String);
  const optRows = GATHER_TYPES.map((t) => {
    const has = picked.indexOf(t.value) !== -1;
    return (
      `<label class="pc-frkopt" title="${escAttr(t.label)}">` +
      `<input type="checkbox" class="pc-frkin kvk-gtypein" data-part="gtype" value="${t.value}"${has ? ' checked' : ''}>` +
      `<span>${escAttr(t.label)}</span></label>`
    );
  }).join('');
  const title = '资源类型（多选；全不勾 = 该行不派兵）';
  return (
    `<span class="pc-frkinds" data-grp="gtype">` +
    `<button class="pc-frkbtn" type="button" title="${title}" popovertarget="kvk-gpop-${idx}" aria-expanded="false" aria-controls="kvk-gpop-${idx}">` +
    `<span class="pc-frksum">${escAttr(typesSummary(picked))}</span>` +
    `<span class="pc-frkcaret" aria-hidden="true">▾</span></button>` +
    `<span class="pc-frkpop" id="kvk-gpop-${idx}" popover="auto" role="group" aria-label="${title}">${optRows}</span></span>`
  );
}

function rowsHTML(list) {
  const rows = Array.isArray(list) ? list : [];
  const used = {};
  rows.forEach((r) => {
    const t = Number(r && r.team);
    if (t) used[t] = true;
  });
  const opts = (sel) => {
    const out = [];
    for (let t = TEAM_MIN; t <= TEAM_MAX; t++) {
      const dis = used[t] && t !== sel ? ' disabled' : '';
      out.push(
        `<option value="${t}"${t === sel ? ' selected' : ''}${dis}>${escAttr(presetLabel(t))}</option>`,
      );
    }
    return out.join('');
  };
  const body = rows
    .map((r, i) => {
      const team = Number(r && r.team) || 9;
      const speed = Number(r && r.speed) > 0 ? Math.floor(Number(r.speed)) : 0;
      // 旧配置里的非档位值原样保留一档，避免静默改写玩家设置
      const legacy = speed > 0 && !SPEED_OPTS.some((o) => o.value === speed);
      return (
        `<div class="kvk-grow pc-frrow" data-idx="${i}">` +
        `<div class="pc-frbox"><div class="pc-frline">` +
        `<select class="kvk-gteam pc-frsel" data-part="team" title="出征预设：战斗 1–8 / 采集 9–16（整表内不可重复）">${opts(team)}</select>` +
        typesCell(r, i) +
        `<select class="kvk-gspeed pc-frsel" data-part="speed" title="派兵后的加速档位；不加速则不发 920" aria-label="加速档位">` +
        SPEED_OPTS.map(
          (o) =>
            `<option value="${o.value}"${o.value === speed ? ' selected' : ''}>${o.label}</option>`,
        ).join('') +
        (legacy ? `<option value="${speed}" selected>${speed} 秒</option>` : '') +
        `</select>` +
        `<button class="kvk-gdel pc-frdel" type="button" title="删除这支队伍" aria-label="删除这支队伍">×</button>` +
        `</div></div></div>`
      );
    })
    .join('');
  return (
    `<div class="pc-fruletop">` +
    `<span class="pc-rngtitle">采集队伍</span>` +
    `<button class="kvk-gadd pc-fradd" type="button" title="添加一支采集队伍" aria-label="添加一支采集队伍">＋</button>` +
    `</div>` +
    (body ||
      '<div class="pc-rnghint">未添加队伍 = 不派兵；点＋添加行并选择资源类型后生效。</div>') +
    `<div class="pc-rnghint">预设 1–8 战斗 / 9–16 采集；一行最多一队在采。</div>`
  );
}

function syncRowTypeUi(rowEl, row) {
  if (!rowEl || !rowEl.querySelectorAll) return;
  const picked = (Array.isArray(row.types) ? row.types : []).map(String);
  rowEl.querySelectorAll('.kvk-gtypein').forEach((cb) => {
    cb.checked = picked.indexOf(cb.value) !== -1;
  });
  const sum = rowEl.querySelector('.pc-frksum');
  if (sum) sum.textContent = typesSummary(picked);
}

export const kvkgatherType = {
  type: 'kvkgather',
  kind: 'box',
  cls: 'pc-kvkgather',
  render: rowsHTML,
  events: [
    {
      on: 'change',
      sel: '.kvk-gtypein',
      run(e, ctx) {
        const r = resolveRow(ctx, e.target);
        if (!r) return;
        const el = e.target;
        const cur = Array.isArray(r.row.types) ? r.row.types.slice() : [];
        const pos = cur.indexOf(el.value);
        if (el.checked && pos === -1) cur.push(el.value);
        else if (!el.checked && pos !== -1) cur.splice(pos, 1);
        r.row.types = cur;
        syncRowTypeUi(el.closest('.kvk-grow'), r.row);
        ctx.commit();
      },
    },
    {
      on: 'change',
      sel: '.kvk-gteam',
      run(e, ctx) {
        const r = resolveRow(ctx, e.target);
        if (!r) return;
        const team = parseInt(e.target.value, 10);
        if (!Number.isInteger(team) || team < TEAM_MIN || team > TEAM_MAX) return;
        const prev = r.row.team;
        r.row.team = team;
        // 整表互斥：目标队与其它行撞车时把对方换到本行原队（等价交换），不产生重复
        for (let i = 0; i < r.list.length; i++) {
          if (i !== r.idx && Number(r.list[i].team) === team) r.list[i].team = prev;
        }
        ctx.refresh();
        ctx.commit();
      },
    },
    {
      on: 'change',
      sel: '.kvk-gspeed',
      run(e, ctx) {
        const r = resolveRow(ctx, e.target);
        if (!r) return;
        const n = Number(e.target.value);
        r.row.speed = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
        ctx.commit();
      },
    },
    {
      on: 'click',
      sel: '.kvk-gdel,.kvk-gadd',
      run(e, ctx) {
        const el = e.target;
        const del = el && el.closest ? el.closest('.kvk-gdel') : null;
        const add = el && el.closest ? el.closest('.kvk-gadd') : null;
        if (!del && !add) return;
        const list = rowsOf(ctx);
        if (del) {
          const idx = rowIdx(del);
          if (idx >= 0 && idx < list.length) list.splice(idx, 1);
        } else {
          if (list.length >= MAX_ROWS) return;
          const used = new Set(list.map((r) => Number(r && r.team) || 0));
          let free = 0;
          for (let t = 9; t <= TEAM_MAX && !free; t++) if (!used.has(t)) free = t;
          for (let t = TEAM_MIN; t < 9 && !free; t++) if (!used.has(t)) free = t;
          if (!free) return;
          list.push({ team: free, types: [], speed: 0 });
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
