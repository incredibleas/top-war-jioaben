# 卡车争夺 · 补打拦截（truckIntercept 补打池）

> 实现：`src/feats/player/truck-intercept/index.js`（feat 主体内的补打池增量，非独立 feat）。
> 交互预览：[prototypes/truck-intercept-makeup/index.html](../../../prototypes/truck-intercept-makeup/index.html)。
> 状态：**已落地（2026-12-30），一项协议待 dashcam 实证**（见 §7）。

## 1. 背景与诉求

主拦截清单（`TRUCK_ITEM_POOL`：高级催化剂 820016 / 69359 / 1600029 / 2300003）全天生效，但玩家的次优目标（紫色万能碎片、芯片宝箱等）不值得全天拦截。玩家诉求：

1. 一份**补打物品清单**，与主清单**互斥**（只是补充，不重复）；
2. 一个**补打开始时间**（HH:MM，默认 22:00）。卡车在服务器 0 点准时刷新，所以补打窗口 = `[start, 次日 0:00)`；
3. 窗口外扫描遇到命中补打清单、且满足筛选条件的卡车 → **只记不打**，持久化入池（记录车辆行驶有效期）；
4. 窗口到来（或玩家手动把开始时间改早）→ 优先从池中挑**未过期**的车打；量可能大，需控制频率与节奏。

## 2. 协议证据（反编译 + 既有 dashcam）

| 判据 | 出处 | 结论 |
| --- | --- | --- |
| 车辆有效期字段 | `LootTruckView.escortTimeEnd`（Int64 ms）；游戏 `TruckDetailPanel` 用它渲染「护送剩余时间」倒计时（本地化 key `escort_truck_daily_001`，`webgame/assets/subpack/index.d42ee.js`） | 探测时抓该字段即可得到行驶到期时刻；`escortTimeEnd=0` 表示期限未知 |
| 6476 直发的合法性 | 6476（`{funcType, truckId, troop}`）载荷**不含任何列表成员凭证**（无 token / 序号 / 列表指纹） | 协议上对池中 truckId 直发 6476 与列表内攻击同构；服务端是否放行**待实机录制**（§7） |
| 列表的本质 | 6473/6474 返回的是随机抽取的「匹配视图」（重发 6474 会重随机） | 池车天然不在当前视图中——这正是补打池存在的前提：白天见过的车晚上大概率不在新列表里 |
| 攻击后真相来源 | 6476 应答携带 `lootTruckView`（存货 / 已被抢状态） | 不做任何**发包前**预判：打出去，让应答裁决；被拒即出池、不重试 |
| 配额 | `loot_num_max_daily`（主拦截与补打**共用**当日配额） | 池攻击前过 `dailyLeft()` 闸；配额尽则不再消费池子 |
| truckId 形态 | 雪花 Int64 POJO `{_low,_high}` | 必须原样透传回发，禁止数值化（精度丢失）|

## 3. 关键决策

- **零发包预判**（用户拍板）：状态行的池计数只做**内存过期判断**（`escortEnd` vs 当前服务器钟）。不查每辆车当前存货、不查剩余可打次数——真相交给 6476 应答。`escortTimeEnd=0`（未知期限）**不预判、保留**：宁让服务器拒，不静默丢车。
- **收取时战力预筛**（用户拍板保留）：白天扫描时沿用既有的本地战力前筛（敌 > 我×1.5 不收录）。池车攻击时**不再**做 927 侦察（侦察报文有过期性，晚间的池车没意义）。
- **池攻击与列表路径的拒单隔离**：池车被拒（过期 / 已被抢空）只移除该条目，**不计入**列表路径的 `rejectStreak`（两连拒停手）闸——池车被拒是预期常态，不应连坐主清单。
- **日界清池**：卡车 0 点统一刷新，池记录的 `date !== todayStr()` 时整池清空重收（`ensurePoolDay`）。
- **互斥纪律（双向）**：两份清单共用同一表推导货物池（`truckItemPool`），候选侧互相剔除——`makeupCandidates` = 货物池 − 主清单在列项、`mainCandidates` = 货物池 − 补打在列项；`configure` 侧再以当前 `order` 收敛补打集兜底。同一物品不允许同时挂两份清单。主清单自 2026-12-30 起是玩家自组 dynlist 组合档（远端 719e38a），互斥按「当前在列项」动态判——玩家把某物品移出主清单后即可转入补打清单。旧版「扫描见过物品」（`truckIntercept.seenItems`）不再作候选来源（lootRewardResult 含钻石/经验书等非货物奖励，会混入杂质），收集管道已移除。

## 4. 数据模型

```js
// storage.data（UID 命名空间，key: truckIntercept.pool）
pool  = { date: '2026-12-30', items: PoolItem[] }   // ≤ 150 条，溢出丢「最快过期」者
PoolItem = {
  key,           // 去重键（车标识合成）
  truckId,       // 原样 Int64 POJO，回发透传
  itemId,        // 命中的补打物品
  truckSpecId,
  escortEnd,     // bits.int64ToNum(escortTimeEnd)；0=未知
  battlePower,   // 收取时的敌军战力（仅记录，不再消费）
}
```

配置：`makeupItems: []`（id 数组）、`makeupStart: '22:00'`；`version` 4 → 5，`migrate` 回填两键；`toModuleCfg` 归一为运行时 `makeup.{items, start}`。

## 5. 一日节奏

```
00:00 ──────────── 22:00 ──── 24:00
 刷新 │  收集期        │  补打窗口 │ 清池
      │ 扫描照旧       │ 池优先消费 │
      │ 命中=只记不打  │ 逐台串行   │
```

- **收集期**：`buildCandidates` 三分支——主清单命中走原路；仅补打命中的车，若已在窗口内则就地打，否则 `capturePool`（刷新重见会更新 `escortEnd`）。
- **窗口判定**：`inMakeupWindow()` = 配了补打清单 且 `serverNowMs/dayStartMs` 可用 且 `nowSec >= makeupStartSec`。玩家改早时间即刻生效（configure 指纹变化 `kickNow()`）。
- **窗口内每拍**（`cycleRun`）：`poolAttack()` 先于列表 tick-hop 逻辑（池消费不受 hop 唤醒语义约束）——剪枝过期 → 配额闸 → `buildTroop` 探测 → 按 `escortEnd` 升序（0 视作 `Infinity` 排队尾）→ 逐台 `lootFlow`（合成占位 view `{truckId, lootNum:0, ..., lootRewardResult:[{itemId, itemCount:1}]}` 保证首发命中，应答即接管真相）→ 非 `notsent` 即移除条目 → 台间 `sleep cfg.poolGap`（默认 5s）→ 每轮上限 `poolRoundMax`（20 台）防长拍霸占。
- **唤醒钳制**（`clampMakeupWake` 纯函数）：扫描排程可能睡过窗口起点（空时段表把下一拍排到远拍点/日界）→ 未到窗口时钳到「窗口起点 + 0.5s」；已到窗口且池未空按 `poolGap + 1s` 节奏续醒；池空 / 配额尽 / 时钟不可用不钳制（避免整夜 6s 空转）。

## 6. 面板（见预览）

顶层状态区新增一行 `补打池`：`n 台（今日扫描收录、未过期）`；未配置显示「未配置」、读档前显示 `—`（lazy-load 模式与今日拦截一致，fire-and-forget 持久化）。面板设置区为四组折叠（默认收起、折叠头带摘要）：`拦截设定`（品级/目标物品/战斗预设）、`补打设定`、`扫描节奏`、`拦截判定`。「拦截设定」的 `目标品级` 为胶囊多选档（`multiopts chips`，与堡垒电站「战斗预设」同款）。「补打设定」内两个字段：`补打开始`（HH:MM 文本，置前）→ `补打物品`（dynlist 组合档，候选 = 货物池 − 主清单在列项，与 `目标物品` 同池双向互斥；弹层同款「常用在前 + 展开全部」，常用四项全在主清单时整体退化为全量直列，见 dynlist `splitPool`）。

## 7. 待实证项与回退方案

**唯一待实证**：对不在当前随机列表中的 truckId 直发 6476 是否被服务端接受（dashcam 录一次窗口内实跑即可裁决）。实现按「接受」乐观直发——被拒的代价只是该条目出池 + 一条 warn 日志，无连坐。

**若被拒** → 回退：窗口内临时加密扫描间隔（重随机列表直到命中补打物品）就地打；池子退化为「白天见过什么」的记录簿，计数语义不变。改动面集中在 `poolAttack` 一个函数。

## 8. 测试与验收

- `tests/feats/truck-intercept-makeup.test.js`（8 例）：命中匹配 / 过期剪枝边界（`≤`、`0` 保留、时钟不可用不误剪）/ 存档收敛（畸形剔除、数值归一、150 上限、truckId 透传）/ 唤醒钳制三分支 / 注册契约（v5 defaults、migrate 回填、toModuleCfg 归一）。
- 全量回归：`node --test` 33 例（truck 域）通过，`npm test` 2674 例全通过；`npm run build` / `npm run lint`（0 error）/ `npm run arch` 无违规；`npm run ui-audit:check` 217 用例 0 FAIL。
- 池消费节奏与 6476 直发的真实形态由 dashcam 对拍覆盖（红线见测试文件头注释：互斥、剪枝口径、不睡过窗口起点）。
