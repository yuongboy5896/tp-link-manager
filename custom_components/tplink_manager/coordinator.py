"""Data update coordinator."""

from __future__ import annotations

from datetime import timedelta
import logging
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .const import DOMAIN
from .router import RouterError, TPLinkRouter

_LOGGER = logging.getLogger(__name__)


class TPLinkCoordinator(DataUpdateCoordinator[dict[str, Any]]):
    def __init__(
        self,
        hass: HomeAssistant,
        router: TPLinkRouter,
        scan_interval: int,
    ) -> None:
        super().__init__(
            hass,
            _LOGGER,
            name=DOMAIN,
            update_interval=timedelta(seconds=scan_interval),
        )
        self.router = router

    async def _async_update_data(self) -> dict[str, Any]:
        try:
            return await self.router.get_all_policies()
        except RouterError as err:
            raise UpdateFailed(str(err)) from err
