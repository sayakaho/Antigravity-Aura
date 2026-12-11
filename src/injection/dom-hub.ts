import { agGlobal } from './types';

export interface Disconnectable {
  disconnect: () => void;
}

export interface RafScheduler {
  schedule: () => void;
  cancel: () => void;
  isPending: () => boolean;
}

export function createRafScheduler(fn: () => void, fallbackMs?: number): RafScheduler {
  let pending = false;
  let rafId: number | null = null;
  let timerId: ReturnType<typeof setTimeout> | null = null;

  const clearHandles = () => {
    if (rafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      rafId = null;
    }
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
  };

  const flush = () => {
    if (!pending) return;
    pending = false;
    clearHandles();
    fn();
  };

  return {
    schedule() {
      if (pending) return;
      pending = true;
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(flush);
        if (typeof fallbackMs === 'number' && fallbackMs > 0) {
          timerId = setTimeout(flush, fallbackMs);
        }
      } else {
        timerId = setTimeout(flush, fallbackMs ?? 16);
      }
    },
    cancel() {
      pending = false;
      clearHandles();
    },
    isPending() {
      return pending;
    }
  };
}

const AURA_OWN_IDS = new Set([
  'ag-live-metrics-pill',
  'ag-live-context-pill',
  'ag-context-pending-pill',
  'ag-native-context-pct',
  'ag-native-context-panel',
  'ag-live-metrics-tooltip',
  'ag-overview-context-section',
  'ag-overview-workspace-section',
  'ag-overview-ws-menu',
  'ag-floating-menu-backdrop',
  'ag-titlebar-quick-actions',
  'ag-titlebar-more-toolbar-section',
  'ag-titlebar-plugins-popover',
  'ag-titlebar-live-region',
  'ag-cc-mention-popover',
  'ag-gaccount-popover',
  'ag-sidebar-account-btn'
]);

const AURA_OWN_SELECTOR = [
  '#ag-live-metrics-pill',
  '#ag-context-pending-pill',
  '#ag-native-context-pct',
  '#ag-native-context-panel',
  '#ag-live-metrics-tooltip',
  '#ag-overview-context-section',
  '#ag-overview-workspace-section',
  '#ag-overview-ws-menu',
  '#ag-floating-menu-backdrop',
  '#ag-titlebar-quick-actions',
  '#ag-titlebar-more-toolbar-section',
  '#ag-titlebar-plugins-popover',
  '#ag-titlebar-live-region',
  '#ag-cc-mention-popover',
  '.ag-cc-embedded-panel',
  '[data-ag-cc-browse]',
  '[data-ag-cc-footer-hint]',
  '[data-ag-cc-msg-pill]',
  '#ag-gaccount-popover',
  '#ag-sidebar-account-btn'
].join(', ');

export function isAuraOwnNode(node: Node | null | undefined): boolean {
  if (!node) return false;
  if (node.nodeType === 1) {
    const el = node as Element;
    if (el.id && AURA_OWN_IDS.has(el.id)) return true;
    return Boolean(el.closest?.(AURA_OWN_SELECTOR));
  }
  const parent = (node as ChildNode).parentElement;
  return Boolean(parent?.closest?.(AURA_OWN_SELECTOR));
}

export interface BodyMutationSubscriptionOptions {
  childList?: boolean;
  characterData?: boolean;
  attributes?: boolean;
  attributeFilter?: readonly string[];
  /** Default true: drops records originating solely inside Aura-injected containers. */
  filterOwn?: boolean;
  /** Default false: drops mutations inside prose/markdown/contenteditable text streams. */
  ignoreProse?: boolean;
}

export type BodyMutationCallback = (mutations: MutationRecord[]) => void;

interface HubSubscriber {
  cb: BodyMutationCallback;
  childList: boolean;
  characterData: boolean;
  attributes: boolean;
  attributeFilter: Set<string> | null;
  filterOwn: boolean;
  ignoreProse: boolean;
}

const PROSE_SELECTOR = '.prose, .markdown, [contenteditable="true"]';

const subscribers = new Set<HubSubscriber>();
let sharedObserver: MutationObserver | null = null;
let observedBody: Node | null = null;
let activeConfigKey = '';

function isOnlyOwnChildListMutation(m: MutationRecord): boolean {
  if (m.type !== 'childList') return false;
  if (m.addedNodes.length === 0 && m.removedNodes.length === 0) return true;
  for (let i = 0; i < m.addedNodes.length; i++) {
    if (!isAuraOwnNode(m.addedNodes[i])) return false;
  }
  for (let i = 0; i < m.removedNodes.length; i++) {
    if (!isAuraOwnNode(m.removedNodes[i])) return false;
  }
  return true;
}

function dispatchHubMutations(mutations: MutationRecord[]): void {
  if (subscribers.size === 0 || mutations.length === 0) return;

  const meta = mutations.map((m) => {
    const targetEl =
      m.target.nodeType === 1
        ? (m.target as Element)
        : (m.target as ChildNode).parentElement;
    const isOwn = isAuraOwnNode(targetEl) || isOnlyOwnChildListMutation(m);
    const isProse = Boolean(targetEl?.closest?.(PROSE_SELECTOR));
    return { m, isOwn, isProse };
  });

  for (const sub of Array.from(subscribers)) {
    let batch: MutationRecord[] | null = null;
    for (let i = 0; i < meta.length; i++) {
      const { m, isOwn, isProse } = meta[i];
      if (sub.filterOwn && isOwn) continue;
      if (sub.ignoreProse && isProse) continue;
      if (m.type === 'childList') {
        if (!sub.childList) continue;
      } else if (m.type === 'characterData') {
        if (!sub.characterData) continue;
      } else if (m.type === 'attributes') {
        if (!sub.attributes) continue;
        if (sub.attributeFilter && m.attributeName && !sub.attributeFilter.has(m.attributeName)) {
          continue;
        }
      } else {
        continue;
      }
      if (!batch) batch = [];
      batch.push(m);
    }
    if (batch && batch.length > 0) {
      try {
        sub.cb(batch);
      } catch {}
    }
  }
}

function syncSharedObserver(): void {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
  const target = document.body || document.documentElement;

  if (subscribers.size === 0 || !target) {
    if (sharedObserver) {
      try {
        sharedObserver.disconnect();
      } catch {}
      sharedObserver = null;
    }
    observedBody = null;
    activeConfigKey = '';
    return;
  }

  let needChildList = false;
  let needCharData = false;
  let needAttrs = false;
  let allAttrs = false;
  const attrSet = new Set<string>();

  for (const sub of subscribers) {
    if (sub.childList) needChildList = true;
    if (sub.characterData) needCharData = true;
    if (sub.attributes) {
      needAttrs = true;
      if (!sub.attributeFilter) {
        allAttrs = true;
      } else {
        for (const a of sub.attributeFilter) attrSet.add(a);
      }
    }
  }

  const sortedAttrs = !allAttrs && needAttrs ? Array.from(attrSet).sort() : [];
  const nextKey = `${needChildList ? 1 : 0}|${needCharData ? 1 : 0}|${needAttrs ? 1 : 0}|${allAttrs ? '*' : sortedAttrs.join(',')}`;

  if (sharedObserver && observedBody === target && activeConfigKey === nextKey) {
    return;
  }

  if (sharedObserver) {
    try {
      sharedObserver.disconnect();
    } catch {}
  }

  const init: MutationObserverInit = { subtree: true };
  if (needChildList) init.childList = true;
  if (needCharData) init.characterData = true;
  if (needAttrs) {
    init.attributes = true;
    if (!allAttrs && sortedAttrs.length > 0) {
      init.attributeFilter = sortedAttrs;
    }
  }

  try {
    sharedObserver = new MutationObserver(dispatchHubMutations);
    sharedObserver.observe(target, init);
    observedBody = target;
    activeConfigKey = nextKey;
  } catch {
    sharedObserver = null;
    observedBody = null;
    activeConfigKey = '';
  }
}

export function subscribeBodyMutations(
  cb: BodyMutationCallback,
  opts: BodyMutationSubscriptionOptions = {}
): Disconnectable {
  const sub: HubSubscriber = {
    cb,
    childList: opts.childList ?? true,
    characterData: opts.characterData ?? false,
    attributes: opts.attributes ?? false,
    attributeFilter: opts.attributeFilter ? new Set(opts.attributeFilter) : null,
    filterOwn: opts.filterOwn ?? true,
    ignoreProse: opts.ignoreProse ?? false
  };

  subscribers.add(sub);
  syncSharedObserver();

  let active = true;
  return {
    disconnect() {
      if (!active) return;
      active = false;
      subscribers.delete(sub);
      syncSharedObserver();
    }
  };
}

function getCleanupRegistry(): Map<string, () => void> {
  if (!agGlobal.__ag_cleanup_registry) {
    agGlobal.__ag_cleanup_registry = new Map<string, () => void>();
  }
  return agGlobal.__ag_cleanup_registry;
}

export function registerCleanup(key: string, fn: () => void): void {
  getCleanupRegistry().set(key, fn);
}

export function unregisterCleanup(key: string): void {
  getCleanupRegistry().delete(key);
}

export function runAllCleanups(): void {
  const registry = getCleanupRegistry();
  const entries = Array.from(registry.values());
  registry.clear();
  for (const fn of entries) {
    try {
      fn();
    } catch {}
  }
  subscribers.clear();
  syncSharedObserver();
}

export interface AnchoredSurfaceOptions {
  align?: 'start' | 'end' | 'match-width';
  preferredPlacement?: 'bottom' | 'top';
  gap?: number;
  margin?: number;
  minWidth?: number;
  maxWidth?: number;
  fallbackWidth?: number;
  fallbackHeight?: number;
  useBottomAnchor?: boolean;
  maxHeightBounds?: { min: number; max: number };
  flipThreshold?: number;
}

export interface AnchoredSurfaceResult {
  left: number;
  top: number;
  placement: 'top' | 'bottom';
  maxHeight?: number;
}

export function positionAnchoredSurface(
  surface: HTMLElement,
  anchor: HTMLElement,
  opts: AnchoredSurfaceOptions = {}
): AnchoredSurfaceResult | null {
  const anchorRect = anchor.getBoundingClientRect?.();
  if (!anchorRect) return null;

  const vw = window.innerWidth || 800;
  const vh = window.innerHeight || 600;
  const gap = opts.gap ?? 6;
  const margin = opts.margin ?? 8;
  const align = opts.align ?? 'start';
  const preferred = opts.preferredPlacement ?? 'bottom';

  if (align === 'match-width') {
    const minW = opts.minWidth ?? 180;
    const maxW = opts.maxWidth ?? vw - margin * 2;
    const targetW = Math.min(maxW, Math.max(minW, Math.round(anchorRect.width)));
    surface.style.width = `${targetW}px`;
  } else {
    if (opts.minWidth !== undefined) surface.style.minWidth = `${opts.minWidth}px`;
    if (opts.maxWidth !== undefined) surface.style.maxWidth = `${opts.maxWidth}px`;
  }

  const surfRect = surface.getBoundingClientRect?.();
  const measuredW = surfRect?.width || surface.offsetWidth || opts.fallbackWidth || opts.minWidth || 240;
  const width =
    align === 'match-width'
      ? Math.min(opts.maxWidth ?? vw - margin * 2, Math.max(opts.minWidth ?? 180, Math.round(anchorRect.width)))
      : opts.maxWidth !== undefined
        ? Math.min(opts.maxWidth, Math.max(opts.minWidth ?? 0, measuredW))
        : measuredW;
  const height = surfRect?.height || surface.offsetHeight || opts.fallbackHeight || 160;

  let left = align === 'end' ? anchorRect.right - width : anchorRect.left;
  left = Math.max(margin, Math.min(left, vw - width - margin));

  const spaceBelow = vh - anchorRect.bottom - gap - margin;
  const spaceAbove = anchorRect.top - gap - margin;

  let placement: 'top' | 'bottom' = preferred;
  if (preferred === 'bottom') {
    if (height > spaceBelow && spaceAbove > spaceBelow) {
      placement = 'top';
    }
  } else {
    const minAbove = opts.flipThreshold ?? height;
    if (spaceAbove < minAbove && spaceBelow > spaceAbove) {
      placement = 'bottom';
    }
  }

  let top: number;
  let maxHeight: number | undefined;
  surface.style.left = `${Math.round(left)}px`;

  if (placement === 'top' && opts.useBottomAnchor) {
    top = Math.max(margin, anchorRect.top - gap - height);
    surface.style.top = 'auto';
    surface.style.bottom = `${Math.max(margin, Math.round(vh - anchorRect.top + gap))}px`;
    if (opts.maxHeightBounds) {
      maxHeight = Math.max(opts.maxHeightBounds.min, Math.min(opts.maxHeightBounds.max, Math.round(spaceAbove)));
      surface.style.maxHeight = `${maxHeight}px`;
    }
  } else if (placement === 'top') {
    top = Math.max(margin, anchorRect.top - gap - height);
    surface.style.top = `${Math.round(top)}px`;
    surface.style.bottom = 'auto';
    if (opts.maxHeightBounds) {
      maxHeight = Math.max(opts.maxHeightBounds.min, Math.min(opts.maxHeightBounds.max, Math.round(spaceAbove)));
      surface.style.maxHeight = `${maxHeight}px`;
    }
  } else {
    top = anchorRect.bottom + gap;
    if (!opts.maxHeightBounds && top + height > vh - margin) {
      top = Math.max(margin, vh - height - margin);
    }
    surface.style.top = `${Math.round(top)}px`;
    surface.style.bottom = 'auto';
    if (opts.maxHeightBounds) {
      maxHeight = Math.max(opts.maxHeightBounds.min, Math.min(opts.maxHeightBounds.max, Math.round(spaceBelow)));
      surface.style.maxHeight = `${maxHeight}px`;
    }
  }

  return { left: Math.round(left), top: Math.round(top), placement, maxHeight };
}
