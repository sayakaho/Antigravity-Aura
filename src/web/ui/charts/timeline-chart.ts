import { html, svg } from 'lit';
import { formatCompactNumber, formatFullNumber } from '../../../shared/format';
import { ResponsiveSvgChartElement, SHARED_CHART_STYLES } from './shared';
import type { TimelineBarItem } from './types';

export class AuraTimelineChartElement extends ResponsiveSvgChartElement {
  static properties = {
    ...ResponsiveSvgChartElement.properties,
    items: { type: Array },
    title: { type: String },
    subtitle: { type: String },
    showCacheOverlay: { type: Boolean },
    hoverIdx: { type: Number, state: true }
  };

  static styles = [SHARED_CHART_STYLES];

  declare items: TimelineBarItem[];
  declare title: string;
  declare subtitle: string;
  declare showCacheOverlay: boolean;
  declare hoverIdx: number;

  constructor() {
    super();
    this.items = [];
    this.title = 'Activity Timeline';
    this.subtitle = '';
    this.showCacheOverlay = false;
    this.hoverIdx = -1;
  }

  private onPointerMove(
    e: MouseEvent,
    padL: number,
    padT: number,
    plotW: number,
    plotH: number,
    slotW: number,
    barW: number,
    totalItems: number
  ) {
    const scrollEl = this.renderRoot.querySelector('.svg-scroll') as HTMLElement | null;
    if (!scrollEl || totalItems <= 0) return;
    const rect = scrollEl.getBoundingClientRect();
    const relY = e.clientY - rect.top;
    if (relY < padT - 4 || relY > padT + plotH + 4) {
      if (this.hoverIdx !== -1) this.hoverIdx = -1;
      this.hideChartTooltip();
      return;
    }
    const relX = e.clientX - rect.left + scrollEl.scrollLeft - padL;
    if (relX < 0 || relX > plotW) {
      if (this.hoverIdx !== -1) this.hoverIdx = -1;
      this.hideChartTooltip();
      return;
    }
    const idx = Math.floor(relX / slotW);
    if (idx >= 0 && idx < totalItems) {
      if (this.hoverIdx === idx) return;
      this.hoverIdx = idx;
      const barLeft = rect.left + padL + idx * slotW + (slotW - barW) / 2 - scrollEl.scrollLeft;
      const clampedLeft = Math.max(rect.left, Math.min(rect.right - barW, barLeft));
      this.positionChartTooltip({
        left: clampedLeft,
        right: clampedLeft + barW,
        top: rect.top + padT + 6
      });
    } else {
      if (this.hoverIdx !== -1) this.hoverIdx = -1;
      this.hideChartTooltip();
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

        <div
          class="svg-measure"
          @mouseleave=${() => {
            this.hoverIdx = -1;
            this.hideChartTooltip();
          }}
        >
          <div
            class="svg-scroll"
            @mousemove=${(e: MouseEvent) =>
              this.onPointerMove(e, padL, padT, plotW, plotH, slotW, barW, this.items.length)}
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

          <aura-chart-tooltip>
            ${hovered
              ? html`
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
                        <div class="tip-foot">
                          ${hovered.tps ? html`<span>TPS <b>${hovered.tps}</b></span>` : null}
                          ${hovered.ttft ? html`<span>TTFT <b>${hovered.ttft.toFixed(2)}s</b></span>` : null}
                          ${hovered.cacheHitPct !== null && hovered.cacheHitPct !== undefined
                            ? html`<span>Hit <b>${hovered.cacheHitPct.toFixed(1)}%</b></span>`
                            : null}
                        </div>
                      `
                    : null}
                `
              : null}
          </aura-chart-tooltip>
        </div>
      </div>
    `;
  }
}
