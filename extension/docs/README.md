# extension/docs — 核心 API 设计文档与决策记录

`src/core/` 里的底座模块（battle / march / player / …）承载的是跨 feat 复用的设计决策：数据来源口径、与游戏运行时的边界、降级策略。这些内容既不适合塞进产品级 [README](../README.md)，也不该只活在源码头部注释里（检索性差、版本一挪动就散落）。本目录按「一个核心 API 一篇文档」收拢它们；跳模块的架构级取舍则收在 [`adr/`](adr/)（见下文「决策记录」）。

> 与仓库其他文档的分工：
>
> - 游戏侧反编译源码与逆向台账 — **游戏怎么实现的**（只读分析素材，作者本机目录，不入库）。
> - `.qoder/repowiki/` — 工具**自动生成**的 wiki（会被重生成覆盖，非手写真相）。
> - 本目录 — **pocketcc 自己的 API 怎么设计的、为什么**（决策与取舍的单一真相，随代码演进手工维护）。

## 文档索引

| 文档                                           | 模块                        | 一句话职责                                                                                  |
| ---------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------- |
| [core/battle.md](core/battle.md)               | `src/core/battle.js`        | 行军发包载荷构造（三场景：快速/普通/活动派兵）                                              |
| [core/march.md](core/march.md)                 | `src/core/march.js`         | 行军统一抽象（取列表/名额/发撤/生命周期），归一 8 个 feat                                   |
| [core/item.md](core/item.md)                   | `src/core/item.js`          | 物品查询/标识薄工具层（持有量/中文名/奖励解析），收口 4 个 feat                             |
| [core/map.md](core/map.md)                     | `src/core/map.js`           | 世界地图常量真相+三系坐标转换+单窗 901 只读查询底座，收口 map-meta/coord 与 3 处 901 探针   |
| [core/cycle.md](core/cycle.md)                 | `src/core/cycle.js`         | A 原语：电平调和循环驱动器（单飞/合并/绝不停摆），已收口 P0 四 feat                         |
| [core/activity-hub.md](core/activity-hub.md)   | `src/core/activity-hub.js`  | B 原语：活动感知总线（841 快照 + 10904/10912 合并 + 3103 重查），已收口 7 feat + city-award |
| [core/claim-runner.md](core/claim-runner.md)   | `src/core/claim-runner.js`  | C 原语：活动领取执行器（协议分派/节奏/退避/回执分类），收口 feat 自建退避                   |
| [core/snapshot-pool.md](core/snapshot-pool.md) | `src/core/snapshot-pool.js` | D 原语：快照观测池（边沿推送即事实、无重放读通道时的入池/键控去重/延迟消耗）                |
| [core/resource.md](core/resource.md)           | `src/core/resource.js`      | 资源田编号真相+只读查询薄底座（groupType/族级天花板/`RESOURCE_MAX_LEVEL`）                  |
| [core/world-state.md](core/world-state.md)     | `src/core/world/state.js`   | 世界态归一层（Kind/Place/Phase/Gen），为 `world` 门控与跨服图降级提供单一真相               |
| [core/reactor.md](core/reactor.md)             | `src/core/reactor.js`       | 功能调度中枢：spec 说明书驱动的生命周期装配、门控重算、`ctx.on.*` 退订托管                  |
| [core/net.md](core/net.md)                     | `src/core/net.js`           | 网络底座：双通道 hook + 三 bus 命名空间 + promise 发包 + req↔resp reqTime 配对              |
| [core/registry.md](core/registry.md)           | `src/core/registry.js`      | 特征存储与运行时编排：descriptor 聚合 + 配置版本化（version/migrate/strictConfig）          |
| [core/storage.md](core/storage.md)             | `src/core/storage.js`       | UID 隔离存储抽象：双 blob + slot + raw 通道 + 每 blob 串行队列 + 上下文失效降级             |
| [core/ui.md](core/ui.md)                       | `src/core/acl/ui.js`        | 原生 UI 开关/回退：OpenUI/CloseUI 主路 + 组件 `close()` 逐层回退兜底（Esc 关窗/回退）       |

> 跨模块 UI 约定：[ui-width.md](ui-width.md) —— 面板窄屏宽度契约（320/360 基准、比例定宽、`npm run ui-audit`）；[daily-status.md](daily-status.md) —— 展开面板状态区规范（顶部状态块每项独立一行、无「状态/设置」小标题、今日数据日界清零持久化、未读回 `—`/0 照写、PC 与 320/360 宽度预算）。

（规划中：core/player.md——后续同类 API 改动时补。）

> 另见：[`feat-控制模式归类.md`](feat-控制模式归类.md) —— 非单篇 API，而是全 feat「控制结构选型」的单一真相（A/B/C/E 四族归类 + 30 秒决策树 + 逐条重构顺序）。
>
> feat 侧协议台账（号段语义 / 闸门常量 / 状态枚举 + 每条判据的实录与反编译出处）也收在本目录，按 feat 一篇：
> [`异能兽培育.md`](异能兽培育.md)（`src/feats/player/beast-breed/index.js`）、
> [`feat-雷达任务.md`](feat-雷达任务.md)（`src/feats/player/radar-task/index.js`）、
> [`feat-战区宝藏.md`](feat-战区宝藏.md)（`src/feats/cq26/excav/index.js`，含「为什么不嗅探地图地块 / 不用 EventCenter」的通道选型取舍）、
> [`feat-霜之密所抢购.md`](feat-霜之密所抢购.md)（`src/feats/cq26/shop/index.js`，含「为何 burst 必须 `gate:false` 裸发 + 本地镜像收敛」「push 与 status 1→2 同秒 ⇒ 无可提前量」的取舍）、
> [`feat-机械制药.md`](feat-机械制药.md)（`src/feats/player/potion-craft/index.js`，制药 lane 单飞排产）、
> [`feat-快速修理.md`](feat-快速修理.md)（引擎 `src/core/repair/` + feat `src/feats/battle/quick-repair/index.js`，英雄免费快速修理 + 医院加速，含「只开免费线」灰度用法）、
> [`feat-采集编队解锁.md`](feat-采集编队解锁.md)（`src/feats/player/gather-preset/`，军10 门控的客户端旁路 + 保存本地托管，含服务端「等级不足」实测与数据边界告知）、
> [`feat-war-dock-mecha.md`](feat-war-dock-mecha.md)（`src/feats/battle/war-dock/mecha/`，世界地图内联**战备坞**的机甲部分：圆环表达维修剩余/出征血量，四手段维修确认气泡，三带吸附拖拽（贴边/居中跟随视口）+ 出征机甲点击定位（flyMarch 失败退回 flyTo 目标点）+ 无双额外机甲口径，含未实证项清单）、
> [`feat-war-dock.md`](feat-war-dock.md)（**战备坞唯一权威文档，以 2026-12-16 代码为准**：产品定位与边界、六类槽功能地图、目录与数据流架构、槽位/分组数据模型与迁移、容器交互标准、槽内容契约、只算不发/单槽单飞/硬闸/对账的动作标准，以及新增槽类型的十二步加槽规范；配套 Skill `war-dock-slot-authoring`）、
> [`feat-war-dock-replenish.md`](feat-war-dock-replenish.md)（战备坞兵种补员手段清单与设置规范分析稿：修复/兵卡/训练/合兵/雷神逐项协议、前置、成本与证据分级，含证据缺口与待确认项）、
> [`feat-war-dock-p4.md`](feat-war-dock-p4.md)（战备坞 P4 补员计划与确认框口径与实现说明：输入就绪度、渠道试算、全链路即时硬闸、跨槽保护、计划对象、坞内确认气泡与降级，明确只算不发）、
> [`feat-war-dock-p5.md`](feat-war-dock-p5.md)（战备坞 P5 发包与对账：渠道权限与证据门槛、计划 v2 可执行句柄、单槽单飞状态机、在途令牌、对账来源、分阶段验收与待确认项；**P5a 已落地**——修复执行委托 quickRepair + 计数对账）、
> [`feat-红包自动领取.md`](feat-红包自动领取.md)（`src/feats/activity/red-bag/`，26FEB 联盟红包聊天边沿领取，含「841 无活动实例故不走 hub/9896」的取证状态表）、
> [`feat-假面舞会.md`](feat-假面舞会.md)（`src/feats/activity/mask-dance/`，2026 万圣节基地宝箱领取，含「协议已实证 + 运行时缺口待探针」的取证状态表）、
> [`feat-夺宝奇兵.md`](feat-夺宝奇兵.md)（`src/feats/activity/cs-hunt/`，事件/技能/组队/战斗装配四面板的逐行源码核验与方案定稿）、
> [`feat-领域寻宝礼包.md`](feat-领域寻宝礼包.md)（`src/feats/activity/domain-treasure-gift/`，领域寻宝限购礼包的每日 200 钻石免费礼包自动兑换：9849 PBV2、type_para3 条目与 extra 配额口径、日戳防重与置灰规则）、
> [`feat-英雄大满贯礼包.md`](feat-英雄大满贯礼包.md)（`src/feats/activity/aureole-gift/`，英雄大满贯「100 钻石特惠礼包」每日兑换：9849 PBV2、para4 条目与 extra 配额口径、截图文案与商店弹层 9623 的区分、日戳防重与置灰规则）、
> [`快捷攻击-XL2钢铁战车.md`](快捷攻击-XL2钢铁战车.md)（`src/feats/battle/quick-attack/index.js` 注册表 `xl2` 场景，**不是独立 feat**：我方/敌方两个钢铁战车面板按 `_isEnemy` 分流 267/268，含录制逐键对过的载荷表与「未实证项」清单）、
> [`feat-夺宝飞船轮次.md`](feat-夺宝飞船轮次.md)（`src/feats/system/map/` 夺宝飞船 tab 轮次列，三级时间锚点 139 arrive / 21380 entry / 雪花 t0 + 38/50/61s 区间推算，含外来船锚点覆盖率实测与降级链）、
> [`feat-卡车争夺-补打.md`](feat-卡车争夺-补打.md)（`src/feats/player/truck-intercept/index.js` 补打池增量：白天「只记不打」入池（`escortTimeEnd` 行驶有效期反编译实证）、窗口内池优先串行消费（6476 直发、零发包预判、拒单不连坐主清单），6476 对池外 truckId 的服务端接受性待 dashcam 实证并附回退方案）。
>
> [`荒芜冰原-巨熊盛宴.md`](荒芜冰原-巨熊盛宴.md)（CQ26 **BWL 线**「巨兽盛宴」玩法说明，feat `cq26Feast` 两腿：礼盒 2106 / 巨熊宝藏 2108）—— 阶段机（GATHER→FEED→SHOW，22032）+ 融冰 2103 / 小游戏 2129 / 能量喂养 22044 / **奖励宝箱**（实体 315；2104/2105 自 2026-12 并入 `cq26WlChest`）逐条协议与实录数值；与采集线（NWL）互斥独立。
>
> [`acl-cq26-荒芜冰原.md`](acl-cq26-荒芜冰原.md)（`src/core/acl/game-data.js` 的 NWL 区段，**待实现**）—— 荒芜冰原 2111~2130 / 22071~22077 字段字典与投影契约，含「一个分区只有一种玩法」「`k` 就是 `wkid`」「`todayCanGatherTime` 是剩余、`todayCollectDuration` 是已用」等判据。
>
> [`feat-荒芜冰原-采集.md`](feat-荒芜冰原-采集.md)（**取证中 / 设计中**）—— 采集区域三腿（采集 2114 / 协助 2116 / 盗采 2115）当前的协议实证、扫描策略与调度设计；字段表指向 [`acl-cq26-荒芜冰原.md`](acl-cq26-荒芜冰原.md)，挑战区域指向 [`荒芜冰原-巨熊盛宴.md`](荒芜冰原-巨熊盛宴.md)。
>
> [`feat-kvk-season-c4-c8.md`](feat-kvk-season-c4-c8.md)（**M0 公共底座、M1 与 M2 已落地（2026-12-24）；M3–M5 待开工；5131 面板响应与手动单次攻击 902/10053/10021 写路径已实机录制校准，§3.1 清单 2/3 部分校准，攻击后 5131、击破/复活、其余实机录制/回放与对账按用户 2026-12-24 决定跳过（未验证，保留为已知缺口）；击败混乱之源体力不足自动补药已按八次反馈移除（无 815 链路，体力不足仅停手等自然回体）；单版面六页设置预览已产出待确认；宝藏卡车移出本期并已由 M1 删除；2026-12-23 三次专项核对 live 真实配置表（ResVer 1.5.13073）+ 2026-12-24 七次反馈修正（击败混乱之源去掉自动撤田、堡垒电站去掉每日建造上限、中立区采集仅地图点选/去掉方舟期间不田/新增队列不够时撤普通田、自动打野两套黑暗怪共存复核待实机、方舟争夺仅撤普通田、预览 select 暗色自绘箭头与卡片文案精简）+ 2026-12-24 八次反馈（移除击败混乱之源体力不足自动补药、剩余实机验证按用户决定跳过且不伪造验证；未改 `mockups/kvk/*` 仍保留旧预览）**：见 [mockups/kvk/kvk-settings-preview.html](mockups/kvk/kvk-settings-preview.html)、三张单版面截图 [screens/board-320.png](mockups/kvk/screens/board-320.png) / [screens/board-360.png](mockups/kvk/screens/board-360.png) / [screens/board-390.png](mockups/kvk/screens/board-390.png)，以及可单独发手机的三张真实比例独立地图 [maps/c4.png](mockups/kvk/maps/c4.png) / [maps/c8.png](mockups/kvk/maps/c8.png) / [maps/c8s2.png](mockups/kvk/maps/c8s2.png)）—— KVK 赛季（四国/八国）五项功能（按功能优先级：击败混乱之源 / 堡垒电站 / 中立区采集（新建 `kvkGather`，非中立区普通田复用既有 `auto-farm` 的 KVK 模式） / 自动打野（复用既有 `auto-hunt` 的 KVK 模式，仅 4/8 国独有野怪） / 参与方舟争夺（含竞品 B `c8arkFight` 全功能点对照）；宝藏卡车已从设计/预览移除，M0 遗留只读骨架由 M1 删除）的落地规划：「先按竞品实现复刻、实机验证后补」的证据口径、游戏源码证据与公开玩家攻略交叉印证、公共底座（`feats/kvk/` 分组、`kinds:['kvk']` 门控、`kvk` 菜单类别与 `kvkOpen` 闸门、协议 registry / 只读 ACL 投影 / 探针已按 M0 落地）、**§2.6 四国/八国玩法边界与现有 71 个 feat 的开放矩阵（已开放/本期扩展/建议开放/保持关闭）**、小屏交互规范（§2.4 强制）、**三次核对 + 四次反馈修正结论**：中立区真实表 C4 8 区 / C8 10 区 / C8S2 18 独立区（A–H、J–S 跳过 I，G/P/L/C 四独立、`er_kvk_ark_resource` type=2 显式映射、无多边形/合并区）；方舟真实表 C4 4 座（2 批 2+2 `param1=1/2` first 93600/180000）/ C8 有效季 4 座（同批 `param1=9`、s3–4 `param1=13` first 93600）/ C8S2 10 座（3 批 4+4+2 `param1=4/5/6` first 93600/180000/1216800，每场 3600 战斗 + 82800 休战 = 86400 日周期；不是同时 10 座也不是 4 座），旧 `kvk_ark` 0 行；真实世界尺寸 `cols×224 × rows×81`（C4 `143360×103680 px` 112:81 横图叠加 `diamondMap` 菱形、C8 `86016×124416 px` 56:81 竖图、C8S2 `128128×92664 px` 112:81 横图），游戏 HUD 方形 180×180 小地图是压缩显示，预览与独立地图改按真实世界宽高比画布 + 底图 `object-fit:fill` 拉伸还原，marker 百分比 `left=x/(2×cols)`、`top=y/rows` 不变（活动手绘面板另成一套）；击败混乱之源保留 7 行只读状态与三形态战斗预设（陆军/海军/空军 0 不攻打 / 1–8 战斗N；七次反馈已去掉自动撤田，八次反馈已移除体力不足自动补药，体力不足仅停手等待自然回体）；自动打野按 `MONSTER_GROUP` 序 + 形态/赛季 `130137` 动态派生清单（C4 7 行 / C8 s0 3 行 / C8S2 7 行，切图切季重算，C8 s1+ 切 `9001/9002`），星级怪 1–5 星与 `910032` 折算、动态等级与战锤 `1029` 十级档三层口径；2026-12-24 共存复核：客户端静态源码与 live 表仍同时命中两套（C4/C8S2 `9021–9024` 与 `9031/9032` 或 `9131/9132`；C8 s0 仅 `9201/9202`），无法证实不会同时出现，预览据实保留并待实机面板/906 裁决；方舟双轨、军功/加速/通知口径冲突、C8S2 `ark_id_v1` 错位与 C8 s1 `type=1` 跨形态 id 复用异常；堡垒电站改为双派兵模式（`single` 单兵最低级 1 支 + `maxTeams` 最多派几队 / `preset` 指定队列列表保留，原生 `defend_alliance_15` 仅查在途、`more=false` 每站 1 队），去掉每日建造上限（无 `time`/配额行，状态区 3 行，不再查 `5151`），删除补兵开关与 `replenish`，增加固定无开关的「剩余容量自动裁剪」（`remaining = force_capacity − army_size`，余量 ≤ 0 跳过、超限裁剪，单兵固定 1 支仅余量 ≥ 1 才派、指定队列从末尾格位向前扣减/移除，原生 KVK 建筑入驻不裁剪，由 pocketcc 在 `MARCH_WORLD_POINT(902)` 的 `armyListNew` 前裁剪）；中立区采集与方舟小地图新增自身位置 marker + 图例（`UserData.WorldCoord` 主 / `ALLIANCE_GET_ALL_COORDS.my` 备、同一投影、未读回不画点显示 `—`）；中立区采集去掉技能自动装配、行改四段、加速留空或 0 显示「不加速」且不调用 `920`，加速使用 KVK 专属道具（`140005`：C4/C8S2 `5200044/5200045` 曙光 25%/50%，C8 `6200035/6200036` 永恒 25%/50%，普通 `520001/520002` 不用），`920` 显式传当前形态专属 `itemId`；七次反馈改为仅地图 marker 点选区域（去掉底部字母 checkbox 排）、去掉方舟期间不下田 `arkPause`、新增队列不够时撤普通田单勾选 `recallFarm`（默认未勾，不撤中立区）；方舟改为队列设置主体（动态队列行、目标 1号–N号多选、仅败退轮换 `onReturn` 默认 / 每场轮换 `perRound` 两种，每场轮换打赢/轮空主动 `RECALL_MARCH(904)` 等 `856`/`MARCH_INFO` 确认回城再派、失败挂起限频、无 `marchId` 不盲发，移除百分比补兵/战力阈值召回/加速，七次反馈去掉中立区撤离、改为仅撤普通田单勾选 `recallFarm`（默认未勾）），并核验方舟 15 秒未在客户端静态源码证实（`TO_KVK_WORLD_BUILD(41)`→`MARCH_WORLD_POINT(902)` 无时间参数、到达时间取 `MARCH_INFO`、线上仅上限 `kvk_ark_march_time_max=25;25;25;25`，设计不硬编码 15 秒、提前量参数化默认 30s）、加速拦截仅旧 `HOT_SPRING(70)` 而新 41 型未拦（不做加速为产品取舍）；逐项待实机验证清单与证据缺口总表；预览 notes 9 节（内嵌/链接三张独立地图 PNG，地图卡 caption 亦带 `maps/{form}.png` 链接），回归 18 组布局量测 0 issues、341 项交互断言全通过、0 页面错误；预览修复 `select` 暗色自绘箭头（`appearance:none` + 内联 SVG + `color-scheme:dark`）并精简卡片提示（实现细节移入 notes、卡片无实现词）；**2026-12-24 M1 落地**：删除 `kvk-treasure-car` 与菜单卡片，`kvk` TAB 收敛 4 卡片（击败混乱之源 / 堡垒电站 / 中立区采集 / 参与方舟争夺）并改 `kvkGather` label「中立区采集」；`kvkGather` M1 占位（精确 defaults、4 行只读状态、无网络/发包/定时器）；`kvkWorldBoss` M1（7 行只读状态 + 三形态预设 + 原生网关/单飞；生产 `WORLD_BOSS_LIVE_READY=false` 零 5131/902、不写本地配额，`运行状态` 诚实显示停用/待实机校准不发包；八次反馈已移除体力不足自动补药）；ACL 补 `kvkWBANOptional` 保留真实 0；协议注册 5131（2026-12-24 实机录制校准：`boss[]` 平铺、`kvkBossCanFight:number 5`、`rewards[]`、`boss.id ↔ area_id`）且保留 902/10021 人工标注并补 10053 的 `kvk-world-boss` usage（902/10021/10053 按实机标注；815 不再有 `kvk-world-boss` usage，协议定义保留供其它 feat 使用）；UI 快照 `feat-kvk-status` 7 行与新增 `feat-kvk-gather-status` 4 行经人工 diff；单测 35 例（worldboss 30 + gather 5）+ ACL 17 例 + 协议 5 例全通过，`npm run verify` 9/9（52.6s，报告 `.ci/reports/20261224-023455/report.md`）；2026-12-24 实机只读探针与 dashcam 已录 5131 校准（C8S2 第 2 赛季，`form=c8s2`/`seasonId=2`/`openStatus=3`/`kvkWBAN=0`/`140007=5`/`140041=5`/`tablePrefix=er_`；5131 响应 `kvkBossCanFight` 实测 number 5、`boss[]` 8 行平铺无 `extData`/坐标、`rewards[]` 10 档；配套校准 `parsePanelData`/`panelCanFight`/`resolveBossCoord`（`boss.id` 回退 `area_id`）/`kvk_boss.level` 动态形态；2026-12-24 用户手动单次攻击录制：902 `MARCH_WORLD_POINT` `marchType=73`（目标 320,60）、10053 `{"kvkWBAN":"1"}`（先于 902 应答）、10021 Action 75→70 `reason:"WORLD_BOSS_KVK"`、10018 `wb.id=1` 确认 `boss.id ↔ area_id ↔ 坐标`、10163/10264 与约 50s 回城 `state:4`，据此增 10053 只读刷新（`handleUserDataPush` 仅刷新 UI 不本地记账/不发包）；生产 `WORLD_BOSS_LIVE_READY=false` 仍关闭、未由扩展发任何 5131/902（自动补药已移除，无 815 调用）；**§3.1 清单 2–8 仅部分校准，剩余实机验证项（攻击后 5131、击破/复活、每日重置、非本服/结束态拒因、共享 `march.attack` 的 `break:0` 兼容性等）按用户 2026-12-24 决定跳过（未验证，保留为已知缺口），其余实机录制/回放与对账未完成，M3–M5 待开工，未伪造验证/录制夹具，未修改 `mockups/kvk/*`（仍保留旧自动补药预览），未 commit/push**；**2026-12-24 M2 落地**：`kvkAllianceTower` 堡垒电站实现 6 键配置、3 行只读状态与双模式设置区、1453/856 只读查询 + 13201/10452 重扫 + 902（marchType 40）引擎与 `clipPlan` 剩余容量裁剪、30 例单测、协议注册 1453/13201/902/10452 标注与 UI 快照 `feat-kvk-alliance-tower-status/fields`（46 文件、`ui-audit` 193 用例 0 FAIL）、`npm run verify` 9/9 通过；生产 `ALLIANCE_TOWER_LIVE_READY=false` 零 1453/856/902，§3.2 待实机项按决定跳过并诚实标为未验证/已知缺口，未伪造录制/夹具，未修改 `mockups/kvk/*`，未 commit/push；**2026-12-24 九次反馈**：按用户反馈打开两个 feat 的生产发包含闸（`WORLD_BOSS_LIVE_READY=true`、`ALLIANCE_TOWER_LIVE_READY=true`，未校准链路按决定跳过、保持未验证，测试仍注入 `liveReady:false` 验证 fail-closed；运行状态启用后显示「运行中」）；移除击败混乱之源与堡垒电站全部说明 note（仅保留设置控件与短 hint/title）；堡垒电站新增「队列不足时撤采集队」`recallFarm`（默认勾选，7 键配置：普通田 3 / 机械田 26 可撤，排除驻井 35、领域寻宝 180 与遗迹田，队列不足且有可派目标时发 904 一次一条、待撤去重、回城/856 对账后重扫再派 902，不加速），单测 tower 36 + worldboss 30 全通过，UI 快照 `feat-kvk-alliance-tower-fields` 更新，`npm run verify` 9/9 通过；**2026-12-24 十次反馈**：堡垒电站移除 `more`/`prior` 的 preset-only `showIf`（单兵与指定队列两模式均显示并生效，修复单兵看不到候选站优先级/允许同站多队），`team` 战斗预设改 `multiopts` opt-in `chips:true` 4 列胶囊按钮（选中蓝底 ✓、全选/清空胶囊化，仅堡垒电站启用、不影响其它 feat），补充单兵 `prior/more` 联动单测与 `feat-kvk-alliance-tower-fields-single` 快照（47 文件、`ui-audit` 197 用例 0 FAIL、tower 37 例、`npm run verify` 9/9 全量 2420 例通过）；**2026-12-24 十一次反馈**：堡垒电站改为单拍一次 1453+856 快照后拍内批量派兵（单兵按 `maxTeams - occupied`、指定队列预构建多预设并按英雄/pending 去重，拍内 902 串行间隔 2s，失败停止本拍并保留已成功 pending），队列不足先派可用空闲名额再按缺口批量 904 撤普通田/机械田（pendingRecall 覆盖部分缺口只补剩余），904 成功后 2s 短同步并以回收队 ETA + 1.5s 安全垫排下一拍（无 ETA 15s、失败 30s、空闲 180s 兜底）；`core/march` 856 播种同步建立 `_known` 基线使首次 10019 到家可触发 `onHomeReturn`，电站 tick 在飞期间收到事件则返回 0 立即补扫；tower 42 例 + `tests/core/march-seed.test.js` 2 例，`ui-snapshot` 47 文件一致、`ui-audit` 197 用例 0 FAIL、`npm run verify` 9/9 全量 2427 例通过（报告 `.ci/reports/20261224-044013/report.md`）；**2026-12-24 十二次反馈**：按账号 `16614106599874` dashcam log/rec 定位 `battle_121505` 军队找不到系单兵同拍第 2 条 902 复用已派出 `armyId 10002`，改为每队 902 前按当前可派部队重建 minimal 并裁剪（30s 后重试已自动选 `20002` 成功），刷新无可用部队则停止本批且保留已成功 pending、不触发撤田；tower 44 例 + `tests/core/march-seed.test.js` 2 例，`npm run verify` 9/9 全量 2429 例通过（47.8s，报告 `.ci/reports/20261224-045057/report.md`），修复后实机复测按既有决定跳过并保留为已知缺口；**2026-12-24 十三次反馈**：按用户纠正「距离最近优先应为每一次派遣重新计算最近可派距离」重写堡垒电站分配，每队派遣前按当前剩余容量重新排序候选站，`more=true` 不再因己方在途/已入驻/pending 排除电站（仅受剩余容量与 `maxTeams` 约束，同拍同站连续派 902 间隔 2s），`more=false` 仍每站只留 1 队；新增 `countPendingAt`/`pendingTroopsAt` 与同站 pending 递增 `baseObserved` 结算防重复占位；`more` hint 改为「开启时按容量允许同站多队；关闭时每站只留 1 队」并重生成 47 份 UI 快照；tower 45 例 + `tests/core/march-seed.test.js` 2 例（新增单兵 `prior=1 more=true maxTeams=4` 容量足够 4 队同派最近站、余量不足改派第二近站回归），`npm run verify` 9/9 全量 2430 例通过（38.3s，报告 `.ci/reports/20261224-050347/report.md`）；`more=true` 同站首队在途时继续发 902 的服务端接受性尚未实机验证，按既有决定保留为已知缺口；未改 `mockups/kvk/*`、未 commit/push；**2026-12-24 十四次反馈**：堡垒电站接入联盟聊天 chat push（`ctx.on.chat('push')` 识别 `fu='-1'` 且模板 key `kvk_alliance_info_001` 的电力站/联盟堡垒放置消息）触发只读重扫，tower 46 例、全量 2431 例通过；**2026-12-24 十五次反馈**：按用户要求移除堡垒电站「队列不足时撤采集队」`recallFarm`（配置/设置项、904 撤采集队、`pendingRecall`、回城 ETA 唤醒），队列不足只派当前空闲名额并记录 `no-free-slot` 等下一拍，保留回城/13201/10452/chat 放置/在飞事件重扫，配置严格 6 键并丢弃历史 `recallFarm`，tower 39 例、`npm run verify` 9/9 全量 2424 例通过（52.4s，报告 `.ci/reports/20261224-054214/report.md`）。
>
> [`feat-荒芜冰原采集.md`](feat-荒芜冰原采集.md)（**历史稿，已重构**）—— 旧 `cq26WlGather` 的设计定稿：为何一个 feat 三腿合一、`2201→2120→901` 三层扫描的成本口径、三腿谓词与配额、对拍规则表。该实现已重构为 `cq26WlMine`「荒芜冰原矿区」（`src/feats/cq26/wl-mine/`），`legs.*`/`reserveSec`/`recallOnMature`/`speedUp` 全部废弃、配置经 v1→v2→v3 的 `migrate()` 折算，本篇仅作对照留档。

## 决策记录（`adr/`）

跨模块的架构级取舍——那些「后来者会问为什么不是另一种做法」且难以逆转的决定，一篇一个，按序编号，放 [`adr/`](adr/)：

| 编号                                                 | 决定                                              | 状态           |
| ---------------------------------------------------- | ------------------------------------------------- | -------------- |
| [ADR-0001](adr/0001-uid-gated-build-distribution.md) | 构建期按 UID 出授权包                             | 已被 0002 取代 |
| [ADR-0002](adr/0002-remote-bundle-delivery.md)       | 远程下发 bundle（薄壳 + OSS 远程体）              | accepted       |
| [ADR-0003](adr/0003-release-channels.md)             | 发布通道是版本号之外的独立维度                    | accepted       |
| [ADR-0004](adr/0004-asymmetric-update-signing.md)    | 远程体验签改非对称（ECDSA P-256）与存量壳兼容迁移 | accepted       |

与 `core/*.md`「一个 API 一篇」的分工：ADR 记的是**整体形态与有意反转**（为什么承担远程下发风险、为什么通道不能进版本号），API 文档记的是**模块内部的取舍**。新增一篇的格式与「什么时候值得写」见 skill `domain-modeling`。

## 统一模板（八节）

每篇 `<api>.md` 按以下小节组织，无内容的小节写「暂无」而不是删掉，保证跨篇可对读：

1. **职责与边界** — 这个模块管什么、明确不管什么；对外契约（产出物的字段形态等）。
2. **设计思路与取舍** — 为什么这么设计，**含被否决的备选方案与否决理由**。这节是文档的核心价值：代码能表达「是什么」，只有文档适合沉淀「为什么不是别的」。
3. **API 契约** — 方法签名、参数语义（含默认值与极性）、返回值形态。
4. **场景用法** — 以业务场景组织的调用示例，每个场景给出对应的底层语义。
5. **数据流与降级** — 从输入到产出的路径图；首选路径不可用时（符号漂移等）每档降级行为。
6. **坑与边界** — 实证踩过的坑、易误用处、混用风险。
7. **调试面** — 控制台直接可戳的表达式、日志 tag、探针工具。
8. **变更记录** — 追加式，带日期；重大 API 变更（改默认极性、删方法等）必须留痕。

## 维护约定

- **源码头部 JSDoc 与本目录文档同步改**：JSDoc 保留精简版（签名 + 一句话语义），设计思路与取舍的完整版只写在 docs；改 API 不动对应 `.md` 视为改动未完成。
- 文档内引用游戏源码结论时，只写游戏符号与报文实证，不写本机素材路径、文件名与行号（那些文件不入库，链接必死）。
- 事实以代码为准：文档与 `src/core/*.js` 冲突时，先读码核实，再修文档。
