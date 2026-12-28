# feat · 采集编队解锁（`gatherPreset`）

> 代码：`extension/src/feats/player/gather-preset/index.js` · ACL：`extension/src/core/acl/gather-preset.js` · 面板：无（默认启用，不占设置界面）· 形态：原型 getter 补丁 + 保存旁路（无网络收发）

把「战争大厅 → 编队 → 采集页签」从军级 10 门控中在**客户端侧**解锁，并让保存动作落到**本机扩展存储**——
服务器对军10 以下账号的采集编队保存直接返回「等级不足」，客户端无法绕过，故本 feat 采用**本地托管**：
游戏原生 UI 照常编辑，数据不进服务器、存本机，登录/启停时回放。

---

## 1. 取证结论（真机探针 chain 2026-12-13，tools/warhall-preset-probe1~5 / exp7）

| 层 | 判据（源码逐字） | 结论 |
| --- | --- | --- |
| 页签显隐 | `PresetMarchNode.UpdateView`：`c.default.instance.gatherPresetMarchOpen ? tabNode.active=true : false` | 唯一判据是该 getter |
| 门控值 | `PresetMarchController` 原型 getter `gatherPresetMarchOpen`、`gatherPresetMarchBattleOpen`（无 setter）；实测军4 → false，军10 → true；配套 `gatherPresetOpenVipLv`=10、`_gatherConfig`=`["10","8","1"]` | 页签只读 `gatherPresetMarchOpen`；`gatherPresetMarchBattleOpen` 原生口径 = `gatherPresetMarchOpen && useGatherMarch`，**不补丁**（否则开关关着时资源点攻击弹窗仍会选采集预设） |
| 槽位锁定 | `PresetMarchItem.UpdateItem`：`UserData.Level < getPresetMarchOpenLevel(e) && type===DEFEAULT \|\| e >= list.length` | **采集槽只看 `list.length`**；列表为空（低军级服务器从不下发）→ 全锁；「指挥官等级XX级解锁」文案借自战斗口径，是假象 |
| 设置按钮 | `UpdateBtnState(true,n)` → `BtnSetting.active=!BattleModel` | 槽位走非锁定分支即出按钮 |
| 保存协议 | `requestSavePresetMarchData`：`type===GATHER → RequestId.SaveGatherPreMarch`；客户端代码**无任何军级判断** | 服务端裁决 |
| 服务端实测 | 军4 账号 v7 实验：UI 全通（页签/8 槽/设置/出征面板/保存按钮），点保存 → 提示**「等级不足」** | **服务端硬拒，客户端不可绕** |
| 数据形状 | `_gatherPresetMarchData` = `{_MarchList:[], _formationList:[0,0,0,0], _formationV2List:[0,0,0,0]}`；条目 getter `Armys/HeroIds/extraArmy` + 下划线私有名 | 注入最小空槽即可让 UI 出编辑入口 |
| 槽位数 | `getPresetMarchCount(GATHER)`（配置驱动；真机实测 8） | 注入数量读原生方法，缺失回退 8 |

## 2. 方案与实现

启用后（`reactor` 门控：base/world 两地图，不声明 kinds 即各图通用，`offInCombat:false` 战斗模式不受影响，秘境 pab 由框架隔离规则自动拦下）：

0. **原生门控退位**（`ensureHosting` → `gatherPreset.nativeOpen()`，2026-12-28 事故修复）：
   门卫每轮先读**不经补丁**的原生门控真值（原型原始 getter，被 `open()` 补丁后从登记表取原描述符再调；
   判据不可读 fail-safe 返回 true）。军级≥10 的账号服务器本就托管采集编队，本地托管无收益、纯风险
   （曾把 VIP10 账号的服务器编队覆盖成空槽并被原生保存通道回传），整组退位：不打补丁、不拦截、不回放，
   只留巡检观察（换号/门控回落可自动恢复托管）。
1. **页签解锁**（`gatherPreset.open()`）：只把原型 getter `gatherPresetMarchOpen` 补丁为恒 `true`
   （保存原描述符，`pause` 对称还原；已打补丁幂等跳过，游戏模块重载后 getter 复原由巡检自愈重打）。
   `gatherPresetMarchBattleOpen` 保持游戏原生语义（`open && useGatherMarch`），避免影响资源点攻击的预设选择。
   **拦截器实例身份自检**：保存/开关/图标三个拦截挂在实例方法上，控制器重建（换线/重连）后旧句柄失联，
   巡检每轮核对 wrapper 标记还在当前实例上，失联即重装（旧版 `if (restore) return` 会永久裸奔）。
2. **槽位补齐**（`gatherPreset.inject()`）：`_MarchList` 补空槽位至原生 `getPresetMarchCount(GATHER)`
   （缺失回退 8），`_formationList/_formationV2List` 同步补齐。
   空槽形状 = `{icon:0, _Armys:[], _HeroIds:[], _extraArmy:[]}` + 三个只读 getter（`Armys/HeroIds/extraArmy`）。
3. **保存旁路**（`gatherPreset.interceptSave()`）：包实例方法 `requestSavePresetMarchData`，
   `type===1` 时不发服务器、把请求体 `{index,armyInfo,heroIds,formation,formationV2,…}` 交 feat；
   其余 type 原样透传。feat 侧：
   - 与原生同口径校验：`armyInfo` 中无 `armyId>0` 时只 `ui.toast(march_queue_presets_007)`，不落盘、不关面板；
   - 请求体按 `index` 并入本地 `slots` 数组 → `storage.data.set('gatherPreset.local', {slots, savedAt, useGather})`
     （UID 命名空间内；合并写，保存编队不清除 `useGather` 等首选项）；
   - 请求体经 ACL `slotFromStored` 投影回 `_MarchList[index]`（`armyInfo→Armys`、剔 `armyId=0`、补位对象
     `{armyId,armyNum}` 转 `[{ArmyId,Pos:REPLENISH_POS_ID(30),Num,heroCap:0}]`）；
   - `formation/formationV2` 同时写回 `_formationList/_formationV2List`（battle.js `readPreset` 与游戏
     `getFormationByIndex/getFormationV2ByIndex` 同源）；
   - 复刻保存成功表现：`ui.toast('编队已保存（仅本机扩展，不上服务器）')` + 调用游戏原第 4 参回调（关面板）。
     不沿用游戏原生成功文案 `march_queue_presets_012`——那句话语义是「已保存到服务器」，对本地托管是误导。
3b. **「采集队列出征时开启」开关旁路**（`gatherPreset.interceptUseGather()`）：原实现发
   `USE_EXTEND_PRE_MARCH` pbv2，低军级服务器回「数据错误」（实测）；旁路后只本地写 `useGatherMarch`
   并触发游戏回调，值持久化、登录回放。
3c. **编队类型图标旁路**（`gatherPreset.interceptIcon()`）：签名实证（tools/warhall-icon-probe.devtools.js
   v8 探针）`requestSavePreMarchIcon(type,index,icon)` 三个**字符串**实参；`type==="1"`（采集）时服务器回
   `param error`，旁路为本地写 `slot.icon` + 持久化 + 刷新面板；其他 type 原样透传（战斗编队图标保存不受影响）。
4. **回放（按索引合并，绝不截断）**：`run` 启动时与每次保存后 `applyLocalToGame()`——本地 slots 经
   `applyLocal` **只覆盖本地确实托管（非 null）的槽位**，null 槽位保留游戏侧现值（服务器下发的编队不得被
   本地更短的表整表替换——旧版 `length=0` 重建曾把 VIP10 账号服务器编队清成空槽）；列表长度只增不减。
   槽位形状/补位转换统一走 `slotFromStored`，`formation/formationV2` 同步写回阵型两表；
   机甲条目按 ARMY 表 `mecha_id` 反推 `isMecha/mechaId`（与游戏 `PresetMarchData.PreMarch.UpdateData`
   同口径——保存请求体只有 `{pos,armyId,num,heroCap}`；缺失时 `PresetMarchItem.InitHeroAndArmys`
   会按普通兵查持有量（机甲恒 0）而把整槽机甲静默丢弃）；
   托管开始前先记**服务器原表快照**（`pristine`：槽位数组浅引用 + 阵型两表），pause/退位时**先还原原表再还原
   拦截**（顺序不能反：拦截还原后原生保存通道即开，内存若仍是本地空槽表，一次保存就把空表传上服务器）；
   服务器推送（`PushPresetMarchData`）造成指纹漂移时，先更新快照再重放托管数据（快照始终跟服务器最新值）。
   巡检按「槽位内容 + 阵型表」指纹检测漂移：服务器推送（`PushPresetMarchData → updatePresetMarchData`
   整体重置列表）或面板重建后自动重放本地托管数据与 `useGather`（回放后同步刷新指纹，避免自我循环）。
5. **面板刷新**：巡检（5s）扫描 Home 场景树找 `PresetMarchNode`（`cc.js.getClassName` 口径），
   面板指纹（`槽位数|每槽兵/英雄摘要|tabNode.active|_presetType`）变化才调 `UpdateView()`——游戏 `UpdateView` 内含 BI 打点
   （`postBI('common_open_panel')`），不可每轮盲调。

## 3. API 契约（ACL `gatherPreset`）

```js
gatherPreset.controller()      // PresetMarchController 单例 | null
gatherPreset.isOpen()          // boolean：页签门控当前态
gatherPreset.open()            // {ok, patched[], restore()} | {ok:false, reason}；只补 gatherPresetMarchOpen
gatherPreset.data()            // _gatherPresetMarchData | null
gatherPreset.slotCount()       // 原生 getPresetMarchCount(GATHER)，缺失回退 8
gatherPreset.inject()          // {ok, injected, len}：补齐空槽 + 阵型两表（幂等）
gatherPreset.snapshot()        // [{idx, armys, heroes, empty}]
gatherPreset.slotFromStored(s) // 保存体 → 槽位（Armys/HeroIds/extraArmy getter，补位转 Pos=30 数组）
gatherPreset.formations()      // [[formation, formationV2], …]（只读快照）
gatherPreset.setFormation(i, f, f2) // 写回阵型两表
gatherPreset.interceptSave(cb) // cb(type, body, panelItem, closeCb)；{ok, restore()}
gatherPreset.interceptUseGather(cb) // cb(use)；开关本地生效；{ok, restore()}
gatherPreset.isUseGather()         // boolean
gatherPreset.setUseGather(v)        // 本地直写开关（登录回放）
gatherPreset.interceptIcon(cb)      // cb(index, icon)；图标保存旁路（type="1"）；{ok, restore()}
gatherPreset.setSlotIcon(index, icon) // 本地直写槽位图标
gatherPreset.nativeOpen()     // boolean：原生门控真值（军级≥10 判据，不经补丁；判据不可读 fail-safe 为 true）
gatherPreset.applyLocal(list) // 按索引合并托管槽位（null 槽位不动，列表只增不减）
gatherPreset.applyServer(l, f) // 整表还原服务器原表快照（pause/退位用；含阵型两表）
gatherPreset.PRESET_TYPE_GATHER // 1
gatherPreset.GATHER_SLOT_COUNT  // 8（兜底）
```

拦截器重复装（`already:true`）时同样返回 `restore()`，可卸回包装前的原方法——pause 与热重载自愈都靠它。

## 4. 数据边界与告知（不隐瞒）

- 本地托管的编队**只存在于当前浏览器配置里这份扩展的 UID 存储**：换设备、清扩展数据、换号（UID 变化）即丢失；
- **不是服务器真实编队**：游戏内其它设备/其它端看不到；「采集队列出征时开启」开关（`USE_EXTEND_PRE_MARCH`）
  同样被旁路为本地生效（见 3b），服务器侧状态不会同步；
- 采集出征（902）不依赖服务器预设系统——auto-farm 等 feat 读预设号 9~16 时读到的就是本地托管数据，
  派兵能力完整；派兵本身仍受军方名额（`myMarchNumMAX`）约束，不因本 feat 改变。

## 5. 已知限制

- 保存成功后的「关面板」依赖游戏原回调（拦截前方法的第 4 参）；若游戏改版把 CloseUI 移出回调，面板将停留原地（数据仍已保存）；
- 游戏侧「更换/替换编队」弹确认框（`onReplaceClick`）走 `ShowView` 后回调 `onSaveClick`，链路同保存，无需单独适配；
- 本地存储只对「托管槽位」是真源：巡检发现游戏数据指纹（槽位内容 + 阵型表）漂移即按索引合并重放——
  服务器 `PushPresetMarchData` 重置、面板重建会被纠正回本地值，但**未托管槽位与列表长度不动**；
  要改编队须走面板保存（本 feat 旁路）；军级≥10 的账号整个托管体系退位，服务器数据权威；
- 若游戏某版本改掉 `PresetMarchNode` 类名或 `requestSavePresetMarchData` 方法名，补丁会静默降级
  （`gatherPreset.controller()===null` → install 失败；`save-method-missing` → 仅 warn），需用 `tools/warhall-preset-probe*.devtools.js` 重新取证。

## 6. 调试面

- 默认启用、无面板入口（`core/menu.js` 不登记）；旧档被关掉的配置由 `migrate`（版本 2）强制拉起；
- 控制台：`pocketcc.gameApi.gatherPreset.snapshot()` 看槽位实况；`isOpen()` 复核门控；
- 日志 tag `[POCKETCC://GATHER-PRESET]`（保存/回放/补丁生命周期）与 `[POCKETCC://GAMEAPI]`（ACL 层注入/补丁）。
