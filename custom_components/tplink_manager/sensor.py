"""Sensors for TP-Link devices."""

from __future__ import annotations

from homeassistant.components.sensor import (
    SensorEntity,
    SensorStateClass,
)
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import UnitOfTime
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity import DeviceInfo
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import DOMAIN
from .coordinator import TPLinkCoordinator
from .device_icons import KIND_ICONS


def _device_info(entry: ConfigEntry, device: dict) -> DeviceInfo:
    return DeviceInfo(
        identifiers={(DOMAIN, device["mac"])},
        name=device.get("name") or device["mac"],
        manufacturer="TP-Link",
        model=device.get("kind_label") or "TL-7DR7270 客户端",
        via_device=(DOMAIN, entry.entry_id),
        configuration_url=f"http://{entry.data.get('host', '192.168.0.1')}/",
    )


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    data = hass.data[DOMAIN][entry.entry_id]
    coordinator: TPLinkCoordinator = data["coordinator"]
    entities: list[SensorEntity] = []
    for device in coordinator.data.get("devices", []):
        mac = device["mac"]
        entities.append(DeviceOnlineSensor(coordinator, entry, mac))
        entities.append(DeviceIpSensor(coordinator, entry, mac))
        entities.append(DeviceTodayOnlineSensor(coordinator, entry, mac))
        entities.append(DeviceTypeSensor(coordinator, entry, mac))
        entities.append(DeviceDurationSensor(coordinator, entry, mac))
        entities.append(DeviceGameSensor(coordinator, entry, mac))
        entities.append(DeviceVideoSensor(coordinator, entry, mac))
    async_add_entities(entities)


class _DeviceBase(CoordinatorEntity[TPLinkCoordinator], SensorEntity):
    _attr_has_entity_name = True

    def __init__(self, coordinator: TPLinkCoordinator, entry: ConfigEntry, mac: str) -> None:
        super().__init__(coordinator)
        self._mac = mac
        self._entry = entry
        self._attr_device_info = _device_info(entry, self._device)

    @property
    def _device(self) -> dict:
        for d in self.coordinator.data.get("devices", []):
            if d["mac"] == self._mac:
                return d
        return {
            "mac": self._mac,
            "name": self._mac,
            "online": False,
            "ip": "",
            "kind": "unknown",
            "kind_label": "未知设备",
            "icon": KIND_ICONS["unknown"],
            "picture": "unknown.svg",
        }

    @property
    def _policy(self) -> dict:
        return self.coordinator.data.get("policies", {}).get(self._mac, {})

    @property
    def icon(self) -> str | None:
        device = self._device
        if device.get("online"):
            return device.get("icon") or KIND_ICONS["unknown"]
        return device.get("icon_offline") or "mdi:lan-disconnect"


class DeviceOnlineSensor(_DeviceBase):
    _attr_name = "在线状态"

    def __init__(self, coordinator, entry, mac) -> None:
        super().__init__(coordinator, entry, mac)
        self._attr_unique_id = f"{mac}_online"

    @property
    def entity_picture(self) -> str | None:
        picture = self._device.get("picture") or "unknown.svg"
        return f"/api/{DOMAIN}/icons/{picture}"

    @property
    def native_value(self) -> str:
        return "online" if self._device.get("online") else "offline"

    @property
    def extra_state_attributes(self) -> dict:
        d = self._device
        return {
            "mac": self._mac,
            "ip": d.get("ip"),
            "name": d.get("name"),
            "kind": d.get("kind"),
            "kind_label": d.get("kind_label"),
            "terminal_type": d.get("terminal_type"),
            "device_type": d.get("device_type"),
        }


class DeviceIpSensor(_DeviceBase):
    _attr_name = "IP"
    _attr_icon = "mdi:ip-network"

    def __init__(self, coordinator, entry, mac) -> None:
        super().__init__(coordinator, entry, mac)
        self._attr_unique_id = f"{mac}_ip"

    @property
    def icon(self) -> str | None:
        return "mdi:ip-network"

    @property
    def native_value(self) -> str:
        return self._device.get("ip") or "unknown"


class DeviceTypeSensor(_DeviceBase):
    _attr_name = "设备类型"

    def __init__(self, coordinator, entry, mac) -> None:
        super().__init__(coordinator, entry, mac)
        self._attr_unique_id = f"{mac}_device_kind"

    @property
    def entity_picture(self) -> str | None:
        picture = self._device.get("picture") or "unknown.svg"
        return f"/api/{DOMAIN}/icons/{picture}"

    @property
    def native_value(self) -> str:
        return self._device.get("kind_label") or "未知设备"

    @property
    def extra_state_attributes(self) -> dict:
        d = self._device
        return {
            "kind": d.get("kind"),
            "terminal_type": d.get("terminal_type"),
            "device_type": d.get("device_type"),
            "icon": d.get("icon"),
            "picture": d.get("picture"),
        }


class DeviceTodayOnlineSensor(_DeviceBase):
    _attr_name = "今日在线时长"
    _attr_native_unit_of_measurement = UnitOfTime.MINUTES
    _attr_state_class = SensorStateClass.TOTAL_INCREASING

    def __init__(self, coordinator, entry, mac) -> None:
        super().__init__(coordinator, entry, mac)
        self._attr_unique_id = f"{mac}_today_online_minutes"

    @property
    def icon(self) -> str | None:
        return "mdi:clock-outline"

    @property
    def _usage(self) -> dict:
        return self._policy.get("usage") or {}

    @property
    def native_value(self) -> int | None:
        usage = self._usage
        if not usage.get("available"):
            return None
        return int(usage.get("online_minutes") or 0)

    @property
    def extra_state_attributes(self) -> dict:
        usage = self._usage
        apps = usage.get("apps") or []
        return {
            "available": bool(usage.get("available")),
            "apps": apps,
            "top_apps": ", ".join(
                f"{a.get('name')}:{a.get('minutes')}m" for a in apps[:8]
            ),
            "error": usage.get("error"),
        }


class DeviceDurationSensor(_DeviceBase):
    _attr_name = "上网时长策略"

    def __init__(self, coordinator, entry, mac) -> None:
        super().__init__(coordinator, entry, mac)
        self._attr_unique_id = f"{mac}_duration_policy"

    @property
    def icon(self) -> str | None:
        return "mdi:timer-outline"

    @property
    def native_value(self) -> str:
        dur = self._policy.get("online_duration") or {}
        if dur.get("mode") == "limit":
            return f"{dur.get('daily_minutes')} min/day"
        return "unlimited"

    @property
    def extra_state_attributes(self) -> dict:
        return self._policy.get("online_duration") or {}


class DeviceGameSensor(_DeviceBase):
    _attr_name = "游戏控制"

    def __init__(self, coordinator, entry, mac) -> None:
        super().__init__(coordinator, entry, mac)
        self._attr_unique_id = f"{mac}_game_policy"

    @property
    def icon(self) -> str | None:
        return "mdi:controller-classic"

    @property
    def native_value(self) -> str:
        app = (self._policy.get("apps") or {}).get("game") or {}
        mode = app.get("mode", "unlimited")
        if mode == "limit":
            return f"limit:{app.get('daily_minutes')}m"
        return mode


class DeviceVideoSensor(_DeviceBase):
    _attr_name = "视频直播控制"

    def __init__(self, coordinator, entry, mac) -> None:
        super().__init__(coordinator, entry, mac)
        self._attr_unique_id = f"{mac}_video_policy"

    @property
    def icon(self) -> str | None:
        return "mdi:video-wireless"

    @property
    def native_value(self) -> str:
        app = (self._policy.get("apps") or {}).get("video") or {}
        mode = app.get("mode", "unlimited")
        if mode == "limit":
            return f"limit:{app.get('daily_minutes')}m"
        return mode
