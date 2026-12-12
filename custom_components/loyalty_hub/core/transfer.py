"""Import/export orchestration (base64, limits, validation, dedup)."""

from __future__ import annotations

import base64
import binascii
import unicodedata
from collections.abc import Collection, Iterable
from dataclasses import dataclass, field
from datetime import datetime, timezone, tzinfo
from typing import Any, Callable

from .barcode import DEFAULT_FORMAT
from .catima import export_catima, parse_catima_full
from .csv_io import export_csv, parse_csv
from .errors import ERR_INVALID_CODE, ERR_INVALID_FORMAT, LoyaltyError, UnauthorizedError, ValidationError
from .logos import MIME_PNG
from .models import (
    FALLBACK_CURRENCY,
    VIS_PRIVATE,
    VIS_SHARED,
    Card,
    add_transaction,
    create_card,
    new_id,
    set_logo,
)
from .permissions import Actor, can_view
from .wallet_assistant import parse_wallet_assistant

FORMAT_CATIMA = "catima"
FORMAT_CSV = "csv"
FORMAT_WALLET_ASSISTANT = "wallet_assistant"
FORMATS = (FORMAT_CATIMA, FORMAT_CSV, FORMAT_WALLET_ASSISTANT)
# Import-only formats (no exporter).
EXPORT_FORMATS = (FORMAT_CATIMA, FORMAT_CSV)
MAX_IMPORT_BYTES = 5 * 1024 * 1024
MAX_IMPORT_CARDS = 1000
MAX_ERRORS_REPORTED = 50


@dataclass
class ImportResult:
    cards: list[Card] = field(default_factory=list)
    skipped: int = 0
    errors: list[str] = field(default_factory=list)
    # card.id -> PNG bytes of imported logos (card.logo already set, source "import").
    logos: dict[str, bytes] = field(default_factory=dict)
    # Wallet-Assistant only: items of other existing HA users (subset of skipped).
    skipped_other_users: int | None = None
    # card.id -> Wallet-Assistant logo slug (for the WA logo cache lookup).
    logo_slugs: dict[str, str] = field(default_factory=dict)
    # Set by the HA layer when import_logos was requested.
    logos_imported: int | None = None
    # Wallet-Assistant admin import: cards created for other users (in `imported`).
    imported_for_others: int | None = None
    # Set by the HA layer: logos not written because of the storage limits.
    logos_skipped_limit: int | None = None
    # §15.4: admin import, items of users who refuse cards from others (in `skipped`).
    skipped_refused: int | None = None
    # §21.10 E, all in `skipped`: already present (same code and name), in the trash,
    # shared with the importer; same code with another name (the user decides).
    existing: int = 0
    in_trash: int = 0
    shared_existing: int = 0
    similar: list[dict[str, Any]] = field(default_factory=list)

    @property
    def imported(self) -> int:
        return len(self.cards)

    def to_response(self) -> dict[str, Any]:
        errors = self.errors[:MAX_ERRORS_REPORTED]
        if len(self.errors) > MAX_ERRORS_REPORTED:
            errors.append(f"... {len(self.errors) - MAX_ERRORS_REPORTED} more errors")
        out: dict[str, Any] = {
            "imported": self.imported,
            "skipped": self.skipped,
            "errors": errors,
            "existing": self.existing,
            "in_trash": self.in_trash,
            "shared_existing": self.shared_existing,
            "similar": self.similar,
        }
        if self.skipped_other_users is not None:
            out["skipped_other_users"] = self.skipped_other_users
        if self.logos_imported is not None:
            out["logos_imported"] = self.logos_imported
        if self.imported_for_others is not None:
            out["imported_for_others"] = self.imported_for_others
        if self.logos_skipped_limit is not None:
            out["logos_skipped_limit"] = self.logos_skipped_limit
        if self.skipped_refused is not None:
            out["skipped_refused"] = self.skipped_refused
        return out


def code_key(code: str) -> str:
    """Code without spaces and capitals."""
    return "".join(code.split()).casefold()


def name_key(name: str) -> str:
    """Name without accents, capitals, spaces and punctuation (any alphabet)."""
    text = unicodedata.normalize("NFKD", name)
    return "".join(ch for ch in text.casefold() if ch.isalnum()) or name.strip().casefold()


def decode_base64(data_base64: Any) -> bytes:
    if not isinstance(data_base64, str):
        raise ValidationError("data_base64 must be a string", ERR_INVALID_FORMAT)
    payload = data_base64.strip()
    if payload.startswith("data:") and "," in payload:  # tolerate data: URLs
        payload = payload.split(",", 1)[1]
    if len(payload) > (MAX_IMPORT_BYTES * 4) // 3 + 8:
        raise ValidationError("file too large (max 5 MB)", ERR_INVALID_FORMAT)
    try:
        raw = base64.b64decode(payload, validate=False)
    except (binascii.Error, ValueError) as exc:
        raise ValidationError("invalid base64 data", ERR_INVALID_FORMAT) from exc
    if len(raw) > MAX_IMPORT_BYTES:
        raise ValidationError("file too large (max 5 MB)", ERR_INVALID_FORMAT)
    if not raw:
        raise ValidationError("empty file", ERR_INVALID_FORMAT)
    return raw


def import_payload(
    fmt: str,
    data_base64: Any,
    owner_id: str,
    existing: Iterable[Card] = (),
    now: datetime | None = None,
    tz: tzinfo = timezone.utc,
    id_factory: Callable[[], str] = new_id,
    known_user_ids: Collection[str] = (),
    default_currency: str = FALLBACK_CURRENCY,
) -> ImportResult:
    """Parse + validate an import. Created cards are private and owned by owner_id.

    Rows duplicating (name, code) of a card the owner already has are skipped.
    Rows with an invalid code for their format fall back to CODE_128.
    """
    if fmt not in FORMATS:
        raise ValidationError(f"unknown format {fmt!r}", ERR_INVALID_FORMAT)
    return import_bytes(
        fmt,
        decode_base64(data_base64),
        owner_id,
        existing,
        now,
        tz,
        id_factory,
        known_user_ids,
        default_currency=default_currency,
    )


def check_import_size(raw: bytes) -> bytes:
    if len(raw) > MAX_IMPORT_BYTES:
        raise ValidationError("file too large (max 5 MB)", ERR_INVALID_FORMAT)
    if not raw:
        raise ValidationError("empty file", ERR_INVALID_FORMAT)
    return raw


def import_bytes(
    fmt: str,
    raw: bytes,
    owner_id: str,
    existing: Iterable[Card] = (),
    now: datetime | None = None,
    tz: tzinfo = timezone.utc,
    id_factory: Callable[[], str] = new_id,
    known_user_ids: Collection[str] = (),
    importer_is_admin: bool = False,
    default_currency: str = FALLBACK_CURRENCY,
    refusing_user_ids: Collection[str] = (),
    trashed: Iterable[Card] = (),
    import_similar: Collection[int] = (),
) -> ImportResult:
    """Like import_payload, on raw bytes (e.g. a local file read by the server).

    `known_user_ids` (Wallet-Assistant only): ids of the existing HA users, for
    the privacy filter. `importer_is_admin` (Wallet-Assistant only, §11.2):
    items of other existing users are imported for their original owner,
    shared with the importing admin only. `default_currency` (§14.3): HA's
    currency, for rows without one. Imported cards never have a previous logo.
    `refusing_user_ids` (§15.4): users with `refuse_from_others`; their items are
    skipped and counted in `skipped_refused`. Cards imported for others get
    `created_by` = the importing admin.
    §21.10 E: `trashed` = cards in the trash; `import_similar` = row numbers (from
    `similar` of the dry run) to import although the code is already there.
    """
    if fmt not in FORMATS:
        raise ValidationError(f"unknown format {fmt!r}", ERR_INVALID_FORMAT)
    check_import_size(raw)
    icons: list[bytes | None] = []
    spending: list[list[dict[str, Any]]] = []
    slugs: list[str | None] = []
    owners: list[str | None] = []
    other_users: int | None = None
    pre_skipped = 0
    if fmt == FORMAT_CATIMA:
        parsed = parse_catima_full(raw, tz)
        rows, errors, icons = parsed.rows, parsed.errors, parsed.icons
    elif fmt == FORMAT_WALLET_ASSISTANT:
        wa = parse_wallet_assistant(raw, owner_id, known_user_ids, importer_is_admin)
        rows = [item.row for item in wa.items]
        owners = [item.owner_id for item in wa.items]
        spending = [item.spending for item in wa.items]
        slugs = [item.logo_slug for item in wa.items]
        errors = wa.errors
        other_users = wa.skipped_other_users
        pre_skipped = wa.skipped_other_users + wa.skipped_promotions
    else:
        rows, errors = parse_csv(raw)
    result = ImportResult(
        errors=list(errors),
        skipped=len(errors) + pre_skipped,
        skipped_other_users=other_users,
    )
    if fmt == FORMAT_WALLET_ASSISTANT and importer_is_admin:
        result.imported_for_others = 0
        result.skipped_refused = 0
    refusing = set(refusing_user_ids)
    existing = list(existing)
    trashed = list(trashed)
    # Per owner: {code: {name: card name}} of the cards already there. Rows of the same file
    # are compared only by code and name (one number can be used by several shops).
    present: dict[str, dict[str, dict[str, str]]] = {}
    added: set[tuple[str, str, str]] = set()

    def _present(owner: str) -> dict[str, dict[str, str]]:
        if owner not in present:
            codes = present[owner] = {}
            for c in existing:
                if c.owner_id == owner:
                    codes.setdefault(code_key(c.code), {})[name_key(c.name)] = c.name
        return present[owner]

    def _already_there(idx: int, row: dict[str, Any], owner: str, for_other: bool) -> bool:
        code, name = code_key(str(row.get("code", ""))), name_key(str(row.get("name", "")))
        same_code = _present(owner).get(code, {})
        if name in same_code or (owner, code, name) in added:
            result.existing += 1
        elif same_code:
            if idx in import_similar:
                return False
            item = {"index": idx, "name": str(row.get("name", "")), "code": str(row.get("code", ""))}
            if not for_other:  # never the names of another user's cards
                item["existing_name"] = next(iter(same_code.values()))
            result.similar.append(item)
        elif any(c.owner_id == owner and code_key(c.code) == code for c in trashed):
            if for_other:
                result.existing += 1
            else:
                result.in_trash += 1
        elif any(
            c.owner_id != owner and code_key(c.code) == code and can_view(c, owner) for c in existing
        ):
            if for_other:
                result.existing += 1
            else:
                result.shared_existing += 1
        else:
            return False
        result.skipped += 1
        return True

    for idx, row in enumerate(rows, start=1):
        if result.imported >= MAX_IMPORT_CARDS:
            result.skipped += len(rows) - idx + 1
            result.errors.append(f"limit of {MAX_IMPORT_CARDS} cards reached")
            break
        other = owners[idx - 1] if idx - 1 < len(owners) else None
        card_owner = other or owner_id
        if other and other in refusing:
            result.skipped += 1
            if result.skipped_refused is not None:
                result.skipped_refused += 1
            continue
        if other:
            # Visible only to the original owner and the importing admin.
            row = {**row, "visibility": VIS_SHARED, "shared_with": [owner_id]}
        else:
            row = {**row, "visibility": VIS_PRIVATE, "shared_with": []}
        if _already_there(idx, row, card_owner, bool(other)):
            continue
        try:
            try:
                card = create_card(row, card_owner, now, id_factory, default_currency)
            except LoyaltyError as exc:
                if exc.code != ERR_INVALID_CODE:
                    raise
                card = create_card(
                    {**row, "barcode_format": DEFAULT_FORMAT.value},
                    card_owner,
                    now,
                    id_factory,
                    default_currency,
                )
        except LoyaltyError as exc:
            result.skipped += 1
            result.errors.append(f"card {idx} ({row.get('name', '?')}): {exc.message}")
            continue
        added.add((card_owner, code_key(card.code), name_key(card.name)))
        if other:
            card.created_by = owner_id  # §15.4: the importing admin
        if other and result.imported_for_others is not None:
            result.imported_for_others += 1
        for tx in spending[idx - 1] if idx - 1 < len(spending) else []:
            try:
                # Spending recorded in Wallet-Assistant by the card's user.
                add_transaction(
                    card,
                    tx["amount"],
                    card_owner,
                    note=tx["note"],
                    tx_date=tx["date"],
                    now=now,
                    id_factory=id_factory,
                )
            except LoyaltyError as exc:
                result.errors.append(f"card {idx} ({card.name}): spending skipped: {exc.message}")
        if card.transactions:
            card.updated_at = card.created_at
        if idx - 1 < len(slugs) and slugs[idx - 1]:
            result.logo_slugs[card.id] = slugs[idx - 1]
        icon = icons[idx - 1] if idx - 1 < len(icons) else None
        if icon:
            set_logo(card, "import", MIME_PNG, now)
            result.logos[card.id] = icon
        result.cards.append(card)
    return result


EXPORT_SCOPES = ("user", "admin")
ERR_CONFIRM_OTHERS = "confirm_others"


def select_export_cards(
    cards: Iterable[Card],
    actor: Actor,
    scope: str,
    include_shared: bool = False,
    confirm_others: bool = False,
) -> list[Card]:
    """§21.10 D. User: own cards (plus the ones shared with the user, if asked). Admin: what
    the admin sees (`actor.admin_all`: the private ones too). The file has no password, so an
    admin export with cards of others needs an explicit confirmation."""
    if scope != "admin":
        normal = actor.normal
        return [
            c for c in cards if c.owner_id == actor.user_id or (include_shared and can_view(c, normal))
        ]
    if not actor.is_admin:
        raise UnauthorizedError("Only an administrator can do this")
    out = [c for c in cards if can_view(c, actor)]
    if not confirm_others and any(c.owner_id != actor.user_id for c in out):
        raise ValidationError("confirmation required: codes of other users", ERR_CONFIRM_OTHERS)
    return out


MAX_BROWSER_ICONS_BYTES = 5 * 1024 * 1024


def browser_png_icons(icons: dict[str, Any], allowed_ids: Collection[str]) -> dict[str, bytes]:
    """§21.6: PNG logos drawn by the browser for a Catima export (only real PNGs of
    exported cards, 5 MB in all; the rest is ignored)."""
    out: dict[str, bytes] = {}
    total = 0
    for card_id, data in icons.items():
        if card_id not in allowed_ids or not isinstance(data, str):
            continue
        try:
            blob = base64.b64decode(data, validate=True)
        except (binascii.Error, ValueError):
            continue
        if not blob.startswith(b"\x89PNG\r\n\x1a\n") or total + len(blob) > MAX_BROWSER_ICONS_BYTES:
            continue
        out[card_id] = blob
        total += len(blob)
    return out


def export_payload(
    fmt: str,
    cards: list[Card],
    now: datetime | None = None,
    tz: tzinfo = timezone.utc,
    icons: dict[str, bytes] | None = None,
) -> dict[str, str]:
    if fmt not in EXPORT_FORMATS:
        raise ValidationError(f"unknown format {fmt!r}", ERR_INVALID_FORMAT)
    stamp = (now or datetime.now(timezone.utc)).astimezone(tz).strftime("%Y%m%d")
    cards = sorted(cards, key=lambda c: c.name.casefold())
    if fmt == FORMAT_CATIMA:
        data = export_catima(cards, tz, icons)
        filename, mime = f"loyalty_hub_catima_{stamp}.zip", "application/zip"
    else:
        data = export_csv(cards)
        filename, mime = f"loyalty_hub_{stamp}.csv", "text/csv"
    return {
        "filename": filename,
        "mime": mime,
        "data_base64": base64.b64encode(data).decode("ascii"),
    }
