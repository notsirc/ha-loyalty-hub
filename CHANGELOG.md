# Changelog

## 1.0.0

> **Before updating, make a full backup of Home Assistant** (Settings → System → Backups). From now on every release recommends it.

First stable version. Everything below (developed as 0.10.0) has been tested on a real installation.

- **Backup, everything in one place** (Settings → Backup in the panel): backup, restore, import from other apps and export for other apps.
- **Full Loyalty Hub backup**: one file with every field of your cards, transactions, points history, saved shops and logos in their own format. Users save their own cards (cards shared with them are saved by their owners); administrators save every card they normally see, other users' private cards only with "Administrators see and edit all cards" on. Restore shows first how many cards are new, already present or with errors; cards already present are skipped, never overwritten.
- **Password** (AES-256 encryption): optional for your own cards, required when the backup of an administrator contains cards of other users. At least 8 characters, not only digits, not an obvious one. If you forget it, the file cannot be opened.
- **Automatic backup** (administrators, off by default, always with a password): every day or every week at 03:30, the last N copies (default 4), plus a "Save now in the folder" button. The folder is chosen with a small folder browser: the Home Assistant one (included in the Home Assistant backups), `/share` or `/media`, where network storage (Samba/NFS) added in Home Assistant appears. If a copy fails it is tried again after one hour; a copy missed while Home Assistant was off is made 10 minutes after the start.
- **Warnings when the automatic backup fails**: a notice in Repairs, a red line in Settings → Backup with a dot on the closed group (administrators), and a notification on the phone of each administrator who chose one (the first at once, then once a week while it lasts; tapping it opens the backup). A successful backup removes them all.
- **Events for automations**: `loyalty_hub_backup_failed` and `loyalty_hub_backup_completed`, for example to get a Telegram message (example in the README). No card data in them.
- **Backup also from the integration gear** (Settings → Devices & services → Loyalty Hub → Configure): a menu with Options and Backup, which opens the backup in the panel. In the panel settings Backup is now the last group.
- **Preview before every import** (Catima, CSV, Wallet-Assistant), then Import or Cancel. Cards with the same code and name (accents, capitals and spaces ignored), cards in the trash and cards already shared with you are skipped; for cards with the same code and another name you choose one by one. Files bigger than 4 MB can now be imported.
- **Catima and CSV export**: users export their own cards, with a box to include the ones shared with them (before, they were always included). Administrators export what they normally see, after confirming that the file has no password. Logos that are not PNG (SVG, ICO, WebP, JPEG, GIF) are converted to PNG by the browser for Catima instead of being left out.
- **Update notice** for administrators: when HACS offers a new Loyalty Hub, the panel suggests a backup first, with buttons that open the Loyalty Hub backup and the Home Assistant backup.
- **Tile color from the logo**: the color of new cards is chosen so that the logo stays readable, with up to 4 suggested colors in the form; a short hand-made list of exceptions for some shops (taken from their own logo). Existing cards keep their color.
- **Shop website from the name**: when the name typed in the full form is a shop of the list (accents and capitals ignored), its website comes from the list instead of being guessed from the name.
- The current version of Loyalty Hub is shown at the bottom of the settings.
- Upgrading from 0.9.0: cards and settings are kept.
- Translations of the new texts in 17 languages.

## 0.9.0 (beta)

- **"I'm here"**: a button under the barcode saves the shop you are in; saved shops are listed there and can be removed. The position comes from your own phone (Home Assistant app); if the last one is old or not precise, the phone is asked for a single update (up to 25 seconds). In a browser over HTTPS the browser's position works too.
- **Saved shops everywhere**: they now count for the Lovelace card ("near you") and for the notification when you walk in, like the Home Assistant zones: same switch, at most once every 4 hours per card, within 250 m. New event `loyalty_hub_place_entered` for automations.
- **Low battery use**: "High accuracy mode" of the app is not needed. Needed on Android: location "Allow all the time", sensors "Background location" (with "Location sent" set to "Exact") and "Single accurate location". If something is missing, a window tells you what to change.
- **Reminder time**: everyone chooses when the daily reminders arrive (expiry, points expiry, low voucher balance; default 9:00). The low balance alert right after an expense is still immediate.
- **Logo services**: on a new installation the shop's website and logoapi.sh are on (before, only Logo.dev was, which finds nothing without a key). Logo.dev no longer has a tick: it turns on by itself when you save a key and off when you remove it.
- The notification phone is chosen automatically also when you have a watch with the app that does not send its location.
- Clearer words: "Zones" are now "Shops on the map".
- **Not tested yet on real phones**: the notification when entering a saved shop, the reminder time, the position on iPhone. Please report how it goes in the [issues](https://github.com/notsirc/ha-loyalty-hub/issues).
- Upgrading from 0.8.0: cards and settings are kept. Your choices for the shop's website and logoapi.sh stay as they are; if you had a Logo.dev key saved but Logo.dev unticked, it turns on again (remove the key to keep it off).
- Translations of the new texts in 17 languages.

## 0.8.0 (beta)

- **Logo search**: one "Search for the logo" button looks on every source at once (Logo.dev, the shop website, logoapi.sh, also on the `.com` version of the website) and shows all the logos found, duplicates hidden. It now works on a new card too, before saving (it did nothing before). A personal setting brings back the three separate buttons.
- **Shop website**: follows the card name while it is the automatic suggestion (also when editing); under it, "✓ Shop found in the list" or "Website suggested from the name: check that it is right".
- **Card form**: preview of the tile at the top, updated while typing; tap it to change logo and color. Smaller barcode preview.
- **Personal settings instead of admin features**: default sharing, manual list order, low voucher balance, find by code and high-contrast cashier are always available and everyone chooses for themselves. New personal settings: days of notice before an expiry (default 7, it replaces the integration option), automatic "used" on/off and after how many seconds (2–30, default 4), unified logo search.
- **Lovelace card**: "Manual order" switch next to the title (with the selector shown) and a "Reorder cards" button; new initial mode **Manual** for cards without the selector. Same order as the panel, per user.
- **Notifications**: with one phone of your own it is chosen automatically (once); with no phone chosen the switches are greyed out and a line tells you to pick one.
- **Settings** grouped in collapsible sections (Notifications, List and order, Sharing, Logos and shops, Backup, Advanced, Administration), shorter texts; color names for screen readers instead of hex codes.
- Upgrading from 0.7.0: cards and settings are kept. The admin switches of the five features above are no longer used; the integration option "expiry warning days" is replaced by the personal setting.
- Translations of the new texts in 17 languages.

## 0.7.0 (beta) — first public release

- Card detail: a single ⋮ menu; the group actions (merge, split, tab order, rename) are at the end of it.
- Merged cards: personal group name ("Rename group"), shown on the tile and above the tabs; the tile of a group always shows its first tab.
- Lovelace card: new **Automatic** mode (default: near you, then favorites, then most used, like the panel), selector `[Auto] [All] [⭐] [📍]` under the title (remembered per user and device), editor options "Initial mode" and "Show the selector", clearer messages when the card is empty. Cards saved without `mode` now use Automatic.
- NFC: uses the device's `config_entry_id` (the old `config_entries` is deprecated in Home Assistant).
- Translations of the new texts in 17 languages.

Earlier versions (0.1–0.6) were private.
