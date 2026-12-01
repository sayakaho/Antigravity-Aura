import type { AuraConfig, LiveMetricsPayload, SelectorsConfig } from '../types';
import { readOriginalElementText } from './i18n';
import { getLocalePackage, type LocalePackage } from './locales';
import { renderOverviewContextSection } from './overview-context';
import { agGlobal } from './types';

function extractCascadeId(): string {
  try {
    const selected = document.querySelector('[data-testid=conversation-row-sidebar][data-selected=true]');
    const cid = selected?.getAttribute('data-cascade-id');
    if (cid && /^[0-9a-f-]{36}$/i.test(cid)) return cid;
    const q = new URLSearchParams(window.location.search).get('cascadeId');
    if (q && /^[0-9a-f-]{36}$/i.test(q)) return q;
    const m = window.location.pathname.match(/\/c\/([0-9a-f-]{36})/i);
    if (m) return m[1];
  } catch {
    // Ignore malformed query string
  }
  return '';
}

function extractActiveModelLabel(): string {
  try {
    const btn = document.querySelector('[data-testid="model-selector-trigger"]');
    return btn ? readOriginalElementText(btn) : '';
  } catch {
    return '';
  }
}

type TooltipTriggerKind = 'metrics' | 'context';

const METRICS_PILL_ID = 'ag-live-metrics-pill';
const CONTEXT_PILL_ID = 'ag-live-context-pill';
const TOOLTIP_ID = 'ag-live-metrics-tooltip';
const MAX_SESSION_CACHE_SIZE = 20;

const PENDING_ACTIVITY_SVG =
  '<svg class="ag-pill-ico ag-pill-ico-main" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>';
const PENDING_METRICS_HTML = `${PENDING_ACTIVITY_SVG}<span class="ag-pill-seg ag-pill-seg-speed"><span class="ag-pill-val">--</span><span class="ag-pill-unit">t/s</span></span>`;
const PENDING_CONTEXT_HTML =
  '<span class="ag-ctx-pill-inner ag-ctx-ok"><svg class="ag-pill-ring ag-ctx-ok" width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><circle class="ag-ring-track" cx="8" cy="8" r="5.5" fill="none" stroke-width="2.2"/><circle class="ag-ring-fill" cx="8" cy="8" r="5.5" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-dasharray="0.00 34.56" transform="rotate(-90 8 8)"/></svg><span class="ag-pill-val">0%</span></span>';

let activeTooltipKind: TooltipTriggerKind = 'metrics';
const cachedTooltipHtml: Record<TooltipTriggerKind, string> = {
  metrics: '',
  context: ''
};
const sessionMetricsCache = new Map<string, LiveMetricsPayload>();

function cacheSessionMetrics(payload: LiveMetricsPayload): void {
  if (!payload.hasData || !payload.cascadeId) return;
  if (sessionMetricsCache.has(payload.cascadeId)) {
    sessionMetricsCache.delete(payload.cascadeId);
  }
  sessionMetricsCache.set(payload.cascadeId, payload);
  if (sessionMetricsCache.size > MAX_SESSION_CACHE_SIZE) {
    const oldest = sessionMetricsCache.keys().next().value;
    if (oldest) sessionMetricsCache.delete(oldest);
  }
}

export function openWebSessionFromCapsule(explicitCid?: string): void {
  const conversationId =
    (explicitCid && /^[0-9a-f-]{36}$/i.test(explicitCid) ? explicitCid : '') ||
    extractCascadeId() ||
    agGlobal.__ag_watched_cascade_id ||
    agGlobal.__ag_last_metrics?.cascadeId ||
    '';

  if (typeof agGlobal.__agOpenWebConsole === 'function') {
    try {
      agGlobal.__agOpenWebConsole(
        JSON.stringify({
          tab: 'sessions',
          ...(conversationId ? { conversationId } : {})
        })
      );
      return;
    } catch {
      // Fall back to direct browser open when CDP binding is unavailable
    }
  }

  const query = conversationId ? `?conversationId=${encodeURIComponent(conversationId)}#sessions` : '#sessions';
  try {
    window.open?.(`http://127.0.0.1:51980/web/${query}`, '_blank', 'noopener');
  } catch {}
}

function syncOpenTriggerState(openKind: TooltipTriggerKind | null): void {
  const pairs: Array<[string, TooltipTriggerKind]> = [
    [METRICS_PILL_ID, 'metrics'],
    [CONTEXT_PILL_ID, 'context']
  ];
  for (const [id, kind] of pairs) {
    const el = document.getElementById(id);
    if (!el) continue;
    const isOpen = openKind === kind;
    el.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    if (isOpen) {
      el.setAttribute('data-ag-open', 'true');
    } else {
      el.removeAttribute('data-ag-open');
    }
  }
}

function resolveCardHtml(kind: TooltipTriggerKind): string {
  if (cachedTooltipHtml[kind]) return cachedTooltipHtml[kind];
  const last = agGlobal.__ag_last_metrics;
  if (!last || !last.hasData) return '';
  return kind === 'context' ? (last.contextTooltipHtml || '') : (last.tooltipHtml || '');
}

function hideMetricsTooltipNow(restoreFocus = false): void {
  const tt = document.getElementById(TOOLTIP_ID);
  const wasVisible = tt?.getAttribute('data-visible') === '1';
  tt?.removeAttribute('data-visible');
  syncOpenTriggerState(null);
  if (restoreFocus && wasVisible) {
    const triggerId = activeTooltipKind === 'context' ? CONTEXT_PILL_ID : METRICS_PILL_ID;
    document.getElementById(triggerId)?.focus?.();
  }
}

function positionTriggerTooltip(
  trigger: HTMLElement,
  tt: HTMLElement,
  kind: TooltipTriggerKind
): void {
  const r = trigger.getBoundingClientRect?.();
  if (!r) return;
  const vw = window.innerWidth || 800;
  const vh = window.innerHeight || 600;
  const rect = tt.getBoundingClientRect?.();
  const ttWidth = Math.min(340, Math.max(300, rect?.width || tt.offsetWidth || 320));
  const ttHeight = rect?.height || tt.offsetHeight || 260;

  const preferredLeft = kind === 'context' ? r.right - ttWidth : r.left;
  const left = Math.max(10, Math.min(preferredLeft, vw - ttWidth - 10));
  const preferTop = r.top - ttHeight - 10;
  const flippedDown = preferTop < 10 && vh - r.bottom > ttHeight + 18;
  const top = flippedDown
    ? Math.min(vh - ttHeight - 10, r.bottom + 10)
    : Math.max(10, preferTop);

  tt.style.left = `${Math.round(left)}px`;
  tt.style.top = `${Math.round(top)}px`;
  tt.style.bottom = 'auto';
  tt.setAttribute('data-placement', flippedDown ? 'bottom' : 'top');
  tt.setAttribute('data-align', kind === 'context' ? 'right' : 'left');
  tt.setAttribute('data-ag-card', kind);
}

function showTriggerTooltipNow(trigger: HTMLElement, kind: TooltipTriggerKind): void {
  const tt = ensureMetricsTooltip();
  const html = resolveCardHtml(kind);
  if (!tt || !html) return;
  activeTooltipKind = kind;
  if (tt.innerHTML !== html) {
    tt.innerHTML = html;
  }
  positionTriggerTooltip(trigger, tt, kind);
  tt.setAttribute('data-visible', '1');
  syncOpenTriggerState(kind);
}

function toggleTriggerTooltip(trigger: HTMLElement, kind: TooltipTriggerKind): void {
  const tt = ensureMetricsTooltip();
  if (tt?.getAttribute('data-visible') === '1' && activeTooltipKind === kind) {
    hideMetricsTooltipNow();
    return;
  }
  showTriggerTooltipNow(trigger, kind);
}

function bindTooltipInteractions(tt: HTMLElement): void {
  tt.setAttribute('role', 'dialog');
  tt.setAttribute('aria-modal', 'false');
  tt.setAttribute('data-ag-bound', '1');

  tt.onclick = (e: MouseEvent) => {
    const rawTarget = e?.target as Element | null;
    e?.stopPropagation?.();
    const target = rawTarget?.closest?.('[data-ag-tt-action]') as HTMLElement | null;
    if (!target) return;
    const action = target.getAttribute('data-ag-tt-action');
    if (action === 'close') {
      hideMetricsTooltipNow(true);
      return;
    }
    hideMetricsTooltipNow();
    if (action === 'open-web') {
      openWebSessionFromCapsule();
    } else if (action === 'open-settings') {
      toggleAuraSidecar();
    } else if (action === 'toggle-overview') {
      toggleOverviewPanel();
    }
  };
}

function ensureMetricsTooltip(): HTMLElement | null {
  let tt = document.getElementById(TOOLTIP_ID);
  if (!tt && document.body) {
    tt = document.createElement('div');
    tt.id = TOOLTIP_ID;
    tt.setAttribute('role', 'dialog');
    tt.setAttribute('aria-modal', 'false');
    tt.setAttribute('data-ag-no-i18n', 'true');
    document.body.appendChild(tt);
  } else if (tt && tt.parentElement !== document.body && document.body) {
    document.body.appendChild(tt);
  }
  if (tt) {
    bindTooltipInteractions(tt);
  }
  return tt;
}

function findFooterRow(box: HTMLElement | null): Element | null {
  if (!box) return null;
  const rows = box.querySelectorAll('div.flex.w-full.items-center.justify-between');
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r.querySelector('[data-testid="model-selector-trigger"], [data-testid="send-button"]')) {
      return r;
    }
  }
  return rows[rows.length - 1] || null;
}

const AURA_SIDECAR_ID = 'aura-dashboard/dashboard';
const AURA_TAB_ID = `sidecar__${AURA_SIDECAR_ID}__/`;

const TOGGLE_PANEL_BUTTON_SELECTOR = [
  'button[data-testid="toggle-aux-sidebar"]',
  'button[aria-label="Toggle Side Panel"]',
  'button[data-ag-orig-aria-label="Toggle Side Panel"]',
  'button[aria-label="切换侧边面板"]'
].join(', ');

const TOGGLE_OVERVIEW_BUTTON_SELECTOR = [
  'button[data-testid="toggle-overview-panel"]',
  'button[aria-label="Toggle Overview Panel"]',
  'button[data-ag-orig-aria-label="Toggle Overview Panel"]',
  'button[aria-label="切换概览面板"]'
].join(', ');

const RIGHT_AUX_PANEL_SELECTOR =
  '[data-side-panel-body], [class*="aux-pane"], [class*="side-panel"], [class*="auxiliary"]';

let cancelPendingSidecarActivation: (() => void) | null = null;

function isInLeftSidebar(el: Element): boolean {
  return (el.tagName || '').toUpperCase() === 'ASIDE' || Boolean(el.closest?.('aside'));
}

function isElementVisible(el: HTMLElement | null | undefined): boolean {
  if (!el) return false;
  if (el.hasAttribute?.('hidden') || el.getAttribute?.('aria-hidden') === 'true') {
    return false;
  }
  let isFixed = false;
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    try {
      const style = window.getComputedStyle(el);
      if (style?.display === 'none' || style?.visibility === 'hidden') {
        return false;
      }
      isFixed = style?.position === 'fixed';
    } catch {
      // Partial DOM test stubs may throw inside global getComputedStyle
    }
  }
  if ((el.offsetWidth ?? 0) <= 0 || (el.offsetHeight ?? 0) <= 0) {
    return false;
  }
  if (!isFixed && 'offsetParent' in el && el.offsetParent === null) {
    return false;
  }
  return true;
}

function findHeaderToggleButton(selector: string): HTMLButtonElement | null {
  const candidates = Array.from(document.querySelectorAll<HTMLButtonElement>(selector)).filter(
    (btn) => !isInLeftSidebar(btn)
  );
  return candidates.find(isElementVisible) ?? candidates[0] ?? null;
}

function findToggleSidePanelButton(): HTMLButtonElement | null {
  return findHeaderToggleButton(TOGGLE_PANEL_BUTTON_SELECTOR);
}

function findToggleOverviewPanelButton(): HTMLButtonElement | null {
  return findHeaderToggleButton(TOGGLE_OVERVIEW_BUTTON_SELECTOR);
}

function isAuraTabElement(tab: HTMLElement): boolean {
  const tabId = tab.getAttribute?.('data-tab-id') ?? '';
  const title = tab.getAttribute?.('title') ?? '';
  const origTitle = tab.getAttribute?.('data-ag-orig-title') ?? '';
  const ariaLabel = tab.getAttribute?.('aria-label') ?? '';
  const origAriaLabel = tab.getAttribute?.('data-ag-orig-aria-label') ?? '';
  const text = (tab.innerText || tab.textContent || '').trim();
  return (
    tabId === AURA_TAB_ID ||
    tabId.includes('aura-dashboard') ||
    text.includes('Aura Dashboard') ||
    title.includes('Aura Dashboard') ||
    origTitle.includes('Aura Dashboard') ||
    ariaLabel.includes('Aura Dashboard') ||
    origAriaLabel.includes('Aura Dashboard')
  );
}

function findAuraAuxTab(): HTMLElement | null {
  const exactTab = document.querySelector<HTMLElement>(`.agy-aux-tab[data-tab-id="${AURA_TAB_ID}"]`);
  if (exactTab && !isInLeftSidebar(exactTab)) {
    return exactTab;
  }
  const auxTabs = Array.from(document.querySelectorAll<HTMLElement>('.agy-aux-tab, button.agy-aux-tab')).filter(
    (tab) => !isInLeftSidebar(tab) && isAuraTabElement(tab)
  );
  return auxTabs.find(isElementVisible) ?? auxTabs[0] ?? null;
}

function isAuraTabSelected(tab: HTMLElement | null): boolean {
  if (!tab) return false;
  return Boolean(tab.classList?.contains('bg-secondary') || tab.getAttribute?.('aria-selected') === 'true');
}

function getSidecarUiState() {
  const toggleBtn = findToggleSidePanelButton();
  const auraTab = findAuraAuxTab();
  const auraIframeVisible = Array.from(
    document.querySelectorAll<HTMLIFrameElement>('iframe[src*="aura-dashboard"]')
  ).some(isElementVisible);

  const explicitOpenAttr = Array.from(
    document.querySelectorAll<HTMLElement>('[data-aux-pane-open="true"], [data-side-panel-open="true"]')
  ).some((el) => !isInLeftSidebar(el));

  const visibleSlots = Array.from(
    document.querySelectorAll<HTMLElement>('[data-testid="sidecar-iframe-slot"][data-visible="true"]')
  ).filter((el) => !isInLeftSidebar(el) && isElementVisible(el));

  const rightPanelVisible = Array.from(document.querySelectorAll<HTMLElement>(RIGHT_AUX_PANEL_SELECTOR)).some(
    (el) => !isInLeftSidebar(el) && isElementVisible(el)
  );

  const isToggleExpanded = toggleBtn?.getAttribute?.('aria-expanded') === 'true';
  const isPanelOpen =
    explicitOpenAttr || isToggleExpanded || visibleSlots.length > 0 || rightPanelVisible || auraIframeVisible;

  const auraSlotActive = visibleSlots.some((el) =>
    (el.getAttribute?.('data-sidecar-id') ?? '').includes('aura-dashboard')
  );
  const auraHeaderActive = Array.from(document.querySelectorAll<HTMLElement>('[data-active-tab-id]')).some((el) => {
    const activeTabId = el.getAttribute?.('data-active-tab-id') ?? '';
    return activeTabId === AURA_TAB_ID || activeTabId.includes('aura-dashboard');
  });

  // `[data-active-tab-id]` persists while the pane is collapsed, so require `isPanelOpen`.
  const isAuraActive =
    isPanelOpen && (auraIframeVisible || auraSlotActive || auraHeaderActive || isAuraTabSelected(auraTab));

  return { toggleBtn, auraTab, isPanelOpen, isAuraActive };
}

function navigateToAuraTabRoute(): void {
  if (typeof window === 'undefined' || !window.location?.href || typeof window.history?.replaceState !== 'function') {
    return;
  }
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.get('tab') !== AURA_TAB_ID) {
      url.searchParams.set('tab', AURA_TAB_ID);
      window.history.replaceState(window.history.state ?? null, '', `${url.pathname}${url.search}${url.hash}`);
    }
    const popEvent =
      typeof PopStateEvent === 'function'
        ? new PopStateEvent('popstate', { state: window.history.state ?? null })
        : typeof Event === 'function'
          ? new Event('popstate')
          : ({ type: 'popstate' } as Event);
    window.dispatchEvent?.(popEvent);
  } catch {
    // Ignore invalid URL environments
  }
}

function scheduleNextFrame(cb: () => void): () => void {
  if (typeof requestAnimationFrame === 'function') {
    const rafId = requestAnimationFrame(cb);
    return () => {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
    };
  }
  const timerId = setTimeout(cb, 16);
  return () => clearTimeout(timerId);
}

function scheduleAuraTabActivation(remainingAttempts = 3): void {
  let cancelled = false;
  let clickedTab = false;
  let retriedRouteWhileOpen = false;
  let cancelPendingStep: (() => void) | null = null;

  const cancel = () => {
    cancelled = true;
    cancelPendingStep?.();
    cancelPendingStep = null;
  };
  cancelPendingSidecarActivation = cancel;

  const finish = () => {
    if (cancelPendingSidecarActivation === cancel) {
      cancelPendingSidecarActivation = null;
    }
  };

  const attempt = (left: number) => {
    if (cancelled) return;
    const state = getSidecarUiState();
    if (state.isAuraActive) {
      finish();
      return;
    }
    if (state.isPanelOpen) {
      if (state.auraTab && !clickedTab) {
        clickedTab = true;
        state.auraTab.click();
        finish();
        return;
      }
      if (!state.auraTab && !retriedRouteWhileOpen) {
        retriedRouteWhileOpen = true;
        navigateToAuraTabRoute();
      }
    }
    if (left <= 1) {
      finish();
      return;
    }
    const timerId = setTimeout(() => {
      cancelPendingStep = null;
      attempt(left - 1);
    }, 35);
    cancelPendingStep = () => clearTimeout(timerId);
  };

  cancelPendingStep = scheduleNextFrame(() => {
    cancelPendingStep = null;
    attempt(remainingAttempts);
  });
}

export function toggleAuraSidecar(): void {
  try {
    if (cancelPendingSidecarActivation) {
      cancelPendingSidecarActivation();
      cancelPendingSidecarActivation = null;
    }

    const { toggleBtn, auraTab, isPanelOpen, isAuraActive } = getSidecarUiState();

    if (isPanelOpen) {
      if (isAuraActive) {
        toggleBtn?.click();
      } else if (auraTab) {
        auraTab.click();
      } else {
        navigateToAuraTabRoute();
      }
      return;
    }

    // Set the target sidecar route before expanding so host opens directly onto Aura when supported.
    navigateToAuraTabRoute();
    if (!toggleBtn) return;
    toggleBtn.click();
    scheduleAuraTabActivation();
  } catch {
    // Non-fatal UI toggle failure
  }
}

export function toggleOverviewPanel(): void {
  try {
    findToggleOverviewPanelButton()?.click();
  } catch {
    // Non-fatal UI toggle failure
  }
}

const CONTEXT_ARIA_LABELS: Record<string, string> = {
  'zh-CN': '左键打开上下文窗口卡片，右键打开 Aura 偏好设置',
  'ja-JP': 'クリックでコンテキストカードを開く（右クリックで設定）',
  'ko-KR': '클릭하여 컨텍스트 카드 열기 (우클릭으로 환경설정)',
  default: 'Click to inspect context window card; right-click for Preferences'
};

function getTriggerAriaLabel(
  kind: TooltipTriggerKind,
  localeOrPkg?: LocalePackage | string | null
): string {
  const pkg = typeof localeOrPkg === 'string' ? getLocalePackage(localeOrPkg) : (localeOrPkg ?? null);
  if (kind === 'context') {
    const code = typeof localeOrPkg === 'string' ? localeOrPkg : pkg?.code;
    return (code && CONTEXT_ARIA_LABELS[code]) || CONTEXT_ARIA_LABELS.default;
  }
  return (
    pkg?.messages?.metricsPillAriaLabel ??
    'Click to inspect live telemetry card; right-click for Aura Preferences'
  );
}

function syncTriggerAccessibility(
  trigger: HTMLElement,
  kind: TooltipTriggerKind,
  localeOrPkg?: LocalePackage | string | null
): void {
  trigger.removeAttribute('title');
  trigger.setAttribute('role', 'button');
  trigger.setAttribute('tabindex', '0');
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-controls', TOOLTIP_ID);
  if (!trigger.hasAttribute('aria-expanded')) {
    trigger.setAttribute('aria-expanded', 'false');
  }
  trigger.setAttribute('aria-label', getTriggerAriaLabel(kind, localeOrPkg));
}

function bindTriggerHandlers(trigger: HTMLElement, kind: TooltipTriggerKind): void {
  trigger.onmouseenter = null;
  trigger.onmouseleave = null;
  trigger.onfocus = null;
  trigger.onblur = null;

  trigger.onclick = (e: MouseEvent) => {
    e?.stopPropagation?.();
    toggleTriggerTooltip(trigger, kind);
  };

  trigger.oncontextmenu = (e: MouseEvent) => {
    e?.preventDefault?.();
    e?.stopPropagation?.();
    hideMetricsTooltipNow();
    toggleAuraSidecar();
  };

  trigger.onkeydown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      toggleTriggerTooltip(trigger, kind);
    } else if (e.key === 'Escape') {
      hideMetricsTooltipNow(true);
    }
  };
}

function createTriggerElement(
  id: string,
  textId: string,
  kind: TooltipTriggerKind,
  localeOrPkg?: LocalePackage | string | null
): HTMLElement {
  const el = document.createElement('div');
  el.id = id;
  el.setAttribute('data-v', '6');
  el.setAttribute('data-ag-row-mode', 'middle');
  el.setAttribute('data-ag-no-i18n', 'true');
  syncTriggerAccessibility(el, kind, localeOrPkg);
  el.innerHTML = `<span id="${textId}"></span>`;
  bindTriggerHandlers(el, kind);
  return el;
}

function setPillsDisplay(display: 'none' | 'inline-flex'): void {
  for (const id of [METRICS_PILL_ID, CONTEXT_PILL_ID]) {
    const el = document.getElementById(id);
    if (el && el.style.display !== display) {
      el.style.display = display;
    }
  }
}

export function initMetricsCapsule(
  enabled: boolean,
  selectors: SelectorsConfig,
  language: AuraConfig['language'] = 'default'
): (forceLayout?: boolean) => HTMLElement | null {
  const pkg = getLocalePackage(language);
  sessionMetricsCache.clear();
  agGlobal.__ag_metrics_config = { enabled, selectors, language };
  agGlobal.__ag_hide_metrics_tooltip_fn = hideMetricsTooltipNow;

  const existingTooltip = document.getElementById(TOOLTIP_ID);
  if (existingTooltip) {
    bindTooltipInteractions(existingTooltip);
    hideMetricsTooltipNow();
  }

  const existingPill = document.getElementById(METRICS_PILL_ID);
  if (existingPill) {
    syncTriggerAccessibility(existingPill, 'metrics', pkg);
    bindTriggerHandlers(existingPill, 'metrics');
  }
  const existingCtxPill = document.getElementById(CONTEXT_PILL_ID);
  if (existingCtxPill) {
    syncTriggerAccessibility(existingCtxPill, 'context', pkg);
    bindTriggerHandlers(existingCtxPill, 'context');
  }

  if (agGlobal.__ag_pill_resize_observer) {
    try {
      agGlobal.__ag_pill_resize_observer.disconnect();
    } catch {}
    agGlobal.__ag_pill_resize_observer = null;
  }
  if (agGlobal.__ag_metrics_ro) {
    try {
      agGlobal.__ag_metrics_ro.disconnect();
    } catch {}
    agGlobal.__ag_metrics_ro = null;
  }
  if (agGlobal.__ag_metrics_dom_observer) {
    try {
      agGlobal.__ag_metrics_dom_observer.disconnect();
    } catch {}
    agGlobal.__ag_metrics_dom_observer = null;
  }

  const ensureFooterTrigger = (
    leftGroup: HTMLElement,
    id: string,
    textId: string,
    kind: TooltipTriggerKind,
    lang: AuraConfig['language'],
    forceLayout: boolean
  ): HTMLElement => {
    let el = document.getElementById(id);
    if (!el) {
      el = createTriggerElement(id, textId, kind, lang);
      leftGroup.appendChild(el);
      return el;
    }
    if (el.dataset?.agBoundLang !== lang) {
      syncTriggerAccessibility(el, kind, lang);
      bindTriggerHandlers(el, kind);
      if (el.dataset) el.dataset.agBoundLang = lang;
    }
    el.setAttribute('data-ag-row-mode', 'middle');
    if (forceLayout || el.parentElement !== leftGroup) {
      if (el.parentElement !== leftGroup) {
        leftGroup.appendChild(el);
      }
    }
    return el;
  };

  const ensureMetricsPill = (forceLayout = false): HTMLElement | null => {
    const cfg = agGlobal.__ag_metrics_config;
    if (!cfg || !cfg.enabled) {
      setPillsDisplay('none');
      hideMetricsTooltipNow();
      return null;
    }

    const box = document.getElementById(cfg.selectors.inputBoxId);
    if (!box) return null;
    const bottomRow = findFooterRow(box);
    const leftGroup = bottomRow?.children[0];
    if (!bottomRow || !(leftGroup instanceof HTMLElement)) return null;

    if (bottomRow.getAttribute('data-ag-row-mode') !== 'middle') {
      bottomRow.setAttribute('data-ag-row-mode', 'middle');
    }

    const metricsPill = ensureFooterTrigger(
      leftGroup,
      METRICS_PILL_ID,
      'ag-live-metrics-text',
      'metrics',
      cfg.language ?? 'default',
      forceLayout
    );
    ensureFooterTrigger(
      leftGroup,
      CONTEXT_PILL_ID,
      'ag-live-context-text',
      'context',
      cfg.language ?? 'default',
      forceLayout
    );
    return metricsPill;
  };

  agGlobal.__ag_ensure_metrics_pill_fn = ensureMetricsPill;

  agGlobal.__ag_render_metrics = (payload: LiveMetricsPayload | null) => {
    try {
      const cfg = agGlobal.__ag_metrics_config;
      if (!cfg?.enabled) return;
      agGlobal.__ag_last_metrics = payload;
      if (payload?.hasData) {
        cacheSessionMetrics(payload);
      }
      renderOverviewContextSection(payload);
      const currentId = extractCascadeId();
      const pill = ensureMetricsPill(false);
      const ctxPill = document.getElementById(CONTEXT_PILL_ID);
      const ttEl = ensureMetricsTooltip();
      if (!pill) return;

      if (!currentId) {
        setPillsDisplay('none');
        pill.removeAttribute('data-ag-state');
        ctxPill?.removeAttribute('data-ag-state');
        cachedTooltipHtml.metrics = '';
        cachedTooltipHtml.context = '';
        hideMetricsTooltipNow();
        return;
      }

      if (!payload || !payload.hasData || payload.cascadeId !== currentId) {
        let changedPending = false;
        const textEl = pill.querySelector('#ag-live-metrics-text');
        if (textEl && textEl.innerHTML !== PENDING_METRICS_HTML) {
          textEl.innerHTML = PENDING_METRICS_HTML;
          changedPending = true;
        }
        const ctxTextEl = ctxPill?.querySelector('#ag-live-context-text');
        if (ctxTextEl && ctxTextEl.innerHTML !== PENDING_CONTEXT_HTML) {
          ctxTextEl.innerHTML = PENDING_CONTEXT_HTML;
          changedPending = true;
        }
        pill.setAttribute('data-ag-state', 'pending');
        if (pill.style.display !== 'inline-flex') {
          pill.style.display = 'inline-flex';
          changedPending = true;
        }
        if (ctxPill) {
          ctxPill.setAttribute('data-ag-state', 'pending');
          if (ctxPill.style.display !== 'inline-flex') {
            ctxPill.style.display = 'inline-flex';
            changedPending = true;
          }
        }
        cachedTooltipHtml.metrics = '';
        cachedTooltipHtml.context = '';
        hideMetricsTooltipNow();
        if (changedPending) {
          ensureMetricsPill(true);
        }
        return;
      }

      pill.setAttribute('data-ag-state', 'ready');
      ctxPill?.setAttribute('data-ag-state', 'ready');

      const textEl = pill.querySelector('#ag-live-metrics-text');
      let changed = false;
      if (textEl && typeof payload.inlineHtml === 'string' && textEl.innerHTML !== payload.inlineHtml) {
        textEl.innerHTML = payload.inlineHtml;
        changed = true;
      }

      const ctxTextEl = ctxPill?.querySelector('#ag-live-context-text');
      if (
        ctxTextEl &&
        typeof payload.contextInlineHtml === 'string' &&
        ctxTextEl.innerHTML !== payload.contextInlineHtml
      ) {
        ctxTextEl.innerHTML = payload.contextInlineHtml;
        changed = true;
      }

      cachedTooltipHtml.metrics = typeof payload.tooltipHtml === 'string' ? payload.tooltipHtml : '';
      cachedTooltipHtml.context =
        typeof payload.contextTooltipHtml === 'string' ? payload.contextTooltipHtml : '';

      if (ttEl && ttEl.getAttribute('data-visible') === '1') {
        const activeHtml = cachedTooltipHtml[activeTooltipKind];
        const activeTrigger = activeTooltipKind === 'context' ? (ctxPill ?? pill) : pill;
        if (!activeHtml) {
          hideMetricsTooltipNow();
        } else {
          if (ttEl.innerHTML !== activeHtml) {
            ttEl.innerHTML = activeHtml;
          }
          positionTriggerTooltip(activeTrigger, ttEl, activeTooltipKind);
        }
      }

      if (pill.style.display !== 'inline-flex') {
        pill.style.display = 'inline-flex';
        changed = true;
      }
      if (ctxPill) {
        const targetCtxDisplay = payload.contextInlineHtml ? 'inline-flex' : 'none';
        if (ctxPill.style.display !== targetCtxDisplay) {
          ctxPill.style.display = targetCtxDisplay;
          changed = true;
        }
      }
      if (changed) {
        ensureMetricsPill(true);
      }
    } catch {
      // Avoid breaking host frame
    }
  };

  const checkRouteAndMountMetrics = (explicitCid?: string) => {
    try {
      if (document.hidden) return;
      const cfg = agGlobal.__ag_metrics_config;
      if (!cfg) return;

      const box = document.getElementById(cfg.selectors.inputBoxId);
      const hasBranchPillInBox = Boolean(box?.querySelector(cfg.selectors.branchPillInBox));
      const isHome =
        !explicitCid &&
        (hasBranchPillInBox ||
          Boolean(document.querySelector(cfg.selectors.homeGreeting)) ||
          window.location.pathname === '/' ||
          !window.location.pathname.startsWith('/c/'));
      const pageType = isHome ? 'home' : 'chat';
      if (document.documentElement.getAttribute('data-ag-page-type') !== pageType) {
        document.documentElement.setAttribute('data-ag-page-type', pageType);
      }

      if (!cfg.enabled) {
        setPillsDisplay('none');
        return;
      }

      const cid = explicitCid || extractCascadeId();
      const modelLabel = extractActiveModelLabel();
      if (!cid) {
        agGlobal.__ag_watched_cascade_id = '';
        agGlobal.__ag_watched_model_label = '';
        setPillsDisplay('none');
        cachedTooltipHtml.metrics = '';
        cachedTooltipHtml.context = '';
        hideMetricsTooltipNow();
        return;
      }

      const cachedForCid =
        sessionMetricsCache.get(cid) ??
        (agGlobal.__ag_last_metrics &&
        agGlobal.__ag_last_metrics.cascadeId === cid &&
        agGlobal.__ag_last_metrics.hasData
          ? agGlobal.__ag_last_metrics
          : null);

      if (cid !== agGlobal.__ag_watched_cascade_id) {
        agGlobal.__ag_watched_cascade_id = cid;
        agGlobal.__ag_watched_model_label = modelLabel;
        agGlobal.__ag_render_metrics?.(cachedForCid ?? { cascadeId: cid, hasData: false });
        try {
          agGlobal.__agRequestMetrics?.(cid);
        } catch {}
        try {
          agGlobal.__ag_on_session_change?.(cid);
        } catch {}
      } else {
        if (modelLabel && modelLabel !== agGlobal.__ag_watched_model_label) {
          agGlobal.__ag_watched_model_label = modelLabel;
          try {
            agGlobal.__agRequestMetrics?.(cid);
          } catch {}
        }
        const pill = ensureMetricsPill(false);
        if (pill && pill.style.display !== 'inline-flex') {
          agGlobal.__ag_render_metrics?.(cachedForCid ?? { cascadeId: cid, hasData: false });
        }
      }
    } catch {
      // Safe no-op on transient DOM states
    }
  };

  if (!agGlobal.__ag_history_hook_installed) {
    agGlobal.__ag_history_hook_installed = true;
    const triggerRouteCheck = () => {
      requestAnimationFrame(() => {
        setTimeout(() => {
          agGlobal.__ag_check_route_fn?.();
        }, 0);
      });
      setTimeout(() => {
        agGlobal.__ag_check_route_fn?.();
      }, 120);
    };

    const wrapHistory = (method: 'pushState' | 'replaceState') => {
      const orig = history[method];
      if (typeof orig !== 'function') return;
      history[method] = function (this: History, ...args: Parameters<History['pushState']>) {
        const ret = orig.apply(this, args);
        triggerRouteCheck();
        return ret;
      };
    };

    wrapHistory('pushState');
    wrapHistory('replaceState');
    window.addEventListener('popstate', triggerRouteCheck);

    const onPotentialNavigation = (e: Event) => {
      const target = e.target as Element | null;
      if (!target) return;

      const targetRow = target.closest?.('[data-testid="conversation-row-sidebar"]') as HTMLElement | null;
      const targetCid = targetRow?.getAttribute?.('data-cascade-id');
      if (targetCid && /^[0-9a-f-]{36}$/i.test(targetCid)) {
        if (targetCid !== agGlobal.__ag_watched_cascade_id) {
          checkRouteAndMountMetrics(targetCid);
        }
        triggerRouteCheck();
        return;
      }

      if (
        target.closest?.(
          '[data-testid="conversation-row-sidebar"], aside, nav, [class*="sidebar"], [class*="conversation"]'
        )
      ) {
        triggerRouteCheck();
      }
    };
    document.addEventListener('pointerdown', (e: Event) => {
      const tt = document.getElementById(TOOLTIP_ID);
      if (!tt || tt.getAttribute('data-visible') !== '1') return;
      const target = e.target as Element | null;
      if (target?.closest?.(`#${TOOLTIP_ID}, #${METRICS_PILL_ID}, #${CONTEXT_PILL_ID}`)) {
        return;
      }
      agGlobal.__ag_hide_metrics_tooltip_fn?.();
    }, true);
    document.addEventListener('click', onPotentialNavigation, { capture: true, passive: true });
    document.addEventListener('keydown', onPotentialNavigation, { capture: true, passive: true });
    document.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        agGlobal.__ag_hide_metrics_tooltip_fn?.(true);
      }
    });
    window.addEventListener('resize', () => agGlobal.__ag_hide_metrics_tooltip_fn?.());
    window.addEventListener('blur', () => agGlobal.__ag_hide_metrics_tooltip_fn?.());

    if (!agGlobal.__ag_sidebar_selection_observer && typeof MutationObserver !== 'undefined' && document.body) {
      try {
        const selObserver = new MutationObserver((mutations) => {
          for (const m of mutations) {
            if (m.type === 'attributes' && m.attributeName === 'data-selected') {
              const el = m.target as HTMLElement;
              if (el?.getAttribute?.('data-selected') === 'true') {
                const newCid = el.getAttribute?.('data-cascade-id');
                if (newCid && /^[0-9a-f-]{36}$/i.test(newCid) && newCid !== agGlobal.__ag_watched_cascade_id) {
                  checkRouteAndMountMetrics(newCid);
                  break;
                }
              }
            }
          }
        });

        const sidebarTarget =
          document.querySelector('aside') ||
          document.querySelector('[class*="sidebar"]') ||
          document.body;

        selObserver.observe(sidebarTarget, {
          subtree: true,
          attributes: true,
          attributeFilter: ['data-selected']
        });
        agGlobal.__ag_sidebar_selection_observer = selObserver;
      } catch {}
    }

    window.addEventListener('focus', () => {
      if (document.hidden) return;
      const cid = extractCascadeId();
      if (cid) {
        try {
          agGlobal.__ag_on_session_change?.(cid);
        } catch {}
      }
      agGlobal.__ag_check_route_fn?.();
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        const cid = extractCascadeId();
        if (cid) {
          try {
            agGlobal.__ag_on_session_change?.(cid);
          } catch {}
        }
        agGlobal.__ag_check_route_fn?.();
      } else {
        agGlobal.__ag_hide_metrics_tooltip_fn?.();
      }
    });
  }

  agGlobal.__ag_check_route_fn = checkRouteAndMountMetrics;

  if (typeof MutationObserver !== 'undefined' && document.body) {
    try {
      let mountRafPending = false;
      const scheduleImmediateMountCheck = () => {
        if (mountRafPending) return;
        mountRafPending = true;
        scheduleNextFrame(() => {
          mountRafPending = false;
          agGlobal.__ag_check_route_fn?.();
        });
      };
      const isOwnNode = (node: Node): boolean => {
        const id = (node as Element | null)?.id;
        return (
          id === METRICS_PILL_ID ||
          id === CONTEXT_PILL_ID ||
          id === TOOLTIP_ID ||
          id === 'ag-overview-context-section'
        );
      };
      const domObserver = new MutationObserver((mutations) => {
        for (let i = 0; i < mutations.length; i++) {
          const m = mutations[i];
          if (m.addedNodes.length === 0 && m.removedNodes.length === 0) continue;
          const target = m.target as Element | null;
          if (
            target?.closest?.(
              `#${METRICS_PILL_ID}, #${CONTEXT_PILL_ID}, #${TOOLTIP_ID}, #ag-overview-context-section, .prose, .markdown, [contenteditable="true"]`
            )
          ) {
            continue;
          }
          const onlyOwnChanges =
            Array.from(m.addedNodes).every(isOwnNode) &&
            Array.from(m.removedNodes).every(isOwnNode);
          if (onlyOwnChanges) continue;
          scheduleImmediateMountCheck();
          return;
        }
      });
      domObserver.observe(document.body, { childList: true, subtree: true });
      agGlobal.__ag_metrics_dom_observer = domObserver;
    } catch {}
  }

  if (agGlobal.__ag_metrics_route_watcher) {
    clearInterval(agGlobal.__ag_metrics_route_watcher);
    agGlobal.__ag_metrics_route_watcher = null;
  }
  agGlobal.__ag_metrics_route_watcher = setInterval(checkRouteAndMountMetrics, 1500);
  checkRouteAndMountMetrics();

  return ensureMetricsPill;
}
