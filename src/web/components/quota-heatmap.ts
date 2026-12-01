import { css, html, LitElement } from 'lit';
import { buildQuotaHeatmapData, type QuotaHeatmapCell, type QuotaHeatmapModel } from '../../shared/analytics';
import { formatCompactNumber, formatFullNumber } from '../../shared/format';
import type { GlobalAnalyticsOverview } from '../../types';
import type { AuraChartTooltipElement } from '../ui/chart-tooltip';
import '../ui/chart-tooltip';

export class AuraQuotaHeatmapElement extends LitElement {
  static properties = {
    overview: { type: Object },
    hoverCell: { type: Object, state: true }
  };

  static styles = css`
    :host {
      display: block;
      min-width: 0;
    }
    *,
    *::before,
    *::after {
      box-sizing: border-box;
    }
    .heatmap-box {
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
      margin-top: 0.875rem;
      padding: 0.75rem 0.875rem;
      border-radius: var(--aura-shape-md, 16px);
      background: var(--md-sys-color-surface-container);
      border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 24%, transparent);
    }
    .heatmap-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      flex-wrap: wrap;
      font-size: 0.71875rem;
      color: var(--md-sys-color-on-surface-variant);
    }
    .heatmap-title {
      font-weight: 600;
      color: var(--md-sys-color-on-surface);
    }
    .heatmap-legend {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      font-size: 0.65625rem;
    }
    .heatmap-grid {
      display: grid;
      grid-template-columns: repeat(52, minmax(9px, 1fr));
      grid-template-rows: repeat(7, auto);
      grid-auto-flow: column;
      gap: 3px;
      overflow-x: auto;
      overscroll-behavior-x: contain;
      padding: 0.25rem 0.1875rem;
      scrollbar-width: thin;
    }
    @supports (animation-timeline: scroll(self inline)) and (mask-composite: subtract) {
      .heatmap-grid {
        --fade-size: 1.5rem;
        --fade-dir: right;
        --fade-start-pos: 0;
        --fade-end-pos: 100%;
        scroll-padding-inline: var(--fade-size);
        mask:
          linear-gradient(black, black) no-clip subtract,
          linear-gradient(to var(--fade-dir), black, transparent) var(--fade-start-pos) 0 / var(--fade-start) 100% no-repeat no-clip,
          linear-gradient(to var(--fade-dir), transparent, black) var(--fade-end-pos) 0 / var(--fade-end) 100% no-repeat no-clip;
        animation: hm-reveal-start linear both, hm-hide-end linear both;
        animation-timeline: scroll(self inline);
        animation-range: 0 var(--fade-size), calc(100% - var(--fade-size)) 100%;
      }
      .heatmap-grid:dir(rtl) {
        --fade-dir: left;
        --fade-start-pos: 100%;
        --fade-end-pos: 0;
      }
    }
    @keyframes hm-reveal-start {
      to {
        --fade-start: var(--fade-size);
      }
    }
    @keyframes hm-hide-end {
      from {
        --fade-end: var(--fade-size);
      }
    }
    .cell {
      inline-size: 100%;
      block-size: auto;
      aspect-ratio: 1;
      min-width: 9px;
      min-height: 9px;
      padding: 0;
      border: none;
      border-radius: 2.5px;
      background: color-mix(in srgb, var(--md-sys-color-outline-variant) 22%, transparent);
      cursor: default;
      transition: transform 90ms ease, outline 90ms ease;
    }
    button.cell {
      cursor: pointer;
    }
    button.cell:hover,
    button.cell:focus-visible {
      transform: scale(1.28);
      outline: 1.5px solid var(--md-sys-color-primary);
      outline-offset: 1px;
      z-index: 2;
    }
    .legend-cell {
      width: 9px;
      height: 9px;
      border-radius: 2px;
      display: inline-block;
    }
    .level-0 {
      background: color-mix(in srgb, var(--md-sys-color-outline-variant) 22%, transparent);
    }
    .level-1 {
      background: light-dark(#9be9a8, #0e4429);
    }
    .level-2 {
      background: light-dark(#40c463, #006d32);
    }
    .level-3 {
      background: light-dark(#30a14e, #26a641);
    }
    .level-4 {
      background: light-dark(#216e39, #39d353);
    }
    .heatmap-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-family: var(--aura-mono);
      font-size: 0.65625rem;
      color: var(--md-sys-color-on-surface-variant);
      opacity: 0.82;
    }
    .tip-divider {
      height: 1px;
      margin: 4px 0;
      background: color-mix(in srgb, var(--md-sys-color-outline-variant) 28%, transparent);
    }
    .tip-dot {
      display: inline-block;
      width: 7px;
      height: 7px;
      border-radius: 9999px;
      margin-right: 5px;
    }
  `;

  declare overview: GlobalAnalyticsOverview | null;
  declare hoverCell: QuotaHeatmapCell | null;

  private cachedOverviewRef: GlobalAnalyticsOverview | null | undefined = undefined;
  private cachedModel: QuotaHeatmapModel | null = null;
  private initialScrolled = false;

  constructor() {
    super();
    this.overview = null;
    this.hoverCell = null;
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('overview') || !this.cachedModel) {
      this.cachedOverviewRef = this.overview;
      this.cachedModel = buildQuotaHeatmapData(this.overview);
    }
  }

  protected updated(): void {
    if (!this.initialScrolled) {
      const grid = this.renderRoot.querySelector('.heatmap-grid') as HTMLElement | null;
      if (grid) {
        this.initialScrolled = true;
        requestAnimationFrame(() => {
          grid.scrollLeft = grid.scrollWidth;
        });
      }
    }
  }

  private get tooltipEl(): AuraChartTooltipElement | null {
    return this.renderRoot.querySelector('aura-chart-tooltip') as AuraChartTooltipElement | null;
  }

  private onCellEnter(cell: QuotaHeatmapCell, ev: Event) {
    const el = ev.currentTarget as HTMLElement | null;
    if (!el) return;
    this.hoverCell = cell;
    const rect = el.getBoundingClientRect();
    this.tooltipEl?.showNearAnchor({
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom
    });
  }

  private onCellLeave() {
    this.hoverCell = null;
    void this.tooltipEl?.hide();
  }

  private onGridKeyDown(ev: KeyboardEvent) {
    if (ev.key === 'Escape' && this.hoverCell) {
      this.onCellLeave();
    }
  }

  render() {
    const model = this.cachedModel;
    if (!model || model.cells.length === 0) return null;

    const tip = this.hoverCell;
    return html`
      <div class="heatmap-box" @keydown=${this.onGridKeyDown}>
        <div class="heatmap-head">
          <span class="heatmap-title">Capacity Activity (1 Year)</span>
          <div class="heatmap-legend" aria-hidden="true">
            <span>Less</span>
            <span class="legend-cell level-0"></span>
            <span class="legend-cell level-1"></span>
            <span class="legend-cell level-2"></span>
            <span class="legend-cell level-3"></span>
            <span class="legend-cell level-4"></span>
            <span>More</span>
          </div>
        </div>

        <div class="heatmap-grid" role="region" aria-label="1-year capacity activity heatmap">
          ${model.cells.map((cell) => {
            if (!cell.hasActivity && !cell.hasSnap) {
              return html`
                <div
                  class="cell level-0"
                  aria-label="${cell.date}: No activity recorded"
                  @mouseenter=${(e: Event) => this.onCellEnter(cell, e)}
                  @mouseleave=${() => this.onCellLeave()}
                ></div>
              `;
            }
            const cap5hText =
              typeof cell.fiveHourCost === 'number'
                ? `5h ~$${cell.fiveHourCost.toFixed(2)}`
                : '5h Calibrating';
            const cap7dText =
              typeof cell.sevenDayCost === 'number'
                ? `7d ~$${cell.sevenDayCost.toFixed(2)}`
                : '7d Calibrating';
            const label = cell.hasActivity
              ? `${cell.date}: $${cell.cost.toFixed(2)}, ${formatCompactNumber(cell.totalTokens)} tokens, ${cap5hText}, ${cap7dText}`
              : `${cell.date}: ${cell.planName}, ${cap5hText}, ${cap7dText}`;
            return html`
              <button
                type="button"
                class="cell level-${cell.level}"
                aria-label="${label}"
                @mouseenter=${(e: Event) => this.onCellEnter(cell, e)}
                @mouseleave=${() => this.onCellLeave()}
                @focus=${(e: Event) => this.onCellEnter(cell, e)}
                @blur=${() => this.onCellLeave()}
              ></button>
            `;
          })}
        </div>

        <div class="heatmap-footer">
          <span>${model.startDate}</span>
          <span>${model.endDate}</span>
        </div>

        <aura-chart-tooltip>
          ${tip
            ? tip.hasActivity
              ? html`
                  <div class="tip-head">
                    <span>${tip.date}</span>
                    <span>$${tip.cost.toFixed(2)}</span>
                  </div>
                  <div class="tip-row">
                    <span>Volume</span>
                    <strong>${formatCompactNumber(tip.totalTokens)} (${formatFullNumber(tip.requests)} req)</strong>
                  </div>
                  <div class="tip-row">
                    <span><i class="tip-dot" style="background:var(--aura-tok-in)"></i>Input</span>
                    <span>${formatCompactNumber(tip.inTok)}</span>
                  </div>
                  <div class="tip-row">
                    <span><i class="tip-dot" style="background:var(--aura-tok-out)"></i>Output</span>
                    <span>${formatCompactNumber(tip.outTok)}</span>
                  </div>
                  <div class="tip-row">
                    <span><i class="tip-dot" style="background:var(--aura-tok-cache)"></i>Cache Read</span>
                    <span>${formatCompactNumber(tip.cacheRead)}</span>
                  </div>
                  <div class="tip-divider"></div>
                  <div class="tip-row">
                    <span>5h Quota Bucket</span>
                    <strong>${typeof tip.fiveHourCost === 'number' ? `~$${tip.fiveHourCost.toFixed(2)}` : 'Calibrating...'}</strong>
                  </div>
                  <div class="tip-row">
                    <span>7d Quota Bucket</span>
                    <strong>${typeof tip.sevenDayCost === 'number' ? `~$${tip.sevenDayCost.toFixed(2)}` : 'Calibrating...'}</strong>
                  </div>
                `
              : tip.hasSnap
                ? html`
                    <div class="tip-head">
                      <span>${tip.date}</span>
                      <span>${tip.planName}${tip.groupName ? ` · ${tip.groupName}` : ''}</span>
                    </div>
                    <div class="tip-row">
                      <span>5h Quota Budget</span>
                      <strong>${typeof tip.fiveHourCost === 'number' ? `~$${tip.fiveHourCost.toFixed(2)}` : 'Calibrating...'}</strong>
                    </div>
                    <div class="tip-row">
                      <span>7d Quota Budget</span>
                      <strong>${typeof tip.sevenDayCost === 'number' ? `~$${tip.sevenDayCost.toFixed(2)}` : 'Calibrating...'}</strong>
                    </div>
                  `
                : html`
                    <div class="tip-head">
                      <span>${tip.date}</span>
                      <span>No activity</span>
                    </div>
                  `
            : null}
        </aura-chart-tooltip>
      </div>
    `;
  }
}

if (!customElements.get('aura-quota-heatmap')) {
  customElements.define('aura-quota-heatmap', AuraQuotaHeatmapElement);
}
