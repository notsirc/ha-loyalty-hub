"""Saved shops near the user, from the position HA already has (ARCHITETTURA §18.4).

The source is the tracker of the user's own phone (Companion app): a `person` may
follow a router instead, without the phone's coordinates. Without a phone position
the user's `person` is used. The cards the user sees with a saved shop nearby form
the user's "here" set (in memory).
Cards entering the set are notified like the zones (§6): same switch, same phone,
same 4 h cooldown key per card. No position is stored or sent to the frontend.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable, Iterable
from datetime import datetime
from typing import Any

from homeassistant.const import EVENT_STATE_CHANGED, STATE_UNAVAILABLE, STATE_UNKNOWN
from homeassistant.core import Event, EventStateChangedData, HomeAssistant, State, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.util import dt as dt_util
from homeassistant.util import slugify

from .const import EVENT_PLACE_ENTERED, SIGNAL_CARDS_CHANGED
from .core import notify_logic
from .core.features import F_SHOPPING_LIST
from .core.notify_logic import Notification
from .core.places import (
    POS_ZONE_ONLY,
    REQUEST_TIMEOUT,
    Phone,
    Position,
    PositionCheck,
    check_ha_position,
    choose_phone,
    phone_check,
    position_from_attributes,
)
from .storage import LoyaltyHubData
from .zone_watcher import async_send_notification

_LOGGER = logging.getLogger(__name__)

NEARBY_EVENT = {"event": "nearby"}
MOBILE_APP = "mobile_app"


def _state_updated(state: State) -> datetime:
    """When HA last heard from the tracker (last_reported also moves without changes)."""
    return getattr(state, "last_reported", None) or state.last_updated


def state_position(state: State | None) -> Position | None:
    if state is None:
        return None
    return position_from_attributes(state.attributes, _state_updated(state))


def user_persons(hass: HomeAssistant, user_id: str) -> list[State]:
    return [
        s for s in hass.states.async_all("person") if s.attributes.get("user_id") == user_id
    ]


def user_phones(hass: HomeAssistant, user_id: str) -> list[Phone]:
    """The user's own Companion apps that have a (not disabled) location tracker."""
    registry = er.async_get(hass)
    phones: list[Phone] = []
    for entry in hass.config_entries.async_entries(MOBILE_APP):
        if entry.data.get("user_id") != user_id or not entry.data.get("device_name"):
            continue
        for entity in er.async_entries_for_config_entry(registry, entry.entry_id):
            if entity.domain == "device_tracker" and entity.disabled_by is None:
                state = hass.states.get(entity.entity_id)
                known = state is not None and state.state not in (STATE_UNKNOWN, STATE_UNAVAILABLE)
                phones.append(
                    Phone(
                        f"mobile_app_{slugify(entry.data['device_name'])}",
                        entity.entity_id,
                        state_position(state),
                        _state_updated(state) if known else None,
                    )
                )
                break
    return phones


def user_phone(hass: HomeAssistant, data: LoyaltyHubData, user_id: str) -> Phone | None:
    return choose_phone(
        user_phones(hass, user_id), data.store.get_prefs(user_id).notify_service
    )


def user_source(
    hass: HomeAssistant, data: LoyaltyHubData, user_id: str
) -> tuple[str, Position] | None:
    """(entity_id, position) to follow: the user's phone, otherwise the latest person."""
    phone = user_phone(hass, data, user_id)
    if phone is not None and phone.position is not None:
        return phone.entity_id, phone.position
    persons = [
        (s.entity_id, pos)
        for s in user_persons(hass, user_id)
        if (pos := state_position(s)) is not None
    ]
    return max(persons, key=lambda item: item[1].updated, default=None)


def ha_position_for_user(
    hass: HomeAssistant, data: LoyaltyHubData, user_id: str
) -> PositionCheck:
    """§18.2: the user's own position, usable only if recent and precise."""
    source = user_source(hass, data, user_id)
    check = check_ha_position([source[1] if source else None], dt_util.utcnow())
    return phone_check(check, user_phone(hass, data, user_id))


class _LocationRequest(Notification):
    """Companion app command (invisible): one location update, only now."""

    def service_data(self) -> dict[str, Any]:
        return {"message": self.message, "data": self.data}


async def async_request_position(
    hass: HomeAssistant, data: LoyaltyHubData, user_id: str
) -> PositionCheck:
    """§18.2: ask the user's phone for one update and wait until it is usable (25 s max).

    The GPS is used only on this explicit request: no high accuracy mode needed.
    """
    phone = user_phone(hass, data, user_id)
    check = ha_position_for_user(hass, data, user_id)
    if phone is None or check.usable or check.status == POS_ZONE_ONLY:
        return check
    command = _LocationRequest(
        title="", message="request_location_update", data={"ttl": 0, "priority": "high"}
    )
    if not await async_send_notification(hass, phone.service, command):
        return check
    deadline = hass.loop.time() + REQUEST_TIMEOUT
    while hass.loop.time() < deadline:
        await asyncio.sleep(1)
        check = ha_position_for_user(hass, data, user_id)
        if check.usable:
            break
    return check


class PlacesWatcher:
    def __init__(self, hass: HomeAssistant, data: LoyaltyHubData) -> None:
        self.hass = hass
        self.data = data
        self._unsubs: list[Callable[[], None]] = []

    @callback
    def async_start(self) -> Callable[[], None]:
        self._unsubs = [
            self.hass.bus.async_listen(
                EVENT_STATE_CHANGED, self._async_tracker_event, event_filter=self._is_tracker
            ),
            async_dispatcher_connect(self.hass, SIGNAL_CARDS_CHANGED, self._async_cards_changed),
        ]
        self.async_recompute()
        return self.async_stop

    @callback
    def async_stop(self) -> None:
        for unsub in self._unsubs:
            unsub()
        self._unsubs = []

    @callback
    def _is_tracker(self, event_data: EventStateChangedData) -> bool:
        return event_data["entity_id"].startswith(("person.", "device_tracker."))

    def _user_of(self, state: State) -> str | None:
        """Owner of a person or of a Companion app tracker; None for any other tracker."""
        if state.domain == "person":
            return state.attributes.get("user_id")
        entity = er.async_get(self.hass).async_get(state.entity_id)
        if entity is None or entity.platform != MOBILE_APP or not entity.config_entry_id:
            return None
        entry = self.hass.config_entries.async_get_entry(entity.config_entry_id)
        return entry.data.get("user_id") if entry else None

    @callback
    def _async_tracker_event(self, event: Event[EventStateChangedData]) -> None:
        new_state = event.data.get("new_state")
        if new_state is None or not (user_id := self._user_of(new_state)):
            return
        source = user_source(self.hass, self.data, user_id)
        if source is None or source[0] != new_state.entity_id:
            return  # another device or the person: the phone decides
        update = self.data.nearby.update(
            user_id, self.data.store.cards.values(), source[1], dt_util.now().date()
        )
        if update.changed:
            self.data.store.async_user_event(user_id, NEARBY_EVENT)
        if update.entered:
            self.data.entry.async_create_background_task(
                self.hass,
                self._async_entered(user_id, update.entered),
                f"loyalty_hub place enter {user_id}",
            )

    @callback
    def _async_cards_changed(self, _cards: Any = None) -> None:
        self.async_recompute()

    @callback
    def async_recompute(self) -> None:
        """Silent recompute (start, cards changed): no notifications, only the event."""
        today = dt_util.now().date()
        cards = list(self.data.store.cards.values())
        user_ids = {
            s.attributes.get("user_id") for s in self.hass.states.async_all("person")
        } | {e.data.get("user_id") for e in self.hass.config_entries.async_entries(MOBILE_APP)}
        for user_id in user_ids:
            source = user_source(self.hass, self.data, user_id) if user_id else None
            if source is None:
                continue
            known = self.data.nearby.known(user_id)
            before = self.data.nearby.get(user_id)
            self.data.nearby.update(user_id, cards, source[1], today)
            after = self.data.nearby.get(user_id)
            if known and before != after:
                self.data.store.async_user_event(user_id, NEARBY_EVENT)

    async def _async_entered(self, user_id: str, card_ids: Iterable[str]) -> None:
        store = self.data.store
        cards = [store.cards[cid] for cid in card_ids if cid in store.cards]
        if not cards:
            return
        persons = user_persons(self.hass, user_id)
        self.hass.bus.async_fire(
            EVENT_PLACE_ENTERED,
            {
                "user_id": user_id,
                "person": persons[0].entity_id if persons else None,
                "card_ids": [c.id for c in cards],
            },
        )
        prefs = store.get_prefs(user_id)
        if not (prefs.zone_notifications and prefs.notify_service):
            return
        now = dt_util.utcnow()
        due = notify_logic.filter_cooldown(cards, user_id, store.notify_log, now)
        if not due:
            return
        # Same key as the zones: a card with a zone and a saved shop notifies once.
        notify_logic.record_zone_notified(store.notify_log, user_id, due, now)
        store.async_schedule_save()
        todo_counts: dict[str, int] = {}
        if self.data.feature_on_for(user_id, F_SHOPPING_LIST):
            for card in due:
                if card.todo_entity and (state := self.hass.states.get(card.todo_entity)):
                    todo_counts[card.id] = notify_logic.todo_count(state.state)
        notification = notify_logic.build_place_notification(
            due, self.data.translator(user_id), todo_counts
        )
        await async_send_notification(self.hass, prefs.notify_service, notification)
