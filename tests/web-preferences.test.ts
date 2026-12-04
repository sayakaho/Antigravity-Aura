import { describe, expect, test } from 'bun:test';
import {
  clearAuraWebStorage,
  DEFAULT_WEB_PREFERENCES,
  inspectWebStorageUsage,
  loadWebPreferences,
  normalizeWebPreferences,
  resolveInitialWebTab,
  saveWebPreferences,
  stripWebDeepLinkFromUrl,
  WEB_PREFS_STORAGE_KEY
} from '../src/web/web-preferences';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }

  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
}

describe('Web Console Preferences & Local Storage State', () => {
  test('normalizeWebPreferences falls back safely on invalid values and preserves valid fields', () => {
    expect(normalizeWebPreferences(null)).toEqual(DEFAULT_WEB_PREFERENCES);
    expect(
      normalizeWebPreferences({
        defaultTab: 'invalid-tab',
        defaultRange: 'today',
        autoRefreshEnabled: false,
        pollIntervalMs: 9999,
        snapshotMaxRequests: 25000
      })
    ).toEqual({
      defaultTab: 'last',
      defaultRange: 'today',
      autoRefreshEnabled: false,
      pollIntervalMs: 2500,
      snapshotMaxRequests: 25000
    });
  });

  test('loadWebPreferences and saveWebPreferences handle partial updates and corrupted JSON', () => {
    const local = new MemoryStorage();
    local.setItem(WEB_PREFS_STORAGE_KEY, '{bad-json');
    expect(loadWebPreferences(local)).toEqual(DEFAULT_WEB_PREFERENCES);

    const saved1 = saveWebPreferences({ defaultTab: 'requests', pollIntervalMs: 5000 }, local);
    expect(saved1).toEqual({
      ...DEFAULT_WEB_PREFERENCES,
      defaultTab: 'requests',
      pollIntervalMs: 5000
    });

    const saved2 = saveWebPreferences({ autoRefreshEnabled: false }, local);
    expect(saved2).toEqual({
      ...DEFAULT_WEB_PREFERENCES,
      defaultTab: 'requests',
      pollIntervalMs: 5000,
      autoRefreshEnabled: false
    });
    expect(loadWebPreferences(local)).toEqual(saved2);
  });

  test('inspectWebStorageUsage and clearAuraWebStorage respect views vs all scope without touching unrelated keys', () => {
    const local = new MemoryStorage();
    const session = new MemoryStorage();

    local.setItem('aura.web.seed', '#6750A4');
    local.setItem('aura.web.scheme', 'dark');
    local.setItem('aura.web.railExpanded', '1');
    local.setItem(WEB_PREFS_STORAGE_KEY, JSON.stringify({ defaultTab: 'sessions' }));
    local.setItem('aura.web.reqCols.v1', '{"time":true}');
    local.setItem('aura.web.sessState.v1', '{"page":2}');
    local.setItem('aura.panel.theme', 'dark');

    session.setItem('aura.web.reqState.v1', '{"searchQuery":"foo"}');
    session.setItem('other.key', 'keep-me');

    const usageBefore = inspectWebStorageUsage(local, session);
    expect(usageBefore.keyCount).toBe(7);
    expect(usageBefore.totalBytes).toBeGreaterThan(0);

    const clearedViews = clearAuraWebStorage('views', local, session);
    expect(clearedViews).toBe(3);
    expect(local.getItem('aura.web.reqCols.v1')).toBeNull();
    expect(local.getItem('aura.web.sessState.v1')).toBeNull();
    expect(session.getItem('aura.web.reqState.v1')).toBeNull();

    // Theme, rail state, preferences, and non-web keys are preserved
    expect(local.getItem('aura.web.seed')).toBe('#6750A4');
    expect(local.getItem('aura.web.scheme')).toBe('dark');
    expect(local.getItem('aura.web.railExpanded')).toBe('1');
    expect(local.getItem(WEB_PREFS_STORAGE_KEY)).not.toBeNull();
    expect(local.getItem('aura.panel.theme')).toBe('dark');
    expect(session.getItem('other.key')).toBe('keep-me');

    const clearedAll = clearAuraWebStorage('all', local, session);
    expect(clearedAll).toBe(4);
    expect(inspectWebStorageUsage(local, session)).toEqual({ keyCount: 0, totalBytes: 0 });
    expect(local.getItem('aura.panel.theme')).toBe('dark');
    expect(session.getItem('other.key')).toBe('keep-me');
  });

  test('resolveInitialWebTab respects defaultTab, last tab, and one-time deep links', () => {
    expect(
      resolveInitialWebTab({ ...DEFAULT_WEB_PREFERENCES, defaultTab: 'requests' }, { savedTab: 'sessions' })
    ).toEqual({
      activeTab: 'requests',
      deepLinkSessionId: null,
      hasUrlDeepLink: false
    });

    expect(
      resolveInitialWebTab({ ...DEFAULT_WEB_PREFERENCES, defaultTab: 'last' }, { savedTab: 'requests' })
    ).toEqual({
      activeTab: 'requests',
      deepLinkSessionId: null,
      hasUrlDeepLink: false
    });

    expect(
      resolveInitialWebTab({ ...DEFAULT_WEB_PREFERENCES, defaultTab: 'last' }, { savedTab: 'invalid' })
    ).toEqual({
      activeTab: 'overview',
      deepLinkSessionId: null,
      hasUrlDeepLink: false
    });

    expect(
      resolveInitialWebTab(
        { ...DEFAULT_WEB_PREFERENCES, defaultTab: 'overview' },
        { savedTab: 'requests', search: '?conversationId=conv-123', hash: '#sessions' }
      )
    ).toEqual({
      activeTab: 'sessions',
      deepLinkSessionId: 'conv-123',
      hasUrlDeepLink: true
    });

    expect(
      resolveInitialWebTab(
        { ...DEFAULT_WEB_PREFERENCES, defaultTab: 'overview' },
        { savedTab: 'requests', hash: '#requests' }
      )
    ).toEqual({
      activeTab: 'requests',
      deepLinkSessionId: null,
      hasUrlDeepLink: true
    });
  });

  test('stripWebDeepLinkFromUrl clears conversationId and tab hash while preserving token and other hashes', () => {
    expect(stripWebDeepLinkFromUrl('http://127.0.0.1:51980/web/?conversationId=abc#sessions')).toBe(
      '/web/'
    );
    expect(
      stripWebDeepLinkFromUrl('http://127.0.0.1:51980/web/?token=secret&conversationId=abc#sessions')
    ).toBe('/web/?token=secret');
    expect(stripWebDeepLinkFromUrl('http://127.0.0.1:51980/web/#overview')).toBe('/web/');
    expect(stripWebDeepLinkFromUrl('http://127.0.0.1:51980/web/?token=secret#section-1')).toBeNull();
    expect(stripWebDeepLinkFromUrl('http://127.0.0.1:51980/web/')).toBeNull();
  });
});
