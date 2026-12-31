// Shadow DOM 内样式：与游戏样式双向隔离，图标/面板/TAB/卡片全部规则。
// 唯一依赖是 ICON_SIZE / PANEL_W 两个尺寸常量插值。
import { ICON_SIZE, PANEL_W } from './consts.js';

/* 面板窄屏宽度契约（完整版见 extension/docs/ui-width.md）：
   - 基准：三端共用 570 设计宽（lg 档 128 左 TAB + 400 右栏）；360px 视口下面板 344、卡片内容宽 ~290；
     320px 视口下面板 304、卡片内容 ~250（窄档 TAB 移到顶部，pane 独占整宽）。
   - 多列行优先 `minmax(0,1fr)` + `clamp(min, Nvw, max)`：固定槽位总宽必须给文字列留余量，
     360 下不允许横向溢出（由 `npm run ui-audit` 的 panel/card 判据把关）。
   - 允许的降级只有两种：①整行换行（flex-wrap / 表头两行）；②显式声明卡内横滑
     （.pc-sec-body 的 overflow-x:auto，仅二维表；须在该字段注释写明）。
   - 新增/改动字段后跑 `npm run ui-audit`，320/360 两档确认 0 FAIL。 */

/** @type {string} */
export const PANEL_CSS = `
    /* 图标直径随视口短边收敛（consts.iconSize）：--pc-icon-size 由 mountUI 写入，缺省回桌面设计尺寸。
       svg 强制 100% 跟随按钮，改尺寸只需改 CSS 变量，不必重排 SVG 内容。 */
    .pc-icon{position:fixed;width:var(--pc-icon-size,${ICON_SIZE}px);height:var(--pc-icon-size,${ICON_SIZE}px);border-radius:50%;
      background:transparent;border:none;padding:0;
      display:flex;align-items:center;justify-content:center;
      cursor:pointer;user-select:none;touch-action:none;
      z-index:2147483647;}
    .pc-icon svg{position:relative;z-index:1;width:100%;height:100%;
      filter:drop-shadow(0 0 10px rgba(47,155,255,.7)) drop-shadow(0 2px 5px rgba(0,0,0,.55));transition:filter .15s;}
    @media (hover:hover){.pc-icon:hover svg{filter:drop-shadow(0 0 13px rgba(47,155,255,.9)) drop-shadow(0 2px 5px rgba(0,0,0,.55)) brightness(1.2);}}
    .pc-icon.combat svg{filter:drop-shadow(0 0 12px rgba(255,59,48,.95)) drop-shadow(0 2px 5px rgba(0,0,0,.55));}
    /* 光晕层必须明显大于图标：亮带半径要落在不透明圆盘（约直径的 48%）之外，否则整圈被圆盘盖住。 */
    .pc-halo{position:absolute;left:50%;top:50%;width:190%;height:190%;
      transform:translate(-50%,-50%);border-radius:50%;pointer-events:none;z-index:0;
      background:radial-gradient(circle closest-side,
        rgba(110,190,255,0) 0 50%, rgba(110,190,255,.7) 70%,
        rgba(140,205,255,1) 82%, rgba(110,190,255,0) 100%);
      filter:blur(6px);}
    .pc-icon.combat .pc-halo{
      background:radial-gradient(circle closest-side,
        rgba(255,95,65,0) 0 50%, rgba(255,95,65,.75) 70%,
        rgba(255,130,100,1) 82%, rgba(255,95,65,0) 100%);
      filter:blur(7px);}
    @keyframes pc-breathe-daily{
      0%{transform:translate(-50%,-50%) scale(.9);opacity:0;}
      18%{opacity:1;}
      100%{transform:translate(-50%,-50%) scale(1.3);opacity:0;}}
    @keyframes pc-breathe-combat{
      0%{transform:translate(-50%,-50%) scale(.9);opacity:0;}
      14%{opacity:1;}
      100%{transform:translate(-50%,-50%) scale(1.38);opacity:0;}}
    /* 光晕呼吸只在用户不排斥动效时运行（2.2.2 / prefers-reduced-motion）；reduced-motion 下停为静态光晕（元素仍在，用自身默认 opacity） */
    @media (prefers-reduced-motion: no-preference){
      .pc-halo{animation:pc-breathe-daily 3.4s ease-out infinite;}
      .pc-icon.combat .pc-halo{animation:pc-breathe-combat 1.1s ease-out infinite;}
      /* 折叠箭头/浮层箭头的 transform 过渡同样只在用户不排斥动效时启用；reduced-motion 下状态瞬时切换（旋转仍在，无动画） */
      .pc-chev{transition:transform .15s;}
      .pc-fsecchev{transition:transform .15s;}
      .pc-frkcaret{transition:transform .12s;}
      .pc-dslot{transition:transform .12s ease;}
      .pc-fqchev{transition:transform .15s;}
      .pc-panel .pc-msel-caret{transition:transform .15s;}
    }
    /* 触屏/窄屏：光晕收成贴边软光。190% 的光晕再乘呼吸 1.3~1.38 倍，峰值直径近图标本体的 2.6 倍，
       盖住游戏 HUD、观感像图标被放大；只收光晕几何与亮度。
       150% 时亮环半径约 0.62×直径，仍落在圆盘半径（约 0.48×直径）之外，不会出现“半圈被圆盘盖住”。 */
    @media (pointer:coarse),(max-width:560px){
      .pc-halo{width:150%;height:150%;filter:blur(4px);
        background:radial-gradient(circle closest-side,
          rgba(110,190,255,0) 0 50%, rgba(110,190,255,.5) 70%,
          rgba(140,205,255,.8) 82%, rgba(110,190,255,0) 100%);}
      .pc-icon.combat .pc-halo{filter:blur(5px);
        background:radial-gradient(circle closest-side,
          rgba(255,95,65,0) 0 50%, rgba(255,95,65,.55) 70%,
          rgba(255,130,100,.85) 82%, rgba(255,95,65,0) 100%);}
    }
    /* 标题栏（仿窗口顶栏）：名称左，钻石胶囊居中偏右，主题/收起按钮右；标题可收缩省略但保底 72px。
       移动端可按住标题栏拖动，桌面固定居中；标题栏文字禁止选中。 */
    /* 右边距 -6px：面板滚动条槽占 8px，标题栏背景停在槽左缘，视觉上贴到槽位内侧 */
    .pc-titlebar{display:flex;align-items:center;gap:8px;margin:-14px -6px 10px -14px;padding:9px 12px;
      border-bottom:1px solid rgba(var(--pc-w),.12);background:rgba(var(--pc-w),.035);border-radius:12px 12px 0 0;
      user-select:none;-webkit-user-select:none;flex:0 0 auto;cursor:move;touch-action:none;}
    .pc-tb-title{flex:1 1 auto;min-width:72px;font-size:var(--pc-fs-l1);font-weight:600;letter-spacing:.5px;color:var(--pc-title);
      white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    /* 工具区（仅主题/收起按钮）：标题优先保底 72px，按钮始终保持 24px 可见 */
    .pc-tb-tools{display:flex;align-items:center;gap:6px;flex:0 0 auto;cursor:default;}
    .pc-tbclose{appearance:none;border:none;background:transparent;color:var(--pc-muted);font:inherit;
      font-size:var(--pc-fs-l2);width:24px;height:24px;line-height:1;border-radius:6px;cursor:pointer;padding:0;flex:0 0 auto;}
    @media (hover:hover){.pc-tbclose:hover{background:rgba(255,95,95,.22);color:var(--pc-red-strong);}}
    /* 主题切换（标题栏）：图标随「跟随系统/浅色/深色」三态换形，悬停走蓝底（排在 tclose 红底之后覆盖） */
    .pc-tbtheme{display:inline-flex;align-items:center;justify-content:center;}
    .pc-tbtheme svg{width:15px;height:15px;}
    @media (hover:hover){.pc-tbtheme:hover{background:rgba(var(--pc-w),.12);color:var(--pc-title);}}
    /* 钻石胶囊（标题栏）：当前余额 + 背包钻石道具货值，悬停 title 看拆解；定宽不收缩，数字始终完整可读。 */
    .pc-gem{display:inline-block;flex:0 0 auto;box-sizing:border-box;padding:3px 10px;border-radius:999px;
      font-size:var(--pc-fs-s1);line-height:1.5;color:var(--pc-gem-fg);cursor:default;white-space:nowrap;
      overflow:hidden;text-overflow:ellipsis;vertical-align:middle;
      border:1px solid rgba(120,220,255,.30);background:rgba(70,190,220,.12);
      font-variant-numeric:tabular-nums;}
    .pc-panel{
      /* 基准字号随视口宽度流体缩放：≤400px 手机取 12px，≥500px 回到 13px（面板定宽 570 的桌面原字号）。
         面板内文字一律用 --pc-fs-s1..s5 / --pc-fs-l1..l3 派生，整条层级跟着基准同步收敛，不再各写死 px。
         用 vw 而非 rem：面板活在游戏页 Shadow DOM 里，rem 会被游戏根字号污染。 */
      --pc-fs:clamp(12px, calc(8px + 1vw), 13px);
      /* 角标/折叠箭头贴在固定 36px 图标与行尾上，不跟基准继续缩：给最小两档可读下限（8/9px） */
      --pc-fs-s5:max(8px, calc(var(--pc-fs) - 5px));
      --pc-fs-s4:max(9px, calc(var(--pc-fs) - 4px));
      --pc-fs-s3:calc(var(--pc-fs) - 3px);
      --pc-fs-s2:calc(var(--pc-fs) - 2px);
      --pc-fs-s1:calc(var(--pc-fs) - 1px);
      --pc-fs-l1:calc(var(--pc-fs) + 1px);
      --pc-fs-l2:calc(var(--pc-fs) + 2px);
      --pc-fs-l3:calc(var(--pc-fs) + 3px);
      /* ── 统一控件 token（原生 input/select/textarea 与伪下拉 .pc-msel-btn/.pc-frkbtn/.pc-udisp 共用）──
         高度 = 字号 × 行高 + 上下内边距 + 上下边框，全部跟随 --pc-fs 流体刻度，不写死 px；
         各上下文只覆盖 token 或补布局，屏幕差异由流体刻度与 token 覆盖统一控制。 */
      --pc-ctl-fs:var(--pc-fs);
      --pc-ctl-lh:1.35;
      --pc-ctl-px:6px;
      --pc-ctl-py:3px;
      --pc-ctl-radius:6px;
      --pc-ctl-border:rgba(var(--pc-w),.4);
      --pc-ctl-bg:var(--pc-surf-sel);
      --pc-ctl-fg:var(--pc-fg);
      --pc-ctl-border-focus:rgba(150,205,255,.95);
      --pc-ctl-ring-focus:rgba(90,160,255,.5);
      --pc-ctl-bg-focus:rgba(120,180,255,.10);
      --pc-ctl-placeholder:var(--pc-soft);
      /* ── 主题 token（深色为默认；浅色见下方 [data-theme="light"] 覆盖块）──
         --pc-w 是叠层通道色：全文件 rgba(var(--pc-w),α) 的半透明叠层（边框/悬浮/键帽/输入底）
         在深色下=白色叠层，浅色下切深藏青通道——alpha 语义不变，明暗自动换向。 */
      --pc-w:255,255,255;
      --pc-bg:rgba(18,22,30,.86);
      --pc-surf-sel:rgba(20,26,38,.9);
      --pc-surf-pick:rgba(20,32,48,.9);
      --pc-surf-pop:rgba(24,30,42,.985);
      /* 自绘下拉弹层（core/select-menu.js 打开时读取）的选中/悬浮底色与投影 */
      --pc-pop-on-bg:rgba(90,160,255,.24);
      --pc-pop-hover-bg:rgba(120,180,255,.18);
      --pc-pop-shadow:0 10px 36px rgba(0,0,0,.55);
      --pc-surf-lv:#232936;
      --pc-thumb:#162230;
      --pc-fg:#e8eef7;
      --pc-title:#cfe8ff;
      --pc-value:#9ecbff;
      --pc-soft:#cfe3ff;
      --pc-muted:#8b97a8;
      --pc-muted-2:#c9d4e2;
      --pc-active-fg:#dbeaff;
      --pc-accent:#7fc4ff;
      --pc-blue:#5eb3e8;
      --pc-blue-soft:#9fc9ef;
      --pc-gem-fg:#c9f3ff;
      --pc-red:#ff9c9c;
      --pc-red-strong:#ff6b6b;
      --pc-warn-fg:#ffd0b8;
      --pc-gold:#f0c352;
      --pc-green-fg:#c8f5da;
      position:fixed;width:${PANEL_W}px;height:auto;
      max-width:calc(100vw - 16px - env(safe-area-inset-left) - env(safe-area-inset-right));
      max-height:calc(100vh - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
      max-height:calc(100dvh - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
      max-height:calc(var(--pc-vvh, 100dvh) - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
      -webkit-text-size-adjust:100%;text-size-adjust:100%;
      display:block;overflow-y:auto;border-radius:12px;
      background:var(--pc-bg);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);
      border:1px solid rgba(var(--pc-w),.16);color:var(--pc-fg);
      font-size:var(--pc-fs);line-height:1.6;font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei UI","Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif;
      -webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;
      box-shadow:0 10px 36px rgba(0,0,0,.55);/* 右内边距 6px + 滚动条槽 8px = 左右视觉边距同为 14px；无槽位时由下方规则恢复 14px */
      padding:14px 6px 14px 14px;z-index:2147483646;box-sizing:border-box;
      /* 单一面板骨架（设计宽 570、自动高度）：整体随内容长高，视口矮时由 max-height 封顶并在面板自身滚动；
         右侧类别 pane 另有 56vh 限高内部滚动，保证长列表不把面板撑出视口。 */
      overscroll-behavior:contain;scrollbar-gutter:stable;}
    .pc-panel[hidden]{display:none;}
    /* 统一控件规则（唯一来源）：原生 input/select/textarea 与伪下拉按钮共用同一套边框/背景/字号/内边距/高度。
       视觉声明全部由零特异度的 :where() 承载，上下文只覆盖 --pc-ctl-* token 或补布局声明；
       禁止在具体控件上重复写一套边框/背景/字号，屏幕差异统一走 token 与媒体查询覆盖。 */
    .pc-panel :where(input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="file"]):not([type="hidden"]),select,textarea,.pc-msel-btn,.pc-frkbtn,.pc-udisp){
      box-sizing:border-box;
      height:calc(var(--pc-ctl-fs) * var(--pc-ctl-lh) + var(--pc-ctl-py) * 2 + 2px);
      padding:0 var(--pc-ctl-px);
      border:1px solid var(--pc-ctl-border);
      border-radius:var(--pc-ctl-radius);
      background:var(--pc-ctl-bg);
      color:var(--pc-ctl-fg);
      font-family:inherit;
      font-size:var(--pc-ctl-fs);
      line-height:var(--pc-ctl-lh);
      font-variant-numeric:tabular-nums;
      min-width:0;
    }
    .pc-panel :where(input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="file"]):not([type="hidden"]),select,textarea,.pc-msel-btn,.pc-frkbtn,.pc-udisp):focus-visible{
      outline:none;
      border-color:var(--pc-ctl-border-focus);
      box-shadow:0 0 0 2px var(--pc-ctl-ring-focus);
      background:var(--pc-ctl-bg-focus);
    }
    .pc-panel :where(input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="file"]):not([type="hidden"]),select,textarea,.pc-msel-btn,.pc-frkbtn,.pc-udisp):disabled{
      opacity:.6;cursor:not-allowed;
    }
    .pc-panel :where(input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="file"]):not([type="hidden"]),textarea)::placeholder{
      color:var(--pc-ctl-placeholder);opacity:1;
    }
    .pc-panel :where(input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="file"]):not([type="hidden"]),textarea):focus-visible::placeholder{color:transparent;}
    /* 触屏宿主（Android/iOS Orion）：iOS Safari 对 <16px 输入聚焦会整页缩放，粗指针档统一抬到 16px；
       控件高度由 --pc-ctl-fs 派生自动放大，桌面（hover+fine）不受影响（批次D-4） */
    @media (hover:none) and (pointer:coarse){.pc-panel{--pc-ctl-fs:16px;}}
    .pc-panel select{cursor:pointer;}
    /* 数字输入统一隐藏原生微调箭头：窄列控件会被箭头吃掉近半宽度，键盘 ↑↓ 仍按 step 调整 */
    .pc-panel input[type="number"]{appearance:textfield;-moz-appearance:textfield;}
    .pc-panel input[type="number"]::-webkit-inner-spin-button,
    .pc-panel input[type="number"]::-webkit-outer-spin-button{-webkit-appearance:none;margin:0;}
    /* 桌面沿用固定窗口，仍共享类别 TAB 骨架；设置内容在窗口内滚动。
       移动面板的视觉坐标和固定顶部由 index.js 管理。 */
    .pc-panel.pc-centered:not([hidden]){inset:0;margin:auto;width:1000px;height:700px;display:flex;flex-direction:column;}
    .pc-panel.pc-centered .pc-titlebar{cursor:default;touch-action:auto;}
    .pc-centered .pc-tabs{flex:1 1 auto;min-height:0;}
    .pc-centered .pc-tabscroll{overflow-y:auto;}
    .pc-centered .pc-pane{max-height:100%;}
    .pc-panel.pc-panel-dragging .pc-titlebar{cursor:grabbing;}
    /* 面板自身细滚动条（触屏/窄档由下方媒体查询与 data-size 规则隐藏） */
    .pc-panel::-webkit-scrollbar{width:8px;}
    .pc-panel::-webkit-scrollbar-track{background:transparent;}
    .pc-panel::-webkit-scrollbar-thumb{background:rgba(var(--pc-w),.18);border-radius:4px;}
    /* 浅色主题：只重定义 token，全部规则自动跟随。
       叠层通道 --pc-w 切深藏青后，白色半透明边框/悬浮/输入底自动变为深色半透明；
       实底（面板/下拉/浮层/缩略图底）换成浅色纸面，前景与状态色换成深一档的同族色。
       注：图标、光晕、徽章数字、槽位角标等「贴在游戏画面/头像上的小装饰」不随主题翻转（本就不落在面板纸面上）。 */
    .pc-panel[data-theme="light"]{
      --pc-w:23,37,58;
      --pc-bg:rgba(246,248,252,.94);
      --pc-surf-sel:#ffffff;
      --pc-surf-pick:#f2f6fc;
      --pc-surf-pop:#f6f9fd;
      --pc-pop-on-bg:rgba(26,111,208,.14);
      --pc-pop-hover-bg:rgba(26,111,208,.08);
      --pc-pop-shadow:0 10px 30px rgba(23,37,58,.22);
      --pc-surf-lv:#f2f5fa;
      --pc-thumb:#e8edf4;
      --pc-fg:#1d2836;
      --pc-title:#14406e;
      --pc-value:#15619c;
      --pc-soft:#33506a;
      --pc-muted:#5d6e84;
      --pc-muted-2:#4a5a70;
      --pc-active-fg:#0c4a8c;
      --pc-accent:#1a6fd0;
      --pc-blue:#1a6fb5;
      --pc-blue-soft:#17629e;
      --pc-gem-fg:#0b5b6b;
      --pc-red:#c0392b;
      --pc-red-strong:#a11f1f;
      --pc-warn-fg:#9a3c14;
      --pc-gold:#9a6b00;
      --pc-green-fg:#11663a;
      /* 焦点环 token 深色档是浅蓝系，白面板上 <3:1——浅色重声明为 accent 蓝实色族（批次D-5，WCAG 1.4.11） */
      --pc-ctl-border-focus:rgba(26,111,208,.9);
      --pc-ctl-ring-focus:rgba(26,111,208,.35);
      --pc-ctl-bg-focus:rgba(26,111,208,.08);
    }
    /* 浅色主题修正（批次D-5）：错误气泡固定深底+主题红字 ≈2.9:1 → 走弹层底 token；破坏钮按 §2.4 实色红底白字 */
    .pc-panel[data-theme="light"] .pc-dhkerr{background:var(--pc-surf-pop);border-color:rgba(var(--pc-w),.35);}
    .pc-panel[data-theme="light"] .pc-btn-danger{border-color:#c23b3b;background:#c23b3b;color:#fff;}
    @media (hover:hover){.pc-panel[data-theme="light"] .pc-btn-danger:hover{background:#a11f1f;}}
    /* 浅色主题说明文字对比度修正（WCAG 1.4.3）：muted@.62/.9 在浅纸面上实测仅 2.4~4.0:1（10~11px 小字需 4.5:1），
       统一提为 muted-2 实色（浅面板+折叠体底叠加后实测 ≈5.5:1）；小标题保持题色、清单计数保持值色不受影响 */
    .pc-panel[data-theme="light"] .pc-rnghint,
    .pc-panel[data-theme="light"] .pc-fnote:not(.pc-fsubhead){color:var(--pc-muted-2);opacity:1;}
    .pc-panel[data-theme="light"] .pc-slisttop > .pc-rnghint{color:var(--pc-value);}
    .pc-sub{margin-left:8px;font-size:var(--pc-fs-s2);font-weight:400;opacity:.6;letter-spacing:1.5px;}
    /* 单一类别 TAB 骨架：默认（lg 档）左侧竖排 128px，图标 + 标签 + 启用计数；
       窄档（xs/sm/md）由容器宽度档位切到顶部单行横滑。 */
    .pc-tabs{display:flex;gap:12px;align-items:stretch;}
    .pc-tabscroll{position:relative;flex:0 0 128px;width:128px;min-width:0;}
    .pc-tabbar{width:100%;box-sizing:border-box;display:flex;flex-direction:column;gap:4px;
      border-right:1px solid rgba(var(--pc-w),.12);padding-right:8px;}
    .pc-tab{appearance:none;-webkit-appearance:none;width:100%;min-height:44px;display:flex;align-items:center;gap:5px;
      text-align:left;border:none;background:transparent;color:var(--pc-fg);
      font:inherit;font-size:var(--pc-fs);padding:8px 5px;border-radius:8px;cursor:pointer;
      white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:background .15s,color .15s;}
    .pc-tab.active .pc-ticon{opacity:1;}
    .pc-tlabel{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;font-weight:600;}
    .pc-ticon{display:inline-flex;flex:0 0 auto;width:15px;height:15px;opacity:.85;}
    .pc-ticon svg{width:100%;height:100%;}
    .pc-tcount{flex:0 0 auto;font-size:var(--pc-fs-s3);opacity:.65;font-variant-numeric:tabular-nums;}
    .pc-tab.active .pc-tcount{opacity:.85;}
    @media (hover:hover){.pc-tab:hover{background:rgba(var(--pc-w),.08);}}
    .pc-tab.active{background:rgba(70,140,255,.24);color:var(--pc-active-fg);font-weight:600;}
    .pc-tab:disabled{opacity:.4;cursor:not-allowed;}
    @media (hover:hover){.pc-tab:disabled:hover{background:transparent;}}
    .pc-tabpanes{flex:1;min-width:0;}
    .pc-pane{display:block;flex:none;max-height:56vh;max-height:56dvh;overflow-y:auto;overscroll-behavior:contain;
      scrollbar-gutter:stable;padding-right:2px;min-height:0;}
    .pc-pane[hidden]{display:none;}
    /* 组卡单列开关行：标签弹性省略、状态值右聚限宽 50%，checkbox 不被长文案挤出卡片。
       排除 .pc-triolab/.pc-ftri：一行多控件（ctrlrow/tripick）的标签恒收内容宽、控件格等分（规则在下方 .pc-trio 段），
       否则同组行只要有的被列头包裹层包住、有的直挂 sec-body（如夺宝奇兵场次矩阵），标签就会一边撑宽一边不撑、列宽参差 */
    .pc-sec-body > .pc-row:first-child{margin-top:2px;}
    .pc-sec-body > .pc-row:last-child{margin-bottom:2px;}
    .pc-sec-body > .pc-row > span:first-child:not(.pc-triolab){flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    /* 字段行标题 label（for= 关联控件）：承接原「> span 弹性省略」口径；热区=标题文字本身，行中空白不再触发控件 */
    .pc-sec-body > .pc-row > .pc-rlab{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    .pc-sec-body > .pc-row .pc-fval:not(.pc-ftri){flex:0 0 auto;max-width:50%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    /* 「今日」状态行：标签恒为两字，值列可越过 50% 上限占用剩余宽度，避免多段状态在 320/360 被省略号截断 */
    .pc-sec-body > .pc-row.pc-todayrow > span:first-child{flex:0 0 auto;}
    .pc-sec-body > .pc-row.pc-todayrow .pc-fval:not(.pc-ftri){max-width:calc(100% - 40px);}
    /* 组卡片头启用计数（on/total）：位于标题与复选框之间，随 refreshTreeCounts 同步 */
    .pc-gcount{flex:0 0 auto;font-size:var(--pc-fs-s3);opacity:.65;font-variant-numeric:tabular-nums;white-space:nowrap;}
    /* 固定滚动条槽宽度 + 细滚动条：避免内容超高时滚动条出现/消失导致面板横向跳动 */
    .pc-pane::-webkit-scrollbar{width:8px;}
    .pc-pane::-webkit-scrollbar-track{background:transparent;}
    .pc-pane::-webkit-scrollbar-thumb{background:rgba(var(--pc-w),.18);border-radius:4px;}
    /* 首次开面板前（尚无 data-size）的窄视口兜底：先隐去英文副标，避免「口袋控制中心」被省略；
       容器档位写入后统一由 data-size 规则接管（xs/sm 隐藏，md/lg 显示） */
    @media (max-width:560px){
      .pc-panel:not([data-size]) .pc-sub{display:none;}
    }
    /* 触屏/窄屏隐藏 pane 滚动条：常驻浅色滚动条在手机上很扎眼，触屏靠惯性滚动即可；
       同时撤掉 scrollbar-gutter 的常驻槽位，把 8px 还给内容列并还原面板右内边距/标题栏负外边距，保持左右对称。
       桌面（细指针）保持现状。 */
    @media (pointer:coarse),(max-width:560px){
      .pc-pane,.pc-panel{scrollbar-width:none;scrollbar-gutter:auto;}
      .pc-pane::-webkit-scrollbar,.pc-panel::-webkit-scrollbar{display:none;}
      /* 无滚动条槽时把 6px 右内边距还原成 14px，保持左右边距对称 */
      .pc-panel{padding-right:14px;}
      .pc-titlebar{margin-right:-14px;}
    }
    /* 组子项勾选网格：570 设计宽下右栏 400px，双列会挤压标签与内联状态文案，
       故全档单列；含详细字段的格子（.pc-cellwide）仍声明跨整行，保持扩展能力 */
    .pc-grid{display:grid;grid-template-columns:minmax(0,1fr);padding:2px 0 4px;}
    .pc-cell{display:flex;align-items:center;gap:8px;margin:2px 0;min-width:0;}
    .pc-clabel{flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;}
    .pc-cell .pc-fval{flex:0 1 auto;min-width:0;margin-left:auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    /* 窄档组行：状态值允许换行、标签不被挤压（320/360 下长状态如购物车欠账/不代兑可完整阅读） */
    .pc-panel:is([data-size="xs"],[data-size="sm"]) .pc-cell .pc-clabel{flex:0 0 auto;}
    .pc-panel:is([data-size="xs"],[data-size="sm"]) .pc-cell .pc-fval{flex:1 1 auto;white-space:normal;overflow:visible;text-overflow:clip;line-height:1.35;overflow-wrap:anywhere;}
    .pc-cellwide{grid-column:1 / -1;}
    /* 卡片：组 / 功能共用外壳。 */
    .pc-sec{border:1px solid rgba(var(--pc-w),.12);border-radius:8px;margin:0 0 8px;overflow:hidden;}
    .pc-sec:last-child{margin-bottom:0;}
    .pc-sec-head{display:flex;align-items:center;gap:8px;padding:8px 10px;
      background:rgba(var(--pc-w),.04);transition:background .15s;}
    @media (hover:hover){.pc-sec-head:hover{background:rgba(var(--pc-w),.09);}}
    /* 可展开卡片的折叠标题做成 button：清掉 UA 按钮外观、铺满标题区（chev+标题走它），checkbox 作兄弟不被包住 */
    .pc-sec-toggle{appearance:none;-webkit-appearance:none;display:flex;align-items:center;gap:8px;flex:1;min-width:0;
      margin:0;padding:0;border:none;background:transparent;font:inherit;color:inherit;text-align:left;cursor:pointer;}
    .pc-chev{font-size:var(--pc-fs-s3);opacity:.65;}
    .pc-chev.invisible{visibility:hidden;}
    .pc-sec.open > .pc-sec-head .pc-chev{transform:rotate(90deg);}
    .pc-sec-title{flex:1;font-weight:600;font-size:var(--pc-fs-l1);}
    /* 战斗设置首项：战斗模式总开关（全局面板态，不属 feat、不落盘）。暖色描边与功能卡区分语义：
       打开它代表日常任务暂停（战斗功能保留）；勾选后底色加深，扫一眼就知道当前处于战斗态。 */
    .pc-modecard{border-color:rgba(255,120,90,.30);}
    .pc-modecard > .pc-sec-head{background:rgba(255,90,60,.08);}
    @media (hover:hover){.pc-modecard > .pc-sec-head:hover{background:rgba(255,90,60,.14);}}
    .pc-modecard:has(input:checked){border-color:rgba(255,140,100,.60);}
    .pc-modecard:has(input:checked) > .pc-sec-head{background:rgba(255,90,60,.22);}
    .pc-modecard .pc-sec-title{color:var(--pc-warn-fg);}
    .pc-en,.pc-gen{width:16px;height:16px;cursor:pointer;flex:0 0 auto;}
    /* 行内「唤出」按钮 + 快捷键键帽：未启用时按钮置灰，键帽仍可见；「重启游戏」独立可点。 */
    .pc-sec-ops{flex:0 0 auto;display:inline-flex;align-items:center;gap:5px;}
    .pc-sec-open,.pc-sec-restart{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;
      height:24px;border:1px solid rgba(94,179,232,.45);
      border-radius:6px;background:rgba(94,179,232,.16);color:var(--pc-blue-soft);font:inherit;
      font-size:var(--pc-fs-s2);line-height:1;cursor:pointer;white-space:nowrap;}
    /* 「唤出」按钮与键帽各自定宽，重启按钮按文案自适应。 */
    .pc-sec-open{flex:0 0 48px;width:48px;padding:0;}
    .pc-sec-restart{flex:0 0 auto;padding:0 10px;}
    @media (hover:hover){.pc-sec-open:not(:disabled):hover,.pc-sec-restart:hover{background:rgba(94,179,232,.30);color:var(--pc-active-fg);}}
    .pc-sec-open:not(:disabled):active,.pc-sec-restart:active{transform:scale(.96);}
    .pc-sec-open:disabled{opacity:.65;cursor:not-allowed;border-color:rgba(var(--pc-w),.16);
      background:rgba(var(--pc-w),.06);color:var(--pc-muted);}
    .pc-sec-key{flex:0 0 48px;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;
      width:48px;padding:1px 0;border:1px solid rgba(var(--pc-w),.16);border-radius:4px;
      background:rgba(var(--pc-w),.06);color:var(--pc-muted);
      font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono","Courier New",monospace;
      font-size:var(--pc-fs-s3);font-variant-numeric:tabular-nums;line-height:1.3;text-align:center;white-space:nowrap;}
    /* 当前跑不起来的功能（活动未开 / 场景不适用 / 战斗模式停用）：整卡置灰提示；
       纯视觉，不禁用控件——活动没开也能先启用、先把参数配好，开启后自动生效 */
    .pc-sec.pc-off,.pc-row.pc-off,.pc-cell.pc-off{opacity:.5;}
    /* 窄视口（320px）下面板收窄，固定列数据表 min-content 会超出卡片：body 横向可滚使被裁控件仍可达（1.4.10 二维表豁免，但须可滚达）。
       字段层整体收小一档（s1）衬出分组标题层级；控件同缩后靠 py 补高，320 档触控目标仍 ≥24px */
    .pc-sec-body{padding:4px 12px 10px;overflow-x:auto;overscroll-behavior-x:contain;
      font-size:var(--pc-fs-s1);--pc-ctl-fs:var(--pc-fs-s1);--pc-ctl-py:4px;}
    .pc-sec-body[hidden]{display:none;}
    /* 组内子项声明了 showFields 时展开的详细字段：左缩进一级、与子项开关行视觉从属，去掉重复上边框 */
    .pc-subfields{margin:0 0 6px 18px;padding:0 0 2px;border:0;}
    .pc-subfields .pc-fsec{margin-top:2px;}
    .pc-subfields .pc-fsec:not(.pc-fsectoggle){padding-top:2px;border-top:0;}
    /* 字段行 / 子项行 */
    .pc-row{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:4px 0;}
    .pc-row > span{flex:1;min-width:0;}
    /* 字段行标题 label（for= 控件）：占满左侧弹性位、可点光标；热区=标题文字，行中空白不触发控件 */
    /* 行式字段标签一律 600（2026-12-30 用户确认）：与容器档 .pc-rngtitle 同字重，和 s2 弱色说明拉开层级 */
    .pc-rlab{font-weight:600;}
    .pc-row > .pc-rlab{flex:1;min-width:0;cursor:pointer;}
    /* 带完整说明（fd.hint）的字段行：控件行 + 下方整行 .pc-rnghint，说明可换行不省略。
       .pc-cbhint=checkbox 先例；.pc-hintwrap=number/select 同构复用（夺宝奇兵「组队超时/协商群聊」） */
    .pc-cbhint,.pc-hintwrap{margin:4px 0;}
    .pc-cbhint > .pc-row,.pc-hintwrap > .pc-row{margin:0;}
    .pc-cbhint > .pc-rnghint,.pc-hintwrap > .pc-rnghint{margin-top:2px;}
    /* 紧凑字段行（fd.hintInline，城市技能）：技能名 + 弱化说明同排，行高 31px、行间 1px 细分隔线；
       UID 胶囊在行内弹性收缩（92–150px），320 视口也不换行、不横向溢出 */
    .pc-row.pc-frow{margin:0;min-height:31px;padding:0 2px;gap:8px;box-shadow:inset 0 1px 0 rgba(var(--pc-w),.06);}
    /* uid 行外层包了 .pc-uidwrap，首行判定要照顾包裹层（否则分隔线出现在第一行上方） */
    .pc-uidwrap:first-child > .pc-row.pc-frow,
    .pc-sec-body > .pc-row.pc-frow:first-child{box-shadow:none;}
    .pc-flab{display:flex;align-items:baseline;gap:6px;min-width:0;flex:1 1 auto;cursor:pointer;}
    .pc-flab .pc-fname{white-space:nowrap;font-weight:600;}
    .pc-flab .pc-fhint{font-style:normal;font-size:var(--pc-fs-s2);color:var(--pc-muted);
      white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .pc-uidwrap .pc-row.pc-frow > .pc-flab{flex:1 1 auto;}
    .pc-row.pc-frow .pc-udisp,.pc-row.pc-frow input[type=text].pc-uinput{
      flex:1 1 auto;width:auto;min-width:92px;max-width:150px;}
    .pc-row input[type=number]{width:96px;flex:0 0 auto;}
    .pc-row input[type=number]:focus::placeholder{color:transparent;}
    .pc-number-grid{display:grid;grid-template-columns:repeat(var(--pc-number-cols),minmax(0,1fr));gap:8px;margin:8px 0 4px;}
    .pc-number-grid > .pc-row{justify-content:flex-start;align-content:center;flex-wrap:wrap;gap:4px;margin:0;}
    .pc-number-grid > .pc-row > span:first-child{flex:0 0 auto;white-space:nowrap;}
    .pc-number-grid .pc-row input[type=number]{--pc-ctl-px:3px;width:40px;text-align:center;}
    /* 数字字段的固定前后缀（fd.prefix / fd.suffix，端口字段：完整端点 http://127.0.0.1:<端口>/log|ingest 常显）。
       标签定宽不折行；输入框在端点簇内弹性收缩（56px 下限仍容得下 5 位端口）；320 档放不下时端点簇整段换行，
       靠 margin-left:auto 仍贴右，不横向溢出 */
    .pc-row.pc-affixrow{flex-wrap:wrap;row-gap:2px;}
    .pc-row.pc-affixrow > span:first-child{flex:0 0 auto;white-space:nowrap;}
    .pc-row.pc-affixrow > .pc-rlab{flex:0 0 auto;white-space:nowrap;}
    .pc-row > .pc-affixwrap{display:flex;align-items:center;justify-content:flex-end;gap:3px;flex:0 1 auto;min-width:0;margin-left:auto;}
    .pc-affixwrap .pc-affix{flex:0 0 auto;color:var(--pc-muted);font-size:var(--pc-fs-s1);white-space:nowrap;
      font-variant-numeric:tabular-nums;}
    .pc-row .pc-affixwrap input[type=number]{width:72px;min-width:56px;flex:0 1 72px;}
    .pc-row input[type=text].pc-fstr{width:140px;flex:0 0 auto;}
    /* UID 控件（城市技能）：显示态「✎ 玩家名」可点→输入态；失焦反查名字，失败留框+红字 */
    .pc-uidwrap{width:100%;}
    .pc-uidwrap .pc-row>span:first-of-type{flex:0 0 auto;}
    /* 显示态做成与输入态同宽同框的「字段」外观（150px 定宽），切换不跳版；框体视觉由统一控件规则提供 */
    .pc-udisp{--pc-ctl-fg:var(--pc-value);flex:0 0 150px;width:150px;display:flex;align-items:center;justify-content:flex-start;gap:4px;
      cursor:pointer;white-space:nowrap;overflow:hidden;transition:border-color .15s,background .15s;
      appearance:none;-webkit-appearance:none;text-align:left;}
    /* display:flex 会盖过 UA 的 [hidden]{display:none}，enterEdit 里 disp.hidden=true 失效导致 ✎ Label 与输入框并存、行宽溢出：显式补一条 */
    .pc-udisp[hidden]{display:none;}
    @media (hover:hover){.pc-udisp:hover{border-color:rgba(120,180,255,.55);background:rgba(120,180,255,.10);}}
    .pc-udisp .pc-uedit{opacity:.85;font-size:var(--pc-fs-s2);flex:0 0 auto;}
    .pc-udisp .pc-uname{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;text-align:left;}
    .pc-udisp .pc-uname.pc-uempty{opacity:.85;}
    .pc-row input[type=text].pc-uinput{width:150px;flex:0 0 auto;}
    .pc-row input[type=text].pc-uinput.pc-uerr{border-color:rgba(255,95,95,.85);}
    .pc-uhint{font-size:var(--pc-fs-s2);color:var(--pc-red);text-align:right;margin:1px 0 2px;}
    /* 好友清单字段（type:'uidlist'，2026-12-30 批次6 起无 feat 使用、待退役定夺）：动态增删的 UID 行列表，行本身复用上面的 .pc-uidwrap 视觉。
       行可增删故结构性改动走整块重刷 + 重绑（见 mountUidList），非区间规则那种纯委托。
       行间距统一交给容器 gap（=普通字段行间距）：行内 .pc-row 自带 margin:7px 0，作为 flex 子项不塌陷，
       会在 gap 之外再叠出 14px，行距会明显大于普通行。 */
    .pc-ulist{display:flex;flex-direction:column;gap:7px;width:100%;margin:2px 0 6px;}
    .pc-ulist .pc-uli > .pc-row{margin:0;}
    .pc-ulisttop{display:flex;align-items:center;justify-content:space-between;gap:8px;}
    .pc-ulistadd{flex:0 0 auto;width:22px;height:20px;padding:0;border-radius:6px;cursor:pointer;
      border:1px dashed rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-l1);line-height:18px;}
    @media (hover:hover){.pc-ulistadd:hover{background:rgba(var(--pc-w),.1);}}
    /* uidlist 行首勾选框（fd.itemCheck，随 uidlist 待退役；现由 dynlist fd.rowCheck 继任）：勾中才入池，未勾行由 feat 侧自行排除 */
    .pc-ulichk{flex:0 0 auto;width:15px;height:15px;margin:0 2px 0 0;cursor:pointer;accent-color:#4aa3ff;}
    .pc-ulistadd:disabled{opacity:.4;cursor:default;}
    .pc-uli .pc-udel{flex:0 0 18px;width:18px;height:22px;padding:0;border:none;background:transparent;
      color:var(--pc-red);font:inherit;font-size:var(--pc-fs-l1);line-height:22px;cursor:pointer;}
    @media (hover:hover){.pc-uli .pc-udel:hover{color:var(--pc-red-strong);}}
    .pc-uli .pc-udisp{flex:1 1 auto;width:auto;min-width:0;}
    /* 宽档（lg）：好友行左聚、UID 字段限宽 280（不再被拉满整行）；窄档保持行内自适应全宽触控行 */
    .pc-panel[data-size="lg"] .pc-uli > .pc-row{justify-content:flex-start;}
    .pc-panel[data-size="lg"] .pc-uli > .pc-row .pc-udisp,
    .pc-panel[data-size="lg"] .pc-uli > .pc-row input[type=text].pc-uinput{flex:0 1 280px;width:280px;max-width:280px;min-width:92px;}
    /* 清单标头「标题 + 右侧说明」（picklist 仍在用；sortlist 专属规则已随类型退役删除，2026-12-30）。
       窄屏两者并排会互挤成两字一行，放不下时说明整段换行（标题 flex:0 0 auto 不收缩） */
    .pc-slisttop{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;row-gap:2px;}
    .pc-slisttop > .pc-rngtitle{flex:0 0 auto;}
    /* 清单头计数（如「已添加 1」）按「值」呈现：值色+等宽数字，不再混入 muted 说明文字 */
    .pc-slisttop > .pc-rnghint{color:var(--pc-value);opacity:1;font-variant-numeric:tabular-nums;}
    /* 拖拽手柄（row-drag 共用 handleSel，现 itemlist·sortable 在用）：手势拦截只在柄上，行体不拦面板纵向滚动 */
    .pc-shandle{flex:0 0 auto;width:12px;text-align:center;opacity:.8;font-size:var(--pc-fs-l1);line-height:1;letter-spacing:-2px;cursor:grab;touch-action:none;}
    /* 行序 ↑↓ 按钮已退役（2026-12-30 批次A，§2.3 口径）：排序走 ≡ 拖拽 + 聚焦行 ↑/↓ 键（.pc-irow[tabindex] 焦点环见下） */
    .pc-rmv{appearance:none;-webkit-appearance:none;position:relative;flex:0 0 auto;width:20px;height:20px;padding:0;border-radius:5px;cursor:pointer;
      border:1px solid rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs);line-height:18px;}
    @media (hover:hover){.pc-rmv:hover{background:rgba(var(--pc-w),.1);}}
    .pc-rmv:disabled{opacity:.3;cursor:default;}
    /* 物品挑选清单字段（type:'picklist'，雪原列车关键/关注物品）：已添加行（名称 + × 移除）+ 底部添加下拉。
       无排序、无勾选；行名为弱描边胶囊，× 复用 .pc-rmv 小方块命中区口径。 */
    .pc-pick{display:flex;flex-direction:column;gap:4px;width:100%;margin:2px 0 6px;}
    .pc-prow{display:flex;align-items:center;gap:6px;width:100%;}
    /* 物品清单行弱化成「内容」而非「控件」（描边 .4→.22、底 .05→.04），与添加器/输入框的控件感区分 */
    .pc-pname{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left;
      padding:3px 6px;border-radius:6px;border:1px solid rgba(var(--pc-w),.22);background:rgba(var(--pc-w),.04);color:var(--pc-fg);}
    /* 添加器改虚线框+透明底：与实线物品行拉开「添加动作 vs 已选内容」的 affordance，不再同形混淆 */
    .pc-psel{width:100%;min-height:24px;border-style:dashed;background:transparent;}
    /* 动态添加列表字段（type:'dynlist'，规范 docs/ui-interaction-spec.md §2，picklist 的继任者）：
       减边版——一个列表最多两层边框：容器淡边+底；行与 × 一律无描边（行=底色块）；添加按钮在容器外下方通栏虚线。
       添加弹层与 kindpop 同纪律：Popover API 主路径（面板根标记 .pc-dlistpop），老 Chrome 降级为流内展开（.pc-dlist.pc-open）。 */
    .pc-dlist{display:flex;flex-direction:column;gap:8px;width:100%;margin:2px 0 6px;}
    /* 标头同 .pc-slisttop：窄屏标题与计数放不下时整段换行；计数按「值」呈现（值色+等宽数字） */
    .pc-dlist-top{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;row-gap:2px;}
    .pc-dlist-top > .pc-rngtitle{flex:0 0 auto;}
    .pc-dlist-n{color:var(--pc-value);opacity:1;font-variant-numeric:tabular-nums;font-size:var(--pc-fs-s2);}
    .pc-dlist-box{display:flex;flex-direction:column;gap:4px;padding:6px;border-radius:10px;
      background:rgba(var(--pc-w),.035);border:1px solid rgba(var(--pc-w),.08);}
    /* 行=内容不是控件：无描边底色块，行名不截断可换行 */
    .pc-dlist-row{display:flex;align-items:center;gap:6px;min-height:24px;padding:4px 6px;border-radius:6px;
      background:rgba(var(--pc-w),.075);color:var(--pc-fg);overflow-wrap:anywhere;}
    .pc-dlist-row .pc-dlname{flex:1 1 auto;min-width:0;font-weight:600;}
    /* 删除钮=同族描边图标（feather 垃圾桶，2026-12-30 批次6 替换 ×）：20px 钮位，::before 外扩到 24px 命中（WCAG 2.5.8），hover 转 danger */
    .pc-dlist-x{appearance:none;-webkit-appearance:none;position:relative;flex:0 0 auto;width:20px;height:20px;padding:0;
      display:inline-flex;align-items:center;justify-content:center;
      border:none;border-radius:5px;cursor:pointer;background:transparent;color:var(--pc-title);opacity:.62;font:inherit;line-height:1;}
    .pc-dlist-x svg{width:14px;height:14px;}
    .pc-dlist-x::before{content:'';position:absolute;inset:-2px;}
    @media (hover:hover){.pc-dlist-row:hover{background:rgba(var(--pc-w),.11);}.pc-dlist-x:hover{opacity:1;color:var(--pc-red);}}
    .pc-dlist-empty{padding:6px 4px;color:var(--pc-muted);font-size:var(--pc-fs-s2);}
    .pc-dlist-add{appearance:none;-webkit-appearance:none;width:100%;min-height:28px;padding:5px 10px;border-radius:8px;cursor:pointer;
      border:1px dashed rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);font:inherit;}
    @media (hover:hover){.pc-dlist-add:hover{background:rgba(var(--pc-w),.06);}}
    /* 弹层：降级档流内撑开（.pc-open 时 display:flex 排在容器下方）；主路径 fixed 浮层，定位内联样式由 mount 注入 */
    .pc-dlist-pop{display:none;flex-direction:column;width:100%;border-radius:10px;overflow:hidden;
      background:rgba(var(--pc-w),.05);border:1px solid rgba(var(--pc-w),.4);}
    .pc-dlist.pc-open .pc-dlist-pop,[data-dpop-root].pc-open .pc-dlist-pop{display:flex;}
    .pc-dlist-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 9px;font-weight:600;color:var(--pc-title);
      border-bottom:1px solid rgba(var(--pc-w),.10);}
    .pc-dlist-hd .pc-dlist-px{appearance:none;-webkit-appearance:none;border:none;background:none;color:var(--pc-muted);font-size:var(--pc-fs-l1);line-height:1;cursor:pointer;padding:0;}
    /* 弹层滚动区跟随面板细滚动条规范（原生粗滚动条遮候选行，2026-12-30 用户反馈） */
    .pc-dlist-bd{max-height:240px;overflow:auto;overscroll-behavior:contain;display:flex;flex-direction:column;gap:4px;padding:6px;
      scrollbar-width:thin;scrollbar-color:rgba(var(--pc-w),.18) transparent;}
    .pc-dlist-bd::-webkit-scrollbar{width:6px;}
    .pc-dlist-bd::-webkit-scrollbar-track{background:transparent;}
    .pc-dlist-bd::-webkit-scrollbar-thumb{background:rgba(var(--pc-w),.18);border-radius:3px;}
    /* 候选条目=无框底色行（连加，弹层不关）；已添加项置灰带 ✓ 且不可点 */
    .pc-dlist-item{appearance:none;-webkit-appearance:none;display:flex;align-items:center;gap:6px;width:100%;min-height:28px;padding:4px 8px;
      border:none;border-radius:6px;cursor:pointer;text-align:left;background:rgba(var(--pc-w),.06);color:var(--pc-fg);font:inherit;overflow-wrap:anywhere;}
    @media (hover:hover){.pc-dlist-item:not(.pc-dlist-on):hover{background:rgba(var(--pc-w),.12);}}
    .pc-dlist-item .pc-dlinm{flex:1 1 auto;min-width:0;font-weight:600;}
    .pc-dlist-item .pc-dliok{flex:0 0 auto;color:var(--pc-green-fg);font-size:var(--pc-fs-s2);}
    .pc-dlist-item.pc-dlist-on{opacity:.65;cursor:default;}
    .pc-dlist-more{appearance:none;-webkit-appearance:none;width:100%;padding:7px;border:none;border-top:1px dashed rgba(var(--pc-w),.14);
      background:transparent;color:var(--pc-value);font:inherit;cursor:pointer;text-align:center;}
    /* sortable 档（fd.sortable，规范 §2.3）：行不可增删（全量补尾，承已退役 sortlist 语义），行首 ≡ 柄；
       无 ⬆️⬇️ 按钮（2026-12-29 用户确认去除），键盘替代=聚焦行 ↑/↓（WCAG 2.5.7）；checkable 档行首再前置勾选框（offKey）。 */
    .pc-dlist-grip{flex:0 0 auto;width:24px;text-align:center;opacity:.7;font-size:var(--pc-fs-l1);line-height:1;cursor:grab;
      touch-action:none;-webkit-user-select:none;user-select:none;}
    .pc-dlist-ck{flex:0 0 auto;width:15px;height:15px;margin:0;cursor:pointer;accent-color:#4aa3ff;}
    .pc-dlist-row.pc-dlist-off .pc-dlname{opacity:.65;}
    .pc-dlist-srow:focus-visible{outline:2px solid var(--pc-value);outline-offset:-1px;}
    .pc-dlist-row.pc-sdragging{opacity:.35;}
    .pc-dlist-box.pc-sgrabbing,.pc-dlist-box.pc-sgrabbing .pc-dlist-grip{cursor:grabbing;}
    .pc-dlist-sortop{color:var(--pc-muted);font-size:var(--pc-fs-s2);}
    /* 复杂档（fd.form，规范 §2.1/§2.2，继任 minerules/farmrules/uidlist 交互层）：摘要行「名 …… 值 ✎ 🗑」或两行式（sub 占满第二行）+ 表单弹层（chips 胶囊/下拉/勾选/文本/UID 反查）+ 底栏。
       值段右对齐等宽数字；弹层底栏编辑态「删除（danger 描边推左）｜取消｜保存」、添加态「取消｜＋添加」。 */
    /* 两行式（§2.1 第三档）才允许换行铺开；单行档禁折，值位超长走 ellipsis+title（完整值见编辑弹层） */
    .pc-dlist-row.pc-dl-sum2{flex-wrap:wrap;}
    /* 单行档：名称不折不让位（压缩优先由值位 ellipsis 承担）；名超长（如 UID 反查昵称）时名称自身退让 ellipsis+title 兜底，
       保证行尾 ✎/🗑 永不被推出裁切区（批次D-3，28 字昵称 320 实证钮被裁没） */
    .pc-dlist-row.pc-dl-sum:not(.pc-dl-sum2) .pc-dlname{flex:0 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .pc-dlval{flex:0 1 auto;min-width:0;margin-left:auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--pc-value);font-variant-numeric:tabular-nums;font-size:var(--pc-fs-s2);text-align:right;}
    /* 编辑入口=✎ 原生按钮（批次B 收窄：唯一入口，整行点击/行焦点环退役），钮位/命中与删除钮同款（14px 图标 + 20px 钮位，::before 补到 24px），视觉间距 10px（行 gap 6 + 4）防误触 */
    .pc-dlact{appearance:none;-webkit-appearance:none;flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;position:relative;width:20px;height:20px;padding:0;border:0;background:transparent;cursor:pointer;color:var(--pc-muted);font:inherit;}
    .pc-dlact::before{content:"";position:absolute;inset:-2px;}
    .pc-dlact svg{width:14px;height:14px;}
    .pc-dlact:focus-visible{outline:2px solid var(--pc-value);outline-offset:-1px;border-radius:6px;}
    .pc-dl-sum .pc-dlact{margin-left:4px;}
    /* 两行式（§2.1 第三档）：徽标 accent 描边小胶囊；第二行 s2 弱色摘要串换行占满整行 */
    .pc-dlbadge{flex:0 0 auto;padding:0 6px;border-radius:999px;border:1px solid #4aa3ff;color:#7fc4ff;font-size:var(--pc-fs-s2);line-height:16px;}
    .pc-dlsub{flex:1 1 100%;min-width:0;color:var(--pc-muted);font-size:var(--pc-fs-s2);font-variant-numeric:tabular-nums;}
    /* 标头右侧小幽灵钮（fd.topBtn，如「归还技能组2」） */
    .pc-dl-topbtn{appearance:none;-webkit-appearance:none;flex:0 0 auto;padding:2px 8px;border-radius:7px;cursor:pointer;
      border:1px solid rgba(var(--pc-w),.35);background:transparent;color:var(--pc-muted);font:inherit;font-size:var(--pc-fs-s2);}
    @media (hover:hover){.pc-dl-topbtn:hover{color:var(--pc-title);background:rgba(var(--pc-w),.08);}}
    @media (hover:hover){.pc-dlact:hover{color:var(--pc-value);}}
    .pc-dlform{display:flex;flex-direction:column;gap:10px;}
    .pc-dlfrow{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;}
    /* 标签列定宽 56px（现役最长标签「资源种类/昵称备注」≈44px），各行输入/胶囊左缘同线；行 gap 8 → 控件列起点 64px */
    .pc-dlfrow > .pc-dlflab{flex:0 0 56px;color:var(--pc-muted);font-size:var(--pc-fs-s2);font-weight:600;}
    /* 弹层文本/UID 输入（kind:'text'/'uid'，继任 uidlist 手输行）：吃面板基座 input 样式，只定弹性占位 */
    .pc-dlinput{flex:1 1 140px;min-width:0;}
    /* UID 反查回显行（占满表单行第二行）：s2 弱色，失败转 danger */
    .pc-dluidhint{flex:1 1 100%;min-width:0;margin-left:64px;color:var(--pc-muted);font-size:var(--pc-fs-s2);}
    .pc-dluidhint.pc-dlerr{color:var(--pc-red);}
    .pc-dlchips{display:flex;flex-wrap:wrap;gap:6px;min-width:0;}
    .pc-dlchip{appearance:none;-webkit-appearance:none;padding:3px 10px;border-radius:999px;cursor:pointer;
      border:1px solid rgba(var(--pc-w),.4);background:transparent;color:var(--pc-fg);font:inherit;font-size:var(--pc-fs-s2);}
    @media (hover:hover){.pc-dlchip:not([disabled]):hover{background:rgba(var(--pc-w),.1);}}
    .pc-dlchip.on{border-color:#4aa3ff;color:#7fc4ff;background:rgba(74,163,255,.14);font-weight:600;}
    .pc-dlchip[disabled]{opacity:.38;cursor:not-allowed;}
    /* 布尔勾选行（kind:'check'）：label 包 input，文案与框同属一个命中区 */
    .pc-dlcheck{display:flex;align-items:flex-start;gap:6px;min-width:0;cursor:pointer;color:var(--pc-fg);font-size:var(--pc-fs-s2);}
    .pc-dlcheck input{flex:0 0 auto;margin-top:2px;accent-color:#4aa3ff;}
    .pc-dlfoot{display:flex;align-items:center;gap:8px;padding:8px 10px;border-top:1px dashed rgba(var(--pc-w),.14);}
    .pc-dlfoot button{appearance:none;-webkit-appearance:none;min-height:26px;padding:4px 12px;border-radius:7px;cursor:pointer;font:inherit;}
    .pc-dl-cancel{border:1px solid rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);}
    .pc-dl-add,.pc-dl-save{border:1px solid #4aa3ff;background:rgba(74,163,255,.18);color:#7fc4ff;font-weight:600;}
    .pc-dl-del{margin-right:auto;border:1px solid rgba(194,59,59,.65);background:transparent;color:var(--pc-red);}
    /* 浅色主题：面板通用 button 规则会盖自研控件底色，chips/底栏必须显式重声明（§2.4 浅色覆盖纪律；danger 用实色 #c23b3b） */
    .pc-panel[data-theme="light"] .pc-dlchip{border-color:rgba(23,37,58,.35);color:#1d2830;}
    .pc-panel[data-theme="light"] .pc-dlchip.on{border-color:#2b7fd4;color:#1a5fa8;background:rgba(43,127,212,.14);}
    .pc-panel[data-theme="light"] .pc-dlbadge{border-color:#2b7fd4;color:#1a5fa8;}
    .pc-panel[data-theme="light"] .pc-dl-topbtn{border-color:rgba(23,37,58,.3);color:#5b6b80;}
    .pc-panel[data-theme="light"] .pc-dl-cancel{color:#33475e;border-color:rgba(23,37,58,.35);}
    .pc-panel[data-theme="light"] .pc-dl-add,.pc-panel[data-theme="light"] .pc-dl-save{border-color:#2b7fd4;background:rgba(43,127,212,.16);color:#1a5fa8;}
    .pc-panel[data-theme="light"] .pc-dl-del{border-color:#c23b3b;color:#c23b3b;}
    /* 有 Popover API 的面板：收起交 UA，打开态进 top layer（淡边+投影，浮层底色用主题 surf-pop token） */
    .pc-panel.pc-dlistpop .pc-dlist-pop{display:none;}
    .pc-panel.pc-dlistpop .pc-dlist-pop:popover-open{display:flex;max-width:360px;border-color:rgba(var(--pc-w),.16);border-radius:12px;
      background:var(--pc-surf-pop);box-shadow:0 10px 30px rgba(0,0,0,.45);}
    /* 浅色主题：底色块换深字低 alpha；弹层投影减淡（面板通用 button 规则会盖自研控件底色，此处显式重声明） */
    .pc-panel[data-theme="light"] .pc-dlist-box{background:rgba(23,37,58,.03);}
    .pc-panel[data-theme="light"] .pc-dlist-row{background:rgba(23,37,58,.06);}
    .pc-panel[data-theme="light"] .pc-dlist-item{background:rgba(23,37,58,.05);}
    .pc-panel[data-theme="light"] .pc-dlist-pop{box-shadow:0 10px 30px rgba(23,37,58,.25);}
    @media (hover:hover){
      .pc-panel[data-theme="light"] .pc-dlist-row:hover{background:rgba(23,37,58,.1);}
      .pc-panel[data-theme="light"] .pc-dlist-item:not(.pc-dlist-on):hover{background:rgba(23,37,58,.1);}
    }
    /* 槽位网格字段（type:'slotgrid'，快捷战斗触屏条的按钮布局）：左侧金色九宫格 = 已装配，
       右侧中性九宫格 = 未装配（无文字标签，全靠边框颜色区分）。项只能拖拽（pointer 绑定在
       type module 里，见 slotgrid.js）：右格拖进左格即启用、左格换位、左格拖回右侧即移除；
       格子/网格上 touch-action:none 防面板滚动抢手势。
       两栏之间一条实心浅蓝双向箭头（纯装饰，SVG 一条 path 填充，描边在窄尺寸下显细）：
       自身宽 clamp(15~18px)、两侧间距 5px，中缝 25~28px，整组居中，富余留白落在面板两侧；
       窄屏格子 40→36/32px 给它腾位，否则 320 视口两栏会横向溢出。 */
    .pc-slotgrid{display:flex;flex-direction:column;gap:4px;width:100%;margin:2px 0 6px;
      --pc-sg-cell:clamp(32px,10vw,40px);}
    .pc-sgtitle{display:flex;align-items:center;justify-content:space-between;gap:8px;}
    .pc-sgcols{display:flex;align-items:center;justify-content:center;gap:5px;width:100%;}
    .pc-sggrid,.pc-sgpoolgrid{flex:0 0 auto;display:grid;gap:3px;padding:2px;border-radius:10px;
      -webkit-user-select:none;user-select:none;}
    .pc-sggrid{border:1px solid rgba(232,197,106,.9);background:rgba(232,197,106,.07);}
    .pc-sgpoolgrid{border:1px dashed rgba(var(--pc-w),.3);}
    .pc-sgswap{flex:0 0 clamp(15px,3.6vw,18px);display:flex;align-items:center;pointer-events:none;
      color:rgba(127,196,255,.95);}
    .pc-sgvec{display:block;width:100%;height:18px;filter:drop-shadow(0 0 2.5px rgba(127,196,255,.38));}
    .pc-sgvec path{fill:currentColor;}
    .pc-sgcell{display:flex;align-items:center;justify-content:center;height:var(--pc-sg-cell);border-radius:7px;
      border:1px dashed rgba(var(--pc-w),.22);font-weight:700;font-size:var(--pc-fs-l1);color:var(--pc-fg);
      appearance:none;-webkit-appearance:none;margin:0;padding:0;background:transparent;font-family:inherit;}
    .pc-sggrid .pc-sgcell{border-color:rgba(232,197,106,.45);}
    .pc-sgcell.pc-sgon{border-style:solid;border-color:#e8c56a;background:rgba(232,197,106,.16);cursor:grab;touch-action:none;}
    .pc-sgcell.pc-sgpon{border-style:solid;border-color:rgba(var(--pc-w),.45);background:rgba(var(--pc-w),.06);cursor:grab;touch-action:none;}
    .pc-sgcell.pc-sgon:active,.pc-sgcell.pc-sgpon:active{cursor:grabbing;}
    .pc-sgcell.pc-sgdrag{opacity:.35;}
    .pc-sgcell.pc-sghover{border-color:var(--pc-blue);background:rgba(94,179,232,.28);}
    .pc-sgpoolgrid.pc-sghover{outline:1px dashed var(--pc-blue);outline-offset:2px;}
    /* 点选落位态（批次D-2）：armed 源强高亮，合法目标淡蓝描边提示可落位；focus 环同面板 button 惯例 */
    .pc-sgcell.pc-sgarm{border-color:var(--pc-blue);background:rgba(94,179,232,.34);box-shadow:0 0 0 2px rgba(94,179,232,.45);}
    .pc-sgcell.pc-sgtgt{border-color:rgba(94,179,232,.6);border-style:solid;}
    .pc-sgcell:focus-visible{outline:2px solid var(--pc-value);outline-offset:1px;}
    /* 物品清单字段（type:'itemlist'，秘境拾取）：行不可增删，每行 [拖拽 序号] 名称 [数字(0=占位显示上限/无上限)] [拾] [店]。
       容器不单独限高/滚动（整块随面板 .pc-pane 统一滞动），避免清单内嵌滞动条。 */
    .pc-ilist{display:flex;flex-direction:column;gap:4px;width:100%;margin:2px 0 6px;}
    /* 同 .pc-slisttop：窄屏标题与说明放不下时整段换行 */
    .pc-ilisttop{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;row-gap:2px;}
    .pc-ilisttop > .pc-rngtitle{flex:0 0 auto;}
    .pc-irows{display:flex;flex-direction:column;gap:2px;width:100%;padding-right:2px;}
    .pc-irow{display:flex;align-items:center;gap:4px;padding:2px 4px;border-radius:4px;background:rgba(var(--pc-w),.03);}
    /* 可排序清单行（tabindex=0）：聚焦后 ↑/↓ 换位（§2.3 键盘路径），焦点环与 dynlist 行同款 */
    .pc-irow[tabindex]:focus-visible{outline:2px solid var(--pc-value);outline-offset:-1px;}
    /* 可拖拽排序的 itemlist（fd.sortable）：只手柄可起拖（行内有输入框，整行起拖会抢焦点/选字）；
       手柄的 touch-action:none 见 .pc-shandle（保证触摸上 pointermove 不被滚动抢走）。 */
    .pc-irow.pc-sdragging{opacity:.35;}
    .pc-irows.pc-sgrabbing,.pc-irows.pc-sgrabbing .pc-shandle{cursor:grabbing;}
    .pc-irank{flex:0 0 auto;width:18px;text-align:right;opacity:.6;font-variant-numeric:tabular-nums;}
    .pc-irow.pc-irowoff .pc-irank{opacity:.65;}
    .pc-irow.pc-irowoff{opacity:.65;}
    .pc-ichk{flex:0 0 auto;width:14px;height:14px;margin:0;cursor:pointer;accent-color:#4aa3ff;}
    /* 渠道勾选标签（[拾取]/[商店]）：勾选框+文字紧排，亮色文字避免整行发灰；置灰渠道（disabled）单独降透明+禁选光标 */
    .pc-ichklbl{flex:0 0 auto;display:inline-flex;align-items:center;gap:2px;cursor:pointer;color:var(--pc-fg);font-size:var(--pc-fs-s1);}
    .pc-ichklbl input:disabled{cursor:not-allowed;}
    .pc-ichklbl:has(input:disabled){opacity:.4;cursor:not-allowed;}
    /* 名称固定列宽（.pc-iname 66px）保证输入框左对齐；主勾选（拾取）靠 margin-left:auto 把「拾取/商店」整组推到行右侧对齐成列 */
    .pc-ichkpush{margin-left:auto;}
    .pc-ichk2{flex:0 0 auto;width:14px;height:14px;margin:0;cursor:pointer;accent-color:#4aa3ff;}
    .pc-ichklbl2{margin-left:14px;}
    .pc-iname{flex:0 0 66px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--pc-fs-s1);color:var(--pc-fg);font-weight:600;}
    /* fd.nameGrow：名称列改弹性填充（长物品名不截断，同行数字/勾选仍右对齐成列）；类写在 .pc-iname 之后靠源码顺序决胜特异度。
       批次C：600 字重下长名变宽，nameGrow 档换行不截断（行高自然撑开），与 dynlist「行名不截断可换行」同口径 */
    .pc-iname.pc-namegrow{flex:1 1 auto;min-width:0;white-space:normal;line-height:1.25;}
    /* 数量输入列：按视口比例定宽 clamp(48~56px)，border-box 让宽度即为实际占位（原 content-box 64px 实际占 74px）。
       一行固定开销（手柄12+名称66+两枚渠道勾选38×2+间距14+↑↓44+gap）已锁死 ~232px，360 视口行宽仅 286px，
       原 74px 把行尾 ↑↓ 挤出 26px（溢出被 .pc-sec 裁掉）；48px 容得下 3 字占位「无上限」（内容 38px）+ 四位数字。 */
    .pc-imax{flex:0 0 auto;--pc-ctl-fs:var(--pc-fs-s1);--pc-ctl-px:4px;width:clamp(48px,13vw,56px);}
    /* 窄屏（≤430px 视口）行内间距 4→3：5 道间隙省 5px，让 48px 数量列在 360 视口也留出行尾余量（↑↓ 不再贴边） */
    @media (max-width:430px){.pc-irow{gap:3px;}}
    /* fd.maxCol 的窄输入列（抢购类「本期总上限」，顶多两位数）：border-box 30px + 居中，
       把宽度让给名称列；placeholder 由 fd.maxPlaceholder 给短符号（如 ∞），「无上限」三字塞不下 */
    .pc-imax.pc-imaxcap{--pc-ctl-px:2px;width:30px;text-align:center;}
    /* itemlist 表头行（fd.head）：与数据行同 .pc-irow 骨架逐列对齐；去行底/输入框外观，淡蓝小字区别于数据 */
    .pc-ihead{background:none;color:var(--pc-value);font-size:var(--pc-fs-s2);}
    .pc-ihead .pc-iname,.pc-ihead .pc-fval,.pc-ihead .pc-icost,.pc-ihead .pc-ichklbl{color:var(--pc-value);}
    .pc-ihead .pc-imax{border:none;background:none;color:var(--pc-value);}
    /* 表头勾选格：隐藏 checkbox 占位保宽（与数据行 label 同宽，保像素对齐）；勾选列不出表头词（用户决策） */
    /* fd.noMax 的钻石价列（代替「购买上限」输入列）：纯红数字无图标，红色对齐游戏内钻石花费读数，表未加载时置灰破折号；
       min-width 34 容四位数字（~29px），更宽的价格自动撑开（flex:auto + nowrap） */
    .pc-icost{flex:0 0 auto;min-width:34px;text-align:left;font-variant-numeric:tabular-nums;
      font-size:var(--pc-fs-s1);color:var(--pc-red);white-space:nowrap;}
    .pc-icost.pc-icostunk{color:var(--pc-muted);}
    /* itemlist 的只读总数量列（fd.stockText，如密所「全部商店该商品剩余之和」）：居中成列（2026-11-12 排版决策：价左对齐、三数量居中）。
       双类选择器 (0-2-0) 压过上方 .pc-fval 的 flex:0 0 auto——那一条源码顺序在后，单类写会被它抢走宽度行为 */
    .pc-fval.pc-istock{flex:0 0 24px;text-align:center;font-size:var(--pc-fs-s1);white-space:nowrap;}
    /* itemlist 的只读已抢列（fd.boughtText，如密所「该商品本期已抢购次数」）：与总数量列同居中成列；
       24px 容得下三位数（Σ库存上限 280），再宽就挤名称列 */
    .pc-fval.pc-ibought{flex:0 0 24px;text-align:center;font-size:var(--pc-fs-s1);white-space:nowrap;}
    /* 战备坞槽位清单（type:'dockslots'）：A 布局 —— 顺序预览环 + 紧凑单行 + 点行展开编辑 + 全宽添加 + 页签选择器。
       窄屏（360 视口）靠「行内只留 更换/×、编辑项收进展开区」避免折行；任何宽度都不产生横向滚动。 */
    .pc-dslots .pc-irows{gap:3px;}
    .pc-drows{display:flex;flex-direction:column;gap:3px;width:100%;}
    /* 顺序预览环：横向一排（= 大地图坞槽顺序），超宽时自身横向滚动而不换行 */
    .pc-dpreview{display:flex;align-items:flex-start;gap:6px;width:100%;overflow-x:auto;overscroll-behavior-x:contain;padding:2px 0 4px;}
    .pc-dpv{flex:0 0 auto;display:flex;flex-direction:column;align-items:center;gap:1px;padding:0;border:none;
      background:transparent;cursor:pointer;color:var(--pc-title);font:inherit;}
    @media (hover:hover){.pc-dpv:hover .pc-dring{filter:brightness(1.18);}}
    .pc-dpvoff{opacity:.4;}
    .pc-dring{position:relative;display:block;width:30px;height:30px;border-radius:50%;padding:2px;box-sizing:border-box;
      background:conic-gradient(var(--dcol,var(--pc-blue)) var(--dp,100%),rgba(var(--pc-w),.12) 0);}
    .pc-dring > .pc-dthumb{width:100%;height:100%;border-radius:50%;border:none;background:var(--pc-thumb);}
    .pc-dt-ok{--dcol:#4fd18b;}
    .pc-dt-warn{--dcol:#e8b755;}
    .pc-dt-bad{--dcol:#e2665f;}
    .pc-dt-off{--dcol:#5b6a7d;}
    .pc-dpvnum{font-size:var(--pc-fs-s4);line-height:1;opacity:.65;font-style:normal;}
    /* 紧凑行：主体一行排开（手柄/序号/图标/名称+状态/更换/×），点主体展开编辑区 */
    .pc-drow{display:flex;flex-direction:column;gap:2px;padding:3px 4px;border-radius:6px;background:rgba(var(--pc-w),.03);}
    .pc-drow.pc-irowoff{opacity:.55;}
    .pc-drow.pc-sdragging{opacity:.35;}
    .pc-drows.pc-sgrabbing,.pc-drows.pc-sgrabbing .pc-shandle{cursor:grabbing;}
    .pc-drow.open{background:rgba(94,179,232,.12);}
    .pc-dmain{display:flex;align-items:center;gap:4px;min-width:0;cursor:pointer;border-radius:5px;}
    .pc-dmain:focus-visible{outline:1px solid var(--pc-blue);outline-offset:1px;}
    .pc-drank{flex:0 0 auto;width:14px;text-align:right;opacity:.6;font-style:normal;font-size:var(--pc-fs-s3);font-variant-numeric:tabular-nums;}
    .pc-dtext{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;line-height:1.25;}
    .pc-dtitle{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--pc-fs-s1);color:var(--pc-fg);}
    .pc-dmeta{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--pc-muted);font-style:normal;font-size:var(--pc-fs-s3);}
    .pc-dthumb{flex:0 0 auto;width:20px;height:20px;display:inline-flex;align-items:center;justify-content:center;
      border-radius:5px;border:1px solid rgba(var(--pc-w),.25);background:rgba(var(--pc-w),.06);
      overflow:hidden;font-size:var(--pc-fs-s3);color:var(--pc-value);line-height:1;}
    .pc-dthumb > img{width:100%;height:100%;object-fit:contain;display:block;}
    .pc-dring,.pc-dmini,.pc-dpicon{position:relative;}
    /* 预设槽编号：橙色圆底徽章 + 深棕数字（与坞内同口径） */
    .pc-dpnum{position:absolute;left:50%;top:auto;bottom:12%;transform:translateX(-50%);z-index:1;pointer-events:none;
      display:grid;place-items:center;border-radius:50%;font-style:normal;font-weight:800;line-height:1;
      color:#3a1a00;font-variant-numeric:tabular-nums;
      background:radial-gradient(circle at 36% 28%,#ffe08a 0%,#ffb23f 45%,#e88212 100%);
      border:1px solid rgba(28,13,0,.92);
      box-shadow:inset 0 1px 1px rgba(var(--pc-w),.55),inset 0 -1px 2px rgba(120,45,0,.35),
        0 1px 3px rgba(0,0,0,.65),0 0 0 1px rgba(255,180,60,.28);}
    .pc-dring > .pc-dpnum{width:11px;height:11px;font-size:var(--pc-fs-s5);}
    .pc-dmini > .pc-dpnum{width:12px;height:12px;font-size:var(--pc-fs-s5);}
    .pc-dpicon > .pc-dpnum{width:10px;height:10px;font-size:var(--pc-fs-s5);}
    .pc-dring > .pc-dpnum.long,.pc-dmini > .pc-dpnum.long,.pc-dpicon > .pc-dpnum.long{
      width:auto;padding:0 2px;border-radius:999px;font-size:var(--pc-fs-s5);}
    .pc-dnohero > .pc-dthumb{align-items:flex-start;padding-top:2px;}
    /* 圆形上下文内缩，与大世界 HUD 口径对齐（HUD：图/进度环直径 ≈ 63%，暗底留边 ≈ 19%）：
       坞槽进度环/详情小环 66%，选择器圆标 80%；立绘比例各异，满铺会顶到圆环被裁 */
    .pc-dring > .pc-dthumb > img,
    .pc-dmini > .pc-dthumb > img{width:66%;height:66%;}
    .pc-dpicon .pc-dthumb > img{width:80%;height:80%;}
    /* 行内类型小标签（机甲/兵种）：淡蓝底色，紧贴名称前 */
    .pc-dkind{flex:0 0 auto;margin-right:3px;padding:0 3px;border-radius:3px;background:rgba(94,179,232,.22);
      color:var(--pc-value);font-style:normal;font-size:var(--pc-fs-s3);line-height:14px;vertical-align:1px;}
    /* 行内等级（类型标签之后、名称之前） */
    .pc-dlv{flex:0 0 auto;margin-right:3px;color:var(--pc-muted-2);font-style:normal;font-size:var(--pc-fs-s3);
      line-height:14px;vertical-align:1px;font-variant-numeric:tabular-nums;}
    .pc-drep{flex:0 0 auto;height:20px;padding:0 6px;border-radius:5px;cursor:pointer;
      border:1px solid rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-s3);line-height:18px;}
    @media (hover:hover){.pc-drep:hover{background:rgba(var(--pc-w),.1);}}
    .pc-ddel{flex:0 0 auto;width:18px;height:18px;padding:0;border:none;background:transparent;
      color:var(--pc-red);font:inherit;font-size:var(--pc-fs-l1);line-height:18px;cursor:pointer;text-align:center;}
    @media (hover:hover){.pc-ddel:hover{color:var(--pc-red-strong);}}
    /* 展开编辑区：目标步进 + 快捷值 + 启用/排序/移出 */
    .pc-dedit{display:flex;flex-direction:column;gap:5px;margin:2px 0 1px;padding:6px;border-radius:6px;
      background:rgba(0,0,0,.2);border:1px solid rgba(var(--pc-w),.08);}
    .pc-dedit[hidden]{display:none;}
    .pc-deditrow{display:flex;align-items:center;flex-wrap:wrap;gap:6px;}
    .pc-deditlbl{flex:0 0 auto;color:var(--pc-soft);font-size:var(--pc-fs-s1);}
    .pc-dstepgrp{display:inline-flex;align-items:center;gap:2px;}
    /* 兵种保有量目标步进：[-][数字][+] 三段紧排，数字列 52px 容四位数 */
    .pc-dtarget{--pc-ctl-fs:var(--pc-fs-s1);--pc-ctl-px:2px;flex:0 0 auto;width:52px;text-align:center;}
    .pc-dstep{width:18px;height:20px;line-height:18px;font-size:var(--pc-fs-s2);}
    .pc-dchips{display:flex;flex-wrap:wrap;gap:4px;}
    .pc-dchip{flex:0 0 auto;height:22px;padding:0 8px;border-radius:6px;cursor:pointer;
      border:1px solid rgba(94,179,232,.5);background:rgba(94,179,232,.12);color:var(--pc-title);font:inherit;font-size:var(--pc-fs-s3);}
    @media (hover:hover){.pc-dchip:hover{background:rgba(94,179,232,.28);}}
    .pc-dactions{gap:6px;}
    .pc-dbtn{flex:0 0 auto;height:22px;padding:0 8px;border-radius:6px;cursor:pointer;
      border:1px solid rgba(var(--pc-w),.35);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-s3);}
    @media (hover:hover){.pc-dbtn:hover{background:rgba(var(--pc-w),.1);}}
    .pc-dbtn:disabled{opacity:.35;cursor:default;}
    .pc-ddanger{margin-left:auto;color:var(--pc-red);border-color:rgba(255,120,120,.45);}
    @media (hover:hover){.pc-ddanger:hover{background:rgba(255,90,90,.15);}}
    /* 全宽添加按钮（已满时禁用并改文案） */
    .pc-dadd{width:100%;height:28px;border-radius:7px;cursor:pointer;border:1px dashed rgba(94,179,232,.6);
      background:rgba(94,179,232,.08);color:var(--pc-value);font:inherit;font-size:var(--pc-fs-s1);}
    @media (hover:hover){.pc-dadd:hover{background:rgba(94,179,232,.2);}}
    .pc-dadd:disabled{border-style:solid;border-color:rgba(var(--pc-w),.2);color:var(--pc-muted);background:transparent;cursor:default;}
    /* 选择器（瞬态，不入配置）：类别磁贴 →（可选军种二级磁贴）→ 两列单位网格 */
    .pc-dpick{width:100%;padding:6px;border-radius:8px;border:1px solid rgba(94,179,232,.45);
      background:var(--pc-surf-pick);box-sizing:border-box;}
    .pc-dpick[hidden]{display:none;}
    .pc-dpickhead{display:flex;align-items:center;gap:6px;margin-bottom:6px;}
    .pc-dpickttl{flex:1 1 auto;font-size:var(--pc-fs-s1);color:var(--pc-title);}
    .pc-dpickx{flex:0 0 auto;width:20px;height:20px;padding:0;border-radius:5px;cursor:pointer;
      border:1px solid rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-s1);line-height:18px;}
    @media (hover:hover){.pc-dpickx:hover{background:rgba(var(--pc-w),.1);}}
    /* 选择器列表不内滚：整表撑开交给面板整体滚动（避免嵌套滚动条抢滚动/观感突兀） */
    .pc-dpickgrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px;}
    .pc-dpickitem{display:flex;align-items:center;gap:4px;min-width:0;padding:3px 4px;border-radius:6px;cursor:pointer;
      border:1px solid rgba(var(--pc-w),.3);background:rgba(var(--pc-w),.04);color:var(--pc-fg);font:inherit;font-size:var(--pc-fs-s3);text-align:left;}
    @media (hover:hover){.pc-dpickitem:hover{border-color:var(--pc-blue);background:rgba(94,179,232,.18);}}
    .pc-dpickitem.pc-dpickused{opacity:.35;cursor:not-allowed;}
    .pc-dpicktxt{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:3px;line-height:1.2;}
    .pc-dpicknm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    .pc-dpickmeta{display:flex;align-items:baseline;gap:3px;overflow:hidden;white-space:nowrap;color:var(--pc-muted);font-size:var(--pc-fs-s4);}
    .pc-dlv{flex:0 0 auto;color:var(--pc-fg);font-size:var(--pc-fs-s3);} /* 与名称同色同字号，不做徽标 */
    .pc-dcmb{overflow:hidden;text-overflow:ellipsis;color:var(--pc-muted);}
    .pc-dsep{flex:0 0 auto;color:var(--pc-muted);}
    /* 坞槽图标网格（新交互）：圆形大图标 + 拖拽排序 + 角标删除 + 选中详情 */
    .pc-dghint{color:var(--pc-muted);font-size:var(--pc-fs-s3);}
    .pc-dgrid{display:flex;flex-wrap:wrap;align-items:flex-start;--dslot:clamp(36px,10vw,44px);gap:14px 8px;padding:18px 0 4px;}
    .pc-dslotwrap{position:relative;flex:0 0 auto;width:var(--dslot);height:var(--dslot);}
    .pc-dslot{display:block;width:100%;height:100%;padding:0;border:0;border-radius:50%;background:none;cursor:grab;
      touch-action:none;-webkit-tap-highlight-color:transparent;}
    .pc-dslot:active{cursor:grabbing;}
    .pc-dslot:focus-visible{outline:none;}
    .pc-dslot:focus-visible .pc-dring{outline:2px solid var(--pc-value);outline-offset:3px;}
    .pc-dgrid .pc-dring{width:100%;height:100%;}
    /* 选中态不加第二层环：放大浮起 + 序号角标高亮，进度环保持唯一 */
    .pc-dslotwrap.sel .pc-dslot{transform:scale(1.08);}
    .pc-dslotwrap.sel .pc-dring{filter:brightness(1.1);box-shadow:0 5px 12px rgba(0,0,0,.5);}
    .pc-dslotwrap.sel .pc-dnum{background:#2f6ea8;border-color:#7cc0f5;color:#fff;}
    .pc-dslotwrap.pc-sdragging{opacity:.35;}
    .pc-dgrid.pc-sgrabbing .pc-dslot{cursor:grabbing;}
    .pc-dnum{position:absolute;left:-3px;bottom:-5px;min-width:16px;height:16px;padding:0 4px;border-radius:8px;
      border:1px solid #33506a;background:#0a1219;color:#cfe0ef;font-size:var(--pc-fs-s4);font-style:normal;
      line-height:14px;text-align:center;pointer-events:none;box-sizing:border-box;}
    /* 命中区收 24px 且外凸 ≤8px：相邻槽 gap 8px 下互不重叠（WCAG 2.5.8），视觉钮 .pc-dxdot 20px 不变 */
    .pc-dx{position:absolute;right:-8px;top:-8px;display:grid;place-items:center;width:24px;height:24px;
      padding:0;border:0;background:none;cursor:pointer;-webkit-tap-highlight-color:transparent;}
    .pc-dxdot{display:grid;place-items:center;flex:none;box-sizing:border-box;width:20px;height:20px;min-width:20px;max-width:20px;
      min-height:20px;max-height:20px;aspect-ratio:1;border:1px solid #6b3036;border-radius:50%;
      background:#2a1317;box-shadow:0 0 0 2px #0d161f;color:var(--pc-red);line-height:1;pointer-events:none;}
    .pc-dxdot svg{display:block;width:9px;height:9px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;}
    @media (hover:hover){.pc-dx:hover .pc-dxdot{border-color:#b3454f;background:#451a20;color:#fff;}}
    .pc-daddslot{flex:0 0 auto;display:grid;place-items:center;width:var(--dslot);height:var(--dslot);padding:0;border-radius:50%;
      border:2px dashed rgba(94,179,232,.6);background:rgba(94,179,232,.06);color:var(--pc-value);cursor:pointer;
      -webkit-tap-highlight-color:transparent;}
    .pc-dplus{font-size:24px;line-height:1;pointer-events:none;}
    @media (hover:hover){.pc-daddslot:hover{border-color:var(--pc-gold);color:var(--pc-gold);background:rgba(240,195,82,.08);}}
    /* 分组卡片（一组一行）：标题栏（名称/槽数/上移/下移/删除）+ 组内图标网格；拖入空组时整格高亮 */
    .pc-dgroupstack{display:flex;flex-direction:column;gap:10px;}
    .pc-dgroup{padding:7px 7px 4px;border:1px solid rgba(94,179,232,.38);border-radius:8px;background:rgba(var(--pc-w),.045);box-shadow:0 1px 2px rgba(0,0,0,.2);}
    .pc-dghead{display:flex;align-items:center;gap:6px;}
    .pc-dgtitle{flex:1 1 auto;min-width:0;}
    .pc-dgcount{flex:0 0 auto;color:var(--pc-muted);font-size:var(--pc-fs-s3);white-space:nowrap;}
    .pc-dgactions{flex:0 0 auto;display:flex;gap:3px;}
    .pc-dgbtn{width:22px;height:22px;padding:0;border-radius:5px;cursor:pointer;
      border:1px solid rgba(var(--pc-w),.25);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-s2);line-height:1;}
    @media (hover:hover){.pc-dgbtn:not(:disabled):hover{background:rgba(var(--pc-w),.1);}}
    .pc-dgbtn.del{color:var(--pc-red);border-color:rgba(255,140,120,.35);}
    .pc-dgbtn:disabled{opacity:.35;cursor:default;}
    .pc-dgrid.pc-ddrop{border-radius:7px;outline:2px dashed rgba(94,179,232,.65);outline-offset:2px;background:rgba(94,179,232,.07);}
    .pc-daddgroup{height:28px;border-radius:7px;cursor:pointer;border:1px dashed rgba(94,179,232,.5);
      background:transparent;color:var(--pc-value);font:inherit;font-size:var(--pc-fs-s2);}
    @media (hover:hover){.pc-daddgroup:hover{border-color:var(--pc-gold);color:var(--pc-gold);background:rgba(240,195,82,.07);}}
    /* 槽位快捷键：图标左上角角标 + 详情区捕获键帽（提示贴键帽下方，窄屏限宽防溢出） */
    .pc-dslotkhk{position:absolute;left:-4px;top:-6px;min-width:15px;height:15px;padding:0 3px;border-radius:5px;
      border:1px solid #3b5a76;background:#0c1a26;color:var(--pc-value);font-size:var(--pc-fs-s4);font-style:normal;
      line-height:13px;text-align:center;pointer-events:none;box-sizing:border-box;}
    .pc-dhk{flex:0 0 auto;display:flex;align-items:center;gap:4px;position:relative;margin-left:auto;--pc-ctl-py:4px;}
    .pc-dhkcap{min-width:34px;height:26px;padding:0 7px;border-radius:6px;cursor:pointer;
      border:1px solid rgba(var(--pc-w),.28);background:rgba(var(--pc-w),.06);color:var(--pc-title);font:inherit;font-size:var(--pc-fs-s2);}
    .pc-dhkcap.on{border-color:var(--pc-blue);background:rgba(94,179,232,.18);color:var(--pc-title);}
    @media (hover:hover){.pc-dhkcap:hover{border-color:var(--pc-value);}}
    .pc-dhkclr{width:20px;height:20px;padding:0;border-radius:5px;cursor:pointer;
      border:1px solid rgba(255,180,140,.35);background:transparent;color:var(--pc-red);font:inherit;line-height:1;}
    .pc-dhkinput{--pc-ctl-border:var(--pc-blue);--pc-ctl-bg:rgba(0,0,0,.35);--pc-ctl-fg:var(--pc-title);width:74px;}
    .pc-dhkerr{position:absolute;right:0;top:30px;z-index:3;max-width:min(220px,72vw);padding:3px 6px;border-radius:5px;
      border:1px solid rgba(255,140,120,.5);background:rgba(42,19,23,.96);color:var(--pc-red);
      font-size:var(--pc-fs-s4);line-height:1.35;}
    .pc-dgrouprow{display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-top:8px;}
    .pc-ddetail{margin-top:4px;}
    .pc-dempty{padding:14px 12px;border:1px dashed rgba(var(--pc-w),.16);border-radius:8px;color:var(--pc-muted);
      font-size:var(--pc-fs-s3);text-align:center;}
    .pc-dpanel{padding:8px 9px;border:1px solid rgba(var(--pc-w),.1);border-radius:8px;background:rgba(0,0,0,.2);}
    .pc-dhead{display:flex;align-items:center;gap:8px;}
    .pc-dmini{flex:0 0 auto;display:grid;place-items:center;width:34px;height:34px;padding:2px;box-sizing:border-box;
      border-radius:50%;background:conic-gradient(var(--dcol,var(--pc-blue)) var(--dp,100%),rgba(var(--pc-w),.12) 0);}
    .pc-dmini > .pc-dthumb{width:100%;height:100%;border:none;border-radius:50%;background:var(--pc-thumb);}
    .pc-dmeta{flex:1 1 auto;min-width:0;}
    .pc-dname{font-size:var(--pc-fs-s1);color:var(--pc-fg);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .pc-dsub{color:var(--pc-muted);font-size:var(--pc-fs-s3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .pc-dstatrow{display:flex;flex-wrap:wrap;align-items:baseline;gap:3px 10px;margin-top:7px;
      font-size:var(--pc-fs-s3);color:var(--pc-muted);}
    .pc-dstatrow b{font-weight:500;color:var(--pc-fg);}
    .pc-dgap{color:var(--pc-red);}
    .pc-dbar{height:5px;margin-top:4px;border-radius:3px;background:rgba(var(--pc-w),.12);overflow:hidden;}
    .pc-dbar i{display:block;height:100%;border-radius:3px;background:linear-gradient(90deg,#e8b755,#ffd97a);}
    .pc-dbar.ok i{background:linear-gradient(90deg,#4fd18b,#8fe0b0);}
    .pc-dtargetrow{display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-top:8px;}
    .pc-dstep{width:22px;height:22px;padding:0;border-radius:5px;border:1px solid rgba(var(--pc-w),.35);
      background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-s1);line-height:1;cursor:pointer;}
    @media (hover:hover){.pc-dstep:hover{background:rgba(var(--pc-w),.1);}}
    .pc-dchips{display:flex;flex-wrap:wrap;gap:4px;margin-top:5px;}
    .pc-dactions{display:flex;align-items:center;gap:6px;margin-top:7px;}
    /* 添加器第一段：类别磁贴（机甲/陆/海/空，后续分组由描述符扩展）；不内滚，随面板撑开 */
    .pc-dpickgroups{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;}
    .pc-dgrouptile{display:flex;flex-direction:column;align-items:flex-start;gap:2px;min-height:54px;padding:7px 9px;
      border-radius:7px;cursor:pointer;border:1px solid rgba(94,179,232,.35);background:rgba(94,179,232,.08);
      color:var(--pc-fg);font:inherit;text-align:left;}
    .pc-dgname{font-size:var(--pc-fs-s1);}
    .pc-dgsub{font-size:var(--pc-fs-s4);color:var(--pc-muted);}
    .pc-dgrouptile.off{opacity:.4;cursor:not-allowed;}
    @media (hover:hover){.pc-dgrouptile:not(.off):hover{border-color:var(--pc-blue);background:rgba(94,179,232,.2);}}
    .pc-dback{flex:0 0 auto;width:24px;height:24px;padding:0;border-radius:6px;cursor:pointer;
      border:1px solid rgba(var(--pc-w),.3);background:transparent;color:var(--pc-title);font:inherit;
      font-size:var(--pc-fs-l1);line-height:1;}
    @media (hover:hover){.pc-dback:hover{background:rgba(var(--pc-w),.1);}}
    .pc-dpickitem{min-height:48px;padding:6px 7px;}
    .pc-dpickused{opacity:.35;cursor:not-allowed;}
    .pc-dpicon{display:grid;place-items:center;flex:0 0 auto;width:28px;height:28px;border-radius:50%;
      border:1px solid rgba(var(--pc-w),.25);background:radial-gradient(circle at 34% 26%,#2b4053,#131e28);overflow:hidden;}
    .pc-dpicon .pc-dthumb{width:28px;height:28px;border:none;border-radius:50%;background:transparent;}
    .pc-dtag{flex:0 0 auto;padding:0 2px;border:1px solid rgba(var(--pc-w),.2);border-radius:4px;
      color:var(--pc-muted);font-size:var(--pc-fs-s4);}
    .pc-dcheck{flex:0 0 auto;color:#e8b755;font-size:var(--pc-fs-l2);line-height:1;}
    /* 只读信息表格（type:'infogrid'，如密所状态：归属区/等级/状态/倒计时）：一行一条记录，
       行包 div 用 display:contents 把格子直接挂到父栅格，列宽由内联 grid-template-columns:repeat(N,max-content) 给出
       ——所有行共用同一套列宽，因此「上下严格对齐」不依赖等宽字体（CJK/数字混排下靠空格填充会错位） */
    .pc-igraph{display:grid;gap:2px 10px;width:100%;margin:2px 0 6px;font-size:var(--pc-fs-s1);
      align-items:center;justify-content:start;}
    .pc-igrow{display:contents;}
    .pc-igcell{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
      font-variant-numeric:tabular-nums;color:var(--pc-fg);}
    .pc-igright{text-align:right;}
    .pc-ighead-cell{color:var(--pc-value);font-size:var(--pc-fs-s2);opacity:.85;}
    .pc-ignone{grid-column:1/-1;color:var(--pc-muted);}
    .pc-row input[type=checkbox]{width:16px;height:16px;cursor:pointer;flex:0 0 auto;}
    /* 联盟集结目标紧凑表（type:'rallygrid'）：一行一目标的多行表 [目标名][编队下拉][延迟入队(秒)输入][每日上限输入][今日已打文本][启用checkbox]，
       列头与数据行共用同一 6 列 CSS Grid（行包 div 靠 display:contents 将子格直接挂到父栅格），窄面板下输入框弹性收缩、标签只占必要宽度；
       目标名列取 minmax(38px,1.6fr)：行集由运行时目录给出，学习行的标签（如「雷达集结怪#94」）比旧手写三行长，定宽会跨列溢出；
       320/360 必须整行单行不折行（实测 320 卡内容 250px：输入 ~36px、编队下拉 52px；360：输入 ~44px、下拉 57px） */
    .pc-rg{display:grid;grid-template-columns:minmax(38px,1.6fr) clamp(52px,16vw,58px) minmax(0,1fr) minmax(0,1fr) clamp(44px,13vw,58px) 30px;
      gap:clamp(3px,1vw,6px);align-items:center;width:100%;margin:6px 0 10px;font-size:var(--pc-fs-s1);}
    .pc-rghead{display:contents;}
    .pc-rghead > .pc-rgcell{color:var(--pc-value);font-size:var(--pc-fs-s2);opacity:.85;text-align:center;white-space:nowrap;
      overflow:hidden;text-overflow:ellipsis;}
    .pc-rghead > .pc-rgc-0{text-align:left;}
    /* 窄屏（≤430px）表头允许两行：6 列固定模板下长表头保持 nowrap 会被省略号
       硬切（320/360 实测），表头比数据行多占一行高度可接受；桌面档保持单行，title 悬停看全文 */
    @media (max-width:430px){
      .pc-rghead > .pc-rgcell{white-space:normal;line-height:1.25;overflow:visible;text-overflow:clip;}
    }
    .pc-rgrow{display:contents;}
    .pc-rgrow > .pc-rgcell{display:flex;align-items:center;justify-content:center;gap:2px;min-width:0;}
    .pc-rgrow > .pc-rgc-0{justify-content:flex-start;color:var(--pc-fg);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    /* 行内战斗预设下拉（单兵 / 战斗1~8）：固定窄列，文字居中；选项弹层由原生 select 撑到内容宽，不受列宽限制 */
    .pc-rgrow > .pc-rgcell select.pc-rgsel{--pc-ctl-fs:max(11px,var(--pc-fs-s2));--pc-ctl-px:0px;width:100%;text-align:center;}
    .pc-rgrow > .pc-rgcell input[type=number].pc-rgin{--pc-ctl-fs:max(11px,var(--pc-fs-s2));--pc-ctl-px:4px;width:100%;}
    .pc-rgrow > .pc-rgcount{width:100%;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .pc-rgchk{width:15px;height:15px;cursor:pointer;flex:0 0 auto;}
    /* 自学习行的×删除按钮（仅学习行出现，在勾选格的 checkbox 右侧）：与勾选同格共存，靠上边 grid 末列 30px 撑开；
       宽度收在 12px 使末格内容（15 checkbox + 2 gap + 12）不超 30px 列宽（24px 命中区由下方伪元素扩，不占布局） */
    .pc-rgdel{flex:0 0 auto;width:12px;height:18px;padding:0;border:none;background:transparent;
      color:var(--pc-red);font:inherit;font-size:var(--pc-fs-l2);line-height:18px;cursor:pointer;text-align:center;}
    @media (hover:hover){.pc-rgdel:hover{color:var(--pc-red-strong);}}
    /* 非学习行的隐形删除槽：与 .pc-rgdel 同宽同高占位，使每行末格内容宽恒为 checkbox+gap+槽，
       checkbox 的 x 不随×有无逐行偏移（条件性内容错列教训，同异能秘境角标占位方案） */
    .pc-rgdelna{flex:0 0 auto;width:12px;height:18px;visibility:hidden;}
    /* 单下拉与数字输入同宽对齐（二轮收口 UI 反馈）：number 固定 96px border-box，select intrinsic 宽随选项文本
       伸缩会出现「select 比 input 窄、左缘参差」→ min-width 抬到同档 96px + border-box 同口径；
       长选项面板仍允许长到 150px（不截断），tripick/ctrlrow 的等分收缩规则在下方覆盖本 min-width */
    .pc-row select.pc-fsel{min-width:96px;max-width:150px;flex:0 0 auto;}
    /* 同卡多下拉版式对齐修饰类（fd.cls:'pc-fselw'，如夺宝奇兵「组队方式/协商群聊」）：
       intrinsic 宽随选项文本伸缩会让同节两行下拉一窄一宽参差，收口到值列定宽 110px
       （用户口径 2026-12-26：150px 太长；110 容得下常规群名+箭头，超长兜底项由 hint 解释） */
    .pc-row select.pc-fsel.pc-fselw{width:110px;}
    /* 行内多下拉（type:'tripick'，如异能兽培育属相/品种/品质同一行）与一行多控件（type:'ctrlrow'，
       如惧星集结「等级/方式/战斗预设/今日已打」）共用：标签只占文字宽，控件在剩余空间里等分收缩。
       用 .pc-row > 提升特异度，压过通用的 .pc-row > span{flex:1}（否则两个 span 各占一半、控件会撑破右边界） */
    .pc-row > .pc-triolab{flex:0 0 auto;font-weight:600;}
    .pc-row > .pc-trio{--pc-ctl-fs:var(--pc-fs-s1);--pc-ctl-px:4px;display:flex;gap:4px;flex:1 1 auto;min-width:0;}
    .pc-trio select.pc-fsel{flex:1 1 0;min-width:0;width:auto;max-width:none;}
    /* ctrlrow 可选列头（fd.head，如夺宝奇兵各场模式矩阵）：头行与数据行同构（标签格隐藏复刻等宽），
       列 span 等分居中，字号/色同 infogrid 列头口径；margin 收紧贴住数据行 */
    .pc-crihead{margin:2px 0 0;}
    .pc-crihead .pc-trio > span{flex:1 1 0;min-width:0;font-size:var(--pc-fs-s2);color:var(--pc-value);text-align:center;}
    /* ctrlrow 里的只读格（.pc-fval）：同样等分收缩，靠右对齐与其他只读值一致。
       必须写在下方 .pc-fval 之后：两条同为 (0-2-1) 特异度，靠源码顺序决胜，否则 .pc-fval 的 flex:0 0 auto 会赢 */
    .pc-fval{font-variant-numeric:tabular-nums;color:var(--pc-value);opacity:.9;flex:0 0 auto;
      text-align:right;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .pc-trio span.pc-ftri{flex:1 1 0;min-width:0;width:auto;text-align:right;}
    @media (max-width:560px){
      .pc-row.pc-crstack{flex-direction:column;align-items:stretch;gap:4px;}
      .pc-row.pc-crstack > .pc-trio{width:100%;}
    }
    /* 只读 text 字段的多行变体（fd.multiline，如次元矿洞今日进度）：标签在上、值整行，pre-line 保留换行不截断 */
    .pc-rowcol{flex-direction:column;align-items:flex-start;gap:2px;}
    .pc-fvalml{white-space:pre-line;overflow:visible;text-overflow:clip;text-align:left;flex:0 0 auto;width:100%;line-height:1.6;}
    /* 只读 text 的「同行多行」变体（fd.multiline + fd.inline）：标签与值同行，值靠右 pre-line 换行，顶对齐使首行与标签齐平 */
    .pc-rowtop{align-items:flex-start;}
    .pc-fvalhl{white-space:pre-line;text-align:right;overflow:visible;text-overflow:clip;line-height:1.6;}
    /* 区间规则字段（type:'ranges'，如联盟机甲按召唤所需碎片数分段配代捐枚数）：
       行可动态增删，因此交互走事件委托（见 wirePanel），不能逐个绑控件。
       行的视觉语法就是区间记法「[ 0 ~ 300 ) → 3」；列头与数据行共用同一套格子模板，所以括号类占位符在列头里只是隐藏而非删掉 */
    .pc-rng{display:flex;flex-direction:column;gap:4px;width:100%;margin:2px 0 6px;}
    .pc-rngtop{display:flex;align-items:center;justify-content:space-between;gap:8px;}
    .pc-rngtitle{font-size:var(--pc-fs-s1);opacity:.9;font-weight:600;}
    /* 中文小字下限 11px：再小就没有 hinting，在深色底上会发灰发虚；弱化靠颜色而不是缩字号 */
    .pc-rnghint{font-size:var(--pc-fs-s2);opacity:.62;line-height:1.5;}
    /* 读屏专用播报区（srAnnounce 惰性挂在 .pc-panel 尾）：视觉隐藏但保留在无障碍树 */
    .pc-sr-live{position:absolute;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap;}
    .pc-rngrow{display:flex;align-items:center;gap:4px;}
    /* 列宽用 flex 均分而非固定 px：卡片内容区只有两百多 px，固定宽会把行撑到面板外 */
    .pc-rngrow input[type=number]{--pc-ctl-px:4px;flex:1 1 0;width:auto;text-align:right;}
    /* 括号 / 波浪号 / 箭头：不参与伸缩，也不给数字框抢宽 */
    .pc-rngop{flex:0 0 auto;min-width:7px;text-align:center;font-size:var(--pc-fs-s1);opacity:.7;}
    .pc-rnghead .pc-rngop{visibility:hidden;}
    .pc-rnglbl{flex:1 1 0;min-width:0;font-size:var(--pc-fs-s2);opacity:.72;text-align:center;letter-spacing:.2px;}
    .pc-rngdelcol{flex:0 0 18px;}
    .pc-rngdel{flex:0 0 18px;width:18px;height:22px;padding:0;border:none;background:transparent;
      color:var(--pc-red);font:inherit;font-size:var(--pc-fs-l1);line-height:22px;cursor:pointer;}
    @media (hover:hover){.pc-rngdel:hover{color:var(--pc-red-strong);}}
    /* 多选开关组字段（type:'multiopts'，次元矿洞矿种）：标题行（左标题 + 右全选/清空）+ 下方紧凑网格。
       网格用 auto-fill 小盒，窄卡片下一行排几个自适应；选项由配置表运行时枚举，数量不定。 */
    .pc-mopts{display:flex;flex-direction:column;gap:4px;width:100%;margin:2px 0 6px;}
    .pc-mopstop{display:flex;align-items:center;justify-content:space-between;gap:8px;}
    .pc-mopttitle{font-size:var(--pc-fs-s1);opacity:.9;font-weight:600;}
    .pc-moptacts{display:flex;align-items:center;gap:6px;flex:0 0 auto;}
    /* 已选/上限计数（fd.maxSelect）：与全选/清空同组靠右 */
    .pc-moptcount{font-size:var(--pc-fs-s2);opacity:.7;font-variant-numeric:tabular-nums;}
    .pc-moptall,.pc-moptnone{padding:2px 10px;border-radius:999px;cursor:pointer;font:inherit;font-size:var(--pc-fs-s2);line-height:1.35;
      border:1px solid rgba(var(--pc-w),.2);background:rgba(var(--pc-w),.055);color:var(--pc-soft);
      transition:background .12s,border-color .12s,color .12s;}
    @media (hover:hover){
      .pc-moptall:hover{background:rgba(94,179,232,.18);border-color:rgba(94,179,232,.5);color:var(--pc-title);}
      .pc-moptnone:hover{background:rgba(255,110,110,.14);border-color:rgba(255,110,110,.42);color:var(--pc-red);}
    }
    .pc-moptgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(72px,1fr));gap:4px 8px;width:100%;}
    .pc-mopt{display:flex;align-items:flex-start;gap:4px;font-size:var(--pc-fs-s1);min-width:0;cursor:pointer;line-height:1.3;}
    /* checkbox 左右外边距收窄到 2px（浏览器默认 4/3px 会白吃掉窄列宽度，间距统一交给 gap） */
    .pc-mopt input[type=checkbox]{width:14px;height:14px;cursor:pointer;flex:0 0 auto;margin:1px 2px 0;}
    /* 达勾选上限后的未选项（fd.maxSelect）：置灰不可点，与已选项拉开对比 */
    .pc-mopt.pc-moptdis{opacity:.42;cursor:default;}
    .pc-mopt input[type=checkbox]:disabled{cursor:default;}
    /* 选项名超列宽时换行完整显示，不截断（机甲/场地等长名）；anywhere 让 min-content 可收缩，窄列也能断行 */
    .pc-mopt span,.pc-mopt{white-space:normal;overflow-wrap:anywhere;}
    /* 短标签字段（fd.nowrap）：禁止折字，列宽不够时由 grid track 的 min-content 撑开列而不是把两字拆两行 */
    .pc-mopt.pc-moptnw{white-space:nowrap;overflow-wrap:normal;}
    /* 胶囊按钮默认档（multiopts 平铺选项统一形态）：固定 4 列等宽圆角按钮块，隐藏原生 checkbox（仍可键盘聚焦），选中蓝底 + ✓。
       fd.chips:false 退回勾选栅格；矩阵档（.pc-mmtx）不走这里 */
    .pc-moptgrid.pc-moptgridchips{grid-template-columns:repeat(auto-fit,minmax(72px,1fr));gap:6px;}
    .pc-mopt.pc-moptchip{display:block;position:relative;padding:0;line-height:1.25;}
    .pc-moptchip input[type=checkbox]{position:absolute;width:1px;height:1px;margin:0;opacity:0;pointer-events:none;}
    /* 胶囊名一律不折字（选择器带 .pc-mopt 才压得过上面的通用 nowrap 放宽规则） */
    .pc-mopt .pc-moptlbl{display:flex;align-items:center;justify-content:center;gap:3px;width:100%;box-sizing:border-box;
      min-height:30px;padding:4px 6px;border-radius:8px;border:1px solid rgba(var(--pc-w),.14);
      background:rgba(var(--pc-w),.045);color:var(--pc-soft);font-size:var(--pc-fs-s1);
      white-space:nowrap;overflow-wrap:normal;user-select:none;cursor:inherit;
      transition:background .12s,border-color .12s,color .12s,box-shadow .12s;}
    @media (hover:hover){.pc-moptchip input:not(:disabled) + .pc-moptlbl:hover{border-color:rgba(94,179,232,.5);
      background:rgba(94,179,232,.12);color:var(--pc-title);}}
    .pc-moptchip input:checked + .pc-moptlbl{border-color:rgba(120,180,255,.78);color:var(--pc-active-fg);font-weight:600;
      background:linear-gradient(180deg,rgba(86,158,255,.34),rgba(54,118,228,.24));
      box-shadow:inset 0 1px 0 rgba(var(--pc-w),.14),0 1px 5px rgba(12,40,90,.28);}
    .pc-moptchip input:checked + .pc-moptlbl::before{content:'✓';font-size:var(--pc-fs-s2);line-height:1;opacity:.9;}
    .pc-moptchip input:focus-visible + .pc-moptlbl{outline:2px solid rgba(150,205,255,.8);outline-offset:1px;}
    .pc-mopt.pc-moptchip.pc-moptdis{opacity:1;cursor:default;}
    .pc-moptchip input:disabled + .pc-moptlbl{opacity:.42;cursor:default;}
    /* 矩阵布局（fd.matrix）：原生 table，border-spacing:0 + 单侧边框避免双线，圆角生效 */
    table.pc-mmtx{width:100%;border-collapse:separate;border-spacing:0;font-size:max(11px,var(--pc-fs-s2));
      border:1px solid rgba(var(--pc-w),.15);border-radius:6px;overflow:hidden;}
    .pc-mmtx th,.pc-mmtx td{padding:5px 8px;text-align:center;
      border-right:1px solid rgba(var(--pc-w),.08);border-bottom:1px solid rgba(var(--pc-w),.08);}
    .pc-mmtx th:last-child,.pc-mmtx td:last-child{border-right:none;}
    .pc-mmtx tr:last-child td{border-bottom:none;}
    .pc-mmtx-corner{width:36px;}
    .pc-mmtx-col{font-weight:600;opacity:.85;}
    .pc-mmtx thead th{border-bottom:1px solid rgba(var(--pc-w),.13);}
    .pc-mmtx-row{font-weight:500;opacity:.85;white-space:nowrap;}
    .pc-mmtx-cell .pc-mopt{justify-content:center;}
    .pc-mmtx-sel{--pc-ctl-fs:max(11px,var(--pc-fs-s2));--pc-ctl-px:4px;--pc-ctl-border:rgba(var(--pc-w),.2);--pc-ctl-fg:var(--pc-title);width:100%;max-width:80px;}
    /* 窄屏（≤430px）矩阵 4 列（行标签 + 3 兵种）宽度紧：收表头/格子内边距并把选择框内边距压薄，
       320 实测「普通维修」4 字 + 下拉箭头完整显示不被裁 */
    @media (max-width:430px){
      .pc-mmtx th,.pc-mmtx td{padding:4px 2px;}
      .pc-mmtx-corner{width:24px;}
      .pc-mmtx-sel{--pc-ctl-px:1px;}
    }
    .pc-rngadd{flex:0 0 auto;width:22px;height:20px;padding:0;border-radius:6px;cursor:pointer;
      border:1px dashed rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-l1);line-height:18px;}
    @media (hover:hover){.pc-rngadd:hover{background:rgba(var(--pc-w),.1);}}
    /* 字段分组小标题（如联盟集结按目标分段）：字阶层级 卡片标题 l1 → 分组标题 base → 字段行 s1 → 说明 s2，
       标题不再小于其管辖的正文（头小身大）；字距用 em 随字号刻度同步收敛 */
    .pc-fsec{margin:10px 0 2px;padding-top:8px;border-top:1px dashed rgba(var(--pc-w),.14);
      font-size:var(--pc-fs);font-weight:600;color:var(--pc-title);letter-spacing:.04em;}
    .pc-fsec:first-child{margin-top:2px;}
    .pc-fsec:first-child:not(.pc-fsectoggle){padding-top:0;border-top:none;}
    /* 可折叠子分组（如卡车拦截「拦截判定」默认收起）：标题行带箭头可点展开/收起，箭头随开合旋转。
       头体融合成一张卡：卡头描边+高一档底色（.10 vs 体 .035），展开时底角收平、头下沿即头体分隔线，
       体去顶边框与之无缝相接；收起时回到完整圆角条。边界用描边不用阴影（结构边界归边框管） */
    .pc-fsectoggle{display:flex;align-items:center;gap:6px;cursor:pointer;user-select:none;
      appearance:none;-webkit-appearance:none;width:100%;text-align:left;font-family:inherit;color:inherit;box-sizing:border-box;
      padding:7px 10px;border:1px solid rgba(var(--pc-w),.10);border-radius:10px;background:rgba(var(--pc-w),.10);}
    .pc-fsectoggle.open{border-bottom-left-radius:0;border-bottom-right-radius:0;}
    @media (hover:hover){.pc-fsectoggle:hover{color:var(--pc-title);}}
    .pc-fsecchev{font-size:var(--pc-fs-s4);opacity:.6;}
    .pc-fsectoggle.open .pc-fsecchev{transform:rotate(90deg);}
    /* 折叠头计数摘要（fd.secSummary）：右对齐 muted 小字，收起状态也能看到「已用/总数」 */
    .pc-fsecsum{margin-left:auto;font-size:var(--pc-fs-s2);font-weight:400;color:var(--pc-muted);
      white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .pc-fsec-body{margin:0;padding:8px 10px;border:1px solid rgba(var(--pc-w),.10);border-top:none;
      border-radius:0 0 10px 10px;background:rgba(var(--pc-w),.035);}
    /* 纯说明横幅字段（type:'note'）：整行 muted 小字，配合其 section 标题切分相邻字段块 */
    .pc-fnote{font-size:var(--pc-fs-s2);line-height:1.5;color:var(--pc-muted);opacity:.9;margin:0 0 2px;padding:0 2px;}
    /* 折叠体内语义小标题（note+cls:'pc-fsubhead'，如窗内刷奖「命中/停止条件」）：与 .pc-fsec 分组标题同字阶，
       虚线上分隔沿用同一视觉语言；复合类压过 .pc-fnote 的 s2/muted（源码序在后也稳） */
    .pc-fnote.pc-fsubhead{margin:10px 0 2px;padding:8px 2px 0;border-top:1px dashed rgba(var(--pc-w),.14);
      font-size:var(--pc-fs);font-weight:600;color:var(--pc-title);letter-spacing:.04em;opacity:1;line-height:1.4;}
    /* 展开设置面板状态区：顶部淡色圆角块，每个状态数据独立一行（标签左/值右），不输出「状态/设置」标题；
       与设置区自然衔接（首行设置分组只留小间距）。标签不抢宽，值可换行避免 320/360 长文案被省略号截断 */
    .pc-statuszone{margin:2px 0 10px;padding:3px 10px;border-radius:10px;
      background:rgba(var(--pc-w),.035);border:1px solid rgba(var(--pc-w),.10);}
    .pc-statuszone[hidden]{display:none;}
    .pc-statusrow{display:flex;align-items:baseline;justify-content:space-between;gap:12px;padding:5px 1px;
      font-size:var(--pc-fs-s1);line-height:1.45;}
    .pc-statuszone > * + *{box-shadow:inset 0 1px 0 rgba(var(--pc-w),.055);}
    .pc-slabel{flex:1 1 auto;min-width:0;color:var(--pc-muted-2);overflow-wrap:anywhere;}
    .pc-statusrow .pc-sval{flex:0 1 auto;min-width:0;text-align:right;color:var(--pc-title);font-weight:600;
      font-variant-numeric:tabular-nums;overflow-wrap:anywhere;opacity:1;white-space:normal;overflow:visible;
      text-overflow:clip;line-height:inherit;}
    .pc-statusblock{display:block;}
    .pc-statusblock .pc-sval{display:block;margin-top:2px;text-align:left;font-weight:500;color:var(--pc-soft);
      white-space:pre-line;font-size:var(--pc-fs-s2);line-height:1.5;}
    .pc-statuszone > .pc-igraphbox,.pc-statuszone > .pc-fqsk{margin:0;padding:6px 1px 4px;}
    .pc-statuszone .pc-rngtitle{font-size:var(--pc-fs-s1);font-weight:400;color:var(--pc-muted-2);opacity:1;}
    .pc-statuszone .pc-igraph{margin:0;}
    .pc-statuszone .pc-rnghint{margin-top:4px;}
    .pc-statuszone > .pc-fqsk{gap:6px;}
    .pc-statuszone .pc-fqhead{padding:0;}
    .pc-sec-body > .pc-statuszone + .pc-fsec{margin-top:4px;}
    .pc-sec-body > .pc-statuszone + .pc-row{margin-top:10px;}
    /* 字段条件显隐（fd.showIf(cfg)）：行根打 data-dep 标记，由 refreshFieldVisibility 就地切 hidden、不重建 DOM。
       双属性选择器特异度高于 .pc-row/.pc-mopts 等作者类规则，故 hidden 能真生效（同 .pc-sec-body[hidden] 的写法原因）；
       分组小标题同理：其下字段全隐时一起收起，不留「光杆标题」 */
    [data-dep][hidden]{display:none;}
    .pc-fsec[data-sec][hidden]{display:none;}
    .pc-empty{opacity:.7;font-size:var(--pc-fs-s1);padding:4px 0;}
    /* 快捷键一览卡（方案 C：分组 + 键帽精修）：不复用 .pc-row（其 >span{flex:1} 会抢宽导致换行/错位）。
       行内负外边距 + padding 让 hover 高亮能铺到卡片内边沿；键帽立体（渐变+底边阴影）、键名列右对齐贴齐功能名、场景做小胶囊 */
    .pc-hkrow{display:flex;align-items:center;gap:10px;margin:0 -6px;padding:5px 6px;border-radius:6px;transition:background .12s;}
    @media (hover:hover){.pc-hkrow:hover{background:rgba(var(--pc-w),.06);}}
    .pc-hkrow .pc-hkk{flex:0 0 80px;text-align:right;}
    .pc-hkrow .pc-hkk kbd{display:inline-block;padding:2px 7px;border-radius:6px;font:inherit;font-size:var(--pc-fs-s1);white-space:nowrap;color:var(--pc-fg);
      background:linear-gradient(180deg,rgba(var(--pc-w),.18),rgba(var(--pc-w),.05));
      border:1px solid rgba(var(--pc-w),.24);border-bottom-width:2px;box-shadow:0 1px 0 rgba(0,0,0,.35);}
    .pc-hkrow .pc-hkl{flex:1 1 auto;min-width:0;}
    .pc-hkrow .pc-hkw{flex:0 0 auto;font-size:var(--pc-fs-s2);opacity:.7;text-align:right;background:rgba(var(--pc-w),.06);border-radius:10px;padding:1px 8px;}
    .pc-hkgrp{font-size:var(--pc-fs-s2);opacity:.7;letter-spacing:.5px;margin:8px 0 2px;padding:0 6px;}
    .pc-hkgrp:first-child{margin-top:2px;}
    .pc-btn{margin-top:10px;width:100%;padding:7px 0;border-radius:8px;cursor:pointer;
      border:1px solid rgba(var(--pc-w),.4);background:rgba(var(--pc-w),.08);color:var(--pc-fg);
      font:inherit;transition:background .15s;}
    @media (hover:hover){.pc-btn:hover{background:rgba(var(--pc-w),.16);}}
    /* 账号级破坏性动作（登出/换号）：危险色区分（红边 + 红字），与常规 .pc-btn 拉开 */
    .pc-btn-danger{border-color:rgba(255,95,65,.85);background:rgba(255,60,48,.16);color:var(--pc-red);}
    @media (hover:hover){.pc-btn-danger:hover{background:rgba(255,60,48,.28);}}
    /* 主操作按钮（内联二次确认的确认项）：蓝底白字；warn 变体用琥珀色，对应清除包/覆盖设置等破坏性确认 */
    .pc-btn-primary{border-color:#5f96e8;background:#3f7fd4;color:#fff;font-weight:600;}
    @media (hover:hover){.pc-btn-primary:hover{background:#4d8ee2;}}
    .pc-btn-primary[data-variant="warn"]{border-color:#c99a2e;background:#a87c1f;color:#fff;}
    @media (hover:hover){.pc-btn-primary[data-variant="warn"]:hover{background:#bb8c23;}}
    /* 采集规则字段（type:'minerules'，次元矿洞：每条=矿种下拉 + 等级下拉 + 星级下拉，可动态增删）。
       每条规则单行：盒子 flex:1 撑满整行（三个下拉依次横排），× 删除按钮留在最右与标题行的＋对齐，盒与×靠 row gap 拉开固定间隔。行可增删，交互走面板级事件委托（见 wirePanel）。 */
    .pc-mrule{display:flex;flex-direction:column;gap:6px;width:100%;margin:2px 0 6px;}
    .pc-mruletop{display:flex;align-items:center;justify-content:space-between;gap:8px;}
    .pc-mradd{flex:0 0 auto;width:22px;height:20px;padding:0;border-radius:6px;cursor:pointer;
      border:1px dashed rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-l1);line-height:18px;}
    @media (hover:hover){.pc-mradd:hover{background:rgba(var(--pc-w),.1);}}
    .pc-mrrow{display:flex;align-items:center;justify-content:space-between;gap:10px;}
    .pc-mrbox{display:flex;flex:1 1 auto;align-items:center;gap:9px;min-width:0;padding:6px 9px;
      border:1px solid rgba(var(--pc-w),.12);border-radius:8px;background:rgba(var(--pc-w),.03);}
    .pc-mrsel{--pc-ctl-px:5px;}
    .pc-mrtype{flex:0 1 auto;}
    .pc-mrlv{flex:0 0 auto;}
    /* 星级下拉：固定占一个 select 位（旧★点选「标签+5星」在窄卡里会把行撑爆） */
    .pc-mrstarsel{flex:0 0 auto;}
    .pc-mrdel{flex:0 0 auto;width:22px;height:24px;padding:0;border:none;background:transparent;
      color:var(--pc-red);font:inherit;font-size:var(--pc-fs-l3);line-height:24px;cursor:pointer;text-align:center;}
    @media (hover:hover){.pc-mrdel:hover{color:var(--pc-red-strong);}}
    /* 队列技能字段（type:'queueskills'，自动下田：逐预设分节，节内逐英雄 chip + 技能徽章链，只读）。
       英雄 chip=名字+等级角标；技能徽章=名称+等级角标，稀有度着色（稀=金 / 主动=蓝）；旧档无结构化
       items 时该英雄降级为一行文本。只读无事件，刷新走 feat 侧 UI_REFRESH{rebuild} 重绘本卡。 */
    .pc-fqsk{display:flex;flex-direction:column;gap:8px;width:100%;margin:2px 0 6px;}
    /* 收起头（默认收起 + 展开时才经 ctx.fd.get 懒读取，见 queueskills.js）：可点击行 + ▶ 旋转，同 .pc-fsectoggle 风格 */
    .pc-fqhead{display:flex;align-items:center;gap:6px;cursor:pointer;user-select:none;
      font-size:var(--pc-fs-s1);color:var(--pc-soft);padding:2px 0;}
    @media (hover:hover){.pc-fqhead:hover{color:var(--pc-title);}}
    .pc-fqchev{font-size:var(--pc-fs-s4);opacity:.6;}
    .pc-fqhead.open .pc-fqchev{transform:rotate(90deg);}
    .pc-fqheadtxt{font-weight:600;}
    .pc-fqsub{font-size:var(--pc-fs-s3);color:var(--pc-muted);font-weight:400;}
    .pc-fqgrp{display:flex;flex-direction:column;gap:4px;}
    .pc-fqsec{display:flex;align-items:center;gap:6px;font-size:var(--pc-fs-s1);color:var(--pc-muted);letter-spacing:.5px;}
    .pc-fqoff{font-size:var(--pc-fs-s2);color:var(--pc-muted);}
    .pc-fqrow{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0;}
    /* 英雄 chip：右侧竖线分隔英雄组与技能链（视觉分组；legacy 文本行同样生效） */
    .pc-fqhero{display:inline-flex;align-items:center;gap:4px;flex:0 0 auto;
      padding-right:7px;margin-right:3px;border-right:1px solid rgba(var(--pc-w),.16);}
    /* 技能徽章：图标即徽章本体（无边框；角标统一深底白字不着色，rare/plain/act 类仅作语义标记）；无图标回退 lv 文字 */
    .pc-fqskill{display:inline-flex;align-items:center;}
    .pc-fqsklv{font-size:var(--pc-fs-s3);color:var(--pc-soft);opacity:.85;}
    .pc-fqlegacy{font-size:var(--pc-fs-s2);color:var(--pc-muted);white-space:normal;}
    .pc-fqnone{font-size:var(--pc-fs-s2);color:var(--pc-muted);}
    /* 图标（三期）：英雄头像与技能图标统一 36px 无边框满铺（角标恒深底白字，星级/稀有度不着色，
       名字/编号 hover title 展示，不占版面）；data-iconload 占位由 queueskills assemble 钩子
       走 acl/hero-icon 补 dataURL，失败保持 hidden 露占位 */
    .pc-fqavwrap{position:relative;flex:0 0 auto;width:36px;height:36px;border-radius:6px;
      background:#fff;}
    .pc-fqav{position:absolute;inset:0;width:36px;height:36px;border-radius:6px;object-fit:cover;object-position:center;}
    .pc-fqav:not([hidden])+.pc-fqavph{display:none;}
    .pc-fqavph{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;
      border-radius:6px;background:rgba(216,222,240,.25);font-size:var(--pc-fs-l1);color:#2b3550;}
    /* 角标浮在图右下角上（无边框可占，right/bottom=2px 贴角） */
    .pc-fqlv{position:absolute;right:2px;bottom:2px;padding:0 3px;border-radius:999px;
      background:#1c2740;border:1px solid rgba(var(--pc-w),.4);font-size:var(--pc-fs-s4);font-weight:700;
      line-height:12px;color:#fff;box-shadow:0 1px 3px rgba(0,0,0,.5);}
    .pc-fqicowrap{position:relative;flex:0 0 auto;width:36px;height:36px;border-radius:6px;}
    .pc-fqico{position:absolute;inset:0;width:36px;height:36px;border-radius:6px;object-fit:cover;}
    .pc-fqicolv{position:absolute;right:2px;bottom:2px;padding:0 3px;border-radius:999px;
      background:#1c2740;border:1px solid rgba(var(--pc-w),.35);font-size:var(--pc-fs-s5);font-weight:700;
      line-height:11px;color:#fff;box-shadow:0 1px 3px rgba(0,0,0,.5);}
    /* 下田规则字段（type:'farmrules'，自动下田：每行=一个田位，行存在即生效）。
       每行单排五段：[战斗5▾] [金-油-田-雷▾] [遗-机-普▾] [☑技能] [×]——摘要单字缩略语 +「-」分隔（渲染口径见 farmrules.js），
       五段各有固定槽位，不再分「谁去/采什么」两级；宽度不够时整行才换行（降级档流内展开也靠 wrap 独占一行）。 */
    .pc-frule{display:flex;flex-direction:column;gap:6px;width:100%;margin:2px 0 6px;}
    .pc-fruletop{display:flex;align-items:center;justify-content:space-between;gap:8px;}
    .pc-frtopbtns{display:inline-flex;align-items:center;gap:6px;}
    /* 归还技能组2（动作型按钮，非数据行）：文案式，点击发 bus 全局事件由 feat 侧执行；
       面板不拿 feat 运行态（core/ui 不反查 feat），无快照/在借时点击在 feat 侧 log 后 no-op */
    .pc-frrestore{flex:0 0 auto;height:20px;padding:0 8px;border-radius:6px;cursor:pointer;
      border:1px dashed rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-s1);line-height:18px;}
    @media (hover:hover){.pc-frrestore:hover{background:rgba(var(--pc-w),.1);}}
    .pc-fradd{flex:0 0 auto;width:22px;height:20px;padding:0;border-radius:6px;cursor:pointer;
      border:1px dashed rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-l1);line-height:18px;}
    @media (hover:hover){.pc-fradd:hover{background:rgba(var(--pc-w),.1);}}
    .pc-frbox{display:flex;flex-direction:column;min-width:0;padding:6px 7px;
      border:1px solid rgba(var(--pc-w),.12);border-radius:8px;background:rgba(var(--pc-w),.03);}
    /* 行内五段单排：预设（定宽）/两个多选（等分剩余宽度）/技能/删除；
       wrap 只为降级档流内展开（.pc-frkinds.pc-open 占满整行）留出口 */
    .pc-frline{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap;}
    .pc-frline .pc-frdel{margin-left:auto;}
    /* 预设下拉按视口比例定宽（72~80px）：战斗8/采集16 连同原生下拉箭头都放得下，宽屏不抢家族宽度 */
    .pc-frsel{--pc-ctl-px:4px;flex:0 0 auto;width:clamp(72px,15vw,80px);}
    /* 采集技能装载位（v3）：行级布尔 checkbox，观感对齐 .pc-frkopt；独立 class 与 .pc-frkin 事件分流隔离。
       窄屏文案退成「技」（.pc-frskabbr），全称「技能」只留宽屏，详见下方窄屏覆盖块 */
    .pc-frskill{display:inline-flex;align-items:center;gap:4px;font-size:var(--pc-fs-s1);color:var(--pc-soft);cursor:pointer;white-space:nowrap;flex:0 0 auto;}
    .pc-frskabbr{display:none;}
    .pc-frskillin{width:13px;height:13px;margin:0;cursor:pointer;accent-color:#4a9eff;flex:0 0 auto;}
    /* 资源种类多选下拉（type:'farmrules'：遗迹/机械/普通）——按钮就是下拉触发器（观感对齐 .pc-frsel，只显示已选摘要），
       选项列表每项一个 checkbox。主路径（面板带 .pc-kindpop = 浏览器有 Popover API）：列表进 top layer 浮在按钮下方，
       不撑高卡片，也不被 .pc-panel/.pc-pane 的 overflow:auto、.pc-sec 的 overflow:hidden 和面板的 backdrop-filter 裁切
       （fixed 子元素会被这些困住）；位置由 farmrules.js mount 的 beforetoggle 按按钮 rect 写行内 style，
       开/关（popovertarget）与点外/Esc 收起（auto light dismiss）都交给浏览器。
       降级（老 Chrome 无 popover 属性）：同一条列表改走流内撑开，独占一行。全不勾 = 该行不下田。 */
    .pc-frkinds{display:inline-flex;flex-direction:column;align-items:flex-start;gap:3px;flex:0 1 auto;min-width:0;}
    /* 行内两个多选等分剩余宽度：整行被填满，摘要长短只影响省略号，不改控件宽度；
       展开中的 .pc-open 仍走整行撑开（降级档）或 popover 覆盖档（见下），不参与等分 */
    .pc-frline .pc-frkinds:not(.pc-open){flex:1 1 0;min-width:0;}
    .pc-frline .pc-frkbtn{width:100%;max-width:none;justify-content:space-between;}
    .pc-frkinds.pc-open{flex:1 0 100%;align-items:flex-start;}
    .pc-frkbtn{--pc-ctl-fs:var(--pc-fs-s1);display:inline-flex;align-items:center;justify-content:space-between;gap:5px;max-width:150px;
      cursor:pointer;appearance:none;-webkit-appearance:none;}
    @media (hover:hover){.pc-frkbtn:hover{border-color:rgba(74,158,255,.6);}}
    .pc-frksum{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    .pc-frkcaret{flex:0 0 auto;font-size:var(--pc-fs-s3);line-height:1;opacity:.7;}
    .pc-frkinds.pc-open .pc-frkcaret{transform:rotate(180deg);}
    .pc-frkpop{display:none;flex-wrap:wrap;align-items:center;gap:3px 14px;width:100%;padding:4px 7px;
      border:1px solid rgba(var(--pc-w),.4);border-radius:7px;background:rgba(var(--pc-w),.05);}
    .pc-frkinds.pc-open .pc-frkpop{display:flex;}
    /* popover 模式：收起时由 UA 的 :not(:popover-open) 隐藏，声明顺序要压过上面那条「展开才 flex」；
       .pc-kindpopfail = 流内撑开的防御性兜底档（主路径走 popovertarget 后不再主动置位），两类名不同时存在所以不冲突 */
    .pc-panel.pc-kindpop .pc-frkpop{display:none;}
    .pc-panel.pc-kindpop .pc-frkinds.pc-open{flex:1 1 0;}
    /* 行内两个多选不等分：种类按视口比例收窄（66~78px），余宽全给资源类型（金-油-田-雷），
       窄屏下三段随视口一起缩，不再出现「定宽控件把家族挤成一个点」；
       定宽同样不随摘要/展开态变化（避免开合浮层时整行位移）。
       pc-kindpop 前缀是把降级档排除在外：无 Popover 时展开仍要整行撑开列表。 */
    .pc-panel.pc-kindpop .pc-frline .pc-frkinds[data-grp="kind"]{flex:0 0 clamp(66px,14vw,78px);min-width:0;}
    .pc-panel.pc-kindpopfail .pc-frkinds.pc-open{flex:1 0 100%;}
    .pc-panel.pc-kindpopfail .pc-frkinds.pc-open .pc-frkpop{display:flex;}
    .pc-panel.pc-kindpop .pc-frkpop:popover-open{display:flex;flex-direction:column;align-items:stretch;gap:2px;
      width:max-content;max-width:240px;padding:5px 7px;border:1px solid rgba(var(--pc-w),.22);border-radius:8px;
      background:var(--pc-surf-pop);box-shadow:0 8px 22px rgba(0,0,0,.5);}
    .pc-frkopt{display:inline-flex;align-items:center;gap:5px;font-size:var(--pc-fs-s1);color:var(--pc-soft);cursor:pointer;white-space:nowrap;}
    .pc-frkoptdis{opacity:.35;cursor:not-allowed;}
    .pc-frkin{width:13px;height:13px;margin:0;cursor:pointer;accent-color:#4a9eff;flex:0 0 auto;}
    .pc-frkopt input[type=checkbox]:disabled{cursor:not-allowed;}
    .pc-frdel{flex:0 0 auto;width:22px;height:24px;padding:0;border:none;background:transparent;
      color:var(--pc-red);font:inherit;font-size:var(--pc-fs-l3);line-height:24px;cursor:pointer;text-align:center;}
    @media (hover:hover){.pc-frdel:hover{color:var(--pc-red-strong);}}
    /* 窄屏（≤430px 视口，面板贴边约 344px）：五段按比例收紧——两侧下拉只收内边距与间距、不动字号，
       技能位文案退成「技」，换来的宽度全给家族摘要，保证「金-油-田-雷」在 360 视口也是整串可见。 */
    @media (max-width:430px){
      .pc-frline{gap:3px;}
      .pc-frbox{padding:6px 5px;}
      .pc-frsel{--pc-ctl-px:2px;width:72px;}
      .pc-panel.pc-kindpop .pc-frline .pc-frkinds[data-grp="kind"]{flex:0 0 68px;}
      .pc-frline .pc-frkbtn{--pc-ctl-px:4px;gap:4px;}
      .pc-frskill{gap:3px;}
      .pc-frskfull{display:none;}
      .pc-frskabbr{display:inline;}
      .pc-frdel{width:18px;}
    }
    /* 320 档（WebView 下限）：行内只剩 ~240px，再压一档间距/内边距，预设收 2px、种类定宽收窄，
       余宽仍留给家族摘要，保证「采集15」与「金-油-田-雷」在 320 同时完整；popover 与降级两档同口径 */
    @media (max-width:340px){
      .pc-frline{gap:2px;}
      .pc-frbox{padding:6px 4px;}
      .pc-frsel{width:70px;}
      .pc-panel .pc-frline .pc-frkinds[data-grp="kind"],
      .pc-panel.pc-kindpop .pc-frline .pc-frkinds[data-grp="kind"]{flex:0 0 50px;}
      .pc-frline .pc-frkbtn{--pc-ctl-px:2px;gap:3px;}
      .pc-frskill{gap:2px;}
      .pc-frdel{width:16px;}
    }
    /* KVK 方舟争夺：方舟位置小地图（type:'kvkarkmap'）。
       只读投影：底图只有坐标网格（无位图，远端体单文件不带资源），点位为真实坐标百分比；
       圆点/自身标记可悬停看 title，但不绑点击（cursor 保持 default，无 hover 高亮反馈）。 */
    .pc-kvkmap{display:flex;flex-direction:column;gap:6px;width:100%;margin:2px 0 6px;}
    .kvk-maphead{display:flex;align-items:center;gap:8px;min-width:0;}
    .kvk-maphead .pc-rngtitle{flex:0 0 auto;}
    .kvk-mcount{flex:1 1 auto;min-width:0;font-size:var(--pc-fs-s2);color:var(--pc-muted-2);font-variant-numeric:tabular-nums;
      white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .kvk-mtoggle{flex:0 0 auto;display:flex;align-items:center;justify-content:center;
      width:24px;height:24px;padding:0;border:none;border-radius:6px;background:transparent;
      color:var(--pc-title);font:inherit;font-size:var(--pc-fs-l2);line-height:1;cursor:pointer;}
    @media (hover:hover){.kvk-mtoggle:hover{background:rgba(var(--pc-w),.12);}}
    .kvk-mapwrap{position:relative;width:100%;margin:0 auto;border:1px solid rgba(var(--pc-w),.16);border-radius:8px;overflow:hidden;
      background:
        repeating-linear-gradient(to right,rgba(120,170,255,.13) 0 1px,transparent 1px 25%),
        repeating-linear-gradient(to bottom,rgba(120,170,255,.13) 0 1px,transparent 1px 25%),
        #0b121c;}
    /* aspect-ratio 要 Chromium 88+：老内核上属性被整条丢弃、容器会塌成 0 高，
       用 padding 撑高兜底（子元素全是绝对定位，padding 盒即定位盒，不影响点位投影） */
    @supports not (aspect-ratio:1){.kvk-mapwrap{height:0;padding-bottom:var(--kvk-pad,56.25%);}}
    /* 底图 = 运行期取到的游戏 HUD 小地图贴图：满铺拉伸到 worldPx 比例（与点位投影同源），
       未取到时 img 无 src 不占位，露出上面的坐标网格兜底 */
    .kvk-mapbg{position:absolute;inset:0;z-index:1;width:100%;height:100%;object-fit:fill;
      pointer-events:none;user-select:none;-webkit-user-drag:none;}
    .kvk-arkdot{position:absolute;z-index:2;width:24px;height:24px;transform:translate(-50%,-50%);border-radius:50%;
      border:1px solid rgba(210,232,255,.6);background:rgba(18,28,42,.88);color:#dbeaff;
      font-size:var(--pc-fs-s2);font-weight:700;line-height:22px;text-align:center;
      cursor:default;user-select:none;box-shadow:0 2px 8px rgba(0,0,0,.45);}
    .kvk-arkdot.is-on{border-color:#9fd4ff;background:#3f7fd4;color:#fff;
      box-shadow:0 0 0 2px rgba(120,190,255,.35),0 2px 10px rgba(0,0,0,.5);}
    .kvk-memk{position:absolute;z-index:3;width:10px;height:10px;transform:translate(-50%,-50%) rotate(45deg);border-radius:2px;
      background:#35e0c2;border:1.5px solid #eafff9;pointer-events:none;cursor:default;
      box-shadow:0 0 0 2px rgba(53,224,194,.22),0 2px 6px rgba(0,0,0,.5);}
    .kvk-mlegend{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;font-size:var(--pc-fs-s2);
      color:var(--pc-muted-2);line-height:1.5;min-width:0;}
    .kvk-mlegend > span{display:inline-flex;align-items:center;gap:4px;white-space:nowrap;}
    .kvk-mlegend b{color:var(--pc-title);font-weight:600;font-variant-numeric:tabular-nums;}
    .kvk-mlg-dot{display:inline-block;flex:0 0 auto;width:10px;height:10px;border-radius:50%;
      border:1px solid rgba(210,232,255,.6);background:rgba(18,28,42,.88);}
    .kvk-mlg-dot.is-on{background:#3f7fd4;border-color:#9fd4ff;}
    .kvk-mlg-self{display:inline-block;flex:0 0 auto;width:8px;height:8px;transform:rotate(45deg);border-radius:2px;
      background:#35e0c2;border:1px solid #eafff9;}
    .kvk-mcap{font-size:var(--pc-fs-s2);opacity:.62;line-height:1.5;}
    @media (max-width:430px){
      .kvk-arkdot{width:22px;height:22px;line-height:20px;}
    }
    @media (max-width:340px){
      .kvk-arkdot{width:20px;height:20px;line-height:18px;font-size:var(--pc-fs-s3);}
      .kvk-memk{width:9px;height:9px;}
    }
    /* 下田时段字段（type:'timeranges'，自动下田：每行=一个时段，原生 time 选时:分，× 删除，行存在即生效）。
       骨架同 minerules/ranges，行盒单行：[起始 ~ 结束 ×]；交互走面板级事件委托（见 wirePanel）。 */
    .pc-trule{display:flex;flex-direction:column;gap:6px;width:100%;margin:2px 0 6px;}
    .pc-trtop{display:flex;align-items:center;justify-content:space-between;gap:8px;}
    .pc-tradd{flex:0 0 auto;width:22px;height:20px;padding:0;border-radius:6px;cursor:pointer;
      border:1px dashed rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-l1);line-height:18px;}
    @media (hover:hover){.pc-tradd:hover{background:rgba(var(--pc-w),.1);}}
    .pc-trow{display:flex;align-items:center;gap:8px;}
    .pc-tinp{flex:0 1 auto;}
    .pc-tdash{flex:0 0 auto;opacity:.7;font-size:var(--pc-fs-s1);}
    .pc-tdel{flex:0 0 auto;width:22px;height:24px;padding:0;border:none;background:transparent;
      color:var(--pc-red);font:inherit;font-size:var(--pc-fs-l3);line-height:24px;cursor:pointer;text-align:center;}
    @media (hover:hover){.pc-tdel:hover{color:var(--pc-red-strong);}}
    /* 扫描时段字段（type:'scansched'，卡车争夺：默认/全天固定/自定义三策略）。
       时段行单行：[起 ~ 止 ▶ 间隔 秒 ×]；time 输入等分剩余宽度、间隔定宽，窄屏隐藏日历按钮（仍可键盘/点击输入）。
       与下田时段的区别：多一列间隔与 ▶ 图标，行内不允许换行（360/320 视口也只占一行）。 */
    .pc-sch{display:flex;flex-direction:column;gap:6px;width:100%;margin:2px 0 6px;}
    .pc-sch-modes{display:flex;gap:6px;}
    .pc-sch-mode{flex:1 1 0;min-width:0;padding:4px 6px;border-radius:6px;cursor:pointer;font:inherit;
      font-size:var(--pc-fs-s1);border:1px solid rgba(var(--pc-w),.28);background:rgba(var(--pc-w),.05);color:var(--pc-active-fg);}
    .pc-sch-mode.active{border-color:rgba(74,158,255,.75);background:rgba(70,140,255,.24);color:#fff;font-weight:600;}
    @media (hover:hover){.pc-sch-mode:not(.active):hover{background:rgba(var(--pc-w),.1);}}
    .pc-sch-frow{display:flex;align-items:center;gap:6px;}
    .pc-sch-flab{font-size:var(--pc-fs-s1);opacity:.9;}
    .pc-sch-rows{display:flex;flex-direction:column;gap:4px;}
    .pc-sch-row{--pc-ctl-fs:var(--pc-fs-s1);--pc-ctl-px:4px;display:flex;align-items:center;gap:4px;flex-wrap:nowrap;min-width:0;}
    .pc-sch-row input[type=time]{flex:1 1 0;text-align:center;}
    .pc-sch-ico{flex:0 0 auto;font-size:var(--pc-fs-s2);line-height:1;color:var(--pc-value);}
    .pc-sch-iv{--pc-ctl-px:2px;flex:0 0 38px;width:38px;text-align:center;}
    .pc-sch-unit{flex:0 0 auto;font-size:var(--pc-fs-s2);opacity:.8;}
    .pc-sch-del{flex:0 0 auto;width:20px;height:24px;padding:0;border:none;background:transparent;
      color:var(--pc-red);font:inherit;font-size:var(--pc-fs-l3);line-height:24px;cursor:pointer;text-align:center;}
    @media (hover:hover){.pc-sch-del:hover{color:var(--pc-red-strong);}}
    .pc-sch-add{align-self:flex-start;padding:3px 8px;border-radius:6px;cursor:pointer;font:inherit;
      font-size:var(--pc-fs-s1);border:1px dashed rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);}
    @media (hover:hover){.pc-sch-add:hover{background:rgba(var(--pc-w),.1);}}
    /* 全天扫描热力条（scansched 内）：0:00–24:00 按段间隔着色，暖色=高频、深蓝=低频、空底=不扫描；
       白竖线=当前时刻游标（mountTrackTicker 每 30s 一拍、面板展开瞬间补一拍；优先实时求值
       fd.track(c).nowSec，求值不可用才按渲染快照+时钟差外推，不带拖动）。
       色带由 .pc-sch-bar 上的单条 linear-gradient 画（段退化为透明热区），四档色变量兼作图例色源。 */
    .pc-sch-track{--pc-sch-hot:#ff5d5d;--pc-sch-warm:#f09a3e;--pc-sch-mid:#4da3e8;--pc-sch-low:#2b5f9e;
      display:flex;flex-direction:column;gap:3px;margin:8px 0 4px;}
    /* 1.5px 金框把整条轮廓锚定在同一高度（高饱和红/橙段不再显得比深蓝段「凸」）；
       金色框线同时压住夜色差异带来的视觉高低错觉；border-box 保证加框不改变 26px 总高。 */
    .pc-sch-bar{position:relative;height:26px;border-radius:5px;overflow:hidden;box-sizing:border-box;
      border:1.5px solid #e2be6e;background:rgba(var(--pc-w),.08);}
    .pc-sch-seg{position:absolute;top:0;bottom:0;min-width:2px;}
    .pc-sch-k.tone-hot{background:var(--pc-sch-hot);}
    .pc-sch-k.tone-warm{background:var(--pc-sch-warm);}
    .pc-sch-k.tone-mid{background:var(--pc-sch-mid);}
    .pc-sch-k.tone-low{background:var(--pc-sch-low);}
    /* 当前时刻游标：跟随主题前景色（深色=白线，浅色=深色线），保证两种底色上都可见 */
    .pc-sch-cur{position:absolute;top:-2px;bottom:-2px;width:2px;margin-left:-1px;border-radius:1px;
      background:var(--pc-fg);box-shadow:0 0 4px rgba(var(--pc-w),.9);}
    .pc-sch-axis{display:flex;justify-content:space-between;font-size:var(--pc-fs-s2);opacity:.55;
      font-variant-numeric:tabular-nums;}
    .pc-sch-legend{display:flex;flex-wrap:wrap;gap:2px 8px;font-size:var(--pc-fs-s2);opacity:.75;}
    .pc-sch-lgi{display:inline-flex;align-items:center;gap:3px;}
    .pc-sch-k{width:8px;height:8px;border-radius:2px;flex:0 0 auto;box-sizing:border-box;}
    .pc-sch-k.tone-none{background:rgba(var(--pc-w),.06);border:1px solid rgba(var(--pc-w),.4);}
    /* 窄屏（≤430px 视口，字段区约 250~290px）：时段行再收一档，时间控件隐藏日历按钮把宽度让给时分本身 */
    @media (max-width:430px){
      .pc-sch-row{gap:3px;--pc-ctl-px:2px;}
      .pc-sch-row input[type=time]::-webkit-calendar-picker-indicator{display:none;}
      .pc-sch-iv{flex:0 0 34px;width:34px;}
      .pc-sch-del{width:18px;font-size:var(--pc-fs-l1);}
    }
    /* 怪物清单字段（type:'huntlist'，自动打野）：固定行（每种怪一行）的表格，列头与数据行共用同一 grid 模板逐列对齐。
       列：怪物 | 方式 | 数量 | 已打 | ⚙等级 | 参与☑。行不可增删，交互走面板级事件委托（见 wirePanel）。
       后四列按视口比例定宽（clamp：320 视口下限 54/42/34，宽屏上限 72/54/44），齿轮/勾选固定 24/22px；
       行内间距同步收窄，怪名列吃剩余宽度——三列曾写死 84/64/52，360 视口怪名只剩 ~26px，被截成「黑…」。 */
    .pc-hl{--pc-ctl-fs:var(--pc-fs-s1);--pc-ctl-px:2px;display:flex;flex-direction:column;width:100%;margin:2px 0 6px;}
    .pc-hltop{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:2px;}
    .pc-hlrow{display:grid;grid-template-columns:minmax(0,1fr) clamp(52px,15vw,72px) clamp(40px,11.5vw,54px) clamp(30px,9.5vw,44px) 24px 22px;
      align-items:center;gap:clamp(4px,1.25vw,8px);padding:6px 0;}
    .pc-hlhead{padding:2px 0 4px;border-bottom:1px solid rgba(var(--pc-w),.16);font-size:var(--pc-fs-s2);opacity:.62;}
    .pc-hlhead .pc-hlmode,.pc-hlhead .pc-hlcnt,.pc-hlhead .pc-hldone,.pc-hlhead .pc-hlon{text-align:center;}
    /* ctrlrow 表格式变体（fd.table，惧星集结）：与怪物清单同一套 .pc-hl/.pc-hlrow/.pc-hlhead 外观（表头小字 + 表头/表身分隔线，数据行无分隔线），
       列数由内联 grid-template-columns 决定（等分），故不沿用 .pc-hlrow 的 5 列固定模板 */
    .pc-cthd{text-align:center;}
    .pc-ct select.pc-hlmode{max-width:none;}
    .pc-ct .pc-hlstat{font-size:var(--pc-fs-s1);}
    .pc-hlname{display:flex;align-items:center;gap:5px;min-width:0;font-size:var(--pc-fs-s1);text-align:left;}
    .pc-hllabel{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    .pc-hln{width:100%;text-align:center;}
    .pc-hldone{font-size:var(--pc-fs-s2);text-align:center;color:var(--pc-value);font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;}
    /* 「已打」只读数据格：做成居中胶囊，与相邻的 方式/数量 输入框同高同列宽，避免无样式裸值把行拽得左挤右空 */
    .pc-hlstat{box-sizing:border-box;width:100%;min-width:0;padding:3px 2px;border-radius:5px;
      border:1px solid rgba(var(--pc-w),.09);background:rgba(158,203,255,.07);color:var(--pc-value);opacity:1;
      font-size:var(--pc-fs-s1);font-variant-numeric:tabular-nums;text-align:center;white-space:nowrap;overflow:hidden;}
    .pc-hlon{grid-column:6;width:15px;height:15px;margin:0;cursor:pointer;accent-color:#4aa3ff;justify-self:center;}
    /* 等级齿轮（第 5 列，不另占一行）：24px 命中区，当前区间只在 title/弹层里；自定义端点时转蓝表示已脱离系统默认区间。
       无等级入口的行（难民营）不渲染该格，勾选固定在末列不跟着左移。行距沿用 6px 上下内边距，不再叠加块间距。 */
    .pc-lvline{grid-column:5;display:flex;align-items:center;justify-content:center;min-width:0;padding:0;}
    .pc-lvbtn{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;
      border-radius:6px;border:1px solid rgba(var(--pc-w),.16);background:rgba(var(--pc-w),.04);color:var(--pc-muted);
      cursor:pointer;flex:none;}
    .pc-lvbtn svg{display:block;width:14px;height:14px;}
    @media (hover:hover){.pc-lvbtn:hover{border-color:rgba(120,180,255,.55);background:rgba(120,180,255,.10);color:var(--pc-value);}}
    .pc-lvbtn.pc-lvcustom{border-color:rgba(106,167,255,.55);background:rgba(63,127,212,.16);color:var(--pc-value);}
    /* 等级区间弹层：原生 dialog 进 top layer，避开面板/卡片的 overflow 裁切与 backdrop-filter；
       模态遮罩由 ::backdrop 画，点外/Esc 由浏览器收起（取消不落盘）。 */
    .pc-lvdlg{width:min(300px,calc(100vw - 28px));max-width:none;padding:0;margin:auto;border:0;background:transparent;color:inherit;font:inherit;}
    .pc-lvdlg::backdrop{background:rgba(6,8,12,.62);}
    .pc-lvbox{box-sizing:border-box;width:100%;background:var(--pc-surf-lv);border:1px solid rgba(var(--pc-w),.16);
      border-radius:12px;padding:12px 13px;box-shadow:0 14px 34px rgba(0,0,0,.55);color:var(--pc-fg);}
    .pc-lvttl{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 8px;margin-bottom:10px;min-width:0;}
    .pc-lvname{font-size:var(--pc-fs-l2);font-weight:600;white-space:nowrap;}
    .pc-lvsub{font-size:var(--pc-fs-s2);opacity:.5;margin-left:auto;min-width:0;}
    .pc-lvinputs{display:flex;align-items:center;gap:8px;}
    .pc-lvinputs .pc-hln{--pc-ctl-fs:var(--pc-fs-l2);--pc-ctl-px:4px;--pc-ctl-py:4px;width:68px;}
    .pc-lvinputs span{opacity:.45;}
    .pc-lvhint{font-size:var(--pc-fs-s2);opacity:.5;margin-top:7px;}
    .pc-lvnote{font-size:var(--pc-fs-s2);opacity:.4;margin-top:3px;}
    .pc-lvacts{display:flex;align-items:center;gap:8px;margin-top:14px;}
    .pc-lvacts .sp{flex:1;}
    .pc-lvacts button{height:28px;padding:0 12px;border-radius:7px;font:inherit;font-size:var(--pc-fs-s1);cursor:pointer;}
    .pc-lvreset{border:1px solid rgba(var(--pc-w),.18);background:transparent;color:var(--pc-muted);}
    .pc-lvcancel{border:1px solid rgba(var(--pc-w),.24);background:rgba(var(--pc-w),.07);color:var(--pc-fg);}
    .pc-lvok{border:1px solid #5f96e8;background:#3f7fd4;color:#fff;}
    /* 打野预设池字段（type:'presetpool'，自动打野）：动态增删的单选行，每行一枚下拉选战斗预设（1~8）+ × 移除，跨行去重。
       增删/改选整块重刷以重算其它行可选项，交互走面板级事件委托（见 wirePanel）。 */
    .pc-pp{display:flex;flex-direction:column;gap:4px;width:100%;margin:2px 0 6px;}
    .pc-pptop{display:flex;align-items:center;justify-content:space-between;gap:8px;}
    .pc-ppadd{flex:0 0 auto;width:22px;height:20px;padding:0;border-radius:6px;cursor:pointer;
      border:1px dashed rgba(var(--pc-w),.4);background:transparent;color:var(--pc-title);font:inherit;font-size:var(--pc-fs-l1);line-height:18px;}
    @media (hover:hover){.pc-ppadd:hover{background:rgba(var(--pc-w),.1);}}
    .pc-ppadd:disabled{opacity:.4;cursor:default;}
    .pc-pprow{display:flex;align-items:center;gap:6px;}
    .pc-ppslot{flex:0 0 auto;font-size:var(--pc-fs-s2);opacity:.75;font-variant-numeric:tabular-nums;}
    .pc-ppdel{flex:0 0 auto;width:22px;height:22px;padding:0;border:none;background:transparent;
      color:var(--pc-red);font:inherit;font-size:var(--pc-fs-l3);line-height:22px;cursor:pointer;text-align:center;}
    @media (hover:hover){.pc-ppdel:hover{color:var(--pc-red-strong);}}
    /* 下田清单/预设池下拉共用宽度约束（视觉已收口到统一控件规则） */
    select.pc-hlmode,.pc-ppsel{width:100%;}
    .pc-ppsel{flex:1 1 auto;}
    /* 2.5.8 最小命中区：把 <24px 的图标按钮（增/删档、删除行、＋添加）用居中伪元素扩到 24×24，
       视觉尺寸与占位不变（flex 基宽不动），扩出的 3px 落在行间 gap 内，不抢相邻目标 */
    .pc-rngdel,.pc-rngadd,.pc-udel,.pc-rgdel,.pc-ppdel,.pc-ulistadd,.pc-mradd,.pc-fradd,.pc-tradd,.pc-ppadd,.pc-mrdel,.pc-frdel,.pc-tdel,.pc-rmv,.pc-sch-del{position:relative;}
    .pc-rngdel::before,.pc-rngadd::before,.pc-udel::before,.pc-rgdel::before,.pc-ppdel::before,.pc-ulistadd::before,.pc-mradd::before,.pc-fradd::before,.pc-tradd::before,.pc-ppadd::before,.pc-mrdel::before,.pc-frdel::before,.pc-tdel::before,.pc-rmv::before,.pc-sch-del::before{content:'';position:absolute;left:50%;top:50%;width:24px;height:24px;transform:translate(-50%,-50%);}
    /* ── 升级通道（四层提示之三：图标角标 / 面板横幅 / 系统 tab 只读行；第四层欢迎页脚见 welcome.js）── */
    /* 图标右上角小圆点：只在「新版已下载待刷新」时存在；pointer-events:none 不抢图标点击，z-index 压在光晕之上 */
    .pc-badge{position:absolute;top:1px;right:1px;width:11px;height:11px;box-sizing:border-box;
      border-radius:50%;background:#3ddc84;border:2px solid rgba(12,16,22,.85);
      pointer-events:none;z-index:2;}
    /* 面板顶部横幅：tone=ready 绿（已就绪待刷新），tone=warn 黄（需人工介入：校验未过 / 版本已停用 / 壳有新版）
       窄面板下文字与按钮横排会互相挤压（文字被按钮挤成多行碎字），故固定两行：文字独占整行，按钮下一行靠右。 */
    .pc-upd{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px;margin:0 0 8px;padding:8px 10px;border-radius:8px;
      font-size:var(--pc-fs-s1);line-height:1.5;border:1px solid rgba(var(--pc-w),.16);background:rgba(var(--pc-w),.05);}
    .pc-upd-msg{flex:1 1 100%;min-width:0;}
    .pc-upd-acts{display:flex;flex-wrap:wrap;gap:6px;flex:0 0 auto;margin-left:auto;}
    .pc-upd-acts .pc-btn{margin-top:0;width:auto;padding:4px 10px;font-size:var(--pc-fs-s1);}
    .pc-upd[data-tone="ready"]{border-color:rgba(80,220,140,.45);background:rgba(60,200,120,.12);color:var(--pc-green-fg);}
    .pc-upd[data-tone="warn"]{border-color:rgba(255,170,80,.45);background:rgba(255,150,60,.13);color:var(--pc-warn-fg);}
    /* 系统 tab 升级区只读行：左标签定宽、右值单行省略（sha / 失败原因看 title）*/
    .pc-urow{display:flex;align-items:baseline;gap:12px;margin:6px 0;}
    .pc-ulab{flex:0 0 84px;font-size:var(--pc-fs-s1);opacity:.65;}
    .pc-uv{flex:1;min-width:0;font-size:var(--pc-fs-s1);font-variant-numeric:tabular-nums;
      overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    /* 更新说明：notes 是一整句话（可含换行），与只读值行的单行省略相反，这里允许换行展开 */
    .pc-unote{flex:1;min-width:0;font-size:var(--pc-fs-s1);line-height:1.5;opacity:.85;
      white-space:pre-wrap;word-break:break-word;}
    .pc-upd-btns{display:flex;gap:8px;flex-wrap:wrap;}
    .pc-upd-btns .pc-btn{margin-top:10px;width:auto;flex:1;padding:6px 0;}
        /* 壳更新是主操作：独占一整行置顶，检查/清除两个次要按钮留在下一行平分宽度 */
    .pc-upd-btns .pc-upd-shell{flex:1 1 100%;}
    /* 二次确认：更新刷新/清除仍在卡内原位展开；设置导入改为卡内 dialog 弹窗（见下 .pc-cfg-confirm），
       两者共用 .pc-inlineconfirm 的内容结构与提示条 */
    .pc-inlineconfirm{margin-top:10px;padding:10px 11px;border-radius:10px;
      border:1px solid rgba(var(--pc-w),.14);background:rgba(var(--pc-w),.03);}
    .pc-inlineq{margin:0 0 8px;font-size:var(--pc-fs-l2);font-weight:600;color:var(--pc-title);line-height:1.4;}
    .pc-inlineconfirm .pc-dlgver{margin-bottom:10px;}
    .pc-inlineconfirm .pc-dlgbanner:last-child{margin-bottom:0;}
    .pc-inlineconfirm .pc-inlineacts{margin-top:10px;}
    .pc-inlineconfirm .pc-inlineacts .pc-btn{margin-top:0;}
    /* 设置导入确认：原生 dialog 进 top layer（同等级区间弹层先例），模态遮罩由 ::backdrop 画，
       点外/Esc 由 wire.js 收起；内容盒沿用 .pc-inlineconfirm 但按浮窗规格抬高对比与投影 */
    .pc-cfg-confirm{width:min(320px,calc(100vw - 28px));max-width:none;padding:0;margin:auto;border:0;
      background:transparent;color:inherit;font:inherit;}
    .pc-cfg-confirm::backdrop{background:rgba(6,8,12,.62);}
    .pc-cfg-confirm .pc-inlineconfirm{margin-top:0;box-sizing:border-box;width:100%;
      border:1px solid rgba(var(--pc-w),.16);background:var(--pc-surf-lv);color:var(--pc-fg);
      border-radius:12px;padding:12px 13px;box-shadow:0 14px 34px rgba(0,0,0,.55);}
    /* 设置备份卡（沿用 .pc-upd-btns 的并排按钮）：说明行弱一点，状态行回显文件名与项数；
       文件名一串不短，word-break 保证窄面板里也能看完；失败态转红（与 .pc-btn-danger 同族色）*/
    .pc-cfg-hint{font-size:var(--pc-fs-s1);line-height:1.5;opacity:.65;}
    .pc-cfg-status{margin-top:8px;font-size:var(--pc-fs-s1);line-height:1.5;opacity:.85;word-break:break-all;}
    .pc-cfg-status:empty{display:none;}
    .pc-cfg-status[data-cfg-err="1"]{color:var(--pc-red);opacity:1;}
    .pc-cfg-status[data-cfg-ok="1"]{color:var(--pc-green-fg);opacity:1;}
    /* ── 内联确认区共用提示条/版本对照/文件行（更新刷新与设置导入卡内确认）── */
    .pc-dlgbanner{display:flex;align-items:flex-start;gap:8px;padding:9px 11px;border-radius:9px;margin:0 0 10px;
      border:1px solid rgba(var(--pc-w),.14);background:rgba(var(--pc-w),.04);}
    .pc-dlgbanner > svg{flex:0 0 auto;width:16px;height:16px;margin-top:2px;}
    .pc-dlgbanner b{display:block;font-weight:600;font-size:var(--pc-fs);}
    .pc-dlgbanner small{display:block;margin-top:1px;font-size:var(--pc-fs-s2);line-height:1.55;opacity:.88;}
    .pc-dlgbanner[data-tone="ready"]{border-color:rgba(80,220,140,.42);background:rgba(60,200,120,.12);color:var(--pc-green-fg);}
    .pc-dlgbanner[data-tone="warn"]{border-color:rgba(255,170,80,.42);background:rgba(255,150,60,.12);color:var(--pc-warn-fg);}
    .pc-dlgbanner[data-tone="danger"]{border-color:rgba(255,95,65,.48);background:rgba(255,60,48,.12);color:var(--pc-red);}
    .pc-dlgver{display:flex;align-items:center;justify-content:center;gap:16px;margin:0 0 12px;padding:12px 14px;
      border:1px solid rgba(var(--pc-w),.12);border-radius:10px;background:rgba(var(--pc-w),.03);}
    .pc-dlgver-item{display:flex;flex:1 1 0;flex-direction:column;align-items:center;gap:1px;min-width:0;}
    .pc-dlgver-item small{font-size:var(--pc-fs-s2);color:var(--pc-muted);}
    .pc-dlgver-item b{font-size:var(--pc-fs-l2);font-weight:600;color:var(--pc-title);font-variant-numeric:tabular-nums;}
    .pc-dlgver-arr{flex:0 0 auto;color:var(--pc-accent);font-size:var(--pc-fs-l3);line-height:1;}
    .pc-dlgfile{display:flex;align-items:center;gap:10px;margin:0 0 10px;padding:10px 11px;border-radius:10px;
      border:1px solid rgba(var(--pc-w),.12);background:rgba(var(--pc-w),.03);}
    .pc-dlgfile-ico{flex:0 0 auto;width:30px;height:30px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;
      color:var(--pc-accent);background:rgba(94,179,232,.12);border:1px solid rgba(94,179,232,.26);}
    .pc-dlgfile-ico svg{width:16px;height:16px;}
    .pc-dlgfile-main{flex:1 1 auto;min-width:0;}
    .pc-dlgfile-name{font-weight:600;font-size:var(--pc-fs);color:var(--pc-title);overflow-wrap:anywhere;}
    .pc-dlgfile-meta{margin-top:1px;font-size:var(--pc-fs-s2);color:var(--pc-muted);}
    /* 窄屏内联确认区：版本对照收窄 */
    @media (max-width:380px){
      .pc-dlgver{gap:8px;padding:10px 8px;}
    }
    /* ── 容器宽度档位（panel[data-size] 由 ResizeObserver 按面板实际宽度写入）──
       单一骨架在 570 设计宽下：xs <340、sm 340–430、md 431–480（顶部横滑 TAB，md 起显示计数）、
       lg ≥481（128px 左 TAB + 计数 + 单列组网格）。媒体查询 max-width:496px 作首次开面板前的兜底。 */
    .pc-panel[data-size="xs"] .pc-titlebar,.pc-panel[data-size="sm"] .pc-titlebar{gap:6px;padding:8px 10px;}
    .pc-panel[data-size="xs"] .pc-tb-tools{gap:4px;}
    .pc-panel[data-size="xs"] .pc-gem{padding:2px 7px;}
    .pc-panel[data-size="xs"] .pc-sub,.pc-panel[data-size="sm"] .pc-sub{display:none;}
    /* 窄档（xs/sm/md）：面板与 pane 隐藏滚动条并把槽位还给内容 */
    .pc-panel:is([data-size="xs"],[data-size="sm"],[data-size="md"]){scrollbar-width:none;scrollbar-gutter:auto;padding-right:14px;}
    .pc-panel:is([data-size="xs"],[data-size="sm"],[data-size="md"])::-webkit-scrollbar{display:none;}
    .pc-panel:is([data-size="xs"],[data-size="sm"],[data-size="md"]) .pc-titlebar{margin-right:-14px;}
    .pc-panel:is([data-size="xs"],[data-size="sm"],[data-size="md"]) .pc-pane{scrollbar-width:none;scrollbar-gutter:auto;}
    .pc-panel:is([data-size="xs"],[data-size="sm"],[data-size="md"]) .pc-pane::-webkit-scrollbar{display:none;}
    /* 窄档说明文字下限：xs/sm 下 s2 随基准掉到 10px 可读性差，抬到 ≥11px（与 s5/s4 的 max() 下限同款写法） */
    .pc-panel:is([data-size="xs"],[data-size="sm"]){--pc-fs-s2:max(11px, calc(var(--pc-fs) - 1px));}
    /* 窄档：TAB 条移到顶部单行横滑，内容 pane 独占整宽；两端小箭头提示还能滑 */
    .pc-panel:is([data-size="xs"],[data-size="sm"],[data-size="md"]) .pc-tabs{flex-direction:column;gap:6px;align-items:stretch;}
    .pc-panel:is([data-size="xs"],[data-size="sm"],[data-size="md"]) .pc-tabscroll{flex:0 0 auto;width:100%;min-width:0;}
    .pc-panel:is([data-size="xs"],[data-size="sm"],[data-size="md"]) .pc-tabbar{flex:0 0 auto;flex-direction:row;gap:4px;
      overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;overscroll-behavior-x:contain;scrollbar-width:none;
      border-right:none;border-bottom:1px solid rgba(var(--pc-w),.12);padding:0 0 5px;}
    .pc-panel:is([data-size="xs"],[data-size="sm"],[data-size="md"]) .pc-tabbar::-webkit-scrollbar{display:none;}
    .pc-panel:is([data-size="xs"],[data-size="sm"],[data-size="md"]) .pc-tab{flex:0 0 auto;width:auto;min-height:32px;white-space:nowrap;padding:4px 9px;gap:5px;}
    .pc-panel:is([data-size="xs"],[data-size="sm"],[data-size="md"]) .pc-tlabel{flex:0 0 auto;}
    .pc-panel:is([data-size="xs"],[data-size="sm"],[data-size="md"]) .pc-tabpanes{flex:1 1 auto;}
    .pc-panel:is([data-size="xs"],[data-size="sm"]) .pc-tcount{display:none;}
    .pc-panel:is([data-size="xs"],[data-size="sm"],[data-size="md"]) .pc-tabscroll::before,
    .pc-panel:is([data-size="xs"],[data-size="sm"],[data-size="md"]) .pc-tabscroll::after{content:'';position:absolute;top:calc(50% - 4px);
      width:7px;height:7px;margin-top:-5px;border-top:2px solid var(--pc-accent);border-right:2px solid var(--pc-accent);
      opacity:0;pointer-events:none;z-index:1;filter:drop-shadow(0 0 3px rgba(6,10,16,.95));}
    .pc-panel:is([data-size="xs"],[data-size="sm"],[data-size="md"]) .pc-tabscroll::before{left:-2px;transform:rotate(-135deg);}
    .pc-panel:is([data-size="xs"],[data-size="sm"],[data-size="md"]) .pc-tabscroll::after{right:-2px;transform:rotate(45deg);}
    .pc-panel:is([data-size="xs"],[data-size="sm"],[data-size="md"]) .pc-tabscroll.pc-more-l::before,
    .pc-panel:is([data-size="xs"],[data-size="sm"],[data-size="md"]) .pc-tabscroll.pc-more-r::after{opacity:.95;}
    /* 首次开面板前（尚未写入 data-size）的宽度兜底：与上述容器档位同口径（面板宽 = min(570, vw-16)） */
    @media (max-width:496px){
      .pc-tabs{flex-direction:column;gap:6px;align-items:stretch;}
      .pc-tabscroll{flex:0 0 auto;width:100%;min-width:0;}
      .pc-tabbar{flex:0 0 auto;flex-direction:row;gap:4px;overflow-x:auto;overflow-y:hidden;
        -webkit-overflow-scrolling:touch;overscroll-behavior-x:contain;scrollbar-width:none;
        border-right:none;border-bottom:1px solid rgba(var(--pc-w),.12);padding:0 0 5px;}
      .pc-tabbar::-webkit-scrollbar{display:none;}
      .pc-tab{flex:0 0 auto;width:auto;min-height:32px;white-space:nowrap;padding:4px 9px;gap:5px;}
      .pc-tlabel{flex:0 0 auto;}
      .pc-tabpanes{flex:1 1 auto;}
      .pc-tabscroll::before,.pc-tabscroll::after{content:'';position:absolute;top:calc(50% - 4px);
        width:7px;height:7px;margin-top:-5px;border-top:2px solid var(--pc-accent);border-right:2px solid var(--pc-accent);
        opacity:0;pointer-events:none;z-index:1;filter:drop-shadow(0 0 3px rgba(6,10,16,.95));}
      .pc-tabscroll::before{left:-2px;transform:rotate(-135deg);}
      .pc-tabscroll::after{right:-2px;transform:rotate(45deg);}
      .pc-tabscroll.pc-more-l::before,.pc-tabscroll.pc-more-r::after{opacity:.95;}
    }
    /* 横屏矮视口：给内容让出高度，pane 限高同步收紧 */
    @media (orientation:landscape) and (max-height:480px){
      .pc-titlebar{padding-top:6px;padding-bottom:6px;}
      .pc-panel .pc-pane{max-height:50vh;max-height:50dvh;}
    }
    /* 触控/窄屏交互增强（不改变字号，字号统一走 --pc-fs 刻度）：放大命中区、恢复触控手感 */
    @media (pointer:coarse),(max-width:560px){
      .pc-panel button,.pc-panel input,.pc-panel select,.pc-panel textarea,.pc-panel label{touch-action:manipulation;}
      /* 触控设备去掉背板毛玻璃：面板背后是逐帧重绘的游戏 WebGL 画面，backdrop-filter 每帧都要重算整块模糊，
         这笔开销只在合成器（主线程 rAF 看不出来），中低端机的 GPU 直接体现在掉帧与发热。去掉模糊后
         .86 的底色没有模糊兜底，亮色游戏画面会清晰透进面板（实证：至尊月卡促销图隔着面板一眼可读），
         故触控档把背板提到 .985——用「实底」换掉「磨砂」，仍是独立的一块面板。桌面端继续保留毛玻璃。 */
      .pc-panel{--pc-bg:rgba(18,22,30,.985);backdrop-filter:none;-webkit-backdrop-filter:none;}
      .pc-panel[data-theme="light"]{--pc-bg:rgba(246,248,252,.985);}
      /* 安卓 WebView 默认给可点元素刷一层灰色高亮，自绘控件点一下闪一片灰、像没点中；换成自己的状态反馈 */
      .pc-panel{-webkit-tap-highlight-color:transparent;}
      /* 主操作与窗格/页签类按钮加大到便于触控的尺寸；标题栏 24px 按钮保持紧凑但已有独立热区 */
      .pc-panel .pc-btn,.pc-panel .pc-dadd,.pc-panel .pc-daddgroup,
      .pc-panel .pc-dchip,.pc-panel .pc-dbtn,.pc-panel .pc-dback,
      .pc-panel .pc-sch-mode,.pc-panel .pc-sch-add,.pc-panel .pc-lvacts button{min-height:44px;}
      /* 动态列表行尾 ✎/🗑（2026-12-31 批次F）：视觉仍 20px 钮位 + 14px 图标、两者 6px 间距（PC 同款）。
         触控档放大热区到 27×36：竖向按 --pc-ctl-fs 外扩（行内最容易点空的是高度），横向只朝「远离对方」
         的一侧多扩 4px（✎ 往左、🗑 往右）——两键中线只差 26px，若两侧都外扩 8px 会重叠 10px，删除键
         把编辑的点击抢走，误删比点不到更糟。中线因此恒留 2px 死区，与 PC 的 24px/2px 同档。
         行高抬到热区高度，热区不外溢抢相邻行；.pc-sec-body 把 --pc-ctl-fs 压到 s1 档（≈12px），
         触控档先把它抬回 16px 基准再派生（禁止写死 px）。 */
      .pc-panel .pc-dlist-row,
      .pc-panel .pc-dlact,.pc-panel .pc-dlist-x,.pc-panel .pc-dlist-px,
      .pc-panel .pc-dlchip,.pc-panel .pc-dlfoot button{--pc-ctl-fs:max(16px,var(--pc-fs));}
      .pc-panel .pc-dlist-row{box-sizing:border-box;min-height:calc(var(--pc-ctl-fs) * 2.25);}
      /* inset 顺序 top right bottom left：右键的「远离侧」是右、左键的「远离侧」是左，别写反。 */
      .pc-panel .pc-dlact::before{inset:calc(var(--pc-ctl-fs) * -0.5) -2px calc(var(--pc-ctl-fs) * -0.5) -6px;}
      .pc-panel .pc-dlist-x::before{inset:calc(var(--pc-ctl-fs) * -0.5) -6px calc(var(--pc-ctl-fs) * -0.5) -2px;}
      /* 表单弹层里的胶囊/底栏钮/弹层关闭 ✕ 同样是拇指目标 */
      .pc-panel .pc-dlchip{min-height:calc(var(--pc-ctl-fs) * 2);padding:0 12px;}
      .pc-panel .pc-dlfoot button{min-height:calc(var(--pc-ctl-fs) * 2.25);}
      .pc-panel .pc-dlist-hd .pc-dlist-px{position:relative;}
      .pc-panel .pc-dlist-hd .pc-dlist-px::before{content:'';position:absolute;inset:calc(var(--pc-ctl-fs) * -0.55);}
    }
    /* ── 运行日志一级类别 / 聊天窗口 / 全局地图（菜单改版）外部宿主与卡片样式 ── */
    /* 宿主能力态（桌面/Android vs iOS 仅查看） */
    .pc-panel[data-host="desktop"] .ms-host-ios{display:none!important;}
    .pc-panel[data-host="ios"] .ms-host-desktop{display:none!important;}
    /* 日志设置：功能列表（日志等级 / 实时上报与端口），默认收起 */
    .pc-panel .ms-dashcard{border-color:rgba(94,179,232,.28);}
    .pc-panel .ms-dashcard > .pc-sec-head{background:rgba(94,179,232,.08);}
    @media (hover:hover){.pc-panel .ms-dashcard > .pc-sec-head:hover{background:rgba(94,179,232,.13);}}
    .pc-panel .ms-dashcard > .ms-dashbody{padding:8px 10px 10px;}
    .pc-panel .ms-dash-iosnote{background:rgba(240,195,82,.10);border:1px solid rgba(240,195,82,.28);
      color:var(--pc-warn-fg);border-radius:8px;padding:8px 10px;font-size:var(--pc-fs-s2);line-height:1.55;margin:0 0 8px;}
    .pc-panel .ms-dashfnlist{display:flex;flex-direction:column;gap:6px;}
    .pc-panel .ms-dashfn{display:flex;align-items:center;justify-content:space-between;gap:10px;
      padding:8px 10px;border:1px solid rgba(var(--pc-w),.10);border-radius:8px;background:rgba(var(--pc-w),.025);min-width:0;}
    .pc-panel .ms-dashfn.is-disabled{opacity:.5;}
    .pc-panel .ms-dashfn-main{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 auto;}
    .pc-panel .ms-dashfn-title{font-size:var(--pc-fs-s1);font-weight:600;color:var(--pc-title);line-height:1.35;}
    .pc-panel .ms-dashfn-hint{font-size:var(--pc-fs-s3);color:var(--pc-muted);line-height:1.4;overflow-wrap:anywhere;}
    .pc-panel .ms-dashfn-ctrl{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:flex-end;min-width:48px;max-width:100%;}
    .pc-panel .pc-dashlvl{max-width:100%;}
    .pc-panel .ms-dashfn-realtime{flex-direction:column;align-items:stretch;gap:6px;}
    .pc-panel .ms-dashfn-row{display:flex;align-items:center;justify-content:space-between;gap:10px;min-width:0;}
    .pc-panel .ms-portrow{display:flex;align-items:center;gap:8px;min-width:0;padding-top:6px;
      border-top:1px dashed rgba(var(--pc-w),.10);font-size:var(--pc-fs-s2);color:var(--pc-muted);}
    .pc-panel .ms-portrow > span,.pc-panel .ms-portrow > .pc-rlab{flex:1 1 auto;min-width:0;}
    .pc-panel .ms-portrow.is-disabled{opacity:.55;}
    .pc-panel .ms-portin{flex:0 0 auto;width:88px;text-align:right;}
    .pc-panel .ms-dashsec{display:flex;flex-direction:column;gap:6px;min-width:0;}
    .pc-panel .ms-dashsec + .ms-dashsec{margin-top:10px;padding-top:10px;border-top:1px dashed rgba(var(--pc-w),.14);}
    .pc-panel .ms-dashsec-title{font-size:var(--pc-fs-s2);font-weight:600;color:var(--pc-title);line-height:1.35;}
    .pc-panel .ms-dashsec-hint{font-size:var(--pc-fs-s3);color:var(--pc-muted);line-height:1.45;overflow-wrap:anywhere;}
    .pc-panel .ms-dashbeh{display:flex;flex-direction:column;min-width:0;}
    .pc-panel .ms-behclear{margin-top:2px;}
    .pc-panel .ms-behconfirm{padding:9px 10px;border-radius:8px;border:1px solid rgba(255,95,65,.35);
      background:rgba(255,60,48,.08);display:flex;flex-direction:column;gap:8px;min-width:0;}
    .pc-panel .ms-behconfirm[hidden]{display:none;}
    .pc-panel .ms-behconfirm-text{font-size:var(--pc-fs-s2);color:var(--pc-fg);line-height:1.45;overflow-wrap:anywhere;}
    .pc-panel .ms-behconfirm-acts{display:flex;gap:8px;min-width:0;}
    .pc-panel .ms-behconfirm-acts .pc-btn{margin-top:0;width:auto;flex:1 1 0;padding:6px 0;}
    .pc-panel .ms-runlogbox{padding:0;}
    .pc-panel .ms-mapnote{margin-top:8px!important;}
    .pc-panel .pc-fbtn.is-armed{border-color:rgba(255,95,65,.85);background:rgba(255,60,48,.16);color:var(--pc-red);}
    /* 聊天窗口：快捷切换栏多选下拉（流内展开，避免被卡片 overflow-x 裁剪） */
    .pc-panel .ms-mselrow{align-items:flex-start;flex-wrap:wrap;row-gap:4px;}
    .pc-panel .ms-mselrow > span:first-child{flex:0 0 auto;padding-top:3px;}
    .pc-panel .ms-mselrow > .pc-msel{flex:0 0 112px;width:112px;max-width:112px;min-width:0;margin-left:auto;}
    .pc-panel .ms-chatcard .pc-row select.ms-chatsel{flex:0 0 112px;width:112px;min-width:0;max-width:112px;margin-left:auto;}
    .pc-panel .pc-msel{position:relative;box-sizing:border-box;}
    .pc-panel .pc-msel-btn{width:100%;display:flex;align-items:center;gap:4px;cursor:pointer;text-align:left;
      appearance:none;-webkit-appearance:none;}
    .pc-panel .pc-msel-sum{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    .pc-panel .pc-msel-caret{flex:0 0 auto;font-size:var(--pc-fs-s3);opacity:.7;}
    .pc-panel .pc-msel[data-open="1"] .pc-msel-caret{transform:rotate(180deg);}
    .pc-panel .pc-msel-panel{margin-top:4px;padding:5px 7px;border:1px solid rgba(var(--pc-w),.22);border-radius:7px;
      background:var(--pc-surf-sel);display:flex;flex-direction:column;gap:3px;box-shadow:0 4px 12px rgba(0,0,0,.28);}
    .pc-panel .pc-msel-panel[hidden]{display:none!important;}
    .pc-panel .pc-msel-opt{display:flex;align-items:center;gap:6px;font-size:var(--pc-fs-s1);line-height:1.45;cursor:pointer;white-space:nowrap;}
    .pc-panel .pc-msel-opt input[type=checkbox]{width:14px;height:14px;margin:0;cursor:pointer;accent-color:#4aa3ff;flex:0 0 auto;}
    /* 多选面板选项的触控放大须写在基础规则之后，否则会被同特异度基础规则覆盖 */
    @media (pointer:coarse),(max-width:560px){
      .pc-panel .pc-msel-opt{min-height:34px;}
      .pc-panel .pc-msel-opt input[type=checkbox]{width:18px;height:18px;}
    }
  `;
