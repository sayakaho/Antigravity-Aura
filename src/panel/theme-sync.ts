import { loadPanelThemeState, savePanelThemeState } from './panel-state';

let hostColorMode: 'dark' | 'light' | null = null;

export function getLuminance(r: number, g: number, b: number): number {
  const f = (n: number) => {
    const o = n / 255;
    return o <= 0.03928 ? o / 12.92 : Math.pow((o + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.7222 * f(b);
}

export function parseColor(
  colorStr: string
): { r: number; g: number; b: number; alpha: number } | null {
  if (!colorStr) return null;
  const str = colorStr.trim();

  if (str.startsWith('#')) {
    const hex = str.slice(1);
    if (hex.length === 3) {
      return {
        r: parseInt(hex[0] + hex[0], 16),
        g: parseInt(hex[1] + hex[1], 16),
        b: parseInt(hex[2] + hex[2], 16),
        alpha: 1
      };
    }
    if (hex.length >= 6) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        alpha: hex.length >= 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1
      };
    }
  }

  const match = str.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/i);
  if (match) {
    return {
      r: parseInt(match[1], 10),
      g: parseInt(match[2], 10),
      b: parseInt(match[3], 10),
      alpha: match[4] !== undefined ? parseFloat(match[4]) : 1
    };
  }
  return null;
}

export function detectEffectiveTheme(): 'dark' | 'light' {
  if (hostColorMode === 'light' || hostColorMode === 'dark') {
    return hostColorMode;
  }

  try {
    const rootStyle = window.getComputedStyle(document.documentElement);
    const candidates = [
      rootStyle.getPropertyValue('--background'),
      rootStyle.getPropertyValue('--vscode-editor-background'),
      document.body ? window.getComputedStyle(document.body).backgroundColor : '',
      rootStyle.backgroundColor
    ];
    for (const raw of candidates) {
      const parsed = parseColor(raw);
      if (parsed && parsed.alpha > 0) {
        return getLuminance(parsed.r, parsed.g, parsed.b) > 0.179 ? 'light' : 'dark';
      }
    }
  } catch {}

  const cachedTheme = loadPanelThemeState();
  if (cachedTheme) {
    return cachedTheme;
  }

  const inlineScheme = document.documentElement.style.colorScheme;
  if (inlineScheme === 'light' || inlineScheme === 'dark') {
    return inlineScheme;
  }

  if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

export function syncPreset(preset?: string): void {
  const html = document.documentElement;
  if (!preset || preset === 'default') {
    html.removeAttribute('data-preset');
  } else if (html.getAttribute('data-preset') !== preset) {
    html.setAttribute('data-preset', preset);
  }
}

export function syncTheme(forcedTheme?: 'dark' | 'light'): void {
  const effectiveTheme = forcedTheme || detectEffectiveTheme();
  const html = document.documentElement;
  if (html.getAttribute('data-theme') !== effectiveTheme) {
    html.setAttribute('data-theme', effectiveTheme);
  }
  if (html.style.colorScheme !== effectiveTheme) {
    html.style.colorScheme = effectiveTheme;
  }
  savePanelThemeState(effectiveTheme);
}

let isApplyingThemeSync = false;
let activeListenerCleanup: (() => void) | null = null;

export function initThemeListener(): () => void {
  if (activeListenerCleanup) {
    activeListenerCleanup();
    activeListenerCleanup = null;
  }

  let themeSyncPending = false;
  let rafId: number | null = null;
  let timerId: ReturnType<typeof setTimeout> | null = null;

  const onMessage = (event: MessageEvent) => {
    const msg = event.data as { type?: string; payload?: Record<string, unknown> } | undefined;
    if (!msg) return;

    if (msg.type === 'ag-theme-sync') {
      const payload = msg.payload || {};
      if (payload.scheme === 'light' || payload.scheme === 'dark') {
        hostColorMode = payload.scheme;
        syncTheme(hostColorMode);
      }
      if (typeof payload.preset === 'string') {
        syncPreset(payload.preset);
      }
    } else if (msg.type === 'theme-change') {
      const payload = msg.payload || {};
      if (payload.scheme === 'light' || payload.scheme === 'dark') {
        hostColorMode = payload.scheme;
      } else if (payload.colorScheme === 'light' || payload.colorScheme === 'dark') {
        hostColorMode = payload.colorScheme;
      } else if (typeof payload.isDark === 'boolean') {
        hostColorMode = payload.isDark ? 'dark' : 'light';
      } else {
        const vars = (payload.cssVariables as Record<string, string> | undefined) || {};
        const bgCandidate =
          vars['--background'] || vars['--vscode-editor-background'] || vars['--sidebar-background'];
        if (typeof bgCandidate === 'string') {
          const parsed = parseColor(bgCandidate);
          if (parsed) {
            hostColorMode = getLuminance(parsed.r, parsed.g, parsed.b) > 0.179 ? 'light' : 'dark';
          }
        }
      }
      syncTheme(hostColorMode || undefined);
    }
  };
  window.addEventListener('message', onMessage);

  let media: MediaQueryList | null = null;
  const onMediaChange = () => syncTheme();
  if (window.matchMedia) {
    media = window.matchMedia('(prefers-color-scheme: dark)');
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', onMediaChange);
    } else if (typeof media.addListener === 'function') {
      media.addListener(onMediaChange);
    }
  }

  let observer: MutationObserver | null = null;
  if (typeof MutationObserver !== 'undefined') {
    observer = new MutationObserver(() => {
      if (isApplyingThemeSync || themeSyncPending) return;
      themeSyncPending = true;
      const run = () => {
        themeSyncPending = false;
        rafId = null;
        timerId = null;
        isApplyingThemeSync = true;
        try {
          syncTheme();
        } finally {
          isApplyingThemeSync = false;
        }
      };
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(run);
      } else {
        timerId = setTimeout(run, 16);
      }
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style', 'data-theme']
    });
  }

  const cleanup = () => {
    window.removeEventListener('message', onMessage);
    if (media) {
      if (typeof media.removeEventListener === 'function') {
        media.removeEventListener('change', onMediaChange);
      } else if (typeof media.removeListener === 'function') {
        media.removeListener(onMediaChange);
      }
    }
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    observer?.disconnect();
    observer = null;
    if (activeListenerCleanup === cleanup) {
      activeListenerCleanup = null;
    }
  };

  activeListenerCleanup = cleanup;
  syncTheme();
  return cleanup;
}
