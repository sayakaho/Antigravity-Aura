export type PanelThemeMode = 'light' | 'dark';

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export const PANEL_THEME_STORAGE_KEY = 'aura.panel.theme';

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function parsePanelTheme(raw: string | null | undefined): PanelThemeMode | null {
  return raw === 'light' || raw === 'dark' ? raw : null;
}

export function loadPanelThemeState(storage?: StorageLike | null): PanelThemeMode | null {
  const store = resolveStorage(storage);
  if (!store) return null;
  try {
    return parsePanelTheme(store.getItem(PANEL_THEME_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function savePanelThemeState(
  theme: PanelThemeMode,
  storage?: StorageLike | null
): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.setItem(PANEL_THEME_STORAGE_KEY, theme);
  } catch {
    // Restricted webview contexts may block storage writes
  }
}
