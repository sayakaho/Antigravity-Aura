import { css, html, LitElement } from 'lit';
import { M3eDirectionality } from '@m3e/web/core/bidi';
import { positionAnchor, type AnchorPosition } from '@m3e/web/core/anchoring';
import {
  SUPPORTS_HINT_POPOVER,
  SUPPORTS_POPOVER,
  canTransitionDisplay,
  closePopoverSurface,
  openPopoverSurface,
  supportsTopLayerExit,
  waitExitTransition
} from './popover-core';

export { SUPPORTS_HINT_POPOVER, SUPPORTS_POPOVER, canTransitionDisplay, supportsTopLayerExit };

export type AuraTooltipPosition = 'above' | 'below' | 'before' | 'after';
export type ResolvedTooltipSide = 'top' | 'bottom' | 'left' | 'right';
export type AriaWiringMode = 'none' | 'labelledby' | 'describedby';

const DEFAULT_SHOW_DELAY_MS = 280;
const DEFAULT_HIDE_DELAY_MS = 160;
const WARM_SWITCH_WINDOW_MS = 280;
const TOUCH_LONG_PRESS_MS = 500;
const TOOLTIP_OFFSET_PX = 8;

export function normalizeTooltipText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function normalizePosition(value: string): AuraTooltipPosition {
  if (value === 'above' || value === 'top') return 'above';
  if (value === 'before' || value === 'left') return 'before';
  if (value === 'after' || value === 'right') return 'after';
  return 'below';
}

function resolveBaseSide(position: AuraTooltipPosition, rtl: boolean): AnchorPosition {
  switch (position) {
    case 'above':
      return 'top';
    case 'before':
      return rtl ? 'right' : 'left';
    case 'after':
      return rtl ? 'left' : 'right';
    default:
      return 'bottom';
  }
}

function isControlDisabled(el: HTMLElement): boolean {
  return el.hasAttribute('disabled') || Boolean((el as HTMLElement & { disabled?: boolean }).disabled);
}

function extractOwnAccessibleName(
  control: HTMLElement,
  root: Document | ShadowRoot,
  ownedId: string
): string {
  const labelledByAttr = control.getAttribute('aria-labelledby');
  if (labelledByAttr) {
    const parts = labelledByAttr
      .split(/\s+/)
      .filter((id) => id && id !== ownedId)
      .map((id) => normalizeTooltipText(root.getElementById(id)?.textContent || ''))
      .filter(Boolean);
    if (parts.length > 0) return parts.join(' ');
  }
  const candidate =
    control.getAttribute('aria-label') ||
    control.textContent ||
    control.querySelector('img[alt]')?.getAttribute('alt') ||
    control.getAttribute('title') ||
    '';
  return normalizeTooltipText(candidate);
}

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
      --_tip-border: color-mix(in srgb, var(--md-sys-color-outline-variant, #938f99) 24%, transparent);
      --_arrow-offset: 50%;
      position: fixed;
      inset: auto;
      margin: 0;
      padding: 6px 11px;
      border: 1px solid var(--_tip-border);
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
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.2), 0 1px 3px rgba(0, 0, 0, 0.12);
      z-index: 9999;
      pointer-events: auto;
      user-select: text;
      display: none;
      opacity: 0;
      transition: opacity 150ms cubic-bezier(0.2, 0, 0, 1),
        transform 150ms cubic-bezier(0.2, 0, 0, 1),
        display 150ms allow-discrete,
        overlay 150ms allow-discrete;
    }
    .tip::backdrop {
      background: transparent;
    }
    @media (prefers-reduced-motion: no-preference) {
      .tip {
        transform: scale(0.94);
      }
      .tip:is(:popover-open, .\:popover-open):where(:not([data-closing])) {
        transform: scale(1);
      }
      @starting-style {
        .tip:is(:popover-open, .\:popover-open):where(:not([data-closing])) {
          transform: scale(0.94);
        }
      }
    }
    .tip:is(:popover-open, .\:popover-open):where(:not([data-closing])) {
      display: inline-flex;
      align-items: center;
      opacity: 1;
    }
    @starting-style {
      .tip:is(:popover-open, .\:popover-open):where(:not([data-closing])) {
        opacity: 0;
      }
    }
    @supports not selector(:popover-open) {
      .tip[data-open]:where(:not([data-closing])) {
        display: inline-flex;
        align-items: center;
        opacity: 1;
        transform: scale(1);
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
      left: var(--_arrow-offset);
      margin-left: -4px;
      border-right: 1px solid var(--_tip-border);
      border-bottom: 1px solid var(--_tip-border);
    }
    .tip[data-side='bottom'] .tip-arrow {
      top: -4px;
      left: var(--_arrow-offset);
      margin-left: -4px;
      border-left: 1px solid var(--_tip-border);
      border-top: 1px solid var(--_tip-border);
    }
    .tip[data-side='left'] .tip-arrow {
      right: -4px;
      top: var(--_arrow-offset);
      margin-top: -4px;
      border-top: 1px solid var(--_tip-border);
      border-right: 1px solid var(--_tip-border);
    }
    .tip[data-side='right'] .tip-arrow {
      left: -4px;
      top: var(--_arrow-offset);
      margin-top: -4px;
      border-bottom: 1px solid var(--_tip-border);
      border-left: 1px solid var(--_tip-border);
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

  private dismissImmediately(): void {
    this.pointerOverControl = false;
    this.pointerOverTooltip = false;
    this.focusActive = false;
    void this.hide(true);
  }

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
      this.clearTimer('touch');
      this.touchTimer = setTimeout(() => {
        this.touchTimer = null;
        void this.show();
      }, TOUCH_LONG_PRESS_MS);
      return;
    }
    this.suppressFocusUntil = Date.now() + 300;
    this.dismissImmediately();
  };

  private readonly onControlPointerEnd = (e: PointerEvent) => {
    if (e.pointerType !== 'touch') return;
    this.clearTimer('touch');
    if (this.isOpen) this.scheduleHide(1200);
  };

  private readonly onControlFocusIn = (e: FocusEvent) => {
    if (Date.now() < this.suppressFocusUntil) return;
    const pathTarget = e.composedPath()[0];
    const target = pathTarget instanceof Element ? pathTarget : this.control;
    if (!target) return;
    if (!target.matches(':focus-visible') && !this.control?.matches(':focus-visible')) return;
    this.focusActive = true;
    this.scheduleShow();
  };

  private readonly onControlFocusOut = () => {
    this.focusActive = false;
    this.scheduleHide();
  };

  private readonly onControlClick = () => {
    this.suppressFocusUntil = Date.now() + 300;
    this.dismissImmediately();
  };

  private readonly onTooltipPointerEnter = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return;
    this.pointerOverTooltip = true;
    this.clearTimer('hide');
  };

  private readonly onTooltipPointerLeave = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return;
    this.pointerOverTooltip = false;
    this.scheduleHide();
  };

  private readonly onDocumentKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      this.dismissImmediately();
    }
  };

  private readonly onDocumentPointerDown = (e: PointerEvent) => {
    if (!this.isOpen) return;
    const path = e.composedPath();
    if ((this.control && path.includes(this.control)) || (this.surface && path.includes(this.surface))) {
      return;
    }
    this.dismissImmediately();
  };

  private readonly onNativeToggle = (e: Event) => {
    if ((e as ToggleEvent).newState === 'closed') {
      this.cleanupAfterClose();
    }
  };

  private readonly controlBindings: ReadonlyArray<[string, EventListener]> = [
    ['pointerenter', this.onControlPointerEnter as EventListener],
    ['pointerleave', this.onControlPointerLeave as EventListener],
    ['pointerdown', this.onControlPointerDown as EventListener],
    ['pointerup', this.onControlPointerEnd as EventListener],
    ['pointercancel', this.onControlPointerEnd as EventListener],
    ['focusin', this.onControlFocusIn as EventListener],
    ['focusout', this.onControlFocusOut as EventListener],
    ['click', this.onControlClick as EventListener]
  ];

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
    if (changed.has('position')) {
      const normalized = normalizePosition(this.position);
      if (normalized !== this.position) this.position = normalized;
    }
  }

  protected updated(changed: Map<string, unknown>): void {
    if (changed.has('for')) this.attachByFor();
    if (changed.has('disabled') && this.disabled) void this.hide(true);
    if (changed.has('position') && this.isOpen) void this.reposition();
  }

  private get surface(): HTMLElement | null {
    return this.renderRoot.querySelector('.tip') as HTMLElement | null;
  }

  private resolveShowDelay(): number {
    if (typeof this.showDelay === 'number' && Number.isFinite(this.showDelay)) {
      return Math.max(0, this.showDelay);
    }
    if (openTooltips.size > 0 || Date.now() - lastClosedAt < WARM_SWITCH_WINDOW_MS) return 0;
    return DEFAULT_SHOW_DELAY_MS;
  }

  private resolveHideDelay(): number {
    return typeof this.hideDelay === 'number' && Number.isFinite(this.hideDelay)
      ? Math.max(0, this.hideDelay)
      : DEFAULT_HIDE_DELAY_MS;
  }

  private clearTimer(kind: 'show' | 'hide' | 'touch'): void {
    const key = kind === 'show' ? 'showTimer' : kind === 'hide' ? 'hideTimer' : 'touchTimer';
    if (this[key] !== null) {
      clearTimeout(this[key]!);
      this[key] = null;
    }
  }

  private clearAllTimers(): void {
    this.clearTimer('show');
    this.clearTimer('hide');
    this.clearTimer('touch');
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
    for (const [evt, fn] of this.controlBindings) target.addEventListener(evt, fn);
    this.syncAccessibleRelations();
  }

  private detachControl(): void {
    if (this.control) {
      for (const [evt, fn] of this.controlBindings) this.control.removeEventListener(evt, fn);
    }
    this.clearOwnedAria();
    this.control = null;
    this.controlRoot = null;
    this.pointerOverControl = false;
    this.focusActive = false;
  }

  private clearOwnedAria(): void {
    if (this.control && this.ownedAriaAttr && this.control.getAttribute(this.ownedAriaAttr) === this.ownedAriaId) {
      this.control.removeAttribute(this.ownedAriaAttr);
    }
    this.ownedAriaAttr = null;
    this.ownedAriaEl?.remove();
    this.ownedAriaEl = null;
  }

  private syncAccessibleRelations(): void {
    const { control, controlRoot: root } = this;
    if (!control || !root) return;

    const tipText = normalizeTooltipText(this.textContent || '');
    const mode = computeAriaWiringMode(extractOwnAccessibleName(control, root, this.ownedAriaId), tipText);
    if (
      mode === 'none' ||
      (mode === 'labelledby' && control.hasAttribute('aria-labelledby')) ||
      (mode === 'describedby' && control.hasAttribute('aria-describedby') && this.ownedAriaAttr !== 'aria-describedby')
    ) {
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

    if (mode === 'describedby') this.ownedAriaEl.setAttribute('role', 'tooltip');
    else this.ownedAriaEl.removeAttribute('role');
    this.ownedAriaEl.textContent = tipText;

    const targetAttr = mode === 'labelledby' ? 'aria-labelledby' : 'aria-describedby';
    if (this.ownedAriaAttr && this.ownedAriaAttr !== targetAttr && control.getAttribute(this.ownedAriaAttr) === this.ownedAriaId) {
      control.removeAttribute(this.ownedAriaAttr);
    }
    control.setAttribute(targetAttr, this.ownedAriaId);
    this.ownedAriaAttr = targetAttr;
  }

  private scheduleShow(): void {
    this.clearTimer('hide');
    if (this.disabled || !this.control || isControlDisabled(this.control)) return;
    if (this.isOpen) {
      this.surface?.removeAttribute('data-closing');
      return;
    }
    this.clearTimer('show');
    const delay = this.resolveShowDelay();
    if (delay <= 0) {
      void this.show();
    } else {
      this.showTimer = setTimeout(() => {
        this.showTimer = null;
        if (this.pointerOverControl || this.focusActive) void this.show();
      }, delay);
    }
  }

  private scheduleHide(overrideDelayMs?: number): void {
    this.clearTimer('show');
    if (this.pointerOverControl || this.pointerOverTooltip || this.focusActive || !this.isOpen) return;
    this.clearTimer('hide');
    const delay = overrideDelayMs ?? this.resolveHideDelay();
    if (delay <= 0) {
      void this.hide();
    } else {
      this.hideTimer = setTimeout(() => {
        this.hideTimer = null;
        if (!this.pointerOverControl && !this.pointerOverTooltip && !this.focusActive) void this.hide();
      }, delay);
    }
  }

  async show(): Promise<void> {
    if (this.disabled || !this.control || isControlDisabled(this.control)) return;
    if (!normalizeTooltipText(this.textContent || '')) return;
    const surface = this.surface;
    if (!surface) return;

    const openGen = ++this.openGeneration;
    this.closeGeneration++;
    surface.removeAttribute('data-closing');
    this.syncAccessibleRelations();

    for (const other of Array.from(openTooltips)) {
      if (other !== this) void other.hide(true);
    }

    openPopoverSurface(surface);
    this.isOpen = true;
    openTooltips.add(this);
    document.addEventListener('keydown', this.onDocumentKeyDown, true);
    if (!SUPPORTS_HINT_POPOVER) {
      document.addEventListener('pointerdown', this.onDocumentPointerDown, true);
    }
    await this.reposition(openGen);
  }

  private async reposition(expectedGen?: number): Promise<void> {
    const { surface, control } = this;
    if (!surface || !control || !this.isOpen) return;
    if (expectedGen !== undefined && expectedGen !== this.openGeneration) return;

    this.anchorCleanup?.();
    this.anchorCleanup = null;

    const baseAnchorPos = resolveBaseSide(this.position, M3eDirectionality.current === 'rtl');
    const cleanup = await positionAnchor(
      surface,
      control,
      { position: baseAnchorPos, inline: true, flip: true, shift: 'main', offset: TOOLTIP_OFFSET_PX },
      (x, y, resolved) => {
        if (!this.isOpen || (expectedGen !== undefined && expectedGen !== this.openGeneration)) return;
        const side = resolved.split('-')[0] as ResolvedTooltipSide;
        surface.style.left = `${Math.round(x)}px`;
        surface.style.top = `${Math.round(y)}px`;
        this.side = side;
        surface.setAttribute('data-side', side);
        const cRect = control.getBoundingClientRect();
        const isVertical = side === 'top' || side === 'bottom';
        const extent = isVertical ? surface.offsetWidth || 80 : surface.offsetHeight || 28;
        const center = isVertical ? cRect.left + cRect.width / 2 - x : cRect.top + cRect.height / 2 - y;
        surface.style.setProperty('--_arrow-offset', `${Math.round(Math.max(10, Math.min(extent - 10, center)))}px`);
      }
    );
    if (!this.isOpen || (expectedGen !== undefined && expectedGen !== this.openGeneration)) {
      cleanup();
      return;
    }
    this.anchorCleanup = cleanup;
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
      await waitExitTransition(surface, 220);
      if (gen !== this.closeGeneration) return;
    }
    closePopoverSurface(surface);
    this.cleanupAfterClose();
  }

  private cleanupAfterClose(): void {
    if (this.isOpen) lastClosedAt = Date.now();
    this.isOpen = false;
    openTooltips.delete(this);
    this.anchorCleanup?.();
    this.anchorCleanup = null;
    this.surface?.removeAttribute('data-closing');
    this.surface?.removeAttribute('data-open');
    document.removeEventListener('keydown', this.onDocumentKeyDown, true);
    document.removeEventListener('pointerdown', this.onDocumentPointerDown, true);
  }

  private onSlotChange(): void {
    this.syncAccessibleRelations();
    if (this.isOpen) void this.reposition();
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
