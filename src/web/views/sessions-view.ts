import { css, html, LitElement } from 'lit';
import '@m3e/web/button';
import '@m3e/web/chips';
import '@m3e/web/loading-indicator';
import '@m3e/web/search';
import '@m3e/web/switch';
import type { M3eSwitchElement } from '@m3e/web/switch';
import { buildSessionOverviewSeries } from '../../shared/cache-health';
import { formatCompactNumber, formatFullNumber } from '../../shared/format';
import { formatHarnessLabel } from '../../shared/harness';
import { computeStepTps } from '../../shared/tps';
import type {
  HarnessId,
  RequestDetailResponse,
  SessionAnalyticsData,
  SessionListItem,
  SessionsQueryResponse
} from '../../types';
import '../ui/charts';
import type { TimelineBarItem } from '../ui/charts';
import '../ui/paginator';
import {
  mergeKnownSources,
  renderSourceFilterChips,
  type SourceFacetItem
} from '../ui/requests-filter-helpers';
import {
  SHARED_BASE_STYLES,
  SHARED_HIDDEN_PANE_STYLES,
  SHARED_PILL_TIER_STYLES,
  SHARED_SEARCH_BAR_STYLES,
  SHARED_WATERFALL_BAR_STYLES
} from '../ui/shared-styles';
import '../components/request-inspector';
import type { AuraRequestInspectorElement } from '../components/request-inspector';
import type { AuraWebDataClient } from '../data-client';

interface PersistedSessionsState {
  searchQuery: string;
  sourceFilter: HarnessId;
  includeSubagents: boolean;
  page: number;
  pageSize: number;
  selectedConvId: string;
}

const SESS_STATE_STORAGE_KEY = 'aura.web.sessState.v1';

export class AuraSessionsViewElement extends LitElement {
  static properties = {
    client: { type: Object },
    loading: { type: Boolean, state: true },
    sessionsError: { type: String, state: true },
    sessionsRes: { type: Object, state: true },
    selectedConvId: { type: String, state: true },
    selectedSessionMeta: { type: Object, state: true },
    sessionDetail: { type: Object, state: true },
    sessionLoading: { type: Boolean, state: true },
    sessionError: { type: String, state: true },
    searchQuery: { type: String, state: true },
    sourceFilter: { type: String, state: true },
    includeSubagents: { type: Boolean, state: true },
    page: { type: Number, state: true },
    pageSize: { type: Number, state: true },
    inspectorDetail: { type: Object, state: true },
    inspectorLoading: { type: Boolean, state: true },
    inspectorError: { type: String, state: true },
    inspectorOpen: { type: Boolean, state: true },
    activeStepSeq: { type: Number, state: true },
    hoverStepIdx: { type: Number, state: true }
  };

  static styles = [
    SHARED_BASE_STYLES,
    SHARED_SEARCH_BAR_STYLES,
    SHARED_PILL_TIER_STYLES,
    SHARED_WATERFALL_BAR_STYLES,
    SHARED_HIDDEN_PANE_STYLES,
    css`
      :host { display: block; }
      .layout-grid { display: grid; grid-template-columns: minmax(300px, 370px) minmax(0, 1fr); gap: 18px; align-items: start; }
      @media (max-width: 1024px) { .layout-grid { grid-template-columns: minmax(0, 1fr); } }
      .dir-col { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
      .detail-col { position: sticky; top: 16px; height: calc(100dvh - 32px); min-width: 0; display: flex; flex-direction: column; overflow: hidden; }
      .detail-stage, .detail-pane { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
      .detail-stage { position: relative; }
      @media (max-width: 1024px) {
        .detail-col { position: static; height: auto; overflow: visible; }
      }
      .filter-bar {
        background: var(--md-sys-color-surface-container-low);
        border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 28%, transparent);
        border-radius: var(--aura-shape-xl, 28px); padding: 14px 16px; display: flex; flex-direction: column; gap: 10px;
      }
      m3e-search-bar.aura-search-bar { width: 100%; }
      .switch-row { display: inline-flex; align-items: center; justify-content: space-between; font-size: 12.5px; cursor: pointer; }
      .session-list { display: flex; flex-direction: column; gap: 9px; }
      .session-card {
        width: 100%; font: inherit; color: inherit; text-align: left;
        background: var(--md-sys-color-surface-container-low);
        border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 26%, transparent);
        border-radius: 20px; padding: 14px 16px; cursor: pointer;
        transition: background 140ms ease, transform 180ms var(--aura-spring, ease);
      }
      .session-card:hover { background: var(--md-sys-color-surface-container); transform: translateY(-1px); }
      @media (prefers-reduced-motion: reduce) { .session-card:hover { transform: none; } }
      .session-card.selected { background: var(--md-sys-color-primary-container); color: var(--md-sys-color-on-primary-container); border-color: transparent; }
      .session-title { font-size: 14px; font-weight: 700; margin-bottom: 6px; display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; line-height: 1.3; }
      .session-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 11.5px; opacity: 0.85; }
      .source-tag { display: inline-flex; align-items: center; padding: 1px 7px; border-radius: 9999px; font-size: 10.5px; font-weight: 600; background: var(--md-sys-color-surface-container-highest); color: var(--md-sys-color-on-surface); }
      .pill { flex-shrink: 0; }
      .waterfall-card {
        background: var(--md-sys-color-surface-container-low);
        border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 28%, transparent);
        border-radius: var(--aura-shape-xl, 28px); padding: 20px; display: flex; flex-direction: column; max-height: 100%; min-height: 0; overflow: hidden;
      }
      .wf-card-header { flex-shrink: 0; display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
      .wf-card-header h2 { margin: 0; font-size: 18px; line-height: 1.3; }
      .wf-card-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
      .wf-summary-line { font-size: 12px; color: var(--md-sys-color-on-surface-variant); margin-top: 4px; }
      .wf-chart-slot { flex-shrink: 0; }
      .wf-head { flex-shrink: 0; display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin: 14px 0 8px 0; }
      .wf-legend { display: flex; gap: 12px; font-size: 11.5px; color: var(--md-sys-color-on-surface-variant); }
      .wf-legend span { display: inline-flex; align-items: center; gap: 5px; }
      .wf-dot { width: 9px; height: 9px; border-radius: 9999px; display: inline-block; flex-shrink: 0; }
      .wf-hover-bar {
        flex-shrink: 0; min-height: 36px; padding: 7px 12px; border-radius: 12px;
        background: var(--md-sys-color-surface-container); font-size: 12px; color: var(--md-sys-color-on-surface);
        display: flex; align-items: center; flex-wrap: wrap; gap: 10px 12px;
      }
      .wf-hover-bar.is-idle { color: var(--md-sys-color-on-surface-variant); }
      .wf-scroll {
        position: relative; flex: 0 1 auto; min-height: 0; margin-top: 8px; overflow-y: auto;
        overscroll-behavior: contain; padding-inline-end: 4px; scroll-padding-block: 12px;
        container-type: scroll-state; container-name: wf-scroll;
      }
      .wf-scroll::before, .wf-scroll::after {
        content: ''; display: block; position: sticky; block-size: 0.75rem; z-index: 1;
        pointer-events: none; opacity: 0; transition: opacity 180ms ease;
      }
      .wf-scroll::before { inset-block-start: 0; margin-block-end: -0.75rem; background: radial-gradient(farthest-side at 50% 0, rgb(0 0 0 / 0.16), transparent); }
      .wf-scroll::after { inset-block-end: 0; margin-block-start: -0.75rem; background: radial-gradient(farthest-side at 50% 100%, rgb(0 0 0 / 0.16), transparent); }
      @container wf-scroll scroll-state(scrollable: block-start) { .wf-scroll::before { opacity: 1; } }
      @container wf-scroll scroll-state(scrollable: block-end) { .wf-scroll::after { opacity: 1; } }
      @media (max-width: 1024px) {
        .wf-scroll { max-height: min(28rem, 55dvh); }
        .inspector-pane aura-request-inspector { max-height: min(46rem, 82dvh); }
      }
      .wf-row {
        width: 100%; border: none; background: transparent; color: inherit; font: inherit; text-align: left;
        display: grid; grid-template-columns: minmax(84px, auto) minmax(0, 1fr) 145px; align-items: center;
        gap: 10px; min-block-size: 2.25rem; padding: 7px 10px; border-radius: 12px; cursor: pointer;
        font-size: 12px; transition: background 120ms ease;
      }
      .wf-row:hover { background: var(--md-sys-color-surface-container); }
      .wf-row.selected { background: color-mix(in srgb, var(--md-sys-color-primary-container) 78%, transparent); color: var(--md-sys-color-on-primary-container); box-shadow: inset 3px 0 0 var(--md-sys-color-primary); }
      .wf-row.selected:hover { background: var(--md-sys-color-primary-container); }
      .wf-step-label { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
      .wf-track { height: 11px; border-radius: 9999px; background: var(--md-sys-color-surface-container-highest); overflow: hidden; display: flex; }
      .wf-metrics { text-align: right; white-space: nowrap; }
      .empty-card {
        background: var(--md-sys-color-surface-container-low);
        border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 28%, transparent);
        border-radius: var(--aura-shape-xl, 28px);
      }
      .empty, .empty-card {
        padding: 48px 16px; text-align: center; color: var(--md-sys-color-on-surface-variant);
        font-size: 13px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px;
      }
    `
  ];

  declare client: AuraWebDataClient;
  declare loading: boolean;
  declare sessionsError: string;
  declare sessionsRes: SessionsQueryResponse | null;
  declare selectedConvId: string;
  declare selectedSessionMeta: SessionListItem | null;
  declare sessionDetail: SessionAnalyticsData | null;
  declare sessionLoading: boolean;
  declare sessionError: string;
  declare searchQuery: string;
  declare sourceFilter: HarnessId;
  declare includeSubagents: boolean;
  declare page: number;
  declare pageSize: number;
  declare inspectorDetail: RequestDetailResponse | null;
  declare inspectorLoading: boolean;
  declare inspectorError: string;
  declare inspectorOpen: boolean;
  declare activeStepSeq: number;
  declare hoverStepIdx: number;

  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private listSeq = 0;
  private listAbort: AbortController | null = null;
  private sessionReqSeq = 0;
  private sessionAbort: AbortController | null = null;
  private inspectorReqSeq = 0;
  private inspectorAbort: AbortController | null = null;
  private lastInspectorArgs: { convId: string; genSeq: number } | null = null;
  private savedWfScrollTop = 0;
  private savedChartScrollLeft = 0;
  private inspectorHistoryPushed = false;
  private knownSources: SourceFacetItem[] = [];

  private cachedOverviewSteps: ReturnType<typeof buildSessionOverviewSeries> = [];
  private cachedTimelineBars: TimelineBarItem[] = [];
  private cachedMaxDur = 0.5;

  private readonly handlePopState = (e: PopStateEvent) => {
    const stateStep = (e.state as { auraSessionInspector?: { convId?: string; genSeq?: number } } | null)?.auraSessionInspector;
    if (this.inspectorOpen && !stateStep) {
      this.inspectorHistoryPushed = false;
      void this.closeInspectorToWaterfall();
    } else if (!this.inspectorOpen && stateStep?.convId === this.selectedConvId && typeof stateStep.genSeq === 'number') {
      this.inspectorHistoryPushed = true;
      void this.inspectStep(stateStep.convId, stateStep.genSeq, { pushHistory: false, focusBack: false });
    }
  };

  constructor() {
    super();
    this.loading = false;
    this.sessionsError = '';
    this.sessionsRes = null;
    this.selectedConvId = '';
    this.selectedSessionMeta = null;
    this.sessionDetail = null;
    this.sessionLoading = false;
    this.sessionError = '';
    this.searchQuery = '';
    this.sourceFilter = '';
    this.includeSubagents = false;
    this.page = 1;
    this.pageSize = 25;
    this.inspectorDetail = null;
    this.inspectorLoading = false;
    this.inspectorError = '';
    this.inspectorOpen = false;
    this.activeStepSeq = -1;
    this.hoverStepIdx = -1;
    this.restoreState();
    this.knownSources = mergeKnownSources(this.knownSources, [], this.sourceFilter);
  }

  connectedCallback(): void {
    super.connectedCallback();
    if (typeof window !== 'undefined') window.addEventListener('popstate', this.handlePopState);
    void this.fetchSessions();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    if (typeof window !== 'undefined') window.removeEventListener('popstate', this.handlePopState);
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    this.listAbort?.abort();
    this.sessionAbort?.abort();
    this.inspectorAbort?.abort();
    this.listAbort = null;
    this.sessionAbort = null;
    this.inspectorAbort = null;
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('sessionDetail')) {
      const steps = this.sessionDetail?.steps || [];
      this.cachedOverviewSteps = buildSessionOverviewSeries(steps);
      this.cachedMaxDur = Math.max(0.5, ...steps.map((s) => s.totDur || s.ttft + s.stream));
      this.cachedTimelineBars = this.cachedOverviewSteps.map((st, idx) => ({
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
    }
  }

  private restoreState(): void {
    try {
      const raw = localStorage.getItem(SESS_STATE_STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as Partial<PersistedSessionsState>;
      if (typeof saved.searchQuery === 'string') this.searchQuery = saved.searchQuery;
      if (typeof saved.sourceFilter === 'string') this.sourceFilter = saved.sourceFilter;
      if (typeof saved.includeSubagents === 'boolean') this.includeSubagents = saved.includeSubagents;
      if (typeof saved.page === 'number' && saved.page >= 1) this.page = saved.page;
      if (typeof saved.pageSize === 'number' && saved.pageSize >= 10) this.pageSize = saved.pageSize;
      if (typeof saved.selectedConvId === 'string') this.selectedConvId = saved.selectedConvId;
    } catch {}
  }

  private persistState(): void {
    try {
      const payload: PersistedSessionsState = {
        searchQuery: this.searchQuery,
        sourceFilter: this.sourceFilter,
        includeSubagents: this.includeSubagents,
        page: this.page,
        pageSize: this.pageSize,
        selectedConvId: this.selectedConvId
      };
      localStorage.setItem(SESS_STATE_STORAGE_KEY, JSON.stringify(payload));
    } catch {}
  }

  private clearInspectorHistoryFlag(): void {
    if (!this.inspectorHistoryPushed || typeof window === 'undefined' || !window.history?.replaceState) {
      this.inspectorHistoryPushed = false;
      return;
    }
    const cur = window.history.state && typeof window.history.state === 'object' ? { ...(window.history.state as Record<string, unknown>) } : {};
    delete cur.auraSessionInspector;
    window.history.replaceState(cur, '');
    this.inspectorHistoryPushed = false;
  }

  private captureWaterfallScroll(): void {
    const wfScroll = this.renderRoot.querySelector('.wf-scroll') as HTMLElement | null;
    if (wfScroll) this.savedWfScrollTop = wfScroll.scrollTop;
    const chartEl = this.renderRoot.querySelector('aura-timeline-chart') as HTMLElement | null;
    const chartScroll = chartEl?.shadowRoot?.querySelector('.svg-scroll') as HTMLElement | null;
    if (chartScroll) this.savedChartScrollLeft = chartScroll.scrollLeft;
  }

  public async openSession(convId: string): Promise<void> {
    this.clearInspectorHistoryFlag();
    this.selectedConvId = convId;
    this.selectedSessionMeta = this.sessionsRes?.items.find((s) => s.conversationId === convId) || null;
    this.inspectorOpen = false;
    this.inspectorDetail = null;
    this.inspectorError = '';
    this.activeStepSeq = -1;
    this.hoverStepIdx = -1;
    this.savedWfScrollTop = 0;
    this.savedChartScrollLeft = 0;
    this.persistState();
    await this.loadSessionDetail(convId);
  }

  public async fetchSessions(force = false): Promise<void> {
    if (!this.client) return;
    this.listAbort?.abort();
    const controller = new AbortController();
    this.listAbort = controller;
    const seq = ++this.listSeq;
    this.loading = true;
    this.sessionsError = '';
    try {
      const res = await this.client.querySessions(
        {
          search: this.searchQuery || undefined,
          source: this.sourceFilter || undefined,
          includeSubagents: this.includeSubagents,
          page: this.page,
          pageSize: this.pageSize
        },
        { signal: controller.signal }
      );
      if (seq !== this.listSeq) return;
      this.knownSources = mergeKnownSources(
        this.knownSources,
        (res.sources || []).map((s) => ({ source: s.source, label: formatHarnessLabel(s.source, true), count: s.count })),
        this.sourceFilter
      );
      this.sessionsRes = res;
      const matched = res.items.find((s) => s.conversationId === this.selectedConvId);
      if (matched) this.selectedSessionMeta = matched;
      if (this.selectedConvId && ((force && !this.sessionLoading) || (!this.sessionDetail && !this.sessionLoading))) {
        void this.loadSessionDetail(this.selectedConvId, force);
      } else if (!this.selectedConvId && res.items.length > 0) {
        this.selectedConvId = res.items[0].conversationId;
        this.selectedSessionMeta = res.items[0];
        this.persistState();
        void this.loadSessionDetail(this.selectedConvId, force);
      }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) return;
      if (seq === this.listSeq) {
        this.sessionsError = err instanceof Error ? err.message : 'Failed to query sessions.';
      }
    } finally {
      if (seq === this.listSeq) this.loading = false;
    }
  }

  private async loadSessionDetail(convId: string, force = false): Promise<void> {
    if (!convId || !this.client) return;
    this.sessionAbort?.abort();
    const controller = new AbortController();
    this.sessionAbort = controller;
    const reqSeq = ++this.sessionReqSeq;
    this.sessionLoading = true;
    this.sessionError = '';
    try {
      const detail = await this.client.getSessionDetails(convId, force, { signal: controller.signal });
      if (reqSeq !== this.sessionReqSeq) return;
      this.sessionDetail = detail;
      if (!detail) this.sessionError = 'Unable to load analytics for this session.';
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) return;
      if (reqSeq === this.sessionReqSeq) {
        this.sessionError = err instanceof Error ? err.message : 'Failed to load session detail.';
      }
    } finally {
      if (reqSeq === this.sessionReqSeq) this.sessionLoading = false;
    }
  }

  private async inspectStep(
    convId: string,
    genSeq: number,
    options: { pushHistory?: boolean; focusBack?: boolean } = {}
  ): Promise<void> {
    const { pushHistory = !this.inspectorOpen, focusBack = !this.inspectorOpen } = options;
    if (!this.inspectorOpen) this.captureWaterfallScroll();
    this.inspectorAbort?.abort();
    const controller = new AbortController();
    this.inspectorAbort = controller;
    const reqSeq = ++this.inspectorReqSeq;
    this.lastInspectorArgs = { convId, genSeq };
    this.activeStepSeq = genSeq;
    this.inspectorOpen = true;
    this.inspectorLoading = true;
    this.inspectorError = '';

    if (typeof window !== 'undefined') {
      const curState = window.history.state && typeof window.history.state === 'object' ? (window.history.state as Record<string, unknown>) : {};
      if (pushHistory && window.history?.pushState && !this.inspectorHistoryPushed) {
        window.history.pushState({ ...curState, auraSessionInspector: { convId, genSeq } }, '');
        this.inspectorHistoryPushed = true;
      } else if (this.inspectorHistoryPushed && window.history?.replaceState) {
        window.history.replaceState({ ...curState, auraSessionInspector: { convId, genSeq } }, '');
      }
    }

    if (focusBack) {
      void this.updateComplete.then(() => {
        (this.renderRoot.querySelector('aura-request-inspector') as AuraRequestInspectorElement | null)?.focusCloseButton();
      });
    }

    try {
      const detail = await this.client.getRequestDetail(convId, genSeq, { signal: controller.signal });
      if (reqSeq !== this.inspectorReqSeq) return;
      this.inspectorDetail = detail;
      if (!detail) this.inspectorError = 'Request detail is unavailable for this step.';
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) return;
      if (reqSeq === this.inspectorReqSeq) {
        this.inspectorError = err instanceof Error ? err.message : 'Failed to load step detail.';
      }
    } finally {
      if (reqSeq === this.inspectorReqSeq) this.inspectorLoading = false;
    }
  }

  private requestCloseInspector(): void {
    if (!this.inspectorOpen) return;
    if (this.inspectorHistoryPushed && typeof window !== 'undefined' && window.history?.back) {
      window.history.back();
      return;
    }
    void this.closeInspectorToWaterfall();
  }

  private async closeInspectorToWaterfall(): Promise<void> {
    this.inspectorAbort?.abort();
    this.inspectorOpen = false;
    this.inspectorError = '';
    await this.updateComplete;

    const wfScroll = this.renderRoot.querySelector('.wf-scroll') as HTMLElement | null;
    if (wfScroll) wfScroll.scrollTop = this.savedWfScrollTop;
    const chartEl = this.renderRoot.querySelector('aura-timeline-chart') as HTMLElement | null;
    const chartScroll = chartEl?.shadowRoot?.querySelector('.svg-scroll') as HTMLElement | null;
    if (chartScroll) chartScroll.scrollLeft = this.savedChartScrollLeft;

    if (this.activeStepSeq >= 0) {
      const rowBtn = this.renderRoot.querySelector(`.wf-row[data-seq="${this.activeStepSeq}"]`) as HTMLElement | null;
      if (rowBtn) {
        if (wfScroll) {
          const rowRect = rowBtn.getBoundingClientRect();
          const boxRect = wfScroll.getBoundingClientRect();
          if (rowRect.top < boxRect.top || rowRect.bottom > boxRect.bottom) rowBtn.scrollIntoView({ block: 'nearest' });
        }
        rowBtn.focus({ preventScroll: true });
      }
    }
  }

  private stepInspector(delta: number): void {
    if (!this.sessionDetail) return;
    const targetSeq = this.activeStepSeq + delta;
    if (targetSeq < 0 || targetSeq >= (this.sessionDetail.steps || []).length) return;
    void this.inspectStep(this.sessionDetail.cascadeId, targetSeq, { pushHistory: false, focusBack: false });
  }

  private onSearch(val: string, immediate = false): void {
    this.searchQuery = val;
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    const run = () => {
      this.page = 1;
      this.persistState();
      void this.fetchSessions();
    };
    if (immediate) run();
    else this.searchTimer = setTimeout(run, 220);
  }

  render() {
    const items = this.sessionsRes?.items || [];
    const selectedMeta: SessionListItem | null =
      items.find((s) => s.conversationId === this.selectedConvId) ||
      (this.selectedSessionMeta?.conversationId === this.selectedConvId ? this.selectedSessionMeta : null);
    const steps = this.sessionDetail?.steps || [];
    const overviewSteps = this.cachedOverviewSteps;
    const maxDur = this.cachedMaxDur;

    const previewIdx = this.hoverStepIdx >= 0 ? this.hoverStepIdx : this.activeStepSeq >= 0 ? this.activeStepSeq : -1;
    const previewStep = previewIdx >= 0 ? steps[previewIdx] : null;
    const previewOverview = previewIdx >= 0 ? overviewSteps[previewIdx] : null;
    const sourceItems = mergeKnownSources(
      this.knownSources,
      (this.sessionsRes?.sources || []).map((s) => ({ source: s.source, label: formatHarnessLabel(s.source, true), count: s.count })),
      this.sourceFilter
    );

    return html`
      <div class="layout-grid">
        <div class="dir-col">
          <search aria-label="Search sessions">
            <div class="filter-bar">
              <m3e-search-bar clearable class="aura-search-bar" @clear=${() => this.onSearch('', true)}>
                <aura-icon slot="leading" name="search" size="18" aria-hidden="true"></aura-icon>
                <input
                  slot="input"
                  id="sess-search-input"
                  name="sessionSearch"
                  aria-label="Search sessions"
                  placeholder="Search title, ID, project..."
                  .value=${this.searchQuery}
                  @input=${(e: Event) => this.onSearch((e.target as HTMLInputElement).value)}
                />
              </m3e-search-bar>
              <label class="switch-row">
                <span>Include Subagent Threads</span>
                <m3e-switch
                  icons="selected"
                  ?checked=${this.includeSubagents}
                  @change=${(e: Event) => {
                    this.includeSubagents = Boolean((e.target as M3eSwitchElement).checked);
                    this.page = 1;
                    this.persistState();
                    void this.fetchSessions();
                  }}
                ></m3e-switch>
              </label>
              ${renderSourceFilterChips({
                items: sourceItems,
                activeSource: this.sourceFilter,
                ariaLabel: 'Filter sessions by source',
                allLabel: 'All',
                formatItem: (src) => `${formatHarnessLabel(src.source, true)} (${src.count})`,
                onSelect: (next) => {
                  this.sourceFilter = next;
                  this.page = 1;
                  this.persistState();
                  void this.fetchSessions();
                }
              })}
            </div>
          </search>

          <div class="session-list tabular-nums">
            ${this.loading && items.length === 0
              ? html`<div class="empty"><m3e-loading-indicator variant="contained"></m3e-loading-indicator></div>`
              : this.sessionsError && items.length === 0
                ? html`
                    <div class="empty" role="alert">
                      <span>${this.sessionsError}</span>
                      <m3e-button variant="tonal" size="small" @click=${() => void this.fetchSessions(true)}>Retry</m3e-button>
                    </div>
                  `
                : items.length === 0
                  ? html`<div class="empty">No indexed sessions found.</div>`
                  : items.map((s) => {
                      const isSelected = this.selectedConvId === s.conversationId;
                      return html`
                        <button
                          type="button"
                          class="session-card ${isSelected ? 'selected' : ''}"
                          aria-pressed="${isSelected}"
                          @click=${() => void this.openSession(s.conversationId)}
                        >
                          <div class="session-title">
                            <span>${s.isSubagent ? `↳ [${s.agentName || 'sub'}] ` : ''}${s.title}</span>
                            <span class="pill">$${s.costUsd.toFixed(3)}</span>
                          </div>
                          <div class="session-meta">
                            <span class="source-tag">${formatHarnessLabel(s.source, true)}</span>
                            <span>${s.projectName}</span>
                            <span>${s.requests} reqs</span>
                            <span>${formatCompactNumber(s.totalTokens)} tok</span>
                            <span>Cache ${s.cacheEfficiency}%</span>
                            ${s.subagentCount > 0 ? html`<span>${s.subagentCount} subagents</span>` : null}
                            ${s.breakCount > 0 ? html`<span style="color:var(--aura-tier-break)">${s.breakCount} ${s.breakCount === 1 ? 'break' : 'breaks'}</span>` : null}
                          </div>
                        </button>
                      `;
                    })}
          </div>

          <aura-paginator
            length=${this.sessionsRes?.totalCount || 0}
            page-index=${Math.max(0, this.page - 1)}
            page-size=${this.pageSize}
            page-sizes="15,25,50"
            @page=${(e: CustomEvent<{ pageIndex: number; pageSize: number }>) => {
              this.page = e.detail.pageIndex + 1;
              if (typeof e.detail.pageSize === 'number') this.pageSize = e.detail.pageSize;
              this.persistState();
              void this.fetchSessions();
            }}
          ></aura-paginator>
        </div>

        <div
          class="detail-col"
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === 'Escape' && this.inspectorOpen) {
              e.preventDefault();
              this.requestCloseInspector();
            }
          }}
        >
          <div class="detail-stage">
            <div
              class="detail-pane ${this.inspectorOpen ? 'keep-alive-hidden' : ''}"
              aria-hidden="${this.inspectorOpen ? 'true' : 'false'}"
              ?inert=${this.inspectorOpen}
            >
              ${this.sessionLoading
                ? html`<div class="empty-card"><m3e-loading-indicator variant="contained"></m3e-loading-indicator><span>Loading session waterfall...</span></div>`
                : this.sessionError
                  ? html`
                      <div class="empty-card" role="alert">
                        <aura-icon name="warning" size="26" style="color:var(--aura-tier-break)"></aura-icon>
                        <span>${this.sessionError}</span>
                        <m3e-button variant="tonal" size="small" @click=${() => void this.loadSessionDetail(this.selectedConvId, true)}>Retry</m3e-button>
                      </div>
                    `
                  : !this.sessionDetail
                    ? html`<div class="empty-card">Select a session to inspect its request waterfall.</div>`
                    : html`
                        <div class="waterfall-card tabular-nums">
                          <div class="wf-card-header">
                            <div>
                              <h2>${selectedMeta?.title || this.sessionDetail.cascadeId}</h2>
                              <div class="wf-summary-line">
                                ${this.sessionDetail.totalRequests} requests ·
                                ${formatFullNumber(this.sessionDetail.totalTokens.total)} tokens ·
                                Cache Hit ${this.sessionDetail.cacheEfficiency}% ·
                                Avg TPS ${this.sessionDetail.avgTokPerSec} ·
                                Avg TTFT ${this.sessionDetail.avgTtft}s
                              </div>
                            </div>
                            <div class="wf-card-actions">
                              <m3e-button
                                variant="outlined"
                                size="small"
                                @click=${() =>
                                  this.dispatchEvent(
                                    new CustomEvent('open-session-overview', {
                                      detail: {
                                        conversationId: this.sessionDetail!.cascadeId,
                                        title: selectedMeta?.title || '',
                                        sessionData: this.sessionDetail!
                                      },
                                      bubbles: true,
                                      composed: true
                                    })
                                  )}
                              >
                                Open in Session Overview
                              </m3e-button>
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
                          </div>

                          <div class="wf-chart-slot">
                            <aura-timeline-chart
                              .items=${this.cachedTimelineBars}
                              heading="Session Context & Cache Hit Progression"
                              ?showCacheOverlay=${true}
                            ></aura-timeline-chart>
                          </div>

                          <div class="wf-head">
                            <h3 style="margin:0;font-size:14px;">Request Waterfall (${steps.length})</h3>
                            <div class="wf-legend">
                              <span><i class="wf-dot" style="background:var(--aura-tier-degraded, #f59e0b)" aria-hidden="true"></i>TTFT</span>
                              <span><i class="wf-dot" style="background:var(--md-sys-color-primary)" aria-hidden="true"></i>Stream</span>
                              <span><i class="wf-dot" style="background:var(--aura-tier-break)" aria-hidden="true"></i>Break</span>
                            </div>
                          </div>

                          <div class="wf-hover-bar ${previewStep ? '' : 'is-idle'}">
                            ${previewStep
                              ? html`
                                  <b>Step #${previewIdx} (S${previewStep.idx})</b>
                                  <span>TTFT: <b>${previewStep.ttft.toFixed(2)}s</b></span>
                                  <span>Stream: <b>${previewStep.stream.toFixed(2)}s</b></span>
                                  <span>Total: <b>${(previewStep.totDur || previewStep.ttft + previewStep.stream).toFixed(2)}s</b></span>
                                  <span>In: <b>${formatCompactNumber(previewStep.inTok)}</b></span>
                                  <span>Cache: <b>${formatCompactNumber(previewStep.cacheRead)}</b></span>
                                  <span>Out: <b>${formatCompactNumber(previewStep.outTok)}</b></span>
                                  ${previewOverview?.cacheHitRate !== null && previewOverview?.cacheHitRate !== undefined
                                    ? html`<span>Hit: <b>${previewOverview.cacheHitRate.toFixed(1)}%</b></span>`
                                    : null}
                                `
                              : html`<span>Hover or focus any step to preview timing & tokens · Click to inspect</span>`}
                          </div>

                          <div class="wf-scroll" @mouseleave=${() => (this.hoverStepIdx = -1)}>
                            ${steps.map((st, idx) => {
                              const dur = st.totDur || st.ttft + st.stream;
                              const ttftW = Math.min(100, (st.ttft / maxDur) * 100);
                              const streamW = Math.min(100 - ttftW, (st.stream / maxDur) * 100);
                              const hit = overviewSteps[idx]?.cacheHitRate;
                              const isBreak = Boolean(overviewSteps[idx]?.isCacheBreak);
                              const isActive = this.activeStepSeq === idx;
                              return html`
                                <button
                                  type="button"
                                  class="wf-row ${isActive ? 'selected' : ''}"
                                  data-seq="${idx}"
                                  aria-current="${isActive ? 'step' : 'false'}"
                                  @mouseenter=${() => (this.hoverStepIdx = idx)}
                                  @focus=${() => (this.hoverStepIdx = idx)}
                                  @blur=${() => { if (this.hoverStepIdx === idx) this.hoverStepIdx = -1; }}
                                  @click=${() => void this.inspectStep(this.sessionDetail!.cascadeId, idx, { pushHistory: true, focusBack: true })}
                                >
                                  <span class="wf-step-label">
                                    <b>#${idx}</b>
                                    <span>(S${st.idx})</span>
                                    ${isBreak ? html`<i class="wf-dot" style="background:var(--aura-tier-break)" aria-hidden="true"></i>` : null}
                                  </span>
                                  <div class="wf-track" aria-hidden="true">
                                    <div class="wf-ttft" style="width:${ttftW.toFixed(1)}%"></div>
                                    <div class="wf-stream" style="width:${streamW.toFixed(1)}%"></div>
                                  </div>
                                  <span class="wf-metrics">${dur.toFixed(2)}s · ${hit !== null && hit !== undefined ? `${hit.toFixed(0)}%` : '-'}</span>
                                </button>
                              `;
                            })}
                          </div>
                        </div>
                      `}
            </div>

            ${this.inspectorOpen
              ? html`
                  <div class="detail-pane inspector-pane">
                    <aura-request-inspector
                      back-label="Back to Waterfall"
                      hide-session-btn
                      show-row-nav
                      .hasPrev=${this.activeStepSeq > 0}
                      .hasNext=${this.activeStepSeq >= 0 && this.activeStepSeq < steps.length - 1}
                      .detail=${this.inspectorDetail}
                      .loading=${this.inspectorLoading}
                      .error=${this.inspectorError}
                      @close=${() => this.requestCloseInspector()}
                      @step-prev=${() => this.stepInspector(-1)}
                      @step-next=${() => this.stepInspector(1)}
                      @retry-detail=${() => {
                        if (this.lastInspectorArgs) {
                          void this.inspectStep(this.lastInspectorArgs.convId, this.lastInspectorArgs.genSeq, { pushHistory: false, focusBack: false });
                        }
                      }}
                      @select-step=${(e: CustomEvent<{ conversationId: string; genSeq: number }>) =>
                        void this.inspectStep(e.detail.conversationId, e.detail.genSeq, { pushHistory: false, focusBack: false })}
                    ></aura-request-inspector>
                  </div>
                `
              : null}
          </div>
        </div>
      </div>
    `;
  }
}

if (!customElements.get('aura-sessions-view')) {
  customElements.define('aura-sessions-view', AuraSessionsViewElement);
}
