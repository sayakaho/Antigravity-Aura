import { css, html, svg } from 'lit';
import { live } from 'lit/directives/live.js';
import '@m3e/web/button-group';
import '@m3e/web/chips';
import type { M3eFilterChipElement } from '@m3e/web/chips';
import { formatCompactNumber } from '../../../shared/format';
import type { RequestsChartPoint } from '../../../types';
import {
  renderConnectedToggleButtons,
  ResponsiveSvgChartElement,
  SHARED_CHART_STYLES,
  SHARED_CHART_TOOLBAR_STYLES
} from './shared';

export type TrendChartMode = 'requests_ttft' | 'tokens_cost' | 'cache_breaks' | 'tps_dur';

interface ModeMeta {
  value: TrendChartMode;
  label: string;
  title: string;
  barLabel: string;
  lineLabel: string;
}

const CHART_MODES: ReadonlyArray<ModeMeta> = [
  { value: 'requests_ttft', label: 'Reqs / TTFT', title: 'Request Throughput & Avg TTFT', barLabel: 'Requests', lineLabel: 'Avg TTFT' },
  { value: 'tokens_cost', label: 'Tokens / Cost', title: 'Token Volume & Est. Cost', barLabel: 'Tokens', lineLabel: 'Cost ($)' },
  { value: 'cache_breaks', label: 'Cache / Breaks', title: 'Cache Hit Efficiency & Breaks', barLabel: 'Cache Hit %', lineLabel: 'Breaks' },
  { value: 'tps_dur', label: 'TPS / Total', title: 'Throughput (TPS) & Avg Total Duration', barLabel: 'Weighted TPS', lineLabel: 'Avg Total' }
];

const CHART_MODE_KEY = 'aura.web.reqChartMode.v1';

interface TrendDerived {
  modeMeta: ModeMeta;
  showLine: boolean;
  svgW: number;
  height: number;
  padL: number;
  padR: number;
  padT: number;
  plotW: number;
  plotH: number;
  maxBar: number;
  maxLine: number;
  slotW: number;
  barW: number;
  xStep: number;
  barVals: number[];
  lineVals: number[];
  tsLabels: string[];
  linePts: string;
}

function formatBucketTs(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts * 1000);
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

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
      .bucket-hit:focus { outline: none; }
      .bucket-hit:focus-visible .bucket-focus-ring {
        stroke: var(--md-sys-color-primary);
        stroke-width: 2;
        opacity: 1;
      }
      .bucket-focus-ring { opacity: 0; pointer-events: none; }
    `
  ];

  declare series: RequestsChartPoint[];
  declare selectedBucketTs: number;
  declare metricMode: TrendChartMode;
  declare hoverIdx: number;
  declare lineOverlayEnabled: boolean;

  private derived: TrendDerived | null = null;

  constructor() {
    super();
    this.series = [];
    this.selectedBucketTs = 0;
    this.metricMode = 'requests_ttft';
    this.hoverIdx = -1;
    this.lineOverlayEnabled = true;
    try {
      const saved = localStorage.getItem(CHART_MODE_KEY) as TrendChartMode | null;
      if (saved && CHART_MODES.some((m) => m.value === saved)) this.metricMode = saved;
    } catch {}
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    if (
      !this.derived ||
      changed.has('series') ||
      changed.has('metricMode') ||
      changed.has('lineOverlayEnabled') ||
      changed.has('containerWidth')
    ) {
      this.derived = this.computeDerived();
      if (changed.has('series') && this.hoverIdx >= (this.series?.length ?? 0)) this.hoverIdx = -1;
    }
  }

  private setMetricMode(mode: TrendChartMode): void {
    this.metricMode = mode;
    try {
      localStorage.setItem(CHART_MODE_KEY, mode);
    } catch {}
  }

  private getBarValue(p: RequestsChartPoint): number {
    switch (this.metricMode) {
      case 'tokens_cost': return p.tokens;
      case 'cache_breaks': return p.cacheEfficiency;
      case 'tps_dur': return p.weightedTps;
      default: return p.requests;
    }
  }

  private getLineValue(p: RequestsChartPoint): number {
    switch (this.metricMode) {
      case 'tokens_cost': return p.costUsd;
      case 'cache_breaks': return p.breakCount;
      case 'tps_dur': return p.avgTotDurSec;
      default: return p.avgTtftSec;
    }
  }

  private formatBarAxis(val: number): string {
    switch (this.metricMode) {
      case 'tokens_cost': return formatCompactNumber(val, 1);
      case 'cache_breaks': return `${Math.round(val)}%`;
      default: return String(Math.round(val));
    }
  }

  private formatLineAxis(val: number): string {
    if (this.metricMode === 'tokens_cost') return `$${val.toFixed(val >= 1 ? 2 : 3)}`;
    if (this.metricMode === 'cache_breaks') return String(Math.round(val));
    return `${val.toFixed(1)}s`;
  }

  private computeDerived(): TrendDerived {
    const modeMeta = CHART_MODES.find((m) => m.value === this.metricMode) || CHART_MODES[0];
    const series = this.series || [];
    const showLine = this.lineOverlayEnabled && series.length > 0;
    const svgW = Math.max(360, this.containerWidth);
    const height = 152;
    const padL = 48;
    const padR = showLine ? 48 : 18;
    const padT = 14;
    const padB = 24;
    const plotW = Math.max(40, svgW - padL - padR);
    const plotH = height - padT - padB;

    let maxBar = this.metricMode === 'cache_breaks' ? 100 : 1;
    let maxLine = this.metricMode === 'tokens_cost' ? 0.01 : this.metricMode === 'cache_breaks' ? 1 : 0.5;
    const barVals = new Array<number>(series.length);
    const lineVals = new Array<number>(series.length);
    const tsLabels = new Array<string>(series.length);

    for (let i = 0; i < series.length; i++) {
      const p = series[i];
      const bv = this.getBarValue(p);
      const lv = this.getLineValue(p);
      barVals[i] = bv;
      lineVals[i] = lv;
      tsLabels[i] = formatBucketTs(p.bucketStartTs);
      if (bv > maxBar) maxBar = bv;
      if (lv > maxLine) maxLine = lv;
    }

    const slotW = series.length > 0 ? plotW / series.length : plotW;
    const barW = Math.max(3, Math.min(20, slotW * 0.65));
    const xStep = Math.max(1, Math.ceil(series.length / Math.max(4, Math.floor(plotW / 96))));
    const linePts =
      showLine && series.length > 1
        ? series
            .map((_, i) => {
              const cx = padL + i * slotW + slotW / 2;
              const cy = padT + plotH - (lineVals[i] / maxLine) * plotH;
              return `${cx.toFixed(1)},${cy.toFixed(1)}`;
            })
            .join(' ')
        : '';

    return { modeMeta, showLine, svgW, height, padL, padR, padT, plotW, plotH, maxBar, maxLine, slotW, barW, xStep, barVals, lineVals, tsLabels, linePts };
  }

  private onPointerMove(e: MouseEvent, measureEl: HTMLElement) {
    const d = this.derived;
    const total = this.series.length;
    if (!d || total <= 0) return;
    const rect = this.getPointerRect(measureEl);
    if (!rect) return;
    const relY = e.clientY - rect.top;
    if (relY < d.padT - 4 || relY > d.padT + d.plotH + 4) {
      if (this.hoverIdx !== -1) this.hoverIdx = -1;
      this.hideChartTooltip();
      return;
    }
    const relX = e.clientX - rect.left - d.padL;
    if (relX < 0 || relX > d.plotW) {
      if (this.hoverIdx !== -1) this.hoverIdx = -1;
      this.hideChartTooltip();
      return;
    }
    const idx = Math.floor(relX / d.slotW);
    if (idx >= 0 && idx < total) {
      if (this.hoverIdx === idx) return;
      this.hoverIdx = idx;
      this.showTooltipForIndex(idx, rect);
    } else {
      if (this.hoverIdx !== -1) this.hoverIdx = -1;
      this.hideChartTooltip();
    }
  }

  private showTooltipForIndex(idx: number, rect?: DOMRect) {
    const d = this.derived;
    if (!d) return;
    const box = rect ?? this.getPointerRect(this.renderRoot.querySelector('.svg-measure') as HTMLElement | null);
    if (!box) return;
    const barLeft = box.left + d.padL + idx * d.slotW + (d.slotW - d.barW) / 2;
    this.positionChartTooltip({ left: barLeft, right: barLeft + d.barW, top: box.top + d.padT + 4 });
  }

  private emitBucketSelect(pt: RequestsChartPoint) {
    this.dispatchEvent(new CustomEvent('bucket-select', { detail: pt, bubbles: true, composed: true }));
  }

  private renderToolbar(modeMeta: ModeMeta, showLineToggle: boolean) {
    return html`
      <div class="chart-toolbar" role="toolbar" aria-label="Request trend chart options" aria-controls="req-trend-plot">
        <div class="toolbar-group" role="group" aria-label="Trend chart metric">
          <m3e-button-group class="metric-group" variant="connected" size="extra-small" aria-label="Trend chart metric">
            ${renderConnectedToggleButtons({
              value: this.metricMode,
              options: CHART_MODES,
              onChange: (next) => this.setMetricMode(next)
            })}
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
                    <span slot="icon" class="line-swatch" style="--swatch-color:var(--md-sys-color-tertiary, #7d5260)" aria-hidden="true"></span>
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
    const d = this.derived ?? this.computeDerived();
    if (!this.series || this.series.length === 0) {
      return html`
        <figure class="chart-shell" style="margin:0;">
          <div class="header">
            <div class="title-block">
              <h3 class="title">${d.modeMeta.title}</h3>
              <figcaption class="subtitle">No time-bucket data for current filter</figcaption>
            </div>
            ${this.renderToolbar(d.modeMeta, false)}
          </div>
          <div id="req-trend-plot" class="svg-measure"></div>
        </figure>
      `;
    }

    const hovered = this.hoverIdx >= 0 ? this.series[this.hoverIdx] : null;

    return html`
      <figure class="chart-shell" style="margin:0;">
        <div class="header">
          <div class="title-block">
            <h3 class="title">${d.modeMeta.title}</h3>
            <figcaption class="subtitle">Click or press Enter on a bucket to filter that hour · Red dot = Cache Break</figcaption>
          </div>
          ${this.renderToolbar(d.modeMeta, true)}
        </div>

        <div class="legend-bar">
          <div class="legend">
            <span class="legend-item"><i class="dot" aria-hidden="true" style="background:var(--md-sys-color-primary-container)"></i>${d.modeMeta.barLabel}</span>
            <span class="legend-item"><i class="dot" aria-hidden="true" style="background:var(--aura-tier-break)"></i>Break</span>
          </div>
        </div>

        <div
          id="req-trend-plot"
          class="svg-measure"
          @pointerenter=${(e: PointerEvent) => this.refreshPointerRect(e.currentTarget as HTMLElement)}
          @mousemove=${(e: MouseEvent) => this.onPointerMove(e, e.currentTarget as HTMLElement)}
          @mouseleave=${() => {
            this.hoverIdx = -1;
            this.invalidatePointerRect();
            this.hideChartTooltip();
          }}
        >
          <svg
            class="crisp"
            role="group"
            aria-label="${d.modeMeta.title} chart"
            width="${d.svgW}"
            height="${d.height}"
            viewBox="0 0 ${d.svgW} ${d.height}"
            preserveAspectRatio="xMidYMid meet"
          >
            <line x1="${d.padL}" y1="${d.padT + d.plotH}" x2="${d.svgW - d.padR}" y2="${d.padT + d.plotH}" stroke="var(--md-sys-color-outline-variant)" stroke-opacity="0.5" />
            <line x1="${d.padL}" y1="${d.padT}" x2="${d.svgW - d.padR}" y2="${d.padT}" stroke="var(--md-sys-color-outline-variant)" stroke-opacity="0.25" stroke-dasharray="3 3" />
            <text x="${d.padL - 6}" y="${d.padT + 9}" text-anchor="end" font-size="10" fill="var(--md-sys-color-on-surface-variant)">${this.formatBarAxis(d.maxBar)}</text>
            ${d.showLine
              ? svg`<text x="${d.svgW - d.padR + 6}" y="${d.padT + 9}" text-anchor="start" font-size="10" fill="var(--md-sys-color-tertiary)">${this.formatLineAxis(d.maxLine)}</text>`
              : null}

            ${this.series.map((p, i) => {
              const barVal = d.barVals[i];
              const h = barVal > 0 ? Math.max(2, (barVal / d.maxBar) * d.plotH) : 2;
              const x = d.padL + i * d.slotW + (d.slotW - d.barW) / 2;
              const y = d.padT + d.plotH - h;
              const active = this.hoverIdx === i;
              const isSelected = this.selectedBucketTs > 0 && p.bucketStartTs === this.selectedBucketTs;
              const fillColor = isSelected
                ? 'var(--md-sys-color-primary)'
                : active
                  ? 'var(--md-sys-color-secondary)'
                  : 'var(--md-sys-color-primary-container)';
              const label = `${d.tsLabels[i]}: ${d.modeMeta.barLabel} ${this.formatBarAxis(barVal)}, ${d.modeMeta.lineLabel} ${this.formatLineAxis(d.lineVals[i])}${p.breakCount > 0 ? `, ${p.breakCount} cache breaks` : ''}`;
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
                    this.showTooltipForIndex(i);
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
                    if (e.key === ' ') this.emitBucketSelect(p);
                  }}
                >
                  <rect x="${d.padL + i * d.slotW}" y="${d.padT}" width="${d.slotW}" height="${d.plotH}" fill="transparent" />
                  <rect class="bucket-focus-ring" x="${x - 2}" y="${d.padT}" width="${d.barW + 4}" height="${d.plotH}" rx="4" fill="none" />
                  <rect x="${x}" y="${y}" width="${d.barW}" height="${h}" rx="3" fill="${fillColor}" stroke="${isSelected ? 'var(--md-sys-color-on-primary-container)' : 'none'}" stroke-width="${isSelected ? '1.5' : '0'}" />
                  ${p.breakCount > 0 ? svg`<circle cx="${x + d.barW / 2}" cy="${d.padT + 4}" r="3.2" fill="var(--aura-tier-break)" />` : null}
                  ${i % d.xStep === 0
                    ? svg`<text x="${x + d.barW / 2}" y="${d.height - 6}" text-anchor="middle" font-size="10" fill="var(--md-sys-color-on-surface-variant)">${d.tsLabels[i]}</text>`
                    : null}
                </g>
              `;
            })}

            ${d.showLine && d.linePts
              ? svg`<polyline fill="none" stroke="var(--md-sys-color-tertiary, #7d5260)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${d.linePts}" />`
              : null}
            ${d.showLine && hovered
              ? svg`<circle cx="${d.padL + this.hoverIdx * d.slotW + d.slotW / 2}" cy="${d.padT + d.plotH - (d.lineVals[this.hoverIdx] / d.maxLine) * d.plotH}" r="4" fill="var(--md-sys-color-tertiary)" stroke="var(--md-sys-color-surface)" stroke-width="1.5" />`
              : null}
          </svg>

          <aura-chart-tooltip>
            ${hovered
              ? html`
                  <div class="tip-head">
                    <span>${d.tsLabels[this.hoverIdx]}</span>
                    ${hovered.breakCount > 0 ? html`<span style="color:var(--aura-tier-break)">${hovered.breakCount} breaks</span>` : null}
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
