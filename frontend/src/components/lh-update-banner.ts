import { LitElement, css, html, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import type { Translate } from "../i18n";
import { sharedStyles } from "../styles";
import type { HomeAssistant } from "../types";
import { defineElement, fireEvent, navigate } from "../util";

const DISMISS_KEY = "loyalty_hub:update_dismissed";

/** §21.4: version offered by the HACS update entity of Loyalty Hub, or null (no update, or not an admin). */
export function availableUpdate(hass: HomeAssistant | undefined): string | null {
  if (!hass?.user?.is_admin) return null;
  for (const [id, st] of Object.entries(hass.states ?? {})) {
    if (!id.startsWith("update.") || st.state !== "on") continue;
    const a = st.attributes as { title?: unknown; latest_version?: unknown };
    if (a.title === "Loyalty Hub") return typeof a.latest_version === "string" ? a.latest_version : "";
  }
  return null;
}

function dismissedVersion(): string | null {
  try {
    return localStorage.getItem(DISMISS_KEY);
  } catch {
    return null;
  }
}

/**
 * §21.4: "Loyalty Hub X is available. Make a full backup first", only for admins.
 * "Loyalty Hub backup" fires `update-backup`; "Home Assistant backup" opens /config/backup;
 * "Close" hides it for that version (local preference of the browser). No external request.
 */
export class LhUpdateBanner extends LitElement {
  @property({ attribute: false }) hass!: HomeAssistant;
  @property({ attribute: false }) t!: Translate;
  @state() private _dismissed = dismissedVersion();

  static override styles = [sharedStyles, css`
    :host { display: block; }
    .banner {
      display: flex; gap: 10px; align-items: flex-start; margin: 0 0 12px; padding: 10px 12px;
      border-radius: 10px; border: 1px solid var(--warning-color, #ff9800); background: var(--card-background-color);
    }
    .banner > ha-icon { color: var(--warning-color, #ff9800); flex: none; margin-top: 2px; }
    .body { flex: 1; min-width: 0; }
    p { margin: 0 0 8px; }
    .buttons { display: flex; flex-wrap: wrap; gap: 8px; }
  `];

  private _close(version: string) {
    try {
      localStorage.setItem(DISMISS_KEY, version);
    } catch {
      /* private mode: hidden until reload */
    }
    this._dismissed = version;
  }

  protected override render() {
    const t = this.t;
    const version = availableUpdate(this.hass);
    if (!t || version === null || version === this._dismissed) return nothing;
    return html`<div class="banner" role="status">
      <ha-icon icon="mdi:package-up"></ha-icon>
      <div class="body">
        <p>${t("update_available", { version })}</p>
        <div class="buttons">
          <button class="btn primary" @click=${() => fireEvent(this, "update-backup")}>
            <ha-icon icon="mdi:content-save-outline"></ha-icon>${t("update_backup_lh")}</button>
          <button class="btn" @click=${() => navigate("/config/backup")}>
            <ha-icon icon="mdi:backup-restore"></ha-icon>${t("update_backup_ha")}</button>
          <button class="btn" @click=${() => this._close(version)}>${t("close")}</button>
        </div>
      </div>
    </div>`;
  }
}

defineElement("lh-update-banner", LhUpdateBanner);

declare global {
  interface HTMLElementTagNameMap { "lh-update-banner": LhUpdateBanner }
}
