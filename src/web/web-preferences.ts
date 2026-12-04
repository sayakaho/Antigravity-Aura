import type { OverviewScopeMode, TimeRangeOption } from '../shared/analytics';
import type { TimelineMetricMode, TimelineStackMode } from './ui/charts/types';

export type WebTab = 'overview' | 'requests' | 'sessions' | 'preferences';
export type DefaultLandingTab = 'last' | 'overview' | 'requests' | 'sessions';
export type DefaultOverviewRange = 'session' | 'today' | 'last-7-days' | 'last-30-days' | 'all-time';
export type PollIntervalMs = 1500 | 2500 | 5000 | 10000;
export type SnapshotMaxRequests = 2500 | 10000 | 25000 | 50000;

export interface WebPreferences {
  defaultTab: DefaultLandingTab;
  defaultRange: DefaultOverviewRange;
  autoRefreshEnabled: boolean;
  pollIntervalMs: PollIntervalMs;
  snapshotMaxRequests: SnapshotMaxRequests;
}

export interface PersistedOverviewState {
  range?: TimeRangeOption;
  customStart?: string;
  customEnd?: string;
  projectScope?: OverviewScopeMode;
  accountScope?: OverviewScopeMode;
  timelineMetric?: TimelineMetricMode;
  timelineStack?: TimelineStackMode;
  accountViewMode?: 'donut' | 'heatmap';
  showAllTools?: boolean;
  showAllProjects?: boolean;
}

export const WEB_PREFS_STORAGE_KEY = 'aura.web.prefs.v1';
export const WEB_STORAGE_PREFIX = 'aura.web.';
export const WEB_TAB_SESSION_KEY = 'aura.web.tab.session.v1';
export const OVERVIEW_STATE_SESSION_KEY = 'aura.web.ovState.v1';

export const VIEW_STATE_LOCAL_KEYS = [
  'aura.web.tab',
  'aura.web.overviewSource',
  'aura.web.reqCols.v1',
  'aura.web.reqChart',
  'aura.web.reqChartMode.v1',
  'aura.web.sessState.v1'
] as const;

export const VIEW_STATE_SESSION_KEYS = [
  WEB_TAB_SESSION_KEY,
  OVERVIEW_STATE_SESSION_KEY,
  'aura.web.reqState.v1'
] as const;

export const DEFAULT_WEB_PREFERENCES: WebPreferences = {
  defaultTab: 'last',
  defaultRange: 'last-7-days',
  autoRefreshEnabled: true,
  pollIntervalMs: 2500,
  snapshotMaxRequests: 10000
};

const VALID_WEB_TABS = new Set<WebTab>(['overview', 'requests', 'sessions', 'preferences']);
const VALID_TABS = new Set<DefaultLandingTab>(['last', 'overview', 'requests', 'sessions']);
const VALID_RANGES = new Set<DefaultOverviewRange>([
  'session',
  'today',
  'last-7-days',
  'last-30-days',
  'all-time'
]);
const VALID_POLL_INTERVALS = new Set<PollIntervalMs>([1500, 2500, 5000, 10000]);
const VALID_SNAPSHOT_LIMITS = new Set<SnapshotMaxRequests>([2500, 10000, 25000, 50000]);
const VALID_TIME_RANGES = new Set<TimeRangeOption>([
  'session',
  'today',
  'yesterday',
  'this-week',
  'this-month',
  'last-7-days',
  'last-30-days',
  'all-time',
  'custom'
]);
const VALID_OVERVIEW_SCOPES = new Set<OverviewScopeMode>(['follow', 'all-time']);
const VALID_TIMELINE_METRICS = new Set<TimelineMetricMode>(['tokens', 'cost', 'requests']);
const VALID_TIMELINE_STACKS = new Set<TimelineStackMode>(['mix', 'models', 'accounts']);
const VALID_ACCOUNT_VIEW_MODES = new Set<'donut' | 'heatmap'>(['donut', 'heatmap']);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidWebTab(value: unknown): value is WebTab {
  return typeof value === 'string' && VALID_WEB_TABS.has(value as WebTab);
}

/**
 * Resolves the initial Web Console tab from one-time URL deep links,
 * active browser-tab session state (for refreshes), and startup landing preferences.
 */
export function resolveInitialWebTab(
  prefs: WebPreferences,
  opts?: {
    sessionTab?: string | null;
    savedTab?: string | null;
    search?: string;
    hash?: string;
  }
): { activeTab: WebTab; deepLinkSessionId: string | null; hasUrlDeepLink: boolean } {
  const hashTab = (opts?.hash || '').replace(/^#/, '').trim();
  const hasHashTab = isValidWebTab(hashTab);
  const deepConvId = opts?.search
    ? new URLSearchParams(opts.search).get('conversationId')?.trim() || ''
    : '';

  if (deepConvId) {
    return {
      activeTab: hasHashTab ? hashTab : 'sessions',
      deepLinkSessionId: deepConvId,
      hasUrlDeepLink: true
    };
  }

  if (hasHashTab) {
    return {
      activeTab: hashTab,
      deepLinkSessionId: null,
      hasUrlDeepLink: true
    };
  }

  if (isValidWebTab(opts?.sessionTab)) {
    return {
      activeTab: opts.sessionTab,
      deepLinkSessionId: null,
      hasUrlDeepLink: false
    };
  }

  let activeTab: WebTab = prefs.defaultTab !== 'last' ? prefs.defaultTab : 'overview';
  if (prefs.defaultTab === 'last' && isValidWebTab(opts?.savedTab)) {
    activeTab = opts.savedTab;
  }

  return {
    activeTab,
    deepLinkSessionId: null,
    hasUrlDeepLink: false
  };
}

/**
 * Strips one-time deep-link state (`conversationId` query param and tab `#hash`)
 * from a Web Console URL while preserving unrelated params such as `token`.
 */
export function stripWebDeepLinkFromUrl(href: string): string | null {
  try {
    const url = new URL(href);
    let changed = false;
    if (url.searchParams.has('conversationId')) {
      url.searchParams.delete('conversationId');
      changed = true;
    }
    const hashTab = url.hash.replace(/^#/, '').trim();
    if (isValidWebTab(hashTab)) {
      url.hash = '';
      changed = true;
    }
    if (!changed) return null;
    return url.protocol === 'file:' ? url.toString() : `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}

export function normalizeWebPreferences(raw: unknown): WebPreferences {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_WEB_PREFERENCES };
  }
  const obj = raw as Record<string, unknown>;
  const defaultTab = VALID_TABS.has(obj.defaultTab as DefaultLandingTab)
    ? (obj.defaultTab as DefaultLandingTab)
    : DEFAULT_WEB_PREFERENCES.defaultTab;
  const defaultRange = VALID_RANGES.has(obj.defaultRange as DefaultOverviewRange)
    ? (obj.defaultRange as DefaultOverviewRange)
    : DEFAULT_WEB_PREFERENCES.defaultRange;
  const autoRefreshEnabled =
    typeof obj.autoRefreshEnabled === 'boolean'
      ? obj.autoRefreshEnabled
      : DEFAULT_WEB_PREFERENCES.autoRefreshEnabled;
  const pollNum = Number(obj.pollIntervalMs);
  const pollIntervalMs = VALID_POLL_INTERVALS.has(pollNum as PollIntervalMs)
    ? (pollNum as PollIntervalMs)
    : DEFAULT_WEB_PREFERENCES.pollIntervalMs;
  const limitNum = Number(obj.snapshotMaxRequests);
  const snapshotMaxRequests = VALID_SNAPSHOT_LIMITS.has(limitNum as SnapshotMaxRequests)
    ? (limitNum as SnapshotMaxRequests)
    : DEFAULT_WEB_PREFERENCES.snapshotMaxRequests;

  return {
    defaultTab,
    defaultRange,
    autoRefreshEnabled,
    pollIntervalMs,
    snapshotMaxRequests
  };
}

function getSafeLocalStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function getSafeSessionStorage(): Storage | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}

export function loadWebPreferences(
  storage: Pick<Storage, 'getItem'> | null = getSafeLocalStorage()
): WebPreferences {
  if (!storage) return { ...DEFAULT_WEB_PREFERENCES };
  try {
    const raw = storage.getItem(WEB_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_WEB_PREFERENCES };
    return normalizeWebPreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_WEB_PREFERENCES };
  }
}

export function saveWebPreferences(
  patch: Partial<WebPreferences>,
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = getSafeLocalStorage()
): WebPreferences {
  const next = normalizeWebPreferences({ ...loadWebPreferences(storage), ...patch });
  if (storage) {
    try {
      storage.setItem(WEB_PREFS_STORAGE_KEY, JSON.stringify(next));
    } catch {}
  }
  return next;
}

export function normalizeOverviewSessionState(raw: unknown): PersistedOverviewState | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const out: PersistedOverviewState = {};

  if (VALID_TIME_RANGES.has(obj.range as TimeRangeOption)) {
    out.range = obj.range as TimeRangeOption;
  }
  if (typeof obj.customStart === 'string' && ISO_DATE_RE.test(obj.customStart)) {
    out.customStart = obj.customStart;
  }
  if (typeof obj.customEnd === 'string' && ISO_DATE_RE.test(obj.customEnd)) {
    out.customEnd = obj.customEnd;
  }
  if (VALID_OVERVIEW_SCOPES.has(obj.projectScope as OverviewScopeMode)) {
    out.projectScope = obj.projectScope as OverviewScopeMode;
  }
  if (VALID_OVERVIEW_SCOPES.has(obj.accountScope as OverviewScopeMode)) {
    out.accountScope = obj.accountScope as OverviewScopeMode;
  }
  if (VALID_TIMELINE_METRICS.has(obj.timelineMetric as TimelineMetricMode)) {
    out.timelineMetric = obj.timelineMetric as TimelineMetricMode;
  }
  if (VALID_TIMELINE_STACKS.has(obj.timelineStack as TimelineStackMode)) {
    out.timelineStack = obj.timelineStack as TimelineStackMode;
  }
  if (VALID_ACCOUNT_VIEW_MODES.has(obj.accountViewMode as 'donut' | 'heatmap')) {
    out.accountViewMode = obj.accountViewMode as 'donut' | 'heatmap';
  }
  if (typeof obj.showAllTools === 'boolean') {
    out.showAllTools = obj.showAllTools;
  }
  if (typeof obj.showAllProjects === 'boolean') {
    out.showAllProjects = obj.showAllProjects;
  }

  return Object.keys(out).length > 0 ? out : null;
}

export function loadOverviewSessionState(
  storage: Pick<Storage, 'getItem'> | null = getSafeSessionStorage()
): PersistedOverviewState | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(OVERVIEW_STATE_SESSION_KEY);
    if (!raw) return null;
    return normalizeOverviewSessionState(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function saveOverviewSessionState(
  patch: Partial<PersistedOverviewState>,
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = getSafeSessionStorage()
): PersistedOverviewState | null {
  const prev = loadOverviewSessionState(storage) ?? {};
  const next = normalizeOverviewSessionState({ ...prev, ...patch });
  if (storage && next) {
    try {
      storage.setItem(OVERVIEW_STATE_SESSION_KEY, JSON.stringify(next));
    } catch {}
  }
  return next;
}

export function resolveInitialOverviewRange(
  prefs: Pick<WebPreferences, 'defaultRange'>,
  sessionState?: PersistedOverviewState | null
): TimeRangeOption {
  return sessionState?.range ?? prefs.defaultRange;
}

function listPrefixedKeys(storage: Pick<Storage, 'length' | 'key'> | null): string[] {
  if (!storage) return [];
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (k && k.startsWith(WEB_STORAGE_PREFIX)) {
      keys.push(k);
    }
  }
  return keys;
}

export function inspectWebStorageUsage(
  local: Pick<Storage, 'length' | 'key' | 'getItem'> | null = getSafeLocalStorage(),
  session: Pick<Storage, 'length' | 'key' | 'getItem'> | null = getSafeSessionStorage()
): { keyCount: number; totalBytes: number } {
  let keyCount = 0;
  let totalBytes = 0;
  for (const store of [local, session]) {
    for (const key of listPrefixedKeys(store)) {
      keyCount++;
      try {
        const val = store?.getItem(key) || '';
        totalBytes += key.length + val.length;
      } catch {}
    }
  }
  return { keyCount, totalBytes };
}

export function clearAuraWebStorage(
  scope: 'views' | 'all',
  local: Pick<Storage, 'length' | 'key' | 'getItem' | 'removeItem'> | null = getSafeLocalStorage(),
  session: Pick<Storage, 'length' | 'key' | 'getItem' | 'removeItem'> | null = getSafeSessionStorage()
): number {
  let removed = 0;
  if (scope === 'views') {
    for (const k of VIEW_STATE_LOCAL_KEYS) {
      try {
        if (local && local.getItem(k) !== null) {
          local.removeItem(k);
          removed++;
        }
      } catch {}
    }
    for (const k of VIEW_STATE_SESSION_KEYS) {
      try {
        if (session && session.getItem(k) !== null) {
          session.removeItem(k);
          removed++;
        }
      } catch {}
    }
    return removed;
  }

  for (const store of [local, session]) {
    for (const k of listPrefixedKeys(store)) {
      try {
        store?.removeItem(k);
        removed++;
      } catch {}
    }
  }
  return removed;
}
