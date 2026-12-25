# 领域寻宝礼包（activity/domain-treasure-gift）

> 活动设置 → 基础设置组内子项「领域寻宝礼包」（`id: domainTreasureGift`，默认关闭，`inlineStatus` 状态行）。
> 领域寻宝活动在期时，每日 0:00 服务器日界刷新后自动兑换「领域寻宝限购礼包」里的免费礼包：
> **200 钻石 → 铲子×1，今日剩余 1 次**；活动不在期/结束后整行置灰且不展示状态文字，运行期零发包。

## 协议与数据来源（公开 H5 客户端源码，尚无 dashcam 报文实证）

- 入口：`ActivityDomainTreasureMain.onJumpBtnClick` 把 `act_paras.exchange_id` + 本活动 `type_para3` 交给
  `ActivityBuyGiftPop`；其中 `type_para3` 是钻石购买项列表，由 `ActivityBuyGiftDiamondItem` 逐项渲染。
- `type_para3` 格式：逗号分隔条目，每条按 `|` 拆为
  `[rewardId, limitType, 未知, 钻石价格, 展示百分比, 标题语言键]`；
  `limitType=1` 为每日限购（文案键 `act_buy_gift_remain_01`「今日剩余…」）。
- 剩余次数：`extra.diamondBuyCount || extra.diamondBuyCountMap[index] || 0`（游戏 `refreshUI` 同口径）；
  字段均未下发视为未知（不发包，等 10912 extra 推送 / 下一次 841）。
- 购买协议：`9849 ACTIVITY_GOLD_BUY_ITEM`（`sendPBV2`），body `{activityId, index}`；
  `ActivityBuyGiftDiamondItem.onDiamondExchangeBtnClick` 发送，成功 `pbAckV2.header.s=0`、`data.reward` 为奖励。
- 协议注册表：`scripts/protocol/registry/activity.mjs` cmd 9849（`CMD_ACTIVITY_GOLD_BUY_ITEM`）。
- 与「兑换商店」区分：兑换商店走 `type_para1` → `ExchangeShop2026Pop`（860 GET_CONVERT_REWARD），本 feat 不涉及。

## 判据与行为

- 免费礼包定位（`model.js`）：每日限购（`limitType=1`）优先匹配标题含「免费」，否则按唯一 200 钻石日限项兜底；
  多条歧义不猜（回 null，debug 日志）。
- 活动门控：快照 `type=279` 且过 `begintime/endtime` 才动作（活动约 7 天，时长以快照为准，不写死）。
  面板 `available()` 按 `gameData.activityIsOpen('type', 279) === false` 返回未开启原因，整行置灰；
  `statusText()` 未开启/不在期/数据未就绪返回空串，在期未兑返回「可兑」，已解决/剩余次数 0 返回「已兑」。
- 调度（`createCycle` + `activity-hub`）：
  - `hub.attach({label:'domain-treasure-gift', scanIntervalMs: 5min})` + `watch(type===279)`；
    活动出现、extra 变化（含 0 点配额重置推送）、兜底扫描均 `kick`。
  - 已解决日戳未过 → 睡到下一日界 + 60s 缓冲（0 点刷新后立即购买）。
  - 剩余次数 >0 且钻石总余额足够 → 发 9849；余额不足（`gameData.diamondTotal().total < 200`）不发包，15min 巡检。
  - 成功 → 落盘日戳 `domainTreasureGift.resolved`（`{resetTs: 下一日界, claimed: true}`），记行为日志，睡到下一日界。
  - `CODE_NOT_SENT` → 20s 短重试，不落日戳；业务拒绝 → 5min 后重试一次，连续 2 次才落日戳压制到次日。
  - 日戳走 `storage.data`（UID 隔离），刷新/重开后同日零发包；日界取 `gameData.nextDailyResetTs`。
- 合规：只读游戏数据（经 ACL）+ 直发 9849，不调游戏 Update/OpenUI；`offInCombat:false`，场景门控 `base/world` + `homeland`。

## 落地前待真机复核

1. 实际活动中 `type_para3` 的免费礼包条目格式/下标是否与源码推导一致；
2. `9849` 请求 `{activityId, index}` 与应答 `data.reward` 形态、成功后的配额字段推送（10912/10904）；
3. 兑换成功后 `extra.diamondBuyCount(Map)` 是否随推送收敛为 0（当前靠本地日戳同日防重，双保险）。
