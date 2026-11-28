import { html, svg } from 'lit';
import { formatCompactNumber } from '../../../shared/format';
import type { RequestsChartPoint } from '../../../types';
import { ResponsiveSvgChartElement, SHARED_CHART_STYLES } from './shared';

export class AuraRequestTrendChartElement extends ResponsiveSvgChartElement {
  static properties = {
    ...ResponsiveSvgChartElement.properties,
    series: { type: Array },
    hoverIdx: { type: Number, state: true }
  };

  static styles = [SHARED_CHART_STYLES];

  declare series: RequestsChartPoint[];
  declare hoverIdx: number;

  constructor() {
    super();
    this.series = [];
    this.hoverIdx = -1;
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
      const barLeft = rect.left + padL + idx * slotW + (slotW - barW) / 2;
      this.positionChartTooltip({
        left: barLeft,
        right: barLeft + barW,
        top: rect.top + padT + 4
      });
    } else {
      if (this.hoverIdx !== -1) this.hoverIdx = -1;
      this.hideChartTooltip();
    }
  }

  render() {
    if (!this.series || this.series.length === 0) {
      return html`
        <div class="chart-shell">
          <div class="header">
            <div>
              <h3 class="title">Request Throughput & Avg TTFT</h3>
              <div class="subtitle">No time-bucket data for current filter</div>
            </div>
          </div>
          <div class="svg-measure"></div>
        </div>
      `;
    }

    const svgW = Math.max(360, this.containerWidth);
    const height = 148;
    const padL = 42;
    const padR = 42;
    const padT = 14;
    const padB = 24;
    const plotW = Math.max(40, svgW - padL - padR);
    const plotH = height - padT - padB;

    let maxReqs = 1;
    let maxTtft = 0.5;
    for (const p of this.series) {
      if (p.requests > maxReqs) maxReqs = p.requests;
      if (p.avgTtftSec > maxTtft) maxTtft = p.avgTtftSec;
    }

    const slotW = plotW / this.series.length;
    const barW = Math.max(3, Math.min(20, slotW * 0.65));
    const ttftPts = this.series
      .map((p, i) => {
        const cx = padL + i * slotW + slotW / 2;
        const cy = padT + plotH - (p.avgTtftSec / maxTtft) * plotH;
        return `${cx.toFixed(1)},${cy.toFixed(1)}`;
      })
      .join(' ');
    const hovered = this.hoverIdx >= 0 ? this.series[this.hoverIdx] : null;
    const maxLabels = Math.max(4, Math.floor(plotW / 96));
    const xStep = Math.max(1, Math.ceil(this.series.length / maxLabels));

    return html`
      <div class="chart-shell">
        <div class="header">
          <div>
            <h3 class="title">Request Throughput & Avg TTFT</h3>
            <div class="subtitle">Click a bucket to narrow time range · Red dot = Cache Break</div>
          </div>
          <div class="legend">
            <span class="legend-item"><i class="dot" style="background:var(--md-sys-color-primary-container)"></i>Requests</span>
            <span class="legend-item"><i class="dot" style="background:var(--md-sys-color-tertiary)"></i>Avg TTFT</span>
            <span class="legend-item"><i class="dot" style="background:var(--aura-tier-break)"></i>Break</span>
          </div>
        </div>

        <div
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
              fill="var(--md-sys-color-on-surface-variant)">${maxReqs}</text>
            <text x="${svgW - padR + 6}" y="${padT + 9}" text-anchor="start" font-size="10"
              fill="var(--md-sys-color-tertiary)">${maxTtft.toFixed(1)}s</text>

            ${this.series.map((p, i) => {
              const h = Math.max(2, (p.requests / maxReqs) * plotH);
              const x = padL + i * slotW + (slotW - barW) / 2;
              const y = padT + plotH - h;
              const active = this.hoverIdx === i;
              return svg`
                <g style="cursor:pointer"
                  @click=${() => this.dispatchEvent(new CustomEvent('bucket-select', { detail: p, bubbles: true, composed: true }))}>
                  <rect x="${padL + i * slotW}" y="${padT}" width="${slotW}" height="${plotH}" fill="transparent" />
                  <rect x="${x}" y="${y}" width="${barW}" height="${h}" rx="3"
                    fill="${active ? 'var(--md-sys-color-primary)' : 'var(--md-sys-color-primary-container)'}" />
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

            ${this.series.length > 1
              ? svg`<polyline fill="none" stroke="var(--md-sys-color-tertiary, #7d5260)" stroke-width="2"
                  stroke-linecap="round" stroke-linejoin="round" points="${ttftPts}" />`
              : null}
            ${hovered
              ? svg`<circle cx="${padL + this.hoverIdx * slotW + slotW / 2}"
                  cy="${padT + plotH - (hovered.avgTtftSec / maxTtft) * plotH}"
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
                  <div class="tip-row"><span class="tip-k">Avg TTFT</span><span class="tip-v">${hovered.avgTtftSec.toFixed(2)}s</span></div>
                  <div class="tip-row"><span class="tip-k">TPS / Hit</span><span class="tip-v">${hovered.weightedTps} · ${hovered.cacheEfficiency}%</span></div>
                  <div class="tip-row"><span class="tip-k">Cost</span><span class="tip-v">$${hovered.costUsd.toFixed(4)}</span></div>
                `
              : null}
          </aura-chart-tooltip>
        </div>
      </div>
    `;
  }
}
