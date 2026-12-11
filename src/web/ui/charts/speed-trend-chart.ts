import { html, svg } from 'lit';
import { live } from 'lit/directives/live.js';
import '@m3e/web/chips';
import type { M3eFilterChipElement } from '@m3e/web/chips';
import { getModelColor } from '../../../shared/catalog';
import { ResponsiveSvgChartElement, SHARED_CHART_STYLES, SHARED_CHART_TOOLBAR_STYLES } from './shared';

type SpeedSeriesSlot = { label: string; models: Record<string, { modelName: string; tps: number }> };
type ModelEntry = [string, { modelName: string; count: number; maxTps: number }];

interface ModelCurve {
  mId: string;
  color: string;
  polylines: string[];
  points: Array<{ idx: number; x: number; y: number }>;
}

interface SpeedDerived {
  topModels: ModelEntry[];
  colorMap: Map<string, string>;
  activeFocusedId: string;
  focusedModelName: string;
  visibleModels: ModelEntry[];
  globalMaxTps: number;
  svgW: number;
  height: number;
  padL: number;
  padR: number;
  padT: number;
  plotW: number;
  plotH: number;
  xDenom: number;
  labelStep: number;
  curves: ModelCurve[];
}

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

  declare series: SpeedSeriesSlot[];
  declare heading: string;
  declare hoverIdx: number;
  declare focusedModelId: string;
  declare showPoints: boolean;

  private derived: SpeedDerived | null = null;

  constructor() {
    super();
    this.series = [];
    this.heading = 'Model Speed Trends (TPS)';
    this.hoverIdx = -1;
    this.focusedModelId = '';
    this.showPoints = true;
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    if (
      !this.derived ||
      changed.has('series') ||
      changed.has('focusedModelId') ||
      changed.has('containerWidth')
    ) {
      this.derived = this.computeDerived();
      if (changed.has('series') && this.hoverIdx >= (this.series?.length ?? 0)) this.hoverIdx = -1;
    }
  }

  private computeDerived(): SpeedDerived | null {
    if (!this.series || this.series.length === 0) return null;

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

    const focusedEntry = topModels.find(([mId]) => mId === this.focusedModelId);
    const activeFocusedId = focusedEntry ? focusedEntry[0] : '';
    const visibleModels = activeFocusedId ? [focusedEntry!] : topModels;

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
    const labelStep = Math.max(1, Math.ceil(this.series.length / Math.max(4, Math.floor(plotW / 76))));

    const curves: ModelCurve[] = visibleModels.map(([mId]) => {
      const color = colorMap.get(mId) || '#3b82f6';
      const polylines: string[] = [];
      const points: Array<{ idx: number; x: number; y: number }> = [];
      let curr: string[] = [];
      for (let idx = 0; idx < this.series.length; idx++) {
        const m = this.series[idx].models[mId];
        if (m && m.tps > 0) {
          const x = padL + (idx / xDenom) * plotW;
          const y = padT + plotH - (m.tps / globalMaxTps) * plotH;
          curr.push(`${x.toFixed(1)},${y.toFixed(1)}`);
          points.push({ idx, x, y });
        } else if (curr.length > 0) {
          if (curr.length > 1) polylines.push(curr.join(' '));
          curr = [];
        }
      }
      if (curr.length > 1) polylines.push(curr.join(' '));
      return { mId, color, polylines, points };
    });

    return {
      topModels,
      colorMap,
      activeFocusedId,
      focusedModelName: focusedEntry?.[1].modelName || '',
      visibleModels,
      globalMaxTps,
      svgW,
      height,
      padL,
      padR,
      padT,
      plotW,
      plotH,
      xDenom,
      labelStep,
      curves
    };
  }

  private onPointerMove(e: MouseEvent, measureEl: HTMLElement) {
    const d = this.derived;
    const len = this.series.length;
    if (!d || len <= 0) return;
    const rect = this.getPointerRect(measureEl);
    if (!rect) return;
    const relY = e.clientY - rect.top;
    if (relY < d.padT - 6 || relY > d.padT + d.plotH + 6) {
      if (this.hoverIdx !== -1) this.hoverIdx = -1;
      this.hideChartTooltip();
      return;
    }
    const relX = e.clientX - rect.left - d.padL;
    if (relX < -8 || relX > d.plotW + 8) {
      if (this.hoverIdx !== -1) this.hoverIdx = -1;
      this.hideChartTooltip();
      return;
    }
    const clamped = Math.max(0, Math.min(d.plotW, relX));
    const safeIdx = Math.max(0, Math.min(len - 1, len === 1 ? 0 : Math.round((clamped / d.plotW) * (len - 1))));
    const slot = this.series[safeIdx];
    if (!slot || !d.visibleModels.some(([mId]) => Boolean(slot.models[mId]))) {
      if (this.hoverIdx !== -1) this.hoverIdx = -1;
      this.hideChartTooltip();
      return;
    }
    if (this.hoverIdx === safeIdx) return;
    this.hoverIdx = safeIdx;
    const pointViewportX = rect.left + d.padL + (safeIdx / d.xDenom) * d.plotW;
    this.positionChartTooltip({ left: pointViewportX - 5, right: pointViewportX + 5, top: rect.top + d.padT + 6 });
  }

  render() {
    const d = this.derived;
    if (!d) {
      return html`
        <div class="chart-shell">
          <div class="header"><div class="title-block"><h2 class="title">${this.heading}</h2></div></div>
          <div class="svg-measure"><div class="empty">No throughput samples in range.</div></div>
        </div>
      `;
    }

    const hovSlot = this.hoverIdx >= 0 ? this.series[this.hoverIdx] : null;
    const hovX = this.hoverIdx >= 0 ? d.padL + (this.hoverIdx / d.xDenom) * d.plotW : 0;
    const hovEntries = hovSlot
      ? d.visibleModels
          .map(([mId, meta]) => {
            const v = hovSlot.models[mId];
            return v ? { modelName: meta.modelName, tps: v.tps, color: d.colorMap.get(mId) || '#3b82f6' } : null;
          })
          .filter((x): x is { modelName: string; tps: number; color: string } => Boolean(x))
          .sort((a, b) => b.tps - a.tps)
      : [];

    return html`
      <div class="chart-shell">
        <div class="header">
          <div class="title-block">
            <h2 class="title">${this.heading}</h2>
            <div class="subtitle">Hover curve points to compare model generation speed (tok/s)</div>
          </div>
          ${d.topModels.length > 0
            ? html`
                <div class="chart-toolbar" role="toolbar" aria-label="Model speed chart options" aria-controls="speed-trend-plot">
                  <div class="toolbar-group" role="group" aria-label="Focus model speed curve">
                    <m3e-filter-chip-set class="breakdown-chips" aria-label="Focus model speed curve">
                      ${d.topModels.map(
                        ([mId, meta]) => html`
                          <m3e-filter-chip
                            value=${mId}
                            .selected=${live(d.activeFocusedId === mId)}
                            @change=${(e: Event) => {
                              const chip = e.currentTarget as M3eFilterChipElement;
                              this.focusedModelId = chip.selected ? mId : '';
                            }}
                          >
                            <span slot="icon" class="chip-dot" style="background:${d.colorMap.get(mId)}" aria-hidden="true"></span>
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
              ${d.focusedModelName
                ? `Focused: ${d.focusedModelName} (click chip again for all)`
                : `All ${d.visibleModels.length} ${d.visibleModels.length === 1 ? 'model' : 'models'}`}
              · Peak ${Math.round(d.globalMaxTps)} tok/s
            </span>
          </div>
        </div>

        <div
          id="speed-trend-plot"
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
            width="${d.svgW}"
            height="${d.height}"
            viewBox="0 0 ${d.svgW} ${d.height}"
            preserveAspectRatio="xMidYMid meet"
            role="img"
            aria-label="${this.heading} across ${this.series.length} intervals and ${d.visibleModels.length} models"
            style="cursor:crosshair"
          >
            ${[0.25, 0.5, 0.75, 1].map((f) => {
              const y = d.padT + d.plotH * (1 - f);
              return svg`
                <line x1="${d.padL}" y1="${y}" x2="${d.svgW - d.padR}" y2="${y}" stroke="var(--md-sys-color-outline-variant)" stroke-opacity="0.35" stroke-dasharray="3 3" />
                <text x="${d.padL - 8}" y="${y + 3.5}" text-anchor="end" font-size="10" fill="var(--md-sys-color-on-surface-variant)">${Math.round(d.globalMaxTps * f)}</text>
              `;
            })}
            <line x1="${d.padL}" y1="${d.padT + d.plotH}" x2="${d.svgW - d.padR}" y2="${d.padT + d.plotH}" stroke="var(--md-sys-color-outline-variant)" stroke-opacity="0.5" />
            ${this.hoverIdx >= 0
              ? svg`<line x1="${hovX}" y1="${d.padT}" x2="${hovX}" y2="${d.padT + d.plotH}" stroke="var(--md-sys-color-primary)" stroke-opacity="0.4" stroke-width="1.2" stroke-dasharray="3 3" />`
              : null}

            ${d.curves.map(
              (c) => svg`
                ${c.polylines.map(
                  (pts) => svg`<polyline fill="none" stroke="${c.color}" stroke-width="${d.activeFocusedId ? '2.6' : '2.2'}" stroke-linecap="round" stroke-linejoin="round" points="${pts}" />`
                )}
                ${c.points.map((pt) => {
                  const active = this.hoverIdx === pt.idx;
                  if (!this.showPoints && !active) return null;
                  return svg`<circle cx="${pt.x}" cy="${pt.y}" r="${active ? 5 : 3}" fill="${c.color}" stroke="${active ? 'var(--md-sys-color-surface)' : 'none'}" stroke-width="1.8" />`;
                })}
              `
            )}

            ${this.series.map((slot, idx) => {
              if (idx % d.labelStep !== 0 && idx !== this.series.length - 1) return null;
              if (idx !== this.series.length - 1 && this.series.length - 1 - idx < d.labelStep * 0.6) return null;
              const x = d.padL + (idx / d.xDenom) * d.plotW;
              const anchor = idx === 0 ? 'start' : idx === this.series.length - 1 ? 'end' : 'middle';
              return svg`<text x="${x}" y="${d.height - 6}" text-anchor="${anchor}" font-size="10.5" fill="var(--md-sys-color-on-surface-variant)">${slot.label}</text>`;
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
