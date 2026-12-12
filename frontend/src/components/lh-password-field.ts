import { LitElement, css, html, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import type { Translate } from "../i18n";
import { passwordLevel, type PasswordLevel } from "../password";
import { sharedStyles } from "../styles";
import { defineElement, fireEvent } from "../util";

const LEVEL_LABEL = {
  weak: "password_weak", good: "password_good", great: "password_great",
} as const satisfies Record<PasswordLevel, string>;

/**
 * §21.10 B: new backup password, typed twice, with a weak / good / great meter.
 * Fires `password-changed` {password}: the password when it is good and repeated, else "".
 */
export class LhPasswordField extends LitElement {
  @property({ attribute: false }) t!: Translate;
  @property() label = "";
  /** Text under the fields (default: the password is not saved anywhere). */
  @property() hint = "";
  @state() private _first = "";
  @state() private _second = "";

  static override styles = [sharedStyles, css`
    :host { display: block; }
    .bar { display: flex; gap: 4px; margin: 4px 0 2px; }
    .bar span { flex: 1; height: 5px; border-radius: 3px; background: var(--divider-color); }
    .weak span:nth-child(1) { background: var(--error-color, #db4437); }
    .good span:nth-child(-n+2) { background: var(--warning-color, #ff9800); }
    .great span { background: var(--success-color, #43a047); }
  `];

  clear() {
    this._first = "";
    this._second = "";
  }

  private _changed() {
    const ok = passwordLevel(this._first) !== "weak" && this._first === this._second;
    fireEvent(this, "password-changed", { password: ok ? this._first : "" });
  }

  protected override render() {
    const t = this.t;
    if (!t) return nothing;
    const level = passwordLevel(this._first);
    return html`<div class="field">
        <label for="pw1">${this.label || t("backup_password")}</label>
        <input id="pw1" type="password" autocomplete="new-password" .value=${this._first} aria-describedby="pwl"
          @input=${(e: Event) => { this._first = (e.target as HTMLInputElement).value; this._changed(); }} />
        ${this._first ? html`<div class="bar ${level}" aria-hidden="true"><span></span><span></span><span></span></div>` : nothing}
        <span id="pwl" class=${this._first && level === "weak" ? "error-text" : "hint"} role="status">
          ${this._first ? t(LEVEL_LABEL[level]) : t("password_rule")}</span>
      </div>
      <div class="field">
        <label for="pw2">${t("backup_password_repeat")}</label>
        <input id="pw2" type="password" autocomplete="new-password" .value=${this._second}
          @input=${(e: Event) => { this._second = (e.target as HTMLInputElement).value; this._changed(); }} />
        ${this._second && this._first !== this._second
          ? html`<span class="error-text" role="status">${t("backup_password_mismatch")}</span>` : nothing}
      </div>
      <p class="hint">${this.hint || t("backup_password_hint")}</p>`;
  }
}

defineElement("lh-password-field", LhPasswordField);

declare global {
  interface HTMLElementTagNameMap { "lh-password-field": LhPasswordField }
}
