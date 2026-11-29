import { html, svg } from 'lit';
import { getModelColor } from '../../../shared/catalog';
import { ResponsiveSvgChartElement, SHARED_CHART_STYLES } from './shared';

export class AuraSpeedTrendChartElement extends ResponsiveSvgChartElement {
  static properties = {
    ...ResponsiveSvgChartElement.properties,
    series: { type: Array },
    title: { type: String },
    hoverIdx: { type: Number, state: true }
  };

  static styles = [SHARED_CHART_STYLES];

  declare series: Array<{ label: string; models: Record<string, { modelName: string; tps: number }> }>;
  declare title: string;
  declare hoverIdx: number;

  constructor() {
    super();
    this.series = [];
    this.title = 'Model Speed Trends (TPS)';
    this.hoverIdx = -1;
  }

  private onPointerMove(
    e: MouseEvent,
    padL: number,
    padT: number,
    plotW: number,
    plotH: number,
    topModels: Array<[string, { modelName: string; count: number; maxTps: number }]>
  ) {
    const len = this.series.length;
    const measureEl = this.renderRoot.querySelector('.svg-measure') as HTMLElement | null;
    if (!measureEl || len <= 0) return;
    const rect = measureEl.getBoundingClientRect();
    const relY = e.clientY - rect.top;
    if (relY < padT - 6 || relY > padT + plotH + 6) {
      if (this.hoverIdx !== -1) this.hoverIdx = -1;
      this.hideChartTooltip();
      return;
    }
    const relX = e.clientX - rect.left - padL;
    if (relX < -8 || relX > plotW + 8) {
      if (this.hoverIdx !== -1) this.hoverIdx = -1;
      this.hideChartTooltip();
      return;
    }
    const clamped = Math.max(0, Math.min(plotW, relX));
    const idx = len === 1 ? 0 : Math.round((clamped / plotW) * (len - 1));
    const safeIdx = Math.max(0, Math.min(len - 1, idx));
    const slot = this.series[safeIdx];
    const hasEntries = Boolean(slot && topModels.some(([mId]) => Boolean(slot.models[mId])));
    if (!hasEntries) {
      if (this.hoverIdx !== -1) this.hoverIdx = -1;
      this.hideChartTooltip();
      return;
    }
    if (this.hoverIdx === safeIdx) return;
    this.hoverIdx = safeIdx;
    const xDenom = Math.max(1, len - 1);
    const pointViewportX = rect.left + padL + (safeIdx / xDenom) * plotW;
    this.positionChartTooltip({
      left: pointViewportX - 5,
      right: pointViewportX + 5,
      top: rect.top + padT + 6
    });
  }

  render() {
    if (!this.series || this.series.length === 0) {
      return html`
        <div class="chart-shell">
          <h2 class="title">${this.title}</h2>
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
            <h2 class="title">${this.title}</h2>
            <div class="subtitle">Hover curve points to compare model generation speed (tok/s)</div>
          </div>
          <div class="legend">
            ${topModels.map(
              ([mId, meta]) => html`
                <span class="legend-item">
                  <i class="dot" aria-hidden="true" style="background:${colorMap.get(mId)}"></i>
                  ${meta.modelName}
                </span>
              `
            )}
          </div>
        </div>

        <div
          class="svg-measure"
          @mousemove=${(e: MouseEvent) => this.onPointerMove(e, padL, padT, plotW, plotH, topModels)}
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
            role="img"
            aria-label="${this.title} across ${this.series.length} intervals and ${topModels.length} models"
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

          <aura-chart-tooltip>
            ${hovSlot && hovEntries.length > 0
              ? html`
                  <div class="tip-head"><span>${hovSlot.label}</span><span>TPS</span></div>
                  ${hovEntries.map(
                    (e) => html`
                      <div class="tip-row">
                        <span class="tip-k"><i class="dot" style="background:${e.color}"></i>${e.modelName}</span>
                        <span class="tip-v">${e.tps} tok/s</span>
                      </div>
                    `
                  )}
                `
              : null}
          </aura-chart-tooltip>
        </div>
      </div>
    `;
  }
}
