import { css, html, LitElement } from 'lit';
import { live } from 'lit/directives/live.js';
import '@m3e/web/button';
import '@m3e/web/callout';
import '@m3e/web/icon-button';
import '@m3e/web/segmented-button';
import type { M3eButtonSegmentElement } from '@m3e/web/segmented-button';
import '@m3e/web/switch';
import { M3eSnackbar } from '@m3e/web/snackbar';
import type { M3eSwitchElement } from '@m3e/web/switch';
import type { AuraConfig, DeepPartial, OfflineSnapshotManifest, PanelConfigDTO, SidecarStatusResponse } from '../../types';
import type { AccountVaultSnapshot, AuraWebDataClient, RuntimeMode } from '../data-client';
import '../ui/tooltip';

const SEED_PRESETS = [
  { hex: '#D97757', label: 'Claude Terracotta' },
  { hex: '#6750A4', label: 'Material Violet' },
  { hex: '#006A6A', label: 'Teal Slate' },
  { hex: '#8D6E63', label: 'Vintage Espresso' },
  { hex: '#2563EB', label: 'Cobalt Blue' }
];

export class AuraPreferencesViewElement extends LitElement {
  static properties = {
    client: { type: Object },
    mode: { type: String },
    seedColor: { type: String },
    scheme: { type: String },
    config: { type: Object, state: true },
    readOnly: { type: Boolean, state: true },
    fonts: { type: Array, state: true },
    vault: { type: Object, state: true },
    status: { type: Object, state: true },
    manifest: { type: Object, state: true },
    offlinePath: { type: String, state: true },
    exporting: { type: Boolean, state: true }
  };

  static styles = css`
    :host {
      display: block;
    }
    *,
    *::before,
    *::after {
      box-sizing: border-box;
    }
    .swatch:focus-visible {
      outline: 2px solid var(--md-sys-color-primary, #9b4528);
      outline-offset: 2px;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(340px, 1fr));
      gap: 18px;
    }
    .card {
      background: var(--md-sys-color-surface-container-low);
      border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 28%, transparent);
      border-radius: var(--aura-shape-xl, 28px);
      padding: 20px 24px;
      display: flex;
      flex-direction: column;
      gap: 14px;
      min-width: 0;
    }
    .card-title {
      font-size: 16px;
      font-weight: 700;
      margin: 0;
      color: var(--md-sys-color-on-surface);
    }
    .card-sub {
      font-size: 12px;
      color: var(--md-sys-color-on-surface-variant);
      margin-top: -8px;
    }
    .row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 16px;
      padding: 11px 14px;
      border-radius: 16px;
      background: var(--md-sys-color-surface-container);
      flex-wrap: wrap;
    }
    .row-meta {
      flex: 1 1 200px;
      min-width: 0;
    }
    .row-label {
      font-size: 13.5px;
      font-weight: 600;
      color: var(--md-sys-color-on-surface);
    }
    .row-desc {
      font-size: 11.5px;
      color: var(--md-sys-color-on-surface-variant);
      margin-top: 2px;
    }
    .select-wrap {
      position: relative;
      display: inline-flex;
      align-items: center;
      max-width: 240px;
    }
    .select-wrap select {
      appearance: none;
      background: var(--md-sys-color-surface-container-highest);
      color: var(--md-sys-color-on-surface);
      border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 35%, transparent);
      border-radius: 9999px;
      padding: 8px 34px 8px 14px;
      font: inherit;
      font-size: 12.5px;
      font-weight: 500;
      cursor: pointer;
      width: 100%;
    }
    @supports (appearance: base-select) {
      .select-wrap select,
      .select-wrap select::picker(select) {
        appearance: base-select;
      }
      .select-wrap select {
        display: inline-flex;
        align-items: center;
      }
      .select-wrap select::picker-icon {
        display: none;
      }
      .select-wrap select::picker(select) {
        background: var(--md-sys-color-surface-container-high);
        color: var(--md-sys-color-on-surface);
        border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 40%, transparent);
        border-radius: var(--aura-shape-md, 16px);
        padding: 0.375rem;
        margin-block-start: 0.25rem;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.22);
      }
      .select-wrap select option {
        padding: 0.4375rem 0.625rem;
        border-radius: 10px;
        font-size: 12.5px;
        cursor: pointer;
      }
      .select-wrap select option:hover {
        background: var(--md-sys-color-surface-container-highest);
      }
      .select-wrap select option:checked {
        background: var(--md-sys-color-secondary-container);
        color: var(--md-sys-color-on-secondary-container);
        font-weight: 600;
      }
    }
    .select-wrap aura-icon {
      position: absolute;
      right: 10px;
      pointer-events: none;
      color: var(--md-sys-color-on-surface-variant);
    }
    .swatch-row {
      display: flex;
      gap: 10px;
      flex-wrap: wrap;
      align-items: center;
    }
    .swatch {
      width: 30px;
      height: 30px;
      border-radius: 9999px;
      border: 2px solid transparent;
      cursor: pointer;
      transition: transform 160ms var(--aura-spring, ease);
    }
    .swatch:hover {
      transform: scale(1.12);
    }
    .swatch.active {
      border-color: var(--md-sys-color-on-surface);
      box-shadow: 0 0 0 2px var(--md-sys-color-surface);
    }
    m3e-callout.mode-callout {
      display: block;
      margin-bottom: 16px;
      --m3e-callout-rounded-shape: 18px;
      --m3e-callout-top-space: 12px;
      --m3e-callout-bottom-space: 12px;
      --m3e-callout-leading-space: 16px;
      --m3e-callout-trailing-space: 16px;
      --m3e-callout-content-font-size: 12.5px;
    }
    .mono {
      font-family: var(--aura-mono);
      font-size: 11.5px;
      word-break: break-all;
    }
    .path-line {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-top: 6px;
    }
  `;

  declare client: AuraWebDataClient;
  declare mode: RuntimeMode;
  declare seedColor: string;
  declare scheme: 'auto' | 'light' | 'dark';

  declare config: PanelConfigDTO | null;
  declare readOnly: boolean;
  declare fonts: string[];
  declare vault: AccountVaultSnapshot | null;
  declare status: SidecarStatusResponse | null;
  declare manifest: OfflineSnapshotManifest | null;
  declare offlinePath: string;
  declare exporting: boolean;

  constructor() {
    super();
    this.mode = 'live';
    this.seedColor = '#D97757';
    this.scheme = 'auto';
    this.config = null;
    this.readOnly = true;
    this.fonts = [];
    this.vault = null;
    this.status = null;
    this.manifest = null;
    this.offlinePath = '';
    this.exporting = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.loadAll();
  }

  public async loadAll(): Promise<void> {
    if (!this.client) return;
    const info = this.client.getRuntimeInfo();
    this.manifest = info.offlineManifest;
    this.offlinePath = info.offlineIndexPath;

    if (this.mode === 'offline') {
      this.readOnly = true;
      return;
    }

    const [cfgRes, fonts, vault, status] = await Promise.all([
      this.client.getConfig(),
      this.client.getSystemFonts(),
      this.client.getAccountVault(),
      this.client.getStatus(),
      this.client.refreshWebInfo()
    ]);
    this.config = cfgRes.config;
    this.readOnly = cfgRes.readOnly;
    this.fonts = fonts;
    this.vault = vault;
    this.status = status;

    const latestInfo = this.client.getRuntimeInfo();
    this.manifest = latestInfo.offlineManifest;
    this.offlinePath = latestInfo.offlineIndexPath;
  }

  private async copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      M3eSnackbar.open('Copied to clipboard.');
    } catch {
      M3eSnackbar.open('Copy not permitted in this context.');
    }
  }

  private async patchConfig(patch: DeepPartial<AuraConfig>) {
    if (this.readOnly) {
      M3eSnackbar.open('Read-only mode: open via IDE Dashboard link with token to save host settings.');
      return;
    }
    const res = await this.client.saveConfig(patch);
    if (res.ok && res.config) {
      this.config = res.config;
      M3eSnackbar.open('Configuration applied to Antigravity host.');
    } else {
      M3eSnackbar.open(`Save failed: ${res.error || 'Unknown error'}`);
    }
  }

  private async exportSnapshot() {
    this.exporting = true;
    try {
      const res = await this.client.exportOfflineSnapshot();
      if (res.ok && res.data) {
        this.manifest = res.data.manifest;
        this.offlinePath = res.data.offlineIndexPath;
        M3eSnackbar.open(
          `Offline snapshot exported (${res.data.manifest?.exportedRequests || 0} requests).`
        );
      } else {
        M3eSnackbar.open(`Export failed: ${res.error || 'Unauthorized'}`);
      }
    } finally {
      this.exporting = false;
    }
  }

  render() {
    const cfg = this.config;

    return html`
      ${this.readOnly
        ? html`
            <m3e-callout variant="secondary" class="mode-callout" role="status">
              <aura-icon
                slot="icon"
                name="${this.mode === 'offline' ? 'cloud_off' : 'tune'}"
                size="18"
                aria-hidden="true"
              ></aura-icon>
              ${this.mode === 'offline'
                ? 'Offline Snapshot Mode: viewing exported static data. Run `bun run web` or start the Aura server to query live databases.'
                : 'Standalone Web Console Mode: host-specific theme & account mutations are managed inside the Antigravity IDE side panel.'}
            </m3e-callout>
          `
        : null}

      <div class="grid">
        <!-- Web Console M3E Theme -->
        <div class="card">
          <h3 class="card-title">MD3 Expressive Web Theme</h3>
          <div class="card-sub">Dynamic HCT color derivation for this web console</div>

          <div class="row">
            <div class="row-meta">
              <div class="row-label">Color Scheme</div>
              <div class="row-desc">Light, dark, or match OS preference</div>
            </div>
            <m3e-segmented-button hide-selection-indicator>
              ${(['auto', 'light', 'dark'] as const).map(
                (s) => html`
                  <m3e-button-segment
                    value=${s}
                    .checked=${live(this.scheme === s)}
                    @change=${(e: Event) => {
                      if (!(e.currentTarget as M3eButtonSegmentElement).checked) return;
                      this.dispatchEvent(
                        new CustomEvent('theme-change', {
                          detail: { scheme: s },
                          bubbles: true,
                          composed: true
                        })
                      );
                    }}
                  >
                    ${s.toUpperCase()}
                  </m3e-button-segment>
                `
              )}
            </m3e-segmented-button>
          </div>

          <div class="row">
            <div class="row-meta">
              <div class="row-label">Dynamic Seed Color</div>
              <div class="row-desc">Generates full MD3E tonal surface palette</div>
            </div>
            <div class="swatch-row">
              ${SEED_PRESETS.map((p) => {
                const swatchId = `pref-seed-${p.label.toLowerCase().replace(/\s+/g, '-')}`;
                return html`
                  <button
                    type="button"
                    id="${swatchId}"
                    class="swatch ${this.seedColor.toUpperCase() === p.hex.toUpperCase() ? 'active' : ''}"
                    style="background:${p.hex}"
                    aria-label="Theme color ${p.label}"
                    @click=${() =>
                      this.dispatchEvent(
                        new CustomEvent('theme-change', {
                          detail: { seedColor: p.hex },
                          bubbles: true,
                          composed: true
                        })
                      )}
                  ></button>
                  <aura-tooltip for="${swatchId}" position="above">${p.label}</aura-tooltip>
                `;
              })}
            </div>
          </div>
        </div>

        <!-- Offline Snapshot Management -->
        <div class="card">
          <h3 class="card-title">Offline Static Snapshot</h3>
          <div class="card-sub">Zero-process <code>file://</code> HTML + chunked JS snapshots</div>

          <div class="row">
            <div class="row-meta">
              <div class="row-label">Exported Snapshot Status</div>
              <div class="row-desc tabular-nums">
                ${this.manifest
                  ? `${this.manifest.exportedRequests} / ${this.manifest.totalRequestsIndexed} requests (${this.manifest.chunks.length} chunks) · Updated ${new Date(this.manifest.generatedAt * 1000).toLocaleString()}`
                  : 'No offline snapshot generated yet'}
              </div>
              ${this.offlinePath
                ? html`
                    <div class="path-line">
                      <span class="mono">${this.offlinePath}</span>
                      <m3e-icon-button
                        id="btn-copy-offline-path"
                        aria-label="Copy offline snapshot path"
                        @click=${() => this.copyText(this.offlinePath)}
                      >
                        <aura-icon name="copy" size="16"></aura-icon>
                      </m3e-icon-button>
                      <aura-tooltip for="btn-copy-offline-path" position="above">
                        Copy path
                      </aura-tooltip>
                    </div>
                  `
                : null}
            </div>
            <m3e-button
              variant="filled"
              size="small"
              ?disabled=${this.mode === 'offline' || this.exporting}
              @click=${() => this.exportSnapshot()}
            >
              ${this.exporting ? 'Exporting...' : 'Sync Snapshot Now'}
            </m3e-button>
          </div>

          <div class="row">
            <div class="row-meta">
              <div class="row-label">Standalone Local Mode</div>
              <div class="row-desc">Query 100% of SQLite history when Antigravity is closed:</div>
              <div class="mono" style="margin-top:4px;">bun run web</div>
            </div>
          </div>
        </div>

        <!-- Antigravity Host Appearance & Language -->
        ${cfg
          ? html`
              <div class="card">
                <h3 class="card-title">Host Appearance & Localization</h3>
                <div class="card-sub">Live Antigravity Electron & Composer theming</div>

                <div class="row">
                  <div class="row-meta">
                    <div class="row-label">Light Preset</div>
                  </div>
                  <m3e-segmented-button hide-selection-indicator>
                    ${[
                      { val: 'high-contrast', label: 'Claude Light' },
                      { val: 'claude-desktop-purewhite', label: 'Pure Light' },
                      { val: 'default', label: 'Native' }
                    ].map(
                      (p) => html`
                        <m3e-button-segment
                          value=${p.val}
                          .checked=${live(cfg.presets.light === p.val)}
                          @change=${(e: Event) => {
                            if ((e.currentTarget as M3eButtonSegmentElement).checked) {
                              this.patchConfig({ presets: { ...cfg.presets, light: p.val } });
                            }
                          }}
                        >
                          ${p.label}
                        </m3e-button-segment>
                      `
                    )}
                  </m3e-segmented-button>
                </div>

                <div class="row">
                  <div class="row-meta">
                    <div class="row-label">Dark Preset</div>
                  </div>
                  <m3e-segmented-button hide-selection-indicator>
                    ${[
                      { val: 'claude-dark', label: 'Claude Dark' },
                      { val: 'vintage-dark', label: 'Vintage' },
                      { val: 'default', label: 'Native' }
                    ].map(
                      (p) => html`
                        <m3e-button-segment
                          value=${p.val}
                          .checked=${live(cfg.presets.dark === p.val)}
                          @change=${(e: Event) => {
                            if ((e.currentTarget as M3eButtonSegmentElement).checked) {
                              this.patchConfig({ presets: { ...cfg.presets, dark: p.val } });
                            }
                          }}
                        >
                          ${p.label}
                        </m3e-button-segment>
                      `
                    )}
                  </m3e-segmented-button>
                </div>

                <div class="row">
                  <div class="row-meta">
                    <div class="row-label">UI Language</div>
                  </div>
                  <div class="select-wrap">
                    <select
                      id="pref-ui-language"
                      name="language"
                      aria-label="UI Language"
                      .value=${cfg.language}
                      ?disabled=${this.readOnly}
                      @change=${(e: Event) =>
                        this.patchConfig({
                          language: (e.target as HTMLSelectElement).value as AuraConfig['language']
                        })}
                    >
                      <option value="default">English (Default)</option>
                      <option value="zh-CN">简体中文</option>
                      <option value="ja-JP">日本語</option>
                      <option value="ko-KR">한국어</option>
                    </select>
                    <aura-icon name="chevron_down" size="16"></aura-icon>
                  </div>
                </div>

                <div class="row">
                  <div class="row-meta">
                    <div class="row-label">Vintage Wax Seal Composer</div>
                  </div>
                  <m3e-switch
                    icons="selected"
                    ?checked=${cfg.composer.waxSeal}
                    ?disabled=${this.readOnly}
                    @change=${(e: Event) =>
                      this.patchConfig({
                        composer: {
                          ...cfg.composer,
                          waxSeal: Boolean((e.target as M3eSwitchElement).checked)
                        }
                      })}
                  ></m3e-switch>
                </div>

                <div class="row">
                  <div class="row-meta">
                    <div class="row-label">Collinear Bottom Toolbar</div>
                  </div>
                  <m3e-switch
                    icons="selected"
                    ?checked=${cfg.composer.collinear}
                    ?disabled=${this.readOnly}
                    @change=${(e: Event) =>
                      this.patchConfig({
                        composer: {
                          ...cfg.composer,
                          collinear: Boolean((e.target as M3eSwitchElement).checked)
                        }
                      })}
                  ></m3e-switch>
                </div>
              </div>

              <!-- Host Typography, Telemetry & CDP -->
              <div class="card">
                <h3 class="card-title">Typography, Telemetry & Host Engine</h3>
                <div class="card-sub">
                  CDP: ${this.status?.connected ? `Connected (${this.status.targetCount} windows · port ${this.status.cdpPort})` : 'Disconnected / Standalone'}
                </div>

                <div class="row">
                  <div class="row-meta">
                    <div class="row-label">Primary Sans Font</div>
                  </div>
                  <div class="select-wrap">
                    <select
                      id="pref-primary-sans"
                      name="primarySans"
                      aria-label="Primary Sans Font"
                      .value=${cfg.typography.primarySans}
                      ?disabled=${this.readOnly}
                      @change=${(e: Event) =>
                        this.patchConfig({
                          typography: {
                            ...cfg.typography,
                            primarySans: (e.target as HTMLSelectElement).value
                          }
                        })}
                    >
                      <option value="default">Default</option>
                      ${this.fonts.map((f) => html`<option value="${f}">${f}</option>`)}
                    </select>
                    <aura-icon name="chevron_down" size="16"></aura-icon>
                  </div>
                </div>

                <div class="row">
                  <div class="row-meta">
                    <div class="row-label">Chat Font Size</div>
                  </div>
                  <m3e-segmented-button hide-selection-indicator>
                    ${[14, 15, 16, 17, 18].map(
                      (sz) => html`
                        <m3e-button-segment
                          value=${String(sz)}
                          .checked=${live(cfg.typography.fontSize === sz)}
                          @change=${(e: Event) => {
                            if ((e.currentTarget as M3eButtonSegmentElement).checked) {
                              this.patchConfig({
                                typography: { ...cfg.typography, fontSize: sz }
                              });
                            }
                          }}
                        >
                          ${sz}px
                        </m3e-button-segment>
                      `
                    )}
                  </m3e-segmented-button>
                </div>

                <div class="row">
                  <div class="row-meta">
                    <div class="row-label">Live Metrics Capsule</div>
                  </div>
                  <m3e-switch
                    icons="selected"
                    ?checked=${cfg.telemetry.enabled}
                    ?disabled=${this.readOnly}
                    @change=${(e: Event) =>
                      this.patchConfig({
                        telemetry: {
                          ...cfg.telemetry,
                          enabled: Boolean((e.target as M3eSwitchElement).checked)
                        }
                      })}
                  ></m3e-switch>
                </div>

                <div class="row">
                  <div class="row-meta">
                    <div class="row-label">Labs & Developer Mode</div>
                  </div>
                  <m3e-switch
                    icons="selected"
                    ?checked=${cfg.advanced.labsDeveloperMode}
                    ?disabled=${this.readOnly}
                    @change=${(e: Event) =>
                      this.patchConfig({
                        advanced: {
                          ...cfg.advanced,
                          labsDeveloperMode: Boolean((e.target as M3eSwitchElement).checked)
                        }
                      })}
                  ></m3e-switch>
                </div>

                <div class="row">
                  <div class="row-meta">
                    <div class="row-label">Host Actions</div>
                    <div class="row-desc">Hot-reapply CSS/runtime or hard-reload Antigravity</div>
                  </div>
                  <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    <m3e-button
                      variant="tonal"
                      size="small"
                      ?disabled=${this.readOnly}
                      @click=${async () => {
                        const r = await this.client.reloadStyles();
                        M3eSnackbar.open(r.ok ? 'Styles hot-reloaded.' : `Failed: ${r.error}`);
                      }}
                    >
                      Reapply Styles
                    </m3e-button>
                    <m3e-button
                      variant="outlined"
                      size="small"
                      ?disabled=${this.readOnly}
                      @click=${async () => {
                        const r = await this.client.reloadWindow();
                        M3eSnackbar.open(r.ok ? 'Host window reloaded.' : `Failed: ${r.error}`);
                      }}
                    >
                      Reload Window
                    </m3e-button>
                  </div>
                </div>
              </div>
            `
          : null}

        <!-- Account Vault -->
        ${this.vault
          ? html`
              <div class="card">
                <div style="display:flex;justify-content:space-between;align-items:center;">
                  <div>
                    <h3 class="card-title">Google Account Vault</h3>
                    <div class="card-sub" style="margin-top:2px;">
                      Active: ${this.vault.currentEmail || 'None'}
                    </div>
                  </div>
                  <m3e-button
                    variant="tonal"
                    size="small"
                    ?disabled=${this.readOnly}
                    @click=${async () => {
                      const r = await this.client.saveCurrentAccount();
                      M3eSnackbar.open(r.ok ? 'Current account saved.' : `Failed: ${r.error}`);
                      if (r.ok) void this.loadAll();
                    }}
                  >
                    Save Current
                  </m3e-button>
                </div>

                ${this.vault.accounts.map(
                  (acc) => html`
                    <div class="row">
                      <div class="row-meta">
                        <div class="row-label">${acc.email}</div>
                        <div class="row-desc">
                          ${acc.name || ''} ${acc.planName || acc.tier || ''}
                        </div>
                      </div>
                      <div style="display:flex;gap:8px;">
                        ${acc.email === this.vault?.currentEmail
                          ? html`<m3e-button variant="filled" size="extra-small" disabled>Active</m3e-button>`
                          : html`
                              <m3e-button
                                variant="tonal"
                                size="extra-small"
                                ?disabled=${this.readOnly}
                                @click=${async () => {
                                  const r = await this.client.switchAccount(acc.email);
                                  M3eSnackbar.open(
                                    r.ok ? `Switched to ${acc.email}` : `Failed: ${r.error}`
                                  );
                                  if (r.ok) void this.loadAll();
                                }}
                              >
                                Switch
                              </m3e-button>
                            `}
                      </div>
                    </div>
                  `
                )}
              </div>
            `
          : null}
      </div>
    `;
  }
}

if (!customElements.get('aura-preferences-view')) {
  customElements.define('aura-preferences-view', AuraPreferencesViewElement);
}
