import { css, html, LitElement } from 'lit';
import { live } from 'lit/directives/live.js';
import { repeat } from 'lit/directives/repeat.js';
import '@m3e/web/button';
import '@m3e/web/callout';
import '@m3e/web/chips';
import type { M3eFilterChipElement } from '@m3e/web/chips';
import '@m3e/web/date-input';
import type { M3eDateInputElement } from '@m3e/web/date-input';
import '@m3e/web/datepicker';
import type { M3eDatepickerElement } from '@m3e/web/datepicker';
import '@m3e/web/icon-button';
import '@m3e/web/loading-indicator';
import '@m3e/web/segmented-button';
import type { M3eButtonSegmentElement } from '@m3e/web/segmented-button';
import '../ui/tooltip';
import {
  buildOverviewViewModel,
  createTimeFilterContext,
  getRangeDisplayTitle,
  type OverviewKpiDelta,
  type OverviewScopeMode,
  type OverviewViewModel,
  type TimeRangeOption
} from '../../shared/analytics';
import { ACCOUNT_PALETTE, getModelColor } from '../../shared/catalog';
import { formatCompactNumber, formatFullNumber } from '../../shared/format';
import { formatHarnessLabel } from '../../shared/harness';
import type { GlobalAnalyticsOverview, HarnessId, SessionAnalyticsData } from '../../types';
import type { DonutSliceItem, TimelineMetricMode, TimelineStackMode } from '../ui/charts';
import '../ui/charts';
import type { AuraWebDataClient } from '../data-client';

const RANGE_OPTIONS: Array<{ val: TimeRangeOption; label: string }> = [
  { val: 'session', label: 'Session' },
  { val: 'today', label: 'Today' },
  { val: 'yesterday', label: 'Yesterday' },
  { val: 'this-week', label: 'This Week' },
  { val: 'this-month', label: 'This Month' },
  { val: 'last-7-days', label: '7 Days' },
  { val: 'last-30-days', label: '30 Days' },
  { val: 'all-time', label: 'All Time' },
  { val: 'custom', label: 'Custom' }
];

const LOCAL_DATE_CACHE = new Map<string, Date>();

function parseLocalIsoDate(iso: string | undefined): Date | null {
  if (!iso) return null;
  const cached = LOCAL_DATE_CACHE.get(iso);
  if (cached) return cached;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(d.getTime())) return null;
  if (LOCAL_DATE_CACHE.size > 64) {
    LOCAL_DATE_CACHE.clear();
  }
  LOCAL_DATE_CACHE.set(iso, d);
  return d;
}

function formatLocalIsoDate(d: Date | null | undefined): string {
  if (!d || Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export class AuraOverviewViewElement extends LitElement {
  static properties = {
    client: { type: Object },
    overview: { type: Object },
    sessionData: { type: Object },
    loading: { type: Boolean },
    range: { type: String },
    customStart: { type: String },
    customEnd: { type: String },
    projectScope: { type: String },
    accountScope: { type: String },
    sourceFilter: { type: String },
    hoverModelKey: { type: String, state: true },
    hoverToolKey: { type: String, state: true },
    hoverAccountKey: { type: String, state: true },
    hoverTokenMixKey: { type: String, state: true },
    timelineMetric: { type: String, state: true },
    timelineStack: { type: String, state: true }
  };

  static styles = css`
    :host {
      display: block;
      min-width: 0;
    }
    *,
    *::before,
    *::after {
      box-sizing: border-box;
    }
    .ov-root {
      container: overview / inline-size;
      min-width: 0;
    }
    .visually-hidden:where(:not(:focus-within, :active)) {
      position: absolute !important;
      clip-path: inset(50%) !important;
      overflow: hidden !important;
      width: 1px !important;
      height: 1px !important;
      margin: -1px !important;
      padding: 0 !important;
      border: 0 !important;
      white-space: nowrap !important;
    }
    .toolbar {
      display: flex;
      justify-content: space-between;
      align-items: safe center;
      gap: 0.875rem;
      flex-wrap: wrap;
      margin-bottom: 1.125rem;
    }
    .seg-scroll {
      max-width: 100%;
      overflow-x: auto;
      scrollbar-width: none;
      scroll-padding-inline: 2rem;
      scroll-snap-type: x proximity;
      --fade-size: 2rem;
      --fade-dir: right;
      --fade-start-pos: 0;
      --fade-end-pos: 100%;
      mask:
        linear-gradient(black, black) no-clip subtract,
        linear-gradient(to var(--fade-dir), black, transparent) var(--fade-start-pos) 0 / var(--fade-start) 100% no-repeat no-clip,
        linear-gradient(to var(--fade-dir), transparent, black) var(--fade-end-pos) 0 / var(--fade-end) 100% no-repeat no-clip;
      animation: reveal-fade-start linear both, hide-fade-end linear both;
      animation-timeline: scroll(self inline);
      animation-range: 0 var(--fade-size), calc(100% - var(--fade-size)) 100%;
    }
    .seg-scroll:dir(rtl) {
      --fade-dir: left;
      --fade-start-pos: 100%;
      --fade-end-pos: 0;
    }
    .seg-scroll::-webkit-scrollbar {
      display: none;
    }
    .seg-scroll m3e-button-segment {
      scroll-snap-align: start;
    }
    .seg-scroll.more-start {
      --fade-start: var(--fade-size);
    }
    .seg-scroll.more-end {
      --fade-end: var(--fade-size);
    }
    @keyframes reveal-fade-start {
      to {
        --fade-start: var(--fade-size);
      }
    }
    @keyframes hide-fade-end {
      from {
        --fade-end: var(--fade-size);
      }
    }
    .custom-dates {
      display: inline-flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.375rem;
      min-block-size: 2.25rem;
      padding: 0.1875rem 0.375rem 0.1875rem 0.75rem;
      border-radius: 9999px;
      border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 48%, transparent);
      background: var(--md-sys-color-surface-container-low);
    }
    .custom-date-group {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      padding: 0.25rem 0.5rem;
      border-radius: 9999px;
      transition: background 140ms ease;
    }
    .custom-date-group:focus-within {
      background: color-mix(in srgb, var(--md-sys-color-primary) 10%, transparent);
    }
    .date-label {
      font-size: 0.75rem;
      font-weight: 600;
      color: var(--md-sys-color-on-surface-variant);
      user-select: none;
    }
    .custom-date-group m3e-date-input {
      font-size: 0.8125rem;
      font-weight: 500;
      font-variant-numeric: tabular-nums;
      --m3e-date-input-focused-container-color: var(--md-sys-color-primary-container);
      --m3e-date-input-focused-color: var(--md-sys-color-on-primary-container);
    }
    .custom-dates m3e-icon-button {
      --md-sys-density-scale: -3;
    }
    m3e-callout.empty-callout {
      display: block;
      margin-bottom: 1.125rem;
      --m3e-callout-rounded-shape: var(--aura-shape-lg, 22px);
      --m3e-callout-top-space: 0.875rem;
      --m3e-callout-bottom-space: 0.875rem;
      --m3e-callout-leading-space: 1.125rem;
      --m3e-callout-trailing-space: 1.125rem;
    }
    .empty-banner {
      display: flex;
      justify-content: space-between;
      align-items: safe center;
      flex-wrap: wrap;
      gap: 0.75rem;
    }
    .empty-banner-copy {
      font-size: 0.8125rem;
      line-height: 1.45;
      color: var(--md-sys-color-on-secondary-container);
    }
    .empty-banner-copy strong {
      color: inherit;
    }
    .empty-banner-actions {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      flex-wrap: wrap;
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 11rem), 1fr));
      gap: 0.75rem;
      margin-bottom: 1.125rem;
    }
    .kpi-card {
      background: var(--md-sys-color-surface-container-low);
      border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 28%, transparent);
      border-radius: var(--aura-shape-xl, 28px);
      padding: 1.125rem 1.25rem;
      min-width: 0;
    }
    .kpi-label {
      font-size: 0.71875rem;
      font-weight: 700;
      line-height: 1.3;
      color: var(--md-sys-color-on-surface-variant);
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }
    .kpi-val {
      font-size: 1.6875rem;
      font-weight: 800;
      line-height: 1.15;
      margin: 0.375rem 0 0.25rem 0;
      color: var(--md-sys-color-on-surface);
      letter-spacing: -0.025em;
    }
    .kpi-sub {
      font-size: 0.75rem;
      line-height: 1.35;
      color: var(--md-sys-color-on-surface-variant);
      overflow-wrap: anywhere;
    }
    .kpi-delta {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      margin-top: 0.4375rem;
      padding: 0.125rem 0.5rem;
      border-radius: 9999px;
      font-size: 0.6875rem;
      font-weight: 700;
      line-height: 1.35;
      color: var(--md-sys-color-on-surface-variant);
      background: var(--md-sys-color-surface-container);
      border: 1px solid color-mix(in oklab, var(--md-sys-color-outline-variant) 45%, transparent);
      max-width: 100%;
    }
    .kpi-delta.positive {
      color: light-dark(#047857, #34d399);
      background: color-mix(in oklab, var(--aura-tier-healthy, #10b981) 12%, transparent);
      border-color: color-mix(in oklab, var(--aura-tier-healthy, #10b981) 34%, transparent);
    }
    .kpi-delta.negative {
      color: light-dark(#b91c1c, #f87171);
      background: color-mix(in oklab, var(--aura-tier-break, #ef4444) 12%, transparent);
      border-color: color-mix(in oklab, var(--aura-tier-break, #ef4444) 34%, transparent);
    }
    .kpi-delta-ref {
      font-weight: 500;
      opacity: 0.85;
    }
    @media (forced-colors: active) {
      .kpi-delta,
      .kpi-delta.positive,
      .kpi-delta.negative {
        background: Canvas;
        color: CanvasText;
        border-color: CanvasText;
      }
    }
    .stack {
      display: flex;
      flex-direction: column;
      gap: 1.125rem;
    }
    .two-col {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 1.125rem;
    }
    @media (min-width: 860px) {
      .two-col {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    @supports (container-type: inline-size) {
      @media (min-width: 860px) {
        .two-col {
          grid-template-columns: minmax(0, 1fr);
        }
      }
      @container overview (inline-size >= 52rem) {
        .two-col {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
      }
    }
    .deferred-section {
      contain: layout style paint;
    }
    @supports (content-visibility: auto) {
      .deferred-section {
        content-visibility: auto;
        contain-intrinsic-size: auto none auto 22rem;
      }
    }
    .card-panel {
      background: var(--md-sys-color-surface-container-low);
      border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 28%, transparent);
      border-radius: var(--aura-shape-xl, 28px);
      padding: 1.25rem 1.5rem;
      min-width: 0;
      contain: layout style paint;
    }
    .card-head {
      display: flex;
      justify-content: space-between;
      align-items: safe center;
      gap: 0.75rem;
      margin-bottom: 1rem;
      flex-wrap: wrap;
    }
    .card-title {
      font-size: 0.96875rem;
      font-weight: 700;
      line-height: 1.3;
      margin: 0;
      color: var(--md-sys-color-on-surface);
      letter-spacing: -0.01em;
    }
    .card-desc {
      font-size: 0.75rem;
      line-height: 1.35;
      color: var(--md-sys-color-on-surface-variant);
      margin-top: 0.125rem;
    }
    .donut-split {
      display: flex;
      align-items: safe center;
      gap: 1.5rem;
      flex-wrap: wrap;
    }
    @container overview (inline-size < 30rem) {
      .donut-split {
        justify-content: safe center;
      }
    }
    .donut-legend-list {
      flex: 1 1 16rem;
      min-width: 0;
      width: 100%;
      display: flex;
      flex-direction: column;
      gap: 0.375rem;
    }
    .legend-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 0.75rem;
      width: 100%;
      min-block-size: 2.5rem;
      padding: 0.5625rem 0.75rem;
      border: none;
      border-radius: 14px;
      background: var(--md-sys-color-surface-container);
      color: inherit;
      font: inherit;
      text-align: start;
      transition: background 140ms ease;
    }
    .legend-row.compact {
      min-block-size: 2.25rem;
      padding: 0.4375rem 0.6875rem;
    }
    .legend-row.clickable {
      cursor: pointer;
    }
    .legend-row:hover,
    .legend-row.active,
    .legend-row:focus-visible {
      background: var(--md-sys-color-surface-container-high);
    }
    .legend-row:focus-visible,
    .rank-row:focus-visible {
      outline: 2px solid var(--md-sys-color-primary, #9b4528);
      outline-offset: 2px;
    }
    @media (prefers-reduced-motion: no-preference) {
      .legend-row.clickable {
        transition: background 140ms ease, transform 160ms var(--aura-spring, ease), scale 120ms ease-out;
      }
      .legend-row.clickable:hover {
        transform: translateX(2px);
      }
      .legend-row.clickable:active {
        scale: 0.99;
      }
      .rank-row {
        transition: background 140ms ease, scale 120ms ease-out;
      }
      .rank-row:active {
        scale: 0.99;
      }
    }
    .legend-left {
      display: flex;
      align-items: center;
      gap: 0.625rem;
      min-width: 0;
      flex: 1 1 auto;
    }
    .swatch-dot {
      width: 0.625rem;
      height: 0.625rem;
      border-radius: 9999px;
      flex-shrink: 0;
    }
    .legend-main {
      min-width: 0;
      flex: 1 1 auto;
    }
    .legend-title {
      font-size: 0.8125rem;
      font-weight: 600;
      line-height: 1.35;
      color: var(--md-sys-color-on-surface);
      overflow-wrap: anywhere;
    }
    .legend-sub {
      font-size: 0.71875rem;
      line-height: 1.35;
      color: var(--md-sys-color-on-surface-variant);
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
      margin-top: 0.125rem;
      overflow-wrap: anywhere;
    }
    .legend-right {
      text-align: end;
      flex-shrink: 0;
      white-space: nowrap;
    }
    .legend-val {
      font-size: 0.8125rem;
      font-weight: 700;
      line-height: 1.3;
      color: var(--md-sys-color-on-surface);
    }
    .legend-pct {
      font-size: 0.6875rem;
      line-height: 1.3;
      color: var(--md-sys-color-on-surface-variant);
    }
    .rank-list {
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
    }
    .rank-row {
      display: flex;
      flex-direction: column;
      gap: 0.3125rem;
      width: 100%;
      border: none;
      padding: 0.625rem 0.875rem;
      border-radius: 14px;
      background: var(--md-sys-color-surface-container);
      color: inherit;
      font: inherit;
      text-align: start;
      cursor: pointer;
      min-width: 0;
      transition: background 140ms ease;
    }
    .rank-row:hover,
    .rank-row:focus-visible {
      background: var(--md-sys-color-surface-container-high);
    }
    .rank-top {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 0.625rem;
      width: 100%;
      font-size: 0.8125rem;
      font-weight: 600;
      line-height: 1.35;
      min-width: 0;
    }
    .rank-name {
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .rank-meta {
      flex-shrink: 0;
      white-space: nowrap;
    }
    .rank-track {
      width: 100%;
      height: 3px;
      border-radius: 9999px;
      background: var(--md-sys-color-surface-container-highest);
      overflow: hidden;
    }
    .rank-fill {
      height: 100%;
      border-radius: 9999px;
      background: var(--md-sys-color-primary);
    }
    .subagent-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 13.75rem), 1fr));
      gap: 0.625rem;
    }
    .loading-box {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 0.75rem;
      padding: 4rem 1.5rem;
      font-size: 0.875rem;
      color: var(--md-sys-color-on-surface-variant);
    }
    .section-divider {
      padding-top: 1rem;
      border-top: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 28%, transparent);
    }
  `;

  declare client: AuraWebDataClient;
  declare overview: GlobalAnalyticsOverview | null;
  declare sessionData: SessionAnalyticsData | null;
  declare loading: boolean;
  declare range: TimeRangeOption;
  declare customStart: string;
  declare customEnd: string;
  declare projectScope: OverviewScopeMode;
  declare accountScope: OverviewScopeMode;
  declare sourceFilter: HarnessId;
  declare hoverModelKey: string;
  declare hoverToolKey: string;
  declare hoverAccountKey: string;
  declare hoverTokenMixKey: string;
  declare timelineMetric: TimelineMetricMode;
  declare timelineStack: TimelineStackMode;

  private cachedVm: OverviewViewModel | null = null;
  private segScrollObs: IntersectionObserver | null = null;
  private observedSegScroller: Element | null = null;

  constructor() {
    super();
    this.overview = null;
    this.sessionData = null;
    this.loading = false;
    this.range = 'last-7-days';
    this.customStart = '';
    this.customEnd = '';
    this.projectScope = 'follow';
    this.accountScope = 'follow';
    this.sourceFilter = '';
    this.hoverModelKey = '';
    this.hoverToolKey = '';
    this.hoverAccountKey = '';
    this.hoverTokenMixKey = '';
    this.timelineMetric = 'tokens';
    this.timelineStack = 'mix';
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.segScrollObs?.disconnect();
    this.segScrollObs = null;
    this.observedSegScroller = null;
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    const vmDeps: Array<keyof AuraOverviewViewElement> = [
      'overview',
      'sessionData',
      'range',
      'customStart',
      'customEnd',
      'projectScope',
      'accountScope'
    ];
    if (!this.cachedVm || vmDeps.some((k) => changed.has(k))) {
      this.cachedVm = this.computeViewModel();
    }
  }

  protected updated(): void {
    this.setupScrollAffordanceFallback();
  }

  private setupScrollAffordanceFallback(): void {
    if (typeof window === 'undefined' || typeof IntersectionObserver === 'undefined') return;
    if (window.CSS?.supports?.('animation-timeline', 'scroll()')) return;
    const scroller = this.renderRoot.querySelector('.seg-scroll');
    if (!scroller || scroller === this.observedSegScroller) return;
    const segments = scroller.querySelectorAll('m3e-button-segment');
    const first = segments[0];
    const last = segments[segments.length - 1];
    if (!first || !last) return;

    this.segScrollObs?.disconnect();
    this.observedSegScroller = scroller;
    this.segScrollObs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.target === first) {
            scroller.classList.toggle('more-start', entry.intersectionRatio < 1);
          } else if (entry.target === last) {
            scroller.classList.toggle('more-end', entry.intersectionRatio < 1);
          }
        }
      },
      { root: scroller, threshold: 1, rootMargin: '1px' }
    );
    this.segScrollObs.observe(first);
    this.segScrollObs.observe(last);
  }

  private onRangeSelect(next: TimeRangeOption, ev?: Event) {
    this.range = next;
    if (next === 'custom' && (!this.customStart || !this.customEnd)) {
      const ctx = createTimeFilterContext('last-7-days');
      this.customStart = ctx.startDate;
      this.customEnd = ctx.endDate;
    }
    const target = ev?.currentTarget as HTMLElement | null;
    target?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }

  private renderDeltaBadge(delta: OverviewKpiDelta | undefined, comparisonLabel?: string) {
    if (!delta) return null;
    const glyph = delta.direction === 'up' ? '↑' : delta.direction === 'down' ? '↓' : '→';
    return html`
      <div class="kpi-delta ${delta.polarity}" aria-label="${delta.ariaLabel}">
        <span aria-hidden="true">${glyph}</span>
        <span>${delta.text}</span>
        ${comparisonLabel ? html`<span class="kpi-delta-ref">${comparisonLabel}</span>` : null}
      </div>
    `;
  }

  private onCustomDateChange(bound: 'start' | 'end', value: string) {
    if (bound === 'start') {
      this.customStart = value;
      if (this.customEnd && value && value > this.customEnd) {
        this.customEnd = value;
      }
    } else {
      this.customEnd = value;
      if (this.customStart && value && value < this.customStart) {
        this.customStart = value;
      }
    }
  }

  private onCustomRangePickerChange(e: Event) {
    const picker = e.currentTarget as M3eDatepickerElement;
    const startIso = formatLocalIsoDate(picker.rangeStart ?? picker.date);
    const endIso = formatLocalIsoDate(picker.rangeEnd ?? picker.rangeStart ?? picker.date);
    if (!startIso) return;
    if (!endIso || startIso <= endIso) {
      this.customStart = startIso;
      this.customEnd = endIso || startIso;
    } else {
      this.customStart = endIso;
      this.customEnd = startIso;
    }
  }

  private onSourceSelect(next: HarnessId) {
    this.dispatchEvent(
      new CustomEvent('source-change', {
        detail: next,
        bubbles: true,
        composed: true
      })
    );
  }

  private filterRequests(detail: Record<string, string>) {
    const merged =
      this.sourceFilter && !detail.source ? { ...detail, source: this.sourceFilter } : detail;
    this.dispatchEvent(
      new CustomEvent('filter-requests', {
        detail: merged,
        bubbles: true,
        composed: true
      })
    );
  }

  private switchTab(tab: 'requests' | 'sessions') {
    this.dispatchEvent(
      new CustomEvent('switch-tab', {
        detail: tab,
        bubbles: true,
        composed: true
      })
    );
  }

  private computeViewModel() {
    return buildOverviewViewModel(this.overview, this.sessionData, {
      range: this.range,
      customStart: this.customStart,
      customEnd: this.customEnd,
      projectScope: this.projectScope,
      accountScope: this.accountScope
    });
  }

  private cachedSlicesVmRef: OverviewViewModel | null = null;
  private cachedSlicesMemo: {
    visibleModels: OverviewViewModel['models'];
    modelColors: string[];
    totalModelTok: number;
    modelSlices: DonutSliceItem[];
    totalToolCalls: number;
    toolSlices: DonutSliceItem[];
    tokenMixSlices: DonutSliceItem[];
    totalMixTok: number;
    totalAccTok: number;
    accountSlices: DonutSliceItem[];
    maxProjTok: number;
  } | null = null;

  private getChartSlices(vm: OverviewViewModel) {
    if (this.cachedSlicesVmRef === vm && this.cachedSlicesMemo) {
      return this.cachedSlicesMemo;
    }
    const visibleModels = vm.models.filter((m) => m.totalTokens > 0);
    const usedModelColors = new Set<string>();
    const modelColors = visibleModels.map((m, idx) => getModelColor(m.modelId, idx, usedModelColors));
    const totalModelTok = Math.max(1, visibleModels.reduce((s, m) => s + m.totalTokens, 0));
    const modelSlices: DonutSliceItem[] = visibleModels.map((m, idx) => ({
      key: m.modelId,
      label: m.modelName,
      value: m.totalTokens,
      color: modelColors[idx]
    }));

    const totalToolCalls = Math.max(1, vm.tools.reduce((s, t) => s + t.count, 0));
    const toolSlices: DonutSliceItem[] = vm.tools.slice(0, 8).map((t) => ({
      key: t.rawName,
      label: t.rawName,
      value: t.count,
      color: t.color
    }));

    const tokenMixSlices: DonutSliceItem[] = [
      { key: 'cache', label: 'Cache Read', value: vm.tokens.cacheRead, color: 'var(--aura-tok-cache)' },
      { key: 'input', label: 'Uncached Input', value: vm.tokens.input, color: 'var(--aura-tok-in)' },
      { key: 'output', label: 'Output', value: vm.tokens.output, color: 'var(--aura-tok-out)' },
      { key: 'think', label: 'Thinking', value: vm.tokens.thinking, color: 'var(--aura-tok-think)' }
    ].filter((s) => s.value > 0);
    const totalMixTok = Math.max(1, tokenMixSlices.reduce((a, b) => a + b.value, 0));

    const totalAccTok = Math.max(1, vm.accounts.reduce((s, a) => s + a.totalTokens, 0));
    const accountSlices: DonutSliceItem[] = vm.accounts.map((a, idx) => ({
      key: a.account,
      label: a.account,
      value: a.totalTokens,
      color: ACCOUNT_PALETTE[idx % ACCOUNT_PALETTE.length]
    }));

    const maxProjTok = Math.max(1, ...vm.projects.map((p) => p.totalTokens));
    this.cachedSlicesVmRef = vm;
    this.cachedSlicesMemo = {
      visibleModels,
      modelColors,
      totalModelTok,
      modelSlices,
      totalToolCalls,
      toolSlices,
      tokenMixSlices,
      totalMixTok,
      totalAccTok,
      accountSlices,
      maxProjTok
    };
    return this.cachedSlicesMemo;
  }

  render() {
    if (this.loading && !this.overview) {
      return html`
        <div class="loading-box" role="status">
          <m3e-loading-indicator variant="contained"></m3e-loading-indicator>
          <span>Loading telemetry overview...</span>
        </div>
      `;
    }

    const vm = this.cachedVm;
    if (!vm) {
      return html`<div class="loading-box">No analytics data found yet.</div>`;
    }

    const {
      visibleModels,
      modelColors,
      totalModelTok,
      modelSlices,
      totalToolCalls,
      toolSlices,
      tokenMixSlices,
      totalMixTok,
      totalAccTok,
      accountSlices,
      maxProjTok
    } = this.getChartSlices(vm);
    const hasGlobalHistory = (this.overview?.totalRequests || 0) > 0;
    const isEmptyWindow = vm.requests === 0 && hasGlobalHistory;
    const isEmptySession = this.range === 'session' && !(this.sessionData?.steps?.length);

    return html`
      <div class="ov-root">
        <div class="toolbar">
          <div class="seg-scroll" role="region" aria-label="Time range selector">
            <m3e-segmented-button hide-selection-indicator>
              ${RANGE_OPTIONS.map(
                (opt) => html`
                  <m3e-button-segment
                    value=${opt.val}
                    .checked=${live(this.range === opt.val)}
                    @change=${(e: Event) => {
                      if ((e.currentTarget as M3eButtonSegmentElement).checked) {
                        this.onRangeSelect(opt.val, e);
                      }
                    }}
                  >
                    ${opt.label}
                  </m3e-button-segment>
                `
              )}
            </m3e-segmented-button>
          </div>

          ${(() => {
            const sources = this.overview?.sources || [];
            if (sources.length <= 1 && !this.sourceFilter) return null;
            return html`
              <m3e-filter-chip-set aria-label="Filter overview by source">
                <m3e-filter-chip
                  value="all"
                  .selected=${live(!this.sourceFilter)}
                  @beforeinput=${(e: Event) => {
                    if (!this.sourceFilter) e.preventDefault();
                  }}
                  @change=${(e: Event) => {
                    if ((e.currentTarget as M3eFilterChipElement).selected) {
                      this.onSourceSelect('');
                    }
                  }}
                >
                  All Sources
                </m3e-filter-chip>
                ${repeat(
                  sources,
                  (s) => s.source,
                  (s) => html`
                    <m3e-filter-chip
                      value="${s.source}"
                      .selected=${live(this.sourceFilter === s.source)}
                      @change=${(e: Event) => {
                        const chip = e.currentTarget as M3eFilterChipElement;
                        this.onSourceSelect(chip.selected ? s.source : '');
                      }}
                    >
                      ${formatHarnessLabel(s.source, true)} (${formatCompactNumber(s.requests, 1)})
                    </m3e-filter-chip>
                  `
                )}
              </m3e-filter-chip-set>
            `;
          })()}

          ${this.range === 'custom'
            ? (() => {
                const startDate = parseLocalIsoDate(this.customStart);
                const endDate = parseLocalIsoDate(this.customEnd);
                const maxSelectable = parseLocalIsoDate(formatLocalIsoDate(new Date()));
                return html`
                  <div class="custom-dates" role="group" aria-label="Custom date range">
                    <div class="custom-date-group">
                      <label class="date-label" for="ov-custom-start">From</label>
                      <m3e-date-input
                        id="ov-custom-start"
                        name="customStart"
                        .value=${live(startDate)}
                        .maxDate=${endDate ?? maxSelectable}
                        @change=${(e: Event) => {
                          const iso = formatLocalIsoDate(
                            (e.currentTarget as M3eDateInputElement).value
                          );
                          if (iso) this.onCustomDateChange('start', iso);
                        }}
                      ></m3e-date-input>
                    </div>
                    <div class="custom-date-group">
                      <label class="date-label" for="ov-custom-end">To</label>
                      <m3e-date-input
                        id="ov-custom-end"
                        name="customEnd"
                        .value=${live(endDate)}
                        .minDate=${startDate}
                        .maxDate=${maxSelectable}
                        @change=${(e: Event) => {
                          const iso = formatLocalIsoDate(
                            (e.currentTarget as M3eDateInputElement).value
                          );
                          if (iso) this.onCustomDateChange('end', iso);
                        }}
                      ></m3e-date-input>
                    </div>
                    <m3e-icon-button
                      id="btn-ov-range-picker"
                      aria-label="Open date range calendar"
                    >
                      <aura-icon name="calendar_today" size="18" aria-hidden="true"></aura-icon>
                      <m3e-datepicker-toggle for="ov-range-picker"></m3e-datepicker-toggle>
                    </m3e-icon-button>
                    <aura-tooltip for="btn-ov-range-picker" position="below">
                      Select date range
                    </aura-tooltip>
                    <m3e-datepicker
                      id="ov-range-picker"
                      range
                      variant="auto"
                      label="Select date range"
                      .rangeStart=${live(startDate)}
                      .rangeEnd=${live(endDate)}
                      .startAt=${endDate ?? startDate}
                      .maxDate=${maxSelectable}
                      @change=${(e: Event) => this.onCustomRangePickerChange(e)}
                    ></m3e-datepicker>
                  </div>
                `;
              })()
            : null}
        </div>

        ${isEmptyWindow
          ? html`
              <m3e-callout variant="secondary" class="empty-callout" role="status">
                <aura-icon slot="icon" name="timeline" size="20" aria-hidden="true"></aura-icon>
                <div class="empty-banner">
                  <div class="empty-banner-copy">
                    ${isEmptySession
                      ? html`<strong>No active session telemetry loaded.</strong> Pick a wider range or browse recorded sessions.`
                      : html`<strong>No telemetry in ${getRangeDisplayTitle(this.range)}.</strong> You have ${formatFullNumber(this.overview?.totalRequests || 0)} recorded requests overall.`}
                  </div>
                  <div class="empty-banner-actions">
                    ${this.range !== 'last-30-days'
                      ? html`
                          <m3e-button
                            variant="tonal"
                            size="small"
                            @click=${() => this.onRangeSelect('last-30-days')}
                          >
                            Switch to 30 Days
                          </m3e-button>
                        `
                      : null}
                    <m3e-button
                      variant="outlined"
                      size="small"
                      @click=${() => this.switchTab(isEmptySession ? 'sessions' : 'requests')}
                    >
                      ${isEmptySession ? 'Browse Sessions' : 'Open Requests'}
                    </m3e-button>
                  </div>
                </div>
              </m3e-callout>
            `
          : null}

        <!-- KPI Bento Grid -->
        <section aria-labelledby="ov-kpi-heading">
          <h2 id="ov-kpi-heading" class="visually-hidden">
            Key Telemetry Metrics · ${getRangeDisplayTitle(this.range)}
          </h2>
          <div class="kpi-grid tabular-nums">
            <div class="kpi-card">
              <div class="kpi-label">Total Tokens · ${getRangeDisplayTitle(this.range)}</div>
              <div class="kpi-val">${formatCompactNumber(vm.tokens.total, 2)}</div>
              <div class="kpi-sub">
                In ${formatCompactNumber(vm.tokens.input)} · Cache
                ${formatCompactNumber(vm.tokens.cacheRead)} · Out
                ${formatCompactNumber(vm.tokens.output)}
              </div>
              ${this.renderDeltaBadge(vm.deltas?.tokens, vm.deltas?.comparisonLabel)}
            </div>
            <div class="kpi-card">
              <div class="kpi-label">Estimated API Cost</div>
              <div class="kpi-val">$${vm.totalCost.toFixed(2)}</div>
              <div class="kpi-sub">Per-model input, cache & output rates</div>
              ${this.renderDeltaBadge(vm.deltas?.cost, vm.deltas?.comparisonLabel)}
            </div>
            <div class="kpi-card">
              <div class="kpi-label">Cache Efficiency</div>
              <div class="kpi-val" style="color:var(--aura-tier-healthy)">${vm.cacheEff}%</div>
              <div class="kpi-sub">${formatFullNumber(vm.tokens.cacheRead)} cached prompt tokens</div>
              ${this.renderDeltaBadge(vm.deltas?.cacheEff, vm.deltas?.comparisonLabel)}
            </div>
            <div class="kpi-card">
              <div class="kpi-label">Throughput (TPS)</div>
              <div class="kpi-val">${vm.avgTps} tok/s</div>
              <div class="kpi-sub">
                ${this.range === 'session'
                  ? `Session speed (P50: ${vm.p50Tps})`
                  : vm.requests > 0
                    ? `Weighted speed (All-time P50: ${vm.p50Tps})`
                    : 'No throughput samples in range'}
              </div>
              ${this.renderDeltaBadge(vm.deltas?.avgTps, vm.deltas?.comparisonLabel)}
            </div>
            <div class="kpi-card">
              <div class="kpi-label">Latency</div>
              <div class="kpi-val">${vm.avgTtft.toFixed(2)}s</div>
              <div class="kpi-sub">Avg TTFT · Turn duration ${vm.avgDur.toFixed(2)}s</div>
              ${this.renderDeltaBadge(vm.deltas?.avgTtft, vm.deltas?.comparisonLabel)}
            </div>
            <div class="kpi-card">
              <div class="kpi-label">Requests & Turns</div>
              <div class="kpi-val">${formatFullNumber(vm.requests)}</div>
              <div class="kpi-sub">
                ${formatFullNumber(vm.turns)} user turns · Think
                ${formatCompactNumber(vm.tokens.thinking)}
              </div>
              ${this.renderDeltaBadge(vm.deltas?.requests, vm.deltas?.comparisonLabel)}
            </div>
          </div>
        </section>

        <div class="stack">
          <aura-timeline-chart
            .items=${vm.bars}
            title="Activity Timeline · ${getRangeDisplayTitle(this.range)}"
            subtitle="${vm.timeCtx.startDate} to ${vm.timeCtx.endDate} · Hover bars for breakdown"
            ?showCacheOverlay=${vm.showCacheOverlay}
            ?showControls=${this.range !== 'session'}
            .metricMode=${this.timelineMetric}
            .stackMode=${this.timelineStack}
            @timeline-mode-change=${(e: CustomEvent<{ metricMode: TimelineMetricMode; stackMode: TimelineStackMode }>) => {
              this.timelineMetric = e.detail.metricMode;
              this.timelineStack = e.detail.stackMode;
            }}
          ></aura-timeline-chart>

          <aura-speed-trend-chart
            .series=${vm.speedSeries}
            title="Model Speed Trends (TPS)"
          ></aura-speed-trend-chart>

          <aura-latency-scatter-chart
            .samples=${vm.scatterSamples}
          ></aura-latency-scatter-chart>

          <!-- Model Token Consumption & Token Composition Rings -->
          <div class="two-col">
            <section class="card-panel tabular-nums" aria-labelledby="ov-models-heading">
              <div class="card-head">
                <div>
                  <h2 id="ov-models-heading" class="card-title">Model Token Consumption</h2>
                  <div class="card-desc">Select a slice or model row to filter Request Stream</div>
                </div>
              </div>
              <div class="donut-split">
                <aura-donut-chart
                  .slices=${modelSlices}
                  .size=${192}
                  .thickness=${26}
                  centerValue="${formatCompactNumber(totalModelTok)}"
                  centerLabel="Model Tokens"
                  .activeKey=${this.hoverModelKey}
                  @slice-hover=${(e: CustomEvent<{ key: string }>) =>
                    (this.hoverModelKey = e.detail.key)}
                  @slice-select=${(e: CustomEvent<DonutSliceItem>) =>
                    this.filterRequests({ modelId: e.detail.key })}
                ></aura-donut-chart>

                <div class="donut-legend-list">
                  ${visibleModels.map((m, idx) => {
                    const pct = ((m.totalTokens / totalModelTok) * 100).toFixed(1);
                    const active = this.hoverModelKey === m.modelId;
                    return html`
                      <button
                        type="button"
                        class="legend-row clickable ${active ? 'active' : ''}"
                        @mouseenter=${() => (this.hoverModelKey = m.modelId)}
                        @mouseleave=${() => (this.hoverModelKey = '')}
                        @focus=${() => (this.hoverModelKey = m.modelId)}
                        @blur=${() => (this.hoverModelKey = '')}
                        @click=${() => this.filterRequests({ modelId: m.modelId })}
                      >
                        <div class="legend-left">
                          <i class="swatch-dot" aria-hidden="true" style="background:${modelColors[idx]}"></i>
                          <div class="legend-main">
                            <div class="legend-title">${m.modelName}</div>
                            <div class="legend-sub">
                              <span>${m.requests} reqs</span>
                              <span>TPS ${m.avgTps}</span>
                              <span>TTFT ${m.avgTtft}s</span>
                            </div>
                          </div>
                        </div>
                        <div class="legend-right">
                          <div class="legend-val">${formatCompactNumber(m.totalTokens)}</div>
                          <div class="legend-pct">${pct}% · $${m.cost.toFixed(2)}</div>
                        </div>
                      </button>
                    `;
                  })}
                </div>
              </div>
            </section>

            <!-- Token Composition & Tool Ecosystem Donut -->
            <section class="card-panel tabular-nums" aria-labelledby="ov-mix-heading">
              <div class="card-head">
                <div>
                  <h2 id="ov-mix-heading" class="card-title">Token Mix & Tool Ecosystem</h2>
                  <div class="card-desc">Prompt cache ratio alongside autonomous tool shares</div>
                </div>
              </div>
              <div style="display:flex;flex-direction:column;gap:1.125rem;">
                <div class="donut-split">
                  <aura-donut-chart
                    .slices=${tokenMixSlices}
                    .size=${154}
                    .thickness=${20}
                    centerValue="${vm.cacheEff}%"
                    centerLabel="Cache Hit"
                    .activeKey=${this.hoverTokenMixKey}
                    @slice-hover=${(e: CustomEvent<{ key: string }>) =>
                      (this.hoverTokenMixKey = e.detail.key)}
                  ></aura-donut-chart>
                  <div class="donut-legend-list" style="flex:1 1 12.5rem;">
                    ${tokenMixSlices.map((s) => {
                      const pct = ((s.value / totalMixTok) * 100).toFixed(1);
                      return html`
                        <div
                          class="legend-row compact ${this.hoverTokenMixKey === s.key ? 'active' : ''}"
                          @mouseenter=${() => (this.hoverTokenMixKey = s.key)}
                          @mouseleave=${() => (this.hoverTokenMixKey = '')}
                        >
                          <div class="legend-left">
                            <i class="swatch-dot" aria-hidden="true" style="background:${s.color}"></i>
                            <div class="legend-title">${s.label}</div>
                          </div>
                          <div class="legend-right">
                            <span class="legend-val">${formatCompactNumber(s.value)}</span>
                            <span class="legend-pct"> (${pct}%)</span>
                          </div>
                        </div>
                      `;
                    })}
                  </div>
                </div>

                ${toolSlices.length > 0
                  ? html`
                      <div class="section-divider donut-split">
                        <aura-donut-chart
                          .slices=${toolSlices}
                          .size=${154}
                          .thickness=${20}
                          centerValue="${formatCompactNumber(totalToolCalls)}"
                          centerLabel="Tool Calls"
                          .activeKey=${this.hoverToolKey}
                          @slice-hover=${(e: CustomEvent<{ key: string }>) =>
                            (this.hoverToolKey = e.detail.key)}
                        ></aura-donut-chart>
                        <div class="donut-legend-list" style="flex:1 1 12.5rem;">
                          ${vm.tools.slice(0, 6).map((t) => html`
                            <div
                              class="legend-row compact ${this.hoverToolKey === t.rawName ? 'active' : ''}"
                              @mouseenter=${() => (this.hoverToolKey = t.rawName)}
                              @mouseleave=${() => (this.hoverToolKey = '')}
                            >
                              <div class="legend-left">
                                <i class="swatch-dot" aria-hidden="true" style="background:${t.color}"></i>
                                <div class="legend-main">
                                  <div class="legend-title">${t.rawName}</div>
                                  <div class="legend-sub"><span>${t.category}</span></div>
                                </div>
                              </div>
                              <div class="legend-right">
                                <div class="legend-val">${t.count}</div>
                                <div class="legend-pct">${t.percentage}%</div>
                              </div>
                            </div>
                          `)}
                        </div>
                      </div>
                    `
                  : html`<div style="font-size:0.8125rem;color:var(--md-sys-color-on-surface-variant);padding:0.75rem;">No tool calls recorded in range.</div>`}
              </div>
            </section>
          </div>

          <div class="two-col deferred-section">
            <!-- Accounts with Donut + Compact Breakdown -->
            <section class="card-panel tabular-nums" aria-labelledby="ov-accounts-heading">
              <div class="card-head">
                <div>
                  <h2 id="ov-accounts-heading" class="card-title">Account Consumption</h2>
                  <div class="card-desc">Select an account to filter Request Stream</div>
                </div>
                <m3e-segmented-button hide-selection-indicator>
                  <m3e-button-segment
                    value="follow"
                    .checked=${live(this.accountScope === 'follow')}
                    @change=${(e: Event) => {
                      if ((e.currentTarget as M3eButtonSegmentElement).checked) {
                        this.accountScope = 'follow';
                      }
                    }}
                  >
                    Range
                  </m3e-button-segment>
                  <m3e-button-segment
                    value="all-time"
                    .checked=${live(this.accountScope === 'all-time')}
                    @change=${(e: Event) => {
                      if ((e.currentTarget as M3eButtonSegmentElement).checked) {
                        this.accountScope = 'all-time';
                      }
                    }}
                  >
                    All Time
                  </m3e-button-segment>
                </m3e-segmented-button>
              </div>
              <div class="donut-split">
                <aura-donut-chart
                  .slices=${accountSlices}
                  .size=${168}
                  .thickness=${22}
                  centerValue="${vm.accounts.length}"
                  centerLabel="Accounts"
                  .activeKey=${this.hoverAccountKey}
                  @slice-hover=${(e: CustomEvent<{ key: string }>) =>
                    (this.hoverAccountKey = e.detail.key)}
                  @slice-select=${(e: CustomEvent<DonutSliceItem>) =>
                    this.filterRequests({ account: e.detail.key })}
                ></aura-donut-chart>
                <div class="donut-legend-list">
                  ${vm.accounts.map((a, idx) => {
                    const pct = ((a.totalTokens / totalAccTok) * 100).toFixed(1);
                    const color = ACCOUNT_PALETTE[idx % ACCOUNT_PALETTE.length];
                    return html`
                      <button
                        type="button"
                        class="legend-row clickable ${this.hoverAccountKey === a.account ? 'active' : ''}"
                        @mouseenter=${() => (this.hoverAccountKey = a.account)}
                        @mouseleave=${() => (this.hoverAccountKey = '')}
                        @focus=${() => (this.hoverAccountKey = a.account)}
                        @blur=${() => (this.hoverAccountKey = '')}
                        @click=${() => this.filterRequests({ account: a.account })}
                      >
                        <div class="legend-left">
                          <i class="swatch-dot" aria-hidden="true" style="background:${color}"></i>
                          <div class="legend-main">
                            <div class="legend-title">${a.account}</div>
                            <div class="legend-sub">
                              <span>${a.requests} reqs</span>
                              <span>${a.conversationCount} sessions</span>
                            </div>
                          </div>
                        </div>
                        <div class="legend-right">
                          <div class="legend-val">${formatCompactNumber(a.totalTokens)}</div>
                          <div class="legend-pct">
                            ${pct}%${a.cost ? ` · $${a.cost.toFixed(2)}` : ''}
                          </div>
                        </div>
                      </button>
                    `;
                  })}
                </div>
              </div>
            </section>

            <!-- Projects Leaderboard -->
            <section class="card-panel tabular-nums" aria-labelledby="ov-projects-heading">
              <div class="card-head">
                <div>
                  <h2 id="ov-projects-heading" class="card-title">Workspace & Project Distribution</h2>
                  <div class="card-desc">Select a project to inspect its requests</div>
                </div>
                <m3e-segmented-button hide-selection-indicator>
                  <m3e-button-segment
                    value="follow"
                    .checked=${live(this.projectScope === 'follow')}
                    @change=${(e: Event) => {
                      if ((e.currentTarget as M3eButtonSegmentElement).checked) {
                        this.projectScope = 'follow';
                      }
                    }}
                  >
                    Range
                  </m3e-button-segment>
                  <m3e-button-segment
                    value="all-time"
                    .checked=${live(this.projectScope === 'all-time')}
                    @change=${(e: Event) => {
                      if ((e.currentTarget as M3eButtonSegmentElement).checked) {
                        this.projectScope = 'all-time';
                      }
                    }}
                  >
                    All Time
                  </m3e-button-segment>
                </m3e-segmented-button>
              </div>
              <div class="rank-list">
                ${vm.projects.slice(0, 8).map((p) => {
                  const pct = (p.totalTokens / maxProjTok) * 100;
                  return html`
                    <button
                      type="button"
                      class="rank-row"
                      @click=${() => this.filterRequests({ projectKey: p.projectKey })}
                    >
                      <div class="rank-top">
                        <span class="rank-name">${p.name}</span>
                        <span class="rank-meta">${formatCompactNumber(p.totalTokens)} · ${p.requests} reqs</span>
                      </div>
                      <div class="rank-track" aria-hidden="true">
                        <div class="rank-fill" style="width:${pct.toFixed(1)}%"></div>
                      </div>
                      ${p.displayPath
                        ? html`<div class="legend-sub" style="margin-top:0">${p.conversations} sessions · ${p.displayPath}</div>`
                        : null}
                    </button>
                  `;
                })}
              </div>
            </section>
          </div>

          ${vm.subagents.length > 0
            ? html`
                <section class="card-panel deferred-section tabular-nums" aria-labelledby="ov-subagents-heading">
                  <div class="card-head">
                    <div>
                      <h2 id="ov-subagents-heading" class="card-title">Subagent Execution</h2>
                      <div class="card-desc">Delegated autonomous agent runs & token share</div>
                    </div>
                  </div>
                  <div class="subagent-grid">
                    ${vm.subagents.map(
                      (s) => html`
                        <div class="legend-row">
                          <div class="legend-main">
                            <div class="legend-title">${s.agentName}</div>
                            <div class="legend-sub">
                              <span>${s.runs} runs</span>
                              <span>${s.requests} requests</span>
                            </div>
                          </div>
                          <div class="legend-val">${formatCompactNumber(s.totalTokens)}</div>
                        </div>
                      `
                    )}
                  </div>
                </section>
              `
            : null}
        </div>
      </div>
    `;
  }
}

if (!customElements.get('aura-overview-view')) {
  customElements.define('aura-overview-view', AuraOverviewViewElement);
}
