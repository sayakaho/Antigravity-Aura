import { css, html, LitElement, nothing } from 'lit';
import { live } from 'lit/directives/live.js';
import { repeat } from 'lit/directives/repeat.js';
import '@m3e/web/button';
import '@m3e/web/callout';
import '@m3e/web/checkbox';
import '@m3e/web/chips';
import type { M3eFilterChipElement } from '@m3e/web/chips';
import '@m3e/web/divider';
import '@m3e/web/icon-button';
import '@m3e/web/loading-indicator';
import '@m3e/web/menu';
import '@m3e/web/search';
import '@m3e/web/segmented-button';
import type { M3eButtonSegmentElement } from '@m3e/web/segmented-button';
import type { M3eCheckboxElement } from '@m3e/web/checkbox';
import { formatCompactNumber, formatFullNumber } from '../../shared/format';
import { formatHarnessLabel } from '../../shared/harness';
import type {
  HarnessId,
  RequestDetailResponse,
  RequestRecordItem,
  RequestsChartPoint,
  RequestsQueryParams,
  RequestsQueryResponse,
  RequestSortBy,
  RequestSortDir
} from '../../types';
import '../ui/charts';
import '../ui/paginator';
import { SUPPORTS_POPOVER } from '../ui/popover-core';
import {
  formatShortLocalDateTime,
  mergeKnownSources,
  type SourceFacetItem
} from '../ui/requests-filter-helpers';
import {
  SHARED_BASE_SELECT_STYLES,
  SHARED_BASE_STYLES,
  SHARED_PILL_TIER_STYLES,
  SHARED_SEARCH_BAR_STYLES,
  SHARED_VISUALLY_HIDDEN_STYLES,
  SHARED_WATERFALL_BAR_STYLES
} from '../ui/shared-styles';
import '../components/request-inspector';
import type { AuraRequestInspectorElement } from '../components/request-inspector';
import type { AuraWebDataClient } from '../data-client';

type TimeWindowPreset = 'all' | '1h' | '24h' | '7d' | '30d';
type CacheFilterValue = '' | 'issues' | 'break' | 'healthy';
type RequestColumnKey = 'time' | 'session' | 'turn' | 'model' | 'tokens' | 'cache' | 'latency' | 'cost' | 'tools';

interface RequestsQueryState {
  windowPreset: TimeWindowPreset;
  searchQuery: string;
  modelFilter: string;
  accountFilter: string;
  projectFilter: string;
  conversationFilter: string;
  sourceFilter: HarnessId;
  cacheFilter: CacheFilterValue;
  minTtftFilter: number;
  minTotDurFilter: number;
  sortBy: RequestSortBy;
  sortDir: RequestSortDir;
  page: number;
  pageSize: number;
  bucketStartTs: number;
  bucketEndTs: number;
}

const DEFAULT_QUERY: RequestsQueryState = {
  windowPreset: '7d',
  searchQuery: '',
  modelFilter: 'all',
  accountFilter: 'all',
  projectFilter: 'all',
  conversationFilter: '',
  sourceFilter: '',
  cacheFilter: '',
  minTtftFilter: 0,
  minTotDurFilter: 0,
  sortBy: 'ts',
  sortDir: 'desc',
  page: 1,
  pageSize: 50,
  bucketStartTs: 0,
  bucketEndTs: 0
};

const COLUMN_DEFS: ReadonlyArray<{ key: RequestColumnKey; label: string; defaultVisible: boolean }> = [
  { key: 'time', label: 'Time', defaultVisible: true },
  { key: 'session', label: 'Session & Project', defaultVisible: true },
  { key: 'turn', label: 'Turn / Step', defaultVisible: false },
  { key: 'model', label: 'Model', defaultVisible: true },
  { key: 'tokens', label: 'Tokens', defaultVisible: true },
  { key: 'cache', label: 'Cache', defaultVisible: true },
  { key: 'latency', label: 'TTFT & Latency', defaultVisible: true },
  { key: 'cost', label: 'Cost', defaultVisible: true },
  { key: 'tools', label: 'Tools', defaultVisible: true }
];

const DEFAULT_VISIBLE_COLS: Record<RequestColumnKey, boolean> = Object.fromEntries(
  COLUMN_DEFS.map((d) => [d.key, d.defaultVisible])
) as Record<RequestColumnKey, boolean>;

const DRAWER_BREAKPOINT_PX = 1040;
const REQ_STATE_STORAGE_KEY = 'aura.web.reqState.v1';
const REQ_COLS_STORAGE_KEY = 'aura.web.reqCols.v1';

const CSV_HEADERS = [
  'tsIso', 'conversationId', 'conversationTitle', 'isSubagent', 'agentName', 'source',
  'projectName', 'account', 'userTurnIdx', 'stepIdx', 'genSeq', 'modelId', 'modelName',
  'inTok', 'cacheRead', 'outTok', 'thinkTok', 'respTok', 'ctx', 'ctxLimit', 'ctxPct',
  'cacheHitPct', 'cacheTier', 'ttftSec', 'streamSec', 'totDur', 'tps', 'costUsd', 'tools'
];

export class AuraRequestsViewElement extends LitElement {
  static properties = {
    client: { type: Object },
    loading: { type: Boolean, state: true },
    exporting: { type: Boolean, state: true },
    errorMsg: { type: String, state: true },
    response: { type: Object, state: true },
    selectedKey: { type: String, state: true },
    detailLoading: { type: Boolean, state: true },
    detailError: { type: String, state: true },
    detail: { type: Object, state: true },
    isDrawerMode: { type: Boolean, state: true },
    showTrendChart: { type: Boolean, state: true },
    visibleCols: { type: Object, state: true },
    query: { type: Object, state: true }
  };

  static styles = [
    SHARED_BASE_STYLES,
    SHARED_VISUALLY_HIDDEN_STYLES,
    SHARED_SEARCH_BAR_STYLES,
    SHARED_BASE_SELECT_STYLES,
    SHARED_PILL_TIER_STYLES,
    SHARED_WATERFALL_BAR_STYLES,
    css`
      :host { display: block; }
      .view-shell { container-type: inline-size; container-name: requests-view; }
      .split-grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; align-items: start; }
      .split-grid.with-inspector { grid-template-columns: minmax(0, 1fr) 25.75rem; }
      .main-pane { container-type: inline-size; container-name: requests-main; min-width: 0; display: flex; flex-direction: column; gap: 0.875rem; }
      .inspector-col { position: sticky; top: 1rem; height: calc(100dvh - 2rem); min-width: 0; overscroll-behavior: contain; }
      @container requests-view (width <= 1040px) {
        .split-grid.with-inspector { grid-template-columns: minmax(0, 1fr); }
      }
      dialog.inspector-dialog {
        margin: 0 0 0 auto; padding: 0; border: none; background: transparent;
        width: min(27.5rem, calc(100vw - 1.5rem)); max-width: none; height: calc(100dvh - 1.5rem); max-height: none;
        inset-block: 0.75rem; inset-inline-end: 0.75rem; box-shadow: 0 18px 48px rgba(0, 0, 0, 0.28);
        border-radius: var(--aura-shape-xl, 28px); overflow: visible;
      }
      dialog.inspector-dialog[open] { display: block; }
      dialog.inspector-dialog:modal { overscroll-behavior: contain; }
      dialog.inspector-dialog::backdrop { background: rgba(0, 0, 0, 0.36); backdrop-filter: blur(2px); overflow: hidden; overscroll-behavior: contain; }
      .filter-card {
        background: var(--md-sys-color-surface-container-low);
        border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 28%, transparent);
        border-radius: var(--aura-shape-xl, 28px); padding: 0.875rem 1.125rem; display: flex; flex-direction: column; gap: 0.625rem;
      }
      .filter-primary-row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.625rem; }
      .filter-primary-controls { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; max-width: 100%; }
      .filter-primary-actions { display: inline-flex; align-items: center; gap: 0.5rem; }
      .filter-facets-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 0.5rem; }
      @container requests-main (width <= 720px) { .filter-facets-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
      @container requests-main (width <= 440px) { .filter-facets-grid { grid-template-columns: minmax(0, 1fr); } }
      .filter-chips-bar {
        display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 0.625rem;
        padding-top: 0.5rem; border-top: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 22%, transparent);
      }
      .chip-sep { inline-size: 1px; block-size: 1.125rem; background: color-mix(in srgb, var(--md-sys-color-outline-variant) 45%, transparent); flex-shrink: 0; }
      .req-chip-set { --m3e-chip-set-spacing: 0.375rem; }
      .req-chip-set m3e-filter-chip {
        --m3e-chip-container-height: 1.875rem; --m3e-chip-label-text-font-size: 0.75rem; --m3e-chip-label-text-font-weight: 500;
        --m3e-chip-padding-start: 0.625rem; --m3e-chip-padding-end: 0.625rem; --m3e-chip-with-icon-padding-start: 0.5rem; --m3e-chip-spacing: 0.3125rem;
      }
      @media (pointer: coarse) { .req-chip-set m3e-filter-chip { --m3e-chip-container-height: 2.5rem; } }
      .context-filter-pills { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; margin-inline-start: auto; }
      m3e-search-bar.aura-search-bar { flex: 1 1 16rem; }
      .select-wrap { position: relative; display: inline-flex; align-items: center; width: 100%; min-width: 0; }
      .select-wrap select.aura-select {
        appearance: none; background: var(--md-sys-color-surface-container-high); color: var(--md-sys-color-on-surface);
        border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 35%, transparent);
        border-radius: 9999px; padding: 0.4375rem 2rem 0.4375rem 0.875rem; font: inherit; font-size: 0.78125rem;
        font-weight: 500; line-height: 1.3; cursor: pointer; width: 100%; min-block-size: 2rem; text-overflow: ellipsis;
      }
      .select-wrap select.aura-select::picker-icon { display: none; }
      .select-wrap select.aura-select::picker(select) { margin-block-start: 0.25rem; }
      .select-wrap select.aura-select option { padding: 0.4375rem 0.625rem; font-size: 0.78125rem; }
      .select-wrap aura-icon { position: absolute; right: 0.625rem; pointer-events: none; color: var(--md-sys-color-on-surface-variant); }
      .summary-strip { display: grid; grid-template-columns: repeat(auto-fit, minmax(8.75rem, 1fr)); gap: 0.625rem; }
      .stat-tile {
        background: var(--md-sys-color-surface-container-low);
        border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 26%, transparent);
        border-radius: 18px; padding: 0.75rem 0.875rem;
      }
      .stat-k { font-size: 0.6875rem; line-height: 1.3; color: var(--md-sys-color-on-surface-variant); font-weight: 600; }
      .stat-v { font-size: 1.25rem; font-weight: 800; line-height: 1.25; margin-top: 2px; color: var(--md-sys-color-on-surface); letter-spacing: -0.02em; }
      .stat-sub { font-size: 0.6875rem; line-height: 1.35; margin-top: 0.25rem; color: var(--md-sys-color-on-surface-variant); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .table-card {
        background: var(--md-sys-color-surface-container-low);
        border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 28%, transparent);
        border-radius: var(--aura-shape-xl, 28px); overflow-x: clip; display: flex; flex-direction: column;
      }
      .table-head-bar {
        display: flex; justify-content: space-between; align-items: center; padding: 0.75rem 1.125rem;
        border-bottom: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 25%, transparent);
        font-size: 0.78125rem; line-height: 1.4; color: var(--md-sys-color-on-surface-variant); gap: 0.625rem; flex-wrap: wrap;
        border-radius: var(--aura-shape-xl, 28px) var(--aura-shape-xl, 28px) 0 0;
      }
      .head-meta, .head-actions { display: inline-flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; }
      .head-meta { gap: 0.625rem; }
      .tok-legend { display: inline-flex; align-items: center; gap: 0.5rem; font-size: 0.6875rem; color: var(--md-sys-color-on-surface-variant); padding-inline-end: 0.25rem; }
      .tok-legend-item { display: inline-flex; align-items: center; gap: 0.25rem; }
      .tok-legend-dot { width: 7px; height: 7px; border-radius: 9999px; display: inline-block; }
      .toolbar-chip-btn {
        display: inline-flex; align-items: center; gap: 0.3125rem; padding: 0.3125rem 0.6875rem; min-block-size: 1.875rem;
        border-radius: 9999px; border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 40%, transparent);
        background: var(--md-sys-color-surface-container); color: var(--md-sys-color-on-surface);
        font: inherit; font-size: 0.75rem; font-weight: 600; cursor: pointer; transition: background 140ms ease;
      }
      .toolbar-chip-btn:hover { background: var(--md-sys-color-surface-container-high); }
      .toolbar-chip-btn:disabled { opacity: 0.55; cursor: not-allowed; }
      .popover-panel {
        padding: 0.625rem; border-radius: var(--aura-shape-md, 16px);
        border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 42%, transparent);
        background: var(--md-sys-color-surface-container-high); color: var(--md-sys-color-on-surface);
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.24); min-width: 12.5rem; max-width: min(18rem, calc(100vw - 1.5rem));
      }
      .popover-panel[popover]:is(:popover-open, .\:popover-open), .popover-panel[data-open] { display: flex; flex-direction: column; gap: 0.25rem; }
      @supports not selector(:popover-open) { .popover-panel[popover]:not(.\:popover-open):not([data-open]) { display: none; } }
      @supports (position-area: block-end) {
        .popover-panel[popover] {
          inset: auto; margin: 0; margin-block-start: 0.375rem;
          position-area: block-end span-inline-start; position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline;
        }
      }
      .popover-title { font-size: 0.6875rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--md-sys-color-on-surface-variant); padding: 0.25rem 0.5rem 0.375rem 0.5rem; }
      .popover-check-row { display: flex; align-items: center; gap: 0.25rem; padding: 0.125rem 0.5rem 0.125rem 0.125rem; border-radius: 10px; font-size: 0.78125rem; cursor: pointer; }
      .popover-check-row m3e-checkbox { --md-sys-density-scale: -3; }
      .popover-check-row:hover { background: var(--md-sys-color-surface-container-highest); }
      .compact-menu { --md-sys-density-scale: -3; --m3e-menu-item-label-text-font-size: 0.8125rem; }
      m3e-callout.error-callout { display: block; margin: 0.625rem 1.125rem; --m3e-callout-top-space: 0.625rem; --m3e-callout-bottom-space: 0.625rem; --m3e-callout-leading-space: 0.875rem; --m3e-callout-trailing-space: 0.875rem; }
      .error-banner-inner { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; flex-wrap: wrap; font-size: 0.78125rem; font-weight: 600; }
      .loading-pill { display: inline-flex; align-items: center; gap: 0.375rem; padding: 0.125rem 0.5625rem; border-radius: 9999px; font-size: 0.6875rem; font-weight: 600; background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container); }
      .table-scroll { overflow-x: auto; }
      .table-scroll:focus-visible { outline-offset: -2px; }
      table { width: 100%; border-collapse: collapse; font-size: 0.78125rem; line-height: 1.4; text-align: left; }
      thead th {
        position: sticky; inset-block-start: 0; z-index: 2; background: var(--md-sys-color-surface-container);
        color: var(--md-sys-color-on-surface-variant); font-size: 0.6875rem; font-weight: 700;
        text-transform: uppercase; letter-spacing: 0.04em; padding: 0.6875rem 0.875rem;
        border-bottom: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 30%, transparent); white-space: nowrap;
      }
      thead th:has(> button) { padding: 0; }
      th.num-col, td.num-col { text-align: end; }
      th.sortable button {
        all: unset; box-sizing: border-box; cursor: pointer; display: flex; align-items: center; gap: 0.25rem;
        width: 100%; min-block-size: 2.25rem; padding: 0.6875rem 0.875rem; color: inherit;
      }
      th.sortable.num-col button { justify-content: flex-end; }
      th.sortable button:hover { color: var(--md-sys-color-primary); }
      th.sortable button:focus-visible, tbody tr:focus-visible { outline: 2px solid var(--md-sys-color-primary, #9b4528); outline-offset: -2px; }
      tbody tr { cursor: pointer; border-bottom: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 24%, transparent); transition: background 120ms ease; }
      tbody tr:hover { background: var(--md-sys-color-surface-container); }
      tbody tr.selected { background: var(--md-sys-color-primary-container); color: var(--md-sys-color-on-primary-container); }
      tbody td { padding: 0.6875rem 0.875rem; vertical-align: middle; white-space: nowrap; }
      .cell-main { display: block; font-weight: 600; max-width: 16rem; overflow: hidden; text-overflow: ellipsis; }
      .cell-sub { font-size: 0.6875rem; opacity: 0.78; max-width: 16rem; overflow: hidden; text-overflow: ellipsis; margin-top: 1px; }
      .cell-mono { font-family: var(--aura-mono); letter-spacing: -0.01em; }
      .tok-cell, .lat-cell { display: flex; flex-direction: column; gap: 0.25rem; width: 100%; }
      .tok-cell { min-width: 8rem; }
      .lat-cell { min-width: 10.75rem; }
      .tok-nums, .cost-val { font-weight: 600; }
      .tok-sep { font-weight: 400; opacity: 0.55; margin-inline: 0.0625rem; }
      .tok-cache-val { color: var(--aura-tier-healthy); }
      tbody tr.selected .tok-cache-val { color: inherit; opacity: 0.92; }
      .tok-mini-bar, .lat-bar { display: flex; width: 100%; height: 4px; border-radius: 9999px; overflow: hidden; background: var(--md-sys-color-surface-container-highest); }
      .lat-row { display: flex; align-items: baseline; justify-content: space-between; gap: 0.625rem; }
      .lat-ttft { display: inline-flex; align-items: baseline; gap: 0.25rem; }
      .lat-k { font-size: 0.65625rem; font-weight: 700; letter-spacing: 0.03em; text-transform: uppercase; opacity: 0.72; }
      .lat-v { font-weight: 700; }
      .lat-ttft.lat-warn .lat-v { color: var(--aura-tier-degraded); }
      .lat-ttft.lat-break .lat-v { color: var(--aura-tier-break); }
      .lat-tps { font-size: 0.71875rem; font-weight: 600; color: var(--md-sys-color-on-surface-variant); }
      .lat-sub { font-size: 0.6875rem; opacity: 0.78; }
      tbody tr.selected .lat-tps, tbody tr.selected .lat-ttft.lat-warn .lat-v, tbody tr.selected .lat-ttft.lat-break .lat-v { color: inherit; }
      tbody tr.selected .lat-tps { opacity: 0.86; }
      .cache-badge { min-width: 2.875rem; justify-content: center; }
      .badge-btn { border: none; font: inherit; font-size: 0.6875rem; font-weight: 600; cursor: pointer; gap: 0.25rem; max-width: 11.5rem; transition: filter 120ms ease; }
      .badge-btn:hover { filter: brightness(0.94); }
      .tool-name-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
      .tool-more { flex-shrink: 0; opacity: 0.8; }
      .paginator-bar {
        display: flex; justify-content: space-between; align-items: center; padding: 0.625rem 1.125rem;
        background: var(--md-sys-color-surface-container); flex-wrap: wrap; gap: 0.625rem;
        border-radius: 0 0 var(--aura-shape-xl, 28px) var(--aura-shape-xl, 28px);
      }
      .empty-row { padding: 3rem 1rem; text-align: center; color: var(--md-sys-color-on-surface-variant); }
    `
  ];

  declare client: AuraWebDataClient;
  declare loading: boolean;
  declare exporting: boolean;
  declare errorMsg: string;
  declare response: RequestsQueryResponse | null;
  declare selectedKey: string;
  declare detailLoading: boolean;
  declare detailError: string;
  declare detail: RequestDetailResponse | null;
  declare isDrawerMode: boolean;
  declare showTrendChart: boolean;
  declare visibleCols: Record<RequestColumnKey, boolean>;
  declare query: RequestsQueryState;

  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private listAbortController: AbortController | null = null;
  private listSeq = 0;
  private detailAbortController: AbortController | null = null;
  private detailSeq = 0;
  private lastDetailArgs: { conversationId: string; genSeq: number } | null = null;
  private layoutResizeObs: ResizeObserver | null = null;
  private observedShellEl: Element | null = null;
  private pressedOutsideDialog = false;
  private suppressNextDialogClose = false;
  private knownSources: SourceFacetItem[] = [];

  private get sourceFilter(): HarnessId {
    return this.query.sourceFilter;
  }

  private set sourceFilter(value: HarnessId) {
    this.query = { ...this.query, sourceFilter: value };
  }

  constructor() {
    super();
    this.loading = false;
    this.exporting = false;
    this.errorMsg = '';
    this.response = null;
    this.selectedKey = '';
    this.detailLoading = false;
    this.detailError = '';
    this.detail = null;
    this.isDrawerMode = typeof window !== 'undefined' ? window.innerWidth <= DRAWER_BREAKPOINT_PX : false;
    this.showTrendChart = true;
    this.visibleCols = { ...DEFAULT_VISIBLE_COLS };
    this.query = { ...DEFAULT_QUERY };

    try {
      if (localStorage.getItem('aura.web.reqChart') === '0') this.showTrendChart = false;
      const rawCols = localStorage.getItem(REQ_COLS_STORAGE_KEY);
      if (rawCols) {
        const parsed = JSON.parse(rawCols) as Partial<Record<RequestColumnKey, boolean>>;
        const merged = { ...DEFAULT_VISIBLE_COLS };
        for (const def of COLUMN_DEFS) {
          if (typeof parsed[def.key] === 'boolean') merged[def.key] = parsed[def.key]!;
        }
        if (Object.values(merged).some(Boolean)) this.visibleCols = merged;
      }
    } catch {}

    this.restorePersistedState();
    this.knownSources = mergeKnownSources(this.knownSources, [], this.query.sourceFilter);
  }

  private restorePersistedState(): void {
    try {
      const raw = sessionStorage.getItem(REQ_STATE_STORAGE_KEY);
      if (!raw) return;
      const s = JSON.parse(raw) as Partial<RequestsQueryState>;
      const next: RequestsQueryState = { ...DEFAULT_QUERY };
      if (s.windowPreset && ['all', '1h', '24h', '7d', '30d'].includes(s.windowPreset)) next.windowPreset = s.windowPreset;
      if (typeof s.searchQuery === 'string') next.searchQuery = s.searchQuery;
      if (typeof s.modelFilter === 'string' && s.modelFilter) next.modelFilter = s.modelFilter;
      if (typeof s.accountFilter === 'string' && s.accountFilter) next.accountFilter = s.accountFilter;
      if (typeof s.projectFilter === 'string' && s.projectFilter) next.projectFilter = s.projectFilter;
      if (typeof s.conversationFilter === 'string') next.conversationFilter = s.conversationFilter;
      if (typeof s.sourceFilter === 'string' && s.sourceFilter.trim()) next.sourceFilter = s.sourceFilter.trim();
      if (s.cacheFilter === 'issues' || s.cacheFilter === 'break' || s.cacheFilter === 'healthy') next.cacheFilter = s.cacheFilter;
      if (typeof s.minTtftFilter === 'number' && s.minTtftFilter >= 0) next.minTtftFilter = s.minTtftFilter;
      if (typeof s.minTotDurFilter === 'number' && s.minTotDurFilter >= 0) next.minTotDurFilter = s.minTotDurFilter;
      if (s.sortBy && ['ts', 'tot_dur', 'ttft_sec', 'cost_usd', 'ctx_pct', 'tps', 'in_tok', 'out_tok'].includes(s.sortBy)) next.sortBy = s.sortBy;
      if (s.sortDir === 'asc' || s.sortDir === 'desc') next.sortDir = s.sortDir;
      if (typeof s.page === 'number' && s.page >= 1) next.page = s.page;
      if (typeof s.pageSize === 'number' && [25, 50, 100].includes(s.pageSize)) next.pageSize = s.pageSize;
      if (typeof s.bucketStartTs === 'number' && typeof s.bucketEndTs === 'number' && s.bucketStartTs > 0 && s.bucketEndTs > s.bucketStartTs) {
        next.bucketStartTs = s.bucketStartTs;
        next.bucketEndTs = s.bucketEndTs;
      }
      this.query = next;
    } catch {}
  }

  private persistState(): void {
    try {
      sessionStorage.setItem(REQ_STATE_STORAGE_KEY, JSON.stringify(this.query));
    } catch {}
  }

  private updateQuery(
    patch: Partial<RequestsQueryState>,
    opts: { resetPage?: boolean; fetch?: boolean; persist?: boolean } = {}
  ): void {
    const { resetPage = true, fetch = true, persist = true } = opts;
    this.query = { ...this.query, ...patch, ...(resetPage ? { page: 1 } : {}) };
    if (persist) this.persistState();
    if (fetch) void this.fetchRequests();
  }

  private toggleColumn(key: RequestColumnKey): void {
    if (this.visibleCols[key] && Object.values(this.visibleCols).filter(Boolean).length <= 1) return;
    this.visibleCols = { ...this.visibleCols, [key]: !this.visibleCols[key] };
    try { localStorage.setItem(REQ_COLS_STORAGE_KEY, JSON.stringify(this.visibleCols)); } catch {}
  }

  private resetColumns(): void {
    this.visibleCols = { ...DEFAULT_VISIBLE_COLS };
    try { localStorage.setItem(REQ_COLS_STORAGE_KEY, JSON.stringify(this.visibleCols)); } catch {}
  }

  private togglePopoverFallback(id: string): void {
    if (SUPPORTS_POPOVER) return;
    const panel = this.renderRoot.querySelector(`#${id}`) as HTMLElement | null;
    if (!panel) return;
    const open = panel.hasAttribute('data-open');
    for (const other of this.renderRoot.querySelectorAll('.popover-panel[data-open]')) other.removeAttribute('data-open');
    if (!open) panel.setAttribute('data-open', '');
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.fetchRequests();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.searchTimer) { clearTimeout(this.searchTimer); this.searchTimer = null; }
    this.listAbortController?.abort();
    this.listAbortController = null;
    this.detailAbortController?.abort();
    this.detailAbortController = null;
    this.layoutResizeObs?.disconnect();
    this.layoutResizeObs = null;
    this.observedShellEl = null;
  }

  protected updated(): void {
    const shell = this.renderRoot.querySelector('.view-shell');
    if (shell && shell !== this.observedShellEl) {
      this.layoutResizeObs?.disconnect();
      this.observedShellEl = shell;
      const applyWidth = (w: number) => {
        if (w <= 0) return;
        const nextDrawer = w <= DRAWER_BREAKPOINT_PX;
        if (nextDrawer !== this.isDrawerMode) {
          const dlg = this.renderRoot.querySelector('.inspector-dialog') as HTMLDialogElement | null;
          if (!nextDrawer && dlg?.open) {
            this.suppressNextDialogClose = true;
            dlg.close();
          }
          this.isDrawerMode = nextDrawer;
        }
      };
      if (typeof ResizeObserver !== 'undefined') {
        this.layoutResizeObs = new ResizeObserver((entries) => {
          applyWidth(Math.floor(entries[0]?.contentRect?.width ?? 0));
        });
        this.layoutResizeObs.observe(shell);
      } else {
        applyWidth(Math.floor((shell as HTMLElement).clientWidth));
      }
    }

    if (this.selectedKey && this.isDrawerMode) {
      const dlg = this.renderRoot.querySelector('.inspector-dialog') as HTMLDialogElement | null;
      if (dlg && !dlg.open) {
        dlg.showModal();
        const inspector = dlg.querySelector('aura-request-inspector') as AuraRequestInspectorElement | null;
        requestAnimationFrame(() => inspector?.focusCloseButton?.());
      }
    }
  }

  public applyExternalFilter(filter: Partial<RequestsQueryParams>): void {
    const patch: Partial<RequestsQueryState> = {};
    if (filter.modelId !== undefined) patch.modelFilter = filter.modelId || 'all';
    if (filter.account !== undefined) patch.accountFilter = filter.account || 'all';
    if (filter.projectKey !== undefined) patch.projectFilter = filter.projectKey || 'all';
    if (filter.conversationId !== undefined) patch.conversationFilter = filter.conversationId || '';
    if (filter.source !== undefined) this.sourceFilter = filter.source || '';
    if (filter.cacheTier !== undefined) {
      patch.cacheFilter =
        filter.cacheTier === 'break' || filter.cacheTier === 'issues' || filter.cacheTier === 'healthy'
          ? filter.cacheTier
          : '';
    }
    if (filter.cacheTier === 'break') patch.windowPreset = 'all';
    this.knownSources = mergeKnownSources(this.knownSources, this.response?.facets?.sources || [], this.query.sourceFilter);
    this.updateQuery(patch);
  }

  private buildQueryParams(): RequestsQueryParams {
    const q = this.query;
    let startTs: number | undefined;
    let endTs: number | undefined;
    if (q.bucketStartTs > 0 && q.bucketEndTs > 0) {
      startTs = q.bucketStartTs;
      endTs = q.bucketEndTs;
    } else if (q.windowPreset !== 'all') {
      const now = Math.floor(Date.now() / 1000);
      const offset = q.windowPreset === '1h' ? 3600 : q.windowPreset === '24h' ? 86400 : q.windowPreset === '7d' ? 7 * 86400 : 30 * 86400;
      startTs = now - offset;
    }
    return {
      startTs,
      endTs,
      modelId: q.modelFilter !== 'all' ? q.modelFilter : undefined,
      account: q.accountFilter !== 'all' ? q.accountFilter : undefined,
      projectKey: q.projectFilter !== 'all' ? q.projectFilter : undefined,
      conversationId: q.conversationFilter || undefined,
      source: q.sourceFilter || undefined,
      cacheTier: q.cacheFilter || undefined,
      minTtft: q.minTtftFilter > 0 ? q.minTtftFilter : undefined,
      minTotDur: q.minTotDurFilter > 0 ? q.minTotDurFilter : undefined,
      search: q.searchQuery || undefined,
      sortBy: q.sortBy,
      sortDir: q.sortDir,
      page: q.page,
      pageSize: q.pageSize
    };
  }

  public async fetchRequests(force = false): Promise<void> {
    if (!this.client) return;
    this.listAbortController?.abort();
    const controller = new AbortController();
    this.listAbortController = controller;
    const seq = ++this.listSeq;
    this.loading = true;
    this.errorMsg = '';
    try {
      const res = await this.client.queryRequests(this.buildQueryParams(), force, {
        signal: controller.signal,
        throwOnError: true
      });
      if (seq !== this.listSeq) return;
      this.knownSources = mergeKnownSources(this.knownSources, res?.facets?.sources || [], this.query.sourceFilter);
      this.response = res;
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) return;
      if (seq === this.listSeq) this.errorMsg = err instanceof Error ? err.message : 'Failed to load requests';
    } finally {
      if (seq === this.listSeq) this.loading = false;
    }
  }

  private async openInspector(conversationId: string, genSeq: number) {
    this.lastDetailArgs = { conversationId, genSeq };
    this.selectedKey = `${conversationId}:${genSeq}`;
    this.detailAbortController?.abort();
    const controller = new AbortController();
    this.detailAbortController = controller;
    const seq = ++this.detailSeq;
    this.detailLoading = true;
    this.detailError = '';
    try {
      const detail = await this.client.getRequestDetail(conversationId, genSeq, {
        signal: controller.signal,
        throwOnError: true
      });
      if (seq !== this.detailSeq) return;
      this.detail = detail;
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) return;
      if (seq === this.detailSeq) {
        this.detail = null;
        this.detailError = err instanceof Error ? err.message : 'Failed to load request detail';
      }
    } finally {
      if (seq === this.detailSeq) this.detailLoading = false;
    }
  }

  private closeInspector(): void {
    this.detailAbortController?.abort();
    this.detailAbortController = null;
    this.detailSeq++;
    const dlg = this.renderRoot.querySelector('.inspector-dialog') as HTMLDialogElement | null;
    if (dlg?.open) {
      dlg.close();
      return;
    }
    this.clearInspectorState();
  }

  private clearInspectorState(): void {
    this.selectedKey = '';
    this.detail = null;
    this.detailError = '';
    this.detailLoading = false;
    this.lastDetailArgs = null;
  }

  private handleDialogClose(): void {
    if (this.suppressNextDialogClose) {
      this.suppressNextDialogClose = false;
      return;
    }
    this.clearInspectorState();
  }

  private isOutsideDialog(e: PointerEvent, dialog: HTMLDialogElement): boolean {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  }

  private toggleSort(col: RequestSortBy) {
    const sortDir: RequestSortDir = this.query.sortBy === col && this.query.sortDir === 'desc' ? 'asc' : 'desc';
    this.updateQuery({ sortBy: col, sortDir });
  }

  private toggleTrendChart() {
    this.showTrendChart = !this.showTrendChart;
    try { localStorage.setItem('aura.web.reqChart', this.showTrendChart ? '1' : '0'); } catch {}
  }

  private onSearchInput(val: string) {
    if (val === this.query.searchQuery) return;
    this.updateQuery({ searchQuery: val }, { resetPage: false, fetch: false, persist: false });
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      this.updateQuery({}, { resetPage: true, fetch: true, persist: true });
    }, 220);
  }

  private flushSearchNow(overrideQuery?: string) {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    this.updateQuery(overrideQuery !== undefined ? { searchQuery: overrideQuery } : {});
  }

  private onBucketSelect(pt: RequestsChartPoint) {
    const clear = this.query.bucketStartTs === pt.bucketStartTs;
    this.updateQuery({
      bucketStartTs: clear ? 0 : pt.bucketStartTs,
      bucketEndTs: clear ? 0 : pt.bucketStartTs + 3600
    });
  }

  private countActiveFilters(): number {
    const q = this.query;
    return (
      (q.windowPreset !== '7d' ? 1 : 0) +
      (q.searchQuery.trim() ? 1 : 0) +
      (q.modelFilter !== 'all' ? 1 : 0) +
      (q.accountFilter !== 'all' ? 1 : 0) +
      (q.projectFilter !== 'all' ? 1 : 0) +
      (q.conversationFilter ? 1 : 0) +
      (q.sourceFilter ? 1 : 0) +
      (q.cacheFilter ? 1 : 0) +
      (q.minTtftFilter > 0 ? 1 : 0) +
      (q.minTotDurFilter > 0 ? 1 : 0) +
      (q.bucketStartTs > 0 ? 1 : 0) +
      (q.sortBy !== 'ts' || q.sortDir !== 'desc' ? 1 : 0)
    );
  }

  private syncSearchClearable(): void {
    void this.updateComplete.then(() => {
      (this.renderRoot.querySelector('#req-search-input') as HTMLInputElement | null)?.dispatchEvent(new Event('input'));
    });
  }

  private resetFilters() {
    if (this.searchTimer) { clearTimeout(this.searchTimer); this.searchTimer = null; }
    this.updateQuery({ ...DEFAULT_QUERY, pageSize: this.query.pageSize });
    this.syncSearchClearable();
  }

  private filterByTool(toolName: string): void {
    if (!toolName) return;
    if (this.searchTimer) { clearTimeout(this.searchTimer); this.searchTimer = null; }
    this.updateQuery({ searchQuery: toolName });
    this.syncSearchClearable();
  }

  private stepInspectorRow(delta: -1 | 1): void {
    const items = this.response?.items || [];
    const idx = items.findIndex((r) => `${r.conversationId}:${r.genSeq}` === this.selectedKey);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= items.length) return;
    const next = items[nextIdx];
    void this.openInspector(next.conversationId, next.genSeq);
    (this.renderRoot.querySelectorAll('tbody tr')[nextIdx] as HTMLElement | undefined)?.scrollIntoView({ block: 'nearest' });
  }

  private buildCsv(rows: RequestRecordItem[]): string {
    const esc = (v: unknown) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    return [
      CSV_HEADERS.join(','),
      ...rows.map((r) =>
        [
          r.ts ? new Date(r.ts * 1000).toISOString() : '', r.conversationId, r.conversationTitle,
          r.isSubagent, r.agentName, r.source, r.projectName, r.account, r.userTurnIdx, r.stepIdx,
          r.genSeq, r.modelId, r.modelName, r.inTok, r.cacheRead, r.outTok, r.thinkTok, r.respTok,
          r.ctx, r.ctxLimit, r.ctxPct, r.cacheHitPct ?? '', r.cacheTier, r.ttftSec, r.streamSec,
          r.totDur, r.tps, r.costUsd, r.tools.map((t) => t.rawName).join('; ')
        ].map(esc).join(',')
      )
    ].join('\n');
  }

  private async exportRequests(format: 'csv' | 'json', scope: 'page' | 'top200'): Promise<void> {
    if (!this.client || this.exporting) return;
    let rows = this.response?.items || [];
    if (scope === 'top200') {
      this.exporting = true;
      try {
        const res = await this.client.queryRequests({ ...this.buildQueryParams(), page: 1, pageSize: 200 }, false, { throwOnError: true });
        rows = res.items;
      } catch (err) {
        this.errorMsg = err instanceof Error ? err.message : 'Export failed';
        this.exporting = false;
        return;
      }
      this.exporting = false;
    }
    if (rows.length === 0) return;
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const suffix = scope === 'top200' ? 'top200' : `page-${this.query.page}`;
    const isJson = format === 'json';
    const blob = new Blob([isJson ? JSON.stringify(rows, null, 2) : this.buildCsv(rows)], {
      type: isJson ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8'
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `aura-requests-${suffix}-${stamp}.${format}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  private renderTokenMiniBar(r: RequestRecordItem) {
    const sum = Math.max(1, r.inTok + r.cacheRead + r.outTok + r.thinkTok);
    const label = `Token mix: Cache ${formatCompactNumber(r.cacheRead)}, Input ${formatCompactNumber(r.inTok)}, Output ${formatCompactNumber(r.outTok)}, Thinking ${formatCompactNumber(r.thinkTok)}`;
    return html`
      <div class="tok-mini-bar" role="img" aria-label="${label}">
        <div style="width:${(r.cacheRead / sum) * 100}%;background:var(--aura-tok-cache)"></div>
        <div style="width:${(r.inTok / sum) * 100}%;background:var(--aura-tok-in)"></div>
        <div style="width:${(r.outTok / sum) * 100}%;background:var(--aura-tok-out)"></div>
        <div style="width:${(r.thinkTok / sum) * 100}%;background:var(--aura-tok-think)"></div>
      </div>
    `;
  }

  private renderLatencyCell(r: RequestRecordItem) {
    const ttft = Math.max(0, Number(r.ttftSec) || 0);
    const stream = Math.max(0, Number(r.streamSec) || 0);
    const totDur = Math.max(0, Number(r.totDur) || ttft + stream);
    const ttftPct = totDur > 0 ? Math.min(100, Math.max(0, Math.round((ttft / totDur) * 100))) : 0;
    const streamPct = totDur > 0 ? Math.max(0, 100 - ttftPct) : 0;
    const ttftClass = ttft >= 10 ? 'lat-break' : ttft >= 3 ? 'lat-warn' : '';

    return html`
      <div class="lat-cell">
        <div class="lat-row">
          <span class="lat-ttft ${ttftClass}"><span class="lat-k">TTFT</span><span class="lat-v">${ttft.toFixed(2)}s</span></span>
          <span class="lat-tps">${r.tps > 0 ? `${r.tps} tok/s` : '-'}</span>
        </div>
        <div
          class="lat-bar"
          role="img"
          aria-label="${totDur > 0 ? `Timing mix: TTFT ${ttftPct}% (${ttft.toFixed(2)}s), Stream ${streamPct}% (${stream.toFixed(2)}s), Total ${totDur.toFixed(2)}s` : 'No timing data'}"
        >
          <div class="wf-ttft" style="width:${ttftPct}%"></div>
          <div class="wf-stream" style="width:${streamPct}%"></div>
        </div>
        <div class="lat-row lat-sub">
          <span>${stream > 0 ? `Stream ${stream.toFixed(2)}s` : 'Stream -'}</span>
          <span>Total ${totDur.toFixed(2)}s</span>
        </div>
      </div>
    `;
  }

  private renderSortArrow(col: RequestSortBy) {
    if (this.query.sortBy !== col) return null;
    return html`<aura-icon aria-hidden="true" name="${this.query.sortDir === 'asc' ? 'chevron_up' : 'chevron_down'}" size="14"></aura-icon>`;
  }

  private sortAttr(col: RequestSortBy) {
    return this.query.sortBy === col ? (this.query.sortDir === 'asc' ? 'ascending' : 'descending') : nothing;
  }

  render() {
    const q = this.query;
    const res = this.response;
    const summary = res?.summary;
    const facets = res?.facets;
    const items = res?.items || [];
    const inspectorOpen = Boolean(this.selectedKey);
    const showSideInspector = inspectorOpen && !this.isDrawerMode;
    const activeFilters = this.countActiveFilters();
    const cols = this.visibleCols;
    const visibleColCount = Math.max(1, COLUMN_DEFS.reduce((acc, def) => acc + (cols[def.key] ? 1 : 0), 0));
    const selectedIdx = items.findIndex((r) => `${r.conversationId}:${r.genSeq}` === this.selectedKey);
    const statusText = this.errorMsg
      ? `Error loading requests: ${this.errorMsg}`
      : this.loading
        ? ''
        : `Showing ${items.length} of ${formatFullNumber(res?.totalCount || 0)} requests on page ${q.page}`;

    const inspectorEl = (inDialog: boolean) => html`
      <aura-request-inspector
        ?in-dialog=${inDialog}
        show-row-nav
        .hasPrev=${selectedIdx > 0}
        .hasNext=${selectedIdx >= 0 && selectedIdx < items.length - 1}
        .detail=${this.detail}
        .loading=${this.detailLoading}
        .error=${this.detailError}
        @close=${() => this.closeInspector()}
        @step-prev=${() => this.stepInspectorRow(-1)}
        @step-next=${() => this.stepInspectorRow(1)}
        @retry-detail=${() => {
          if (this.lastDetailArgs) void this.openInspector(this.lastDetailArgs.conversationId, this.lastDetailArgs.genSeq);
        }}
        @select-step=${(e: CustomEvent<{ conversationId: string; genSeq: number }>) =>
          this.openInspector(e.detail.conversationId, e.detail.genSeq)}
      ></aura-request-inspector>
    `;

    const sourceItems = mergeKnownSources(this.knownSources, facets?.sources || [], q.sourceFilter);
    const showSourceChips = sourceItems.length > 1 || Boolean(q.sourceFilter);

    return html`
      <div class="view-shell">
        <div class="split-grid ${showSideInspector ? 'with-inspector' : ''}">
          <div class="main-pane">
            <search aria-label="Filter requests">
              <div class="filter-card">
                <div class="filter-primary-row">
                  <m3e-search-bar clearable class="aura-search-bar" @clear=${() => this.flushSearchNow('')}>
                    <aura-icon slot="leading" name="search" size="18" aria-hidden="true"></aura-icon>
                    <input
                      slot="input"
                      id="req-search-input"
                      name="search"
                      aria-label="Search requests"
                      autocorrect="off"
                      autocapitalize="none"
                      spellcheck="false"
                      enterkeyhint="search"
                      placeholder="Search model, session title, project, account, or tool name..."
                      .value=${q.searchQuery}
                      @input=${(e: Event) => this.onSearchInput((e.target as HTMLInputElement).value)}
                      @keydown=${(e: KeyboardEvent) => {
                        if (e.key === 'Enter' && !e.isComposing) {
                          e.preventDefault();
                          this.flushSearchNow();
                        }
                      }}
                    />
                  </m3e-search-bar>

                  <div class="filter-primary-controls">
                    <m3e-segmented-button hide-selection-indicator>
                      ${(['1h', '24h', '7d', '30d', 'all'] as TimeWindowPreset[]).map((p) => html`
                        <m3e-button-segment
                          value=${p}
                          .checked=${live(q.windowPreset === p)}
                          @change=${(e: Event) => {
                            if ((e.currentTarget as M3eButtonSegmentElement).checked) {
                              this.updateQuery({ windowPreset: p, bucketStartTs: 0, bucketEndTs: 0 });
                            }
                          }}
                        >
                          ${p.toUpperCase()}
                        </m3e-button-segment>
                      `)}
                    </m3e-segmented-button>

                    <div class="filter-primary-actions">
                      <m3e-button variant="outlined" size="small" @click=${() => this.toggleTrendChart()}>
                        <aura-icon slot="icon" name="bar_chart" size="16" aria-hidden="true"></aura-icon>
                        ${this.showTrendChart ? 'Hide Trend' : 'Show Trend'}
                      </m3e-button>
                      <m3e-button variant="outlined" size="small" ?disabled=${activeFilters === 0} @click=${() => this.resetFilters()}>
                        ${activeFilters > 0 ? `Reset (${activeFilters})` : 'Reset'}
                      </m3e-button>
                    </div>
                  </div>
                </div>

                <div class="filter-facets-grid">
                  <div class="select-wrap">
                    <select class="aura-select" id="req-filter-model" name="modelFilter" aria-label="Filter by model" .value=${q.modelFilter} @change=${(e: Event) => this.updateQuery({ modelFilter: (e.target as HTMLSelectElement).value })}>
                      <option value="all">All Models</option>
                      ${(facets?.models || []).map((m) => html`<option value="${m.modelId}">${m.modelName} (${m.count})</option>`)}
                    </select>
                    <aura-icon name="chevron_down" size="16" aria-hidden="true"></aura-icon>
                  </div>

                  <div class="select-wrap">
                    <select class="aura-select" id="req-filter-account" name="accountFilter" aria-label="Filter by account" .value=${q.accountFilter} @change=${(e: Event) => this.updateQuery({ accountFilter: (e.target as HTMLSelectElement).value })}>
                      <option value="all">All Accounts</option>
                      ${(facets?.accounts || []).map((a) => html`<option value="${a.account}">${a.account} (${a.count})</option>`)}
                    </select>
                    <aura-icon name="chevron_down" size="16" aria-hidden="true"></aura-icon>
                  </div>

                  <div class="select-wrap">
                    <select class="aura-select" id="req-filter-project" name="projectFilter" aria-label="Filter by project" .value=${q.projectFilter} @change=${(e: Event) => this.updateQuery({ projectFilter: (e.target as HTMLSelectElement).value })}>
                      <option value="all">All Projects</option>
                      ${(facets?.projects || []).map((p) => html`<option value="${p.projectKey}">${p.projectName} (${p.count})</option>`)}
                    </select>
                    <aura-icon name="chevron_down" size="16" aria-hidden="true"></aura-icon>
                  </div>

                  <div class="select-wrap">
                    <select
                      class="aura-select"
                      id="req-sort-by"
                      name="sortBy"
                      aria-label="Sort requests"
                      .value=${`${q.sortBy}:${q.sortDir}`}
                      @change=${(e: Event) => {
                        const [sb, sd] = (e.target as HTMLSelectElement).value.split(':');
                        this.updateQuery({ sortBy: sb as RequestSortBy, sortDir: sd as RequestSortDir });
                      }}
                    >
                      <option value="ts:desc">Sort: Latest First</option>
                      <option value="ts:asc">Sort: Oldest First</option>
                      <option value="tot_dur:desc">Sort: Slowest Total</option>
                      <option value="ttft_sec:desc">Sort: Highest TTFT</option>
                      <option value="cost_usd:desc">Sort: Highest Cost</option>
                      <option value="ctx_pct:desc">Sort: Largest Context %</option>
                      <option value="tps:desc">Sort: Fastest TPS</option>
                      <option value="out_tok:desc">Sort: Highest Output</option>
                    </select>
                    <aura-icon name="chevron_down" size="16" aria-hidden="true"></aura-icon>
                  </div>
                </div>

                <div class="filter-chips-bar">
                  <m3e-filter-chip-set class="req-chip-set" aria-label="Filter by cache status">
                    <m3e-filter-chip value="issues" .selected=${live(q.cacheFilter === 'issues')} @change=${(e: Event) => this.updateQuery({ cacheFilter: (e.currentTarget as M3eFilterChipElement).selected ? 'issues' : '' })}>
                      Cache Issues
                    </m3e-filter-chip>
                    <m3e-filter-chip value="break" .selected=${live(q.cacheFilter === 'break')} @change=${(e: Event) => this.updateQuery({ cacheFilter: (e.currentTarget as M3eFilterChipElement).selected ? 'break' : '' })}>
                      Breaks Only
                    </m3e-filter-chip>
                    ${q.cacheFilter === 'healthy'
                      ? html`
                          <m3e-filter-chip value="healthy" .selected=${live(true)} @change=${(e: Event) => this.updateQuery({ cacheFilter: (e.currentTarget as M3eFilterChipElement).selected ? 'healthy' : '' })}>
                            Healthy Cache
                          </m3e-filter-chip>
                        `
                      : null}
                  </m3e-filter-chip-set>

                  <span class="chip-sep" aria-hidden="true"></span>

                  <m3e-filter-chip-set multi class="req-chip-set" aria-label="Filter by latency threshold">
                    <m3e-filter-chip value="ttft-3" .selected=${live(q.minTtftFilter === 3)} @change=${(e: Event) => this.updateQuery({ minTtftFilter: (e.currentTarget as M3eFilterChipElement).selected ? 3 : 0 })}>
                      TTFT ≥ 3s
                    </m3e-filter-chip>
                    <m3e-filter-chip value="total-10" .selected=${live(q.minTotDurFilter === 10)} @change=${(e: Event) => this.updateQuery({ minTotDurFilter: (e.currentTarget as M3eFilterChipElement).selected ? 10 : 0 })}>
                      Total ≥ 10s
                    </m3e-filter-chip>
                  </m3e-filter-chip-set>

                  ${showSourceChips
                    ? html`
                        <span class="chip-sep" aria-hidden="true"></span>
                        <m3e-filter-chip-set class="req-chip-set" aria-label="Filter by source">
                          ${repeat(
                            sourceItems,
                            (item) => item.source,
                            (item) => html`
                              <m3e-filter-chip
                                value="${item.source}"
                                .selected=${live(q.sourceFilter === item.source)}
                                @change=${(e: Event) => this.updateQuery({ sourceFilter: (e.currentTarget as M3eFilterChipElement).selected ? item.source : '' })}
                              >
                                ${item.source === 'app' || item.source === 'cli' ? `${formatHarnessLabel(item.source, true)} Only` : item.label || formatHarnessLabel(item.source)}
                              </m3e-filter-chip>
                            `
                          )}
                        </m3e-filter-chip-set>
                      `
                    : null}

                  ${q.conversationFilter || q.bucketStartTs > 0
                    ? html`
                        <div class="context-filter-pills">
                          ${q.conversationFilter
                            ? html`
                                <m3e-button variant="tonal" size="extra-small" @click=${() => this.updateQuery({ conversationFilter: '' })}>
                                  Session: ${q.conversationFilter.slice(0, 8)}
                                  <aura-icon slot="trailing-icon" name="close" size="14" aria-hidden="true"></aura-icon>
                                </m3e-button>
                              `
                            : null}
                          ${q.bucketStartTs > 0
                            ? html`
                                <m3e-button variant="tonal" size="extra-small" @click=${() => this.updateQuery({ bucketStartTs: 0, bucketEndTs: 0 })}>
                                  Clear Bucket Zoom
                                  <aura-icon slot="trailing-icon" name="close" size="14" aria-hidden="true"></aura-icon>
                                </m3e-button>
                              `
                            : null}
                        </div>
                      `
                    : null}
                </div>
              </div>
            </search>

            <div class="summary-strip tabular-nums">
              <div class="stat-tile"><div class="stat-k">Matched Requests</div><div class="stat-v">${formatFullNumber(summary?.totalRequests || 0)}</div></div>
              <div class="stat-tile">
                <div class="stat-k">Total Tokens</div>
                <div class="stat-v">${formatCompactNumber(summary?.totalTokens || 0, 2)}</div>
                <div class="stat-sub">
                  In ${formatCompactNumber(summary?.totalInputTok || 0)} · Cache ${formatCompactNumber(summary?.totalCacheRead || 0)} · Out ${formatCompactNumber(summary?.totalOutputTok || 0)}${(summary?.totalThinkTok || 0) > 0 ? ` · Think ${formatCompactNumber(summary?.totalThinkTok || 0)}` : ''}
                </div>
              </div>
              <div class="stat-tile"><div class="stat-k">Est. Cost</div><div class="stat-v">$${(summary?.totalCostUsd || 0).toFixed(3)}</div></div>
              <div class="stat-tile"><div class="stat-k">Cache Hit</div><div class="stat-v" style="color:var(--aura-tier-healthy)">${summary?.cacheEfficiency || 0}%</div></div>
              <div class="stat-tile">
                <div class="stat-k">Avg TTFT / TPS</div>
                <div class="stat-v">${(summary?.avgTtftSec || 0).toFixed(2)}s · ${summary?.weightedTps || 0}</div>
                <div class="stat-sub">Avg Total ${(summary?.avgTotDurSec || 0).toFixed(2)}s</div>
              </div>
              <div class="stat-tile">
                <div class="stat-k">Cache Breaks</div>
                <div class="stat-v" style="color:${(summary?.breakCount || 0) > 0 ? 'var(--aura-tier-break)' : 'inherit'}">${summary?.breakCount || 0}</div>
                <div class="stat-sub">${summary?.degradedCount || 0} degraded</div>
              </div>
            </div>

            ${this.showTrendChart
              ? html`
                  <aura-request-trend-chart
                    .series=${res?.chartSeries || []}
                    .selectedBucketTs=${q.bucketStartTs}
                    @bucket-select=${(e: CustomEvent<RequestsChartPoint>) => this.onBucketSelect(e.detail)}
                  ></aura-request-trend-chart>
                `
              : null}

            <div class="table-card tabular-nums">
              <div role="status" aria-live="polite" class="visually-hidden">${statusText}</div>

              <div class="table-head-bar">
                <div class="head-meta">
                  <span>Page <b>${q.page}</b> · Showing <b>${items.length}</b> of <b>${formatFullNumber(res?.totalCount || 0)}</b> indexed requests</span>
                  ${this.loading ? html`<span class="loading-pill" aria-hidden="true">Updating…</span>` : null}
                </div>

                <div class="head-actions">
                  ${cols.tokens
                    ? html`
                        <div class="tok-legend" aria-label="Token bar color legend">
                          <span class="tok-legend-item"><i class="tok-legend-dot" style="background:var(--aura-tok-cache)"></i>Cache</span>
                          <span class="tok-legend-item"><i class="tok-legend-dot" style="background:var(--aura-tok-in)"></i>In</span>
                          <span class="tok-legend-item"><i class="tok-legend-dot" style="background:var(--aura-tok-out)"></i>Out</span>
                          <span class="tok-legend-item"><i class="tok-legend-dot" style="background:var(--aura-tok-think)"></i>Think</span>
                        </div>
                      `
                    : null}

                  <button type="button" class="toolbar-chip-btn" popovertarget="req-col-picker" @click=${() => this.togglePopoverFallback('req-col-picker')}>
                    <aura-icon name="tune" size="14" aria-hidden="true"></aura-icon>
                    Columns
                  </button>
                  <div id="req-col-picker" popover="auto" class="popover-panel">
                    <div class="popover-title">Visible Columns</div>
                    ${COLUMN_DEFS.map((def) => {
                      const checked = cols[def.key];
                      return html`
                        <label class="popover-check-row">
                          <m3e-checkbox
                            ?checked=${checked}
                            ?disabled=${checked && visibleColCount <= 1}
                            @change=${(e: Event) => {
                              if (Boolean((e.target as M3eCheckboxElement).checked) !== cols[def.key]) this.toggleColumn(def.key);
                            }}
                          ></m3e-checkbox>
                          <span>${def.label}</span>
                        </label>
                      `;
                    })}
                    <m3e-divider style="margin: 0.25rem 0;"></m3e-divider>
                    <m3e-button variant="text" size="extra-small" style="width:100%;" @click=${() => this.resetColumns()}>Reset Default Columns</m3e-button>
                  </div>

                  <m3e-button variant="outlined" size="extra-small" ?disabled=${items.length === 0 || this.exporting}>
                    <aura-icon slot="icon" name="download" size="14" aria-hidden="true"></aura-icon>
                    <m3e-menu-trigger for="req-export-menu">${this.exporting ? 'Exporting…' : 'Export'}</m3e-menu-trigger>
                  </m3e-button>
                  <m3e-menu id="req-export-menu" class="compact-menu" position-x="before">
                    <m3e-menu-item ?disabled=${items.length === 0 || this.exporting} @click=${() => void this.exportRequests('csv', 'page')}>Current Page (CSV · ${items.length})</m3e-menu-item>
                    <m3e-menu-item ?disabled=${items.length === 0 || this.exporting} @click=${() => void this.exportRequests('json', 'page')}>Current Page (JSON · ${items.length})</m3e-menu-item>
                    ${(res?.totalCount || 0) > items.length
                      ? html`
                          <m3e-divider></m3e-divider>
                          <m3e-menu-item ?disabled=${this.exporting} @click=${() => void this.exportRequests('csv', 'top200')}>
                            Top 200 Matched (CSV · ${Math.min(200, res?.totalCount || 0)})
                          </m3e-menu-item>
                        `
                      : null}
                  </m3e-menu>
                </div>
              </div>

              ${this.errorMsg
                ? html`
                    <m3e-callout variant="error" class="error-callout" role="alert">
                      <aura-icon slot="icon" name="warning" size="18" aria-hidden="true"></aura-icon>
                      <div class="error-banner-inner">
                        <span>Failed to query requests: ${this.errorMsg}</span>
                        <m3e-button variant="tonal" size="extra-small" @click=${() => void this.fetchRequests(true)}>Retry</m3e-button>
                      </div>
                    </m3e-callout>
                  `
                : null}

              <div class="table-scroll" tabindex="0" role="region" aria-labelledby="req-table-caption" aria-busy="${this.loading}">
                <table>
                  <caption id="req-table-caption" class="visually-hidden">Indexed LLM requests table</caption>
                  <thead>
                    <tr>
                      ${cols.time ? html`<th scope="col" class="sortable" aria-sort=${this.sortAttr('ts')}><button type="button" @click=${() => this.toggleSort('ts')}>Time ${this.renderSortArrow('ts')}</button></th>` : null}
                      ${cols.session ? html`<th scope="col">Session & Project</th>` : null}
                      ${cols.turn ? html`<th scope="col">Turn / Step</th>` : null}
                      ${cols.model ? html`<th scope="col">Model</th>` : null}
                      ${cols.tokens ? html`<th scope="col" class="sortable" aria-sort=${this.sortAttr('in_tok')}><button type="button" @click=${() => this.toggleSort('in_tok')}>Tokens (In / Cache / Out) ${this.renderSortArrow('in_tok')}</button></th>` : null}
                      ${cols.cache ? html`<th scope="col">Cache</th>` : null}
                      ${cols.latency ? html`<th scope="col" class="sortable" aria-sort=${this.sortAttr('ttft_sec')}><button type="button" @click=${() => this.toggleSort('ttft_sec')}>TTFT & Latency ${this.renderSortArrow('ttft_sec')}</button></th>` : null}
                      ${cols.cost ? html`<th scope="col" class="sortable num-col" aria-sort=${this.sortAttr('cost_usd')}><button type="button" @click=${() => this.toggleSort('cost_usd')}>Cost ${this.renderSortArrow('cost_usd')}</button></th>` : null}
                      ${cols.tools ? html`<th scope="col">Tools</th>` : null}
                    </tr>
                  </thead>
                  <tbody>
                    ${this.loading && items.length === 0
                      ? html`<tr><td colspan="${visibleColCount}" class="empty-row">Querying indexed requests...</td></tr>`
                      : this.errorMsg && items.length === 0
                        ? html`<tr><td colspan="${visibleColCount}" class="empty-row">Unable to load requests. Use Retry above.</td></tr>`
                        : items.length === 0
                          ? html`<tr><td colspan="${visibleColCount}" class="empty-row">No requests match current filters.</td></tr>`
                          : repeat(
                              items,
                              (r) => `${r.conversationId}:${r.genSeq}`,
                              (r, idx) => {
                                const rowKey = `${r.conversationId}:${r.genSeq}`;
                                const isSel = this.selectedKey === rowKey;
                                return html`
                                  <tr
                                    class="${isSel ? 'selected' : ''}"
                                    tabindex="0"
                                    aria-selected="${isSel}"
                                    @click=${() => this.openInspector(r.conversationId, r.genSeq)}
                                    @keydown=${(e: KeyboardEvent) => {
                                      if (e.key === 'Enter') {
                                        e.preventDefault();
                                        void this.openInspector(r.conversationId, r.genSeq);
                                      } else if (e.key === ' ') {
                                        e.preventDefault();
                                      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                                        const delta = e.key === 'ArrowDown' ? 1 : -1;
                                        const sibling = (delta > 0 ? (e.currentTarget as HTMLElement).nextElementSibling : (e.currentTarget as HTMLElement).previousElementSibling) as HTMLElement | null;
                                        if (sibling) {
                                          e.preventDefault();
                                          sibling.focus();
                                          const target = items[idx + delta];
                                          if (inspectorOpen && target) void this.openInspector(target.conversationId, target.genSeq);
                                        }
                                      }
                                    }}
                                    @keyup=${(e: KeyboardEvent) => {
                                      if (e.key === ' ') void this.openInspector(r.conversationId, r.genSeq);
                                    }}
                                  >
                                    ${cols.time
                                      ? html`
                                          <td>
                                            <time class="cell-main" datetime="${r.ts ? new Date(r.ts * 1000).toISOString() : ''}">${formatShortLocalDateTime(r.ts)}</time>
                                            <div class="cell-sub">${formatHarnessLabel(r.source, true)} · #${r.genSeq}</div>
                                          </td>
                                        `
                                      : null}
                                    ${cols.session
                                      ? html`
                                          <td>
                                            <div class="cell-main">${r.isSubagent ? `↳ [${r.agentName || 'sub'}] ` : ''}${r.conversationTitle}</div>
                                            <div class="cell-sub">${r.projectName} · ${r.account}</div>
                                          </td>
                                        `
                                      : null}
                                    ${cols.turn
                                      ? html`<td><div class="cell-main">T${r.userTurnIdx} · S${r.stepIdx}</div><div class="cell-sub">Gen #${r.genSeq}</div></td>`
                                      : null}
                                    ${cols.model
                                      ? html`
                                          <td>
                                            <div class="cell-main">${r.modelName || r.modelId || '-'}</div>
                                            ${r.modelId && r.modelId !== r.modelName && r.modelId !== 'unknown' ? html`<div class="cell-sub cell-mono">${r.modelId}</div>` : null}
                                          </td>
                                        `
                                      : null}
                                    ${cols.tokens
                                      ? html`
                                          <td>
                                            <div class="tok-cell">
                                              <div class="tok-nums">
                                                ${formatCompactNumber(r.inTok)}<span class="tok-sep">/</span><span class="tok-cache-val">${formatCompactNumber(r.cacheRead)}</span><span class="tok-sep">/</span>${formatCompactNumber(r.outTok)}
                                              </div>
                                              ${this.renderTokenMiniBar(r)}
                                            </div>
                                          </td>
                                        `
                                      : null}
                                    ${cols.cache
                                      ? html`<td><span class="badge cache-badge tier-${r.cacheTier}">${r.cacheHitPct !== null ? `${r.cacheHitPct}%` : r.cacheTier}</span></td>`
                                      : null}
                                    ${cols.latency ? html`<td>${this.renderLatencyCell(r)}</td>` : null}
                                    ${cols.cost ? html`<td class="num-col"><span class="cost-val">$${r.costUsd.toFixed(4)}</span></td>` : null}
                                    ${cols.tools
                                      ? html`
                                          <td>
                                            ${r.toolCount > 0
                                              ? html`
                                                  <button
                                                    type="button"
                                                    class="badge badge-btn"
                                                    aria-label="Filter by tool ${r.tools[0]?.rawName}"
                                                    @click=${(e: Event) => {
                                                      e.stopPropagation();
                                                      this.filterByTool(r.tools[0]?.rawName || '');
                                                    }}
                                                  >
                                                    <span class="tool-name-text">${r.tools[0]?.rawName}</span>
                                                    ${r.toolCount > 1 ? html`<span class="tool-more">+${r.toolCount - 1}</span>` : null}
                                                  </button>
                                                `
                                              : html`<span style="opacity:.45">-</span>`}
                                          </td>
                                        `
                                      : null}
                                  </tr>
                                `;
                              }
                            )}
                  </tbody>
                </table>
              </div>

              <div class="paginator-bar">
                <span style="font-size:0.75rem;color:var(--md-sys-color-on-surface-variant)">
                  Page ${q.page} · Showing ${items.length} of ${formatFullNumber(res?.totalCount || 0)}
                </span>
                <aura-paginator
                  length=${res?.totalCount || 0}
                  page-index=${Math.max(0, q.page - 1)}
                  page-size=${q.pageSize}
                  page-sizes="25,50,100"
                  @page=${(e: CustomEvent<{ pageIndex: number; pageSize: number }>) => {
                    this.updateQuery(
                      { page: e.detail.pageIndex + 1, ...(typeof e.detail.pageSize === 'number' ? { pageSize: e.detail.pageSize } : {}) },
                      { resetPage: false }
                    );
                  }}
                ></aura-paginator>
              </div>
            </div>
          </div>

          ${showSideInspector ? html`<div class="inspector-col">${inspectorEl(false)}</div>` : null}
        </div>

        ${inspectorOpen && this.isDrawerMode
          ? html`
              <dialog
                class="inspector-dialog"
                closedby="any"
                aria-label="${this.detail?.request.modelName ? `Request Inspector: ${this.detail.request.modelName}` : 'Request Inspector'}"
                @close=${() => this.handleDialogClose()}
                @pointerdown=${(e: PointerEvent) => {
                  this.pressedOutsideDialog = this.isOutsideDialog(e, e.currentTarget as HTMLDialogElement);
                }}
                @pointerup=${(e: PointerEvent) => {
                  if (!('closedBy' in HTMLDialogElement.prototype) && this.pressedOutsideDialog && this.isOutsideDialog(e, e.currentTarget as HTMLDialogElement)) {
                    (e.currentTarget as HTMLDialogElement).close();
                  }
                  this.pressedOutsideDialog = false;
                }}
              >
                ${inspectorEl(true)}
              </dialog>
            `
          : null}
      </div>
    `;
  }
}

if (!customElements.get('aura-requests-view')) {
  customElements.define('aura-requests-view', AuraRequestsViewElement);
}
