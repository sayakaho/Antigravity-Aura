import { css, html, LitElement } from 'lit';
import '@m3e/web/button';
import '@m3e/web/chips';
import '@m3e/web/icon-button';
import '@m3e/web/loading-indicator';
import '@m3e/web/segmented-button';
import { formatCompactNumber, formatFullNumber } from '../../shared/format';
import type {
  RequestDetailResponse,
  RequestRecordItem,
  RequestsChartPoint,
  RequestsQueryParams,
  RequestsQueryResponse,
  RequestSortBy,
  RequestSortDir
} from '../../types';
import '../components/charts';
import '../components/paginator';
import '../components/request-inspector';
import type { AuraWebDataClient } from '../data-client';

type TimeWindowPreset = 'all' | '1h' | '24h' | '7d' | '30d';

export class AuraRequestsViewElement extends LitElement {
  static properties = {
    client: { type: Object },
    loading: { type: Boolean, state: true },
    response: { type: Object, state: true },
    selectedKey: { type: String, state: true },
    detailLoading: { type: Boolean, state: true },
    detail: { type: Object, state: true },
    showTrendChart: { type: Boolean, state: true },
    windowPreset: { type: String, state: true },
    searchQuery: { type: String, state: true },
    modelFilter: { type: String, state: true },
    accountFilter: { type: String, state: true },
    projectFilter: { type: String, state: true },
    conversationFilter: { type: String, state: true },
    sourceFilter: { type: String, state: true },
    cacheFilter: { type: String, state: true },
    minTtftFilter: { type: Number, state: true },
    sortBy: { type: String, state: true },
    sortDir: { type: String, state: true },
    page: { type: Number, state: true },
    pageSize: { type: Number, state: true },
    bucketStartTs: { type: Number, state: true },
    bucketEndTs: { type: Number, state: true }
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
    .split-grid {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 412px;
      gap: 16px;
      align-items: start;
    }
    .main-pane {
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .inspector-col {
      position: sticky;
      top: 16px;
      height: calc(100dvh - 32px);
      min-width: 0;
      overscroll-behavior: contain;
    }
    .drawer-backdrop {
      display: none;
    }
    @media (max-width: 1220px) {
      .split-grid {
        grid-template-columns: minmax(0, 1fr);
      }
      .drawer-backdrop {
        display: block;
        position: fixed;
        inset: 0;
        background: rgba(0, 0, 0, 0.36);
        backdrop-filter: blur(2px);
        z-index: 58;
      }
      .inspector-col {
        position: fixed;
        top: 16px;
        right: 16px;
        bottom: 16px;
        width: min(440px, calc(100vw - 32px));
        height: auto;
        z-index: 60;
        box-shadow: 0 18px 48px rgba(0, 0, 0, 0.28);
        border-radius: var(--aura-shape-xl, 28px);
      }
    }
    .filter-card {
      background: var(--md-sys-color-surface-container-low);
      border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 28%, transparent);
      border-radius: var(--aura-shape-xl, 28px);
      padding: 14px 18px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .filter-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
    }
    .search-box {
      flex: 1 1 240px;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 8px;
      background: var(--md-sys-color-surface-container-highest);
      border-radius: 9999px;
      padding: 8px 14px;
    }
    .search-box input {
      flex: 1;
      min-width: 0;
      border: none;
      background: transparent;
      color: var(--md-sys-color-on-surface);
      font: inherit;
      font-size: 13px;
      outline: none;
    }
    .select-wrap {
      position: relative;
      display: inline-flex;
      align-items: center;
      max-width: 220px;
    }
    .select-wrap select {
      appearance: none;
      background: var(--md-sys-color-surface-container-high);
      color: var(--md-sys-color-on-surface);
      border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 35%, transparent);
      border-radius: 9999px;
      padding: 7px 32px 7px 14px;
      font: inherit;
      font-size: 12.5px;
      font-weight: 500;
      cursor: pointer;
      width: 100%;
      text-overflow: ellipsis;
    }
    .select-wrap aura-icon {
      position: absolute;
      right: 10px;
      pointer-events: none;
      color: var(--md-sys-color-on-surface-variant);
    }
    .summary-strip {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
      gap: 10px;
    }
    .stat-tile {
      background: var(--md-sys-color-surface-container-low);
      border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 26%, transparent);
      border-radius: 18px;
      padding: 12px 14px;
    }
    .stat-k {
      font-size: 11px;
      color: var(--md-sys-color-on-surface-variant);
      font-weight: 600;
    }
    .stat-v {
      font-size: 20px;
      font-weight: 800;
      margin-top: 2px;
      color: var(--md-sys-color-on-surface);
      letter-spacing: -0.02em;
    }
    .table-card {
      background: var(--md-sys-color-surface-container-low);
      border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 28%, transparent);
      border-radius: var(--aura-shape-xl, 28px);
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }
    .table-head-bar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 12px 18px;
      border-bottom: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 25%, transparent);
      font-size: 12.5px;
      color: var(--md-sys-color-on-surface-variant);
      gap: 10px;
      flex-wrap: wrap;
    }
    .table-scroll {
      overflow-x: auto;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12.5px;
      text-align: left;
    }
    thead th {
      background: var(--md-sys-color-surface-container);
      color: var(--md-sys-color-on-surface-variant);
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      padding: 11px 14px;
      white-space: nowrap;
    }
    th.sortable button {
      all: unset;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      color: inherit;
    }
    th.sortable button:hover {
      color: var(--md-sys-color-primary);
    }
    tbody tr {
      cursor: pointer;
      border-bottom: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 24%, transparent);
      transition: background 120ms ease;
    }
    tbody tr:hover {
      background: var(--md-sys-color-surface-container);
    }
    tbody tr.selected {
      background: var(--md-sys-color-primary-container);
      color: var(--md-sys-color-on-primary-container);
    }
    tbody td {
      padding: 11px 14px;
      vertical-align: middle;
      white-space: nowrap;
    }
    .cell-main {
      font-weight: 600;
      max-width: 220px;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .cell-sub {
      font-size: 11px;
      opacity: 0.78;
      max-width: 220px;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .tok-mini-bar {
      display: flex;
      width: 96px;
      height: 5px;
      border-radius: 9999px;
      overflow: hidden;
      background: var(--md-sys-color-surface-container-highest);
      margin-top: 4px;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      padding: 2px 9px;
      border-radius: 9999px;
      font-size: 11px;
      font-weight: 600;
      background: var(--md-sys-color-secondary-container);
      color: var(--md-sys-color-on-secondary-container);
    }
    .badge.tier-healthy {
      background: color-mix(in srgb, var(--aura-tier-healthy) 18%, transparent);
      color: var(--aura-tier-healthy);
    }
    .badge.tier-degraded {
      background: color-mix(in srgb, var(--aura-tier-degraded) 18%, transparent);
      color: var(--aura-tier-degraded);
    }
    .badge.tier-break {
      background: color-mix(in srgb, var(--aura-tier-break) 18%, transparent);
      color: var(--aura-tier-break);
    }
    .paginator-bar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 10px 18px;
      background: var(--md-sys-color-surface-container);
      flex-wrap: wrap;
      gap: 10px;
    }
    .empty-row {
      padding: 48px 16px;
      text-align: center;
      color: var(--md-sys-color-on-surface-variant);
    }
  `;

  declare client: AuraWebDataClient;
  declare loading: boolean;
  declare response: RequestsQueryResponse | null;
  declare selectedKey: string;
  declare detailLoading: boolean;
  declare detail: RequestDetailResponse | null;
  declare showTrendChart: boolean;

  declare windowPreset: TimeWindowPreset;
  declare searchQuery: string;
  declare modelFilter: string;
  declare accountFilter: string;
  declare projectFilter: string;
  declare conversationFilter: string;
  declare sourceFilter: '' | 'app' | 'cli';
  declare cacheFilter: '' | 'issues' | 'break' | 'healthy';
  declare minTtftFilter: number;
  declare sortBy: RequestSortBy;
  declare sortDir: RequestSortDir;
  declare page: number;
  declare pageSize: number;
  declare bucketStartTs: number;
  declare bucketEndTs: number;

  private searchTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    super();
    this.loading = false;
    this.response = null;
    this.selectedKey = '';
    this.detailLoading = false;
    this.detail = null;
    this.showTrendChart = true;
    this.windowPreset = '7d';
    this.searchQuery = '';
    this.modelFilter = 'all';
    this.accountFilter = 'all';
    this.projectFilter = 'all';
    this.conversationFilter = '';
    this.sourceFilter = '';
    this.cacheFilter = '';
    this.minTtftFilter = 0;
    this.sortBy = 'ts';
    this.sortDir = 'desc';
    this.page = 1;
    this.pageSize = 50;
    this.bucketStartTs = 0;
    this.bucketEndTs = 0;
    try {
      if (localStorage.getItem('aura.web.reqChart') === '0') {
        this.showTrendChart = false;
      }
    } catch {}
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.fetchRequests();
  }

  public applyExternalFilter(filter: Partial<RequestsQueryParams>): void {
    if (filter.modelId !== undefined) this.modelFilter = filter.modelId || 'all';
    if (filter.account !== undefined) this.accountFilter = filter.account || 'all';
    if (filter.projectKey !== undefined) this.projectFilter = filter.projectKey || 'all';
    if (filter.conversationId !== undefined) this.conversationFilter = filter.conversationId || '';
    if (filter.cacheTier !== undefined) this.cacheFilter = filter.cacheTier === 'break' || filter.cacheTier === 'issues' || filter.cacheTier === 'healthy' ? filter.cacheTier : '';
    if (filter.cacheTier === 'break') this.windowPreset = 'all';
    this.page = 1;
    void this.fetchRequests();
  }

  private computeWindowBounds(): { startTs?: number; endTs?: number } {
    if (this.bucketStartTs > 0 && this.bucketEndTs > 0) {
      return { startTs: this.bucketStartTs, endTs: this.bucketEndTs };
    }
    const now = Math.floor(Date.now() / 1000);
    switch (this.windowPreset) {
      case '1h':
        return { startTs: now - 3600 };
      case '24h':
        return { startTs: now - 86400 };
      case '7d':
        return { startTs: now - 7 * 86400 };
      case '30d':
        return { startTs: now - 30 * 86400 };
      case 'all':
      default:
        return {};
    }
  }

  public async fetchRequests(force = false): Promise<void> {
    if (!this.client) return;
    this.loading = true;
    try {
      const { startTs, endTs } = this.computeWindowBounds();
      this.response = await this.client.queryRequests(
        {
          startTs,
          endTs,
          modelId: this.modelFilter !== 'all' ? this.modelFilter : undefined,
          account: this.accountFilter !== 'all' ? this.accountFilter : undefined,
          projectKey: this.projectFilter !== 'all' ? this.projectFilter : undefined,
          conversationId: this.conversationFilter || undefined,
          source: this.sourceFilter || undefined,
          cacheTier: this.cacheFilter || undefined,
          minTtft: this.minTtftFilter > 0 ? this.minTtftFilter : undefined,
          search: this.searchQuery || undefined,
          sortBy: this.sortBy,
          sortDir: this.sortDir,
          page: this.page,
          pageSize: this.pageSize
        },
        force
      );
    } finally {
      this.loading = false;
    }
  }

  private async openInspector(conversationId: string, genSeq: number) {
    this.selectedKey = `${conversationId}:${genSeq}`;
    this.detailLoading = true;
    try {
      this.detail = await this.client.getRequestDetail(conversationId, genSeq);
    } finally {
      this.detailLoading = false;
    }
  }

  private toggleSort(col: RequestSortBy) {
    if (this.sortBy === col) {
      this.sortDir = this.sortDir === 'desc' ? 'asc' : 'desc';
    } else {
      this.sortBy = col;
      this.sortDir = 'desc';
    }
    this.page = 1;
    void this.fetchRequests();
  }

  private toggleTrendChart() {
    this.showTrendChart = !this.showTrendChart;
    try {
      localStorage.setItem('aura.web.reqChart', this.showTrendChart ? '1' : '0');
    } catch {}
  }

  private onSearchInput(val: string) {
    this.searchQuery = val;
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.page = 1;
      void this.fetchRequests();
    }, 220);
  }

  private onBucketSelect(pt: RequestsChartPoint) {
    this.bucketStartTs = pt.bucketStartTs;
    this.bucketEndTs = pt.bucketStartTs + 3600;
    this.page = 1;
    void this.fetchRequests();
  }

  private resetFilters() {
    this.windowPreset = '7d';
    this.searchQuery = '';
    this.modelFilter = 'all';
    this.accountFilter = 'all';
    this.projectFilter = 'all';
    this.conversationFilter = '';
    this.sourceFilter = '';
    this.cacheFilter = '';
    this.minTtftFilter = 0;
    this.bucketStartTs = 0;
    this.bucketEndTs = 0;
    this.page = 1;
    void this.fetchRequests();
  }

  private formatTime(ts: number): string {
    if (!ts) return '-';
    const d = new Date(ts * 1000);
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  }

  private renderTokenMiniBar(r: RequestRecordItem) {
    const sum = Math.max(1, r.inTok + r.cacheRead + r.outTok + r.thinkTok);
    const cachePct = (r.cacheRead / sum) * 100;
    const inPct = (r.inTok / sum) * 100;
    const outPct = (r.outTok / sum) * 100;
    const thinkPct = (r.thinkTok / sum) * 100;
    return html`
      <div class="tok-mini-bar" title="Cache ${r.cacheRead} / In ${r.inTok} / Out ${r.outTok} / Think ${r.thinkTok}">
        <div style="width:${cachePct}%;background:var(--aura-tok-cache)"></div>
        <div style="width:${inPct}%;background:var(--aura-tok-in)"></div>
        <div style="width:${outPct}%;background:var(--aura-tok-out)"></div>
        <div style="width:${thinkPct}%;background:var(--aura-tok-think)"></div>
      </div>
    `;
  }

  private renderSortArrow(col: RequestSortBy) {
    if (this.sortBy !== col) return null;
    return html`<aura-icon
      name="${this.sortDir === 'asc' ? 'chevron_up' : 'chevron_down'}"
      size="14"
    ></aura-icon>`;
  }

  render() {
    const res = this.response;
    const summary = res?.summary;
    const facets = res?.facets;
    const items = res?.items || [];
    const inspectorOpen = Boolean(this.selectedKey);

    const mainContent = html`
      <div class="main-pane">
        <!-- Filter Bar -->
        <div class="filter-card">
          <div class="filter-row">
            <div class="search-box">
              <aura-icon name="search" size="18"></aura-icon>
              <input
                id="req-search-input"
                name="search"
                aria-label="Search requests"
                type="search"
                placeholder="Search model, session title, project, account, or tool name..."
                .value=${this.searchQuery}
                @input=${(e: Event) => this.onSearchInput((e.target as HTMLInputElement).value)}
              />
            </div>

            <m3e-segmented-button hide-selection-indicator>
              ${(['1h', '24h', '7d', '30d', 'all'] as TimeWindowPreset[]).map(
                (p) => html`
                  <m3e-button-segment
                    ?checked=${this.windowPreset === p}
                    @click=${() => {
                      this.windowPreset = p;
                      this.bucketStartTs = 0;
                      this.bucketEndTs = 0;
                      this.page = 1;
                      void this.fetchRequests();
                    }}
                  >
                    ${p.toUpperCase()}
                  </m3e-button-segment>
                `
              )}
            </m3e-segmented-button>

            <m3e-button variant="outlined" size="small" @click=${() => this.toggleTrendChart()}>
              <aura-icon slot="icon" name="bar_chart" size="16"></aura-icon>
              ${this.showTrendChart ? 'Hide Trend' : 'Show Trend'}
            </m3e-button>

            <m3e-button variant="outlined" size="small" @click=${() => this.resetFilters()}>
              Reset
            </m3e-button>
          </div>

          <div class="filter-row">
            <div class="select-wrap">
              <select
                id="req-filter-model"
                name="modelFilter"
                aria-label="Filter by model"
                .value=${this.modelFilter}
                @change=${(e: Event) => {
                  this.modelFilter = (e.target as HTMLSelectElement).value;
                  this.page = 1;
                  void this.fetchRequests();
                }}
              >
                <option value="all">All Models</option>
                ${(facets?.models || []).map(
                  (m) => html`<option value="${m.modelId}">${m.modelName} (${m.count})</option>`
                )}
              </select>
              <aura-icon name="chevron_down" size="16"></aura-icon>
            </div>

            <div class="select-wrap">
              <select
                id="req-filter-account"
                name="accountFilter"
                aria-label="Filter by account"
                .value=${this.accountFilter}
                @change=${(e: Event) => {
                  this.accountFilter = (e.target as HTMLSelectElement).value;
                  this.page = 1;
                  void this.fetchRequests();
                }}
              >
                <option value="all">All Accounts</option>
                ${(facets?.accounts || []).map(
                  (a) => html`<option value="${a.account}">${a.account} (${a.count})</option>`
                )}
              </select>
              <aura-icon name="chevron_down" size="16"></aura-icon>
            </div>

            <div class="select-wrap">
              <select
                id="req-filter-project"
                name="projectFilter"
                aria-label="Filter by project"
                .value=${this.projectFilter}
                @change=${(e: Event) => {
                  this.projectFilter = (e.target as HTMLSelectElement).value;
                  this.page = 1;
                  void this.fetchRequests();
                }}
              >
                <option value="all">All Projects</option>
                ${(facets?.projects || []).map(
                  (p) => html`<option value="${p.projectKey}">${p.projectName} (${p.count})</option>`
                )}
              </select>
              <aura-icon name="chevron_down" size="16"></aura-icon>
            </div>

            <div class="select-wrap">
              <select
                id="req-sort-by"
                name="sortBy"
                aria-label="Sort requests"
                .value=${`${this.sortBy}:${this.sortDir}`}
                @change=${(e: Event) => {
                  const [sb, sd] = (e.target as HTMLSelectElement).value.split(':');
                  this.sortBy = sb as RequestSortBy;
                  this.sortDir = sd as RequestSortDir;
                  this.page = 1;
                  void this.fetchRequests();
                }}
              >
                <option value="ts:desc">Sort: Latest First</option>
                <option value="ts:asc">Sort: Oldest First</option>
                <option value="tot_dur:desc">Sort: Slowest Total</option>
                <option value="ttft_sec:desc">Sort: Highest TTFT</option>
                <option value="cost_usd:desc">Sort: Highest Cost</option>
                <option value="ctx_pct:desc">Sort: Largest Context %</option>
                <option value="tps:desc">Sort: Fastest TPS</option>
              </select>
              <aura-icon name="chevron_down" size="16"></aura-icon>
            </div>

            <m3e-filter-chip-set multi>
              <m3e-filter-chip
                ?selected=${this.cacheFilter === 'issues'}
                @click=${() => {
                  this.cacheFilter = this.cacheFilter === 'issues' ? '' : 'issues';
                  this.page = 1;
                  void this.fetchRequests();
                }}
              >
                Cache Issues
              </m3e-filter-chip>
              <m3e-filter-chip
                ?selected=${this.cacheFilter === 'break'}
                @click=${() => {
                  this.cacheFilter = this.cacheFilter === 'break' ? '' : 'break';
                  this.page = 1;
                  void this.fetchRequests();
                }}
              >
                Breaks Only
              </m3e-filter-chip>
              <m3e-filter-chip
                ?selected=${this.minTtftFilter === 3}
                @click=${() => {
                  this.minTtftFilter = this.minTtftFilter === 3 ? 0 : 3;
                  this.page = 1;
                  void this.fetchRequests();
                }}
              >
                TTFT ≥ 3s
              </m3e-filter-chip>
              <m3e-filter-chip
                ?selected=${this.sourceFilter === 'cli'}
                @click=${() => {
                  this.sourceFilter = this.sourceFilter === 'cli' ? '' : 'cli';
                  this.page = 1;
                  void this.fetchRequests();
                }}
              >
                CLI Only
              </m3e-filter-chip>
            </m3e-filter-chip-set>

            ${this.conversationFilter
              ? html`
                  <m3e-button
                    variant="tonal"
                    size="extra-small"
                    @click=${() => {
                      this.conversationFilter = '';
                      this.page = 1;
                      void this.fetchRequests();
                    }}
                  >
                    Session: ${this.conversationFilter.slice(0, 8)} ✕
                  </m3e-button>
                `
              : null}
            ${this.bucketStartTs > 0
              ? html`
                  <m3e-button
                    variant="tonal"
                    size="extra-small"
                    @click=${() => {
                      this.bucketStartTs = 0;
                      this.bucketEndTs = 0;
                      this.page = 1;
                      void this.fetchRequests();
                    }}
                  >
                    Clear Bucket Zoom ✕
                  </m3e-button>
                `
              : null}
          </div>
        </div>

        <!-- Summary Strip -->
        <div class="summary-strip tabular-nums">
          <div class="stat-tile">
            <div class="stat-k">Matched Requests</div>
            <div class="stat-v">${formatFullNumber(summary?.totalRequests || 0)}</div>
          </div>
          <div class="stat-tile">
            <div class="stat-k">Total Tokens</div>
            <div class="stat-v">${formatCompactNumber(summary?.totalTokens || 0, 2)}</div>
          </div>
          <div class="stat-tile">
            <div class="stat-k">Est. Cost</div>
            <div class="stat-v">$${(summary?.totalCostUsd || 0).toFixed(3)}</div>
          </div>
          <div class="stat-tile">
            <div class="stat-k">Cache Hit</div>
            <div class="stat-v" style="color:var(--aura-tier-healthy)">
              ${summary?.cacheEfficiency || 0}%
            </div>
          </div>
          <div class="stat-tile">
            <div class="stat-k">Avg TTFT / TPS</div>
            <div class="stat-v">
              ${(summary?.avgTtftSec || 0).toFixed(2)}s · ${summary?.weightedTps || 0}
            </div>
          </div>
          <div class="stat-tile">
            <div class="stat-k">Cache Breaks</div>
            <div
              class="stat-v"
              style="color:${(summary?.breakCount || 0) > 0 ? 'var(--aura-tier-break)' : 'inherit'}"
            >
              ${summary?.breakCount || 0}
            </div>
          </div>
        </div>

        ${this.showTrendChart
          ? html`
              <aura-request-trend-chart
                .series=${res?.chartSeries || []}
                @bucket-select=${(e: CustomEvent<RequestsChartPoint>) => this.onBucketSelect(e.detail)}
              ></aura-request-trend-chart>
            `
          : null}

        <!-- Paginated Request Table (Unconstrained Flow) -->
        <div class="table-card tabular-nums">
          <div class="table-head-bar">
            <span>
              Page <b>${this.page}</b> · Showing <b>${items.length}</b> of
              <b>${formatFullNumber(res?.totalCount || 0)}</b> indexed requests
            </span>
            <span>Click any row to inspect metadata & protobuf context</span>
          </div>

          <div class="table-scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col" class="sortable">
                    <button type="button" @click=${() => this.toggleSort('ts')}>
                      Time ${this.renderSortArrow('ts')}
                    </button>
                  </th>
                  <th scope="col">Session & Project</th>
                  <th scope="col" class="sortable">
                    <button type="button" @click=${() => this.toggleSort('ctx_pct')}>
                      Model & Context ${this.renderSortArrow('ctx_pct')}
                    </button>
                  </th>
                  <th scope="col" class="sortable">
                    <button type="button" @click=${() => this.toggleSort('in_tok')}>
                      Tokens (In / Cache / Out) ${this.renderSortArrow('in_tok')}
                    </button>
                  </th>
                  <th scope="col">Cache</th>
                  <th scope="col" class="sortable">
                    <button type="button" @click=${() => this.toggleSort('tot_dur')}>
                      TTFT / TPS / Total ${this.renderSortArrow('tot_dur')}
                    </button>
                  </th>
                  <th scope="col" class="sortable">
                    <button type="button" @click=${() => this.toggleSort('cost_usd')}>
                      Cost ${this.renderSortArrow('cost_usd')}
                    </button>
                  </th>
                  <th scope="col">Tools</th>
                </tr>
              </thead>
              <tbody>
                ${this.loading && items.length === 0
                  ? html`<tr><td colspan="8" class="empty-row">Querying indexed requests...</td></tr>`
                  : items.length === 0
                    ? html`<tr><td colspan="8" class="empty-row">No requests match current filters.</td></tr>`
                    : items.map((r) => {
                        const rowKey = `${r.conversationId}:${r.genSeq}`;
                        const isSel = this.selectedKey === rowKey;
                        return html`
                          <tr
                            class="${isSel ? 'selected' : ''}"
                            tabindex="0"
                            @click=${() => this.openInspector(r.conversationId, r.genSeq)}
                            @keydown=${(e: KeyboardEvent) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                void this.openInspector(r.conversationId, r.genSeq);
                              }
                            }}
                          >
                            <td>
                              <div class="cell-main">${this.formatTime(r.ts)}</div>
                              <div class="cell-sub">${r.source.toUpperCase()} · #${r.genSeq}</div>
                            </td>
                            <td>
                              <div class="cell-main" title="${r.conversationTitle}">
                                ${r.isSubagent ? `↳ [${r.agentName || 'sub'}] ` : ''}${r.conversationTitle}
                              </div>
                              <div class="cell-sub">${r.projectName} · ${r.account}</div>
                            </td>
                            <td>
                              <div class="cell-main">${r.modelName}</div>
                              <div class="cell-sub">
                                Ctx ${formatCompactNumber(r.ctx)}${r.ctxPct > 0 ? ` (${r.ctxPct}%)` : ''}
                              </div>
                            </td>
                            <td>
                              <div>
                                ${formatCompactNumber(r.inTok)} /
                                <span style="color:var(--aura-tier-healthy)">${formatCompactNumber(r.cacheRead)}</span> /
                                ${formatCompactNumber(r.outTok)}
                              </div>
                              ${this.renderTokenMiniBar(r)}
                            </td>
                            <td>
                              <span class="badge tier-${r.cacheTier}">
                                ${r.cacheHitPct !== null ? `${r.cacheHitPct}%` : r.cacheTier}
                              </span>
                            </td>
                            <td>
                              <div class="cell-main">${r.ttftSec.toFixed(2)}s · ${r.tps} tok/s</div>
                              <div class="cell-sub">Total ${r.totDur.toFixed(2)}s</div>
                            </td>
                            <td>$${r.costUsd.toFixed(4)}</td>
                            <td>
                              ${r.toolCount > 0
                                ? html`<span class="badge">${r.tools[0]?.rawName}${r.toolCount > 1 ? ` +${r.toolCount - 1}` : ''}</span>`
                                : html`<span style="opacity:.45">-</span>`}
                            </td>
                          </tr>
                        `;
                      })}
              </tbody>
            </table>
          </div>

          <div class="paginator-bar">
            <span style="font-size:12px;color:var(--md-sys-color-on-surface-variant)">
              Page ${this.page} · Showing ${items.length} of ${formatFullNumber(res?.totalCount || 0)}
            </span>
            <aura-paginator
              length=${res?.totalCount || 0}
              page-index=${Math.max(0, this.page - 1)}
              page-size=${this.pageSize}
              page-sizes="25,50,100"
              @page=${(e: CustomEvent<{ pageIndex: number; pageSize: number }>) => {
                this.page = e.detail.pageIndex + 1;
                if (typeof e.detail.pageSize === 'number') {
                  this.pageSize = e.detail.pageSize;
                }
                void this.fetchRequests();
              }}
            ></aura-paginator>
          </div>
        </div>
      </div>
    `;

    if (!inspectorOpen) {
      return mainContent;
    }

    return html`
      <div class="split-grid">
        ${mainContent}
        <div
          class="drawer-backdrop"
          @click=${() => {
            this.selectedKey = '';
            this.detail = null;
          }}
        ></div>
        <div class="inspector-col">
          <aura-request-inspector
            .detail=${this.detail}
            .loading=${this.detailLoading}
            @close=${() => {
              this.selectedKey = '';
              this.detail = null;
            }}
            @select-step=${(e: CustomEvent<{ conversationId: string; genSeq: number }>) =>
              this.openInspector(e.detail.conversationId, e.detail.genSeq)}
          ></aura-request-inspector>
        </div>
      </div>
    `;
  }
}

if (!customElements.get('aura-requests-view')) {
  customElements.define('aura-requests-view', AuraRequestsViewElement);
}
