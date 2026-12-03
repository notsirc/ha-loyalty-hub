import { LitElement, css, html, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import { styleMap } from "lit/directives/style-map.js";
import { previewLogo } from "../api";
import type { I18nKey, Translate } from "../i18n";
import { comVariant, previewDataUrl } from "../logo";
import { sharedStyles } from "../styles";
import type { HomeAssistant, LogoDevState, LogoPreview, LogoProvider } from "../types";
import { defineElement, fireEvent, safeColor } from "../util";
import "./lh-dialog";

const SOURCE_NAME: Record<LogoProvider, I18nKey> = {
  logo_dev: "logo_src_logo_dev",
  logoapi: "logo_src_logoapi",
  website: "logo_src_website",
};

interface Job {
  key: string;
  provider: LogoProvider;
  domain: string;
  /** ".com" variant of the written domain (§17.3). */
  variant: boolean;
  status: "pending" | "ok" | "fail";
  preview?: LogoPreview;
  src?: string;
}

/** Chosen result: `preview_id` is valid 10 min (apply with logo/apply_preview or cards/create). */
export interface LogoPick { preview: LogoPreview; domain: string; src: string }

/**
 * §17.3: logo search on every source at once (unified) or on one source (three-button mode).
 * `search(domain, only?)` opens the dialog and asks the server for previews in parallel
 * (`logo/preview`, also without a card); results appear as they arrive, duplicates (same bytes)
 * hidden. Unified: Logo.dev (only with a ready key, written domain only), shop website, logoapi.sh,
 * then website and logoapi.sh on the ".com" variant. Events: `logo-picked` {LogoPick},
 * `upload-photo` (nothing found → "Upload a photo"), `logo-dev-guide`, `closed`.
 */
export class LhLogoSearch extends LitElement {
  @property({ attribute: false }) hass!: HomeAssistant;
  @property({ attribute: false }) t!: Translate;
  /** Saved card id, null for a new card. */
  @property({ attribute: false }) cardId: string | null = null;
  /** Providers enabled by the admin, in the server order (§15.1). */
  @property({ attribute: false }) providers: LogoProvider[] = [];
  @property() logoDev: LogoDevState | "" = "";
  /** Background of the result tiles (the card color). */
  @property() color = "#185FA5";
  @state() private _open = false;
  @state() private _jobs: Job[] = [];
  @state() private _domain = "";
  @state() private _unified = true;
  private _seq = 0;

  static override styles = [sharedStyles, css`
    :host { display: contents; }
    lh-dialog { --lh-dialog-wide-width: min(96vw, 560px); }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 12px; margin: 4px 0 8px; }
    .res {
      display: flex; flex-direction: column; gap: 6px; padding: 0; border: none; background: none; cursor: pointer; width: 100%;
      font: inherit; color: var(--primary-text-color); text-align: center;
    }
    .res[disabled] { cursor: default; }
    .tile {
      width: 100%; aspect-ratio: 1.586; border-radius: 10px; display: flex; align-items: center; justify-content: center;
      overflow: hidden; box-shadow: 0 0 0 1px var(--divider-color);
    }
    .res:not([disabled]):hover .tile, .res:focus-visible .tile { box-shadow: 0 0 0 3px var(--primary-color); }
    .res:focus-visible { outline: none; }
    .tile img { max-width: 76%; max-height: 76%; object-fit: contain; }
    .tile.wait { background: var(--secondary-background-color, rgba(127, 127, 127, 0.12)); }
    .spin {
      width: 22px; height: 22px; border-radius: 50%; border: 3px solid var(--divider-color);
      border-top-color: var(--primary-color); animation: spin 0.9s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .spin { animation: none; } }
    .src { font-size: 0.82em; color: var(--secondary-text-color); }
    p { margin: 0 0 8px; }
    .link {
      border: none; background: none; padding: 0; color: var(--primary-color); cursor: pointer; font: inherit;
      text-decoration: underline; text-align: left;
    }
  `];

  /** Opens the dialog and starts the searches. `only` = one source, written domain only. */
  search(domain: string, only?: LogoProvider): void {
    const seq = ++this._seq;
    const d = domain.trim().toLowerCase();
    this._domain = d;
    this._unified = !only;
    const jobs: Omit<Job, "status">[] = [];
    const add = (provider: LogoProvider, dom: string, variant: boolean) => {
      if (this.providers.includes(provider)) jobs.push({ key: `${provider}:${dom}`, provider, domain: dom, variant });
    };
    if (only) {
      add(only, d, false);
    } else {
      if (this.logoDev === "ready") add("logo_dev", d, false);
      add("website", d, false);
      add("logoapi", d, false);
      const com = comVariant(d);
      if (com && com !== d) {
        add("website", com, true);
        add("logoapi", com, true);
      }
    }
    this._jobs = jobs.map((j) => ({ ...j, status: "pending" }));
    this._open = true;
    for (const job of jobs) {
      previewLogo(this.hass, this.cardId, job.provider, job.domain).then((preview) => {
        if (seq === this._seq) this._finish(job.key, { status: "ok", preview, src: previewDataUrl(preview.mime, preview.data_base64) });
      }, () => {
        if (seq === this._seq) this._finish(job.key, { status: "fail" });
      });
    }
  }

  private _finish(key: string, patch: Partial<Job>) {
    this._jobs = this._jobs.map((j) => (j.key === key ? { ...j, ...patch } : j));
  }

  private _close() {
    this._seq++;
    this._open = false;
    this.dispatchEvent(new CustomEvent("closed"));
  }

  private _pick(job: Job) {
    if (!job.preview || !job.src) return;
    fireEvent(this, "logo-picked", { preview: job.preview, domain: job.domain, src: job.src } as LogoPick);
    this._close();
  }

  /** Results to show: pending ones, and ok ones whose bytes were not shown already (job order). */
  private _visible(): Job[] {
    const seen = new Set<string>();
    const out: Job[] = [];
    for (const j of this._jobs) {
      if (j.status === "fail") continue;
      if (j.status === "ok") {
        const bytes = j.preview?.data_base64 ?? "";
        if (seen.has(bytes)) continue;
        seen.add(bytes);
      }
      out.push(j);
    }
    return out;
  }

  protected override render() {
    const t = this.t;
    if (!t) return nothing;
    const visible = this._visible();
    const done = this._jobs.every((j) => j.status !== "pending");
    const none = done && !visible.length;
    const bg = safeColor(this.color);
    return html`<lh-dialog wide .open=${this._open} heading=${t("logo_search_title")} close-label=${t("close")}
      @closed=${this._close}>
      <p class="hint">${t("logo_search_for", { domain: this._domain })}</p>
      ${!this._jobs.length ? html`<p>${t("logo_search_no_source")}</p>` : nothing}
      ${visible.length ? html`<div class="grid" role="list">
        ${visible.map((j) => {
          const name = t(SOURCE_NAME[j.provider]);
          const label = j.variant ? t("logo_search_com_variant", { source: name }) : name;
          return html`<div role="listitem"><button type="button" class="res" ?disabled=${j.status !== "ok"}
            aria-label=${j.status === "ok" ? t("logo_search_use", { source: label }) : t("logo_search_searching")}
            @click=${() => this._pick(j)}>
            ${j.status === "ok"
              ? html`<span class="tile" style=${styleMap({ background: bg })}><img src=${j.src!} alt="" /></span>`
              : html`<span class="tile wait" role="status"><span class="spin"></span></span>`}
            <span class="src">${j.status === "ok" ? label : t("logo_search_searching")}</span>
          </button></div>`;
        })}
      </div>` : nothing}
      ${none && this._jobs.length ? html`<p>${t("logo_search_none")}</p>` : nothing}
      ${this._unified && this.logoDev !== "ready" ? html`<p class="hint">
        <button type="button" class="link" @click=${() => fireEvent(this, "logo-dev-guide")}>
          ${t("logo_search_better_with_key")}</button></p>` : nothing}
      ${none ? html`<button slot="actions" class="btn" @click=${() => { this._close(); fireEvent(this, "upload-photo"); }}>
        <ha-icon icon="mdi:camera"></ha-icon>${t("logo_upload")}</button>` : nothing}
      <button slot="actions" class="btn" @click=${this._close}>${t("close")}</button>
    </lh-dialog>`;
  }
}

defineElement("lh-logo-search", LhLogoSearch);

declare global {
  interface HTMLElementTagNameMap { "lh-logo-search": LhLogoSearch }
}
