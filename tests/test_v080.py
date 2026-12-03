"""v0.8.0 (ARCHITETTURA §17): personal preferences, per-owner expiry window, previews without card."""

from datetime import date, datetime, timedelta, timezone

import pytest

from core import features as F
from core.errors import ERR_INVALID_FORMAT, LoyaltyError
from core.logo_preview import MAX_PREVIEWS_PER_USER, PreviewStore
from core.models import UserPrefs, create_card, default_prefs, update_prefs
from core.notify_logic import expiry_due, points_expiry_due

ALICE, BOB = "a" * 32, "b" * 32
NOW = datetime(2026, 12, 2, 10, 0, tzinfo=timezone.utc)
TODAY = date(2026, 12, 2)


def _card(owner, **kw):
    data = {"name": "Shop", "code": "123"}
    data.update(kw)
    return create_card(data, owner, NOW)


# ---------------------------------------------------------------- 17.1 features


def test_admin_features_reduced():
    assert set(F.FEATURE_IDS) == {
        "nfc", "shopping_list", "unused_reminder", "points_history", "points_expiry"
    }
    # Old ids in the Store are dropped silently, set/features_off refuse them.
    assert F.load_features({"manual_order": True, "low_balance": True}) == {}
    assert F.load_features_off(["find_by_code", "nfc"]) == ["nfc"]
    for old in ("default_sharing", "manual_order", "low_balance", "find_by_code",
                "high_contrast_cashier"):
        with pytest.raises(LoyaltyError):
            F.apply_changes({}, {old: True})


# ---------------------------------------------------------------- 17.2 prefs


def test_new_prefs_defaults_and_storage():
    p = default_prefs(ALICE)
    assert p.find_by_code and p.auto_used and p.logo_search_unified
    assert p.expiry_warning_days == 7 and p.auto_used_seconds == 4
    assert p.notify_chosen is False
    assert p.to_storage() == {}  # defaults omitted
    update_prefs(p, {"find_by_code": False, "expiry_warning_days": 30, "auto_used": False,
                     "auto_used_seconds": 15, "logo_search_unified": False})
    again = UserPrefs.from_dict({"user_id": ALICE, **p.to_storage()})
    assert again.to_dict() == p.to_dict()


@pytest.mark.parametrize("changes", [
    {"expiry_warning_days": -1},
    {"expiry_warning_days": 61},
    {"expiry_warning_days": "7"},
    {"expiry_warning_days": True},
    {"auto_used_seconds": 5},
    {"auto_used_seconds": True},
    {"auto_used_seconds": "4"},
    {"find_by_code": 1},
    {"logo_search_unified": "yes"},
    {"notify_chosen": True},  # server-only
])
def test_new_prefs_validation(changes):
    with pytest.raises(LoyaltyError) as exc:
        update_prefs(default_prefs(ALICE), changes)
    assert exc.value.code == ERR_INVALID_FORMAT


def test_new_prefs_bounds_ok():
    p = default_prefs(ALICE)
    for days in (0, 60):
        update_prefs(p, {"expiry_warning_days": days})
        assert p.expiry_warning_days == days
    for sec in (2, 4, 8, 15, 30):
        update_prefs(p, {"auto_used_seconds": sec})
        assert p.auto_used_seconds == sec


def test_invalid_stored_prefs_fall_back():
    p = UserPrefs.from_dict({"user_id": ALICE, "expiry_warning_days": 999, "auto_used_seconds": 3,
                             "find_by_code": False, "notify_chosen": True})
    assert p.expiry_warning_days == 7 and p.auto_used_seconds == 4
    assert p.find_by_code is False and p.notify_chosen is True


def test_notify_chosen_set_by_notify_service():
    p = default_prefs(ALICE)
    update_prefs(p, {"zone_notifications": False})
    assert not p.notify_chosen
    update_prefs(p, {"notify_service": None})  # "None" chosen by hand counts too
    assert p.notify_chosen and p.notify_service is None
    assert "notify_chosen" in p.to_api()


# ---------------------------------------------------------------- 17.2 expiry per owner


def test_expiry_window_per_owner():
    in_10 = (TODAY + timedelta(days=10)).isoformat()
    a = _card(ALICE, expiry=in_10)
    b = _card(BOB, expiry=in_10)
    days = {ALICE: 14, BOB: 7}
    due = expiry_due([a, b], TODAY, days.__getitem__, {})
    assert [c.owner_id for c in due] == [ALICE]
    # A fixed number still works (sensor, old callers).
    assert {c.id for c in expiry_due([a, b], TODAY, 10, {})} == {a.id, b.id}


def test_points_expiry_window_per_owner():
    in_3 = (TODAY + timedelta(days=3)).isoformat()
    a = _card(ALICE, points_expiry=in_3)
    b = _card(BOB, points_expiry=in_3)
    due = points_expiry_due([a, b], TODAY, {ALICE: 0, BOB: 3}.__getitem__, {})
    assert [c.owner_id for c in due] == [BOB]


# ---------------------------------------------------------------- 17.3 previews without card


def _add(store, user, card_id, now=NOW):
    return store.add(user, card_id, "logoapi", "shop.it", "image/png", b"x", now)


def test_preview_without_card_applies_to_any_card_of_the_user():
    store = PreviewStore()
    p = _add(store, ALICE, "")
    assert store.get(p.preview_id, ALICE, "card-1", NOW) is p
    assert store.get(p.preview_id, ALICE, "card-2", NOW) is p
    assert store.get(p.preview_id, BOB, "card-1", NOW) is None  # other user
    bound = _add(store, ALICE, "card-1")
    assert store.get(bound.preview_id, ALICE, "card-2", NOW) is None  # other card
    later = NOW + timedelta(minutes=10)
    assert store.get(p.preview_id, ALICE, "card-1", later) is None  # expired


def test_preview_limit_per_user():
    assert MAX_PREVIEWS_PER_USER == 12
    store = PreviewStore()
    items = [_add(store, ALICE, "", NOW + timedelta(seconds=i)) for i in range(13)]
    now = NOW + timedelta(seconds=20)
    assert store.get(items[0].preview_id, ALICE, "c", now) is None
    assert all(store.get(i.preview_id, ALICE, "c", now) for i in items[1:])
