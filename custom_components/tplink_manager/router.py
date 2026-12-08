"""TP-Link TL-7DR7270 behave_manage client (async)."""

from __future__ import annotations

import hashlib
import json
from typing import Any
from urllib.parse import quote, unquote

import aiohttp

from .const import APP_TYPE_GAME, APP_TYPE_VIDEO
from .device_icons import enrich_device

WEEK_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]


def normalize_mac(mac: str) -> str:
    return str(mac or "").strip().upper().replace(":", "-")


def mac_lower(mac: str) -> str:
    return normalize_mac(mac).lower()


def flatten_table(rows: Any) -> list[dict[str, Any]]:
    if not isinstance(rows, list):
        return []
    out: list[dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        for key, fields in row.items():
            item = {"key": key}
            if isinstance(fields, dict):
                item.update(fields)
            out.append(item)
    return out


def encode_json_body(obj: Any) -> str:
    def _enc(_k: str, v: Any) -> Any:
        return quote(v, safe="") if isinstance(v, str) else v

    return json.dumps(obj, default=str, ensure_ascii=False, separators=(",", ":"))
    # HA/aiohttp: router accepts plain JSON for most ops; browser encodes strings.
    # Keep a second path if needed — primary uses plain JSON like our successful probes.


def decode_deep(value: Any) -> Any:
    if isinstance(value, str):
        try:
            return unquote(value)
        except Exception:
            return value
    if isinstance(value, list):
        return [decode_deep(v) for v in value]
    if isinstance(value, dict):
        return {k: decode_deep(v) for k, v in value.items()}
    return value


def weekday_to_days(weekday: Any) -> dict[str, bool]:
    try:
        bits = int(weekday)
    except (TypeError, ValueError):
        bits = 0
    return {k: bool((bits >> i) & 1) for i, k in enumerate(WEEK_KEYS)}


def days_to_weekday(days: dict[str, bool] | None) -> str:
    days = days or {}
    mask = 0
    for i, k in enumerate(WEEK_KEYS):
        if days.get(k):
            mask |= 1 << i
    return str(mask)


def parse_time_section(section: Any) -> tuple[str, str]:
    raw = section[0] if isinstance(section, list) and section else section
    if not raw:
        return "00:00", "23:59"
    text = str(raw)
    if "-" in text and ":" in text:
        a, b = text.split("-", 1)
        return a, b
    parts = text.split(",")
    a = parts[0].zfill(4)
    b = (parts[1] if len(parts) > 1 else a).zfill(4)
    return f"{a[:2]}:{a[2:4]}", f"{b[:2]}:{b[2:4]}"


def to_time_section(start: str, end: str) -> str:
    def hhmm(clock: str) -> str:
        parts = str(clock or "00:00").split(":")
        return f"{int(parts[0]):02d}{int(parts[1]):02d}"

    return f"{hhmm(start)},{hhmm(end)}"


class RouterError(Exception):
    def __init__(self, message: str, code: int | None = None, payload: Any = None):
        super().__init__(message)
        self.code = code
        self.payload = payload


class TPLinkRouter:
    def __init__(
        self,
        host: str,
        password: str,
        session: aiohttp.ClientSession,
        timeout: float = 10.0,
    ) -> None:
        self.host = host.replace("http://", "").replace("https://", "").rstrip("/")
        self.password = password
        self.session = session
        self.timeout = timeout
        self.stok = ""
        self.base = f"http://{self.host}"

    async def _request(self, path: str, body: dict[str, Any]) -> dict[str, Any]:
        url = f"{self.base}{path}"
        try:
            async with self.session.post(
                url,
                data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
                headers={
                    "Content-Type": "application/json; charset=UTF-8",
                    "Referer": f"{self.base}/",
                    "Accept": "application/json",
                },
                timeout=aiohttp.ClientTimeout(total=self.timeout),
            ) as resp:
                text = await resp.text()
        except Exception as err:  # noqa: BLE001
            raise RouterError(f"请求失败: {err}") from err
        try:
            data = json.loads(text)
        except json.JSONDecodeError as err:
            raise RouterError("路由器返回非 JSON") from err
        return decode_deep(data)

    async def ds(self, body: dict[str, Any]) -> dict[str, Any]:
        if not self.stok:
            await self.login()
        path = f"/stok={quote(self.stok, safe='')}/ds"
        data = await self._request(path, body)
        if data.get("error_code") == -40401:
            await self.login()
            path = f"/stok={quote(self.stok, safe='')}/ds"
            data = await self._request(path, body)
        code = data.get("error_code")
        if code != 0:
            raise RouterError(f"路由器错误码 {code}", code=code, payload=data)
        return data

    async def login(self) -> dict[str, Any]:
        info = await self._request(
            "/",
            {"method": "do", "user_management": {"get_encrypt_info": None}},
        )
        if info.get("error_code") != 0:
            raise RouterError(f"获取加密信息失败: {info.get('error_code')}")
        types = info.get("encrypt_type") or []
        use_type3 = ("3" in types) if isinstance(types, list) else types == "3"
        nonce = info.get("nonce") or ""
        login_body: dict[str, Any] = {"method": "do", "login": {}}
        if use_type3:
            pwd = hashlib.md5(f"{self.password}:{nonce}".encode()).hexdigest()
            login_body["login"] = {"password": pwd, "encrypt_type": "3"}
        else:
            raise RouterError("当前固件未使用 encrypt_type=3，暂不支持")
        data = await self._request("/", login_body)
        if data.get("error_code") != 0 or not data.get("stok"):
            raise RouterError(
                "登录失败（密码错误或未授权）"
                if data.get("error_code") == -40401
                else f"登录失败: {data.get('error_code')}"
            )
        self.stok = unquote(str(data["stok"]))
        return {"ok": True}

    async def list_devices(self) -> list[dict[str, Any]]:
        data = await self.ds(
            {"method": "get", "hosts_info": {"table": ["online_host", "offline_host"]}}
        )
        hi = data.get("hosts_info") or {}
        online = flatten_table(hi.get("online_host"))
        offline = flatten_table(hi.get("offline_host"))
        merged: dict[str, dict[str, Any]] = {}
        for raw, is_online in [(x, False) for x in offline] + [(x, True) for x in online]:
            mac = normalize_mac(raw.get("mac", ""))
            if not mac:
                continue
            merged[mac] = enrich_device(
                {
                    "key": raw.get("key", ""),
                    "name": raw.get("hostname") or raw.get("name") or "匿名主机",
                    "hostname": raw.get("hostname") or "",
                    "ip": raw.get("ip") or "",
                    "mac": mac,
                    "online": is_online,
                    "type": str(raw.get("type") or ""),
                    "device_type": str(raw.get("device_type") or ""),
                    "terminal_type": str(raw.get("terminal_type") or ""),
                    "terminal_brand": str(raw.get("terminal_brand") or ""),
                    "terminal_os": str(raw.get("terminal_os") or ""),
                    "terminal_model": str(raw.get("terminal_model") or ""),
                }
            )
        return sorted(
            merged.values(),
            key=lambda d: (not d["online"], d["name"]),
        )

    async def _load_behavior(self) -> dict[str, list[dict[str, Any]]]:
        time_j, rule_j, ip_j = (
            await self.ds({"method": "get", "behave_manage": {"table": "time_mngt"}}),
            await self.ds({"method": "get", "behave_manage": {"table": "rule"}}),
            await self.ds({"method": "get", "behave_manage": {"table": "ipgroup"}}),
        )
        return {
            "times": flatten_table(time_j.get("behave_manage", {}).get("time_mngt")),
            "rules": flatten_table(rule_j.get("behave_manage", {}).get("rule")),
            "ipgroups": flatten_table(ip_j.get("behave_manage", {}).get("ipgroup")),
        }

    async def _load_app_rules(self) -> list[dict[str, Any]]:
        data = await self.ds({"method": "get", "behave_manage": {"table": "app_rule"}})
        return flatten_table(data.get("behave_manage", {}).get("app_rule"))

    async def _load_app_name_map(self) -> dict[str, str]:
        if getattr(self, "_app_name_map", None):
            return self._app_name_map
        data = await self.ds({"method": "get", "behave_manage": {"table": "app_list"}})
        mapping: dict[str, str] = {"65535": "其他"}
        for app in flatten_table(data.get("behave_manage", {}).get("app_list")):
            app_id = str(app.get("id") or "")
            if app_id:
                mapping[app_id] = str(app.get("name") or app_id)
        self._app_name_map = mapping
        return mapping

    @staticmethod
    def _parse_today_stat(
        stat: dict[str, Any] | None, name_map: dict[str, str]
    ) -> dict[str, Any]:
        hourly = [int(float(x or 0)) for x in (stat or {}).get("online_time") or []]
        online_minutes = sum(hourly)
        apps: list[dict[str, Any]] = []
        for item in (stat or {}).get("apps_time") or []:
            if not isinstance(item, dict):
                continue
            for app_id, mins in item.items():
                try:
                    minutes = int(float(mins or 0))
                except (TypeError, ValueError):
                    minutes = 0
                if minutes <= 0:
                    continue
                apps.append(
                    {
                        "id": str(app_id),
                        "name": name_map.get(str(app_id), f"应用 {app_id}"),
                        "minutes": minutes,
                    }
                )
        apps.sort(key=lambda a: (-a["minutes"], a["name"]))
        return {
            "available": True,
            "online_minutes": online_minutes,
            "hourly_minutes": hourly,
            "apps": apps,
        }

    async def get_today_usage(self, mac: str) -> dict[str, Any]:
        mac_l = mac_lower(mac)
        if not mac_l:
            raise RouterError("缺少设备 MAC")
        stat_j, name_map = (
            await self.ds(
                {
                    "method": "do",
                    "behave_manage": {"get_today_stat_data": {"mac": mac_l}},
                }
            ),
            await self._load_app_name_map(),
        )
        return self._parse_today_stat(
            (stat_j.get("behave_manage") or {}).get("today_stat_data"),
            name_map,
        )

    @staticmethod
    def _parse_limit(limit: Any) -> dict[str, Any]:
        raw = limit if isinstance(limit, list) else []
        mins: list[int] = []
        for i in range(7):
            v = raw[i] if i < len(raw) else -1
            if v is None or str(v) == "-1":
                mins.append(-1)
            else:
                try:
                    mins.append(int(v))
                except (TypeError, ValueError):
                    mins.append(-1)
        unlimited = all(m < 0 for m in mins)
        daily = None if unlimited else next((m for m in mins if m >= 0), None)
        return {
            "unlimited": unlimited,
            "mode": "unlimited" if unlimited else "limit",
            "minutes_per_day": mins,
            "daily_minutes": daily,
        }

    @staticmethod
    def _limit_from_daily(minutes: int | None, unlimited: bool) -> list[int]:
        if unlimited or minutes is None or int(minutes) < 0:
            return [-1] * 7
        n = max(0, min(24 * 60, int(minutes)))
        return [n] * 7

    def _find_mac_rule(
        self, rules: list[dict[str, Any]], mac: str
    ) -> dict[str, Any] | None:
        mac_n = normalize_mac(mac)
        for rule in rules:
            if str(rule.get("addr_type")) == "1" and normalize_mac(rule.get("addr", "")) == mac_n:
                return rule
        return None

    async def list_time_windows(self, mac: str) -> list[dict[str, Any]]:
        mac_n = normalize_mac(mac)
        bundle = await self._load_behavior()
        time_map = {t["key"]: t for t in bundle["times"]}
        rule = self._find_mac_rule(bundle["rules"], mac_n)
        if not rule:
            return []
        out = []
        for tkey in rule.get("time") or []:
            if not tkey or tkey == "any_time":
                continue
            t = time_map.get(tkey)
            if not t:
                continue
            start, end = parse_time_section(t.get("time_section"))
            out.append(
                {
                    "key": t["key"],
                    "name": t.get("name") or t["key"],
                    "mac": mac_n,
                    "start_time": start,
                    "end_time": end,
                    "days": weekday_to_days(t.get("weekday")),
                    "system": t.get("flag") == "system",
                    "rule_key": rule["key"],
                }
            )
        return out

    def _policy_from_cache(
        self,
        device: dict[str, Any],
        bundle: dict[str, list[dict[str, Any]]],
        app_rules: list[dict[str, Any]],
    ) -> dict[str, Any]:
        mac_n = normalize_mac(device["mac"])
        rule = self._find_mac_rule(bundle["rules"], mac_n)
        forbid = {str(x) for x in (rule.get("forbid_app_type") if rule else []) or []}
        time_map = {t["key"]: t for t in bundle["times"]}

        def pick_app(type_id: str, label: str) -> dict[str, Any]:
            ar = next(
                (
                    a
                    for a in app_rules
                    if normalize_mac(a.get("addr", "")) == mac_n
                    and str(type_id) in [str(x) for x in (a.get("app_type") or [])]
                ),
                None,
            )
            if str(type_id) in forbid:
                return {
                    "type_id": str(type_id),
                    "label": label,
                    "mode": "forbid",
                    "daily_minutes": None,
                    "key": ar["key"] if ar else None,
                }
            if ar:
                lim = self._parse_limit(ar.get("limit"))
                return {
                    "type_id": str(type_id),
                    "label": label,
                    "mode": lim["mode"],
                    "daily_minutes": lim["daily_minutes"],
                    "key": ar["key"],
                }
            return {
                "type_id": str(type_id),
                "label": label,
                "mode": "unlimited",
                "daily_minutes": None,
                "key": None,
            }

        windows: list[dict[str, Any]] = []
        if rule:
            for tkey in rule.get("time") or []:
                if not tkey or tkey == "any_time":
                    continue
                t = time_map.get(tkey)
                if not t:
                    continue
                start, end = parse_time_section(t.get("time_section"))
                windows.append(
                    {
                        "key": t["key"],
                        "name": t.get("name") or t["key"],
                        "mac": mac_n,
                        "start_time": start,
                        "end_time": end,
                        "days": weekday_to_days(t.get("weekday")),
                        "system": t.get("flag") == "system",
                        "rule_key": rule["key"],
                    }
                )

        return {
            "device": device,
            "rule_key": rule["key"] if rule else None,
            "online_duration": self._parse_limit(rule.get("limit") if rule else None),
            "apps": {
                "game": pick_app(APP_TYPE_GAME, "游戏"),
                "video": pick_app(APP_TYPE_VIDEO, "视频直播"),
            },
            "time_windows": windows,
        }

    async def _attach_usage(self, policy: dict[str, Any], mac: str) -> dict[str, Any]:
        try:
            policy["usage"] = await self.get_today_usage(mac)
        except RouterError as err:
            policy["usage"] = {
                "available": False,
                "online_minutes": 0,
                "hourly_minutes": [],
                "apps": [],
                "error": str(err),
            }
        return policy

    async def get_device_policy(self, mac: str) -> dict[str, Any]:
        mac_n = normalize_mac(mac)
        devices = await self.list_devices()
        device = next(
            (d for d in devices if d["mac"] == mac_n),
            {"mac": mac_n, "name": mac_n, "ip": "", "online": False},
        )
        bundle = await self._load_behavior()
        app_rules = await self._load_app_rules()
        policy = self._policy_from_cache(device, bundle, app_rules)
        return await self._attach_usage(policy, mac_n)

    async def get_all_policies(self) -> dict[str, Any]:
        devices = await self.list_devices()
        bundle = await self._load_behavior()
        app_rules = await self._load_app_rules()
        policies: dict[str, dict[str, Any]] = {}
        for d in devices:
            policy = self._policy_from_cache(d, bundle, app_rules)
            policies[d["mac"]] = await self._attach_usage(policy, d["mac"])
        return {"devices": devices, "policies": policies}

    async def _ensure_device_rule(self, mac: str, time_key: str | None = None) -> str:
        mac_n = normalize_mac(mac)
        mac_l = mac_lower(mac_n)
        bundle = await self._load_behavior()
        existing = self._find_mac_rule(bundle["rules"], mac_n)
        if existing:
            if not time_key:
                return existing["key"]
            times = list(existing.get("time") or [])
            if time_key not in times:
                times.append(time_key)
                await self.ds(
                    {"method": "set", "behave_manage": {existing["key"]: {"time": times}}}
                )
            return existing["key"]

        rkey = f"rule_{mac_l.replace('-', '')}"
        para = {
            "enable": "1",
            "name": rkey,
            "addr_type": "1",
            "addr": mac_l,
            "time": [time_key] if time_key else [],
            "limit": ["-1"] * 7,
            "rate_limit_enable": "0",
            "up_limit": "",
            "down_limit": "",
            "appdist_enable": "0",
            "app_id": [],
            "app_type": [],
            "forbid_app_type": [],
            "web_filter_enable": "0",
            "filter_action": "0",
            "websort": [],
            "web_security_enable": "0",
            "web_submit": "1",
            "file_ext": [],
        }
        await self.ds(
            {
                "method": "add",
                "behave_manage": {"name": rkey, "table": "rule", "para": para},
            }
        )
        return rkey

    async def set_online_duration(
        self, mac: str, *, unlimited: bool = False, daily_minutes: int | None = None
    ) -> dict[str, Any]:
        mac_n = normalize_mac(mac)
        limit = self._limit_from_daily(daily_minutes, unlimited)
        await self._ensure_device_rule(mac_n)
        bundle = await self._load_behavior()
        rule = self._find_mac_rule(bundle["rules"], mac_n)
        if not rule:
            raise RouterError("无法创建设备规则")
        await self.ds({"method": "set", "behave_manage": {rule["key"]: {"limit": limit}}})
        return {"ok": True, "limit": limit}

    async def _next_app_rule_key(self, existing: list[dict[str, Any]]) -> str:
        used = {r["key"] for r in existing}
        for i in range(1, 10000):
            key = f"app_rule_{i}"
            if key not in used:
                return key
        return f"app_rule_{int(__import__('time').time())}"

    async def set_app_control(
        self,
        mac: str,
        *,
        game: dict[str, Any] | None = None,
        video: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        mac_n = normalize_mac(mac)
        mac_l = mac_lower(mac_n)
        await self._ensure_device_rule(mac_n)
        bundle = await self._load_behavior()
        rule = self._find_mac_rule(bundle["rules"], mac_n)
        if not rule:
            raise RouterError("无法创建设备规则")
        app_rules = await self._load_app_rules()
        forbid = {str(x) for x in (rule.get("forbid_app_type") or [])}
        app_types = {str(x) for x in (rule.get("app_type") or [])}

        specs = [
            (game, APP_TYPE_GAME),
            (video, APP_TYPE_VIDEO),
        ]
        for spec, type_id in specs:
            if not spec or not spec.get("mode"):
                continue
            mode = spec["mode"]
            existing = next(
                (
                    a
                    for a in app_rules
                    if normalize_mac(a.get("addr", "")) == mac_n
                    and str(type_id) in [str(x) for x in (a.get("app_type") or [])]
                ),
                None,
            )
            if mode == "forbid":
                forbid.add(str(type_id))
                app_types.add(str(type_id))
                if existing:
                    await self.ds(
                        {"method": "delete", "behave_manage": {"name": [existing["key"]]}}
                    )
            elif mode == "unlimited":
                forbid.discard(str(type_id))
                if existing:
                    await self.ds(
                        {"method": "delete", "behave_manage": {"name": [existing["key"]]}}
                    )
            elif mode == "limit":
                forbid.discard(str(type_id))
                app_types.add(str(type_id))
                limit = self._limit_from_daily(spec.get("daily_minutes"), False)
                if existing:
                    await self.ds(
                        {
                            "method": "set",
                            "behave_manage": {
                                existing["key"]: {
                                    "limit": limit,
                                    "app_type": [str(type_id)],
                                }
                            },
                        }
                    )
                else:
                    app_rules = await self._load_app_rules()
                    key = await self._next_app_rule_key(app_rules)
                    await self.ds(
                        {
                            "method": "add",
                            "behave_manage": {
                                "name": key,
                                "table": "app_rule",
                                "para": {
                                    "addr": mac_l,
                                    "app_id": [],
                                    "app_type": [str(type_id)],
                                    "limit": limit,
                                    "time": [],
                                },
                            },
                        }
                    )

        await self.ds(
            {
                "method": "set",
                "behave_manage": {
                    rule["key"]: {
                        "forbid_app_type": list(forbid),
                        "app_type": list(app_types),
                        "appdist_enable": "1"
                        if forbid or app_types
                        else rule.get("appdist_enable") or "0",
                    }
                },
            }
        )
        return {"ok": True}

    async def create_time_window(
        self,
        mac: str,
        *,
        name: str,
        start_time: str,
        end_time: str,
        days: dict[str, bool],
    ) -> dict[str, Any]:
        mac_n = normalize_mac(mac)
        bundle = await self._load_behavior()
        used = {t["key"] for t in bundle["times"]}
        idx = 1
        while f"time_mngt_{idx}" in used:
            idx += 1
        tkey = f"time_mngt_{idx}"
        await self.ds(
            {
                "method": "add",
                "behave_manage": {
                    "name": tkey,
                    "table": "time_mngt",
                    "para": {
                        "name": str(name)[:32],
                        "weekday": days_to_weekday(days),
                        "time_section": [to_time_section(start_time, end_time)],
                        "flag": "user",
                    },
                },
            }
        )
        await self._ensure_device_rule(mac_n, tkey)
        return {"ok": True, "key": tkey}

    async def update_time_window(
        self,
        key: str,
        *,
        name: str,
        start_time: str,
        end_time: str,
        days: dict[str, bool],
        mac: str | None = None,
    ) -> dict[str, Any]:
        await self.ds(
            {
                "method": "set",
                "behave_manage": {
                    key: {
                        "name": str(name)[:32],
                        "weekday": days_to_weekday(days),
                        "time_section": [to_time_section(start_time, end_time)],
                        "flag": "user",
                    }
                },
            }
        )
        if mac:
            await self._ensure_device_rule(normalize_mac(mac), key)
        return {"ok": True}

    async def delete_time_window(self, key: str) -> dict[str, Any]:
        bundle = await self._load_behavior()
        for rule in bundle["rules"]:
            times = list(rule.get("time") or [])
            if key not in times:
                continue
            await self.ds(
                {
                    "method": "set",
                    "behave_manage": {
                        rule["key"]: {"time": [t for t in times if t != key]}
                    },
                }
            )
        await self.ds({"method": "delete", "behave_manage": {"name": [key]}})
        return {"ok": True}
