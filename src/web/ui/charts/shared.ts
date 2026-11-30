import { css, LitElement } from 'lit';
import type { AuraChartTooltipElement, ChartTooltipAnchorRect } from '../chart-tooltip';
import '../chart-tooltip';

/**
 * Shared ResizeObserver hook class so every SVG chart renders in a crisp 1:1 CSS pixel
 * coordinate system (`viewBox="0 0 w h"`) without ever stretching labels or oval-izing circles.
 */
export abstract class ResponsiveSvgChartElement extends LitElement {
  static properties = {
    containerWidth: { type: Number, state: true }
  };

  declare containerWidth: number;
  private resizeObs: ResizeObserver | null = null;
  private observedEl: Element | null = null;

  constructor() {
    super();
    this.containerWidth = 760;
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.resizeObs?.disconnect();
    this.resizeObs = null;
    this.observedEl = null;
    this.hideChartTooltip(true);
  }

  protected positionChartTooltip(anchor: ChartTooltipAnchorRect): void {
    const tip = this.renderRoot.querySelector('aura-chart-tooltip') as AuraChartTooltipElement | null;
    tip?.showNearAnchor(anchor);
  }

  protected hideChartTooltip(immediate = false): void {
    const tip = this.renderRoot.querySelector('aura-chart-tooltip') as AuraChartTooltipElement | null;
    if (tip) {
      void tip.hide(immediate);
    }
  }

  protected updated(): void {
    const target = this.renderRoot.querySelector('.svg-measure');
    if (target && target !== this.observedEl) {
      this.resizeObs?.disconnect();
      this.observedEl = target;
      const measure = () => {
        const w = Math.floor(target.getBoundingClientRect().width);
        if (w > 120 && Math.abs(w - this.containerWidth) > 2) {
          requestAnimationFrame(() => {
            this.containerWidth = w;
          });
        }
      };
      measure();
      if (typeof ResizeObserver !== 'undefined') {
        this.resizeObs = new ResizeObserver(measure);
        this.resizeObs.observe(target);
      }
    }
  }
}

export const SHARED_CHART_STYLES = css`
  :host {
    display: block;
    min-width: 0;
  }
  *,
  *::before,
  *::after {
    box-sizing: border-box;
  }
  .chart-shell {
    container: chart-shell / inline-size;
    background: var(--md-sys-color-surface-container-low, #f7f2fa);
    border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 28%, transparent);
    border-radius: var(--aura-shape-xl, 28px);
    padding: 1.125rem 1.375rem;
    position: relative;
    contain: layout style paint;
  }
  .header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 0.75rem;
    margin-bottom: 0.75rem;
    flex-wrap: wrap;
  }
  .title-block {
    min-inline-size: 0;
  }
  .title {
    font-size: 0.96875rem;
    font-weight: 700;
    line-height: 1.3;
    color: var(--md-sys-color-on-surface);
    margin: 0;
    letter-spacing: -0.01em;
  }
  .subtitle {
    font-size: 0.75rem;
    line-height: 1.35;
    color: var(--md-sys-color-on-surface-variant);
    margin-top: 0.125rem;
  }
  .legend {
    display: flex;
    gap: 0.75rem;
    flex-wrap: wrap;
    font-size: 0.71875rem;
    line-height: 1.35;
    color: var(--md-sys-color-on-surface-variant);
  }
  .legend-item {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
  }
  .dot {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 9999px;
    display: inline-block;
    flex-shrink: 0;
  }
  .svg-measure {
    width: 100%;
    position: relative;
  }
  .svg-plot-row {
    display: flex;
    align-items: flex-start;
    width: 100%;
    min-width: 0;
  }
  .y-axis-pin {
    flex-shrink: 0;
    display: block;
  }
  .svg-scroll {
    flex: 1 1 auto;
    min-width: 0;
    width: 100%;
    overflow-x: auto;
    overflow-y: hidden;
  }
  svg.crisp {
    display: block;
    shape-rendering: geometricPrecision;
  }
  svg.crisp text {
    font-family: var(--aura-sans);
    user-select: none;
  }
  .tip-head {
    font-weight: 700;
    margin-bottom: 6px;
    padding-bottom: 5px;
    border-bottom: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 30%, transparent);
    color: var(--md-sys-color-on-surface);
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
  }
  .tip-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 14px;
    padding: 1px 0;
  }
  .tip-k {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--md-sys-color-on-surface-variant);
    min-width: 0;
  }
  .tip-v {
    font-weight: 700;
    color: var(--md-sys-color-on-surface);
    white-space: nowrap;
  }
  .tip-foot {
    margin-top: 0.375rem;
    padding-top: 0.3125rem;
    border-top: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 30%, transparent);
    display: flex;
    gap: 0.625rem;
    flex-wrap: wrap;
    font-size: 0.6875rem;
    color: var(--md-sys-color-on-surface-variant);
  }
  .hint-foot {
    margin-top: 0.5rem;
    font-size: 0.71875rem;
    color: var(--md-sys-color-on-surface-variant);
    display: flex;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 0.5rem;
  }
  .empty {
    padding: 2.25rem 1rem;
    text-align: center;
    color: var(--md-sys-color-on-surface-variant);
    font-size: 0.8125rem;
  }
`;

/**
 * Unified M3 Expressive toolbar, chip, legend-bar, and container-query responsive
 * styles shared across standalone chart cards (`timeline`, `speed`, `scatter`, `request-trend`).
 */
export const SHARED_CHART_TOOLBAR_STYLES = css`
  .header {
    margin-bottom: 0.5rem;
  }
  .chart-toolbar {
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    gap: 0.5rem;
    flex-wrap: wrap;
    max-inline-size: 100%;
    margin-inline-start: auto;
  }
  .toolbar-group {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    flex-wrap: wrap;
    max-inline-size: 100%;
  }
  .tb-sep {
    inline-size: 1px;
    block-size: 1.25rem;
    border-inline-start: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 55%, transparent);
    flex-shrink: 0;
  }
  .metric-group {
    --md-sys-density-scale: -2;
    --m3e-button-extra-small-container-height: 1.875rem;
    --m3e-button-extra-small-label-text-font-size: 0.75rem;
    --m3e-button-extra-small-label-text-font-weight: 600;
    --m3e-button-extra-small-leading-space: 0.75rem;
    --m3e-button-extra-small-trailing-space: 0.75rem;
  }
  .breakdown-chips {
    --m3e-chip-set-spacing: 0.375rem;
  }
  .breakdown-chips m3e-filter-chip,
  .overlay-chip {
    --m3e-chip-container-height: 1.875rem;
    --m3e-chip-label-text-font-size: 0.75rem;
    --m3e-chip-label-text-font-weight: 500;
    --m3e-chip-padding-start: 0.625rem;
    --m3e-chip-padding-end: 0.625rem;
    --m3e-chip-with-icon-padding-start: 0.5rem;
    --m3e-chip-spacing: 0.3125rem;
  }
  .chip-dot {
    inline-size: 0.5rem;
    block-size: 0.5rem;
    border-radius: 9999px;
    display: inline-block;
    flex-shrink: 0;
  }
  .line-swatch {
    display: inline-flex;
    align-items: center;
    inline-size: 0.75rem;
    block-size: 0.5rem;
    position: relative;
  }
  .line-swatch::before,
  .line-swatch::after {
    content: '';
    background: var(--swatch-color, var(--md-sys-color-primary, #6750a4));
  }
  .line-swatch::before {
    inline-size: 100%;
    block-size: 2px;
    border-radius: 9999px;
  }
  .line-swatch::after {
    position: absolute;
    inset-inline-start: 50%;
    inset-block-start: 50%;
    inline-size: 5px;
    block-size: 5px;
    border-radius: 9999px;
    transform: translate(-50%, -50%);
  }
  .legend-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    flex-wrap: wrap;
    margin-bottom: 0.625rem;
  }
  @container chart-shell (inline-size < 46rem) {
    .chart-toolbar {
      inline-size: 100%;
      justify-content: flex-start;
      margin-inline-start: 0;
    }
    .tb-sep {
      opacity: 0;
      inline-size: 0;
      border-inline-start-width: 0;
    }
  }
  @media (pointer: coarse) {
    .metric-group {
      --m3e-button-extra-small-container-height: 2.5rem;
    }
    .breakdown-chips m3e-filter-chip,
    .overlay-chip {
      --m3e-chip-container-height: 2.5rem;
    }
  }
`;
