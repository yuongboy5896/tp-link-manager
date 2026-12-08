"""Switch: treat duration limit enabled as a switch."""

from __future__ import annotations

from homeassistant.components.switch import SwitchEntity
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
    entities = [
        DurationLimitSwitch(coordinator, router, entry, d["mac"])
        for d in coordinator.data.get("devices", [])
    ]
    async_add_entities(entities)


class DurationLimitSwitch(CoordinatorEntity[TPLinkCoordinator], SwitchEntity):
    _attr_has_entity_name = True
    _attr_name = "启用上网时长限制"
    _attr_icon = "mdi:timer-lock"

    def __init__(self, coordinator, router, entry, mac: str) -> None:
        super().__init__(coordinator)
        self._router = router
        self._mac = mac
        self._attr_unique_id = f"{mac}_duration_enabled"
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

    @property
    def is_on(self) -> bool:
        return (self._policy.get("online_duration") or {}).get("mode") == "limit"

    async def async_turn_on(self, **kwargs) -> None:
        minutes = (self._policy.get("online_duration") or {}).get("daily_minutes") or 120
        await self._router.set_online_duration(
            self._mac, unlimited=False, daily_minutes=int(minutes)
        )
        await self.coordinator.async_request_refresh()

    async def async_turn_off(self, **kwargs) -> None:
        await self._router.set_online_duration(self._mac, unlimited=True)
        await self.coordinator.async_request_refresh()
