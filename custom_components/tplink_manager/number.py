"""Number entities for duration minutes."""

from __future__ import annotations

from homeassistant.components.number import NumberEntity, NumberMode
from homeassistant.config_entries import ConfigEntry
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
    router = data["router"]
    entities: list[NumberEntity] = []
    for device in coordinator.data.get("devices", []):
        mac = device["mac"]
        entities.append(OnlineDurationNumber(coordinator, router, entry, mac))
        entities.append(GameMinutesNumber(coordinator, router, entry, mac))
        entities.append(VideoMinutesNumber(coordinator, router, entry, mac))
    async_add_entities(entities)


class _MinutesBase(CoordinatorEntity[TPLinkCoordinator], NumberEntity):
    _attr_has_entity_name = True
    _attr_native_min_value = 0
    _attr_native_max_value = 1440
    _attr_native_step = 5
    _attr_mode = NumberMode.BOX
    _attr_native_unit_of_measurement = "min"

    def __init__(self, coordinator, router, entry, mac: str) -> None:
        super().__init__(coordinator)
        self._router = router
        self._mac = mac
        self._entry = entry
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, mac)},
            name=self._name,
            manufacturer="TP-Link",
            model=self._kind_label,
            via_device=(DOMAIN, entry.entry_id),
        )

    @property
    def _device(self) -> dict:
        for d in self.coordinator.data.get("devices", []):
            if d["mac"] == self._mac:
                return d
        return {}

    @property
    def _name(self) -> str:
        return self._device.get("name") or self._mac

    @property
    def _kind_label(self) -> str:
        return self._device.get("kind_label") or "TL-7DR7270 客户端"

    @property
    def _policy(self) -> dict:
        return self.coordinator.data.get("policies", {}).get(self._mac, {})


class OnlineDurationNumber(_MinutesBase):
    _attr_name = "每日上网分钟"
    _attr_icon = "mdi:timer"

    def __init__(self, coordinator, router, entry, mac) -> None:
        super().__init__(coordinator, router, entry, mac)
        self._attr_unique_id = f"{mac}_online_minutes"

    @property
    def native_value(self) -> float:
        dur = self._policy.get("online_duration") or {}
        if dur.get("mode") == "limit" and dur.get("daily_minutes") is not None:
            return float(dur["daily_minutes"])
        return 0.0

    async def async_set_native_value(self, value: float) -> None:
        minutes = int(value)
        await self._router.set_online_duration(
            self._mac,
            unlimited=minutes <= 0,
            daily_minutes=None if minutes <= 0 else minutes,
        )
        await self.coordinator.async_request_refresh()


class GameMinutesNumber(_MinutesBase):
    _attr_name = "游戏每日分钟"
    _attr_icon = "mdi:controller"

    def __init__(self, coordinator, router, entry, mac) -> None:
        super().__init__(coordinator, router, entry, mac)
        self._attr_unique_id = f"{mac}_game_minutes"

    @property
    def native_value(self) -> float:
        app = (self._policy.get("apps") or {}).get("game") or {}
        if app.get("mode") == "limit" and app.get("daily_minutes") is not None:
            return float(app["daily_minutes"])
        return 0.0

    async def async_set_native_value(self, value: float) -> None:
        minutes = int(value)
        mode = "unlimited" if minutes <= 0 else "limit"
        await self._router.set_app_control(
            self._mac,
            game={"mode": mode, "daily_minutes": None if minutes <= 0 else minutes},
        )
        await self.coordinator.async_request_refresh()


class VideoMinutesNumber(_MinutesBase):
    _attr_name = "视频直播每日分钟"
    _attr_icon = "mdi:video"

    def __init__(self, coordinator, router, entry, mac) -> None:
        super().__init__(coordinator, router, entry, mac)
        self._attr_unique_id = f"{mac}_video_minutes"

    @property
    def native_value(self) -> float:
        app = (self._policy.get("apps") or {}).get("video") or {}
        if app.get("mode") == "limit" and app.get("daily_minutes") is not None:
            return float(app["daily_minutes"])
        return 0.0

    async def async_set_native_value(self, value: float) -> None:
        minutes = int(value)
        mode = "unlimited" if minutes <= 0 else "limit"
        await self._router.set_app_control(
            self._mac,
            video={"mode": mode, "daily_minutes": None if minutes <= 0 else minutes},
        )
        await self.coordinator.async_request_refresh()
