/**
 * 快捷攻击（reactor 说明书形态）
 *
 * 世界地图打开目标面板时，用键盘快捷键对面板目标发起行军（默认 902 MARCH_WORLD_POINT；
 * 同盟增援类分支走 1205 ALLIANCE_Defend，见下）：
 *   [1]-[8]      以对应战斗预设单次攻击；
 *   Shift+[1]-[8] 三连：第 1 发该战斗预设，随后 2 发最小出征（Battle.plan().minimal()），次间固定间隔 TRIPLE_INTERVAL_MS。
 *
 * 归属分流与「出征上限」（增援类目标都有容量，发多了服务器拒/截断）：
 *   - 玩家城（NWorldCityPopup）：面板自己算好的 `_btnType`（0 ENEMY / 1 SELF / 2 FRIEND，源码实证
 *     `e[e.ENEMY=0]="ENEMY",e[e.SELF=1]="SELF",e[e.FRIEND=2]="FRIEND"`）直接作归属判据——
 *     敌城→attack(902, marchType 13)、自己的城→无动作、同盟玩家城→reinforce(1205, marchType 6)。
 *     `_btnType` 是游戏 onShow 里按「本盟 aid / TM teamId / Master teamId / TeamLegend forceId /
 *     Eni·CQ25 forceId / CQ25·CQ26 storm cMid / 默认 aid+cMid」整条链算出来的，与玩家眼睛一致，
 *     不在这里重写判定链（漂移时退回 aid 直比；仍判不了就不发——误打盟友比不发糟糕得多）。
 *   - 增援容量口径（本轮实证定论，两种单位不可混用）：
 *       * 城市/塔/固定建筑/联盟保卫战堡垒 = **士兵数**：城市走 222 `{beReinforceUid}` → `{nowNum,maxNum}`
 *         （dashcam 20261108T180936 seq=2685-2686: maxNum=190，随后 1205 的 armyNum 合计正好 190，
 *         最后一格 30<32 即游戏按剩余容量截断）；塔/建筑/堡垒 = force_capacity vs army_size。
 *       * 遗迹 = **队伍数** cohort_num（WorldSiteDetailPanel.getMarchLimit：仅 isMapBuildingOpen(1,SiteData.Id)
 *         时查 conqueror_battle_building/eni_conqueror_battle_building 的 cohort_num，占用数
 *         = UserData.getMarchDataById(PointId).length）——士兵数不参与该闸。
 *     容量满 → 本串中止（不发也不切皮）；士兵数可热剩余 → 按 pos 逐格截断（与游戏 QuickArmyEnterBtn 同口径），
 *     截完为空则不发。所有容量读取都 fail-open：符号/表/应答不可用 → 视为「不设闸」照发，交服务器判。
 *     各面板的容量来源（逐个源码实证，不通用猜测）：
 *       * 玩家城 = 222 Get_Assistance_Data（NWorldCityPopup.StartAssistance 的入参同源）；
 *       * 塔 = MAP_BUILDING.force_capacity vs 1034 应答 army_size（NWorldTowerPopup.armyHoldLabel）；
 *       * 固定建筑（AVA/八国/中立）= _buildData.force_capacity vs _detailData.army_size
 *         （三面板 AttackCityinfo 的 otherData.nowNum/maxNum 逐字同源）；
 *       * 堡垒 ViewType3 = ALLIANCE_BUILDING.force_capacity vs 1156 应答 march.army_size；
 *       * 遗迹 = cohort_num vs UserData.getMarchDataById(PointId).length（攻/增援同闸）。
 *     **容量闸只挂增援/驻军分支**：游戏 checkAllianceAssistanceMax 与
 *     checkAssistanceArmySpaceEnough 都只在 BattleType===PVP_Alliance_Assistance 时按 nowNum/maxNum 截断，
 *     建筑的 nowNum/maxNum 只进 otherData/展示——攻打分支绝不能截断（截了就是白送人头）。
 *   - 遗迹以外的「增援类同行军」：塔/BuffTower 驻军(TOWER_ASSISTANCE)、八国/AVA/中立固定建筑、堡垒
 *     全部与攻打走同一个 902（marchType 26/41/111·151·171·182/197/30），区别只在归属与容量；
 *     归属分流一律读面板自己算好的按钮态，不重写游戏那条跨服判定链：
 *       * 塔：selfNode/friendNode active → reinforce、enemyNode active → attack
 *         （NWorldTowerPopup.refreshUI/setCampUINode 互斥绘制，hideAll 先全关）；
 *       * 固定建筑：btnAssistance active → reinforce、btnAttack active → attack
 *         （三面板 updateView 开头先把 btnNode 子节点全置 false 再按阵营打开）。
 *     WorldSiteDetailPanel 只登记 ViewType 1（遗迹）与 3（联盟保卫战堡垒）；ViewType 4/6/7（塔/雪人/
 *     CAB 领地）由各自 popup 面板承担或不登记——同一 cls 多视图共用一个 read/gate，必须显式分派。
 *   - 发 1205（defend）的分支强制单波：游戏对同盟城增援有「本人在途该点 → 按钮变撤回」语义
 *     （NWorldCityPopup.onBtn_Assistance 的 getAssistanceMarchId），故该分支必过 uniqueTarget，
 *     且 Shift 三连让位（连发两波第二波必被自己的在途拦）；切皮照常走四相位（增援同样吃出征皮上限与主战皮 buff），
 *     区别只在相位 D：增援部队到达后驻守目标、不会自己返程，归位改挂「到达后的首个非在途态」，不等返程边沿。
 * 一个面板吃两个动作时（钢铁战车「上阵 / 进攻」）不额外占键位：[1]-[8] 仍是预设号，具体发哪个行军类型由
 * spec.branchOf 按面板态分流，Shift 的三连语义在该场景让位（spec.noTriple），见注册表 xl2 条目。
 *
 * 目标区/坐标来自「方案2」：拦截面板 prototype.onShow，游戏原逻辑填好目标数据后我们读它拷成纯标量存进
 * activePanel（默认读 this[spec.field] 的 tileX/tileY；坐标形状不同时由 spec.read 接管，如遗迹面板只有
 * _siteData.X/Y）。面板消失（prototype.onDisable）即清空 activePanel 并收起触屏快捷条。
 *
 * 监听生命周期（机制B）：键盘事件只能挂 window（cc.Node 收不到 DOM keydown），run/pause 挂摘、
 *   运行期常驻（与面板开合解耦，覆盖「feat 恢复前已打开面板」的时序缺口）；activePanel 单引用登记
 *   当前在场面板（一次只展示一个），onKeyDown 再复查 comp.isValid && node.activeInHierarchy 兜底。
 *
 * 触屏入口（移动端无键盘）：目标面板在场时屏幕右侧浮出快捷按钮条（touch-bar.js）——单击=发一波、
 *   长按 0.4s=连发三波，位置可拖动并按账号记住。按钮布局是 3×3 槽位（面板「按钮布局」拖拽排布），
 *   只渲染有数字的格子、空行空列自动收起。显隐由 activePanel + 面板配置 touchBar 三态驱动
 *   （auto=触屏设备显示 / on=始终 / off=关闭），与键盘两路共用 dispatchFire：归属分流/容量闸/
 *   切皮/节奏走同一条 attackFlow，差异只在入口。
 *
 * 依赖游戏运行时只「读 + 发包」，不调任何 Update/Delete 改写类方法（遵守 feat 只读+发包约束）。
 * 部分场景带面板态前置闸（spec.gate，按键瞬间只读复查）：游戏自己会拦的（如夺宝飞船「今日次数已用完」）
 * 不白发包，命中即一行 info 收摊，不发 902。
 * 门控（B 档，可行性报告 §7.2）：places:['base','world']（Home/NWorldMap 场景）+ kinds:['homeland','wushuang','kvk','csb','adp_war']——
 * 基地内同样放行（面板卡片不置灰、在基地打开目标面板/从聊天链接跳到目标时同样可发兵）；跨服战场图里
 * 照样要打（marchApi.resolve 已按战场换算 marchType），秘境由 world 门的 kind===pab 隔离自动拦、征服者球体不在场；
 * 盟决（adp_war，换服重连到对手战区的大地图）同样放行——攻玩家城仍走 NWorldCityPopup→902，marchType=13 原样发
 * （游戏 WorldUtils.dealMarchTypeWithSpecialMarch 只改写峡谷族/遗迹，盟决不换号），与游戏原生出征同包。
 * 属「战斗设置」：快捷战斗只在目标面板开着时按快捷键才发一波，是战斗时的手动辅助，
 * 故不声明 offInCombat（与日常行军自动化相反：战斗模式下仍照常生效）。挂钩对称可还原，功能停用即摘净。
 *
 * marchType 跨服漂移（无双峡谷等跨服战场实测）：注册表里存的是「本服基础值」，发包前经
 * core/game-api.js 的 march.resolve() 按当前战场换算（游戏原生 WorldUtils.dealMarchTypeWithSpecialMarch
 * 优先，符号漂移时降级本地兜底表 MARCH_FALLBACK）——跨服服下直接拿 13 打玩家城会被服务器拒。
 *
 * 出征自动切城皮（可选，默认关）：城皮 buff 收敛到 BattleArmyAddNum(153) → 每格出征上限 → 官方重算器算出膨胀兵数，
 * 而服务器按「发出时刻的上限」收兵、按「到达时刻的皮肤」结算。切皮链分四相位：
 *   A 预切出征皮 → B 902 出征 → C 切回主战皮 → D 按面板「待机皮肤」归位；协议与实测见 core/city-skin.js。
 * 三连按整批切皮：开场只做一次 A，发送流程结束后只要有成功行军就做一次 C。每条成功行军都登记在途，
 * 最后一条销账后才做 D（通常开始返程，驻留型按到达后的状态销账）。波2/波3 用 minimal 陪次数，不单独切皮。
 * 未启用/未选皮/两皮相同/皮未拥有，或开场是默认城皮（skinId 0，1 格藏城）时，本批不发 855、不入切皮账本，仍正常出征。
 * 节奏（报文实证 dashcam 20261126T025211 / 031109 / 034023 / 035440-城皮切换）：服务器把 855 换皮也计入 902 那条
 * `march_time_control_info001`（“操作过快”）全局节奏，且是**一条全局时钟**：距上一发被受理的 855 ≤1.863s 的 902 全拒、
 * ≥2.012s 的全过（15 样本零重叠）。反向：855→855 实测 2.05s / 4.16s 均 ret=0（四场 21 发零被拒），
 * 即切皮自身并不占用一道独立 CD（客户端那道 133310 CD 只装在 CastleSkinChangeView 里，直发 855 不经它）。
 * 因此：每波 902 前都要凑满距**任何一相位**最后一发 855
 * 的 SKIN_MARCH_GAP_MS（不只是本波 A 相——待机归位/在途回切那两发一样占节奏；退避重发也一样再过一道）；三连次间 TRIPLE_INTERVAL_MS；
 * 两个间隔定档 2000（五场 15 样本按结果分隔干净：≤1.863s 全拒、≥2.012s 全过；探测档 1800 已被 dashcam
 * 20261126T035440 证伪：since855 1.37/1.82/1.86s 三发全限流）；每波 902 上线时
 * 把实际间隔记成 `since855` 进日志，日后想再压档直接按「间隔 → 过/拒」对表；仍撞限流 → 同一载荷退避重发（不限流类拒绝依旧“被拒即中止”，不拿空兵白打）；
 * 已激活的切皮批次在 finally 收尾：有成功行军则尝试回主战皮并等待归位；零成功时不做 C，账本为空则按待机档归位。
 *
 * 缺格补兵与英雄闸：
 *   - 英雄闸：预设配了英雄但可派名单有缺（外出/死亡/治疗/驻防，任何原因）→ 该波不发并提示；
 *     首波预设在发包与切皮前同步预检（零发包、不切皮），每个预设 build 后复检兜住竞态。
 *     攻击与增援统一拦；预设本来就没配英雄（如采集预设）不受影响。
 *   - 补兵（随功能常开，范围由预设推导）：adjust 校准后对因兵在外/机甲出征整格被剔的空缺格（及低于
 *     「补兵最低比例」门槛的兵格）补预设普通兵：以预设中本队军种（出征英雄军种投票，平票看战力）最高等级
 *     非机甲兵为上限，从该等级向下找闲置部队补满；该最高级是雷神才允许雷神参与；无英雄的预设按全部预设
 *     兵种的最高级（全局）为上限。本军种没兵退用其它军种（同受上限约束）；补不到保持空缺照常发。
 *     面板「补兵使用雷神兵」勾选=强制允许雷神（battleStrategy.skipLeiShen 时仍排除），未勾选=不传
 *     allowThor，回落本段预设推导。三连波1 照常补，minimal 陪次波天然不补；单兵与原生一键上阵不补。
 */
import { sleep, parseData } from '../../../core/util.js';
import { setCityTrackingControls } from '../city-defense-intel/index.js';
import { createLog } from '../../../core/log.js';
import { game } from '../../../core/game.js';
import {
  march as marchApi,
  gameConf,
  gameData,
  l10n,
  nav,
  ui,
  worldMap,
} from '../../../core/game-api.js';
import { defense } from '../../../core/defense.js';
import { CMD_MOVE_CITY_POSITION } from '../auto-defense/constants.js';
import { reactor } from '../../../core/reactor.js';
import { isTypingTarget } from '../../../core/hotkeys.js';
import { Battle, marchTroopCount } from '../../../core/battle.js';
import { march } from '../../../core/march.js';
import { item } from '../../../core/item.js';
import { SKIN_MARCH_GAP_MS } from '../../../core/march-rhythm.js';
import { createTouchBar, normalizeTouchBarMode, normalizeTouchBarSlots } from './touch-bar.js';

import {
  CMD_MARCH_WORLD_POINT,
  CMD_ALLIANCE_DEFEND,
  CMD_GET_ASSISTANCE_DATA,
  CMD_ALLIANCE_GET_A_BUILDING_INFO,
  CMD_ITEM_USE,
} from './constants.js';
import { createPanelButtonsController } from './panel-buttons.js';
import { normalizeCastleQuickAttackPlan, buildButtonPlanList } from './plans.js';
import {
  IDLE_MODE,
  SKIN_UNSET,
  REASON,
  normalizeSkinSwapCfg,
  beginMarchBatch,
  trackBatchMarch,
  finishMarchBatch,
  loadOf,
  arm as armSkinSwap,
  disarm as disarmSkinSwap,
  selfHeal as selfHealSkinSwap,
  msSinceLastSkinSend,
} from '../../../core/city-skin.js';

/**
 * 可攻击面板注册表（可扩展的唯一入口）：新增一个可攻击面板 = 往此数组追加一条 spec，
 * 快捷键分派 / 面板 onShow-onDisable 钩子 / 发包 / 三连逻辑全部零改动。
 * spec: { key 场景标识, label 日志展示, cls 面板类（game.get(cls).default）,
 *         field onShow 后 tileInfo 落在组件上的字段名,
 *         marchTypes.attack 本服基础 NMarchType（发包前由 marchApi.resolve 做跨服漂移换算）,
 *         marchTypes.attackV2 / .treasure / .alliance 可选：同面板其它实体（按 tileInfo.type 分流，见 pickBranch）
 *           的行军类型兜底值（世界 BOSS 面板一 class 多吃：BOSS_V2→attackV2、宝藏守卫→treasure、联盟机甲→alliance）,
 *         marchMembers 可选：行军类型以游戏 MarchType 枚举成员名为权威源（marchApi.typeOf 运行时取名，
 *           成员名收在 core/game-api.js SYM.marchEnum），marchTypes 数值仅作符号漂移兜底,
 *         gate 可选：按键瞬间的面板态前置闸 (comp, branch)=>string|null，返回串=拒绝原因（不发 902）、null=放行,
 *         branchOf 可选：一个面板吃两个动作时（区别不在地块实体类型，而在面板此刻的状态）由它决定本轮走 marchTypes
 *           的哪个分支键：(comp)=>分支键|null，返回 null=面板没有可做的动作（不发）；缺省走 pickBranch 的实体类型分流,
 *         noTriple 可选：true 时 Shift+[1-8] 不追加 minimal 波（一键一包、重复打同地块必被游戏自拦的场景），
 *         uniqueTarget 可选：true 或 (branch)=>boolean；为真时每一波上线前查「该地块是否已有本人在途行军」
 *           （gate 是同步的，这条要 await march 快照，故落在 attackFlow 里），命中即中止本串，不发也不切皮,
 *         uniqueTypes 可选：string[]（SYM.marchEnum 成员名）或 (branch)=>string[]—— 在途闸只认这些
 *           marchType 的行军，缺省不限（堡垒同游戏口径：任一 AL_MONSTER_DEFENSE 在途即不再发，不看坐标）,
 *         uniqueScope 可选：'tile'（缺省，同地块）| 'any'（同图任意位置，配 uniqueTypes 用），也可写成
 *           (branch)=>'tile'|'any'（同一面板的不同分支口径不同时用，如遗迹堡垒 vs 八国领地）,
 *         verbs 可选：{ [branch]: 'attack'|'defend' }——分支走哪个发包动词；缺省 attack(902)，
 *           'defend' 走 1205 ALLIANCE_Defend（同盟增援），该分支强制单波，切皮照常（但不参与三连陪次）
 *         capacity 可选：容量读取器 (comp,target,branch)=>({now,max,unit:'troop'|'march',blocked?:boolean}|null|Promise)，
 *           null=不设闸（fail-open）；unit='troop' 按士兵数截断，'march' 按队伍数判满；
 *           blocked=true 表示目标明确不可增援（如 222 被拒），本串直接中止
 *         stay 可选：(comp,branch)=>boolean —— 该分支是否「驻留型」（增援/驻军：部队到达目标后驻守、
 *           不会自己返程）。相位 D 对驻留型改挂「到达后的首个非在途态」销账归位（实证：城市增援 2=ARRIVED、
 *           塔驻军 11=OCCUPY），不等 state 3/4；攻打类分支绝不能声明——到达态就是开战，归位必须等返程结算。
 *         read 可选：目标适配器 (comp)=>{x,y,siteId?,serverId?,entityType?}|null——面板把坐标存在非 tileInfo
 *           形状时由它接管（见 readSiteTarget：遗迹面板只有 _siteData.X/Y）；缺省读 field 指向的 tileX/tileY };
 * NMarchType 见 WorldMapCommon 的 MarchType 枚举。
 * @type {Array<{key:string, label:string, cls:string, field:string, marchTypes:object, marchMembers?:object, gate?:function(object,string):(string|null), read?:function(object):(object|null), branchOf?:function(object):(string|null), noTriple?:boolean, uniqueTarget?:boolean|function(string):boolean, uniqueTypes?:string[]|function(string):string[], uniqueScope?:string|function(string):string, verbs?:object, capacity?:function(object,object,string):(object|null|Promise), stay?:function(object,string):boolean }>}
 */
const QUICK_ATTACK_TARGETS = [
  {
    key: 'city',
    label: '城市',
    cls: 'NWorldCityPopup',
    field: 'tileInfo',
    // 一个面板吃两个动作：敌城→攻打(902/13)，同盟玩家城→增援(1205/6)，自己的城→无动作。
    // 归属由面板 onShow 自己算好的 _btnType 分流（见 cityBranch），不重写游戏那条长判定链。
    // 跨服战场攻城的 marchType 漂移仍由 resolve 处理（13→150/170/110/181）；增援 6 不参与漂移。
    marchTypes: { attack: 13, reinforce: 6 },
    marchMembers: { attack: 'attackPlayer', reinforce: 'allianceReinforce' },
    verbs: { reinforce: 'defend' },
    branchOf: cityBranch,
    read: readCityTarget,
    gate: cityGate,
    capacity: cityCapacity,
    // 增援分支必须查在途（游戏此时按钮语义是撤回）；攻打分支保持改前行为（不查）。
    uniqueTarget: function (branch) {
      return branch === 'reinforce';
    },
    // 驻留型：增援部队到达盟友城后驻守（实证 10019 停在 state2=ARRIVED，撤回才返程）
    stay: function (comp, branch) {
      return branch === 'reinforce';
    },
  }, // ATTACK_PLAYER（跨服战场经 resolve 漂移到 150/170/110/181）/ ALLIANCE_REINFORCE（1205）
  {
    key: 'monster',
    label: '野怪',
    cls: 'NWorldMapEnemy',
    field: 'tileInfo',
    marchTypes: { attack: 5 },
  }, // ATTACK_MONSTER
  {
    key: 'nMonster',
    label: '新野怪',
    cls: 'NWorldMapNEnemy',
    field: '_tileInfo',
    marchTypes: { attack: 5 },
  }, // ATTACK_MONSTER
  // CQ26 征服者白须怪（「Lv.N 捣乱的白须」面板 CQ26CBWorldEnemyPop，subpack）：原生 sureAttack 走
  // MarchType.ATTACK_MONSTER（与本服野怪同号 5），坐标就在 tileInfo.tileX/tileY，902 载荷与普通野怪同形。
  // 寒霜抗性不足只是软确认（-10% 伤害照样能打），不设闸；攻击消耗行动能量（onShow 已把
  // enemyInfo.costEnegy 写进 costLabel「-N」），不足时游戏弹 BuyEnergyPanel 不发——这条由 gate 复刻。
  {
    key: 'cq26Monster',
    label: 'CQ26白须怪',
    cls: 'CQ26CBWorldEnemyPop',
    field: 'tileInfo',
    marchTypes: { attack: 5 },
    gate: cq26MonsterGate,
  }, // ATTACK_MONSTER
  {
    key: 'mine',
    label: '矿点',
    cls: 'NWorldResourcePopup',
    // 字段名是单下划线 `_tileInfo`（源码 onShow 首参落这里；写成 tileInfo 会永远读不到坐标、快捷键静默失灵）
    field: '_tileInfo',
    marchTypes: { attack: 3 },
    // 以游戏 MarchType 枚举为权威源（GATHER_RESOURCE=3）；数值仅符号漂移兜底
    marchMembers: { attack: 'gatherResource' },
    gate: mineGate,
    // 采集 = 驻留型：部队到达后进 GATHERING(5) 一直采集，不会自己返程（满载/手动撤回才回），
    // 相位 D 必须挂「到达后的首个非在途态」；否则待机皮要等 15 分钟看门狗兜底（真机反馈：下资源点后不回待机皮）。
    stay: function () {
      return true;
    },
  }, // GATHER_RESOURCE 位（无主采集/盟友帮忙采/敌方抢采同号，游戏 AttackPVR 一个包）
  // 世界 BOSS 面板（一 class 吃四实体，按 tileInfo.type 分流，口径同游戏 WorldBossDetailPanel._onClickAttackBtn）：
  //   普通 Boss(11)=ATTACK_WORLDBOSS(14)；BOSS_V2 实体(298)=ATTACK_WORLD_BOSS_V2(298)；宝藏守卫（高级/低级，
  //   实体 TREASURE_MAP_WORLD_BOSS=32）=ATTACK_TREASURE_MAP_WORLD_BOSS(36)；联盟机甲（老版，实体 ALLIANCE_BOSS=17）
  //   =ALLIANCE_BOSS(18)。行军类型走游戏枚举成员名；18/298/36 均不参与跨服漂移（dealMarchTypeWithSpecialMarch
  //   只改写 ATTACK_PLAYER/THRONE/WORLD_SITE）。V3 机甲是另一套实体与面板（NWorldMapAllianceBossV3），不会命中本钩子。
  {
    key: 'boss',
    label: '世界BOSS/守卫/机甲',
    cls: 'WorldBossDetailPanel',
    field: 'tileInfo',
    marchTypes: { attack: 14, attackV2: 298, treasure: 36, alliance: 18 },
    marchMembers: {
      attack: 'attackWorldBoss',
      attackV2: 'attackWorldBossV2',
      treasure: 'attackTreasureMapWorldBoss',
      alliance: 'allianceBoss',
    },
    gate: bossGate,
  },
  // 夺宝飞船（截图中「XX小队的夺宝团」弹窗）：点世界地图 pointType=133 的点打开
  // NWorldMapCrossTreasure（NWorldMapTileClickUtils.clickCrossTreasure），「拦截」按钮走
  // BattleType.CROSS_TREASURE_ATTACK_TREASURE → 902 marchType=138 CS_ATTACK_TREASURE（实录实证：
  // 应答 target.targetType=133、body 与其余场景同形，无额外字段）。坐标取 onShow 填好的 _tileInfo.tileX/tileY。
  {
    key: 'csShip',
    label: '夺宝飞船',
    cls: 'NWorldMapCrossTreasure',
    field: '_tileInfo',
    marchTypes: { attack: 138 },
    marchMembers: { attack: 'csAttackTreasure' },
    gate: csShipGate,
  },
  // 王者遗迹（截图中「王者遗迹—守卫（西）」）：点世界地图遗迹点走 NWorldMapTileClickUtils.clickWorldSite，
  // 开 UIDataInfo.WorldSitePanel（prefab WorldSitePanelNew，组件类即 WorldSitePanelV4；bundle __subpack）。
  // 目标坐标不在 tileInfo 而在面板自己按 siteId 取回的 _siteData（X/Y，故需 read 适配器）；单人攻击链
  // onAttackClick → canAttackFortress → GameTools.WorldSiteMarch → CommonTools.sureSendWorldSiteMarch → 902
  // marchType=WORLD_SITE(17)，遗迹战时由游戏漂到 CONQUEROR_ATTACK(103)（故 resolve 要拿 siteId）。
  // 同一个面板按归属是两个动作：别盟/无主→攻打（onAttackClick），己盟占领→增援（onReinforceFight /
  // btnReinForce 进的详情面板），两者最终都调 WorldSiteMarch(siteData) → 同一包，差异由 siteGate 分闸承担。
  // relicRuleVersion!==1 的新规则遗迹走 WorldRuinedbuildPanel（bundle activity/ActivityRuined，未逆向），本钩子不命中。
  {
    key: 'site',
    label: '王者遗迹',
    cls: 'WorldSitePanelV4',
    field: '_siteData',
    marchTypes: { attack: 17 },
    marchMembers: { attack: 'worldSite' },
    read: readSiteTarget,
    gate: siteGate,
    // cohort_num 约束「我方到该点队伍数」，攻/增援同闸（WorldSiteDetailPanel 出师表同口径）
    capacity: siteCapacity,
    // 己盟遗迹增援 = 驻留型（部队驻守遗迹不回程）；攻打不声明（归位须等返程结算）
    stay: function (comp) {
      return siteMine(comp);
    },
  },
  // 同一系列的「遗迹出兵详情」弹窗（WorldSiteDetailPanel，由 V4 面板的 onCollect/onReinforce 调
  // ShowWorldSiteView(PointId) 开）：同一个 cls 吃多个视图，只登记两个确定的征兵视图——
  //   ViewType=1（遗迹）：onFightClick → GameTools.WorldSiteMarch(SiteData) → 902 WORLD_SITE(17)；
  //   ViewType=3（联盟保卫战堡垒，ShowALDefenderMonsterView）：onFightClick 先扫任一 AL_MONSTER_DEFENSE
  //     在途（不看坐标）→ alMonsterSiege 活动闸 → 1156 取 march.army_size → 902 AL_MONSTER_DEFENSE(30)，
  //     目标坐标 = _TileInfo.extData.pt（不是 tileX/tileY）。
  //   ViewType=5（八国联盟领地，ShowKVKAllianceTerritory）：即电力站/堡垒面板的「支援」进的那张出兵界面，
  //     出兵键走 kvk_Assembly：marchType 同号 TO_KVK_ALLIANCE_BUILD(40)、targetPos = extData.rpt || pt
  //     （新地图系统下 rpt），nowNum=_detailData.army_size、maxNum=KVK_BUILDING[bid].force_capacity；
  //     地块类型非 KVK_ALLIANCE_FLAG/FORTRESS 时游戏会改发 41，但本视图只由那两个地块的面板打开，故取 40。
  //     在途闸同游戏（只认同为 40 的行军、同地块），支援=驻留型。
  // 其余视图（2/9 王座、4/6 塔·雪人、7 CAB 领地、10/11 边境、12 GVE 怪）一律不登记：同一 cls 只能一个 spec，
  // 靠 branchOf 把非出兵视图挡在门外，避免对象池残留 SiteData 被当成遗迹发出去。
  {
    key: 'siteDetail',
    label: '遗迹/堡垒/八国领地出兵详情',
    cls: 'WorldSiteDetailPanel',
    field: 'SiteData',
    marchTypes: { relic: 17, fort: 30, territory: 40 },
    marchMembers: {
      relic: 'worldSite',
      fort: 'alMonsterDefense',
      territory: 'toKvkAllianceBuild',
    },
    branchOf: siteDetailBranch,
    read: readSiteDetailTarget,
    gate: siteDetailGate,
    capacity: siteDetailCapacity,
    // 在途闸按分支收窄：堡垒口径是全图任一在途即停（不看坐标），领地口径是同地块同类行军
    uniqueTypes: function (branch) {
      return branch === 'territory' ? ['toKvkAllianceBuild'] : ['alMonsterDefense'];
    },
    uniqueTarget: function (branch) {
      return branch === 'fort' || branch === 'territory';
    },
    uniqueScope: function (branch) {
      return branch === 'territory' ? 'tile' : 'any';
    },
    // 堡垒增援（联盟保卫战）/八国领地支援 = 驻留型：到达后驻守目标，不自己返程
    stay: function (comp, branch) {
      return branch === 'fort' || branch === 'territory';
    },
  },
  // 机械大师的塔（NWorldTowerPopup，subpack2）：资源塔/兵营/增益塔共用一个面板，本塔与友方塔都在
  // 「驻军」语义（onSelfArmyInClick / onHelpBtnClick → showSiteDetail → armyInCallBack → TOWER_ASSISTANCE /
  // TOWER_COLLECT），敌方走 onAttackBtnClick → ATTACK_TOWER；三条 BattleType 在 RealNBattleModel
  // start_ATTACK_TOWER 里恒发 marchType 26，故只需分归属、不需分行军类型。
  // 归属不重算：refreshUI/setCampUINode 把 selfNode/friendNode/enemyNode 互斥绘制（hideAll 先全关），
  // 直接读面板算好的按钮态——跨服 TM/Master/TeamLegend/Eni 那条 teamId/forceId/cMid 长链不在这里重写。
  {
    key: 'tower',
    label: '机械塔',
    cls: 'NWorldTowerPopup',
    field: '_tileInfo',
    marchTypes: { attack: 26, reinforce: 26 },
    marchMembers: { attack: 'attackTower', reinforce: 'attackTower' },
    branchOf: towerBranch,
    gate: towerGate,
    // 驻军容量：MAP_BUILDING.force_capacity vs 1034 应答 army_size（面板 armyHoldLabel 同源）
    capacity: towerCapacity,
    uniqueTarget: function (branch) {
      return branch === 'reinforce';
    },
    // 驻军 = 驻留型（实证 10019 停在 state11=OCCUPY，撤回才返程）
    stay: function (comp, branch) {
      return branch === 'reinforce';
    },
  },
  // 固定建筑三兄弟（本端阵营→按钮看面板，增援=驻军；敌方→攻打）：
  //   AVA（AVAFixedBuilidngPop，无双峡谷四代共用；源码拼写就是 Builidng）、
  //   八国（NEightCountryFixedBuildingPop，KVK_BUILDING）、
  //   中立（EniNeutralFixedBuildingPop，cnc_map_building）。
  // 三者 AttackCityinfo 组包同构：nowNum=_detailData.army_size、maxNum=_buildData.force_capacity，
  // 并做「同地块同 marchType 在途 → defend_alliance_15」自拦（攻/增援都查）。
  {
    key: 'avaBuild',
    label: 'AVA固定建筑',
    cls: 'AVAFixedBuilidngPop',
    field: '_tileInfo',
    marchTypes: { attack: 111, reinforce: 111 },
    // 四代共用一个面板：marchType 由服旗选（TM→151 / 大师→171 / 传奇→182 / 默认新 CAB→111）
    marchMembers: { attack: avaBuildMember, reinforce: avaBuildMember },
    branchOf: fixedBranch,
    gate: fixedGate,
    capacity: fixedCapacity,
    uniqueTarget: true,
    // 驻军 = 驻留型（同塔：到达后驻守建筑，不自己返程）
    stay: function (comp, branch) {
      return branch === 'reinforce';
    },
  },
  {
    key: 'kvkBuild',
    label: '八国固定建筑',
    cls: 'NEightCountryFixedBuildingPop',
    field: 'tileInfo',
    marchTypes: { attack: 41, reinforce: 41 },
    marchMembers: { attack: 'toKvkWorldBuild', reinforce: 'toKvkWorldBuild' },
    read: readKvkBuildTarget,
    branchOf: fixedBranch,
    gate: fixedGate,
    capacity: fixedCapacity,
    uniqueTarget: true,
    // 驻军 = 驻留型（同塔：到达后驻守建筑，不自己返程）
    stay: function (comp, branch) {
      return branch === 'reinforce';
    },
  },
  // 八国联盟领地建筑（电力站/堡垒，截图里「电力站」那张耐久度/状态/联盟/战区 + 侦察/攻击/集结/超级集结）：
  // 地块类型 KVK_ALLIANCE_FLAG、KVK_ALLIANCE_FORTRESS 在 NWorldMapFactorySettings 的 clickTilePopup 里
  // 都指向 NWorldMapTileClickUtils.clickECCanBuilding → 先发 KVK_ALLIANCE_BUILDING_DETAIL 再开
  // NEightCountryCanBuildingPop（subpack2）。注意与上面 kvkBuild 是两个面板两个号：
  // 面板 updateView 按归属二选一——本盟领地且已建成（CanGarrison）摆修/看 + **支援**（btnAssistance），
  // 别盟才摆侦察/集结/攻击（+超级集结看 buff 1101010）。攻击链 onBtn_Attack → AttackPVP → AttackCityinfo：
  // 目标 = tileInfo.extData.rpt || extData.pt（与 kvkBuild 同源，故共用 readKvkBuildTarget）、
  // nowNum=_detailData.army_size、maxNum=KVK_BUILDING[_detailData.bid].force_capacity、
  // marchType **恒** NMarchType.TO_KVK_ALLIANCE_BUILD(40)——本面板 AttackCityinfo 里是写死的常数，
  // 不按 _TileInfo.type 分流（按地块类型 40/41 二选一的是 WorldSiteDetailPanel.kvk_Assembly 领土入驻，
  // 那个面板走另一条链，别把它的规则套到这里）。enemyInfo 只进客户端 BattleData（净化分队筛选/战报显示），
  // 不在 902 body 里（同族 902 组包处只发 marchType/x/y/armyList/armyListNew/heroList/trapList）。
  // 攻打分支不截断容量（同固定建筑口径），故不挂 capacity。
  // 支援分支（本盟领地）。面板上「支援」是 btnAssistance → onBtn_Assistance → judgeKvkIfConnect →
  // NWorldMapUtils.ShowKVKAllianceTerritory(tileInfo, _detailData)（WorldSiteDetailPanel ViewType=5），
  // 那个面板的出兵键最终走 kvk_Assembly：marchType 仍是 TO_KVK_ALLIANCE_BUILD(40)（同号！攻/支援由服务端按归属裁决），
  // targetPos 仍取 extData.rpt || extData.pt，nowNum/maxNum 同源；这里直接把这一跳做成一键，省掉中间界面。
  // 驻留语义：支援部队到达后驻守建筑、不会自己返程，故 reinforce 分支声明 stay。
  {
    key: 'kvkAllianceBuild',
    label: '八国联盟建筑（电站/堡垒）',
    cls: 'NEightCountryCanBuildingPop',
    field: 'tileInfo',
    marchTypes: { attack: 40, reinforce: 40 },
    marchMembers: { attack: 'toKvkAllianceBuild', reinforce: 'toKvkAllianceBuild' },
    branchOf: kvkAllianceBuildBranch,
    read: readKvkBuildTarget,
    gate: kvkAllianceBuildGate,
    // 同地块已有本人在途 → 游戏 AttackCityinfo/kvk_Assembly 第一道闸（defend_alliance_15）就不发，这里照抄。
    // 游戏只认 marchType 同为 40 的行军（别的动作打同一地块不拦），故按成员名收窄，别用裸 true。
    uniqueTarget: true,
    uniqueTypes: ['toKvkAllianceBuild'],
    // 支援 = 驻留型（部队到达后驻守建筑，不自己返程）
    stay: function (comp, branch) {
      return branch === 'reinforce';
    },
  },
  {
    key: 'cncBuild',
    label: '中立城固定建筑',
    cls: 'EniNeutralFixedBuildingPop',
    field: '_tileInfo',
    marchTypes: { attack: 197, reinforce: 197 },
    marchMembers: { attack: 'toCncWorldBuilding', reinforce: 'toCncWorldBuilding' },
    branchOf: fixedBranch,
    gate: fixedGate,
    capacity: fixedCapacity,
    uniqueTarget: true,
    // 驻军 = 驻留型（同塔：到达后驻守建筑，不自己返程）
    stay: function (comp, branch) {
      return branch === 'reinforce';
    },
  },
  // 钢铁战车（XL2 战区对决）：我方龙与敌方龙共用一个面板 WorldDragonKingDuelPop（subpack2，点地块由
  // NWorldMapTileClickUtils 开），「上阵」与「进攻」是两个行军类型。两个按钮在游戏 refreshUI 里互斥绘制
  // （joinBtn 仅「我方龙 + MATCH_DAY」、battleBtn 仅「敌方龙 + FIGHT_DAY」），故 [1]-[8] 由 xl2Branch 看面板态
  // 分流即可，不需额外键位。载荷已由真人录制逐键对过（dashcam 20261126T050256-钢铁战车 seq=2147，应答成功）：
  //   marchType=267、armyList===armyListNew（条目只 pos/armyId/armyNum）、break=0、formation=0、
  //   formationV2=预设军阵号、extraArmy={}、**无 ext 键**；应答为单条行军（9 个兵格共用一个 marchId）。
  // 268 与 267 同出面板 joinBattleClick → start_SH_FIRST_STAGE_DEFEND，只换行军类型号（未录到，同构外推）；
  // 269 FAKE_MARCH 是同地块上的系统假行军，勿混。行军类型以游戏 MarchType 成员名为权威源，数值仅漂移兜底。
  {
    key: 'xl2',
    label: '钢铁战车',
    cls: 'WorldDragonKingDuelPop',
    field: '_tileInfo',
    marchTypes: { join: 267, battle: 268 },
    marchMembers: { join: 'xl2DuelJoin', battle: 'xl2DuelBattle' },
    branchOf: xl2Branch,
    gate: xl2Gate,
    noTriple: true,
    uniqueTarget: true,
  },
];

/**
 * DATACONFIG 配置号：每日可拦截夺宝飞船的次数上限（源码实证 NWorldMapCrossTreasure.onBtnClickAttck：
 * `Number(getDataConfigData(290022)) - pointInfo.fightNum <= 0` → tips cs_treasure266，游戏自己不发）。
 * 取不到配置按 0（不设次数闸，交由服务器拒）。
 * @type {number}
 */
const CFG_CS_SHIP_ATTACK_LIMIT = 290022;

/**
 * DATACONFIG 配置号：每日可领取藏宝守卫（宝藏 BOSS）排名奖励的参战次数上限。源码实证
 * WorldBossDetailPanel.onClickAttackBtn：`_tAttackCount >= getDataConfigData(130168)` 且
 * `UserData.ConfirmAttackTreasure` 仍为真时游戏弹二次确认（treasure_guild_0001=继续攻击将无法获得排名奖励）。
 * 取不到配置按 0（不设闸，交由服务器拒）。
 * @type {number}
 */
const CFG_TREASURE_BOSS_REWARD_LIMIT = 130168;

/**
 * DATACONFIG 配置号：入盟后多久才能攻打联盟机甲（与 JoinTime/ServerTime 同单位，这里原样复刻游戏的
 * 比较式，不假设单位）。源码实证 WorldBossDetailPanel._onClickAttackBtn：`JoinTime + 25009 > ServerTime`
 * 时游戏只弹 allianceMachine038。取不到配置按 0（不设闸）。
 * @type {number}
 */
const CFG_ALLIANCE_JOIN_LIMIT = 25009;

/**
 * DATACONFIG 配置号：打别人联盟机甲时的每日协助次数上限（源码实证同处：`UserData.AlBossHelpCount >= 25014`
 * 时游戏弹 allianceMachine072）。取不到配置按 0（不设闸）。
 * @type {number}
 */
const CFG_ALLIANCE_HELP_LIMIT = 25014;

/**
 * 世界 BOSS 面板前置闸（只读）：按地块实体类型分派，普通/二期世界 BOSS 无闸。
 * 宝藏守卫见 treasureBossGate，联盟机甲见 allianceBossGate。符号缺失时两闸均按放行，交服务器裁决。
 * @param {object} comp WorldBossDetailPanel 组件实例
 * @returns {string|null} 拒绝原因；null=可发
 */
function bossGate(comp) {
  var tile = comp.tileInfo;
  if (!tile) return null;
  if (marchApi.isTreasureBoss(tile.type)) return treasureBossGate(comp);
  if (marchApi.isAllianceBoss(tile.type)) return allianceBossGate(comp);
  return null;
}

/**
 * 宝藏守卫前置闸：只对宝藏守卫生效——今日参战次数已达排名奖励上限、且用户本次登录还没在
 * 面板上点过「继续攻击」（游戏侧 ConfirmAttackTreasure 仍为真，点一下就会被弹确认框）时不代发这个决定，
 * 一行 info 收摊；用户已确认过（该位被游戏置 false）则照发。
 * 面板自己的 _tAttackCount 来自 GET_JION_ALL_RCTIME 应答，未落地时为 undefined（按 0 放行）。
 * @param {object} comp WorldBossDetailPanel 组件实例
 * @returns {string|null} 拒绝原因；null=可发
 */
function treasureBossGate(comp) {
  var limit = Number(gameConf.dataConfig(CFG_TREASURE_BOSS_REWARD_LIMIT)) || 0;
  if (!limit) return null;
  var used = comp._tAttackCount | 0;
  if (used < limit) return null;
  var ud = (dataCenter && dataCenter.UserData) || null;
  // 游戏把「已确认继续」存在 UserData.ConfirmAttackTreasure（默认 true，确认后置 false）；取不到 UserData
  // 时按已确认处理（宁可多发一波，也不因符号漂移把功能按死）。
  if (ud && ud.ConfirmAttackTreasure === true) {
    return 'treasure-reward-cap ' + used + '/' + limit;
  }
  return null;
}

/**
 * 联盟机甲（老版）前置闸：逐条复刻游戏 _onClickAttackBtn 的自拦与面板按钮绘制条件。
 *   1) 不在盟（游戏弹 allianceMachine079）；
 *   2) 入盟时长不足 CFG_ALLIANCE_JOIN_LIMIT（游戏弹 allianceMachine038）；
 *   3) 打别人机甲时：游戏只在「战斗期 abState=1 且已开放协助 help=1」才绘出攻击按钮，否则按钮根本不显示；
 *      协助口径下再查今日已协助次数 CFG_ALLIANCE_HELP_LIMIT（游戏弹 allianceMachine072）；
 *   4) 攻击 CD：onShow 先把 _attackCDEndTime 置 -1 再问 ALLIANCE_BOSS_CD，应答带 time 才回填——停在 -1
 *      意味着 CD 未知（游戏此时点攻击按钮无任何反应），这里同样不发；_attackCDEndTime > ServerTime 是游戏
 *      把按钮置灰的冷却期（cdLabel 显示 allianceMachine015）。体力不足（MONSTER_GROUP.cost_energy）不预校，
 *      与其余场景一致，游戏会弹 BuyEnergyPanel、服务器会拒。
 * 各闸只在对应符号/配置取得到时生效，读不到就放行（宁多发一个被拒的包，不因符号漂移把功能按死）。
 * @param {object} comp WorldBossDetailPanel 组件实例
 * @returns {string|null} 拒绝原因；null=可发
 */
function allianceBossGate(comp) {
  var ud = (dataCenter && dataCenter.UserData) || null;
  var al = ud && ud.Alliance;
  if (!al || typeof al.isInAlliance !== 'function') return null;
  var inAlliance;
  try {
    inAlliance = !!al.isInAlliance();
  } catch (e) {
    return null; // 判定器不可用：交服务器
  }
  if (!inAlliance) return 'not-in-alliance';
  var now = (+dataCenter.ServerTime || 0) | 0;
  var joinLimit = parseInt(String(gameConf.dataConfig(CFG_ALLIANCE_JOIN_LIMIT)), 10) || 0;
  var joinTime = Number(al.JoinTime) || 0;
  if (joinLimit && joinTime && now && joinTime + joinLimit > now) {
    return 'join-cd ' + (joinTime + joinLimit - now) + 's';
  }
  var ext = (comp.tileInfo && comp.tileInfo.extData) || null;
  if (ext && String(ext.allianceId) !== String(al.Aid)) {
    // 别人的机甲：abState 非战斗期或未开放协助时游戏连攻击按钮都不绘出
    var abState = Number(ext.abState);
    var help = Number(ext.help);
    if (!(abState === 1 && help === 1))
      return 'not-attackable abState=' + ext.abState + ';help=' + ext.help;
    var helpLimit = parseInt(String(gameConf.dataConfig(CFG_ALLIANCE_HELP_LIMIT)), 10) || 0;
    var helped = Number(ud.AlBossHelpCount) | 0;
    if (helpLimit && helped >= helpLimit) return 'help-limit ' + helped + '/' + helpLimit;
  }
  var cd = Number(comp._attackCDEndTime);
  if (cd === -1) return 'cd-unknown';
  if (cd > 0 && now && cd - now > 0) return 'in-cd ' + (cd - now) + 's';
  return null;
}

/**
 * 夺宝飞船面板前置闸：逐条复刻游戏 onBtnClickAttck 的三道只读判定，命中即回拒绝原因串、放行回 null。
 * 数据源是面板自己的 7571 CROSS_TREASURE_POINT_INFO 应答（_crossTreasurePointInfo），本函数不发包；
 * 应答尚未落地（面板刚打开）时一律放行——无从判定交给服务器，宁多打一个被拒的包也不误拦能打的目标。
 * @param {object} comp NWorldMapCrossTreasure 组件实例
 * @returns {string|null} 拒绝原因；null=可发
 */
function csShipGate(comp) {
  var info = comp._crossTreasurePointInfo;
  if (!info) return null;
  // 黑名单（游戏弹 cs_treasure489）：实录里服务器多数时候不下发该键，undefined 即假
  if (info.inBlackList) return 'inBlackList';
  // 归属闸：只有 pointSid==本人 ServerId（本服队伍派出的飞船）游戏才绘出「拦截」按钮
  var ud = (dataCenter && dataCenter.UserData) || null;
  var mine = ud && ud.ServerId;
  if (mine != null && info.pointSid != null && Number(info.pointSid) !== Number(mine)) {
    return 'notMyServer pointSid=' + info.pointSid + ';mine=' + mine;
  }
  // 每日次数：fightNum 为今日已拦截次数
  var limit = Number(gameConf.dataConfig(CFG_CS_SHIP_ATTACK_LIMIT)) || 0;
  if (limit && (info.fightNum | 0) >= limit) {
    return 'daily-limit ' + (info.fightNum | 0) + '/' + limit;
  }
  return null;
}

/** @type {number} EnergyType.Action（UserData.getEnergy(1)）：打野/采集消耗的行动能量池 */
const ENERGY_TYPE_ACTION = 1;

/**
 * CQ26 白须怪面板前置闸（只读）：复刻原生 sureAttack 的能量预检——消耗数直接读面板 onShow 写好的
 * costLabel（「-N」，源值 enemyInfo.costEnegy），行动能量不足时游戏弹 BuyEnergyPanel 且不发。
 * 面板数字未落地（costLabel 缺失/读不出正数）或能量池读不到时一律放行，交服务器裁决——与其余闸同口径。
 * 寒霜抗性不足不拦：原生只弹一次确认框（伤害 -10%），确认照样能打。
 * @param {object} comp CQ26CBWorldEnemyPop 组件实例
 * @returns {string|null} 拒绝原因；null=可发
 */
function cq26MonsterGate(comp) {
  var text = comp.costLabel && comp.costLabel.string;
  var cost = Number(String(text == null ? '' : text).replace(/[^0-9.]/g, ''));
  if (!(cost > 0)) return null;
  var e = gameData.energy(ENERGY_TYPE_ACTION);
  if (!e) return null;
  if (e.point < cost) return 'no-energy ' + e.point + '/' + cost;
  return null;
}

/** @type {number} GameDefine.ResourceType.AllianceDuelMine=30：联盟对决矿（游戏换用 Alliance_Duel_Mine_March=164，不是采集 3） */
const RES_TYPE_ALLIANCE_DUEL_MINE = 30;

/**
 * 矿点面板前置闸（只读）：同一套「采集/攻打」动作（902 marchType=3，游戏 AttackPVR 的 GATHER_RESOURCE），
 * 但面板态决定有没有派兵语义——逐条复刻 NWorldResourcePopup.refresh/showNobodyPop 的绘制条件：
 *   - 自己的田（_resInfo.ownerId === 自己 UID）：面板只有撤回/详情/表情，没有采集按钮 → 不发；
 *   - 联盟对决矿（RESOURCE type=30）：游戏走 Alliance_Duel_Mine_March(164)，3 不是它的包 → 不发；
 *   - 无主但落在别的联盟领地（extData.aid 非 0 且非本盟 Aid）：游戏把采集按钮隐藏（showNobodyPop）→ 不发；
 *   - 其余（无主/盟友/敌方）放行：盟友田帮忙采、敌方田抢采，游戏都走同一个 AttackPVR。
 * 面板数据尚未落地（_resInfo 缺）时一律放行，交服务器裁决——与其余闸同口径。
 * @param {object} comp NWorldResourcePopup 组件实例
 * @returns {string|null} 拒绝原因；null=可发
 */
function mineGate(comp) {
  var info = comp._resInfo;
  if (!info) return null;
  if ((Number(info.type) | 0) === RES_TYPE_ALLIANCE_DUEL_MINE) return 'alliance-duel-mine';
  var ud = (dataCenter && dataCenter.UserData) || null;
  var owner = info.ownerId != null ? String(info.ownerId) : null;
  if (ud && ud.UID != null && owner != null && owner === String(ud.UID)) return 'self-mine';
  if (owner === '0') {
    var ext = comp._tileInfo && comp._tileInfo.extData;
    var al = ud && ud.Alliance;
    var aid = ext && ext.aid != null ? String(ext.aid) : '0';
    if (aid !== '0' && al && al.Aid != null && aid !== String(al.Aid)) return 'foreign-territory';
  }
  return null;
}

/**
 * 钢铁战车面板的动作分流（spec.branchOf）：同一个 class 靠「我方龙 / 敌方龙」分两个动作，判据直接读面板
 * 自己算好的 `_isEnemy`（onShow：`Number(_tileInfo.extData.childType)===EDragonKingType.ENEMY`），不重造枚举。
 * 敌龙→进攻（battle）、我方龙→上阵（join）；该阶段能不能真发由 xl2Gate 复查按钮绘制态。
 * @param {object} comp WorldDragonKingDuelPop 组件实例
 * @returns {string} marchTypes / marchMembers 里的分支键名
 */
function xl2Branch(comp) {
  return comp._isEnemy ? 'battle' : 'join';
}

/**
 * 钢铁战车前置闸：逐条复刻 refreshUI 绘制两个按钮的条件与 joinBattleClick 里的自拦，不另造规则。
 *   battle（敌方龙·进攻 268）：battleBtn 只在 `_isEnemy && state===FIGHT_DAY` 绘制，`interactable` 还要
 *     `_fightStateInfo.state===EDuelFightState.FIGHT`（布防期按钮是灰的，游戏自己不给点）；今日剩余次数
 *     `_canFightNum<=0` 时游戏 ShowTips("xl_fight_error_04") 且不发。
 *   join（我方龙·上阵 267）：joinBtn 只在 `!_isEnemy && state===MATCH_DAY` 绘制，其余阶段（开战后/结算/未开）
 *     根本不显示这个按钮。
 * 与其余闸「读不到就放行」相反：这里读的是面板 onShow 已填好的字段，缺了就是没落地，放行只会把一个
 * 游戏一定不会发的包丢给服务器，故按钮取不到时按「不在场」拦，表现为一行 info 日志。
 * @param {object} comp WorldDragonKingDuelPop 组件实例
 * @param {string} branch xl2Branch 给出的分支键
 * @returns {string|null} 拒绝原因；null=可发
 */
function xl2Gate(comp, branch) {
  if (branch === 'battle') {
    var b = comp.battleBtn;
    if (!b || !b.node || b.node.active === false) return 'battle-btn-hidden';
    if (b.interactable === false) return 'battle-btn-disabled';
    if ((comp._canFightNum | 0) <= 0) return 'no-fight-times';
    return null;
  }
  var j = comp.joinBtn;
  if (!j || !j.node || j.node.active === false) return 'join-btn-hidden';
  return null;
}

/** @type {number} NWorldCityPopup `_btnType` 的敌城位（源码 `e[e.ENEMY=0]="ENEMY"`） */
const CITY_BTN_ENEMY = 0;
/** @type {number} 同上：自己的城 */
const CITY_BTN_SELF = 1;
/** @type {number} 同上：本盟/同盟玩家的城 */
const CITY_BTN_FRIEND = 2;

/**
 * FunctionKey **值串**：联盟集结（游戏 onBtn_Assistance 首闸，未开则 tips 100349）。
 * 取 GameDefine 的 `AlliacneAssemlby="reinforcement"`——成员名与值串不同构（源码拼写 Assemlby），
 * 而 UserData.FunctionOn 按值串查 _Switchs（updateSwitch 同键），传成员名会恒差不到而误拦。
 * @type {string}
 */
const FUNC_KEY_ALLIANCE_ASSEMBLY = 'reinforcement';

/** @type {number} 建筑 id：援军/集结营地（无此建筑则游戏不绘增援，onBtn_Assistance 里 2501） */
const BUILDING_ID_ASSIST = 2501;

/**
 * 玩家城目标读取（read 适配器）：城市弹窗坐标就在 tileInfo.tileX/tileY（源码 AttackCityinfo 逐字），
 * 直接复用默认适配器；cityInfo 由具体闸/容量读取器现读面板（这里不重复克降）。
 * @param {object} comp NWorldCityPopup 组件实例
 * @returns {object|null} {x,y,serverId,entityType}；坐标缺失返回 null
 */
function readCityTarget(comp) {
  return readTileTarget(comp.tileInfo);
}

/**
 * 玩家城的归属分流（spec.branchOf）：直接读面板 onShow 算好的 `_btnType`——它是按「本盟 aid / TM teamId /
 * Master teamId / TeamLegend forceId / Eni·CQ25 forceId / 风暴 cMid / 默认 aid+cMid」整条链算出来的，
 * 与玩家看到的「增援/攻击」按钮一致，不在这里重写那条长链。
 * `_btnType` 缺失/漂移时退回 aid 直比（cityInfo.aid vs Alliance.Aid）：仍判不了就回 null 不发——
 * 误打盟友比不发糟糕得多。自己的城恒不下发（游戏也不绘任何出征按钮）。
 * @param {object} comp NWorldCityPopup 组件实例
 * @returns {'attack'|'reinforce'|null} 分支键；null=无可做动作
 */
function cityBranch(comp) {
  var bt = comp._btnType;
  if (bt === CITY_BTN_ENEMY) return 'attack';
  if (bt === CITY_BTN_FRIEND) return 'reinforce';
  if (bt === CITY_BTN_SELF) return null;
  // 面板字段缺失：用 cityInfo 自己判一次（游戏 onBtn_Assistance 的归属链同样是 cityInfo.aid）
  var info = comp.cityInfo || null;
  var ud = (dataCenter && dataCenter.UserData) || null;
  if (!info || !ud) return null;
  if (info.pid != null && String(info.pid) === String(ud.UID)) return null;
  var al = ud.Alliance;
  var aid = al && al.Aid != null && al.Aid > 0 ? al.Aid : null;
  if (aid != null && info.aid != null) {
    return String(info.aid) === String(aid) ? 'reinforce' : 'attack';
  }
  return null;
}

/**
 * 玩家城前置闸（只对增援分支）：逐字复刻 onBtn_Assistance 的两道只读闸，不白发 1205。
 *   1) 联盟集结功能未开（游戏 tips 100349）；
 *   2) 没有援军/集结营地 2501（游戏 tips buildingConfig）——没建这栋楼就根本不能增援。
 * 两道都按三态 fail-open：读不到（null）不拦，交服务器。
 * @param {object} comp NWorldCityPopup 组件实例
 * @param {string} branch 分支键
 * @returns {string|null} 拒绝原因；null=可发
 */
function cityGate(comp, branch) {
  if (branch !== 'reinforce') return null;
  var open = gameData.functionOnValue(FUNC_KEY_ALLIANCE_ASSEMBLY);
  if (open === false) return 'alliance-assembly-off';
  var has = gameData.hasBuilding(BUILDING_ID_ASSIST);
  if (has === false) return 'no-assist-building';
  return null;
}

/**
 * 玩家城增援容量（只对增援分支）：发 222 Get_Assistance_Data（攻/守两路唯一的容量权威源，
 * 游戏 StartAssistance 收到 nowNum/maxNum 后才进 AttackCityinfo）。单位=士兵数。
 * 应答被拒/畸形时回 blocked=true（游戏此时根本不发兵），让本串直接中止而不是连发被拒的 1205。
 * @param {object} comp NWorldCityPopup 组件实例
 * @param {object} target 目标（未用，仅保持签名）
 * @param {string} branch 分支键
 * @returns {Promise<{now:number,max:number,unit:string,blocked?:boolean}|null>}
 */
async function cityCapacity(comp, target, branch) {
  if (branch !== 'reinforce') return null;
  var info = comp.cityInfo || null;
  if (!info || info.pid == null) return null;
  var n = net;
  if (!n) return null;
  var ret = await n.send(CMD_GET_ASSISTANCE_DATA, { beReinforceUid: String(info.pid) });
  if (!ret || !ret.ok) {
    log.info(
      'assist capacity rejected, no reinforce. x=%d;y=%d;code=%d;data=%s',
      target.x,
      target.y,
      ret ? ret.code : -1,
      ret ? ret.data : '-',
    );
    return { now: 0, max: 0, unit: 'troop', blocked: true };
  }
  var d = parseData(ret.data);
  var max = Number(d && d.maxNum);
  var now = Number(d && d.nowNum);
  if (!isFinite(max) || max <= 0) return null; // 上限读不到 = 不设闸（fail-open，交服务器）
  return { now: isFinite(now) && now > 0 ? now : 0, max: max, unit: 'troop' };
}

/**
 * 该地块是否已有本人在途行军（等价面板的第一道闸：`getAllMyMarches()` 比 `target_tx/ty` → ShowTips("xl_fight_error_03")
 * 且不发）。数据源是 march 的内存快照（856 播种 + 10019 边沿维护，稳态零网络），读不到回空数组即「未知不拦」。
 * uniqueScope='any' 时忽略坐标（堡垒同游戏口径：任一 AL_MONSTER_DEFENSE 在途即不再发）；uniqueTypes 收窄
 * 到指定 marchType（符号漂移取不到成员值时退回不限类型，宁可多拦一波不误发）。
 * @param {object} target {x,y}
 * @param {string[]} [types] SYM.marchEnum 成员名列表
 * @param {string} [scope] 'tile'（缺省）| 'any'
 * @returns {Promise<string|null>} 占用中的行军 id；无则 null
 */
async function busyMarchAt(target, types, scope) {
  var ms = await march.list({ cache: true });
  var want = null;
  if (types && types.length) {
    want = {};
    for (var t = 0; t < types.length; t++) {
      var v = marchApi.typeOf(types[t], 0);
      if (v) want[v] = true;
    }
    if (!Object.keys(want).length) want = null;
  }
  for (var i = 0; i < ms.length; i++) {
    var m = ms[i];
    if (!m) continue;
    if (want && !want[m.type]) continue;
    if (scope !== 'any') {
      if (!m.target || m.target.x !== target.x || m.target.y !== target.y) continue;
    }
    if (march.isOccupying(m)) return m.id;
  }
  return null;
}

/**
 * 士兵数汇总（Battle().build() 的 armyListNew 各格 + extraArmy）。
 * @param {object} data MarchData
 * @returns {number}
 */
function sumTroops(data) {
  var sum = 0;
  var list = (data && data.armyListNew) || [];
  for (var i = 0; i < list.length; i++) sum += list[i].armyNum | 0;
  var extra = data && data.extraArmy;
  if (extra && extra.armyId) sum += extra.armyNum | 0;
  return sum;
}

/**
 * 按剩余容量截断出征部队（游戏 checkAllianceAssistanceMax / checkAssistanceArmySpaceEnough 的「多退少补」）：
 * 按 pos 顺序逐格占满，最后一格截到剩余数（截到 0 的格移除），extraArmy 排最后截。
 * 就地改写 data.armyListNew 并返回截后总兵数（armyList 与 armyListNew 在 core/march 里同引用，自动同步）。
 * @param {object} data MarchData（本次 build 新建，可直接改写）
 * @param {number} remain 剩余可派士兵数
 * @returns {number} 截后总兵数
 */
function truncateTroops(data, remain) {
  remain = Math.max(0, remain | 0);
  var list = (data && data.armyListNew) || [];
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var it = list[i];
    var n = it.armyNum | 0;
    if (n <= 0) continue;
    if (remain <= 0) break;
    if (n > remain) {
      it.armyNum = remain;
      out.push(it);
      remain = 0;
      break;
    }
    out.push(it);
    remain -= n;
  }
  data.armyListNew = out;
  var extra = data && data.extraArmy;
  if (extra && extra.armyId && (extra.armyNum | 0) > 0) {
    if (remain <= 0) data.extraArmy = {};
    else if ((extra.armyNum | 0) > remain) extra.armyNum = remain;
  }
  return sumTroops(data);
}

/**
 * DATACONFIG 配置号：各等级遗迹的「本盟拥有数上限」（竖线分隔，段内第二项）。源码实证
 * WorldSitePanelV4.canAttackFortress：取不到配置时默认 2；当前等级拥有数等于该上限时游戏弹
 * server_schedule_tips_022（拥有当前等级遗迹达到上限，继续占领也不会获得此遗迹）并不发 902。
 * @type {number}
 */
const CFG_SITE_OWNED_LIMIT = 133610;

/**
 * WorldSiteState 数值（GameDefine 枚举：CLOSE=0、FIGHT=1、PEACE=2）。与 radar-task 的 STAMINA_TYPE 同类：
 * 只为面板态闸取值，不为其单独扩一层符号；漂移时闸失效放行（交服务器），不影响发包。
 * @type {number}
 */
const WORLD_SITE_STATE_FIGHT = 1;
/** @type {number} 同上：和平态（未开放攻打，游戏弹 wonder_041） */
const WORLD_SITE_STATE_PEACE = 2;

/** @type {string} FunctionKey 值串：遗迹之战玩法开关（增援按钮绘制条件之一，同游戏 isNewSiteOpen） */
const FUNC_KEY_BATTLE_OF_RELICS = 'Battle_of_relics';

/**
 * 遗迹面板目标读取（read 适配器）：坐标不在 tileInfo.tileX/tileY，而在面板 onShow 里用
 * `UserData.getWorldSitgeById(siteId, serverId)` 取回的 _siteData（字段名 X/Y，大写）；老版面板同名
 * 数据挂在 SiteData（大写 S），一并兼容。siteId 取 PointId（游戏 sureSendWorldSiteMarch 同口径），
 * 它是遗迹 marchType 17→103 漂移的唯一入参。
 * @param {object} comp WorldSitePanelV4 组件实例
 * @returns {object|null} {x,y,serverId,siteId}；数据未落地返回 null（面板不登记，快捷键自然失效）
 */
function readSiteTarget(comp) {
  var site = comp._siteData || comp.SiteData || null;
  var init = comp._initParams || null;
  var x = site && site.X != null ? site.X : null;
  var y = site && site.Y != null ? site.Y : null;
  if (x == null || y == null) {
    // 兜底：个别面板把坐标只留在地块信息里（V4 onShow 第 6 参 → _initParams.tileInfo）。
    // 两种字段名都试；都没有才判失败——失败会让快捷键静默失灵，这里宁多探一次。
    var tile = init && init.tileInfo;
    if (tile) {
      x = tile.tileX != null ? tile.tileX : tile.x != null ? tile.x : null;
      y = tile.tileY != null ? tile.tileY : tile.y != null ? tile.y : null;
    }
    if (x == null || y == null) return null;
  }
  return {
    x: x | 0,
    y: y | 0,
    serverId: (init && init.serverId) || undefined,
    siteId: site && site.PointId != null ? site.PointId : init && init.siteId,
  };
}

/** @type {number} WorldSiteDetailPanel 的「遗迹」视图位（onShow 第一参，ShowWorldSiteView） */
const SITE_DETAIL_VIEW_RELIC = 1;
/** @type {number} 同上：「联盟保卫战堡垒」视图位（ShowALDefenderMonsterView） */
const SITE_DETAIL_VIEW_FORT = 3;
/** @type {number} 同上：「八国联盟领地」视图位（ShowKVKAllianceTerritory，即电力站/堡垒面板的「支援」） */
const SITE_DETAIL_VIEW_TERRITORY = 5;

/**
 * 遗迹/堡垒/八国领地出兵详情面板的动作分流（spec.branchOf）：同一个 cls 吃多个视图，只放行确定的出兵视图。
 *   ViewType=1 → 'relic'（902 WORLD_SITE）
 *   ViewType=3 → 'fort'（联盟保卫战堡垒，902 AL_MONSTER_DEFENSE）
 *   ViewType=5 → 'territory'（八国联盟领地驻军/支援，902 TO_KVK_ALLIANCE_BUILD，见 kvk_Assembly）
 * 其余视图（2/9 王座、4/6 塔·雪人、7 CAB 领地、10/11 边境、12 GVE 怪）一律回 null：
 * 面板复用/对象池下 SiteData 可能是上一份残留，不能只靠数据字段判型。
 * @param {object} comp WorldSiteDetailPanel 组件实例
 * @returns {'relic'|'fort'|'territory'|null} 分支键
 */
function siteDetailBranch(comp) {
  var vt = comp._ViewType | 0;
  if (vt === SITE_DETAIL_VIEW_RELIC) return 'relic';
  if (vt === SITE_DETAIL_VIEW_FORT) return 'fort';
  if (vt === SITE_DETAIL_VIEW_TERRITORY) return 'territory';
  return null;
}

/**
 * 遗迹/堡垒/八国领地出兵详情面板的目标读取：按视图分派到各自的坐标形状。
 *   ViewType=1（遗迹）→ readSiteTarget（_siteData/SiteData 的 X/Y）；
 *   ViewType=3（堡垒）→ readFortTarget（_TileInfo.extData.pt）；
 *   ViewType=5（八国领地）→ readKvkTerritoryTarget（_TileInfo.extData.rpt || pt，同 kvk_Assembly）。
 * 其余视图返回 null（面板不登记，快捷键自然让位）。
 * @param {object} comp WorldSiteDetailPanel 组件实例
 * @returns {object|null} {x,y,siteId?,fortId?,fortBid?}；非征兵视图或数据未落地返回 null
 */
function readSiteDetailTarget(comp) {
  var vt = comp._ViewType | 0;
  if (vt === SITE_DETAIL_VIEW_RELIC) return readSiteTarget(comp);
  if (vt === SITE_DETAIL_VIEW_FORT) return readFortTarget(comp);
  if (vt === SITE_DETAIL_VIEW_TERRITORY) return readKvkTerritoryTarget(comp);
  return null;
}

/**
 * 八国联盟领地目标读取（ViewType=5）：坐标逐字照抄 kvk_Assembly 的
 * `enabledNewMapSystem && extData.rpt ? v2(rpt.x, rpt.y) : v2(pt.x, pt.y)`（新地图系统下 rpt 才是真实点位）。
 * @param {object} comp WorldSiteDetailPanel 组件实例（八国领地视图）
 * @returns {object|null} {x,y,serverId}；数据未落地返回 null
 */
function readKvkTerritoryTarget(comp) {
  var tile = comp._TileInfo || null;
  var ext = tile && tile.extData;
  var pt = ext && (ext.rpt || ext.pt);
  if (!pt || pt.x == null || pt.y == null) return null;
  return { x: pt.x | 0, y: pt.y | 0, serverId: tile.serverId };
}

/**
 * 堡垒目标读取（ViewType=3）：坐标不在 tileX/tileY，而在 `_TileInfo.extData.pt`（游戏 onFightClick 的
 * `new cc.Vec2(extData.pt.x, extData.pt.y)` 逐字）；extData.id 是 1156 的请求入参，bid 是
 * ALLIANCE_BUILDING 表行主键（force_capacity 从这里取）。
 * @param {object} comp WorldSiteDetailPanel 组件实例
 * @returns {object|null} {x,y,serverId,fortId,fortBid}；数据未落地返回 null
 */
function readFortTarget(comp) {
  var tile = comp._TileInfo || null;
  var ext = tile && tile.extData;
  var pt = ext && ext.pt;
  if (!pt || pt.x == null || pt.y == null) return null;
  return {
    x: pt.x | 0,
    y: pt.y | 0,
    serverId: tile.serverId,
    fortId: ext.id,
    fortBid: ext.bid,
  };
}

/**
 * 遗迹/堡垒/八国领地出兵详情面板的前置闸：按分支分派（遗迹走 siteGate 的归属双闸，堡垒走 alMonsterSiege 活动闸，
 * 八国领地走数据落地闸——游戏 kvk_Assembly 不看归属，面板本身只对本盟领地开）。
 * @param {object} comp WorldSiteDetailPanel 组件实例
 * @param {string} branch 分支键
 * @returns {string|null} 拒绝原因；null=可发
 */
function siteDetailGate(comp, branch) {
  if (branch === 'fort') return fortGate();
  if (branch === 'territory') return kvkTerritoryViewGate(comp);
  return siteGate(comp);
}

/**
 * 八国领地出兵界面（ViewType=5）的数据落地闸：`kvk_Assembly` 组包要 `_TileInfo.extData.{bid,pt/rpt}` 与
 * `_detailData.army_size`，缺任一就是还没落地（面板复用残留），按「不在场」拦。
 * @param {object} comp WorldSiteDetailPanel 组件实例（八国领地视图）
 * @returns {string|null} 拒绝原因；null=可发
 */
function kvkTerritoryViewGate(comp) {
  var tile = comp._TileInfo;
  var ext = tile && tile.extData;
  if (!ext || ext.bid == null) return 'no-tile-info';
  if (!comp._detailData) return 'no-detail-data';
  return null;
}

/**
 * 遗迹/堡垒/八国领地出兵详情面板的容量读取：按分支分派（三者单位/数据源完全不同，不可合并）。
 * 八国领地同游戏口径不做容量裁剪（kvk_Assembly 直接发，容量由服务端核），故回 null。
 * @param {object} comp WorldSiteDetailPanel 组件实例
 * @param {object} target 目标
 * @param {string} branch 分支键
 * @returns {object|null|Promise} 容量描述
 */
function siteDetailCapacity(comp, target, branch) {
  if (branch === 'fort') return fortCapacity(comp, target);
  if (branch === 'territory') return null;
  return siteCapacity(comp, target);
}

/**
 * 堡垒前置闸：逐字复刻 WorldSiteDetailPanel ViewType=3 的活动自拦——
 * `getActivityByActivitytype(26)` 存在、`alMonsterSiege` 在、`nextTime !== INT32_MAX`（未排期哨兵）
 * 才会发；否则游戏直接 return。三态：读不到（null）放行，交服务器。
 * @returns {string|null} 拒绝原因；null=可发
 */
function fortGate() {
  var open = gameData.alMonsterSiegeOpen();
  if (open === false) return 'al-monster-siege-off';
  return null;
}

/**
 * 堡垒容量：ALLIANCE_BUILDING[bid].force_capacity（maxNum）vs 1156 ALLIANCE_GET_A_BUILDING_INFO
 * 应答的 `march.army_size`（nowNum）——两者就是游戏 onFightClick 组 otherData 时用的同一对数。
 * 单位=士兵数。表行/应答读不到就 fail-open（null），交服务器判。
 * @param {object} comp WorldSiteDetailPanel 组件实例
 * @param {object} target {x,y,fortId,fortBid}
 * @returns {Promise<{now:number,max:number,unit:string}|null>}
 */
async function fortCapacity(comp, target) {
  var bid = target && target.fortBid;
  var id = target && target.fortId;
  if (bid == null || id == null) return null;
  var row = l10n.tableRow('ALLIANCE_BUILDING', bid);
  var max = row ? Number(row.force_capacity) : NaN;
  if (!isFinite(max) || max <= 0) return null;
  var n = net;
  if (!n) return null;
  var ret = await n.send(CMD_ALLIANCE_GET_A_BUILDING_INFO, { id: id });
  if (!ret || !ret.ok) {
    log.info(
      'fort capacity rejected, no cap. x=%d;y=%d;code=%d;data=%s',
      target.x,
      target.y,
      ret ? ret.code : -1,
      ret ? ret.data : '-',
    );
    return null;
  }
  var d = parseData(ret.data);
  var now = Number(d && d.march && d.march.army_size);
  if (!isFinite(now) || now < 0) return null;
  return { now: now, max: max, unit: 'troop' };
}

/**
 * 面板上的遗迹数据：V4 面板用 `_siteData`（onShow 按 siteId 取回），老版/详情面板用 `SiteData`。
 * @param {object} comp WorldSitePanelV4 / WorldSiteDetailPanel 组件实例
 * @returns {object|null}
 */
function siteDataOf(comp) {
  return comp._siteData || comp.SiteData || null;
}

/**
 * 遗迹面板前置闸（按归属分派，口径同游戏自己的按钮绘制）：同一个面板在两种归属下是两个动作——
 *   己盟占领 → 增援（btnReinForce，只校在盟 + 按钮可见条件）；
 *   其它（别盟占领/无主）→ 攻打（btnAttack，逐条复刻 canAttackFortress）。
 * 两路发包完全相同（WorldSiteMarch(siteData) → 902 marchType=17，服务器按归属自行判是增援还是攻打），
 * 差异只在“游戏自己会不会拦 / 会不会绘出这个按钮”，故只需分闸、不需分行军类型分支。
 * @param {object} comp WorldSitePanelV4 / WorldSiteDetailPanel（ViewType=1）组件实例
 * @returns {string|null} 拒绝原因；null=可发
 */
function siteGate(comp) {
  var site = siteDataOf(comp);
  if (!site) return 'no-site-data';
  var own = siteOwnership(site);
  // 归属判定与游戏 updateView 同口径：Alliance.Aid>0 才算在盟。
  // 不用 isInAlliance() 做硬拦：跨服登录窗口期控制器可能未就绪而返回 false，会 把「增援」误判成
  // 「攻打」再被 peace-not-ours 拦掉。Aid 读不到时无法判归属，放行交服务器裁决 （宁多一个被拒包，不静默失灵）。
  if (!own.aid) return null;
  // updateView：btnReInForce.active 仅在 Owner.Aid===本盟 Aid 时置 true，otherNodes（侦查/集结/攻打）只在异或时绘出
  return own.mine ? siteReinforceGate(site) : siteAttackGate(site, own.ud, own.al);
}

/**
 * 遗迹归属判定（siteGate 与「驻留型」stay 判定共用同一口径，不得两处各写一份）：
 * Alliance.Aid>0 才算在盟（跨服登录窗口期控制器可能未就绪，isInAlliance 不可靠）；
 * 本盟 Aid 与 Owner.Aid 相等才算己方（updateView 的 btnReInForce 判据）。
 * @param {object} site 遗迹数据
 * @returns {{ud:(object|null), al:(object|null), aid:(number|null), mine:boolean}} aid=null 表示读不到归属
 */
function siteOwnership(site) {
  var ud = (dataCenter && dataCenter.UserData) || null;
  var al = ud && ud.Alliance;
  var aid = al && al.Aid != null && al.Aid > 0 ? al.Aid : null;
  var mine = !!(aid && site && site.Owner && String(site.Owner.Aid) === String(aid));
  return { ud: ud, al: al, aid: aid, mine: mine };
}

/**
 * 当前面板的遗迹是否己盟占领（spec.stay 用）：与 siteGate 同一归属口径，
 * 读不到（无站点/无盟/无 Owner）一律 false——当归攻打处理，归位等返程结算，宁慢不错。
 * @param {object} comp WorldSitePanelV4 组件
 * @returns {boolean}
 */
function siteMine(comp) {
  return siteOwnership(siteDataOf(comp)).mine;
}

/**
 * 增援闸（己盟占领的遗迹）：游戏在 onReinforceClick 里只校在盟（wonder_037），再加按钮绘制条件
 * `isNewSiteOpen() || State===FIGHT`。功能位走 functionOnValue 三态：读不到（null）按放行，
 * 只有明确未开且不在战斗态（那时游戏根本不绘增援按钮）才拦。
 * @param {object} site 遗迹数据
 * @returns {string|null} 拒绝原因；null=可发
 */
function siteReinforceGate(site) {
  var open = gameData.functionOnValue(FUNC_KEY_BATTLE_OF_RELICS);
  if (open === false && site.State !== WORLD_SITE_STATE_FIGHT) return 'relics-off-not-fight';
  return null;
}

/**
 * 攻打闸（别盟占领/无主的遗迹）：逐条复刻游戏 canAttackFortress（体力与护盾确认不预校，口径同其余场景）。
 *   1) 遗迹处于和平态且非本盟占领 → wonder_041；
 *   2) 本盟在该 stronghold_level 上已拥有 CFG_SITE_OWNED_LIMIT 个遗迹 → server_schedule_tips_022
 *      （该闸只对攻打量存在：给自己遗迹增援不经 canAttackFortress，误用会把满级占领的盟完全面板锁死）。
 * 各闸只在对应配置/等级取得到时生效，读不到就放行（宁多发一个被拒的包，不因符号漂移把功能按死）。
 * @param {object} site 遗迹数据
 * @param {object} ud UserData
 * @param {object} al 本盟数据
 * @returns {string|null} 拒绝原因；null=可发
 */
function siteAttackGate(site, ud, al) {
  if (
    site.State === WORLD_SITE_STATE_PEACE &&
    site.Owner &&
    String(site.Owner.Aid) !== String(al.Aid)
  ) {
    return 'peace-not-ours';
  }
  var level = (site.DistrictData && site.DistrictData.stronghold_level) | 0;
  var getNum =
    typeof ud.getWorldSiteNumOwnedByLevel === 'function' ? ud.getWorldSiteNumOwnedByLevel : null;
  if (!level || !getNum) return null;
  // 段内第二项=该等级上限（游戏缺省 2）；配置或拥有数读不到时不设闸
  var limit = 2;
  var seg = String(gameConf.dataConfig(CFG_SITE_OWNED_LIMIT) || '').split('|')[level - 1];
  var parts = seg ? seg.split(',') : null;
  if (parts && parts.length > 1) limit = parseInt(parts[1], 10) || limit;
  var owned;
  try {
    owned = getNum.call(ud, al.Aid, level);
  } catch (e) {
    return null;
  }
  if (owned != null && owned === limit) return 'owned-cap L' + level + '/' + owned;
  return null;
}

/**
 * 遗迹容量：cohort_num（队伍数上限）vs 我方到该点队伍数——WorldSiteDetailPanel 出师表同口径：
 *   `getMarchLimit()` 取 conqueror_battle_building 行的 cohort_num，占用数 = getMarchDataById(PointId).length。
 * 与其余容量（士兵数）**单位不同**：这里只数队伍，不看兵力；攻/增援都设闸（约束的是「我方去这个点的队数」）。
 * 上限/占用任一读不到（null）就 fail-open——未知既不当 0 也不当满。
 * @param {object} comp 遗迹面板组件实例
 * @returns {{now:number,max:number,unit:string}|null}
 */
function siteCapacity(comp) {
  var site = siteDataOf(comp);
  if (!site) return null;
  var limit = gameData.siteMarchLimit(site.Id);
  if (limit == null || limit <= 0) return null;
  var used = gameData.pointMarchCount(site.PointId);
  if (used == null) return null;
  return { now: used, max: limit, unit: 'march' };
}

/**
 * 塔的归属分流（spec.branchOf）：不重算阵营，直接读 NWorldTowerPopup 自己画好的按钮节点——
 * `refreshUI`/`setCampUINode` 在 hideAll()（selfNode/friendNode/enemyNode 全关）之后互斥打开一个：
 *   本塔（`_towerInfo.pid===UID`）或本阵营（aid/teamId/forceId/cMid 整条链）→ selfNode 或 friendNode；
 *   其余 → enemyNode。驻军（TOWER_ASSISTANCE / TOWER_COLLECT）与攻打（ATTACK_TOWER）在
 * RealNBattleModel.start_ATTACK_TOWER 里恒发 marchType 26，所以两分支只差容量闸。
 * `_towerInfo` 未落地（1034 未回）时游戏也不画任何按钮 → 回 null 不发。
 * @param {object} comp NWorldTowerPopup 组件实例
 * @returns {'attack'|'reinforce'|null}
 */
function towerBranch(comp) {
  if (!comp._towerInfo) return null;
  var self = !!(comp.selfNode && comp.selfNode.active);
  var friend = !!(comp.friendNode && comp.friendNode.active);
  var enemy = !!(comp.enemyNode && comp.enemyNode.active);
  if (self || friend) return 'reinforce';
  if (enemy) return 'attack';
  return null;
}

/**
 * 塔的前置闸：1034 应答未落地（_towerInfo 缺失）时无可用数据，不发。
 * 建造中/满级锁定等情形面板自己 hideAll，branch 已回 null，这里不重复。
 * @param {object} comp NWorldTowerPopup 组件实例
 * @returns {string|null} 拒绝原因；null=可发
 */
function towerGate(comp) {
  if (!comp._towerInfo) return 'no-tower-info';
  return null;
}

/**
 * 塔的驻军容量（只对增援/驻军分支）：`_cfg.force_capacity`（MAP_BUILDING 行）vs `_towerInfo.army_size`
 * （1034 GET_TOWERINFO 应答），单位=士兵数——面板 `armyHoldLabel = army_size + "/" + force_capacity` 同源。
 * 攻塔不截断（游戏只在驻军/采集路径拦满），容量读不到就 fail-open。
 * @param {object} comp NWorldTowerPopup 组件实例
 * @param {object} target 目标（未用，仅保持签名）
 * @param {string} branch 分支键
 * @returns {{now:number,max:number,unit:string}|null}
 */
function towerCapacity(comp, target, branch) {
  if (branch !== 'reinforce') return null;
  var info = comp._towerInfo;
  var row = comp._cfg;
  if (!info || !row) return null;
  var max = Number(row.force_capacity);
  var now = Number(info.army_size);
  if (!isFinite(max) || max <= 0 || !isFinite(now) || now < 0) return null;
  return { now: now, max: max, unit: 'troop' };
}

/**
 * 固定建筑（AVA/八国/中立）的归属分流（spec.branchOf）：三个面板的 updateView 开头都把
 * `btnNode.node.children` 全置 false 再按阵容开一支，所以直接读面板按钮态：
 *   btnAssistance active → reinforce（本阵营驻军）
 *   btnAttack active → attack（敌方）
 * 迷你地图/观战等 `btnNode.node.active=false` 的情形整个按钮区不展示 → 回 null 不发。
 * @param {object} comp AVAFixedBuilidngPop / NEightCountryFixedBuildingPop / EniNeutralFixedBuildingPop
 * @returns {'attack'|'reinforce'|null}
 */
function fixedBranch(comp) {
  var box = comp.btnNode && comp.btnNode.node;
  if (box && box.active === false) return null;
  var assist = !!(comp.btnAssistance && comp.btnAssistance.active);
  var attack = !!(comp.btnAttack && comp.btnAttack.active);
  if (assist && !attack) return 'reinforce';
  if (attack && !assist) return 'attack';
  return null;
}

/**
 * 固定建筑的前置闸：`_buildData`（表行）与 `_detailData`（驻军/状态）都是游戏中Show 已填好的，
 * 缺了就是没落地，放行只会把一个游戏一定不会发的包丢给服务器——按「不在场」拦（同 xl2Gate 口径）。
 * @param {object} comp 三个固定建筑面板任一
 * @returns {string|null} 拒绝原因；null=可发
 */
function fixedGate(comp) {
  if (!comp._buildData) return 'no-build-data';
  if (!comp._detailData) return 'no-detail-data';
  return null;
}

/**
 * 八国联盟领地建筑（电力站/堡垒）的动作分流（spec.branchOf）：逐条复刻面板 updateView 的按钮绘制，
 * 不重算归属、只看面板点亮了哪个键——
 *   本盟领地且已建成（AllianceTerritoryBuildStatus.CanGarrison）→ 摆 btnRepair/btnLook + **btnAssistance（支援）**；
 *   别盟 → 摆 btnScout/btnAssembly/btnAttack + btnSupperAssembly。
 * 迷你地图口径（`_isFromMiniMap`）整个按钮区 `btnNode.active=false`（只留跳转键）→ 回 null 不发。
 * @param {object} comp NEightCountryCanBuildingPop 组件实例
 * @returns {'attack'|'reinforce'|null}
 */
function kvkAllianceBuildBranch(comp) {
  var box = comp.btnNode;
  if (!box || box.active === false) return null;
  if (comp.btnAssistance && comp.btnAssistance.active === true) return 'reinforce';
  if (comp.btnAttack && comp.btnAttack.active === true) return 'attack';
  return null;
}

/**
 * 八国联盟领地建筑（电力站/堡垒）的前置闸：按分支复核归属，避免误打盟友或误支援别盟。
 *   - `_detailData` 是 KVK_ALLIANCE_BUILDING_DETAIL 的落地数据（updateView 的输入，aid/bid/dur 都在里面），
 *     缺了就是还没回来 → 按「不在场」拦（同 fixedGate 口径）。
 *   - 支援分支必须是本盟领地（`_detailData.aid === 自己 Alliance.Aid`）；本盟 Aid 读不到
 *     （跨服登录窗口期控制器未就绪）按读不到处理，不因此把包发给别家建筑。
 *   - 攻击分支反过来：归属读得到且是本盟就拦；`btnAttack` 未点亮（本盟/迷你地图）也拦——
 *     错发一波就是拿兵去撞自家建筑，宁可少发。
 * @param {object} comp NEightCountryCanBuildingPop 组件实例
 * @param {string} branch 分支键
 * @returns {string|null} 拒绝原因；null=可发
 */
function kvkAllianceBuildGate(comp, branch) {
  var d = comp._detailData;
  if (!d) return 'no-detail-data';
  var own = kvkOwnAllianceBuild(d);
  if (branch === 'reinforce') {
    if (!own) return 'not-own-alliance';
    if (!comp.btnAssistance || comp.btnAssistance.active !== true) return 'assist-hidden';
    return null;
  }
  if (own) return 'own-alliance';
  if (!comp.btnAttack || comp.btnAttack.active !== true) return 'attack-hidden';
  return null;
}

/**
 * 归属判据（同面板 updateView 的 `_detailData.aid == UserData.Alliance.Aid`）：Aid 任一侧读不到一律按「不是本盟」。
 * @param {object} d KVK_ALLIANCE_BUILDING_DETAIL 落地数据
 * @returns {boolean}
 */
function kvkOwnAllianceBuild(d) {
  var ud = (dataCenter && dataCenter.UserData) || null;
  var al = ud && ud.Alliance;
  var aid = al && al.Aid != null && al.Aid > 0 ? al.Aid : null;
  return !!(aid && d && d.aid != null && String(d.aid) === String(aid));
}

/**
 * 固定建筑的驻军容量（只对增援分支）：`_buildData.force_capacity` vs `_detailData.army_size`，
 * 与三个面板 AttackCityinfo 的 `otherData.nowNum/maxNum` 逐字同源；单位=士兵数，攻打不截断。
 * @param {object} comp 三个固定建筑面板任一
 * @param {object} target 目标（未用，仅保持签名）
 * @param {string} branch 分支键
 * @returns {{now:number,max:number,unit:string}|null}
 */
function fixedCapacity(comp, target, branch) {
  if (branch !== 'reinforce') return null;
  var row = comp._buildData;
  var detail = comp._detailData;
  if (!row || !detail) return null;
  var max = Number(row.force_capacity);
  var now = Number(detail.army_size);
  if (!isFinite(max) || max <= 0 || !isFinite(now) || now < 0) return null;
  return { now: now, max: max, unit: 'troop' };
}

/**
 * 八国（KVK）固定建筑目标读取：坐标不在 tileX/tileY，而是 `tileInfo.extData.rpt || extData.pt`
 * （游戏 AttackCityinfo 逐字：`extData.rpt ? v2(rpt.x,rpt.y) : v2(pt.x,pt.y)`）。
 * @param {object} comp NEightCountryFixedBuildingPop 组件实例
 * @returns {object|null} {x,y,serverId}；数据未落地返回 null
 */
function readKvkBuildTarget(comp) {
  var tile = comp.tileInfo || null;
  var ext = tile && tile.extData;
  if (!ext) return null;
  var pt = ext.rpt || ext.pt;
  if (!pt || pt.x == null || pt.y == null) return null;
  return { x: pt.x | 0, y: pt.y | 0, serverId: tile.serverId };
}

/**
 * AVA 固定建筑的 marchType 成员名（函数值，供 resolveMarchType 逐次求值）：四代共用一个面板，
 * 游戏按服旗选号（AttackCityinfo：TM→TM_WORLD_BUILD、Master→MASTER_WORLD_BUILD、
 * TeamLegend→TEAM_LEGEND_WORLD_BUILD、默认（新 CAB）→TO_AVA_WORLD_BUILD）。
 * 判定顺序与游戏一致；符号缺失时全 false → 回 AVA 默认值。
 * @returns {string} SYM.marchEnum 成员名
 */
function avaBuildMember() {
  var f = marchApi.flags();
  if (f.tm) return 'tmWorldBuild';
  if (f.master) return 'masterWorldBuild';
  if (f.teamLegend) return 'teamLegendWorldBuild';
  return 'toAvaWorldBuild';
}

/**
 * marchType 兜底数值表：只在游戏枚举/判定器符号漂移时兜底（主路径向游戏运行时取名值）。
 * 数值出处：WorldMapCommon.MarchType + WorldUtils.dealMarchTypeWithSpecialMarch 优先级链 AVA→TM→MASTER→TEAM_LEGEND。
 * @type {{attackPlayer:number, tm:number, master:number, ava:number, teamLegend:number, worldSite:number}}
 */
const MARCH_FALLBACK = {
  attackPlayer: 13,
  tm: 150,
  master: 170,
  ava: 110,
  teamLegend: 181,
  worldSite: 17,
};

/** @type {number} 三连次间间隔（毫秒，内置常量，不在面板配置）；与节奏闸同属一条服务器窗，取同档 2000 */
const TRIPLE_INTERVAL_MS = 1200;

/** 行动力池与自动打野共用的体力药候选；按库存最多者逐枚使用。 */
const ACTION_ENERGY_TYPE = 1;
const STAMINA_POTS = [600002, 600001, 700003, 700004];
const ENERGY_REFILL_WAIT_MS = 3000;
const ENERGY_REFILL_POLL_MS = 100;

/**
 * 902 拒绝载荷里的「操作过快」限流键（报文实证 dashcam 20261126T025211-城皮切换：`code=3`、
 * 载荷裸串 `march_time_control_info001`）：服务器对行军类操作的全局节奏控制，**瞬时可恢复信号**，
 * 与「目标被抢/失效」不同类——不能当成终拒直接掉整串三连（同口径先例：floatcar、auto-farm）。
 */
const ERR_RATE_LIMIT = 'march_time_control_info001';

/** @type {number} 撞限流后同一波的重试次数上限（超过才放弃本波） */
const RATE_RETRY_MAX = 2;

/**
 * 撞限流后的重试等待（毫秒）。报文实证：上一发 902 后 1.1s 再发必拒，隔 2.5s 与 7.2s 的都过。
 * 取 2500 而非与 SKIN_MARCH_GAP_MS 同值：退避落点必须已越过实测过档（2012ms）并留量，否则“Retry 又白打一发”。
 * 重发前的节奏闸只补剩余差额，最坏两段等待相接 ≈ 4.5s，仅当退避窗内又发过 855 才会发生。
 */
const RATE_RETRY_MS = 2500;

/**
 * 902 上线瞬间「距上一发真上线的 855」已过多少毫秒（节奏常量定档用的探针读数）。
 * @returns {number} 毫秒；-1 = 本场从未发过 855（零等待基准）
 */
function gapSinceSkinSend() {
  var v = msSinceLastSkinSend();
  return Number.isFinite(v) ? Math.round(v) : -1;
}

/**
 * 行军节奏闸：距「最后一发真上线的 855」不足 SKIN_MARCH_GAP_MS 就补足差值再放行。
 * 档位与实证见 core/march-rhythm.js（五场 15 样本：≤1863ms 全拒、≥2012ms 全过 ⇒ 阈值 (1.863, 2.012]，取 2000；
 * 1800 探测档已被 dashcam 20261126T035440 三发全拒当场否掉）。时钟本体也在那里（A/C/D/revert 四出口 + 跨 feat 的 855 共用）；
 * core/march.attack 已对每发 902 兜底过闸，本函数多守一道 alive 中断与 since855 探针日志。
 * **每一次 902 上线前都要过一遍**（首发与退避重发同等）：重发等待窗内相位 D/C 可能又发了 855
 * 把全局时钟重置（报文实证 dashcam 20261126T035440：D 相归位落在两次重发之间，第二次重发时 since855 只剩 1.373s，必拒）。
 * @param {string} key 目标键（日志定位）
 * @param {number} stepNo 本串三连的第几波（1 起）
 * @returns {Promise<boolean>} false = 等待期间被停用，调用方直接收流
 */
async function waitMarchRhythm(key, stepNo) {
  var rhythm = SKIN_MARCH_GAP_MS - msSinceLastSkinSend();
  if (rhythm <= 0) return true;
  log.debug('wait march rhythm before 902. key=%s;step=%d;wait=%dms', key, stepNo, rhythm);
  await sleep(rhythm, ctxRef && ctxRef.signal);
  return aliveFn();
}

/**
 * 从 902 拒绝应答里取文案键（与 floatcar 同口径）：被拒应答的 data 本就是文本，首个逗号前即语言键。
 * @param {*} data net.Ret.data
 * @returns {string|null} 键名；非串/空回 null
 */
function rejectErrKey(data) {
  if (typeof data !== 'string' || !data) return null;
  var comma = data.indexOf(',');
  return comma >= 0 ? data.slice(0, comma) : data;
}

/**
 * 生成模块 cfg：内置常量（各场景默认启用、行军类型取自注册表、三连间隔）+ 面板「城皮切换」「缺格补兵」区段归一。
 * @param {object} [c] 面板 cfg（registry.applyFeature 推入）；缺省时切皮区段回落「未启用 + 未选择」、
 *   补军区段回落「不用雷神」，与旧版无面板字段时的行为逐字节一致（零回归）。
 * @returns {object} { tripleIntervalMs, targets: { <key>: { enabled, marchTypes } }, skinSwap, refillThor }
 */
function normalizePvpId(value) {
  var n = Number(value);
  return isFinite(n) && n >= 0 && n <= 2147483647 ? Math.floor(n) : 0;
}

const DEFAULT_REFILL_MIN_PERCENT = 80;

function normalizeRefillMinPercent(value) {
  if (value == null || (typeof value === 'string' && !value.trim()))
    return DEFAULT_REFILL_MIN_PERCENT;
  var n = Number(value);
  return Number.isFinite(n)
    ? Math.min(100, Math.max(1, Math.trunc(n)))
    : DEFAULT_REFILL_MIN_PERCENT;
}

const DEFAULT_RELOCATE_DISTANCE = 6;

function normalizeRelocateDistance(value) {
  var n = Number(value);
  return value != null && String(value).trim() && Number.isSafeInteger(n) && n >= 0
    ? n
    : DEFAULT_RELOCATE_DISTANCE;
}

function buildModuleCfg(c) {
  var targets = {};
  QUICK_ATTACK_TARGETS.forEach(function (spec) {
    targets[spec.key] = { enabled: true, marchTypes: Object.assign({}, spec.marchTypes) };
  });
  c = c || {};
  return {
    tripleIntervalMs: TRIPLE_INTERVAL_MS,
    touchBar: normalizeTouchBarMode(c && c.touchBar),
    touchBarSlots: normalizeTouchBarSlots(c && c.touchBarSlots),
    targets: targets,
    castleQuickAttackPlans: [
      normalizeCastleQuickAttackPlan(c.castleQuickAttack1Plan, 1),
      normalizeCastleQuickAttackPlan(c.castleQuickAttack2Plan, 2),
      normalizeCastleQuickAttackPlan(c.castleQuickAttack3Plan, 3),
    ],
    autoRefillStamina: !!c.quickAttackAutoRefillStamina,
    relocateBeforeAttack: c.relocateBeforeAttack === true,
    relocateDistance: normalizeRelocateDistance(c.relocateDistance),
    battleStrategy: {
      mechas: [c.PvpMecha1, c.PvpMecha2, c.PvpMecha3].map(normalizePvpId),
      formations: [c.PvpAdvFormation1, c.PvpAdvFormation2, c.PvpAdvFormation3].map(normalizePvpId),
      skipLeiShen: !!c.PvpSkipLeiShenArmy,
    },
    skinSwap: normalizeSkinSwapCfg(c),
    refillThor: !!c.refillThor,
    refillMinPercent: normalizeRefillMinPercent(c.refillMinPercent),
  };
}

/** @type {ReturnType<createLog>} 模块日志器（tag=QUICK_ATTACK） */
const log = createLog('QUICK_ATTACK');

/** @type {object|null} 网络底座（install 时取） */
var net;
/** @type {object|null} DataCenter.DATA（install 依赖符；夺宝飞船归属闸读 UserData.ServerId） */
var dataCenter;

/** @type {object|null} reactor 注入的上下文；alive() 反映运行态，pause 后置否让在飞三连自然中断 */
var ctxRef = null;

/**
 * 模块内部配置：{ tripleIntervalMs:number, touchBar:'auto'|'on'|'off', touchBarSlots:number[9],
 *   targets:{ <key>:{ enabled:boolean, marchTypes:{ attack:number } } } }
 * 初值即内置常量（见本文件 buildModuleCfg）；面板只出启用开关与显示档，不覆盖这些值。
 * @type {object}
 */
var cfg = buildModuleCfg();

/** @type {Object<string,object|null>} spec.cls -> 解析到的面板类（首次解析失败为 null，hookSpec 惰性重解析） */
var classOf = {};

/** @type {Map<string,Array<function():void>>} spec.cls -> 该面板当前已挂的还原函数数组（onShow/onDisable）；非空即已 hook */
var hooks = new Map();

/** @type {number} 面板类缺失时的重试周期（毫秒）：世界地图子包可能晚于启用时机加载 */
const CLASS_RETRY_MS = 5000;

/** @type {number} 触屏条在场复查周期（毫秒）：个别面板关闭漏触发 onDisable 时靠它兜底收起 */
const BAR_WATCH_MS = 500;

/** @type {number} 类重试托管定时器句柄（ctx.setInterval；-1=未启动；挂满即自停） */
var retryTimer = -1;

/** @type {{spec:object, comp:object, target:object}|null} 当前在场面板；一次只展示一个，故单引用 */
var activePanel = null;
/** @type {ReturnType<createPanelButtonsController>|null} 目标面板四按钮控制器 */
var panelButtons = null;
/** @type {number} 当前出兵会话；目标切换/隐藏/pause 递增即取消所有 await 后续 */
var dispatchSession = 0;
/** @type {boolean} 任一键盘或面板出兵链正在执行 */
var dispatchBusy = false;
/** @type {{session:number,comp:object}|null} 原生一键上阵从目标弹窗切到 BattleEmPanel 的当前过渡 */
var nativeAutoTransition = null;
/** @type {number} 新版遗迹场景扫描定时器 */
var ruinedScanTimer = -1;

/** @type {ReturnType<createTouchBar>|null} 触屏快捷条实例（run 建 / pause 毁；DOM 生命周期跟 feat 运行态） */
var touchBar = null;

/** @type {boolean} keydown 监听是否已挂（attachKey/detachKey 维护，保证全局最多一个） */
var keyListening = false;

/** @type {boolean} install 幂等守卫 */
var installed = false;

/**
 * 功能是否仍在运行（在飞流程的 await 回来后的存活判定）
 * @returns {boolean}
 */
function aliveFn() {
  return ctxRef ? ctxRef.alive() : false;
}

/**
 * 切皮宿主面（skin-swap 相位 D 收尾链 / 看门狗 / 自愈的唯一依赖入口）。
 * cfg 取闭包现值（面板热更即时生效，不必重挂），net/ctx 同样现读（install 前为 null 则由对侧短路）。
 * @returns {{net:object|null, ctx:object|null, cfg:function():object, alive:function():boolean}}
 */
function swapHost() {
  return { net: net, ctx: ctxRef, cfg: () => cfg.skinSwap, alive: aliveFn };
}

// ── 键盘监听挂/摘 ──────────────────────────────────────────────────────
/**
 * 挂 keydown 捕获监听（幂等：已挂则直接返回）。
 * 监听目标是 window 而非 document：捕获阶段 window 先于 document，游戏/热键注册表在 document 层
 * stopPropagation 也拦不住它；同一 target 上的 stopPropagation 不妨碍其他监听器（仅 stopImmediate 会）。
 * 监听由 run/pause 挂摘（运行期常驻），不再跟面板 onShow 联动——否则「feat 恢复前就打开的面板」
 * 永远等不到监听，按键全无反应（天梯实测 keydown.listeners=[] 即此形态）。
 */
function attachKey() {
  if (keyListening) return;
  window.addEventListener('keydown', onKeyDown, true);
  keyListening = true;
}

/**
 * 摘 keydown 监听（幂等）
 */
function detachKey() {
  if (!keyListening) return;
  window.removeEventListener('keydown', onKeyDown, true);
  keyListening = false;
}

function cancelDispatch() {
  dispatchSession++;
  dispatchBusy = false;
  if (panelButtons) panelButtons.setBusy(false);
}

function flowAlive(session) {
  return aliveFn() && session === dispatchSession;
}

var relocationPending = false;
var trackedCastle = null;
const PUSH_TILEINFO = 10018;

function currentAccount() {
  var dc = game.get('DataCenter');
  var user = dc && dc.DATA && dc.DATA.UserData;
  return user && user.UID ? String(user.UID) : null;
}

function castlePid(comp) {
  var pid = comp.cityInfo && comp.cityInfo.pid;
  return pid ? String(pid) : null;
}

function onTrackedTiles(ev) {
  var tracked = trackedCastle;
  if (!tracked || !aliveFn()) return;
  if (tracked.account !== currentAccount()) {
    trackedCastle = null;
    setCityTrackingControls(castleTrackingControls);
    return;
  }
  var data = parseData(ev && ev.data);
  var tiles = data && data.pointInfos;
  if (!Array.isArray(tiles)) return;
  for (var tile of tiles) {
    if (!tile || !tile.p || String(tile.p.pid) !== tracked.pid) continue;
    if (tile.x == null || tile.y == null || tile.k == null) continue;
    var x = Number(tile.x),
      y = Number(tile.y),
      z = Number(tile.k);
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z) || z <= 0) continue;
    if (tracked.x === x && tracked.y === y && tracked.z === z) continue;
    Object.assign(tracked, { x: x, y: y, z: z });
    nav.flyTo({ x: x, y: y, z: z, click: false });
    return;
  }
}

var castleTrackingControls = {
  status: function (comp) {
    if (
      !aliveFn() ||
      comp.isValid === false ||
      comp.node.activeInHierarchy === false ||
      Number(comp._btnType) !== CITY_BTN_ENEMY
    )
      return null;
    var pid = castlePid(comp);
    var account = currentAccount();
    if (!pid || !account || pid === account) return null;
    if (trackedCastle && trackedCastle.account !== account) trackedCastle = null;
    if (trackedCastle && trackedCastle.pid === pid) return true;
    var target = readCityTarget(comp);
    return target && (Number(target.serverId) || worldMap.viewServerId()) ? false : null;
  },
  toggle: function (comp) {
    var status = castleTrackingControls.status(comp);
    if (status == null) return;
    if (status) {
      trackedCastle = null;
      return;
    }
    var target = readCityTarget(comp);
    trackedCastle = {
      account: currentAccount(),
      pid: castlePid(comp),
      x: target.x,
      y: target.y,
      z: Number(target.serverId) || worldMap.viewServerId(),
    };
  },
};

async function prepareCastleRelocation(target, comp, session) {
  var current = gameData.myWorldPos();
  var readZone = function () {
    return worldMap.selfServerId() || worldMap.serverId();
  };
  var zone = readZone();
  var targetZone = Number(target.serverId) || worldMap.viewServerId();
  var account = currentAccount();
  var pid = castlePid(comp);
  var valid = function () {
    var tile = readCityTarget(comp);
    return (
      flowAlive(session) &&
      currentAccount() === account &&
      castlePid(comp) === pid &&
      readZone() === zone &&
      (Number(tile && tile.serverId) || worldMap.viewServerId()) === targetZone &&
      comp._btnType === CITY_BTN_ENEMY &&
      tile &&
      tile.x === target.x &&
      tile.y === target.y &&
      tile.serverId === target.serverId
    );
  };
  var abort = function (reason) {
    if (flowAlive(session)) ui.toast('迁城攻击：' + reason + '，未发兵');
    return false;
  };
  if (!current || !account || !pid || !zone || targetZone !== zone || !valid())
    return abort('无法确认同区城堡坐标');
  if (Math.hypot(current.x - target.x, current.y - target.y) <= cfg.relocateDistance) return true;
  if (!march.canMarch()) return abort('没有空闲行军队列');
  if (!(gameData.itemAmount(defense.ITEM_MOVE_CITY) > 0)) return abort('没有迁城道具');

  relocationPending = true;
  try {
    var spot = await defense.findRelocatableSpot(target, {
      mode: 'near',
      exclude: current,
      ctx: { net: net, serverId: zone },
    });
    if (!valid()) return abort('目标已变化');
    if (!cfg.relocateBeforeAttack) return abort('设置已关闭');
    if (!spot) return abort('目标附近没有可用落点');
    var origin = gameData.myWorldPos();
    if (!origin || origin.x !== current.x || origin.y !== current.y) return abort('主城坐标已变化');
    if (!(gameData.itemAmount(defense.ITEM_MOVE_CITY) > 0)) return abort('没有迁城道具');
    if (net.isSending(CMD_MOVE_CITY_POSITION)) return abort('已有迁城请求在处理');
    var ret = await net.sendGuarded(CMD_MOVE_CITY_POSITION, {
      itemId: defense.ITEM_MOVE_CITY,
      amount: 1,
      isPurchase: 0,
      x: spot.x,
      y: spot.y,
    });
    if (!ret || !ret.ok) return abort('迁城未成功');

    // 911 回执只表示受理，必须等原生主城坐标刷新后才能放行整串。
    for (var deadline = Date.now() + 2000; ;) {
      var landed = gameData.myWorldPos();
      if (readZone() !== zone || currentAccount() !== account) return abort('账号或战区已变化');
      if (landed && landed.x === spot.x && landed.y === spot.y)
        return (valid() && cfg.relocateBeforeAttack) || abort('目标或设置已变化');
      if (Date.now() >= deadline) return abort('未确认迁城落地');
      await sleep(250);
    }
  } finally {
    relocationPending = false;
  }
}

function actionEnergy() {
  var energy = gameData.energy(ACTION_ENERGY_TYPE);
  return energy && Number.isFinite(Number(energy.point)) ? Number(energy.point) : null;
}

/**
 * 当前快攻目标的可靠行动力成本。老插件实证只对普通地图敌城读取
 * UserData.getAttackCostEnergy(false)；跨服赛事不消费该池，其他目标也没有统一成本来源。
 */
function actionEnergyCost(spec, branch) {
  if (!spec || spec.key !== 'city' || branch !== 'attack') return null;
  var flags = marchApi.flags();
  if (flags && (flags.tm || flags.master || flags.teamLegend || flags.ava || flags.eni))
    return null;
  var user = dataCenter && dataCenter.UserData;
  if (!user || typeof user.getAttackCostEnergy !== 'function') return null;
  try {
    var cost = Number(user.getAttackCostEnergy(false));
    return Number.isFinite(cost) && cost > 0 ? cost : null;
  } catch (err) {
    log.warn('read attack energy cost failed. %s', err && err.message);
    return null;
  }
}

async function waitEnergyIncrease(before, session) {
  var deadline = Date.now() + ENERGY_REFILL_WAIT_MS;
  while (flowAlive(session) && Date.now() < deadline) {
    var current = actionEnergy();
    if (current != null && current > before) return true;
    await sleep(ENERGY_REFILL_POLL_MS, ctxRef && ctxRef.signal);
  }
  return false;
}

/**
 * 首波上线前预留整批体力；不足时按自动打野口径逐枚补药，每枚状态落地后继续判断总额。
 * @param {number} [waves] 本批直发行军波数；auto 单步缺省为 1
 */
async function ensureActionEnergy(spec, branch, session, waves) {
  var perWave = actionEnergyCost(spec, branch);
  if (perWave == null) return true;
  var cost = perWave * Math.max(1, Number(waves) || 1);
  while (flowAlive(session)) {
    var current = actionEnergy();
    if (current == null) {
      log.warn('action energy unavailable, keep original march flow. key=%s', spec.key);
      return true;
    }
    if (current >= cost) return true;
    if (!cfg.autoRefillStamina) {
      log.info('action energy insufficient, abort. current=%d;cost=%d;refill=off', current, cost);
      return false;
    }
    var pot = item.pickMostHeld(STAMINA_POTS);
    if (!pot) {
      log.info(
        'action energy insufficient and no stamina potion held. current=%d;cost=%d',
        current,
        cost,
      );
      return false;
    }
    var ret = await net.sendGuarded(CMD_ITEM_USE, { itemid: pot.itemId, amount: 1 });
    if (!flowAlive(session)) return false;
    if (!ret || !ret.ok) {
      log.info(
        'stamina potion rejected, abort march. itemId=%d;code=%s;data=%s',
        pot.itemId,
        ret && ret.code,
        ret && ret.data,
      );
      return false;
    }
    log.info('used stamina potion for quick attack. itemId=%d', pot.itemId);
    if (!(await waitEnergyIncrease(current, session))) {
      log.info('stamina update timeout, abort march. itemId=%d;before=%d', pot.itemId, current);
      return false;
    }
  }
  return false;
}

function findNamedNode(root, names) {
  if (!root) return null;
  if (names.indexOf(root.name) >= 0) return root;
  var children = root.children || [];
  for (var i = 0; i < children.length; i++) {
    var found = findNamedNode(children[i], names);
    if (found) return found;
  }
  return null;
}

function buttonNodeOf(value) {
  return value && value.node ? value.node : value || null;
}

function buttonUsable(node) {
  if (!node || node.activeInHierarchy === false || node.active === false) return false;
  var button =
    typeof cc !== 'undefined' && cc.Button && node.getComponent
      ? node.getComponent(cc.Button)
      : null;
  return !!button && button.interactable !== false;
}

/** 原生战斗面板初始化的最长等待时间；兼容同步 onShow 与异步 prefab/UI 加载。 */
const NATIVE_AUTO_PANEL_TIMEOUT_MS = 2000;
/** StartFight 后原生风险确认框的出现窗口（老插件同口径，只检查一次）。 */
const NATIVE_AUTO_CONFIRM_DELAY_MS = 500;

/**
 * 原生一键上阵的普通兵候选池。不上雷神必须在 BattleItemData 创建前过滤，
 * 让 QuickArmyEnterBtn 从源头看不到 quality=5；不能等 StartFight 生成阵容后删格，否则 UI、容量和请求会失配。
 */
function nativeAutoArmies(WorldUtils, skipLeiShen) {
  var armies = WorldUtils.getAttackerMyArmys();
  if (!skipLeiShen) return armies;
  if (!Array.isArray(armies)) return [];
  return armies.filter(function (item) {
    var army = item && item.ArmyData;
    if (!army) return false;
    return Number(army.quality != null ? army.quality : army.Quality) !== 5;
  });
}

/**
 * 一键上阵只走游戏已验证的 PVP 原生链：构造 BattleData(PVP) →
 * WorldUtils.startBattleWithCampMarchCheck → 等 BattleEmPanel.onShow →
 * QuickArmyEnterBtn.onClick → StartFight。任一运行时符号或面板契约漂移均停，不降级为 PocketCC 发包链。
 */
async function runNativeAutoStep(spec, comp, session, stepNo) {
  var battlePanelMod = game.get('BattleEmPanel');
  var BattleEmPanel = battlePanelMod && battlePanelMod.default;
  var modelMod = game.get('NWorldMapModel');
  var marchCommon = game.get('NWorldMapMarchCommon');
  var worldUtilsMod = game.get('WorldUtils');
  var battleMod = game.get('BattleData');
  var WorldUtils = worldUtilsMod && worldUtilsMod.default;
  var BattleData = battleMod && battleMod.BattleData;
  var BattleItemData = battleMod && battleMod.BattleItemData;
  var BattleType = battleMod && battleMod.BattleType;
  var tile = comp && comp.tileInfo;
  var user = dataCenter && dataCenter.UserData;
  var cityModel = modelMod && modelMod.default && modelMod.default.instance;
  var marchType = marchCommon && marchCommon.NMarchType;

  if (
    spec.key !== 'city' ||
    !BattleEmPanel ||
    !BattleEmPanel.prototype ||
    !WorldUtils ||
    typeof WorldUtils.getAttackerMyArmys !== 'function' ||
    typeof WorldUtils.startBattleWithCampMarchCheck !== 'function' ||
    !BattleData ||
    !BattleItemData ||
    !BattleType ||
    !cityModel ||
    typeof cityModel.getCityInfoByTileId !== 'function' ||
    !marchType ||
    marchType.ATTACK_PLAYER == null ||
    !tile ||
    tile.id == null ||
    tile.tileX == null ||
    tile.tileY == null ||
    !user ||
    typeof cc === 'undefined' ||
    typeof cc.v2 !== 'function'
  ) {
    log.warn(
      'native auto unavailable: PVP runtime contract missing. key=%s;step=%d',
      spec.key,
      stepNo,
    );
    return false;
  }

  var city = cityModel.getCityInfoByTileId(tile.id);
  if (!city) {
    log.warn('native auto unavailable: city info missing. key=%s;step=%d', spec.key, stepNo);
    return false;
  }

  var panel = null;
  var resolvePanel;
  var panelReady = new Promise(function (resolve) {
    resolvePanel = resolve;
  });
  var restore = wrapProto(BattleEmPanel.prototype, 'onShow', function (shown) {
    if (!panel) {
      panel = shown;
      resolvePanel(shown);
    }
  });
  var transition = { session: session, comp: comp };
  nativeAutoTransition = transition;
  try {
    var attackerArmies = nativeAutoArmies(WorldUtils, cfg.battleStrategy.skipLeiShen);
    if (!attackerArmies.length) {
      log.warn('native auto unavailable: no eligible army. key=%s;step=%d', spec.key, stepNo);
      return false;
    }
    var attacker = new BattleItemData(user.UID, user.Name, 0, null, user.ICONURL, attackerArmies);
    var defender = new BattleItemData(0, city.name, 0, null, city.Avatarurl, []);
    var otherData = {
      targetPos: cc.v2(tile.tileX, tile.tileY),
      enemyInfo: city,
      marchType: marchType.ATTACK_PLAYER,
    };
    var battleData = new BattleData(BattleType.PVP, attacker, defender, otherData);
    WorldUtils.startBattleWithCampMarchCheck(battleData);

    panel = await Promise.race([
      panelReady,
      sleep(NATIVE_AUTO_PANEL_TIMEOUT_MS).then(function () {
        return null;
      }),
    ]);
    if (!flowAlive(session)) return false;
    if (!panel) {
      log.warn('native auto BattleEmPanel timed out. key=%s;step=%d', spec.key, stepNo);
      return false;
    }

    var quickNode = panel.QuickArmyEnterBtnNode;
    var quick = quickNode && quickNode._components && quickNode._components[0];
    if (!quick || typeof quick.onClick !== 'function' || typeof panel.StartFight !== 'function') {
      log.warn('native auto panel contract missing. key=%s;step=%d', spec.key, stepNo);
      return false;
    }

    quick.onClick.call(quick);
    if (!flowAlive(session)) return false;
    panel.StartFight.call(panel);
    log.info('native auto dispatched. key=%s;step=%d', spec.key, stepNo);

    await sleep(NATIVE_AUTO_CONFIRM_DELAY_MS);
    if (!flowAlive(session) || typeof cc.find !== 'function') return true;
    var confirmNode = cc.find('UICanvas/TipsLayer/ConfirmPanel');
    var confirm =
      confirmNode && confirmNode.getComponent && confirmNode.getComponent('ConfirmPanel');
    if (confirm && confirm.MarkToggle && typeof confirm.OnSureClick === 'function') {
      confirm.MarkToggle.isChecked = true;
      confirm.OnSureClick();
      log.info('native auto confirmation accepted. key=%s;step=%d', spec.key, stepNo);
    }
    return true;
  } catch (err) {
    log.warn('native auto transition threw. key=%s;step=%d', spec.key, stepNo, err);
    return false;
  } finally {
    restore();
    if (nativeAutoTransition === transition) nativeAutoTransition = null;
  }
}

function mountButtons(spec, comp) {
  if (!panelButtons || !comp || !comp.node) return;
  // 四按钮只进入已取得真实结构证据的敌城与遗迹攻击面板；其它目标继续保留原键盘能力。
  if (spec.key !== 'city' && spec.key !== 'site' && spec.key !== 'siteDetail') {
    panelButtons.hide();
    return;
  }
  var root = comp.node;
  var attack =
    buttonNodeOf(comp.BtnAttack || comp.btnAttack) ||
    findNamedNode(root, ['BtnAttack', 'btnAttack']);
  var layout =
    buttonNodeOf(comp.BtnLayout) ||
    findNamedNode(root, ['BtnLayout', 'btnLayout']) ||
    (attack && attack.parent);
  if (!layout || !buttonUsable(attack)) {
    panelButtons.hide();
    return;
  }
  if (spec.key === 'city' && Number(comp._btnType) !== 0) {
    panelButtons.hide();
    return;
  }
  if ((spec.key === 'site' || spec.key === 'siteDetail') && spec.gate) {
    try {
      var branch = spec.branchOf ? spec.branchOf(comp) : null;
      // WorldSiteDetailPanel 只给遗迹视图挂按钮；堡垒等其它视图仍保留原键盘能力。
      if (
        (spec.key === 'siteDetail' && branch !== 'relic') ||
        (spec.branchOf && !branch) ||
        spec.gate(comp, branch)
      ) {
        panelButtons.hide();
        return;
      }
    } catch (err) {
      log.warn('site button gate threw, hide buttons. key=%s', spec.key, err);
      panelButtons.hide();
      return;
    }
  }
  panelButtons.show(comp, layout, attack);
}

function scanRuinedPanel() {
  if (!aliveFn() || typeof cc === 'undefined' || !cc.director) return;
  var scene = cc.director.getScene();
  if (!scene) return;
  var stack = [scene];
  var spec = QUICK_ATTACK_TARGETS.filter(function (item) {
    return item.key === 'site';
  })[0];
  while (stack.length) {
    var root = stack.pop();
    if (!root) continue;
    var children = root.children || [];
    for (var j = 0; j < children.length; j++) stack.push(children[j]);
    if (root.name !== 'WorldRuinedbuildPanel' || root.activeInHierarchy === false) continue;
    var comps = root._components || [];
    for (var i = 0; i < comps.length; i++) {
      var comp = comps[i];
      var site = comp && comp._siteData;
      if (!site || Number(site.State) !== WORLD_SITE_STATE_FIGHT) continue;
      var attack =
        buttonNodeOf(comp.BtnAttack || comp.btnAttack) ||
        findNamedNode(root, ['BtnAttack', 'btnAttack']);
      // 新版遗迹没有稳定类名和已验证动作实现，只在“战斗态 + 原生攻击按钮可见可点”双证据下登记。
      if (!buttonUsable(attack)) continue;
      var target = readSiteTarget(comp);
      if (!target) continue;
      if (!activePanel || activePanel.comp !== comp) {
        cancelDispatch();
        activePanel = { spec: spec, comp: comp, target: target, ruined: true };
        mountButtons(spec, comp);
      }
      return;
    }
  }
  if (activePanel && activePanel.ruined) onPanelDisable(activePanel.comp);
}

// ── 面板 onShow / onDisable 包装（拦在面板自己身上）─────────────────────
/**
 * 面板出现：让游戏原 onShow 先跑（填好 tileInfo / _siteData），再把目标登记进 activePanel。
 * 覆盖式：新面板直接替换旧登记（一次只展示一个面板）；监听常驻挂在外层，不在这里动手。
 * @param {object} spec 场景定义
 * @param {object} comp 面板组件实例（this）
 */
function onPanelShow(spec, comp) {
  // info 而非静默：功能暂停时开面板不登记是「之后按键全无反应」的典型前因，低频事件必须留痕
  if (!aliveFn()) {
    log.info('panel shown while paused, skip. key=%s', spec.key);
    return;
  }
  var t = cfg.targets[spec.key];
  if (!t || !t.enabled) return;

  // 默认适配器读 tileInfo.tileX/tileY；遗迹这类坐标不在地块信息上的面板由 spec.read 接管
  var target = spec.read ? spec.read(comp) : readTileTarget(comp[spec.field]);
  if (!target || target.x == null || target.y == null) {
    // info 而非 debug：面板开了却读不到目标 = 快捷键失灵的直接证据（低频事件），必须进默认日志流
    log.info('panel shown without tile coords, skip. key=%s', spec.key);
    return;
  }

  // 目标切换必须取消旧会话；迟到应答不能继续向新目标发送后续波次。
  if (!activePanel || activePanel.comp !== comp) cancelDispatch();
  activePanel = { spec: spec, comp: comp, target: target };
  mountButtons(spec, comp);
  // info：每次手动开面板一条，是「按键为什么有/没有反应」的第一现场（debug 档默认不进日志流）
  log.info(
    'panel active. key=%s;x=%d;y=%d;siteId=%s',
    spec.key,
    activePanel.target.x,
    activePanel.target.y,
    activePanel.target.siteId != null ? activePanel.target.siteId : '-',
  );
  // 触屏快捷条跟面板显隐：有面板才浮出按钮，关面板即收起
  syncTouchBar();
}

/**
 * 默认目标适配器：从 onShow 已填好的地块信息（tileInfo/_tileInfo）拷出纯标量目标。
 * entityType 一并带上，供同面板多实体分流（见 pickBranch）。
 * @param {object} tile 面板上的地块信息对象
 * @returns {object|null} {x,y,serverId,subMap,entityType}；坐标缺失返回 null
 */
function readTileTarget(tile) {
  if (!tile || tile.tileX == null || tile.tileY == null) return null;
  return {
    x: tile.tileX | 0,
    y: tile.tileY | 0,
    serverId: tile.serverId,
    subMap: tile.subMap,
    // 地块实体类型原值（boss 场景靠它区分普通/BOSS_V2/宝藏守卫/联盟机甲）
    entityType: tile.type,
  };
}

/**
 * 面板消失：若消失的正是当前 activePanel 的面板，清空登记（监听常驻，由 run/pause 管）。
 * @param {object} comp 面板组件实例（this）
 */
function onPanelDisable(comp) {
  if (!activePanel || activePanel.comp !== comp) return;
  var nativeTransition =
    nativeAutoTransition &&
    nativeAutoTransition.comp === comp &&
    nativeAutoTransition.session === dispatchSession;
  activePanel = null;
  syncTouchBar();
  // 原生 BtnAttack 正常会先关闭目标弹窗再同步打开 BattleEmPanel；只有这一个当前会话的过渡不自取消。
  // pause 仍直接 cancelDispatch；期间若出现另一目标，onPanelShow 因 activePanel 为空也会取消当前会话。
  if (!nativeTransition) cancelDispatch();
  if (panelButtons) panelButtons.hide(comp);
}

/**
 * 用一个原型方法包装：实例属性遮蔽原型，仅当最外层还是自己时才还原。
 * @param {object} proto 目标 prototype
 * @param {string} name 方法名 onShow/onDisable
 * @param {function(...):void} after 原方法执行完后回调（收 this 与实参数组）
 * @returns {function} 还原函数
 */
function wrapProto(proto, name, after) {
  var hadOwn = Object.prototype.hasOwnProperty.call(proto, name);
  var orig = hadOwn ? proto[name] : typeof proto[name] === 'function' ? proto[name] : null;
  var wrapper = function () {
    var ret;
    if (orig) ret = orig.apply(this, arguments);
    try {
      after(this, arguments);
    } catch (err) {
      log.warn('%s wrapper threw.', name, err);
    }
    return ret;
  };
  proto[name] = wrapper;
  return function () {
    if (proto[name] === wrapper) {
      if (hadOwn) proto[name] = orig;
      else delete proto[name];
    }
  };
}

/**
 * 挂一个场景的面板钩子（幂等：已 hook 的 cls 跳过）。
 * 面板类首次解析不到不阻断（典型：基地里首次启用时世界地图子包尚未加载）：
 * 保留 classOf=null，由 retryHooks 在运行期周期重试，挂满即停。
 * @param {object} spec 场景定义
 */
function hookSpec(spec) {
  if (hooks.has(spec.cls)) return;
  var Klass = classOf[spec.cls];
  if (!Klass) {
    var mod = game.get(spec.cls);
    Klass = (mod && mod.default) || null;
    classOf[spec.cls] = Klass;
  }
  if (!Klass || !Klass.prototype) {
    log.debug('panel class not loaded yet. cls=%s', spec.cls);
    return;
  }
  var proto = Klass.prototype;
  var restores = [
    wrapProto(proto, 'onShow', function (self) {
      onPanelShow(spec, self);
    }),
    wrapProto(proto, 'onDisable', function (self) {
      onPanelDisable(self);
    }),
  ];
  hooks.set(spec.cls, restores);
}

/**
 * 重试挂载尚未就绪的面板类；全部挂满（hooks 数 == 注册表条数）即停掉定时器。
 */
function retryHooks() {
  if (!aliveFn()) return;
  QUICK_ATTACK_TARGETS.forEach(hookSpec);
  if (hooks.size >= QUICK_ATTACK_TARGETS.length) stopClassRetry();
}

/**
 * 启动类重试轮询（幂等；托管定时器，pause 自动清，句柄复位由 stopClassRetry 负责）。
 */
function startClassRetry() {
  if (retryTimer >= 0 || !ctxRef) return;
  retryTimer = ctxRef.setInterval(retryHooks, CLASS_RETRY_MS);
}

/**
 * 停止类重试轮询并复位句柄（resume 后 run 重新评估是否再启）。
 */
function stopClassRetry() {
  if (retryTimer < 0) return;
  if (ctxRef) ctxRef.clearInterval(retryTimer);
  retryTimer = -1;
}

/**
 * 摘掉全部面板钩子 + 键盘监听 + activePanel（功能停用时）。
 */
function unhookAll() {
  hooks.forEach(function (restores) {
    restores.forEach(function (r) {
      r();
    });
  });
  hooks.clear();
  detachKey();
  activePanel = null;
  cancelDispatch();
  if (panelButtons) panelButtons.hide();
}

// ── 键盘分派 ───────────────────────────────────────────────────────────
/**
 * 解析按键 → { digit:1..8|null, triple:boolean }。以 event.code 为主（与 Shift 无关，最稳），
 * event.key 数字/符号兜底。ctrl/alt/meta 组合、以及「正在输入框打字」（core/hotkeys isTypingTarget，
 * 已穿透 Shadow DOM 取真实焦点元素）一律忽略，热键让位给打字。
 * @param {KeyboardEvent} e
 * @returns {{digit:number|null, triple:boolean}}
 */
function readHotkey(e) {
  if (isTypingTarget(e)) return { digit: null, triple: false };
  if (e.ctrlKey || e.altKey || e.metaKey) return { digit: null, triple: false };

  var digit = 0;
  var m = typeof e.code === 'string' && /^Digit([1-8])$/.exec(e.code);
  if (m) {
    digit = parseInt(m[1], 10);
  } else {
    var k = e.key;
    if (k >= '1' && k <= '8') digit = k.charCodeAt(0) - 48;
    else {
      var symbols = { '!': 1, '@': 2, '#': 3, $: 4, '%': 5, '^': 6, '&': 7, '*': 8 };
      if (symbols[k]) digit = symbols[k];
    }
  }
  return { digit: digit || null, triple: !!e.shiftKey };
}

/** @type {number} 懒登记扫描冷却（毫秒）：连按无面板时避免每键整树遍历 */
const ADOPT_COOLDOWN_MS = 1000;

/** @type {number} 上次懒登记扫描时刻（0=从未扫过） */
var lastAdoptAt = 0;

/**
 * 按键时懒登记：activePanel 为空时从 cc 场景树找当前在场面板并补登记。
 * 覆盖三类「onShow 没登记上」：① 面板在 feat 暂停期打开（onPanelShow 早退，resume 不补登记）；
 * ② 对象池复用/实例属性遮蔽导致 onShow 包装未触发；③ 先开面板后启用功能。
 * 只认注册表里的类（instanceof）+ 激活节点 + 目标可读，不会误登记别家面板；失败后 1s 内不重复扫。
 * @returns {{spec:object, comp:object, target:object}|null}
 */
function adoptLivePanel() {
  var now = Date.now();
  if (now - lastAdoptAt < ADOPT_COOLDOWN_MS) return null;
  lastAdoptAt = now;
  try {
    if (typeof cc === 'undefined' || !cc || !cc.director) return null;
    var scene = cc.director.getScene();
    if (!scene) return null;
    var cand = [];
    QUICK_ATTACK_TARGETS.forEach(function (spec) {
      var t = cfg.targets[spec.key];
      var Klass = classOf[spec.cls];
      if (Klass && t && t.enabled) cand.push({ spec: spec, Klass: Klass });
    });
    if (!cand.length) return null;
    var stack = [scene];
    while (stack.length) {
      var n = stack.pop();
      if (!n) continue;
      var ch = n.children;
      if (ch) for (var j = 0; j < ch.length; j++) stack.push(ch[j]);
      if (!n.activeInHierarchy) continue;
      var comps = n._components;
      if (!comps) continue;
      for (var i = 0; i < comps.length; i++) {
        var c = comps[i];
        for (var k = 0; k < cand.length; k++) {
          if (!(c instanceof cand[k].Klass)) continue;
          var spec = cand[k].spec;
          var target = spec.read ? spec.read(c) : readTileTarget(c[spec.field]);
          if (!target || target.x == null || target.y == null) continue;
          return { spec: spec, comp: c, target: target };
        }
      }
    }
  } catch (err) {
    log.debug('adopt scan failed: %s', err && err.message);
  }
  return null;
}

// 关面板会取消会话，但旧批次仍须先收尾，避免回包与新批共用切皮账本。
var skinBatchBusy = false;

function dispatchPlans(spec, target, comp, planList) {
  if (dispatchBusy || skinBatchBusy || relocationPending) return false;
  var branch = null;
  if (spec.branchOf) {
    try {
      branch = spec.branchOf(comp) || null;
    } catch (err) {
      log.warn('branch resolver threw, skip. key=%s', spec.key, err);
      return false;
    }
    if (!branch) return false;
  }
  if (spec.gate) {
    var why = null;
    try {
      why = spec.gate(comp, branch);
    } catch (err) {
      log.warn('panel gate threw, send anyway. key=%s', spec.key, err);
    }
    if (why) {
      log.info(
        'attack blocked by panel gate. key=%s;branch=%s;reason=%s;x=%d;y=%d',
        spec.key,
        branch || 'attack',
        why,
        target.x,
        target.y,
      );
      return false;
    }
  }
  // 首波预设在补体力、换皮前同步预检；后续波到实际构造时再判定。
  var first = planList[0];
  if (first && first.kind === 'preset') {
    var heroChk = new Battle().plan().preset(first.index).heroStatus();
    if (heroChk && heroChk.missing.length) {
      log.info(
        'hero not ready, skip. key=%s;digit=%d;expected=%d;ready=%d',
        spec.key,
        first.index,
        heroChk.expected,
        heroChk.ready,
      );
      ui.toast('战斗预设英雄未全部归队，未发兵');
      return false;
    }
  }
  var session = ++dispatchSession;
  dispatchBusy = true;
  if (panelButtons) panelButtons.setBusy(true);
  attackFlow(spec, target, planList, branch, comp, session)
    .catch(function (err) {
      log.warn('attack flow threw!', err);
    })
    .finally(function () {
      if (session !== dispatchSession) return;
      dispatchBusy = false;
      if (panelButtons) panelButtons.setBusy(false);
    });
  return true;
}

function onPanelButton(index) {
  if (!activePanel || !aliveFn()) return;
  var values =
    index < 3 ? [cfg.castleQuickAttackPlans[index]] : cfg.castleQuickAttackPlans.slice(0, 3);
  dispatchPlans(
    activePanel.spec,
    activePanel.target,
    activePanel.comp,
    buildButtonPlanList(values),
  );
}

/**
 * keydown 分派：校验在场面板 -> 解热键 -> 交给 dispatchFire（与触屏快捷条共用执行体）。
 * @param {KeyboardEvent} e 键盘事件
 */
function onKeyDown(e) {
  // debug：按键静默出口的唯一线索（alive=false → feat 被门控暂停）
  if (!aliveFn()) {
    log.debug('key ignored. alive=false');
    return;
  }
  // 懒登记：面板在 feat 暂停期打开（onPanelShow 早退）、或钩子未触发时，按键现场从场景树补登记。
  // 这是「面板开着但按键全无反应」的最后一道兜底，补到即按正常链路继续本次按键。
  if (!activePanel) {
    var adopted = adoptLivePanel();
    if (!adopted) {
      log.debug('key ignored. alive=true;panel=none');
      return;
    }
    activePanel = adopted;
    mountButtons(adopted.spec, adopted.comp);
    log.info(
      'panel adopted at keypress. key=%s;x=%d;y=%d',
      adopted.spec.key,
      adopted.target.x,
      adopted.target.y,
    );
    // 懒登记补到的面板也要浮出快捷条（与 onPanelShow 同口径）
    syncTouchBar();
  }

  if (!hasLivePanel()) return;

  var hk = readHotkey(e);
  if (!hk.digit) return;

  var t = cfg.targets[activePanel.spec.key];
  if (!t || !t.enabled) return;

  e.preventDefault();
  e.stopPropagation();
  dispatchFire(hk.digit, hk.triple);
}

/**
 * 在场面板复查（键盘与触屏按钮共用）：onDisable 漏触发时（切场景/对象池复用未 destroy），
 * 面板实际已不在场则收摊并同步快捷条显隐——面板已死还留着按钮，点下去只会静默无效。
 * @returns {boolean} 面板仍可发车
 */
function hasLivePanel() {
  if (!activePanel) return false;
  var comp = activePanel.comp;
  var node = comp && comp.node;
  if (!comp || comp.isValid === false || (node && node.activeInHierarchy === false)) {
    activePanel = null;
    syncTouchBar();
    return false;
  }
  return true;
}

/**
 * 解出预设号后的执行体（键盘 1-8 / Shift+1-8 与触屏快捷条共用）：
 * 面板态分支 -> 前置闸 -> 组装单次/三连计划 -> 交给 attackFlow。
 * @param {number} digit 预设号 1-8
 * @param {boolean} triple 是否三连
 */
function dispatchFire(digit, triple) {
  var spec = activePanel.spec;
  var target = activePanel.target;
  var comp = activePanel.comp;

  var planList = [{ kind: 'preset', index: digit }];
  // Shift/长按 = 三连；一键一包的场景（spec.noTriple，如钢铁战车同地块重复派必被游戏自拦）让位，不白掉两波队列名额
  if (triple && !spec.noTriple) {
    planList.push({ kind: 'minimal' }, { kind: 'minimal' });
  }

  dispatchPlans(spec, target, comp, planList);
}

/**
 * 触屏快捷条按钮入口：与键盘 1-8 同口径复查后在飞。
 * 按钮只在面板在场时可见，这里仍复查 alive/在场（DOM 显隐可能滞后一帧），统一走 dispatchFire。
 * @param {number} digit 预设号 1-8
 * @param {boolean} triple 是否三连（长按）
 */
function barFire(digit, triple) {
  if (!aliveFn()) {
    log.debug('bar fire ignored. alive=false;digit=%d', digit);
    return;
  }
  if (!hasLivePanel()) return;
  var t = cfg.targets[activePanel.spec.key];
  if (!t || !t.enabled) return;
  log.info('bar fire. key=%s;digit=%d;triple=%d', activePanel.spec.key, digit, triple ? 1 : 0);
  dispatchFire(digit, triple);
}

/**
 * 触屏快捷条是否该显示（面板配置三态：auto 按 pointer:coarse 判定；matchMedia 缺失按桌面处理）。
 * @returns {boolean}
 */
function touchBarWanted() {
  var mode = cfg.touchBar;
  if (mode === 'on') return true;
  if (mode === 'off') return false;
  try {
    return !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  } catch (err) {
    return false;
  }
}

/** 同步快捷条显隐：唯一入口（面板登记/清空、配置变化、懒登记都走这里） */
function syncTouchBar() {
  if (!touchBar) return;
  touchBar.setSlots(cfg.touchBarSlots);
  if (activePanel && aliveFn() && touchBarWanted()) touchBar.show();
  else touchBar.hide();
}

/**
 * 触屏条在场看门狗（托管定时器，pause 自动清）：onDisable 是主路径，但个别面板关闭走
 * 节点隐藏/对象池复用不触发它，按钮会残留屏上——这里周期做一次只读在场复查
 * （无面板/无条时零动作），失效即沿 hasLivePanel 的收摊路径清登记并收起。
 */
function barWatch() {
  if (trackedCastle && trackedCastle.account !== currentAccount()) {
    trackedCastle = null;
    setCityTrackingControls(castleTrackingControls);
  }
  if (!touchBar || !activePanel) return;
  hasLivePanel();
}

/**
 * 一串行军流程：串行逐发、同步等待回包，永不 reject。每发前复查闸门（存活/行军槽/902 在途/兵量），
 * 发空兵或被拒即中止后续（不派空兵打世界目标）；**例外**：`march_time_control_info001` 是服务器瞬时限流，
 * 同一载荷退避重发最多 RATE_RETRY_MAX 次（不拉黑、不掉整串三连）；本发回包后 sleep(tripleIntervalMs) 再发下一发。
 * @param {object} spec 场景定义
 * @param {object} target {x,y,entityType}
 * @param {object[]} planList 逐项 {kind:'preset'|'minimal', index?}
 * @param {string} [branch] 面板态分支键（spec.branchOf 给出）；缺省时按地块实体类型分流
 * @param {object} [comp] 面板组件实例（capacity 读取器要现读面板字段）
 */
async function attackFlow(spec, target, planList, branch, comp, session) {
  var key = branch || pickBranch(spec, target);
  if (
    cfg.relocateBeforeAttack &&
    spec.key === 'city' &&
    key === 'attack' &&
    (!(await prepareCastleRelocation(target, comp, session)) || !flowAlive(session))
  )
    return;
  // auto 步骤在主循环内处理：不走 PocketCC 的 marchType、容量、编队构造或发包链，
  // 但不再提前结束整串——一键三连中 auto 位于任意槽位时，后续槽位仍继续执行。
  var t = (cfg.targets[spec.key] && cfg.targets[spec.key].marchTypes) || {};
  var base = t[key] | 0;
  if (!base) {
    log.warn('no marchType configured, abort. key=%s;branch=%s', spec.key, key);
    return;
  }
  // 发包动词（spec.verbs[branch]）：attack=902 MARCH_WORLD_POINT，defend=1205 ALLIANCE_Defend（同盟城增援）
  var verb = (spec.verbs && spec.verbs[key]) || 'attack';
  var cmd = verb === 'defend' ? CMD_ALLIANCE_DEFEND : CMD_MARCH_WORLD_POINT;
  var marchType = resolveMarchType(spec, target, key);
  var swapCfg = cfg.skinSwap;
  // 1205 增援强制单波：游戏对同盟城增援有「在途即变撤回」语义，连发第二波必被自己的在途拦
  if (verb === 'defend' && planList.length > 1) {
    log.debug('defend verb is single-wave, trim plan. key=%s;waves=%d', spec.key, planList.length);
    planList = planList.slice(0, 1);
  }
  // 在途闸（spec.uniqueTarget，可函数化）：缺省同地块；uniqueScope='any' 忽略坐标（堡垒口径）
  var unique =
    typeof spec.uniqueTarget === 'function' ? !!spec.uniqueTarget(key) : !!spec.uniqueTarget;
  // 在途闸的收窄口径也可按分支给（同一面板不同分支口径不同：遗迹堡垒全图认 AL_MONSTER_DEFENSE，
  // 八国领地只认同地块同号 40 的行军）
  var uniqueTypes =
    typeof spec.uniqueTypes === 'function' ? spec.uniqueTypes(key) : spec.uniqueTypes;
  var uniqueScope =
    typeof spec.uniqueScope === 'function' ? spec.uniqueScope(key) : spec.uniqueScope;
  // 驻留型分支（spec.stay，增援/驻军）：部队到达后驻守目标、不自己返程，
  // 相位 D 必须改挂到达边沿（城市增援 state2 / 塔驻军 state11），否则待机皮要等 15 分钟看门狗兜底。
  var stay = !!(spec.stay && spec.stay(comp, key));

  // 目标容量：开始前读一次，逐波扣减（士兵数截断 / 队伍数扣 1）。
  // 只对声明了 capacity 的 spec 且只在增援分支生效（capacity 内部自己判 branch），攻打不截断。
  var cap = null;
  var remain = Infinity;
  if (spec.capacity) {
    try {
      cap = await spec.capacity(comp, target, key);
    } catch (err) {
      log.warn('capacity reader threw, send without cap. key=%s;branch=%s', spec.key, key, err);
    }
    if (!flowAlive(session)) return;
    if (cap && cap.blocked) {
      log.info('target not reinforceable, abort. key=%s;branch=%s', spec.key, key);
      return;
    }
    if (cap) {
      remain = Number(cap.max) - Number(cap.now);
      log.info(
        'target capacity. key=%s;branch=%s;now=%d;max=%d;unit=%s;remain=%d',
        spec.key,
        key,
        cap.now,
        cap.max,
        cap.unit,
        remain,
      );
      if (!(remain > 0)) {
        log.info(
          'target capacity full, abort. key=%s;branch=%s;now=%d;max=%d',
          spec.key,
          key,
          cap.now,
          cap.max,
        );
        return;
      }
    }
  }

  // 首波前一次性预留整批体力，避免 815 后的本地快照只够下一波、第三波才被服务器拒绝。
  // auto 由游戏原生出征同样消耗一波体力；一键三连中 auto 之后的槽位也会继续执行，故全串逐波计入。
  // 原生 auto 不经本模块的 902 回包链，仍不进入切皮账本。
  var energyWaveCount = planList.length;
  var presetIndex = null;
  for (var p = 0; p < planList.length; p++) {
    if (presetIndex == null && planList[p].kind === 'preset') presetIndex = planList[p].index;
  }
  if (
    energyWaveCount &&
    (!(await ensureActionEnergy(spec, key, session, energyWaveCount)) || !flowAlive(session))
  )
    return;

  // 切皮批次只预切一次；成功行军立即入账，finally 在发送流程结束后统一回切。
  var batchSwap = null;
  var batchStarted = false;
  try {
    for (var i = 0; i < planList.length; i++) {
      if (!flowAlive(session)) return;
      var step = planList[i];
      if (step.kind === 'auto') {
        var autoOk = await runNativeAutoStep(spec, comp, session, i + 1);
        if (!flowAlive(session)) return;
        if (!autoOk) {
          log.info('native auto failed, abort combo. key=%s;step=%d', spec.key, i + 1);
          return;
        }
        if (i < planList.length - 1) {
          await sleep(cfg.tripleIntervalMs, ctxRef && ctxRef.signal);
        }
        continue;
      }

      if (!march.canMarch()) {
        log.info('no free march slot, abort. key=%s;step=%d', spec.key, i + 1);
        return;
      }
      if (net.isSending(cmd)) {
        log.info('march in flight, abort. key=%s;step=%d;cmd=%d', spec.key, i + 1, cmd);
        return;
      }
      // 在途唯一闸：按分支检查同地块或全图；在预切前读取行军快照，避免白切一趟城皮。
      var occupied = unique && (await busyMarchAt(target, uniqueTypes, uniqueScope));
      if (!flowAlive(session)) return;
      if (occupied) {
        log.info(
          'own march already on this tile, abort. key=%s;step=%d;x=%d;y=%d',
          spec.key,
          i + 1,
          target.x,
          target.y,
        );
        return;
      }

      if (!batchStarted) {
        batchStarted = true;
        skinBatchBusy = true;
        batchSwap = await beginMarchBatch({
          cfg: swapCfg,
          net: net,
          signal: ctxRef && ctxRef.signal,
          presetIndex: presetIndex,
        });
        if (!flowAlive(session)) return;
        if (batchSwap.skipped) {
          log.debug('skin swap batch pre skip. key=%s;reason=%s', spec.key, batchSwap.reason);
        } else {
          log.info(
            'skin swap batch pre. key=%s;reason=%s;landed=%s;code=%d;rt=%dms;base=%s;load=%s',
            spec.key,
            batchSwap.reason,
            batchSwap.landed,
            batchSwap.code,
            batchSwap.rtMs,
            batchSwap.base,
            batchSwap.load,
          );
        }
      }

      // 行军节奏闸：902 必须距「我们最后一发真上线的 855」凑满 SKIN_MARCH_GAP_MS（实测分隔带 (1.863s, 2.012s]，定档 2000）。
      // 不区分是哪一相位发的：待机归位(D) / 在途回切(C) / 放弃回切(revert) 占同一条全局时钟——
      // 「待机=出征皮」时 A 相 no-op，玩家一见部队返程就按键，撞的正是 D 相刚发的那发，只看本波 A 相兜不住。
      // 从未发过 855（未启用/未选皮）= Infinity → 零等待，与无切皮功能时逐字节一致。
      if (!(await waitMarchRhythm(spec.key, i + 1)) || !flowAlive(session)) return;

      var plan = new Battle().plan();
      if (step.kind === 'preset') {
        plan.preset(step.index, 0, cfg.battleStrategy).adjust();
        // 雷神开关三态：skipLeiShen 策略强制排除；勾选「补兵使用雷神兵」= 强制允许；
        // 未勾选不传 allowThor → core/battle.js 按预设推导（预设最高级是雷神才补雷神）
        var fillOpts = { minPercent: cfg.refillMinPercent };
        if (cfg.battleStrategy.skipLeiShen) fillOpts.allowThor = false;
        else if (cfg.refillThor) fillOpts.allowThor = true;
        plan.autoFill(fillOpts);
      } else {
        plan.minimal(cfg.battleStrategy);
      }
      var marchData = plan.build();

      var af = marchData.autoFillInfo;
      if (af && af.filled.length) {
        log.info(
          'auto fill. key=%s;step=%d;branch=%d;filled=%s;skipped=%s',
          spec.key,
          i + 1,
          af.branch,
          af.filled
            .map(function (f) {
              return f.pos + ':' + f.armyId + (f.cross ? '*' : '');
            })
            .join(','),
          af.skipped.length ? af.skipped.join(',') : '-',
        );
      }

      // 不比较 heroList 长度：上阵名额的截断不代表英雄未归队。
      var heroChk = plan.heroStatus();
      if (heroChk && heroChk.missing.length) {
        log.info(
          'hero not ready after recalc, abort. key=%s;step=%d;expected=%d;ready=%d',
          spec.key,
          i + 1,
          heroChk.expected,
          heroChk.ready,
        );
        ui.toast('战斗预设英雄未全部归队，未发兵');
        return;
      }

      if (marchTroopCount(marchData) <= 0) {
        log.warn('no army to dispatch, abort. key=%s;step=%d;kind=%s', spec.key, i + 1, step.kind);
        return;
      }
      // 容量闸：士兵数单位按剩余容量逐格截断本波（与游戏 QuickArmyEnterBtn 同口径），
      // 队伍数单位只看条数（一发一队）；截到空 = 目标已无驻军空间，本串中止。
      if (cap) {
        if (cap.unit === 'march') {
          if (remain < 1) {
            log.info('target march cap reached, abort. key=%s;step=%d', spec.key, i + 1);
            return;
          }
          remain -= 1;
        } else {
          var waveLoad = sumTroops(marchData);
          if (remain < waveLoad) {
            var cut = truncateTroops(marchData, remain);
            log.info(
              'trim to target capacity. key=%s;step=%d;wave=%d;remain=%d;trimmed=%d',
              spec.key,
              i + 1,
              waveLoad,
              remain,
              cut,
            );
            if (cut <= 0) {
              log.info('no troop room on target, abort. key=%s;step=%d', spec.key, i + 1);
              return;
            }
            remain = 0;
          } else {
            remain -= waveLoad;
          }
        }
      }
      var sentLoad = loadOf(marchData);

      // since855：902 上线时距上一发 855 的真实毫秒数（-1 = 本场未切过皮），节奏常量定档用的读数
      var sentGap855 = gapSinceSkinSend();
      var ret = await (verb === 'defend' ? march.defend : march.attack)({
        marchType: marchType,
        target: target,
        data: marchData,
      });
      if (ret.ok) {
        var firstData = parseData(ret.data);
        trackBatchMarch(firstData && firstData.marchInfo && firstData.marchInfo.marchId, stay);
      }
      if (!flowAlive(session)) return;

      // 限流（操作过快）不是“这波不能打”，只是“这一刻不给打”：同一载荷退避重发，最多 RATE_RETRY_MAX 次。
      // 不拉黑目标、不中止整串三连（目标仍然有效）；非限流拒 / 退避耗尽才落到下面的终拒分支。
      for (var attempt = 0; !ret.ok && attempt < RATE_RETRY_MAX; attempt++) {
        if (rejectErrKey(ret.data) !== ERR_RATE_LIMIT) break;
        log.info(
          'march rate limited, retry same wave. cmd=%d;key=%s;step=%d;attempt=%d;wait=%dms;since855=%d;data=%s',
          cmd,
          spec.key,
          i + 1,
          attempt + 1,
          RATE_RETRY_MS,
          sentGap855,
          ret.data,
        );
        await sleep(RATE_RETRY_MS, ctxRef && ctxRef.signal);
        if (!flowAlive(session)) return;
        if (!march.canMarch()) {
          log.info('no free march slot before retry, abort. key=%s;step=%d', spec.key, i + 1);
          return;
        }
        // 退避窗内又发过 855（相位 D 归位/C 相回切落在睡眠里）→ 时钟已被重置，重发前重新凑满间隔，否则这一发照样限流
        if (!(await waitMarchRhythm(spec.key, i + 1)) || !flowAlive(session)) return;
        sentGap855 = gapSinceSkinSend();
        ret = await (verb === 'defend' ? march.defend : march.attack)({
          marchType: marchType,
          target: target,
          data: marchData,
        });
        if (ret.ok) {
          var retryData = parseData(ret.data);
          trackBatchMarch(retryData && retryData.marchInfo && retryData.marchInfo.marchId, stay);
        }
        if (!flowAlive(session)) return;
      }

      if (ret.ok) {
        log.info(
          'march ok. cmd=%d;key=%s;step=%d/%d;marchType=%d(base=%d);x=%d;y=%d;load=%d;preSwapBase=%s;since855=%d',
          cmd,
          spec.key,
          i + 1,
          planList.length,
          marchType,
          base,
          target.x,
          target.y,
          sentLoad,
          batchSwap && batchSwap.base != null ? batchSwap.base : '-',
          sentGap855,
        );
      } else {
        log.info(
          'march rejected, abort combo. cmd=%d;key=%s;step=%d;code=%d;marchType=%d;base=%d;flags=%s;since855=%d;data=%s',
          cmd,
          spec.key,
          i + 1,
          ret.code,
          marchType,
          base,
          JSON.stringify(marchApi.flags()),
          sentGap855,
          ret.data,
        );
        return;
      }

      if (i < planList.length - 1) {
        await sleep(cfg.tripleIntervalMs, ctxRef && ctxRef.signal);
      }
    }
  } finally {
    if (batchStarted) {
      try {
        var post = await finishMarchBatch({
          cfg: swapCfg,
          net: net,
          signal: ctxRef && ctxRef.signal,
        });
        var postLine = 'skin swap batch post. key=%s;reason=%s;landed=%s;code=%d;rt=%dms';
        var postEmit =
          post.reason === REASON.SWITCH || post.reason === REASON.REJECTED ? log.info : log.debug;
        postEmit(postLine, spec.key, post.reason, post.landed, post.code, post.rtMs);
      } finally {
        skinBatchBusy = false;
      }
    }
  }
}

/**
 * 同面板多实体分流：一个面板类吃多种地块实体时，按地块实体类型挑注册表里的行军类型分支名。
 * 判定序与游戏 WorldBossDetailPanel._onClickAttackBtn 一致：BOSS_V2 → attackV2、宝藏守卫 → treasure、
 * 联盟机甲 → alliance、其余（普通世界 BOSS）→ attack。四型互斥，先后序不影响结果。
 * 未声明该分支的 spec 不参与分流（恒 attack，行为与改前一致）。
 * @param {object} spec 场景定义
 * @param {object} target {x,y,entityType}
 * @returns {string} marchTypes / marchMembers 里的分支键名
 */
function pickBranch(spec, target) {
  var t = (cfg.targets[spec.key] && cfg.targets[spec.key].marchTypes) || {};
  if (t.attackV2 && marchApi.isBossV2(target.entityType)) return 'attackV2';
  if (t.treasure && marchApi.isTreasureBoss(target.entityType)) return 'treasure';
  if (t.alliance && marchApi.isAllianceBoss(target.entityType)) return 'alliance';
  return 'attack';
}

/**
 * 本次出征的 marchType：先定分支（面板态 branchOf 优先，否则按地块实体类型分流），再做跨服战场漂移换算。
 * target 一并交给 resolve：遗迹的 17→103 要看 siteId（其余场景 resolve 不读它）。
 * @param {object} spec 场景定义
 * @param {object} target {x,y,entityType,siteId?}
 * @param {string} [branch] 已定分支键（attackFlow 传入）
 * @returns {number}
 */
function resolveMarchType(spec, target, branch) {
  var t = (cfg.targets[spec.key] && cfg.targets[spec.key].marchTypes) || {};
  var bkey = branch || pickBranch(spec, target);
  // 声明了枚举成员名的分支（世界 BOSS 四型/遗迹/塔/固定建筑）：以游戏 MarchType 运行时值为权威源，
  // marchTypes 数值仅漂移兜底。成员名可以是函数值（AVA 固定建筑按服旗选 TM/大师/传奇/新 CAB 四代号）。
  var mv = spec.marchMembers && spec.marchMembers[bkey];
  var member = typeof mv === 'function' ? mv() : mv;
  var base = member ? marchApi.typeOf(member, t[bkey] | 0) : t[bkey] | 0;
  var resolved = marchApi.resolve(base, MARCH_FALLBACK, target);
  if (resolved !== base)
    log.warn(
      'marchType drift. key=%s;base=%d->%d;flags=%s',
      spec.key,
      base,
      resolved,
      JSON.stringify(marchApi.flags()),
    );
  return resolved;
}

/**
 * 注入模块配置：`tripleIntervalMs`/`targets` 是内置常量（面板不出这两项，随 toModuleCfg 原样推入），
 * `skinSwap`/`refillThor` 是面板可调区段 —— 热更后下一波攻击即生效（相位 D 的宿主面与补位决策都现读 cfg）。
 * enabled=false 时顺带摘净钩子（reactor 稍后会 pause；此处保证停用不留常驻包装）。
 * @param {object} partial { enabled, tripleIntervalMs, targets:{ <key>:{enabled,marchTypes} }, skinSwap, refillThor }
 * @returns {object} 当前 cfg
 */
function configure(partial) {
  if (!partial) return cfg;
  if (typeof partial.tripleIntervalMs === 'number' && partial.tripleIntervalMs >= 0) {
    cfg.tripleIntervalMs = partial.tripleIntervalMs;
  }
  var targets = partial.targets;
  if (targets) {
    QUICK_ATTACK_TARGETS.forEach(function (spec) {
      var t = targets[spec.key];
      if (!t) return;
      var cur =
        cfg.targets[spec.key] ||
        (cfg.targets[spec.key] = { enabled: true, marchTypes: Object.assign({}, spec.marchTypes) });
      if (typeof t.enabled === 'boolean') cur.enabled = t.enabled;
      if (t.marchTypes && typeof t.marchTypes.attack === 'number' && t.marchTypes.attack > 0) {
        cur.marchTypes.attack = t.marchTypes.attack;
      }
    });
  }
  if (Array.isArray(partial.castleQuickAttackPlans)) {
    cfg.castleQuickAttackPlans = [0, 1, 2].map(function (index) {
      return normalizeCastleQuickAttackPlan(partial.castleQuickAttackPlans[index], index + 1);
    });
  }
  if (typeof partial.autoRefillStamina === 'boolean') {
    cfg.autoRefillStamina = partial.autoRefillStamina;
  }
  if (typeof partial.relocateBeforeAttack === 'boolean')
    cfg.relocateBeforeAttack = partial.relocateBeforeAttack;
  if ('relocateDistance' in partial)
    cfg.relocateDistance = normalizeRelocateDistance(partial.relocateDistance);
  if (partial.battleStrategy) cfg.battleStrategy = partial.battleStrategy;
  // 城皮切换：只认归一后的区段（normalizeSkinSwapCfg 幂等，面板键形态与已归一形态都吃得下）
  if (partial.skinSwap) cfg.skinSwap = normalizeSkinSwapCfg(partial.skinSwap);
  // 下一波 build 读取最新的雷神开关与兵力下限。
  if (typeof partial.refillThor === 'boolean') cfg.refillThor = partial.refillThor;
  if (partial.refillMinPercent != null)
    cfg.refillMinPercent = normalizeRefillMinPercent(partial.refillMinPercent);
  // 触屏快捷条三态：配置热更即时生效（auto/on/off 切换后无需重开面板）
  if (partial.touchBar != null) {
    cfg.touchBar = normalizeTouchBarMode(partial.touchBar);
    syncTouchBar();
  }
  // 按钮布局：拖拽排布后即时重渲染快捷条（syncTouchBar 统一把 slots 推给实例）
  if (partial.touchBarSlots != null) {
    cfg.touchBarSlots = normalizeTouchBarSlots(partial.touchBarSlots);
    syncTouchBar();
  }
  if (partial.enabled === false) unhookAll();
  return cfg;
}

/**
 * 安装：取网络 + 数据中心，解析各场景面板类（缺类仅记日志，不阻断其它场景）。
 * @param {object} ctx reactor 上下文
 * @returns {boolean}
 */
function install(ctx) {
  ctxRef = ctx;
  if (!panelButtons)
    panelButtons = createPanelButtonsController({ cc: globalThis.cc, onAction: onPanelButton });
  if (installed) return true;

  var missing = [];

  net = ctx.net;
  if (!net.install()) {
    missing.push('pocketcc.net');
    net = null;
  }

  dataCenter = game.get('DataCenter');
  dataCenter = (dataCenter && dataCenter.DATA) || (missing.push('DataCenter'), null);

  QUICK_ATTACK_TARGETS.forEach(function (spec) {
    var mod = game.get(spec.cls);
    classOf[spec.cls] = (mod && mod.default) || null;
    // 类未加载属可预期时序（基地内首次启用时世界地图子包未就绪），不记 warn；
    // run 里未挂满会启动 retryHooks 周期重试，挂满后 hooks.size 体现真实可hook 数。
    if (!classOf[spec.cls]) log.debug('panel class not loaded yet. cls=%s', spec.cls);
  });

  if (missing.length) {
    net = null;
    dataCenter = null;
    log.warn('install failed. missing=%s', missing.join(';'));
    return false;
  }

  installed = true;
  log.info('installed.');
  return true;
}

/**
 * 运行：复位面板登记态、挂常驻按键监听（window 捕获），再按注册表挂面板钩子。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  activePanel = null;
  cancelDispatch();
  if (panelButtons) panelButtons.hide();
  // 触屏快捷条：DOM 生命周期跟 run/pause（pause 销毁、resume 重建），点击回 barFire 走同一条发包链
  touchBar = createTouchBar({ onFire: barFire, slots: cfg.touchBarSlots });
  // 面板关闭的漏触发兜底：条最迟半个周期内跟着面板收起（托管定时器，pause 自动清）
  ctx.setInterval(barWatch, BAR_WATCH_MS);
  // 10018 是视口地块增量；由 reactor 随 run/pause 挂摘，不依赖客户端 EventId。
  ctx.on.push(PUSH_TILEINFO, onTrackedTiles);
  setCityTrackingControls(castleTrackingControls);
  // 新版遗迹没有稳定类名，运行期只按已证实节点名和 _siteData 扫描。
  ruinedScanTimer = ctxRef.setInterval(scanRuinedPanel, 500);
  // 按键监听运行期常驻：与面板开关解耦，覆盖「feat 恢复前已打开面板」的时序缺口
  attachKey();
  QUICK_ATTACK_TARGETS.forEach(hookSpec);
  // 未挂满（面板类晚加载 / 首启在基地）：启动周期重试，进世界地图子包就绪后自动补齐，挂满即停。
  if (hooks.size < QUICK_ATTACK_TARGETS.length) startClassRetry();
  // 相位 D（部队一开始返程就归位待机皮）的订阅是 feat 自持的 march.onStateChange，不在 reactor 触发器清单里：
  //   run 挂（arm 内部先摘再挂，resume 重跑不会重复注册）、pause 摘。
  armSkinSwap(swapHost());
  log.info(
    'started, hooks=%d;skinSwap=%s;touchBar=%s;battlefield=%s',
    hooks.size,
    cfg.skinSwap && cfg.skinSwap.enabled ? 'on' : 'off',
    cfg.touchBar,
    JSON.stringify(marchApi.flags()),
  );
  // 自愈一次（不 await：它带一次 855 往返，不能拖住快捷键挂载）；抛错只 warn，切皮失败绝不影响打靶
  selfHealSkinSwap(swapHost()).catch(function (err) {
    log.warn('855 self-heal threw.', err);
  });
}

/**
 * 停用：摘掉切皮链（march.onStateChange 订阅 + 在途账本 + 看门狗句柄引用）与按键监听。
 * 切皮订阅不摘就会在功能停用后仍按陈旧配置切皮肤（reactor 的触发器摘除管不到这条自持订阅）。
 */
function pause() {
  trackedCastle = null;
  setCityTrackingControls(null);
  disarmSkinSwap();
  stopClassRetry();
  // 触屏快捷条随暂停销毁（resume 由 run 重建）：按钮留在屏上会把「暂停了怎么还能点」变成误发
  if (touchBar) {
    touchBar.destroy();
    touchBar = null;
  }
  if (ruinedScanTimer >= 0 && ctxRef) ctxRef.clearInterval(ruinedScanTimer);
  ruinedScanTimer = -1;
  cancelDispatch();
  activePanel = null;
  syncTouchBar();
  if (panelButtons) panelButtons.hide();
  // 门控暂停：按键监听一并摘（resume 由 run 重挂）；暂停期按键本就该无反应，不留常驻监听空转
  detachKey();
}

// ── 面板 descriptor（「城堡快攻 / 城皮切换」区段）─────────────────────────
/** 城堡快攻三档共用方案；存储值保持兼容，仅调整用户可见文案。 */
const CASTLE_QUICK_ATTACK_PLAN_OPTIONS = [
  { value: 'preset:1', label: '编队1' },
  { value: 'preset:2', label: '编队2' },
  { value: 'preset:3', label: '编队3' },
  { value: 'preset:4', label: '编队4' },
  { value: 'preset:5', label: '编队5' },
  { value: 'preset:6', label: '编队6' },
  { value: 'preset:7', label: '编队7' },
  { value: 'preset:8', label: '编队8' },
  { value: 'minimal', label: '单兵' },
  { value: 'auto', label: '一键上阵' },
];

const CASTLE_QUICK_ATTACK_FIELDS = [
  {
    key: 'PvpSkipLeiShenArmy',
    type: 'checkbox',
    label: '不上雷神',
  },
  {
    key: '_castleQuickAttackNote',
    type: 'note',
    section: '城堡快攻',
    text: '目标弹窗上的快攻1～3按所选方案真实出兵；“一键三连”依次执行三个槽位。',
  },
  {
    key: 'castleQuickAttack1Plan',
    type: 'select',
    label: '快攻1',
    section: '城堡快攻',
    options: CASTLE_QUICK_ATTACK_PLAN_OPTIONS,
  },
  {
    key: 'castleQuickAttack2Plan',
    type: 'select',
    label: '快攻2',
    section: '城堡快攻',
    options: CASTLE_QUICK_ATTACK_PLAN_OPTIONS,
  },
  {
    key: 'castleQuickAttack3Plan',
    type: 'select',
    label: '快攻3',
    section: '城堡快攻',
    options: CASTLE_QUICK_ATTACK_PLAN_OPTIONS,
  },
  {
    key: 'quickAttackAutoRefillStamina',
    type: 'checkbox',
    label: '体力不足时自动补药',
    section: '城堡快攻',
  },
  {
    key: 'relocateBeforeAttack',
    type: 'checkbox',
    label: '迁城攻击',
    section: '城堡快攻',
  },
  {
    key: 'relocateDistance',
    type: 'number',
    label: '距离大于多少格时迁城',
    section: '城堡快攻',
    min: 0,
    step: 1,
  },
  {
    key: '_relocateAttackNote',
    type: 'note',
    section: '城堡快攻',
    text: '仅攻击敌城时生效。距离严格大于设定值才迁城；只用背包道具，不花钻石。未确认落地不出兵。',
  },
  {
    key: '_castleQuickAttackPlanNote',
    type: 'note',
    section: '城堡快攻',
    text: '快攻按钮保留原生攻击按钮显示的本次行动体力消耗；普通地图攻打敌城时逐波检查体力，开启自动补药后按库存最多的体力药逐枚补充。「单兵」只派最低级可用兵种1个；「一键上阵」依赖游戏自动编队能力，两者互不等同。',
  },
];

/**
 * 「出征皮肤 / 主战皮肤」下拉数据源：哨兵项（未选择 = 整条切皮链短路）+ gameData.castleFaces() 逐项。
 * 同步求值、**不发包**（它是 buildPanelHTML 求值链上的一环，口径同 potion-craft 的 formulaOptions）；
 * 清单为空（本场还没同步过 854/10905、或符号漂移）只给一条提示项，不出空下拉。
 * @returns {Array<{value:number, label:string}>}
 */
function skinOptions() {
  var faces = gameData.castleFaces() || [];
  if (!faces.length) return [{ value: SKIN_UNSET, label: '无有效城皮（不自动切皮）' }];
  return [{ value: SKIN_UNSET, label: '未选择（不自动切皮）' }].concat(
    faces.map(function (f) {
      return { value: f.skinId, label: f.name };
    }),
  );
}

/** @type {Array<{value:number, label:string}>} 「待机皮肤」两档（值即 skin-swap 的 IDLE_MODE，面板与决策层同源） */
const IDLE_MODE_OPTIONS = [
  { value: IDLE_MODE.BATTLE, label: '主战皮肤（防御加成最强）' },
  { value: IDLE_MODE.MARCH, label: '出征皮肤（下次出征不用等）' },
];

/**
 * 触屏快捷条字段：显隐三态（auto/on/off）+ 按钮布局（3×3 槽位拖拽）。
 * 放在卡片最前：玩家一眼能把「手机上为何多了一排按钮」关掉。
 * @type {Array<object>}
 */
const TOUCH_BAR_FIELDS = [
  {
    key: 'touchBar',
    type: 'select',
    label: '显示方式',
    section: '触屏快捷条',
    options: [
      { value: 'auto', label: '自动（触屏设备显示）' },
      { value: 'on', label: '始终显示' },
      { value: 'off', label: '关闭（只用键盘）' },
    ],
    hint: '目标面板打开时浮出快捷按钮条：单击发一波，长按三连；拖动顶部把手可挪位置，位置按账号记住。',
  },
  {
    key: 'touchBarSlots',
    type: 'slotgrid',
    label: '按钮布局',
    section: '触屏快捷条',
    rows: 3,
    cols: 3,
    pool: [1, 2, 3, 4, 5, 6, 7, 8],
    hint: '左侧金色格是已显示按钮，右侧是未显示的：拖进即显示，拖回右侧即隐藏；全空行、列自动收起。',
  },
];

/**
 * 面板字段：开关 + 两张皮 + 待机档 + 两行说明。
 * 说明文字用 type:'note'（纯静态整行说明，不挂配置键）。
 * 三张皮的选择**不做 showIf 收起**：玩家要在翻开关之前就能先把皮挑好（选项表同步读本地数据，不发包）。
 * @type {Array<object>}
 */
/** PVP 机甲与军阵的稳定数值 ID；名称只用于展示，存档仍保持数值。 */
const PVP_MECHA_OPTIONS = [
  { value: 0, label: '不指定' },
  { value: 1008, label: '重装航母' },
  { value: 1007, label: '刃天使' },
  { value: 1006, label: '流光骑士' },
  { value: 1005, label: '噩运锯刃' },
  { value: 1004, label: '破浪突袭者' },
  { value: 1003, label: '赤色疾风' },
  { value: 1002, label: '震地者' },
];

const PVP_FORMATION_OPTIONS = [
  { value: 0, label: '不指定' },
  { value: 1001, label: '狂鲨' },
  { value: 1002, label: '毒蝎' },
  { value: 1003, label: '战鹰' },
];

const PVP_ARMY_FIELDS = [
  {
    key: '_pvpMechaOrder',
    type: 'ctrlrow',
    label: '机甲顺序',
    section: 'PVP 编队',
    stackNarrow: true,
    cells: [
      { key: 'PvpMecha1', title: '第一机甲', options: PVP_MECHA_OPTIONS },
      { key: 'PvpMecha2', title: '第二机甲', options: PVP_MECHA_OPTIONS },
      { key: 'PvpMecha3', title: '第三机甲', options: PVP_MECHA_OPTIONS },
    ],
  },
  {
    key: '_pvpAdvFormationOrder',
    type: 'ctrlrow',
    label: '军阵顺序',
    section: 'PVP 编队',
    stackNarrow: true,
    cells: [
      { key: 'PvpAdvFormation1', title: '第一军阵', options: PVP_FORMATION_OPTIONS },
      { key: 'PvpAdvFormation2', title: '第二军阵', options: PVP_FORMATION_OPTIONS },
      { key: 'PvpAdvFormation3', title: '第三军阵', options: PVP_FORMATION_OPTIONS },
    ],
  },
];

const SKIN_SWAP_FIELDS = [
  { key: 'skinSwapEnabled', type: 'checkbox', label: '出征自动切城皮', section: '城皮切换' },
  {
    key: '_skinSwapNote',
    type: 'note',
    section: '城皮切换',
    text:
      '出征前换「出征皮肤」多带兵；单发成功后换回「主战皮肤」，三连在发送流程结束后统一回切。最后一队返程销账后按待机设置归位。' +
      '两种皮肤都已选择且不相同、出征前不是默认城皮（1 格小城）时才切换，否则照常出征。',
  },
  {
    key: 'swapSkinMarch',
    type: 'select',
    label: '出征皮肤',
    section: '城皮切换',
    options: skinOptions,
  },
  {
    key: 'swapSkinBattle',
    type: 'select',
    label: '主战皮肤',
    section: '城皮切换',
    options: skinOptions,
  },
  {
    key: 'swapIdleMode',
    type: 'select',
    label: '待机皮肤',
    section: '城皮切换',
    options: IDLE_MODE_OPTIONS,
  },
  {
    key: '_skinIdleNote',
    type: 'note',
    section: '城皮切换',
    text:
      '返程时换回「待机皮肤」：主战皮肤防御强，下次出征约多等 2 秒；' +
      '出征皮肤可立即出发，防御弱一档。皮肤过期后自动停用。',
  },
];

/**
 * 面板字段：「缺格补兵」的雷神覆盖开关与「不满换兵」的兵力下限。
 * 补兵规则用独立的 type:'note' 整行说明，不依赖 checkbox 的 hint。
 * @type {Array<object>}
 */
const REFILL_FIELDS = [
  { key: 'refillThor', type: 'checkbox', label: '补兵使用雷神兵', section: '缺格补兵' },
  {
    key: '_refillNote',
    type: 'note',
    section: '缺格补兵',
    text:
      '有空位时从可派的闲置非机甲部队中补兵，不受预设等级限制；优先本队军种，同军种内按等级从高到低选，无英雄时不分军种优先。' +
      '跳过雷神的策略优先；否则勾选「补兵使用雷神兵」即允许参与，未勾选则按预设最高级是否为雷神判定。',
  },
  {
    key: 'refillMinPercent',
    type: 'number',
    label: '兵力下限',
    section: '不满换兵',
    min: 1,
    max: 100,
    step: 1,
    suffix: '%',
    note: (value) =>
      `兵格可上数量不足满格的${normalizeRefillMinPercent(value)}%时尝试换兵，优先同军种`,
  },
];

/**
 * 向 reactor 注册本功能说明书：places:['base','world'] + kinds:['homeland','wushuang','kvk','csb','adp_war']（B 档，基地与大世界都放行），
 * 不声明 offInCombat（战斗设置本就是战斗时的手动辅助）。
 */
reactor.register({
  id: 'quickAttack',
  label: '快捷攻击',
  storageKey: 'pocketcc.feat.quickAttack',
  symbols: [
    'dataCenter',
    'marchType',
    'worldUtils',
    'presetMarch',
    'heroController',
    'mechaController',
    'formationAdv',
    'marchStorage',
  ],
  // B 档（可行性报告 §7.2）：本服/无双峡谷/天梯战场图（KVK 三形态与 CSB 跨服天梯）/盟决（adp_war，换服重连敌对战区）都要能快捷攻击；
  // cnc25（CQ25/CQ26 征服者大地图，含白须怪）放行；秘境由 world 门 kind===pab 隔离、征服者球体场景
  // （place=sphere，与 CQ26 大地图的 place=world 不同判据）仍不在 places 白名单内。
  // base 放行：基地内卡片不置灰，基地里打开目标面板时同样可用（世界地图面板类晚加载由 retryHooks 惰性补齐）。
  kinds: ['homeland', 'wushuang', 'kvk', 'csb', 'adp_war', 'cnc25'],
  places: ['base', 'world'],
  // 战斗设置类：不声明 offInCombat，战斗模式下依然生效（快捷战斗本就是战斗时的手动辅）
  defaults: {
    enabled: false,
    // 触屏快捷条默认 auto：只在粗指针（触屏）设备显示，桌面端行为与改前逐字节一致
    touchBar: 'auto',
    // 按钮布局：默认只放常用的 1-3（3×3 九宫格行优先，0=空位；玩家可在面板里拖拽增删）
    touchBarSlots: [1, 2, 3, 0, 0, 0, 0, 0, 0],
    // 城堡快攻：三个槽位分别驱动目标弹窗的真实出兵按钮
    castleQuickAttack1Plan: 'preset:1',
    castleQuickAttack2Plan: 'preset:2',
    castleQuickAttack3Plan: 'preset:3',
    quickAttackAutoRefillStamina: false,
    relocateBeforeAttack: false,
    relocateDistance: DEFAULT_RELOCATE_DISTANCE,
    PvpMecha1: 0,
    PvpMecha2: 0,
    PvpMecha3: 0,
    PvpAdvFormation1: 0,
    PvpAdvFormation2: 0,
    PvpAdvFormation3: 0,
    PvpSkipLeiShenArmy: false,
    // 城皮切换：默认关 + 两皮未选（哨兵）+ 待机回主战皮——未动面板时行为与改前逐字节一致
    skinSwapEnabled: false,
    swapSkinMarch: SKIN_UNSET,
    swapSkinBattle: SKIN_UNSET,
    swapIdleMode: IDLE_MODE.BATTLE,
    // 缺格补兵：补兵常开；refillThor 未勾选时不传 allowThor，回落 core/battle.js 按预设推导
    refillThor: false,
    refillMinPercent: DEFAULT_REFILL_MIN_PERCENT,
  },
  fields: CASTLE_QUICK_ATTACK_FIELDS.concat(PVP_ARMY_FIELDS, SKIN_SWAP_FIELDS).concat(
    REFILL_FIELDS,
    TOUCH_BAR_FIELDS,
  ),
  toModuleCfg: buildModuleCfg,
  install: install,
  configure: configure,
  run: run,
  pause: pause,
});
