"""v0.10.0 (ARCHITETTURA §21.5–§21.7): full backup, encryption, choice of cards, restore."""

import base64
import io
import json
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from core.backup import (
    ERR_ADMIN_BACKUP,
    ERR_BAD_PASSWORD,
    ERR_PASSWORD_REQUIRED,
    MAGIC,
    SCOPE_ADMIN,
    SCOPE_USER,
    UploadStore,
    backup_filename,
    build_backup,
    is_encrypted,
    parse_backup,
    plan_restore,
    select_cards,
    select_cards_auto,
)
from core.errors import LoyaltyError, ValidationError
from core.models import VIS_SHARED, create_card, default_prefs

NOW = datetime(2026, 12, 10, 9, 30, tzinfo=timezone.utc)
ALICE, BOB, CAROL = "alice", "bob", "carol"
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
SVG = b'<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"></svg>'


def _ids():
    n = iter(range(1, 10_000))
    return lambda: f"{next(n):032x}"


def _card(owner, name, code="12345678", ids=None, **extra):
    data = {"name": name, "code": code, "barcode_format": "CODE_128", **extra}
    return create_card(data, owner, now=NOW, id_factory=ids or _ids())


@pytest.fixture
def cards():
    ids = _ids()
    alice_private = _card(ALICE, "Alpha", "111", ids)
    alice_shared = _card(ALICE, "Beta", "222", ids, visibility=VIS_SHARED, shared_with=[BOB])
    bob_private = _card(BOB, "Gamma", "333", ids)
    carol_shared_all = _card(CAROL, "Delta", "444", ids, visibility=VIS_SHARED, shared_with=["*"])
    return [alice_private, alice_shared, bob_private, carol_shared_all]


# ---------------------------------------------------------------- choice of cards


def test_user_backup_has_only_own_cards(cards):
    names = [c.name for c in select_cards(cards, BOB, SCOPE_USER)]
    assert names == ["Gamma"]  # not "Beta", shared with Bob by Alice


def test_admin_backup_without_full_access_skips_others_private(cards):
    names = {c.name for c in select_cards(cards, ALICE, SCOPE_ADMIN, is_admin=True)}
    assert names == {"Alpha", "Beta", "Delta"}


def test_admin_backup_with_full_access_has_everything(cards):
    names = {c.name for c in select_cards(cards, ALICE, SCOPE_ADMIN, True, admin_full_access=True)}
    assert names == {"Alpha", "Beta", "Gamma", "Delta"}


def test_admin_scope_refused_to_users(cards):
    with pytest.raises(ValidationError):
        select_cards(cards, BOB, SCOPE_ADMIN, is_admin=False)


def test_auto_backup_is_the_admins_view(cards):
    assert {c.name for c in select_cards_auto(cards, [ALICE], False)} == {"Alpha", "Beta", "Delta"}
    assert len(select_cards_auto(cards, [ALICE], True)) == 4


# ---------------------------------------------------------------- format


def test_format_and_filename(cards):
    cards[0].logo = {"source": "upload", "mime": "image/png", "updated_at": "x", "version": 1}
    cards[0].points_history = [{"date": "2026-12-01", "points": 10}]
    cards[0].locations = [{"id": "l1", "lat": 1.0, "lon": 2.0}]
    data = build_backup(cards, {cards[0].id: ("image/png", PNG)}, scope=SCOPE_USER,
                        app_version="0.10.0", now=NOW, prefs=default_prefs(ALICE))
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        doc = json.loads(zf.read("backup.json"))
        assert zf.read(f"logos/{cards[0].id}.png") == PNG
    assert doc["format"] == "loyalty_hub_backup" and doc["format_version"] == 1
    assert doc["scope"] == "user" and doc["app_version"] == "0.10.0"
    assert doc["cards"][0]["points_history"] == [{"date": "2026-12-01", "points": 10}]
    assert "admin_notice_accepted" not in doc["prefs"]
    utc = timezone.utc
    assert backup_filename(NOW, utc, False) == "loyalty-hub-backup-2026-12-10.zip"
    assert backup_filename(NOW, utc, True, auto=True) == "loyalty-hub-auto-2026-12-10-0930.lhbackup"


def test_password_roundtrip_and_errors(cards):
    data = build_backup(cards[:1], {}, scope=SCOPE_USER, app_version="0.10.0", now=NOW, password="segreta")
    assert is_encrypted(data) and data.startswith(MAGIC)
    assert b"Alpha" not in data
    assert parse_backup(data, "segreta").cards[0]["name"] == "Alpha"
    with pytest.raises(LoyaltyError) as exc:
        parse_backup(data, "sbagliata")
    assert exc.value.code == ERR_BAD_PASSWORD
    with pytest.raises(LoyaltyError) as exc:
        parse_backup(data, None)
    assert exc.value.code == ERR_PASSWORD_REQUIRED


def test_not_a_backup():
    for raw in (b"hello", _zip({"other.json": b"{}"}), _zip({"backup.json": b'{"format": "x"}'})):
        with pytest.raises(ValidationError):
            parse_backup(raw)


def _zip(files):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        for name, blob in files.items():
            zf.writestr(name, blob)
    return buf.getvalue()


# ---------------------------------------------------------------- restore


def _backup(cards, scope=SCOPE_USER, logos=None, prefs=None):
    return parse_backup(build_backup(cards, logos or {}, scope=scope, app_version="0.10.0",
                                     now=NOW, prefs=prefs))


def test_restore_keeps_ids_and_skips_present(cards):
    parsed = _backup(cards[:2])
    plan = plan_restore(parsed, user_id=ALICE, is_admin=False, existing=[])
    assert [c.id for c in plan.cards] == [cards[0].id, cards[1].id]
    assert all(c.owner_id == ALICE for c in plan.cards)
    # Second restore of the same file: everything already there, nothing overwritten.
    again = plan_restore(parsed, user_id=ALICE, is_admin=False, existing=plan.cards)
    assert (len(again.cards), again.existing) == (0, 2)


def test_restore_skips_same_card_key_with_another_id(cards):
    other = _card(ALICE, " alpha ", "111", lambda: "f" * 32)
    plan = plan_restore(_backup(cards[:1]), user_id=ALICE, is_admin=False, existing=[other])
    assert (len(plan.cards), plan.existing) == (0, 1)


def test_restore_skips_ids_in_trash(cards):
    plan = plan_restore(_backup(cards[:1]), user_id=ALICE, is_admin=False, existing=[],
                        existing_ids={cards[0].id})
    assert plan.existing == 1 and not plan.cards


def test_user_restore_on_a_new_ha_takes_ownership(cards):
    plan = plan_restore(_backup(cards[2:3]), user_id="new-bob", is_admin=False, existing=[])
    assert plan.cards[0].owner_id == "new-bob"


def test_admin_restore_owners(cards):
    parsed = _backup(cards, scope=SCOPE_ADMIN)
    plan = plan_restore(parsed, user_id=ALICE, is_admin=True, existing=[], known_user_ids={ALICE, BOB})
    owners = {c.name: c.owner_id for c in plan.cards}
    assert owners == {"Alpha": ALICE, "Beta": ALICE, "Gamma": BOB, "Delta": ALICE}
    assert plan.owners_missing == 1  # Carol is gone


def test_admin_backup_refused_to_users(cards):
    with pytest.raises(LoyaltyError) as exc:
        plan_restore(_backup(cards, scope=SCOPE_ADMIN), user_id=BOB, is_admin=False, existing=[])
    assert exc.value.code == ERR_ADMIN_BACKUP


def test_user_then_admin_restore_no_duplicates(cards):
    """Bob restores his own backup, then the admin restores the full one: first wins."""
    bob_plan = plan_restore(_backup(cards[2:3]), user_id=BOB, is_admin=False, existing=[])
    admin = plan_restore(_backup(cards, scope=SCOPE_ADMIN), user_id=ALICE, is_admin=True,
                         existing=bob_plan.cards, known_user_ids={ALICE, BOB, CAROL})
    assert admin.existing == 1 and len(admin.cards) == 3


def test_restore_validates_cards(cards):
    good = cards[0].to_storage()
    bad_id = {**cards[1].to_storage(), "id": "../x"}
    bad_color = {**cards[2].to_storage(), "color": "red"}
    raw = _zip({"backup.json": json.dumps({"format": "loyalty_hub_backup", "format_version": 1,
                                           "scope": "user", "cards": [good, bad_id, bad_color, 5]})})
    plan = plan_restore(parse_backup(raw), user_id=ALICE, is_admin=False, existing=[])
    assert len(plan.cards) == 1 and len(plan.errors) == 3


def test_restore_logos_any_format(cards):
    a, b, c = cards[0], cards[1], cards[2]
    for card, mime in ((a, "image/png"), (b, "image/svg+xml"), (c, "image/png")):
        card.logo = {"source": "upload", "mime": mime, "updated_at": "x", "version": 1, "checked_at": "y"}
    logos = {a.id: ("image/png", PNG), b.id: ("image/svg+xml", SVG), c.id: ("image/png", b"not an image")}
    plan = plan_restore(_backup([a, b, c], logos=logos), user_id=ALICE, is_admin=False, existing=[])
    assert set(plan.logos) == {a.id, b.id}
    by_id = {x.id: x for x in plan.cards}
    assert by_id[c.id].logo is None  # damaged file: no logo
    assert "checked_at" not in by_id[a.id].logo


def test_restore_prefs_only_when_asked(cards):
    prefs = default_prefs(ALICE)
    prefs.grouping = False
    prefs.admin_notice_accepted = 7
    parsed = _backup(cards[:1], prefs=prefs)
    assert plan_restore(parsed, user_id=ALICE, is_admin=False, existing=[]).prefs is None
    plan = plan_restore(parsed, user_id="x", is_admin=False, existing=[], include_prefs=True)
    assert plan.prefs.user_id == "x" and plan.prefs.grouping is False
    assert plan.prefs.admin_notice_accepted is None


# ---------------------------------------------------------------- upload in pieces


def test_upload_pieces():
    store = UploadStore(max_bytes=10)
    blob = b"0123456789"
    b64 = base64.b64encode(blob).decode()
    uid, size = store.add(ALICE, None, b64[:8], 0, "u1")
    uid, size = store.add(ALICE, uid, b64[8:], 1, "u2")
    assert (uid, size) == ("u1", 10)
    assert store.get(ALICE, uid, 2) == blob
    with pytest.raises(ValidationError):
        store.get(BOB, uid, 2)  # another user's upload
    with pytest.raises(ValidationError):
        store.add(ALICE, uid, "QQ==", 3, "x")  # over the limit
    with pytest.raises(ValidationError):
        store.get(ALICE, uid, 3)  # dropped
    uid, _ = store.add(ALICE, None, "QQ==", 0, "u3")
    with pytest.raises(ValidationError):
        store.get(ALICE, uid, 10_000)  # expired


def test_browser_png_icons_only_png_of_exported_cards():
    from core.transfer import browser_png_icons

    png = base64.b64encode(PNG).decode()
    jpeg = base64.b64encode(b"\xff\xd8\xff" + b"\x00" * 10).decode()
    out = browser_png_icons({"a": png, "b": jpeg, "c": png, "d": "!!"}, {"a", "b", "d"})
    assert out == {"a": PNG}


# ---------------------------------------------------------------- automatic backup (§21.7)


def test_auto_due():
    from core.backup import auto_due

    assert not auto_due("off", NOW, None)
    assert auto_due("daily", NOW, None)
    assert not auto_due("daily", NOW, "2026-12-10T01:00:00+00:00")
    assert auto_due("daily", NOW, "2026-12-09T09:30:00+00:00")
    assert not auto_due("weekly", NOW, "2026-12-05T09:30:00+00:00")
    assert auto_due("weekly", NOW, "2026-12-03T09:30:00+00:00")


@pytest.fixture
def roots(tmp_path):
    (tmp_path / "share" / "nas" / "copies").mkdir(parents=True)
    (tmp_path / "share" / ".hidden").mkdir()
    (tmp_path / "share" / "file.txt").write_text("x")
    (tmp_path / "secret").mkdir()
    return {"ha": tmp_path / "config" / "loyalty_hub" / "backups",
            "share": tmp_path / "share", "media": tmp_path / "media"}


def test_folder_browser_shows_only_folders_inside_the_root(roots):
    from core.backup import list_folders

    top = list_folders(roots, "share")
    assert top["folders"] == ["nas"] and top["parent"] is None  # no files, no hidden folders
    assert {r["id"]: r["available"] for r in top["roots"]} == {"ha": True, "share": True, "media": False}
    sub = list_folders(roots, "share", "nas/")
    assert (sub["path"], sub["parent"], sub["folders"]) == ("nas", "", ["copies"])
    assert list_folders(roots, "ha")["folders"] == []  # created when missing


@pytest.mark.parametrize("path", ["..", "../secret", "nas/../../secret", "missing", "a\\b", "C:", "file.txt", "a\0b"])
def test_folder_cannot_leave_the_root(roots, path):
    from core.backup import ERR_BACKUP_FOLDER, resolve_folder

    with pytest.raises(ValidationError) as exc:
        resolve_folder(roots, "share", path)
    assert exc.value.code == ERR_BACKUP_FOLDER


def test_folder_link_out_of_the_root_is_refused(roots, tmp_path):
    from core.backup import list_folders, resolve_folder

    try:
        (tmp_path / "share" / "link").symlink_to(tmp_path / "secret", target_is_directory=True)
    except OSError:
        pytest.skip("links not allowed here")
    assert "link" not in list_folders(roots, "share")["folders"]
    with pytest.raises(ValidationError):
        resolve_folder(roots, "share", "link")


def test_unknown_or_missing_root(roots):
    from core.backup import resolve_folder

    for root in ("media", "etc", None, "/share"):
        with pytest.raises(ValidationError):
            resolve_folder(roots, root, "")


def test_create_folder(roots):
    from core.backup import create_folder

    assert create_folder(roots, "share", "nas", " Tessere 2026 ") == "nas/Tessere 2026"
    assert (roots["share"] / "nas" / "Tessere 2026").is_dir()
    for bad in ("", "..", "a/b", ".x", "x" * 65, None):
        with pytest.raises(ValidationError):
            create_folder(roots, "share", "", bad)


# ---------------------------------------------------------------- passwords (§21.10 B)


GOOD = "gatto-blu"


def test_password_rule():
    from core.passwords import ERR_WEAK_PASSWORD, check_password

    assert check_password(GOOD) == GOOD
    for bad in (None, "", "corta12", "1234567890", "Password123", "LOYALTYHUB", " " * 9, "x" * 257):
        with pytest.raises(ValidationError) as exc:
            check_password(bad)
        assert exc.value.code == ERR_WEAK_PASSWORD


def test_same_obvious_passwords_in_the_panel():
    import re
    from pathlib import Path

    from core.passwords import OBVIOUS

    text = (Path(__file__).parents[1] / "frontend/src/password.ts").read_text(encoding="utf-8")
    listed = re.search(r"OBVIOUS = new Set\(`(.*?)`", text, re.S).group(1).split()
    assert set(listed) == OBVIOUS


def test_password_required_with_cards_of_others(cards):
    from core.backup import checked_password

    assert checked_password(cards[:2], ALICE, None) is None
    assert checked_password(cards, ALICE, GOOD) == GOOD
    with pytest.raises(ValidationError) as exc:
        checked_password(cards, ALICE, "")
    assert exc.value.code == ERR_PASSWORD_REQUIRED
    with pytest.raises(ValidationError):
        checked_password(cards[:2], ALICE, "12345678")


def test_auto_settings_always_need_a_password():
    from core.backup import load_auto_settings, public_auto_settings, update_auto_settings

    start = load_auto_settings(None)
    assert start == {"frequency": "off", "keep": 4, "root": "ha", "path": ""}
    with pytest.raises(ValidationError) as exc:
        update_auto_settings(start, {"frequency": "daily"})
    assert exc.value.code == ERR_PASSWORD_REQUIRED
    on = update_auto_settings(start, {"frequency": "daily", "password": GOOD, "keep": 2})
    kept = update_auto_settings(on, {"keep": 3, "password": None})
    assert kept["password"] == GOOD and kept["keep"] == 3
    public = public_auto_settings(kept)
    assert public["has_password"] is True and GOOD not in str(public)
    with pytest.raises(ValidationError):
        update_auto_settings(on, {"clear_password": True})
    off = update_auto_settings(on, {"frequency": "off", "clear_password": True})
    assert "password" not in off
    assert load_auto_settings({"frequency": "daily"})["frequency"] == "off"


def test_migrate_options_of_the_test_build():
    from core.backup import migrate_auto_options

    out = migrate_auto_options({"backup_frequency": "weekly", "backup_keep": 7,
                                "backup_folder": "/share/nas/x", "backup_password": GOOD}, "/config")
    assert out == {"frequency": "weekly", "keep": 7, "root": "share", "path": "nas/x", "password": GOOD}
    weak = migrate_auto_options({"backup_frequency": "daily", "backup_password": "abc"}, "/config")
    assert weak["frequency"] == "off" and "password" not in weak


# ---------------------------------------------------------------- export (§21.10 D)


def test_export_scopes(cards):
    from core.permissions import Actor
    from core.transfer import ERR_CONFIRM_OTHERS, select_export_cards

    def names(*a, **k):
        return {c.name for c in select_export_cards(cards, *a, **k)}

    assert names(Actor(BOB), "user") == {"Gamma"}
    assert names(Actor(BOB), "user", include_shared=True) == {"Beta", "Gamma", "Delta"}
    # An admin with full access who exports "as a user" never gets the private ones.
    assert names(Actor(ALICE, True, True), "user", include_shared=True) == {"Alpha", "Beta", "Delta"}
    with pytest.raises(LoyaltyError):
        names(Actor(BOB), "admin", confirm_others=True)
    with pytest.raises(LoyaltyError) as exc:
        names(Actor(ALICE, True), "admin")
    assert exc.value.code == ERR_CONFIRM_OTHERS
    assert names(Actor(ALICE, True), "admin", confirm_others=True) == {"Alpha", "Beta", "Delta"}
    assert len(names(Actor(ALICE, True, True), "admin", confirm_others=True)) == 4


# ---------------------------------------------------------------- import, cards already there (§21.10 E)


def _import(rows, existing=(), owner=ALICE, **kw):
    from core.csv_io import export_csv
    from core.transfer import import_bytes

    ids = _ids()
    raw = export_csv([_card(owner, name, code, ids) for name, code in rows])
    raw = raw.encode("utf-8") if isinstance(raw, str) else raw
    return import_bytes("csv", raw, owner, existing=existing, now=NOW, **kw)


def test_import_already_present_ignores_accents_spaces_capitals():
    have = [_card(ALICE, "Mercatò", "AB 12")]
    res = _import([("MERCATO", "ab12"), ("Nuovo", "999")], have)
    assert (res.existing, res.imported, res.skipped) == (1, 1, 1)


def test_import_similar_is_the_users_choice():
    have = [_card(ALICE, "Coop", "111")]
    res = _import([("Nuovo", "999"), ("Coop Alleanza", "111")], have)
    assert res.imported == 1
    assert len(res.similar) == 1
    item = res.similar[0]
    assert (item["name"], item["existing_name"], item["code"]) == ("Coop Alleanza", "Coop", "111")
    again = _import([("Nuovo", "999"), ("Coop Alleanza", "111")], have, import_similar={item["index"]})
    assert again.imported == 2 and not again.similar


def test_import_same_code_for_two_shops_in_one_file():
    res = _import([("Uno", "555"), ("Due", "555"), ("uno", "555")])
    assert (res.imported, res.existing) == (2, 1)


def test_import_trash_and_shared_cards():
    trashed = [_card(ALICE, "Vecchia", "777")]
    shared = [_card(BOB, "Famiglia", "888", visibility=VIS_SHARED, shared_with=[ALICE]),
              _card(BOB, "Segreta", "889")]
    res = _import([("Vecchia", "777"), ("Famiglia", "888"), ("Segreta", "889")], shared, trashed=trashed)
    # Bob's private card is never mentioned: Alice simply imports hers.
    assert (res.in_trash, res.shared_existing, res.imported) == (1, 1, 1)


def test_write_auto_backup_keeps_last_n_and_only_ours(tmp_path):
    from core.backup import write_auto_backup

    (tmp_path / "mine.zip").write_bytes(b"x")  # not ours: never deleted
    for day in range(1, 6):
        write_auto_backup(tmp_path, f"loyalty-hub-auto-2026-12-0{day}-0330.zip", b"z", 3)
    names = sorted(p.name for p in tmp_path.iterdir())
    assert names == ["loyalty-hub-auto-2026-12-03-0330.zip", "loyalty-hub-auto-2026-12-04-0330.zip",
                     "loyalty-hub-auto-2026-12-05-0330.zip", "mine.zip"]
    with pytest.raises(ValidationError):
        write_auto_backup(tmp_path, "../evil.zip", b"z", 3)


# ------------------------------------------------ §21.12: attempts, recovery, warnings

ROME = __import__("zoneinfo").ZoneInfo("Europe/Rome")


def _on(**extra):
    from core.backup import load_auto_settings

    return load_auto_settings({"frequency": "daily", "password": GOOD, **extra})


def test_next_run_is_the_next_0330_when_due():
    from core.backup import next_run

    # 09:30 UTC = 10:30 in Rome -> tomorrow 03:30 Rome = 02:30 UTC
    assert next_run("daily", NOW, None, ROME) == datetime(2026, 12, 11, 2, 30, tzinfo=timezone.utc)
    assert next_run("off", NOW, None, ROME) is None
    # weekly, last copy yesterday at 03:30 -> the 03:30 six days later
    last = "2026-12-09T02:30:00+00:00"
    assert next_run("weekly", NOW, last, ROME) == datetime(2026, 12, 16, 2, 30, tzinfo=timezone.utc)


def test_first_turn_on_waits_for_0330_no_recovery():
    from core.backup import load_auto_settings, settings_saved, startup_plan

    off = load_auto_settings(None)
    on = settings_saved(off, _on(), NOW, ROME)
    assert on["due_at"] == "2026-12-11T02:30:00+00:00"
    # restart before 03:30: the timer waits for 03:30, nothing runs now
    later = datetime(2026, 12, 10, 20, 0, tzinfo=timezone.utc)
    settings, run_at = startup_plan(on, later, ROME)
    assert run_at == datetime(2026, 12, 11, 2, 30, tzinfo=timezone.utc)
    # an old storage without due_at: planned at the next 03:30, no recovery
    settings, run_at = startup_plan(_on(), later, ROME)
    assert run_at == datetime(2026, 12, 11, 2, 30, tzinfo=timezone.utc)


def test_recovery_10_minutes_after_start_when_a_copy_was_missed():
    from core.backup import startup_plan

    missed = _on(due_at="2026-12-10T02:30:00+00:00")
    settings, run_at = startup_plan(missed, NOW, ROME)
    assert run_at == NOW + timedelta(minutes=10)
    assert settings["due_at"] == missed["due_at"]
    # turned off: nothing planned
    from core.backup import load_auto_settings

    off = load_auto_settings({"frequency": "off", "due_at": "2026-12-10T02:30:00+00:00"})
    assert "due_at" not in off
    assert startup_plan(off, NOW, ROME)[1] is None


def test_retry_after_one_hour_then_failed_and_next_night():
    from core.backup import after_failure, failed_event

    first = after_failure(_on(due_at="x"), NOW, "folder_missing", ROME)
    assert not first.failed and not first.notify
    assert first.settings["retry"] is True
    assert first.settings["due_at"] == (NOW + timedelta(hours=1)).isoformat()
    assert "failed_at" not in first.settings
    second = after_failure(first.settings, NOW + timedelta(hours=1), "folder_missing", ROME)
    assert second.failed and second.notify
    s = second.settings
    assert "retry" not in s and s["failed_reason"] == "folder_missing"
    assert s["failed_at"] == (NOW + timedelta(hours=1)).isoformat()
    assert s["notified_at"] == s["failed_at"]
    # tried again the next night, also when weekly
    assert s["due_at"] == "2026-12-11T02:30:00+00:00"
    weekly = after_failure({**first.settings, "frequency": "weekly"}, NOW, "other", ROME)
    assert weekly.settings["due_at"] == "2026-12-11T02:30:00+00:00"
    assert failed_event(s) == {
        "reason": "folder_missing",
        "failed_at": s["failed_at"],
        "last_success": None,
    }
    assert GOOD not in str(failed_event(s))


def test_phone_notification_first_time_then_once_a_week():
    from core.backup import after_failure

    s = _on()
    sent = []
    for night in range(15):
        now = datetime(2026, 12, 10, 2, 30, tzinfo=timezone.utc) + timedelta(days=night)
        s = after_failure(s, now, "not_writable", ROME).settings  # first attempt
        out = after_failure(s, now + timedelta(hours=1, minutes=night % 3), "not_writable", ROME)
        s = out.settings
        if out.notify:
            sent.append(night)
    assert sent == [0, 7, 14]


def test_success_removes_every_warning_and_settings_cancel_the_retry():
    from core.backup import after_failure, after_success, public_auto_settings, settings_saved

    s = after_failure(_on(), NOW, "other", ROME).settings
    s = after_failure(s, NOW, "other", ROME).settings
    assert public_auto_settings(s)["failed_reason"] == "other"
    # "Save now" clears the warnings but does not move the scheduled copy
    manual = after_success(s, NOW, "loyalty-hub-auto-2026-12-10-1030.lhbackup", False, ROME)
    for key in ("failed_at", "failed_reason", "notified_at"):
        assert key not in manual
    assert manual["due_at"] == s["due_at"] and "last_auto_at" not in manual
    auto = after_success(s, NOW, "loyalty-hub-auto-2026-12-10-1030.lhbackup", True, ROME)
    assert auto["last_auto_at"] == NOW.isoformat()
    # a copy at 10:30 (recovery): tonight is too early for the next daily one
    assert auto["due_at"] == "2026-12-12T02:30:00+00:00"
    # a new folder cancels the second attempt waiting; the same settings do not
    retry = after_failure(_on(), NOW, "other", ROME).settings
    assert settings_saved(retry, retry, NOW, ROME)["retry"] is True
    moved = settings_saved(retry, {**retry, "path": "nas"}, NOW, ROME)
    assert "retry" not in moved and moved["due_at"] == "2026-12-11T02:30:00+00:00"
    off = settings_saved(retry, {**retry, "frequency": "off"}, NOW, ROME)
    assert "retry" not in off and "due_at" not in off


def test_failure_reason_and_notification_texts():
    from core.backup import (
        ERR_BACKUP_FOLDER,
        ERR_BACKUP_WRITE,
        failure_notification,
        failure_reason,
    )
    from core.i18n import Translator, load_catalogs

    assert failure_reason(ERR_BACKUP_FOLDER) == "folder_missing"
    assert failure_reason(ERR_BACKUP_WRITE) == "not_writable"
    assert failure_reason("bad_password") == "other"
    catalogs = load_catalogs(Path(__file__).parents[1] / "custom_components/loyalty_hub/i18n")
    it = Translator(catalogs, "it")
    s = {"failed_reason": "folder_missing", "last_at": "2026-12-09T02:30:00+00:00"}
    n = failure_notification(s, ROME, it)
    assert n.message == (
        "Backup automatico di Loyalty Hub non riuscito: cartella non trovata. "
        "Ultimo riuscito: 09/12/2026 03:30"
    )
    assert n.data["clickAction"] == "/loyalty-hub?settings=backup"
    never = failure_notification({"failed_reason": "x"}, ROME, Translator(catalogs, "en"))
    assert never.message.endswith("other error. Last successful: never")
