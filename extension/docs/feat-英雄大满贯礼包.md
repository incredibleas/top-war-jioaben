# 英雄大满贯礼包（activity/aureole-gift）

> 活动设置 → 基础设置组内子项「英雄大满贯礼包」（`id: aureoleGift`，默认关闭，`inlineStatus` 状态行）。
> 英雄大满贯活动在期时，每日 0:00 服务器日界刷新后自动兑换「英雄大满贯礼包」弹窗里的首档：
> **100 钻石 → 礼包×1，今日剩余兑换次数 1**；活动不在期/结束后整行置灰且不展示状态文字，运行期零发包。

## 协议与数据来源（公开 H5 客户端源码，尚无 dashcam 报文实证）

- 入口：`ActAureole1.openGiftPop` →
  `OpenUI(ActivityBuyGiftPop, para6, 'gift_bg_'+showUiType, 'act_gift_title_'+showUiType, null, activityId, para4)`；
  其中 `para6` 是真实货币兑换礼包列表（¥6/¥30 档），`para4` 是钻石购买项列表，由
  `ActivityBuyGiftDiamondItem` 逐项渲染。标题键 `act_gift_title_ActAureole1` = 「英雄大满贯礼包」。
- `para4` 格式：逗号分隔条目，每条按 `|` 拆为
  `[rewardId, limitType, 未知, 钻石价格, 展示百分比, 标题语言键]`；
  `limitType=1` 为每日限购（文案键 `act_buy_gift_remain_01`「今日剩余兑换次数：{0}」，与截图一致）。
- 剩余次数：`extra.diamondBuyCount || extra.diamondBuyCountMap[index] || 0`（游戏 `refreshUI` 同口径）；
  字段均未下发视为未知（不发包，等 10912 extra 推送 / 下一次 841）。
- 购买协议：`9849 ACTIVITY_GOLD_BUY_ITEM`（`sendPBV2`），body `{activityId, index}`；
  `ActivityBuyGiftDiamondItem.onDiamondExchangeBtnClick` 发送，成功 `pbAckV2.header.s=0`、`data.reward` 为奖励。
- 钻石校验：游戏侧 `costNum > UserData.Resource.Gold` 即提示钻石不足；本 feat 用 `gameData.diamondTotal()` 预检。
- 协议注册表：`scripts/protocol/registry/activity.mjs` cmd 9849（`CMD_ACTIVITY_GOLD_BUY_ITEM`）。
- 与 `ActAureoleStorePop` 区分：商店弹层（uuid/goods、`HAPPY_GO_BUY_SHOP` 9623）不在本 feat 范围；
  截图中的「今日剩余兑换次数」文案只属于 `ActivityBuyGiftDiamondItem`，故取 9849 链路。

## 判据与行为

- 条目定位（`model.js`）：`limitType=1` 且钻石价格恰为 100 的条目；同价取下标最小的一条；
  无命中回 null（不猜价格，宁可不买也不误购其它档，debug 日志带 `para4` 原文）。
- 活动门控：`showUiType === 'ActAureole1'` 且过 `begintime/endtime` 才动作（时长以快照为准，不写死）。
  面板 `available()` 按 `gameData.activityIsOpen('showUiType','ActAureole1') === false` 返回未开启原因，整行置灰；
  `statusText()` 未开启/不在期/数据未就绪返回空串，在期未兑返回「可兑」，已解决/剩余次数 0 返回「已兑」。
- 调度（`createCycle` + `activity-hub`）：
  - `hub.attach({label:'aureole-gift', scanIntervalMs: 5min})` + `watch(showUiType==='ActAureole1')`；
    活动出现、extra 变化（含 0 点配额重置推送）、兜底扫描均 `kick`。
  - 已解决日戳未过 → 睡到下一日界 + 60s 缓冲（0 点刷新后立即购买）。
  - 剩余次数 >0 且钻石余额足够 → 发 9849；余额不足（`gameData.diamondTotal().base < 100`）不发包，15min 巡检。
  - 成功 → 落盘日戳 `aureoleGift.resolved`（`{resetTs: 下一日界, claimed: true}`），记行为日志，睡到下一日界。
  - `CODE_NOT_SENT` → 20s 短重试，不落日戳；业务拒绝 → 5min 后重试一次，连续 2 次才落日戳压制到次日。
  - 日戳走 `storage.data`（UID 隔离），刷新/重开后同日零发包；日界取 `gameData.nextDailyResetTs`。
- 每日只兑一次：截图实证该档每日剩余 1 次；若活动配置给出日配额 >1，仍只兑一次（避免超支），
  剩余额度由玩家在游戏内手动处理。
- 合规：只读游戏数据（经 ACL）+ 直发 9849，不调游戏 Update/OpenUI；`offInCombat:false`，
  场景门控 `base/world`，KVK 开放（账号级活动协议，`available` 兜底置灰）。

## 落地前待真机复核

1. 实际活动中 `para4` 的 100 钻石日限条目下标与字段格式是否与源码推导一致；
2. `9849` 请求 `{activityId, index}` 与应答 `data.reward` 形态、成功后的配额字段推送（10912/10904）；
3. 兑换成功后 `extra.diamondBuyCount(Map)` 是否随推送收敛为 0（当前靠本地日戳同日防重，双保险）。
