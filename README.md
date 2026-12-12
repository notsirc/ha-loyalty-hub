# Loyalty Hub

A Home Assistant integration for the **loyalty cards and vouchers** of the whole household: a sidebar panel, a Lovelace card, a notification when you walk into a shop and expiry reminders. Everything stays in your Home Assistant.

> **Status: stable (1.0.0).** It has been tested on a single installation so far, and some parts not yet (see below). Bug reports and feedback are very welcome. *Versione italiana più sotto.*

[![Open your Home Assistant instance and add this repository to HACS.](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=notsirc&repository=ha-loyalty-hub&category=integration)

<p align="center">
  <img src="docs/screenshots/v0.2-griglia-mobile.jpg" alt="Loyalty Hub panel on a phone" width="280">
</p>

## Features

- **Cards and vouchers** with barcode (CODE_128, EAN_13, QR_CODE, PDF_417, …), color, logo, notes, points and expiry. Vouchers keep a balance with every top-up and expense.
- **Add a card fast**: scan the barcode with the camera (HTTPS needed) or from a photo, with a guided flow and a shop list.
- **Cashier mode**: full-screen barcode to show at the till; the card is marked as used automatically.
- **Sharing and privacy**: every card is private, shared with chosen users or with everyone. Private cards are invisible to the other users, **administrators included** (an admin-only "see everything" option exists and warns the users).
- **Logos**: one button searches [Logo.dev](https://www.logo.dev/) (free key recommended), the shop's website and logoapi.sh at once and lets you pick; or your own photo, cropped in the browser. "Color from logos" sets the card colors.
- **Merged cards**: cards of the same shop (for example yours and your partner's) become one tile with tabs; merge, split, order and name the groups as you like.
- **Near you**: press "I'm here" to save a shop, or link a card to an HA zone: the card comes first when you are there (panel and Lovelace card), with an optional notification when you walk in (at most once every 4 hours per card).
- **Expiry reminders** (each user chooses the time, default 9:00, and the days of notice) and the sensor `sensor.loyalty_hub_expiring_vouchers` (count only).
- **Cards for other people**: create a card for another user or transfer it; they get one grouped notification.
- **Personal settings** for everyone: default sharing, manual list order (also on the Lovelace card), low voucher balance, find a card from its barcode, high-contrast cashier mode, automatic "used" and its delay.
- **Optional features** the admin turns on (all off by default), each user can turn them off for themselves: open a card with an NFC tag, shopping list (`todo` entity) for a shop, "did you use your card?" reminder, points history chart, points expiry.
- **Full backup**: one file with every card, its history and its logo, protected by a password (required when it contains other users' cards); restore with a preview (cards already present are skipped). Optional automatic backup (admins) into a Home Assistant folder or network storage, chosen with a folder browser; if it fails it is tried again after one hour, then the admins are warned (Repairs, phone, panel) and an event is fired for your own automations.
- **Import / export**: Catima (zip), CSV; import from Wallet-Assistant, always with a preview first.
- **17 languages** in the interface (some translations still need a native speaker's review: pl, cs, hu, el, ro, tr).

## Installation

> **Before installing or updating, make a full backup of Home Assistant** (Settings → System → Backups).

### HACS (custom repository)

[![Open your Home Assistant instance and add this repository to HACS.](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=notsirc&repository=ha-loyalty-hub&category=integration)

Click the button above (it opens HACS in your own Home Assistant), or add it by hand:
1. HACS → ⋮ menu → *Custom repositories* → add `https://github.com/notsirc/ha-loyalty-hub`, type *Integration*.
2. Install **Loyalty Hub** and restart Home Assistant.

### Manual
1. Copy `custom_components/loyalty_hub` into `<config>/custom_components/loyalty_hub`.
2. Restart Home Assistant.

### Setup

[![Open your Home Assistant instance and start setting up Loyalty Hub.](https://my.home-assistant.io/badges/config_flow_start.svg)](https://my.home-assistant.io/redirect/config_flow_start/?domain=loyalty_hub)

*Settings → Devices & services → Add integration → Loyalty Hub*. The logo search works right away with the shop's website and logoapi.sh; the setup suggests a free Logo.dev key (one per household) for better logos, and you can skip it. In the **Options** you can turn the logo services off, add or remove the key and change the price comparison sites (`Name|https://site/search?q={query}`, one per line). The days of notice before an expiry and the reminder time are personal settings in the panel.

### Location on the phone

"I'm here" and the notification in saved shops use the position your phone sends to Home Assistant. On Android:
- phone settings → Apps → Home Assistant → Permissions → Location → *Allow all the time*, precise;
- Home Assistant app → Settings → Companion app → Manage sensors → turn on *Background location* (with *Location sent* on *Exact*) and *Single accurate location*;
- keep *High accuracy mode* off: it is not needed and drains the battery. Without it the notification may arrive a few minutes late.

With *Location sent* on *Zone only* saved shops cannot work, but Home Assistant zones do. In the panel, Settings → Notifications, choose your phone.

After an update, if the panel or the card look old in the Companion app, clear the frontend cache (Companion app → Settings → Troubleshooting).

## Lovelace card

```yaml
type: custom:loyalty-hub-card
mode: auto          # auto (default) | all | favorites | nearby | manual
max_items: 6
show_selector: true # buttons [Auto] [All] [⭐] [📍] under the title
```

`auto` shows the cards near you first, then the favorites, then the most used ones (the same order as the panel). `manual` follows your own order ("Reorder" in the panel or on the card). With the selector shown, a "Manual order" switch sits next to the title. Turn `show_selector` off for fixed dashboards, such as a wall tablet.

## Automations

Loyalty Hub fires events that you can use as triggers (Settings → Automations → Trigger "Manual event received"). They never contain card codes or passwords.

| Event | Data |
| --- | --- |
| `loyalty_hub_backup_failed` | `reason` (`folder_missing`, `not_writable`, `other`), `failed_at`, `last_success` |
| `loyalty_hub_backup_completed` | `file`, `automatic` (`false` for "Save now in the folder") |
| `loyalty_hub_place_entered` | `user_id`, `person`, `card_ids` |

Example: a Telegram message when the automatic backup fails (any notify action works the same way: email, WhatsApp…).

```yaml
alias: Loyalty Hub backup failed
triggers:
  - trigger: event
    event_type: loyalty_hub_backup_failed
actions:
  - action: telegram_bot.send_message
    data:
      message: >-
        Loyalty Hub automatic backup failed ({{ trigger.event.data.reason }}).
        Last successful: {{ trigger.event.data.last_success or 'never' }}
```

## Privacy

- Cards are stored in Home Assistant (`.storage/loyalty_hub.data`) and logos in `<config>/loyalty_hub/`. Nothing is sent to the author or to any cloud of this project.
- External services are contacted only to look up a logo (Logo.dev, the shop's website, logoapi.sh) and only when you or the automatic logo search (when a card is added) ask for it. They receive the shop's website address (for example `coop.it`) and, like any website, your home's internet address: never codes or names. The shop's website and logoapi.sh are on by default; turn them off in the Options and leave the Logo.dev key empty to use only uploaded logos. Price comparison links open in your browser.
- Location: the server compares the position your own phone already sends to Home Assistant with the saved shops of the cards you can see. Your movements are not stored; a saved shop keeps only its coordinates, without a date or a name, and is visible to whoever sees the card.
- Notifications go only to the users who can see the card.

## Tested so far

Android Companion app: panel, scanner, find by code, merged cards, NFC, shopping list, Lovelace card, "I'm here". **Not tested yet**: anything on iPhone, the notification when entering a saved shop or a zone (also the "N items on your list" line), the personal reminder time. Reports are welcome.

## Development

```bash
python -m pytest tests -q                 # pure logic tests (core/, no Home Assistant needed)
cd frontend && npm ci && npm run build    # panel and card (TypeScript + Lit)
npm run typecheck && npm run i18n:check
```

`frontend/dev/index.html` is a mock of Home Assistant with fake users (Alice, Bob, Carol) to try the interface in a browser: serve the repository root (for example `python -m http.server`) and open `/frontend/dev/index.html`.

## How this project is made: vibe coding

Loyalty Hub is openly a **vibe-coded** project: the code was written with an AI coding assistant (Anthropic's Claude, through Claude Code), following my ideas, decisions and feedback. My part: decide every feature, try each version on my own Home Assistant and phone, and ask for changes until it worked the way I wanted.

To keep it trustworthy anyway, the project has automated tests for the core logic (sharing, permissions, imports), type checks, a translation check and Home Assistant's own validators running on every change, and a privacy-first design (no data leaves your Home Assistant except logo lookups). Still, please read the code if you want to be sure, and report anything odd.

## Credits

Inspired by [Wallet-Assistant](https://github.com/myTselectionPublic/Wallet-Assistant) (itself based on Card Wallet), a loyalty card wallet for Home Assistant. Loyalty Hub is a separate project written from scratch; a few lines of its import code come from Wallet-Assistant (MIT), see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

[MIT](LICENSE)

---

## Italiano

**Loyalty Hub** raccoglie le **tessere fedeltà e i buoni** di tutta la famiglia in Home Assistant: pannello nella barra laterale, card Lovelace, notifica quando entri in un negozio e avvisi di scadenza. I dati restano nel tuo Home Assistant.

- **Stato:** stabile (1.0.0). Progetto fatto apertamente in **vibe coding**: il codice l'ha scritto un assistente AI (Claude, con Claude Code) seguendo idee, scelte e prove dell'autore. Ci sono comunque test automatici e i controlli di Home Assistant e HACS.
- **Installazione rapida:** pulsante "Open your Home Assistant instance" qui sopra (apre HACS nel tuo Home Assistant). Segnalazioni e suggerimenti sono benvenuti nelle *Issues*.
- **Installazione:** HACS → ⋮ → *Repository personalizzati* → `https://github.com/notsirc/ha-loyalty-hub`, categoria *Integrazione*; poi riavvia HA e aggiungi l'integrazione da *Impostazioni → Dispositivi e servizi*. In alternativa copia `custom_components/loyalty_hub` a mano.
- **Loghi:** la ricerca funziona subito con il sito del negozio e logoapi.sh; la configurazione consiglia una chiave gratuita Logo.dev (una per casa) per avere loghi migliori, si può saltare.
- **"Sono qui" e avviso nei negozi salvati:** serve l'app Home Assistant con posizione su "Consenti sempre" e i sensori "Posizione in background" ("Location sent" su "Exact") e "Singola posizione accurata" accesi. La modalità alta precisione non serve. **Da provare ancora:** avviso all'ingresso, orario dei promemoria e iPhone; raccontateci com'è andata nelle *Issues*.
- **Privacy:** le tessere private non le vede nessun altro, nemmeno gli amministratori (salvo l'opzione "l'admin vede tutto", che avvisa gli utenti). Servizi esterni solo per cercare i loghi: ricevono il sito del negozio e, come ogni sito, l'indirizzo internet di casa, mai codici o nomi; si possono spegnere nelle opzioni.
- **Funzioni facoltative** (NFC, lista della spesa, storico punti, …): le accende l'amministratore nel pannello → Impostazioni → Amministrazione. Condivisione predefinita, ordine manuale (anche nella card), saldo basso, trova dal codice, cassa ad alto contrasto, preavviso e orario dei promemoria sono invece impostazioni personali di ognuno.
- Dopo un aggiornamento, se nell'app Companion vedi ancora la versione vecchia, svuota la cache del frontend.

---

<p align="center">Made in Italy with ❤️ 🇮🇹</p>
