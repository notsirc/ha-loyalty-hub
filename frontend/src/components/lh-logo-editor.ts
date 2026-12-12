import { LitElement, css, html, nothing } from "lit";
import { property, query, state } from "lit/decorators.js";
import { applyLogoPreview, deleteLogo, getLogoProviders, lookupLogo, uploadLogo, type LogoOnCreate } from "../api";
import type { I18nKey, Translate } from "../i18n";
import { isListedDomain, isValidDomain, loadImage, logoBackground, logoUrl, normDomain, suggestDomain } from "../logo";
import { sharedStyles } from "../styles";
import type { Card, EditableCard, HomeAssistant, LogoDevState, LogoFit, LogoLookupProvider, LogoProvider, UserPrefs } from "../types";
import { defineElement, fireEvent } from "../util";
import { errorCode, wsErrorText } from "./lh-helpers";
import "./lh-image-cropper";
import type { CropResult } from "./lh-image-cropper";
import "./lh-logo-dev-guide";
import "./lh-logo-preview-dialog";
import type { LhLogoPreviewDialog } from "./lh-logo-preview-dialog";
import "./lh-logo-search";
import type { LhLogoSearch, LogoPick } from "./lh-logo-search";

const PROVIDER_LABEL: Record<LogoProvider, I18nKey> = {
  logo_dev: "logo_search_logo_dev",
  logoapi: "logo_search_logoapi",
  website: "logo_search_website",
};

type Pending =
  | { kind: "upload"; base64: string; dataUrl: string }
  /** §17.3: a search result chosen before the card existed (preview valid 10 min). */
  | { kind: "preview"; previewId: string; dataUrl: string; domain: string };

/** What the form shows in its top preview (§17.5). */
export interface LogoState { card: Card | null; src?: string }

/**
 * Logo section of the card form (§8.3, §14.2, §17.3): upload/photo, online search, remove, fit toggle.
 * §17.3: the search runs at once, also on a new card (`lh-logo-search`, previews without a card);
 * unified (one button, every source, ".com" variant) or three buttons (`prefs.logo_search_unified`).
 * Saved cards: a chosen result / upload / removal is applied immediately ("Back to the previous
 * logo" swaps current and previous). New cards: the choice is queued and applied by
 * `applyPending(card)` right after creation (no choice but a domain: provider "auto", best effort).
 * §17.4: "Shop website" follows the name while it is the automatic suggestion; under it
 * "✓ Shop found in the list" or "Suggested from the name: check it".
 * Events: `logo-fit-changed` {fit}, `logo-domain-changed` {domain}, `color-suggested` {color},
 * `card-updated` {card}, `show-toast` {message}, `logo-state` {card, src} (for the form preview).
 */
export class LhLogoEditor extends LitElement {
  @property({ attribute: false }) hass!: HomeAssistant;
  @property({ attribute: false }) t!: Translate;
  @property() language = "en";
  /** Saved card (null for a new card). */
  @property({ attribute: false }) card: Card | null = null;
  /** Current form values. */
  @property({ attribute: false }) data!: EditableCard;
  /** §17.2: logo_search_unified. */
  @property({ attribute: false }) prefs?: UserPrefs | null;
  /** §20: color of the shop list for a domain (null = not in the list). */
  @property({ attribute: false }) brandFor?: (domain: string) => string | null;
  /** §21.2: site of the shop of the list with the same name (null = not in the list, or list not loaded). */
  @property({ attribute: false }) domainFor?: ((name: string) => string | null) | null;
  @state() private _current: Card | null = null;
  @state() private _pending: Pending | null = null;
  @state() private _providers: LogoProvider[] = [];
  /** null until logo/providers answered. */
  @state() private _logoDev: LogoDevState | null = null;
  @state() private _guideOpen = false;
  @state() private _domain = "";
  @state() private _domainTouched = false;
  /** §17.4: the domain is the automatic suggestion from the name (follows it). */
  private _autoDomain: boolean | null = null;
  /** §17.4: listed in a shop list (null = unknown / checking). */
  @state() private _listed: boolean | null = null;
  private _listedFor = "";
  @state() private _error = "";
  @state() private _busy = false;
  /** File picked by the user, being cropped (§10.5). */
  @state() private _cropFile: Blob | null = null;
  @query("#logo-file") private _file?: HTMLInputElement;
  @query("lh-logo-preview-dialog") private _previewDialog?: LhLogoPreviewDialog;
  @query("lh-logo-search") private _search?: LhLogoSearch;

  static override styles = [sharedStyles, css`
    :host { display: block; }
    .seg { display: flex; border: 1px solid var(--divider-color); border-radius: 22px; overflow: hidden; }
    .seg button {
      flex: 1; min-height: 38px; border: none; background: transparent; color: var(--primary-text-color);
      cursor: pointer; font: inherit;
    }
    .seg button[aria-pressed="true"] { background: var(--primary-color); color: var(--text-primary-color, #fff); }
    .buttons { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; align-items: center; }
    input[type="file"] { display: none; }
    .online { border-top: 1px solid var(--divider-color); padding-top: 12px; margin-top: 4px; }
    .btn.off { color: var(--secondary-text-color); }
    .listed { display: flex; align-items: center; gap: 4px; font-size: 0.85em; margin-top: 2px; }
    .listed.ok { color: var(--success-color, #2e7d32); }
    .listed.guess { color: var(--secondary-text-color); }
    .listed ha-icon { --mdc-icon-size: 16px; }
  `];

  override connectedCallback(): void {
    super.connectedCallback();
    if (this.hass) {
      getLogoProviders(this.hass).then((p) => {
        this._providers = p.providers;
        this._logoDev = p.logo_dev;
      }).catch(() => { this._logoDev = "no_key"; });
    }
  }

  protected override willUpdate(changed: Map<string, unknown>): void {
    if (changed.has("card")) {
      this._current = this.card;
      this._pending = null;
      this._domainTouched = false;
      this._autoDomain = null;
    }
    // §21.2: the shop list arrived after the first check: decide "automatic" again with it.
    if (changed.has("domainFor") && !this._domainTouched) this._autoDomain = null;
    if (!this.data) return;
    if (this._autoDomain === null) {
      // §17.4: automatic when empty or equal to the suggestion of the saved (initial) name.
      const d = this.data;
      const base = this.card ?? d;
      const saved = normDomain(this.card?.logo_domain ?? d.logo_domain ?? "");
      this._autoDomain = !saved || saved === this._autoFor(base.name) || saved === suggestDomain(base.name, this.language);
    }
    if (!this._domainTouched) {
      this._domain = this._autoDomain
        ? this._autoFor(this.data.name)
        : this.data.logo_domain ?? "";
    }
  }

  protected override updated(changed: Map<string, unknown>): void {
    // §17.4: a saved automatic domain follows the name (saved with the form).
    const saved = this.data?.logo_domain;
    if (this._autoDomain && !this._domainTouched && saved && this._domain && normDomain(saved) !== this._domain) {
      fireEvent(this, "logo-domain-changed", { domain: this._domain });
    }
    if (changed.has("_current") || changed.has("_pending")) {
      fireEvent(this, "logo-state", { card: this._current, src: this._pending?.dataUrl } as LogoState);
    }
    this._checkListed();
  }

  /** §21.2: automatic site for a name: the shop of the list with that name, else the guess from the name. */
  private _autoFor(name: string): string {
    return this.domainFor?.(name) ?? suggestDomain(name, this.language);
  }

  private _checkListed() {
    const d = normDomain(this._domain);
    if (d === this._listedFor) return;
    this._listedFor = d;
    this._listed = null;
    if (!isValidDomain(d)) return;
    isListedDomain(d).then((ok) => {
      if (this._listedFor === d) this._listed = ok;
    }, () => undefined);
  }

  private get _hasLogo(): boolean {
    return !!this._pending || !!this._current?.logo;
  }

  private get _canEdit(): boolean {
    return !this._current || this._current.can_edit !== false;
  }

  private get _unified(): boolean {
    return this.prefs?.logo_search_unified !== false;
  }

  /** A logo chosen in the form and not saved yet (its color was already suggested). */
  get hasPending(): boolean {
    return !!this._pending;
  }

  /**
   * Executes the queued logo operation for a newly created card. Without an explicit choice but
   * with a domain: best-effort lookup with "auto" (only limit_reached is reported).
   */
  async applyPending(card: Card): Promise<Card> {
    const p = this._pending;
    this._pending = null;
    if (!p) {
      if (!card.logo_domain || !this._providers.length) return card;
      try {
        return await lookupLogo(this.hass, card.id, "auto", card.logo_domain);
      } catch (err) {
        if (errorCode(err) === "limit_reached") throw err;
        return card;
      }
    }
    return p.kind === "upload"
      ? uploadLogo(this.hass, card.id, p.base64)
      : applyLogoPreview(this.hass, card.id, p.previewId);
  }

  /**
   * §15.4: card created for another user (the creator cannot edit it afterwards): the queued logo goes
   * in the same `cards/create` call (§17.3: a chosen search result as `logo_preview_id`).
   */
  pendingForCreate(data: EditableCard): LogoOnCreate {
    const p = this._pending;
    this._pending = null;
    if (p?.kind === "upload") return { logoUpload: p.base64 };
    if (p?.kind === "preview") {
      data.logo_domain = p.domain;
      return { logoPreviewId: p.previewId };
    }
    return data.logo_domain && this._providers.length ? { logoLookup: true } : {};
  }

  private async _run(op: () => Promise<Card>, toastKey: I18nKey): Promise<Card | null> {
    this._busy = true;
    this._error = "";
    try {
      const card = await op();
      this._current = card;
      fireEvent(this, "card-updated", { card });
      fireEvent(this, "show-toast", { message: this.t(toastKey) });
      return card;
    } catch (err) {
      this._error = errorCode(err) === "limit_reached"
        ? wsErrorText(err, this.t, this.t("tiles_logo_limit")) : wsErrorText(err, this.t);
      return null;
    } finally {
      this._busy = false;
    }
  }

  private _onFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    this._error = "";
    this._cropFile = file;
  }

  private async _onCropped(e: CustomEvent<CropResult>) {
    const res = e.detail;
    this._cropFile = null;
    if (res.color) fireEvent(this, "color-suggested", { color: res.color });
    this._setFit(res.fit);
    if (this._current) {
      // logo_fit is a card field: saved with the form; the image itself is uploaded right away.
      await this._run(() => uploadLogo(this.hass, this._current!.id, res.base64), "logo_updated");
    } else {
      this._pending = { kind: "upload", base64: res.base64, dataUrl: res.dataUrl };
    }
  }

  private async _suggestFrom(src: string | Promise<string> | null) {
    if (!src) return;
    try {
      // §20: the one rule shared with the cropper and "Color from logos".
      const domain = normDomain(this._domain);
      const { color } = logoBackground(await loadImage(await src), this.brandFor?.(domain) ?? null, domain);
      if (color) fireEvent(this, "color-suggested", { color });
    } catch {
      /* SVG without size or load failure: no suggestion */
    }
  }

  private _suggestFromServer(card: Card) {
    this._suggestFrom(logoUrl(this.hass, card));
  }

  /** Valid domain from the field (also reported to the form), or null with an error shown. */
  private _validDomain(): string | null {
    const domain = normDomain(this._domain);
    if (!isValidDomain(domain)) {
      this._error = this.t("err_domain");
      return null;
    }
    this._error = "";
    fireEvent(this, "logo-domain-changed", { domain });
    return domain;
  }

  /** §17.3: the search grid, on every source (unified) or on one. Works on new cards too. */
  private _find(only?: LogoProvider) {
    const domain = this._validDomain();
    if (!domain) return;
    this._search?.search(domain, only);
  }

  /** "Refresh logo" of a saved card: "Before / After" preview (provider "auto"). */
  private _refresh(provider: LogoLookupProvider) {
    const domain = this._validDomain();
    if (domain && this._current) this._previewDialog?.show(this._current, provider, domain);
  }

  private _onLogoDev() {
    if (this._logoDev === "ready") this._find("logo_dev");
    else this._guideOpen = true;
  }

  private _onPicked = async (e: CustomEvent<LogoPick>) => {
    e.stopPropagation();
    const { preview, domain, src } = e.detail;
    if (domain !== normDomain(this._domain)) {
      // ".com" variant chosen: the card keeps the domain that worked.
      this._domainTouched = true;
      this._domain = domain;
    }
    fireEvent(this, "logo-domain-changed", { domain });
    this._suggestFrom(src);
    if (this._current) {
      await this._run(() => applyLogoPreview(this.hass, this._current!.id, preview.preview_id), "logo_updated");
    } else {
      this._pending = { kind: "preview", previewId: preview.preview_id, dataUrl: src, domain };
    }
  };

  private _onPreviewApplied = (e: CustomEvent<{ card: Card }>) => {
    // The event keeps bubbling to the panel; here only the local copy and the color suggestion.
    this._current = e.detail.card;
    this._suggestFromServer(e.detail.card);
  };

  private _onReverted = (e: CustomEvent<{ card: Card }>) => {
    this._current = e.detail.card;
  };

  private async _remove() {
    if (this._current?.logo) {
      // §14.2: the removed logo becomes the previous one, "Back to the previous logo" undoes it.
      await this._run(() => deleteLogo(this.hass, this._current!.id), "tiles_logo_removed_undo");
    }
    this._pending = null;
  }

  private _setFit(fit: LogoFit) {
    fireEvent(this, "logo-fit-changed", { fit });
  }

  /** Opens the photo picker (also from the search dialog when nothing was found). */
  pickPhoto() {
    this._file?.click();
  }

  private _renderListed() {
    const t = this.t;
    if (!normDomain(this._domain) || this._listed === null) return nothing;
    return this._listed
      ? html`<span class="listed ok"><ha-icon icon="mdi:check-circle"></ha-icon>${t("logo_shop_listed")}</span>`
      : html`<span class="listed guess">${t("logo_shop_guessed")}</span>`;
  }

  protected override render() {
    const t = this.t;
    if (!t || !this.data) return nothing;
    const d = this.data;
    const base = this._current;
    const others = this._providers.filter((p) => p !== "logo_dev");
    const canRefresh = !!base && this._canEdit && this._providers.length > 0;
    const online = this._providers.length > 0 || this._logoDev !== null;
    return html`
      ${this._hasLogo ? html`<div class="field">
        <span class="label">${t("logo_fit")}</span>
        <div class="seg" role="group">
          <button type="button" aria-pressed=${d.logo_fit !== "cover"} @click=${() => this._setFit("contain")}>
            ${t("logo_fit_contain")}</button>
          <button type="button" aria-pressed=${d.logo_fit === "cover"} @click=${() => this._setFit("cover")}>
            ${t("logo_fit_cover")}</button>
        </div>
      </div>` : nothing}
      <div class="field">
        <label for="logo-domain">${t("logo_domain")}</label>
        <input id="logo-domain" type="text" inputmode="url" autocomplete="off" autocapitalize="off"
          spellcheck="false" .value=${this._domain}
          placeholder=${t("logo_domain_hint", { example: suggestDomain("shop", this.language) })}
          @input=${(e: Event) => {
            this._domainTouched = true;
            this._domain = (e.target as HTMLInputElement).value;
          }} />
        ${this._renderListed()}
      </div>
      <div class="buttons">
        ${online && this._unified ? html`<button type="button" class="btn primary" ?disabled=${this._busy}
          @click=${() => this._find()}><ha-icon icon="mdi:image-search-outline"></ha-icon>${t("logo_search_all")}</button>`
        : online ? html`<button type="button" class="btn ${this._logoDev === "ready" ? "" : "off"}"
            ?disabled=${this._busy || this._logoDev === null} @click=${this._onLogoDev}>
            <ha-icon icon=${this._logoDev === "ready" ? "mdi:web" : "mdi:key-outline"}></ha-icon>${t(PROVIDER_LABEL.logo_dev)}</button>
          ${others.map((p) => html`<button type="button" class="btn" ?disabled=${this._busy}
            @click=${() => this._find(p)}><ha-icon icon="mdi:web"></ha-icon>${t(PROVIDER_LABEL[p])}</button>`)}`
        : nothing}
        <button type="button" class="btn" ?disabled=${this._busy} @click=${() => this.pickPhoto()}>
          <ha-icon icon="mdi:camera"></ha-icon>${t("logo_upload")}</button>
        ${canRefresh ? html`<button type="button" class="btn" ?disabled=${this._busy} @click=${() => this._refresh("auto")}
          title=${t("tiles_logo_refresh_hint", { domain: normDomain(this._domain) })}>
          <ha-icon icon="mdi:refresh"></ha-icon>${t("tiles_logo_refresh")}</button>` : nothing}
        ${base?.logo_previous && this._canEdit ? html`<lh-logo-revert-button .hass=${this.hass} .t=${t}
          language=${this.language} .card=${base} ?disabled=${this._busy}
          @card-updated=${this._onReverted}></lh-logo-revert-button>` : nothing}
        ${this._hasLogo ? html`<button type="button" class="btn danger" ?disabled=${this._busy}
          @click=${this._remove}><ha-icon icon="mdi:image-remove"></ha-icon>${t("logo_remove")}</button>` : nothing}
      </div>
      <input id="logo-file" type="file" accept="image/*" @change=${this._onFile} />
      <lh-image-cropper .t=${t} .hass=${this.hass} language=${this.language} .file=${this._cropFile}
        .baseCard=${{ ...(base ?? {}), ...d, name: d.name || "?", logo: base?.logo ?? null } as Card}
        @cropped=${this._onCropped}
        @closed=${() => { this._cropFile = null; }}></lh-image-cropper>
      ${this._pending ? html`<p class="hint">${t("logo_pending_upload")}</p>` : nothing}
      ${online ? html`<p class="hint"><ha-icon icon="mdi:shield-alert-outline"></ha-icon> ${t("logo_privacy")}</p>` : nothing}
      ${this._error ? html`<p class="error-text">${this._error}</p>` : nothing}
      <lh-logo-search .hass=${this.hass} .t=${t} .cardId=${base?.id ?? null} .providers=${this._providers}
        logoDev=${this._logoDev ?? ""} color=${d.color}
        @logo-picked=${this._onPicked} @upload-photo=${() => this.pickPhoto()}
        @logo-dev-guide=${() => { this._guideOpen = true; }}></lh-logo-search>
      <lh-logo-preview-dialog .hass=${this.hass} .t=${t} language=${this.language}
        @card-updated=${this._onPreviewApplied}></lh-logo-preview-dialog>
      <lh-logo-dev-guide .open=${this._guideOpen} .t=${t} state=${this._logoDev ?? "no_key"}
        ?admin=${!!this.hass?.user?.is_admin} @closed=${() => { this._guideOpen = false; }}></lh-logo-dev-guide>
    `;
  }
}

defineElement("lh-logo-editor", LhLogoEditor);

declare global {
  interface HTMLElementTagNameMap { "lh-logo-editor": LhLogoEditor }
}
