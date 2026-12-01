/**
 * Aura Dashboard · Sidecar Preferences Entrypoint
 */

import type { SidecarStatusResponse } from '../types';
import { applyPanelTranslations, t } from './i18n';
import { bindSettingsControls, loadConfig, loadSystemFonts, showToast } from './settings';
import { initThemeListener, syncTheme } from './theme-sync';

export async function updateStatus(): Promise<void> {
  try {
    const res = await window.sidecar.fetch('/api/status', { method: 'GET' });
    if (!res.ok) return;
    const data = (await res.json()) as Partial<SidecarStatusResponse>;

    const dot = document.getElementById('status-dot');
    const text = document.getElementById('status-text');
    const sublabel = document.getElementById('status-sublabel');

    if (data.connected) {
      dot?.classList.remove('disconnected');
      if (text) text.textContent = t('Connected');
      if (sublabel) {
        sublabel.textContent = `${t('Connected to host')} (${data.targetCount || 1} ${t('window(s)')} · ${t('port')} ${data.cdpPort || '-'})`;
      }
    } else {
      dot?.classList.add('disconnected');
      if (text) text.textContent = t('Searching window...');
      if (sublabel) {
        sublabel.textContent = t('Detecting Antigravity CDP port...');
      }
    }
  } catch (err) {
    console.error('updateStatus failed:', err);
  }
}

async function openWebConsole(): Promise<void> {
  let fallbackUrl = `${window.location.origin}/web/`;
  try {
    const infoRes = await window.sidecar.fetch('/api/web/info');
    const infoJson = (await infoRes.json().catch(() => null)) as {
      ok?: boolean;
      data?: { webUrl?: string };
    } | null;
    if (infoJson?.ok && infoJson.data?.webUrl) {
      fallbackUrl = infoJson.data.webUrl;
    }
  } catch {}
  try {
    const res = await window.sidecar.fetch('/api/web/open', {
      method: 'POST',
      body: '{}'
    });
    const json = (await res.json().catch(() => null)) as { ok?: boolean } | null;
    if (res.ok && json?.ok) {
      showToast('Opened Web Console in browser');
      return;
    }
  } catch {}
  const opened = window.open(fallbackUrl, '_blank', 'noopener');
  if (!opened) {
    showToast('Failed to open browser');
  }
}

async function triggerAction(
  btn: HTMLButtonElement | null,
  endpoint: string,
  successMsg: string,
  failMsg: string,
  onSuccess?: () => void
): Promise<void> {
  if (!btn) return;
  btn.disabled = true;
  btn.style.opacity = '0.6';
  try {
    const res = await window.sidecar.fetch(endpoint, { method: 'POST' });
    if (res.ok) {
      showToast(successMsg);
      onSuccess?.();
      await updateStatus();
    } else {
      showToast(failMsg);
    }
  } catch {
    showToast('Request error');
  } finally {
    btn.disabled = false;
    btn.style.opacity = '1';
  }
}

async function initApp(): Promise<void> {
  applyPanelTranslations();
  initThemeListener();
  syncTheme();

  requestAnimationFrame(() => {
    document.documentElement.classList.remove('aura-preload');
  });

  document.getElementById('btn-open-web-console')?.addEventListener('click', () => {
    void openWebConsole();
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      void updateStatus();
    }
  });

  bindSettingsControls();

  const reloadBtn = document.getElementById('btn-force-reload') as HTMLButtonElement | null;
  reloadBtn?.addEventListener('click', () => {
    void triggerAction(reloadBtn, '/api/reload', 'Styles recompiled and re-applied', 'Reload failed');
  });

  const reloadWindowBtn = document.getElementById('btn-force-reload-window') as HTMLButtonElement | null;
  const reloadWindowBannerBtn = document.getElementById('btn-reload-window-banner') as HTMLButtonElement | null;
  const hideReloadBanner = () => {
    const banner = document.getElementById('advanced-reload-banner');
    if (banner) banner.style.display = 'none';
  };

  reloadWindowBtn?.addEventListener('click', () => {
    void triggerAction(
      reloadWindowBtn,
      '/api/reload-window',
      'Host window reloaded',
      'Window reload failed',
      hideReloadBanner
    );
  });
  reloadWindowBannerBtn?.addEventListener('click', () => {
    void triggerAction(
      reloadWindowBannerBtn,
      '/api/reload-window',
      'Host window reloaded',
      'Window reload failed',
      hideReloadBanner
    );
  });

  setInterval(() => {
    if (document.hidden) return;
    void updateStatus();
  }, 5000);

  await Promise.allSettled([loadSystemFonts(), loadConfig(), updateStatus()]);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => void initApp());
} else {
  void initApp();
}
