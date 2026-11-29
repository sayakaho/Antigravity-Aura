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
