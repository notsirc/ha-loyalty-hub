import { LitElement, css, html, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import { createBackupFolder, listBackupFolders } from "../api";
import type { Translate } from "../i18n";
import { sharedStyles } from "../styles";
import type { BackupFolders, BackupRoot, HomeAssistant } from "../types";
import { defineElement } from "../util";
import { backupErrorText } from "./lh-helpers";
import "./lh-dialog";

const ROOT_ICON: Record<BackupRoot, string> = {
  ha: "mdi:home-assistant", share: "mdi:folder-network-outline", media: "mdi:folder-play-outline",
};

const rootName = (root: BackupRoot, t: Translate) =>
  root === "ha" ? t("folder_root_ha") : root === "share" ? "Share" : "Media";

/** "Share › nas › cards" */
export const folderLabel = (root: BackupRoot, path: string, t: Translate) =>
  [rootName(root, t), ...path.split("/").filter(Boolean)].join(" › ");

/**
 * §21.10 C: small folder browser for the automatic backup (admins). Only folder names, inside the
 * three places the server allows. Events (not bubbling): `picked` {root, path}, `closed`.
 */
export class LhFolderDialog extends LitElement {
  @property({ attribute: false }) hass!: HomeAssistant;
  @property({ attribute: false }) t!: Translate;
  @property({ type: Boolean }) open = false;
  @property() root: BackupRoot = "ha";
  @property() path = "";
  @state() private _view: BackupFolders | null = null;
  @state() private _busy = false;
  @state() private _error = "";
  @state() private _naming = false;
  @state() private _name = "";
  private _run = 0;

  static override styles = [sharedStyles, css`
    :host { display: contents; }
    .roots { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 8px; }
    .roots .btn[aria-pressed="true"] { background: var(--primary-color); color: var(--text-primary-color, #fff); }
    .where { margin: 8px 0; font-weight: 500; overflow-wrap: anywhere; }
    ul { list-style: none; margin: 0 0 8px; padding: 0; border: 1px solid var(--divider-color); border-radius: 8px;
      max-height: 38vh; overflow: auto; }
    li + li { border-top: 1px solid var(--divider-color); }
    li button { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 44px; padding: 6px 12px;
      border: none; background: transparent; color: inherit; font: inherit; text-align: start; cursor: pointer;
      overflow-wrap: anywhere; }
    li button:focus-visible { outline: 2px solid var(--primary-color); outline-offset: -2px; }
    li ha-icon { color: var(--primary-color); flex: none; }
    .empty { padding: 12px; }
  `];

  protected override updated(changed: Map<string, unknown>): void {
    if (changed.has("open") && this.open) {
      this._view = null;
      this._load(this.root, this.path, true);
    }
  }

  private async _call(action: () => Promise<BackupFolders>): Promise<boolean> {
    const run = ++this._run;
    this._busy = true;
    this._error = "";
    try {
      const view = await action();
      if (run === this._run) this._view = view;
      return true;
    } catch (err) {
      if (run === this._run) this._error = backupErrorText(err, this.t);
      return false;
    } finally {
      if (run === this._run) this._busy = false;
    }
  }

  /** `first`: the saved folder may be gone (share not connected): then start from Home Assistant. */
  private async _load(root: BackupRoot, path: string, first = false) {
    this._naming = false;
    const ok = await this._call(() => listBackupFolders(this.hass, root, path));
    if (!ok && first && (root !== "ha" || path)) {
      const text = this._error;
      if (await this._call(() => listBackupFolders(this.hass, "ha", ""))) this._error = text;
    }
  }

  private async _create() {
    const v = this._view;
    const name = this._name.trim();
    if (!v || !name || this._busy) return;
    if (await this._call(() => createBackupFolder(this.hass, v.root, v.path, name))) {
      this._naming = false;
      this._name = "";
    }
  }

  private _close = () => { this.dispatchEvent(new CustomEvent("closed")); };

  private _pick = () => {
    const v = this._view;
    if (v) this.dispatchEvent(new CustomEvent("picked", { detail: { root: v.root, path: v.path } }));
  };

  protected override render() {
    const t = this.t;
    if (!t) return nothing;
    const v = this._view;
    return html`<lh-dialog .open=${this.open} heading=${t("folder_title")} close-label=${t("close")} @closed=${this._close}>
      ${v ? html`<div class="roots">${v.roots.map((r) => html`<button class="btn" aria-pressed=${r.id === v.root}
          ?disabled=${this._busy || !r.available} @click=${() => this._load(r.id, "")}>
          <ha-icon icon=${ROOT_ICON[r.id]}></ha-icon>${rootName(r.id, t)}</button>`)}</div>
        <p class="hint">${t(v.root === "ha" ? "folder_hint_ha" : "folder_hint_network")}</p>
        <p class="where">${folderLabel(v.root, v.path, t)}</p>
        <ul>
          ${v.parent !== null ? html`<li><button ?disabled=${this._busy} @click=${() => this._load(v.root, v.parent!)}>
            <ha-icon icon="mdi:arrow-up"></ha-icon>${t("folder_up")}</button></li>` : nothing}
          ${v.folders.map((name) => html`<li><button ?disabled=${this._busy}
            @click=${() => this._load(v.root, v.path ? `${v.path}/${name}` : name)}>
            <ha-icon icon="mdi:folder"></ha-icon>${name}</button></li>`)}
          ${v.folders.length ? nothing : html`<li class="muted empty">${t("folder_empty")}</li>`}
        </ul>
        ${v.writable ? nothing : html`<p class="error-text">${t("folder_read_only")}</p>`}
        ${this._naming ? html`<div class="field">
            <label for="fname">${t("folder_new_name")}</label>
            <input id="fname" type="text" maxlength="64" .value=${this._name}
              @input=${(e: Event) => { this._name = (e.target as HTMLInputElement).value; }}
              @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") this._create(); }} />
          </div>
          <div class="row">
            <button class="btn primary" ?disabled=${this._busy || !this._name.trim()} @click=${this._create}>${t("folder_create")}</button>
            <button class="btn" @click=${() => { this._naming = false; }}>${t("cancel")}</button>
          </div>`
        : html`<button class="btn" ?disabled=${this._busy || !v.writable} @click=${() => { this._naming = true; }}>
            <ha-icon icon="mdi:folder-plus-outline"></ha-icon>${t("folder_new")}</button>`}`
      : this._busy ? html`<p class="muted">${t("loading")}</p>` : nothing}
      ${this._error ? html`<p class="error-text" role="alert">${this._error}</p>` : nothing}
      <button slot="actions" class="btn" @click=${this._close}>${t("cancel")}</button>
      <button slot="actions" class="btn primary" ?disabled=${this._busy || !v?.writable} @click=${this._pick}>
        ${t("folder_use")}</button>
    </lh-dialog>`;
  }
}

defineElement("lh-folder-dialog", LhFolderDialog);

declare global {
  interface HTMLElementTagNameMap { "lh-folder-dialog": LhFolderDialog }
}
