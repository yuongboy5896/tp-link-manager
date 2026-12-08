"""Select entities for app control modes."""

from __future__ import annotations

from homeassistant.components.select import SelectEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity import DeviceInfo
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import DOMAIN
from .coordinator import TPLinkCoordinator

OPTIONS = ["unlimited", "limit", "forbid"]
DURATION_OPTIONS = ["unlimited", "limit"]


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    data = hass.data[DOMAIN][entry.entry_id]
    coordinator: TPLinkCoordinator = data["coordinator"]
    router = data["router"]
    entities: list[SelectEntity] = []
    for device in coordinator.data.get("devices", []):
        mac = device["mac"]
        entities.append(OnlineDurationModeSelect(coordinator, router, entry, mac))
        entities.append(GameModeSelect(coordinator, router, entry, mac))
        entities.append(VideoModeSelect(coordinator, router, entry, mac))
    async_add_entities(entities)


class _SelectBase(CoordinatorEntity[TPLinkCoordinator], SelectEntity):
    _attr_has_entity_name = True

    def __init__(self, coordinator, router, entry, mac: str) -> None:
        super().__init__(coordinator)
        self._router = router
        self._mac = mac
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


class OnlineDurationModeSelect(_SelectBase):
    _attr_name = "上网时长模式"
    _attr_options = DURATION_OPTIONS
    _attr_icon = "mdi:clock-outline"

    def __init__(self, coordinator, router, entry, mac) -> None:
        super().__init__(coordinator, router, entry, mac)
        self._attr_unique_id = f"{mac}_duration_mode"

    @property
    def current_option(self) -> str | None:
        return (self._policy.get("online_duration") or {}).get("mode") or "unlimited"

    async def async_select_option(self, option: str) -> None:
        minutes = (self._policy.get("online_duration") or {}).get("daily_minutes") or 120
        await self._router.set_online_duration(
            self._mac,
            unlimited=option == "unlimited",
            daily_minutes=None if option == "unlimited" else int(minutes),
        )
        await self.coordinator.async_request_refresh()


class GameModeSelect(_SelectBase):
    _attr_name = "游戏模式"
    _attr_options = OPTIONS
    _attr_icon = "mdi:controller-classic"

    def __init__(self, coordinator, router, entry, mac) -> None:
        super().__init__(coordinator, router, entry, mac)
        self._attr_unique_id = f"{mac}_game_mode"

    @property
    def current_option(self) -> str | None:
        return ((self._policy.get("apps") or {}).get("game") or {}).get("mode") or "unlimited"

    async def async_select_option(self, option: str) -> None:
        minutes = ((self._policy.get("apps") or {}).get("game") or {}).get("daily_minutes") or 60
        await self._router.set_app_control(
            self._mac,
            game={
                "mode": option,
                "daily_minutes": None if option != "limit" else int(minutes),
            },
        )
        await self.coordinator.async_request_refresh()


class VideoModeSelect(_SelectBase):
    _attr_name = "视频直播模式"
    _attr_options = OPTIONS
    _attr_icon = "mdi:video-wireless"

    def __init__(self, coordinator, router, entry, mac) -> None:
        super().__init__(coordinator, router, entry, mac)
        self._attr_unique_id = f"{mac}_video_mode"

    @property
    def current_option(self) -> str | None:
        return ((self._policy.get("apps") or {}).get("video") or {}).get("mode") or "unlimited"

    async def async_select_option(self, option: str) -> None:
        minutes = ((self._policy.get("apps") or {}).get("video") or {}).get("daily_minutes") or 45
        await self._router.set_app_control(
            self._mac,
            video={
                "mode": option,
                "daily_minutes": None if option != "limit" else int(minutes),
            },
        )
        await self.coordinator.async_request_refresh()
