import { normalizeDarkPreset, normalizeLightPreset } from '../shared/config-schema';
import type { PresetConfig } from '../types';
import {
  createRafScheduler,
  registerCleanup,
  subscribeBodyMutations,
  unregisterCleanup,
  type Disconnectable,
  type RafScheduler
} from './dom-hub';
import { agGlobal } from './types';

// 防止 Antigravity 从 localStorage 读取非原生预设名后触发主题白屏
const ALL_CUSTOM_PRESET_NAMES = new Set([
  'high-contrast',
  'claude-desktop-purewhite',
  'vintage-dark',
  'claude-dark',
  'vintage-deep',
  'chuanban-warm-white',
  'claude-desktop-official',
  'absoulutely-chuanban'
]);

function detectEffectiveColorScheme(themeMode?: string): 'light' | 'dark' {
  if (themeMode === 'light' || themeMode === 'dark') {
    return themeMode;
  }
  const inlineScheme = document.documentElement.style.colorScheme;
  if (inlineScheme === 'light' || inlineScheme === 'dark') {
    return inlineScheme;
  }
  try {
    const computed = getComputedStyle(document.documentElement).colorScheme;
    if (computed === 'light' || computed === 'dark') return computed;
  } catch {
    // Non-fatal in headless documents
  }
  if (document.documentElement.classList.contains('dark')) return 'dark';
  if (document.body) {
    if (document.body.classList.contains('theme-dark') || document.body.classList.contains('dark')) return 'dark';
    if (document.body.classList.contains('theme-light')) return 'light';
  }
  try {
    const mode = localStorage.getItem('theme-mode');
    if (mode === 'light' || mode === 'dark') return mode;
  } catch {
    // Storage access may be restricted
  }
  if (window.matchMedia) {
    if (window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
    if (window.matchMedia('(prefers-color-scheme: light)').matches) return 'light';
  }
  return 'light';
}

let lastBroadcastKey = '';

function broadcastThemeToSidecars(scheme: 'light' | 'dark', preset: string, force = false): void {
  const key = `${scheme}|${preset}`;
  if (!force && key === lastBroadcastKey) return;
  lastBroadcastKey = key;
  try {
    const iframes = document.querySelectorAll('iframe');
    for (let i = 0; i < iframes.length; i++) {
      iframes[i]?.contentWindow?.postMessage(
        {
          type: 'ag-theme-sync',
          payload: { scheme, preset, colorScheme: scheme }
        },
        '*'
      );
    }
  } catch {
    // Cross-origin frame postMessage is safe to ignore
  }
}

let themeCleanupHandles: {
  mediaQuery?: MediaQueryList;
  onMediaChange?: () => void;
  themeObserver?: MutationObserver;
  themeScheduler?: RafScheduler;
  sidecarSub?: Disconnectable;
  sidecarTimer?: ReturnType<typeof setTimeout> | null;
} | null = null;

export function uninstallThemePresetSync(): void {
  unregisterCleanup('theme-preset');
  const h = themeCleanupHandles;
  themeCleanupHandles = null;
  if (h) {
    if (h.mediaQuery && h.onMediaChange) {
      try {
        h.mediaQuery.removeEventListener('change', h.onMediaChange);
      } catch {}
    }
    h.themeScheduler?.cancel();
    try {
      h.themeObserver?.disconnect();
    } catch {}
    try {
      h.sidecarSub?.disconnect();
    } catch {}
    if (h.sidecarTimer) {
      clearTimeout(h.sidecarTimer);
    }
  }
  agGlobal.__ag_theme_media_listener_installed = false;
  agGlobal.__ag_theme_observer_installed = false;
  agGlobal.__ag_sidecar_mount_observer_installed = false;
  lastBroadcastKey = '';
}

export function initThemePresetSync(presetsCfg: PresetConfig, themeMode?: string): () => void {
  const normalizedLightDefault = normalizeLightPreset(presetsCfg.light, 'high-contrast');

  if (normalizedLightDefault && agGlobal.__ag_last_boot_preset !== normalizedLightDefault) {
    agGlobal.__ag_last_boot_preset = normalizedLightDefault;
    try {
      Storage.prototype.setItem.call(localStorage, 'theme-color-flavor', normalizedLightDefault);
    } catch {}
  }

  const syncDualThemePreset = () => {
    try {
      const scheme = detectEffectiveColorScheme(themeMode);
      const html = document.documentElement;
      if (html.getAttribute('data-ag-color-scheme') !== scheme) {
        html.setAttribute('data-ag-color-scheme', scheme);
      }

      const activeLightPreset = normalizeLightPreset(
        html.getAttribute('data-ag-light-preset') || presetsCfg.light,
        'high-contrast'
      );
      const activeDarkPreset = normalizeDarkPreset(
        html.getAttribute('data-ag-dark-preset') || presetsCfg.dark,
        'claude-dark'
      );

      if (html.getAttribute('data-ag-light-preset') !== activeLightPreset) {
        html.setAttribute('data-ag-light-preset', activeLightPreset);
      }
      if (html.getAttribute('data-ag-dark-preset') !== activeDarkPreset) {
        html.setAttribute('data-ag-dark-preset', activeDarkPreset);
      }

      const targetPreset = scheme === 'dark' ? activeDarkPreset : activeLightPreset;
      if (html.getAttribute('data-ag-preset') !== targetPreset) {
        html.setAttribute('data-ag-preset', targetPreset);
      }

      broadcastThemeToSidecars(scheme, targetPreset);
    } catch {}
  };

  agGlobal.__ag_sync_preset_fn = syncDualThemePreset;
  agGlobal.__ag_sync_color_scheme_fn = syncDualThemePreset;

  if (!themeCleanupHandles) {
    themeCleanupHandles = {};
  }

  if (!agGlobal.__ag_theme_media_listener_installed && window.matchMedia) {
    agGlobal.__ag_theme_media_listener_installed = true;
    try {
      const media = window.matchMedia('(prefers-color-scheme: dark)');
      const onMediaChange = () => agGlobal.__ag_sync_color_scheme_fn?.();
      if (typeof media.addEventListener === 'function') {
        media.addEventListener('change', onMediaChange);
        themeCleanupHandles.mediaQuery = media;
        themeCleanupHandles.onMediaChange = onMediaChange;
      }
    } catch {}
  }

  if (!agGlobal.__ag_theme_observer_installed && typeof MutationObserver !== 'undefined') {
    agGlobal.__ag_theme_observer_installed = true;
    try {
      const themeScheduler = createRafScheduler(() => {
        agGlobal.__ag_sync_color_scheme_fn?.();
      });
      const themeObserver = new MutationObserver((mutations) => {
        for (const m of mutations) {
          if (m.type === 'attributes' && (m.attributeName === 'style' || m.attributeName === 'class')) {
            themeScheduler.schedule();
            break;
          }
        }
      });
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['style', 'class']
      });
      if (document.body) {
        themeObserver.observe(document.body, {
          attributes: true,
          attributeFilter: ['class', 'style']
        });
      }
      themeCleanupHandles.themeObserver = themeObserver;
      themeCleanupHandles.themeScheduler = themeScheduler;
    } catch {}
  }

  if (!agGlobal.__ag_sidecar_mount_observer_installed && document.body) {
    agGlobal.__ag_sidecar_mount_observer_installed = true;
    try {
      themeCleanupHandles.sidecarSub = subscribeBodyMutations(
        (mutations) => {
          for (const m of mutations) {
            for (let j = 0; j < m.addedNodes.length; j++) {
              const node = m.addedNodes[j];
              if (
                node instanceof Element &&
                (node.tagName === 'IFRAME' ||
                  (typeof (node as HTMLElement).getElementsByTagName === 'function' &&
                    (node as HTMLElement).getElementsByTagName('iframe').length > 0))
              ) {
                if (themeCleanupHandles?.sidecarTimer) {
                  clearTimeout(themeCleanupHandles.sidecarTimer);
                }
                const timer = setTimeout(() => {
                  if (themeCleanupHandles) themeCleanupHandles.sidecarTimer = null;
                  lastBroadcastKey = '';
                  agGlobal.__ag_sync_color_scheme_fn?.();
                }, 50);
                if (themeCleanupHandles) themeCleanupHandles.sidecarTimer = timer;
                return;
              }
            }
          }
        },
        { childList: true, filterOwn: true, ignoreProse: true }
      );
    } catch {}
  }

  if (!agGlobal.__ag_preset_hook_installed) {
    agGlobal.__ag_preset_hook_installed = true;
    try {
      const origGetItem = localStorage.getItem.bind(localStorage);
      localStorage.getItem = function (key: string): string | null {
        const val = origGetItem(key);
        if (key === 'theme-preset-light' && val && ALL_CUSTOM_PRESET_NAMES.has(val)) {
          return 'Default Light';
        }
        if (key === 'theme-preset-dark' && val && ALL_CUSTOM_PRESET_NAMES.has(val)) {
          return 'Default Dark';
        }
        return val;
      };

      const origSetItem = localStorage.setItem.bind(localStorage);
      localStorage.setItem = function (key: string, val: string): void {
        if (key === 'theme-preset-light' && ALL_CUSTOM_PRESET_NAMES.has(val)) {
          val = 'Default Light';
        } else if (key === 'theme-preset-dark' && ALL_CUSTOM_PRESET_NAMES.has(val)) {
          val = 'Default Dark';
        }
        origSetItem(key, val);
        if (
          key === 'theme-preset-light' ||
          key === 'theme-preset-dark' ||
          key === 'theme-mode' ||
          key === 'theme-color-flavor'
        ) {
          setTimeout(() => {
            agGlobal.__ag_sync_color_scheme_fn?.();
          }, 50);
        }
      };

      const winNativeStorage = (agGlobal as unknown as { nativeStorage?: {
        getItems?: () => Promise<Record<string, string>> | Record<string, string>;
        updateItems?: (items: Record<string, string | null>) => Promise<void> | void;
      } }).nativeStorage;

      if (winNativeStorage && typeof winNativeStorage.getItems === 'function') {
        const origNativeGetItems = winNativeStorage.getItems.bind(winNativeStorage);
        winNativeStorage.getItems = async function (): Promise<Record<string, string>> {
          const res = (await origNativeGetItems()) || {};
          const copy = { ...res };
          for (const k of ['theme-preset-light', 'theme-preset-dark']) {
            if (copy[k] && ALL_CUSTOM_PRESET_NAMES.has(copy[k])) {
              copy[k] = k === 'theme-preset-light' ? 'Default Light' : 'Default Dark';
            }
          }
          return copy;
        };
      }
    } catch {}
  }

  registerCleanup('theme-preset', uninstallThemePresetSync);
  syncDualThemePreset();
  return syncDualThemePreset;
}
