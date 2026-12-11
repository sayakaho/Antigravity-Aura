import { html, svg } from 'lit';
import { live } from 'lit/directives/live.js';
import '@m3e/web/button-group';
import '@m3e/web/chips';
import type { M3eFilterChipElement } from '@m3e/web/chips';
import { computePercentile } from '../../../shared/analytics/math';
import { formatFullNumber } from '../../../shared/format';
import {
  renderConnectedToggleButtons,
  ResponsiveSvgChartElement,
  SHARED_CHART_STYLES,
  SHARED_CHART_TOOLBAR_STYLES
} from './shared';

export type ScatterScaleMode = 'p95' | 'all';

type LatencySample = { ttft: number; totDur: number; outTok: number; speed: number };

interface ScatterPoint {
  s: LatencySample;
  x: number;
  y: number;
  r: number;
}

interface ScatterDerived {
  validCount: number;
  p50Ttft: number;
  p95Ttft: number;
  p50Lat: number;
  p95Lat: number;
  maxX: number;
  maxY: number;
  svgW: number;
  height: number;
  padL: number;
  padR: number;
  padT: number;
  plotW: number;
  plotH: number;
  diagX2: number;
  diagY2: number;
  pts: ScatterPoint[];
}

const SCALE_OPTIONS: ReadonlyArray<{ value: ScatterScaleMode; label: string }> = [
  { value: 'p95', label: 'P95 Focus' },
  { value: 'all', label: 'All Turns' }
];

export class AuraLatencyScatterChartElement extends ResponsiveSvgChartElement {
  static properties = {
    ...ResponsiveSvgChartElement.properties,
    samples: { type: Array },
    heading: { type: String },
    hoverSampleIdx: { type: Number, state: true },
    scaleMode: { type: String, state: true },
    showPercentiles: { type: Boolean, state: true },
    showDiagonal: { type: Boolean, state: true }
  };

  static styles = [SHARED_CHART_STYLES, SHARED_CHART_TOOLBAR_STYLES];

  declare samples: LatencySample[];
  declare heading: string;
  declare hoverSampleIdx: number;
  declare scaleMode: ScatterScaleMode;
  declare showPercentiles: boolean;
  declare showDiagonal: boolean;

  private derived: ScatterDerived | null = null;

  constructor() {
    super();
    this.samples = [];
    this.heading = 'Latency vs. TTFT Distribution';
    this.hoverSampleIdx = -1;
    this.scaleMode = 'p95';
    this.showPercentiles = true;
    this.showDiagonal = true;
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    if (
      !this.derived ||
      changed.has('samples') ||
      changed.has('scaleMode') ||
      changed.has('showPercentiles') ||
      changed.has('containerWidth')
    ) {
      this.derived = this.computeDerived();
      if (this.hoverSampleIdx >= (this.derived?.pts.length ?? 0)) this.hoverSampleIdx = -1;
    }
  }

  private computeDerived(): ScatterDerived | null {
    if (!this.samples || this.samples.length === 0) return null;
    const valid = this.samples.slice(-300).filter((s) => s.ttft >= 0 && s.totDur > 0);
    if (valid.length === 0) return null;

    const ttftList = valid.map((s) => s.ttft);
    const latList = valid.map((s) => s.totDur);
    const p50Ttft = computePercentile(ttftList, 0.5);
    const p95Ttft = computePercentile(ttftList, 0.95);
    const p50Lat = computePercentile(latList, 0.5);
    const p95Lat = computePercentile(latList, 0.95);

    const maxX =
      this.scaleMode === 'all'
        ? Math.max(5, Math.ceil((Math.max(...ttftList, 1) * 1.08) / 5) * 5)
        : Math.max(15, Math.ceil((p95Ttft * 1.55) / 5) * 5);
    const maxY =
      this.scaleMode === 'all'
        ? Math.max(10, Math.ceil((Math.max(...latList, 1) * 1.08) / 5) * 5)
        : Math.max(25, Math.ceil((p95Lat * 1.55) / 5) * 5);

    const svgW = Math.max(320, this.containerWidth);
    const height = 256;
    const padL = 48;
    const padR = this.showPercentiles ? 54 : 20;
    const padT = this.showPercentiles ? 38 : 16;
    const padB = 28;
    const plotW = Math.max(40, svgW - padL - padR);
    const plotH = height - padT - padB;

    const pts: ScatterPoint[] = [];
    for (const s of valid) {
      if (s.ttft <= maxX && s.totDur <= maxY) {
        pts.push({
          s,
          x: padL + (s.ttft / maxX) * plotW,
          y: padT + plotH - (s.totDur / maxY) * plotH,
          r: Math.max(3.2, Math.min(8, 3 + Math.sqrt(Math.max(0, s.outTok)) / 26))
        });
      }
    }

    const diagMax = Math.min(maxX, maxY);
    return {
      validCount: valid.length,
      p50Ttft,
      p95Ttft,
      p50Lat,
      p95Lat,
      maxX,
      maxY,
      svgW,
      height,
      padL,
      padR,
      padT,
      plotW,
      plotH,
      diagX2: padL + (diagMax / maxX) * plotW,
      diagY2: padT + plotH - (diagMax / maxY) * plotH,
      pts
    };
  }

  private findNearestSample(e: MouseEvent, measureEl: HTMLElement) {
    const pts = this.derived?.pts;
    if (!pts || pts.length === 0) return;
    const rect = this.getPointerRect(measureEl);
    if (!rect) return;
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    let bestIdx = -1;
    let bestDistSq = 26 * 26;
    for (let i = 0; i < pts.length; i++) {
      const dx = mx - pts[i].x;
      const dy = my - pts[i].y;
      const dSq = dx * dx + dy * dy;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }
    if (this.hoverSampleIdx === bestIdx) return;
    this.hoverSampleIdx = bestIdx;
    if (bestIdx >= 0) {
      const pt = pts[bestIdx];
      const cx = rect.left + pt.x;
      const cy = rect.top + pt.y;
      this.positionChartTooltip({ left: cx - pt.r, right: cx + pt.r, top: cy - pt.r - 4 });
    } else {
      this.hideChartTooltip();
    }
  }

  private renderToolbar() {
    return html`
      <div class="chart-toolbar" role="toolbar" aria-label="Latency scatter chart options" aria-controls="latency-scatter-plot">
        <div class="toolbar-group" role="group" aria-label="Axis scale">
          <m3e-button-group class="metric-group" variant="connected" size="extra-small" aria-label="Axis scale">
            ${renderConnectedToggleButtons({
              value: this.scaleMode,
              options: SCALE_OPTIONS,
              onChange: (next) => {
                this.scaleMode = next;
              }
            })}
          </m3e-button-group>
        </div>
        <span class="tb-sep" role="separator" aria-orientation="vertical"></span>
        <div class="toolbar-group" role="group" aria-label="Reference overlays">
          <m3e-filter-chip-set multi class="breakdown-chips" aria-label="Scatter reference guides">
            <m3e-filter-chip
              value="percentiles"
              .selected=${live(this.showPercentiles)}
              @change=${(e: Event) => {
                this.showPercentiles = (e.currentTarget as M3eFilterChipElement).selected;
              }}
            >
              P50 / P95
            </m3e-filter-chip>
            <m3e-filter-chip
              value="diagonal"
              .selected=${live(this.showDiagonal)}
              @change=${(e: Event) => {
                this.showDiagonal = (e.currentTarget as M3eFilterChipElement).selected;
              }}
            >
              y = x Line
            </m3e-filter-chip>
          </m3e-filter-chip-set>
        </div>
      </div>
    `;
  }

  render() {
    const d = this.derived;
    if (!d) {
      return html`
        <div class="chart-shell">
          <div class="header"><div class="title-block"><h2 class="title">${this.heading}</h2></div></div>
          <div class="svg-measure">
            <div class="empty">${!this.samples?.length ? 'No turn latency samples in range.' : 'No valid latency samples in range.'}</div>
          </div>
        </div>
      `;
    }

    const hovered = this.hoverSampleIdx >= 0 ? d.pts[this.hoverSampleIdx] : null;
    const refBands = [
      { label: 'P50', color: '#3B82F6', ttft: d.p50Ttft, lat: d.p50Lat },
      { label: 'P95', color: '#F59E0B', ttft: d.p95Ttft, lat: d.p95Lat }
    ];

    return html`
      <div class="chart-shell">
        <div class="header">
          <div class="title-block">
            <h2 class="title">${this.heading}</h2>
            <div class="subtitle">X: TTFT (s) · Y: Total Duration (s) · Plotting ${d.pts.length} of ${d.validCount} turns</div>
          </div>
          ${this.renderToolbar()}
        </div>

        <div class="legend-bar">
          <div class="legend tabular-nums">
            <span class="legend-item"><i class="dot" aria-hidden="true" style="background:var(--md-sys-color-primary)"></i>Turns</span>
            ${this.showPercentiles
              ? html`
                  <span class="legend-item" style="color:#3B82F6;font-weight:600;"><i class="dot" aria-hidden="true" style="background:#3B82F6"></i>P50 (${d.p50Ttft.toFixed(1)}s · ${d.p50Lat.toFixed(1)}s)</span>
                  <span class="legend-item" style="color:#F59E0B;font-weight:600;"><i class="dot" aria-hidden="true" style="background:#F59E0B"></i>P95 (${d.p95Ttft.toFixed(1)}s · ${d.p95Lat.toFixed(1)}s)</span>
                `
              : null}
            ${this.showDiagonal
              ? html`<span class="legend-item"><i class="dot" aria-hidden="true" style="background:var(--md-sys-color-on-surface-variant)"></i>y = x (0 stream)</span>`
              : null}
          </div>
        </div>

        <div
          id="latency-scatter-plot"
          class="svg-measure"
          @pointerenter=${(e: PointerEvent) => this.refreshPointerRect(e.currentTarget as HTMLElement)}
          @mousemove=${(e: MouseEvent) => this.findNearestSample(e, e.currentTarget as HTMLElement)}
          @mouseleave=${() => {
            this.hoverSampleIdx = -1;
            this.invalidatePointerRect();
            this.hideChartTooltip();
          }}
        >
          <svg
            class="crisp"
            width="${d.svgW}"
            height="${d.height}"
            viewBox="0 0 ${d.svgW} ${d.height}"
            preserveAspectRatio="xMidYMid meet"
            role="img"
            aria-label="Latency versus TTFT scatter plot for ${d.pts.length} turns, P50 ${d.p50Lat.toFixed(1)}s, P95 ${d.p95Lat.toFixed(1)}s"
            style="cursor:crosshair"
          >
            ${[0.25, 0.5, 0.75, 1].map((f) => {
              const y = d.padT + d.plotH * (1 - f);
              return svg`
                <line x1="${d.padL}" y1="${y}" x2="${d.svgW - d.padR}" y2="${y}" stroke="var(--md-sys-color-outline-variant)" stroke-opacity="0.28" stroke-dasharray="3 3" />
                <text x="${d.padL - 8}" y="${y + 3.5}" text-anchor="end" font-size="10" fill="var(--md-sys-color-on-surface-variant)">${Math.round(d.maxY * f)}s</text>
              `;
            })}
            <line x1="${d.padL}" y1="${d.padT + d.plotH}" x2="${d.svgW - d.padR}" y2="${d.padT + d.plotH}" stroke="var(--md-sys-color-outline-variant)" stroke-opacity="0.5" />
            <line x1="${d.padL}" y1="${d.padT}" x2="${d.padL}" y2="${d.padT + d.plotH}" stroke="var(--md-sys-color-outline-variant)" stroke-opacity="0.5" />

            ${[0.25, 0.5, 0.75, 1].map((f) => svg`
              <text x="${d.padL + d.plotW * f}" y="${d.height - 8}" text-anchor="${f === 1 ? 'end' : 'middle'}" font-size="10" fill="var(--md-sys-color-on-surface-variant)">${Math.round(d.maxX * f)}s</text>
            `)}

            ${this.showDiagonal
              ? svg`
                  <line x1="${d.padL}" y1="${d.padT + d.plotH}" x2="${d.diagX2}" y2="${d.diagY2}" stroke="var(--md-sys-color-on-surface-variant)" stroke-opacity="0.28" stroke-dasharray="4 4" />
                  <text x="${d.diagX2 - 4}" y="${d.diagY2 - 5}" text-anchor="end" font-size="9.5" fill="var(--md-sys-color-on-surface-variant)" opacity="0.65">y = x (0 stream)</text>
                `
              : null}

            ${this.showPercentiles
              ? refBands.map((ref, refIdx) => {
                  const px = d.padL + (Math.min(d.maxX, ref.ttft) / d.maxX) * d.plotW;
                  const py = d.padT + d.plotH - (Math.min(d.maxY, ref.lat) / d.maxY) * d.plotH;
                  const badgeX = Math.max(d.padL + 30, Math.min(d.svgW - d.padR - 30, px));
                  const badgeTop =
                    refIdx === 0
                      ? d.padT - 19
                      : (Math.abs(d.p95Ttft - d.p50Ttft) / d.maxX) * d.plotW < 62
                        ? d.padT - 35
                        : d.padT - 19;
                  const badgeY = Math.max(d.padT + 8, Math.min(d.padT + d.plotH - 8, py));
                  return svg`
                    <g opacity="0.92">
                      <line x1="${px}" y1="${d.padT}" x2="${px}" y2="${d.padT + d.plotH}" stroke="${ref.color}" stroke-width="1.3" stroke-dasharray="4 3" />
                      <line x1="${d.padL}" y1="${py}" x2="${d.svgW - d.padR}" y2="${py}" stroke="${ref.color}" stroke-width="1.3" stroke-dasharray="4 3" />
                      <rect x="${badgeX - 30}" y="${badgeTop}" width="60" height="15" rx="4" fill="${ref.color}" fill-opacity="0.16" stroke="${ref.color}" stroke-width="0.9" />
                      <text x="${badgeX}" y="${badgeTop + 10.5}" text-anchor="middle" font-size="9.5" font-weight="700" fill="${ref.color}">${ref.label} ${ref.ttft.toFixed(1)}s</text>
                      <rect x="${d.svgW - d.padR + 5}" y="${badgeY - 8}" width="44" height="16" rx="4" fill="${ref.color}" fill-opacity="0.16" stroke="${ref.color}" stroke-width="0.9" />
                      <text x="${d.svgW - d.padR + 27}" y="${badgeY + 3}" text-anchor="middle" font-size="9.5" font-weight="700" fill="${ref.color}">${ref.lat.toFixed(1)}s</text>
                    </g>
                  `;
                })
              : null}

            ${hovered
              ? svg`
                  <line x1="${hovered.x}" y1="${d.padT}" x2="${hovered.x}" y2="${d.padT + d.plotH}" stroke="var(--md-sys-color-primary)" stroke-opacity="0.45" stroke-dasharray="3 3" />
                  <line x1="${d.padL}" y1="${hovered.y}" x2="${d.svgW - d.padR}" y2="${hovered.y}" stroke="var(--md-sys-color-primary)" stroke-opacity="0.45" stroke-dasharray="3 3" />
                `
              : null}

            ${d.pts.map((pt, i) => {
              const active = i === this.hoverSampleIdx;
              return svg`
                <circle
                  cx="${pt.x.toFixed(1)}"
                  cy="${pt.y.toFixed(1)}"
                  r="${active ? (pt.r + 2.5).toFixed(1) : pt.r.toFixed(1)}"
                  fill="var(--md-sys-color-primary)"
                  fill-opacity="${active ? '0.92' : '0.46'}"
                  stroke="${active ? 'var(--md-sys-color-on-surface)' : 'var(--md-sys-color-primary)'}"
                  stroke-width="${active ? '1.8' : '1'}"
                />
              `;
            })}
          </svg>

          <aura-chart-tooltip>
            ${hovered
              ? html`
                  <div class="tip-head"><span>Turn Latency</span><span>${hovered.s.speed} tok/s</span></div>
                  <div class="tip-row"><span class="tip-k">TTFT</span><span class="tip-v">${hovered.s.ttft.toFixed(2)}s</span></div>
                  <div class="tip-row"><span class="tip-k">Stream</span><span class="tip-v">${Math.max(0, hovered.s.totDur - hovered.s.ttft).toFixed(2)}s</span></div>
                  <div class="tip-row"><span class="tip-k">Total Turn</span><span class="tip-v">${hovered.s.totDur.toFixed(2)}s</span></div>
                  <div class="tip-row"><span class="tip-k">Output Tokens</span><span class="tip-v">${formatFullNumber(hovered.s.outTok)}</span></div>
                `
              : null}
          </aura-chart-tooltip>
        </div>
      </div>
    `;
  }
}
