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
    padding: 18px 22px;
    position: relative;
  }
  .header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 12px;
    margin-bottom: 12px;
    flex-wrap: wrap;
  }
  .title {
    font-size: 15.5px;
    font-weight: 700;
    color: var(--md-sys-color-on-surface);
    margin: 0;
    letter-spacing: -0.01em;
  }
  .subtitle {
    font-size: 12px;
    color: var(--md-sys-color-on-surface-variant);
    margin-top: 2px;
  }
  .legend {
    display: flex;
    gap: 12px;
    flex-wrap: wrap;
    font-size: 11.5px;
    color: var(--md-sys-color-on-surface-variant);
  }
  .legend-item {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 9999px;
    display: inline-block;
    flex-shrink: 0;
  }
  .svg-measure {
    width: 100%;
    position: relative;
  }
  .svg-scroll {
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
    margin-top: 6px;
    padding-top: 5px;
    border-top: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 30%, transparent);
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
    font-size: 11px;
    color: var(--md-sys-color-on-surface-variant);
  }
  .hint-foot {
    margin-top: 8px;
    font-size: 11.5px;
    color: var(--md-sys-color-on-surface-variant);
    display: flex;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
  }
  .empty {
    padding: 36px 16px;
    text-align: center;
    color: var(--md-sys-color-on-surface-variant);
    font-size: 13px;
  }
`;
