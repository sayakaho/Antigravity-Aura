import { css, html, LitElement, svg } from 'lit';
import { computePercentile } from '../../panel/analytics/charts-base';
import { getModelColor } from '../../shared/catalog';
import { formatCompactNumber, formatFullNumber } from '../../shared/format';
import type { RequestsChartPoint } from '../../types';

export interface TimelineBarItem {
  label: string;
  sublabel?: string;
  inTok: number;
  cacheRead: number;
  outTok: number;
  thinkTok: number;
  requests: number;
  tps?: number;
  ttft?: number;
  cacheHitPct?: number | null;
  isBreak?: boolean;
}

export interface DonutSliceItem {
  key: string;
  label: string;
  value: number;
  color: string;
  subtext?: string;
}

/**
 * Shared ResizeObserver hook class so every SVG chart renders in a crisp 1:1 CSS pixel
 * coordinate system (`viewBox="0 0 w h"`) without ever stretching labels or oval-izing circles.
 */
abstract class ResponsiveSvgChartElement extends LitElement {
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

const SHARED_CHART_STYLES = css`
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
  .float-tip {
    position: absolute;
    pointer-events: none;
    z-index: 20;
    min-width: 170px;
    max-width: 270px;
    padding: 10px 12px;
    border-radius: 14px;
    background: color-mix(in srgb, var(--md-sys-color-surface-container-highest, #e6e0e9) 96%, transparent);
    backdrop-filter: blur(8px);
    color: var(--md-sys-color-on-surface);
    border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 45%, transparent);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.14);
    font-size: 11.5px;
    line-height: 1.45;
    transform: translate(-50%, calc(-100% - 10px));
    transition: left 70ms linear, top 70ms linear;
  }
  .float-tip.flip-down {
    transform: translate(-50%, 14px);
  }
  .tip-head {
    font-weight: 700;
    margin-bottom: 5px;
    color: var(--md-sys-color-on-surface);
    display: flex;
    justify-content: space-between;
    gap: 8px;
  }
  .tip-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
  }
  .tip-k {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--md-sys-color-on-surface-variant);
  }
  .tip-v {
    font-weight: 600;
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

export class AuraTimelineChartElement extends ResponsiveSvgChartElement {
  static properties = {
    ...ResponsiveSvgChartElement.properties,
    items: { type: Array },
    title: { type: String },
    subtitle: { type: String },
    showCacheOverlay: { type: Boolean },
    hoverIdx: { type: Number, state: true },
    tipX: { type: Number, state: true },
    tipY: { type: Number, state: true }
  };

  static styles = [SHARED_CHART_STYLES];

  declare items: TimelineBarItem[];
  declare title: string;
  declare subtitle: string;
  declare showCacheOverlay: boolean;
  declare hoverIdx: number;
  declare tipX: number;
  declare tipY: number;

  constructor() {
    super();
    this.items = [];
    this.title = 'Activity Timeline';
    this.subtitle = '';
    this.showCacheOverlay = false;
    this.hoverIdx = -1;
    this.tipX = 0;
    this.tipY = 0;
  }

  private onPointerMove(e: MouseEvent, padL: number, slotW: number, totalItems: number) {
    const scrollEl = this.renderRoot.querySelector('.svg-scroll') as HTMLElement | null;
    const measureEl = this.renderRoot.querySelector('.svg-measure') as HTMLElement | null;
    if (!scrollEl || !measureEl) return;
    const rect = scrollEl.getBoundingClientRect();
    const relX = e.clientX - rect.left + scrollEl.scrollLeft - padL;
    const idx = Math.floor(relX / slotW);
    if (idx >= 0 && idx < totalItems) {
      this.hoverIdx = idx;
      const mRect = measureEl.getBoundingClientRect();
      this.tipX = Math.max(95, Math.min(mRect.width - 95, e.clientX - mRect.left));
      this.tipY = Math.max(24, e.clientY - mRect.top);
    } else {
      this.hoverIdx = -1;
    }
  }

  render() {
    if (!this.items || this.items.length === 0) {
      return html`
        <div class="chart-shell">
          <div class="header">
            <div>
              <h3 class="title">${this.title}</h3>
              ${this.subtitle ? html`<div class="subtitle">${this.subtitle}</div>` : null}
            </div>
          </div>
          <div class="svg-measure">
            <div class="empty">No timeline activity in this range.</div>
          </div>
        </div>
      `;
    }

    const boxW = Math.max(320, this.containerWidth);
    const padL = 50;
    const padR = this.showCacheOverlay ? 42 : 24;
    const padT = 16;
    const padB = 26;
    const minSlot = this.items.length > 80 ? 5 : 10;
    const svgW = Math.max(boxW, padL + padR + this.items.length * minSlot);
    const height = 224;
    const plotW = Math.max(40, svgW - padL - padR);
    const plotH = height - padT - padB;

    let maxTok = 1;
    for (const it of this.items) {
      const tot = it.inTok + it.cacheRead + it.outTok + it.thinkTok;
      if (tot > maxTok) maxTok = tot;
    }

    const slotW = plotW / this.items.length;
    const barW = Math.max(2.5, Math.min(28, slotW * 0.66));
    const maxLabels = Math.max(4, Math.floor(plotW / 72));
    const xLabelStep = Math.max(1, Math.ceil(this.items.length / maxLabels));

    const cachePts: string[] = [];
    this.items.forEach((it, idx) => {
      if (it.cacheHitPct !== null && it.cacheHitPct !== undefined) {
        const cx = padL + idx * slotW + slotW / 2;
        const cy = padT + plotH - (Math.max(0, Math.min(100, it.cacheHitPct)) / 100) * plotH;
        cachePts.push(`${cx.toFixed(1)},${cy.toFixed(1)}`);
      }
    });

    const hovered = this.hoverIdx >= 0 ? this.items[this.hoverIdx] : null;
    const hovCenterX = this.hoverIdx >= 0 ? padL + this.hoverIdx * slotW + slotW / 2 : 0;

    return html`
      <div class="chart-shell">
        <div class="header">
          <div>
            <h3 class="title">${this.title}</h3>
            ${this.subtitle ? html`<div class="subtitle">${this.subtitle}</div>` : null}
          </div>
          <div class="legend">
            <span class="legend-item"><i class="dot" style="background:var(--aura-tok-cache)"></i>Cache</span>
            <span class="legend-item"><i class="dot" style="background:var(--aura-tok-in)"></i>Input</span>
            <span class="legend-item"><i class="dot" style="background:var(--aura-tok-out)"></i>Output</span>
            <span class="legend-item"><i class="dot" style="background:var(--aura-tok-think)"></i>Think</span>
            ${this.showCacheOverlay
              ? html`<span class="legend-item"><i class="dot" style="background:var(--md-sys-color-primary)"></i>Cache Hit %</span>`
              : null}
          </div>
        </div>

        <div class="svg-measure" @mouseleave=${() => (this.hoverIdx = -1)}>
          <div
            class="svg-scroll"
            @mousemove=${(e: MouseEvent) => this.onPointerMove(e, padL, slotW, this.items.length)}
          >
            <svg
              class="crisp"
              width="${svgW}"
              height="${height}"
              viewBox="0 0 ${svgW} ${height}"
              preserveAspectRatio="xMidYMid meet"
            >
              ${[0.25, 0.5, 0.75, 1].map((frac) => {
                const y = padT + plotH * (1 - frac);
                return svg`
                  <line x1="${padL}" y1="${y}" x2="${svgW - padR}" y2="${y}"
                    stroke="var(--md-sys-color-outline-variant, #cac4d0)" stroke-opacity="0.35" stroke-dasharray="3 3" />
                  <text x="${padL - 8}" y="${y + 3.5}" text-anchor="end" font-size="10.5"
                    fill="var(--md-sys-color-on-surface-variant, #49454f)">${formatCompactNumber(maxTok * frac)}</text>
                  ${this.showCacheOverlay
                    ? svg`<text x="${svgW - padR + 6}" y="${y + 3.5}" text-anchor="start" font-size="10"
                        fill="var(--md-sys-color-primary)">${Math.round(frac * 100)}%</text>`
                    : null}
                `;
              })}
              <line x1="${padL}" y1="${padT + plotH}" x2="${svgW - padR}" y2="${padT + plotH}"
                stroke="var(--md-sys-color-outline-variant, #cac4d0)" stroke-opacity="0.55" />

              ${this.hoverIdx >= 0
                ? svg`<line x1="${hovCenterX}" y1="${padT}" x2="${hovCenterX}" y2="${padT + plotH}"
                    stroke="var(--md-sys-color-primary)" stroke-opacity="0.35" stroke-width="1.2" stroke-dasharray="3 3" />`
                : null}

              ${this.items.map((it, idx) => {
                const x = padL + idx * slotW + (slotW - barW) / 2;
                const segs = [
                  { val: it.cacheRead, color: 'var(--aura-tok-cache)' },
                  { val: it.inTok, color: 'var(--aura-tok-in)' },
                  { val: it.outTok, color: 'var(--aura-tok-out)' },
                  { val: it.thinkTok, color: 'var(--aura-tok-think)' }
                ];
                let curY = padT + plotH;
                const isHov = this.hoverIdx === idx;
                return svg`
                  <g style="cursor:crosshair">
                    <rect x="${padL + idx * slotW}" y="${padT}" width="${slotW}" height="${plotH}"
                      fill="${isHov ? 'var(--md-sys-color-surface-container-highest)' : 'transparent'}" opacity="0.5" rx="4" />
                    ${segs.map((seg) => {
                      if (seg.val <= 0) return null;
                      const h = Math.max(1.5, (seg.val / maxTok) * plotH);
                      curY -= h;
                      return svg`<rect x="${x}" y="${curY}" width="${barW}" height="${h}" fill="${seg.color}" rx="2"
                        opacity="${this.hoverIdx >= 0 && !isHov ? '0.68' : '1'}" />`;
                    })}
                    ${it.isBreak
                      ? svg`<circle cx="${x + barW / 2}" cy="${padT + 6}" r="3.5" fill="var(--aura-tier-break)" />`
                      : null}
                    ${idx % xLabelStep === 0
                      ? svg`<text x="${x + barW / 2}" y="${height - 6}" text-anchor="middle" font-size="10.5"
                          fill="var(--md-sys-color-on-surface-variant)">${it.label}</text>`
                      : null}
                  </g>
                `;
              })}

              ${this.showCacheOverlay && cachePts.length > 1
                ? svg`<polyline fill="none" stroke="var(--md-sys-color-primary, #6750a4)" stroke-width="2"
                    stroke-linecap="round" stroke-linejoin="round" points="${cachePts.join(' ')}" />`
                : null}
              ${this.showCacheOverlay &&
              hovered &&
              hovered.cacheHitPct !== null &&
              hovered.cacheHitPct !== undefined
                ? svg`<circle cx="${hovCenterX}"
                    cy="${padT + plotH - (Math.max(0, Math.min(100, hovered.cacheHitPct)) / 100) * plotH}"
                    r="4.5" fill="var(--md-sys-color-primary)" stroke="var(--md-sys-color-surface)" stroke-width="1.5" />`
                : null}
            </svg>
          </div>

          ${hovered
            ? html`
                <div
                  class="float-tip tabular-nums ${this.tipY < 96 ? 'flip-down' : ''}"
                  style="left:${this.tipX}px;top:${this.tipY}px;"
                >
                  <div class="tip-head">
                    <span>${hovered.label}${hovered.sublabel ? ` · ${hovered.sublabel}` : ''}</span>
                    ${hovered.isBreak
                      ? html`<span style="color:var(--aura-tier-break)">Break</span>`
                      : html`<span>${hovered.requests} reqs</span>`}
                  </div>
                  <div class="tip-row">
                    <span class="tip-k"><i class="dot" style="background:var(--aura-tok-cache)"></i>Cache</span>
                    <span class="tip-v">${formatFullNumber(hovered.cacheRead)}</span>
                  </div>
                  <div class="tip-row">
                    <span class="tip-k"><i class="dot" style="background:var(--aura-tok-in)"></i>Input</span>
                    <span class="tip-v">${formatFullNumber(hovered.inTok)}</span>
                  </div>
                  <div class="tip-row">
                    <span class="tip-k"><i class="dot" style="background:var(--aura-tok-out)"></i>Output</span>
                    <span class="tip-v">${formatFullNumber(hovered.outTok)}</span>
                  </div>
                  ${hovered.thinkTok > 0
                    ? html`
                        <div class="tip-row">
                          <span class="tip-k"><i class="dot" style="background:var(--aura-tok-think)"></i>Think</span>
                          <span class="tip-v">${formatFullNumber(hovered.thinkTok)}</span>
                        </div>
                      `
                    : null}
                  ${hovered.tps || hovered.ttft || hovered.cacheHitPct !== undefined
                    ? html`
                        <div style="margin-top:5px;padding-top:5px;border-top:1px solid color-mix(in srgb,var(--md-sys-color-outline-variant) 40%,transparent);display:flex;gap:10px;flex-wrap:wrap;font-size:11px;">
                          ${hovered.tps ? html`<span>TPS <b>${hovered.tps}</b></span>` : null}
                          ${hovered.ttft ? html`<span>TTFT <b>${hovered.ttft.toFixed(2)}s</b></span>` : null}
                          ${hovered.cacheHitPct !== null && hovered.cacheHitPct !== undefined
                            ? html`<span>Hit <b>${hovered.cacheHitPct.toFixed(1)}%</b></span>`
                            : null}
                        </div>
                      `
                    : null}
                </div>
              `
            : null}
        </div>
      </div>
    `;
  }
}

export class AuraRequestTrendChartElement extends ResponsiveSvgChartElement {
  static properties = {
    ...ResponsiveSvgChartElement.properties,
    series: { type: Array },
    hoverIdx: { type: Number, state: true },
    tipX: { type: Number, state: true },
    tipY: { type: Number, state: true }
  };

  static styles = [SHARED_CHART_STYLES];

  declare series: RequestsChartPoint[];
  declare hoverIdx: number;
  declare tipX: number;
  declare tipY: number;

  constructor() {
    super();
    this.series = [];
    this.hoverIdx = -1;
    this.tipX = 0;
    this.tipY = 0;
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

  private onPointerMove(e: MouseEvent, padL: number, slotW: number, total: number) {
    const measureEl = this.renderRoot.querySelector('.svg-measure') as HTMLElement | null;
    if (!measureEl) return;
    const rect = measureEl.getBoundingClientRect();
    const relX = e.clientX - rect.left - padL;
    const idx = Math.floor(relX / slotW);
    if (idx >= 0 && idx < total) {
      this.hoverIdx = idx;
      this.tipX = Math.max(95, Math.min(rect.width - 95, e.clientX - rect.left));
      this.tipY = Math.max(20, e.clientY - rect.top);
    } else {
      this.hoverIdx = -1;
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
          @mousemove=${(e: MouseEvent) => this.onPointerMove(e, padL, slotW, this.series.length)}
          @mouseleave=${() => (this.hoverIdx = -1)}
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

          ${hovered
            ? html`
                <div
                  class="float-tip tabular-nums ${this.tipY < 96 ? 'flip-down' : ''}"
                  style="left:${this.tipX}px;top:${this.tipY}px;"
                >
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
                </div>
              `
            : null}
        </div>
      </div>
    `;
  }
}

export class AuraSpeedTrendChartElement extends ResponsiveSvgChartElement {
  static properties = {
    ...ResponsiveSvgChartElement.properties,
    series: { type: Array },
    title: { type: String },
    hoverIdx: { type: Number, state: true },
    tipX: { type: Number, state: true },
    tipY: { type: Number, state: true }
  };

  static styles = [SHARED_CHART_STYLES];

  declare series: Array<{ label: string; models: Record<string, { modelName: string; tps: number }> }>;
  declare title: string;
  declare hoverIdx: number;
  declare tipX: number;
  declare tipY: number;

  constructor() {
    super();
    this.series = [];
    this.title = 'Model Speed Trends (TPS)';
    this.hoverIdx = -1;
    this.tipX = 0;
    this.tipY = 0;
  }

  private onPointerMove(e: MouseEvent, padL: number, plotW: number, len: number) {
    const measureEl = this.renderRoot.querySelector('.svg-measure') as HTMLElement | null;
    if (!measureEl || len <= 0) return;
    const rect = measureEl.getBoundingClientRect();
    const relX = e.clientX - rect.left - padL;
    if (relX < -8 || relX > plotW + 8) {
      this.hoverIdx = -1;
      return;
    }
    const clamped = Math.max(0, Math.min(plotW, relX));
    const idx = len === 1 ? 0 : Math.round((clamped / plotW) * (len - 1));
    this.hoverIdx = Math.max(0, Math.min(len - 1, idx));
    this.tipX = Math.max(105, Math.min(rect.width - 105, e.clientX - rect.left));
    this.tipY = Math.max(20, e.clientY - rect.top);
  }

  render() {
    if (!this.series || this.series.length === 0) {
      return html`
        <div class="chart-shell">
          <h3 class="title">${this.title}</h3>
          <div class="svg-measure"><div class="empty">No throughput samples in range.</div></div>
        </div>
      `;
    }

    const modelTotals = new Map<string, { modelName: string; count: number; maxTps: number }>();
    let globalMaxTps = 20;
    for (const slot of this.series) {
      for (const [mId, val] of Object.entries(slot.models)) {
        if (val.tps > globalMaxTps) globalMaxTps = val.tps;
        const cur = modelTotals.get(mId) || { modelName: val.modelName, count: 0, maxTps: 0 };
        cur.count++;
        if (val.tps > cur.maxTps) cur.maxTps = val.tps;
        modelTotals.set(mId, cur);
      }
    }

    const topModels = Array.from(modelTotals.entries())
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 6);

    const usedColors = new Set<string>();
    const colorMap = new Map<string, string>();
    topModels.forEach(([mId], i) => colorMap.set(mId, getModelColor(mId, i, usedColors)));

    const svgW = Math.max(320, this.containerWidth);
    const height = 236;
    const padL = 42;
    const padR = 26;
    const padT = 14;
    const padB = 26;
    const plotW = Math.max(40, svgW - padL - padR);
    const plotH = height - padT - padB;
    const xDenom = Math.max(1, this.series.length - 1);
    const maxLabels = Math.max(4, Math.floor(plotW / 76));
    const labelStep = Math.max(1, Math.ceil(this.series.length / maxLabels));

    const hovSlot = this.hoverIdx >= 0 ? this.series[this.hoverIdx] : null;
    const hovX = this.hoverIdx >= 0 ? padL + (this.hoverIdx / xDenom) * plotW : 0;
    const hovEntries = hovSlot
      ? topModels
          .map(([mId, meta]) => {
            const v = hovSlot.models[mId];
            return v ? { mId, modelName: meta.modelName, tps: v.tps, color: colorMap.get(mId) || '#3b82f6' } : null;
          })
          .filter((x): x is { mId: string; modelName: string; tps: number; color: string } => Boolean(x))
          .sort((a, b) => b.tps - a.tps)
      : [];

    return html`
      <div class="chart-shell">
        <div class="header">
          <div>
            <h3 class="title">${this.title}</h3>
            <div class="subtitle">Hover curve points to compare model generation speed (tok/s)</div>
          </div>
          <div class="legend">
            ${topModels.map(
              ([mId, meta]) => html`
                <span class="legend-item">
                  <i class="dot" style="background:${colorMap.get(mId)}"></i>
                  ${meta.modelName}
                </span>
              `
            )}
          </div>
        </div>

        <div
          class="svg-measure"
          @mousemove=${(e: MouseEvent) => this.onPointerMove(e, padL, plotW, this.series.length)}
          @mouseleave=${() => (this.hoverIdx = -1)}
        >
          <svg
            class="crisp"
            width="${svgW}"
            height="${height}"
            viewBox="0 0 ${svgW} ${height}"
            preserveAspectRatio="xMidYMid meet"
            style="cursor:crosshair"
          >
            ${[0.25, 0.5, 0.75, 1].map((f) => {
              const y = padT + plotH * (1 - f);
              return svg`
                <line x1="${padL}" y1="${y}" x2="${svgW - padR}" y2="${y}"
                  stroke="var(--md-sys-color-outline-variant)" stroke-opacity="0.35" stroke-dasharray="3 3" />
                <text x="${padL - 8}" y="${y + 3.5}" text-anchor="end" font-size="10"
                  fill="var(--md-sys-color-on-surface-variant)">${Math.round(globalMaxTps * f)}</text>
              `;
            })}
            <line x1="${padL}" y1="${padT + plotH}" x2="${svgW - padR}" y2="${padT + plotH}"
              stroke="var(--md-sys-color-outline-variant)" stroke-opacity="0.5" />

            ${this.hoverIdx >= 0
              ? svg`<line x1="${hovX}" y1="${padT}" x2="${hovX}" y2="${padT + plotH}"
                  stroke="var(--md-sys-color-primary)" stroke-opacity="0.4" stroke-width="1.2" stroke-dasharray="3 3" />`
              : null}

            ${topModels.map(([mId]) => {
              const color = colorMap.get(mId) || '#3b82f6';
              const segments: string[][] = [];
              let curr: string[] = [];
              this.series.forEach((slot, idx) => {
                const m = slot.models[mId];
                if (m && m.tps > 0) {
                  const x = padL + (idx / xDenom) * plotW;
                  const y = padT + plotH - (m.tps / globalMaxTps) * plotH;
                  curr.push(`${x.toFixed(1)},${y.toFixed(1)}`);
                } else if (curr.length > 0) {
                  segments.push(curr);
                  curr = [];
                }
              });
              if (curr.length > 0) segments.push(curr);

              return svg`
                ${segments.map((pts) =>
                  pts.length > 1
                    ? svg`<polyline fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" points="${pts.join(' ')}" />`
                    : null
                )}
                ${this.series.map((slot, idx) => {
                  const m = slot.models[mId];
                  if (!m || m.tps <= 0) return null;
                  const x = padL + (idx / xDenom) * plotW;
                  const y = padT + plotH - (m.tps / globalMaxTps) * plotH;
                  const active = this.hoverIdx === idx;
                  return svg`
                    <circle cx="${x}" cy="${y}" r="${active ? 5 : 3}" fill="${color}"
                      stroke="${active ? 'var(--md-sys-color-surface)' : 'none'}" stroke-width="1.8" />
                  `;
                })}
              `;
            })}

            ${this.series.map((slot, idx) => {
              if (idx % labelStep !== 0 && idx !== this.series.length - 1) return null;
              if (idx !== this.series.length - 1 && this.series.length - 1 - idx < labelStep * 0.6) {
                return null;
              }
              const x = padL + (idx / xDenom) * plotW;
              const anchor = idx === 0 ? 'start' : idx === this.series.length - 1 ? 'end' : 'middle';
              return svg`<text x="${x}" y="${height - 6}" text-anchor="${anchor}" font-size="10.5"
                fill="var(--md-sys-color-on-surface-variant)">${slot.label}</text>`;
            })}
          </svg>

          ${hovSlot && hovEntries.length > 0
            ? html`
                <div
                  class="float-tip tabular-nums ${this.tipY < 96 ? 'flip-down' : ''}"
                  style="left:${this.tipX}px;top:${this.tipY}px;"
                >
                  <div class="tip-head"><span>${hovSlot.label}</span><span>TPS</span></div>
                  ${hovEntries.map(
                    (e) => html`
                      <div class="tip-row">
                        <span class="tip-k"><i class="dot" style="background:${e.color}"></i>${e.modelName}</span>
                        <span class="tip-v">${e.tps}</span>
                      </div>
                    `
                  )}
                </div>
              `
            : null}
        </div>
      </div>
    `;
  }
}

export class AuraLatencyScatterChartElement extends ResponsiveSvgChartElement {
  static properties = {
    ...ResponsiveSvgChartElement.properties,
    samples: { type: Array },
    hoverSampleIdx: { type: Number, state: true },
    tipX: { type: Number, state: true },
    tipY: { type: Number, state: true }
  };

  static styles = [SHARED_CHART_STYLES];

  declare samples: Array<{ ttft: number; totDur: number; outTok: number; speed: number }>;
  declare hoverSampleIdx: number;
  declare tipX: number;
  declare tipY: number;

  constructor() {
    super();
    this.samples = [];
    this.hoverSampleIdx = -1;
    this.tipX = 0;
    this.tipY = 0;
  }

  private findNearestSample(
    e: MouseEvent,
    coords: Array<{ x: number; y: number }>,
    measureEl: HTMLElement
  ) {
    const rect = measureEl.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    let bestIdx = -1;
    let bestDist = 26; // generous hit radius in CSS px
    for (let i = 0; i < coords.length; i++) {
      const d = Math.hypot(mx - coords[i].x, my - coords[i].y);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    this.hoverSampleIdx = bestIdx;
    if (bestIdx >= 0) {
      this.tipX = Math.max(95, Math.min(rect.width - 95, coords[bestIdx].x));
      this.tipY = Math.max(20, coords[bestIdx].y);
    }
  }

  render() {
    if (!this.samples || this.samples.length === 0) {
      return html`
        <div class="chart-shell">
          <h3 class="title">Latency vs. TTFT Distribution</h3>
          <div class="svg-measure"><div class="empty">No turn latency samples in range.</div></div>
        </div>
      `;
    }

    const capped = this.samples.slice(-300);
    const valid = capped.filter((s) => s.ttft >= 0 && s.totDur > 0);
    if (valid.length === 0) {
      return html`
        <div class="chart-shell">
          <h3 class="title">Latency vs. TTFT Distribution</h3>
          <div class="svg-measure"><div class="empty">No valid latency samples in range.</div></div>
        </div>
      `;
    }

    const ttftList = valid.map((s) => s.ttft);
    const latList = valid.map((s) => s.totDur);
    const p50Ttft = computePercentile(ttftList, 0.5);
    const p95Ttft = computePercentile(ttftList, 0.95);
    const p50Lat = computePercentile(latList, 0.5);
    const p95Lat = computePercentile(latList, 0.95);

    const maxX = Math.max(15, Math.ceil((p95Ttft * 1.55) / 5) * 5);
    const maxY = Math.max(25, Math.ceil((p95Lat * 1.55) / 5) * 5);
    const inBounds = valid.filter((s) => s.ttft <= maxX && s.totDur <= maxY);

    const svgW = Math.max(320, this.containerWidth);
    const height = 256;
    const padL = 48;
    const padR = 54;
    const padT = 38;
    const padB = 28;
    const plotW = Math.max(40, svgW - padL - padR);
    const plotH = height - padT - padB;

    const pts = inBounds.map((s) => ({
      s,
      x: padL + (s.ttft / maxX) * plotW,
      y: padT + plotH - (s.totDur / maxY) * plotH,
      r: Math.max(3.2, Math.min(8, 3 + Math.sqrt(Math.max(0, s.outTok)) / 26))
    }));
    const hovered = this.hoverSampleIdx >= 0 ? pts[this.hoverSampleIdx] : null;

    const diagMax = Math.min(maxX, maxY);
    const diagX2 = padL + (diagMax / maxX) * plotW;
    const diagY2 = padT + plotH - (diagMax / maxY) * plotH;

    const refBands = [
      { label: 'P50', color: '#3B82F6', ttft: p50Ttft, lat: p50Lat },
      { label: 'P95', color: '#F59E0B', ttft: p95Ttft, lat: p95Lat }
    ];

    return html`
      <div class="chart-shell">
        <div class="header">
          <div>
            <h3 class="title">Latency vs. TTFT Distribution</h3>
            <div class="subtitle">
              X: TTFT (s) · Y: Total Duration (s) · Plotting ${inBounds.length} of ${valid.length} turns
            </div>
          </div>
          <div class="legend tabular-nums">
            <span class="legend-item"><i class="dot" style="background:var(--md-sys-color-primary)"></i>Turns</span>
            <span class="legend-item" style="color:#3B82F6;font-weight:600;">
              <i class="dot" style="background:#3B82F6"></i>
              P50 (${p50Ttft.toFixed(1)}s · ${p50Lat.toFixed(1)}s)
            </span>
            <span class="legend-item" style="color:#F59E0B;font-weight:600;">
              <i class="dot" style="background:#F59E0B"></i>
              P95 (${p95Ttft.toFixed(1)}s · ${p95Lat.toFixed(1)}s)
            </span>
          </div>
        </div>

        <div
          class="svg-measure"
          @mousemove=${(e: MouseEvent) =>
            this.findNearestSample(e, pts, e.currentTarget as HTMLElement)}
          @mouseleave=${() => (this.hoverSampleIdx = -1)}
        >
          <svg
            class="crisp"
            width="${svgW}"
            height="${height}"
            viewBox="0 0 ${svgW} ${height}"
            preserveAspectRatio="xMidYMid meet"
            style="cursor:crosshair"
          >
            ${[0.25, 0.5, 0.75, 1].map((f) => {
              const y = padT + plotH * (1 - f);
              return svg`
                <line x1="${padL}" y1="${y}" x2="${svgW - padR}" y2="${y}"
                  stroke="var(--md-sys-color-outline-variant)" stroke-opacity="0.28" stroke-dasharray="3 3" />
                <text x="${padL - 8}" y="${y + 3.5}" text-anchor="end" font-size="10"
                  fill="var(--md-sys-color-on-surface-variant)">${Math.round(maxY * f)}s</text>
              `;
            })}
            <line x1="${padL}" y1="${padT + plotH}" x2="${svgW - padR}" y2="${padT + plotH}"
              stroke="var(--md-sys-color-outline-variant)" stroke-opacity="0.5" />
            <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}"
              stroke="var(--md-sys-color-outline-variant)" stroke-opacity="0.5" />

            ${[0.25, 0.5, 0.75, 1].map((f) => {
              const x = padL + plotW * f;
              return svg`
                <text x="${x}" y="${height - 8}" text-anchor="${f === 1 ? 'end' : 'middle'}" font-size="10"
                  fill="var(--md-sys-color-on-surface-variant)">${Math.round(maxX * f)}s</text>
              `;
            })}

            <!-- y = x Zero-Stream diagonal -->
            <line x1="${padL}" y1="${padT + plotH}" x2="${diagX2}" y2="${diagY2}"
              stroke="var(--md-sys-color-on-surface-variant)" stroke-opacity="0.28" stroke-dasharray="4 4" />
            <text x="${diagX2 - 4}" y="${diagY2 - 5}" text-anchor="end" font-size="9.5"
              fill="var(--md-sys-color-on-surface-variant)" opacity="0.65">y = x (0 stream)</text>

            <!-- P50 & P95 vertical/horizontal percentile lines -->
            ${refBands.map((ref, refIdx) => {
              const px = padL + (Math.min(maxX, ref.ttft) / maxX) * plotW;
              const py = padT + plotH - (Math.min(maxY, ref.lat) / maxY) * plotH;
              const badgeX = Math.max(padL + 30, Math.min(svgW - padR - 30, px));
              const badgeTop = refIdx === 0 ? padT - 19 : Math.abs(p95Ttft - p50Ttft) / maxX * plotW < 62 ? padT - 35 : padT - 19;
              const badgeY = Math.max(padT + 8, Math.min(padT + plotH - 8, py));
              return svg`
                <g opacity="0.92">
                  <line x1="${px}" y1="${padT}" x2="${px}" y2="${padT + plotH}"
                    stroke="${ref.color}" stroke-width="1.3" stroke-dasharray="4 3" />
                  <line x1="${padL}" y1="${py}" x2="${svgW - padR}" y2="${py}"
                    stroke="${ref.color}" stroke-width="1.3" stroke-dasharray="4 3" />
                  <rect x="${badgeX - 30}" y="${badgeTop}" width="60" height="15" rx="4"
                    fill="${ref.color}" fill-opacity="0.16" stroke="${ref.color}" stroke-width="0.9" />
                  <text x="${badgeX}" y="${badgeTop + 10.5}" text-anchor="middle" font-size="9.5" font-weight="700"
                    fill="${ref.color}">${ref.label} ${ref.ttft.toFixed(1)}s</text>
                  <rect x="${svgW - padR + 5}" y="${badgeY - 8}" width="44" height="16" rx="4"
                    fill="${ref.color}" fill-opacity="0.16" stroke="${ref.color}" stroke-width="0.9" />
                  <text x="${svgW - padR + 27}" y="${badgeY + 3}" text-anchor="middle" font-size="9.5" font-weight="700"
                    fill="${ref.color}">${ref.lat.toFixed(1)}s</text>
                </g>
              `;
            })}

            ${hovered
              ? svg`
                  <line x1="${hovered.x}" y1="${padT}" x2="${hovered.x}" y2="${padT + plotH}"
                    stroke="var(--md-sys-color-primary)" stroke-opacity="0.45" stroke-dasharray="3 3" />
                  <line x1="${padL}" y1="${hovered.y}" x2="${svgW - padR}" y2="${hovered.y}"
                    stroke="var(--md-sys-color-primary)" stroke-opacity="0.45" stroke-dasharray="3 3" />
                `
              : null}

            ${pts.map((pt, i) => {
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

          ${hovered
            ? html`
                <div
                  class="float-tip tabular-nums ${this.tipY < 105 ? 'flip-down' : ''}"
                  style="left:${this.tipX}px;top:${this.tipY}px;"
                >
                  <div class="tip-head"><span>Turn Latency</span><span>${hovered.s.speed} tok/s</span></div>
                  <div class="tip-row"><span class="tip-k">TTFT</span><span class="tip-v">${hovered.s.ttft.toFixed(2)}s</span></div>
                  <div class="tip-row"><span class="tip-k">Total Turn</span><span class="tip-v">${hovered.s.totDur.toFixed(2)}s</span></div>
                  <div class="tip-row"><span class="tip-k">Output Tokens</span><span class="tip-v">${formatFullNumber(hovered.s.outTok)}</span></div>
                </div>
              `
            : null}
        </div>
      </div>
    `;
  }
}

export class AuraDonutChartElement extends LitElement {
  static properties = {
    slices: { type: Array },
    size: { type: Number },
    thickness: { type: Number },
    centerValue: { type: String },
    centerLabel: { type: String },
    activeKey: { type: String }
  };

  static styles = css`
    :host {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .donut-wrap {
      position: relative;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    svg {
      display: block;
      overflow: visible;
    }
    circle.seg {
      fill: none;
      cursor: pointer;
      transition: opacity 150ms ease, stroke-width 180ms var(--aura-spring, ease);
    }
    .center-readout {
      position: absolute;
      inset: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      pointer-events: none;
      text-align: center;
      padding: 18px;
    }
    .center-val {
      font-size: 18px;
      font-weight: 800;
      line-height: 1.15;
      color: var(--md-sys-color-on-surface);
      letter-spacing: -0.02em;
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .center-lbl {
      font-size: 11px;
      font-weight: 600;
      color: var(--md-sys-color-on-surface-variant);
      margin-top: 2px;
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  `;

  declare slices: DonutSliceItem[];
  declare size: number;
  declare thickness: number;
  declare centerValue: string;
  declare centerLabel: string;
  declare activeKey: string;

  constructor() {
    super();
    this.slices = [];
    this.size = 188;
    this.thickness = 24;
    this.centerValue = '-';
    this.centerLabel = 'Total';
    this.activeKey = '';
  }

  private emitHover(key: string) {
    this.dispatchEvent(new CustomEvent('slice-hover', { detail: { key }, bubbles: true, composed: true }));
  }

  private emitSelect(slice: DonutSliceItem) {
    this.dispatchEvent(new CustomEvent('slice-select', { detail: slice, bubbles: true, composed: true }));
  }

  render() {
    const valid = (this.slices || []).filter((s) => s.value > 0);
    const total = valid.reduce((acc, s) => acc + s.value, 0);
    const sz = Math.max(100, this.size);
    const strokeW = Math.min(sz * 0.22, Math.max(12, this.thickness));
    const r = (sz - strokeW - 8) / 2;
    const cx = sz / 2;
    const circ = 2 * Math.PI * r;
    const gap = valid.length > 1 ? Math.min(4, circ * 0.012) : 0;

    let offset = 0;
    const segments = valid.map((s) => {
      const frac = total > 0 ? s.value / total : 0;
      const rawLen = frac * circ;
      const dashLen = Math.max(0.5, rawLen - gap);
      const seg = { ...s, pct: frac * 100, dashLen, offset };
      offset += rawLen;
      return seg;
    });

    const activeSlice = this.activeKey ? segments.find((s) => s.key === this.activeKey) : null;
    const readoutVal = activeSlice ? `${activeSlice.pct.toFixed(1)}%` : this.centerValue;
    const readoutLbl = activeSlice ? activeSlice.label : this.centerLabel;

    return html`
      <div class="donut-wrap" style="width:${sz}px;height:${sz}px;" @mouseleave=${() => this.emitHover('')}>
        <svg width="${sz}" height="${sz}" viewBox="0 0 ${sz} ${sz}">
          <circle
            cx="${cx}"
            cy="${cx}"
            r="${r}"
            fill="none"
            stroke="var(--md-sys-color-surface-container-highest, #e6e0e9)"
            stroke-width="${strokeW}"
            opacity="0.55"
          />
          <g transform="rotate(-90 ${cx} ${cx})">
            ${segments.map((seg) => {
              const isAct = this.activeKey === seg.key;
              const dimmed = Boolean(this.activeKey && !isAct);
              return svg`
                <circle
                  class="seg"
                  cx="${cx}"
                  cy="${cx}"
                  r="${r}"
                  stroke="${seg.color}"
                  stroke-width="${isAct ? strokeW + 4 : strokeW}"
                  stroke-dasharray="${seg.dashLen.toFixed(2)} ${(circ - seg.dashLen).toFixed(2)}"
                  stroke-dashoffset="${(-seg.offset).toFixed(2)}"
                  stroke-linecap="butt"
                  opacity="${dimmed ? '0.32' : '1'}"
                  @mouseenter=${() => this.emitHover(seg.key)}
                  @click=${() => this.emitSelect(seg)}
                />
              `;
            })}
          </g>
        </svg>

        <div class="center-readout tabular-nums">
          <div class="center-val" style="${activeSlice ? `color:${activeSlice.color}` : ''}">${readoutVal}</div>
          <div class="center-lbl">${readoutLbl}</div>
        </div>
      </div>
    `;
  }
}

if (!customElements.get('aura-timeline-chart')) {
  customElements.define('aura-timeline-chart', AuraTimelineChartElement);
}
if (!customElements.get('aura-request-trend-chart')) {
  customElements.define('aura-request-trend-chart', AuraRequestTrendChartElement);
}
if (!customElements.get('aura-speed-trend-chart')) {
  customElements.define('aura-speed-trend-chart', AuraSpeedTrendChartElement);
}
if (!customElements.get('aura-latency-scatter-chart')) {
  customElements.define('aura-latency-scatter-chart', AuraLatencyScatterChartElement);
}
if (!customElements.get('aura-donut-chart')) {
  customElements.define('aura-donut-chart', AuraDonutChartElement);
}
