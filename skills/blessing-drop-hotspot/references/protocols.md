# 协议与口径参考

录制为 NDJSON，每行 `{ts, cmd, dir, data}`：`ts` 是录制端接收毫秒时间戳；`dir` 为 `push` / `resp` / `req`。默认录制目录 `C:\opt\pocketcc-dashcam\store\rec\<uid>\dashcam-rec-<yyyymmdd>*.ndjson`，只读分析。

## 1. 泰坦祝福（kind=titan）

| 协议 | 说明 |
|---|---|
| `13226 PUSH_TITAN_BLESSING_GIFT` | 发箱推送：`data` 可为 JSON 字符串，含 `x, y, uid, playerInfo`（JSON 字符串，`username` 为送礼玩家名）、`endTime`；无 uuid。每次推送计一条落点；同坐标新箱由 `endTime` 变化区分。 |
| `13227` | 本人领取到账（`reward + uuid`，无坐标）。 |
| `13228` | 箱消失（`uuid`，无坐标；被领走/到期都会推）。 |
| `9595` | 兜底查箱，应答 `{serverId, x, y}`，无归属、无 endTime。 |
| `5426 HERO_EQUIP_WISH_OPEN_WISH_BOX` | 开祝福宝箱请求；录制里只有本机请求，构建脚本只统计 `dir=req` 次数用于脚注，不推断开箱结果。 |
| `10919 CHAT_INFO_LIST`（push） | 盟聊推送：`data.infos[]`，`content` 编码见下；仅泰坦模式解析。 |

### 10919 盟聊 content 编码

`content` 形如 `\x1e<模板名>\x1e<参数1>\x1f<参数2>...`：

- `equip_wish_42`：发箱卡片 `{玩家名}|{服}|{x}|{y}`，与 13226 一一对应，可用于交叉核对（构建脚本不单独统计）。
- `equip_wish_26`：领取祝福之匙广播 `{服}|{领取人}|{发箱人}|{equip_box_16}|{数量}`；`equip_box_16` 词典为“祝福之匙”。本人标记用 `领取人 == --name`。
- `equip_wish_27`：开祝福宝箱广播 `{服}|{开箱人}|{item_name820017}|{数量}`；`item_name820017` 词典为“顶级催化剂”。脚本只保留 `itemKey == item_name820017` 的记录。
- 房间 ID 形如 `102_2_<server>_<allianceId>`（例如 4402 服青衫染墨为 `102_2_4402_401097801`）。
- 10919 的 `ts` 为接收毫秒；同条 `info.time` 为服务器秒，二者常有 0–1 秒差，页面统一用接收 `ts`。

## 2. 芯片祝福（kind=chip）

配置与含义来自扩展代码：

- `extension/src/feats/activity/floatcar/index.js`：`CHIP_BLESSING` label=芯片祝福，`dropType=256`，`getType=257`，`entityType=259`，`limitCfg=250908001`；256/257 是成对配置，**禁止用 dropType+1 推导**。
- `extension/src/core/map.js`：`WorldMapEntityType 259 = CHIP_BLESSING_ITEMDROP_BUILD`（芯片祝福空投）。
- `extension/src/feats/activity/city-award/*` 的 9605 是“芯片祝福城市宝箱”，不是空投落点，不要混入口径。

### 数据协议

- `10018 PUSH_TILEINFO`（push）：`data.pointInfos[]` 为当前镜头视口的增量，约 3 条/秒，不能代表全域。点对象与 259 样例：
  ```json
  {"v":1,"x":405,"y":410,"k":4402,"id":1001,"pointType":259,
   "m":{"childType":1,"playerInfo":"{\"username\":\"玩家名\"}","receiveBagUidList":[],
        "endSecsTime":1798480000000,"startSecsTime":1798394100000,
        "allianceId":"401097801","allianceTag":"青色","createTime":1798394100000,
        "floatParadeId":0,"width":1,"ownerUid":"15900000000001","marchIdStr":"0",
        "luckyBagNum":1,"height":1}}
  ```
- `901 GET_WORLD_INFO`（resp）：`data.pointList[]` 为当前实体快照，可能包含活跃的 `pointType=259` 空投。构建脚本同时从 `10018` push（pointType 259）与 `901` 快照（pointType 259）提取空投，按点 `id` 去重（缺 id 时用 `x,y,k,createTime,uid`）；`901` 中 259 不作为底图实体绘制。
- 归属与时间：`uid = m.ownerUid`（或 `m.uid` / `playerInfo.uid`），名称取 `m.playerInfo.username`；时间优先 `m.createTime`（毫秒；若为秒级自动转毫秒），否则用接收 `ts`。
- 聊天分享走 `newChatPush`（`llm.extra.marchType=256`、`key=Mecha_chip_wish_031`、icon `ChipBlessing_WorldItemDrop`；`8852` 查询 `marchType:256`），不用于本热点图统计。
- 已知录制可能完全没有 pointType 259（活动未开或镜头未扫到），此时脚本报错退出，不生成假数据。
- 口径限制：`10018` 是视口增量，合并 `901` 也只是录制可见范围；页面脚注必须保留该说明。

## 3. 901 底图实体与投影

- 底图统一取录制内 901 resp，过滤 `k == server`，按 `(x,y,pointType,id,k)` 去重，坐标落在裁剪框内才纳入。
- 实体类型映射（`build_hotspot.py`）：
  - `1` 玩家城池：`p.aid == --alliance-id` 判定本盟城池；
  - `4` 资源田：`r.itemId`，`fam = itemId // 100`、`lv = itemId % 100`；资源族 `1/5/7/16/51/52/53/71` 对应石油/粮食/金矿/雷神；
  - `24` 资源塔：`b.bid`；`82` 联盟仓库：`t.level`；
  - `10` 王座、`40/25/13/18/136/191` 地标/联盟矿等；其余为野怪/BOSS。
- 模板投影：地图高度/宽度比 `PH = PW * 81 / 112`（tile 视觉比例 81:112）；KDE 参数 `sigma=3.05`、`gamma=0.58`、`321×321` 网格；地图编号徽章只画 TOP6（TOP8 会叠字），右侧列表给出 TOP10。
- 全服定位小图默认 `816×952`（`--world` 可覆盖）；裁切覆盖率 = 主图内落点数 / 全部落点数；远点列出坐标/玩家/时间；30 单位内占比以 `--city` 为圆心。
- 默认裁切 `--city ±40`；不要为少数远点放大成全服地图。

## 4. 页面与验证

- 模板是单文件深色战术风 HTML：Hero/KPI/左侧 canvas 热力图/右侧 TOP10 + 全服定位 + 时段柱/全宽泰坦盟聊事件卡/footer 口径。芯片模式无盟聊事件卡，模板自动隐藏并保持布局完整。
- 模板通过 `/*__DATA__*/` 注入内嵌 payload；构建脚本生成 `data.json`（富数据）和 `hotspot.html`。
- 渲染脚本 `scripts/render_hotspot.cjs` 启动 headless Chrome/Edge，通过 CDP 收集 `Runtime.exceptionThrown`、`console.error`、`Log.entryAdded`，检查关键字段未填充、横向溢出与 `scrollHeight`，再输出全页 PNG；要求 `ok: true`。
- 手动 Chrome headless 截图注意：输出必须用绝对 Windows 路径（相对路径会 `拒绝访问 (0x5)`）；先量 `scrollHeight` 再设置窗口高度或用 CDP `captureBeyondViewport`。
- 只读红线：任何情况下不要修改/写入 `store`；临时验证数据放系统临时目录，交付只保留 `data.json`、`hotspot.html`、`hotspot.png`（技能自身的模板/脚本在 `skills/` 下）。
