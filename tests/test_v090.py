"""v0.9.0 (ARCHITETTURA §18): HA position for "I'm here", saved shops near the user,
place notifications, personal reminder time."""

from datetime import datetime, timedelta, timezone

import pytest

from core.errors import LoyaltyError
from core.i18n import Translator
from core.logo_sources import KEYLESS_PROVIDERS, enabled_providers
from core.models import (
    UserPrefs,
    add_location,
    create_card,
    default_prefs,
    reminder_minutes,
    update_prefs,
)
from core.notify_logic import (
    build_place_notification,
    filter_cooldown,
    prune_notify_log,
    record_zone_notified,
    reminder_due,
    run_log_key,
    zone_log_key,
)
from core.places import (
    POS_IMPRECISE,
    POS_NONE,
    POS_OK,
    POS_OLD,
    POS_ZONE_ONLY,
    NearbyTracker,
    Phone,
    Position,
    check_ha_position,
    choose_phone,
    near_card_ids,
    phone_check,
    position_from_attributes,
    suggest_service,
)

ALICE, BOB = "a" * 32, "b" * 32
NOW = datetime(2026, 12, 3, 10, 0, tzinfo=timezone.utc)
SHOP = (45.0, 9.0)
# ~1 m of latitude = 1/111_195 degrees.
M = 1 / 111_195


def _card(owner, **kw):
    data = {"name": "Shop", "code": "123"}
    data.update(kw)
    card = create_card(data, owner, NOW)
    return card


def _with_shop(owner, lat=SHOP[0], lon=SHOP[1], **kw):
    card = _card(owner, **kw)
    add_location(card, lat, lon, NOW)
    return card


def _pos(meters_north=0.0, accuracy=10.0, age=timedelta(minutes=1)):
    return Position(SHOP[0] + meters_north * M, SHOP[1], accuracy, NOW - age)


# ---------------------------------------------------------------- 18.2 HA position


def test_position_from_attributes():
    p = position_from_attributes({"latitude": 45.1, "longitude": 9.2, "gps_accuracy": 12}, NOW)
    assert p == Position(45.1, 9.2, 12.0, NOW)
    assert position_from_attributes({"latitude": 45.1}, NOW) is None
    assert position_from_attributes({"latitude": "45", "longitude": 9}, NOW) is None
    assert position_from_attributes({"latitude": 95, "longitude": 9}, NOW) is None
    assert position_from_attributes({"latitude": 45, "longitude": 9}, NOW).accuracy is None


def test_check_ha_position():
    assert check_ha_position([], NOW).status == POS_NONE
    assert check_ha_position([None], NOW).status == POS_NONE
    ok = check_ha_position([_pos(age=timedelta(minutes=4))], NOW)
    assert ok.status == POS_OK and ok.usable and ok.age_min == 4 and ok.position is not None
    old = check_ha_position([_pos(age=timedelta(minutes=6))], NOW)
    assert old.status == POS_OLD and not old.usable and old.position is None and old.age_min == 6
    assert check_ha_position([_pos(accuracy=101)], NOW).status == POS_IMPRECISE
    assert check_ha_position([_pos(accuracy=100)], NOW).status == POS_OK
    assert check_ha_position([_pos(accuracy=None)], NOW).status == POS_IMPRECISE
    # The most recent of the user's persons wins.
    best = check_ha_position(
        [_pos(age=timedelta(hours=3)), _pos(5, age=timedelta(minutes=2))], NOW
    )
    assert best.status == POS_OK and best.age_min == 2


# ---------------------------------------------------------------- 18.4 nearby


def test_near_card_ids_visibility_and_distance():
    mine = _with_shop(ALICE)
    far = _with_shop(ALICE, lat=SHOP[0] + 300 * M)
    bobs_private = _with_shop(BOB)
    bobs_shared = _with_shop(BOB, visibility="shared", shared_with=[ALICE])
    no_shop = _card(ALICE)
    cards = [mine, far, bobs_private, bobs_shared, no_shop]
    near = near_card_ids(cards, ALICE, *SHOP)
    assert near == {mine.id, bobs_shared.id}
    # Hysteresis: already near -> stays until 350 m.
    assert far.id in near_card_ids(cards, ALICE, *SHOP, previous={far.id})
    assert far.id not in near_card_ids(cards, ALICE, SHOP[0] - 100 * M, SHOP[1], previous={far.id})


def test_tracker_first_silent_then_enter_once():
    card = _with_shop(ALICE)
    tracker = NearbyTracker()
    # First position after start: near but silent.
    up = tracker.update(ALICE, [card], _pos(0))
    assert up.entered == [] and up.changed and tracker.get(ALICE) == {card.id}
    # Leave (> 350 m) then come back: entered.
    up = tracker.update(ALICE, [card], _pos(400))
    assert up.changed and tracker.get(ALICE) == set()
    up = tracker.update(ALICE, [card], _pos(300))
    assert up.entered == [] and not up.changed  # 300 m: not near yet
    up = tracker.update(ALICE, [card], _pos(200))
    assert up.entered == [card.id]
    # Hovering at the border (300 m) does not leave nor re-enter.
    assert tracker.update(ALICE, [card], _pos(300)).entered == []
    assert tracker.get(ALICE) == {card.id}


def test_tracker_ignores_imprecise_and_mark_near():
    card = _with_shop(ALICE)
    tracker = NearbyTracker()
    tracker.update(ALICE, [card], _pos(1000))
    assert tracker.update(ALICE, [card], _pos(0, accuracy=250)).entered == []
    assert tracker.get(ALICE) == set()
    # "I'm here": near without notification; the next position does not re-notify.
    assert tracker.mark_near(ALICE, card.id) is True
    assert tracker.mark_near(ALICE, card.id) is False
    assert tracker.update(ALICE, [card], _pos(0)).entered == []
    assert tracker.forget_card(card.id) == [ALICE]


def test_tracker_mark_near_before_first_position_still_silent():
    card, other = _with_shop(ALICE), _with_shop(ALICE, name="Other")
    tracker = NearbyTracker()
    tracker.mark_near(ALICE, card.id)
    assert not tracker.known(ALICE)
    assert tracker.update(ALICE, [card, other], _pos(0)).entered == []


def test_place_notification_shares_zone_cooldown():
    card = _with_shop(ALICE, name="Coop")
    log: dict[str, str] = {}
    record_zone_notified(log, ALICE, [card], NOW)
    assert zone_log_key(ALICE, card.id) in log
    assert filter_cooldown([card], ALICE, log, NOW + timedelta(hours=3)) == []
    assert filter_cooldown([card], ALICE, log, NOW + timedelta(hours=4)) == [card]


def test_build_place_notification():
    t = Translator({"en": {"zone.message_one": "Card {name} ready",
                           "zone.message_other": "{count} cards for this shop",
                           "zone.todo_line_one": "{name}: {count} item",
                           "zone.todo_line_other": "{name}: {count} items"}}, "en")
    a = _with_shop(ALICE, name="Coop", favorite=True)
    b = _with_shop(ALICE, name="Bar")
    n = build_place_notification([b, a], t, {a.id: 2})
    assert n.title == "Coop"
    assert n.message.splitlines()[0] == "2 cards for this shop"
    assert n.data["tag"] == f"loyalty_hub_place_{a.id}"
    assert n.data["url"] == f"/loyalty-hub?card={a.id}"


# ---------------------------------------------------------------- 18.6 reminder time


def test_reminder_time_pref():
    p = default_prefs(ALICE)
    assert p.reminder_time == "09:00" and "reminder_time" not in p.to_storage()
    update_prefs(p, {"reminder_time": "18:45"})
    assert p.to_storage() == {"reminder_time": "18:45"}
    assert UserPrefs.from_dict({"user_id": ALICE, "reminder_time": "18:45"}).reminder_time == "18:45"
    assert UserPrefs.from_dict({"user_id": ALICE, "reminder_time": "25:00"}).reminder_time == "09:00"
    assert reminder_minutes("18:45") == 18 * 60 + 45


@pytest.mark.parametrize("value", ["9:00", "24:00", "12:60", "12:5", 900, None, "12:00:00", " 12:00"])
def test_reminder_time_invalid(value):
    with pytest.raises(LoyaltyError):
        update_prefs(default_prefs(ALICE), {"reminder_time": value})


def test_reminder_due_catch_up_and_no_duplicates():
    log: dict[str, str] = {}
    at = datetime(2026, 12, 3, 8, 59)
    nine = reminder_minutes("09:00")
    assert not reminder_due(nine, at, log, ALICE)
    assert reminder_due(nine, at.replace(hour=9, minute=0), log, ALICE)
    # Catch-up later the same day (e.g. HA restarted at 09:30).
    assert reminder_due(nine, at.replace(hour=9, minute=30), log, ALICE)
    log[run_log_key(ALICE, "2026-12-03")] = "2026-12-03T08:00:00+00:00"
    # Time changed after it ran today: nothing more today.
    assert not reminder_due(reminder_minutes("18:00"), at.replace(hour=18), log, ALICE)
    assert reminder_due(nine, datetime(2026, 12, 4, 9, 0), log, ALICE)
    # Bob is independent.
    assert reminder_due(nine, at.replace(hour=9), log, BOB)


def test_run_keys_are_pruned():
    log = {run_log_key(ALICE, "2026-12-01"): "2026-12-01T08:00:00+00:00",
           run_log_key(ALICE, "2026-12-03"): "2026-12-03T08:00:00+00:00"}
    prune_notify_log(log, NOW, NOW.date())
    assert list(log) == [run_log_key(ALICE, "2026-12-03")]


# ---------------------------------------------------------------- BUG 14: the user's phone


def _phone(name, minutes=None, located=True):
    """`minutes` since the last report; None = a device that never reports."""
    if minutes is None:
        return Phone(f"mobile_app_{name}", f"device_tracker.{name}")
    age = timedelta(minutes=minutes)
    return Phone(f"mobile_app_{name}", f"device_tracker.{name}",
                 _pos(age=age) if located else None, NOW - age)


def test_choose_phone():
    phone, tablet, watch = _phone("phone", 120), _phone("tablet", 1), _phone("watch")
    assert choose_phone([], "mobile_app_phone") is None
    assert choose_phone([watch], None) is watch  # the only one: can be asked
    # The phone of the notifications wins over a tablet that reported later.
    assert choose_phone([tablet, phone], "mobile_app_phone") is phone
    assert choose_phone([phone, tablet, watch], None) is tablet
    assert choose_phone([watch, _phone("old")], None) is None
    # "Zone only" phone + silent watch: the phone.
    zone_only = _phone("phone", 4, located=False)
    assert choose_phone([watch, zone_only], None) is zone_only


def test_suggest_service():
    phone, watch = _phone("phone", 4, located=False), _phone("watch")
    own = [phone.service, watch.service]
    assert suggest_service([], []) is None
    assert suggest_service([phone.service], []) == phone.service
    assert suggest_service(own, [phone, watch]) == phone.service
    assert suggest_service(own, [phone]) is None  # the other one has no tracker: ask
    assert suggest_service(own, [phone, _phone("watch", 1)]) is None


def test_phone_check_zone_only():
    zone_only = _phone("phone", 4, located=False)
    none = check_ha_position([None], NOW)
    ok = check_ha_position([_pos()], NOW)
    assert phone_check(none, zone_only).status == POS_ZONE_ONLY
    # The person may still have coordinates without accuracy (router): same reason.
    assert phone_check(check_ha_position([_pos(accuracy=None)], NOW), zone_only).status == POS_ZONE_ONLY
    assert phone_check(ok, zone_only) is ok
    assert phone_check(none, _phone("watch")) is none and phone_check(none, None) is none


# ---------------------------------------------------------------- 19 logo services


def test_logo_providers():
    assert set(KEYLESS_PROVIDERS) == {"website", "logoapi"}
    assert enabled_providers(list(KEYLESS_PROVIDERS), None) == ["website", "logoapi"]
    # Logo.dev follows the key only, whatever was ticked in 0.8.0.
    assert enabled_providers(["logo_dev"], None) == []
    assert enabled_providers([], "pk_x") == ["logo_dev"]
    assert enabled_providers(["logoapi", "website"], "pk_x") == ["logo_dev", "website", "logoapi"]
    assert enabled_providers(None, None) == []
