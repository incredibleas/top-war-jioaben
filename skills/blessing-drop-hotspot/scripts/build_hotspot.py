#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""泰坦祝福 / 芯片祝福落点热点图构建脚本（只读录制目录）。

输出：<out>/data.json、<out>/hotspot.html
- titan: 解析 13226 Push_Titan_Blessing_Gift；可选解析 10919 盟聊 equip_wish_26/27；
- chip: 解析 10018 PUSH_TILEINFO push（pointType 259）与 901 快照 pointType 259，按 id 去重合并；
- 底图实体统一取 901 快照；地图像素投影、KDE 热力与页面渲染由 assets/hotspot-template.html 完成。
"""
from __future__ import annotations

import argparse
import collections
import datetime
import glob
import html
import io
import json
import math
import os
import sys
from pathlib import Path

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8")
    except Exception:
        pass

TZ = datetime.timezone(datetime.timedelta(hours=8))
RES_NAMES = {1: "石油", 5: "粮食", 7: "金矿", 16: "雷神", 51: "金矿", 52: "石油", 53: "粮食", 71: "雷神"}

KINDS = {
    "titan": {
        "kindLabel": "泰坦祝福",
        "kpiLabel": "收到泰坦祝福箱",
        "unit": "箱",
        "senderLabel": "送礼玩家",
        "protocol": "13226 Push_Titan_Blessing_Gift",
        "protocolShort": "13226",
        "protoVerb": "推送",
    },
    "chip": {
        "kindLabel": "芯片祝福",
        "kpiLabel": "芯片祝福空投",
        "unit": "处",
        "senderLabel": "投放玩家",
        "protocol": "10018 PUSH_TILEINFO · pointType 259",
        "protocolShort": "10018 / 901",
        "protoVerb": "实体",
    },
}


def fmt_hms(ts_ms: float) -> str:
    return datetime.datetime.fromtimestamp(ts_ms / 1000, TZ).strftime("%H:%M:%S")


def fmt_hm(ts_ms: float) -> str:
    return datetime.datetime.fromtimestamp(ts_ms / 1000, TZ).strftime("%H:%M")


def parse_payload(raw):
    if isinstance(raw, (dict, list)):
        return raw
    if not raw:
        return {}
    try:
        return json.loads(raw)
    except Exception:
        return {}


def in_crop(x: int, y: int, crop: dict) -> bool:
    return crop["minX"] <= x <= crop["maxX"] and crop["minY"] <= y <= crop["maxY"]


def has_cmd(line: str, cmd: int) -> bool:
    return f'"cmd":{cmd}' in line or f'"cmd": {cmd}' in line


def parse_chip_point(p, recv_ts: int, point_type: int, source: str):
    """解析 pointType=259 的芯片祝福空投点（10018 pointInfos / 901 pointList 同构）。"""
    if p.get("pointType") != point_type:
        return None
    x, y = p.get("x"), p.get("y")
    if x is None or y is None:
        return None
    m = p.get("m")
    if isinstance(m, str):
        try:
            m = json.loads(m)
        except Exception:
            m = {}
    if not isinstance(m, dict):
        m = {}
    pi = parse_payload(m.get("playerInfo"))
    if not isinstance(pi, dict):
        pi = {}
    uid = str(m.get("ownerUid") or m.get("uid") or pi.get("uid") or "")
    name = pi.get("username") or pi.get("nickname") or uid or "未知玩家"
    create = m.get("createTime")
    ts = int(recv_ts)
    if isinstance(create, (int, float)):
        if create >= 10**12:
            ts = int(create)
        elif create >= 10**9:
            ts = int(create * 1000)
    key = p.get("id")
    if key in (None, ""):
        key = f"{x},{y},{p.get('k')},{create},{uid}"
    else:
        key = str(key)
    return {
        "key": key,
        "ts": ts,
        "observedTs": int(recv_ts),
        "time": fmt_hms(ts),
        "x": int(x),
        "y": int(y),
        "k": p.get("k"),
        "uid": uid,
        "name": name,
        "endTime": m.get("endSecsTime"),
        "source": source,
    }


def load_events(files, kind: str, crop: dict, point_type: int, chat_enabled: bool):
    events = []
    drops = {}
    entities = {}
    k_counter = collections.Counter()
    latest_observed = 0
    latest_901 = 0
    latest_chat = 0
    chat_templates = collections.Counter()
    key_claims = []
    top_catalyst = []
    open_5426 = 0
    rooms = collections.Counter()
    file_stats = []

    for path in files:
        st = {"file": os.path.basename(path), "lines": 0, "events": 0, "resp901": 0, "push10018": 0, "push10919": 0, "req5426": 0}
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                st["lines"] += 1
                if has_cmd(line, 13226) and kind == "titan":
                    o = json.loads(line)
                    if o.get("cmd") == 13226:
                        ts = int(o.get("ts") or 0)
                        latest_observed = max(latest_observed, ts)
                        d = parse_payload(o.get("data"))
                        if isinstance(d, dict) and "x" in d and "y" in d:
                            pi = parse_payload(d.get("playerInfo"))
                            if not isinstance(pi, dict):
                                pi = {}
                            uid = str(d.get("uid") if d.get("uid") is not None else pi.get("uid") or "")
                            events.append({
                                "ts": ts,
                                "time": fmt_hms(ts),
                                "x": int(d["x"]),
                                "y": int(d["y"]),
                                "uid": uid,
                                "name": pi.get("username") or uid or "未知玩家",
                                "endTime": d.get("endTime"),
                                "source": "13226",
                            })
                            st["events"] += 1
                elif has_cmd(line, 10018) and kind == "chip":
                    o = json.loads(line)
                    if o.get("cmd") == 10018 and o.get("dir") == "push":
                        recv_ts = int(o.get("ts") or 0)
                        latest_observed = max(latest_observed, recv_ts)
                        st["push10018"] += 1
                        d = parse_payload(o.get("data"))
                        if not isinstance(d, dict):
                            d = {}
                        for p in d.get("pointInfos") or []:
                            if p.get("pointType") != point_type:
                                continue
                            if p.get("k") is not None:
                                k_counter[p.get("k")] += 1
                            ev = parse_chip_point(p, recv_ts, point_type, "10018")
                            if ev and ev["key"] not in drops:
                                drops[ev["key"]] = ev
                                st["events"] += 1
                elif has_cmd(line, 901):
                    o = json.loads(line)
                    if o.get("cmd") == 901 and o.get("dir") == "resp":
                        recv_ts = int(o.get("ts") or 0)
                        latest_observed = max(latest_observed, recv_ts)
                        latest_901 = max(latest_901, recv_ts)
                        st["resp901"] += 1
                        d = parse_payload(o.get("data"))
                        if not isinstance(d, dict):
                            d = {}
                        points = d.get("pointList") or []
                        for p in points:
                            if p.get("k") is not None:
                                k_counter[p.get("k")] += 1
                            t = p.get("pointType")
                            if kind == "chip" and t == point_type:
                                ev = parse_chip_point(p, recv_ts, point_type, "901")
                                if ev and ev["key"] not in drops:
                                    drops[ev["key"]] = ev
                                    st["events"] += 1
                                continue
                            if not t:
                                continue
                            x, y = p.get("x"), p.get("y")
                            if x is None or y is None or not in_crop(x, y, crop):
                                continue
                            key = (x, y, t, p.get("id"), p.get("k"))
                            entities[key] = p
                elif has_cmd(line, 10919) and kind == "titan" and chat_enabled:
                    o = json.loads(line)
                    if o.get("cmd") == 10919 and o.get("dir") == "push":
                        st["push10919"] += 1
                        ts = int(o.get("ts") or 0)
                        latest_observed = max(latest_observed, ts)
                        latest_chat = max(latest_chat, ts)
                        d = parse_payload(o.get("data"))
                        infos = (d.get("infos") or []) if isinstance(d, dict) else []
                        for it in infos:
                            if it.get("roomId"):
                                rooms[str(it.get("roomId"))] += 1
                            segs = [seg for seg in (it.get("content") or "").split("\x1e") if seg]
                            if not segs:
                                continue
                            tpl = segs[0]
                            chat_templates[tpl] += 1
                            params = segs[1].split("\x1f") if len(segs) > 1 else []
                            if tpl == "equip_wish_26" and len(params) >= 5:
                                try:
                                    cnt = int(params[4])
                                except Exception:
                                    cnt = 1
                                key_claims.append({
                                    "ts": ts,
                                    "time": fmt_hms(ts),
                                    "player": params[1],
                                    "giver": params[2],
                                    "item": "祝福之匙" if params[3] == "equip_box_16" else params[3],
                                    "itemKey": params[3],
                                    "count": cnt,
                                    "self": bool(params[1]) and params[1] == NAME,
                                    "room": it.get("roomId"),
                                })
                            elif tpl == "equip_wish_27" and len(params) >= 4 and params[2] == "item_name820017":
                                try:
                                    cnt = int(params[3])
                                except Exception:
                                    cnt = 1
                                top_catalyst.append({
                                    "ts": ts,
                                    "time": fmt_hms(ts),
                                    "player": params[1],
                                    "item": "顶级催化剂",
                                    "itemKey": params[2],
                                    "count": cnt,
                                    "self": bool(params[1]) and params[1] == NAME,
                                    "room": it.get("roomId"),
                                })
                elif has_cmd(line, 5426) and kind == "titan" and chat_enabled:
                    o = json.loads(line)
                    if o.get("cmd") == 5426 and o.get("dir") == "req":
                        open_5426 += 1
                        st["req5426"] += 1
        file_stats.append(st)

    if kind == "chip":
        events = sorted(drops.values(), key=lambda r: (r["ts"], r["x"], r["y"], r["key"]))
    else:
        events.sort(key=lambda r: r["ts"])
    key_claims.sort(key=lambda r: r["ts"])
    top_catalyst.sort(key=lambda r: r["ts"])

    resolved_server = SERVER_ARG
    if resolved_server is None and k_counter:
        resolved_server = k_counter.most_common(1)[0][0]
    if kind == "chip" and resolved_server is not None:
        events = [e for e in events if e.get("k") in (None, resolved_server)]
    if resolved_server is not None:
        entities = {k: v for k, v in entities.items() if v.get("k") in (None, resolved_server)}

    chat = {
        "templates": dict(chat_templates),
        "keyClaims": key_claims,
        "topCatalyst": top_catalyst,
        "latestTs": latest_chat,
        "open5426": open_5426,
        "room": rooms.most_common(1)[0][0] if rooms else "",
    }
    return events, entities, latest_901, latest_observed, resolved_server, chat, file_stats


def build_entities(raw_entities, alliance_id: str):
    rich = []
    compact = []
    for key in sorted(raw_entities, key=lambda k: (k[2], k[0], k[1])):
        p = raw_entities[key]
        t, x, y = p["pointType"], int(p["x"]), int(p["y"])
        if t == 1:
            sub = p.get("p") or {}
            own = bool(alliance_id) and str(sub.get("aid") or "") == alliance_id
            rich.append({"type": t, "x": x, "y": y, "ownAlliance": own, "aid": str(sub.get("aid") or "")})
            compact.append([t, x, y, 1 if own else 0])
        elif t == 4:
            iid = int((p.get("r") or {}).get("itemId") or 0)
            fam, lv = iid // 100, iid % 100
            rich.append({"type": t, "x": x, "y": y, "resource": RES_NAMES.get(fam, str(fam)), "family": fam, "level": lv})
            compact.append([t, x, y, fam])
        elif t == 24:
            bid = int((p.get("b") or {}).get("bid") or 0)
            fam = bid // 1000 if bid >= 1000 else bid // 100
            lv = bid % 1000 if bid >= 1000 else bid % 100
            rich.append({"type": t, "x": x, "y": y, "resource": RES_NAMES.get(fam, str(fam)), "family": fam, "level": lv})
            compact.append([t, x, y, fam])
        elif t == 82:
            sub = p.get("t") or {}
            lv = sub.get("level")
            rich.append({"type": t, "x": x, "y": y, "level": lv})
            compact.append([t, x, y, lv or 0])
        elif t in (10, 40, 25, 13, 18, 136, 191):
            sub = p.get("b") or p.get("t") or p.get("m") or p.get("ext") or {}
            item = {"type": t, "x": x, "y": y}
            if sub.get("a_name"):
                item["owner"] = sub.get("a_name")
            if sub.get("level") is not None:
                item["level"] = sub.get("level")
            rich.append(item)
            compact.append([t, x, y, 0])
        else:
            rich.append({"type": t, "x": x, "y": y})
            compact.append([t, x, y, 0])
    return rich, compact


def parse_pair(raw: str) -> tuple[int, int]:
    parts = [int(v.strip()) for v in raw.split(",")]
    if len(parts) != 2:
        raise argparse.ArgumentTypeError("需要 x,y 格式")
    return parts[0], parts[1]


def parse_quad(raw: str) -> dict:
    parts = [int(v.strip()) for v in raw.split(",")]
    if len(parts) != 4:
        raise argparse.ArgumentTypeError("需要 minX,maxX,minY,maxY 格式")
    return {"minX": parts[0], "maxX": parts[1], "minY": parts[2], "maxY": parts[3]}


def main():
    global SERVER_ARG, NAME
    ap = argparse.ArgumentParser(description="泰坦祝福 / 芯片祝福落点热点图")
    ap.add_argument("--kind", choices=["titan", "chip"], required=True)
    ap.add_argument("--uid", required=True)
    ap.add_argument("--date", default=datetime.datetime.now(TZ).strftime("%Y-%m-%d"))
    ap.add_argument("--store", default=os.environ.get("POCKETCC_STORE", r"C:\opt\pocketcc-dashcam\store"))
    ap.add_argument("--rec-dir", default=None, help="默认 <store>/rec/<uid>")
    ap.add_argument("--rec-file", action="append", default=None, help="直接指定一个或多个 ndjson（可重复）")
    ap.add_argument("--out", default=None, help="默认 ./artifacts/<kind>-hotspot-<uid>-<yyyymmdd>")
    ap.add_argument("--server", type=int, default=None, help="区服 k；缺省从 901/10018 推断")
    ap.add_argument("--name", default="", help="玩家名，用于盟聊本人标记")
    ap.add_argument("--alliance", default="", help="联盟名")
    ap.add_argument("--alliance-id", default="", help="联盟 aid")
    ap.add_argument("--city", default=None, help="主城坐标 x,y")
    ap.add_argument("--crop", default=None, help="裁切 minX,maxX,minY,maxY；缺省 city±40")
    ap.add_argument("--radius", type=int, default=40, help="缺省裁切半径，默认 40")
    ap.add_argument("--world", default="816,952", help="全服地图尺寸 width,height，默认 816,952")
    ap.add_argument("--chat", choices=["auto", "on", "off"], default="auto", help="泰坦盟聊事件；auto=泰坦开启")
    ap.add_argument("--point-type", type=int, default=259, help="芯片祝福点类型，默认 259")
    args = ap.parse_args()

    cfg = KINDS[args.kind]
    SERVER_ARG = args.server
    NAME = args.name
    uid = args.uid
    date = args.date
    store = Path(args.store)
    date_compact = date.replace("-", "")
    rec_dir = Path(args.rec_dir) if args.rec_dir else store / "rec" / uid

    if args.rec_file:
        files = [str(Path(f)) for f in args.rec_file]
    else:
        files = sorted(glob.glob(str(rec_dir / f"dashcam-rec-{date_compact}*.ndjson")))
        if not files and args.rec_dir:
            files = sorted(glob.glob(str(rec_dir / "*.ndjson")))
    files = [f for f in files if os.path.isfile(f)]
    if not files:
        raise SystemExit(f"[error] 未找到录制文件：{rec_dir} / dashcam-rec-{date_compact}*.ndjson；请检查 --date/--store/--rec-file")

    world_w, world_h = parse_pair(args.world)
    city = parse_pair(args.city) if args.city else None
    crop = parse_quad(args.crop) if args.crop else None
    city_inferred = False
    if crop is None:
        if city is None:
            raise SystemExit("[error] 请传 --city x,y（推荐）或 --crop minX,maxX,minY,maxY")
        crop = {"minX": city[0] - args.radius, "maxX": city[0] + args.radius, "minY": city[1] - args.radius, "maxY": city[1] + args.radius}
    if city is None:
        city = ((crop["minX"] + crop["maxX"]) // 2, (crop["minY"] + crop["maxY"]) // 2)
        city_inferred = True

    chat_enabled = (args.kind == "titan" and args.chat != "off") or (args.chat == "on")
    events, raw_entities, latest_901, latest_observed, resolved_server, chat, file_stats = load_events(
        files, args.kind, crop, args.point_type, chat_enabled
    )
    if not events:
        raise SystemExit(
            f"[error] 录制内没有找到 {cfg['kindLabel']} 落点（kind={args.kind}, date={date}, files={len(files)}）。"
            + ("芯片祝福 10018 为视口增量且 901 快照无 pointType 259 时，说明录制窗口内没有可见空投。" if args.kind == "chip" else "检查日期/区服或 13226 是否被录制。")
        )
    server = resolved_server if resolved_server is not None else args.server
    alliance = args.alliance
    alliance_id = args.alliance_id

    for r in events:
        r["inCrop"] = in_crop(r["x"], r["y"], crop)
    in_crop_events = [r for r in events if r["inCrop"]]
    outside = sorted([r for r in events if not r["inCrop"]], key=lambda r: r["ts"])

    coord_events = collections.defaultdict(list)
    for r in in_crop_events:
        coord_events[(r["x"], r["y"])].append(r)
    top_coords = sorted(coord_events.items(), key=lambda kv: (-len(kv[1]), kv[0][0], kv[0][1]))
    hotspots = []
    for rank, ((x, y), evs) in enumerate(top_coords[:20], 1):
        hotspots.append({
            "rank": rank,
            "x": x,
            "y": y,
            "count": len(evs),
            "senders": len({e["uid"] for e in evs}),
            "lastTime": max(e["time"] for e in evs),
            "distanceToCity": round(math.hypot(x - city[0], y - city[1]), 1),
        })

    sender_counts = collections.Counter()
    sender_names = {}
    for r in events:
        sender_counts[r["uid"]] += 1
        sender_names[r["uid"]] = r["name"]
    senders = [
        {"uid": u, "name": sender_names[u], "count": cnt}
        for u, cnt in sorted(sender_counts.items(), key=lambda kv: (-kv[1], kv[0]))
    ]

    by_uid = collections.defaultdict(list)
    for r in events:
        by_uid[r["uid"]].append(r)
    batches = 0
    for u, evs in by_uid.items():
        cur_last = None
        for e in sorted(evs, key=lambda r: r["ts"]):
            if cur_last is None or e["ts"] - cur_last > 15000:
                batches += 1
            cur_last = e["ts"]

    key_claims = chat["keyClaims"]
    top_catalyst = chat["topCatalyst"]
    hourly = [0] * 24
    for r in events:
        hourly[datetime.datetime.fromtimestamp(r["ts"] / 1000, TZ).hour] += 1
    chat_enabled_final = bool(chat_enabled and (key_claims or top_catalyst))
    hour_span_end = max(
        [datetime.datetime.fromtimestamp(r["ts"] / 1000, TZ).hour for r in events]
        + [datetime.datetime.fromtimestamp(r["ts"] / 1000, TZ).hour for r in key_claims]
        + [datetime.datetime.fromtimestamp(r["ts"] / 1000, TZ).hour for r in top_catalyst]
        + [0]
    )
    within_30 = sum(1 for r in events if math.hypot(r["x"] - city[0], r["y"] - city[1]) <= 30)

    key_minutes = collections.Counter(e["time"][:5] for e in key_claims)
    cat_hours = collections.Counter(datetime.datetime.fromtimestamp(e["ts"] / 1000, TZ).hour for e in top_catalyst)
    cutoff_ms = max([latest_observed, events[-1]["ts"]] + [e["ts"] for e in key_claims] + [e["ts"] for e in top_catalyst])
    chat_meta = {
        "enabled": chat_enabled_final,
        "protocol": "10919 CHAT_INFO_LIST push",
        "room": chat["room"],
        "templates": chat["templates"],
        "openBoxRequests": chat["open5426"],
        "keyClaim": {
            "template": "equip_wish_26",
            "item": "祝福之匙",
            "total": len(key_claims),
            "uniquePlayers": len({e["player"] for e in key_claims}),
            "selfCount": sum(1 for e in key_claims if e["self"]),
            "first": key_claims[0]["time"] if key_claims else None,
            "last": key_claims[-1]["time"] if key_claims else None,
            "firstMs": key_claims[0]["ts"] if key_claims else None,
            "lastMs": key_claims[-1]["ts"] if key_claims else None,
            "topMinutes": [{"minute": m, "count": c} for m, c in key_minutes.most_common(5)],
        },
        "topCatalyst": {
            "template": "equip_wish_27",
            "item": "顶级催化剂",
            "total": len(top_catalyst),
            "uniquePlayers": len({e["player"] for e in top_catalyst}),
            "selfCount": sum(1 for e in top_catalyst if e["self"]),
            "first": top_catalyst[0]["time"] if top_catalyst else None,
            "last": top_catalyst[-1]["time"] if top_catalyst else None,
            "firstMs": top_catalyst[0]["ts"] if top_catalyst else None,
            "lastMs": top_catalyst[-1]["ts"] if top_catalyst else None,
            "peakHour": (max(cat_hours, key=lambda h: (cat_hours[h], -h)) if cat_hours else None),
            "peakHourCount": (max(cat_hours.values()) if cat_hours else 0),
            "multiCount": sum(1 for e in top_catalyst if e["count"] > 1),
        },
    }

    rich_entities, compact_entities = build_entities(raw_entities, alliance_id)
    type_counts = collections.Counter(e["type"] for e in rich_entities)
    own_cities = sum(1 for e in rich_entities if e["type"] == 1 and e.get("ownAlliance"))
    monster_types = {2, 12, 73, 74, 77, 86}
    entity_count = len(rich_entities)

    # 口径脚注（由构建脚本生成，模板只负责注入）
    alliance_txt = html.escape(alliance) if alliance else "本盟"
    if args.kind == "titan":
        source_txt = f"以网络层录制 13226 推送为权威口径（{len(events)} 条；扩展日志缺漏处由录制补齐）。"
    else:
        source_txt = (
            f"以网络层录制 10018 PUSH_TILEINFO 推送（pointType {args.point_type}）与 901 快照内 "
            f"pointType {args.point_type} 实体合并去重为口径（共 {len(events)} 处；10018 为视口增量，镜头未扫到的空投可能未入录）。"
        )
    srv_txt = str(server) if server is not None else "全部"
    footnote = (
        f"<b>口径</b> {source_txt}底图取当日 901 快照并过滤 k = {html.escape(srv_txt)}，去重 {entity_count} 个实体"
        f"（含 {type_counts.get(1, 0)} 座城池，其中 {own_cities} 座属{alliance_txt}）。"
        f"热力为高斯核密度估计（σ ≈ 3.0 坐标单位），红点大小 / 编号按实际落点次数。"
    )
    if city_inferred:
        footnote += "未提供主城坐标，30 单位统计以裁切中心为参考点。"
    if chat_enabled_final:
        total_chat = len(key_claims) + len(top_catalyst)
        footnote += (
            f"盟聊事件取 10919 CHAT_INFO_LIST push（<span class=\"mono\">equip_wish_26</span> 领取馈赠藏宝图获得祝福之匙 / "
            f"<span class=\"mono\">equip_wish_27</span> 开启祝福宝箱获得顶级催化剂），共 {total_chat} 条广播，房间 "
            f"<span class=\"mono\">{html.escape(chat['room'] or '')}</span>，时间统一按录制接收 ts（UTC+8）展示。"
        )
    elif chat_enabled and not chat_enabled_final:
        footnote += "录制内 10919 盟聊未见 equip_wish_26 / equip_wish_27 事件。"

    rec_name = f"dashcam-rec-{date_compact}*.ndjson" if not args.rec_file else ", ".join(os.path.basename(f) for f in files[:3])
    foot_src = (
        f"数据源：{store} · rec\\{uid}\\{rec_name} · 只读分析"
        if not args.rec_dir and not args.rec_file
        else f"数据源：{files[0]} · 只读分析"
    )

    meta = {
        "kind": args.kind,
        "kindLabel": cfg["kindLabel"],
        "kpiLabel": cfg["kpiLabel"],
        "unit": cfg["unit"],
        "senderLabel": cfg["senderLabel"],
        "protocol": cfg["protocol"],
        "protocolShort": cfg["protocolShort"],
        "protoVerb": cfg["protoVerb"],
        "player": {
            "uid": uid,
            "name": NAME or uid,
            "alliance": alliance,
            "allianceId": alliance_id,
            "server": server,
            "city": list(city),
            "cityInferred": city_inferred,
        },
        "world": {"w": world_w, "h": world_h},
        "date": date,
        "timezone": "UTC+8",
        "window": {
            "startMs": events[0]["ts"],
            "endMs": events[-1]["ts"],
            "start": events[0]["time"],
            "end": events[-1]["time"],
        },
        "crop": {
            **crop,
            "covered": len(in_crop_events),
            "excluded": len(outside),
            "ratio": round(len(in_crop_events) / len(events), 6),
        },
        "totals": {
            "gifts": len(events),
            "uniqueCoords": len({(r["x"], r["y"]) for r in events}),
            "uniqueCoordsInCrop": len(coord_events),
            "senders": len(senders),
            "batches15s": batches,
            "withinCity30": within_30,
            "withinCity30Ratio": round(within_30 / len(events), 4),
            "top10Count": sum(h["count"] for h in hotspots[:10]),
        },
        "hourly": hourly,
        "hourSpanEnd": hour_span_end,
        "cutoff": {"ms": cutoff_ms, "time": fmt_hms(cutoff_ms), "hm": fmt_hm(cutoff_ms)},
        "chat": chat_meta,
        "sentBySelf": sum(1 for r in events if r["uid"] == uid),
        "outliers": [
            {"time": r["time"], "x": r["x"], "y": r["y"], "uid": r["uid"], "name": r["name"]} for r in outside
        ],
        "mapEntities": {
            "source": f"901 GET_WORLD_INFO snapshots, filtered k={server}",
            "latest901": fmt_hms(latest_901) if latest_901 else None,
            "totalInCrop": entity_count,
            "byType": {str(k): v for k, v in sorted(type_counts.items())},
            "ownAllianceCities": own_cities,
            "monsters": sum(type_counts[t] for t in monster_types),
        },
        "pointType": args.point_type if args.kind == "chip" else None,
        "footnote": footnote,
        "footSrc": foot_src,
        "files": file_stats,
    }

    out_dir = Path(args.out) if args.out else Path.cwd() / "artifacts" / f"{args.kind}-hotspot-{uid}-{date_compact}"
    out_dir.mkdir(parents=True, exist_ok=True)
    data = {
        "meta": meta,
        "landings": events,
        "hotspots": hotspots,
        "senders": senders,
        "entities": rich_entities,
        "chat": {"meta": chat_meta, "keyClaims": key_claims, "topCatalyst": top_catalyst} if chat_enabled_final else None,
    }
    (out_dir / "data.json").write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")

    payload = {
        "meta": {
            "kind": meta["kind"],
            "kindLabel": meta["kindLabel"],
            "kpiLabel": meta["kpiLabel"],
            "unit": meta["unit"],
            "senderLabel": meta["senderLabel"],
            "protocol": meta["protocol"],
            "protocolShort": meta["protocolShort"],
            "protoVerb": meta["protoVerb"],
            "player": meta["player"],
            "world": meta["world"],
            "date": meta["date"],
            "window": meta["window"],
            "crop": meta["crop"],
            "totals": meta["totals"],
            "hourly": meta["hourly"],
            "hourSpanEnd": meta["hourSpanEnd"],
            "cutoff": meta["cutoff"],
            "chat": meta["chat"],
            "outliers": meta["outliers"],
            "mapEntities": meta["mapEntities"],
            "footnote": meta["footnote"],
            "footSrc": meta["footSrc"],
        },
        "landings": [
            [r["ts"], r["time"], r["x"], r["y"], r["uid"], r["name"], 1 if r["inCrop"] else 0] for r in events
        ],
        "hotspots": hotspots,
        "senders": senders,
        "entities": compact_entities,
        "chat": {
            "keyClaims": [[e["ts"], e["time"], e["player"], e["giver"], 1 if e["self"] else 0] for e in key_claims],
            "topCatalyst": [[e["ts"], e["time"], e["player"], e["count"], 1 if e["self"] else 0] for e in top_catalyst],
        } if chat_enabled_final else None,
    }

    template_path = Path(__file__).resolve().parent.parent / "assets" / "hotspot-template.html"
    html_text = template_path.read_text(encoding="utf-8")
    blob = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    html_text = html_text.replace("/*__DATA__*/", blob)
    (out_dir / "hotspot.html").write_text(html_text, encoding="utf-8")

    print(json.dumps({
        "out": str(out_dir),
        "kind": args.kind,
        "server": server,
        "window": meta["window"],
        "cutoff": meta["cutoff"],
        "crop": meta["crop"],
        "totals": meta["totals"],
        "hourSpanEnd": meta["hourSpanEnd"],
        "mapEntities": meta["mapEntities"],
        "chat": {
            "enabled": chat_meta["enabled"],
            "room": chat_meta["room"],
            "keyClaim": chat_meta["keyClaim"]["total"],
            "topCatalyst": chat_meta["topCatalyst"]["total"],
            "selfKeyClaim": chat_meta["keyClaim"]["selfCount"],
            "selfTopCatalyst": chat_meta["topCatalyst"]["selfCount"],
            "openBoxRequests": chat_meta["openBoxRequests"],
        },
        "top5": hotspots[:5],
        "outliers": meta["outliers"],
        "files": file_stats,
    }, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
