import { html, svg } from 'lit';
import { live } from 'lit/directives/live.js';
import '@m3e/web/chips';
import type { M3eFilterChipElement } from '@m3e/web/chips';
import { getModelColor } from '../../../shared/catalog';
import { ResponsiveSvgChartElement, SHARED_CHART_STYLES, SHARED_CHART_TOOLBAR_STYLES } from './shared';

export class AuraSpeedTrendChartElement extends ResponsiveSvgChartElement {
  static properties = {
    ...ResponsiveSvgChartElement.properties,
    series: { type: Array },
    heading: { type: String },
    hoverIdx: { type: Number, state: true },
    focusedModelId: { type: String, state: true },
    showPoints: { type: Boolean, state: true }
  };

  static styles = [SHARED_CHART_STYLES, SHARED_CHART_TOOLBAR_STYLES];

  declare series: Array<{ label: string; models: Record<string, { modelName: string; tps: number }> }>;
  declare heading: string;
  declare hoverIdx: number;
  declare focusedModelId: string;
  declare showPoints: boolean;

  constructor() {
    super();
    this.series = [];
    this.heading = 'Model Speed Trends (TPS)';
    this.hoverIdx = -1;
    this.focusedModelId = '';
    this.showPoints = true;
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
          <div class="header">
            <div class="title-block">
              <h2 class="title">${this.heading}</h2>
            </div>
          </div>
          <div class="svg-measure"><div class="empty">No throughput samples in range.</div></div>
        </div>
      `;
    }

    const modelTotals = new Map<string, { modelName: string; count: number; maxTps: number }>();
    for (const slot of this.series) {
      for (const [mId, val] of Object.entries(slot.models)) {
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

    const activeFocusedId = topModels.some(([mId]) => mId === this.focusedModelId)
      ? this.focusedModelId
      : '';
    const visibleModels = activeFocusedId
      ? topModels.filter(([mId]) => mId === activeFocusedId)
      : topModels;

    let globalMaxTps = activeFocusedId ? 10 : 20;
    for (const slot of this.series) {
      for (const [mId] of visibleModels) {
        const val = slot.models[mId];
        if (val && val.tps > globalMaxTps) globalMaxTps = val.tps;
      }
    }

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
      ? visibleModels
          .map(([mId, meta]) => {
            const v = hovSlot.models[mId];
            return v ? { mId, modelName: meta.modelName, tps: v.tps, color: colorMap.get(mId) || '#3b82f6' } : null;
          })
          .filter((x): x is { mId: string; modelName: string; tps: number; color: string } => Boolean(x))
          .sort((a, b) => b.tps - a.tps)
      : [];
    const focusedMeta = activeFocusedId
      ? topModels.find(([mId]) => mId === activeFocusedId)?.[1]
      : undefined;

    return html`
      <div class="chart-shell">
        <div class="header">
          <div class="title-block">
            <h2 class="title">${this.heading}</h2>
            <div class="subtitle">Hover curve points to compare model generation speed (tok/s)</div>
          </div>
          ${topModels.length > 0
            ? html`
                <div
                  class="chart-toolbar"
                  role="toolbar"
                  aria-label="Model speed chart options"
                  aria-controls="speed-trend-plot"
                >
                  <div class="toolbar-group" role="group" aria-label="Focus model speed curve">
                    <m3e-filter-chip-set
                      class="breakdown-chips"
                      aria-label="Focus model speed curve"
                    >
                      ${topModels.map(
                        ([mId, meta]) => html`
                          <m3e-filter-chip
                            value=${mId}
                            .selected=${live(activeFocusedId === mId)}
                            @change=${(e: Event) => {
                              const chip = e.currentTarget as M3eFilterChipElement;
                              this.focusedModelId = chip.selected ? mId : '';
                            }}
                          >
                            <span
                              slot="icon"
                              class="chip-dot"
                              style="background:${colorMap.get(mId)}"
                              aria-hidden="true"
                            ></span>
                            ${meta.modelName}
                          </m3e-filter-chip>
                        `
                      )}
                    </m3e-filter-chip-set>
                  </div>
                  <span class="tb-sep" role="separator" aria-orientation="vertical"></span>
                  <div class="toolbar-group" role="group" aria-label="Curve display options">
                    <m3e-filter-chip-set multi class="breakdown-chips" aria-label="Curve display options">
                      <m3e-filter-chip
                        class="overlay-chip"
                        variant="outlined"
                        .selected=${live(this.showPoints)}
                        @change=${(e: Event) => {
                          this.showPoints = (e.currentTarget as M3eFilterChipElement).selected;
                        }}
                      >
                        Data Points
                      </m3e-filter-chip>
                    </m3e-filter-chip-set>
                  </div>
                </div>
              `
            : null}
        </div>

        <div class="legend-bar">
          <div class="legend tabular-nums">
            <span class="legend-item">
              ${focusedMeta
                ? `Focused: ${focusedMeta.modelName} (click chip again for all)`
                : `All ${visibleModels.length} ${visibleModels.length === 1 ? 'model' : 'models'}`}
              · Peak ${Math.round(globalMaxTps)} tok/s
            </span>
          </div>
        </div>

        <div
          id="speed-trend-plot"
          class="svg-measure"
          @mousemove=${(e: MouseEvent) => this.onPointerMove(e, padL, padT, plotW, plotH, visibleModels)}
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
            aria-label="${this.heading} across ${this.series.length} intervals and ${visibleModels.length} models"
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

            ${visibleModels.map(([mId]) => {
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
                    ? svg`<polyline fill="none" stroke="${color}" stroke-width="${activeFocusedId ? '2.6' : '2.2'}" stroke-linecap="round" stroke-linejoin="round" points="${pts.join(' ')}" />`
                    : null
                )}
                ${this.series.map((slot, idx) => {
                  const m = slot.models[mId];
                  if (!m || m.tps <= 0) return null;
                  const active = this.hoverIdx === idx;
                  if (!this.showPoints && !active) return null;
                  const x = padL + (idx / xDenom) * plotW;
                  const y = padT + plotH - (m.tps / globalMaxTps) * plotH;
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
