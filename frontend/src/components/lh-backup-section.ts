import { LitElement, css, html, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import { createBackup, restoreBackup, uploadFile } from "../api";
import type { Translate } from "../i18n";
import { sharedStyles } from "../styles";
import type { Card, HomeAssistant, LoyaltySettings, RestoreResult } from "../types";
import { base64ToBlob, defineElement, downloadBlob, fileToBase64, fireEvent } from "../util";
import "./lh-auto-backup";
import { backupErrorText, errorCode } from "./lh-helpers";
import "./lh-password-field";

/** §21.5: same limit as the server (25 MB). */
const MAX_BACKUP_BYTES = 25 * 1024 * 1024;

interface Pending { uploadId: string; encrypted: boolean; preview: RestoreResult }

/** "LHB1" at the start of the file = backup with a password. */
async function isEncrypted(file: Blob): Promise<boolean> {
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  return String.fromCharCode(...head) === "LHB1";
}

/**
 * §21.5: full Loyalty Hub backup (create with or without a password, restore with a preview).
 * Events: `cards-imported` after a restore, `prefs-restored`, `show-toast` {message}.
 */
export class LhBackupSection extends LitElement {
  @property({ attribute: false }) hass!: HomeAssistant;
  @property({ attribute: false }) t!: Translate;
  @property({ attribute: false }) settings: LoyaltySettings | null = null;
  @property() language = "en";
  /** Cards the user sees: an admin backup with cards of others needs a password (§21.10 B). */
  @property({ attribute: false }) cards: Card[] = [];
  /** The server asked for a password (the list here was not up to date). */
  @state() private _forced = false;
  @state() private _usePassword = false;
  @state() private _password = "";
  @state() private _withPrefs = true;
  @state() private _busy = false;
  @state() private _error = "";
  @state() private _createError = "";
  @state() private _file: File | null = null;
  @state() private _restorePassword = "";
  @state() private _needPassword = false;
  @state() private _restorePrefs = false;
  @state() private _pending: Pending | null = null;
  @state() private _done: RestoreResult | null = null;

  static override styles = [sharedStyles, css`
    :host { display: block; }
    input[type="file"] { display: none; }
    .warn { color: var(--primary-text-color); }
    .warn ha-icon { color: var(--warning-color, #ff9800); }
    h3 { font-size: 1em; font-weight: 500; margin: 10px 0 6px; }
    .sub { padding: 4px 0 12px; }
    .sub + .sub { border-top: 1px solid var(--divider-color); }
    .hint { margin: 2px 0 8px; line-height: 1.4; }
    .preview { margin: 8px 0; padding: 8px 12px; border-radius: 8px; background: var(--secondary-background-color); }
    .preview p { margin: 4px 0; }
    .errors { margin: 4px 0 0; padding-left: 20px; max-height: 160px; overflow: auto; font-size: 0.9em; }
  `];

  private get _isAdmin(): boolean {
    return !!this.hass?.user?.is_admin;
  }

  private get _required(): boolean {
    const me = this.hass?.user?.id;
    return this._isAdmin && (this._forced || (this.cards ?? []).some((c) => c.owner_id !== me));
  }

  private async _create() {
    const usePassword = this._required || this._usePassword;
    if (usePassword && !this._password) return;
    this._busy = true;
    this._createError = "";
    try {
      const res = await createBackup(this.hass, this._isAdmin ? "admin" : "user",
        usePassword ? this._password : null, this._withPrefs);
      downloadBlob(base64ToBlob(res.data_base64, res.mime), res.filename);
      fireEvent(this, "show-toast", { message: this.t("backup_created", { count: res.cards }) });
    } catch (err) {
      if (errorCode(err) === "password_required") this._forced = true;
      this._createError = backupErrorText(err, this.t);
    } finally {
      this._busy = false;
    }
  }

  private async _onFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    this._pending = null;
    this._done = null;
    this._error = "";
    if (!file) return;
    if (file.size > MAX_BACKUP_BYTES) {
      this._error = this.t("error_generic", { msg: "> 25 MB" });
      return;
    }
    this._file = file;
    this._restorePassword = "";
    this._needPassword = await isEncrypted(file).catch(() => false);
    if (!this._needPassword) await this._preview();
  }

  /** Sends the file in pieces, then a dry run: "N new, M already present, K with errors". */
  private async _preview() {
    if (!this._file) return;
    this._busy = true;
    this._error = "";
    try {
      const uploadId = await uploadFile(this.hass, await fileToBase64(this._file));
      const preview = await restoreBackup(this.hass, uploadId,
        { password: this._restorePassword, dryRun: true, includePrefs: this._restorePrefs });
      this._pending = { uploadId, encrypted: this._needPassword, preview };
    } catch (err) {
      this._error = backupErrorText(err, this.t);
    } finally {
      this._busy = false;
    }
  }

  private async _confirm() {
    const p = this._pending;
    if (!p) return;
    this._busy = true;
    this._error = "";
    try {
      this._done = await restoreBackup(this.hass, p.uploadId,
        { password: this._restorePassword, dryRun: false, includePrefs: this._restorePrefs });
      this._pending = null;
      this._file = null;
      if (this._done.new) fireEvent(this, "cards-imported");
      if (this._done.prefs) fireEvent(this, "prefs-restored");
    } catch (err) {
      this._error = backupErrorText(err, this.t);
    } finally {
      this._busy = false;
    }
  }

  private _cancel() {
    this._pending = null;
    this._file = null;
    this._needPassword = false;
  }

  private _renderCounts(r: RestoreResult, done: boolean) {
    const t = this.t;
    return html`<div class="preview" role="status">
      <p><ha-icon icon="mdi:check-circle-outline"></ha-icon>
        ${t(done ? "backup_restored" : "preview_counts", { new: r.new, existing: r.existing, errors: r.errors.length })}</p>
      ${r.owners_missing ? html`<p>${t("backup_owners_missing", { count: r.owners_missing })}</p>` : nothing}
      ${r.logos_skipped_limit ? html`<p class="error-text">
        ${t("import_logos_skipped_limit", { count: r.logos_skipped_limit })}</p>` : nothing}
      ${r.errors.length ? html`<ul class="errors error-text">${r.errors.map((e) => html`<li>${e}</li>`)}</ul>` : nothing}
    </div>`;
  }

  protected override render() {
    const t = this.t;
    if (!t) return nothing;
    const full = !!this.settings?.admin_full_access;
    const required = this._required;
    const usePassword = required || this._usePassword;
    return html`<div class="sub">
      <h3>${t("backup_full")}</h3>
      <p class="hint">${t("backup_purpose")}</p>
      <p class="hint">${this._isAdmin
        ? t("backup_contents_admin", { state: t(full ? "backup_state_on" : "backup_state_off") })
        : t("backup_contents_user")}</p>
      <label class="check"><input type="checkbox" .checked=${this._withPrefs}
        @change=${(e: Event) => { this._withPrefs = (e.target as HTMLInputElement).checked; }} />
        ${t("backup_include_prefs")}</label>
      ${required ? html`<p class="hint warn"><ha-icon icon="mdi:lock-outline"></ha-icon> ${t("backup_password_required")}</p>`
      : html`<label class="check"><input type="checkbox" .checked=${this._usePassword}
        @change=${(e: Event) => {
          this._usePassword = (e.target as HTMLInputElement).checked;
          this._password = "";
        }} />${t("backup_use_password")}</label>`}
      ${usePassword ? html`<lh-password-field .t=${t}
          @password-changed=${(e: CustomEvent<{ password: string }>) => { this._password = e.detail.password; }}></lh-password-field>`
      : html`<p class="hint warn"><ha-icon icon="mdi:alert-outline"></ha-icon> ${t("backup_plain_warning")}</p>`}
      <button class="btn primary" ?disabled=${this._busy || (usePassword && !this._password)} @click=${this._create}>
        <ha-icon icon="mdi:download"></ha-icon>${t("backup_download_now")}</button>
      ${this._createError ? html`<p class="error-text" role="alert">${this._createError}</p>` : nothing}
      ${this._isAdmin ? html`<lh-auto-backup .hass=${this.hass} .t=${t} language=${this.language}></lh-auto-backup>` : nothing}
    </div>
    <div class="sub">
      <h3>${t("backup_restore")}</h3>
      <p class="hint">${t("backup_restore_hint")}</p>
      <label class="check"><input type="checkbox" .checked=${this._restorePrefs} ?disabled=${!!this._pending}
        @change=${(e: Event) => { this._restorePrefs = (e.target as HTMLInputElement).checked; }} />
        ${t("backup_restore_prefs")}</label>
      ${this._pending ? nothing : html`<button class="btn" ?disabled=${this._busy}
        @click=${() => (this.renderRoot.querySelector("#bfile") as HTMLInputElement | null)?.click()}>
        <ha-icon icon="mdi:file-restore"></ha-icon>${t("backup_choose")}</button>`}
      <input id="bfile" type="file" accept=".zip,.lhbackup,application/zip,application/octet-stream"
        @change=${this._onFile} />
      ${this._needPassword && !this._pending && this._file ? html`<div class="field">
          <label for="rpw">${t("backup_password_of_file")}</label>
          <input id="rpw" type="password" autocomplete="current-password" .value=${this._restorePassword}
            @input=${(e: Event) => { this._restorePassword = (e.target as HTMLInputElement).value; }}
            @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") this._preview(); }} />
        </div>
        <div class="row">
          <button class="btn primary" ?disabled=${this._busy || !this._restorePassword} @click=${this._preview}>
            ${t("backup_open")}</button>
          <button class="btn" ?disabled=${this._busy} @click=${this._cancel}>${t("cancel")}</button>
        </div>` : nothing}
      ${this._pending ? html`${this._renderCounts(this._pending.preview, false)}
        <div class="row">
          <button class="btn primary" ?disabled=${this._busy || !this._pending.preview.new && !this._pending.preview.prefs}
            @click=${this._confirm}><ha-icon icon="mdi:backup-restore"></ha-icon>${t("backup_restore_confirm")}</button>
          <button class="btn" ?disabled=${this._busy} @click=${this._cancel}>${t("cancel")}</button>
        </div>` : nothing}
      ${this._done ? this._renderCounts(this._done, true) : nothing}
      ${this._busy ? html`<p class="muted">${t("loading")}</p>` : nothing}
      ${this._error ? html`<p class="error-text">${this._error}</p>` : nothing}
    </div>`;
  }
}

defineElement("lh-backup-section", LhBackupSection);

declare global {
  interface HTMLElementTagNameMap { "lh-backup-section": LhBackupSection }
}
