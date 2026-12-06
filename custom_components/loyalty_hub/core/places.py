"""Saved shop positions used everywhere (ARCHITETTURA §18.2, §18.4). Pure Python.

- `check_ha_position`: is the position HA already has for a person usable for
  "I'm here" (recent and precise enough)?
- `NearbyTracker`: per user, the cards whose saved shop is near the person's
  position, with hysteresis; reports the cards just entered.

Positions are never stored: the tracker keeps only card ids, in memory.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

from .models import Card, distance_m, is_archived
from .permissions import Actor, can_view

# §18.2: HA position for "I'm here".
HA_POSITION_MAX_AGE = timedelta(minutes=5)
HA_POSITION_MAX_ACCURACY = 100.0
# §18.4: notifications / nearby.
NEAR_ENTER_METERS = 250.0
NEAR_EXIT_METERS = 350.0
TRACK_MAX_ACCURACY = 200.0
# §18.2: how long "I'm here" waits for the phone after asking for its position.
REQUEST_TIMEOUT = 25.0

POS_OK = "ok"
POS_OLD = "old"
POS_IMPRECISE = "imprecise"
POS_NONE = "none"
# The phone answers, but the app sends only the zone name ("Location sent: Zone only").
POS_ZONE_ONLY = "zone_only"


@dataclass(frozen=True)
class Position:
    lat: float
    lon: float
    accuracy: float | None
    updated: datetime | None


@dataclass(frozen=True)
class PositionCheck:
    status: str
    age_min: int | None = None
    position: Position | None = None

    @property
    def usable(self) -> bool:
        return self.status == POS_OK


def _number(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def position_from_attributes(
    attributes: Mapping[str, Any], updated: datetime | None
) -> Position | None:
    """Coordinates of a person/device_tracker state; None if missing or invalid."""
    lat = _number(attributes.get("latitude"))
    lon = _number(attributes.get("longitude"))
    if lat is None or lon is None or not -90 <= lat <= 90 or not -180 <= lon <= 180:
        return None
    acc = _number(attributes.get("gps_accuracy"))
    return Position(lat, lon, acc if acc is not None and acc >= 0 else None, updated)


def check_ha_position(positions: Iterable[Position | None], now: datetime) -> PositionCheck:
    """§18.2: the most recent of the user's positions, usable if <= 5 min and <= 100 m.

    Missing accuracy counts as not precise. The age is reported also when not usable
    (the panel uses it for the "turn on 'Always'" hint).
    """
    best: Position | None = None
    for pos in positions:
        if pos is None:
            continue
        if best is None or (pos.updated or datetime.min.replace(tzinfo=now.tzinfo)) > (
            best.updated or datetime.min.replace(tzinfo=now.tzinfo)
        ):
            best = pos
    if best is None:
        return PositionCheck(POS_NONE)
    age = None if best.updated is None else max(0, int((now - best.updated).total_seconds() // 60))
    if best.updated is None or now - best.updated > HA_POSITION_MAX_AGE:
        return PositionCheck(POS_OLD, age)
    if best.accuracy is None or best.accuracy > HA_POSITION_MAX_ACCURACY:
        return PositionCheck(POS_IMPRECISE, age)
    return PositionCheck(POS_OK, age, best)


@dataclass(frozen=True)
class Phone:
    """A Companion app of the user: its notify service and its tracker."""

    service: str
    entity_id: str
    position: Position | None = None
    # Last update of a tracker with a known state; None = it never reports (e.g. a watch).
    reported: datetime | None = None

    @property
    def zone_only(self) -> bool:
        return self.reported is not None and self.position is None


def choose_phone(phones: Iterable[Phone], notify_service: str | None) -> Phone | None:
    """§18.2: the phone chosen for the notifications; otherwise the one that reported
    last (devices that never report, such as a watch, do not count)."""
    items = list(phones)
    for phone in items:
        if notify_service and phone.service == notify_service:
            return phone
    active = [p for p in items if p.reported is not None]
    if active:
        return max(active, key=lambda p: p.reported)  # type: ignore[arg-type,return-value]
    return items[0] if len(items) == 1 else None


def suggest_service(own: Iterable[str], phones: Iterable[Phone]) -> str | None:
    """§17.6: the phone to choose automatically for the notifications: the only device,
    or the only one that reports when all the others are known not to."""
    services = sorted(set(own))
    if len(services) == 1:
        return services[0]
    items = [p for p in phones if p.service in services]
    if {p.service for p in items} != set(services):
        return None  # a device without a tracker: it could be the real phone
    active = {p.service for p in items if p.reported is not None}
    return active.pop() if len(active) == 1 else None


def phone_check(check: PositionCheck, phone: Phone | None) -> PositionCheck:
    """Not usable because the phone sends only the zone name: say so."""
    if not check.usable and phone is not None and phone.zone_only:
        return PositionCheck(POS_ZONE_ONLY)
    return check


def _min_distance(card: Card, lat: float, lon: float) -> float | None:
    dists = [distance_m(lat, lon, loc["lat"], loc["lon"]) for loc in card.locations]
    return min(dists) if dists else None


def near_card_ids(
    cards: Iterable[Card],
    user_id: str,
    lat: float,
    lon: float,
    previous: set[str] | frozenset[str] = frozenset(),
    today: Any = None,
) -> set[str]:
    """Cards visible to user_id (normal visibility, never admin_all) with a saved
    shop within 250 m, or within 350 m if they were already near (hysteresis).
    Archived cards (when `today` is given) are left out."""
    actor = Actor(user_id)
    out: set[str] = set()
    for card in cards:
        if not card.locations or not can_view(card, actor):
            continue
        if today is not None and is_archived(card, today):
            continue
        dist = _min_distance(card, lat, lon)
        if dist is None:
            continue
        limit = NEAR_EXIT_METERS if card.id in previous else NEAR_ENTER_METERS
        if dist <= limit:
            out.add(card.id)
    return out


@dataclass
class NearbyUpdate:
    entered: list[str] = field(default_factory=list)
    changed: bool = False


class NearbyTracker:
    """In-memory "here" set per user (§18.4)."""

    def __init__(self) -> None:
        self._near: dict[str, set[str]] = {}
        # Users that had at least one HA position since start (first one is silent).
        self._seen: set[str] = set()

    def get(self, user_id: str) -> set[str]:
        return set(self._near.get(user_id, set()))

    def known(self, user_id: str) -> bool:
        return user_id in self._seen

    def update(
        self,
        user_id: str,
        cards: Iterable[Card],
        position: Position,
        today: Any = None,
    ) -> NearbyUpdate:
        """New position of the user. Positions less precise than 200 m are ignored.
        The first position after start enters silently (no `entered`)."""
        if position.accuracy is not None and position.accuracy > TRACK_MAX_ACCURACY:
            return NearbyUpdate()
        first = user_id not in self._seen
        self._seen.add(user_id)
        previous = self._near.get(user_id, set())
        now_near = near_card_ids(cards, user_id, position.lat, position.lon, previous, today)
        self._near[user_id] = now_near
        entered = [] if first else sorted(now_near - previous)
        return NearbyUpdate(entered, now_near != previous)

    def mark_near(self, user_id: str, card_id: str) -> bool:
        """After "I'm here": the card is near now, without a notification."""
        current = self._near.setdefault(user_id, set())
        if card_id in current:
            return False
        current.add(card_id)
        return True

    def forget_card(self, card_id: str) -> list[str]:
        """A card was deleted / lost its locations: drop it; returns affected users."""
        users = []
        for user_id, ids in self._near.items():
            if card_id in ids:
                ids.discard(card_id)
                users.append(user_id)
        return users
