# feat 设计：跨战区演习（crossDrill）

> 状态：**设计稿，未实施**。1734 链路已用真人录制对齐（dashcam-rec-20261228T020649，10 次完整攻打）。
> 玩法分组：`feats/player/cross-drill/`，与沙盘演习（PVE）、卡车争夺并列；菜单 id `crossDrill`，label「跨战区演习」，showFields。

## 1. 玩法规则（逆向 + 报文实证）

跨战区演习 = `CROSS_ARENA_*`（1729–1737）。同战区演习是另一条线（`ARENA_PVP` 1665+ / `NARENA_PVP` 3220+），不在本 feat 范围。

- 参与资格：本轮演习开始时，本服战斗力排行前 200（文案 `cross_server_arena_help_019/023`）且满足等级要求；同战区演习前 20 名直通（`help_018`）。控制器 `_canjoin` 由 10268 推送 `canjoin` 驱动。
- 轮次周期：`endTime`（本轮结算）/ `nextTime`（下轮开始），实测 1731 应答 `endTime=1798991999`（周日 23:59:59，游戏日界口径）、`nextTime=1798995600`（周一 01:00）——与真机口径吻合：**周日深夜结算榜单，周一 00:00~01:00 为禁赛期**（禁止设置防守、禁止攻打、看不到玩家列表），每轮约 7 天。
- **禁赛闸门（引擎硬条件）**：攻打动作只允许在 `nextTime <= now < endTime - guard` 窗口内发起；`armed` 唤醒后若落在禁赛窗（或 1731 应答 `canjoin≠1`）⇒ 当日不排攻打、睡到下轮 `nextTime` 之后。玩家列表 1733 在禁赛期不可拉取，不作重试依据。
- **名次互换制（真人 10 战实证）**：`score ≡ rank`（应答里两值恒等）。打赢 ⇒ 与目标**互换名次**（`schange=rchange=名次差`），打输 ⇒ 名次/积分**零惩罚**，只消耗一次次数（`isWin=0, schange=0`）。所以最优策略就是「挑可打赢的里面名次最靠前的」，激进筛选不会掉段。名次是动态的（会被他人复仇换走，10268 的 `fCByOther`），开打前一律现拉 1731。
- 次数模型：每日免费次数实测 10 次；**`time` 字段语义按协议不同**——1731/1733 应答 `time` = 当日**剩余**次数（实测 10→0 递减），1734 应答 `time` = 当日**第几次**攻打（实测 1..10 递增）。用完不买券自然停（实测 1737 缺席）。剩余量以 1731 `time` 为权威，10268 `pvpCTime` 为推送兜底。
- 每战固定奖励：`reward.items=[{itemId:2800000,itemCount:1}]`（演习代币），另有 `sW/oW`（双方胜负标）与 `oPI`（目标玩家信息）。
- 买券通道（未启用）：钻石买通行证，阶梯价 930109 `55,85,105,155,205`、当日上限 930110、道具 ID 930115、协议 1737——本期不做（真人实测用完免费次数即止）。
- 编成由「演习主题」表约束：`arena_cross_server_array`（theme = 1731 应答 `themeId`，实测 5）。每行一个**编制槽** `{id, theme, army_num, army, hero}`：
  - `army_num` 为空 ⇒ 该槽用**玩家自己的兵**（`isUsePlayerArmy`）；非空 ⇒ 系统固定兵（"armyId,count|…"）。
  - `army`（如 "101|102|103"）⇒ 允许的军种白名单；`hero` ⇒ 允许的英雄 id 白名单（竖线分隔）。
  - 防守/进攻载荷的 `list` 即按主题行逐槽组装，pos 布局 1–3/11–13/21–23（`pos = 10*floor(n/3)+n%3+1`）。
- `arena_cross_server_group` 按 `OriginServerId` 区间把服务器分组映射到主题组；`themeId` 一律以 1731 应答为准，不本地推算。
- 禁用规则：`MsgDisableRules` 中 `CROSS_ARENA_ATTACK` 属 `CrossRegionDisableOption.TRUE`——**主城位于跨战区区域期间禁止发起进攻**（feat 需按此门控/提示）。

## 2. 协议台账

| cmd | 名称 | 请求载荷 | 应答 | 实证 |
| --- | --- | --- | --- | --- |
| 1731 | CROSS_ARENA_MAIN_INFO | `{}` | `{score,rank,df:{list},rankArray,themeId,theme,power,endTime,nextTime,time}` | dashcam 20261228T223313 |
| 1732 | CROSS_ARENA_SET_DEFEND | `{list:[{id,heroList:[heroId…],armyListNew:[{pos,armyId,armyNum,heroCap}],formationV2}]}` | `{ret,df:{list}}` | 同上（req/resp 齐） |
| 1733 | CROSS_ARENA_GET_CHALEENGE_LIST | `{refresh:0|1}`（1=重随机列表，实测无次数限制、CD 约 1s，用户确认可 1s 节奏重刷） | `{score,rank,theme,power,time(当日剩余次数),rankArray:[{uid,score(=名次),power,lv,wId,type,df:{list}}]}`，实测 5 条 | dashcam 20261228T020649 |
| 1729 | CROSS_ARENA_CHALLANGE | `{index}` | 实测应答 `{}`（目标有效）；游戏侧判 `d===null` ⇒ 列表失效需 refresh=1 重取 | 报文实证 dashcam 20261228T020649 |
| 1734 | CROSS_ARENA_ATTACK | `{list, index}` 或指定人 `{list, uid}`；`list` 元素与 1732 防守 req **逐键同形**：`[{id, heroList:[heroId…], armyListNew:[{pos,armyId,armyNum,heroCap}], formationV2}]`（实测无 extraArmy/skinId，mecha 由服务器推导） | `{battle:[{result(1胜/2负),process…}], reward(JSON串,items), schange/rchange(互换名次差), score/rank(结算后=新名次), sW/oW, isWin, time(当日第几次), oPI}` | 报文实证 dashcam 20261228T020649（10 战全量） |
| 1735 | CROSS_ARENA_GET_OTHER_DEFEND | `{uid}` | `{df:{list}}` | 代码实证 |
| 1736 | CROSS_ARENA_GET_BATTLE_LOG | `{}` | `{logs:[{playerInfo,toUserInfo,…}]}` | 代码实证 |
| 1737 | CROSS_ARENA_BUY_TICKET | 待录制确认 | — | 代码实证 |
| 10268 | CROSS_AREAN_CONFIG_PUSH（推送） | — | `{pvpCTime,pvpCBuyTime,endTime,nextTime,fCByOther,group,viewNum,canjoin}` | PushResponse 注册实证；当晚录制未出现（配置未变不推） |
| 1752/1753 | GET/USE_CITY_SKILL | 1753 `{skinId}`（self 施放） | 冷却/次数 | 报文实证（city-skill feat） |
| 999 | GET_SINGLE_QUEUE_BATTLEPOWER | 编成指纹 → 战力 | `battlePowerVal` | 复用卡车争夺口径 |

关键代码位（游戏侧）：`CrossArenaPVPController`（主数据/防守配置/主题表解析）、`CrossPVPChanllengeCell.chanllengeClick`（1729→开战流）、`RealNBattleModel.statr_CROSS_ARENA_PVP_BATTLE`（1734 载荷二态 `{list,index}` / `{list,uid}`）。

## 3. 需求 → 机制映射

| 用户需求 | 机制 |
| --- | --- |
| 指定防守队列 | 面板选防守战斗预设 → 开战窗按主题的玩家兵编制槽组 `list` 发 1732；theme 变更（1731 应答比对缓存）时强制重同步，否则防守配置被判失效（控制器 `isUsePlayerArmy`+主题不符 ⇒ `df=null`） |
| 指定进攻开始时间 | `startAt`（HH:MM，服务器日界口径，推荐接近 `endTime - 2min`）；run 时 `ctx.setTimeout` 精确排到点（对齐城皮技能精确唤醒范式，不用轮询逼近） |
| 指定城皮技能（多个） | `citySkills:[skinId]`，到点**先自施放**（1753 self 形态，串行 gap ≈500ms）再发第一击；单个技能失败只 warn 不阻断。**施增员类技能（如能量矩阵抬出征上限）必须排在编队组装之前**：先施放、后按新上限组建 `list`，缺员逐位补齐（见 §4.1） |
| 战力克制系数（同卡车） | 三档 `ratioCounter/ratioSame/ratioCountered`；**战力口径 = 目标防守队战力**（`Σ df.list[].power`，实战对手是防守编成而非玩家总战力）；`r=敌/我` 超上限即不可打 |
| 拉攻打列表找最靠前可打玩家 | 目标池 = 系统匹配返回的 5 人列表（不做名次相对限制，用户已确认）；1733（refresh=0）→ 过滤 → 按 `score`（名次）升序取首个 → 1729 校验 → 1734 进攻；无可打 → 1733 refresh=1 重随机（1s 节奏，无次数限制） |
| 每天指定次数打完就停 | `dailyLimit` 本地封顶，1731/1733 应答 `time`（当日剩余）为权威余量；任一到零即停 |
| 节奏紧凑 | 攻打循环不用 cycle 周期，串行引擎：1729→1734 背靠背（真人实测对间隔 0–3s），动作间 `attackGapMs` 默认 1000ms；刷新列表同样 1s 节奏 |

## 4. 敌方军种判定（与卡车争夺的差异）

卡车要靠 927 战报反推军种；**跨战区列表 1733 的每条自带 `df.list[].heroList`**，直接取英雄 id 多数投票定军种（陆 101 / 海 201 / 空 301，BEATS 陆克空/空克海/海克陆）。无需额外协议往返——这是节奏能比卡车更紧凑的前提。多数投票函数与 `ratio` 三档 assess 语义属跨 feat 复用「常量真相+纯查询」，下沉 `core/`（薄底座，暂名 `core/counter.js`；卡车侧随后迁移，feat 间不得互 import）。

## 5. 引擎状态机

```
install(挂 10268 push + 读日账)
run → armed:
  1731 校验：canjoin / endTime>now / themeId 变化 ⇒ defenseStale+编成重建
  ctx.setTimeout 精确睡到 startAt-leadMs(默认 60s)
wake → casting(顺序铁律：先施技能、后组兵——增员类城皮技能的出征上限增益必须吃进兵 list):
  1752 拉冷却 → 逐个 1753 self 施放（串行 gap ≈500ms；互斥组按 city_skill_exclude 只留有效组合；失败 warn 不阻断）
form:
  按主题表约束（army 军种白名单 / hero 英雄白名单 / isUsePlayerArmy）组建玩家兵编制槽 list；
  补兵口径=快捷出征同款（core/battle.js presetFillRef + quick-attack 缺格补兵链，用户已确认）：
  施放增员技能抬高出征上限后，逐格补到预设满格（规格数 vs 实时保有量 vs 新上限取 min）
  999 战力探测（编成指纹缓存，复用卡车 probeSelf 口径；施放后编成变了 ⇒ 指纹失效强制重探）
  (可选) defenseStale ⇒ 1732 同步防守（禁赛窗内禁发）
attacking(串行引擎，永不并行，单攻节奏 ≈1s):
  1733 {refresh: 上轮无可打?1:0} → 应答 time(当日剩余) 权威核对
  候选过滤：≠己 uid ∥ 当日黑名单(被拒/战败) ∥ assess(Σdf.power, df.heroList多数投票军种)
  取 score(名次) 升序首个 → 1729 {index}（镜像游戏分支：SelfRank===0 未上榜时跳过 1729 直接 1734）:
     d===null ⇒ 列表失效 ⇒ refresh=1 重取（连续 3 次 ⇒ 今日 done）
  1734 {list, index} → 应答即权威结算（isWin/result/rank/schange/reward，免 1736）:
     胜: attacked++/won++，ownRank=j.rank，下轮 refresh=1（名次互换后列表已变）
     负: attacked++，目标 uid 当日拉黑（真人实测连撞同一硬敌白耗 4 次）
     业务拒(code≠0): 该 uid 当日拉黑，debug 静默
  停止判据: attacked>=dailyLimit ∥ 1733 time<=0 ∥ now>=endTime-guard ∥ !alive
done(当日): 日账落库；本轮未结束次日 armed 自动重挂
pause: 引擎 stop() + 清 ctx 定时器 + 摘订阅（reactor 托管）
```

`run()` 里 new 出的引擎实例存模块级引用，`pause(ctx)` 钩子内显式 `stop()`（红线：生命周期收口）。

## 6. 面板字段（player 组，需过 ui-audit 320/360）

- `enabled` 总开关
- 「攻打计划」段：`startAt`(time 字段) / `dailyLimit`(number) / `guardSec`(结算保护窗，默认 30)
- 「战斗预设」段：`attackPreset`(select，复用 presetOptions 来源) / `syncDefense`+`defensePreset`
- 「克制判定」段（同卡车三档 float 字段 + 我方战力刷新按钮 + 状态行）
- 「城皮技能」段：multiopts 勾选自施放皮肤技能（数据源 1752，同 city-skill 展示口径但不 import 该 feat）
- 状态行：今日剩余次数（1731 `time`） / 已打·已胜 / 我的名次 / 本轮倒计时 / 下次开打时刻

`toModuleCfg` 必须声明（硬契约）；`fields` 与 defaults 一一对应。

## 7. 存储与日账

- `storageKey: 'pocketcc.feat.crossDrill'`，UID 命名空间走 core/storage。
- 落库：面板 cfg + 日账 `{day, attacked, won, blackList:[uid]}`（黑名单当日有效，次日随日界清）。
- 版本号从 1 起；无历史包袱。
- 计数权威 = 服务器（1731/1733 应答 `time`=当日剩余次数；1734 应答 `time`=当日第几次攻打），本地 attacked 仅作封顶保险；应答未知时只重查 1731 不重发（沙盘演习同款纪律）。

## 8. 已定口径（用户确认 2026-12-28）

- 目标池按系统匹配列表选择即可，不额外加名次相对限制。
- 1733 refresh=1 无限制重随机，CD 短，按 1s 节奏设计。
- 城皮技能在跨战区演习战斗中**生效**；增员类技能抬高出征数量 ⇒ 施放后再组兵，缺员按**快捷出征同款补兵策略**补齐（`core/battle.js` 的 presetFillRef 缺格补兵链 + `feats/battle/quick-attack` 行军侧同源逻辑，非新发明）。
- **败方拉黑**：打输即目标 uid 当日拉黑，默认开启。
- **禁赛期**：周日结算后周一 00:00~01:00 禁设防守/禁攻打/无玩家列表（实测 `nextTime` 恰为周一 01:00，可直接作闸门数据源）；攻打只允许 `nextTime <= now < endTime - guard` 窗口。
- 1734 载荷已逐键实证（`dashcam-rec-20261228T020649` 十战全量）：与 1732 防守 req 同形，`heroCap` 实测恒 0，无 extraArmy/skinId 字段。

## 9. 战力口径实证（待用户点头）

1733 列表的一条目标同时带两个"战力"，量级完全不同（批次1 实测样本）：

| 目标 | 名次 | 外层 `power`（玩家总战力） | `df.list[0].power`（防守队战力） | 防守格兵员 |
| --- | --- | --- | --- | --- |
| 夺宝奇兵 | 93 | 8,103,586 | **21,661,231** | ~16/格 |
| 書院☀旺 | 135 | 3,611,559 | **25,646,521** | ~11/格 |
| 夏至🏝️小鱼儿 | 167 | 16,792,096 | **27,686,150** | ~18/格 |

外层总战力含账号全部资产，与演习里实际要打的防守编成无关（書院☀旺总战力最低、防守队反而最硬）。**建议**：`assess` 的敌方战力 = `Σ df.list[].power`，我方 = 999 实测进攻编成（你昨晚 44.3M 编成打赢 43.1M 的「问天」正是这个口径）。

## 10. 剩余待确认

1. 多编制槽仅决定 `list` 数组长度：`list` 按主题表「用玩家兵」的行逐槽组装（当前主题 5 实测每边只有 1 槽 id=10，所以每次只发一条）。若后续主题出现多槽，MVP 用同一进攻预设套用所有玩家兵槽（军种/英雄白名单逐槽自动过滤）。是否接受？
2. 未上榜（`SelfRank=0`，新一轮刚开始你还没有名次）时游戏侧跳过 1729 直接 1734——本 feat 镜像该分支即可，但该路径暂无录制实证；下轮开榜若方便顺带录一段更稳。
3. `CROSS_ARENA_4C_*`（5101–5108）与买券（1737）本期不做（已在范围外拍板）。

## 11. 分期

- **P0 只读闭环**：1731/1733 拉态 + 10268 订阅 + 面板状态行（名次/剩余次数/倒计时/禁赛窗提示），不发包写动作。可先合。
- **P1 定时攻打引擎**：§5 全链路（1734 载荷已逐键实证；增员补兵走 battle.js 现成链）。配 `tests/feats/cross-drill.test.js`（net stub）+ replay-conformance manifest（以 dashcam-rec-20261228T020649 为对拍基线）。
- **P2 增强**：1732 防守同步按钮化、战报 1736 抽查、卡车克制逻辑下沉 core 后回灌。
