import { describe, expect, test } from 'bun:test';
import {
  PANEL_THEME_STORAGE_KEY,
  loadPanelThemeState,
  parsePanelTheme,
  savePanelThemeState,
  type StorageLike
} from '../src/panel/panel-state';
import { buildSessionAnalyticsEndpoint, resolveAnalyticsSessionId } from '../src/shared/session';

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    }
  };
}

describe('Panel UI state persistence helpers', () => {
  test('saves and loads cached panel theme state safely', () => {
    const store = createMemoryStorage();
    expect(loadPanelThemeState(store)).toBeNull();

    savePanelThemeState('light', store);
    expect(store.getItem(PANEL_THEME_STORAGE_KEY)).toBe('light');
    expect(loadPanelThemeState(store)).toBe('light');

    expect(parsePanelTheme('sepia')).toBeNull();
    expect(loadPanelThemeState(null)).toBeNull();
  });

  test('degrades cleanly when storage throws SecurityError', () => {
    const blockedStorage: StorageLike = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('SecurityError');
      }
    };

    expect(loadPanelThemeState(blockedStorage)).toBeNull();
    expect(() => savePanelThemeState('dark', blockedStorage)).not.toThrow();
  });

  test('resolves live CDP session over stale iframe fallbackId while preserving explicit id queries', () => {
    expect(
      resolveAnalyticsSessionId({ id: 'explicit-1', fallbackId: 'stale-1' }, 'live-2')
    ).toBe('explicit-1');
    expect(
      resolveAnalyticsSessionId({ conversationId: 'explicit-conv', fallbackId: 'stale-1' }, 'live-2')
    ).toBe('explicit-conv');
    expect(resolveAnalyticsSessionId({ fallbackId: 'stale-1' }, 'live-2')).toBe('live-2');
    expect(resolveAnalyticsSessionId({ fallbackId: 'stale-1' }, '')).toBe('stale-1');
    expect(resolveAnalyticsSessionId({}, '')).toBe('');

    expect(buildSessionAnalyticsEndpoint('')).toBe('/api/analytics/session');
    expect(buildSessionAnalyticsEndpoint(null)).toBe('/api/analytics/session');
    expect(buildSessionAnalyticsEndpoint('conv-123')).toBe(
      '/api/analytics/session?fallbackId=conv-123'
    );
  });
});
