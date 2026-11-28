import { css, html, LitElement } from 'lit';
import { M3eDirectionality } from '@m3e/web/core/bidi';
import { positionAnchor, type AnchorPosition } from '@m3e/web/core/anchoring';

export type AuraTooltipPosition = 'above' | 'below' | 'before' | 'after';
export type ResolvedTooltipSide = 'top' | 'bottom' | 'left' | 'right';

const DEFAULT_SHOW_DELAY_MS = 280;
const DEFAULT_HIDE_DELAY_MS = 160;
const WARM_SWITCH_WINDOW_MS = 280;
const TOUCH_LONG_PRESS_MS = 500;
const TOOLTIP_OFFSET_PX = 8;

const SUPPORTS_POPOVER =
  typeof HTMLElement !== 'undefined' && Object.hasOwn(HTMLElement.prototype, 'popover');

const SUPPORTS_HINT_POPOVER = (() => {
  if (typeof document === 'undefined' || !SUPPORTS_POPOVER) return false;
  const probe = document.createElement('div');
  probe.popover = 'hint';
  return probe.popover === 'hint';
})();

let cachedSupportsDisplayTransition: boolean | undefined;

/**
 * Probes discrete `display` transition support; `CSS.supports('transition-behavior', 'allow-discrete')`
 * returns true in Firefox 129+ even though `display` transitions instantly without `overlay`.
 */
export function canTransitionDisplay(): boolean {
  if (cachedSupportsDisplayTransition !== undefined) return cachedSupportsDisplayTransition;
  if (
    typeof window === 'undefined' ||
    !window.CSS?.supports?.('transition-behavior', 'allow-discrete') ||
    !document.body
  ) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = 'none';
  cachedSupportsDisplayTransition = getComputedStyle(probe).display === 'block';
  probe.remove();
  return cachedSupportsDisplayTransition;
}

export function supportsTopLayerExit(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.CSS?.supports?.('overlay', 'auto')) &&
    canTransitionDisplay()
  );
}

export function normalizeTooltipText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function parseCssDelayMs(raw: string): number | null {
  const value = raw.trim();
  if (!value) return null;
  if (value.endsWith('ms')) {
    const n = parseFloat(value);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  if (value.endsWith('s')) {
    const n = parseFloat(value);
    return Number.isFinite(n) && n >= 0 ? n * 1000 : null;
  }
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function resolveBaseSide(position: AuraTooltipPosition, rtl: boolean): AnchorPosition {
  switch (position) {
    case 'above':
      return 'top';
    case 'before':
      return rtl ? 'right' : 'left';
    case 'after':
      return rtl ? 'left' : 'right';
    case 'below':
    default:
      return 'bottom';
  }
}

function isTooltipPosition(value: string): value is AuraTooltipPosition {
  return value === 'above' || value === 'below' || value === 'before' || value === 'after';
}

function isControlDisabled(el: HTMLElement): boolean {
  if (el.hasAttribute('disabled')) return true;
  const maybeDisabled = el as HTMLElement & { disabled?: boolean };
  return Boolean(maybeDisabled.disabled);
}

function resolveAriaLabelledByText(
  control: HTMLElement,
  root: Document | ShadowRoot,
  ignoredId: string
): string {
  const attr = control.getAttribute('aria-labelledby');
  if (!attr) return '';
  const parts: string[] = [];
  for (const id of attr.split(/\s+/)) {
    if (!id || id === ignoredId) continue;
    const node = root.getElementById(id);
    const txt = node?.textContent ? normalizeTooltipText(node.textContent) : '';
    if (txt) parts.push(txt);
  }
  return parts.join(' ');
}

function extractOwnAccessibleName(
  control: HTMLElement,
  root: Document | ShadowRoot,
  ownedId: string
): string {
  const labelledBy = resolveAriaLabelledByText(control, root, ownedId);
  if (labelledBy) return labelledBy;

  const ariaLabel = control.getAttribute('aria-label');
  if (ariaLabel && normalizeTooltipText(ariaLabel)) {
    return normalizeTooltipText(ariaLabel);
  }

  const text = normalizeTooltipText(control.textContent || '');
  if (text) return text;

  const imgAlt = control.querySelector('img[alt]')?.getAttribute('alt');
  if (imgAlt && normalizeTooltipText(imgAlt)) {
    return normalizeTooltipText(imgAlt);
  }

  const title = control.getAttribute('title');
  return title ? normalizeTooltipText(title) : '';
}

export type AriaWiringMode = 'none' | 'labelledby' | 'describedby';

export function computeAriaWiringMode(ownName: string, tooltipText: string): AriaWiringMode {
  const normTip = normalizeTooltipText(tooltipText);
  if (!normTip) return 'none';
  const normName = normalizeTooltipText(ownName);
  if (!normName) return 'labelledby';
  if (normName.toLowerCase() === normTip.toLowerCase()) return 'none';
  return 'describedby';
}

let nextAriaId = 0;
const openTooltips = new Set<AuraTooltipElement>();
let lastClosedAt = 0;

/**
 * Accessible, hoverable, position-aware tooltip using `popover="hint"` (with manual/fixed fallback),
 * interest-delay warm-up & instant adjacent switching, top-layer discrete transitions, and upfront ARIA deduplication.
 */
export class AuraTooltipElement extends LitElement {
  static properties = {
    for: { type: String, reflect: true },
    position: { type: String, reflect: true },
    showDelay: { type: Number, attribute: 'show-delay' },
    hideDelay: { type: Number, attribute: 'hide-delay' },
    disabled: { type: Boolean, reflect: true },
    noArrow: { type: Boolean, attribute: 'no-arrow', reflect: true },
    side: { type: String, state: true },
    isOpen: { type: Boolean, state: true }
  };

  static styles = css`
    :host {
      display: contents;
    }
    :host([hidden]) {
      display: none;
    }
    .tip {
      --_tip-bg: var(--md-sys-color-inverse-surface, #322f35);
      --_tip-fg: var(--md-sys-color-inverse-on-surface, #f5eff7);
      --_arrow-offset: 50%;
      position: fixed;
      inset: auto;
      margin: 0;
      padding: 6px 11px;
      border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant, #938f99) 24%, transparent);
      border-radius: 9px;
      background: var(--_tip-bg);
      color: var(--_tip-fg);
      font-family: var(--aura-sans, sans-serif);
      font-size: 12px;
      font-weight: 600;
      line-height: 1.35;
      letter-spacing: 0.01em;
      max-width: min(260px, calc(100vw - 24px));
      width: max-content;
      box-sizing: border-box;
      overflow: visible;
      box-shadow:
        0 4px 14px rgba(0, 0, 0, 0.2),
        0 1px 3px rgba(0, 0, 0, 0.12);
      z-index: 9999;
      pointer-events: auto;
      user-select: text;
      display: none;
      opacity: 0;
      transition-property: opacity, transform, display, overlay;
      transition-duration: 150ms;
      transition-timing-function: cubic-bezier(0.2, 0, 0, 1);
      transition-behavior: allow-discrete;
    }
    .tip::backdrop {
      background: transparent;
    }
    @media (prefers-reduced-motion: no-preference) {
      .tip {
        transform: scale(0.94);
      }
    }
    .tip:is(:popover-open, .\:popover-open):where(:not([data-closing])) {
      display: inline-flex;
      align-items: center;
      opacity: 1;
    }
    @media (prefers-reduced-motion: no-preference) {
      .tip:is(:popover-open, .\:popover-open):where(:not([data-closing])) {
        transform: scale(1);
      }
    }
    @starting-style {
      .tip:is(:popover-open, .\:popover-open):where(:not([data-closing])) {
        opacity: 0;
      }
    }
    @media (prefers-reduced-motion: no-preference) {
      @starting-style {
        .tip:is(:popover-open, .\:popover-open):where(:not([data-closing])) {
          transform: scale(0.94);
        }
      }
    }
    @supports not selector(:popover-open) {
      .tip[data-open]:where(:not([data-closing])) {
        display: inline-flex;
        align-items: center;
        opacity: 1;
      }
      @media (prefers-reduced-motion: no-preference) {
        .tip[data-open]:where(:not([data-closing])) {
          transform: scale(1);
        }
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .tip {
        transition-duration: 80ms;
      }
    }
    .tip-content {
      position: relative;
      z-index: 1;
      white-space: normal;
      word-break: normal;
      overflow-wrap: break-word;
      text-align: start;
    }
    .tip-arrow {
      position: absolute;
      width: 8px;
      height: 8px;
      background: var(--_tip-bg);
      transform: rotate(45deg);
      pointer-events: none;
      z-index: 0;
    }
    :host([no-arrow]) .tip-arrow {
      display: none;
    }
    .tip[data-side='top'] .tip-arrow {
      bottom: -4px;
      left: var(--_arrow-offset, 50%);
      margin-left: -4px;
      border-right: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant, #938f99) 24%, transparent);
      border-bottom: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant, #938f99) 24%, transparent);
    }
    .tip[data-side='bottom'] .tip-arrow {
      top: -4px;
      left: var(--_arrow-offset, 50%);
      margin-left: -4px;
      border-left: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant, #938f99) 24%, transparent);
      border-top: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant, #938f99) 24%, transparent);
    }
    .tip[data-side='left'] .tip-arrow {
      right: -4px;
      top: var(--_arrow-offset, 50%);
      margin-top: -4px;
      border-top: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant, #938f99) 24%, transparent);
      border-right: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant, #938f99) 24%, transparent);
    }
    .tip[data-side='right'] .tip-arrow {
      left: -4px;
      top: var(--_arrow-offset, 50%);
      margin-top: -4px;
      border-bottom: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant, #938f99) 24%, transparent);
      border-left: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant, #938f99) 24%, transparent);
    }
    @media (forced-colors: active) {
      .tip {
        background: Canvas;
        color: CanvasText;
        border: 1px solid CanvasText;
      }
      .tip-arrow {
        background: Canvas;
        border-color: CanvasText;
      }
    }
  `;

  declare for: string;
  declare position: AuraTooltipPosition;
  declare showDelay: number | undefined;
  declare hideDelay: number | undefined;
  declare disabled: boolean;
  declare noArrow: boolean;
  declare side: ResolvedTooltipSide;
  declare isOpen: boolean;

  private control: HTMLElement | null = null;
  private controlRoot: Document | ShadowRoot | null = null;
  private ownedAriaEl: HTMLElement | null = null;
  private ownedAriaId = `aura-tip-aria-${++nextAriaId}`;
  private ownedAriaAttr: 'aria-labelledby' | 'aria-describedby' | null = null;

  private showTimer: ReturnType<typeof setTimeout> | null = null;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private touchTimer: ReturnType<typeof setTimeout> | null = null;
  private anchorCleanup: (() => void) | null = null;

  private pointerOverControl = false;
  private pointerOverTooltip = false;
  private focusActive = false;
  private suppressFocusUntil = 0;
  private closeGeneration = 0;
  private openGeneration = 0;

  private readonly onControlPointerEnter = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return;
    this.pointerOverControl = true;
    this.scheduleShow();
  };

  private readonly onControlPointerLeave = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return;
    this.pointerOverControl = false;
    this.scheduleHide();
  };

  private readonly onControlPointerDown = (e: PointerEvent) => {
    if (e.pointerType === 'touch') {
      this.clearTouchTimer();
      this.touchTimer = setTimeout(() => {
        this.touchTimer = null;
        void this.show();
      }, TOUCH_LONG_PRESS_MS);
      return;
    }
    this.suppressFocusUntil = Date.now() + 300;
    this.pointerOverControl = false;
    this.pointerOverTooltip = false;
    this.focusActive = false;
    void this.hide(true);
  };

  private readonly onControlPointerEnd = (e: PointerEvent) => {
    if (e.pointerType !== 'touch') return;
    this.clearTouchTimer();
    if (this.isOpen) {
      this.scheduleHide(1200);
    }
  };

  private readonly onControlFocusIn = (e: FocusEvent) => {
    if (Date.now() < this.suppressFocusUntil) return;
    const pathTarget = e.composedPath()[0];
    const target = pathTarget instanceof Element ? pathTarget : this.control;
    if (!target) return;
    const isKeyboard =
      target.matches(':focus-visible') || Boolean(this.control?.matches(':focus-visible'));
    if (!isKeyboard) return;
    this.focusActive = true;
    this.scheduleShow();
  };

  private readonly onControlFocusOut = () => {
    this.focusActive = false;
    this.scheduleHide();
  };

  private readonly onControlClick = () => {
    this.suppressFocusUntil = Date.now() + 300;
    this.pointerOverControl = false;
    this.pointerOverTooltip = false;
    this.focusActive = false;
    void this.hide(true);
  };

  private readonly onTooltipPointerEnter = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return;
    this.pointerOverTooltip = true;
    this.clearHideTimer();
  };

  private readonly onTooltipPointerLeave = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return;
    this.pointerOverTooltip = false;
    this.scheduleHide();
  };

  private readonly onDocumentKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      this.pointerOverControl = false;
      this.pointerOverTooltip = false;
      this.focusActive = false;
      void this.hide(true);
    }
  };

  private readonly onDocumentPointerDown = (e: PointerEvent) => {
    if (!this.isOpen) return;
    const path = e.composedPath();
    if (this.control && path.includes(this.control)) return;
    if (this.surface && path.includes(this.surface)) return;
    this.pointerOverControl = false;
    this.pointerOverTooltip = false;
    this.focusActive = false;
    void this.hide(true);
  };

  private readonly onNativeToggle = (e: Event) => {
    const toggle = e as ToggleEvent;
    if (toggle.newState === 'closed') {
      this.cleanupAfterClose();
    }
  };

  constructor() {
    super();
    this.for = '';
    this.position = 'below';
    this.disabled = false;
    this.noArrow = false;
    this.side = 'bottom';
    this.isOpen = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.ariaHidden = 'true';
    this.attachByFor();
  }

  firstUpdated(): void {
    this.attachByFor();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.detachControl();
    this.clearAllTimers();
    this.cleanupAfterClose();
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('position') && !isTooltipPosition(this.position)) {
      this.position = 'below';
    }
  }

  protected updated(changed: Map<string, unknown>): void {
    if (changed.has('for')) {
      this.attachByFor();
    }
    if (changed.has('disabled') && this.disabled) {
      void this.hide(true);
    }
    if (changed.has('position') && this.isOpen) {
      void this.reposition();
    }
  }

  private get surface(): HTMLElement | null {
    return this.renderRoot.querySelector('.tip') as HTMLElement | null;
  }

  private resolveShowDelay(): number {
    if (typeof this.showDelay === 'number' && Number.isFinite(this.showDelay)) {
      return Math.max(0, this.showDelay);
    }
    if (openTooltips.size > 0 || Date.now() - lastClosedAt < WARM_SWITCH_WINDOW_MS) {
      return 0;
    }
    if (this.control) {
      const cssDelay = parseCssDelayMs(
        getComputedStyle(this.control).getPropertyValue('--interest-delay-start')
      );
      if (cssDelay !== null) return cssDelay;
    }
    return DEFAULT_SHOW_DELAY_MS;
  }

  private resolveHideDelay(): number {
    if (typeof this.hideDelay === 'number' && Number.isFinite(this.hideDelay)) {
      return Math.max(0, this.hideDelay);
    }
    if (this.control) {
      const cssDelay = parseCssDelayMs(
        getComputedStyle(this.control).getPropertyValue('--interest-delay-end')
      );
      if (cssDelay !== null) return cssDelay;
    }
    return DEFAULT_HIDE_DELAY_MS;
  }

  private attachByFor(): void {
    const root = this.getRootNode();
    if (!(root instanceof Document || root instanceof ShadowRoot)) return;
    const target = this.for ? root.getElementById(this.for) : null;
    if (target === this.control) {
      this.syncAccessibleRelations();
      return;
    }
    this.detachControl();
    if (!target) return;

    this.control = target;
    this.controlRoot = root;
    target.addEventListener('pointerenter', this.onControlPointerEnter);
    target.addEventListener('pointerleave', this.onControlPointerLeave);
    target.addEventListener('pointerdown', this.onControlPointerDown);
    target.addEventListener('pointerup', this.onControlPointerEnd);
    target.addEventListener('pointercancel', this.onControlPointerEnd);
    target.addEventListener('focusin', this.onControlFocusIn);
    target.addEventListener('focusout', this.onControlFocusOut);
    target.addEventListener('click', this.onControlClick);
    this.syncAccessibleRelations();
  }

  private detachControl(): void {
    if (this.control) {
      this.control.removeEventListener('pointerenter', this.onControlPointerEnter);
      this.control.removeEventListener('pointerleave', this.onControlPointerLeave);
      this.control.removeEventListener('pointerdown', this.onControlPointerDown);
      this.control.removeEventListener('pointerup', this.onControlPointerEnd);
      this.control.removeEventListener('pointercancel', this.onControlPointerEnd);
      this.control.removeEventListener('focusin', this.onControlFocusIn);
      this.control.removeEventListener('focusout', this.onControlFocusOut);
      this.control.removeEventListener('click', this.onControlClick);
    }
    this.clearOwnedAria();
    this.control = null;
    this.controlRoot = null;
    this.pointerOverControl = false;
    this.focusActive = false;
  }

  private clearOwnedAria(): void {
    if (this.control && this.ownedAriaAttr) {
      if (this.control.getAttribute(this.ownedAriaAttr) === this.ownedAriaId) {
        this.control.removeAttribute(this.ownedAriaAttr);
      }
    }
    this.ownedAriaAttr = null;
    if (this.ownedAriaEl) {
      this.ownedAriaEl.remove();
      this.ownedAriaEl = null;
    }
  }

  private syncAccessibleRelations(): void {
    const control = this.control;
    const root = this.controlRoot;
    if (!control || !root) return;

    const tipText = normalizeTooltipText(this.textContent || '');
    const ownName = extractOwnAccessibleName(control, root, this.ownedAriaId);
    const mode = computeAriaWiringMode(ownName, tipText);

    if (mode === 'none') {
      this.clearOwnedAria();
      return;
    }

    if (mode === 'labelledby' && control.hasAttribute('aria-labelledby')) {
      this.clearOwnedAria();
      return;
    }
    if (mode === 'describedby' && control.hasAttribute('aria-describedby') && this.ownedAriaAttr !== 'aria-describedby') {
      this.clearOwnedAria();
      return;
    }

    const hostContainer = root instanceof ShadowRoot ? root : document.body;
    if (!hostContainer) return;

    if (!this.ownedAriaEl) {
      const span = document.createElement('span');
      span.id = this.ownedAriaId;
      span.hidden = true;
      hostContainer.appendChild(span);
      this.ownedAriaEl = span;
    }

    if (mode === 'describedby') {
      this.ownedAriaEl.setAttribute('role', 'tooltip');
    } else {
      this.ownedAriaEl.removeAttribute('role');
    }
    this.ownedAriaEl.textContent = tipText;

    const targetAttr = mode === 'labelledby' ? 'aria-labelledby' : 'aria-describedby';
    if (this.ownedAriaAttr && this.ownedAriaAttr !== targetAttr) {
      if (control.getAttribute(this.ownedAriaAttr) === this.ownedAriaId) {
        control.removeAttribute(this.ownedAriaAttr);
      }
    }
    control.setAttribute(targetAttr, this.ownedAriaId);
    this.ownedAriaAttr = targetAttr;
  }

  private clearShowTimer(): void {
    if (this.showTimer !== null) {
      clearTimeout(this.showTimer);
      this.showTimer = null;
    }
  }

  private clearHideTimer(): void {
    if (this.hideTimer !== null) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  }

  private clearTouchTimer(): void {
    if (this.touchTimer !== null) {
      clearTimeout(this.touchTimer);
      this.touchTimer = null;
    }
  }

  private clearAllTimers(): void {
    this.clearShowTimer();
    this.clearHideTimer();
    this.clearTouchTimer();
  }

  private scheduleShow(): void {
    this.clearHideTimer();
    if (this.disabled || !this.control || isControlDisabled(this.control)) return;
    if (this.isOpen) {
      this.surface?.removeAttribute('data-closing');
      return;
    }
    this.clearShowTimer();
    const delay = this.resolveShowDelay();
    if (delay <= 0) {
      void this.show();
    } else {
      this.showTimer = setTimeout(() => {
        this.showTimer = null;
        if (this.pointerOverControl || this.focusActive) {
          void this.show();
        }
      }, delay);
    }
  }

  private scheduleHide(overrideDelayMs?: number): void {
    this.clearShowTimer();
    if (this.pointerOverControl || this.pointerOverTooltip || this.focusActive) return;
    if (!this.isOpen) return;
    this.clearHideTimer();
    const delay = overrideDelayMs ?? this.resolveHideDelay();
    if (delay <= 0) {
      void this.hide();
    } else {
      this.hideTimer = setTimeout(() => {
        this.hideTimer = null;
        if (!this.pointerOverControl && !this.pointerOverTooltip && !this.focusActive) {
          void this.hide();
        }
      }, delay);
    }
  }

  async show(): Promise<void> {
    if (this.disabled || !this.control || isControlDisabled(this.control)) return;
    const tipText = normalizeTooltipText(this.textContent || '');
    if (!tipText) return;

    const surface = this.surface;
    if (!surface) return;

    const openGen = ++this.openGeneration;
    this.closeGeneration++;
    surface.removeAttribute('data-closing');
    this.syncAccessibleRelations();

    // Hide other active tooltips cleanly (also enforces hint mutual exclusion on Safari's manual fallback)
    for (const other of Array.from(openTooltips)) {
      if (other !== this) {
        void other.hide(true);
      }
    }

    if (!SUPPORTS_POPOVER) {
      surface.setAttribute('data-open', '');
    } else {
      try {
        if (!surface.matches(':popover-open')) {
          surface.showPopover();
        }
      } catch {
        surface.setAttribute('data-open', '');
      }
    }

    this.isOpen = true;
    openTooltips.add(this);
    document.addEventListener('keydown', this.onDocumentKeyDown, true);
    if (!SUPPORTS_HINT_POPOVER) {
      document.addEventListener('pointerdown', this.onDocumentPointerDown, true);
    }

    await this.reposition(openGen);
  }

  private async reposition(expectedGen?: number): Promise<void> {
    const surface = this.surface;
    const control = this.control;
    if (!surface || !control || !this.isOpen) return;
    if (expectedGen !== undefined && expectedGen !== this.openGeneration) return;

    this.anchorCleanup?.();
    this.anchorCleanup = null;

    const baseAnchorPos = resolveBaseSide(this.position, M3eDirectionality.current === 'rtl');
    const cleanup = await positionAnchor(
      surface,
      control,
      {
        position: baseAnchorPos,
        inline: true,
        flip: true,
        shift: 'main',
        offset: TOOLTIP_OFFSET_PX
      },
      (x, y, resolved) => {
        if (!this.isOpen || (expectedGen !== undefined && expectedGen !== this.openGeneration)) return;
        const side = resolved.split('-')[0] as ResolvedTooltipSide;
        surface.style.left = `${Math.round(x)}px`;
        surface.style.top = `${Math.round(y)}px`;
        this.side = side;
        surface.setAttribute('data-side', side);
        this.updateArrowOffset(surface, control, x, y, side);
      }
    );
    if (!this.isOpen || (expectedGen !== undefined && expectedGen !== this.openGeneration)) {
      cleanup();
      return;
    }
    this.anchorCleanup = cleanup;
  }

  private updateArrowOffset(
    surface: HTMLElement,
    control: HTMLElement,
    x: number,
    y: number,
    side: ResolvedTooltipSide
  ): void {
    const cRect = control.getBoundingClientRect();
    const sWidth = surface.offsetWidth || 80;
    const sHeight = surface.offsetHeight || 28;
    const pad = 10;

    if (side === 'top' || side === 'bottom') {
      const center = cRect.left + cRect.width / 2 - x;
      const clamped = Math.max(pad, Math.min(sWidth - pad, center));
      surface.style.setProperty('--_arrow-offset', `${Math.round(clamped)}px`);
    } else {
      const center = cRect.top + cRect.height / 2 - y;
      const clamped = Math.max(pad, Math.min(sHeight - pad, center));
      surface.style.setProperty('--_arrow-offset', `${Math.round(clamped)}px`);
    }
  }

  async hide(immediate = false): Promise<void> {
    this.clearAllTimers();
    this.openGeneration++;
    const surface = this.surface;
    if (!surface || !this.isOpen) {
      this.cleanupAfterClose();
      return;
    }

    const gen = ++this.closeGeneration;
    if (!immediate && !supportsTopLayerExit()) {
      surface.setAttribute('data-closing', '');
      const animations = surface.getAnimations({ subtree: true });
      if (animations.length > 0) {
        await Promise.race([
          Promise.allSettled(animations.map((a) => a.finished)),
          new Promise((r) => setTimeout(r, 220))
        ]);
      }
      if (gen !== this.closeGeneration) return;
    }

    if (SUPPORTS_POPOVER) {
      try {
        if (surface.matches(':popover-open')) {
          surface.hidePopover();
        }
      } catch {
        // Ignore if already closed or unsupported
      }
    }
    this.cleanupAfterClose();
  }

  private cleanupAfterClose(): void {
    if (this.isOpen) {
      lastClosedAt = Date.now();
    }
    this.isOpen = false;
    openTooltips.delete(this);
    this.anchorCleanup?.();
    this.anchorCleanup = null;
    const surface = this.surface;
    surface?.removeAttribute('data-closing');
    surface?.removeAttribute('data-open');
    document.removeEventListener('keydown', this.onDocumentKeyDown, true);
    document.removeEventListener('pointerdown', this.onDocumentPointerDown, true);
  }

  private onSlotChange(): void {
    this.syncAccessibleRelations();
    if (this.isOpen) {
      void this.reposition();
    }
  }

  render() {
    return html`
      <div
        class="tip"
        popover="${SUPPORTS_HINT_POPOVER ? 'hint' : 'manual'}"
        role="tooltip"
        data-side="${this.side}"
        @pointerenter=${this.onTooltipPointerEnter}
        @pointerleave=${this.onTooltipPointerLeave}
        @toggle=${this.onNativeToggle}
      >
        <span class="tip-arrow" aria-hidden="true"></span>
        <span class="tip-content">
          <slot @slotchange=${this.onSlotChange}></slot>
        </span>
      </div>
    `;
  }
}

if (!customElements.get('aura-tooltip')) {
  customElements.define('aura-tooltip', AuraTooltipElement);
}

export { SUPPORTS_HINT_POPOVER, SUPPORTS_POPOVER };
