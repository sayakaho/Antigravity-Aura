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

export const WEB_PREFS_STORAGE_KEY = 'aura.web.prefs.v1';
export const WEB_STORAGE_PREFIX = 'aura.web.';

export const VIEW_STATE_LOCAL_KEYS = [
  'aura.web.tab',
  'aura.web.overviewSource',
  'aura.web.reqCols.v1',
  'aura.web.reqChart',
  'aura.web.reqChartMode.v1',
  'aura.web.sessState.v1'
] as const;

export const VIEW_STATE_SESSION_KEYS = ['aura.web.reqState.v1'] as const;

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

export function isValidWebTab(value: unknown): value is WebTab {
  return typeof value === 'string' && VALID_WEB_TABS.has(value as WebTab);
}

/**
 * Resolves the initial Web Console tab from user preferences, persisted last tab,
 * and one-time URL deep-link parameters (`?conversationId=...` / `#<tab>`).
 */
export function resolveInitialWebTab(
  prefs: WebPreferences,
  opts?: {
    savedTab?: string | null;
    search?: string;
    hash?: string;
  }
): { activeTab: WebTab; deepLinkSessionId: string | null; hasUrlDeepLink: boolean } {
  let activeTab: WebTab = prefs.defaultTab !== 'last' ? prefs.defaultTab : 'overview';
  if (prefs.defaultTab === 'last' && isValidWebTab(opts?.savedTab)) {
    activeTab = opts.savedTab;
  }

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
