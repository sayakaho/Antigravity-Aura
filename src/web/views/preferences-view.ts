import { css, html, LitElement } from 'lit';
import { live } from 'lit/directives/live.js';
import '@m3e/web/button';
import '@m3e/web/callout';
import '@m3e/web/icon-button';
import '@m3e/web/segmented-button';
import type { M3eButtonSegmentElement } from '@m3e/web/segmented-button';
import { M3eSnackbar } from '@m3e/web/snackbar';
import '@m3e/web/switch';
import type { M3eSwitchElement } from '@m3e/web/switch';
import type { OfflineSnapshotManifest } from '../../types';
import type { AuraWebDataClient, RuntimeMode } from '../data-client';
import {
  DEFAULT_WEB_PREFERENCES,
  inspectWebStorageUsage,
  type DefaultLandingTab,
  type DefaultOverviewRange,
  type PollIntervalMs,
  type SnapshotMaxRequests,
  type WebPreferences
} from '../web-preferences';
import '../ui/tooltip';

const SEED_PRESETS = [
  { hex: '#D97757', label: 'Claude Terracotta' },
  { hex: '#6750A4', label: 'Material Violet' },
  { hex: '#006A6A', label: 'Teal Slate' },
  { hex: '#8D6E63', label: 'Vintage Espresso' },
  { hex: '#2563EB', label: 'Cobalt Blue' }
];

const LANDING_TAB_OPTIONS: Array<{ val: DefaultLandingTab; label: string }> = [
  { val: 'last', label: 'Last Tab' },
  { val: 'overview', label: 'Overview' },
  { val: 'requests', label: 'Requests' },
  { val: 'sessions', label: 'Sessions' }
];

const DEFAULT_RANGE_OPTIONS: Array<{ val: DefaultOverviewRange; label: string }> = [
  { val: 'session', label: 'Session' },
  { val: 'today', label: 'Today' },
  { val: 'last-7-days', label: '7 Days' },
  { val: 'last-30-days', label: '30 Days' },
  { val: 'all-time', label: 'All Time' }
];

const POLL_INTERVAL_OPTIONS: Array<{ val: PollIntervalMs; label: string }> = [
  { val: 1500, label: '1.5s' },
  { val: 2500, label: '2.5s' },
  { val: 5000, label: '5s' },
  { val: 10000, label: '10s' }
];

const SNAPSHOT_LIMIT_OPTIONS: Array<{ val: SnapshotMaxRequests; label: string }> = [
  { val: 2500, label: '2.5K' },
  { val: 10000, label: '10K' },
  { val: 25000, label: '25K' },
  { val: 50000, label: '50K' }
];

export class AuraPreferencesViewElement extends LitElement {
  static properties = {
    client: { type: Object },
    mode: { type: String },
    seedColor: { type: String },
    scheme: { type: String },
    webPrefs: { type: Object },
    manifest: { type: Object, state: true },
    offlinePath: { type: String, state: true },
    exporting: { type: Boolean, state: true },
    storageStats: { type: Object, state: true }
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
      grid-template-columns: repeat(auto-fit, minmax(360px, 1fr));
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
    .seg-wrap {
      max-width: 100%;
      overflow-x: auto;
      scrollbar-width: none;
    }
    .seg-wrap::-webkit-scrollbar {
      display: none;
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
    .btn-group {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
      align-items: center;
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
  declare webPrefs: WebPreferences;

  declare manifest: OfflineSnapshotManifest | null;
  declare offlinePath: string;
  declare exporting: boolean;
  declare storageStats: { keyCount: number; totalBytes: number };

  constructor() {
    super();
    this.mode = 'live';
    this.seedColor = '#D97757';
    this.scheme = 'auto';
    this.webPrefs = { ...DEFAULT_WEB_PREFERENCES };
    this.manifest = null;
    this.offlinePath = '';
    this.exporting = false;
    this.storageStats = inspectWebStorageUsage();
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.refreshStorageStats();
    void this.loadAll();
  }

  public refreshStorageStats(): void {
    this.storageStats = inspectWebStorageUsage();
  }

  public async loadAll(): Promise<void> {
    this.refreshStorageStats();
    if (!this.client) return;
    const info = this.client.getRuntimeInfo();
    this.manifest = info.offlineManifest;
    this.offlinePath = info.offlineIndexPath;

    if (this.mode === 'offline') {
      return;
    }

    await this.client.refreshWebInfo();

    const latestInfo = this.client.getRuntimeInfo();
    this.manifest = latestInfo.offlineManifest;
    this.offlinePath = latestInfo.offlineIndexPath;
  }

  private emitThemeChange(detail: { seedColor?: string; scheme?: 'auto' | 'light' | 'dark' }) {
    this.dispatchEvent(
      new CustomEvent('theme-change', {
        detail,
        bubbles: true,
        composed: true
      })
    );
    queueMicrotask(() => this.refreshStorageStats());
  }

  private emitPrefsChange(patch: Partial<WebPreferences>) {
    this.dispatchEvent(
      new CustomEvent('web-prefs-change', {
        detail: patch,
        bubbles: true,
        composed: true
      })
    );
    queueMicrotask(() => this.refreshStorageStats());
  }

  private emitResetWebState(scope: 'views' | 'all') {
    this.dispatchEvent(
      new CustomEvent('reset-web-state', {
        detail: { scope },
        bubbles: true,
        composed: true
      })
    );
  }

  private async copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      M3eSnackbar.open('Copied to clipboard.');
    } catch {
      M3eSnackbar.open('Copy not permitted in this context.');
    }
  }

  private async exportSnapshot() {
    this.exporting = true;
    try {
      const limit = this.webPrefs?.snapshotMaxRequests ?? DEFAULT_WEB_PREFERENCES.snapshotMaxRequests;
      const res = await this.client.exportOfflineSnapshot({ maxRequests: limit });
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

  private formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  render() {
    const prefs = this.webPrefs || DEFAULT_WEB_PREFERENCES;

    return html`
      ${this.mode === 'offline'
        ? html`
            <m3e-callout variant="secondary" class="mode-callout" role="status">
              <aura-icon
                slot="icon"
                name="cloud_off"
                size="18"
                aria-hidden="true"
              ></aura-icon>
              Offline Snapshot Mode: viewing exported static data. Run \`bun run web\` or start the Aura server to query live databases.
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
                      this.emitThemeChange({ scheme: s });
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
                    @click=${() => this.emitThemeChange({ seedColor: p.hex })}
                  ></button>
                  <aura-tooltip for="${swatchId}" position="above">${p.label}</aura-tooltip>
                `;
              })}
            </div>
          </div>
        </div>

        <!-- Web Console Behavior -->
        <div class="card">
          <h3 class="card-title">Web Console Behavior</h3>
          <div class="card-sub">Startup defaults and live telemetry polling preferences</div>

          <div class="row">
            <div class="row-meta">
              <div class="row-label">Default Landing Tab</div>
              <div class="row-desc">Initial page when opening without a deep link</div>
            </div>
            <div class="seg-wrap">
              <m3e-segmented-button hide-selection-indicator>
                ${LANDING_TAB_OPTIONS.map(
                  (opt) => html`
                    <m3e-button-segment
                      value=${opt.val}
                      .checked=${live(prefs.defaultTab === opt.val)}
                      @change=${(e: Event) => {
                        if (!(e.currentTarget as M3eButtonSegmentElement).checked) return;
                        this.emitPrefsChange({ defaultTab: opt.val });
                      }}
                    >
                      ${opt.label}
                    </m3e-button-segment>
                  `
                )}
              </m3e-segmented-button>
            </div>
          </div>

          <div class="row">
            <div class="row-meta">
              <div class="row-label">Default Overview Range</div>
              <div class="row-desc">Initial time window for Overview charts and KPIs</div>
            </div>
            <div class="seg-wrap">
              <m3e-segmented-button hide-selection-indicator>
                ${DEFAULT_RANGE_OPTIONS.map(
                  (opt) => html`
                    <m3e-button-segment
                      value=${opt.val}
                      .checked=${live(prefs.defaultRange === opt.val)}
                      @change=${(e: Event) => {
                        if (!(e.currentTarget as M3eButtonSegmentElement).checked) return;
                        this.emitPrefsChange({ defaultRange: opt.val });
                      }}
                    >
                      ${opt.label}
                    </m3e-button-segment>
                  `
                )}
              </m3e-segmented-button>
            </div>
          </div>

          <div class="row">
            <div class="row-meta">
              <div class="row-label">Auto-Refresh Telemetry</div>
              <div class="row-desc">Poll SQLite revision on Overview while tab is visible</div>
            </div>
            <m3e-switch
              icons="selected"
              ?checked=${prefs.autoRefreshEnabled}
              ?disabled=${this.mode === 'offline'}
              @change=${(e: Event) =>
                this.emitPrefsChange({
                  autoRefreshEnabled: Boolean((e.target as M3eSwitchElement).checked)
                })}
            ></m3e-switch>
          </div>

          <div class="row">
            <div class="row-meta">
              <div class="row-label">Polling Interval</div>
              <div class="row-desc">Background check cadence in Live mode</div>
            </div>
            <div class="seg-wrap">
              <m3e-segmented-button hide-selection-indicator>
                ${POLL_INTERVAL_OPTIONS.map(
                  (opt) => html`
                    <m3e-button-segment
                      value=${String(opt.val)}
                      .checked=${live(prefs.pollIntervalMs === opt.val)}
                      ?disabled=${this.mode === 'offline' || !prefs.autoRefreshEnabled}
                      @change=${(e: Event) => {
                        if (!(e.currentTarget as M3eButtonSegmentElement).checked) return;
                        this.emitPrefsChange({ pollIntervalMs: opt.val });
                      }}
                    >
                      ${opt.label}
                    </m3e-button-segment>
                  `
                )}
              </m3e-segmented-button>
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
              <div class="row-label">Export Request Limit</div>
              <div class="row-desc">Maximum recent requests bundled into chunked JS files</div>
            </div>
            <div class="seg-wrap">
              <m3e-segmented-button hide-selection-indicator>
                ${SNAPSHOT_LIMIT_OPTIONS.map(
                  (opt) => html`
                    <m3e-button-segment
                      value=${String(opt.val)}
                      .checked=${live(prefs.snapshotMaxRequests === opt.val)}
                      ?disabled=${this.mode === 'offline'}
                      @change=${(e: Event) => {
                        if (!(e.currentTarget as M3eButtonSegmentElement).checked) return;
                        this.emitPrefsChange({ snapshotMaxRequests: opt.val });
                      }}
                    >
                      ${opt.label}
                    </m3e-button-segment>
                  `
                )}
              </m3e-segmented-button>
            </div>
          </div>

          <div class="row">
            <div class="row-meta">
              <div class="row-label">Standalone Local Mode</div>
              <div class="row-desc">Query 100% of SQLite history when Antigravity is closed:</div>
              <div class="mono" style="margin-top:4px;">bun run web</div>
            </div>
          </div>
        </div>

        <!-- Local State & Cache -->
        <div class="card">
          <h3 class="card-title">Local State & Cache</h3>
          <div class="card-sub">Browser-local Web Console preferences, filters, and table layout</div>

          <div class="row">
            <div class="row-meta">
              <div class="row-label">Stored Web Entries</div>
              <div class="row-desc tabular-nums">
                ${this.storageStats.keyCount} ${this.storageStats.keyCount === 1 ? 'key' : 'keys'} ·
                ${this.formatBytes(this.storageStats.totalBytes)} across local & session storage
              </div>
            </div>
          </div>

          <div class="row">
            <div class="row-meta">
              <div class="row-label">Reset Saved State</div>
              <div class="row-desc">
                Clear view filters & table columns, or reset all Web preferences and theme to defaults
              </div>
            </div>
            <div class="btn-group">
              <m3e-button
                variant="tonal"
                size="small"
                ?disabled=${this.storageStats.keyCount === 0}
                @click=${() => this.emitResetWebState('views')}
              >
                Clear View Filters
              </m3e-button>
              <m3e-button
                variant="outlined"
                size="small"
                ?disabled=${this.storageStats.keyCount === 0}
                @click=${() => this.emitResetWebState('all')}
              >
                Reset All
              </m3e-button>
            </div>
          </div>
        </div>
      </div>
    `;
  }
}

if (!customElements.get('aura-preferences-view')) {
  customElements.define('aura-preferences-view', AuraPreferencesViewElement);
}
