/**
 * 面板级「多选下拉浮层」生命周期（Popover API 优先，老 Chrome 流内降级）。
 *
 * farmrules 渲染 `.pc-frkinds/.pc-frkbtn/.pc-frkpop` 同构控件（kvkgather 曾共用，已迁 dynlist），
 * 监听必须挂在面板根且**只挂一次**（重复绑定会让同一次勾选提交两遍），故收口于此：
 * 以面板上的 `__pcKindPopBound` 做幂等闸，先装配者生效，后装配者直接返回。
 */
const KIND_BOX_SEL = '.pc-frkinds';
const KIND_BTN_SEL = '.pc-frkbtn';

/**
 * 装配面板级浮层监听（幂等，重复调用零副作用）。
 * @param {Element} panel 面板根
 * @param {object} log 日志器（createLog 实例）
 */
export function mountKindPopover(panel, log) {
  if (!panel || panel.__pcKindPopBound) return;
  panel.__pcKindPopBound = true;
  const kindPopSupported = (() => {
    const probe = document.createElement('div');
    return typeof probe.showPopover === 'function' && typeof probe.hidePopover === 'function';
  })();
  if (kindPopSupported) panel.classList.add('pc-kindpop');
  else log.debug('popover API unavailable, kind multiselect falls back to in-flow expand.');
  const KIND_OPEN_SEL = '.pc-frkinds.pc-open';
  const KIND_POP_SEL = '.pc-frkpop';
  const hideKindPops = () => {
    panel.querySelectorAll(KIND_OPEN_SEL).forEach((x) => {
      const p = x.querySelector(KIND_POP_SEL);
      if (kindPopSupported && p && p.hidePopover) {
        try {
          p.hidePopover();
        } catch {
          /* 已经收起：类名照删 */
        }
      }
      x.classList.remove('pc-open');
      const b = x.querySelector(KIND_BTN_SEL);
      if (b) b.setAttribute('aria-expanded', 'false');
    });
  };
  const placeKindPop = (box, pop) => {
    const btn = box.querySelector(KIND_BTN_SEL);
    if (!btn || !btn.getBoundingClientRect) return;
    const r = btn.getBoundingClientRect();
    const vw = window.innerWidth || document.documentElement.clientWidth || 0;
    const w = Math.max(r.width, Math.min(190, vw - 16));
    const left = Math.max(8, Math.min(Math.round(r.left), vw - w - 8));
    pop.style.cssText =
      'position:fixed;margin:0;left:' +
      left +
      'px;top:' +
      Math.round(r.bottom + 3) +
      'px;' +
      'min-width:' +
      w +
      'px;';
  };
  if (kindPopSupported) {
    panel.addEventListener(
      'beforetoggle',
      (e) => {
        if (e.newState !== 'open') return;
        const pop = e.target;
        const box = pop.closest ? pop.closest(KIND_BOX_SEL) : null;
        if (box) placeKindPop(box, pop);
      },
      true,
    );
    panel.addEventListener(
      'toggle',
      (e) => {
        const pop = e.target;
        const box = pop.closest ? pop.closest(KIND_BOX_SEL) : null;
        if (!box) return;
        const open = e.newState === 'open';
        box.classList.toggle('pc-open', open);
        const btn = box.querySelector(KIND_BTN_SEL);
        if (btn) btn.setAttribute('aria-expanded', String(open));
      },
      true,
    );
  } else {
    panel.addEventListener('click', (e) => {
      const el = e.target;
      if (!el || !el.classList) return;
      const btn = el.closest ? el.closest(KIND_BTN_SEL) : null;
      if (btn) {
        const box = btn.closest(KIND_BOX_SEL);
        const wasOpen = box.classList.contains('pc-open');
        hideKindPops();
        if (wasOpen) return;
        box.classList.add('pc-open');
        btn.setAttribute('aria-expanded', 'true');
        return;
      }
      if (el.closest && el.closest(KIND_POP_SEL)) return;
      hideKindPops();
    });
    panel.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && panel.querySelector(KIND_OPEN_SEL)) {
        hideKindPops();
        e.stopPropagation();
      }
    });
  }
  // 降级档浮层是流内展开、跟内容一起滚，锚点不丢——不挂滚动收起，否则老 Chrome 滚一下就没了（同 dynlist）
  if (kindPopSupported)
    panel.addEventListener('scroll', hideKindPops, { capture: true, passive: true });
}
