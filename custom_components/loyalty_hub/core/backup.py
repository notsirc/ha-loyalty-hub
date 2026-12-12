"""Full Loyalty Hub backup (ARCHITETTURA §21.5): format, encryption, card choice, restore.

Pure Python (no homeassistant imports). The HA layer reads the logo files, the users
and the cards, calls these functions in the executor and writes the result.

File: a zip with `backup.json` and `logos/<card_id>.<ext>`. With a password the file is
`LHB1` + salt (16 B) + nonce (12 B) + the zip encrypted with AES-256-GCM, key from
Scrypt(n=2**15, r=8, p=1). The `cryptography` package ships with Home Assistant.
"""

from __future__ import annotations

import io
import json
import os
import re
import zipfile
from collections.abc import Collection, Iterable
from dataclasses import dataclass, field
from pathlib import Path
from datetime import datetime, time, timedelta, timezone, tzinfo
from typing import Any

from .barcode import BarcodeFormat, validate_code
from .errors import ERR_INVALID_FORMAT, LoyaltyError, ValidationError
from .logos import EXT_BY_MIME, MAX_LOGO_BYTES, validate_logo_bytes
from .i18n import Translator
from .notify_logic import NOTIFY_GROUP, PANEL_PATH, Notification
from .models import (
    EDITABLE_FIELDS,
    Card,
    UserPrefs,
    _validate_field,
    card_key,
)
from .passwords import MAX_PASSWORD_LEN, check_password
from .permissions import Actor, can_view

FORMAT = "loyalty_hub_backup"
FORMAT_VERSION = 1
SCOPE_USER = "user"
SCOPE_ADMIN = "admin"
SCOPES = (SCOPE_USER, SCOPE_ADMIN)
MAGIC = b"LHB1"
SALT_LEN = 16
NONCE_LEN = 12
MAX_BACKUP_BYTES = 25 * 1024 * 1024
# Uncompressed content of the zip (protects against zip bombs).
MAX_UNZIPPED_BYTES = 60 * 1024 * 1024
MAX_BACKUP_CARDS = 5000
MAX_ERRORS_REPORTED = 50
BACKUP_JSON = "backup.json"
MIME_ZIP = "application/zip"
MIME_ENCRYPTED = "application/octet-stream"
ERR_BAD_PASSWORD = "bad_password"
ERR_PASSWORD_REQUIRED = "password_required"
ERR_ADMIN_BACKUP = "admin_backup"

_ID_RE = re.compile(r"[0-9a-f]{32}")
_MIME_BY_EXT = {ext: mime for mime, ext in EXT_BY_MIME.items()}
# Prefs never taken from a file: the admin notice must be accepted again (§11.1).
_PREFS_KEEP_CURRENT = ("admin_notice_accepted", "notify_chosen")


class BadPasswordError(LoyaltyError):
    code = ERR_BAD_PASSWORD


# ---------------------------------------------------------------- encryption


def _key(password: str, salt: bytes) -> bytes:
    from cryptography.hazmat.primitives.kdf.scrypt import Scrypt

    return Scrypt(salt=salt, length=32, n=2**15, r=8, p=1).derive(password.encode("utf-8"))


def _check_password(password: str) -> str:
    if not isinstance(password, str) or not password or len(password) > MAX_PASSWORD_LEN:
        raise ValidationError("invalid password", ERR_INVALID_FORMAT)
    return password


def encrypt(data: bytes, password: str, salt: bytes | None = None, nonce: bytes | None = None) -> bytes:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    salt = salt or os.urandom(SALT_LEN)
    nonce = nonce or os.urandom(NONCE_LEN)
    key = _key(_check_password(password), salt)
    return MAGIC + salt + nonce + AESGCM(key).encrypt(nonce, data, MAGIC)


def is_encrypted(data: bytes) -> bool:
    return data[: len(MAGIC)] == MAGIC


def decrypt(data: bytes, password: str | None) -> bytes:
    from cryptography.exceptions import InvalidTag
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    if not password:
        raise BadPasswordError("password required", ERR_PASSWORD_REQUIRED)
    head = len(MAGIC)
    salt = data[head : head + SALT_LEN]
    nonce = data[head + SALT_LEN : head + SALT_LEN + NONCE_LEN]
    body = data[head + SALT_LEN + NONCE_LEN :]
    if len(salt) != SALT_LEN or len(nonce) != NONCE_LEN or not body:
        raise ValidationError("damaged backup file", ERR_INVALID_FORMAT)
    try:
        return AESGCM(_key(_check_password(password), salt)).decrypt(nonce, body, MAGIC)
    except InvalidTag as exc:
        raise BadPasswordError("wrong password (or damaged file)") from exc


# ---------------------------------------------------------------- choice of cards


def select_cards(
    cards: Iterable[Card],
    user_id: str,
    scope: str,
    is_admin: bool = False,
    admin_full_access: bool = False,
) -> list[Card]:
    """User: only the own cards. Admin: what the admin sees normally, plus the private
    cards of the others only with "admin sees everything" on (DECISIONI 2026-12-10).
    Trash entries are not in `cards` (they live elsewhere)."""
    if scope == SCOPE_USER:
        return [c for c in cards if c.owner_id == user_id]
    if scope != SCOPE_ADMIN or not is_admin:
        raise ValidationError("scope 'admin' is for administrators", ERR_INVALID_FORMAT)
    actor = Actor(user_id, True, admin_full_access)
    return [c for c in cards if can_view(c, actor)]


def checked_password(cards: Iterable[Card], user_id: str, password: str | None) -> str | None:
    """§21.10 B: a given password must be good; it is required when the file contains
    cards of other users."""
    if password:
        return check_password(password)
    if any(c.owner_id != user_id for c in cards):
        raise ValidationError("password required: cards of other users", ERR_PASSWORD_REQUIRED)
    return None


def select_cards_auto(
    cards: Iterable[Card], admin_ids: Collection[str], admin_full_access: bool
) -> list[Card]:
    """§21.7 automatic backup (no user acting): as the admin backup of every administrator."""
    out: list[Card] = []
    for card in cards:
        if admin_full_access or any(can_view(card, Actor(a, True, False)) for a in admin_ids):
            out.append(card)
    return out


# ---------------------------------------------------------------- create


def backup_filename(now: datetime, tz: tzinfo, encrypted: bool, auto: bool = False) -> str:
    local = now.astimezone(tz)
    ext = "lhbackup" if encrypted else "zip"
    if auto:
        return f"loyalty-hub-auto-{local:%Y-%m-%d-%H%M}.{ext}"
    return f"loyalty-hub-backup-{local:%Y-%m-%d}.{ext}"


def build_backup(
    cards: Iterable[Card],
    logos: dict[str, tuple[str, bytes]],
    *,
    scope: str,
    app_version: str,
    now: datetime,
    prefs: UserPrefs | None = None,
    password: str | None = None,
) -> bytes:
    """Zip (or encrypted zip) with every field of the cards and their current logos."""
    if scope not in SCOPES:
        raise ValidationError("unknown scope", ERR_INVALID_FORMAT)
    cards = list(cards)
    doc: dict[str, Any] = {
        "format": FORMAT,
        "format_version": FORMAT_VERSION,
        "app_version": app_version,
        "created_at": now.astimezone(timezone.utc).isoformat(timespec="seconds"),
        "scope": scope,
        "cards": [c.to_storage() for c in cards],
    }
    if prefs is not None:
        out = prefs.to_storage()
        for key in _PREFS_KEEP_CURRENT:
            out.pop(key, None)
        doc["prefs"] = out
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(BACKUP_JSON, json.dumps(doc, ensure_ascii=False, separators=(",", ":")))
        for card in cards:
            item = logos.get(card.id)
            if item is None:
                continue
            mime, blob = item
            ext = EXT_BY_MIME.get(mime)
            if ext:
                # Images are already compressed.
                zf.writestr(f"logos/{card.id}.{ext}", blob, zipfile.ZIP_STORED)
    data = buf.getvalue()
    if password:
        data = encrypt(data, password)
    if len(data) > MAX_BACKUP_BYTES:
        raise ValidationError("backup too large (max 25 MB)", ERR_INVALID_FORMAT)
    return data


# ---------------------------------------------------------------- read


@dataclass
class ParsedBackup:
    scope: str
    app_version: str
    created_at: str
    cards: list[Any]
    logos: dict[str, tuple[str, bytes]] = field(default_factory=dict)
    prefs: dict[str, Any] | None = None


def parse_backup(data: bytes, password: str | None = None) -> ParsedBackup:
    if not data:
        raise ValidationError("empty file", ERR_INVALID_FORMAT)
    if len(data) > MAX_BACKUP_BYTES:
        raise ValidationError("backup too large (max 25 MB)", ERR_INVALID_FORMAT)
    if is_encrypted(data):
        data = decrypt(data, password)
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as exc:
        raise ValidationError("not a Loyalty Hub backup", ERR_INVALID_FORMAT) from exc
    with zf:
        infos = zf.infolist()
        if sum(i.file_size for i in infos) > MAX_UNZIPPED_BYTES:
            raise ValidationError("backup too large once unpacked", ERR_INVALID_FORMAT)
        try:
            doc = json.loads(zf.read(BACKUP_JSON).decode("utf-8"))
        except (KeyError, UnicodeDecodeError, ValueError) as exc:
            raise ValidationError("not a Loyalty Hub backup", ERR_INVALID_FORMAT) from exc
        if not isinstance(doc, dict) or doc.get("format") != FORMAT:
            raise ValidationError("not a Loyalty Hub backup", ERR_INVALID_FORMAT)
        if not isinstance(doc.get("format_version"), int) or doc["format_version"] > FORMAT_VERSION:
            raise ValidationError("backup made by a newer version", ERR_INVALID_FORMAT)
        scope = doc.get("scope")
        if scope not in SCOPES:
            raise ValidationError("unknown scope", ERR_INVALID_FORMAT)
        cards = doc.get("cards")
        if not isinstance(cards, list) or len(cards) > MAX_BACKUP_CARDS:
            raise ValidationError("invalid card list", ERR_INVALID_FORMAT)
        logos: dict[str, tuple[str, bytes]] = {}
        for info in infos:
            m = re.fullmatch(r"logos/([0-9a-f]{32})\.([a-z]+)", info.filename)
            if not m or m.group(2) not in _MIME_BY_EXT or info.file_size > MAX_LOGO_BYTES:
                continue
            logos[m.group(1)] = (_MIME_BY_EXT[m.group(2)], zf.read(info))
        prefs = doc.get("prefs")
        return ParsedBackup(
            scope=scope,
            app_version=str(doc.get("app_version") or ""),
            created_at=str(doc.get("created_at") or ""),
            cards=cards,
            logos=logos,
            prefs=prefs if isinstance(prefs, dict) else None,
        )


# ---------------------------------------------------------------- restore


@dataclass
class RestorePlan:
    cards: list[Card] = field(default_factory=list)
    existing: int = 0
    errors: list[str] = field(default_factory=list)
    owners_missing: int = 0
    # card.id -> (mime, bytes): logos to write (checked; card.logo set accordingly).
    logos: dict[str, tuple[str, bytes]] = field(default_factory=dict)
    prefs: UserPrefs | None = None

    def to_response(self) -> dict[str, Any]:
        errors = self.errors[:MAX_ERRORS_REPORTED]
        if len(self.errors) > MAX_ERRORS_REPORTED:
            errors.append(f"... {len(self.errors) - MAX_ERRORS_REPORTED} more errors")
        return {
            "new": len(self.cards),
            "existing": self.existing,
            "errors": errors,
            "owners_missing": self.owners_missing,
            "logos": len(self.logos),
            "prefs": self.prefs is not None,
        }


def _restore_card(raw: Any) -> Card:
    """Card from a backup entry: editable fields validated like the API, the rest leniently."""
    if not isinstance(raw, dict):
        raise ValidationError("card must be an object", ERR_INVALID_FORMAT)
    card_id = raw.get("id")
    if not isinstance(card_id, str) or not _ID_RE.fullmatch(card_id):
        raise ValidationError("invalid card id", ERR_INVALID_FORMAT)
    for key in ("name", "code"):
        if key not in raw:
            raise ValidationError(f"{key} is required", ERR_INVALID_FORMAT)
    clean = {k: _validate_field(k, v) for k, v in raw.items() if k in EDITABLE_FIELDS}
    try:
        card = Card.from_dict({**raw, **clean, "owner_id": "", "logo_previous": None})
    except (KeyError, TypeError, ValueError) as exc:
        raise ValidationError("invalid card", ERR_INVALID_FORMAT) from exc
    validate_code(card.code, BarcodeFormat(card.barcode_format))
    if not isinstance(card.created_at, str) or not isinstance(card.updated_at, str):
        raise ValidationError("invalid dates", ERR_INVALID_FORMAT)
    return card


def _restore_logo(card: Card, logos: dict[str, tuple[str, bytes]]) -> tuple[str, bytes] | None:
    item = logos.get(card.id)
    if item is None or not isinstance(card.logo, dict):
        return None
    mime, blob = item
    try:
        if validate_logo_bytes(blob, allow_svg=True) != mime:
            return None
    except ValidationError:
        return None
    return mime, blob


def plan_restore(
    parsed: ParsedBackup,
    *,
    user_id: str,
    is_admin: bool,
    existing: Iterable[Card],
    existing_ids: Collection[str] = (),
    known_user_ids: Collection[str] = (),
    include_prefs: bool = False,
    current_prefs: UserPrefs | None = None,
) -> RestorePlan:
    """What a restore would do; writes nothing. A card already present (same id, then
    same card_key of the same owner) is skipped and never overwritten: the first restore wins.
    `existing_ids`: ids taken elsewhere (trash)."""
    if parsed.scope == SCOPE_ADMIN and not is_admin:
        raise ValidationError("an administrator backup can be restored only by an administrator", ERR_ADMIN_BACKUP)
    plan = RestorePlan()
    taken = {c.id for c in existing} | set(existing_ids)
    keys: dict[str, set[tuple[str, str]]] = {}
    for c in existing:
        keys.setdefault(c.owner_id, set()).add(card_key(c))
    known = set(known_user_ids)
    for index, raw in enumerate(parsed.cards, start=1):
        try:
            card = _restore_card(raw)
        except LoyaltyError as exc:
            name = raw.get("name") if isinstance(raw, dict) else None
            plan.errors.append(f"#{index} {name or ''}: {exc.message}".replace(" :", ":"))
            continue
        if card.id in taken:
            plan.existing += 1
            continue
        original = raw.get("owner_id")
        if parsed.scope == SCOPE_USER or not is_admin:
            card.owner_id = user_id
        elif isinstance(original, str) and original in known:
            card.owner_id = original
        else:
            card.owner_id = user_id
            plan.owners_missing += 1
        key = card_key(card)
        owner_keys = keys.setdefault(card.owner_id, set())
        if key in owner_keys:
            plan.existing += 1
            continue
        taken.add(card.id)
        owner_keys.add(key)
        logo = _restore_logo(card, parsed.logos)
        if logo is None:
            card.logo = None
        else:
            card.logo = {**card.logo, "mime": logo[0]}
            card.logo.pop("checked_at", None)
            plan.logos[card.id] = logo
        plan.cards.append(card)
    if include_prefs and parsed.prefs is not None:
        try:
            prefs = UserPrefs.from_dict({**parsed.prefs, "user_id": user_id})
        except (KeyError, TypeError, ValueError):
            plan.errors.append("prefs: invalid")
        else:
            current = current_prefs or UserPrefs(user_id=user_id)
            for key in _PREFS_KEEP_CURRENT:
                setattr(prefs, key, getattr(current, key))
            plan.prefs = prefs
    return plan


# ---------------------------------------------------------------- upload in pieces


# HA accepts WebSocket messages from the browser up to 4 MB (aiohttp default, not raised
# by HA): big files arrive in pieces of base64 and are joined here, in memory.
MAX_CHUNK_B64 = 1024 * 1024
UPLOAD_TTL_SECONDS = 15 * 60
MAX_UPLOADS_PER_USER = 2


@dataclass
class _Upload:
    user_id: str
    created: float
    parts: list[bytes] = field(default_factory=list)
    size: int = 0


class UploadStore:
    """Pieces of a file sent by one user; read back only by that user."""

    def __init__(self, max_bytes: int = MAX_BACKUP_BYTES) -> None:
        self._max = max_bytes
        self._items: dict[str, _Upload] = {}

    def _prune(self, now: float) -> None:
        for key in [k for k, u in self._items.items() if now - u.created > UPLOAD_TTL_SECONDS]:
            del self._items[key]

    def add(self, user_id: str, upload_id: str | None, chunk_b64: str, now: float, new_id: str) -> tuple[str, int]:
        """Append a piece; `upload_id` None starts a new file (id `new_id`). Returns (id, size)."""
        import base64
        import binascii

        self._prune(now)
        if not isinstance(chunk_b64, str) or not chunk_b64 or len(chunk_b64) > MAX_CHUNK_B64:
            raise ValidationError("invalid piece", ERR_INVALID_FORMAT)
        try:
            piece = base64.b64decode(chunk_b64, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ValidationError("invalid base64 data", ERR_INVALID_FORMAT) from exc
        if upload_id is None:
            mine = [k for k, u in self._items.items() if u.user_id == user_id]
            for key in mine[: max(0, len(mine) - MAX_UPLOADS_PER_USER + 1)]:
                del self._items[key]
            upload_id = new_id
            self._items[upload_id] = _Upload(user_id, now)
        item = self._items.get(upload_id)
        if item is None or item.user_id != user_id:
            raise ValidationError("upload not found (expired?)", ERR_INVALID_FORMAT)
        if item.size + len(piece) > self._max:
            del self._items[upload_id]
            raise ValidationError("file too large (max 25 MB)", ERR_INVALID_FORMAT)
        item.parts.append(piece)
        item.size += len(piece)
        return upload_id, item.size

    def get(self, user_id: str, upload_id: str, now: float) -> bytes:
        self._prune(now)
        item = self._items.get(upload_id)
        if item is None or item.user_id != user_id:
            raise ValidationError("upload not found (expired?)", ERR_INVALID_FORMAT)
        return b"".join(item.parts)

    def drop(self, upload_id: str) -> None:
        self._items.pop(upload_id, None)


# ---------------------------------------------------------------- automatic backup (§21.7)


FREQ_OFF = "off"
FREQ_DAILY = "daily"
FREQ_WEEKLY = "weekly"
FREQUENCIES = (FREQ_OFF, FREQ_DAILY, FREQ_WEEKLY)
DEFAULT_KEEP = 4
MIN_KEEP = 1
MAX_KEEP = 20
DEFAULT_AUTO_SUBDIR = ("loyalty_hub", "backups")
ROOT_HA = "ha"
ROOT_SHARE = "share"
ROOT_MEDIA = "media"
ROOTS = (ROOT_HA, ROOT_SHARE, ROOT_MEDIA)
MAX_FOLDERS = 200
_FOLDER_NAME_RE = re.compile(r"[\w \-]{1,64}")
ERR_BACKUP_FOLDER = "invalid_backup_folder"
ERR_FOLDER_NAME = "invalid_folder_name"
ERR_BACKUP_WRITE = "backup_write_failed"
# §21.12: state of the attempts and of the warnings.
_STATE_KEYS = ("failed_at", "failed_reason", "notified_at", "due_at")
_AUTO_NAME_RE = re.compile(r"loyalty-hub-auto-\d{4}-\d{2}-\d{2}-\d{4}\.(?:zip|lhbackup)")


def sanitize_frequency(value: Any) -> str:
    return value if value in FREQUENCIES else FREQ_OFF


def sanitize_keep(value: Any) -> int:
    try:
        n = int(value)
    except (TypeError, ValueError):
        return DEFAULT_KEEP
    return min(MAX_KEEP, max(MIN_KEEP, n))


def root_dirs(config_dir: str) -> dict[str, Path]:
    """The only places where the automatic backup can be saved."""
    return {
        ROOT_HA: Path(config_dir, *DEFAULT_AUTO_SUBDIR),
        ROOT_SHARE: Path("/share"),
        ROOT_MEDIA: Path("/media"),
    }


def resolve_folder(roots: dict[str, Path], root: Any, path: Any = "") -> Path:
    """Blocking. Existing folder `path` (relative, with "/") of a root; after resolve() it
    must still be inside that root. The Home Assistant root is created when missing."""
    base = roots.get(root) if isinstance(root, str) else None
    if base is None or not isinstance(path, str):
        raise ValidationError("unknown folder", ERR_BACKUP_FOLDER)
    parts = [p for p in path.split("/") if p]
    if any(p in (".", "..") or "\\" in p or ":" in p or "\0" in p for p in parts):
        raise ValidationError("invalid folder", ERR_BACKUP_FOLDER)
    try:
        if root == ROOT_HA:
            base.mkdir(parents=True, exist_ok=True)
        base = base.resolve(strict=True)
        real = base.joinpath(*parts).resolve(strict=True)
    except OSError as exc:
        raise ValidationError("the folder does not exist", ERR_BACKUP_FOLDER) from exc
    if not real.is_dir() or not (real == base or base in real.parents):
        raise ValidationError("the folder is not allowed", ERR_BACKUP_FOLDER)
    return real


def list_folders(roots: dict[str, Path], root: Any, path: Any = "") -> dict[str, Any]:
    """Blocking, §21.10 C: names of the subfolders (never files, never hidden ones)."""
    folder = resolve_folder(roots, root, path)
    base = roots[root].resolve()
    names: list[str] = []
    try:
        for entry in folder.iterdir():
            if entry.name.startswith("."):
                continue
            try:
                real = entry.resolve(strict=True)
                if real.is_dir() and base in real.parents:  # links out of the root are hidden
                    names.append(entry.name)
            except OSError:
                continue
    except OSError as exc:
        raise ValidationError("the folder cannot be read", ERR_BACKUP_FOLDER) from exc
    clean = "/".join(p for p in path.split("/") if p)
    return {
        "roots": [{"id": r, "available": r == ROOT_HA or d.is_dir()} for r, d in roots.items()],
        "root": root,
        "path": clean,
        "parent": clean.rpartition("/")[0] if clean else None,
        "folders": sorted(names, key=str.casefold)[:MAX_FOLDERS],
        "writable": os.access(folder, os.W_OK),
    }


def create_folder(roots: dict[str, Path], root: Any, path: Any, name: Any) -> str:
    """Blocking: new subfolder with a simple name. Returns its path inside the root."""
    folder = resolve_folder(roots, root, path)
    name = name.strip() if isinstance(name, str) else ""
    if not _FOLDER_NAME_RE.fullmatch(name):
        raise ValidationError("folder name: letters, digits, spaces, - and _", ERR_FOLDER_NAME)
    try:
        (folder / name).mkdir(exist_ok=True)
    except OSError as exc:
        raise ValidationError("the folder cannot be created", ERR_BACKUP_WRITE) from exc
    return "/".join([*(p for p in path.split("/") if p), name])


def load_auto_settings(raw: Any) -> dict[str, Any]:
    """Settings and state of the automatic backup from the storage (lenient)."""
    raw = raw if isinstance(raw, dict) else {}
    out: dict[str, Any] = {
        "frequency": sanitize_frequency(raw.get("frequency")),
        "keep": sanitize_keep(raw.get("keep")),
        "root": raw.get("root") if raw.get("root") in ROOTS else ROOT_HA,
        "path": raw["path"] if isinstance(raw.get("path"), str) else "",
    }
    for key in ("password", "last_at", "last_file", "last_auto_at", *_STATE_KEYS):
        if isinstance(raw.get(key), str) and raw[key]:
            out[key] = raw[key]
    if raw.get("retry") is True:
        out["retry"] = True
    if not out.get("password"):
        out["frequency"] = FREQ_OFF  # §21.10 B: never without a password
    if out["frequency"] == FREQ_OFF:  # nothing planned when it is off
        out.pop("due_at", None)
        out.pop("retry", None)
    return out


def update_auto_settings(current: dict[str, Any], changes: dict[str, Any]) -> dict[str, Any]:
    """New settings after a save in the panel (the folder is checked by the HA layer)."""
    out = dict(current)
    for key in ("frequency", "keep", "root", "path"):
        if key in changes:
            out[key] = changes[key]
    if changes.get("clear_password"):
        out.pop("password", None)
    if changes.get("password"):
        out["password"] = check_password(changes["password"])
    if sanitize_frequency(out.get("frequency")) != FREQ_OFF and not out.get("password"):
        raise ValidationError("the automatic backup needs a password", ERR_PASSWORD_REQUIRED)
    return load_auto_settings(out)


def public_auto_settings(settings: dict[str, Any]) -> dict[str, Any]:
    """For the panel: everything but the password, only whether there is one."""
    keys = ("frequency", "keep", "root", "path", "last_at", "last_file", "failed_at", "failed_reason")
    return {
        **{k: settings[k] for k in keys if k in settings},
        "has_password": bool(settings.get("password")),
    }


def migrate_auto_options(options: dict[str, Any], config_dir: str) -> dict[str, Any]:
    """Options of the 0.10.0 test build → settings. A weak or missing password turns it off."""
    raw: dict[str, Any] = {
        "frequency": options.get("backup_frequency"),
        "keep": options.get("backup_keep"),
    }
    try:
        raw["password"] = check_password(options.get("backup_password"))
    except ValidationError:
        pass
    folder = str(options.get("backup_folder") or "")
    for root, base in root_dirs(config_dir).items():
        prefix = base.as_posix()
        if folder == prefix or folder.startswith(prefix + "/"):
            raw["root"], raw["path"] = root, folder[len(prefix) :].strip("/")
    return load_auto_settings(raw)


def auto_due(frequency: str, now: datetime, last_at: str | None) -> bool:
    """At the 03:30 run: is a new automatic backup due? (a little margin for clock changes)."""
    if frequency not in (FREQ_DAILY, FREQ_WEEKLY):
        return False
    if not last_at:
        return True
    try:
        last = datetime.fromisoformat(last_at)
    except ValueError:
        return True
    hours = (now - last).total_seconds() / 3600
    return hours >= (20 if frequency == FREQ_DAILY else 6 * 24 + 20)


def write_auto_backup(folder: Path, name: str, blob: bytes, keep: int) -> list[str]:
    """Blocking: writes the file (atomically), then deletes only our oldest automatic files
    beyond `keep`, recognized by their name. Returns the names deleted."""
    if not _AUTO_NAME_RE.fullmatch(name):
        raise ValidationError("invalid file name", ERR_INVALID_FORMAT)
    tmp = folder / f".{name}.tmp"
    tmp.write_bytes(blob)
    os.replace(tmp, folder / name)
    ours = sorted(p.name for p in folder.iterdir() if p.is_file() and _AUTO_NAME_RE.fullmatch(p.name))
    old = ours[: max(0, len(ours) - sanitize_keep(keep))]
    for old_name in old:
        (folder / old_name).unlink(missing_ok=True)
    return old


# ------------------------------------------------ attempts and warnings (§21.12)

AUTO_TIME = time(3, 30)
RETRY_DELAY = timedelta(hours=1)
RECOVERY_DELAY = timedelta(minutes=10)
NOTIFY_EVERY = timedelta(days=7)
# Failures come once a night at about the same time: a little margin for the minutes.
_NOTIFY_MARGIN = timedelta(hours=2)
REASON_FOLDER = "folder_missing"
REASON_WRITE = "not_writable"
REASON_OTHER = "other"
REASONS = (REASON_FOLDER, REASON_WRITE, REASON_OTHER)
NOTIFY_TAG = "loyalty_hub_backup"
BACKUP_LINK = f"{PANEL_PATH}?settings=backup"
_SCHEDULE_KEYS = ("frequency", "root", "path", "password")


def _parse(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        out = datetime.fromisoformat(value)
    except ValueError:
        return None
    return out if out.tzinfo else out.replace(tzinfo=timezone.utc)


def _iso(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat()


def failure_reason(code: Any) -> str:
    """Error code -> reason in simple words: folder not found, cannot write, other."""
    if code == ERR_BACKUP_FOLDER:
        return REASON_FOLDER
    if code == ERR_BACKUP_WRITE:
        return REASON_WRITE
    return REASON_OTHER


def next_run(frequency: str, now: datetime, last_auto_at: str | None, tz: tzinfo) -> datetime | None:
    """The next 03:30 (local time) after `now` at which a scheduled copy is due."""
    if frequency not in (FREQ_DAILY, FREQ_WEEKLY):
        return None
    day = now.astimezone(tz).date()
    for i in range(9):
        candidate = datetime.combine(day + timedelta(days=i), AUTO_TIME, tzinfo=tz)
        if candidate > now and auto_due(frequency, candidate, last_auto_at):
            return candidate.astimezone(timezone.utc)
    return None  # not reachable: after 8 days a weekly copy is always due


def reschedule(settings: dict[str, Any], now: datetime, tz: tzinfo) -> dict[str, Any]:
    """No attempt waiting any more; the next one at the next 03:30 when due."""
    out = {k: v for k, v in settings.items() if k not in ("due_at", "retry")}
    when = next_run(out.get("frequency", FREQ_OFF), now, out.get("last_auto_at"), tz)
    if when is not None:
        out["due_at"] = _iso(when)
    return out


def settings_saved(
    old: dict[str, Any], new: dict[str, Any], now: datetime, tz: tzinfo
) -> dict[str, Any]:
    """New folder, password or frequency (off too) cancel the attempt waiting."""
    changed = any(old.get(k) != new.get(k) for k in _SCHEDULE_KEYS)
    if changed or (new.get("frequency") != FREQ_OFF and not new.get("due_at")):
        return reschedule(new, now, tz)
    return new


def startup_plan(
    settings: dict[str, Any], now: datetime, tz: tzinfo
) -> tuple[dict[str, Any], datetime | None]:
    """At start: when to try next. A copy that was due while Home Assistant was off is
    made 10 minutes after the start (recovery). Turned on for the first time: the
    03:30 run is awaited (`due_at` is set to it by `settings_saved`)."""
    if settings.get("frequency", FREQ_OFF) == FREQ_OFF:
        return load_auto_settings(settings), None
    due = _parse(settings.get("due_at"))
    if due is None:
        settings = reschedule(settings, now, tz)
        return settings, _parse(settings.get("due_at"))
    if due <= now:
        return settings, now + RECOVERY_DELAY
    return settings, due


def after_success(
    settings: dict[str, Any], now: datetime, name: str, scheduled: bool, tz: tzinfo
) -> dict[str, Any]:
    """A copy saved in the folder (03:30 run or "Save now"): every warning goes away."""
    out = {k: v for k, v in settings.items() if k not in ("failed_at", "failed_reason", "notified_at")}
    out["last_at"] = _iso(now)
    out["last_file"] = name
    if scheduled:
        out["last_auto_at"] = out["last_at"]
        out = reschedule(out, now, tz)
    return out


@dataclass
class FailureOutcome:
    settings: dict[str, Any]
    failed: bool  # True: second attempt failed too -> warnings and event
    notify: bool  # True: send the phone notification now


def after_failure(
    settings: dict[str, Any], now: datetime, reason: str, tz: tzinfo
) -> FailureOutcome:
    """First failure: a second attempt one hour later. Second failure: a failed backup,
    tried again the next night (also when weekly); phone notification the first time,
    then once a week while it lasts."""
    if not settings.get("retry"):
        out = {**settings, "retry": True, "due_at": _iso(now + RETRY_DELAY)}
        return FailureOutcome(out, failed=False, notify=False)
    out = {k: v for k, v in settings.items() if k not in ("retry", "due_at")}
    out["failed_at"] = _iso(now)
    out["failed_reason"] = reason if reason in REASONS else REASON_OTHER
    night = next_run(FREQ_DAILY, now, None, tz)
    if night is not None:
        out["due_at"] = _iso(night)
    last = _parse(settings.get("notified_at"))
    notify = last is None or now - last >= NOTIFY_EVERY - _NOTIFY_MARGIN
    if notify:
        out["notified_at"] = _iso(now)
    return FailureOutcome(out, failed=True, notify=notify)


def failed_event(settings: dict[str, Any]) -> dict[str, Any]:
    """Data of `loyalty_hub_backup_failed`: no card data, no password."""
    return {
        "reason": settings.get("failed_reason", REASON_OTHER),
        "failed_at": settings.get("failed_at"),
        "last_success": settings.get("last_at"),
    }


def failure_notification(settings: dict[str, Any], tz: tzinfo, t: Translator) -> Notification:
    """Phone notification for an administrator, in his language. Opens Settings > Backup."""
    last = _parse(settings.get("last_at"))
    when = (
        last.astimezone(tz).strftime(f"{t('format.date')} %H:%M") if last else t("backup.never")
    )
    reason = settings.get("failed_reason")
    if reason not in REASONS:
        reason = REASON_OTHER
    return Notification(
        title=t("backup.failed_title"),
        message=t("backup.failed_message", reason=t(f"backup.reason.{reason}"), last=when),
        data={
            "url": BACKUP_LINK,
            "clickAction": BACKUP_LINK,
            "tag": NOTIFY_TAG,
            "group": NOTIFY_GROUP,
        },
    )
