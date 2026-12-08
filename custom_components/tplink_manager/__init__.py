"""TP-Link Manager Home Assistant integration."""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

import voluptuous as vol
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import CONF_HOST, CONF_PASSWORD
from homeassistant.core import HomeAssistant, ServiceCall
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .const import (
    ATTR_DAILY_MINUTES,
    ATTR_MAC,
    ATTR_MODE,
    CONF_SCAN_INTERVAL,
    DEFAULT_SCAN_INTERVAL,
    DOMAIN,
    PLATFORMS,
    SERVICE_REFRESH,
    SERVICE_SET_APPS,
    SERVICE_SET_DURATION,
)
from .coordinator import TPLinkCoordinator
from .router import TPLinkRouter

_LOGGER = logging.getLogger(__name__)
_ICONS_REGISTERED = False


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    global _ICONS_REGISTERED
    session = async_get_clientsession(hass)
    router = TPLinkRouter(
        entry.data[CONF_HOST],
        entry.data[CONF_PASSWORD],
        session,
    )
    scan = entry.data.get(CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL)
    coordinator = TPLinkCoordinator(hass, router, scan)
    await coordinator.async_config_entry_first_refresh()

    if not _ICONS_REGISTERED:
        icons_dir = Path(__file__).parent / "icons"
        await hass.http.async_register_static_paths(
            [
                StaticPathConfig(
                    f"/api/{DOMAIN}/icons",
                    str(icons_dir),
                    False,
                )
            ]
        )
        _ICONS_REGISTERED = True

    hass.data.setdefault(DOMAIN, {})
    hass.data[DOMAIN][entry.entry_id] = {
        "coordinator": coordinator,
        "router": router,
    }

    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    _async_register_services(hass)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    unload_ok = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if unload_ok:
        hass.data[DOMAIN].pop(entry.entry_id, None)
    return unload_ok


def _async_register_services(hass: HomeAssistant) -> None:
    if hass.services.has_service(DOMAIN, SERVICE_SET_DURATION):
        return

    async def _get_router() -> TPLinkRouter:
        entries = hass.data.get(DOMAIN) or {}
        if not entries:
            raise ValueError("集成未加载")
        first = next(iter(entries.values()))
        return first["router"]

    async def _refresh_all() -> None:
        for item in (hass.data.get(DOMAIN) or {}).values():
            await item["coordinator"].async_request_refresh()

    async def handle_set_duration(call: ServiceCall) -> None:
        router = await _get_router()
        mode = call.data.get(ATTR_MODE, "limit")
        await router.set_online_duration(
            call.data[ATTR_MAC],
            unlimited=mode == "unlimited",
            daily_minutes=call.data.get(ATTR_DAILY_MINUTES),
        )
        await _refresh_all()

    async def handle_set_apps(call: ServiceCall) -> None:
        router = await _get_router()
        game = None
        video = None
        if "game_mode" in call.data:
            game = {
                "mode": call.data["game_mode"],
                "daily_minutes": call.data.get("game_minutes"),
            }
        if "video_mode" in call.data:
            video = {
                "mode": call.data["video_mode"],
                "daily_minutes": call.data.get("video_minutes"),
            }
        await router.set_app_control(call.data[ATTR_MAC], game=game, video=video)
        await _refresh_all()

    async def handle_refresh(_call: ServiceCall) -> None:
        await _refresh_all()

    hass.services.async_register(
        DOMAIN,
        SERVICE_SET_DURATION,
        handle_set_duration,
        schema=vol.Schema(
            {
                vol.Required(ATTR_MAC): cv.string,
                vol.Required(ATTR_MODE): vol.In(["unlimited", "limit"]),
                vol.Optional(ATTR_DAILY_MINUTES): vol.All(
                    vol.Coerce(int), vol.Range(min=0, max=1440)
                ),
            }
        ),
    )
    hass.services.async_register(
        DOMAIN,
        SERVICE_SET_APPS,
        handle_set_apps,
        schema=vol.Schema(
            {
                vol.Required(ATTR_MAC): cv.string,
                vol.Optional("game_mode"): vol.In(["unlimited", "limit", "forbid"]),
                vol.Optional("game_minutes"): vol.All(
                    vol.Coerce(int), vol.Range(min=0, max=1440)
                ),
                vol.Optional("video_mode"): vol.In(["unlimited", "limit", "forbid"]),
                vol.Optional("video_minutes"): vol.All(
                    vol.Coerce(int), vol.Range(min=0, max=1440)
                ),
            }
        ),
    )
    hass.services.async_register(DOMAIN, SERVICE_REFRESH, handle_refresh)
