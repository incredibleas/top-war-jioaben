---
name: blessing-drop-hotspot
description: 分析 Top War / pocketcc 泰坦祝福与芯片祝福落点分布并生成热力分布图（data.json + 单文件 hotspot.html + 全页 hotspot.png）。当用户要求分析某 UID 当日泰坦祝福/芯片祝福落点、热点分布、热力图、裁剪地图范围，或需要从录制解析 13226、10018、901 并叠加 10919 盟聊领取祝福之匙/开箱出顶级催化剂时间段时使用。
---

# 祝福落点热力分布图

把录制里的泰坦祝福（`13226`）或芯片祝福（`10018` pointType 259 + `901` 快照）落点聚合为裁剪区热力图，并输出 `data.json`、`hotspot.html`、`hotspot.png`。录制目录默认 `C:\opt\pocketcc-dashcam\store`，**只读分析**，不修改 store，不使用仓库里的旧快照。

## 工作流

1. **确认参数**
   - UID、日期（默认今天，UTC+8）、活动类型 `--kind titan|chip`。
   - 尽量确认玩家名 `--name`（泰坦盟聊“本人”标记依赖它）、联盟名 `--alliance`、联盟 ID `--alliance-id`、区服 `--server`、主城 `--city x,y`。`--server` 省略时脚本会从 `901/10018` 的 `k` 推断；主城缺失时以裁剪中心作为参考点并在脚注标注。
   - 先读 [references/protocols.md](references/protocols.md) 核对字段与口径，尤其是：芯片 `10018` 是视口增量、必须与 `901` 快照合并去重，且不等于全域空投；`10919 equip_wish_26/27` 只用于泰坦。
   - 默认输出目录：`./artifacts/<kind>-hotspot-<uid>-<yyyymmdd>/`，用户指定则用 `--out`。

2. **构建数据与页面**
   - 泰坦（默认 `--chat auto` 会解析 10919 盟聊）：
     `python skills/blessing-drop-hotspot/scripts/build_hotspot.py --kind titan --uid <UID> --date <YYYY-MM-DD> --name "<玩家名>" --alliance "<联盟名>" --alliance-id <aid> --server <服> --city x,y --crop minX,maxX,minY,maxY --out "<out>"`
   - 芯片：
     `python skills/blessing-drop-hotspot/scripts/build_hotspot.py --kind chip --uid <UID> --date <YYYY-MM-DD> --name "<玩家名>" --alliance "<联盟名>" --alliance-id <aid> --server <服> --city x,y --crop minX,maxX,minY,maxY --out "<out>"`
   - 裁剪：`--crop` 缺省为 `--city` ±40（`--radius` 可调）。目标是覆盖 ≥95% 落点（通常 ≥99%），主图外远点保留在右侧“全服定位/远点”与 JSON `outliers` 中说明；不要为了几个远点把主图拉成全服地图。
   - 日期文件名不匹配时使用 `--rec-dir <目录>` 或重复 `--rec-file <ndjson>`。脚本只读打开录制，不会写 store。
   - 全服地图尺寸默认 `--world 816,952`（4402 默认）；其他地图改这个参数。
   - 若芯片分支提示没有落点：说明录制窗口内没有可见的 pointType 259（`10018` 视口未扫到、901 快照也没有）；不要伪造或把 9605 城市宝箱混入落点。

3. **渲染 PNG 与自动校验**
   - `node skills/blessing-drop-hotspot/scripts/render_hotspot.cjs "<out>/hotspot.html" "<out>/hotspot.png" --width 1600`
   - 校验 JSON 必须满足：`ok: true`、`errors: []`、`metrics.overflow: []`、`metrics.unfilled: []`。`metrics.eventCardHidden`：芯片应为 `true`；泰坦有盟聊事件时应为 `false`。
   - 打开 PNG 目视检查：标题/KPI/地图/热点榜/全服定位/时段分布/footer 完整、无重叠截断；泰坦模式检查盟聊事件卡时间轴、本人金色标记与两列 chip 列表。
   - 脚本用 CDP `Page.captureScreenshot` 输出全页 PNG，避免 Chrome headless 相对路径写图 `拒绝访问 (0x5)` 的坑；手动截图时输出路径要用绝对 Windows 路径并覆盖 `scrollHeight`。

4. **汇报结果**
   - 汇报：落点总数与时间窗口（`window`）、裁剪范围与覆盖率、唯一坐标数、送礼/投放玩家数、单点最高热度、主城 30 单位内占比、TOP5 热点、远点（如有）、录制截止时间（`meta.cutoff`）。
   - 芯片模式必须注明“10018 为视口增量，10018+901 合并仅代表录制可见空投”。
   - 泰坦模式补充：10919 盟聊领取祝福之匙 / 开箱出顶级催化剂的条数、涉及玩家、本人条数、峰值时段；若录制内无 `5426` 本人请求也写明。
   - 时间口径：统一 UTC+8 展示；泰坦/901/10919 用录制接收 `ts`，芯片落点优先 `m.createTime`（毫秒），不要混用服务器秒与接收毫秒。
   - 交付文件链接：`data.json`、`hotspot.html`、`hotspot.png`。

## 参考与资源

- [references/protocols.md](references/protocols.md)：协议字段、10919 content 编码、芯片 259 结构、901 实体映射、KDE/裁剪参数与已知坑。
- `scripts/build_hotspot.py`：解析录制、聚合热点、生成 `data.json` 与 `hotspot.html`。
- `scripts/render_hotspot.cjs`：Chrome/CDP 全页截图与自动校验。
- `assets/hotspot-template.html`：单文件深色战术风页面模板（内嵌 `/*__DATA__*/` payload）。
