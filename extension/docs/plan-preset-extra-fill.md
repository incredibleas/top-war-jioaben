# 狂鲨军阵补位格（extraArmy / pos30）统一整改方案

> 状态：**已实施**（2026-12-23 完成批次 1–3 代码、测试、验证与文档；用户已逐条确认 §7 六项决策，并明确「补预设缺口而非真实空位」硬约束）。日期：2026-12-23。
> 配套界面预览：`extension/docs/mockups/war-dock/war-dock-preset-extra-preview.html`
> 本地验证截图：`artifacts/war-dock-preset-extra/`（未入库，15 张齐全）

## 0. 一句话结论

把「出征缺格补位」收敛为 `core/battle.js` 里唯一的服务：**校准（adjust）后统一补九宫格空缺与狂鲨补位格（pos30）**，选兵规则（等级上限 / 雷神准入 / 军种优先 / 战力序）全项目共用一份；`adjust()` 默认启用，语义不同处（auto-farm 占用探测、auto-defense 满编闸等）显式关闭。同时补齐在途兜底、降级口径、兵数统计与载荷字段的 5 处独立缺陷，并把战备坞的目标口径与两张卡片（信息卡 / 补员计划）对齐到补位格。

---

## 1. 问题清单

### 1.1 统一项（U）

| # | 现状 | 位置（实证） |
|---|---|---|
| U1 | 缺格补位只在 quick-attack 一处调用；其余约 20 处 `adjust().build()` 只校准不补位 | `quick-attack/index.js:2021`；`core/battle.js` `fillVacantCells` L416-526 |
| U2 | 补位只覆盖九宫格 `d.armyInfo` 的空缺格，**不覆盖补位格 pos30**；`presetFillRef` 只看 `d.armyInfo`，不含 `extraRaw` | `core/battle.js:346-357`、`L421-425`；`toBattlePos` 越界兜底 `30→31` 不能复用 |
| U3 | 选兵规则三套并存：① quick-attack = core `presetFillRef/collectFillCandidates`（当前预设军种最高级封顶 + 顶部雷神才准入）；② 战备坞机甲替换 = `collectCandidates` 静态挑首个有余额候选（不含 extraArmy）；③ 游戏一键补兵 `QuickArmyEnterBtn.onSupplementArmyClick` = 同兵种按「power×min(cap,count)」总战力最大，**无等级上限、仅排除机甲** | `core/battle.js:346-400`；`war-dock/preset/index.js:157-170`；`war-dock/preset/model.js:256-284`；逆向 `QuickArmyEnterBtn` |

### 1.2 独立缺陷（B）

| # | 缺陷 | 位置 |
|---|---|---|
| B1 | `build()` 排除在途时若本地兜底把 `formationV2` 置 0，**没清 `out.extraArmy`**（军阵已撤，补位兵仍随报文/载荷发出） | `core/battle.js:962-964` |
| B2 | `filterFallback` 降级路径无条件 `extraArmy: toExtraArmy(d.extraRaw)`：军阵在途/为 0 未清，未按 `remaining` 兵池扣减（可超发） | `core/battle.js:813-822` |
| B3 | 兵数统计漏补位格：`marchTroops` 只合计 `armyListNew`（auto-farm 机械田容量闸 `needTroops` 少算补位兵） | `auto-farm/index.js:331-336`、`L1029` |
| B4 | 6476 拦截 `buildTroop` 返回 `{heroList, armyPosList, formationV2}`，**漏 `extraArmyPos`**（游戏 `RealNBattleModel.getBattlePBDataTroop` 在 `replenishAttackers[30].length` 时带 `extraArmyPos:{pos:0,armyId,armyNum}`；同仓 `cq26/train:607-613`、`cq26/wl-beast:339-345` 已映射） | `truck-intercept/index.js:535-548` |
| B5 | 「空兵闸」只看 `armyListNew.length`：仅补位格有兵时会误判空；涉及 quick-attack、truck-intercept 及一批 `adjust` 派兵点（另见 §2.5） | `quick-attack/index.js:2059`、`truck-intercept/index.js:537`、`source-of-war/attack.js:697` 等 |

### 1.3 战备坞对齐项（C）

| # | 现状 | 位置 |
|---|---|---|
| C1 | `computePresetStatus` 无条件把 `preset.extraArmy` 计入目标/缺口；军阵换回非狂鲨或补位名额为 0 时预设里的旧补位配置不生效，但战备坞仍统计缺口 | `war-dock/preset/model.js:289-293` |
| C2 | `collectCandidates(raw)` 只从 `raw.armys` 推导 `presetFillRef`，漏 `raw.extraArmy`（机甲替换候选的等级上限/雷神门槛与 quick-attack 不一致） | `war-dock/preset/index.js:157-170` |
| C3 | `projectSlot` 只投 `cells`（九宫格），无补位格字段；`deficient` 项无「来源」标记 | `war-dock/preset/index.js:451-475`、`model.js:303-315` |
| C4 | 已核对无误、**不改**：`presetSeq`（extra 追加 pos 999）、`scoreMarch`/`assignMarches` 指纹含补位兵、行军账本 `ingestMarch` 不过滤补位兵、`ringView`/`metaText` 吃 `target/covered` 自然含补位格 | `model.js:35-43`、`mecha/index.js#ingestMarch` |

### 1.4 界面项（D，见 §4 与预览）

- **D1** 战斗预设信息卡：九宫格下方新增「补位格」行（已配置=单位胶囊；未配置=虚线占位；无容量=不显示）。
- **D2** 补员计划卡：缺口兵种行在兵种名后追加蓝色小标签「补位格 N」。

---

## 2. 统一方案：预设补位服务（core/battle.js）

### 2.1 概念边界

- **校准（adjust/recalc）**：每次 `build()` 把预设副本交游戏 `checkPreMarchExtraList` 重算实时每格可派数（已有）。
- **补位（autoFill）**：校准后某格被整格剔空（可派为 0 / 兵在外 / 战损 / 补位名额或补位兵不足）时，用统一候选规则从在营三军种补上——**本轮扩展为同时覆盖九宫格与 pos30 补位格**。
- **补员（战备坞补员计划）**：针对库存缺口走渠道（重伤治疗/训练/雷神特训/兵书等）补库存；和补位不是同一个动作，本轮不复用渠道引擎，只共享选兵参考与目标口径。
- **补位边界（硬约束）**：补的是「预设缺口」而非「当前空位」——只补预设里配了且 `num>0`、但本次重算后被整格剔空的格；预设未配置 / `num=0` 的九宫格空位**绝不补**（与现有 `fillVacantCells` 的 `vacant` 口径一致）。补位格 pos30 同一口径：还须 `extraRaw.num>0` 且 `extraCapacity>0`。信息卡虚线「补位格 · 未配置」只是提示，不触发补位、不计目标/缺口。数量口径不变：只处理整格归零，部分缺额按重算 live 值发满，不做同格混编凑数。

### 2.2 统一选兵规则（一份定义，两处复用）

1. `presetFillRef(d, branch)`（`battle.js:346-357`）：在现有遍历 `d.armyInfo` 之外，**追加 `d.extraRaw` 归一后的补位兵**作为参考项（同样受 `branch && s.type !== branch` 过滤）：
   - 本队军种内预设（含补位兵）最高级非机甲兵 = 候选等级上限 `maxLevel`；
   - 仅当该最高级是雷神（`tier==='thor'`）时 `allowThor=true`；
   - 无英雄（`branch=0`）按全部预设兵种（含补位兵）最高级，不设军种优先；
   - ARMY 表读不到 → 返回 `null`，回落旧口径（不补雷神、不封顶）。
2. `collectFillCandidates(branch, opts, excludeMarched)`（`battle.js:369-400`）：**不变**。只收 `Normal && CanBattle` 的三军种（101/201/301）、非机甲；`!allowThor` 排除雷神；`level>maxLevel` 排除；`excludeMarched` 时预筛可派额度 >0；排序：本军种优先 → level 降 → power 降 → armyId 降。
3. **补位格选兵**：`extraBranch` = 补位兵种 `spec.type`（查不到回退本队 `branch`）；`effExtra` 取 `presetFillRef(d, extraBranch)` 的 `level/allowThor`；候选链 `collectFillCandidates(extraBranch, effExtra, excludeMarched)`。
   - 等价于「先补原补位兵同军种（同等级上限内从高到低），没有再跨军种兜底」。
   - 与游戏一键补兵（同兵种总战力最大、无上限、无雷神门槛）的差异见待确认 3。
4. 战备坞 `collectCandidates(raw)` 改走同一参考：把 `raw.extraArmy` 追加进 `presetFillRef` 的 `armyInfo` 副本（`{armyId, num: armyNum, isMecha:false}`），与 quick-attack 一致。机甲替换仍保留现有静态挑选（P0），不再另立规则。

### 2.3 pos30 补位算法

新增内部归一 `parseExtraSpec(extra) → {armyId, num} | null`：兼容数组/对象、`ArmyId/Num` 与 `armyId/armyNum` 两种字段（`toExtraArmy` 语义保持不变）。

**触发条件（三层同时满足）**

1. 预设已配置补位兵：`parseExtraSpec(d.extraRaw)` 返回 `{armyId, num}`（`num>0`）。**不凭空补预设未配置的补位格**（待确认 2）。
2. 当前军阵有补位容量：`battlePreset.extraCapacity(entry.formationV2) > 0`（ACL 新增，见 §3/C1；首轮重算若把军阵名额打回 0 → 容量判 0，不尝试）。
3. 首轮重算后补位格仍空：`!entry.extraArmy || !(entry.extraArmy.armyNum > 0)`。

**执行顺序与步骤**（九宫格先、补位格最后，与游戏「entry 先 armyInfo 后 extraArmy」扣池顺序一致）

1. 现有九宫格空缺按 pos 升序逐格定案（完全沿用：重建 `entry.armyInfo`（含已定案格，`sort(pos)`）→ `recalc` → 查 live>0 → 冻结进 `assigned`；每格最多 `AUTO_FILL_MAX_TRIES=12` 次）。
2. 补位格（仅触发条件满足时）：
   - 重建 `entry.armyInfo`（`d.armyInfo` + `assigned`，已定案格冻结）；不改动已成功的九宫格结果；
   - 对候选 `ci = 0..min(cands.length, 12)-1`：设 `entry.extraArmy = { armyId: cands[ci].armyId, armyNum: extraSpec.num }` → `battlePreset.recalc(entry, checkMarch)`；
   - 成功判定：`entry.extraArmy && entry.extraArmy.armyId > 0 && (entry.extraArmy.armyNum | 0) > 0` → 记录定案并 break；否则试下一候选；
   - `recalc` 返回 `null`（能力缺失/抛错）→ `abortFill()` 回滚 `baseArmyInfo / baseExtra / baseFormationV2`、`return null`（fail closed；`recalcData` 仍投影首次校准 entry 并挂空 `autoFillInfo:{branch:0,filled:[],skipped:[]}`，不是整单丢弃）；
   - 候选耗尽仍未中 → `entry.extraArmy = baseExtra`、`info.skipped.push(30)`（已成功的九宫格补位**保留**）。
3. 数量/上限全部交游戏裁决：`getMaxCoutByPos(30, fid)` = 军阵 Buff `ReplenishArmyCount(useFormationV2Id=fid)`；兵池/持有量由重算器从池中扣，采纳 live 值（与九宫格「发满语义」一致）。
4. 摘要（非报文位 `autoFillInfo`）：
   - 成功：`filled.push({ pos: 30, armyId, cross: cands[ci].type !== extraBranch })`（**直接 30，不走 `toBattlePos`**）；`filled` 按 pos 升序（30 排末尾）；
   - 失败：`skipped` 含 `30`；
   - 日志 `autoFill. branch=%d;thor=%s;cap=%d;filled=%s;skipped=%s` 格式不变，30 出现在 filled/skipped 串里。
5. 投影无需新字段：`recalcData` 现有 `entry.extraArmy` → `out.extraArmy = {armyId, armyNum: liveExtra}`（`battle.js:589-593`）自动产出。
6. 兼容：九宫格无空缺但补位格需补时也必须进入补位流程（重构掉现在 `!vacant.length` 提前 `return null` 的门，改为「无九宫格空缺且无需补补位格」才返回）；仅当某一类有候选时才产生该类 `skipped`，避免「无候选」场景刷 skipped。

**边界**

- 预设九宫格本身为空（`d.armyInfo` 全空）时 `recalcData` 首判返回 `null`（现状），不触发补位。
- `presets()/buildMany()`（秘境三槽）P0 不接入自动补位，仅保持 `extraArmy` 透传（`recalcManyData` 已带）。
- 补位只改本次请求副本，不写回预设。

### 2.4 入口与开关（推荐方案 A）

**方案 A（推荐）**：`.adjust()` 默认开启统一补位。

- `adjust(opts)`：`opts = { ignoreMarched?: boolean, autoFill?: boolean }`；`autoFill` 缺省 `true`。
- `adjust({ autoFill: false })`：显式关闭（不跑补位、不挂 `autoFillInfo`）。
- `.autoFill(opts?)` 保留：显式开启并可用 `{allowThor}` 覆盖推导（`.adjust({autoFill:false}).autoFill()` 仍以显式 `autoFill()` 为准）。
- `preset(n).build()`（无 adjust）与 `minimal()` 不变；`autoFillInfo` 仅在 adjust 且未关闭补位时挂出（非报文位，march.js 构造请求时按白名单取字段，不会外泄）。
- 方案 B（备选）：保持 opt-in，仅 quick-attack 及确认要补位的 feat 逐个加 `.autoFill()`；改动小但新增派兵点容易再漏，统一不彻底。

### 2.5 调用点处置表（`adjust` / `buildMany` 全量，按方案 A）

| 调用点 | 现状/用途 | 处置 | 理由 |
|---|---|---|---|
| `quick-attack/index.js:2021` | 预设出征主链路（唯一 `.autoFill()`） | 保留补位（可保留 `.autoFill()` 作意图声明） | 主目标：获得 pos30 补位 |
| `quick-attack/skin-swap.js:313` | 切皮前 `probeMarchLoad` 探负载 | 默认开启 | `loadOf` 已含 extraArmy；探值与实发同口径 |
| `auto-farm/index.js:472` | `rowPresetHeroes` 只读探测 `presetHeroIds` | **已改显式 `{autoFill:false}`** | 只读探测不跑补位，避免无谓重算 |
| `auto-farm/index.js:1004` | 采集/打野派兵；`armyListNew.length===0` = 该预设部队在外占用 | **已改显式 `{autoFill:false}`** | 补位会让占用判据失效→在外也再派；采集预设不应换兵 |
| `auto-defense/index.js:514`、`L668` | 反击/绕后派兵 + `presetDeviates` 满编闸 | **已改显式 `{autoFill:false}`** | 替代兵补齐后 live 不再低于 full，绕过满编闸 → 会派残阵送死 |
| `auto-hunt/index.js:563` | 预设池轮询（空=该部队在外→顺延下一预设） | **已改 `{autoFill:false}`** | 保持「1 预设=1 路并发、整队在外顺延」选择语义 |
| `fear-star-rally/index.js:268` | 同上 | **已改 `{autoFill:false}`** | 同上 |
| `cs-hunt/engine-team.js:212` | 同上 | **已改 `{autoFill:false}`** | 同上 |
| `source-of-war/attack.js:695` | 世界之源 BOSS | 默认开启 + 空闸换 `marchTroopCount` | 残阵自动补位；英雄闸不变 |
| `alliance-boss/index.js:865` | 联盟 BOSS | 默认开启 + 空闸换 `marchTroopCount` | 同上 |
| `imperial-decree/index.js:309` | 帝王诏令 | 默认开启 + 空闸换 `marchTroopCount` | 同上 |
| `ark-energy/index.js:391` | 方舟能量 | 默认开启 + 空闸换 `marchTroopCount` | 同上 |
| `mammoth/index.js:467` | 巨兽入侵 | 默认开启 + 空闸换 `marchTroopCount` | 同上 |
| `radar-task/index.js:940` | 雷达任务 | 默认开启 + 空闸换 `marchTroopCount` | 同上 |
| `alliance-rally/index.js:1236` | 联盟集结整队参战 | **显式 `{autoFill:false}`**（保持「预设兵不可用→放弃本次」原语义）+ 空闸换 `marchTroopCount` + 修 1204 `sendJoin` 原漏 `extraArmy`（有补位兵时条件附 `{armyId,armyNum}`，leadArmyId 回退兜底补位兵） | 用户确认保持原语义不换兵参战；狂鲨预设带补位兵时载荷不再丢字段 |
| `cq26/train/index.js:595` | 2367/2370 运兵（已映射 `extraArmyPos`） | 默认开启 + 空闸换 `marchTroopCount` | 同上 |
| `cq26/wl-beast/index.js:501` | 荒芜冰原（已映射 `extraArmyPos`） | 默认开启 + 空闸换 `marchTroopCount` | 同上 |
| `truck-intercept/index.js:565` | 6476 拦截（**缺 `extraArmyPos`**） | 默认开启 + 抽 `troopFromPlan` 补 `extraArmyPos` + 空闸换 `marchTroopCount` | 见 B4 |
| `sandbox-drill/api.js:48` | 沙盘演习（已带 `extraArmy` 条件字段） | 默认开启 + 空闸换 `marchTroopCount`（兼容仅补位兵在场） | 兼容九宫格被剔空、仅狂鲨补位兵在场的场景 |
| `quick-attack/index.js:2021` | 预设出征主链路 | 保留 `.adjust().autoFill()`（与默认等价，意图声明）+ 空闸换 `marchTroopCount` | 主目标：获得 pos30 补位 |
| `secret-realm/team.js:870` | `presets().buildMany()` 秘境三槽 | **P0 不变（不补位）** | 共享兵池批量口径单独评估（P1） |

不受影响（走 `minimal()` 或无 adjust）：`alliance-defender:560`、`launch-silo:498/569`、`auto-farm/mech-build:848`、`auto-farm/bounty-farm:664`、以及所有 `preset().build()` 满编快照（`auto-defense:384` 等）。

---

## 3. 独立缺陷修复与战备坞对齐

### 3.1 独立缺陷

- **B1 `build()` 在途兜底清 extraArmy**（`battle.js:962-964`）：本地把 `out.formationV2` 打回 0 时同步 `out.extraArmy = {}`（补位格随军阵存在，军阵撤则补位兵不能发）。
- **B2 `filterFallback` 降级口径**（`battle.js:813-822`）：
  - 军阵在途被打回 0（或 `formationV2===0`）→ `extraArmy = {}`；
  - 否则 `spec = parseExtraSpec(d.extraRaw)`，用 `remaining[armyId]`（懒查 `getAvailableArmyNum`）扣减：`take = min(spec.num, remaining)`；`take>0` 输出 `{armyId, armyNum: take}` 并回落剩余，否则 `{}`。
  - 降级路径拿不到 Buff 容量（重算器不可用），容量判断仍以服务端为准；至少消除「军阵已撤仍带补位兵」与「超发」两个错误方向。
- **B3 兵数统计统一**：`core/battle.js` 新增导出 `marchTroopCount(d)` = `sum(armyListNew[].armyNum) + (extraArmy.armyNum|0)`。
  - `auto-farm/index.js#marchTroops` 改调该 helper（机械田容量闸 `needTroops` 计入补位兵）。
  - quick-attack `sumTroops`、skin-swap `loadOf` 已含 extraArmy（可后续去重，本轮不动）。
- **B4 truck-intercept `buildTroop` 补 `extraArmyPos`**（`truck-intercept/index.js:535-548`）：与 `cq26/train:607-613`、`cq26/wl-beast:339-345` 完全同形：
  ```js
  if (data.extraArmy && data.extraArmy.armyId) {
    troop.extraArmyPos = { pos: 0, armyId: data.extraArmy.armyId, armyNum: data.extraArmy.armyNum | 0 };
  }
  ```
  非空判定改 `marchTroopCount(data) <= 0`。
- **B5 空兵闸统一**：`adjust` 派兵点（quick-attack:2059、truck-intercept:537、source-of-war:697、alliance-boss:866、imperial-decree:310、ark-energy:392、mammoth:468、radar-task:941、cq26/train:596、cq26/wl-beast:502 等）改 `marchTroopCount(d) <= 0` 判空。
  - **例外**：auto-farm:1006、auto-hunt:563、fear-star-rally:268、cs-hunt engine-team:212 等「`armyListNew.length===0` = 该预设部队在外占用」的**选择/占用判据保持不动**（它们已 opt-out，补位不会污染）。

### 3.2 战备坞对齐

- **C1 ACL 新增 `battlePreset.extraCapacity(formationV2)`**（`core/acl/battle-preset.js`）：
  ```js
  extraCapacity(formationV2) {
    var inst = marchStorage();
    if (!inst || typeof inst.getMaxCoutByPos !== 'function') return 0;
    try { return Math.max(0, inst.getMaxCoutByPos(30, formationV2 | 0, []) | 0); }
    catch (e) { log.warn('battlePreset.extraCapacity threw...', e); return 0; }
  }
  ```
- **C2 `computePresetStatus`**（`war-dock/preset/model.js`）：
  - `env` 新增可选 `extraCap`：`extraActive = env && env.extraCap != null ? env.extraCap > 0 : true`（未传时保持原语义，兼容单测；`buildStatus` 传 `battlePreset.extraCapacity(raw.formationV2)`）；
  - 仅 `extraActive && extra 已配置` 时把 `extra.armyNum` 计入 `target` 与 `needByArmy`，同时记 `extraNeedByArmy[armyId] += extra.armyNum`；
  - `deficient[]` 每项新增 `extraNeed: extraNeedByArmy[armyId] || 0`（该兵种需求中来自补位格的份额）。
- **C3 `collectCandidates(raw)`**（`war-dock/preset/index.js:157-170`）：把 `raw.extraArmy` 追加进传给 `presetFillRef` 的 `armyInfo`（`num = armyNum`），候选参考与 quick-attack 同源。
- **C4 `projectSlot`**（`preset/index.js:393-476`）：新增 `extra` 投影（缺失预设分支同形默认值）：
  ```js
  extra: {
    hasSlot: cap > 0,                       // 当前军阵有补位容量（只有狂鲨且名额生效才 true）
    configured: cap > 0 && configuredExtra, // 预设里配置了补位兵
    slotCap: cap,
    cell: configuredExtra ? { armyId, name, level, type, iconPath, num: extraArmy.armyNum } : null,
  }
  ```
  `cap<=0` 时预设里的旧 extraArmy 不展示、不计目标/缺口（对应游戏重算会把它置 null）。
- **C5 执行模块零改动**：`planForArmy` / 渠道引擎按 `armyId` 执行，`extraNeed` 只用于 UI 标注，不改变补员顺序与动作。

---

## 4. 界面调整（配套预览已出）

预览文件：`extension/docs/mockups/war-dock/war-dock-preset-extra-preview.html`（支持 桌面 / 360 / 320 视口与 5 个状态切换；CSS 数值逐条对齐生产 `dock/view.js` 的 `.pop` 骨架）。

### D1 信息卡新增「补位格」行（`preset/view.js` + `dock/view.js` 样式）

- 位置：紧接九宫格 `.fgrid` 之下、同一 `.section` 内；仅当 `m.extra.hasSlot === true` 时渲染；`cap<=0` 整行不出现（卡片与现状逐像素一致）。
- **已配置**（`.fextra`）：左侧蓝色圆点 +「补位格」标签，右侧单位胶囊（22px 兵种图标 `img[data-ipath]` + 名称 + `Lv.N` + `×N`，`title="狂鲨军阵 · 补位格 · 名称 Lv.N ×N"`，`aria-label` 同义），图标复用现有 `hydrateIcons()`，父级 `.uico` 自动加 `.hasicon`。
- **未配置**（`.fextra.unset`）：虚线弱化行「补位格 · 未配置」，不参与目标/缺口统计，`title` 提示可在游戏内战斗预设中配置补位兵。
- 行军中同样展示（数量沿用预设配置值，与九宫格一致）；有效/战损合计仍以顶部四格统计块与标题行「有效 N」为准。
- 尺寸预算：`.fextra` `margin-top:6px; min-height:30px; padding:2px 6px 2px 8px; border-radius:8px`；九宫格下加 36px。实测（headless Chrome，同生产 CSS 骨架）：
  - 桌面 300×430、360 抽屉 342×430、320 抽屉 302×430；
  - 5 个场景 × 3 视口全部 **`.bd` 无纵向滚动、弹层无横向溢出**（`scrollHeight-clientHeight=0`）。

### D2 补员计划卡缺口行来源标签（`preset/view.js#unitHtml`）

- `unitHtml(it)`：`it.extraNeed > 0` 时在兵种名后追加 `<span class="utag">补位格 N</span>`；样式：`font-size:9px; line-height:14px; padding:0 5px; border-radius:999px; color:#9cd2ff; background:rgba(88,176,255,.16); border:1px solid rgba(88,176,255,.4); margin-left:5px`。
- 例：`重型坦克 Lv.9 [补位格 20]    缺 20 / 目标 20`（同一兵种九宫格+补位格都有需求时 `extraNeed` 只标来自补位格的份额）。
- 统计块、行军状态行、渠道行、按钮均不变。

### 预览状态与截图

| 场景 | 说明 | 截图（`artifacts/war-dock-preset-extra/`） |
|---|---|---|
| 信息卡·已配置补位兵 | 狂鲨 + 重型坦克 Lv.9 ×20；顶部共 120 | `preset-extra-{desktop,360,320}-ready.png` |
| 信息卡·补位格未配置 | `extraCapacity>0`、`extraArmy=null`；虚线占位 | `preset-extra-{desktop,360,320}-unset.png` |
| 信息卡·行军中 | 补位格随卡片展示；定位队列 | `preset-extra-{desktop,360,320}-march.png` |
| 补员计划·缺补位兵 | 缺口行带「补位格 20」标签 | `preset-extra-{desktop,360,320}-plan.png` |
| 对照·无补位格 | 非狂鲨/无军阵：整行隐藏 | `preset-extra-{desktop,360,320}-none.png` |

---

## 5. 测试与文档

### 5.1 测试

- `tests/core/battle-refill.test.js`（27 用例，主战场）：
  - 桩扩展：`marchStorageShell` 支持 `entry.extraArmy`（按 `world.extraCap` 与 `world.pool` 扣减；容量 0/兵不足置 null）、新增 `getMaxCoutByPos(30, fid)` 假实现；`preset()` 支持 extra 参数。
  - 改写用例①：`adjust()` 默认开启→挂 `autoFillInfo`；新增 `adjust({autoFill:false})` 零补位且无 `autoFillInfo`；`preset().build()` 满编快照仍不挂。
  - 新增：grid 满 + extra 空缺 → 补 30；grid+extra 同时空缺 → 先 grid（pos 升序）后 extra；参考含 `extraRaw`（等级上限/雷神准入）；补位格军种优先；**预设未配置（或 num=0）的九宫格空位不补**；未配置 extra 即使有容量也不补；`extraCap=0`（非狂鲨/军阵在途被打回 0）不尝试且不写 skipped=30；候选容量小于配置值 → 采纳 live 上限；全候选失败 → `skipped:[30]` 且九宫格补位保留；补位格试配中途 `recalc` 返回 null → 回滚补位前快照、`fillVacantCells` 返回 null（`recalcData` 仍投影首次校准结果并挂空 `autoFillInfo`，fail closed）；九宫格无候选但补位格有候选仍能补；`filled[].pos===30`（非 31）；`build` 本地清军阵同时清 `out.extraArmy`；`filterFallback` 军阵在途清 extra / 按 remaining 截断；`marchTroopCount` 含 extra；`autoFill()` 显式开启覆盖 `autoFill:false`。
- `tests/feats/battle-autofill-callsites.test.js`（新建，6 用例）：
  - 静态断言 opt-out 调用点数量/形态：auto-farm（2 处）、auto-defense（2 处）、auto-hunt、fear-star-rally、cs-hunt engine-team、alliance-rally 均显式 `adjust({ autoFill: false })`；
  - `auto-farm#marchTroops` 复用 `marchTroopCount`；`alliance-rally` 1204 `sendJoin` 条件附 `extraArmy`、空闸 `marchTroopCount`、`leadArmyId` 兜底补位兵；`truck-intercept` 空闸与 `extraArmyPos`；
  - 默认派兵点（source-of-war / quick-attack / alliance-boss / imperial-decree / ark-energy / mammoth / radar-task / train / wl-beast / sandbox-drill）空闸均为 `marchTroopCount` 且引入该项导出；默认派兵点保持 autoFill 开启（quick-attack 显式 `.autoFill()`）。
- `tests/feats/truck-intercept-schedule.test.js`（+4 用例）：`troopFromPlan` 纯函数——无兵（九宫格与补位格皆空）返 null；九宫格投影保留 `heroCap/skinId` 且无补位兵不带 `extraArmyPos`；有补位兵带 `extraArmyPos:{pos:0,armyId,armyNum}`；仅补位兵在场按 `marchTroopCount` 判有兵。
- `tests/feats/sandbox-drill-payload.test.js`（+2 用例）：仅狂鲨补位兵在场（九宫格被重算剔空）空兵闸按 `marchTroopCount` 放行并附 `extraArmy`；九宫格与补位格皆空仍判 `empty-army`。
- `tests/feats/war-dock-preset-model.test.js` / `war-dock-preset-view.test.js` / `war-dock-preset-ctl.test.js`（合计 47 用例）：`extraCap=0` 不计补位目标；`extraCap>0` 计目标且 `deficient.extraNeed` 正确（含与九宫格同兵种叠加）；未传 `extraCap` 兼容原断言；`fextraHtml` 三态（已配置/未配置/无容量）；`unitHtml`/`renderPlanHtml` 的 `.utag` 标签；`renderInfoHtml` 含 `.fextra`（位于九宫格之后）、无容量不渲染；`projectSlot.extra` 无容量/有容量未配置虚线/有容量已配置三态与 `extraNeed`（测试内以 fake `MarchStorageController` 桩驱动 `extraCapacity`）。
- 全量 `npm test` + `npm run lint` + `npm run arch` + `npm run ui-audit:check`（结果见 §6 实施结果与验证）。

### 5.2 文档

- `extension/docs/core/battle.md`：§1 契约（`autoFillInfo` 默认挂出、`filled.pos` 可含 30）、§2.2/§3.3 组合矩阵（`adjust()` 默认补位、`adjust({autoFill:false})`）、§5/§6 `presetFillRef` 含 `extraRaw`、pos30 触发条件/顺序/回滚/skipped、降级口径、`marchTroopCount`、调用点处置表；末尾变更记录加 2026-12-23 一行。
- `extension/docs/feat-war-dock.md`（唯一权威文档，§2.1/§6.2/§6.6/§11）+ `feat-war-dock-p4.md`（§2/§8）：信息卡补位格行、计划卡来源标签、`extra` 投影与 `extraCapacity`、`deficient[].extraNeed`。
- 代码头注释：`battle.js` 顶部三场景说明、`MarchPlan#adjust/#autoFill` JSDoc、`war-dock/preset/view.js` 文件头。

---

## 6. 分批实施与验收

1. **批次 1｜core 统一服务 + ACL + 独立缺陷**（不改 UI）：`parseExtraSpec`、`presetFillRef`、`fillVacantCells` 扩展、`adjust` 默认补位与 opt-out、`autoFillInfo`；`extraCapacity`；B1/B2/B3/B4/B5；更新 `battle-refill` 测试。
   验收：`npm test` 通过；单测覆盖 §5.1 全部新增路径；quick-attack 主链路在狂鲨预设带补位兵时 902 载荷带 `extraArmy` 且缺格/缺补位兵被补；非狂鲨预设不发 `extraArmy`、无冗余 `skipped=30`。
2. **批次 2｜调用点 opt-out 与统计修复**：auto-farm（474/1005 + `marchTroops`）、auto-defense（513/666）、auto-hunt/fear-star-rally/cs-hunt engine-team 三个轮询点、truck-intercept `extraArmyPos`、其余空兵闸换 `marchTroopCount`。
   验收：auto-defense 满编闸用例（残阵仍拒发）；auto-farm 在外占用不重复派；truck-intercept 6476 troop 带 `extraArmyPos`；`npm test`。
3. **批次 3｜战备坞数据 + UI**：`computePresetStatus`/`collectCandidates`/`projectSlot.extra`；`fextraHtml`/`unitHtml` 标签 + 样式；`war-dock-preset-*` 测试；`docs/core/battle.md` 与 feat 文档。
   验收：预览 5 场景在 320/360/桌面与实现后 DOM 结构一致；`renderInfoHtml`/`renderPlanHtml` 单测通过；接入真实游戏后 320/360 真机/截图复核（`.bd` 无滚动、图标 `hydrateIcons` 正常）。

**风险与回滚**：`adjust()` 默认开启属于全局行为变化，风险集中在「靠 `armyListNew` 判占用/满编」的调用点——已用 opt-out 表逐一兜住（auto-farm、auto-defense、三个轮询点）；若核对后倾向更保守，可整批切换为方案 B（仅显式 `.autoFill()`），core 保留能力、改动面收回到调用点。每批可独立提交/回退。

### 实施结果与验证（2026-12-23）

- **批次 1（已完成）**：`core/battle.js` 统一补位服务（`parseExtraSpec`、`presetFillRef` 含 `extraRaw`、`fillVacantCells` 扩展 pos30、`adjust()` 默认开启 `autoFill` / `adjust({autoFill:false})` 关闭）、`core/acl/battle-preset.js` 新增 `extraCapacity`、B1–B5 修复（B1 `build` 本地清军阵同步清 `extraArmy`；B2 `filterFallback` 军阵在途/为 0 清空 extra、否则按 `remaining` 截断；B3 `marchTroopCount` 导出并接入 `auto-farm#marchTroops`；B4 `truck-intercept` 抽 `troopFromPlan` 并补 `extraArmyPos`；B5 各派兵点空兵闸统一 `marchTroopCount`）、`battle-refill.test.js` 27 用例。
- **批次 2（已完成）**：调用点 opt-out（`auto-farm` 2 处、`auto-defense` 2 处、`auto-hunt`、`fear-star-rally`、`cs-hunt/engine-team`、`alliance-rally` 显式 `{autoFill:false}`）；`alliance-rally` 修 1204 `sendJoin` 漏 `extraArmy`（条件附字段 + `leadArmyId` 兜底 + 空闸换 `marchTroopCount`）；默认派兵点空闸统一 `marchTroopCount`；新建 `battle-autofill-callsites.test.js` 6 用例、`truck-intercept-schedule.test.js` +4 用例、`sandbox-drill-payload.test.js` +2 用例。
- **批次 3（已完成）**：战备坞数据对齐（`computePresetStatus` 支持 `env.extraCap`/`extraNeed`、`collectCandidates` 含 `extraArmy`、`projectSlot.extra` 三态、`composePlan` 项携带 `extraNeed`）；界面（`preset/view.js#fextraHtml`、`unitHtml` 的 `.utag`、`dock/view.js` `.fextra`/`.utag` 样式数值与预览逐条对齐）；`war-dock-preset-*` 测试 47 用例；文档更新 `docs/core/battle.md`、`feat-war-dock.md`、`feat-war-dock-p4.md` 与本文。
- **全量校验**：`npm test` 2319 pass / 0 fail；`npm run lint` 0 errors（14 条既有 warnings 无新增）；`npm run arch` 通过（depcruise 428 modules 0 violations、arch-size-guard 428/500、check-slice-fns 一致）；`npm run ui-audit:check` 177 用例 0 FAIL / 6 WARN 通过。
- **界面截图**：`artifacts/war-dock-preset-extra/` 15 张齐全（5 场景 × 桌面/360/320，含补生成的 `preset-extra-360-none.png`；headless Chrome 实拍并目视核对）。
- **遗留**：接入真实游戏后 320/360 真机/截图复核（`.bd` 无纵向滚动、`hydrateIcons` 图标加载）；秘境三槽 `buildMany()` 自动补位留待 P1。

---

## 7. 决策记录（已确认）

> 2026-12-23：用户已逐条同意以下 6 项推荐方案；另确认「自动补员补的是预设缺口而非真实空位」硬约束（§2.1），并确认 `alliance-rally` 保持原语义（显式 opt-out，同时修 1204 漏 `extraArmy`）。

| # | 决策 | 推荐 | 备选 | 影响 |
|---|---|---|---|---|
| 1 | 统一补位入口：`adjust()` 默认开启 + 显式关闭（auto-farm / auto-defense / auto-hunt / fear-star-rally / cs-hunt / alliance-rally） | **方案 A（已采用）** | 方案 B：仅显式 `.autoFill()` | A 真正统一、新派兵点自动受益；B 改动小但仍可能漏 |
| 2 | 补位格空缺是否只在预设已配置补位兵时触发 | **A：只在已配置（`extraRaw.num>0`）且容量>0 时补（已采用）** | B：狂鲨有容量就自动补任意候选 | A 贴合游戏预设语义、结果可预期；B 会改变玩家未配置的预设载荷 |
| 3 | 补位格选兵规则 | **A：沿用统一保守规则**（原补位兵军种优先 → 等级≤预设含补位兵最高级 → 战力降序；雷神准入同源；已采用） | B：严格照游戏一键补兵（同兵种总战力最大，无等级上限、无雷神门槛；仅排除机甲） | A 与九宫格补位/战备坞同源、不会升配；B 更接近游戏 UI 行为但会选出高等级/雷神替代 |
| 4 | 狂鲨有容量但未配置补位兵时，信息卡显示虚线「补位格 · 未配置」行 | **显示（已采用）** | 不显示（仅配置后展示） | 显示可提示玩家去游戏内配置；不显示则卡片更安静、无占位 |
| 5 | 补员计划缺口行加「补位格 N」标签 | **加（已采用）** | 不加（只按兵种合并显示） | 加了能解释缺口来源；不加卡片更简 |
| 6 | 秘境三槽 `buildMany()` 本轮不做自动补位（P1） | **同意 P0 不做（已采用）** | 本轮一并做 | P0 保持共享池批量口径稳定；已配置补位兵照常透传 |

> 另：`alliance-rally` 已按用户确认改为显式 `{autoFill:false}` 保持「预设兵不可用→放弃本次」原语义（同时补 1204 `sendJoin` 漏 `extraArmy` 的字段）。
