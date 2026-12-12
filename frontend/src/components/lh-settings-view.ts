import { LitElement, css, html, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import {
  errorMessage, exportCards, getImportSources, getPrefs, getSettings, importCards, listNotifyServices, listUsers, setPrefs,
  uploadFile, type ImportOptions, type PrefsChanges,
} from "../api";
import { countryName, countryOptions, normalizeCountry } from "../countries";
import { buildFavoritesSheet } from "../favorites_sheet";
import { formatNumber, type Translate } from "../i18n";
import { sharedStyles } from "../styles";
import type {
  Card, DefaultShare, FeatureId, HaUser, HomeAssistant, ImportFormat, ImportResult, IoFormat, ListOrder, LogoDevState,
  LogoRefreshProgress, LoyaltySettings, PriceCompareSite, UserPrefs,
} from "../types";
import { AUTO_USED_SECONDS, COUNTRY_OTHER, DEFAULT_REMINDER_TIME, MAX_EXPIRY_DAYS, MAX_USER_COUNTRIES, USER_FEATURE_IDS, expiryDays } from "../types";
import { base64ToBlob, defineElement, downloadBlob, fileToBase64, fireEvent, todayIso } from "../util";
import "./lh-admin-section";
import "./lh-backup-section";
import { logoAsPngBase64, logoUrl } from "../logo";
import { FEATURE_LABELS, featureErrorText } from "./lh-features-section";
import { backupErrorText } from "./lh-helpers";
import { colorCandidates } from "./lh-logo-colors-dialog";
import "./lh-logo-colors-dialog";
import "./lh-refresh-all-dialog";

/** Fields accepted by prefs/set (api.ts PrefsChanges, §15 fields included). */
type AnyPrefsChanges = PrefsChanges;

const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
/** §21.6: logos converted to PNG for a Catima export, in all. */
const MAX_PNG_ICONS_BYTES = 5 * 1024 * 1024;

/** §17.8: groups of the settings page (collapsible), in display order. */
type GroupId = "notifications" | "list" | "sharing" | "logos" | "backup" | "advanced" | "admin";
const DEFAULT_OPEN: GroupId[] = ["notifications"];
const MB = 1024 * 1024;

/** WS error text; `limit_reached` (§11.3) gets a dedicated, clearer message. */
function wsError(t: Translate, err: unknown): string {
  const code = err && typeof err === "object" ? (err as { code?: unknown }).code : undefined;
  if (code === "limit_reached") return t("error_limit_reached", { msg: errorMessage(err) });
  return featureErrorText(t, err);
}

/**
 * Notification, nearby and price compare preferences, offline codes, logo storage, import/export.
 * §15: merged cards, cards from others, the user's "Features" and their preferences, "Color from logos".
 * §17.8: collapsible groups (Notifications · List and order · Sharing · Logos and shops · Backup ·
 * Advanced · Administration); the open ones are remembered per user in localStorage.
 * Fires `show-toast` {message}, `prefs-changed` {prefs}, `cards-imported`, `open-trash` (§12.8),
 * `card-updated` {card} (from "Color from logos");
 * `settings-changed` {settings} and `logo-refresh-started` {progress} bubble up from the children (§14).
 */
export class LhSettingsView extends LitElement {
  @property({ attribute: false }) hass!: HomeAssistant;
  @property({ attribute: false }) t!: Translate;
  /** Visible cards (for "Save favorite codes"). */
  @property({ attribute: false }) cards: Card[] = [];
  /** §12.8: entries in the trash visible to the user (null = unknown). */
  @property({ attribute: false }) trashCount: number | null = null;
  /** §14.2: progress of this user's "Update all logos" (from the panel subscription). */
  @property({ attribute: false }) logoRefresh: LogoRefreshProgress | null = null;
  /** §15.5: settings kept up to date by the panel (`settings_changed`); replaces the loaded ones. */
  @property({ attribute: false }) liveSettings?: LoyaltySettings;
  @state() private _refreshOpen = false;
  @state() private _colorsOpen = false;
  @state() private _users: HaUser[] = [];
  /** §15.5 default_sharing: edited value (saved only when valid). */
  @state() private _share: DefaultShare | null = null;
  @state() private _thresholdError = false;
  @state() private _settings: LoyaltySettings | null = null;
  @state() private _sheetBusy = false;
  @state() private _prefs: UserPrefs | null = null;
  @state() private _services: string[] = [];
  /** §17.6: the user's own phones (first in the list). */
  @state() private _own: string[] = [];
  /** §21.4: group to open and show on arrival (update notice → "backup"). */
  @property({ attribute: false }) showGroup: GroupId | null = null;
  @state() private _openGroups: Set<GroupId> = new Set(DEFAULT_OPEN);
  /** §21.12 C: the last automatic backup failed (admins only: dot on the closed group). */
  @state() private _backupFailed = false;
  @state() private _daysError = false;
  @state() private _error = "";
  @property() language = "en";
  @state() private _importFormat: ImportFormat = "catima";
  @state() private _sites: PriceCompareSite[] = [];
  @state() private _waLocal = false;
  @state() private _importLogos = true;
  @state() private _importResult: ImportResult | null = null;
  /** §21.6: dry run shown before the real import ("N new, M already present, K with errors"). */
  @state() private _importPreview: { format: ImportFormat; opts: ImportOptions; result: ImportResult } | null = null;
  /** §21.10 E: rows with a code already there that the user wants anyway. */
  @state() private _similarOn: Set<number> = new Set();
  /** §21.10 D */
  @state() private _exportShared = false;
  @state() private _exportConfirmed = false;
  @state() private _importError = "";
  @state() private _busy = false;

  static override styles = [sharedStyles, css`
    :host { display: block; }
    .errors { margin: 8px 0 0; padding-left: 20px; max-height: 200px; overflow: auto; font-size: 0.9em; }
    input[type="file"] { display: none; }
    .similar { list-style: none; margin: 4px 0; padding: 0; max-height: 260px; overflow: auto; }
    .similar li { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 2px 12px;
      padding: 6px 0; border-top: 1px solid var(--divider-color); overflow-wrap: anywhere; }
    .warn { color: var(--primary-text-color); }
    .warn ha-icon { color: var(--warning-color, #ff9800); }
    .check.long { line-height: 1.35; margin: 4px 0 8px; }
    .check.long input { flex: none; }
    .version { margin: 16px 0 4px; text-align: center; font-size: 0.8em; color: var(--secondary-text-color); }
    .sites { display: flex; flex-direction: column; margin: 4px 0 0 30px; }
    .sites[aria-disabled="true"] { opacity: 0.5; }
    .wa { display: flex; flex-direction: column; gap: 8px; align-items: flex-start; margin-bottom: 8px; }
    .wa .btn { padding: 8px 18px; line-height: 1.25; text-align: center; border-radius: 22px; }
    .result {
      margin-top: 12px; padding: 12px; border-radius: 8px; border: 1px solid var(--divider-color);
      background: var(--secondary-background-color, transparent);
    }
    .result p { margin: 4px 0; }
    .result ha-icon { --mdc-icon-size: 18px; vertical-align: -3px; }
    .section > .hint { display: block; margin: 4px 0 8px; line-height: 1.4; }
    .check + .hint { margin: -4px 0 8px 30px; }
    meter { width: 100%; height: 10px; }
    .usage p { margin: 4px 0 8px; }
    h3 { font-size: 1em; font-weight: 500; margin: 16px 0 6px; }
    .feats > .check + .hint { display: block; margin: -6px 0 6px 30px; }
    .threshold { max-width: 220px; }
    .result .btn { margin-top: 8px; }
    details.group {
      background: var(--card-background-color); border-radius: var(--ha-card-border-radius, 12px);
      border: 1px solid var(--divider-color); margin-bottom: 12px;
    }
    details.group > summary {
      list-style: none; display: flex; align-items: center; gap: 12px; min-height: 52px; padding: 4px 16px;
      cursor: pointer; font-size: 1.05em; font-weight: 500; border-radius: inherit;
    }
    details.group > summary::-webkit-details-marker { display: none; }
    details.group > summary:focus-visible { outline: 2px solid var(--primary-color); outline-offset: -2px; }
    details.group > summary .dot {
      width: 10px; height: 10px; border-radius: 50%; flex: none; background: var(--error-color, #db4437);
    }
    details.group > summary .chev { margin-left: auto; transition: transform 0.2s; color: var(--secondary-text-color); }
    details.group[open] > summary .chev { transform: rotate(180deg); }
    details.group > summary > ha-icon:first-child { color: var(--primary-color); }
    .body { padding: 0 16px 12px; }
    .sub { padding: 4px 0 8px; border-top: 1px solid var(--divider-color); }
    .sub:first-child { border-top: none; }
    lh-backup-section + .sub { border-top: 1px solid var(--divider-color); }
    .sub > h3:first-child { margin-top: 10px; }
    .sub > .hint { display: block; margin: 2px 0 8px; line-height: 1.4; }
    .disabled-group { opacity: 0.55; }
    details.help { margin: 4px 0 8px; }
    details.help > summary {
      display: inline-flex; align-items: center; gap: 6px; cursor: pointer; color: var(--primary-color);
      font-size: 0.9em; min-height: 32px;
    }
    details.help > p { margin: 4px 0 0; }
    .days { max-width: 180px; }
  `];

  protected override updated(changed: Map<string, unknown>): void {
    // §21.4 / §21.12 A: also when the link arrives while the settings are already open.
    if (changed.has("showGroup") && this.showGroup) {
      this.renderRoot.querySelector(`[data-group="${this.showGroup}"]`)?.scrollIntoView();
    }
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this._openGroups = this._readOpen();
    if (this.showGroup) this._openGroups = new Set([...this._openGroups, this.showGroup]);
    this._load();
  }

  private get _openKey(): string {
    return `loyalty_hub:settings_open:${this.hass?.user?.id ?? ""}`;
  }

  private _readOpen(): Set<GroupId> {
    try {
      const raw = localStorage.getItem(this._openKey);
      const list: unknown = raw ? JSON.parse(raw) : null;
      if (Array.isArray(list)) return new Set(list.filter((x) => typeof x === "string") as GroupId[]);
    } catch {
      /* storage unavailable */
    }
    return new Set(DEFAULT_OPEN);
  }

  private _onToggle(id: GroupId, e: Event) {
    const open = (e.target as HTMLDetailsElement).open;
    if (open === this._openGroups.has(id)) return;
    const next = new Set(this._openGroups);
    if (open) next.add(id);
    else next.delete(id);
    this._openGroups = next;
    try {
      localStorage.setItem(this._openKey, JSON.stringify([...next]));
    } catch {
      /* storage unavailable */
    }
  }

  /** §17.8: one collapsible group of the page. */
  private _group(id: GroupId, icon: string, title: string, body: unknown, alert = "") {
    const open = this._openGroups.has(id);
    return html`<details class="group" data-group=${id} ?open=${open} @toggle=${(e: Event) => this._onToggle(id, e)}>
      <summary><ha-icon icon=${icon}></ha-icon><span>${title}</span>
        ${alert && !open ? html`<span class="dot" role="img" aria-label=${alert} title=${alert}></span>` : nothing}
        <ha-icon class="chev" icon="mdi:chevron-down"></ha-icon></summary>
      <div class="body">${body}</div>
    </details>`;
  }

  protected override willUpdate(changed: Map<string, unknown>): void {
    if (changed.has("showGroup") && this.showGroup && !this._openGroups.has(this.showGroup)) {
      this._openGroups = new Set([...this._openGroups, this.showGroup]);
    }
    if (changed.has("liveSettings") && this.liveSettings) {
      this._settings = this.liveSettings;
      this._sites = this.liveSettings.price_compare ?? [];
    }
  }

  private async _load() {
    try {
      const [prefs, services] = await Promise.all([getPrefs(this.hass), listNotifyServices(this.hass)]);
      this._prefs = prefs;
      this._share = prefs?.default_share ?? null;
      this._services = services.services;
      this._own = services.own;
      this._error = "";
    } catch (err) {
      this._error = this.t("error_generic", { msg: errorMessage(err) });
    }
    // Optional parts: older backends may not know these commands.
    getSettings(this.hass).then((st) => {
      this._settings = st;
      this._sites = st.price_compare ?? [];
    }).catch(() => undefined);
    getImportSources(this.hass).then((src) => { this._waLocal = !!src?.wallet_assistant_local; })
      .catch(() => { this._waLocal = false; });
    listUsers(this.hass).then((u) => { this._users = u; }).catch(() => undefined);
  }

  /** §21.5: personal settings restored from a backup: reload them and tell the panel. */
  private async _reloadPrefs() {
    try {
      this._prefs = await getPrefs(this.hass);
      this._share = this._prefs?.default_share ?? null;
      if (this._prefs) fireEvent(this, "prefs-changed", { prefs: this._prefs });
    } catch {
      /* shown again on the next open */
    }
  }

  private _toggleSite(name: string, on: boolean) {
    const all = this._sites.map((s) => s.name);
    const cur = this._prefs?.price_compare_sites;
    const base = Array.isArray(cur) ? cur.filter((n) => all.includes(n)) : all;
    const next = on ? [...new Set([...base, name])] : base.filter((n) => n !== name);
    // All selected → null (= all, also future sites added by the admin).
    this._save({ price_compare_sites: all.every((n) => next.includes(n)) ? null : next });
  }

  /** §21.6: first a dry run (preview), then the import on "Import". */
  private async _runImport(format: ImportFormat, opts: ImportOptions, confirmed = false) {
    this._importResult = null;
    this._importError = "";
    this._busy = true;
    try {
      if (!confirmed) {
        const result = await importCards(this.hass, format, { ...opts, dryRun: true });
        this._importPreview = { format, opts, result };
        this._similarOn = new Set();
        return;
      }
      this._importPreview = null;
      this._importResult = await importCards(this.hass, format, opts);
      if (this._importResult.imported) fireEvent(this, "cards-imported");
    } catch (err) {
      this._importPreview = null;
      this._importError = wsError(this.t, err);
    } finally {
      this._busy = false;
    }
  }

  /** §11.7: one PNG with the barcodes of the favorites, generated in the browser. */
  private async _saveFavorites() {
    this._sheetBusy = true;
    try {
      const blob = await buildFavoritesSheet(this.cards.filter((c) => c.favorite && !c.admin_view));
      downloadBlob(blob, `loyalty_hub_favorites_${todayIso()}.png`);
    } catch (err) {
      fireEvent(this, "show-toast", { message: this.t("error_generic", { msg: errorMessage(err) }) });
    } finally {
      this._sheetBusy = false;
    }
  }

  private async _save(changes: AnyPrefsChanges) {
    try {
      this._prefs = await setPrefs(this.hass, changes);
      if ("default_share" in changes) this._share = this._prefs?.default_share ?? null;
      fireEvent(this, "prefs-changed", { prefs: this._prefs });
      fireEvent(this, "show-toast", { message: this.t("saved") });
    } catch (err) {
      fireEvent(this, "show-toast", { message: featureErrorText(this.t, err) });
      this._load();
    }
  }

  /** §15.3: merged cards switch. */
  private _renderGrouping() {
    const t = this.t;
    const p = this._prefs;
    if (!p) return nothing;
    return html`<div class="sub">
      <h3>${t("grouping_title")}</h3>
      <label class="check"><input type="checkbox" .checked=${p.grouping !== false}
        @change=${(e: Event) => this._save({ grouping: (e.target as HTMLInputElement).checked })} />
        ${t("grouping_toggle")}</label>
      <span class="hint">${t("grouping_hint")}</span>
    </div>`;
  }

  /** §15.4: cards created for me / transferred to me. */
  private _renderFromOthers() {
    const t = this.t;
    const p = this._prefs;
    if (!p) return nothing;
    return html`<div class="sub">
      <h3>${t("from_others_title")}</h3>
      <label class="check"><input type="checkbox" .checked=${!!p.refuse_from_others}
        @change=${(e: Event) => this._save({ refuse_from_others: (e.target as HTMLInputElement).checked })} />
        ${t("refuse_from_others")}</label>
      <span class="hint">${t("refuse_from_others_hint")}</span>
    </div>`;
  }

  private _toggleFeatureOff(id: FeatureId, on: boolean) {
    const cur = new Set(this._prefs?.features_off ?? []);
    if (on) cur.delete(id);
    else cur.add(id);
    this._save({ features_off: [...cur] });
  }

  private _saveThreshold(raw: string) {
    const v = raw.trim().replace(",", ".");
    if (!v) {
      this._thresholdError = false;
      this._save({ low_balance_threshold: null });
      return;
    }
    const n = Number(v);
    this._thresholdError = !(Number.isFinite(n) && n >= 0);
    if (!this._thresholdError && n !== this._prefs?.low_balance_threshold) {
      this._save({ low_balance_threshold: Math.round(n * 100) / 100 });
    }
  }

  /** Saves the default sharing when valid ("shared" needs at least one person). */
  private _setShare(next: DefaultShare | null) {
    this._share = next;
    if (next && next.visibility === "shared" && !next.shared_with.length) return;
    this._save({ default_share: next && next.visibility === "shared" ? next : null });
  }

  private _renderDefaultShare() {
    const t = this.t;
    const sh = this._share;
    const shared = sh?.visibility === "shared";
    const list = sh?.shared_with ?? [];
    const everyone = list.includes("*");
    const known = new Set(this._users.map((u) => u.id));
    const toggle = (id: string, on: boolean) => {
      const base = list.filter((x) => x !== "*" && (known.has(x) || x === id));
      this._setShare({ visibility: "shared", shared_with: on ? [...new Set([...base, id])] : base.filter((x) => x !== id) });
    };
    return html`<div class="sub"><h3>${t("default_share_title")}</h3>
      <span class="hint">${t("default_share_hint")}</span>
      <label class="check"><input type="radio" name="dshare" .checked=${!shared}
        @change=${() => this._setShare(null)} />${t("visibility_private")}</label>
      <label class="check"><input type="radio" name="dshare" .checked=${shared}
        @change=${() => this._setShare({ visibility: "shared", shared_with: [] })} />${t("visibility_shared")}</label>
      ${shared ? html`<div class="sites">
        <label class="check"><input type="checkbox" .checked=${everyone}
          @change=${(e: Event) => this._setShare({ visibility: "shared", shared_with: (e.target as HTMLInputElement).checked ? ["*"] : [] })} />
          <strong>${t("share_everyone")}</strong></label>
        ${this._users.map((u) => html`<label class="check"><input type="checkbox" ?disabled=${everyone}
          .checked=${everyone || list.includes(u.id)}
          @change=${(e: Event) => toggle(u.id, (e.target as HTMLInputElement).checked)} />${u.name}</label>`)}
        ${this._users.length ? nothing : html`<span class="hint">${t("no_users")}</span>`}
        ${list.length ? nothing : html`<span class="error-text">${t("err_share")}</span>`}
      </div>` : nothing}</div>`;
  }

  /** §15.5: personal switches of the features turned on by the admin (§17.1: 5 left). */
  private _renderFeatures() {
    const t = this.t;
    const p = this._prefs;
    const f = this._settings?.features;
    if (!p || !f) return nothing;
    const personal = USER_FEATURE_IDS.filter((id) => !!f[id]);
    if (!personal.length) return nothing;
    const off = new Set(p.features_off ?? []);
    return html`<div class="sub feats">
      <h3>${t("features_title")}</h3>
      <span class="hint">${t("features_user_hint")}</span>
      ${personal.map((id) => html`<label class="check"><input type="checkbox" .checked=${!off.has(id)}
        @change=${(e: Event) => this._toggleFeatureOff(id, (e.target as HTMLInputElement).checked)} />
        ${t(FEATURE_LABELS[id].name)}</label>
        <span class="hint">${t(FEATURE_LABELS[id].hint)}</span>`)}
    </div>`;
  }

  /** §15.5/§17.1: list order (always available). */
  private _renderListOrder() {
    const t = this.t;
    const p = this._prefs;
    if (!p) return nothing;
    return html`<div class="sub">
      <h3>${t("list_order_title")}</h3>
      <div class="field">
        <select aria-label=${t("list_order_title")} @change=${(e: Event) =>
          this._save({ list_order: (e.target as HTMLSelectElement).value as ListOrder })}>
          <option value="habits" ?selected=${p.list_order !== "manual"}>${t("list_order_habits")}</option>
          <option value="manual" ?selected=${p.list_order === "manual"}>${t("list_order_manual")}</option>
        </select>
        <span class="hint">${t("list_order_hint")}</span>
      </div>
    </div>`;
  }

  /** §17.2: "auto used" on/off and delay, find by code, high contrast cashier. */
  private _renderUsage() {
    const t = this.t;
    const p = this._prefs;
    if (!p) return nothing;
    const auto = p.auto_used !== false;
    const sec = p.auto_used_seconds ?? 4;
    return html`<div class="sub">
      <h3>${t("pref_auto_used_title")}</h3>
      <label class="check"><input type="checkbox" .checked=${auto}
        @change=${(e: Event) => this._save({ auto_used: (e.target as HTMLInputElement).checked })} />
        ${t("pref_auto_used")}</label>
      <div class="field days ${auto ? "" : "disabled-group"}">
        <label for="aus">${t("pref_auto_used_seconds")}</label>
        <select id="aus" ?disabled=${!auto} @change=${(e: Event) =>
          this._save({ auto_used_seconds: Number((e.target as HTMLSelectElement).value) })}>
          ${AUTO_USED_SECONDS.map((n) => html`<option value=${n} ?selected=${n === sec}>
            ${t("pref_seconds", { count: n })}</option>`)}
        </select>
      </div>
      <span class="hint">${t("pref_auto_used_hint")}</span>
    </div>
    <div class="sub">
      <h3>${t("pref_find_by_code_title")}</h3>
      <label class="check"><input type="checkbox" .checked=${p.find_by_code !== false}
        @change=${(e: Event) => this._save({ find_by_code: (e.target as HTMLInputElement).checked })} />
        ${t("pref_find_by_code")}</label>
      <span class="hint">${t("pref_find_by_code_hint")}</span>
    </div>
    <div class="sub">
      <h3>${t("cashier_high_contrast_title")}</h3>
      <label class="check"><input type="checkbox" .checked=${!!p.cashier_high_contrast}
        @change=${(e: Event) => this._save({ cashier_high_contrast: (e.target as HTMLInputElement).checked })} />
        ${t("cashier_high_contrast")}</label>
      <span class="hint">${t("cashier_high_contrast_hint")}</span>
    </div>`;
  }

  /** §17.3: unified logo search switch. */
  private _renderLogoSearch() {
    const t = this.t;
    const p = this._prefs;
    if (!p) return nothing;
    return html`<div class="sub">
      <h3>${t("pref_logo_unified_title")}</h3>
      <label class="check"><input type="checkbox" .checked=${p.logo_search_unified !== false}
        @change=${(e: Event) => this._save({ logo_search_unified: (e.target as HTMLInputElement).checked })} />
        ${t("pref_logo_unified")}</label>
      <span class="hint">${t("pref_logo_unified_hint")}</span>
    </div>`;
  }

  private _saveDays(raw: string) {
    const n = Number(raw.trim());
    this._daysError = !(Number.isInteger(n) && n >= 0 && n <= MAX_EXPIRY_DAYS);
    if (!this._daysError && n !== expiryDays(this._prefs)) this._save({ expiry_warning_days: n });
  }

  private async _onImportFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    this._importResult = null;
    this._importError = "";
    if (file.size > MAX_IMPORT_BYTES) {
      this._importError = this.t("error_generic", { msg: "> 5 MB" });
      return;
    }
    let uploadId: string;
    this._busy = true;
    try {
      // §21.5: in pieces, a WebSocket message from the browser is at most 4 MB.
      uploadId = await uploadFile(this.hass, await fileToBase64(file));
    } catch (err) {
      this._importError = this.t("error_generic", { msg: errorMessage(err) });
      this._busy = false;
      return;
    }
    const wa = this._importFormat === "wallet_assistant";
    await this._runImport(this._importFormat, wa ? { uploadId, importLogos: this._importLogos } : { uploadId });
  }

  /** §21.6: logos that are not PNG, converted by the browser for Catima (5 MB in all). */
  private async _pngIcons(): Promise<{ icons: Record<string, string>; skipped: number }> {
    const icons: Record<string, string> = {};
    let total = 0;
    let skipped = 0;
    const me = this.hass?.user?.id;
    for (const card of this.cards ?? []) {
      const mime = card.logo?.mime;
      if (!mime || mime === "image/png") continue;
      if (!this._isAdmin && !this._exportShared && card.owner_id !== me) continue; // not exported
      const url = await logoUrl(this.hass, card);
      const png = url ? await logoAsPngBase64(url) : null;
      if (!png || total + png.length * 0.75 > MAX_PNG_ICONS_BYTES) {
        skipped++;
        continue;
      }
      icons[card.id] = png;
      total += png.length * 0.75;
    }
    return { icons, skipped };
  }

  private async _export(format: IoFormat) {
    this._busy = true;
    try {
      const { icons, skipped } = format === "catima" ? await this._pngIcons() : { icons: {}, skipped: 0 };
      if (skipped) fireEvent(this, "show-toast", { message: this.t("export_logos_skipped", { count: skipped }) });
      const res = await exportCards(this.hass, format, {
        scope: this._isAdmin ? "admin" : "user", includeShared: this._exportShared,
        confirmOthers: this._exportConfirmed, iconsPng: icons,
      });
      const fallback = format === "csv" ? "loyalty_hub.csv" : "loyalty_hub_catima.zip";
      downloadBlob(base64ToBlob(res.data_base64, res.mime), res.filename || fallback);
    } catch (err) {
      fireEvent(this, "show-toast", { message: backupErrorText(err, this.t) });
    } finally {
      this._busy = false;
    }
  }

  /** §17.6/§17.8: the user's phones first; with "None" the switches are greyed out. */
  private _renderNotifications() {
    const t = this.t;
    const p = this._prefs;
    if (!p) return html`<p class="muted">${this._error || t("loading")}</p>`;
    const current = p.notify_service ?? "";
    const own = this._own.filter((x) => this._services.includes(x));
    const known = [...own, ...this._services.filter((x) => !own.includes(x))];
    const options = current && !known.includes(current) ? [current, ...known] : known;
    const noPhone = !current;
    const threshold = p.low_balance_threshold;
    return html`<div class="sub">
      <div class="field">
        <label for="svc">${t("notify_service")}</label>
        <select id="svc" @change=${(e: Event) => {
          const v = (e.target as HTMLSelectElement).value;
          this._save({ notify_service: v || null });
        }}>
          <option value="" ?selected=${!current}>${t("notify_none")}</option>
          ${options.map((x) => html`<option value=${x} ?selected=${x === current}>
            ${own.includes(x) ? t("notify_own_phone", { name: x }) : x}</option>`)}
        </select>
        ${this._services.length ? nothing : html`<span class="hint">${t("no_notify_services")}</span>`}
        ${noPhone && this._services.length ? html`<span class="error-text">${t("notify_pick_phone")}</span>` : nothing}
      </div>
      <div class=${noPhone ? "disabled-group" : ""}>
        <label class="check"><input type="checkbox" .checked=${p.zone_notifications} ?disabled=${noPhone}
          @change=${(e: Event) => this._save({ zone_notifications: (e.target as HTMLInputElement).checked })} />
          ${t("zone_notifications")}</label>
        <label class="check"><input type="checkbox" .checked=${p.expiry_notifications} ?disabled=${noPhone}
          @change=${(e: Event) => this._save({ expiry_notifications: (e.target as HTMLInputElement).checked })} />
          ${t("expiry_notifications")}</label>
        <label class="check"><input type="checkbox" .checked=${p.inbox_notifications !== false}
          ?disabled=${noPhone || !!p.refuse_from_others}
          @change=${(e: Event) => this._save({ inbox_notifications: (e.target as HTMLInputElement).checked })} />
          ${t("inbox_notifications")}</label>
      </div>
      <details class="help">
        <summary><ha-icon icon="mdi:help-circle-outline"></ha-icon>${t("zone_notify_help")}</summary>
        <p class="hint">${t("zone_notify_hint")}</p>
      </details>
    </div>
    <div class="sub">
      <h3>${t("pref_expiry_days_title")}</h3>
      <div class="field days ${this._daysError ? "invalid" : ""}">
        <label for="expd">${t("pref_expiry_days")}</label>
        <input id="expd" type="number" inputmode="numeric" min="0" max=${MAX_EXPIRY_DAYS} step="1"
          .value=${String(expiryDays(p))}
          @change=${(e: Event) => this._saveDays((e.target as HTMLInputElement).value)} />
        ${this._daysError ? html`<span class="error-text">${t("pref_expiry_days_invalid", { max: MAX_EXPIRY_DAYS })}</span>` : nothing}
      </div>
      <span class="hint">${t("pref_expiry_days_hint")}</span>
    </div>
    <div class="sub">
      <h3>${t("low_balance_title")}</h3>
      <div class="field threshold ${this._thresholdError ? "invalid" : ""}">
        <label for="lowb">${t("low_balance_threshold")}</label>
        <input id="lowb" type="text" inputmode="decimal"
          .value=${typeof threshold === "number" ? String(threshold) : ""}
          @change=${(e: Event) => this._saveThreshold((e.target as HTMLInputElement).value)} />
        ${this._thresholdError ? html`<span class="error-text">${t("low_balance_invalid")}</span>` : nothing}
        <span class="hint">${t("low_balance_hint")}</span>
      </div>
    </div>
    <div class="sub">
      <h3 id="remt-title">${t("pref_reminder_time")}</h3>
      <div class="field days ${noPhone ? "disabled-group" : ""}">
        <input id="remt" type="time" step="60" required ?disabled=${noPhone} aria-labelledby="remt-title"
          .value=${p.reminder_time ?? DEFAULT_REMINDER_TIME}
          @change=${(e: Event) => this._saveReminderTime(e.target as HTMLInputElement)} />
      </div>
      <span class="hint">${t("pref_reminder_time_hint")}</span>
    </div>`;
  }

  /** §18.6: "HH:MM" (the browser may add seconds); an empty / invalid value goes back. */
  private _saveReminderTime(input: HTMLInputElement) {
    const v = input.value.slice(0, 5);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) {
      input.value = this._prefs?.reminder_time ?? DEFAULT_REMINDER_TIME;
      return;
    }
    if (v !== (this._prefs?.reminder_time ?? DEFAULT_REMINDER_TIME)) this._save({ reminder_time: v });
  }

  private _renderNearby() {
    const t = this.t;
    const p = this._prefs;
    if (!p) return nothing;
    return html`<div class="sub">
      <h3>${t("nearby_title")}</h3>
      <label class="check"><input type="checkbox" .checked=${p.nearby !== false}
        @change=${(e: Event) => this._save({ nearby: (e.target as HTMLInputElement).checked })} />
        ${t("nearby_toggle")}</label>
      <span class="hint">${t("nearby_privacy")}</span>
    </div>`;
  }

  private _renderOffline() {
    const t = this.t;
    const favs = this.cards.filter((c) => c.favorite && !c.admin_view).length;
    return html`<div class="sub">
      <h3>${t("offline_title")}</h3>
      <span class="hint">${t("favorites_sheet_hint")}</span>
      <button class="btn" ?disabled=${this._sheetBusy || !favs} @click=${this._saveFavorites}>
        <ha-icon icon="mdi:image-move"></ha-icon>${t("favorites_sheet")}</button>
      ${favs ? nothing : html`<p class="hint">${t("favorites_sheet_none")}</p>`}
      <p class="hint">${t("offline_catima_hint")}</p>
    </div>`;
  }

  /** §11.3: logo storage usage, admins only. */
  private _renderLogoUsage() {
    const u = this._settings?.logo_usage;
    if (!u || !this.hass?.user?.is_admin) return nothing;
    const t = this.t;
    const mb = (b: number) => {
      try {
        return new Intl.NumberFormat(this.language, { maximumFractionDigits: 1 }).format(b / MB);
      } catch {
        return (b / MB).toFixed(1);
      }
    };
    const pctFiles = u.max_files > 0 ? u.files / u.max_files : 0;
    const pctBytes = u.max_bytes > 0 ? u.bytes / u.max_bytes : 0;
    return html`<div class="sub usage">
      <h3>${t("logo_usage_title")}</h3>
      <p>${t("logo_usage_files", { files: formatNumber(u.files, this.language), max: formatNumber(u.max_files, this.language) })}</p>
      <meter min="0" max="1" low="0.8" high="0.95" optimum="0" .value=${pctFiles}></meter>
      <p>${t("logo_usage_space", { mb: mb(u.bytes), max: mb(u.max_bytes) })}</p>
      <meter min="0" max="1" low="0.8" high="0.95" optimum="0" .value=${pctBytes}></meter>
      <span class="hint">${t("logo_usage_hint")}</span>
    </div>`;
  }

  /** §14.1 / §14.2: Logo.dev state (never a key) and "Update all logos". */
  private _renderOnlineLogos() {
    const t = this.t;
    const isAdmin = !!this.hass?.user?.is_admin;
    const state: LogoDevState | undefined = this._settings?.logo_dev?.state;
    const p = this.logoRefresh;
    let help: string | null = null;
    if (state && state !== "ready") help = isAdmin ? t("logodev_admin_see_below") : t("logodev_ask_admin");
    return html`<div class="sub">
      <h3>${t("logodev_title")}</h3>
      ${state ? html`<p>${t(`logodev_state_${state}`)}</p>` : nothing}
      ${help ? html`<p class="hint">${help}</p>` : nothing}
      <span class="hint">${isAdmin ? t("refresh_all_hint_admin") : t("refresh_all_hint_user")}</span>
      <button class="btn" @click=${() => { this._refreshOpen = true; }}>
        <ha-icon icon="mdi:image-refresh-outline"></ha-icon>${t("refresh_all_button")}</button>
      <p class="hint">${t("logo_colors_settings_hint")}</p>
      <button class="btn" @click=${() => { this._colorsOpen = true; }}>
        <ha-icon icon="mdi:palette-outline"></ha-icon>${t("logo_colors_button")}</button>
      ${p?.running ? html`<p class="hint" role="status">${t("refresh_all_running_bg", {
        done: formatNumber(p.done, this.language), total: formatNumber(p.total, this.language) })}</p>` : nothing}
      <lh-refresh-all-dialog .hass=${this.hass} .t=${t} language=${this.language} .open=${this._refreshOpen}
        .admin=${isAdmin} .progress=${p}
        @closed=${() => { this._refreshOpen = false; }}></lh-refresh-all-dialog>
    </div>`;
  }

  /** §14.3: up to 2 countries for the guided add; "" in the first selector = home default (null). */
  private _renderCountries() {
    const t = this.t;
    const p = this._prefs;
    if (!p) return nothing;
    const other = t("country_other");
    const opts = countryOptions(this.language, other);
    const chosen = (p.countries ?? []).map((c) => normalizeCountry(c)).filter((c): c is string => !!c);
    const first = chosen[0] ?? "";
    const second = chosen[1] ?? "";
    const def = normalizeCountry(this._settings?.default_country) ?? COUNTRY_OTHER;
    const save = (a: string, b: string) => {
      const list = a ? [a, ...(b && b !== a ? [b] : [])].slice(0, MAX_USER_COUNTRIES) : null;
      this._save({ countries: list });
    };
    return html`<div class="sub">
      <h3>${t("countries_title")}</h3>
      <span class="hint">${t("countries_hint")}</span>
      <div class="field">
        <label for="cc1">${t("country_first")}</label>
        <select id="cc1" @change=${(e: Event) => save((e.target as HTMLSelectElement).value, second)}>
          <option value="" ?selected=${!first}>${t("country_home_default", { country: countryName(def, this.language, other) })}</option>
          ${opts.map((o) => html`<option value=${o.code} ?selected=${o.code === first}>${o.name}</option>`)}
        </select>
      </div>
      ${first ? html`<div class="field">
        <label for="cc2">${t("country_second")}</label>
        <select id="cc2" @change=${(e: Event) => save(first, (e.target as HTMLSelectElement).value)}>
          <option value="" ?selected=${!second}>${t("country_none")}</option>
          ${opts.filter((o) => o.code !== first).map((o) => html`<option value=${o.code} ?selected=${o.code === second}>
            ${o.name}</option>`)}
        </select>
      </div>` : nothing}
    </div>`;
  }

  /** §12.8: trash button and privacy text. */
  private _renderTrash() {
    const t = this.t;
    const n = this.trashCount;
    return html`<div class="sub">
      <h3>${t("trash_title")}</h3>
      <span class="hint">${t("trash_privacy")}</span>
      <button class="btn" @click=${() => fireEvent(this, "open-trash")}>
        <ha-icon icon="mdi:delete-restore"></ha-icon>${t("trash_open")}</button>
      ${n ? html`<p class="hint">${t("trash_count", { count: n })}</p>` : nothing}
    </div>`;
  }

  private _renderPriceCompare() {
    const t = this.t;
    const p = this._prefs;
    if (!p || !this._sites.length) return nothing;
    const enabled = p.price_compare !== false;
    const chosen = p.price_compare_sites;
    return html`
      <div class="sub">
        <h3>${t("price_compare_title")}</h3>
        <label class="check"><input type="checkbox" .checked=${enabled}
          @change=${(e: Event) => this._save({ price_compare: (e.target as HTMLInputElement).checked })} />
          ${t("price_compare_enable")}</label>
        <div class="sites" aria-disabled=${enabled ? "false" : "true"}>
          <span class="hint">${t("price_compare_sites")}</span>
          ${this._sites.map((s) => html`<label class="check">
            <input type="checkbox" ?disabled=${!enabled}
              .checked=${!Array.isArray(chosen) || chosen.includes(s.name)}
              @change=${(e: Event) => this._toggleSite(s.name, (e.target as HTMLInputElement).checked)} />
            ${s.name}</label>`)}
        </div>
      </div>`;
  }

  private _renderResult(r: ImportResult) {
    const t = this.t;
    return html`<div class="result" role="status">
      <p><ha-icon icon="mdi:check-circle-outline"></ha-icon>
        ${t("import_result", { imported: r.imported, skipped: r.skipped })}</p>
      ${r.logos_imported ? html`<p><ha-icon icon="mdi:image-multiple-outline"></ha-icon>
        ${t("import_logos_result", { count: r.logos_imported })}</p>` : nothing}
      ${r.imported_for_others ? html`<p><ha-icon icon="mdi:account-arrow-right-outline"></ha-icon>
        ${t("import_for_others", { count: r.imported_for_others })}</p>` : nothing}
      ${r.logos_skipped_limit ? html`<p class="error-text"><ha-icon icon="mdi:alert-outline"></ha-icon>
        ${t("import_logos_skipped_limit", { count: r.logos_skipped_limit })}</p>` : nothing}
      ${r.skipped_other_users ? html`<p><ha-icon icon="mdi:shield-account-outline"></ha-icon>
        ${t("import_other_users", { count: r.skipped_other_users })}</p>` : nothing}
      ${r.errors?.length ? html`<ul class="errors error-text">${r.errors.map((e) => html`<li>${e}</li>`)}</ul>`
        : nothing}
      ${r.imported > 0 && colorCandidates(this.cards).length ? html`<button class="btn"
        @click=${() => { this._colorsOpen = true; }}>
        <ha-icon icon="mdi:palette-outline"></ha-icon>${t("logo_colors_button")}</button>` : nothing}
    </div>`;
  }

  private _renderPreview(r: ImportResult) {
    const t = this.t;
    const p = this._importPreview!;
    const similar = r.similar ?? [];
    const trash = r.in_trash ?? 0;
    const shared = r.shared_existing ?? 0;
    const chosen = similar.filter((x) => this._similarOn.has(x.index)).map((x) => x.index);
    return html`<div class="result" role="status">
      <p><ha-icon icon="mdi:eye-outline"></ha-icon>
        ${t("import_preview", { new: r.imported, existing: (r.existing ?? 0) + trash + shared,
          similar: similar.length, errors: r.errors?.length ?? 0 })}</p>
      ${trash ? html`<p>${t("import_in_trash", { count: trash })}</p>` : nothing}
      ${shared ? html`<p>${t("import_shared_existing", { count: shared })}</p>` : nothing}
      ${r.skipped_other_users ? html`<p>${t("import_other_users", { count: r.skipped_other_users })}</p>` : nothing}
      ${similar.length ? html`<h3>${t("import_similar_title")}</h3>
        <p class="hint">${t("import_similar_hint")}</p>
        <ul class="similar">${similar.map((x) => html`<li>
          <span><b>${x.name}</b> · ${x.code}${x.existing_name
            ? html`<br /><span class="hint">${t("import_similar_have", { name: x.existing_name })}</span>` : nothing}</span>
          <label class="check"><input type="checkbox" .checked=${this._similarOn.has(x.index)} @change=${(e: Event) => {
            const next = new Set(this._similarOn);
            if ((e.target as HTMLInputElement).checked) next.add(x.index);
            else next.delete(x.index);
            this._similarOn = next;
          }} />${t("import_similar_yes")}</label></li>`)}</ul>` : nothing}
      ${r.errors?.length ? html`<ul class="errors error-text">${r.errors.map((e) => html`<li>${e}</li>`)}</ul>` : nothing}
      <div class="row">
        <button class="btn primary" ?disabled=${this._busy || !(r.imported + chosen.length)}
          @click=${() => this._runImport(p.format, { ...p.opts, importSimilar: chosen }, true)}>
          <ha-icon icon="mdi:file-import"></ha-icon>${t("import_confirm")}</button>
        <button class="btn" ?disabled=${this._busy} @click=${() => { this._importPreview = null; }}>${t("cancel")}</button>
      </div>
    </div>`;
  }

  private _accept(): string {
    switch (this._importFormat) {
      case "csv": return ".csv,text/csv";
      case "wallet_assistant": return ".json,application/json";
      default: return ".zip,.csv,application/zip,text/csv";
    }
  }

  private _renderImport() {
    const t = this.t;
    const r = this._importResult;
    const wa = this._importFormat === "wallet_assistant";
    return html`<div class="sub">
      <h3>${t("import_other_apps")}</h3>
      <p class="hint">${t("import_purpose")}</p>
      <div class="field">
        <label for="ifmt">${t("import_format")}</label>
        <select id="ifmt" @change=${(e: Event) => {
          this._importFormat = (e.target as HTMLSelectElement).value as ImportFormat;
          this._importResult = null;
          this._importError = "";
        }}>
          <option value="catima" ?selected=${this._importFormat === "catima"}>${t("format_catima")}</option>
          <option value="csv" ?selected=${this._importFormat === "csv"}>${t("format_csv")}</option>
          <option value="wallet_assistant" ?selected=${wa}>${t("format_wallet_assistant")}</option>
        </select>
      </div>
      ${wa ? html`<div class="wa">
        <span class="hint">${t("import_wa_hint")}</span>
        <label class="check"><input type="checkbox" .checked=${this._importLogos}
          @change=${(e: Event) => { this._importLogos = (e.target as HTMLInputElement).checked; }} />
          ${t("import_logos")}</label>
        ${this._waLocal ? html`<button class="btn primary" ?disabled=${this._busy}
          @click=${() => this._runImport("wallet_assistant", { fromLocal: true, importLogos: this._importLogos })}>
          <ha-icon icon="mdi:home-import-outline"></ha-icon>${t("import_wa_local")}</button>` : nothing}
      </div>` : nothing}
      <button class="btn ${wa && this._waLocal ? "" : "primary"}" ?disabled=${this._busy}
        @click=${() => (this.renderRoot.querySelector("#ifile") as HTMLInputElement | null)?.click()}>
        <ha-icon icon="mdi:file-import"></ha-icon>${wa ? t("import_wa_file") : t("import_file")}
      </button>
      <input id="ifile" type="file" accept=${this._accept()} @change=${this._onImportFile} />
      ${this._busy ? html`<p class="muted">${t("loading")}</p>` : nothing}
      ${this._importError ? html`<p class="error-text">${this._importError}</p>` : nothing}
      ${this._importPreview ? this._renderPreview(this._importPreview.result) : nothing}
      ${r ? this._renderResult(r) : nothing}
    </div>
    ${this._renderExport()}`;
  }

  private get _isAdmin(): boolean {
    return !!this.hass?.user?.is_admin;
  }

  /** §21.10 D: Catima and CSV have no password: own cards, or (admins) with an explicit confirmation. */
  private _renderExport() {
    const t = this.t;
    const admin = this._isAdmin;
    const me = this.hass?.user?.id;
    const ask = admin && (this.cards ?? []).some((c) => c.owner_id !== me);
    const off = this._busy || (ask && !this._exportConfirmed);
    return html`<div class="sub">
      <h3>${t("export_other_apps")}</h3>
      <p class="hint">${t("export_purpose")}</p>
      <p class="hint">${admin ? t("export_contents_admin",
        { state: t(this._settings?.admin_full_access ? "backup_state_on" : "backup_state_off") }) : t("export_contents_user")}</p>
      ${admin ? nothing : html`<label class="check"><input type="checkbox" .checked=${this._exportShared}
        @change=${(e: Event) => { this._exportShared = (e.target as HTMLInputElement).checked; }} />
        ${t("export_include_shared")}</label>`}
      ${ask ? html`<label class="check long"><input type="checkbox" .checked=${this._exportConfirmed}
        @change=${(e: Event) => { this._exportConfirmed = (e.target as HTMLInputElement).checked; }} />
        ${t("export_confirm_others")}</label>`
      : html`<p class="hint warn"><ha-icon icon="mdi:alert-outline"></ha-icon> ${t("backup_plain_warning")}</p>`}
      <div class="row">
        <button class="btn" ?disabled=${off} @click=${() => this._export("catima")}>
          <ha-icon icon="mdi:folder-zip"></ha-icon>${t("export_catima")}</button>
        <button class="btn" ?disabled=${off} @click=${() => this._export("csv")}>
          <ha-icon icon="mdi:file-delimited"></ha-icon>${t("export_csv")}</button>
      </div>
    </div>`;
  }

  protected override render() {
    const t = this.t;
    if (!t) return nothing;
    const isAdmin = !!this.hass?.user?.is_admin;
    return html`
      ${this._group("notifications", "mdi:bell-outline", t("settings_sec_notifications"),
        this._renderNotifications())}
      ${this._group("list", "mdi:sort", t("settings_sec_list"), html`
        ${this._renderListOrder()}
        ${this._renderGrouping()}
        ${this._renderNearby()}
        ${this._renderUsage()}`)}
      ${this._group("sharing", "mdi:account-multiple-outline", t("settings_sec_sharing"), html`
        ${this._prefs ? this._renderDefaultShare() : nothing}
        ${this._renderFromOthers()}`)}
      ${this._group("logos", "mdi:storefront-outline", t("settings_sec_logos"), html`
        ${this._renderLogoSearch()}
        ${this._renderCountries()}
        ${this._renderOnlineLogos()}
        ${this._renderLogoUsage()}
        ${this._renderPriceCompare()}`)}
      ${this._group("advanced", "mdi:tune-variant", t("settings_sec_advanced"), html`
        ${this._renderFeatures()}
        ${this._renderOffline()}
        ${this._renderTrash()}`)}
      ${isAdmin ? this._group("admin", "mdi:shield-account-outline", t("settings_sec_admin"), html`
        <lh-admin-section .hass=${this.hass} .t=${t} .settings=${this._settings}
          @settings-changed=${(e: CustomEvent<{ settings: LoyaltySettings }>) => { this._settings = e.detail.settings; }}>
        </lh-admin-section>`) : nothing}
      ${this._group("backup", "mdi:backup-restore", t("settings_sec_backup"), html`
        <lh-backup-section .hass=${this.hass} .t=${t} .cards=${this.cards} .settings=${this._settings} language=${this.language}
          @prefs-restored=${() => this._reloadPrefs()}
          @auto-backup-status=${(e: CustomEvent<{ failed: boolean }>) => { this._backupFailed = e.detail.failed; }}>
        </lh-backup-section>
        ${this._renderImport()}`, isAdmin && this._backupFailed ? t("auto_failed_short") : "")}
      ${this._settings?.version ? html`<p class="version">Loyalty Hub ${this._settings.version}</p>` : nothing}

      <lh-logo-colors-dialog .open=${this._colorsOpen} .hass=${this.hass} .t=${t} .cards=${this.cards}
        @closed=${() => { this._colorsOpen = false; }}></lh-logo-colors-dialog>
    `;
  }
}

defineElement("lh-settings-view", LhSettingsView);

declare global {
  interface HTMLElementTagNameMap { "lh-settings-view": LhSettingsView }
}
