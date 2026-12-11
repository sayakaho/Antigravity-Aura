import { css, html, LitElement } from 'lit';
import '@m3e/web/button';
import '@m3e/web/icon-button';
import '@m3e/web/loading-indicator';
import '@m3e/web/nav-bar';
import '@m3e/web/snackbar';
import '@m3e/web/theme';
import './ui/tooltip';
import { M3eSnackbar } from '@m3e/web/snackbar';
import { AnalyticsAutoRefreshController } from '../shared/analytics';
import { buildSessionOverviewSeries } from '../shared/cache-health';
import { formatCompactNumber, formatFullNumber } from '../shared/format';
import type { GlobalAnalyticsOverview, HarnessId, RequestsQueryParams, SessionAnalyticsData } from '../types';
import { AuraWebDataClient, type RuntimeMode } from './data-client';
import { SHARED_BASE_STYLES, SHARED_HIDDEN_PANE_STYLES } from './ui/shared-styles';
import {
  clearAuraWebStorage,
  DEFAULT_WEB_PREFERENCES,
  loadWebPreferences,
  resolveInitialWebTab,
  saveWebPreferences,
  stripWebDeepLinkFromUrl,
  WEB_TAB_SESSION_KEY,
  type DefaultOverviewRange,
  type WebPreferences,
  type WebTab
} from './web-preferences';
import './ui/icons';
import './views/overview-view';
import './views/preferences-view';
import './views/requests-view';
import './views/sessions-view';

const NAV_ITEMS: Array<{ id: WebTab; label: string; icon: string; desc: string }> = [
  { id: 'overview', label: 'Overview', icon: 'dashboard', desc: 'Global Telemetry Overview' },
  { id: 'requests', label: 'Requests', icon: 'bolt', desc: 'Request Inspector & Stream' },
  { id: 'sessions', label: 'Sessions', icon: 'timeline', desc: 'Sessions & Request Waterfall' },
  { id: 'preferences', label: 'Settings', icon: 'tune', desc: 'Web Theme & Offline Snapshots' }
];

const QUICK_SEEDS = [
  { hex: '#D97757', label: 'Terracotta' },
  { hex: '#6750A4', label: 'Violet' },
  { hex: '#006A6A', label: 'Teal' },
  { hex: '#2563EB', label: 'Cobalt' }
];

const INTERACTIVE_OVERVIEW_TAGS = new Set([
  'AURA-TIMELINE-CHART',
  'AURA-SPEED-TREND-CHART',
  'AURA-LATENCY-SCATTER-CHART',
  'AURA-DONUT-CHART',
  'AURA-QUOTA-HEATMAP'
]);

export class AuraWebAppElement extends LitElement {
  static properties = {
    activeTab: { type: String, state: true },
    railExpanded: { type: Boolean, state: true },
    mode: { type: String, state: true },
    standalone: { type: Boolean, state: true },
    cloudMode: { type: Boolean, state: true },
    authLocked: { type: Boolean, state: true },
    authError: { type: String, state: true },
    authInput: { type: String, state: true },
    activeDeviceId: { type: String, state: true },
    loading: { type: Boolean, state: true },
    seedColor: { type: String, state: true },
    scheme: { type: String, state: true },
    webPrefs: { type: Object, state: true },
    overview: { type: Object, state: true },
    overviewSource: { type: String, state: true },
    sessionData: { type: Object, state: true },
    pinnedSessionId: { type: String, state: true },
    pinnedSessionTitle: { type: String, state: true }
  };

  static styles = [
    SHARED_BASE_STYLES,
    SHARED_HIDDEN_PANE_STYLES,
    css`
      :host { display: block; min-height: 100vh; }
      .shell { display: flex; min-height: 100vh; background: var(--md-sys-color-surface); color: var(--md-sys-color-on-surface); }
      .sidebar-shell {
        position: sticky; top: 0; height: 100dvh; display: flex; flex-direction: column; justify-content: space-between;
        flex-shrink: 0; width: 84px; background: var(--md-sys-color-surface-container-low);
        border-right: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 28%, transparent);
        overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain;
        transition: width var(--md-sys-motion-spring-default-spatial, 420ms cubic-bezier(0.27, 1.06, 0.18, 1));
      }
      .sidebar-shell.expanded { width: 248px; }
      @media (prefers-reduced-motion: reduce) { .sidebar-shell { transition: none; } }
      .sidebar-top { display: flex; flex-direction: column; width: 100%; }
      .rail-brand {
        width: 100%; display: flex; flex-direction: column; align-items: center; gap: 10px;
        padding: 16px 12px 12px 12px;
        border-bottom: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 24%, transparent);
      }
      .sidebar-shell.expanded .rail-brand { flex-direction: row; justify-content: space-between; align-items: center; padding: 16px 14px 12px 16px; }
      .brand-lockup {
        display: flex; align-items: center; gap: 10px; min-width: 0; cursor: pointer; border: none;
        background: transparent; padding: 0; font: inherit; color: inherit; text-align: left;
        border-radius: 12px; transition: transform 160ms var(--aura-spring, ease);
      }
      .brand-lockup:hover { transform: scale(1.03); }
      .brand-emblem {
        width: 40px; height: 40px; border-radius: 13px; padding: 4px;
        background: var(--md-sys-color-surface-container-highest);
        border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 35%, transparent);
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
        display: flex; align-items: center; justify-content: center; flex-shrink: 0;
      }
      .brand-emblem img, .mobile-brand img { width: 100%; height: 100%; object-fit: contain; display: block; border-radius: 8px; }
      .brand-copy { display: flex; flex-direction: column; min-width: 0; }
      .brand-name { font-size: 16px; font-weight: 800; letter-spacing: -0.02em; color: var(--md-sys-color-on-surface); line-height: 1.15; }
      .brand-tag { font-size: 10.5px; font-weight: 600; color: var(--md-sys-color-on-surface-variant); text-transform: uppercase; letter-spacing: 0.06em; }
      .rail-nav { display: flex; flex-direction: column; gap: 6px; padding: 12px 10px; width: 100%; }
      .sidebar-shell.expanded .rail-nav { padding: 12px; gap: 4px; }
      .nav-btn {
        width: 100%; border: none; background: transparent; color: var(--md-sys-color-on-surface-variant);
        font: inherit; cursor: pointer; padding: 0; display: flex; flex-direction: column; align-items: center;
        gap: 4px; border-radius: 16px; position: relative; transition: background 140ms ease, color 140ms ease;
      }
      .nav-btn .icon-pill { width: 56px; height: 32px; border-radius: 9999px; display: flex; align-items: center; justify-content: center; transition: background 180ms var(--aura-ease-emph, ease), color 180ms ease; }
      .nav-btn:hover .icon-pill { background: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent); color: var(--md-sys-color-on-surface); }
      .nav-btn.active { color: var(--md-sys-color-on-surface); font-weight: 700; }
      .nav-btn.active .icon-pill { background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container); }
      .nav-btn .nav-lbl { font-size: 11px; font-weight: 600; line-height: 1.2; white-space: nowrap; }
      .nav-btn .nav-count { display: none; }
      .sidebar-shell.expanded .nav-btn { flex-direction: row; align-items: center; justify-content: flex-start; gap: 12px; height: 46px; padding: 0 14px; border-radius: 9999px; }
      .sidebar-shell.expanded .nav-btn:hover { background: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent); color: var(--md-sys-color-on-surface); }
      .sidebar-shell.expanded .nav-btn.active { background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container); }
      .sidebar-shell.expanded .nav-btn .icon-pill { width: auto; height: auto; background: transparent !important; color: inherit; }
      .sidebar-shell.expanded .nav-btn .nav-lbl { flex: 1; text-align: left; font-size: 13.5px; }
      .sidebar-shell.expanded .nav-btn.active .nav-lbl { font-weight: 700; }
      .sidebar-shell.expanded .nav-btn .nav-count { display: inline-flex; align-items: center; font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 9999px; background: color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent); color: inherit; }
      .sidebar-lower {
        margin-top: auto; padding: 12px; display: flex; flex-direction: column; gap: 10px;
        border-top: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 24%, transparent);
      }
      .sidebar-shell.compact .sidebar-lower { align-items: center; padding: 12px 8px 16px 8px; }
      .sidebar-shell.expanded .sidebar-lower { padding: 14px 12px 16px 12px; }
      .pulse-card {
        background: var(--md-sys-color-surface-container);
        border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 28%, transparent);
        border-radius: 18px; padding: 12px; display: flex; flex-direction: column; gap: 8px;
      }
      .pulse-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--md-sys-color-on-surface-variant); }
      .pulse-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
      .pulse-kv { display: flex; flex-direction: column; }
      .pulse-k { font-size: 10.5px; color: var(--md-sys-color-on-surface-variant); }
      .pulse-v { font-size: 14.5px; font-weight: 800; color: var(--md-sys-color-on-surface); letter-spacing: -0.02em; }
      .break-jump-btn {
        width: 100%; border: none; border-radius: 12px; padding: 7px 10px;
        background: color-mix(in srgb, var(--aura-tier-break) 15%, transparent); color: var(--aura-tier-break);
        font: inherit; font-size: 11.5px; font-weight: 700; cursor: pointer;
        display: flex; align-items: center; justify-content: space-between; transition: background 140ms ease;
      }
      .break-jump-btn:hover { background: color-mix(in srgb, var(--aura-tier-break) 24%, transparent); }
      .seed-strip { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 10px; border-radius: 14px; background: var(--md-sys-color-surface-container); }
      .seed-dots { display: flex; align-items: center; gap: 6px; }
      .seed-btn { width: 18px; height: 18px; border-radius: 9999px; border: 2px solid transparent; cursor: pointer; padding: 0; transition: transform 140ms var(--aura-spring, ease); }
      .seed-btn:hover { transform: scale(1.15); }
      .seed-btn.active { border-color: var(--md-sys-color-on-surface); box-shadow: 0 0 0 1.5px var(--md-sys-color-surface); }
      .rail-status-pill {
        display: inline-flex; align-items: center; justify-content: center; gap: 7px; font-size: 11.5px; font-weight: 600;
        padding: 8px 12px; border-radius: 9999px; background: var(--md-sys-color-surface-container);
        color: var(--md-sys-color-on-surface-variant); width: 100%;
      }
      .sidebar-shell.compact .rail-status-pill { width: 36px; height: 36px; padding: 0; }
      .dot-indicator { width: 8px; height: 8px; border-radius: 9999px; flex-shrink: 0; }
      .dot-indicator.live { background: var(--aura-tier-healthy); box-shadow: 0 0 0 3px color-mix(in srgb, var(--aura-tier-healthy) 22%, transparent); }
      .dot-indicator.offline { background: var(--aura-tier-degraded); }
      .compact-break-pill {
        width: 40px; height: 34px; border-radius: 12px; border: none;
        background: color-mix(in srgb, var(--aura-tier-break) 18%, transparent); color: var(--aura-tier-break);
        font: inherit; font-size: 11px; font-weight: 800; cursor: pointer;
        display: inline-flex; align-items: center; justify-content: center; gap: 3px;
      }
      .content-col { flex: 1; min-width: 0; display: flex; flex-direction: column; padding: 18px 26px 36px 26px; }
      .top-bar {
        display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap;
        margin-bottom: 18px; padding-bottom: 14px;
        border-bottom: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 24%, transparent);
      }
      .title-group { display: flex; align-items: center; gap: 12px; min-width: 0; flex-wrap: wrap; }
      .mobile-brand {
        display: none; width: 34px; height: 34px; border-radius: 10px; padding: 3px;
        background: var(--md-sys-color-surface-container-highest);
        border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 35%, transparent);
        cursor: pointer; flex-shrink: 0;
      }
      .page-title { font-size: 1.375rem; font-weight: 800; margin: 0; letter-spacing: -0.025em; }
      .mobile-mode-pill { display: none; align-items: center; gap: 6px; padding: 4px 12px; border-radius: 9999px; font-size: 12px; font-weight: 600; }
      .mobile-mode-pill.live { background: color-mix(in srgb, var(--aura-tier-healthy) 16%, transparent); color: var(--aura-tier-healthy); }
      .mobile-mode-pill.offline { background: color-mix(in srgb, var(--aura-tier-degraded) 18%, transparent); color: var(--aura-tier-degraded); }
      .top-actions { display: flex; align-items: center; gap: 8px; }
      .view-host { flex: 1; min-width: 0; position: relative; }
      .mobile-nav {
        display: none; position: fixed; left: 0; right: 0; bottom: 0; z-index: 40;
        border-top: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 30%, transparent);
        padding-bottom: env(safe-area-inset-bottom, 0px); background: var(--md-sys-color-surface-container);
        --m3e-nav-bar-container-color: var(--md-sys-color-surface-container);
      }
      @media (max-width: 840px) {
        .sidebar-shell { display: none; }
        .mobile-brand, .mobile-mode-pill { display: inline-flex; }
        .mobile-nav { display: block; }
        .content-col { padding: 14px 14px 88px 14px; }
        .page-title { font-size: 19px; }
      }
      .cloud-device-select {
        height: 34px; border-radius: 9999px;
        border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 55%, transparent);
        background: var(--md-sys-color-surface-container); color: var(--md-sys-color-on-surface);
        font: inherit; font-size: 12.5px; font-weight: 600; padding: 0 12px; cursor: pointer; outline: none;
      }
      .cloud-auth-gate { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px; background: var(--md-sys-color-surface); color: var(--md-sys-color-on-surface); }
      .cloud-auth-card {
        width: 100%; max-width: 420px; border-radius: 24px; padding: 28px;
        background: var(--md-sys-color-surface-container-low);
        border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 40%, transparent);
        box-shadow: 0 12px 36px rgba(0, 0, 0, 0.14); display: flex; flex-direction: column; gap: 16px;
      }
      .cloud-auth-head { display: flex; align-items: center; gap: 12px; }
      .cloud-auth-head img { width: 42px; height: 42px; border-radius: 12px; }
      .cloud-auth-title { font-size: 18px; font-weight: 800; margin: 0; }
      .cloud-auth-sub { font-size: 12.5px; color: var(--md-sys-color-on-surface-variant); margin: 2px 0 0 0; }
      .cloud-auth-input {
        width: 100%; height: 44px; border-radius: 12px; border: 1px solid var(--md-sys-color-outline-variant);
        background: var(--md-sys-color-surface); color: var(--md-sys-color-on-surface); padding: 0 14px; font: inherit; font-size: 14px;
      }
      .cloud-auth-error { font-size: 12.5px; color: var(--md-sys-color-error, #ba1a1a); }
    `
  ];

  private readonly client = new AuraWebDataClient();
  private readonly visitedTabs = new Set<WebTab>();
  private readonly staleTabs = new Set<WebTab>();
  private mediaQuery: MediaQueryList | null = null;
  private onMediaChange = () => this.syncRootThemeSurface();
  private lastThemeSyncKey = '';
  private cachedBreaksSessionRef: SessionAnalyticsData | null = null;
  private cachedRecentBreaks = 0;
  private autoRefresh: AnalyticsAutoRefreshController | null = null;
  private statusPollTimer: ReturnType<typeof setInterval> | null = null;
  private statusPollInFlight = false;
  private autoRefreshInFlight = false;
  private pendingDeepLinkSessionId: string | null = null;
  private deepLinkTargetTab: WebTab | null = null;
  private readonly onDocVisibilityChange = () => {
    const hidden = typeof document !== 'undefined' ? document.hidden : false;
    this.autoRefresh?.onVisibilityChange(hidden);
    this.syncStatusPolling();
  };

  declare activeTab: WebTab;
  declare railExpanded: boolean;
  declare mode: RuntimeMode;
  declare standalone: boolean;
  declare cloudMode: boolean;
  declare authLocked: boolean;
  declare authError: string;
  declare authInput: string;
  declare activeDeviceId: string;
  declare loading: boolean;
  declare seedColor: string;
  declare scheme: 'auto' | 'light' | 'dark';
  declare webPrefs: WebPreferences;
  declare overview: GlobalAnalyticsOverview | null;
  declare overviewSource: HarnessId;
  declare sessionData: SessionAnalyticsData | null;
  declare pinnedSessionId: string;
  declare pinnedSessionTitle: string;

  constructor() {
    super();
    this.webPrefs = loadWebPreferences();
    this.activeTab = this.webPrefs.defaultTab !== 'last' ? this.webPrefs.defaultTab : 'overview';
    this.railExpanded = false;
    this.mode = 'live';
    this.standalone = false;
    this.cloudMode = false;
    this.authLocked = false;
    this.authError = '';
    this.authInput = '';
    this.activeDeviceId = this.client.getDeviceFilter();
    this.loading = true;
    this.seedColor = '#D97757';
    this.scheme = 'auto';
    this.overview = null;
    this.overviewSource = '';
    this.sessionData = null;
    this.pinnedSessionId = '';
    this.pinnedSessionTitle = '';
    let savedTab: string | null = null;
    let sessionTab: string | null = null;
    try {
      savedTab = localStorage.getItem('aura.web.tab');
      sessionTab = sessionStorage.getItem(WEB_TAB_SESSION_KEY);
      const savedRail = localStorage.getItem('aura.web.railExpanded');
      if (savedRail === '1' || savedRail === 'true') this.railExpanded = true;
      const savedSeed = localStorage.getItem('aura.web.seed');
      if (savedSeed) this.seedColor = savedSeed;
      const savedScheme = localStorage.getItem('aura.web.scheme') as 'auto' | 'light' | 'dark' | null;
      if (savedScheme && ['auto', 'light', 'dark'].includes(savedScheme)) this.scheme = savedScheme;
      const savedSource = localStorage.getItem('aura.web.overviewSource');
      if (savedSource) this.overviewSource = savedSource;
    } catch {}
    const resolved = resolveInitialWebTab(this.webPrefs, {
      sessionTab,
      savedTab,
      search: typeof window !== 'undefined' ? window.location.search : '',
      hash: typeof window !== 'undefined' ? window.location.hash : ''
    });
    this.activeTab = resolved.activeTab;
    this.pendingDeepLinkSessionId = resolved.deepLinkSessionId;
    this.deepLinkTargetTab = resolved.hasUrlDeepLink ? resolved.activeTab : null;
    try {
      sessionStorage.setItem(WEB_TAB_SESSION_KEY, this.activeTab);
    } catch {}
    if (resolved.hasUrlDeepLink) {
      if (this.webPrefs.defaultTab === 'last') {
        try {
          localStorage.setItem('aura.web.tab', this.activeTab);
        } catch {}
      }
      this.clearDeepLinkFromUrl();
    }
    this.visitedTabs.add(this.activeTab);
  }

  connectedCallback(): void {
    super.connectedCallback();
    if (typeof window !== 'undefined' && window.matchMedia) {
      this.mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      this.mediaQuery.addEventListener('change', this.onMediaChange);
    }
    this.autoRefresh = new AnalyticsAutoRefreshController({
      initialTabActive: this.activeTab === 'overview',
      initialHidden: typeof document !== 'undefined' ? document.hidden : false,
      interactionGraceMs: 250,
      onRefresh: () => void this.runSilentOverviewRefresh()
    });
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onDocVisibilityChange);
    }
    this.syncDocumentTitle();
    void this.bootstrap();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.mediaQuery?.removeEventListener('change', this.onMediaChange);
    this.mediaQuery = null;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onDocVisibilityChange);
    }
    this.stopStatusPolling();
    this.autoRefresh?.dispose();
    this.autoRefresh = null;
  }

  private stopStatusPolling() {
    if (this.statusPollTimer) {
      clearInterval(this.statusPollTimer);
      this.statusPollTimer = null;
    }
  }

  private syncStatusPolling() {
    this.stopStatusPolling();
    if (
      this.mode !== 'live' ||
      this.authLocked ||
      !this.webPrefs.autoRefreshEnabled ||
      this.activeTab !== 'overview' ||
      (typeof document !== 'undefined' && document.hidden)
    ) {
      return;
    }
    this.statusPollTimer = setInterval(() => void this.pollStatus(), this.webPrefs.pollIntervalMs);
  }

  updated(changedProps: Map<PropertyKey, unknown>): void {
    const themeKey = `${this.seedColor}|${this.scheme}`;
    if (changedProps.has('seedColor') || changedProps.has('scheme') || themeKey !== this.lastThemeSyncKey) {
      this.lastThemeSyncKey = themeKey;
      this.syncRootThemeSurface();
    }
  }

  private syncRootThemeSurface() {
    requestAnimationFrame(() => {
      const resolved =
        this.scheme === 'auto'
          ? this.mediaQuery?.matches
            ? 'dark'
            : 'light'
          : this.scheme;
      const root = document.documentElement;
      root.setAttribute('data-scheme', resolved);
      root.style.colorScheme = resolved;
      const themeEl = this.renderRoot.querySelector('m3e-theme') as HTMLElement | null;
      const surface = themeEl ? getComputedStyle(themeEl).getPropertyValue('--md-sys-color-surface').trim() : '';
      const bg = surface || (resolved === 'dark' ? '#181210' : '#fff8f6');
      root.style.setProperty('--aura-root-surface', bg);
      root.style.backgroundColor = bg;
      document.body.style.backgroundColor = bg;
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg);
    });
  }

  private syncDocumentTitle() {
    if (typeof document !== 'undefined') {
      document.title = `${this.getPageHeading()} · Aura Web Console`;
    }
  }

  private async loadOverviewData(force = false): Promise<void> {
    const targetSessionId = this.pinnedSessionId || undefined;
    const overviewPromise = this.client
      .getOverview(force, this.overviewSource || undefined)
      .then((overview) => {
        this.overview = overview;
        if (this.activeTab === 'overview') this.loading = false;
        return overview;
      });
    const sessionPromise = this.client.getSessionDetails(targetSessionId, force).then((sessionData) => {
      this.sessionData = sessionData;
      return sessionData;
    });
    await Promise.allSettled([overviewPromise, sessionPromise, this.client.getPricing(false)]);
  }

  private async bootstrap(skipDetect = false) {
    this.loading = true;
    try {
      if (!skipDetect) {
        this.mode = await this.client.detectMode();
      } else {
        this.mode = this.client.getRuntimeInfo().mode;
      }
      const info = this.client.getRuntimeInfo();
      this.standalone = info.standalone;
      this.cloudMode = info.cloud;
      this.activeDeviceId = info.activeDeviceId;
      if (info.cloud && info.authRequired && !info.authenticated) {
        this.authLocked = true;
        this.loading = false;
        return;
      }
      this.authLocked = false;

      if (this.activeTab === 'overview') {
        await this.loadOverviewData(false);
      } else {
        this.staleTabs.add('overview');
      }

      const initialStatus = this.client.getLastStatus();
      if (initialStatus) {
        this.autoRefresh?.onStatusSnapshot({
          analyticsRevision:
            typeof initialStatus.analyticsRevision === 'number' ? initialStatus.analyticsRevision : undefined,
          activeCascadeId: this.pinnedSessionId
            ? this.pinnedSessionId
            : typeof initialStatus.activeCascadeId === 'string'
              ? initialStatus.activeCascadeId
              : '',
          renderedSessionId: this.sessionData?.cascadeId ?? null
        });
      }

      if (this.pendingDeepLinkSessionId) {
        const deepId = this.pendingDeepLinkSessionId;
        const targetTab = this.deepLinkTargetTab;
        this.pendingDeepLinkSessionId = null;
        this.deepLinkTargetTab = null;
        if (!targetTab || this.activeTab === targetTab) this.handleInspectSession(deepId);
      }
      this.syncStatusPolling();
    } finally {
      this.loading = false;
    }
  }

  private async handleCloudUnlock(ev: Event) {
    ev.preventDefault();
    const token = this.authInput.trim();
    if (!token) {
      this.authError = 'Please enter your access token.';
      return;
    }
    this.authError = '';
    this.client.setCloudToken(token);
    await this.client.detectMode();
    if (!this.client.getRuntimeInfo().authenticated) {
      this.client.clearCloudToken();
      this.authError = 'Invalid access token.';
      return;
    }
    this.authInput = '';
    this.authLocked = false;
    await this.bootstrap(true);
  }

  private handleCloudSignOut() {
    if (this.client.getRuntimeInfo().authMethod === 'cf-access') {
      window.location.href = '/cdn-cgi/access/logout';
      return;
    }
    this.stopStatusPolling();
    this.client.clearCloudToken();
    this.overview = null;
    this.sessionData = null;
    this.authLocked = true;
  }

  private async handleCloudDeviceChange(deviceId: string) {
    this.activeDeviceId = deviceId === 'all' ? '' : deviceId;
    this.client.setDeviceFilter(this.activeDeviceId);
    await this.refreshCurrent(false);
  }

  private async pollStatus() {
    if (
      this.mode !== 'live' ||
      !this.webPrefs.autoRefreshEnabled ||
      this.activeTab !== 'overview' ||
      this.statusPollInFlight ||
      this.autoRefreshInFlight ||
      (typeof document !== 'undefined' && document.hidden)
    ) {
      return;
    }
    this.statusPollInFlight = true;
    try {
      const status = await this.client.getStatus();
      if (!status) return;
      this.autoRefresh?.onStatusSnapshot({
        analyticsRevision: typeof status.analyticsRevision === 'number' ? status.analyticsRevision : undefined,
        activeCascadeId: this.pinnedSessionId
          ? this.pinnedSessionId
          : typeof status.activeCascadeId === 'string'
            ? status.activeCascadeId
            : '',
        renderedSessionId: this.sessionData?.cascadeId ?? null
      });
    } finally {
      this.statusPollInFlight = false;
    }
  }

  private async runSilentOverviewRefresh() {
    if (this.mode !== 'live' || this.autoRefreshInFlight) return;
    this.autoRefreshInFlight = true;
    try {
      const [overview, sessionData] = await Promise.all([
        this.client.getOverview(false, this.overviewSource || undefined),
        this.client.getSessionDetails(this.pinnedSessionId || undefined, false)
      ]);
      if (overview) this.overview = overview;
      if (sessionData) this.sessionData = sessionData;
    } finally {
      this.autoRefreshInFlight = false;
    }
  }

  private handleOverviewPointerActivity(ev: Event) {
    if (!this.autoRefresh) return;
    if (ev.type === 'pointerleave') {
      this.autoRefresh.onInteractionChange(false);
      return;
    }
    const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
    const isInteractive = path.some(
      (node) =>
        node instanceof Element &&
        (INTERACTIVE_OVERVIEW_TAGS.has(node.tagName) ||
          node.classList.contains('info-pill') ||
          node.classList.contains('pricing-popover'))
    );
    this.autoRefresh.onInteractionChange(isInteractive);
  }

  private clearDeepLinkFromUrl() {
    if (typeof window === 'undefined' || typeof window.history?.replaceState !== 'function') return;
    try {
      const cleaned = stripWebDeepLinkFromUrl(window.location.href);
      if (cleaned) window.history.replaceState(window.history.state ?? null, '', cleaned);
    } catch {}
  }

  private switchTab(tab: WebTab) {
    this.visitedTabs.add(tab);
    this.activeTab = tab;
    this.clearDeepLinkFromUrl();
    this.autoRefresh?.onTabChange(tab === 'overview');
    this.syncStatusPolling();
    this.syncDocumentTitle();
    const shouldRefreshStale = this.staleTabs.delete(tab);
    if (tab === 'overview' && (shouldRefreshStale || !this.overview)) {
      this.loading = !this.overview;
      void this.loadOverviewData(false).finally(() => {
        this.loading = false;
      });
    } else if (tab === 'preferences' || shouldRefreshStale) {
      void this.updateComplete.then(() => {
        if (tab === 'requests' && shouldRefreshStale) {
          (this.renderRoot.querySelector('aura-requests-view') as { fetchRequests?: (f?: boolean) => Promise<void> } | null)?.fetchRequests?.(false);
        } else if (tab === 'sessions' && shouldRefreshStale) {
          (this.renderRoot.querySelector('aura-sessions-view') as { fetchSessions?: (f?: boolean) => Promise<void> } | null)?.fetchSessions?.(false);
        } else if (tab === 'preferences') {
          const prefView = this.renderRoot.querySelector('aura-preferences-view') as {
            refreshStorageStats?: () => void;
            loadAll?: () => Promise<void>;
          } | null;
          if (shouldRefreshStale) void prefView?.loadAll?.();
          else prefView?.refreshStorageStats?.();
        }
      });
    }
    try {
      sessionStorage.setItem(WEB_TAB_SESSION_KEY, tab);
      localStorage.setItem('aura.web.tab', tab);
    } catch {}
  }

  private toggleRail() {
    this.railExpanded = !this.railExpanded;
    try {
      localStorage.setItem('aura.web.railExpanded', this.railExpanded ? '1' : '0');
    } catch {}
  }

  private async handleOverviewSourceChange(source: HarnessId) {
    const next = source && source !== 'all' ? source : '';
    if (next === this.overviewSource) return;
    this.overviewSource = next;
    try {
      localStorage.setItem('aura.web.overviewSource', next);
    } catch {}
    const overview = await this.client.getOverview(false, next || undefined);
    if (overview) this.overview = overview;
  }

  private async refreshCurrent(force = true) {
    this.loading = true;
    try {
      if (this.mode === 'offline') {
        this.mode = await this.client.detectMode();
        this.syncStatusPolling();
      }
      const activeTasks: Array<Promise<unknown>> = [];
      for (const tab of this.visitedTabs) {
        if (tab !== this.activeTab) this.staleTabs.add(tab);
      }

      if (this.activeTab === 'overview') {
        this.staleTabs.delete('overview');
        activeTasks.push(this.loadOverviewData(force));
      } else if (this.activeTab === 'requests') {
        this.staleTabs.delete('requests');
        this.staleTabs.add('overview');
        const reqView = this.renderRoot.querySelector('aura-requests-view') as { fetchRequests?: (f?: boolean) => Promise<void> } | null;
        if (reqView?.fetchRequests) activeTasks.push(reqView.fetchRequests(force));
      } else if (this.activeTab === 'sessions') {
        this.staleTabs.delete('sessions');
        this.staleTabs.add('overview');
        const sessView = this.renderRoot.querySelector('aura-sessions-view') as { fetchSessions?: (f?: boolean) => Promise<void> } | null;
        if (sessView?.fetchSessions) activeTasks.push(sessView.fetchSessions(force));
      } else if (this.activeTab === 'preferences') {
        this.staleTabs.delete('preferences');
        this.staleTabs.add('overview');
        const prefView = this.renderRoot.querySelector('aura-preferences-view') as { loadAll?: () => Promise<void> } | null;
        if (prefView?.loadAll) activeTasks.push(prefView.loadAll());
      }

      await Promise.allSettled(activeTasks);
      M3eSnackbar.open(
        this.mode === 'live'
          ? this.cloudMode
            ? this.client.getRuntimeInfo().deployment === 'self-hosted'
              ? 'Telemetry refreshed from Aura Hub.'
              : 'Telemetry refreshed from Aura Cloud.'
            : 'Telemetry refreshed from SQLite.'
          : 'Offline snapshot reloaded.'
      );
    } finally {
      this.loading = false;
    }
  }

  private handleFilterRequests(detail: Partial<RequestsQueryParams>) {
    this.switchTab('requests');
    void this.updateComplete.then(() => {
      (this.renderRoot.querySelector('aura-requests-view') as { applyExternalFilter?: (f: Partial<RequestsQueryParams>) => void } | null)?.applyExternalFilter?.(detail);
    });
  }

  private handleInspectSession(conversationId: string) {
    this.switchTab('sessions');
    void this.updateComplete.then(() => {
      void (this.renderRoot.querySelector('aura-sessions-view') as { openSession?: (id: string) => Promise<void> } | null)?.openSession?.(conversationId);
    });
  }

  private handleOpenSessionOverview(detail: { conversationId: string; title?: string; sessionData: SessionAnalyticsData }) {
    this.pinnedSessionId = detail.conversationId;
    this.pinnedSessionTitle = detail.title || '';
    this.sessionData = detail.sessionData;
    this.switchTab('overview');
    void this.updateComplete.then(() => {
      (this.renderRoot.querySelector('aura-overview-view') as { openSessionOverview?: () => void } | null)?.openSessionOverview?.();
    });
  }

  private async handleClearPinnedSession() {
    this.pinnedSessionId = '';
    this.pinnedSessionTitle = '';
    this.sessionData = await this.client.getSessionDetails(undefined, false);
  }

  private handleThemeChange(detail: { seedColor?: string; scheme?: 'auto' | 'light' | 'dark' }) {
    if (detail.seedColor) {
      this.seedColor = detail.seedColor;
      try { localStorage.setItem('aura.web.seed', detail.seedColor); } catch {}
    }
    if (detail.scheme) {
      this.scheme = detail.scheme;
      try { localStorage.setItem('aura.web.scheme', detail.scheme); } catch {}
    }
  }

  private handleWebPrefsChange(patch: Partial<WebPreferences>) {
    this.webPrefs = saveWebPreferences(patch);
    if ('autoRefreshEnabled' in patch || 'pollIntervalMs' in patch) this.syncStatusPolling();
    if (patch.defaultRange) {
      (this.renderRoot.querySelector('aura-overview-view') as { applyDefaultRangeIfUnset?: (range: DefaultOverviewRange) => void } | null)?.applyDefaultRangeIfUnset?.(patch.defaultRange);
    }
  }

  private async handleResetWebState(detail: { scope: 'views' | 'all' }) {
    const removed = clearAuraWebStorage(detail.scope);
    this.overviewSource = '';
    this.pinnedSessionId = '';
    this.pinnedSessionTitle = '';

    if (detail.scope === 'all') {
      this.webPrefs = { ...DEFAULT_WEB_PREFERENCES };
      this.seedColor = '#D97757';
      this.scheme = 'auto';
      this.railExpanded = false;
      this.syncStatusPolling();
    }

    this.visitedTabs.clear();
    this.visitedTabs.add(this.activeTab);
    this.staleTabs.add('overview');
    this.requestUpdate();

    if (this.mode === 'live' && this.activeTab === 'overview') {
      await this.loadOverviewData(false);
    }
    (this.renderRoot.querySelector('aura-preferences-view') as { refreshStorageStats?: () => void } | null)?.refreshStorageStats?.();

    M3eSnackbar.open(
      detail.scope === 'all'
        ? `Reset all Web Console preferences and cache (${removed} entries cleared).`
        : `Cleared view filters and table preferences (${removed} entries cleared).`
    );
  }

  private cycleScheme() {
    const order: Array<'auto' | 'light' | 'dark'> = ['auto', 'light', 'dark'];
    this.handleThemeChange({ scheme: order[(order.indexOf(this.scheme) + 1) % order.length] });
  }

  private cycleSeedColor() {
    const idx = QUICK_SEEDS.findIndex((s) => s.hex.toUpperCase() === this.seedColor.toUpperCase());
    this.handleThemeChange({ seedColor: QUICK_SEEDS[(idx + 1) % QUICK_SEEDS.length].hex });
  }

  private getPageHeading(): string {
    return NAV_ITEMS.find((n) => n.id === this.activeTab)?.desc || 'Aura Web Console';
  }

  private getBadgeForTab(tab: WebTab): string {
    if (!this.overview) return '';
    if (tab === 'requests' && this.overview.totalRequests) return formatCompactNumber(this.overview.totalRequests, 1);
    if (tab === 'sessions' && this.overview.totalConversations) return String(this.overview.totalConversations);
    return '';
  }

  render() {
    const info = this.client.getRuntimeInfo();
    const ov = this.overview;
    if (this.sessionData !== this.cachedBreaksSessionRef) {
      this.cachedBreaksSessionRef = this.sessionData;
      this.cachedRecentBreaks = this.sessionData?.steps?.length
        ? buildSessionOverviewSeries(this.sessionData.steps).filter((s) => s.isCacheBreak).length
        : 0;
    }
    const recentBreaks = this.cachedRecentBreaks;
    const modeLabel =
      this.mode === 'live'
        ? this.cloudMode
          ? `${info.deployment === 'self-hosted' ? 'Hub' : 'Cloud'} (${info.devices.length || 1} ${info.devices.length === 1 ? 'device' : 'devices'})`
          : this.standalone
            ? 'Local SQLite'
            : 'Live Sidecar'
        : `Offline (${info.offlineManifest?.exportedRequests || 0})`;
    const schemeIcon = this.scheme === 'dark' ? 'dark_mode' : this.scheme === 'light' ? 'light_mode' : 'auto_mode';

    if (this.authLocked) {
      const consoleTitle = info.deployment === 'self-hosted' ? 'Aura Hub Console' : 'Aura Cloud Console';
      return html`
        <m3e-theme color="${this.seedColor}" scheme="${this.scheme}" motion="expressive" variant="tonal-spot" @change=${() => this.syncRootThemeSurface()}>
          <div class="cloud-auth-gate">
            <form class="cloud-auth-card" @submit=${(e: Event) => void this.handleCloudUnlock(e)}>
              <div class="cloud-auth-head">
                <img src="./logo.webp" alt="Aura Logo" />
                <div>
                  <h1 class="cloud-auth-title">${consoleTitle}</h1>
                  <p class="cloud-auth-sub">Enter your dashboard access token to view telemetry.</p>
                </div>
              </div>
              <input
                class="cloud-auth-input"
                type="password"
                autocomplete="current-password"
                placeholder="Access Token (VIEW_TOKEN)"
                .value=${this.authInput}
                @input=${(e: Event) => (this.authInput = (e.target as HTMLInputElement).value)}
              />
              ${this.authError ? html`<div class="cloud-auth-error">${this.authError}</div>` : null}
              <m3e-button variant="filled" type="submit" style="width:100%;">Unlock Dashboard</m3e-button>
            </form>
          </div>
        </m3e-theme>
      `;
    }

    return html`
      <m3e-theme color="${this.seedColor}" scheme="${this.scheme}" motion="expressive" variant="tonal-spot" @change=${() => this.syncRootThemeSurface()}>
        <div class="shell">
          <aside class="sidebar-shell ${this.railExpanded ? 'expanded' : 'compact'}">
            <div class="sidebar-top">
              <div class="rail-brand">
                <button type="button" id="btn-brand-home" class="brand-lockup" aria-label="Aura Telemetry Console · Go to Overview" @click=${() => this.switchTab('overview')}>
                  <div class="brand-emblem"><img src="./logo.webp" alt="Aura Logo" /></div>
                  ${this.railExpanded ? html`<div class="brand-copy"><span class="brand-name">Aura</span><span class="brand-tag">Telemetry</span></div>` : null}
                </button>
                <aura-tooltip for="btn-brand-home" position="after" ?disabled=${this.railExpanded}>Aura Telemetry Console</aura-tooltip>

                <m3e-icon-button
                  id="btn-rail-toggle"
                  toggle
                  ?selected=${this.railExpanded}
                  aria-label="${this.railExpanded ? 'Collapse navigation sidebar' : 'Expand navigation sidebar'}"
                  @click=${() => this.toggleRail()}
                >
                  <aura-icon name="menu" size="20"></aura-icon>
                  <aura-icon slot="selected" name="menu_open" size="20"></aura-icon>
                </m3e-icon-button>
                <aura-tooltip for="btn-rail-toggle" position="${this.railExpanded ? 'below' : 'after'}">
                  ${this.railExpanded ? 'Collapse Sidebar' : 'Expand Sidebar'}
                </aura-tooltip>
              </div>

              <nav class="rail-nav" aria-label="Main navigation">
                ${NAV_ITEMS.map((item) => {
                  const badge = this.getBadgeForTab(item.id);
                  const isAct = this.activeTab === item.id;
                  return html`
                    <button
                      type="button"
                      id="rail-item-${item.id}"
                      class="nav-btn ${isAct ? 'active' : ''}"
                      aria-current="${isAct ? 'page' : 'false'}"
                      @click=${() => this.switchTab(item.id)}
                    >
                      <span class="icon-pill"><aura-icon name="${item.icon}" size="20"></aura-icon></span>
                      <span class="nav-lbl">${item.label}</span>
                      ${badge ? html`<span class="nav-count tabular-nums">${badge}</span>` : null}
                    </button>
                    <aura-tooltip for="rail-item-${item.id}" position="after" ?disabled=${this.railExpanded}>${item.desc}</aura-tooltip>
                  `;
                })}
              </nav>
            </div>

            <div class="sidebar-lower tabular-nums">
              ${this.railExpanded
                ? html`
                    ${ov
                      ? html`
                          <div class="pulse-card">
                            <div class="pulse-head"><span>Telemetry</span><span>${ov.totalConversations || 0} sessions</span></div>
                            <div class="pulse-grid">
                              <div class="pulse-kv"><span class="pulse-k">Requests</span><span class="pulse-v">${formatFullNumber(ov.totalRequests || 0)}</span></div>
                              <div class="pulse-kv"><span class="pulse-k">Cache Hit</span><span class="pulse-v" style="color:var(--aura-tier-healthy)">${ov.cacheEfficiency || 0}%</span></div>
                              <div class="pulse-kv"><span class="pulse-k">Total Tok</span><span class="pulse-v">${formatCompactNumber(ov.totalTokens?.total || 0)}</span></div>
                              <div class="pulse-kv"><span class="pulse-k">Avg TPS</span><span class="pulse-v">${ov.avgTokPerSec || 0}/s</span></div>
                            </div>
                            ${recentBreaks > 0
                              ? html`
                                  <button type="button" class="break-jump-btn" @click=${() => this.handleFilterRequests({ cacheTier: 'break' })}>
                                    <span>${recentBreaks} Session Cache Breaks</span><span>Inspect →</span>
                                  </button>
                                `
                              : null}
                          </div>
                        `
                      : null}

                    <div class="seed-strip">
                      <div class="seed-dots" role="group" aria-label="Quick accent colors">
                        ${QUICK_SEEDS.map((s) => {
                          const seedId = `rail-seed-${s.label.toLowerCase()}`;
                          return html`
                            <button
                              type="button"
                              id="${seedId}"
                              class="seed-btn ${this.seedColor.toUpperCase() === s.hex.toUpperCase() ? 'active' : ''}"
                              style="background:${s.hex}"
                              aria-label="Theme color ${s.label}"
                              @click=${() => this.handleThemeChange({ seedColor: s.hex })}
                            ></button>
                            <aura-tooltip for="${seedId}" position="above">${s.label}</aura-tooltip>
                          `;
                        })}
                      </div>
                      <m3e-icon-button id="rail-scheme-btn" aria-label="Toggle color scheme" @click=${() => this.cycleScheme()}>
                        <aura-icon name="${schemeIcon}" size="18"></aura-icon>
                      </m3e-icon-button>
                      <aura-tooltip for="rail-scheme-btn" position="above">Theme: ${this.scheme.toUpperCase()}</aura-tooltip>
                    </div>

                    <div class="rail-status-pill">
                      <span class="dot-indicator ${this.mode}"></span>
                      <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${modeLabel}</span>
                    </div>
                  `
                : html`
                    ${recentBreaks > 0
                      ? html`
                          <button id="compact-breaks-btn" type="button" class="compact-break-pill" aria-label="Inspect session cache breaks" @click=${() => this.handleFilterRequests({ cacheTier: 'break' })}>
                            <aura-icon name="warning" size="14"></aura-icon><span>${recentBreaks}</span>
                          </button>
                          <aura-tooltip for="compact-breaks-btn" position="after">${recentBreaks} Cache Breaks · Jump to Requests</aura-tooltip>
                        `
                      : null}

                    <m3e-icon-button id="compact-palette-btn" aria-label="Cycle accent palette" @click=${() => this.cycleSeedColor()}>
                      <aura-icon name="palette" size="18" style="color:${this.seedColor}"></aura-icon>
                    </m3e-icon-button>
                    <aura-tooltip for="compact-palette-btn" position="after">Cycle Accent Color</aura-tooltip>

                    <div id="compact-mode-pill" class="rail-status-pill" role="status" tabindex="0" aria-label="${modeLabel}">
                      <span class="dot-indicator ${this.mode}"></span>
                    </div>
                    <aura-tooltip for="compact-mode-pill" position="after">${modeLabel}</aura-tooltip>
                  `}
            </div>
          </aside>

          <main class="content-col">
            <header class="top-bar">
              <div class="title-group">
                <button type="button" class="mobile-brand" aria-label="Aura Telemetry Console · Go to Overview" @click=${() => this.switchTab('overview')}>
                  <img src="./logo.webp" alt="" />
                </button>
                <h1 class="page-title">${this.getPageHeading()}</h1>
                <span class="mobile-mode-pill ${this.mode}">
                  <span class="dot-indicator ${this.mode}" style="width:6px;height:6px;box-shadow:none;"></span>
                  ${modeLabel}
                </span>
              </div>

              <div class="top-actions">
                ${this.cloudMode && info.devices.length > 0
                  ? html`
                      <select
                        class="cloud-device-select"
                        aria-label="Filter by synced device"
                        .value=${this.activeDeviceId || 'all'}
                        @change=${(e: Event) => void this.handleCloudDeviceChange((e.target as HTMLSelectElement).value)}
                      >
                        <option value="all">All Devices (${info.devices.length})</option>
                        ${info.devices.map((d) => html`<option value="${d.deviceId}">${d.deviceName}</option>`)}
                      </select>
                    `
                  : null}
                ${this.cloudMode && info.authRequired
                  ? html`<m3e-button variant="text" size="small" @click=${() => this.handleCloudSignOut()}>Lock</m3e-button>`
                  : null}
                <m3e-icon-button id="btn-scheme-cycle" aria-label="Cycle light/dark theme" @click=${() => this.cycleScheme()}>
                  <aura-icon name="${schemeIcon}" size="20"></aura-icon>
                </m3e-icon-button>
                <aura-tooltip for="btn-scheme-cycle" position="below">Theme: ${this.scheme.toUpperCase()}</aura-tooltip>

                <m3e-button variant="tonal" size="small" ?disabled=${this.loading} @click=${() => this.refreshCurrent(true)}>
                  <aura-icon slot="icon" name="refresh" size="16"></aura-icon>
                  Refresh
                </m3e-button>
              </div>
            </header>

            <section
              class="view-host"
              @filter-requests=${(e: CustomEvent<Partial<RequestsQueryParams>>) => this.handleFilterRequests(e.detail)}
              @inspect-session=${(e: CustomEvent<string>) => this.handleInspectSession(e.detail)}
              @open-session-overview=${(e: CustomEvent<{ conversationId: string; title?: string; sessionData: SessionAnalyticsData }>) =>
                this.handleOpenSessionOverview(e.detail)}
              @clear-pinned-session=${() => void this.handleClearPinnedSession()}
              @theme-change=${(e: CustomEvent<{ seedColor?: string; scheme?: 'auto' | 'light' | 'dark' }>) => this.handleThemeChange(e.detail)}
              @web-prefs-change=${(e: CustomEvent<Partial<WebPreferences>>) => this.handleWebPrefsChange(e.detail)}
              @reset-web-state=${(e: CustomEvent<{ scope: 'views' | 'all' }>) => void this.handleResetWebState(e.detail)}
            >
              ${this.visitedTabs.has('overview')
                ? html`
                    <div class="${this.activeTab === 'overview' ? '' : 'keep-alive-hidden'}" aria-hidden="${this.activeTab === 'overview' ? 'false' : 'true'}" ?inert=${this.activeTab !== 'overview'}>
                      <aura-overview-view
                        .client=${this.client}
                        .overview=${this.overview}
                        .sessionData=${this.sessionData}
                        .sourceFilter=${this.overviewSource}
                        .pinnedSessionId=${this.pinnedSessionId}
                        .pinnedSessionTitle=${this.pinnedSessionTitle}
                        .loading=${this.loading}
                        @pointerover=${(e: Event) => this.handleOverviewPointerActivity(e)}
                        @pointerleave=${(e: Event) => this.handleOverviewPointerActivity(e)}
                        @source-change=${(e: CustomEvent<HarnessId>) => void this.handleOverviewSourceChange(e.detail)}
                        @switch-tab=${(e: CustomEvent<WebTab>) => this.switchTab(e.detail)}
                      ></aura-overview-view>
                    </div>
                  `
                : null}

              ${this.visitedTabs.has('requests')
                ? html`
                    <div class="${this.activeTab === 'requests' ? '' : 'keep-alive-hidden'}" aria-hidden="${this.activeTab === 'requests' ? 'false' : 'true'}" ?inert=${this.activeTab !== 'requests'}>
                      <aura-requests-view .client=${this.client}></aura-requests-view>
                    </div>
                  `
                : null}

              ${this.visitedTabs.has('sessions')
                ? html`
                    <div class="${this.activeTab === 'sessions' ? '' : 'keep-alive-hidden'}" aria-hidden="${this.activeTab === 'sessions' ? 'false' : 'true'}" ?inert=${this.activeTab !== 'sessions'}>
                      <aura-sessions-view .client=${this.client}></aura-sessions-view>
                    </div>
                  `
                : null}

              ${this.visitedTabs.has('preferences')
                ? html`
                    <div class="${this.activeTab === 'preferences' ? '' : 'keep-alive-hidden'}" aria-hidden="${this.activeTab === 'preferences' ? 'false' : 'true'}" ?inert=${this.activeTab !== 'preferences'}>
                      <aura-preferences-view
                        .client=${this.client}
                        .mode=${this.mode}
                        .seedColor=${this.seedColor}
                        .scheme=${this.scheme}
                        .webPrefs=${this.webPrefs}
                      ></aura-preferences-view>
                    </div>
                  `
                : null}
            </section>
          </main>
        </div>

        <m3e-nav-bar class="mobile-nav" mode="compact">
          ${NAV_ITEMS.map((item) => html`
            <m3e-nav-item ?selected=${this.activeTab === item.id} @click=${() => this.switchTab(item.id)}>
              <aura-icon slot="icon" name="${item.icon}" size="20"></aura-icon>
              ${item.label}
            </m3e-nav-item>
          `)}
        </m3e-nav-bar>
      </m3e-theme>
    `;
  }
}

if (!customElements.get('aura-web-app')) {
  customElements.define('aura-web-app', AuraWebAppElement);
}
