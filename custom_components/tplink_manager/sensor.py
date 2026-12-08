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
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, mac)},
            name=self._device.get("name") or mac,
            manufacturer="TP-Link",
            model="TL-7DR7270",
            via_device=(DOMAIN, entry.entry_id),
        )

    @property
    def _device(self) -> dict:
        for d in self.coordinator.data.get("devices", []):
            if d["mac"] == self._mac:
                return d
        return {"mac": self._mac, "name": self._mac, "online": False, "ip": ""}

    @property
    def _policy(self) -> dict:
        return self.coordinator.data.get("policies", {}).get(self._mac, {})


class DeviceOnlineSensor(_DeviceBase):
    _attr_name = "在线状态"
    _attr_translation_key = "online"

    def __init__(self, coordinator, entry, mac) -> None:
        super().__init__(coordinator, entry, mac)
        self._attr_unique_id = f"{mac}_online"

    @property
    def native_value(self) -> str:
        return "online" if self._device.get("online") else "offline"

    @property
    def extra_state_attributes(self) -> dict:
        return {
            "mac": self._mac,
            "ip": self._device.get("ip"),
            "name": self._device.get("name"),
        }


class DeviceIpSensor(_DeviceBase):
    _attr_name = "IP"
    _attr_icon = "mdi:ip-network"

    def __init__(self, coordinator, entry, mac) -> None:
        super().__init__(coordinator, entry, mac)
        self._attr_unique_id = f"{mac}_ip"

    @property
    def native_value(self) -> str:
        return self._device.get("ip") or "unknown"


class DeviceTodayOnlineSensor(_DeviceBase):
    _attr_name = "今日在线时长"
    _attr_icon = "mdi:clock-outline"
    _attr_native_unit_of_measurement = UnitOfTime.MINUTES
    _attr_state_class = SensorStateClass.TOTAL_INCREASING

    def __init__(self, coordinator, entry, mac) -> None:
        super().__init__(coordinator, entry, mac)
        self._attr_unique_id = f"{mac}_today_online_minutes"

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
    _attr_icon = "mdi:timer-outline"

    def __init__(self, coordinator, entry, mac) -> None:
        super().__init__(coordinator, entry, mac)
        self._attr_unique_id = f"{mac}_duration_policy"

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
    _attr_icon = "mdi:controller-classic"

    def __init__(self, coordinator, entry, mac) -> None:
        super().__init__(coordinator, entry, mac)
        self._attr_unique_id = f"{mac}_game_policy"

    @property
    def native_value(self) -> str:
        app = (self._policy.get("apps") or {}).get("game") or {}
        mode = app.get("mode", "unlimited")
        if mode == "limit":
            return f"limit:{app.get('daily_minutes')}m"
        return mode


class DeviceVideoSensor(_DeviceBase):
    _attr_name = "视频直播控制"
    _attr_icon = "mdi:video-wireless"

    def __init__(self, coordinator, entry, mac) -> None:
        super().__init__(coordinator, entry, mac)
        self._attr_unique_id = f"{mac}_video_policy"

    @property
    def native_value(self) -> str:
        app = (self._policy.get("apps") or {}).get("video") or {}
        mode = app.get("mode", "unlimited")
        if mode == "limit":
            return f"limit:{app.get('daily_minutes')}m"
        return mode
