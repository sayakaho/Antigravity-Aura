import { css, html, svg } from 'lit';
import { live } from 'lit/directives/live.js';
import '@m3e/web/button';
import type { M3eButtonElement } from '@m3e/web/button';
import '@m3e/web/button-group';
import '@m3e/web/chips';
import type { M3eFilterChipElement } from '@m3e/web/chips';
import { formatCompactNumber, formatFullNumber } from '../../../shared/format';
import { ResponsiveSvgChartElement, SHARED_CHART_STYLES, SHARED_CHART_TOOLBAR_STYLES } from './shared';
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

const OTHER_COLOR = '#94A3B8';
const MAX_STACK_SERIES = 6;

function pickMetricValue(
  metric: TimelineMetricMode,
  item: { tokens: number; cost: number; requests: number }
): number {
  if (metric === 'cost') return item.cost;
  if (metric === 'requests') return item.requests;
  return item.tokens;
}

function formatAxisTick(val: number, metric: TimelineMetricMode): string {
  if (metric === 'cost') {
    if (val >= 1000) return `$${formatCompactNumber(val, 1)}`;
    if (val >= 10) return `$${Math.round(val)}`;
    if (val >= 1) return `$${val.toFixed(1)}`;
    return `$${val.toFixed(2)}`;
  }
  return formatCompactNumber(val);
}

function formatMetricDetail(val: number, metric: TimelineMetricMode): string {
  if (metric === 'cost') {
    if (val > 0 && val < 0.01) return `$${val.toFixed(3)}`;
    return `$${val.toFixed(2)}`;
  }
  if (metric === 'requests') {
    return `${formatFullNumber(Math.round(val))} reqs`;
  }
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

  private setMetricMode(next: TimelineMetricMode) {
    if (this.metricMode === next) return;
    this.metricMode = next;
    this.dispatchEvent(
      new CustomEvent('timeline-mode-change', {
        detail: { metricMode: next, stackMode: this.stackMode },
        bubbles: true,
        composed: true
      })
    );
  }

  private setStackMode(next: TimelineStackMode) {
    if (this.stackMode === next) return;
    this.stackMode = next;
    this.dispatchEvent(
      new CustomEvent('timeline-mode-change', {
        detail: { metricMode: this.metricMode, stackMode: next },
        bubbles: true,
        composed: true
      })
    );
  }

  private computeTopDimensionSeries(dim: 'models' | 'accounts'): {
    series: SeriesMeta[];
    topKeys: Set<string>;
    hasOther: boolean;
  } {
    const acc = new Map<string, SeriesMeta>();
    for (const bar of this.items) {
      const entries = bar[dim] || [];
      for (const entry of entries) {
        const val = pickMetricValue(this.metricMode, entry);
        if (val <= 0) continue;
        const cur = acc.get(entry.key) || {
          key: entry.key,
          label: entry.label,
          color: entry.color,
          total: 0
        };
        cur.total += val;
        acc.set(entry.key, cur);
      }
    }
    const sorted = Array.from(acc.values()).sort((a, b) => b.total - a.total);
    const top = sorted.slice(0, MAX_STACK_SERIES);
    const rest = sorted.slice(MAX_STACK_SERIES);
    const topKeys = new Set(top.map((s) => s.key));
    const series = [...top];
    if (rest.length > 0) {
      series.push({
        key: '__other__',
        label: `Other (${rest.length})`,
        color: OTHER_COLOR,
        total: rest.reduce((s, r) => s + r.total, 0)
      });
    }
    return { series, topKeys, hasOther: rest.length > 0 };
  }

  private buildBarSegments(
    item: TimelineBarItem,
    topSeries: SeriesMeta[],
    topKeys: Set<string>
  ): Array<{ key: string; label: string; val: number; color: string }> {
    if (this.stackMode === 'models' || this.stackMode === 'accounts') {
      const entries: TimelineDimensionEntry[] = item[this.stackMode] || [];
      const bucketVals = new Map<string, number>();
      let otherVal = 0;
      for (const entry of entries) {
        const val = pickMetricValue(this.metricMode, entry);
        if (val <= 0) continue;
        if (topKeys.has(entry.key)) {
          bucketVals.set(entry.key, (bucketVals.get(entry.key) || 0) + val);
        } else {
          otherVal += val;
        }
      }
      const out: Array<{ key: string; label: string; val: number; color: string }> = [];
      // Render from top series down or bottom-to-top in reverse so top #1 sits cleanly at the base
      for (let i = topSeries.length - 1; i >= 0; i--) {
        const s = topSeries[i];
        const val = s.key === '__other__' ? otherVal : bucketVals.get(s.key) || 0;
        if (val > 0) {
          out.push({ key: s.key, label: s.label, val, color: s.color });
        }
      }
      return out;
    }

    if (this.metricMode === 'cost') {
      const val = item.cost || 0;
      return val > 0
        ? [{ key: 'cost', label: 'Estimated Cost', val, color: 'var(--md-sys-color-primary, #9b4528)' }]
        : [];
    }

    if (this.metricMode === 'requests') {
      const val = item.requests || 0;
      return val > 0
        ? [{ key: 'requests', label: 'Requests', val, color: 'var(--md-sys-color-primary, #9b4528)' }]
        : [];
    }

    return [
      { key: 'cache', label: 'Cache', val: item.cacheRead, color: 'var(--aura-tok-cache)' },
      { key: 'in', label: 'Input', val: item.inTok, color: 'var(--aura-tok-in)' },
      { key: 'out', label: 'Output', val: item.outTok, color: 'var(--aura-tok-out)' },
      { key: 'think', label: 'Think', val: item.thinkTok, color: 'var(--aura-tok-think)' }
    ].filter((seg) => seg.val > 0);
  }

  private getBarTotal(item: TimelineBarItem): number {
    if (this.stackMode === 'models' || this.stackMode === 'accounts') {
      const entries = item[this.stackMode] || [];
      return entries.reduce((sum, e) => sum + pickMetricValue(this.metricMode, e), 0);
    }
    if (this.metricMode === 'cost') return item.cost || 0;
    if (this.metricMode === 'requests') return item.requests || 0;
    return item.inTok + item.cacheRead + item.outTok + item.thinkTok;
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

  private renderToolbar(showCacheToggle: boolean) {
    if (!this.showControls && !showCacheToggle) return null;
    const metricOptions: ReadonlyArray<{ value: TimelineMetricMode; label: string }> = [
      { value: 'tokens', label: 'Tokens' },
      { value: 'cost', label: 'Cost' },
      { value: 'requests', label: 'Requests' }
    ];
    const stackOptions: ReadonlyArray<{ value: Exclude<TimelineStackMode, 'mix'>; label: string }> = [
      { value: 'models', label: 'By Model' },
      { value: 'accounts', label: 'By Account' }
    ];

    return html`
      <div
        class="chart-toolbar"
        role="toolbar"
        aria-label="Timeline chart options"
        aria-controls="timeline-plot"
      >
        ${this.showControls
          ? html`
              <div class="toolbar-group" role="group" aria-label="Primary metric">
                <m3e-button-group class="metric-group" variant="connected" size="extra-small">
                  ${metricOptions.map(
                    (opt) => html`
                      <m3e-button
                        variant="tonal"
                        size="extra-small"
                        toggle
                        value=${opt.value}
                        .selected=${live(this.metricMode === opt.value)}
                        @beforeinput=${(e: Event) => {
                          if (this.metricMode === opt.value) e.preventDefault();
                        }}
                        @change=${(e: Event) => {
                          if ((e.currentTarget as M3eButtonElement).selected) {
                            this.setMetricMode(opt.value);
                          }
                        }}
                      >
                        ${opt.label}
                      </m3e-button>
                    `
                  )}
                </m3e-button-group>
              </div>
              <span class="tb-sep" role="separator" aria-orientation="vertical"></span>
              <div class="toolbar-group" role="group" aria-label="Breakdown and overlays">
                <m3e-filter-chip-set
                  class="breakdown-chips"
                  aria-label="Stack bars by dimension"
                >
                  ${stackOptions.map(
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
                ${showCacheToggle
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
                  : null}
              </div>
            `
          : showCacheToggle
            ? html`
                <div class="toolbar-group" role="group" aria-label="Chart overlays">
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
                </div>
              `
            : null}
      </div>
    `;
  }

  render() {
    if (!this.items || this.items.length === 0) {
      return html`
        <div class="chart-shell">
          <div class="header">
            <div class="title-block">
              <h2 class="title">${this.heading}</h2>
              ${this.subtitle ? html`<div class="subtitle">${this.subtitle}</div>` : null}
            </div>
            ${this.renderToolbar(false)}
          </div>
          <div class="svg-measure">
            <div class="empty">No timeline activity in this range.</div>
          </div>
        </div>
      `;
    }

    const isDimensionStack = this.stackMode === 'models' || this.stackMode === 'accounts';
    const dimMeta = isDimensionStack
      ? this.computeTopDimensionSeries(this.stackMode as 'models' | 'accounts')
      : { series: [] as SeriesMeta[], topKeys: new Set<string>(), hasOther: false };

    let rawMax = 0;
    for (const it of this.items) {
      const tot = this.getBarTotal(it);
      if (tot > rawMax) rawMax = tot;
    }

    if (isDimensionStack && dimMeta.series.length === 0) {
      return html`
        <div class="chart-shell">
          <div class="header">
            <div class="title-block">
              <h2 class="title">${this.heading}</h2>
              ${this.subtitle ? html`<div class="subtitle">${this.subtitle}</div>` : null}
            </div>
            ${this.renderToolbar(false)}
          </div>
          <div class="svg-measure">
            <div class="empty">
              No ${this.stackMode === 'models' ? 'model' : 'account'} activity recorded in this range.
            </div>
          </div>
        </div>
      `;
    }

    const hasCacheData =
      this.showCacheOverlay &&
      this.items.some((it) => it.cacheHitPct !== null && it.cacheHitPct !== undefined);
    const overlayActive = hasCacheData && this.cacheLineEnabled;

    const yAxisW = 48;
    const boxW = Math.max(260, this.containerWidth - yAxisW);
    const padL = 6;
    const padR = overlayActive ? 42 : 20;
    const padT = 16;
    const padB = 26;
    const minSlot = this.items.length > 80 ? 5 : 10;
    const svgW = Math.max(boxW, padL + padR + this.items.length * minSlot);
    const height = 224;
    const plotW = Math.max(40, svgW - padL - padR);
    const plotH = height - padT - padB;

    const maxVal =
      this.metricMode === 'cost' ? Math.max(0.01, rawMax) : Math.max(1, rawMax);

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
    const hoveredSegments = hovered
      ? isDimensionStack
        ? this.buildBarSegments(hovered, dimMeta.series, dimMeta.topKeys).slice().reverse()
        : this.buildBarSegments(hovered, [], new Set())
      : [];
    const hoveredTotal = hovered ? this.getBarTotal(hovered) : 0;
    const metricUnitLabel =
      this.metricMode === 'cost' ? 'USD' : this.metricMode === 'requests' ? 'requests' : 'tokens';

    return html`
      <div class="chart-shell">
        <div class="header">
          <div class="title-block">
            <h2 class="title">${this.heading}</h2>
            ${this.subtitle ? html`<div class="subtitle">${this.subtitle}</div>` : null}
          </div>
          ${this.renderToolbar(hasCacheData)}
        </div>

        <div class="legend-bar">
          <div class="legend">
            ${isDimensionStack
              ? dimMeta.series.map(
                  (s) => html`
                    <span class="legend-item">
                      <i class="dot" aria-hidden="true" style="background:${s.color}"></i>
                      ${s.label}
                    </span>
                  `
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
            this.hideChartTooltip();
          }}
        >
          <div class="svg-plot-row">
            <svg
              class="crisp y-axis-pin"
              width="${yAxisW}"
              height="${height}"
              viewBox="0 0 ${yAxisW} ${height}"
              aria-hidden="true"
            >
              ${[0.25, 0.5, 0.75, 1].map((frac) => {
                const y = padT + plotH * (1 - frac);
                return svg`
                  <text x="${yAxisW - 6}" y="${y + 3.5}" text-anchor="end" font-size="10.5"
                    fill="var(--md-sys-color-on-surface-variant, #49454f)">${formatAxisTick(maxVal * frac, this.metricMode)}</text>
                `;
              })}
            </svg>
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
                role="img"
                aria-label="${this.heading} chart (${this.stackMode} ${metricUnitLabel}) with ${this.items.length} time buckets, peak ${formatAxisTick(maxVal, this.metricMode)} ${metricUnitLabel}"
              >
                ${[0.25, 0.5, 0.75, 1].map((frac) => {
                  const y = padT + plotH * (1 - frac);
                  return svg`
                    <line x1="${padL}" y1="${y}" x2="${svgW - padR}" y2="${y}"
                      stroke="var(--md-sys-color-outline-variant, #cac4d0)" stroke-opacity="0.35" stroke-dasharray="3 3" />
                    ${overlayActive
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
                const segs = this.buildBarSegments(it, dimMeta.series, dimMeta.topKeys);
                let curY = padT + plotH;
                const isHov = this.hoverIdx === idx;
                return svg`
                  <g style="cursor:crosshair">
                    <rect x="${padL + idx * slotW}" y="${padT}" width="${slotW}" height="${plotH}"
                      fill="${isHov ? 'var(--md-sys-color-surface-container-highest)' : 'transparent'}" opacity="0.5" rx="4" />
                    ${segs.map((seg) => {
                      if (seg.val <= 0) return null;
                      const h = Math.max(1.5, (seg.val / maxVal) * plotH);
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

              ${overlayActive && cachePts.length > 1
                ? svg`<polyline fill="none" stroke="var(--md-sys-color-primary, #6750a4)" stroke-width="2"
                    stroke-linecap="round" stroke-linejoin="round" points="${cachePts.join(' ')}" />`
                : null}
              ${overlayActive &&
              hovered &&
              hovered.cacheHitPct !== null &&
              hovered.cacheHitPct !== undefined
                ? svg`<circle cx="${hovCenterX}"
                    cy="${padT + plotH - (Math.max(0, Math.min(100, hovered.cacheHitPct)) / 100) * plotH}"
                    r="4.5" fill="var(--md-sys-color-primary)" stroke="var(--md-sys-color-surface)" stroke-width="1.5" />`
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
                  ${isDimensionStack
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
                          <div class="tip-row">
                            <span class="tip-k"><i class="dot" aria-hidden="true" style="background:var(--aura-tok-cache)"></i>Cache</span>
                            <span class="tip-v">${formatFullNumber(hovered.cacheRead)}</span>
                          </div>
                          <div class="tip-row">
                            <span class="tip-k"><i class="dot" aria-hidden="true" style="background:var(--aura-tok-in)"></i>Input</span>
                            <span class="tip-v">${formatFullNumber(hovered.inTok)}</span>
                          </div>
                          <div class="tip-row">
                            <span class="tip-k"><i class="dot" aria-hidden="true" style="background:var(--aura-tok-out)"></i>Output</span>
                            <span class="tip-v">${formatFullNumber(hovered.outTok)}</span>
                          </div>
                          ${hovered.thinkTok > 0
                            ? html`
                                <div class="tip-row">
                                  <span class="tip-k"><i class="dot" aria-hidden="true" style="background:var(--aura-tok-think)"></i>Think</span>
                                  <span class="tip-v">${formatFullNumber(hovered.thinkTok)}</span>
                                </div>
                              `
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
