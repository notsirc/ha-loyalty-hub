import { LitElement, css, html, nothing } from "lit";
import { property } from "lit/decorators.js";
import type { I18nKey, Translate } from "../i18n";
import { sharedStyles } from "../styles";
import { defineElement } from "../util";
import "./lh-dialog";
import { inAndroidApp } from "./lh-helpers";

/** Why "I'm here" failed, or "need_always" = saved, but HA gets no background position. */
export type LocationHelpReason = "no_phone" | "none" | "old" | "imprecise" | "zone_only" | "need_always";

const TEXTS: Record<LocationHelpReason, I18nKey> = {
  no_phone: "here_reason_no_phone", none: "here_reason_none", old: "here_reason_old",
  imprecise: "here_reason_imprecise", zone_only: "here_reason_zone_only", need_always: "here_need_always_text",
};

export type PhoneKind = "android" | "ios" | "other";

/** Phone in use, from the user agent (iPadOS 13+ says "Macintosh" but has touch). */
export function phoneKind(): PhoneKind {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent || "";
  if (/android/i.test(ua)) return "android";
  if (/iphone|ipad|ipod/i.test(ua)) return "ios";
  if (/macintosh/i.test(ua) && typeof navigator !== "undefined" && navigator.maxTouchPoints > 1) return "ios";
  return "other";
}

/**
 * §18.3: "I can't tell where you are": how to turn the location on for the Home Assistant app
 * on the phone in use (both phones on other devices), plus the HTTPS note. Fires `closed`.
 */
export class LhLocationHelp extends LitElement {
  @property({ type: Boolean }) open = false;
  @property({ attribute: false }) t!: Translate;
  @property({ attribute: false }) reason: LocationHelpReason = "none";

  static override styles = [sharedStyles, css`
    p { margin: 0 0 10px; }
    h4 { margin: 12px 0 4px; font-size: 1em; display: flex; align-items: center; gap: 6px; }
    .steps { margin: 0 0 6px; }
  `];

  private _close = () => {
    this.open = false;
    this.dispatchEvent(new CustomEvent("closed"));
  };

  protected override render() {
    const t = this.t;
    if (!t) return nothing;
    const kind = phoneKind();
    const android = html`<h4><ha-icon icon="mdi:android"></ha-icon>Android</h4>
      <p class="steps">${t("here_help_android")}</p>`;
    const ios = html`<h4><ha-icon icon="mdi:apple"></ha-icon>iPhone / iPad</h4>
      <p class="steps">${t("here_help_ios")}</p>`;
    const https = typeof window !== "undefined" && !window.isSecureContext && !inAndroidApp();
    return html`
      <lh-dialog .open=${this.open}
        heading=${t(this.reason === "need_always" ? "here_need_always_title" : "here_no_position_title")}
        close-label=${t("close")} @closed=${this._close}>
        <p>${t(TEXTS[this.reason])}</p>
        ${kind !== "ios" ? android : nothing}
        ${kind !== "android" ? ios : nothing}
        <p class="hint"><ha-icon icon="mdi:battery-heart-outline"></ha-icon> ${t("here_help_battery")}</p>
        ${https ? html`<p class="hint"><ha-icon icon="mdi:lock-open-alert-outline"></ha-icon> ${t("here_help_https")}</p>` : nothing}
        <button slot="actions" class="btn primary" @click=${this._close}>${t("close")}</button>
      </lh-dialog>`;
  }
}

defineElement("lh-location-help", LhLocationHelp);

declare global {
  interface HTMLElementTagNameMap { "lh-location-help": LhLocationHelp }
}
