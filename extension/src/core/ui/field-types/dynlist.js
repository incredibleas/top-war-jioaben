/**
 * 动态添加列表字段类型 module（type:'dynlist'，规范 extension/docs/ui-interaction-spec.md §2）。
 *
 * picklist 的继任者（试点：雪原列车「自动拦截·关注物品」）：已添加行收进淡色容器（减边版：行/× 无描边），
 *   通栏虚线「＋ 添加XX」在容器外下方，点击开 Popover 候选弹层——默认只列 fd.common 常用项，
 *   「展开全部 N 项」切换；已添加项置灰带 ✓；点条目=连加（就地更新行/计数/条目态，不整块重刷、弹层不关）。
 * 数据兼容红线（§2.5）：cfg[fd.key] 仍是 id 数组，与 picklist 完全同形，旧档零迁移、回滚可读。
 * sortable 档（§2.3，fd.sortable）：行序即 cfg[fd.key] 数组序——行首 ≡ 柄拖拽 +
 *   聚焦行 ↑/↓ 键盘换位（无 ⬆️⬇️ 按钮）；fd.checkable+offKey 时行首前置勾选框（off 集与顺序解耦，存储与旧 sortlist 同形）。
 *   组合档（§2.3，fd.sortable+fd.addNoun）：清单不再全量补尾，行尾挂 🗑 移出、「＋ 添加XX」开候选弹层
 *   （常用在前 +「展开全部」，与简单档同款就地更新——弹层打开态跨加删存活）；在列=参与，不与 checkable 混用。
 * 复杂档（§2.2，fd.form）：带值规则的摘要行 + 表单弹层（继任 minerules 交互层，2026-12-30 批次3）——
 *   行 `名称 …… 值摘要 ✎ 🗑`（✎=唯一编辑入口，2026-12-30 批次B 收窄——整行点击/Enter 路径退役；行尾图标批次6 替换 ›/×，语义显性），
 *   弹层为小型表单（chips 胶囊/下拉/文本/UID 反查），
 *   编辑态底栏「删除｜取消｜保存」、添加态「取消｜＋添加」；cfg[fd.key] 仍是规则对象数组，旧档零迁移。
 *   两行式摘要（§2.1 第三档，继任 farmrules，2026-12-30 批次4）：summary 返回 {name,badge?,sub?} 时行升为
 *   第一行 `主体名 [徽标] ✎ 🗑` + 第二行 s2 弱色摘要串；表单控件扩 kind:'multichips'（数组多选）/kind:'check'（布尔勾选）/
 *   kind:'text'（自由文本）/kind:'uid'（数字 UID + 失焦反查昵称，继任 uidlist，2026-12-30 批次6；保存时备注留空回退反查名），
 *   option.dis+title 渲染置灰项（已选中的不锁死，取消路径保留）；fd.topBtn 在标头挂小幽灵钮（如「归还技能组2」，
 *   onClick 由 feat 侧自接 bus，core 不反查 feat）；跨字段联动（如只剩雷神剔遗迹）走 fd.onDraft(draft,key,c) 就地收敛草稿；
 *   fd.rowCheck 行首前置勾选框写行对象 .on（缺省视为勾选，uidlist itemCheck 同口径）；fd.max 达上限置灰添加钮并计数显 N/M。
 *   UID 清单预设（§2.6，fd.uidItem，2026-12-30 批次6）：fd 声明 uidItem:'好友' 即在 core/ui 侧展开 uidFormFields 三件套
 *   （form/summary/newRule/addNoun，check 档随 rowCheck），feat 侧零 import——arch 闸「ui-only-boot-and-self」禁玩法依赖 core/ui。
 * 弹层基座与 kindpop 同纪律：Popover API 主路径（popovertarget 原生开合），老 Chrome 降级流内展开（.pc-dlist.pc-open）。
 * fd 契约：{ label, hint, all, resolve, common?:[id], max?, addNoun?, uidItem?, sortable?, checkable?, offKey?, migrate?, secSummary?,
 *   form?:[fieldDesc], summary?:(item,c)=>({name,val?,badge?,sub?}), newRule?:(c)=>item, onAdd?:(c,ctx)=>void,
 *   onDraft?:(draft,key,c)=>void, rowCheck?:boolean, topBtn?:{label,title,onClick:(c,ctx)=>void} }。
 *   fieldDesc = { key, label, kind:'chips'|'multichips'|'select'|'check'|'text'|'uid', text?, title?, placeholder?,
 *   options:[{value,label,dis?,title?}]|((c,q)=>…) }；
 *   q = { arr, idx, draft }（编辑行下标与当前草稿，供互斥/联动候选计算）。
 *   依赖面 = dom + registry + log + picklist(fullPool/nameOf) + row-drag(attachRowDrag) + uid-core(lookupPlayerName/uidFormFields)。
 */
import { escAttr, findFieldDescriptor, srAnnounce } from '../dom.js';
import { configs, findFeature } from '../../registry.js';
import { createLog } from '../../log.js';
import { fullPool, nameOf } from './picklist.js';
import { attachRowDrag } from './row-drag.js';
import { lookupPlayerName, uidFormFields } from './uid-core.js';

/** @type {ReturnType<createLog>} 模块日志器（与 ctx.js 提交流同口径 tag=CORE） */
const logCore = createLog('CORE');

/** 组件内关键选择器（装配闭包与面板级弹层基座共用） */
// 弹层基座根：dynlist 容器（.pc-dlist）之外，挂 [data-dpop-root] 的容器（如 itemlist pickMode）同样享受
// mountDListPop 的定位/降级/滚动收起生命周期（2026-12-30 批次A：添加器统一）
const DL_ROOT = '.pc-dlist, [data-dpop-root]';
/** 展开态根（注意：逗号选择器不能与类名串接，.pc-open 必须逐段拼全） */
const DL_OPEN = '.pc-dlist.pc-open, [data-dpop-root].pc-open';
const DL_BOX = '.pc-dlist-box';
const DL_POP = '.pc-dlist-pop';
/** 弹层主体（复杂档表单/简单档候选共用；委托与重刷多处引用，收口常量） */
const DL_BD = '.pc-dlist-bd';
const DL_ADD = '.pc-dlist-add';
const DL_X = '.pc-dlist-px';
/** 行尾 ✎ 编辑钮（降级档点外收起必须放行，否则开层与收起同一拍、表现为「点了没反应」） */
const DL_ACT = '.pc-dlact';
/** sortable 档行（closest/委托共用选择器） */
const SROW = '.pc-dlist-srow';
/** 复杂档摘要行（✎ 按钮=唯一编辑入口，批次B） */
const CSUM = '.pc-dl-sum';
/** 弹层打开后的首个落焦控件（批次D-10）：表单输入 → 候选项 → 底栏按钮；跳过页头 × 与勾选框 */
const DL_FIRST_FOCUS =
  '.pc-dlform input:not([type="checkbox"]),.pc-dlform select,.pc-dlchip,.pc-dlist-item,.pc-dlfoot button:not([disabled])';
/** 行尾图标（feather 风格描边、currentColor 随主题；14px 视觉 + 20px 钮位，命中经 ::before 补到 24px，编辑/删除视觉间距 10px） */
const ICON_EDIT =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>';
const ICON_DEL =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';
/** 展开态类名（降级档流内展开 / 主路径 toggle 事件同步） */
const OPEN_CLS = 'pc-open';
const ARIA_EXP = 'aria-expanded';

/**
 * 已添加行 HTML（名称 + 🗑 删除）；空清单给占位行。sortable 档走 sortRowsHTML（≡柄；组合档另挂 🗑）。
 * @param {object} fd 字段描述符
 * @param {object} c 该 feature 配置
 * @param {Array<string|number>} arr 已添加 id 数组
 * @returns {string}
 */
function rowsHTML(fd, c, arr) {
  if (fd.sortable) return sortRowsHTML(fd, c, arr);
  if (!arr.length) return '<div class="pc-dlist-empty">暂无，点下方「＋ 添加」</div>';
  return arr
    .map((id) => {
      const nm = nameOf(fd, id);
      return (
        `<div class="pc-dlist-row" data-dkey="${escAttr(String(id))}">` +
        `<span class="pc-dlname">${escAttr(nm)}</span>` +
        `<button type="button" class="pc-dlist-x" aria-label="删除「${escAttr(nm)}」">${ICON_DEL}</button>` +
        `</div>`
      );
    })
    .join('');
}

/** checkable 档的不参与集（cfg[fd.offKey] 里的 id 灰显；非 checkable 恒空） */
function offSetOf(fd, c) {
  if (!fd.checkable) return new Set();
  const off = c && Array.isArray(c[fd.offKey]) ? c[fd.offKey] : [];
  return new Set(off.map(String));
}

/**
 * sortable 档行 HTML：`≡ [☑] 名称 [🗑]`（组合档 fd.addNoun 才挂 🗑 移出钮；无 × 档行 tabindex 供 ↑/↓ 键盘换位）；未勾选行灰显。
 * @param {object} fd 字段描述符
 * @param {object} c 该 feature 配置
 * @param {Array<string|number>} arr 顺序 id 数组
 * @returns {string}
 */
function sortRowsHTML(fd, c, arr) {
  if (!arr.length)
    return `<div class="pc-dlist-empty">${fd.addNoun ? '暂无，点下方「＋ 添加' + escAttr(fd.addNoun) + '」' : '清单为空'}</div>`;
  const offSet = offSetOf(fd, c);
  return arr
    .map((id) => {
      const nm = nameOf(fd, id);
      const isOff = offSet.has(String(id));
      const chk = fd.checkable
        ? `<input type="checkbox" class="pc-dlist-ck" data-dc="${escAttr(String(id))}" aria-label="启用「${escAttr(nm)}」"${isOff ? '' : ' checked'}>`
        : '';
      const del = fd.addNoun
        ? `<button type="button" class="pc-dlist-x" aria-label="删除「${escAttr(nm)}」">${ICON_DEL}</button>`
        : '';
      return (
        `<div class="pc-dlist-row ${SROW.slice(1)}${isOff ? ' pc-dlist-off' : ''}" data-dkey="${escAttr(String(id))}" tabindex="0">` +
        '<span class="pc-dlist-grip" aria-hidden="true">≡</span>' +
        chk +
        `<span class="pc-dlname">${escAttr(nm)}</span>` +
        del +
        '</div>'
      );
    })
    .join('');
}

/**
 * 弹层候选序列：fd.common 命中的池元素按 common 顺序在前，其余按池序在后；
 * 常用项被池外因素全部剔除（如补打候选互斥剔掉全部常用催化剂）时整体退化为全量直列，不给空弹层。
 * @param {object} fd 字段描述符
 * @param {object} c 该 feature 配置
 * @returns {{common:Array, rest:Array}}
 */
function splitPool(fd, c) {
  const pool = fullPool(fd, c);
  const common = Array.isArray(fd.common) && fd.common.length ? fd.common.map(String) : null;
  if (!common) return { common: pool, rest: [] };
  const inCommon = new Set(common);
  const picked = common
    .map((k) => pool.find((id) => String(id) === k))
    .filter((id) => id !== undefined);
  if (!picked.length) return { common: pool, rest: [] };
  const rest = pool.filter((id) => !inCommon.has(String(id)));
  return { common: picked, rest };
}

/**
 * 弹层主体 HTML：常用项（收起态）或全量（展开态）+「展开全部/收起」；已添加置灰带 ✓；达上限顶部提示。
 * @param {object} fd 字段描述符
 * @param {object} c 该 feature 配置
 * @param {Array<string|number>} arr 已添加 id 数组
 * @param {boolean} expanded 是否展开全部
 * @returns {string}
 */
function bodyHTML(fd, c, arr, expanded) {
  const { common, rest } = splitPool(fd, c);
  const shown = expanded ? common.concat(rest) : common;
  const addedSet = new Set(arr.map(String));
  const max = Number(fd.max) > 0 ? Number(fd.max) : 0;
  const atMax = max > 0 && arr.length >= max;
  const cap = atMax ? `<div class="pc-dlist-empty">最多添加 ${max} 项，先移除再加</div>` : '';
  const items = shown
    .map((id) => {
      const on = addedSet.has(String(id));
      return `<button type="button" class="pc-dlist-item${on ? ' pc-dlist-on' : ''}" data-did="${escAttr(String(id))}"${
        on ? ' aria-disabled="true"' : ''
      }><span class="pc-dlinm">${escAttr(nameOf(fd, id))}</span>${on ? '<span class="pc-dliok">已添加 ✓</span>' : ''}</button>`;
    })
    .join('');
  const more =
    rest.length && expanded
      ? '<button type="button" class="pc-dlist-more" aria-expanded="true">收起常用 ▴</button>'
      : rest.length
        ? `<button type="button" class="pc-dlist-more" aria-expanded="false">展开全部 ${common.length + rest.length} 项 ▾</button>`
        : '';
  return cap + (items || '<div class="pc-dlist-empty">暂无候选</div>') + more;
}

/**
 * dynlist 内层 HTML：标头（标题+计数）+ 列表容器 + 添加按钮 + 弹层 + hint。
 * @param {object} fd 字段描述符
 * @param {object} c 该 feature 配置
 * @param {Array<string|number>} arr 已添加 id 数组（cfg[fd.key]）
 * @param {string} popId 弹层元素 id（供 popovertarget/aria-controls 回指）
 * @param {boolean} expanded 弹层是否展开全部
 * @returns {string}
 */
function dlistInnerHTML(fd, c, arr, popId, expanded) {
  if (fd.sortable) return sortInnerHTML(fd, c, arr, popId, expanded);
  if (isComplex(fd)) return complexInnerHTML(fd, c, arr, popId);
  const label = fd.label || '清单';
  const noun = fd.addNoun || '项目';
  const max = Number(fd.max) > 0 ? Number(fd.max) : 0;
  const pool = fullPool(fd, c);
  const head =
    `<div class="pc-dlist-top"><span class="pc-rngtitle">${escAttr(label)}</span>` +
    `<span class="pc-dlist-n">已添加 ${arr.length}${max > 0 ? '/' + max : ''}</span></div>`;
  const box = `<div class="pc-dlist-box">${rowsHTML(fd, c, arr)}</div>`;
  const adder = pool.length
    ? `<button type="button" class="pc-dlist-add" popovertarget="${escAttr(popId)}" aria-haspopup="dialog" aria-expanded="false" aria-controls="${escAttr(popId)}">＋ 添加${escAttr(noun)}</button>` +
      `<div class="pc-dlist-pop" id="${escAttr(popId)}" popover="auto" role="dialog" aria-label="添加${escAttr(label)}">` +
      `<div class="pc-dlist-hd"><span>添加${escAttr(label)}</span><button type="button" class="pc-dlist-px" popovertarget="${escAttr(popId)}" popovertargetaction="hide" aria-label="关闭">×</button></div>` +
      `<div class="pc-dlist-bd">${bodyHTML(fd, c, arr, expanded)}</div></div>`
    : '<div class="pc-dlist-empty">候选为空（进入对应玩法后重试）</div>';
  return head + box + adder + (fd.hint ? `<div class="pc-rnghint">${escAttr(fd.hint)}</div>` : '');
}

/**
 * sortable 档内层 HTML：标头（标题 + checkable「已启用 n/N」/ 组合档「共 N 项」值色计数）+ 行容器 + 操作提示 + hint；
 * 组合档（fd.addNoun）另挂「＋ 添加XX」+ 候选弹层（与简单档同款结构，就地更新跨开合存活）；非组合档无添加器、无弹层（全量补尾在 mountSortMode）。
 * @param {object} fd 字段描述符
 * @param {object} c 该 feature 配置
 * @param {Array<string|number>} arr 顺序 id 数组
 * @param {string} popId 弹层元素 id（组合档供 popovertarget/aria-controls 回指）
 * @param {boolean} expanded 弹层是否展开全部
 * @returns {string}
 */
function sortInnerHTML(fd, c, arr, popId, expanded) {
  const addable = !!fd.addNoun;
  const offSet = offSetOf(fd, c);
  let on = 0;
  for (const id of arr) if (!offSet.has(String(id))) on++;
  const label = fd.label || '优先级';
  const count = fd.checkable
    ? `<span class="pc-dlist-n">已启用 ${on}/${arr.length}</span>`
    : addable
      ? `<span class="pc-dlist-n">共 ${arr.length} 项</span>`
      : '';
  const head = `<div class="pc-dlist-top"><span class="pc-rngtitle">${escAttr(label)}</span>${count}</div>`;
  const box = `<div class="pc-dlist-box">${sortRowsHTML(fd, c, arr)}</div>`;
  const opText = '拖 ≡ 换位，或聚焦行按 ↑/↓ 调整顺序';
  const op = addable
    ? `<div class="pc-dlist-sortop"${arr.length > 1 ? '' : ' hidden'}>${opText}</div>`
    : arr.length > 1
      ? `<div class="pc-dlist-sortop">${opText}</div>`
      : '';
  let adder = '';
  if (addable) {
    const noun = fd.addNoun;
    const pool = fullPool(fd, c);
    adder = pool.length
      ? `<button type="button" class="pc-dlist-add" popovertarget="${escAttr(popId)}" aria-haspopup="dialog" aria-expanded="false" aria-controls="${escAttr(popId)}">＋ 添加${escAttr(noun)}</button>` +
        `<div class="pc-dlist-pop" id="${escAttr(popId)}" popover="auto" role="dialog" aria-label="添加${escAttr(label)}">` +
        `<div class="pc-dlist-hd"><span>添加${escAttr(label)}</span><button type="button" class="pc-dlist-px" popovertarget="${escAttr(popId)}" popovertargetaction="hide" aria-label="关闭">×</button></div>` +
        `<div class="pc-dlist-bd">${bodyHTML(fd, c, arr, expanded)}</div></div>`
      : '<div class="pc-dlist-empty">候选为空（进入对应玩法后重试）</div>';
  }
  return (
    head + box + op + adder + (fd.hint ? `<div class="pc-rnghint">${escAttr(fd.hint)}</div>` : '')
  );
}

/** 复杂档判定：fd.form 声明了表单字段（sortable 优先级更高，分支已先截走） */
function isComplex(fd) {
  return Array.isArray(fd.form) && fd.form.length > 0;
}

/**
 * UID 清单预设展开（fd.uidItem，规范 §2.6）：首次遇到时在描述符上烤入 uidFormFields 三件套并就地幂等；
 * check 档跟随 rowCheck（勾选行对象才带 on 字段）。feat 侧只声明 { uidItem, rowCheck?, max? }，不 import core/ui。
 * @param {object} fd 字段描述符
 */
function applyUidPreset(fd) {
  if (!fd || !fd.uidItem || Array.isArray(fd.form)) return;
  const p = uidFormFields(fd.uidItem, { check: !!fd.rowCheck });
  fd.addNoun = p.addNoun;
  fd.form = p.form;
  fd.summary = p.summary;
  fd.newRule = p.newRule;
}

/** 表单字段的候选集（options 支持数组或 (c,q)=>数组，q={arr,idx,draft} 供互斥/联动计算；无候选给空数组） */
function formOptions(f2, c, q) {
  const o = typeof f2.options === 'function' ? f2.options(c, q) : f2.options;
  return Array.isArray(o) ? o : [];
}

/** 行对象浅拷 + 数组字段切片（草稿改动不得污染已存盘行——取消即弃，重开回显原值） */
function copyRow(src) {
  const out = {};
  for (const k in src) out[k] = Array.isArray(src[k]) ? src[k].slice() : src[k];
  return out;
}

/** 弹层草稿初值：编辑=行对象深拷一层；添加=fd.newRule(c)（默认具体值，语义由 feat 侧给出） */
function newDraft(fd, c, idx, arr) {
  if (idx >= 0 && arr[idx]) return copyRow(arr[idx]);
  return typeof fd.newRule === 'function' ? copyRow(fd.newRule(c)) : {};
}

/**
 * 摘要行值段：fd.summary(item,c) → {name,val?,badge?,sub?}；summary 缺失/抛错兜底为对象 JSON 化（不断渲染）。
 * sub 非空即升两行式（§2.1 第三档）：第一行 `名 [徽标] › ×`，第二行 s2 弱色摘要串；val 段只在单行式渲染。
 * @param {object} fd 字段描述符
 * @param {object} item 规则对象
 * @param {object} c 该 feature 配置
 * @returns {{name:string,val:string,badge:string,sub:string}}
 */
function complexSummary(fd, item, c) {
  try {
    const s = typeof fd.summary === 'function' ? fd.summary(item, c) : null;
    if (s && s.name != null)
      return {
        name: String(s.name),
        val: s.val == null ? '' : String(s.val),
        badge: s.badge == null ? '' : String(s.badge),
        sub: s.sub == null ? '' : String(s.sub),
      };
  } catch {
    /* 兜底走下方 */
  }
  return { name: String((item && item.type) || ''), val: '', badge: '', sub: '' };
}

/**
 * 摘要行 HTML（批次B：✎ 为真按钮且唯一编辑入口，行本身不可点、无 tabindex；键盘 Tab 直达 ✎）：
 * 单行式 `名称 …… 值摘要 ✎ 🗑`；两行式（summary.sub）第一行 `名称 [徽标] ✎ 🗑`、第二行弱色摘要串。
 * fd.rowCheck 行首前置勾选框（写行对象 .on，缺省视为勾选）；未勾行灰显（复用 sortable 档 off 样式）。
 * @param {object} fd 字段描述符
 * @param {object} c 该 feature 配置
 * @param {Array<object>} arr 规则对象数组
 * @returns {string}
 */
function complexRowsHTML(fd, c, arr) {
  if (!arr.length) return '<div class="pc-dlist-empty">暂无规则，点下方「＋ 添加」</div>';
  return arr
    .map((item, i) => {
      const s = complexSummary(fd, item, c);
      const two = s.sub !== '';
      const off = fd.rowCheck && item && item.on === false;
      const chk = fd.rowCheck
        ? `<input type="checkbox" class="pc-dlist-ck" data-dck="${i}" aria-label="启用「${escAttr(s.name)}」"${off ? '' : ' checked'}>`
        : '';
      return (
        `<div class="pc-dlist-row pc-dl-sum${two ? ' pc-dl-sum2' : ''}${off ? ' pc-dlist-off' : ''}" data-didx="${i}">` +
        chk +
        `<span class="pc-dlname" title="${escAttr(s.name)}">${escAttr(s.name)}</span>` +
        (s.badge ? `<span class="pc-dlbadge">${escAttr(s.badge)}</span>` : '') +
        (two ? '' : `<span class="pc-dlval" title="${escAttr(s.val)}">${escAttr(s.val)}</span>`) +
        `<button type="button" class="pc-dlact" aria-label="编辑「${escAttr(s.name)}」">${ICON_EDIT}</button>` +
        `<button type="button" class="pc-dlist-x" aria-label="删除「${escAttr(s.name)}」">${ICON_DEL}</button>` +
        (two ? `<span class="pc-dlsub">${escAttr(s.sub)}</span>` : '') +
        '</div>'
      );
    })
    .join('');
}

/** 复杂档单个表单字段：chips 单选 / multichips 多选胶囊（≤8 短名枚举，§2.2）、select 原生下拉（长候选/互斥置灰）、check 布尔勾选行、text 自由文本、uid 数字 UID（失焦反查昵称回显） */
function formFieldHTML(f2, draft, c, q) {
  // 批次D-9：真实 <label for> 绑定控件，替换 title-as-name（title 不可靠、hover-only、读屏忽略）
  const ctrlId = 'pc-dlf-' + escAttr(f2.key);
  const label = `<label class="pc-dlflab" for="${ctrlId}">${escAttr(f2.label || '')}</label>`;
  const opts = formOptions(f2, c, q);
  const cur = draft[f2.key];
  if (f2.kind === 'select') {
    return `<div class="pc-dlfrow">${label}<select class="pc-fsel" id="${ctrlId}" data-fk="${escAttr(f2.key)}">${selectOptsHTML(f2, opts, draft)}</select></div>`;
  }
  if (f2.kind === 'text' || f2.kind === 'uid') {
    const v = cur == null ? '' : String(cur);
    const cls = f2.kind === 'uid' ? 'pc-dlinput pc-dluid' : 'pc-dlinput';
    const im =
      f2.kind === 'uid'
        ? ' inputmode="numeric" maxlength="20" autocomplete="off"'
        : ' autocomplete="off"';
    const hint =
      f2.kind === 'uid'
        ? `<span class="pc-dluidhint" data-uhint="${escAttr(f2.key)}"${draft._lk ? '' : ' hidden'}>${escAttr(String(draft._lk || ''))}</span>`
        : '';
    return (
      `<div class="pc-dlfrow">${label}<input type="text" class="${cls}" id="${ctrlId}"${im} data-fk="${escAttr(f2.key)}" value="${escAttr(v)}"` +
      ` placeholder="${escAttr(String(f2.placeholder || ''))}"${f2.title ? ` title="${escAttr(String(f2.title))}"` : ''}>${hint}</div>`
    );
  }
  if (f2.kind === 'check') {
    const text = String(f2.text || f2.label || '');
    return (
      `<div class="pc-dlfrow"><span class="pc-dlflab">${escAttr(f2.label || '')}</span><label class="pc-dlcheck" title="${escAttr(String(f2.title || ''))}">` +
      `<input type="checkbox" data-fk="${escAttr(f2.key)}"${cur ? ' checked' : ''}><span>${escAttr(text)}</span></label></div>`
    );
  }
  // chips 是一组按钮，非单个控件：span label + role=group aria-label 承载整组名（label[for] 不适用按钮组）
  return (
    `<div class="pc-dlfrow"><span class="pc-dlflab">${escAttr(f2.label || '')}</span>` +
    `<span class="pc-dlchips" role="group" aria-label="${escAttr(f2.label || '')}">${chipsHTML(f2, opts, draft)}</span></div>`
  );
}

/** 下拉候选：原生 <option>（长候选/互斥置灰；已选值不锁死，见 chipsHTML 同款口径） */
function selectOptsHTML(f2, opts, draft) {
  const curStr = String(draft[f2.key]);
  return opts
    .map((o) => {
      const sel = String(o.value) === curStr;
      const dis = o.dis && !sel ? ' disabled' : '';
      const title = o.title ? ` title="${escAttr(String(o.title))}"` : '';
      return `<option value="${escAttr(String(o.value))}"${sel ? ' selected' : ''}${dis}${title}>${escAttr(String(o.label))}</option>`;
    })
    .join('');
}

/** 胶囊选中判定：multichips 看成员，chips 看等值 */
function chipOn(multi, cur, v) {
  return multi && Array.isArray(cur)
    ? cur.map(String).indexOf(String(v)) >= 0
    : String(cur) === String(v);
}

/** 胶囊组按钮（chips 单选 / multichips 多选）：已选中的不因置灰条件被锁死（勾不动 = 取消不了），避免数据与控件打架 */
function chipsHTML(f2, opts, draft) {
  const cur = draft[f2.key];
  const multi = f2.kind === 'multichips';
  return opts
    .map((o) => {
      const on = chipOn(multi, cur, o.value);
      const dis = o.dis && !on ? ' disabled' : '';
      const title = o.title ? ` title="${escAttr(String(o.title))}"` : '';
      return `<button type="button" class="pc-dlchip${on ? ' on' : ''}"${dis}${title} aria-pressed="${on}" data-fk="${escAttr(f2.key)}" data-fv="${escAttr(String(o.value))}">${escAttr(String(o.label))}</button>`;
    })
    .join('');
}

/**
 * 表单就地同步（批次E，Android 卡顿/丢点击实证）：只就地改状态位，不重刷表单主体。
 * 原实现每次点胶囊都 bd.innerHTML 全量重建——手指标下的按钮节点被换掉（pointercancel 吞掉连点）、
 * IME/焦点被打断，面板还带 backdrop-filter，整块重排肉眼可见卡顿。
 * 候选集合（取值/顺序）变了才换该组 innerHTML，此时返回 true 交调用方补焦点。
 * @param {Element} bd 表单主体容器
 * @param {object} fd 字段描述符
 * @param {object} c 该 feature 配置
 * @param {object} draft 当前草稿
 * @param {object} q 候选计算上下文 {arr,idx,draft}
 * @returns {boolean} 是否发生了结构性重刷（需要补焦点）
 */
function syncFormBody(bd, fd, c, draft, q) {
  let rebuilt = false;
  const sel = (s) => bd.querySelector(s);
  fd.form.forEach((f2) => {
    const key = f2.key;
    const q2 = 'data-fk="' + key + '"';
    if (f2.kind === 'select') {
      const el = sel('select.pc-fsel[' + q2 + ']');
      if (!el) return;
      const opts = formOptions(f2, c, q);
      const sig = opts.map((o) => String(o.value)).join('\u0001');
      if (el.__pcOptSig == null)
        el.__pcOptSig = Array.from(el.options)
          .map((o) => o.value)
          .join('\u0001');
      if (el.__pcOptSig !== sig) {
        el.innerHTML = selectOptsHTML(f2, opts, draft);
        el.__pcOptSig = sig;
        rebuilt = true;
        return;
      }
      const curStr = String(draft[key]);
      const hitIdx = opts.findIndex((o) => String(o.value) === curStr);
      opts.forEach((o, i) => {
        const op = el.options[i];
        if (!op) return;
        const isSel = i === hitIdx;
        const text = String(o.label);
        if (op.textContent !== text) op.textContent = text;
        op.selected = isSel;
        op.disabled = !!(o.dis && !isSel);
        if (o.title) op.title = String(o.title);
        else op.removeAttribute('title');
      });
      return;
    }
    if (f2.kind === 'check') {
      const ck = sel('input[type="checkbox"][' + q2 + ']');
      if (ck) ck.checked = !!draft[key];
      return;
    }
    if (f2.kind === 'text' || f2.kind === 'uid') {
      // 草稿由 input 事件单向回写，联动的值回灌只在非焦点态做（别抢 IME 的输入）
      const inp = sel('input.pc-dlinput[' + q2 + ']');
      if (!inp || typeof inp.matches !== 'function' || inp.matches(':focus')) return;
      const v = draft[key] == null ? '' : String(draft[key]);
      if (inp.value !== v) inp.value = v;
      return;
    }
    const btns = Array.from(bd.querySelectorAll('button.pc-dlchip[' + q2 + ']'));
    if (!btns.length) return;
    const opts = formOptions(f2, c, q);
    const sig = opts.map((o) => String(o.value)).join('\u0001');
    if (btns.map((b) => b.dataset.fv).join('\u0001') !== sig) {
      const grp = btns[0].parentElement;
      if (grp) grp.innerHTML = chipsHTML(f2, opts, draft);
      rebuilt = true;
      return;
    }
    const cur = draft[key];
    const multi = f2.kind === 'multichips';
    opts.forEach((o, i) => {
      const b = btns[i];
      if (!b) return;
      const on = chipOn(multi, cur, o.value);
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
      b.disabled = !!(o.dis && !on);
      const text = String(o.label);
      if (b.textContent !== text) b.textContent = text;
      if (o.title) b.title = String(o.title);
      else b.removeAttribute('title');
    });
  });
  return rebuilt;
}

/** 复杂档弹层主体：fd.form 逐字段渲染（草稿驱动，改动只回写 draft，保存才落 arr） */
function formBodyHTML(fd, c, draft, q) {
  return (
    '<div class="pc-dlform">' +
    fd.form.map((f2) => formFieldHTML(f2, draft, c, q)).join('') +
    '</div>'
  );
}

/** 复杂档底栏：编辑态「删除｜取消｜保存」（删除 danger 描边推左），添加态「取消｜＋添加」（§2.2） */
function complexFootHTML(editing, noun) {
  const btns = editing
    ? '<button type="button" class="pc-dl-del">删除</button><button type="button" class="pc-dl-cancel">取消</button><button type="button" class="pc-dl-save">保存</button>'
    : '<button type="button" class="pc-dl-cancel">取消</button><button type="button" class="pc-dl-add">＋ 添加' +
      escAttr(noun) +
      '</button>';
  return `<div class="pc-dlfoot">${btns}</div>`;
}

/**
 * 复杂档内层 HTML：标头（fd.topBtn 时挂小幽灵钮）+ 摘要行容器 + 通栏「＋ 添加」+ 表单弹层（初始为添加态草稿）+ hint。
 * @param {object} fd 字段描述符
 * @param {object} c 该 feature 配置
 * @param {Array<object>} arr 规则对象数组
 * @param {string} popId 弹层元素 id
 * @returns {string}
 */
function complexInnerHTML(fd, c, arr, popId) {
  const label = fd.label || '规则';
  const noun = fd.addNoun || '条目';
  const draft = newDraft(fd, c, -1, arr);
  const max = Number(fd.max) > 0 ? Number(fd.max) : 0;
  const atMax = max > 0 && arr.length >= max;
  const top =
    fd.topBtn && fd.topBtn.label
      ? `<button type="button" class="pc-dl-topbtn" title="${escAttr(String(fd.topBtn.title || ''))}">${escAttr(String(fd.topBtn.label))}</button>`
      : '';
  const head =
    `<div class="pc-dlist-top"><span class="pc-rngtitle">${escAttr(label)}</span>` +
    top +
    `<span class="pc-dlist-n">已添加 ${arr.length}${max > 0 ? '/' + max : ''}</span></div>`;
  const box = `<div class="pc-dlist-box">${complexRowsHTML(fd, c, arr)}</div>`;
  const pop =
    `<button type="button" class="pc-dlist-add" popovertarget="${escAttr(popId)}" aria-haspopup="dialog" aria-expanded="false" aria-controls="${escAttr(popId)}"${
      atMax ? ' disabled title="已达上限 ' + max + ' 项，先删除再加"' : ''
    }>＋ 添加${escAttr(noun)}</button>` +
    `<div class="pc-dlist-pop" id="${escAttr(popId)}" popover="auto" role="dialog" aria-label="添加${escAttr(label)}">` +
    `<div class="pc-dlist-hd"><span>添加${escAttr(label)}</span><button type="button" class="pc-dlist-px" popovertarget="${escAttr(popId)}" popovertargetaction="hide" aria-label="取消添加">×</button></div>` +
    `<div class="pc-dlist-bd">${formBodyHTML(fd, c, draft, { arr, idx: -1, draft })}</div>` +
    complexFootHTML(false, noun) +
    '</div>';
  return head + box + pop + (fd.hint ? `<div class="pc-rnghint">${escAttr(fd.hint)}</div>` : '');
}

/**
 * 装配 dynlist 容器（.pc-dlist）：事件全部委托在容器上（弹层在容器 DOM 内，top-layer 点击同样冒泡回容器）。
 * 加/减只做就地更新（行/计数/弹层条目），绝不整块重刷——重刷会销毁打开中的弹层、断掉连加；
 * 每次改动 ctx.commit()（save+apply，不重建 DOM，见 ctx.js）。
 * @param {HTMLElement} box .pc-dlist 容器
 * @param {object} ctx 字段上下文（commit 收口 save+apply+log）
 */
function mountDList(box, ctx) {
  const fid = box.dataset.id;
  const f = findFeature(fid);
  if (!f) return;
  const fd = findFieldDescriptor(f, box.dataset.fkey);
  if (!fd) return;
  applyUidPreset(fd);
  const c = configs[fid];
  if (box.__pcRowDrag) return; // 拖拽进行中：跳过重刷，防摧毁被拖行（旧 sortlist 同款纪律）
  if (fd.sortable) {
    mountSortMode(box, ctx, f, fd, c, fid);
    return;
  }
  if (isComplex(fd)) {
    mountComplexMode(box, ctx, f, fd, c, fid);
    return;
  }
  if (!Array.isArray(c[fd.key])) {
    c[fd.key] = Array.isArray(f.defaults && f.defaults[fd.key]) ? f.defaults[fd.key].slice() : [];
  }
  const arr = c[fd.key];
  const valByStr = new Map();
  arr.forEach((v) => valByStr.set(String(v), v));
  const popId = 'pc-dlpop-' + fid + '-' + fd.key;
  if (!box.__pcDlistMore) box.__pcDlistMore = false;
  box.innerHTML = dlistInnerHTML(fd, c, arr, popId, box.__pcDlistMore);

  /** 就地回显：行容器 / 计数 / 弹层主体（弹层元素本身不动，保持打开态） */
  const update = () => {
    const rows = box.querySelector(DL_BOX);
    if (rows) rows.innerHTML = rowsHTML(fd, c, arr);
    const n = box.querySelector('.pc-dlist-n');
    if (n) {
      const max = Number(fd.max) > 0 ? Number(fd.max) : 0;
      n.textContent = '已添加 ' + arr.length + (max > 0 ? '/' + max : '');
    }
    const bd = box.querySelector(DL_BD);
    if (bd) bd.innerHTML = bodyHTML(fd, c, arr, box.__pcDlistMore);
  };

  // 面板重建走 assemble 重绑新闭包；容器级监听只挂一次，经 __pcDlistOps 换指向防叠加
  if (!box.__pcDlistBound) {
    box.__pcDlistBound = true;
    box.addEventListener('click', (e) => {
      const el = e.target.closest ? e.target : null;
      if (!el || !box.__pcDlistOps) return;
      box.__pcDlistOps(el);
    });
  }
  box.__pcDlistOps = (el) => {
    const addBtn = el.closest(DL_ADD);
    if (addBtn) {
      // 老 Chrome 无 Popover API：popovertarget 失效，降级为流内展开/收起（主路径交给原生开合）
      const pop = box.querySelector(DL_POP);
      if (pop && typeof pop.showPopover !== 'function') {
        const open = box.classList.toggle(OPEN_CLS);
        addBtn.setAttribute(ARIA_EXP, String(open));
      }
      return;
    }
    if (el.closest(DL_X)) {
      box.classList.remove(OPEN_CLS);
      const a = box.querySelector(DL_ADD);
      if (a) {
        a.setAttribute(ARIA_EXP, 'false');
        if (a.focus) a.focus(); // 降级档焦点归还（主路径由 toggle 监听归还，批次D-10）
      }
      return;
    }
    const del = el.closest('.pc-dlist-x');
    if (del) {
      const row = del.closest('.pc-dlist-row');
      if (!row) return;
      const k = row.dataset.dkey;
      for (let i = arr.length - 1; i >= 0; i--) {
        if (String(arr[i]) === k) arr.splice(i, 1);
      }
      update();
      ctx.commit();
      srAnnounce(box, `已删除「${nameOf(fd, k)}」，共 ${arr.length} 项`);
      return;
    }
    const more = el.closest('.pc-dlist-more');
    if (more) {
      box.__pcDlistMore = !box.__pcDlistMore;
      more.setAttribute(ARIA_EXP, String(box.__pcDlistMore));
      const bd = box.querySelector(DL_BD);
      if (bd) bd.innerHTML = bodyHTML(fd, c, arr, box.__pcDlistMore);
      return;
    }
    const item = el.closest('.pc-dlist-item');
    if (item && !item.classList.contains('pc-dlist-on')) {
      const k = item.dataset.did;
      if (arr.map(String).indexOf(k) >= 0) return;
      const max = Number(fd.max) > 0 ? Number(fd.max) : 0;
      if (max > 0 && arr.length >= max) return;
      const orig = valByStr.has(k) ? valByStr.get(k) : isFinite(+k) ? +k : k;
      arr.push(orig);
      valByStr.set(k, orig);
      update();
      ctx.commit();
      srAnnounce(box, `已添加「${nameOf(fd, orig)}」，共 ${arr.length} 项`);
    }
  };
}

/**
 * sortable 档装配（继任已退役 sortlist，语义逐条对齐）：defaults 兜底 → fd.migrate 收敛 → fd.all 补尾（池新增项自动到末尾；
 * 组合档 fd.addNoun 跳过补尾——清单=已添加项），行序即 cfg[fd.key] 数组序（§2.5 存储形状不变）。
 * 换位三路径同源 commit：≡ 柄拖拽（row-drag）、聚焦行 ↑/↓（键盘，无 ⬆️⬇️ 按钮）、checkable 勾选切 cfg[fd.offKey]（off 集与顺序解耦）。
 * 非组合档改动一律整块重刷（无弹层，重建安全）；组合档加/删/展开走就地更新（弹层打开态跨改动存活，简单档同款纪律）+ secSummary 就地回写。
 * @param {HTMLElement} box .pc-dlist 容器
 * @param {object} ctx 字段上下文（commit 收口 save+apply+log）
 * @param {object} f 该 feature 注册项（defaults 兜底）
 * @param {object} fd 字段描述符
 * @param {object} c 该 feature 配置
 * @param {string} fid feature id（secSummary 入参）
 */
function mountSortMode(box, ctx, f, fd, c, fid) {
  const addable = !!fd.addNoun;
  if (!Array.isArray(c[fd.key])) {
    c[fd.key] = Array.isArray(f.defaults && f.defaults[fd.key]) ? f.defaults[fd.key].slice() : [];
  }
  const arr = c[fd.key];
  const popId = 'pc-dlpop-' + fid + '-' + fd.key;
  if (!box.__pcDlistMore) box.__pcDlistMore = false;
  /** 折叠卡头计数（如渠道「7/8」）：改序/勾选后即地回写，不等整卡重建 */
  const syncSecSum = () => {
    if (typeof fd.secSummary !== 'function') return;
    const body = box.closest ? box.closest('.pc-fsec-body') : null;
    const head = body && body.previousElementSibling;
    const sum = head && head.querySelector ? head.querySelector('.pc-fsecsum') : null;
    if (sum) sum.textContent = String(fd.secSummary(c, fid) || '');
  };
  const commit = () => {
    ctx.commit();
    syncSecSum();
  };
  // 历史口径收敛（如科技同类归并）：先迁移再补尾；幂等，只在真变化时落盘
  if (typeof fd.migrate === 'function') {
    const before = arr.join(',');
    const migrated = fd.migrate(arr, c);
    if (Array.isArray(migrated)) {
      arr.length = 0;
      for (const v of migrated) arr.push(v);
    }
    if (arr.join(',') !== before) commit();
  }
  if (fd.all != null && !addable) {
    const fullArr = typeof fd.all === 'function' ? fd.all(c) : fd.all;
    if (Array.isArray(fullArr)) {
      for (const id of fullArr) if (arr.indexOf(id) < 0) arr.push(id);
    }
  }
  if (fd.checkable && !Array.isArray(c[fd.offKey])) {
    c[fd.offKey] = Array.isArray(f.defaults && f.defaults[fd.offKey])
      ? f.defaults[fd.offKey].slice()
      : [];
  }
  const offArr = c[fd.offKey];
  const valByStr = new Map();
  arr.forEach((v) => valByStr.set(String(v), v));
  /** 组合档就地回显：行 / 计数 / 操作提示显隐 / 弹层主体（弹层元素本身不动，保持打开态） */
  const updateInPlace = () => {
    const rows = box.querySelector(DL_BOX);
    if (rows) rows.innerHTML = sortRowsHTML(fd, c, arr);
    const n = box.querySelector('.pc-dlist-n');
    if (n)
      n.textContent = fd.checkable ? `已启用 ${onCount()}/${arr.length}` : `共 ${arr.length} 项`;
    const op = box.querySelector('.pc-dlist-sortop');
    if (op) op.hidden = arr.length <= 1;
    const bd = box.querySelector(DL_BD);
    if (bd) bd.innerHTML = bodyHTML(fd, c, arr, box.__pcDlistMore);
    const max = Number(fd.max) > 0 ? Number(fd.max) : 0;
    const a = box.querySelector(DL_ADD);
    if (a && max > 0) a.disabled = arr.length >= max;
  };
  const onCount = () => {
    const offSet = offSetOf(fd, c);
    let on = 0;
    for (const id of arr) if (!offSet.has(String(id))) on++;
    return on;
  };
  const rerender = (focusKey) => {
    if (addable) updateInPlace();
    else box.innerHTML = sortInnerHTML(fd, c, arr, popId, box.__pcDlistMore);
    bindRows();
    if (focusKey != null) {
      box.querySelectorAll(SROW).forEach((r) => {
        if (r.dataset.dkey === focusKey) r.focus();
      });
    }
  };
  /** 松手/换位收尾：按当前 DOM 序回写 arr（数字 id 保原类型），重刷 + 存档 + 热更 */
  const commitFromDom = (els) => {
    const order = els.map((r) => {
      const k = r.dataset.dkey;
      return valByStr.has(k) ? valByStr.get(k) : isFinite(+k) ? +k : k;
    });
    arr.length = 0;
    for (const v of order) arr.push(v);
    rerender();
    commit();
  };
  const bindDrag = attachRowDrag({
    box: box,
    rowSel: DL_BOX + ' ' + SROW,
    wrapSel: DL_BOX,
    handleSel: '.pc-dlist-grip',
    skipCls: ['pc-dlist-ck'],
    commit: commitFromDom,
  });
  // 聚焦行 ↑/↓ 换位（§2.3 键盘路径）：容器级监听只挂一次，经 __pcDlistSortMove 换指向防叠加
  if (!box.__pcDlistSortKb) {
    box.__pcDlistSortKb = true;
    box.addEventListener('keydown', (e) => {
      const el = e.target;
      const row = el && el.closest ? el.closest(SROW) : null;
      if (!row || !box.__pcDlistSortMove) return;
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      box.__pcDlistSortMove(row, e.key === 'ArrowUp' ? -1 : 1);
    });
  }
  box.__pcDlistSortMove = (row, dir) => {
    const k = row.dataset.dkey;
    const i = arr.map(String).indexOf(k);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= arr.length) return;
    const t = arr[i];
    arr[i] = arr[j];
    arr[j] = t;
    rerender(k);
    commit();
  };
  const bindRows = () => {
    bindDrag();
    if (!fd.checkable) return;
    box.querySelectorAll('.pc-dlist-ck').forEach((chk) => {
      chk.addEventListener('click', (e) => e.stopPropagation());
      chk.addEventListener('change', () => {
        const idStr = chk.dataset.dc;
        const at = offArr.map(String).indexOf(idStr);
        if (chk.checked) {
          if (at !== -1) offArr.splice(at, 1);
        } else if (at === -1) {
          offArr.push(isFinite(+idStr) ? +idStr : idStr);
        }
        rerender();
        commit();
      });
    });
  };
  // 组合档：点击委托复用容器级闸（__pcDlistBound 换指向防叠加），加/删/展开就地更新——弹层打开态跨改动存活（简单档同款纪律）
  if (addable) {
    if (!box.__pcDlistBound) {
      box.__pcDlistBound = true;
      box.addEventListener('click', (e) => {
        const el = e.target.closest ? e.target : null;
        if (!el || !box.__pcDlistOps) return;
        box.__pcDlistOps(el);
      });
    }
    box.__pcDlistOps = (el) => {
      const addBtn = el.closest(DL_ADD);
      if (addBtn) {
        // 老 Chrome 无 Popover API：popovertarget 失效，降级为流内展开/收起（主路径交给原生开合）
        const pop = box.querySelector(DL_POP);
        if (pop && typeof pop.showPopover !== 'function') {
          const open = box.classList.toggle(OPEN_CLS);
          addBtn.setAttribute(ARIA_EXP, String(open));
        }
        return;
      }
      if (el.closest(DL_X)) {
        box.classList.remove(OPEN_CLS);
        const a = box.querySelector(DL_ADD);
        if (a) {
          a.setAttribute(ARIA_EXP, 'false');
          if (a.focus) a.focus(); // 降级档焦点归还（主路径由 toggle 监听归还，批次D-10）
        }
        return;
      }
      const del = el.closest('.pc-dlist-x');
      if (del) {
        const row = del.closest(SROW);
        if (!row) return;
        const k = row.dataset.dkey;
        for (let i = arr.length - 1; i >= 0; i--) {
          if (String(arr[i]) === k) arr.splice(i, 1);
        }
        if (Array.isArray(offArr)) {
          const at = offArr.map(String).indexOf(k);
          if (at !== -1) offArr.splice(at, 1);
        }
        rerender();
        commit();
        return;
      }
      const more = el.closest('.pc-dlist-more');
      if (more) {
        box.__pcDlistMore = !box.__pcDlistMore;
        more.setAttribute(ARIA_EXP, String(box.__pcDlistMore));
        const bd = box.querySelector(DL_BD);
        if (bd) bd.innerHTML = bodyHTML(fd, c, arr, box.__pcDlistMore);
        return;
      }
      const item = el.closest('.pc-dlist-item');
      if (item && !item.classList.contains('pc-dlist-on')) {
        const k = item.dataset.did;
        if (arr.map(String).indexOf(k) >= 0) return;
        const max = Number(fd.max) > 0 ? Number(fd.max) : 0;
        if (max > 0 && arr.length >= max) return;
        const orig = valByStr.has(k) ? valByStr.get(k) : isFinite(+k) ? +k : k;
        arr.push(orig);
        valByStr.set(k, orig);
        rerender();
        commit();
      }
    };
    box.innerHTML = sortInnerHTML(fd, c, arr, popId, box.__pcDlistMore);
  }
  rerender();
  syncSecSum();
}

/**
 * 复杂档装配（继任 minerules/farmrules 交互层，规范 §2.2）：草稿态活在闭包（editIdx + draft），
 * 表单控件只回写 draft，「保存/＋添加」才落 arr 并 ctx.commit()——取消/关闭天然放弃改动，无需事务回滚。
 * 控件改动后重刷表单主体（fd.onDraft 先做跨字段联动收敛，如只剩雷神剔遗迹），置灰/选中态随草稿就地回显；
 * 行/计数就地更新（不整块重刷，弹层开合由基座管）；× 与底栏「删除」直删即落盘；
 * 加行 fd.onAdd(c,ctx) 承接 feat 语义（如加行暂停总开关）；标头 fd.topBtn.onClick(c,ctx) 由 feat 自接（如 bus 归还技能组2）。
 * 事件复用容器级委托（__pcDlistBound/__pcDlistOps 同款换指向，防面板重装配叠加监听）；编辑入口=✎ 原生 button（批次B，无行级键闸）。
 * @param {HTMLElement} box .pc-dlist 容器
 * @param {object} ctx 字段上下文（commit 收口 save+apply+log）
 * @param {object} f 该 feature 注册项（defaults 兜底）
 * @param {object} fd 字段描述符
 * @param {object} c 该 feature 配置
 * @param {string} fid feature id（弹层 id 组成）
 */
function mountComplexMode(box, ctx, f, fd, c, fid) {
  if (!Array.isArray(c[fd.key])) {
    c[fd.key] = Array.isArray(f.defaults && f.defaults[fd.key]) ? f.defaults[fd.key].slice() : [];
  }
  const arr = c[fd.key];
  const label = fd.label || '规则';
  const noun = fd.addNoun || '条目';
  const popId = 'pc-dlpop-' + fid + '-' + fd.key;
  let editIdx = -1;
  let draft = newDraft(fd, c, -1, arr);
  /** 草稿是否有未保存改动 + 打开时的源行快照：被动收起（点穿浮层/误滚）后重开同一目标才续用草稿 */
  let draftDirty = false;
  let draftBase = '';
  /** 候选计算上下文：编辑行下标 + 当前草稿（options fn 据此算互斥置灰/联动禁用） */
  const qNow = () => ({ arr, idx: editIdx, draft });
  box.innerHTML = complexInnerHTML(fd, c, arr, popId);

  /** 打开态同步（编辑/添加两用）：标题、表单主体、底栏、弹层无障碍名 */
  const syncPop = () => {
    const pop = box.querySelector(DL_POP);
    if (!pop) return;
    const title =
      editIdx >= 0
        ? `编辑${escAttr(label)} · ${escAttr(complexSummary(fd, arr[editIdx] || {}, c).name)}`
        : `添加${escAttr(label)}`;
    const hd = pop.querySelector('.pc-dlist-hd > span');
    if (hd) hd.outerHTML = `<span>${title}</span>`;
    pop.setAttribute('aria-label', editIdx >= 0 ? `编辑${label}` : `添加${label}`);
    const px = pop.querySelector(DL_X);
    if (px) px.setAttribute('aria-label', editIdx >= 0 ? '取消编辑' : '取消添加');
    const bd = pop.querySelector(DL_BD);
    if (bd) bd.innerHTML = formBodyHTML(fd, c, draft, qNow());
    const foot = pop.querySelector('.pc-dlfoot');
    if (foot) foot.outerHTML = complexFootHTML(editIdx >= 0, noun);
  };
  const closePop = () => {
    const pop = box.querySelector(DL_POP);
    if (pop && typeof pop.hidePopover === 'function') {
      try {
        pop.hidePopover();
      } catch {
        /* 已收起 */
      }
    } else {
      box.classList.remove(OPEN_CLS);
    }
    const a = box.querySelector(DL_ADD);
    if (a) {
      a.setAttribute(ARIA_EXP, 'false');
      const aeNode = box.getRootNode ? box.getRootNode() : document;
      const ae = aeNode && aeNode.activeElement;
      const popEl = box.querySelector(DL_POP);
      if (ae && popEl && popEl.contains && popEl.contains(ae) && a.focus) a.focus(); // 降级档焦点归还（批次D-10）
    }
    editIdx = -1;
    draft = newDraft(fd, c, -1, arr);
    draftDirty = false;
    draftBase = '';
  };
  /**
   * 弹层主体就位（编辑/添加两用）：先定目标态再回灌表单。
   * 被动收起（点穿浮层缺角、误滚）不算取消——同一目标重开时续用内存草稿，
   * 否则用户选了一半的胶囊会被静默清空（2026-12-31 Android 反馈）。源行被改过则一律重取。
   */
  const primePop = (idx) => {
    const same =
      idx === editIdx && draftDirty && (idx < 0 || draftBase === JSON.stringify(arr[idx] || null));
    editIdx = idx;
    if (!same) {
      draft = newDraft(fd, c, idx, arr);
      draftBase = idx >= 0 ? JSON.stringify(arr[idx] || null) : '';
      draftDirty = false;
    }
    syncPop();
  };
  /** 开弹层：先置草稿并回灌表单，再开（原生路径 showPopover / 降级路径流内 .pc-open） */
  const openPop = (idx) => {
    primePop(idx);
    const pop = box.querySelector(DL_POP);
    if (!pop) return;
    if (typeof pop.showPopover === 'function') {
      try {
        pop.showPopover();
      } catch {
        /* 已打开 */
      }
    } else {
      box.classList.add(OPEN_CLS);
      const a = box.querySelector(DL_ADD);
      if (a) a.setAttribute(ARIA_EXP, 'true');
      // 降级档弹层排在行下方、可能落在折叠线外：滚到可见处（nearest = 已可见就不动，
      // 不把刚点的那一行顶出屏）。滚动收起在该档已不挂，滚了也不会把表单判死。
      if (pop.scrollIntoView) pop.scrollIntoView({ block: 'nearest' });
    }
  };
  /** 摘要行/计数就地更新（不重刷 pop，保持打开态与草稿）；fd.max 时同步添加钮置灰态 */
  const rerenderRows = () => {
    const rows = box.querySelector(DL_BOX);
    if (rows) rows.innerHTML = complexRowsHTML(fd, c, arr);
    const max = Number(fd.max) > 0 ? Number(fd.max) : 0;
    const n = box.querySelector('.pc-dlist-n');
    if (n) n.textContent = `已添加 ${arr.length}${max > 0 ? '/' + max : ''}`;
    const a = box.querySelector(DL_ADD);
    if (a && max > 0) {
      a.disabled = arr.length >= max;
      if (a.disabled) a.title = '已达上限 ' + max + ' 项，先删除再加';
      else a.removeAttribute('title');
    }
  };
  /** 落盘收尾：剔除草稿内部键（_lk/_lkQ 等下划线前缀），备注留空回退反查昵称（uid 档行对象仍是 {uid,name,on?}） */
  const finalizeDraft = (d) => {
    const out = {};
    for (const k in d) if (k[0] !== '_') out[k] = d[k];
    if (out.name != null && String(out.name) === '' && typeof d._lk === 'string' && d._lk)
      out.name = d._lk;
    return out;
  };
  /** 保存/添加收尾：草稿落位（编辑替换 / 添加 push+fd.onAdd 承接 feat 语义，max 闸双保险）→ 关弹层 → 回显 + commit */
  const saveDraft = () => {
    // uid 表单拦空 UID：引擎侧按「清单即有效行」消费，落盘空行只会变死数据
    const uidField = fd.form.find((x) => x.kind === 'uid');
    if (uidField && !String(draft[uidField.key] == null ? '' : draft[uidField.key]).trim()) {
      const bd = box.querySelector(DL_BD);
      const hint = bd && bd.querySelector('[data-uhint]');
      if (hint) {
        hint.textContent = '请先输入 UID';
        hint.hidden = false;
        hint.classList.add('pc-dlerr');
        const inp = bd.querySelector('input.pc-dluid');
        if (inp && inp.focus) inp.focus();
      }
      return;
    }
    const row = finalizeDraft(draft);
    const wasEdit = editIdx >= 0 && editIdx < arr.length;
    if (wasEdit) arr[editIdx] = row;
    else {
      const max = Number(fd.max) > 0 ? Number(fd.max) : 0;
      if (max > 0 && arr.length >= max) {
        closePop();
        return;
      }
      arr.push(row);
      // feat 联动回调按事件级 ctx 形状编写，装配路径若仍缺能力会当场抛错：行已 push，
      //   不能让联动失败吞掉「关弹层+回显+落盘」收尾——降级为告警，添加本身照常生效
      if (typeof fd.onAdd === 'function') {
        try {
          fd.onAdd(c, ctx);
        } catch (e) {
          logCore.warn(
            'dynlist fd.onAdd 抛错（已忽略，行照常落盘）: feature=%s;key=%s;err=%s',
            f.id,
            fd.key,
            e && e.message,
          );
        }
      }
    }
    closePop();
    rerenderRows();
    ctx.commit();
    srAnnounce(
      box,
      `${wasEdit ? '已保存' : '已添加'}「${row.name || row.type || ''}」，共 ${arr.length} 条`,
    );
  };
  /** 表单控件取值 → draft（option 原值保数字类型，脱表值原样存字符串；multichips 按成员增删、保持声明序无关的原序追加） */
  const setDraftValue = (key, raw) => {
    if (!draft) return;
    const f2 = fd.form.find((x) => x.key === key);
    if (!f2) return;
    const hit = formOptions(f2, c, qNow()).find((o) => String(o.value) === raw);
    const val = hit ? hit.value : raw;
    if (f2.kind === 'multichips') {
      const cur = Array.isArray(draft[key]) ? draft[key].slice() : [];
      const at = cur.findIndex((x) => String(x) === String(val));
      if (at >= 0) cur.splice(at, 1);
      else cur.push(val);
      draft[key] = cur;
    } else {
      draft[key] = val;
    }
  };
  /** 控件改动收尾：fd.onDraft 跨字段联动收敛 → 就地同步表单状态位（不重建主体，见 syncFormBody 说明） */
  const applyDraft = (key, focusVal) => {
    draftDirty = true;
    if (typeof fd.onDraft === 'function') fd.onDraft(draft, key, c);
    const bd = box.querySelector(DL_BD);
    if (!bd) return;
    if (!syncFormBody(bd, fd, c, draft, qNow())) return; // 无结构性重刷：触发节点还在，焦点自然保留
    bd.querySelectorAll('[data-fk]').forEach((x) => {
      if (x.dataset.fk !== key) return;
      if (focusVal != null && x.dataset.fv !== focusVal) return;
      if (x.focus) x.focus({ preventScroll: true });
    });
  };

  // 点击委托复用简单模式的容器级闸（同 __pcDlistOps 换指向，防面板重装配叠加监听）
  if (!box.__pcDlistBound) {
    box.__pcDlistBound = true;
    box.addEventListener('click', (e) => {
      const el = e.target.closest ? e.target : null;
      if (!el || !box.__pcDlistOps) return;
      box.__pcDlistOps(el);
    });
  }
  box.__pcDlistOps = (el) => {
    if (el.closest('.pc-dl-topbtn')) {
      if (fd.topBtn && typeof fd.topBtn.onClick === 'function') fd.topBtn.onClick(c, ctx);
      return;
    }
    if (el.closest(DL_ADD)) {
      // 原生路径 UA 负责开合，这里只把弹层同步回「添加」草稿；降级路径 openPop 直接置 .pc-open
      const pop = box.querySelector(DL_POP);
      if (pop && typeof pop.showPopover !== 'function') openPop(-1);
      else primePop(-1);
      return;
    }
    if (el.closest(DL_X)) {
      closePop();
      return;
    }
    if (el.closest('.pc-dl-cancel')) {
      closePop();
      return;
    }
    if (el.closest('.pc-dl-del')) {
      const nm0 = editIdx >= 0 ? complexSummary(fd, arr[editIdx] || {}, c).name : '';
      if (editIdx >= 0 && editIdx < arr.length) arr.splice(editIdx, 1);
      closePop();
      rerenderRows();
      ctx.commit();
      srAnnounce(box, `已删除「${nm0}」，共 ${arr.length} 条`);
      return;
    }
    if (el.closest('.pc-dl-add') || el.closest('.pc-dl-save')) {
      saveDraft();
      return;
    }
    const chip = el.closest('.pc-dlchip');
    if (chip) {
      if (chip.disabled) return;
      setDraftValue(chip.dataset.fk, chip.dataset.fv);
      applyDraft(chip.dataset.fk, chip.dataset.fv);
      return;
    }
    if (el.closest('.pc-dlist-ck')) return; // 行首勾选：值走 change 委托，点击不得升格为「开编辑弹层」
    const del = el.closest('.pc-dlist-x');
    if (del) {
      const row = del.closest(CSUM);
      if (!row) return;
      const nm0 = (row.querySelector('.pc-dlname') || {}).textContent || '';
      arr.splice(Number(row.dataset.didx), 1);
      rerenderRows();
      ctx.commit();
      srAnnounce(box, `已删除「${nm0}」，共 ${arr.length} 条`);
      return;
    }
    // 批次B：编辑入口收窄到 ✎ 钮（整行点击路径退役）
    const edit = el.closest('.pc-dlact');
    if (edit) {
      const row = edit.closest(CSUM);
      if (row) openPop(Number(row.dataset.didx));
    }
  };
  // select/checkbox 改值走 change（委托容器级，只挂一次经换指向防叠加）；rowCheck 行勾选（data-dck）同源
  if (!box.__pcDlistCpxCh) {
    box.__pcDlistCpxCh = true;
    box.addEventListener('change', (e) => {
      const el = e.target;
      const ctl =
        el && el.closest
          ? el.closest(
              'select[data-fk],input[type="checkbox"][data-fk],input.pc-dlist-ck[data-dck]',
            )
          : null;
      if (ctl && box.__pcDlistCpxInput) box.__pcDlistCpxInput(ctl);
    });
  }
  box.__pcDlistCpxInput = (ctl) => {
    if (ctl.dataset.dck != null && !ctl.dataset.fk) {
      const i = Number(ctl.dataset.dck);
      if (!arr[i]) return;
      arr[i].on = !!ctl.checked;
      rerenderRows();
      ctx.commit();
      return;
    }
    const key = ctl.dataset.fk;
    if (!draft || !key) return;
    const f2 = fd.form.find((x) => x.key === key);
    if (!f2) return;
    if (f2.kind === 'check') draft[key] = !!ctl.checked;
    else setDraftValue(key, ctl.value);
    applyDraft(key, null);
  };
  // 文本/UID 输入：input 事件只回写草稿、不重刷表单（重刷会打断打字/IME；反查回显另走 focusout 直改 hint）
  if (!box.__pcDlistCpxIn) {
    box.__pcDlistCpxIn = true;
    box.addEventListener('input', (e) => {
      const el = e.target;
      const inp = el && el.closest ? el.closest('input.pc-dlinput[data-fk]') : null;
      if (inp && box.__pcDlistCpxText) box.__pcDlistCpxText(inp);
    });
  }
  box.__pcDlistCpxText = (inp) => {
    if (!draft) return;
    const key = inp.dataset.fk;
    if (!fd.form.some((x) => x.key === key)) return;
    draft[key] = inp.value;
    draftDirty = true;
    if (key[0] === '_') return;
    if (fd.form.some((x) => x.key === key && x.kind === 'uid')) {
      draft._lk = '';
      draft._lkQ = '';
      const hint = inp.parentElement && inp.parentElement.querySelector('[data-uhint]');
      if (hint) {
        hint.hidden = true;
        hint.textContent = '';
        hint.classList.remove('pc-dlerr');
      }
    }
  };
  // UID 失焦反查（继任 uidlist 行内状态机的弹层版）：成功回显昵称入草稿 _lk（不落盘键，保存时备注留空才顶替 name）
  if (!box.__pcDlistCpxFo) {
    box.__pcDlistCpxFo = true;
    box.addEventListener('focusout', (e) => {
      const el = e.target;
      const inp = el && el.closest ? el.closest('input.pc-dluid[data-fk]') : null;
      if (inp && box.__pcDlistCpxLookup) box.__pcDlistCpxLookup(inp);
    });
  }
  box.__pcDlistCpxLookup = async (inp) => {
    const captured = draft;
    if (!captured) return;
    const key = inp.dataset.fk;
    const uid = String(inp.value || '').trim();
    inp.value = uid;
    captured[key] = uid;
    const hint = inp.parentElement && inp.parentElement.querySelector('[data-uhint]');
    const setHint = (text, err) => {
      if (!hint) return;
      hint.textContent = text;
      hint.hidden = !text;
      hint.classList.toggle('pc-dlerr', !!err);
    };
    if (!uid || uid === captured._lkQ) {
      if (!uid) captured._lk = '';
      return;
    }
    setHint('查询中…', false);
    const res = await lookupPlayerName(uid);
    if (draft !== captured || !inp.isConnected) return; // 草稿已切换/表单已重刷：丢弃本次回写
    captured._lkQ = uid;
    if (res.ok) {
      captured._lk = res.name || '';
      setHint(res.name ? '昵称：' + res.name : '', false);
    } else {
      captured._lk = '';
      setHint(res.msg || '查无此人', true);
    }
  };
  // 批次B：行 Enter/Space 键闸随整行点击退役——✎ 为原生 button，Enter/Space 由平台直接送达 openPop
}

/**
 * 面板级 dynlist 弹层生命周期（定位 + 降级收起），与 kindpop 同纪律、独立幂等闸。
 * 主路径：beforetoggle 时把弹层 fixed 到「＋ 添加」按钮下方（放不下翻上方），<420px 视口按面板宽度出底部式抽屉；
 * 降级路径：点容器外/Esc 收起 .pc-open；面板滚动一律收起（浮层会跟丢锚点），弹层内部滚动不在此列。
 * @param {Element} panel 面板根
 * @param {object} log 日志器（createLog 实例）
 */
function mountDListPop(panel, log) {
  if (!panel || panel.__pcDListPopBound) return;
  panel.__pcDListPopBound = true;
  const supported = (() => {
    const probe = document.createElement('div');
    return typeof probe.showPopover === 'function' && typeof probe.hidePopover === 'function';
  })();
  if (supported) panel.classList.add('pc-dlistpop');
  else log.debug('popover API unavailable, dynlist popup falls back to in-flow expand.');
  const hideAll = () => {
    panel.querySelectorAll(DL_OPEN).forEach((x) => {
      const p = x.querySelector(DL_POP);
      if (supported && p && p.hidePopover) {
        try {
          p.hidePopover();
        } catch {
          /* 已经收起：类名照删 */
        }
      }
      x.classList.remove(OPEN_CLS);
      const a = x.querySelector(DL_ADD);
      if (a) a.setAttribute(ARIA_EXP, 'false');
    });
  };
  const place = (root, pop) => {
    const add = root.querySelector(DL_ADD);
    if (!add || !add.getBoundingClientRect) return;
    const r = add.getBoundingClientRect();
    const vw = window.innerWidth || document.documentElement.clientWidth || 0;
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    const pr = panel.getBoundingClientRect ? panel.getBoundingClientRect() : null;
    const narrow = vw < 420;
    const w = narrow
      ? Math.round(pr ? pr.width : vw) - 16
      : Math.min(Math.max(Math.round(r.width), 280), vw - 16, 360);
    let left;
    if (narrow && pr) left = Math.round(pr.left) + 8;
    else left = Math.max(8, Math.min(Math.round(r.left + (r.width - w) / 2), vw - w - 8));
    const below = vh - r.bottom - 12;
    const above = r.top - 12;
    const openUp = above > below && above >= 140;
    const hMax = Math.max(140, openUp ? above : below);
    pop.style.cssText =
      'position:fixed;margin:0;left:' +
      left +
      'px;width:' +
      w +
      'px;max-height:' +
      hMax +
      'px;' +
      (openUp
        ? 'top:auto;bottom:' + Math.round(vh - r.top + 4) + 'px;'
        : 'top:' + Math.round(r.bottom + 4) + 'px;');
  };
  // 开合时刻（scroll 收起用宽限）：Android 上开浮层后的焦点/布局稳定会自己带出一次面板滚动，
  //   立刻按「滚动即收起」处理等于浮层刚开就没了（2026-12-31 用户视频实证）
  let openedAt = 0;
  const OPEN_GRACE = 450;
  if (supported) {
    panel.addEventListener(
      'beforetoggle',
      (e) => {
        const pop = e.target;
        if (e.newState !== 'open' || !pop || !pop.matches || !pop.matches(DL_POP)) return;
        openedAt = Date.now();
        const root = pop.closest ? pop.closest(DL_ROOT) : null;
        if (root) place(root, pop);
      },
      true,
    );
    panel.addEventListener(
      'toggle',
      (e) => {
        const pop = e.target;
        if (!pop || !pop.matches || !pop.matches(DL_POP)) return;
        const root = pop.closest ? pop.closest(DL_ROOT) : null;
        if (!root) return;
        const open = e.newState === 'open';
        root.classList.toggle(OPEN_CLS, open);
        const a = root.querySelector(DL_ADD);
        if (a) a.setAttribute(ARIA_EXP, String(open));
        // 焦点进出（批次D-10）：开→移入首个控件（读屏/键盘跟得上 top-layer），关→仅当焦点仍悬空/滞留弹层才归还触发器
        const node = pop.getRootNode ? pop.getRootNode() : document;
        const active = () => (node && node.activeElement) || document.activeElement;
        if (open) {
          pop.__pcDlPrev = active();
          const first = pop.querySelector(DL_FIRST_FOCUS);
          // preventScroll：焦点落进 fixed 顶层浮层会把宿主面板滚一下，滚了又被 scroll 收起规则判死
          if (first && first.focus) first.focus({ preventScroll: true });
        } else {
          const prev = pop.__pcDlPrev;
          pop.__pcDlPrev = null;
          const ae = active();
          const idle =
            !ae || ae === document.body || ae === node || (pop.contains && pop.contains(ae));
          if (idle && prev && prev.isConnected && prev.focus) prev.focus({ preventScroll: true });
        }
      },
      true,
    );
  } else {
    panel.addEventListener('click', (e) => {
      const el = e.target;
      if (!el || !el.closest) return;
      // ✎ 与「＋ 添加」同为开层触发器：同一次点击先经容器委托开层，若这里再按「点外」收起
      // 就会开完即关（老 Chrome 无 Popover API 的降级档，Android 6.0 WebView 110 实证「编辑点了没反应」）
      if (el.closest(DL_POP) || el.closest(DL_ADD) || el.closest(DL_X) || el.closest(DL_ACT))
        return;
      hideAll();
    });
    panel.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && panel.querySelector(DL_OPEN)) {
        hideAll();
        e.stopPropagation();
      }
    });
  }
  // 面板滚动一律收起（浮层跟丢锚点）；弹层自身（.pc-dlist-bd）滚动除外——scroll 不冒泡但走捕获，
  // 不剔除会「候选列表一滚就关」（2026-12-30 用户实证）。bd 已 overscroll-behavior:contain，不会链到面板。
  // 开浮层后的宽限期同样除外：开合瞬间的滚动来自 UA 布局稳定，不是用户动作。
  // 降级档（无 Popover API）弹层是流内展开、跟着内容一起滚，锚点不会丢——不挂滚动收起，
  // 否则老 Chrome 用户滚到表单一半就被判死（Android WebView 110 实证）。
  if (supported) {
    panel.addEventListener(
      'scroll',
      (e) => {
        const t = e.target;
        if (t && t.closest && t.closest(DL_POP)) return;
        if (openedAt && Date.now() - openedAt < OPEN_GRACE) return;
        hideAll();
      },
      { capture: true, passive: true },
    );
  }
}

/** 动态添加列表类型（box 容器，assemble/sync 同源 mountDList；interface 形状见 index.js 头注释） */
export const dynlistType = {
  type: 'dynlist',
  kind: 'box',
  cls: 'pc-dlist',
  render: (val, fd, c, fid) => {
    applyUidPreset(fd);
    return dlistInnerHTML(
      fd,
      c,
      Array.isArray(val) ? val : [],
      'pc-dlpop-' + fid + '-' + fd.key,
      false,
    );
  },
  assembleSel: '.pc-dlist',
  assemble: mountDList,
  sync: mountDList,
  mount: mountDListPop,
};
