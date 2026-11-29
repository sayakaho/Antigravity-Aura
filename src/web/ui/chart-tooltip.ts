import { css, html, LitElement } from 'lit';
import { SUPPORTS_POPOVER, supportsTopLayerExit } from './tooltip';

export interface ChartTooltipCoords {
  x: number;
  y: number;
}

export interface ChartTooltipAnchorRect {
  left: number;
  right: number;
  top: number;
  bottom?: number;
}

/**
 * Computes viewport-safe `(x, y)` coordinates anchored beside a chart data element
 * (preferring right of the bar/point/slice, flipping left when near the right edge)
 * so the tooltip stays completely stationary while moving within the same data item.
 */
export function computeChartTooltipAnchorPosition(opts: {
  anchorLeft: number;
  anchorRight: number;
  anchorTop: number;
  tipWidth: number;
  tipHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  gap?: number;
  edgePad?: number;
}): ChartTooltipCoords {
  const gap = opts.gap ?? 12;
  const pad = opts.edgePad ?? 12;
  const maxLeft = Math.max(pad, opts.viewportWidth - opts.tipWidth - pad);
  const maxTop = Math.max(pad, opts.viewportHeight - opts.tipHeight - pad);

  const spaceRight = opts.viewportWidth - pad - (opts.anchorRight + gap);
  const spaceLeft = opts.anchorLeft - gap - pad;

  let x: number;
  if (spaceRight >= opts.tipWidth) {
    x = opts.anchorRight + gap;
  } else if (spaceLeft >= opts.tipWidth) {
    x = opts.anchorLeft - gap - opts.tipWidth;
  } else if (spaceRight >= spaceLeft) {
    x = Math.max(pad, Math.min(maxLeft, opts.anchorRight + gap));
  } else {
    x = Math.max(pad, Math.min(maxLeft, opts.anchorLeft - gap - opts.tipWidth));
  }

  const y = Math.max(pad, Math.min(maxTop, opts.anchorTop));
  return { x: Math.round(x), y: Math.round(y) };
}

/**
 * Reusable top-layer floating tooltip for Web Console charts.
 * Anchors to the hovered data element (bar, column, point, or donut slice)
 * rather than chasing the mouse pointer.
 */
export class AuraChartTooltipElement extends LitElement {
  static properties = {
    open: { type: Boolean, reflect: true }
  };

  static styles = css`
    :host {
      display: contents;
    }
    .panel {
      position: fixed;
      inset: 0 auto auto 0;
      margin: 0;
      padding: 10px 12px;
      min-width: 176px;
      max-width: min(296px, calc(100vw - 24px));
      border-radius: 14px;
      background: color-mix(
        in srgb,
        var(--md-sys-color-surface-container-highest, #2b2930) 94%,
        transparent
      );
      backdrop-filter: blur(10px);
      -webkit-backdrop-filter: blur(10px);
      color: var(--md-sys-color-on-surface, #f5eff7);
      border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant, #938f99) 42%, transparent);
      box-shadow:
        0 10px 28px rgba(0, 0, 0, 0.2),
        0 2px 6px rgba(0, 0, 0, 0.12);
      font-family: var(--aura-sans, sans-serif);
      font-size: 0.71875rem;
      line-height: 1.45;
      font-variant-numeric: tabular-nums;
      pointer-events: none;
      z-index: 9998;
      will-change: transform, opacity;
      display: none;
      opacity: 0;
      transition-property: opacity, display, overlay;
      transition-duration: 120ms;
      transition-timing-function: cubic-bezier(0.2, 0, 0, 1);
      transition-behavior: allow-discrete;
    }
    .panel[data-positioned] {
      transition-property: opacity, transform, display, overlay;
      transition-duration: 120ms, 140ms, 120ms, 120ms;
      transition-timing-function: cubic-bezier(0.2, 0, 0, 1);
      transition-behavior: allow-discrete;
    }
    .panel::backdrop {
      background: transparent;
    }
    .panel:is(:popover-open, .\:popover-open):where(:not([data-closing])) {
      display: block;
      opacity: 1;
    }
    @starting-style {
      .panel:is(:popover-open, .\:popover-open):where(:not([data-closing])) {
        opacity: 0;
      }
    }
    @supports not selector(:popover-open) {
      .panel[data-open]:where(:not([data-closing])) {
        display: block;
        opacity: 1;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .panel,
      .panel[data-positioned] {
        transition-property: opacity, display, overlay;
        transition-duration: 60ms;
      }
    }
    ::slotted(.tip-head) {
      font-weight: 700;
      margin-bottom: 6px;
      padding-bottom: 5px;
      border-bottom: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant, #938f99) 30%, transparent);
      color: var(--md-sys-color-on-surface);
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
    }
    ::slotted(.tip-row) {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 14px;
      padding: 1px 0;
    }
    ::slotted(.tip-foot) {
      margin-top: 6px;
      padding-top: 5px;
      border-top: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant, #938f99) 30%, transparent);
      display: flex;
      gap: 10px;
      flex-wrap: wrap;
      font-size: 0.6875rem;
    }
  `;

  declare open: boolean;

  private anchor: ChartTooltipAnchorRect = { left: 0, right: 0, top: 0 };
  private pendingOpen = false;
  private rafId = 0;
  private closeGen = 0;

  private readonly onWindowScrollOrResize = () => {
    if (this.open || this.pendingOpen) {
      void this.hide(true);
    }
  };

  constructor() {
    super();
    this.open = false;
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.pendingOpen = false;
    window.removeEventListener('scroll', this.onWindowScrollOrResize, true);
    window.removeEventListener('resize', this.onWindowScrollOrResize);
    this.cleanupPanel();
  }

  private get panel(): HTMLElement | null {
    return this.renderRoot.querySelector('.panel') as HTMLElement | null;
  }

  private hasSlottedContent(): boolean {
    const slot = this.renderRoot.querySelector('slot') as HTMLSlotElement | null;
    if (!slot) return false;
    return slot
      .assignedNodes({ flatten: true })
      .some((node) => node.nodeType === Node.ELEMENT_NODE);
  }

  private cleanupPanel(): void {
    this.pendingOpen = false;
    const panel = this.panel;
    panel?.removeAttribute('data-closing');
    panel?.removeAttribute('data-open');
    panel?.removeAttribute('data-positioned');
    if (SUPPORTS_POPOVER && panel) {
      try {
        if (panel.matches(':popover-open')) {
          panel.hidePopover();
        }
      } catch {
        // Ignore if already closed
      }
    }
    this.open = false;
  }

  private openAndPosition(): void {
    const panel = this.panel;
    if (!panel) return;
    panel.removeAttribute('data-closing');
    this.pendingOpen = false;

    if (!this.open) {
      this.open = true;
      if (!SUPPORTS_POPOVER) {
        panel.setAttribute('data-open', '');
      } else {
        try {
          if (!panel.matches(':popover-open')) {
            panel.showPopover();
          }
        } catch {
          panel.setAttribute('data-open', '');
        }
      }
      window.addEventListener('scroll', this.onWindowScrollOrResize, true);
      window.addEventListener('resize', this.onWindowScrollOrResize);
    }

    this.applyPosition();
    requestAnimationFrame(() => {
      if (this.open) {
        panel.setAttribute('data-positioned', '');
      }
    });
  }

  /**
   * Anchors the tooltip beside the hovered data element (`left`, `right`, `top`).
   * Calling this when the same item remains hovered keeps the tooltip completely stationary.
   */
  showNearAnchor(anchor: ChartTooltipAnchorRect): void {
    this.anchor = anchor;
    this.closeGen++;

    if (!this.open) {
      if (!this.hasSlottedContent()) {
        this.pendingOpen = true;
        return;
      }
      this.openAndPosition();
      return;
    }

    this.schedulePositionUpdate();
  }

  async hide(immediate = false): Promise<void> {
    this.pendingOpen = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    const panel = this.panel;
    if (!panel || !this.open) {
      this.cleanupPanel();
      return;
    }

    const gen = ++this.closeGen;
    if (!immediate && !supportsTopLayerExit()) {
      panel.setAttribute('data-closing', '');
      const animations = panel.getAnimations({ subtree: true });
      if (animations.length > 0) {
        await Promise.race([
          Promise.allSettled(animations.map((a) => a.finished)),
          new Promise((r) => setTimeout(r, 180))
        ]);
      }
      if (gen !== this.closeGen) return;
    }

    window.removeEventListener('scroll', this.onWindowScrollOrResize, true);
    window.removeEventListener('resize', this.onWindowScrollOrResize);
    this.cleanupPanel();
  }

  private schedulePositionUpdate(): void {
    if (this.rafId) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = 0;
      this.applyPosition();
    });
  }

  private applyPosition(): void {
    const panel = this.panel;
    if (!panel || !this.open) return;

    const tipWidth = panel.offsetWidth || 190;
    const tipHeight = panel.offsetHeight || 110;
    const { x, y } = computeChartTooltipAnchorPosition({
      anchorLeft: this.anchor.left,
      anchorRight: this.anchor.right,
      anchorTop: this.anchor.top,
      tipWidth,
      tipHeight,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight
    });

    panel.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  }

  private onSlotChange(): void {
    const hasContent = this.hasSlottedContent();
    if (this.pendingOpen && hasContent) {
      this.openAndPosition();
      return;
    }
    if (this.open) {
      if (!hasContent) {
        void this.hide(true);
      } else {
        this.applyPosition();
      }
    }
  }

  render() {
    return html`
      <div class="panel" popover="manual" role="status" aria-live="off">
        <slot @slotchange=${this.onSlotChange}></slot>
      </div>
    `;
  }
}

if (!customElements.get('aura-chart-tooltip')) {
  customElements.define('aura-chart-tooltip', AuraChartTooltipElement);
}
