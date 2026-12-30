/**
 * 物品挑选清单字段类型 module（type:'picklist'，雪原列车「关键物品 / 关注物品」）。
 *
 * 纯动态增删清单：已添加行 = 名称 + × 移除；底部一枚「＋添加物品」下拉，候选 = fd.all(cfg) − 已添加
 *   （添加即从候选消失，移除即回到候选）。无排序、无勾选、无 offKey——cfg[fd.key] 就是 id 数组，
 *   与引擎消费口径（any-in 命中）同形。名称解析走 fd.resolve(id)（同 dynlist·sortable 契约），解不出显示原 id。
 * 可选 fd.max：已添加数达上限后收起下拉、计数显示 N/max，装配侧同闸兜底（如秘境增益 3 槽）。
 * 依赖面 = dom（escAttr/findFieldDescriptor）+ registry（configs/findFeature）+ ctx。
 */
import { escAttr, findFieldDescriptor } from '../dom.js';
import { configs, findFeature } from '../../registry.js';

/**
 * 候选全集（数组或 fn(cfg)），异常/缺失回 []。
 * @param {object} fd 字段描述符
 * @param {object} c 该 feature 配置
 * @returns {Array<string|number>}
 */
export function fullPool(fd, c) {
  try {
    const full = typeof fd.all === 'function' ? fd.all(c) : Array.isArray(fd.all) ? fd.all : [];
    return Array.isArray(full) ? full : [];
  } catch (e) {
    return [];
  }
}

/**
 * 行标签：fd.resolve(id) 出 [{name}] 则用名，否则回原值（与 nameOf 同兜底）。
 * @param {object} fd 字段描述符
 * @param {string|number} id 池元素
 * @returns {string}
 */
export function nameOf(fd, id) {
  try {
    if (fd && typeof fd.resolve === 'function') {
      const items = fd.resolve(id);
      if (Array.isArray(items) && items.length && items[0] && items[0].name) {
        return String(items[0].name);
      }
    }
  } catch (e) {
    /* 解析异常 → 回原值 */
  }
  return String(id);
}

/**
 * picklist 内层 HTML：标题行（已添加计数）+ 已添加行（名称 + × 移除）+ 添加下拉 + hint。
 * @param {object} fd 字段描述符（label / hint / all / resolve / 可选 max）
 * @param {object} c 该 feature 配置（fd.all 为 fn 时入参）
 * @param {Array<string|number>} arr 已添加 id 数组（cfg[fd.key]）
 * @returns {string}
 */
function picklistInnerHTML(fd, c, arr) {
  const added = Array.isArray(arr) ? arr : [];
  const label = fd.label || '物品清单';
  const rows = added
    .map((id) => {
      const nm = nameOf(fd, id);
      return (
        `<div class="pc-prow" data-pkey="${escAttr(String(id))}">` +
        `<span class="pc-pname" title="${escAttr(nm)}">${escAttr(nm)}</span>` +
        `<button type="button" class="pc-rmv pc-pdel" aria-label="移除「${escAttr(nm)}」">×</button>` +
        `</div>`
      );
    })
    .join('');
  const addedSet = new Set(added.map(String));
  const cand = fullPool(fd, c).filter((id) => !addedSet.has(String(id)));
  const max = Number(fd.max) > 0 ? Number(fd.max) : 0;
  const atMax = max > 0 && added.length >= max;
  const adder = !cand.length
    ? '<div class="pc-rnghint">候选已全部添加</div>'
    : atMax
      ? `<div class="pc-rnghint">最多添加 ${max} 项</div>`
      : `<select class="pc-psel" aria-label="添加${escAttr(label)}"><option value="">＋添加物品</option>` +
        cand
          .map((id) => `<option value="${escAttr(String(id))}">${escAttr(nameOf(fd, id))}</option>`)
          .join('') +
        `</select>`;
  return (
    `<div class="pc-slisttop">` +
    `<span class="pc-rngtitle">${escAttr(label)}</span>` +
    `<span class="pc-rnghint">已添加 ${added.length}${max > 0 ? '/' + max : ''}</span>` +
    `</div>` +
    `<div class="pc-rows">` +
    (rows || '<div class="pc-rnghint">尚未添加</div>') +
    `</div>` +
    adder +
    (fd.hint ? `<div class="pc-rnghint">${escAttr(fd.hint)}</div>` : '')
  );
}

/**
 * 装配 picklist 容器（.pc-pick）：下拉选中即追加、× 即移除；每次改动整块重刷 + ctx.commit 热更。
 * @param {HTMLElement} box .pc-pick 容器
 * @param {object} ctx 字段上下文（commit 收口 save+apply+log）
 */
function mountPickList(box, ctx) {
  const fid = box.dataset.id;
  const f = findFeature(fid);
  if (!f) return;
  const fd = findFieldDescriptor(f, box.dataset.fkey);
  if (!fd) return;
  const c = configs[fid];
  if (!Array.isArray(c[fd.key])) {
    c[fd.key] = Array.isArray(f.defaults[fd.key]) ? f.defaults[fd.key].slice() : [];
  }
  const arr = c[fd.key];
  const valByStr = new Map();
  arr.forEach((v) => valByStr.set(String(v), v));
  const rerender = () => {
    box.innerHTML = picklistInnerHTML(fd, c, arr);
    bind();
  };
  const bind = () => {
    const sel = box.querySelector('.pc-psel');
    if (sel) {
      sel.addEventListener('change', () => {
        const k = sel.value;
        sel.value = '';
        if (!k) return;
        if (arr.map(String).indexOf(k) >= 0) {
          rerender();
          return;
        }
        if (Number(fd.max) > 0 && arr.length >= Number(fd.max)) {
          rerender();
          return;
        }
        const orig = valByStr.has(k) ? valByStr.get(k) : isFinite(+k) ? +k : k;
        arr.push(orig);
        valByStr.set(k, orig);
        rerender();
        ctx.commit();
      });
    }
    box.querySelectorAll('.pc-pdel').forEach((btn) => {
      btn.addEventListener('click', () => {
        const row = btn.closest('.pc-prow');
        if (!row) return;
        const k = row.dataset.pkey;
        for (let i = arr.length - 1; i >= 0; i--) {
          if (String(arr[i]) === k) arr.splice(i, 1);
        }
        rerender();
        ctx.commit();
      });
    });
  };
  rerender();
}

/** 物品挑选清单类型（box 容器，有状态装配 assemble/sync 同源 mountPickList；interface 形状见 index.js 头注释） */
export const picklistType = {
  type: 'picklist',
  kind: 'box',
  cls: 'pc-pick',
  render: (val, fd, c) => picklistInnerHTML(fd, c, val),
  assembleSel: '.pc-pick',
  assemble: mountPickList,
  sync: mountPickList,
};
