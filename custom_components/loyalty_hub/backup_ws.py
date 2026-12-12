"""Full backup over WebSocket (ARCHITETTURA §21.5): create, upload in pieces, restore."""

from __future__ import annotations

import base64
import copy
import functools
import time
from typing import Any

import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util

from .core import backup as backup_rules
from .core.errors import ERR_INVALID_FORMAT, NotFoundError, ValidationError
from .core.models import Card, UserPrefs, new_id
from .storage import LoyaltyHubData
from .websocket_api import _data, _handle_errors, _require_admin


def read_logos(data: LoyaltyHubData, cards: list[Card]) -> dict[str, tuple[str, bytes]]:
    """Blocking: current logo files of the cards, in their own format."""
    out: dict[str, tuple[str, bytes]] = {}
    for card in cards:
        mime = (card.logo or {}).get("mime")
        if isinstance(mime, str) and (blob := data.logos.read(card.id, mime)) is not None:
            out[card.id] = (mime, blob)
    return out


async def async_make_backup(
    hass: HomeAssistant,
    data: LoyaltyHubData,
    cards: list[Card],
    *,
    scope: str,
    prefs: UserPrefs | None,
    password: str | None,
    auto: bool = False,
) -> tuple[str, bytes]:
    """(filename, bytes) of a backup of `cards` (shared by the panel and the automatic backup)."""
    cards = [copy.deepcopy(c) for c in cards]
    logos = await hass.async_add_executor_job(read_logos, data, cards)
    now = dt_util.utcnow()
    blob = await hass.async_add_executor_job(
        functools.partial(
            backup_rules.build_backup,
            cards,
            logos,
            scope=scope,
            app_version=data.version,
            now=now,
            prefs=prefs,
            password=password or None,
        )
    )
    name = backup_rules.backup_filename(now, dt_util.get_default_time_zone(), bool(password), auto)
    return name, blob


def received_bytes(data: LoyaltyHubData, user_id: str, msg: dict[str, Any]) -> bytes:
    """File of a command: `upload_id` (sent in pieces) or a small `data_base64`."""
    if msg.get("upload_id"):
        return data.uploads.get(user_id, msg["upload_id"], time.monotonic())
    if msg.get("data_base64"):
        try:
            raw = base64.b64decode(msg["data_base64"], validate=False)
        except ValueError as exc:
            raise ValidationError("invalid base64 data", ERR_INVALID_FORMAT) from exc
        if not raw or len(raw) > backup_rules.MAX_BACKUP_BYTES:
            raise ValidationError("file empty or too large (max 25 MB)", ERR_INVALID_FORMAT)
        return raw
    raise ValidationError("upload_id or data_base64 is required", ERR_INVALID_FORMAT)


@websocket_api.websocket_command(
    {
        vol.Required("type"): "loyalty_hub/upload",
        vol.Optional("upload_id"): vol.Any(str, None),
        vol.Required("chunk"): str,
    }
)
@websocket_api.async_response
@_handle_errors
async def ws_upload(hass, connection, msg) -> None:
    data = _data(hass)
    upload_id, size = data.uploads.add(
        connection.user.id, msg.get("upload_id"), msg["chunk"], time.monotonic(), new_id()
    )
    connection.send_result(msg["id"], {"upload_id": upload_id, "size": size})


@websocket_api.websocket_command(
    {
        vol.Required("type"): "loyalty_hub/backup/create",
        vol.Required("scope"): vol.In(backup_rules.SCOPES),
        vol.Optional("password"): vol.Any(str, None),
        vol.Optional("include_prefs", default=True): bool,
    }
)
@websocket_api.async_response
@_handle_errors
async def ws_backup_create(hass, connection, msg) -> None:
    data = _data(hass)
    user = connection.user
    cards = backup_rules.select_cards(
        data.store.cards.values(), user.id, msg["scope"], user.is_admin, data.admin_full_access
    )
    password = backup_rules.checked_password(cards, user.id, msg.get("password"))
    prefs = data.store.get_prefs(user.id) if msg["include_prefs"] else None
    name, blob = await async_make_backup(
        hass, data, cards, scope=msg["scope"], prefs=prefs, password=password
    )
    connection.send_result(
        msg["id"],
        {
            "filename": name,
            "mime": backup_rules.MIME_ENCRYPTED if password else backup_rules.MIME_ZIP,
            "data_base64": base64.b64encode(blob).decode("ascii"),
            "cards": len(cards),
        },
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): "loyalty_hub/backup/restore",
        vol.Optional("upload_id"): vol.Any(str, None),
        vol.Optional("data_base64"): vol.Any(str, None),
        vol.Optional("password"): vol.Any(str, None),
        vol.Optional("dry_run", default=True): bool,
        vol.Optional("include_prefs", default=False): bool,
    }
)
@websocket_api.async_response
@_handle_errors
async def ws_backup_restore(hass, connection, msg) -> None:
    data = _data(hass)
    user = connection.user
    raw = received_bytes(data, user.id, msg)
    parsed = await hass.async_add_executor_job(
        backup_rules.parse_backup, raw, msg.get("password")
    )
    users = await hass.auth.async_get_users()
    plan = await hass.async_add_executor_job(
        functools.partial(
            backup_rules.plan_restore,
            parsed,
            user_id=user.id,
            is_admin=user.is_admin,
            existing=list(data.store.cards.values()),
            existing_ids=set(data.store.trash),
            known_user_ids={u.id for u in users if not u.system_generated},
            include_prefs=msg["include_prefs"],
            current_prefs=data.store.get_prefs(user.id),
        )
    )
    result = plan.to_response()
    if not msg["dry_run"]:
        if plan.logos:
            skipped = await hass.async_add_executor_job(
                data.logos.write_many_checked, plan.logos, data.logo_max_files, data.logo_max_bytes
            )
            for card in plan.cards:
                if card.id in skipped:
                    card.logo = None
            result["logos"] = len(plan.logos) - len(skipped)
            result["logos_skipped_limit"] = len(skipped)
        for card in plan.cards:
            data.store.cards[card.id] = card
        if plan.cards:
            data.store.async_cards_changed(*plan.cards)
        if plan.prefs is not None:
            data.store.prefs[user.id] = plan.prefs
            data.store.async_schedule_save()
        if msg.get("upload_id"):
            data.uploads.drop(msg["upload_id"])
    connection.send_result(msg["id"], result)


# ---------------------------------------------------------------- automatic backup (§21.10)


@websocket_api.websocket_command({vol.Required("type"): "loyalty_hub/backup/auto/get"})
@websocket_api.async_response
@_handle_errors
async def ws_auto_get(hass, connection, msg) -> None:
    _require_admin(connection)
    settings = _data(hass).store.backup_auto
    connection.send_result(msg["id"], backup_rules.public_auto_settings(settings))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "loyalty_hub/backup/auto/set",
        vol.Optional("frequency"): vol.In(backup_rules.FREQUENCIES),
        vol.Optional("keep"): vol.All(
            int, vol.Range(min=backup_rules.MIN_KEEP, max=backup_rules.MAX_KEEP)
        ),
        vol.Optional("root"): vol.In(backup_rules.ROOTS),
        vol.Optional("path"): str,
        vol.Optional("password"): vol.Any(str, None),
        vol.Optional("clear_password"): bool,
    }
)
@websocket_api.async_response
@_handle_errors
async def ws_auto_set(hass, connection, msg) -> None:
    _require_admin(connection)
    data = _data(hass)
    if "root" in msg or "path" in msg:
        current = data.store.backup_auto
        await hass.async_add_executor_job(
            backup_rules.resolve_folder,
            backup_rules.root_dirs(hass.config.config_dir),
            msg.get("root", current["root"]),
            msg.get("path", current["path"]),
        )
    # Read again after the await: another save may have changed it.
    old = data.store.backup_auto
    data.store.backup_auto = backup_rules.update_auto_settings(old, msg)
    data.store.async_schedule_save()
    if data.auto_backup is not None:
        data.auto_backup.async_settings_saved(old)  # §21.12 B: cancels the attempt waiting
    connection.send_result(
        msg["id"], backup_rules.public_auto_settings(data.store.backup_auto)
    )


@websocket_api.websocket_command({vol.Required("type"): "loyalty_hub/backup/auto/run"})
@websocket_api.async_response
@_handle_errors
async def ws_auto_run(hass, connection, msg) -> None:
    _require_admin(connection)
    data = _data(hass)
    if data.auto_backup is None:
        raise NotFoundError("Loyalty Hub is not loaded")
    await data.auto_backup.async_save()
    connection.send_result(
        msg["id"], backup_rules.public_auto_settings(data.store.backup_auto)
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): "loyalty_hub/backup/folders",
        vol.Optional("root", default=backup_rules.ROOT_HA): vol.In(backup_rules.ROOTS),
        vol.Optional("path", default=""): str,
    }
)
@websocket_api.async_response
@_handle_errors
async def ws_folders(hass, connection, msg) -> None:
    _require_admin(connection)
    _data(hass)
    result = await hass.async_add_executor_job(
        backup_rules.list_folders,
        backup_rules.root_dirs(hass.config.config_dir),
        msg["root"],
        msg["path"],
    )
    connection.send_result(msg["id"], result)


@websocket_api.websocket_command(
    {
        vol.Required("type"): "loyalty_hub/backup/folders/create",
        vol.Required("root"): vol.In(backup_rules.ROOTS),
        vol.Optional("path", default=""): str,
        vol.Required("name"): str,
    }
)
@websocket_api.async_response
@_handle_errors
async def ws_folders_create(hass, connection, msg) -> None:
    _require_admin(connection)
    _data(hass)
    roots = backup_rules.root_dirs(hass.config.config_dir)

    def _create() -> dict[str, Any]:
        path = backup_rules.create_folder(roots, msg["root"], msg["path"], msg["name"])
        return backup_rules.list_folders(roots, msg["root"], path)

    connection.send_result(msg["id"], await hass.async_add_executor_job(_create))


HANDLERS = (
    ws_upload,
    ws_backup_create,
    ws_backup_restore,
    ws_auto_get,
    ws_auto_set,
    ws_auto_run,
    ws_folders,
    ws_folders_create,
)
