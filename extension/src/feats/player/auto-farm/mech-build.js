/**
 * 机械田自动建造（mechBuild）——「自动下田」的子功能：自己当「机械大师」建塔，一家族恒保 1 座
 *
 * 归属：本模块不是独立 feat，而是 autoFarm（feats/player/auto-farm/index.js）驱动的**子引擎**——
 *   生命周期（install/configure/run/pause）由 index.js 转发，共用 autoFarm 的 reactor ctx 与 alive 门控，
 *   自带一个 createCycle。与 autoFarm/tower-scanner 的关系：tower-scanner 只**采集别人建的**机械田；
 *   本引擎接管**自己建塔**。两者共用行军队列，故同样靠 march.freeSlots() 闸门；本引擎**串行建造**：
 *   全引擎同时最多 1 条建造行军在飞（账本非空不派新单），一次只占 1 个行军队列，多族待建逐个排队。
 *   悬赏下田子引擎（bounty-farm）与本引擎**共享同一个出征名额**（机械田优先）：本引擎经宿主注入的
 *   peer.busy() 做「意图先行 + 双检」，并对外导出 busy()/wantsSlot()/kick() 供其让路与腾位衔接。
 *
 * 受「下田时段」控制（index.js 注入 gate 回调）：仅在「子功能勾选启用 且（未启用时段 或 落在下田时段内）」时才建；
 *   停用或时段外 → 不允许新建，**先拉到权威 1031 且确认成功**，再把**活表里确认 st=2** 的塔逐座 1032 TOWER_REMOVE
 *   取消建设（报文实证见下 ⑥）。取消对象一律以权威表为准，两种情形只摘账本、绝不发 1032：
 *   · 已建成（st=3）：保留给联盟采集（不能只靠「建成塔已离账本」：904 被拒、或建成与关窗同拍时建成塔会仍在账本里，
 *     此时误发 1032 会毁掉盟友正在采的田）；
 *   · 查无此塔：塔已从 1031 消失 = 游戏侧早已拆掉/到期/被毁（销毁实录实证）——两座塔 12:28 已被
 *     手动 1032 销毁（回执 code=0），账本却仍留着它们，于是刚进游戏就对着不存在的塔重发 1032、被服务器 code=3 拒，
 *     并因「被拒保留条目 + 30s 冷却」而无限刷屏。**写请求的取消动作必须有权威读背书，不能只信跨会话账本**。
 *
 * 玩法链路（实录报文实证：构建机械田趟的 4 次 1033 建造 + 行军状态全程 + 10182 推送、
 *   1031/1034 读侧趟、以及机械设施列表趟的 1031 权威列表）：
 *  ① 选地（规则 R2/R3）：不普查视口，改用 906（WORLD_SEARCH_MONSTER）服务端「按 (落点田组, 等级) 搜一个点」——
 *     与自动下田同源，只是把「田家族」先经 core/resource.js 的 fieldGroupOf 换算成落点田组（面板家族→田组 floor(itemId/100)）。
 *     靠「逐级降序」（RESOURCE_MAX_LEVEL→1，R3 等级最高优先）问服务端，首个通过 isFreeField（R2：pt=4 无主普通田，
 *     遗迹田 pt≠4/他人机械田 pt=24 天然排除）的落点即返回；等级起点带 TTL 缓存避免每拍空打满档。906 每级只回一个点，
 *     故同等级被拒后靠拉黑该坐标 + 降级重试（不保证同等级换第二个点，与建塔「一族一塔」的低频场景相符）。
 *     实证田点 r={itemId,ownerId:'0',aid:'0',allianceAreaOwner:0}，与 906 应答字段面一致（报文实证见 core/resource.js）。
 *  ② 派建：net.send(1033 MARCH_WORLD_Build) 发 1 个单兵（armyNum:1，marchType=25）→ 应答 marchInfo(state=1,
 *     marchId 字符串, target.itemId=田 itemId)；服务器同时推 10182 PUSH_MY_PROFESSIONAL_TOWERS(st=2)；
 *  ③ 驻守施工：行军 state 1→11（到达开工，本 feat 命名 BUILDING）→5 GATHERING；塔 1031/10182 st 由 2→3
 *     （实证 st=3 与单兵入塔同拍，army_size 0→1）；
 *  ④ 建成立即撤回（固定行为，非可选项）：st===3 → net.send(904 {marchId}) → state 3 RETURNING → 4 ARRIVED_HOME，
 *     队列释放；塔留在原地（实证撤回后盟友照常来采，army_size 412/218），不撤不影响塔存活；
 *     904 被拒按归因分流：服务器 code=3 + world_130517「march is null」= 行军早已到家/被遣返、查无此 march，
 *     撤回目的（腾队列）已天然达成 → 终结摘账本（塔留活表由 1031 维持覆盖），绝不盲重试；其余拒因保留账本按 marchId 指数退避。
 *     实证 dashcam-rec-20261115T200249-异能秘境-我是队长：建造单兵在秘境期间已 state=4 到家（游戏侧自动遣返、无 904），
 *     跨会话账本仍留条目，出秘境后对已不存在的 march 每 5s 重发 904 被 code=3 拒、且 jobs.shift() 头阻塞饿死其余撤回——与 1032「查无此塔」同病灶；
 *  ⑤ 补建：塔到期/被毁 → 1031 活表里该族条目消失 → 下一拍重新选地派建（家族唯一性靠「塔实例是否存在」
 *     判定，重启/换号天然自愈）。**不做提前补建**：服务器强制一族一座——旧塔还在（哪怕只剩几秒寿命）就派第二单
 *     必被拒 build_122094「该建筑只能建造1个」（2026-11-12 录制实证：四族均在旧塔剩余 <600s 时抢跑被拒），
 *     故覆盖判定只看「塔实例是否存在」，补建唤醒排在真实到期时刻，到期后重拉 1031 确认消失才派单；
 *  ⑥ 取消在建（停用 / 时段外，两趟销毁在建机械田实录报文实证）：
 *     1033 建塔(buildId,x,y) → 1034/10182 读到 st=2（在建）→ net.send(1032 TOWER_REMOVE, {id:"塔实例id 字符串"})
 *     即销毁在建塔；实证 1032 之后游戏**不再单独发 904**——服务器自动把施工单兵遣返。故取消在建只需 1032（按已认领的
 *     towerId）；若兵仍在路上塔未成形（towerId 未认领），退回 904 撤那条 marchId（实证销毁在建趟：对建造行军的 904
 *     会被服务器拒（professional_des09），游戏侧随后才改发 1032），因此本引擎只把 904 当未成形时的退路，被拒则保留账本下拍重试。
 *     取消路的 904 被回 code=3 + world_130517「march is null」（单兵已到家/被遣返，实证 20261230 23:36:48 关窗后
 *     8s 打到达单兵）与 ④ 同口径**终结摘账本**，绝不退避重试——僵尸条目会一直占着串行名额，把后面家族全部 defer
 *     到 15min BL-4 超时（该次实证：family=1(石油)/16(雷神) 每 60s defer 一次，整整 15 分钟不建）。
 *
 *  ⑦ KVK 图落点（服务器硬规则，报文实证 dashcam-rec-20261230T135058：游戏 UI 手点中立区田，1033 被拒
 *     data="kvk_info_053"＝「只能在联盟领地范围内操作」）：KVK 图上机械塔只能建在**本盟领地内**的无主田
 *     （901 点 r.allianceAreaOwner===本人 Aid）。故 KVK 图选地不走 906（全图随机点大概率出领地，整天 0 派建），改为：
 *     1083（GET_MIX_TERRITORY_INFO，time 游标全量+增量轮询，视口无关）拉全图各盟领地多边形，只留本盟条目
 *     （aid===gameData.myAid()；每电站覆盖一小块菱形，顶点解码见 core/map.js decodeTerritoryPolys）→
 *     逐菱形铺 901 窗（复用 core/kvk-area-select 与 kvk-gather 同源的取窗算法；窗格 110×70、发**窗中心**
 *     ——901 的 x/y 是中心、覆盖面只由 viewLevel 定，v1 覆盖 120×80 且每窗田点最多（v0 窗小 4 倍、v2/v3 无田点）；
 *     按到主城距离升序由近及远）→ 每拍 ≤1 窗，
 *     命中田按族入池（等级降序+距离升序定序）；**每族攒够 kvkPoolWant 个即停扫**——扫描代价 O(所需点数)，
 *     与领地铺多少区块无关。派单前仍以 901 应答 allianceAreaOwner 谓词为权威（多边形只是筛窗依据），
 *     1463 连通与 kvk.claims 在途闸保留在取点环节。失效链：10020 领地推送只当脏标记 kick。
 *
 *     **失效电站（灰边）**：顶点串 l 的十位（floor(l%100/10)）是游戏渲染用的 realColor——非 0 时这条边画成灰
 *     #5e6266（电站失效），0 画成红 #ff6b6b（本盟激活，见 NWorldMapTerritoryData.createOneRectObj）。灰边覆盖的
 *     区间建不了机械田（服务器回 kvk_info_053）。本引擎在解码时就留着这个标记 → buildGreyRegions 把连续灰边还原成
 *     灰区多边形（单条灰边退化成带宽线段）→ 三道闸：入池剔灰点、整窗灰占比 ≥ kvkGreyWinDrop 的窗不扫、053 命中的
 *     扫描桶退避 kvkGreyBackoffMs。大面积失效时这三道闸让引擎「少扫、不乱派」，而不是每拍重扫到手就撞 053；
 *     灰边占比越过 kvkGreyRatioWarn 会报一条告警。地权真不一致（同桶 5min 内连撞 kvk053BurnIn 次）才升级为
 *     1083 全量重拉 + 清窗队列。换图/换盟整份作废。家图行为不变。
 *
 *  ⑧ 换图规则（游戏侧硬约束，上面几条失效链的语义都由它定；改跨图逻辑前必读）：
 *     ①「切图时身上不能有在外行军」——派建单兵在施工/返程期间玩家切不了图。所以账本里**不会**出现
 *       「属于另一张图的在飞建造」：能切图时行军必已全部到家，④ 的 904 撤回与账本排空都已完成。
 *     ②「本次在各地图上建的建筑（塔/机械田）切换时由游戏销毁」——换图后当前图 1031 查无此塔＝真没了。
 *       reconcileLedger 的「查无此塔→摘账」正是这条规则的实现，**不是跨图误判**：绝不给账本加图标记、
 *       也不把条目保留到回原图（销毁后的僵尸条目复活只会去撞服务器 code=3）。同理每次切图都要按新图口径
 *       整批补建——这就是换图边沿 towersLoadedAt=0 强制重拉 1031 的用意。
 *
 * 家族口径（三方编号不同源，已用实录报文定死唯一致口径；见下表四元组）：
 *   family(面板资源家族码) → bid 前缀 floor(bid/1000) → 落点田 itemId 组 floor(r.itemId/100) → 职业 buffId
 *   7 金矿 → 51 → 1  (106) → 1101001
 *   5 粮食 → 53 → 7  (706) → 1101003
 *   1 石油 → 52 → 5  (506) → 1101002
 *  16 雷神 → 71 → 16 (1603) → 1101072
 * 规则 R1（职业闸门，源码实证 NWorldResourcePopup）：只有机械大师才建有塔——建塔面板用
 *   UserData.Buff.getBuffDataById(resBuffId).Value 直接拿「本人可建的完整 bid」，无 Value 即不可建。
 *   本 feat 同判据：职业读数取不到（非机械大师/等级不够/Buff 未同步）就**不派建**（不兜底经验等级，
 *   兜底=明知不该发还发），四族全 0 视作职业不在场，info 级说明后按 idle 睡。
 * 单兵 armyId 不硬编码：走 core/battle.js 的 Battle().plan().minimal().build()（游戏「快速派兵」同源口径，
 *   取最低级可派遣部队 1 支），实证样本 20096/30097/20098/10097 都是该口径的自然产物。
 *
 * 闸门与限流：非 world 场景不发包；派建前先过源码实证的本地闸——
 *   DATACONFIG 11001 玩家等级门槛 + march.freeSlots() 行军队列（与游戏 attackCallBack 同判据；建塔入口源码
 *   无造价预检字段，成本由服务器拒绝兜底）。单拍 ≤1 发 1033 + 选地若干发 906（逐级降序，命中即停）+ 选地 1 发 1034；
 *   巡检侧 1034 只在「活表没有这座塔」或「st=2 且 btime 已到」时发（施工中每拍一读纯属废包，见 isTowerCalibratable）；
 *   且建造**全局串行**（2026-11-21 用户口径「只用 1 个队列建」）：任一在飞建造未撤回（账本非空）就不派下一单，
 *   多族待建逐个排队；904 受理即转返程腾出行军名额，撤回成功拍即可接续派下一族（腾位拍没排上则 10s 短间隔补排）。
 *   轮转：这一单派给哪族，下一单就从它的下一族起找（FAMILIES 下标轮转），防「第一族反复派失败把后面家族饿死」。
 *   被拒按归因分流：坐标类拒绝才拉黑落点，其余只族冷却；连续被拒达 rejectionStreakBackoff(3) 次下拍睡眠翻倍。
 *
 * 账本：storage.slot('autoFarm.mechBuild')（v2，UID 隔离；BL-4 加认领超时清理，旧 v1 档整份作废靠 1031 重建）落 family → {marchId,bid,towerId,x,y,
 *   dispatchedAt,btime,arrive,recalledAt}，跨会话重建在飞态；与 autoFarm 的田位账本分开，互不覆盖。
 *   字段口径：`btime` 取 1033 应答的 marchInfo.gatherStartTime（实证恒 0，仅留档），
 *   `arrive` 取 marchInfo.marchArrive（单兵到达时刻，实证 23:36:19 派单→23:36:40 到达），
 *   建成判定一律以活表 1031/10182 的 st 与 btime 为权威；`recalledAt` 本引擎不再写（撤回成功即摘条目），
 *   只作防御性读判据（旧档/外部档带该标记时按「已收尾」即时剔除）。
 *   摘账三条路（reconcileLedger）：已撤回 / 未认领超时（BL-4 15min）/ **派了单却没长出塔**——
 *   到达（arrive）+2min 宽限后、手上有一份晚于到达时刻的权威 1031、该点仍无本族塔 → 立即摘账，
 *   不必再等 15min 白占串行名额（实证 20261230 23:36:19 派单 (687,431) 到达后两拍 1031 均 towers=0）。
 *
 * 生命周期由宿主 autoFarm 的 reactor ctx 托管：places 限 base/world、战斗模式暂停；唤醒源（run/10182/10452 推送/配置变更/兜底定时）
 *   全部汇入本引擎的 cycle.kick；cycle 靠 alive 门控（=autoFarm.alive()），暂停自然停摆。
 *   停用口径（重要）：只有「引擎仍在运行时取消子功能勾选 / 落在下田时段外」才会走 1032 取消在建；
 *   **关掉整个「自动下田」（宿主 unconfigure/pause）不会取消**——reactor 先置 running=false（alive 变假、cycle 停摆）
 *   再调 pause，在建塔留在原地继续施工，靠下次启用时的首拍自愈（实证：塔建成后盟友照常来采，不毁不损）。
 */
import { parseData, sleep, CODE_NOT_SENT, rejectText } from '../../../core/util.js';
import { createLog } from '../../../core/log.js';
import { storage } from '../../../core/storage.js';
import { Battle } from '../../../core/battle.js';
import { march } from '../../../core/march.js';
import { createCycle } from '../../../core/cycle.js';
import { gameData, gameConf, l10n, checkCap, worldMap } from '../../../core/game-api.js';
import { map } from '../../../core/map.js';
import { resource } from '../../../core/resource.js';
import { districtWindows, orderWindows } from '../../../core/kvk-area-select.js';

import {
  CMD_GET_TOWER_LIST,
  CMD_GET_TOWERINFO,
  CMD_MARCH_WORLD_BUILD,
  CMD_TOWER_REMOVE,
  CMD_PUSH_TOWER,
  CMD_PUSH_ALLIANCE_RECORD,
  PUSH_TERRITORY_INFO,
} from './constants.js';
import { tower } from './tower-scanner.js';

/** @type {ReturnType<typeof createLog>} 模块日志器（tag=MECH-BUILD） */
const log = createLog('MECH-BUILD');

/** @type {number} 行军类型：建塔（NMarchType 里的 BUILD 语义，实证 1033/10019 都是 25） */
const MARCH_TYPE_BUILD = 25;
/** @type {number} TowerState.BUILDING：施工中（尚未可采） */
const TOWER_STATE_BUILDING = 2;
/** @type {number} TowerState.COMPLETE：已建成（可采，也是「建成立即撤回」的触发态） */
const TOWER_STATE_COMPLETE = 3;
/**
 * @type {number} 904 撤回被拒的「行军已不存在」终结码（服务器 world_130517「march is null,marchId:{0}」，字典表实证）。
 * 与 1032「查无此塔」的 code=3 同口径：权威判「目标不存在」即终结摘账本，绝不跨会话盲重试。
 */
const MARCH_GONE_CODE = 3;
/** @type {RegExp} 「march is null」语言键锚（精确终结判据，免 code=3 的其它拒因被误判终结） */
const MARCH_GONE_KEY = /world_130517/;
/**
 * @type {number} 派单到达后的宽限秒数（秒）：到达→10182 推塔实测同秒/数秒内（实证 22:52:44 派单、22:53:52 到达并推 st=2），
 * 给 2 分钟足以避开「到达即推」的正常时序，之后权威 1031 仍无该点塔就判建造没成形。
 */
const UNCLAIMED_ARRIVE_GRACE_SEC = 120;
// MARCH_STATE_BUILDING(11)：建塔单兵行军「到达并开工」态（实证 10019 state 1→11→5；march.js 的 State 枚举无此项，
//   完工判定仍以塔 st===3 为准，本常量历史上仅供探针/真机对拍引用，当前无消费者——备查）。
/** @type {number} 实体类型：资源田（901/906 pointType=4，建塔落点必须是田点） */
const POINT_TYPE_FIELD = 4;
/** @type {number} 906 搜索分类 pointType：资源 tab（1野怪/2资源/3集结/4国宝），与普通田搜索同口径 */
const SEARCH_POINT_TYPE_RESOURCE = 2;

/**
 * 面板建造家族顺序（与 autoFarm 的优先级解耦；金→粮→油→雷神按用户列举序）。
 * @type {number[]}
 */
const FAMILIES = [7, 5, 1, 16];
/** @type {Object<number,string>} 家族码 → 面板文案 */
const FAMILY_LABEL = { 7: '金矿', 5: '粮食', 1: '石油', 16: '雷神' };
/** @type {Object<number,number>} 家族码 → 塔 bid 前缀（floor(bid/1000)）：51 金 / 53 粮 / 52 油 / 71 雷神 */
const TOWER_PREFIX_BY_FAMILY = { 7: 51, 5: 53, 1: 52, 16: 71 };
/** @type {Object<number,number>} 塔 bid 前缀 → 家族码（TOWER_PREFIX_BY_FAMILY 反向） */
const FAMILY_BY_TOWER_PREFIX = { 51: 7, 53: 5, 52: 1, 71: 16 };
/** @type {Object<number,number>} 家族码 → 机械大师职业 buffId（源码实证 NWorldResourcePopup 的 ResourceType 分支） */
const BUFF_ID_BY_FAMILY = { 7: 1101001, 5: 1101003, 1: 1101002, 16: 1101072 };
/**
 * @type {number} DATACONFIG 配置 id：建塔入口的玩家等级门槛（源码实证 NWorldResourcePopup.attackCallBack：
 * `UserData.Level < getDataConfigData(11001)` → tips 100483 直接拦截，不发 1033）。取不到配置按 0（不设闸）。
 */
const BUILD_LEVEL_CFG_ID = 11001;

/**
 * @type {number} 账本结构版本：不符整份作废（字段口径变更时旧档一律丢弃，靠 1031 重建）
 */
const LEDGER_VER = 2;
/** @type {string} 账本独立存储键（storage.slot 下，UID 前缀隔离；与 autoFarm 田位账本分开） */
const LEDGER_NAME = 'autoFarm.mechBuild';

/** @type {object} 内置调优常量（面板不暴露） */
const cfg = {
  /** 1031 权威列表的重拉 TTL（毫秒）：实证本人塔低频变化，靠 10182 推送即时维持，这里兜漏推 */
  towerRefreshMs: 1000 * 60 * 3,
  /** 1031 拉取失败后的重试间隔（毫秒） */
  towerRetryMs: 1000 * 30,
  /** 在飞建造行军的轮询间隔（毫秒）：st 2→3 由 10182 推送即时反映，这里只兜漏推 */
  buildPollMs: 1000 * 60,
  /** 无任何在飞/到期事务时的兜底扫描间隔（毫秒） */
  idleScanMs: 1000 * 60 * 5,
  /** 被拒后该家族的重试冷却（毫秒） */
  familyCooldownMs: 1000 * 60 * 10,
  /** 连续被拒达此次数后触发退避（睡眠翻倍） */
  rejectStreakBackoff: 3,
  /** 选地点位的会话拉黑时长（毫秒）：同一格被拒后短期不再试 */
  pointBlacklistMs: 1000 * 60 * 30,
  /** MA-1：到期补建的最近唤醒下限（毫秒），杜绝把循环钉成亚秒空转 */
  minExpiryDelayMs: 1000 * 15,
  /** 选地等级缓存 TTL（毫秒）：同族探到的最好等级短期内作下次搜索起点，避免每拍从满档逐级空打 */
  searchTtlMs: 1000 * 60 * 2,
  /** BL-4：建造行军「塔 id 认领超时」（毫秒）——超此仍未被推送/权威读认领到塔即判失败，清账本让下一拍补建 */
  claimTimeoutMs: 1000 * 60 * 15,
  /** MA-5：同一落点连续被拒达此次数才判「坐标类拒绝」并持久拉黑；单次拒绝多为造价/上限等全局因，只族冷却 */
  rejectSamePointBlacklistAfter: 2,
  /** 时段外「睡向下个下田时段起点」的单拍上限（毫秒）：兜住时钟漂移/超大定时器（与宿主 autoFarm 同口径） */
  windowSleepMaxMs: 1000 * 60 * 60 * 6,
  /** 时段外「睡向下个下田时段起点」的单拍下限（毫秒）：防紧贴空转 */
  windowSleepMinMs: 1000 * 10,
  /** 取消在建被服务器拒绝后的族重试冷却基数（毫秒）：保留账本条目下拍重发，免每拍撞同一拒 */
  cancelRetryMs: 1000 * 30,
  /** 取消被拒的族冷却上限（毫秒）：同一座塔反复被拒时按指数退避封顶，防把 1032 钉成长频循环 */
  cancelRetryMaxMs: 1000 * 60 * 15,
  /** 904 撤回非终结被拒的按 marchId 重试冷却基数（毫秒）：保留账本下拍重发，免把 904 钉成 5s 高频 */
  recallRetryMs: 1000 * 30,
  /** 904 撤回被拒的冷却上限（毫秒）：同一 march 反复被拒按指数退避封顶（与 1032 取消同设计语言） */
  recallRetryMaxMs: 1000 * 60 * 5,
  /** 10452 机械设施记录唤醒的最小间隔（毫秒）：合并设施记录成串（他盟成员连建多座塔）；无关记录已在 onAllianceRecordPush 按内容滤掉 */
  pushWakeMinGapMs: 1000 * 30,
  /** 名额紧俏（想派建但 freeSlots=0）的短重试间隔（毫秒）：行军队列一腾出来就补排，不睡满 idle 兜底 */
  slotRetryMs: 1000 * 60,
  /** 1083 领地游标增量的轮询间隔（毫秒）：领地扩张/收缩反映到窗队列（脏标记/推送可提前触发） */
  terrPollMs: 1000 * 60 * 5,
  /** 1083 全量重拉 TTL（毫秒）：游标链过时兜底；换盟/换图无视 TTL 直接全量 */
  terrFullTtlMs: 1000 * 60 * 30,
  /** KVK 选地窗队列轮转时，下一拍的唤醒间隔（毫秒）：每拍 ≤1 窗 901 */
  kvkScanTickMs: 1000 * 15,
  /** KVK 候选池每族攒够即停扫的水位（个）：低于水位才继续铺窗，派单消耗后自动回补 */
  kvkPoolWant: 2,
  /** KVK 候选池条目 TTL（毫秒）：超时点位（可能被占/被建）出池重扫 */
  kvkPoolTtlMs: 1000 * 60 * 30,
  /** KVK 窗队列扫空后的重建重扫间隔（毫秒）：池饿死才慢速重扫，领地变化经 1083/10020 提前作废队列 */
  kvkRescanMs: 1000 * 60 * 30,
  /** 灰区判定带宽（格）：只作用于「单条灰边」退化成的线段，灰区多边形自带 ±0.5 边界容差 */
  kvkGreyPad: 2,
  /** 窗灰占比闸：采样灰占比 ≥ 该值的 901 窗不扫（电站大面积失效时把扫描预算留给还活的电站） */
  kvkGreyWinDrop: 0.9,
  /** 领地灰边占比告警线：≥ 该值提示「电站大面积失效」——灰区过滤后能选的田可能不够 */
  kvkGreyRatioWarn: 0.35,
  /** 同桶 053 熔断阈值（次数，落在 kvk053BurnMs 窗口内）：达到即判本地地权与服务器不一致，强制全量重拉 1083 */
  kvk053BurnIn: 3,
  /** 053 熔断计数窗口（毫秒） */
  kvk053BurnMs: 1000 * 60 * 5,
  /** 053 命中桶的退避时长（毫秒）：该桶内的候选点与扫描窗在这段时间内不派单、不扫 */
  kvkGreyBackoffMs: 1000 * 60 * 10,
};

/** @type {function():boolean} 运行态探针（=宿主 autoFarm 的 aliveFn；install 注入，未注入前恒 false） */
var gateAlive = function () {
  return false;
};
/** @type {function():(AbortSignal|null)} 宿主取消信号取值器（每次 activate 新建，install 注入；未注入返 null） */
var signalFn = function () {
  return null;
};
/**
 * @type {{active: function():boolean, isIn: function():boolean, msToStart: function():number}}
 * 「下田时段」闸回调（宿主 autoFarm 注入）：active()=时段是否生效，isIn()=当前是否落在时段内，msToStart()=距下个时段起点毫秒。
 */
var gate = {
  active: function () {
    return false;
  },
  isIn: function () {
    return true;
  },
  msToStart: function () {
    return 0;
  },
};
/** @type {object|null} 网络底座（promise 封装 pocketcc.net） */
var net = null;
/** @type {boolean} install 幂等守卫 */
var installed = false;
/** @type {object} 模块配置（configure 灌入，源自宿主 toModuleCfg 的 mechBuildEnabled/mechBuildFamilies） */
var MCFG = {
  enabled: false,
  families: [],
};

/**
 * @type {Object<string, object>} 本人塔活表：塔实例 id（字符串）→ {id,bid,family,st,x,y,ct,btime,dur,pid}
 */
var towers = {};
/** @type {boolean} 是否已成功拉过一次 1031（未拉通前不做家族判定，防把「有塔」误判成「无塔」重复建） */
var towersLoaded = false;
/** @type {Promise<boolean>|null} 1031 在飞 promise（单飞去重：并发 await 者共享同一等待，防「空返回」竞态） */
var towersInflight = null;
/** @type {number} 上次 1031 成功落地的墙上时刻（毫秒），0=从未 */
var towersLoadedAt = 0;
/** @type {boolean} MA-2：1031 是否在飞——在飞期间到达的 10182 推送先缓冲，整表替换后回灌，防被吞。 */
var capturing = false;
/** @type {Object<string, object>} MA-2 缓冲：塔 id（字符串）→ 在飞期间到达的归一化塔。 */
var pushedDuring = {};
/** @type {Object<string, object>} 建造账本：family（字符串键）→ 账本条目 */
var ledger = {};
/** @type {boolean} 账本是否已从盘读回（**读成功才置位**，防拿空账本覆盖盘上在飞建造） */
var ledgerLoaded = false;
/** @type {Promise<void>|null} 账本读盘在飞 promise（单飞去重，并发 await 者共享同一等待） */
var ledgerLoading = null;
/** @type {Object<string, number>} 家族 → 被拒冷却到期墙上时刻（毫秒） */
var familyCooldown = {};
/** @type {Object<number, number>} 家族 → 取消在建的连续被拒次数（成功取消/收到受理即清零，驱动冷却指数退避） */
var cancelRejectStreak = {};
/** @type {Object<string, number>} marchId → 904 非终结被拒的冷却到期墙上时刻（毫秒）：退避窗内不重发、让位其它就绪条目 */
var recallCooldown = {};
/** @type {Object<string, number>} marchId → 904 连续非终结被拒次数（撤回成功/行军已不存在即清，驱动冷却指数退避） */
var recallRejectStreak = {};
/** @type {Object<string, number>} 落点键 "x,y" → 拉黑到期墙上时刻（毫秒） */
var pointBlacklist = {};
/** @type {number} 连续被拒次数（成功派建/正常一拍即清零） */
var rejectStreak = 0;
/** @type {number} 派单轮转游标（FAMILIES 下标）：上一单成功派给哪族，下一单就从它的下一族开始找，防饿死后续家族 */
var dispatchCursor = 0;
/** @type {Object<number, {level:number, at:number}>} 家族 → 906 选地最近探到的最好等级与时刻（起点缓存，非候选列表） */
var searchLevel = {};
/** @type {Object<string, number>} MA-5：落点键 "x,y" → 本会话该点被拒次数（达阈值判坐标类拒绝才持久拉黑） */
var rejectByPoint = {};
/** @type {number} 上次推送唤醒的墙钟时刻（毫秒），合并突发（P4） */
var lastPushWakeAt = 0;
/**
 * @type {boolean} 派建意图（freeSlots 闸后置位、写请求收尾后复位）：供对端 peer.busy() 双检看见，
 * 与对端「先置 intent 再查 busy/wantsSlot」对称，跨引擎互斥无竞态。
 */
var dispatching = false;
/**
 * @type {boolean} 本轮 cyclePass 是否「有可派建家族、但名额未到手」（在飞建造不算）：
 * 供 bounty-farm 的让路判据（mechBuild.wantsSlot）——真即悬赏本轮不派 / 持行军即撤。
 */
var lastWantsSlot = false;
/** @type {function():boolean} 对端子引擎 busy 探针（宿主 install 注入 bountyFarm.busy；未注入恒 false） */
var peerBusy = function () {
  return false;
};
/**
 * @type {{onMap:function():boolean, pass:function(number,number):Promise<boolean>, claims:object}|null}
 * 宿主注入的 KVK 闸组合（index kvkHost，20261230 批次③）：KVK 图 1033 前 1463 连通判 + 中立区在途去重；
 * 未注入按非 KVK 处理（本服路径零影响）。
 */
var kvk = null;
/** KVK 不通落点的短退避拉黑时长：与 index blockKvkPoint 的 5min 同口径（连通随图况变化，不用被拒族 30min 黑） */
var KVK_SKIP_MS = 5 * 60 * 1000;
/** @type {boolean|null} 上一拍的 KVK 图档（1031 分服：翻转即置脏 towerRefresh TTL，强制重拉活表） */
var lastKvkMap = null;
/**
 * @type {{aid:number, k:number, cursor:number, fullAt:number, at:number, polysBySid:Object<string,Array<{pts:Array<{x:number,y:number}>,grey:number[]}>>, grey:object, greyRatio:number}|null}
 * 本盟 1083 领地缓存：polysBySid=sid→已解码多边形组（增量按 sid 整组替换/删除，环带逐边灰边标记）；
 * cursor=上次应答 .time；at=最近落地时刻（terrPollMs 节流）、fullAt=最近全量时刻（terrFullTtlMs 兜底）；
 * grey=灰边还原出的灰区几何（buildGreyRegions，失效电站覆盖范围）、greyRatio=灰边占比（大面积失效观测量）。
 */
var terr = null;
/** @type {Promise<boolean>|null} 1083 在飞 promise（单飞去重，并发 await 者共享同一等待） */
var terrInflight = null;
/** @type {boolean} 领地脏标记（10020 推送 / kvk_info_053 被拒）：下拍 refreshTerritory 不等节流立即增量 */
var terrDirty = false;
/** @type {boolean} 下次 1083 走全量的请求标志（053 熔断用：游标增量可能一直回「没变化」，唯有全量能纠正地权） */
var terrForceFull = false;
/** @type {boolean} 灰边占比是否已越过告警线（越线只报一次，回落到线下再重置） */
var greyWarned = false;
/** @type {boolean} 领地前置未就绪（未入盟/服号未同步）：驱动 towerRetryMs 短重试，别用 5min idle 盖过刚开页的窗口 */
var terrNotReady = false;
/** @type {{queue:Array<{x:number,y:number}>, idx:number}|null} KVK 选地窗队列（本盟领地铺窗、按到主城距离升序，逐拍轮转） */
var kvkScan = null;
/** @type {number} 上次重建窗队列的墙钟时刻（毫秒）：扫空后按 kvkRescanMs 慢速重扫 */
var kvkScanBuiltAt = 0;
/** @type {Object<number, Array<{x:number,y:number,itemId:number,level:number,at:number}>>} 家族 → KVK 候选池（入池定序：等级降序→距离升序） */
var kvkPool = {};
/** @type {Object<string, number>} 扫描桶键 → 灰窗退避到期时刻（毫秒）：053 只熏黑它踩中的那个桶，整份领地照用 */
var kvkGreyWins = {};
/** @type {Object<string, number[]>} 扫描桶键 → 近期 053 时刻表（窗口内计数达 kvk053BurnIn 即熔断全量重拉） */
var kvk053Hits = {};
/** @type {boolean} 本拍是否「想派建但 freeSlots=0」被卡（驱动 slotRetryMs 短重试，cyclePass 每拍复位） */
var slotStarved = false;
/** @type {boolean} 本拍 KVK 选地是否仍在铺窗轮转（队列还有未扫窗，驱动 kvkScanTickMs 快醒，cyclePass 每拍复位） */
var kvkScanArmed = false;
/**
 * @type {number} KVK 选地 901 窗宽（格）：901 的 x/y 是**窗口中心**（应答 bbox 中心偏移≈0，实测与请求无关），
 * 覆盖面固定由 viewLevel 决定——v0 60×40 / v1 120×80 / v2 240×160、v3 300×220；田点(pointType 4)只有 v0/v1 返
 * （v1 每窗 ≈208 个，v0 ≈58 个；v2/v3 为 0，且请求里的 width/height 不影响覆盖，报文实证 dashcam-rec-20261230T135058）。
 * 故取 v1 + 110×70 留边，格间不叠不漏。
 */
var KVK_SCAN_W = 110;
/** @type {number} KVK 选地 901 窗高（格；同上） */
var KVK_SCAN_H = 70;
/** @type {string} KVK 建塔被服务器判「不在联盟领地」的拒因语言键（kvk_info_053，报文实证） */
var KVK_TERRITORY_REJECT_KEY = 'kvk_info_053';
/** @type {Object<string, number>} bid → 塔存活时长秒缓存（MAP_BUILDING.duration；查不到存 0） */
var lifeCache = {};

/** @returns {boolean} 功能是否仍在运行 */
function aliveFn() {
  return gateAlive();
}

// ── 纯函数（离线单测口径）─────────────────────────────────────────────
/**
 * 由家族码与等级拼 bid（bid = 塔前缀×1000 + 等级）。
 * @param {number} family 面板资源家族码（7/5/1/16）
 * @param {number} level 等级
 * @returns {number} bid；家族非法返回 0
 */
export function bidFor(family, level) {
  var prefix = TOWER_PREFIX_BY_FAMILY[family];
  if (!prefix) return 0;
  return prefix * 1000 + (level | 0);
}

/**
 * bid → 家族码（floor(bid/1000) 反查）；未知前缀返回 0。
 * @param {number} bid 塔 buildId
 * @returns {number} 家族码或 0
 */
export function familyOfBid(bid) {
  return FAMILY_BY_TOWER_PREFIX[Math.floor(Number(bid) / 1000)] || 0;
}

/**
 * 塔是否「已建成」：st===3 为权威；btime 到期仅作兜底（漏推时也不会永久占位不撤）。
 * @param {{st?:number,btime?:number}|null} tower 塔对象（1031/10182/1034 同构）
 * @param {number} serverSec 服务器当前时刻（秒）
 * @returns {boolean}
 */
export function isBuildComplete(tower, serverSec) {
  if (!tower) return false;
  if ((tower.st | 0) === TOWER_STATE_COMPLETE) return true;
  var bt = Number(tower.btime) || 0;
  return bt > 0 && Number(serverSec) >= bt;
}

/**
 * 塔是否「占住家族名额」：st∈{2,3}（2=在建、3=已建成）。1=拆除中、其它=终结态都不算覆盖——
 * 服务器一族一座，只有这两种态能挡住同族第二单（否则 build_122094「该建筑只能建造1个」）。
 * @param {{st?:number}|null} tower 塔对象（1031/10182/1034 同构）
 * @returns {boolean}
 */
export function isTowerCovering(tower) {
  var st = tower ? tower.st | 0 : 0;
  return st === TOWER_STATE_BUILDING || st === TOWER_STATE_COMPLETE;
}

/**
 * 该塔还值不值得发 1034 定点校准：不知态（可能漏推）或「st=2 但工期已到」才读；st∉{2,3}（拆除中/终结）
 * 说明建造已结束、塔 id 在服务器侧随即失效，再读只会被回 common_159995（param error）并弹 toast。
 * st=2 且 btime 未到：施工中，建成时刻由服务器 btime 定，重复读不可能提前读到 st=3——每拍一读就是整段工期
 * 1 发/分钟的无用包（实证 20261230 22:53→23:15 同一塔连读 25 次；两个塔 42 次/小时），只等推送/到期。
 * @param {{st?:number,btime?:number}|null} tower 塔对象；null=活表无此塔（仍值得读一次以确认存在）
 * @param {number} [serverSec] 服务器当前时刻（秒）；缺省/0 时不做工期闸（保守读一次）
 * @returns {boolean}
 */
export function isTowerCalibratable(tower, serverSec) {
  if (!tower) return true;
  if ((tower.st | 0) !== TOWER_STATE_BUILDING) return false;
  var bt = Number(tower.btime) || 0;
  var now = Number(serverSec) || 0;
  return !(bt > 0 && now > 0 && now < bt);
}

/**
 * 家族覆盖判定（纯函数，供单测「家族唯一去重」口径）：逐家族给出「本轮是否需要为它派建」。
 * 已覆盖 = 活表里该族有 st∈{2,3} 的塔（**不论剩余寿命**——服务器一族一座，旧塔没消失前派第二单必被拒
 *   build_122094「该建筑只能建造1个」，故不做提前补建）；或账本里该族有一条尚未撤回的建造。
 * @param {Array<object>} towerList 本人塔对象数组（1031 list 形状：{id,bid,st,btime,dur,...}）
 * @param {number[]} wanted 面板勾选的家族码数组
 * @param {Object<string, object>} activeLedger family（字符串键）→ 账本条目（{recalledAt}）
 * @returns {Object<number, {covered:boolean,reason:string}>} 家族 → 规划结论（只含 wanted 内的家族）
 */
export function planFamilies(towerList, wanted, activeLedger) {
  var out = {};
  var list = Array.isArray(towerList) ? towerList : [];
  var hasTower = {}; // family -> true（st∈{2,3} 即占住家族名额）
  for (var i = 0; i < list.length; i++) {
    var t = list[i];
    var fam = familyOfBid(t && t.bid);
    if (!fam) continue;
    if (!isTowerCovering(t)) continue;
    hasTower[fam] = true;
  }
  var want = Array.isArray(wanted) ? wanted : [];
  for (var w = 0; w < want.length; w++) {
    var f = want[w] | 0;
    if (FAMILIES.indexOf(f) < 0) continue;
    var led = activeLedger && activeLedger[String(f)];
    if (hasTower[f]) {
      out[f] = { covered: true, reason: 'alive' };
    } else if (led && !led.recalledAt) {
      out[f] = { covered: true, reason: 'building' };
    } else {
      out[f] = { covered: false, reason: 'none' };
    }
  }
  return out;
}

/**
 * 塔剩余寿命（服务器秒）：btime + 存活时长(bid) − serverTime。
 * 存活时长查不到（表未就绪）返回 null（调用方按「未知不拦」处理，绝不当 0 秒误判成到期）。
 * @param {object} tower 塔对象 {bid,btime}
 * @param {number} serverSec 服务器当前时刻（秒）
 * @param {function(number):number} [lifeFn] bid → 存活时长秒（缺省 lifespanSec；单测注入固定表）
 * @returns {number|null}
 */
export function remainingLifeSec(tower, serverSec, lifeFn) {
  var life = (lifeFn || lifespanSec)(Number(tower && tower.bid));
  if (!life) return null;
  var bt = Number(tower && tower.btime) || 0;
  if (!bt) return null;
  var left = bt + life - (Number(serverSec) || 0);
  // MA-1：非负化——到期(<=0)统一压到 0（仍 < guard 判 expiring 触发补建），杜绝负值把择时钉成亚秒空转。
  return left > 0 ? left : 0;
}

/**
 * 塔存活时长（秒，本地表 MAP_BUILDING[bid].duration，带缓存）。实证 dur 字段是耐久/血量、不是寿命。
 * @param {number} bid 塔 buildId
 * @returns {number} 0=查不到
 */
function lifespanSec(bid) {
  if (!bid) return 0;
  var key = String(bid);
  if (lifeCache[key] != null) return lifeCache[key];
  var sec;
  try {
    var row = l10n.tableRow('MAP_BUILDING', bid);
    sec = Number(row && row.duration) || 0;
  } catch (e) {
    sec = 0;
  }
  lifeCache[key] = sec;
  return sec;
}

/**
 * 单塔详情校准（1034 GET_TOWERINFO，id 必传字符串防 Int64 截断）：命中即并入活表。
 * 只在「账本指向的塔在活表里仍判不出建成」时作定点补读，单拍最多 1 发。
 * @param {string} towerId 塔实例 id（字符串）
 * @returns {Promise<boolean>} 是否校准成功
 */
function calibrateTower(towerId) {
  if (!towerId || net.isSending(CMD_GET_TOWERINFO)) return Promise.resolve(false);
  return net
    .send(CMD_GET_TOWERINFO, { id: String(towerId) })
    .then(function (ret) {
      if (!ret || !ret.ok) {
        log.info(
          '1034 rejected (code=%s;data=%s) tower=%s',
          ret && ret.code,
          rejectText(ret) || '-',
          towerId,
        );
        // 业务拒 ≠ 未发出：活表背书的 id 被服务器判非法 = 塔已在游戏侧消失（实证 code=3 common_159995
        // param error，23:15:26 手动拆塔后起）。就地按「查无此塔」降级：摘活表条目让 reconcileLedger 下拍
        // 摘账，并置档强制重拉 1031 校正整表——绝不按 60s 节奏重打同一个死 id（每拒游戏 UI 弹一次 toast）。
        if (!(ret && ret.code === CODE_NOT_SENT)) {
          delete towers[towerId];
          towersLoadedAt = 0;
        }
        return false;
      }
      var d = parseData(ret.data);
      var t = d && (d.towerInfo || (d.id != null ? d : null));
      if (!t) return false;
      return ingestTower(t);
    })
    .catch(function (err) {
      log.warn('1034 threw. tower=%s %s', towerId, err && err.message);
      return false;
    });
}

// ── 1031 权威列表 ────────────────────────────────────────────────────
/**
 * 把一条塔对象并入活表（叠加式，不清空）。pid 非本人一律忽略（1031 只回本人塔，推送防御性复核）。
 * @param {object} t 塔对象
 * @returns {boolean} 是否并入
 */
function ingestTower(t) {
  if (!t || t.id == null) return false;
  var id = String(t.id);
  var fam = familyOfBid(t.bid);
  if (!fam) return false;
  var me = gameData.myUidStr();
  if (me && t.pid != null && String(t.pid) !== me) return false;
  var pt = t.pt || t.rpt || null;
  var rec = {
    id: id,
    bid: Number(t.bid) || 0,
    family: fam,
    st: t.st | 0,
    x: Number(pt && pt.x) || 0,
    y: Number(pt && pt.y) || 0,
    ct: Number(t.ct) || 0,
    btime: Number(t.btime) || 0,
    lrtime: Number(t.lrtime) || 0,
  };
  towers[id] = rec;
  if (capturing) pushedDuring[id] = rec; // MA-2：1031 在飞期间的推送先缓冲，落地后回灌
  return true;
}

/**
 * 全量拉 1031 → 整表替换活表（权威读；塔被毁不推「删除」，整表替换才能清僵尸条目挡住补建）。
 * MA-2：替换前先开缓冲闸门捕获在飞期间到达的 10182 推送，替换后回灌到权威快照里不存在的条目，防吞推。
 * 单飞去重；永不 reject。
 * @returns {Promise<boolean>} 是否成功落地
 */
function refreshTowers() {
  if (towersInflight) return towersInflight;
  pushedDuring = {};
  capturing = true;
  towersInflight = net
    .send(CMD_GET_TOWER_LIST, {})
    .then(function (ret) {
      capturing = false; // 同步段：置位后立即关掉，权威灌入不再进缓冲
      if (!ret || !ret.ok) {
        log.info(
          '1031 rejected (code=%s;data=%s), keep last snapshot.',
          ret && ret.code,
          rejectText(ret) || '-',
        );
        return false;
      }
      var d = parseData(ret.data) || {};
      var arr = Array.isArray(d.list) ? d.list : [];
      towers = {};
      for (var i = 0; i < arr.length; i++) ingestTower(arr[i]);
      // 回灌缓冲期内到达、却不在本次权威快照里的塔（服务器尚未把它并入 1031 的窗口）
      var pk = Object.keys(pushedDuring);
      for (var j = 0; j < pk.length; j++) if (!towers[pk[j]]) towers[pk[j]] = pushedDuring[pk[j]];
      towersLoaded = true;
      towersLoadedAt = Date.now();
      log.debug('1031 towers=%d (replayed=%d)', Object.keys(towers).length, pk.length);
      return true;
    })
    .catch(function (err) {
      capturing = false;
      log.warn('1031 load failed. %s', err && err.message);
      return false;
    })
    .finally(function () {
      towersInflight = null;
      pushedDuring = {};
    });
  return towersInflight;
}

/**
 * 按需刷新 1031：从未成功或超过 TTL 才发包（在飞复用同一 promise）。
 * @returns {Promise<boolean>}
 */
function refreshTowersIfDue() {
  if (towersLoaded && Date.now() - towersLoadedAt < cfg.towerRefreshMs)
    return Promise.resolve(true);
  return refreshTowers();
}

/**
 * 10182 塔推送（整份塔对象，派建即 st=2、入塔转 st=3）：并入活表。
 * @param {object} ev net 推送事件（载荷在 ev.data）
 * @returns {boolean} 是否命中本人塔
 */
function onTowerPush(ev) {
  var d = ev && ev.data ? ev.data : null;
  if (!d) return false;
  if (Array.isArray(d.list)) {
    var hit = false;
    for (var i = 0; i < d.list.length; i++) hit = ingestTower(d.list[i]) || hit;
    return hit;
  }
  return ingestTower(d);
}

// ── 账本 ─────────────────────────────────────────────────────────────
/** @type {Array<object>} 账本条目数组（family 键对象落盘时的线性形状） */
function ledgerList() {
  var arr = [];
  for (var k in ledger) {
    if (Object.prototype.hasOwnProperty.call(ledger, k)) arr.push(ledger[k]);
  }
  return arr;
}

/** 账本落盘（fire-and-forget）：失败记 warn，内存账本仍是本轮真相。 */
function persistLedger() {
  Promise.resolve(storage.slot.set(LEDGER_NAME, { v: LEDGER_VER, list: ledgerList() })).catch(
    function (err) {
      log.warn('persist ledger failed. %s', err && err.message);
    },
  );
}

/**
 * 从盘回填账本（run 时一次）：版本不符整份作废；回填后由 1031 活表校正「其实早就建成/已毁」的条目。
 * P7：读成功才置 `ledgerLoaded`（失败保留下拍重试机会，防拿空账本 `persistLedger` 覆盖盘上在飞建造）；
 * 在飞 promise 单飞去重，并发 await 者共享同一等待。
 * @returns {Promise<void>}
 */
function loadLedger() {
  if (ledgerLoaded) return Promise.resolve();
  if (ledgerLoading) return ledgerLoading;
  ledgerLoading = Promise.resolve(storage.slot.get(LEDGER_NAME))
    .then(function (saved) {
      ledgerLoading = null;
      ledgerLoaded = true; // 读成功（含「盘上确实为空」）才固化，后续 persist 不再被拦
      if (!saved || typeof saved !== 'object' || saved.v !== LEDGER_VER) return;
      var arr = Array.isArray(saved.list) ? saved.list : [];
      var now = Date.now();
      for (var i = 0; i < arr.length; i++) {
        var e = arr[i];
        if (!e || e.family == null || e.marchId == null) continue;
        var ent = {
          family: e.family | 0,
          marchId: String(e.marchId),
          bid: Number(e.bid) || 0,
          towerId: e.towerId == null ? '' : String(e.towerId),
          x: Number(e.x) || 0,
          y: Number(e.y) || 0,
          dispatchedAt: Number(e.dispatchedAt) || 0,
          btime: Number(e.btime) || 0,
          arrive: Number(e.arrive) || 0,
          recalledAt: Number(e.recalledAt) || 0,
        };
        // BL-4：回填即剔除「未认领且已超时」的旧档（塔 id 一直没被推送/权威读认领到），防跨重启永久挡住补建
        if (shouldDropLedgerEntry(ent, now, cfg.claimTimeoutMs)) {
          log.info('drop stale ledger on load (recalled/unclaimed-timeout). family=%d', ent.family);
          continue;
        }
        ledger[String(e.family)] = ent;
      }
      if (arr.length) log.debug('ledger reloaded. entries=%d', Object.keys(ledger).length);
    })
    .catch(function (err) {
      ledgerLoading = null; // 不置 ledgerLoaded：下拍重试，不把「读不到」伪装成「盘上为空」
      log.warn('load ledger failed, retry next pass. %s', err && err.message);
    });
  return ledgerLoading;
}

/**
 * 账本条目是否应剔除（纯函数，供单测）：已撤回即时清；未认领（towerId 空）且 dispatchedAt 超上限→判失败清理。
 * 已认领（towerId 非空）但活表消失的情况需 towers 参与，交调用方 reconcileLedger 另行判定。
 * @param {object|null} e 账本条目 {recalledAt,towerId,dispatchedAt}
 * @param {number} nowMs 当前墙上时刻（毫秒）
 * @param {number} timeoutMs 未认领超时上限（毫秒）
 * @returns {boolean} 是否应剔除
 */
export function shouldDropLedgerEntry(e, nowMs, timeoutMs) {
  if (!e) return false;
  if (e.recalledAt) return true;
  if (!e.towerId) {
    var d = Number(e.dispatchedAt) || 0;
    return d > 0 && nowMs - d >= (timeoutMs | 0);
  }
  return false;
}

/**
 * 904 撤回应答是否「行军已不存在」的终结态（纯函数，供单测）。
 * 服务器 code=3 携 world_130517「march is null,marchId:{0}」（字典表实证）= 该 march 早已到家/被遣返、
 * 服务器查无此行军 → 撤回目的（腾队列）已天然达成，应摘账本终结，绝不盲重试（与 1032「查无此塔只摘账本」同口径）。
 * 双重锚定（code + 语言键）保守判定：其余 code/拒因（含 CODE_NOT_SENT=-1 未发出）一律非终结，保留账本退避重试。
 * @param {object|null} ret net.Ret 或同形状结果对象
 * @returns {boolean} true=行军已不存在（终结摘账本）
 */
export function isMarchGoneRet(ret) {
  if (!ret || ret.code !== MARCH_GONE_CODE) return false;
  return MARCH_GONE_KEY.test(rejectText(ret) || '');
}

/**
 * 未认领条目是否「派了单却没长出塔」（BL-4 提前终结判据，纯函数供单测）：单兵已到达（到达时刻 = 条目 arrive，
 * 取 1033 应答 marchInfo.marchArrive）、已过宽限、且手上有一份**晚于到达+宽限**的权威 1031 读数、该点仍查无本族塔
 * → 单兵到家/被遣返而塔没起来（实证 20261230 23:36:19 派单 (687,431)、23:36:40 到达，此后两拍 1031 均 towers=0）。
 * 这种条目再也认不到塔 id，只会白占串行建塔名额直到 claimTimeoutMs(15min) 超时，把后面家族全部 defer 掉。
 * 快照门槛取「晚于到达+宽限」而非「晚于到达」：塔正常在到达后数秒内就进 10182/1031，若用的是到达瞬间那份旧快照，
 * 可能只是「服务器还没把它并进 1031」——要求宽限之后再落地一份权威读，才算「没塔」的可靠证据（fail-safe）。
 * @param {object|null} e 账本条目 {towerId,marchId,x,y,arrive}
 * @param {number} serverSec 服务器当前时刻（秒）
 * @param {number} snapshotSec 最近一次 1031 成功落地时刻（秒），0=无可用快照
 * @param {boolean} towerAtPoint 该点此刻是否有本族塔（由活表按 x,y+家族判）
 * @returns {boolean} true=该条目可提前摘除
 */
export function isUnclaimedBuildGone(e, serverSec, snapshotSec, towerAtPoint) {
  if (!e || e.towerId) return false;
  var arrive = Number(e.arrive) || 0;
  var now = Number(serverSec) || 0;
  var snap = Number(snapshotSec) || 0;
  if (!(arrive > 0) || !(now > 0) || !(snap > 0)) return false;
  if (now < arrive + UNCLAIMED_ARRIVE_GRACE_SEC) return false;
  if (snap < arrive + UNCLAIMED_ARRIVE_GRACE_SEC) return false;
  return !towerAtPoint;
}

/**
 * 活表里该坐标是否有该家族的塔（按 x,y 精确匹配）——认领失败的兜底证据面。
 * @param {number} family 家族码
 * @param {number} x 落点 x
 * @param {number} y 落点 y
 * @returns {boolean}
 */
function hasTowerAt(family, x, y) {
  for (var id in towers) {
    if (!Object.prototype.hasOwnProperty.call(towers, id)) continue;
    var t = towers[id];
    if ((t.x | 0) === (x | 0) && (t.y | 0) === (y | 0) && (t.family | 0) === (family | 0))
      return true;
  }
  return false;
}

/**
 * 活表回填后校正账本：塔已不在活表（到期/被毁/**切图销毁**）、已撤回、或未认领超时（BL-4）的条目就地清理，防账本挡住补建。
 *   「查无此塔」在换图后是正常语义（文件头 ⑧：切图时游戏销毁建筑），切勿改成「按图保留条目」。
 * @param {number} serverSec 服务器当前时刻（秒），供「派了单没长塔」的提前终结判据
 */
function reconcileLedger(serverSec) {
  var changed = false;
  var now = Date.now();
  for (var k in ledger) {
    if (!Object.prototype.hasOwnProperty.call(ledger, k)) continue;
    var e = ledger[k];
    if (shouldDropLedgerEntry(e, now, cfg.claimTimeoutMs)) {
      // BL-4：已撤回 或 未认领超时（塔 id 一直没被推送/权威读认领到）→ 清理，让下一拍补建，防永久挡
      log.info(
        'ledger dropped (%s). family=%d marchId=%s',
        e.recalledAt ? 'recalled' : 'unclaimed-timeout',
        e.family,
        e.marchId || '?',
      );
      delete ledger[k];
      changed = true;
      continue;
    }
    if (
      isUnclaimedBuildGone(
        e,
        serverSec,
        Math.floor(towersLoadedAt / 1000),
        hasTowerAt(e.family, e.x, e.y),
      )
    ) {
      // 到达后权威 1031 已确认该点没塔 → 这次建造没成形，立刻摘账别再占串行名额（不必等 15min BL-4）
      log.info(
        'ledger dropped (build never materialized, no tower at (%d,%d) after arrive). family=%d marchId=%s',
        e.x,
        e.y,
        e.family,
        e.marchId || '?',
      );
      delete ledger[k];
      changed = true;
      continue;
    }
    var t = e.towerId ? towers[e.towerId] : null;
    if (e.towerId && !t) {
      // 塔实例已从权威列表消失 → 这条建造已无意义（到期/被毁），删账本让下一拍补建
      log.info('build gone (tower %s not in 1031). family=%d', e.towerId, e.family);
      delete ledger[k];
      changed = true;
    }
  }
  if (changed) persistLedger();
}

// ── 选地与派建 ───────────────────────────────────────────────────────
/**
 * 该家族当前该建的那座 bid（BL-2 规则 R1）：只认机械大师职业读数（getBuffDataById().Value 直接给完整 bid）。
 * 取不到（非机械大师/等级不够/Buff 未同步）或前缀与家族不符（ACL 语义漂移）一律返回 0 不兼底——
 * 兼底=明知不该发还发；四族全 0 由 cyclePass 的 R1 闸按 idle 处理。
 * @param {number} family 家族码
 * @returns {number} bid；0=不可建（非机械大师/读数非法）
 */
export function buildBidFor(family) {
  var prefix = TOWER_PREFIX_BY_FAMILY[family];
  if (!prefix) return 0;
  var raw = gameData.buffValueById(BUFF_ID_BY_FAMILY[family]);
  if (!raw) return 0;
  if (Math.floor(raw / 1000) !== prefix) {
    log.warn(
      'buff value %s mismatch family %d prefix %d, refuse to build (R1).',
      raw,
      family,
      prefix,
    );
    return 0;
  }
  return raw;
}

/**
 * 落点判据（规则 R2；纯函数，单测口径）：pointType=4 资源田 & itemId 属该家族 & 无主（ownerId '0'/空）& 无联盟归属（aid '0'/空）。
 * 遗迹田 pt≠4、他人机械田 pt=24 天然被排除。两条地权轴按形态分岔（报文实证 dashcam-rec-20261230T135058）：
 *  • 家图（不传 kvkOpt）：itemId 组码 floor(id/100)===fieldGroupOf(family)，且 allianceAreaOwner 必须为 0——
 *    实证四次建塔落点全部满足该组合；
 *  • KVK 图（传 kvkOpt={myAid, metaOf?}）：田**必须在本盟领地内**（allianceAreaOwner===myAid，服务器
 *    kvk_info_053 硬规则；myAid≤0 fail-closed）——本盟领地内的无主田 allianceAreaOwner 恰等于本盟 Aid，
 *    旧「>0 一律否」会把 KVK 唯一合法目标整体杀掉；家族匹配走 RESOURCE 表轴 resourceMeta(itemId).family
 *    （KVK 行 id 段 12xx/13xx，floor(id/100) 组码轴失配），metaOf 可注入替身供离线单测。
 * @param {object} p 901 pointList 单点
 * @param {number} family 家族码
 * @param {{myAid:number, metaOf?:function(number|string):{family:number,level:number}|null}|null} [kvkOpt] 传入即 KVK 轴
 * @returns {boolean}
 */
export function isFreeField(p, family, kvkOpt) {
  if (!p || (p.pointType | 0) !== POINT_TYPE_FIELD) return false;
  var r = p.r;
  if (!r) return false;
  var itemId = Number(r.itemId) || 0;
  if (!itemId) return false;
  var owner = r.ownerId == null ? '0' : String(r.ownerId);
  if (owner !== '0' && owner !== '') return false;
  var aid = r.aid == null ? '0' : String(r.aid);
  if (aid !== '0' && aid !== '') return false;
  var area = Number(r.allianceAreaOwner) || 0;
  if (kvkOpt) {
    var myAid = kvkOpt.myAid | 0;
    if (!myAid || area !== myAid) return false;
    var metaOf = kvkOpt.metaOf || resource.resourceMeta;
    var meta = metaOf(itemId);
    return !!(meta && (meta.family | 0) === (family | 0));
  }
  if (Math.floor(itemId / 100) !== resource.fieldGroupOf(family)) return false;
  if (area > 0) return false;
  return true;
}

/**
 * 家族 906 选地的等级起点（纯策略）：TTL 内用缓存的最好等级，否则从 RESOURCE_MAX_LEVEL 满档起。
 * @param {number} family 家族码
 * @returns {number} 起始等级（含）
 */
function searchStartLevel(family) {
  var c = searchLevel[family];
  if (!c) return resource.RESOURCE_MAX_LEVEL;
  if (Date.now() - (c.at || 0) > cfg.searchTtlMs) return resource.RESOURCE_MAX_LEVEL;
  return Math.max(1, Math.min(resource.RESOURCE_MAX_LEVEL, c.level | 0));
}

// ── KVK 领地缓存（1083）与铺窗选地 ──────────────────────────────────
/**
 * 把一条 1083 应答并进 sid→多边形组表（就地改 groups）。
 *   顺序必须是 **全量 → 删 → 加**：增量应答里同一 sid 会同时出现在 delTerritory 与 addTerritory 里
 *   （del=替换前的旧组、add=替换后的新组；实证 20261230 23:46:35 del 2组/234点 + add 2组/244点）。
 *   先加后删会把刚换上的新组删掉 → 本盟多边形归零 →「领地缓存不可用」→ KVK 图上一个点都选不出来。
 * @param {Object<string, Array>} groups sid → 多边形组（就地修改）
 * @param {{full:Array, add:Array, del:Array}} res fetchMixTerritory 应答
 * @param {number} myAid 本盟 aid（只并本盟条目）
 * @returns {boolean} 是否有任何条目被改写
 */
export function mergeTerritoryCache(groups, res, myAid) {
  var changed = false;
  var apply = function (entries, isDel) {
    var arr = Array.isArray(entries) ? entries : [];
    for (var i = 0; i < arr.length; i++) {
      var e = arr[i];
      if (!e || Number(e.aid) !== (myAid | 0)) continue;
      var sid = String(Number(e.sid) | 0);
      if (isDel) {
        if (groups[sid]) {
          delete groups[sid];
          changed = true;
        }
        continue;
      }
      groups[sid] = map.decodeTerritoryPolys(e.points);
      changed = true;
    }
  };
  apply(res && res.full, false);
  apply(res && res.del, true);
  apply(res && res.add, false);
  return changed;
}

/**
 * 本盟领地缓存刷新（1083 游标链，单飞、永不 reject）：
 *  全量条件 = force / 无缓存 / 换盟 / 换图 / terrFullTtlMs 到点，否则带 cursor 拉增量；
 *  terrPollMs 节流（terrDirty 可越节立即拉）。应答合并：全量整组重建，增量按 sid「整组替换/删除」——
 *  **同一 sid 会同时出现在 add 与 del 里（del=旧组、add=新组），故必须先删后加**（证据见调用处注释）。
 *  只认 aid===本人 Aid 的条目；游标推进 resp.time。领地内容变化（全量或增量有动）→ 作废 KVK 窗队列。
 * @param {boolean} force 跳过节流并整份全量重建（游标链可疑时用；单次 kvk_info_053 只走 terrDirty 增量，
 *  同桶连续被拒的熔断才把 terrForceFull 点亮走全量）
 * @returns {Promise<boolean>} 「本盟领地缓存可用（至少一个多边形）」；未入盟/服号未就绪/在飞/被拒一律按现值回
 */
function refreshTerritory(force) {
  if (!net) return Promise.resolve(false);
  var myAid = gameData.myAid() | 0;
  var k = 0;
  try {
    k = worldMap.selfServerId() | 0;
  } catch (e) {
    k = 0;
  }
  if (!myAid || !(k > 0)) {
    // 开页头几拍世界数据（盟 id/服号）还没同步：不发包，但下一拍要快复查——否则整轮按 idleScanMs 睡 5min
    terrNotReady = true;
    return Promise.resolve(false);
  }
  if (terrInflight) return terrInflight;
  var stale = !terr || terr.aid !== myAid || terr.k !== k;
  var full = stale || force || terrForceFull || Date.now() - terr.fullAt > cfg.terrFullTtlMs;
  if (!force && !stale && !terrForceFull && Date.now() - terr.at < cfg.terrPollMs && !terrDirty)
    return Promise.resolve(ownRings().length > 0);
  var job = map
    .fetchMixTerritory(net, full ? 1 : terr.cursor || 1, k)
    .then(function (res) {
      if (terrInflight === job) terrInflight = null;
      if (!res.ok) return ownRings().length > 0;
      var groups = full ? {} : terr ? terr.polysBySid : {};
      var changed = mergeTerritoryCache(groups, res, myAid) || full;
      terr = {
        aid: myAid,
        k: k,
        cursor: res.time || (terr && terr.cursor) || 0,
        fullAt: full ? Date.now() : (terr && terr.fullAt) || Date.now(),
        at: Date.now(),
        polysBySid: groups,
      };
      if (full) terrForceFull = false;
      // 灰区几何与灰边占比只在这里算一次：之后每条候选点/每个窗的灰判定都是纯几何查询
      terr.grey = map.buildGreyRegions(ownRings());
      terr.greyRatio = terr.grey.verts ? terr.grey.greyEdges / terr.grey.verts : 0;
      if (terr.greyRatio >= cfg.kvkGreyRatioWarn) {
        if (!greyWarned) {
          greyWarned = true;
          log.info(
            'kvk territory grey edges %d%% (%d/%d): 电站大面积失效，灰区内的田不派单',
            Math.round(terr.greyRatio * 100),
            terr.grey.greyEdges,
            terr.grey.verts,
          );
        }
      } else greyWarned = false;
      terrDirty = false;
      terrNotReady = false;
      if (changed) {
        // 领地动了：旧窗队列作废，且清掉慢速重扫闸——下拍立即按新多边形重铺
        kvkScan = null;
        kvkScanBuiltAt = 0;
      }
      return ownRings().length > 0;
    })
    .catch(function () {
      if (terrInflight === job) terrInflight = null;
      return ownRings().length > 0;
    });
  terrInflight = job;
  return job;
}

/** @returns {Array<{pts:Array<{x:number,y:number}>,grey:number[]}>} 本盟全部领地环（拍平 sid 组；缓存未建回空数组） */
function ownRings() {
  var out = [];
  if (!terr) return out;
  for (var sid in terr.polysBySid) {
    if (Object.prototype.hasOwnProperty.call(terr.polysBySid, sid))
      out = out.concat(terr.polysBySid[sid]);
  }
  return out;
}

/**
 * 点/窗中心 → 所属 KVK 扫描桶键。铺窗相位与点无关，用桶而不是「原窗」来记 053 命中：
 * 一个被拒点只能反推它落在哪个 110×70 桶里，反推不出它出自哪个相位的窗。
 * @param {number} x @param {number} y game 坐标
 * @returns {string}
 */
function kvkBucket(x, y) {
  return Math.floor(x / KVK_SCAN_W) + ',' + Math.floor(y / KVK_SCAN_H);
}

/**
 * 把一个扫描桶从候选池与窗队列里摘掉（053 只污染一个桶，不动整份领地）。
 * @param {string} bt kvkBucket 键
 */
function dropKvkBucket(bt) {
  for (var f in kvkPool) {
    if (!Object.prototype.hasOwnProperty.call(kvkPool, f)) continue;
    kvkPool[f] = kvkPool[f].filter(function (c) {
      return kvkBucket(c.x, c.y) !== bt;
    });
  }
  if (kvkScan && Array.isArray(kvkScan.queue)) {
    kvkScan.queue = kvkScan.queue.filter(function (w) {
      return kvkBucket(w.x, w.y) !== bt;
    });
    if (kvkScan.idx > kvkScan.queue.length) kvkScan.idx = kvkScan.queue.length;
  }
}

/**
 * 本盟领地多边形 → KVK 选地 901 窗队列（纯几何、零报文）：逐菱形交给 core/kvk-area-select 铺 KVK_SCAN_W×KVK_SCAN_H
 * 网格（相位取窗数最少、坐标为格左上角），跨菱形去重、按到主城距离升序（由近及远：建造行军短、
 * 联盟电站链核心区先出候选），最后换算成**窗中心**（901 的 x/y 是中心，实测见 KVK_SCAN_W 注释）。
 * 两道灰闸在此拦下无用的扫描：整窗灰占比 ≥ kvkGreyWinDrop 的窗不扫、正在 053 退避的桶不扫。
 * **不是全局 bbox**：跨区块再多也只铺领地本身。空领地/无多边形回空队列。
 * @param {{x:number,y:number}|null} home 主城坐标（缺省按 x/y 定序，保证确定）
 * @returns {Array<{x:number,y:number}>} 窗中心序列
 */
function buildKvkWindows(home) {
  var rings = ownRings();
  if (!rings.length) return [];
  var cells = {};
  for (var i = 0; i < rings.length; i++) {
    var poly = rings[i].pts || [];
    var flat = [];
    for (var j = 0; j < poly.length; j++) flat.push(poly[j].x, poly[j].y);
    var wins = districtWindows(flat, KVK_SCAN_W, KVK_SCAN_H);
    for (var n = 0; n < wins.length; n++) {
      var key = wins[n].x + ',' + wins[n].y;
      if (cells[key]) continue;
      cells[key] = wins[n];
    }
  }
  var list = [];
  for (var k in cells) {
    if (Object.prototype.hasOwnProperty.call(cells, k)) list.push(cells[k]);
  }
  var ordered = orderWindows(list, KVK_SCAN_W, KVK_SCAN_H, home);
  var regions = terr && terr.grey;
  var now = Date.now();
  var greyed = 0;
  var backed = 0;
  var out = [];
  for (var m = 0; m < ordered.length; m++) {
    var cx = ordered[m].x + KVK_SCAN_W / 2,
      cy = ordered[m].y + KVK_SCAN_H / 2;
    if (cx < 0 || cy < 0) continue;
    var until = kvkGreyWins[kvkBucket(cx, cy)];
    if (until) {
      if (until > now) {
        backed++;
        continue;
      }
      delete kvkGreyWins[kvkBucket(cx, cy)];
    }
    if (
      regions &&
      map.greyRatioInRect(
        regions,
        ordered[m].x,
        ordered[m].y,
        KVK_SCAN_W,
        KVK_SCAN_H,
        cfg.kvkGreyPad,
      ) >= cfg.kvkGreyWinDrop
    ) {
      greyed++;
      continue;
    }
    out.push({ x: cx, y: cy });
  }
  if (greyed || backed) {
    log.debug(
      'kvk scan windows: %d usable, %d all-grey skipped, %d 053-backoff skipped.',
      out.length,
      greyed,
      backed,
    );
  }
  if (!out.length) {
    log.info(
      'kvk scan: 领地内没有可扫窗（灰窗 %d / 退避 %d）——电站大面积失效或地权未同步，等下次重铺。',
      greyed,
      backed,
    );
  }
  return out;
}

/** 候选池定序：等级降序（R3）→ 到窗入池时记录的到主城距离升序（home 缺省不重排距离轴） */
function kvkCmp(home) {
  return function (a, b) {
    if (b.level !== a.level) return b.level - a.level;
    if (!home) return a.x - b.x || a.y - b.y;
    var da = (a.x - home.x) * (a.x - home.x) + (a.y - home.y) * (a.y - home.y);
    var db = (b.x - home.x) * (b.x - home.x) + (b.y - home.y) * (b.y - home.y);
    return da - db;
  };
}

/**
 * 901 窗点 → 按族入池：meta 轴直取家族（KVK 行 id 段），只收面板勾选族、isFreeField KVK 轴复核、
 * **剔灰区点**（失效电站覆盖范围，服务器必回 kvk_info_053）、剔拉黑/重复点；各池按 kvkCmp 定序。
 * 灰区在这一步就拦掉，而不是派单被拒后再补：拒绝要花一次 1033 + 一次行军名额 + 30min 族冷却。
 * @param {object[]} points map.fetchWindow 的 pointList
 * @param {number} myAid 本人联盟 Aid（>0 已由调用方保证）
 * @param {{x:number,y:number}|null} home 主城坐标（定序用）
 * @returns {number}
 */
function feedKvkPool(points, myAid, home) {
  var now = Date.now();
  var batch = {};
  var grey = terr && terr.grey;
  for (var i = 0; i < points.length; i++) {
    var p = points[i];
    var r = (p && p.r) || {};
    var itemId = Number(r.itemId) || 0;
    if (!itemId) continue;
    var meta = resource.resourceMeta(itemId);
    if (!meta || !meta.family || MCFG.families.indexOf(meta.family) < 0) continue;
    if (!isFreeField(p, meta.family, { myAid: myAid })) continue;
    var x = p.x | 0,
      y = p.y | 0;
    if (map.inGreyArea(grey, x, y, cfg.kvkGreyPad)) continue;
    var bl = pointBlacklist[x + ',' + y];
    if (bl && bl > now) continue;
    var pool = kvkPool[meta.family] || (kvkPool[meta.family] = []);
    var list = batch[meta.family] || (batch[meta.family] = []);
    if (hasPoint(pool, x, y) || hasPoint(list, x, y)) continue;
    list.push({ x: x, y: y, itemId: itemId, level: meta.level | 0, at: now });
  }
  var added = 0;
  for (var f in batch) {
    if (!Object.prototype.hasOwnProperty.call(batch, f)) continue;
    var fam = Number(f);
    var old = kvkPool[fam] || (kvkPool[fam] = []);
    // 先排序再截断：窗内候选往往几十个，按「等级降序→就近」留前 kvkPoolWant 个，
    // 不能按应答顺序先到先得（否则更近/更高的点排在后面会被水位闸丢掉）。
    var merged = old.concat(batch[f]).sort(kvkCmp(home)).slice(0, cfg.kvkPoolWant);
    for (var m = 0; m < merged.length; m++) {
      if (!hasPoint(old, merged[m].x, merged[m].y)) added++;
    }
    kvkPool[fam] = merged;
  }
  return added;
}

/** @returns {boolean} 池/批次里已有同坐标点 */
function hasPoint(arr, x, y) {
  for (var i = 0; i < arr.length; i++) if (arr[i].x === x && arr[i].y === y) return true;
  return false;
}

/**
 * 从家族候选池取一个可派点：逐个头表出池，剔过期（kvkPoolTtlMs）/拉黑/在途登记（kvk.claims），
 * 1463 连通不过 → KVK_SKIP_MS 短黑该点继续下一个。池里的点入池时已过 isFreeField 权威谓词，此处不再复核。
 * @param {number} family 家族码
 * @returns {Promise<{x:number,y:number,itemId:number,level:number}|null>} 永不 reject
 */
async function kvkPopCandidate(family) {
  var pool = kvkPool[family];
  if (!pool || !pool.length) return null;
  while (pool.length) {
    var c = pool[0];
    var now = Date.now();
    if (now - c.at > cfg.kvkPoolTtlMs) {
      pool.shift();
      continue;
    }
    var bl = pointBlacklist[c.x + ',' + c.y];
    if (bl && bl > now) {
      pool.shift();
      continue;
    }
    if (kvk && kvk.claims.claimed(c.x, c.y)) {
      pool.shift();
      continue;
    }
    var passable = await kvk.pass(c.x, c.y);
    if (!aliveFn()) return null;
    if (!passable) {
      log.info('kvk build point not connected, skip. family=%d x=%d y=%d', family, c.x, c.y);
      pointBlacklist[c.x + ',' + c.y] = now + KVK_SKIP_MS;
      pool.shift();
      continue;
    }
    pool.shift();
    return c;
  }
  return null;
}

/**
 * KVK 图选地（⑦ 主链）：1083 缓存可用 → 池内取点（含 1463/在途闸）；池空才铺窗轮转，**每拍 ≤1 窗**；
 * 每族攒够 kvkPoolWant 个即停扫（pop 命中天然短路，扫描代价与领地大小无关）。
 * 队列扫空按 kvkRescanMs 慢速重铺；领地变化（1083 增量/10020 脏/被拒）即时作废队列。
 * @param {number} family 家族码
 * @returns {Promise<{x:number,y:number,itemId:number,level:number}|null>} 永不 reject
 */
async function searchKvkBuildPoint(family) {
  var usable = await refreshTerritory(false);
  if (!aliveFn()) return null;
  if (!usable) {
    log.debug(
      'kvk territory cache unusable (1083 not landed / no alliance), defer family=%d',
      family,
    );
    return null;
  }
  var myAid = gameData.myAid() | 0;
  var home = gameData.myWorldPos();
  var c = await kvkPopCandidate(family);
  if (c) return c;
  // 队列扫空：置 null 让下面按 kvkScanBuiltAt 的慢速重扫闸（kvkRescanMs）重建，否则永不再扫
  if (kvkScan && kvkScan.idx >= kvkScan.queue.length) {
    log.debug('kvk scan queue exhausted (%d windows), wait rescan.', kvkScan.queue.length);
    kvkScan = null;
  }
  if (!kvkScan) {
    if (kvkScanBuiltAt && Date.now() - kvkScanBuiltAt < cfg.kvkRescanMs) return null; // 上轮扫空：慢速重扫点未到
    kvkScan = { queue: buildKvkWindows(home), idx: 0 };
    kvkScanBuiltAt = Date.now();
    log.debug('kvk scan queue built: %d windows (family=%d).', kvkScan.queue.length, family);
  }
  if (!kvkScan || kvkScan.idx >= kvkScan.queue.length) return null; // 空领地：无窗可扫
  var w = kvkScan.queue[kvkScan.idx++];
  kvkScanArmed = kvkScan.idx < kvkScan.queue.length; // 还有窗未扫：下拍快醒继续轮转
  var res = await map.fetchWindow(net, w.x, w.y, {
    k: terr.k,
    width: KVK_SCAN_W,
    height: KVK_SCAN_H,
    viewLevel: 1,
  });
  if (!aliveFn()) return null;
  if (res.ok) {
    var added = feedKvkPool(res.points, myAid, home);
    log.debug(
      'kvk scan window (%d,%d): +%d candidates (queue %d/%d).',
      w.x,
      w.y,
      added,
      kvkScan.idx,
      kvkScan.queue.length,
    );
  } else {
    log.debug(
      'kvk scan window (%d,%d) failed: code=%s reason=%s',
      w.x,
      w.y,
      res.code,
      res.reason || '-',
    );
  }
  return kvkPopCandidate(family);
}

/**
 * 为一个家族搜一个可建落点：KVK 图走 ⑦（1083 领地铺窗 + 候选池）；家图走 R2/R3（906 逐级降序）。
 *   家图：从起点等级往下问服务端，首个通过「未拉黑 + isFreeField」的点即返回并刷新等级缓存。永不 reject。
 *   906 每级只回一个点：拉黑点/isFreeField 不通过/该级无回点 → 降级重问；isSending 命中 → 本拍直接让路（不降级狂发）。
 * @param {number} family 家族码
 * @returns {Promise<{x:number,y:number,itemId:number,level:number}|null>} itemId 即 RESOURCE 行 id
 */
async function searchBuildPoint(family) {
  if (!net) return null;
  if (kvk && kvk.onMap()) return searchKvkBuildPoint(family);
  var fieldGroup = resource.fieldGroupOf(family);
  var start = searchStartLevel(family);
  for (var lv = start; lv >= 1; lv--) {
    var gid = resource.groupTypeFor(fieldGroup, lv);
    if (!gid) continue; // 该族该级无 RESOURCE 行（如雷神 4/5 级）：天花板由表隐式表达，不发包
    var res = await map.searchPoint(net, {
      minLevel: lv,
      maxLevel: lv,
      groupType: gid,
      pointType: SEARCH_POINT_TYPE_RESOURCE,
    });
    var pt = res.point;
    if (!pt) {
      if (!res.sent) return null; // 906 同号在途/发送异常：本拍让路，下拍重试（不降级狂发）
      continue; // 本级无回点/业务拒绝：降一级重问
    }
    var key = (pt.x | 0) + ',' + (pt.y | 0);
    var bl = pointBlacklist[key];
    if (bl && bl > Date.now()) continue; // 该坐标已拉黑：换下一等级重搜
    if (!isFreeField(pt, family)) continue; // R2 谓词复核（ownerId/aid/allianceAreaOwner/pt）
    searchLevel[family] = { level: lv, at: Date.now() };
    return { x: pt.x | 0, y: pt.y | 0, itemId: gid, level: lv };
  }
  return null;
}

/**
 * 记一次落点被拒（MA-5）：同一坐标连续被拒达阈值才判「坐标类拒绝」并持久拉黑；单次拒绝多为全局因（造价/上限），只族冷却。
 * @param {{x:number,y:number}} pt 落点
 */
function registerRejectPoint(pt) {
  var key = pt.x + ',' + pt.y;
  var n = (rejectByPoint[key] || 0) + 1;
  rejectByPoint[key] = n;
  if (n >= cfg.rejectSamePointBlacklistAfter) {
    pointBlacklist[key] = Date.now() + cfg.pointBlacklistMs;
    log.info(
      'point (%d,%d) rejected %d×, blacklist %dms (placement-class reject).',
      pt.x,
      pt.y,
      n,
      cfg.pointBlacklistMs,
    );
  }
}

/**
 * 发 1033 建塔（报文键集与实证逐键一致：无 break/extraArmy，armyList 与 armyListNew 同引用）。
 * @param {number} family 家族码
 * @param {number} bid 塔 buildId
 * @param {{x:number,y:number}} pt 落点
 * @param {object} data Battle().plan().minimal().build() 的 MarchData
 * @returns {Promise<object>} net.Ret
 */
function sendBuild(family, bid, pt, data) {
  // MA-6：pause 后在飞流程不得再发写请求（统一用哨兵码交调用方判「未发出」）
  if (!aliveFn()) return Promise.resolve({ ok: false, code: CODE_NOT_SENT, data: null });
  var army = Array.isArray(data.armyListNew) ? data.armyListNew : [];
  var body = {
    marchType: MARCH_TYPE_BUILD,
    x: pt.x,
    y: pt.y,
    armyList: army,
    armyListNew: army,
    heroList: Array.isArray(data.heroList) ? data.heroList : [],
    trapList: Array.isArray(data.trapList) ? data.trapList : [],
    buildId: bid,
    formation: 0,
    skinId: 0,
    formationV2: data.formationV2 | 0,
  };
  if (net.isSending(CMD_MARCH_WORLD_BUILD)) {
    log.debug('1033 already in flight, skip family=%d', family);
    // MA-4：同号在途属「未发出」而非业务拒绝，用哨兵码区分，调用方不拉黑/不冷却/不计 streak
    return Promise.resolve({ ok: false, code: CODE_NOT_SENT, data: null });
  }
  return net
    .send(CMD_MARCH_WORLD_BUILD, body)
    .then(function (ret) {
      return ret || { ok: false, code: CODE_NOT_SENT, data: null };
    })
    .catch(function (err) {
      log.warn('1033 send threw. family=%d %s', family, err && err.message);
      return { ok: false, code: CODE_NOT_SENT, data: null };
    });
}

/**
 * 派建一个家族：职业等级 → 名额闸 → 906 选地 → 1033 → 记账本。
 * 共享名额：freeSlots 闸后置 dispatching（意图先行）→ peer.busy() 闸 → 906 选地 → 发 1033 前二次复检，
 * 保证与 bounty-farm 的互斥在跨引擎无竞态（机械田优先）。
 * @param {number} family 家族码
 * @returns {Promise<'built'|'rejected'|'noop'|'blocked'>} 本派结果（built=已发 1033 且成功）
 */
function dispatchBuild(family) {
  var bid = buildBidFor(family);
  if (!bid) {
    // BL-2 R1：此家族无机械大师职业读数（非机械大师/等级不够）——不兼底盲建，info 后跳过该族（不 warn）
    log.info('no mech-master bid for family=%d (R1), skip', family);
    return Promise.resolve('blocked');
  }
  // MA-5：源码实证本地闸（NWorldResourcePopup：Level<DATACONFIG[11001].value 直接 tips 100483 不发 1033）
  var thr = Number(gameConf.dataConfig(BUILD_LEVEL_CFG_ID)) || 0;
  if (thr && (gameData.level() | 0) < thr) {
    log.info(
      'player level %d < build gate %d (cfg %d), family=%d skip',
      gameData.level() | 0,
      thr,
      BUILD_LEVEL_CFG_ID,
      family,
    );
    return Promise.resolve('blocked');
  }
  if (march.freeSlots() <= 0) {
    slotStarved = true; // 步骤④：本拍被名额卡住 → cyclePass 按 slotRetryMs 短重试，不睡满 idle 兜底
    log.debug('no free march slot, skip family=%d', family);
    return Promise.resolve('noop');
  }
  // 共享 1 个出征名额（bounty-farm）：意图先行——先置 dispatching，再查对端 busy；
  // 发 1033 前二次复检。对端对称（先置 intent 再查 busy/wantsSlot），跨引擎互斥无竞态，机械田优先。
  dispatching = true;
  return Promise.resolve()
    .then(function () {
      if (peerBusy()) {
        log.debug('peer (bounty-farm) busy, yield shared slot. family=%d', family);
        return 'noop';
      }
      var data = new Battle().plan().minimal().build();
      if (!data || !Array.isArray(data.armyListNew) || !data.armyListNew.length) {
        log.info('no available single army, family=%d skipped', family);
        return 'noop';
      }
      return searchBuildPoint(family).then(function (pt) {
        if (!pt) return 'noop';
        if (!aliveFn()) return 'noop'; // MA-6：选地是异步的，pause 后不得再发写请求
        if (peerBusy()) {
          // 选地期间对端可能已抢到名额：发 1033 前二次复检（此时仍持 dispatching，对端不会反向插入）
          log.debug('peer (bounty-farm) busy before 1033, yield. family=%d', family);
          return 'noop';
        }
        return sendBuild(family, bid, pt, data).then(function (ret) {
          // MA-4：未发出（同号在途/发送异常）不是业务拒绝，不拉黑/不冷却/不计 streak，本拍让路下拍重试
          if (ret && ret.code === CODE_NOT_SENT) {
            log.debug(
              '1033 not sent (in flight/failed to emit), family=%d retry next pass',
              family,
            );
            return 'noop';
          }
          if (!ret || !ret.ok) {
            registerRejectPoint(pt); // MA-5：同点反复被拒才持久拉黑，令下一拍 906 搜索跳过该坐标、降级重搜
            // kvk_info_053「只能在联盟领地范围内操作」：要么这个点踩在失效电站的灰区（本地灰边还没更新），
            // 要么本地地权整份过期。旧做法整池作废 + 清窗队列 → 大面积失效时每拍都打回重扫首窗、池永远攒不满；
            // 现在只熏黑**它踩中的那个扫描桶**，整份领地照用，同桶连续被拒才升级为全量重拉。
            var raw = String((ret && ret.reason) || (ret && ret.data) || '');
            if (raw.indexOf(KVK_TERRITORY_REJECT_KEY) >= 0) {
              var bt = kvkBucket(pt.x, pt.y);
              var nowAt = Date.now();
              var hits = (kvk053Hits[bt] || []).filter(function (t) {
                return nowAt - t < cfg.kvk053BurnMs;
              });
              hits.push(nowAt);
              kvk053Hits[bt] = hits;
              kvkGreyWins[bt] = nowAt + cfg.kvkGreyBackoffMs;
              dropKvkBucket(bt);
              terrDirty = true;
              if (hits.length >= cfg.kvk053BurnIn) {
                // 同桶反复被拒 = 本地这份多边形与服务器地权对不上，游标增量可能一直报「没变化」→ 强制全量
                kvk053Hits[bt] = [];
                terrForceFull = true;
                kvkScan = null;
                kvkScanBuiltAt = 0;
                log.info(
                  'kvk territory reject x%d in 5min at bucket %s: 地权不一致，强制全量重拉 1083。',
                  hits.length,
                  bt,
                );
              }
              log.info(
                'kvk territory reject at (%d,%d): bucket %s grey, skip %dmin, 1083 re-sync next pass.',
                pt.x,
                pt.y,
                bt,
                Math.round(cfg.kvkGreyBackoffMs / 60000),
              );
            }
            familyCooldown[family] = Date.now() + cfg.familyCooldownMs;
            rejectStreak++;
            log.info(
              'build rejected. family=%d(%s) bid=%d at (%d,%d) code=%s msg=%s streak=%d',
              family,
              FAMILY_LABEL[family],
              bid,
              pt.x,
              pt.y,
              ret && ret.code,
              rejectHint(ret),
              rejectStreak,
            );
            return 'rejected';
          }
          var mi = (parseData(ret.data) || {}).marchInfo || {};
          var marchId = mi.marchId == null ? '' : String(mi.marchId);
          var item = (mi.target && mi.target.itemId) || 0;
          ledger[String(family)] = {
            family: family,
            marchId: marchId,
            bid: bid,
            towerId: '', // 塔 id 由 10182/1031 推送按 (x,y) 认领；BL-4：认领超时见 reconcileLedger
            x: pt.x,
            y: pt.y,
            dispatchedAt: Date.now(),
            btime: Number(mi.gatherStartTime) || 0,
            arrive: Number(mi.marchArrive) || 0,
            recalledAt: 0,
          };
          rejectStreak = 0;
          persistLedger();
          // KVK 图在途登记（批次③）：owner 'autoFarm' 复用宿主释放链——施工单兵到家边沿按 marchId 清、
          // 回本服 run 时 releaseOwner 兜底；建成立即撤回后塔留活表，点自然不再被本引擎占住
          if (kvk && kvk.onMap())
            kvk.claims.claim({ x: pt.x, y: pt.y, owner: 'autoFarm', marchId: marchId });
          log.info(
            'build dispatched. family=%s bid=%d at (%d,%d) marchId=%s target.itemId=%d arrive=%s',
            FAMILY_LABEL[family],
            bid,
            pt.x,
            pt.y,
            marchId || '?',
            item,
            mi.marchArrive || 0,
          );
          return 'built';
        });
      });
    })
    .finally(function () {
      dispatching = false;
    });
}

/**
 * 按落点认领塔实例 id：活表里坐标一致、bid 家族匹配、尚未被别的账本占用的条目。
 * @param {object} e 账本条目
 * @returns {string} 塔 id（字符串），''=未认领
 */
function claimTowerId(e) {
  for (var id in towers) {
    if (!Object.prototype.hasOwnProperty.call(towers, id)) continue;
    var t = towers[id];
    if (t.x !== e.x || t.y !== e.y) continue;
    if (t.bid !== e.bid && familyOfBid(t.bid) !== e.family) continue;
    var taken = false;
    for (var k in ledger) {
      if (Object.prototype.hasOwnProperty.call(ledger, k) && ledger[k].towerId === id) taken = true;
    }
    if (taken) continue;
    return id;
  }
  return '';
}

/**
 * 撤回成功 / 行军已不存在（终结态）→ 摘账本并即时落盘，清该 march 的退避态。
 * 塔仍留在活表（实证撤回后盟友照常来采），家族覆盖由 1031 自然维持，不摸内存塔表。
 * @param {object} e 账本条目
 */
function dropRecalled(e) {
  delete ledger[String(e.family)];
  delete recallCooldown[e.marchId];
  delete recallRejectStreak[e.marchId];
  persistLedger();
}

/**
 * 建成即撤一轮：认领塔 id → 塔 st===3（或 btime 到期兜底）→ 904 撤回 → 摘账本。
 * 单拍最多发 1 发 1034（只在推送/权威读都没给出 st 时用于校准）+ 1 发 904。
 * 被拒归因分流：code=3 + world_130517「march is null」= 行军已不存在 → 终结摘账本（绝不盲重试）；
 * 未发出（CODE_NOT_SENT）让路下拍重试不计退避；其余拒因保留账本按 marchId 指数退避，
 * 退避窗内跳过该条（防 5s 高频，且让位其它就绪条目防头阻塞饿死）。
 * @param {number} serverSec 服务器当前时刻（秒）
 * @returns {Promise<number>} 下一次需要复查撤回的墙上间隔（毫秒），0=无在飞建造
 */
function recallPass(serverSec) {
  var keys = Object.keys(ledger);
  var inflight = 0;
  var soonest = 0;
  var jobs = [];
  var calibrate = null;
  var now = Date.now();
  for (var i = 0; i < keys.length; i++) {
    var e = ledger[keys[i]];
    if (!e || e.recalledAt) continue;
    inflight++;
    if (!e.towerId) {
      var claimed = claimTowerId(e);
      if (claimed) {
        e.towerId = claimed;
        persistLedger();
      }
    }
    var t = e.towerId ? towers[e.towerId] : null;
    if (!isBuildComplete(t, serverSec)) {
      // 活表/推送都没给出建成态（漏推或快照陈旧）：记一条待 1034 定点校准的塔（单拍最多 1 发）。
      // 只在「不知态」或 st=2 在建时校准：st∉{2,3}（1=拆除中，10182 推送实证 army_size/march_size 归 0）说明
      // 建造已结束，塔 id 在服务器侧随即失效，再打 1034 只会被回 common_159995 (param error) 且每拒弹一次 toast
      // （实证 23:15:26 手动拆塔后连弹 3 次）；条目留给 reconcileLedger 在 1031 确认消失后摘。
      if (e.towerId && !calibrate && isTowerCalibratable(t, serverSec)) calibrate = e.towerId;
      continue;
    }
    if (!e.marchId) {
      log.warn('tower complete but marchId missing, family=%d (wait next 1031)', e.family);
      continue;
    }
    // 非终结被拒的退避窗内不重发（防把 904 钉成 5s 高频），也让位给其它就绪条目（防头阻塞饿死）
    if (recallCooldown[e.marchId] && recallCooldown[e.marchId] > now) continue;
    jobs.push(e);
  }
  var pre = calibrate ? calibrateTower(calibrate) : Promise.resolve(false);
  return pre.then(function (fixed) {
    if (fixed) {
      // 校准命中后重新评一轮：本拍就能把「已建成」的塔拉撤，不留到下一拍
      for (var j = 0; j < keys.length; j++) {
        var e2 = ledger[keys[j]];
        if (!e2 || e2.recalledAt || !e2.towerId || !e2.marchId) continue;
        if (jobs.indexOf(e2) >= 0) continue;
        if (recallCooldown[e2.marchId] && recallCooldown[e2.marchId] > Date.now()) continue;
        if (isBuildComplete(towers[e2.towerId], serverSec)) jobs.push(e2);
      }
    }
    if (!jobs.length) return inflight ? cfg.buildPollMs : 0;
    var one = jobs.shift(); // 单拍最多 1 发 904，余下下拍继续
    return march.recall(one.marchId).then(function (ret) {
      if (ret && ret.ok) {
        dropRecalled(one);
        log.info(
          'built and recalled. family=%s tower=%s at (%d,%d) marchId=%s',
          FAMILY_LABEL[one.family],
          one.towerId || '?',
          one.x,
          one.y,
          one.marchId,
        );
      } else if (isMarchGoneRet(ret)) {
        // 服务器权威「march is null」：行军早已到家/被遣返，撤回目的（腾队列）已天然达成 → 终结摘账本。
        // 与 1032「查无此塔只摘账本」同口径：绝不跨会话对已不存在的 march 盲重试（实证出秘境后 5s 刷屏）。
        dropRecalled(one);
        log.info(
          'recall unnecessary (march gone, drop ledger). family=%s tower=%s marchId=%s code=%s msg=%s',
          FAMILY_LABEL[one.family],
          one.towerId || '?',
          one.marchId,
          ret && ret.code,
          rejectHint(ret),
        );
      } else if (ret && ret.code === CODE_NOT_SENT) {
        // 未发出（同号在途/投递失败）≠业务拒：不计退避，本拍让路下拍重试（与 dispatchBuild MA-4 同口径）
        log.debug(
          '904 not sent (in flight/failed to emit), marchId=%s retry next pass',
          one.marchId,
        );
      } else {
        // 非终结被拒（行军仍在但 904 暂拒）：保留账本 + 按 marchId 指数退避，下拍让位其它条目
        var tries = (recallRejectStreak[one.marchId] | 0) + 1;
        recallRejectStreak[one.marchId] = tries;
        recallCooldown[one.marchId] =
          Date.now() +
          Math.min(cfg.recallRetryMs * (1 << Math.min(tries - 1, 9)), cfg.recallRetryMaxMs);
        log.info(
          'recall rejected (retry after backoff). family=%s marchId=%s code=%s msg=%s streak=%d',
          FAMILY_LABEL[one.family],
          one.marchId,
          ret && ret.code,
          rejectHint(ret),
          tries,
        );
      }
      soonest = Object.keys(ledger).length ? cfg.buildPollMs : 0;
      if (jobs.length) return Math.min(soonest || cfg.buildPollMs, 1000 * 5);
      return soonest;
    });
  });
}

/**
 * 取消全部在建塔（停用 / 时段外）。调用方必须先 `await refreshTowers()`（P3）把权威活表拉起来，再进本函数。
 *
 * 口径：
 *  • **先复核施工态**（P1）：账本指向的塔在权威活表里已建成（st=3 或 btime 到期）→ **绝不发 1032**
 *    （已建成塔要保留给联盟采集），只把条目从账本摘掉，单兵交回 recallPass 走 904；
 *  • 数据源 = 账本条目 ∪ 活表里「st=2 且家族∈勾选」的塔（P3：账本被认领超时清理、或塔在关窗前刚成形时，
 *    真相只在活表里，光追账本会漏塔）；
 *  • 逐条发包都判应答（P2）：`net.isSending` 先让路（未发出≠业务拒，不删条目不计成功）；`ret.ok` 成立才销账本
 *    并即时落盘（P8：不拖到循环末尾，免早退路径留下内存/磁盘分歧而重放）；被拒则保留条目 + 族冷却下拍重试；
 *  • 塔未成形（无 towerId）但有 marchId → 退 904 撤那条建造行军（同样判 ok）；两者皆空 → 直接清。
 * 永不 reject。逐条间隔 `sleep` 拉开，避免「操作过快」。
 * @param {number} serverSec 服务器当前时刻（秒），供建成态兜底判据
 * @returns {Promise<number>} 本轮成功发起取消的在建数（0 且账本已排空→完成）
 */
async function cancelAllBuilds(serverSec) {
  // 1) 先按权威 1031 给账本条目定性（P1/P11）：只有「权威表里确认还在、且 st=2」的塔才是取消对象。
  //    已建成（st=3）与「查无此塔」（游戏侧早已拆/到期/被毁）都只摘账本，绝不发 1032。
  var keys = Object.keys(ledger);
  for (var i = 0; i < keys.length; i++) {
    var en = ledger[keys[i]];
    if (!en || en.recalledAt || !en.towerId) continue;
    var ct = towers[en.towerId];
    if (!ct) {
      log.info(
        'tower absent from authoritative 1031 (already removed/expired) → drop ledger, no 1032. family=%s tower=%s',
        FAMILY_LABEL[en.family],
        en.towerId,
      );
      delete ledger[keys[i]];
      persistLedger();
      continue;
    }
    if (!isBuildComplete(ct, serverSec)) continue;
    log.info(
      'tower already complete (st=3) → keep for alliance gather, drop from ledger. family=%s tower=%s',
      FAMILY_LABEL[en.family],
      en.towerId,
    );
    delete ledger[keys[i]];
    persistLedger();
  }
  // 2) 构造取消清单：账本在建条目（同样需活表背书）∪ 活表内「st=2 且家族∈勾选」的塔
  var jobs = [];
  keys = Object.keys(ledger);
  for (var a = 0; a < keys.length; a++) {
    var e = ledger[keys[a]];
    if (!e || e.recalledAt) continue;
    if (!e.towerId) {
      var claimed = claimTowerId(e);
      if (claimed) {
        e.towerId = claimed;
        persistLedger();
      }
    }
    if (e.towerId) {
      var wt = towers[e.towerId];
      if (!wt) {
        // 本轮刚认领到的塔不在权威表里（塔已在游戏侧消失）：同样只摘账本，不发 1032
        log.info(
          'tower absent from authoritative 1031 right after claim → drop ledger, no 1032. family=%s tower=%s',
          FAMILY_LABEL[e.family],
          e.towerId,
        );
        delete ledger[keys[a]];
        persistLedger();
        continue;
      }
      // st=3 保留（上一步已剔），其它非在建态（如 1=拆除中）不反复销毁，交下拍权威读自然清
      if ((wt.st | 0) !== TOWER_STATE_BUILDING) continue;
    }
    jobs.push({
      key: keys[a],
      towerId: e.towerId || '',
      marchId: e.marchId || '',
      family: e.family,
    });
  }
  var held = {};
  for (var b = 0; b < jobs.length; b++) if (jobs[b].towerId) held[jobs[b].towerId] = 1;
  for (var id in towers) {
    if (!Object.prototype.hasOwnProperty.call(towers, id)) continue;
    var t = towers[id];
    if ((t.st | 0) !== TOWER_STATE_BUILDING) continue; // 只消在建；st=3 已明确保留
    if (!isWanted(t.family)) continue;
    if (held[id]) continue; // 已由账本条目代表，不重复
    jobs.push({ key: null, towerId: id, marchId: '', family: t.family });
  }
  // 3) 逐条发起取消（1032 优先；未成形退回 904 撤建造行军）
  var n = 0;
  for (var c = 0; c < jobs.length; c++) {
    if (!aliveFn()) return n; // 收手即返：已确认成功的条目已逐条落盘（P8）
    var job = jobs[c];
    // 族冷却闸：同族上一条被拒后不连发（本引擎逐条置 cooldown 于被拒分支，既拦下拍重发也拦本拍同族后继条目）
    if (familyCooldown[job.family] && familyCooldown[job.family] > Date.now()) {
      log.debug(
        'cancel deferred (family cooldown). family=%s tower=%s',
        FAMILY_LABEL[job.family],
        job.towerId || '-',
      );
      continue;
    }
    var done = await cancelOneBuild(job);
    if (!done.ok) {
      if (done.sent && job.key != null && isMarchGoneRet(done.ret)) {
        // 904 打的是已不存在的行军（code=3 + world_130517「march is null」）：单兵已到家/被遣返，队列天然腾出，
        // 条目终结（与 recallPass 同口径）。绝不按退避重打（每拒游戏 UI 弹一次 toast），更不能挂到 BL-4 15min 超时——
        // 那 15 分钟里串行建塔名额一直被这条僵尸占着，后面的家族全被 defer（实证 23:36:48 之后 family=1(石油)/16(雷神)
        // 每拍 defer 到 23:51）。塔若真成形，会走本函数第二来源（活表 st=2 且家族勾选）在后续拍销毁，账本不是唯一依据。
        delete ledger[job.key];
        cancelRejectStreak[job.family] = 0;
        persistLedger();
        log.info(
          'cancel unnecessary (march gone, drop ledger). family=%s tower=%s marchId=%s code=%s msg=%s',
          FAMILY_LABEL[job.family],
          job.towerId || '-',
          job.marchId || '-',
          done.ret && done.ret.code,
          rejectHint(done.ret),
        );
        if (c < jobs.length - 1) await sleep(1000 * 2, signalFn());
        continue;
      }
      if (done.sent) {
        // 可预期业务拒（info）：保留账本条目 + 族冷却，下拍重试；不销位就不会丢跟踪（塔建成后的撤单兵靠它）
        var tries = (cancelRejectStreak[job.family] | 0) + 1;
        cancelRejectStreak[job.family] = tries;
        // 同一族反复撞同一拒时指数退避封顶（防“拆不掉的塔”把 1032 钉成高频长跑）
        familyCooldown[job.family] =
          Date.now() +
          Math.min(cfg.cancelRetryMs * (1 << Math.min(tries - 1, 9)), cfg.cancelRetryMaxMs);
        log.info(
          'cancel rejected (%s, retry after backoff). family=%s tower=%s marchId=%s code=%s msg=%s streak=%d',
          done.via,
          FAMILY_LABEL[job.family],
          job.towerId || '-',
          job.marchId || '-',
          done.ret && done.ret.code,
          rejectHint(done.ret),
          tries,
        );
      }
      if (c < jobs.length - 1) await sleep(1000 * 2, signalFn()); // pause 早醒由循环头 alive 闸兜住
      continue;
    }
    n++; // 只统计受理成功的（未发出/被拒已在上面分支continue）
    cancelRejectStreak[job.family] = 0;
    if (job.key != null) delete ledger[job.key]; // 活表残留的 st=2 条目交 1031/10182 自然清，不摸内存表
    persistLedger(); // P8：确认成功即落盘
    log.info(
      'cancel in-progress build (%s). family=%s tower=%s marchId=%s',
      done.via,
      FAMILY_LABEL[job.family],
      job.towerId || '-',
      job.marchId || '-',
    );
    if (c < jobs.length - 1) await sleep(1000 * 2, signalFn()); // pause 早醒由循环头 alive 闸兜住
  }
  return n;
}

/**
 * 取消被拒的服务器拒因 → 一行可读串（报文实证：code=0 时 1032 回执 data 为 '{}'，非零时 data 携带语言键裸串）。
 * 只走 l10n.net 译中，查不到回原文；空回执显式标出——免得到手日志只剩一个光秃秃的 code=3 而无拒因。
 * @param {object|null} ret net.Ret
 * @returns {string}
 */
function rejectHint(ret) {
  if (!ret) return '-';
  var raw =
    ret.reason != null && ret.reason !== ''
      ? String(ret.reason)
      : String(ret.data == null ? '' : ret.data).trim();
  if (!raw || raw === '{}') return '(empty payload)';
  var zh = l10n.net(raw);
  return zh && zh !== raw ? zh + '(' + raw + ')' : raw;
}

/**
 * 单条取消发起（cancelAllBuilds 的发包分派子步）：已有 towerId → 1032 TOWER_REMOVE；仅 marchId → 904 撤建造行军；
 * 两者皆空 → 不发包（由调用方直接销位）。同号在途（`net.isSending`）按「未发出」让路，不当业务拒。
 * @param {{towerId:string, marchId:string}} job 取消清单条目
 * @returns {Promise<{sent:boolean, ok:boolean, via:string, ret:object|null}>}
 */
async function cancelOneBuild(job) {
  if (job.towerId) {
    if (net.isSending(CMD_TOWER_REMOVE)) {
      log.debug('1032 already in flight, defer tower=%s to next pass', job.towerId);
      return { sent: false, ok: false, via: '1032', ret: null }; // 未发出≠业务拒：不销账本、不计成功
    }
    // 漏防修复：裸 await net.send 在投递失败/超时/回调异常时会 reject 打穿 cycle 异常路。
    // 对齐 906 路既定策略「发送异常＝本拍让路、下拍重试、不计业务拒」：sendGuarded 自愈为哨兵，threw 记号转 sent:false。
    var threw = false;
    var ret = await net.sendGuarded(
      CMD_TOWER_REMOVE,
      { id: String(job.towerId) },
      {
        gate: false,
        onError: function (err) {
          log.warn(
            '1032 send error, defer tower=%s to next pass. %s',
            job.towerId,
            err && err.message,
          );
          threw = true;
        },
      },
    );
    if (threw) return { sent: false, ok: false, via: '1032', ret: null }; // 未发出≠业务拒：不销账本、不计拒因冷却
    return { sent: true, ok: !!(ret && ret.ok), via: '1032', ret: ret };
  }
  if (job.marchId) {
    var r = await march.recall(job.marchId);
    return { sent: true, ok: !!(r && r.ok), via: '904', ret: r };
  }
  return { sent: false, ok: false, via: '-', ret: null };
}

// ── 周期主体 ─────────────────────────────────────────────────────────
/**
 * 一拍：场景闸 → 1031 刷新 → 账本校正 → 建成撤回 → 家族规划 → 逐家族补建。
 * @returns {Promise<number>} 下一次睡眠毫秒（<=0 立即再跑）
 */
async function cyclePass() {
  lastWantsSlot = false; // 每拍重算：本拍是否「有可派建家族、但名额未到手」（供 bounty-farm 让路）
  slotStarved = false; // 步骤④：名额紧俏标记，dispatchBuild 置位、此处复位
  kvkScanArmed = false; // ⑦：KVK 铺窗轮转标记，searchKvkBuildPoint 置位、此处复位
  // 换图边沿（宿主 index 已踢醒本周期）：切图时游戏会销毁本人在各地图上建的塔（见文件头 ⑧），
  //   且切图前要求无在外行军——活表必须立刻按新图重拉，否则「查无此塔→摘账」自愈与整批补建
  //   都要等旧表过期（实证睡到塔到期最坏 6h）。
  if (kvk) {
    var onKvk = kvk.onMap();
    if (lastKvkMap !== null && lastKvkMap !== onKvk) {
      towersLoadedAt = 0;
      // 1083 分图：换图边沿整份作废领地缓存与 KVK 选地质料（旧图多边形在新图毫无意义）
      terr = null;
      terrDirty = false;
      terrForceFull = false;
      greyWarned = false;
      kvkScan = null;
      kvkScanBuiltAt = 0;
      kvkPool = {};
      kvkGreyWins = {};
      kvk053Hits = {};
    }
    lastKvkMap = onKvk;
  }
  // 时段/启用闸（宿主 autoFarm 的「下田时段」）：子功能关闭、或时段生效且当前不在时段内 → 不新建，
  // 并把所有在建塔（st=2）逐座 1032 取消；**已建成（st=3）塔显式跳过**，保留给联盟采集。
  var allowed = MCFG.enabled && (!gate.active() || gate.isIn());
  if (!allowed) {
    // P3：先拉权威 1031（纯只读发包）再做取消判定——towers 空时 claimTowerId 恒失败，
    // 已成形塔会被错退到 904（实证对建造行军的 904 常被服务器拒），且账本外的 st=2 塔会漏消。
    // P11：且**只在 1031 成功落地的那一拍才允许取消**——刚进入游戏/网络抖动时 towers 是空表或旧表，
    // 此时按跨会话账本盲发 1032，会把服务器侧早已拆掉的僵尸条目当在建反复重发（实证被拒 code=3 刷屏）。
    var auth = await refreshTowers();
    if (!aliveFn()) return 0;
    if (!auth) {
      log.debug('cancel deferred (authoritative 1031 not landed yet).');
      return cfg.towerRetryMs;
    }
    var cancelled = await cancelAllBuilds(gameData.serverTime() | 0);
    if (!aliveFn()) return 0;
    // 仍有在建未消成（被拒/同号在途）→ 短间隔复查，别睡过整个窗口；
    // 已排空且仍启用但时段外 → 睡向下个时段起点（到点自动恢复建塔）；纯停用 → idle 兜底
    if (cancelled > 0 || Object.keys(ledger).length > 0) {
      return Math.max(cfg.windowSleepMinMs, Math.min(cfg.buildPollMs, cfg.towerRetryMs));
    }
    if (MCFG.enabled && gate.active() && !gate.isIn()) {
      var resume = gate.msToStart();
      if (resume > 0) return Math.max(cfg.windowSleepMinMs, Math.min(resume, cfg.windowSleepMaxMs));
    }
    return cfg.idleScanMs;
  }
  if (!MCFG.families.length) return cfg.idleScanMs;
  // BL-2 R1：机械大师职业闸门。软符号缺失或所选家族均无职业读数 → 整轮不派建（非机械大师/未同步），按 idle 睡。
  if (!checkCap('buffValue')) {
    log.warn('profession buff symbol unavailable (R1), mechBuild idle.');
    return cfg.idleScanMs;
  }
  var profSeen = false;
  for (var pf = 0; pf < MCFG.families.length; pf++) {
    if (gameData.buffValueById(BUFF_ID_BY_FAMILY[MCFG.families[pf]])) {
      profSeen = true;
      break;
    }
  }
  if (!profSeen) {
    // 循环态（没机械大师职业 buff 就一直建不了）：按日志规范走 debug，不占 info——面板每改一次勾选都会起一轮，info 会刷屏
    log.debug('no mech-master profession buff for selected families (R1), idle.');
    return cfg.idleScanMs;
  }
  var home = gameData.myWorldPos();
  if (!home) {
    log.debug('no world position (not in world scene), skip pass');
    return cfg.idleScanMs;
  }
  var refreshed = await refreshTowersIfDue();
  if (!aliveFn()) return 0;
  if (!refreshed && !towersLoaded) return cfg.towerRetryMs; // 权威列表还没建立：不派建，防家族唯一性误判
  var serverSec = gameData.serverTime() | 0;
  reconcileLedger(serverSec);
  var inflightBefore = Object.keys(ledger).length; // 撤回前的在飞建造数：串行建造的「腾位拍」判据
  var recallDelay = await recallPass(serverSec);
  if (!aliveFn()) return 0;
  // 串行建造闸（2026-11-21 用户口径「只用 1 个队列建」）：任一在飞建造未收尾（账本非空）就不派新单，
  // 全引擎同时最多占 1 个行军队列；904 受理即转返程（march.isOccupying 口径 RETURNING 不占位）腾出名额，
  // 本拍账本排空即可接续派下一族；跨会话遗留的多条账本也由此逐拍串行排空后才开始新派建。
  var hasInflight = Object.keys(ledger).length > 0;
  var recallFreed = inflightBefore > 0 && !hasInflight;

  var list = [];
  for (var id in towers) {
    if (Object.prototype.hasOwnProperty.call(towers, id)) list.push(towers[id]);
  }
  var plan = planFamilies(list, MCFG.families, ledger);
  var now = Date.now();
  var expiring = nextExpiryDelayMs(list, serverSec);
  // 共享名额的「本轮想要名额」判据（bounty-farm 让路用）：无在飞建造（有则 busy() 已表达）、
  // 存在未覆盖家族、且该族过职业 bid 闸 / 等级闸 / 冷却闸——与 dispatchBuild 本地闸同口径。
  var wantSlot = false;
  if (!hasInflight) {
    var lvThr = Number(gameConf.dataConfig(BUILD_LEVEL_CFG_ID)) || 0;
    if (!(lvThr && (gameData.level() | 0) < lvThr)) {
      for (var wf = 0; wf < FAMILIES.length; wf++) {
        var wfam = FAMILIES[wf];
        var wp = plan[wfam];
        if (!wp || wp.covered) continue;
        if (familyCooldown[wfam] && familyCooldown[wfam] > now) continue;
        if (!buildBidFor(wfam)) continue;
        wantSlot = true;
        break;
      }
    }
  }
  // 有塔被本地钟判到期（延迟压到下限）却仍在活表：快照可能陈旧，作废 1031 TTL，
  // 下一拍强制重拉权威表确认塔是否已消失——补建只认「塔真没了」，不抢跑（服务器一族一座）
  if (expiring > 0 && expiring <= cfg.minExpiryDelayMs) towersLoadedAt = 0;
  var dispatched = 0;
  // 派单轮转（从上一单的下一族起）：单拍只发 1 发 1033，若恒按 FAMILIES 定序取第一个未覆盖族，
  // 一旦第一族反复派失败（派单被受理但塔没成形 → 到达后 2min 即摘账重派），后面家族会被无限饿死
  // （实证 20261230：粮食连占名额，family=1(石油) 全天 0 派单）。轮转保证各族轮流拿到这唯一的名额。
  for (var i = 0; i < FAMILIES.length; i++) {
    var f = FAMILIES[(dispatchCursor + i) % FAMILIES.length];
    var p = plan[f];
    if (!p) continue;
    if (p.covered) {
      log.debug('family=%d(%s) covered: %s', f, FAMILY_LABEL[f], p.reason);
      continue;
    }
    if (dispatched) continue; // 单拍最多 1 发 1033
    if (hasInflight) {
      // 串行建造：在飞建造未撤回前不派任何新单（一次只占 1 个行军队列），等 recallPass 清账本后下一拍再排
      log.debug(
        'serial build: %d build(s) in flight, defer family=%d(%s)',
        Object.keys(ledger).length,
        f,
        FAMILY_LABEL[f],
      );
      continue;
    }
    if (familyCooldown[f] && familyCooldown[f] > now) {
      log.debug(
        'family=%d(%s) in cooldown until %s',
        f,
        FAMILY_LABEL[f],
        new Date(familyCooldown[f]).toLocaleTimeString(),
      );
      continue;
    }
    var r = await dispatchBuild(f);
    if (!aliveFn()) return 0;
    if (r === 'built') {
      dispatched++;
      dispatchCursor = (FAMILIES.indexOf(f) + 1) % FAMILIES.length; // 下一单从下一族开始找（见上「派单轮转」）
    }
    // BL-3：noop/blocked/rejected 一律 continue 试下一家族（单拍 1 发 1033 由 dispatched 闸保证），不 break 放弃后续家族。
  }
  // 共享名额对外表达：本拍已发出 1033 则由 busy() 覆盖（名额已被自己占住）；全被本地闸挡回时仍为真，
  // 让 bounty-farm 看到「机械田还等着名额」并让路。
  lastWantsSlot = wantSlot && dispatched === 0;
  // 睡眠 = min(撤回复查, 到期补建, 派建后立即重排, 串行腾位衔接, idle 兜底)；连续被拒退避翻倍
  var delay = cfg.idleScanMs;
  if (dispatched) delay = Math.min(delay, 1000 * 10);
  if (recallDelay > 0) delay = Math.min(delay, recallDelay);
  if (expiring > 0) delay = Math.min(delay, expiring);
  if (recallFreed && !dispatched) delay = Math.min(delay, 1000 * 10); // 本拍腾位但没排上下一单（同号在途/名额未刷新/族冷却）：短间隔尽快补排
  if (!dispatched && !hasInflight && expiring <= 0 && !recallFreed) delay = cfg.idleScanMs;
  // 步骤④：想派建但行军队列满 → 60s 短重试（队列一腾出来就补排，不睡满 300s idle）
  if (!dispatched && slotStarved) delay = Math.min(delay, cfg.slotRetryMs);
  // ⑦：KVK 铺窗仍在轮转（本拍扫了一窗还没凑出可派点）→ 快醒继续逐窗旋转
  if (!dispatched && kvkScanArmed) delay = Math.min(delay, cfg.kvkScanTickMs);
  // ⑧：领地前置未就绪（开页头几拍盟 id/服号还没同步，1083 根本发不出去）→ 30s 复查，别睡满 5min idle
  if (!dispatched && terrNotReady) delay = Math.min(delay, cfg.towerRetryMs);
  if (rejectStreak >= cfg.rejectStreakBackoff) delay = Math.min(delay * 2, cfg.idleScanMs * 4);
  return Math.max(0, Math.floor(delay));
}

/**
 * 最近的「塔到期补建」唤醒时刻（毫秒）：排在**真实到期时刻**（不提前——旧塔没消失前派单必被拒
 * build_122094）。已到期（left=0）返回下限间隔尽快复查；寿命查不到的塔不参与择时。
 * @param {Array<object>} list 活表塔数组
 * @param {number} serverSec 服务器当前时刻（秒）
 * @returns {number} 0=没有需要盯的到期塔
 */
function nextExpiryDelayMs(list, serverSec) {
  var best = -1; // -1=没有需要盯的到期塔；>=0=最近剩余寿命（秒）
  for (var i = 0; i < list.length; i++) {
    var t = list[i];
    if ((t.st | 0) !== TOWER_STATE_COMPLETE) continue;
    if (!isWanted(t.family)) continue;
    var left = remainingLifeSec(t, serverSec);
    if (left == null) continue;
    if (best < 0 || left < best) best = left;
  }
  if (best < 0) return 0;
  return Math.max(cfg.minExpiryDelayMs, best * 1000);
}

/**
 * 面板家族多选 → 合法家族白名单裁剪去重（单一归一入口，由宿主 autoFarm 的 toModuleCfg 调用）。
 * @param {Array<number|string>} raw 面板原始家族数组
 * @returns {number[]} 裁剪后的家族码数组（只保留 FAMILIES 内、去重）
 */
export function normalizeMechFamilies(raw) {
  var fams = Array.isArray(raw) ? raw : [];
  var picked = [];
  for (var i = 0; i < fams.length; i++) {
    var f = fams[i] | 0;
    if (FAMILIES.indexOf(f) >= 0 && picked.indexOf(f) < 0) picked.push(f);
  }
  return picked;
}

/**
 * 家族是否被面板勾选。
 * @param {number} family 家族码
 * @returns {boolean}
 */
function isWanted(family) {
  return MCFG.families.indexOf(family) >= 0;
}

/** @type {{kick: function(), pending: boolean, wakeAt: number, inFlight: boolean}} 建造调和循环 */
const cycle = createCycle({
  log: log,
  alive: aliveFn,
  run: cycleRun,
  fallback: cfg.idleScanMs,
});

/**
 * 统一 kick 出口：起一轮前打一行 debug 交代触发缘由与「被掐掉的排程」（与宿主 autoFarm 同口径）。
 * 本引擎的 10182 唤醒不设去抖，「说好睡 300s 却每秒一轮」只能靠缘由看是不是推送在风暴。
 * @param {string} why 触发缘由（进日志）
 */
function kick(why) {
  var wakeIn = cycle.wakeAt ? Math.round((cycle.wakeAt - Date.now()) / 1000) : 0;
  log.debug(
    'kick: %s (%s).',
    why,
    cycle.inFlight
      ? 'in flight → pending'
      : wakeIn
        ? 'cutting sleep ' + wakeIn + 's'
        : 'no sleep armed',
  );
  cycle.kick();
}

/** @returns {Promise<number>} 循环入口（MA-3：在飞期间的触发靠返回 0 补扫） */
function cycleRun() {
  return cyclePass().then(function (delay) {
    // MA-3：本轮在飞期间若有新触发（cycle.pending），返回 0 让驱动器立即补扫，契约见 core/cycle.js L10。
    return cycle.pending ? 0 : delay;
  });
}

/**
 * 安装（宿主 autoFarm 在 install 中调用）：注入网络底座、运行态探针 alive、宿主取消信号取值器、下田时段闸 gate，
 * 以及共享名额对端探针 peer.busy（= bountyFarm.busy，机械田优先的互斥判据）。
 * 缺 net 即失败（不激活）；alive/gate 缺失时回退默认（恒不在场 / 全天在窗）。
 * @param {{net:object, alive:function():boolean, signal?:function():(AbortSignal|null), gate?:{active:Function,isIn:Function,msToStart:Function}, peer?:{busy:function():boolean}, kvk?:{onMap:function():boolean,pass:Function,claims:object}}} o
 * @returns {boolean}
 */
function install(o) {
  if (installed) return true;
  if (!o || !o.net) {
    log.warn('install failed. missing=net');
    return false;
  }
  net = o.net;
  if (typeof o.alive === 'function') gateAlive = o.alive;
  if (typeof o.signal === 'function') signalFn = o.signal;
  if (o.gate) {
    if (typeof o.gate.active === 'function') gate.active = o.gate.active;
    if (typeof o.gate.isIn === 'function') gate.isIn = o.gate.isIn;
    if (typeof o.gate.msToStart === 'function') gate.msToStart = o.gate.msToStart;
  }
  if (o.peer && typeof o.peer.busy === 'function') peerBusy = o.peer.busy; // 共享名额对端（bounty-farm）busy 探针
  if (o.kvk) kvk = o.kvk; // KVK 闸组合（1463 连通 + neutralClaims 去重，宿主 index kvkHost）
  installed = true;
  log.info('installed.');
  return true;
}

/**
 * 配置灌入（宿主 autoFarm 在 configure 中转发）：取 toModuleCfg 产物里的 mechBuildEnabled/mechBuildFamilies；
 * 运行中即时唤醒让新配置生效。取消在建**只在引擎仍运行时发生**（宿主整卡关掉的停用路径 cycle 已停摆，不保证取消）。
 * @param {object} partial 宿主转发的已归一配置
 * @returns {object} MCFG
 */
function configure(partial) {
  if (!partial) return MCFG;
  // partial 是宿主 toModuleCfg 产物：mechBuildEnabled(bool)、mechBuildFamilies(已归一家族码数组)
  MCFG = {
    enabled: !!partial.mechBuildEnabled,
    families: Array.isArray(partial.mechBuildFamilies) ? partial.mechBuildFamilies.slice() : [],
  };
  if (installed && aliveFn()) kick('configure (host panel push)');
  return MCFG;
}

/**
 * 运行（宿主 autoFarm 在 run 中调用）：复位全部内存态 → 挂 10182/10452 推送 → 读回账本后点火。
 * 复用宿主 ctx：ctx.on.push 的退订由 reactor 在宿主 pause 时统一摘除（本引擎不自记 off）。
 * @param {object} ctx 宿主 autoFarm 的 reactor 上下文
 */
function run(ctx) {
  towers = {};
  towersLoaded = false;
  towersInflight = null;
  towersLoadedAt = 0;
  capturing = false;
  pushedDuring = {};
  ledger = {};
  ledgerLoaded = false;
  ledgerLoading = null;
  familyCooldown = {};
  cancelRejectStreak = {};
  pointBlacklist = {};
  rejectStreak = 0;
  searchLevel = {};
  rejectByPoint = {};
  lastPushWakeAt = 0;
  lastKvkMap = kvk ? kvk.onMap() : null; // 起跑即对齐当前图档：run 本身不算「换图边沿」，不脏活表 TTL
  terr = null;
  terrInflight = null;
  terrDirty = false;
  terrForceFull = false;
  greyWarned = false;
  terrNotReady = false;
  kvkScan = null;
  kvkScanBuiltAt = 0;
  kvkPool = {};
  kvkGreyWins = {};
  kvk053Hits = {};
  slotStarved = false;
  kvkScanArmed = false;
  ctx.on.push(CMD_PUSH_TOWER, onTowerPushEvent);
  ctx.on.push(CMD_PUSH_ALLIANCE_RECORD, onAllianceRecordPush);
  ctx.on.push(PUSH_TERRITORY_INFO, onTerritoryPush);
  log.info(
    'started (enabled=%s, families=%s).',
    MCFG.enabled ? 'on' : 'off',
    MCFG.families.join('/') || 'none',
  );
  loadLedger().then(function () {
    if (!aliveFn()) return;
    kick('run (ledger restored)');
  });
}

/**
 * 10182 推送处理：命中本人塔即并入活表并唤醒（建成/开工状态跃迁是撤回时机的唯一即时来源）。
 * @param {object} ev net 推送事件
 */
function onTowerPushEvent(ev) {
  if (!aliveFn()) return;
  if (onTowerPush(ev)) kick('10182 tower push (own tower)');
}

/**
 * 10452 推送载荷 → 记录数组（容错外层结构：数组 / {ret:[]} / {record:{}} / 单条记录）。
 * @param {object} ev net 推送事件
 * @returns {Array<object>}
 */
function pushRecords(ev) {
  var d = ev && ev.data;
  if (!d) return [];
  if (Array.isArray(d)) return d;
  if (Array.isArray(d.ret)) return d.ret;
  if (d.record && typeof d.record === 'object') return [d.record];
  return [d];
}

/**
 * 10452 联盟记录增量推送：只当「设施可能变了」的信号，触发权威 1031 重拉。
 * 10452 是整条联盟记录流（联盟科技/烟花/入盟等高频记录也走它，实录 spec 25/35/40/58），
 * 故先按内容闸只留「提到机械设施」的记录（tower.isFacilityRecord）——无关记录到场不重拉不唤醒
 * （本人塔状态跃迁由 10182 即时推送，漏推由 towerRefreshMs 兜底）；命中记录再按 pushWakeMinGapMs
 * 合并突发（TTL 作废只在真要唤醒时做，被合并掉的推送由 towerRefreshMs 与 10182 接住）。
 * @param {object} ev net 推送事件
 */
function onAllianceRecordPush(ev) {
  if (!aliveFn()) return;
  var recs = pushRecords(ev);
  var hit = false;
  for (var i = 0; i < recs.length; i++) {
    if (tower.isFacilityRecord(recs[i])) {
      hit = true;
      break;
    }
  }
  if (!hit) return;
  var wall = Date.now();
  if (wall - lastPushWakeAt < cfg.pushWakeMinGapMs) return;
  lastPushWakeAt = wall;
  towersLoadedAt = 0; // 作废 TTL，让本拍真正重打 1031
  kick('10452 facility record push');
}

/**
 * 10020 领地推送处理：只当「联盟领地可能变了」的唤醒信号——载荷是视口相关的局部方块，不作数据源；
 * 置脏后由下拍 refreshTerritory 越节流走 1083 增量拿权威差集。kick 按 pushWakeMinGapMs 合并突发
 * （脏标记本身不受合并影响，被合并掉的推送由 terrPollMs 轮询接住）。
 * @param {object} _ev net 推送事件（不解读内容）
 */
function onTerritoryPush(_ev) {
  if (!aliveFn()) return;
  terrDirty = true;
  var wall = Date.now();
  if (wall - lastPushWakeAt < cfg.pushWakeMinGapMs) return;
  lastPushWakeAt = wall;
  kick('10020 territory push');
}

/**
 * 暂停钩子：cycle 靠 alive 自然停摆；本引擎无自建定时器/队列需收（推送订阅由 reactor 摘宿主 ctx.on 时统一清）。
 * @param {object} _ctx reactor 上下文
 */
function pause(_ctx) {
  lastPushWakeAt = 0;
  terrInflight = null; // 在飞 1083 落地前不再被复用为「等待目标」（缓存本体保留，resume 首拍按节流续拉）
}

/**
 * 面板「建造家族」选项（供宿主 autoFarm 的面板字段取用）。
 * @returns {Array<{value:number,label:string}>}
 */
export function familyOptions() {
  var out = [];
  for (var i = 0; i < FAMILIES.length; i++) {
    var f = FAMILIES[i];
    out.push({ value: f, label: FAMILY_LABEL[f] });
  }
  return out;
}

/**
 * 是否占着共享出征名额：自有建造账本非空 或 派建意图（dispatching）在飞。
 * 供宿主人 bounty-farm 的 peer.busy()，与 wantsSlot() 一起构成 bounty 的让路判据。
 * @returns {boolean}
 */
export function busy() {
  return Object.keys(ledger).length > 0 || dispatching;
}

/**
 * 本轮是否「有可派建家族、但名额未到手」（在飞建造不算）：bounty-farm 见真即让路 / 本轮不派。
 * @returns {boolean}
 */
export function wantsSlot() {
  return lastWantsSlot;
}

/** 供宿主 autoFarm 转发的子引擎生命周期接口（共用 autoFarm 的 reactor ctx 与 alive 门控，自带一个 cycle） */
export const mechBuild = { install, configure, run, pause, busy, wantsSlot, kick };
