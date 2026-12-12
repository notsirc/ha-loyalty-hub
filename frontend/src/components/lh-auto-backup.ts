import { LitElement, css, html, nothing } from "lit";
import { property, query, state } from "lit/decorators.js";
import { getAutoBackup, runAutoBackup, setAutoBackup } from "../api";
import type { Translate } from "../i18n";
import { sharedStyles } from "../styles";
import type { AutoBackupSettings, HomeAssistant } from "../types";
import { defineElement, fireEvent, formatDate } from "../util";
import { folderLabel } from "./lh-folder-dialog";
import "./lh-folder-dialog";
import { backupErrorText } from "./lh-helpers";
import type { LhPasswordField } from "./lh-password-field";
import "./lh-password-field";

const FREQUENCIES = ["off", "daily", "weekly"] as const;
const MAX_KEEP = 20;

/** §21.10 A: automatic backup of Loyalty Hub (admins), always with a password. Fires `show-toast`. */
export class LhAutoBackup extends LitElement {
  @property({ attribute: false }) hass!: HomeAssistant;
  @property({ attribute: false }) t!: Translate;
  @property() language = "en";
  /** Saved on the server. */
  @state() private _saved: AutoBackupSettings | null = null;
  /** Being edited. */
  @state() private _draft: AutoBackupSettings | null = null;
  @state() private _password = "";
  /** Password fields open although one is already saved. */
  @state() private _changing = false;
  @state() private _folderOpen = false;
  @state() private _busy = false;
  @state() private _error = "";
  @query("lh-password-field") private _field?: LhPasswordField;

  static override styles = [sharedStyles, css`
    :host { display: block; }
    .hint { margin: 2px 0 8px; line-height: 1.4; }
    h4 { font-size: 0.95em; font-weight: 500; margin: 20px 0 4px; }
    .folder { display: flex; align-items: center; gap: 8px; overflow-wrap: anywhere; margin: 0 0 6px; }
    .folder ha-icon { color: var(--primary-color); flex: none; }
    .keep { max-width: 200px; }
    .row { margin-top: 8px; }
    .failed {
      display: flex; align-items: flex-start; gap: 8px; margin: 4px 0 8px; padding: 8px 10px;
      border-radius: 8px; color: var(--error-color, #db4437); line-height: 1.4;
      background: color-mix(in srgb, var(--error-color, #db4437) 10%, transparent);
    }
    .failed ha-icon { flex: none; }
  `];

  override connectedCallback(): void {
    super.connectedCallback();
    getAutoBackup(this.hass).then((s) => this._take(s), (err) => { this._error = backupErrorText(err, this.t); });
  }

  private _take(s: AutoBackupSettings) {
    this._saved = s;
    // §21.12 C: the settings page shows a dot on the closed Backup group.
    fireEvent(this, "auto-backup-status", { failed: !!s.failed_at });
    this._draft = { ...s };
    this._password = "";
    this._changing = false;
    this._field?.clear();
  }

  private _edit(changes: Partial<AutoBackupSettings>) {
    if (this._draft) this._draft = { ...this._draft, ...changes };
  }

  private get _dirty(): boolean {
    const a = this._saved;
    const b = this._draft;
    return !!a && !!b && (!!this._password || a.frequency !== b.frequency || a.keep !== b.keep
      || a.root !== b.root || a.path !== b.path);
  }

  private get _keepOk(): boolean {
    const n = this._draft?.keep ?? 0;
    return Number.isInteger(n) && n >= 1 && n <= MAX_KEEP;
  }

  private async _do(action: () => Promise<AutoBackupSettings>, done: (s: AutoBackupSettings) => string) {
    this._busy = true;
    this._error = "";
    try {
      const s = await action();
      this._take(s);
      fireEvent(this, "show-toast", { message: done(s) });
    } catch (err) {
      this._error = backupErrorText(err, this.t);
    } finally {
      this._busy = false;
    }
  }

  private _save() {
    const { frequency, keep, root, path } = this._draft!;
    const password = this._password;
    return this._do(
      () => setAutoBackup(this.hass, { frequency, keep, root, path, ...(password ? { password } : {}) }),
      () => this.t("auto_saved"));
  }

  protected override render() {
    const t = this.t;
    const d = this._draft;
    const s = this._saved;
    if (!t) return nothing;
    if (!d || !s) {
      return this._error ? html`<p class="error-text">${this._error}</p>` : html`<p class="muted">${t("loading")}</p>`;
    }
    const asking = !s.has_password || this._changing;
    const ready = s.has_password || !!this._password;
    return html`<h4>${t("auto_title")}</h4>
      <p class="hint">${t("auto_hint")}</p>
      ${s.failed_at ? html`<p class="failed" role="alert"><ha-icon icon="mdi:alert-circle-outline"></ha-icon>
        <span>${t("auto_failed", { date: formatDate(s.failed_at, this.language, true),
          reason: t(`auto_reason_${s.failed_reason ?? "other"}`) })}</span></p>` : nothing}
      <div class="field">
        <label for="freq">${t("auto_frequency")}</label>
        <select id="freq" .value=${d.frequency} @change=${(e: Event) => this._edit({
          frequency: (e.target as HTMLSelectElement).value as AutoBackupSettings["frequency"] })}>
          ${FREQUENCIES.map((f) => html`<option value=${f} ?selected=${d.frequency === f}>${t(`auto_${f}`)}</option>`)}
        </select>
      </div>
      <div class="field keep ${this._keepOk ? "" : "invalid"}">
        <label for="keep">${t("auto_keep")}</label>
        <input id="keep" type="number" min="1" max=${MAX_KEEP} step="1" .value=${String(d.keep)}
          @input=${(e: Event) => this._edit({ keep: Number((e.target as HTMLInputElement).value) })} />
      </div>
      <div class="field">
        <span class="label">${t("auto_folder")}</span>
        <p class="folder"><ha-icon icon="mdi:folder"></ha-icon><span>${folderLabel(d.root, d.path, t)}</span></p>
        <div><button class="btn" ?disabled=${this._busy} @click=${() => { this._folderOpen = true; }}>
          <ha-icon icon="mdi:folder-open-outline"></ha-icon>${t("auto_choose_folder")}</button></div>
      </div>
      ${asking ? html`<lh-password-field .t=${t} label=${t("auto_password")} hint=${t("auto_password_hint")}
          @password-changed=${(e: CustomEvent<{ password: string }>) => {
            e.stopPropagation();
            this._password = e.detail.password;
          }}></lh-password-field>`
        : html`<p class="folder"><ha-icon icon="mdi:lock-check-outline"></ha-icon><span>${t("auto_password_saved")}</span></p>
          <div class="row">
            <button class="btn" ?disabled=${this._busy} @click=${() => { this._changing = true; }}>
              ${t("auto_password_change")}</button>
            ${s.frequency === "off" ? html`<button class="btn" ?disabled=${this._busy || this._dirty}
              @click=${() => this._do(() => setAutoBackup(this.hass, { clear_password: true }), () => t("auto_saved"))}>
              ${t("auto_password_clear")}</button>` : nothing}
          </div>`}
      ${d.frequency !== "off" && !ready ? html`<p class="error-text">${t("auto_password_needed")}</p>` : nothing}
      <div class="row">
        <button class="btn primary"
          ?disabled=${this._busy || !this._dirty || !this._keepOk || (d.frequency !== "off" && !ready)}
          @click=${this._save}><ha-icon icon="mdi:content-save-outline"></ha-icon>${t("auto_save")}</button>
        <button class="btn" ?disabled=${this._busy || this._dirty || !s.has_password}
          @click=${() => this._do(() => runAutoBackup(this.hass), (r) => t("auto_run_done", { file: r.last_file ?? "" }))}>
          <ha-icon icon="mdi:folder-arrow-down-outline"></ha-icon>${t("auto_run")}</button>
      </div>
      ${s.last_at && s.last_file ? html`<p class="hint">${t("auto_last",
        { date: formatDate(s.last_at, this.language, true), file: s.last_file })}</p>` : nothing}
      ${this._busy ? html`<p class="muted">${t("loading")}</p>` : nothing}
      ${this._error ? html`<p class="error-text" role="alert">${this._error}</p>` : nothing}
      <lh-folder-dialog .hass=${this.hass} .t=${t} .open=${this._folderOpen} .root=${d.root} .path=${d.path}
        @closed=${() => { this._folderOpen = false; }}
        @picked=${(e: CustomEvent<Pick<AutoBackupSettings, "root" | "path">>) => {
          this._edit(e.detail);
          this._folderOpen = false;
        }}></lh-folder-dialog>`;
  }
}

defineElement("lh-auto-backup", LhAutoBackup);

declare global {
  interface HTMLElementTagNameMap { "lh-auto-backup": LhAutoBackup }
}
