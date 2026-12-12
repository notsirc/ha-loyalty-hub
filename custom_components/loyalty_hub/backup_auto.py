"""Automatic backup (ARCHITETTURA §21.7, §21.10, §21.12): admin only, off by default.

One timer at `due_at` (the next 03:30 when due, a second attempt one hour after a
failure, or 10 minutes after the start for a copy that was missed). The rules live in
core/backup.py; this module only does Home Assistant I/O.
"""

from __future__ import annotations

import asyncio
import functools
import logging
from collections.abc import Callable
from datetime import datetime
from typing import Any

from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.event import async_track_point_in_utc_time
from homeassistant.util import dt as dt_util

from .backup_ws import async_make_backup
from .const import DOMAIN, EVENT_BACKUP_COMPLETED, EVENT_BACKUP_FAILED, ISSUE_BACKUP_FAILED
from .core import backup as backup_rules
from .core.errors import LoyaltyError, ValidationError
from .storage import LoyaltyHubData
from .zone_watcher import async_send_notification

_LOGGER = logging.getLogger(__name__)


class AutoBackup:
    """Makes the scheduled copies, retries once and warns the administrators."""

    def __init__(self, hass: HomeAssistant, data: LoyaltyHubData) -> None:
        self.hass = hass
        self.data = data
        self._lock = asyncio.Lock()
        self._unsub_timer: CALLBACK_TYPE | None = None

    @callback
    def async_start(self) -> Callable[[], None]:
        store = self.data.store
        settings, run_at = backup_rules.startup_plan(
            store.backup_auto, dt_util.utcnow(), dt_util.get_default_time_zone()
        )
        if settings != store.backup_auto:
            store.backup_auto = settings
            store.async_schedule_save()
        self._async_schedule(run_at)
        return self.async_stop

    @callback
    def async_stop(self) -> None:
        if self._unsub_timer:
            self._unsub_timer()
            self._unsub_timer = None

    @callback
    def async_settings_saved(self, old: dict[str, Any]) -> None:
        """New settings from the panel: a new folder, password or frequency cancel the
        attempt waiting (§21.12 B)."""
        store = self.data.store
        store.backup_auto = backup_rules.settings_saved(
            old, store.backup_auto, dt_util.utcnow(), dt_util.get_default_time_zone()
        )
        store.async_schedule_save()
        self._async_schedule_due()

    @callback
    def _async_schedule_due(self) -> None:
        due = self.data.store.backup_auto.get("due_at")
        self._async_schedule(dt_util.parse_datetime(due) if due else None)

    @callback
    def _async_schedule(self, when: datetime | None) -> None:
        self.async_stop()
        if when is not None:
            self._unsub_timer = async_track_point_in_utc_time(self.hass, self._async_fire, when)

    @callback
    def _async_fire(self, _now: datetime) -> None:
        self._unsub_timer = None
        self.data.entry.async_create_background_task(
            self.hass, self._async_attempt(), "loyalty_hub automatic backup"
        )

    async def _async_attempt(self) -> None:
        if self.data.store.backup_auto.get("frequency") == backup_rules.FREQ_OFF:
            return
        try:
            await self.async_save(scheduled=True)
        except Exception as exc:  # noqa: BLE001 - every failure is a failed attempt
            # No personal data in the log: only the kind of error.
            detail = exc.message if isinstance(exc, LoyaltyError) else type(exc).__name__
            _LOGGER.warning("Automatic backup failed: %s", detail)
            await self._async_failed(backup_rules.failure_reason(getattr(exc, "code", None)))
        self._async_schedule_due()

    async def _async_failed(self, reason: str) -> None:
        store = self.data.store
        tz = dt_util.get_default_time_zone()
        outcome = backup_rules.after_failure(store.backup_auto, dt_util.utcnow(), reason, tz)
        store.backup_auto = outcome.settings
        store.async_schedule_save()
        if not outcome.failed:
            return  # second attempt in one hour
        settings = store.backup_auto
        ir.async_create_issue(
            self.hass,
            DOMAIN,
            ISSUE_BACKUP_FAILED,
            is_fixable=False,
            severity=ir.IssueSeverity.WARNING,
            translation_key=ISSUE_BACKUP_FAILED,
            translation_placeholders={
                "reason": self.data.translator(None)(f"backup.reason.{settings['failed_reason']}")
            },
        )
        self.hass.bus.async_fire(EVENT_BACKUP_FAILED, backup_rules.failed_event(settings))
        if outcome.notify:
            await self._async_notify_admins(settings, tz)

    async def _async_notify_admins(self, settings: dict[str, Any], tz) -> None:
        """Every active administrator with a phone chosen in Settings > Notifications."""
        store = self.data.store
        for user in await self.hass.auth.async_get_users():
            if not (user.is_admin and user.is_active) or user.system_generated:
                continue
            service = store.get_prefs(user.id).notify_service
            if not service:
                continue
            notification = backup_rules.failure_notification(
                settings, tz, self.data.translator(user.id)
            )
            await async_send_notification(self.hass, service, notification)

    async def async_save(self, scheduled: bool = False) -> None:
        """Make a copy in the chosen folder ("Save now in the folder" or the scheduled run)."""
        async with self._lock:
            store = self.data.store
            settings = dict(store.backup_auto)
            password = settings.get("password")
            if not password:
                raise ValidationError(
                    "the automatic backup needs a password", backup_rules.ERR_PASSWORD_REQUIRED
                )
            folder = await self.hass.async_add_executor_job(
                backup_rules.resolve_folder,
                backup_rules.root_dirs(self.hass.config.config_dir),
                settings["root"],
                settings["path"],
            )
            users = await self.hass.auth.async_get_users()
            admins = [u.id for u in users if u.is_admin and u.is_active and not u.system_generated]
            cards = backup_rules.select_cards_auto(
                store.cards.values(), admins, self.data.admin_full_access
            )
            name, blob = await async_make_backup(
                self.hass,
                self.data,
                cards,
                scope=backup_rules.SCOPE_ADMIN,
                prefs=None,
                password=password,
                auto=True,
            )
            try:
                await self.hass.async_add_executor_job(
                    functools.partial(
                        backup_rules.write_auto_backup, folder, name, blob, settings["keep"]
                    )
                )
            except OSError as exc:
                raise ValidationError(
                    f"cannot write in the folder ({type(exc).__name__})",
                    backup_rules.ERR_BACKUP_WRITE,
                ) from exc
            ir.async_delete_issue(self.hass, DOMAIN, ISSUE_BACKUP_FAILED)
            store.backup_auto = backup_rules.after_success(
                store.backup_auto,
                dt_util.utcnow(),
                name,
                scheduled,
                dt_util.get_default_time_zone(),
            )
            store.async_schedule_save()
            self.hass.bus.async_fire(
                EVENT_BACKUP_COMPLETED, {"file": name, "automatic": scheduled}
            )
