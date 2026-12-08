"""Classify router hosts and map them to HA icons / pictures."""

from __future__ import annotations

import re
from typing import Any

# Router terminal_type samples observed on TL-7DR7270.
TERMINAL_TYPE_KIND: dict[str, str] = {
    "1": "phone",
    "2": "tablet",
    "3": "pc",
    "4": "laptop",
    "5": "tv",
    "6": "printer",
    "10": "camera",
    "11": "doorbell",
    "21": "iot",
}

# device_type=1 is mesh/AP/router entry on this firmware.
DEVICE_TYPE_KIND: dict[str, str] = {
    "1": "router",
}

HOSTNAME_RULES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"iphone|android|phone|手机|huawei|xiaomi.?1[0-9]|redmi", re.I), "phone"),
    (re.compile(r"ipad|tablet|pad|平板", re.I), "tablet"),
    (re.compile(r"camera|cam[_-]|摄像头|ipc", re.I), "camera"),
    (re.compile(r"doorbell|门铃", re.I), "doorbell"),
    (re.compile(r"\btv\b|television|电视|smart.?tv", re.I), "tv"),
    (re.compile(r"printer|打印|laserjet", re.I), "printer"),
    (re.compile(r"router|xdr|易展|mesh|\bap\b|archer|decou", re.I), "router"),
    (
        re.compile(
            r"tasmota|miio|esp|iot|airpurifier|purifier|zhimi|shelly|sonoff",
            re.I,
        ),
        "iot",
    ),
    (re.compile(r"desktop|laptop|macbook|thinkpad|电脑|pc-", re.I), "pc"),
]

KIND_LABELS: dict[str, str] = {
    "phone": "手机",
    "tablet": "平板",
    "pc": "电脑",
    "laptop": "笔记本",
    "camera": "摄像头",
    "doorbell": "门铃",
    "router": "路由/AP",
    "tv": "电视",
    "printer": "打印机",
    "iot": "智能设备",
    "unknown": "未知设备",
}

KIND_ICONS: dict[str, str] = {
    "phone": "mdi:cellphone",
    "tablet": "mdi:tablet",
    "pc": "mdi:desktop-classic",
    "laptop": "mdi:laptop",
    "camera": "mdi:cctv",
    "doorbell": "mdi:doorbell-video",
    "router": "mdi:router-wireless",
    "tv": "mdi:television",
    "printer": "mdi:printer",
    "iot": "mdi:chip",
    "unknown": "mdi:lan-connect",
}

KIND_ICONS_OFFLINE: dict[str, str] = {
    **KIND_ICONS,
    "unknown": "mdi:lan-disconnect",
}


def classify_device(
    *,
    hostname: str = "",
    name: str = "",
    terminal_type: str | int | None = None,
    device_type: str | int | None = None,
) -> dict[str, str]:
    """Return kind / label / icon for a router host."""
    text = f"{hostname or ''} {name or ''}".strip()
    kind = "unknown"

    for pattern, matched in HOSTNAME_RULES:
        if text and pattern.search(text):
            kind = matched
            break
    else:
        dt = str(device_type if device_type is not None else "")
        if dt in DEVICE_TYPE_KIND:
            kind = DEVICE_TYPE_KIND[dt]
        else:
            tt = str(terminal_type if terminal_type is not None else "")
            kind = TERMINAL_TYPE_KIND.get(tt, "unknown")

    return {
        "kind": kind,
        "kind_label": KIND_LABELS.get(kind, KIND_LABELS["unknown"]),
        "icon": KIND_ICONS.get(kind, KIND_ICONS["unknown"]),
        "icon_offline": KIND_ICONS_OFFLINE.get(kind, KIND_ICONS_OFFLINE["unknown"]),
        "picture": f"{kind}.svg",
    }


def enrich_device(raw: dict[str, Any]) -> dict[str, Any]:
    """Attach classification fields onto a device dict."""
    info = classify_device(
        hostname=str(raw.get("hostname") or ""),
        name=str(raw.get("name") or ""),
        terminal_type=raw.get("terminal_type"),
        device_type=raw.get("device_type"),
    )
    out = dict(raw)
    out.update(info)
    return out
