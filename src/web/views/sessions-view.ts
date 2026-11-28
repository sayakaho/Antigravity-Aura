import { css, html, LitElement } from 'lit';
import '@m3e/web/button';
import '@m3e/web/chips';
import '@m3e/web/loading-indicator';
import '@m3e/web/switch';
import { buildSessionOverviewSeries } from '../../shared/cache-health';
import { formatCompactNumber, formatFullNumber } from '../../shared/format';
import { computeStepTps } from '../../shared/tps';
import type {
  RequestDetailResponse,
  SessionAnalyticsData,
  SessionListItem,
  SessionsQueryResponse
} from '../../types';
import '../components/charts';
import '../components/paginator';
import '../components/request-inspector';
import type { AuraWebDataClient } from '../data-client';

export class AuraSessionsViewElement extends LitElement {
  static properties = {
    client: { type: Object },
    loading: { type: Boolean, state: true },
    sessionsRes: { type: Object, state: true },
    selectedConvId: { type: String, state: true },
    sessionDetail: { type: Object, state: true },
    sessionLoading: { type: Boolean, state: true },
    searchQuery: { type: String, state: true },
    includeSubagents: { type: Boolean, state: true },
    page: { type: Number, state: true },
    pageSize: { type: Number, state: true },
    inspectorDetail: { type: Object, state: true },
    inspectorLoading: { type: Boolean, state: true },
    inspectorOpen: { type: Boolean, state: true },
    hoverStepIdx: { type: Number, state: true }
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
    .layout-grid {
      display: grid;
      grid-template-columns: minmax(300px, 370px) minmax(0, 1fr);
      gap: 18px;
      align-items: start;
    }
    @media (max-width: 1024px) {
      .layout-grid {
        grid-template-columns: minmax(0, 1fr);
      }
    }
    .dir-col {
      display: flex;
      flex-direction: column;
      gap: 12px;
      min-width: 0;
    }
    .detail-col {
      position: sticky;
      top: 16px;
      max-height: calc(100dvh - 32px);
      overflow-y: auto;
      overscroll-behavior: contain;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    @media (max-width: 1024px) {
      .detail-col {
        position: static;
        max-height: none;
        overflow-y: visible;
      }
    }
    .filter-bar {
      background: var(--md-sys-color-surface-container-low);
      border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 28%, transparent);
      border-radius: var(--aura-shape-xl, 28px);
      padding: 14px 16px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .search-box {
      width: 100%;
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
    .session-list {
      display: flex;
      flex-direction: column;
      gap: 9px;
    }
    .session-card {
      background: var(--md-sys-color-surface-container-low);
      border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 26%, transparent);
      border-radius: 20px;
      padding: 14px 16px;
      cursor: pointer;
      transition: background 140ms ease, transform 180ms var(--aura-spring, ease);
    }
    .session-card:hover {
      background: var(--md-sys-color-surface-container);
      transform: translateY(-1px);
    }
    .session-card.selected {
      background: var(--md-sys-color-primary-container);
      color: var(--md-sys-color-on-primary-container);
      border-color: transparent;
    }
    .session-title {
      font-size: 14px;
      font-weight: 700;
      margin-bottom: 6px;
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 8px;
      line-height: 1.3;
    }
    .session-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      font-size: 11.5px;
      opacity: 0.85;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      padding: 2px 8px;
      border-radius: 9999px;
      font-size: 11px;
      font-weight: 600;
      background: var(--md-sys-color-secondary-container);
      color: var(--md-sys-color-on-secondary-container);
      flex-shrink: 0;
    }
    .waterfall-card {
      background: var(--md-sys-color-surface-container-low);
      border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 28%, transparent);
      border-radius: var(--aura-shape-xl, 28px);
      padding: 20px;
    }
    .wf-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
      margin: 16px 0 8px 0;
    }
    .wf-legend {
      display: flex;
      gap: 12px;
      font-size: 11.5px;
      color: var(--md-sys-color-on-surface-variant);
    }
    .wf-legend span {
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .wf-dot {
      width: 9px;
      height: 9px;
      border-radius: 9999px;
      display: inline-block;
    }
    .wf-row {
      display: grid;
      grid-template-columns: 76px minmax(0, 1fr) 145px;
      align-items: center;
      gap: 10px;
      padding: 8px 10px;
      border-radius: 12px;
      cursor: pointer;
      font-size: 12px;
      transition: background 120ms ease;
    }
    .wf-row:hover {
      background: var(--md-sys-color-surface-container);
    }
    .wf-track {
      height: 11px;
      border-radius: 9999px;
      background: var(--md-sys-color-surface-container-highest);
      overflow: hidden;
      display: flex;
    }
    .wf-ttft {
      background: #f59e0b;
    }
    .wf-stream {
      background: var(--md-sys-color-primary);
    }
    .wf-hover-bar {
      margin-top: 8px;
      padding: 8px 12px;
      border-radius: 12px;
      background: var(--md-sys-color-surface-container);
      font-size: 12px;
      color: var(--md-sys-color-on-surface);
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
    }
    .empty {
      padding: 48px 16px;
      text-align: center;
      color: var(--md-sys-color-on-surface-variant);
      font-size: 13px;
    }
  `;

  declare client: AuraWebDataClient;
  declare loading: boolean;
  declare sessionsRes: SessionsQueryResponse | null;
  declare selectedConvId: string;
  declare sessionDetail: SessionAnalyticsData | null;
  declare sessionLoading: boolean;
  declare searchQuery: string;
  declare includeSubagents: boolean;
  declare page: number;
  declare pageSize: number;
  declare inspectorDetail: RequestDetailResponse | null;
  declare inspectorLoading: boolean;
  declare inspectorOpen: boolean;
  declare hoverStepIdx: number;

  private searchTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    super();
    this.loading = false;
    this.sessionsRes = null;
    this.selectedConvId = '';
    this.sessionDetail = null;
    this.sessionLoading = false;
    this.searchQuery = '';
    this.includeSubagents = false;
    this.page = 1;
    this.pageSize = 25;
    this.inspectorDetail = null;
    this.inspectorLoading = false;
    this.inspectorOpen = false;
    this.hoverStepIdx = -1;
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.fetchSessions();
  }

  public async openSession(convId: string): Promise<void> {
    this.selectedConvId = convId;
    this.inspectorOpen = false;
    await this.loadSessionDetail(convId);
  }

  public async fetchSessions(force = false): Promise<void> {
    if (!this.client) return;
    this.loading = true;
    try {
      this.sessionsRes = await this.client.querySessions({
        search: this.searchQuery || undefined,
        includeSubagents: this.includeSubagents,
        page: this.page,
        pageSize: this.pageSize
      });
      if (!this.selectedConvId && this.sessionsRes.items.length > 0) {
        this.selectedConvId = this.sessionsRes.items[0].conversationId;
        void this.loadSessionDetail(this.selectedConvId, force);
      }
    } finally {
      this.loading = false;
    }
  }

  private async loadSessionDetail(convId: string, force = false): Promise<void> {
    if (!convId || !this.client) return;
    this.sessionLoading = true;
    try {
      this.sessionDetail = await this.client.getSessionDetails(convId, force);
    } finally {
      this.sessionLoading = false;
    }
  }

  private async inspectStep(convId: string, genSeq: number) {
    this.inspectorOpen = true;
    this.inspectorLoading = true;
    try {
      this.inspectorDetail = await this.client.getRequestDetail(convId, genSeq);
    } finally {
      this.inspectorLoading = false;
    }
  }

  private onSearch(val: string) {
    this.searchQuery = val;
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.page = 1;
      void this.fetchSessions();
    }, 220);
  }

  render() {
    const items = this.sessionsRes?.items || [];
    const selectedMeta: SessionListItem | undefined = items.find(
      (s) => s.conversationId === this.selectedConvId
    );
    const steps = this.sessionDetail?.steps || [];
    const overviewSteps = buildSessionOverviewSeries(steps);
    const maxDur = Math.max(0.5, ...steps.map((s) => s.totDur || s.ttft + s.stream));

    const timelineBars = overviewSteps.map((st, idx) => ({
      label: `#${idx + 1}`,
      sublabel: `Step ${st.idx}`,
      inTok: st.inTok,
      cacheRead: st.cacheRead,
      outTok: st.outTok,
      thinkTok: st.thinkTok,
      requests: 1,
      tps: Math.round(computeStepTps(st.outTok, st.ttft, st.stream, st.totDur).displayTps),
      ttft: st.ttft,
      cacheHitPct: st.cacheHitRate,
      isBreak: st.isCacheBreak
    }));

    const hovStep = this.hoverStepIdx >= 0 ? steps[this.hoverStepIdx] : null;
    const hovOverview = this.hoverStepIdx >= 0 ? overviewSteps[this.hoverStepIdx] : null;

    return html`
      <div class="layout-grid">
        <!-- Left: Sessions Directory -->
        <div class="dir-col">
          <div class="filter-bar">
            <div class="search-box">
              <aura-icon name="search" size="18"></aura-icon>
              <input
                id="sess-search-input"
                name="sessionSearch"
                aria-label="Search sessions"
                type="search"
                placeholder="Search title, ID, project..."
                .value=${this.searchQuery}
                @input=${(e: Event) => this.onSearch((e.target as HTMLInputElement).value)}
              />
            </div>
            <label style="display:inline-flex;align-items:center;justify-content:space-between;font-size:12.5px;cursor:pointer;">
              <span>Include Subagent Threads</span>
              <m3e-switch
                ?checked=${this.includeSubagents}
                @change=${(e: Event) => {
                  this.includeSubagents = Boolean((e.target as HTMLInputElement).checked);
                  this.page = 1;
                  void this.fetchSessions();
                }}
              ></m3e-switch>
            </label>
          </div>

          <div class="session-list tabular-nums">
            ${this.loading && items.length === 0
              ? html`<div class="empty"><m3e-loading-indicator variant="contained"></m3e-loading-indicator></div>`
              : items.length === 0
                ? html`<div class="empty">No indexed sessions found.</div>`
                : items.map(
                    (s) => html`
                      <div
                        class="session-card ${this.selectedConvId === s.conversationId ? 'selected' : ''}"
                        @click=${() => {
                          this.selectedConvId = s.conversationId;
                          this.inspectorOpen = false;
                          void this.loadSessionDetail(s.conversationId);
                        }}
                      >
                        <div class="session-title">
                          <span>${s.isSubagent ? `↳ [${s.agentName || 'sub'}] ` : ''}${s.title}</span>
                          <span class="pill">$${s.costUsd.toFixed(3)}</span>
                        </div>
                        <div class="session-meta">
                          <span>${s.projectName}</span>
                          <span>${s.requests} reqs</span>
                          <span>${formatCompactNumber(s.totalTokens)} tok</span>
                          <span>Cache ${s.cacheEfficiency}%</span>
                          ${s.subagentCount > 0 ? html`<span>${s.subagentCount} subagents</span>` : null}
                          ${s.breakCount > 0
                            ? html`<span style="color:var(--aura-tier-break)">${s.breakCount} ${s.breakCount === 1 ? 'break' : 'breaks'}</span>`
                            : null}
                        </div>
                      </div>
                    `
                  )}
          </div>

          <aura-paginator
            length=${this.sessionsRes?.totalCount || 0}
            page-index=${Math.max(0, this.page - 1)}
            page-size=${this.pageSize}
            page-sizes="15,25,50"
            @page=${(e: CustomEvent<{ pageIndex: number; pageSize: number }>) => {
              this.page = e.detail.pageIndex + 1;
              if (typeof e.detail.pageSize === 'number') this.pageSize = e.detail.pageSize;
              void this.fetchSessions();
            }}
          ></aura-paginator>
        </div>

        <!-- Right: Sticky Session Waterfall + Optional Request Inspector -->
        <div class="detail-col">
          ${this.inspectorOpen
            ? html`
                <aura-request-inspector
                  .detail=${this.inspectorDetail}
                  .loading=${this.inspectorLoading}
                  @close=${() => (this.inspectorOpen = false)}
                  @select-step=${(e: CustomEvent<{ conversationId: string; genSeq: number }>) =>
                    this.inspectStep(e.detail.conversationId, e.detail.genSeq)}
                ></aura-request-inspector>
              `
            : this.sessionLoading
              ? html`<div class="empty"><m3e-loading-indicator variant="contained"></m3e-loading-indicator></div>`
              : !this.sessionDetail
                ? html`<div class="empty">Select a session to inspect its request waterfall.</div>`
                : html`
                    <div class="waterfall-card tabular-nums">
                      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:14px;">
                        <div>
                          <h2 style="margin:0;font-size:18px;">
                            ${selectedMeta?.title || this.sessionDetail.cascadeId}
                          </h2>
                          <div style="font-size:12px;color:var(--md-sys-color-on-surface-variant);margin-top:4px;">
                            ${this.sessionDetail.totalRequests} requests ·
                            ${formatFullNumber(this.sessionDetail.totalTokens.total)} tokens ·
                            Cache Hit ${this.sessionDetail.cacheEfficiency}% ·
                            Avg TPS ${this.sessionDetail.avgTokPerSec} ·
                            Avg TTFT ${this.sessionDetail.avgTtft}s
                          </div>
                        </div>
                        <m3e-button
                          variant="tonal"
                          size="small"
                          @click=${() =>
                            this.dispatchEvent(
                              new CustomEvent('filter-requests', {
                                detail: { conversationId: this.sessionDetail!.cascadeId },
                                bubbles: true,
                                composed: true
                              })
                            )}
                        >
                          Open in Requests Table
                        </m3e-button>
                      </div>

                      <aura-timeline-chart
                        .items=${timelineBars}
                        title="Session Context & Cache Hit Progression"
                        ?showCacheOverlay=${true}
                      ></aura-timeline-chart>

                      <div class="wf-head">
                        <h3 style="margin:0;font-size:14px;">
                          Request Waterfall (Click any step to open Request Inspector)
                        </h3>
                        <div class="wf-legend">
                          <span><i class="wf-dot" style="background:#f59e0b"></i>TTFT</span>
                          <span><i class="wf-dot" style="background:var(--md-sys-color-primary)"></i>Stream</span>
                        </div>
                      </div>

                      ${hovStep
                        ? html`
                            <div class="wf-hover-bar">
                              <b>Step #${this.hoverStepIdx} (S${hovStep.idx})</b>
                              <span>TTFT: <b>${hovStep.ttft.toFixed(2)}s</b></span>
                              <span>Stream: <b>${hovStep.stream.toFixed(2)}s</b></span>
                              <span>Total: <b>${(hovStep.totDur || hovStep.ttft + hovStep.stream).toFixed(2)}s</b></span>
                              <span>In: <b>${formatCompactNumber(hovStep.inTok)}</b></span>
                              <span>Cache: <b>${formatCompactNumber(hovStep.cacheRead)}</b></span>
                              <span>Out: <b>${formatCompactNumber(hovStep.outTok)}</b></span>
                              ${hovOverview?.cacheHitRate !== null && hovOverview?.cacheHitRate !== undefined
                                ? html`<span>Hit: <b>${hovOverview.cacheHitRate.toFixed(1)}%</b></span>`
                                : null}
                            </div>
                          `
                        : null}

                      <div style="margin-top:6px;" @mouseleave=${() => (this.hoverStepIdx = -1)}>
                        ${steps.map((st, idx) => {
                          const dur = st.totDur || st.ttft + st.stream;
                          const ttftW = Math.min(100, (st.ttft / maxDur) * 100);
                          const streamW = Math.min(100 - ttftW, (st.stream / maxDur) * 100);
                          const hit = overviewSteps[idx]?.cacheHitRate;
                          return html`
                            <div
                              class="wf-row"
                              @mouseenter=${() => (this.hoverStepIdx = idx)}
                              @click=${() => this.inspectStep(this.sessionDetail!.cascadeId, idx)}
                            >
                              <span><b>#${idx}</b> (S${st.idx})</span>
                              <div class="wf-track">
                                <div class="wf-ttft" style="width:${ttftW.toFixed(1)}%"></div>
                                <div class="wf-stream" style="width:${streamW.toFixed(1)}%"></div>
                              </div>
                              <span style="text-align:right;">
                                ${dur.toFixed(2)}s · ${hit !== null && hit !== undefined ? `${hit.toFixed(0)}%` : '-'}
                              </span>
                            </div>
                          `;
                        })}
                      </div>
                    </div>
                  `}
        </div>
      </div>
    `;
  }
}

if (!customElements.get('aura-sessions-view')) {
  customElements.define('aura-sessions-view', AuraSessionsViewElement);
}
