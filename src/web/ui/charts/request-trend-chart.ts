import { css, html, svg } from 'lit';
import { live } from 'lit/directives/live.js';
import '@m3e/web/button';
import type { M3eButtonElement } from '@m3e/web/button';
import '@m3e/web/button-group';
import '@m3e/web/chips';
import type { M3eFilterChipElement } from '@m3e/web/chips';
import { formatCompactNumber } from '../../../shared/format';
import type { RequestsChartPoint } from '../../../types';
import { ResponsiveSvgChartElement, SHARED_CHART_STYLES, SHARED_CHART_TOOLBAR_STYLES } from './shared';

export type TrendChartMode = 'requests_ttft' | 'tokens_cost' | 'cache_breaks' | 'tps_dur';

const CHART_MODES: Array<{
  id: TrendChartMode;
  label: string;
  title: string;
  barLabel: string;
  lineLabel: string;
}> = [
  {
    id: 'requests_ttft',
    label: 'Reqs / TTFT',
    title: 'Request Throughput & Avg TTFT',
    barLabel: 'Requests',
    lineLabel: 'Avg TTFT'
  },
  {
    id: 'tokens_cost',
    label: 'Tokens / Cost',
    title: 'Token Volume & Est. Cost',
    barLabel: 'Tokens',
    lineLabel: 'Cost ($)'
  },
  {
    id: 'cache_breaks',
    label: 'Cache / Breaks',
    title: 'Cache Hit Efficiency & Breaks',
    barLabel: 'Cache Hit %',
    lineLabel: 'Breaks'
  },
  {
    id: 'tps_dur',
    label: 'TPS / Total',
    title: 'Throughput (TPS) & Avg Total Duration',
    barLabel: 'Weighted TPS',
    lineLabel: 'Avg Total'
  }
];

const CHART_MODE_KEY = 'aura.web.reqChartMode.v1';

export class AuraRequestTrendChartElement extends ResponsiveSvgChartElement {
  static properties = {
    ...ResponsiveSvgChartElement.properties,
    series: { type: Array },
    selectedBucketTs: { type: Number },
    metricMode: { type: String, state: true },
    hoverIdx: { type: Number, state: true },
    lineOverlayEnabled: { type: Boolean, state: true }
  };

  static styles = [
    SHARED_CHART_STYLES,
    SHARED_CHART_TOOLBAR_STYLES,
    css`
      .bucket-hit:focus {
        outline: none;
      }
      .bucket-hit:focus-visible .bucket-focus-ring {
        stroke: var(--md-sys-color-primary);
        stroke-width: 2;
        opacity: 1;
      }
      .bucket-focus-ring {
        opacity: 0;
        pointer-events: none;
      }
    `
  ];

  declare series: RequestsChartPoint[];
  declare selectedBucketTs: number;
  declare metricMode: TrendChartMode;
  declare hoverIdx: number;
  declare lineOverlayEnabled: boolean;

  constructor() {
    super();
    this.series = [];
    this.selectedBucketTs = 0;
    this.metricMode = 'requests_ttft';
    this.hoverIdx = -1;
    this.lineOverlayEnabled = true;
    try {
      const saved = localStorage.getItem(CHART_MODE_KEY) as TrendChartMode | null;
      if (saved && CHART_MODES.some((m) => m.id === saved)) {
        this.metricMode = saved;
      }
    } catch {}
  }

  private setMetricMode(mode: TrendChartMode): void {
    this.metricMode = mode;
    try {
      localStorage.setItem(CHART_MODE_KEY, mode);
    } catch {}
  }

  private formatTs(ts: number): string {
    if (!ts) return '';
    const d = new Date(ts * 1000);
    const mo = String(d.getMonth() + 1).padStart(2, '0');
    const dy = String(d.getDate()).padStart(2, '0');
    const hr = String(d.getHours()).padStart(2, '0');
    const mn = String(d.getMinutes()).padStart(2, '0');
    return `${mo}-${dy} ${hr}:${mn}`;
  }

  private onPointerMove(
    e: MouseEvent,
    padL: number,
    padT: number,
    plotW: number,
    plotH: number,
    slotW: number,
    barW: number,
    total: number
  ) {
    const measureEl = this.renderRoot.querySelector('.svg-measure') as HTMLElement | null;
    if (!measureEl || total <= 0) return;
    const rect = measureEl.getBoundingClientRect();
    const relY = e.clientY - rect.top;
    if (relY < padT - 4 || relY > padT + plotH + 4) {
      if (this.hoverIdx !== -1) this.hoverIdx = -1;
      this.hideChartTooltip();
      return;
    }
    const relX = e.clientX - rect.left - padL;
    if (relX < 0 || relX > plotW) {
      if (this.hoverIdx !== -1) this.hoverIdx = -1;
      this.hideChartTooltip();
      return;
    }
    const idx = Math.floor(relX / slotW);
    if (idx >= 0 && idx < total) {
      if (this.hoverIdx === idx) return;
      this.hoverIdx = idx;
      this.showTooltipForIndex(idx, padL, padT, slotW, barW, rect);
    } else {
      if (this.hoverIdx !== -1) this.hoverIdx = -1;
      this.hideChartTooltip();
    }
  }

  private showTooltipForIndex(
    idx: number,
    padL: number,
    padT: number,
    slotW: number,
    barW: number,
    rect?: DOMRect
  ) {
    const measureEl = this.renderRoot.querySelector('.svg-measure') as HTMLElement | null;
    const box = rect ?? measureEl?.getBoundingClientRect();
    if (!box) return;
    const barLeft = box.left + padL + idx * slotW + (slotW - barW) / 2;
    this.positionChartTooltip({
      left: barLeft,
      right: barLeft + barW,
      top: box.top + padT + 4
    });
  }

  private emitBucketSelect(pt: RequestsChartPoint) {
    this.dispatchEvent(
      new CustomEvent('bucket-select', { detail: pt, bubbles: true, composed: true })
    );
  }

  private getBarValue(p: RequestsChartPoint): number {
    switch (this.metricMode) {
      case 'tokens_cost':
        return p.tokens;
      case 'cache_breaks':
        return p.cacheEfficiency;
      case 'tps_dur':
        return p.weightedTps;
      case 'requests_ttft':
      default:
        return p.requests;
    }
  }

  private getLineValue(p: RequestsChartPoint): number {
    switch (this.metricMode) {
      case 'tokens_cost':
        return p.costUsd;
      case 'cache_breaks':
        return p.breakCount;
      case 'tps_dur':
        return p.avgTotDurSec;
      case 'requests_ttft':
      default:
        return p.avgTtftSec;
    }
  }

  private formatBarAxis(val: number): string {
    switch (this.metricMode) {
      case 'tokens_cost':
        return formatCompactNumber(val, 1);
      case 'cache_breaks':
        return `${Math.round(val)}%`;
      case 'tps_dur':
        return `${Math.round(val)}`;
      case 'requests_ttft':
      default:
        return String(Math.round(val));
    }
  }

  private formatLineAxis(val: number): string {
    switch (this.metricMode) {
      case 'tokens_cost':
        return `$${val.toFixed(val >= 1 ? 2 : 3)}`;
      case 'cache_breaks':
        return String(Math.round(val));
      case 'tps_dur':
      case 'requests_ttft':
      default:
        return `${val.toFixed(1)}s`;
    }
  }

  private renderToolbar(modeMeta: (typeof CHART_MODES)[number], showLineToggle: boolean) {
    return html`
      <div
        class="chart-toolbar"
        role="toolbar"
        aria-label="Request trend chart options"
        aria-controls="req-trend-plot"
      >
        <div class="toolbar-group" role="group" aria-label="Trend chart metric">
          <m3e-button-group class="metric-group" variant="connected" size="extra-small">
            ${CHART_MODES.map(
              (m) => html`
                <m3e-button
                  variant="tonal"
                  size="extra-small"
                  toggle
                  value=${m.id}
                  .selected=${live(this.metricMode === m.id)}
                  @beforeinput=${(e: Event) => {
                    if (this.metricMode === m.id) e.preventDefault();
                  }}
                  @change=${(e: Event) => {
                    if ((e.currentTarget as M3eButtonElement).selected) {
                      this.setMetricMode(m.id);
                    }
                  }}
                >
                  ${m.label}
                </m3e-button>
              `
            )}
          </m3e-button-group>
        </div>
        ${showLineToggle
          ? html`
              <span class="tb-sep" role="separator" aria-orientation="vertical"></span>
              <div class="toolbar-group" role="group" aria-label="Trend line overlay">
                <m3e-filter-chip-set multi class="breakdown-chips" aria-label="Trend line overlay">
                  <m3e-filter-chip
                    class="overlay-chip"
                    variant="outlined"
                    .selected=${live(this.lineOverlayEnabled)}
                    @change=${(e: Event) => {
                      this.lineOverlayEnabled = (e.currentTarget as M3eFilterChipElement).selected;
                    }}
                  >
                    <span
                      slot="icon"
                      class="line-swatch"
                      style="--swatch-color:var(--md-sys-color-tertiary, #7d5260)"
                      aria-hidden="true"
                    ></span>
                    ${modeMeta.lineLabel}
                  </m3e-filter-chip>
                </m3e-filter-chip-set>
              </div>
            `
          : null}
      </div>
    `;
  }

  render() {
    const modeMeta = CHART_MODES.find((m) => m.id === this.metricMode) || CHART_MODES[0];

    if (!this.series || this.series.length === 0) {
      return html`
        <figure class="chart-shell" style="margin:0;">
          <div class="header">
            <div class="title-block">
              <h3 class="title">${modeMeta.title}</h3>
              <figcaption class="subtitle">No time-bucket data for current filter</figcaption>
            </div>
            ${this.renderToolbar(modeMeta, false)}
          </div>
          <div id="req-trend-plot" class="svg-measure"></div>
        </figure>
      `;
    }

    const showLine = this.lineOverlayEnabled && this.series.length > 0;
    const svgW = Math.max(360, this.containerWidth);
    const height = 152;
    const padL = 48;
    const padR = showLine ? 48 : 18;
    const padT = 14;
    const padB = 24;
    const plotW = Math.max(40, svgW - padL - padR);
    const plotH = height - padT - padB;

    let maxBar = this.metricMode === 'cache_breaks' ? 100 : 1;
    let maxLine =
      this.metricMode === 'tokens_cost'
        ? 0.01
        : this.metricMode === 'cache_breaks'
          ? 1
          : 0.5;
    for (const p of this.series) {
      const bv = this.getBarValue(p);
      const lv = this.getLineValue(p);
      if (bv > maxBar) maxBar = bv;
      if (lv > maxLine) maxLine = lv;
    }

    const slotW = plotW / this.series.length;
    const barW = Math.max(3, Math.min(20, slotW * 0.65));
    const linePts = this.series
      .map((p, i) => {
        const cx = padL + i * slotW + slotW / 2;
        const cy = padT + plotH - (this.getLineValue(p) / maxLine) * plotH;
        return `${cx.toFixed(1)},${cy.toFixed(1)}`;
      })
      .join(' ');
    const hovered = this.hoverIdx >= 0 ? this.series[this.hoverIdx] : null;
    const maxLabels = Math.max(4, Math.floor(plotW / 96));
    const xStep = Math.max(1, Math.ceil(this.series.length / maxLabels));

    return html`
      <figure class="chart-shell" style="margin:0;">
        <div class="header">
          <div class="title-block">
            <h3 class="title">${modeMeta.title}</h3>
            <figcaption class="subtitle">
              Click or press Enter on a bucket to filter that hour · Red dot = Cache Break
            </figcaption>
          </div>
          ${this.renderToolbar(modeMeta, true)}
        </div>

        <div class="legend-bar">
          <div class="legend">
            <span class="legend-item"><i class="dot" aria-hidden="true" style="background:var(--md-sys-color-primary-container)"></i>${modeMeta.barLabel}</span>
            <span class="legend-item"><i class="dot" aria-hidden="true" style="background:var(--aura-tier-break)"></i>Break</span>
          </div>
        </div>

        <div
          id="req-trend-plot"
          class="svg-measure"
          @mousemove=${(e: MouseEvent) =>
            this.onPointerMove(e, padL, padT, plotW, plotH, slotW, barW, this.series.length)}
          @mouseleave=${() => {
            this.hoverIdx = -1;
            this.hideChartTooltip();
          }}
        >
          <svg
            class="crisp"
            role="group"
            aria-label="${modeMeta.title} chart"
            width="${svgW}"
            height="${height}"
            viewBox="0 0 ${svgW} ${height}"
            preserveAspectRatio="xMidYMid meet"
          >
            <line x1="${padL}" y1="${padT + plotH}" x2="${svgW - padR}" y2="${padT + plotH}"
              stroke="var(--md-sys-color-outline-variant)" stroke-opacity="0.5" />
            <line x1="${padL}" y1="${padT}" x2="${svgW - padR}" y2="${padT}"
              stroke="var(--md-sys-color-outline-variant)" stroke-opacity="0.25" stroke-dasharray="3 3" />
            <text x="${padL - 6}" y="${padT + 9}" text-anchor="end" font-size="10"
              fill="var(--md-sys-color-on-surface-variant)">${this.formatBarAxis(maxBar)}</text>
            ${showLine
              ? svg`<text x="${svgW - padR + 6}" y="${padT + 9}" text-anchor="start" font-size="10"
                  fill="var(--md-sys-color-tertiary)">${this.formatLineAxis(maxLine)}</text>`
              : null}

            ${this.series.map((p, i) => {
              const barVal = this.getBarValue(p);
              const h = barVal > 0 ? Math.max(2, (barVal / maxBar) * plotH) : 2;
              const x = padL + i * slotW + (slotW - barW) / 2;
              const y = padT + plotH - h;
              const active = this.hoverIdx === i;
              const isSelected = this.selectedBucketTs > 0 && p.bucketStartTs === this.selectedBucketTs;
              const fillColor = isSelected
                ? 'var(--md-sys-color-primary)'
                : active
                  ? 'var(--md-sys-color-secondary)'
                  : 'var(--md-sys-color-primary-container)';
              const label = `${this.formatTs(p.bucketStartTs)}: ${modeMeta.barLabel} ${this.formatBarAxis(barVal)}, ${modeMeta.lineLabel} ${this.formatLineAxis(this.getLineValue(p))}${
                p.breakCount > 0 ? `, ${p.breakCount} cache breaks` : ''
              }`;
              return svg`
                <g
                  class="bucket-hit"
                  style="cursor:pointer"
                  tabindex="0"
                  role="button"
                  aria-label="${label}"
                  aria-pressed="${isSelected}"
                  @click=${() => this.emitBucketSelect(p)}
                  @focus=${() => {
                    this.hoverIdx = i;
                    this.showTooltipForIndex(i, padL, padT, slotW, barW);
                  }}
                  @blur=${() => {
                    if (this.hoverIdx === i) {
                      this.hoverIdx = -1;
                      this.hideChartTooltip();
                    }
                  }}
                  @keydown=${(e: KeyboardEvent) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      this.emitBucketSelect(p);
                    } else if (e.key === ' ') {
                      e.preventDefault();
                    }
                  }}
                  @keyup=${(e: KeyboardEvent) => {
                    if (e.key === ' ') {
                      this.emitBucketSelect(p);
                    }
                  }}
                >
                  <rect x="${padL + i * slotW}" y="${padT}" width="${slotW}" height="${plotH}" fill="transparent" />
                  <rect
                    class="bucket-focus-ring"
                    x="${x - 2}"
                    y="${padT}"
                    width="${barW + 4}"
                    height="${plotH}"
                    rx="4"
                    fill="none"
                  />
                  <rect x="${x}" y="${y}" width="${barW}" height="${h}" rx="3"
                    fill="${fillColor}"
                    stroke="${isSelected ? 'var(--md-sys-color-on-primary-container)' : 'none'}"
                    stroke-width="${isSelected ? '1.5' : '0'}" />
                  ${p.breakCount > 0
                    ? svg`<circle cx="${x + barW / 2}" cy="${padT + 4}" r="3.2" fill="var(--aura-tier-break)" />`
                    : null}
                  ${i % xStep === 0
                    ? svg`<text x="${x + barW / 2}" y="${height - 6}" text-anchor="middle" font-size="10"
                        fill="var(--md-sys-color-on-surface-variant)">${this.formatTs(p.bucketStartTs)}</text>`
                    : null}
                </g>
              `;
            })}

            ${showLine && this.series.length > 1
              ? svg`<polyline fill="none" stroke="var(--md-sys-color-tertiary, #7d5260)" stroke-width="2"
                  stroke-linecap="round" stroke-linejoin="round" points="${linePts}" />`
              : null}
            ${showLine && hovered
              ? svg`<circle cx="${padL + this.hoverIdx * slotW + slotW / 2}"
                  cy="${padT + plotH - (this.getLineValue(hovered) / maxLine) * plotH}"
                  r="4" fill="var(--md-sys-color-tertiary)" stroke="var(--md-sys-color-surface)" stroke-width="1.5" />`
              : null}
          </svg>

          <aura-chart-tooltip>
            ${hovered
              ? html`
                  <div class="tip-head">
                    <span>${this.formatTs(hovered.bucketStartTs)}</span>
                    ${hovered.breakCount > 0
                      ? html`<span style="color:var(--aura-tier-break)">${hovered.breakCount} breaks</span>`
                      : null}
                  </div>
                  <div class="tip-row"><span class="tip-k">Requests</span><span class="tip-v">${hovered.requests}</span></div>
                  <div class="tip-row"><span class="tip-k">Tokens</span><span class="tip-v">${formatCompactNumber(hovered.tokens)}</span></div>
                  <div class="tip-row"><span class="tip-k">Avg TTFT / Total</span><span class="tip-v">${hovered.avgTtftSec.toFixed(2)}s · ${hovered.avgTotDurSec.toFixed(2)}s</span></div>
                  <div class="tip-row"><span class="tip-k">TPS / Hit</span><span class="tip-v">${hovered.weightedTps} · ${hovered.cacheEfficiency}%</span></div>
                  <div class="tip-row"><span class="tip-k">Cost</span><span class="tip-v">$${hovered.costUsd.toFixed(4)}</span></div>
                `
              : null}
          </aura-chart-tooltip>
        </div>
      </figure>
    `;
  }
}
