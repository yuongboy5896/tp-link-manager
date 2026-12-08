"""Refresh button."""

from __future__ import annotations

from homeassistant.components.button import ButtonEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity import DeviceInfo
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import DOMAIN
from .coordinator import TPLinkCoordinator


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    data = hass.data[DOMAIN][entry.entry_id]
    coordinator: TPLinkCoordinator = data["coordinator"]
    async_add_entities([RefreshButton(coordinator, entry)])


class RefreshButton(ButtonEntity):
    _attr_has_entity_name = True
    _attr_name = "刷新路由器数据"
    _attr_icon = "mdi:refresh"

    def __init__(self, coordinator: TPLinkCoordinator, entry: ConfigEntry) -> None:
        self.coordinator = coordinator
        self._attr_unique_id = f"{entry.entry_id}_refresh"
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, entry.entry_id)},
            name="TP-Link Manager",
            manufacturer="TP-Link",
            model="TL-7DR7270",
        )

    async def async_press(self) -> None:
        await self.coordinator.async_request_refresh()
