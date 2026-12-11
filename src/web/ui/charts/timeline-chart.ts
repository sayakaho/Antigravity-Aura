import { html, svg } from 'lit';
import { live } from 'lit/directives/live.js';
import '@m3e/web/button-group';
import '@m3e/web/chips';
import type { M3eFilterChipElement } from '@m3e/web/chips';
import { formatCompactNumber, formatFullNumber } from '../../../shared/format';
import {
  renderConnectedToggleButtons,
  ResponsiveSvgChartElement,
  SHARED_CHART_STYLES,
  SHARED_CHART_TOOLBAR_STYLES
} from './shared';
import type {
  TimelineBarItem,
  TimelineDimensionEntry,
  TimelineMetricMode,
  TimelineStackMode
} from './types';

interface SeriesMeta {
  key: string;
  label: string;
  color: string;
  total: number;
}

interface BarSegment {
  key: string;
  label: string;
  val: number;
  color: string;
}

interface TimelineDerived {
  isDimensionStack: boolean;
  dimSeries: SeriesMeta[];
  barSegments: BarSegment[][];
  barTotals: number[];
  maxVal: number;
  hasCacheData: boolean;
  overlayActive: boolean;
  yAxisW: number;
  svgW: number;
  height: number;
  padL: number;
  padR: number;
  padT: number;
  plotW: number;
  plotH: number;
  slotW: number;
  barW: number;
  xLabelStep: number;
  cachePts: string;
}

const OTHER_COLOR = '#94A3B8';
const MAX_STACK_SERIES = 6;

const METRIC_OPTIONS: ReadonlyArray<{ value: TimelineMetricMode; label: string }> = [
  { value: 'tokens', label: 'Tokens' },
  { value: 'cost', label: 'Cost' },
  { value: 'requests', label: 'Requests' }
];

const STACK_OPTIONS: ReadonlyArray<{ value: Exclude<TimelineStackMode, 'mix'>; label: string }> = [
  { value: 'models', label: 'By Model' },
  { value: 'accounts', label: 'By Account' }
];

function pickMetricValue(
  metric: TimelineMetricMode,
  item: { tokens: number; cost: number; requests: number }
): number {
  return metric === 'cost' ? item.cost : metric === 'requests' ? item.requests : item.tokens;
}

function formatAxisTick(val: number, metric: TimelineMetricMode): string {
  if (metric !== 'cost') return formatCompactNumber(val);
  if (val >= 1000) return `$${formatCompactNumber(val, 1)}`;
  if (val >= 10) return `$${Math.round(val)}`;
  if (val >= 1) return `$${val.toFixed(1)}`;
  return `$${val.toFixed(2)}`;
}

function formatMetricDetail(val: number, metric: TimelineMetricMode): string {
  if (metric === 'cost') return val > 0 && val < 0.01 ? `$${val.toFixed(3)}` : `$${val.toFixed(2)}`;
  if (metric === 'requests') return `${formatFullNumber(Math.round(val))} reqs`;
  return formatFullNumber(Math.round(val));
}

export class AuraTimelineChartElement extends ResponsiveSvgChartElement {
  static properties = {
    ...ResponsiveSvgChartElement.properties,
    items: { type: Array },
    heading: { type: String },
    subtitle: { type: String },
    showCacheOverlay: { type: Boolean },
    showControls: { type: Boolean },
    metricMode: { type: String },
    stackMode: { type: String },
    hoverIdx: { type: Number, state: true },
    cacheLineEnabled: { type: Boolean, state: true }
  };

  static styles = [SHARED_CHART_STYLES, SHARED_CHART_TOOLBAR_STYLES];

  declare items: TimelineBarItem[];
  declare heading: string;
  declare subtitle: string;
  declare showCacheOverlay: boolean;
  declare showControls: boolean;
  declare metricMode: TimelineMetricMode;
  declare stackMode: TimelineStackMode;
  declare hoverIdx: number;
  declare cacheLineEnabled: boolean;

  private derived: TimelineDerived | null = null;

  constructor() {
    super();
    this.items = [];
    this.heading = 'Activity Timeline';
    this.subtitle = '';
    this.showCacheOverlay = false;
    this.showControls = false;
    this.metricMode = 'tokens';
    this.stackMode = 'mix';
    this.hoverIdx = -1;
    this.cacheLineEnabled = true;
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    if (
      !this.derived ||
      changed.has('items') ||
      changed.has('metricMode') ||
      changed.has('stackMode') ||
      changed.has('showCacheOverlay') ||
      changed.has('cacheLineEnabled') ||
      changed.has('containerWidth')
    ) {
      this.derived = this.computeDerived();
      if (changed.has('items') && this.hoverIdx >= (this.items?.length ?? 0)) {
        this.hoverIdx = -1;
      }
    }
  }

  private emitModeChange(metricMode: TimelineMetricMode, stackMode: TimelineStackMode) {
    this.dispatchEvent(
      new CustomEvent('timeline-mode-change', {
        detail: { metricMode, stackMode },
        bubbles: true,
        composed: true
      })
    );
  }

  private setMetricMode(next: TimelineMetricMode) {
    if (this.metricMode === next) return;
    this.metricMode = next;
    this.emitModeChange(next, this.stackMode);
  }

  private setStackMode(next: TimelineStackMode) {
    if (this.stackMode === next) return;
    this.stackMode = next;
    this.emitModeChange(this.metricMode, next);
  }

  private computeDerived(): TimelineDerived {
    const items = this.items || [];
    const isDimensionStack = this.stackMode === 'models' || this.stackMode === 'accounts';
    const dimSeries: SeriesMeta[] = [];
    const topKeys = new Set<string>();

    if (isDimensionStack) {
      const dim = this.stackMode as 'models' | 'accounts';
      const acc = new Map<string, SeriesMeta>();
      for (const bar of items) {
        for (const entry of bar[dim] || []) {
          const val = pickMetricValue(this.metricMode, entry);
          if (val <= 0) continue;
          const cur = acc.get(entry.key) || { key: entry.key, label: entry.label, color: entry.color, total: 0 };
          cur.total += val;
          acc.set(entry.key, cur);
        }
      }
      const sorted = Array.from(acc.values()).sort((a, b) => b.total - a.total);
      const top = sorted.slice(0, MAX_STACK_SERIES);
      const rest = sorted.slice(MAX_STACK_SERIES);
      for (const s of top) {
        topKeys.add(s.key);
        dimSeries.push(s);
      }
      if (rest.length > 0) {
        dimSeries.push({
          key: '__other__',
          label: `Other (${rest.length})`,
          color: OTHER_COLOR,
          total: rest.reduce((s, r) => s + r.total, 0)
        });
      }
    }

    const barSegments: BarSegment[][] = new Array(items.length);
    const barTotals: number[] = new Array(items.length);
    let rawMax = 0;
    let hasCacheData = false;

    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx];
      if (this.showCacheOverlay && item.cacheHitPct !== null && item.cacheHitPct !== undefined) {
        hasCacheData = true;
      }
      let segs: BarSegment[];
      let tot = 0;

      if (isDimensionStack) {
        const entries: TimelineDimensionEntry[] = item[this.stackMode as 'models' | 'accounts'] || [];
        const bucketVals = new Map<string, number>();
        let otherVal = 0;
        for (const entry of entries) {
          const val = pickMetricValue(this.metricMode, entry);
          if (val <= 0) continue;
          tot += val;
          if (topKeys.has(entry.key)) bucketVals.set(entry.key, (bucketVals.get(entry.key) || 0) + val);
          else otherVal += val;
        }
        segs = [];
        for (let i = dimSeries.length - 1; i >= 0; i--) {
          const s = dimSeries[i];
          const val = s.key === '__other__' ? otherVal : bucketVals.get(s.key) || 0;
          if (val > 0) segs.push({ key: s.key, label: s.label, val, color: s.color });
        }
      } else if (this.metricMode === 'cost') {
        tot = item.cost || 0;
        segs = tot > 0 ? [{ key: 'cost', label: 'Estimated Cost', val: tot, color: 'var(--md-sys-color-primary, #9b4528)' }] : [];
      } else if (this.metricMode === 'requests') {
        tot = item.requests || 0;
        segs = tot > 0 ? [{ key: 'requests', label: 'Requests', val: tot, color: 'var(--md-sys-color-primary, #9b4528)' }] : [];
      } else {
        tot = item.inTok + item.cacheRead + item.outTok + item.thinkTok;
        segs = [
          { key: 'cache', label: 'Cache', val: item.cacheRead, color: 'var(--aura-tok-cache)' },
          { key: 'in', label: 'Input', val: item.inTok, color: 'var(--aura-tok-in)' },
          { key: 'out', label: 'Output', val: item.outTok, color: 'var(--aura-tok-out)' },
          { key: 'think', label: 'Think', val: item.thinkTok, color: 'var(--aura-tok-think)' }
        ].filter((s) => s.val > 0);
      }

      barSegments[idx] = segs;
      barTotals[idx] = tot;
      if (tot > rawMax) rawMax = tot;
    }

    const overlayActive = hasCacheData && this.cacheLineEnabled;
    const yAxisW = 48;
    const boxW = Math.max(260, this.containerWidth - yAxisW);
    const padL = 6;
    const padR = overlayActive ? 42 : 20;
    const padT = 16;
    const padB = 26;
    const minSlot = items.length > 80 ? 5 : 10;
    const svgW = Math.max(boxW, padL + padR + items.length * minSlot);
    const height = 224;
    const plotW = Math.max(40, svgW - padL - padR);
    const plotH = height - padT - padB;
    const maxVal = this.metricMode === 'cost' ? Math.max(0.01, rawMax) : Math.max(1, rawMax);
    const slotW = items.length > 0 ? plotW / items.length : plotW;
    const barW = Math.max(2.5, Math.min(28, slotW * 0.66));
    const xLabelStep = Math.max(1, Math.ceil(items.length / Math.max(4, Math.floor(plotW / 72))));

    const cachePtsArr: string[] = [];
    if (overlayActive) {
      for (let idx = 0; idx < items.length; idx++) {
        const pct = items[idx].cacheHitPct;
        if (pct !== null && pct !== undefined) {
          const cx = padL + idx * slotW + slotW / 2;
          const cy = padT + plotH - (Math.max(0, Math.min(100, pct)) / 100) * plotH;
          cachePtsArr.push(`${cx.toFixed(1)},${cy.toFixed(1)}`);
        }
      }
    }

    return {
      isDimensionStack,
      dimSeries,
      barSegments,
      barTotals,
      maxVal,
      hasCacheData,
      overlayActive,
      yAxisW,
      svgW,
      height,
      padL,
      padR,
      padT,
      plotW,
      plotH,
      slotW,
      barW,
      xLabelStep,
      cachePts: cachePtsArr.length > 1 ? cachePtsArr.join(' ') : ''
    };
  }

  private onPointerMove(e: MouseEvent, scrollEl: HTMLElement) {
    const d = this.derived;
    const totalItems = this.items.length;
    if (!d || totalItems <= 0) return;
    const rect = this.getPointerRect(scrollEl);
    if (!rect) return;
    const relY = e.clientY - rect.top;
    if (relY < d.padT - 4 || relY > d.padT + d.plotH + 4) {
      if (this.hoverIdx !== -1) this.hoverIdx = -1;
      this.hideChartTooltip();
      return;
    }
    const relX = e.clientX - rect.left + scrollEl.scrollLeft - d.padL;
    if (relX < 0 || relX > d.plotW) {
      if (this.hoverIdx !== -1) this.hoverIdx = -1;
      this.hideChartTooltip();
      return;
    }
    const idx = Math.floor(relX / d.slotW);
    if (idx >= 0 && idx < totalItems) {
      if (this.hoverIdx === idx) return;
      this.hoverIdx = idx;
      const barLeft = rect.left + d.padL + idx * d.slotW + (d.slotW - d.barW) / 2 - scrollEl.scrollLeft;
      const clampedLeft = Math.max(rect.left, Math.min(rect.right - d.barW, barLeft));
      this.positionChartTooltip({ left: clampedLeft, right: clampedLeft + d.barW, top: rect.top + d.padT + 6 });
    } else {
      if (this.hoverIdx !== -1) this.hoverIdx = -1;
      this.hideChartTooltip();
    }
  }

  private renderToolbar(showCacheToggle: boolean) {
    if (!this.showControls && !showCacheToggle) return null;
    const cacheChip = showCacheToggle
      ? html`
          <m3e-filter-chip-set multi class="breakdown-chips" aria-label="Overlay series">
            <m3e-filter-chip
              class="overlay-chip"
              variant="outlined"
              .selected=${live(this.cacheLineEnabled)}
              @change=${(e: Event) => {
                this.cacheLineEnabled = (e.currentTarget as M3eFilterChipElement).selected;
              }}
            >
              <span slot="icon" class="line-swatch" aria-hidden="true"></span>
              Cache Hit %
            </m3e-filter-chip>
          </m3e-filter-chip-set>
        `
      : null;

    return html`
      <div class="chart-toolbar" role="toolbar" aria-label="Timeline chart options" aria-controls="timeline-plot">
        ${this.showControls
          ? html`
              <div class="toolbar-group" role="group" aria-label="Primary metric">
                <m3e-button-group class="metric-group" variant="connected" size="extra-small" aria-label="Primary metric">
                  ${renderConnectedToggleButtons({
                    value: this.metricMode,
                    options: METRIC_OPTIONS,
                    onChange: (next) => this.setMetricMode(next)
                  })}
                </m3e-button-group>
              </div>
              <span class="tb-sep" role="separator" aria-orientation="vertical"></span>
              <div class="toolbar-group" role="group" aria-label="Breakdown and overlays">
                <m3e-filter-chip-set class="breakdown-chips" aria-label="Stack bars by dimension">
                  ${STACK_OPTIONS.map(
                    (opt) => html`
                      <m3e-filter-chip
                        value=${opt.value}
                        .selected=${live(this.stackMode === opt.value)}
                        @change=${(e: Event) => {
                          const chip = e.currentTarget as M3eFilterChipElement;
                          this.setStackMode(chip.selected ? opt.value : 'mix');
                        }}
                      >
                        ${opt.label}
                      </m3e-filter-chip>
                    `
                  )}
                </m3e-filter-chip-set>
                ${cacheChip}
              </div>
            `
          : html`<div class="toolbar-group" role="group" aria-label="Chart overlays">${cacheChip}</div>`}
      </div>
    `;
  }

  render() {
    const d = this.derived ?? this.computeDerived();
    const emptyMsg =
      !this.items || this.items.length === 0
        ? 'No timeline activity in this range.'
        : d.isDimensionStack && d.dimSeries.length === 0
          ? `No ${this.stackMode === 'models' ? 'model' : 'account'} activity recorded in this range.`
          : '';

    if (emptyMsg) {
      return html`
        <div class="chart-shell">
          <div class="header">
            <div class="title-block">
              <h2 class="title">${this.heading}</h2>
              ${this.subtitle ? html`<div class="subtitle">${this.subtitle}</div>` : null}
            </div>
            ${this.renderToolbar(false)}
          </div>
          <div class="svg-measure"><div class="empty">${emptyMsg}</div></div>
        </div>
      `;
    }

    const hovered = this.hoverIdx >= 0 ? this.items[this.hoverIdx] : null;
    const hovCenterX = this.hoverIdx >= 0 ? d.padL + this.hoverIdx * d.slotW + d.slotW / 2 : 0;
    const hoveredSegments =
      hovered && this.hoverIdx >= 0
        ? d.isDimensionStack
          ? d.barSegments[this.hoverIdx].slice().reverse()
          : d.barSegments[this.hoverIdx]
        : [];
    const hoveredTotal = hovered && this.hoverIdx >= 0 ? d.barTotals[this.hoverIdx] : 0;
    const metricUnitLabel =
      this.metricMode === 'cost' ? 'USD' : this.metricMode === 'requests' ? 'requests' : 'tokens';

    return html`
      <div class="chart-shell">
        <div class="header">
          <div class="title-block">
            <h2 class="title">${this.heading}</h2>
            ${this.subtitle ? html`<div class="subtitle">${this.subtitle}</div>` : null}
          </div>
          ${this.renderToolbar(d.hasCacheData)}
        </div>

        <div class="legend-bar">
          <div class="legend">
            ${d.isDimensionStack
              ? d.dimSeries.map(
                  (s) => html`<span class="legend-item"><i class="dot" aria-hidden="true" style="background:${s.color}"></i>${s.label}</span>`
                )
              : this.metricMode === 'tokens'
                ? html`
                    <span class="legend-item"><i class="dot" aria-hidden="true" style="background:var(--aura-tok-cache)"></i>Cache</span>
                    <span class="legend-item"><i class="dot" aria-hidden="true" style="background:var(--aura-tok-in)"></i>Input</span>
                    <span class="legend-item"><i class="dot" aria-hidden="true" style="background:var(--aura-tok-out)"></i>Output</span>
                    <span class="legend-item"><i class="dot" aria-hidden="true" style="background:var(--aura-tok-think)"></i>Think</span>
                  `
                : html`
                    <span class="legend-item">
                      <i class="dot" aria-hidden="true" style="background:var(--md-sys-color-primary)"></i>
                      ${this.metricMode === 'cost' ? 'Estimated Cost (All)' : 'Requests (All)'}
                    </span>
                  `}
          </div>
        </div>

        <div
          id="timeline-plot"
          class="svg-measure"
          @mouseleave=${() => {
            this.hoverIdx = -1;
            this.invalidatePointerRect();
            this.hideChartTooltip();
          }}
        >
          <div class="svg-plot-row">
            <svg class="crisp y-axis-pin" width="${d.yAxisW}" height="${d.height}" viewBox="0 0 ${d.yAxisW} ${d.height}" aria-hidden="true">
              ${[0.25, 0.5, 0.75, 1].map((frac) => {
                const y = d.padT + d.plotH * (1 - frac);
                return svg`<text x="${d.yAxisW - 6}" y="${y + 3.5}" text-anchor="end" font-size="10.5" fill="var(--md-sys-color-on-surface-variant, #49454f)">${formatAxisTick(d.maxVal * frac, this.metricMode)}</text>`;
              })}
            </svg>
            <div
              class="svg-scroll"
              @pointerenter=${(e: PointerEvent) => this.refreshPointerRect(e.currentTarget as HTMLElement)}
              @mousemove=${(e: MouseEvent) => this.onPointerMove(e, e.currentTarget as HTMLElement)}
            >
              <svg
                class="crisp"
                width="${d.svgW}"
                height="${d.height}"
                viewBox="0 0 ${d.svgW} ${d.height}"
                preserveAspectRatio="xMidYMid meet"
                role="img"
                aria-label="${this.heading} chart (${this.stackMode} ${metricUnitLabel}) with ${this.items.length} time buckets, peak ${formatAxisTick(d.maxVal, this.metricMode)} ${metricUnitLabel}"
              >
                ${[0.25, 0.5, 0.75, 1].map((frac) => {
                  const y = d.padT + d.plotH * (1 - frac);
                  return svg`
                    <line x1="${d.padL}" y1="${y}" x2="${d.svgW - d.padR}" y2="${y}" stroke="var(--md-sys-color-outline-variant, #cac4d0)" stroke-opacity="0.35" stroke-dasharray="3 3" />
                    ${d.overlayActive
                      ? svg`<text x="${d.svgW - d.padR + 6}" y="${y + 3.5}" text-anchor="start" font-size="10" fill="var(--md-sys-color-primary)">${Math.round(frac * 100)}%</text>`
                      : null}
                  `;
                })}
                <line x1="${d.padL}" y1="${d.padT + d.plotH}" x2="${d.svgW - d.padR}" y2="${d.padT + d.plotH}" stroke="var(--md-sys-color-outline-variant, #cac4d0)" stroke-opacity="0.55" />
                ${this.hoverIdx >= 0
                  ? svg`<line x1="${hovCenterX}" y1="${d.padT}" x2="${hovCenterX}" y2="${d.padT + d.plotH}" stroke="var(--md-sys-color-primary)" stroke-opacity="0.35" stroke-width="1.2" stroke-dasharray="3 3" />`
                  : null}

                ${this.items.map((it, idx) => {
                  const x = d.padL + idx * d.slotW + (d.slotW - d.barW) / 2;
                  let curY = d.padT + d.plotH;
                  const isHov = this.hoverIdx === idx;
                  return svg`
                    <g style="cursor:crosshair">
                      <rect x="${d.padL + idx * d.slotW}" y="${d.padT}" width="${d.slotW}" height="${d.plotH}" fill="${isHov ? 'var(--md-sys-color-surface-container-highest)' : 'transparent'}" opacity="0.5" rx="4" />
                      ${d.barSegments[idx].map((seg) => {
                        const h = Math.max(1.5, (seg.val / d.maxVal) * d.plotH);
                        curY -= h;
                        return svg`<rect x="${x}" y="${curY}" width="${d.barW}" height="${h}" fill="${seg.color}" rx="2" opacity="${this.hoverIdx >= 0 && !isHov ? '0.68' : '1'}" />`;
                      })}
                      ${it.isBreak ? svg`<circle cx="${x + d.barW / 2}" cy="${d.padT + 6}" r="3.5" fill="var(--aura-tier-break)" />` : null}
                      ${idx % d.xLabelStep === 0
                        ? svg`<text x="${x + d.barW / 2}" y="${d.height - 6}" text-anchor="middle" font-size="10.5" fill="var(--md-sys-color-on-surface-variant)">${it.label}</text>`
                        : null}
                    </g>
                  `;
                })}

                ${d.overlayActive && d.cachePts
                  ? svg`<polyline fill="none" stroke="var(--md-sys-color-primary, #6750a4)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${d.cachePts}" />`
                  : null}
                ${d.overlayActive && hovered && hovered.cacheHitPct !== null && hovered.cacheHitPct !== undefined
                  ? svg`<circle cx="${hovCenterX}" cy="${d.padT + d.plotH - (Math.max(0, Math.min(100, hovered.cacheHitPct)) / 100) * d.plotH}" r="4.5" fill="var(--md-sys-color-primary)" stroke="var(--md-sys-color-surface)" stroke-width="1.5" />`
                  : null}
              </svg>
            </div>
          </div>

          <aura-chart-tooltip>
            ${hovered
              ? html`
                  <div class="tip-head">
                    <span>${hovered.label}${hovered.sublabel ? ` · ${hovered.sublabel}` : ''}</span>
                    ${hovered.isBreak
                      ? html`<span style="color:var(--aura-tier-break)">Break</span>`
                      : html`<span>${formatMetricDetail(hoveredTotal, this.metricMode)}</span>`}
                  </div>
                  ${d.isDimensionStack
                    ? hoveredSegments.length > 0
                      ? hoveredSegments.map(
                          (seg) => html`
                            <div class="tip-row">
                              <span class="tip-k"><i class="dot" aria-hidden="true" style="background:${seg.color}"></i>${seg.label}</span>
                              <span class="tip-v">${formatMetricDetail(seg.val, this.metricMode)}</span>
                            </div>
                          `
                        )
                      : html`<div class="tip-row"><span class="tip-k">No activity</span><span class="tip-v">0</span></div>`
                    : this.metricMode === 'tokens'
                      ? html`
                          <div class="tip-row"><span class="tip-k"><i class="dot" aria-hidden="true" style="background:var(--aura-tok-cache)"></i>Cache</span><span class="tip-v">${formatFullNumber(hovered.cacheRead)}</span></div>
                          <div class="tip-row"><span class="tip-k"><i class="dot" aria-hidden="true" style="background:var(--aura-tok-in)"></i>Input</span><span class="tip-v">${formatFullNumber(hovered.inTok)}</span></div>
                          <div class="tip-row"><span class="tip-k"><i class="dot" aria-hidden="true" style="background:var(--aura-tok-out)"></i>Output</span><span class="tip-v">${formatFullNumber(hovered.outTok)}</span></div>
                          ${hovered.thinkTok > 0
                            ? html`<div class="tip-row"><span class="tip-k"><i class="dot" aria-hidden="true" style="background:var(--aura-tok-think)"></i>Think</span><span class="tip-v">${formatFullNumber(hovered.thinkTok)}</span></div>`
                            : null}
                        `
                      : html`
                          <div class="tip-row">
                            <span class="tip-k"><i class="dot" aria-hidden="true" style="background:var(--md-sys-color-primary)"></i>${this.metricMode === 'cost' ? 'Estimated Cost' : 'Requests'}</span>
                            <span class="tip-v">${formatMetricDetail(hoveredTotal, this.metricMode)}</span>
                          </div>
                          <div class="tip-row">
                            <span class="tip-k">Total Tokens</span>
                            <span class="tip-v">${formatCompactNumber(hovered.inTok + hovered.cacheRead + hovered.outTok)}</span>
                          </div>
                        `}
                  <div class="tip-foot">
                    <span><b>${hovered.requests}</b> reqs</span>
                    ${hovered.tps ? html`<span>TPS <b>${hovered.tps}</b></span>` : null}
                    ${hovered.ttft ? html`<span>TTFT <b>${hovered.ttft.toFixed(2)}s</b></span>` : null}
                    ${hovered.cacheHitPct !== null && hovered.cacheHitPct !== undefined
                      ? html`<span>Hit <b>${hovered.cacheHitPct.toFixed(1)}%</b></span>`
                      : null}
                  </div>
                `
              : null}
          </aura-chart-tooltip>
        </div>
      </div>
    `;
  }
}
