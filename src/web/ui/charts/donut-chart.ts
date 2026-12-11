import { css, html, LitElement, svg } from 'lit';
import { formatFullNumber } from '../../../shared/format';
import type { AuraChartTooltipElement } from '../chart-tooltip';
import '../chart-tooltip';
import type { DonutSliceItem } from './types';

interface ComputedSegment extends DonutSliceItem {
  pct: number;
  dashLen: number;
  offset: number;
}

interface DonutDerived {
  sz: number;
  strokeW: number;
  r: number;
  cx: number;
  circ: number;
  segments: ComputedSegment[];
}

export class AuraDonutChartElement extends LitElement {
  static properties = {
    slices: { type: Array },
    size: { type: Number },
    thickness: { type: Number },
    centerValue: { type: String },
    centerLabel: { type: String },
    activeKey: { type: String },
    pointerHoveredKey: { type: String, state: true }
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
      transition: opacity 150ms ease;
    }
    circle.seg:focus-visible {
      outline: 2px solid var(--md-sys-color-primary, #9b4528);
      outline-offset: 2px;
    }
    @media (prefers-reduced-motion: no-preference) {
      circle.seg {
        transition: opacity 150ms ease, stroke-width 180ms var(--aura-spring, ease);
      }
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
      padding: 1.125rem;
    }
    .center-val {
      font-size: 1.125rem;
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
      font-size: 0.6875rem;
      font-weight: 600;
      color: var(--md-sys-color-on-surface-variant);
      margin-top: 0.125rem;
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 9999px;
      display: inline-block;
      flex-shrink: 0;
    }
    .tip-head {
      font-weight: 700;
      margin-bottom: 6px;
      padding-bottom: 5px;
      border-bottom: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 30%, transparent);
      color: var(--md-sys-color-on-surface);
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
    }
    .tip-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 14px;
      padding: 1px 0;
    }
    .tip-k {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      color: var(--md-sys-color-on-surface-variant);
    }
    .tip-v {
      font-weight: 700;
      color: var(--md-sys-color-on-surface);
      white-space: nowrap;
    }
  `;

  declare slices: DonutSliceItem[];
  declare size: number;
  declare thickness: number;
  declare centerValue: string;
  declare centerLabel: string;
  declare activeKey: string;
  declare pointerHoveredKey: string;

  private derived: DonutDerived | null = null;

  constructor() {
    super();
    this.slices = [];
    this.size = 188;
    this.thickness = 24;
    this.centerValue = '-';
    this.centerLabel = 'Total';
    this.activeKey = '';
    this.pointerHoveredKey = '';
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.hideTooltip(true);
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    if (!this.derived || changed.has('slices') || changed.has('size') || changed.has('thickness')) {
      this.derived = this.computeDerived();
    }
  }

  private computeDerived(): DonutDerived {
    const valid = (this.slices || []).filter((s) => s.value > 0);
    const total = valid.reduce((acc, s) => acc + s.value, 0);
    const sz = Math.max(100, this.size);
    const strokeW = Math.min(sz * 0.22, Math.max(12, this.thickness));
    const r = (sz - strokeW - 8) / 2;
    const cx = sz / 2;
    const circ = 2 * Math.PI * r;
    const gap = valid.length > 1 ? Math.min(4, circ * 0.012) : 0;

    let offset = 0;
    const segments: ComputedSegment[] = valid.map((s) => {
      const frac = total > 0 ? s.value / total : 0;
      const rawLen = frac * circ;
      const dashLen = Math.max(0.5, rawLen - gap);
      const seg = { ...s, pct: frac * 100, dashLen, offset };
      offset += rawLen;
      return seg;
    });
    return { sz, strokeW, r, cx, circ, segments };
  }

  private get tooltipEl(): AuraChartTooltipElement | null {
    return this.renderRoot.querySelector('aura-chart-tooltip') as AuraChartTooltipElement | null;
  }

  private hideTooltip(immediate = false): void {
    void this.tooltipEl?.hide(immediate);
  }

  private emitHover(key: string) {
    this.pointerHoveredKey = key;
    if (!key) this.hideTooltip();
    this.dispatchEvent(new CustomEvent('slice-hover', { detail: { key }, bubbles: true, composed: true }));
  }

  private onSliceEnter(seg: ComputedSegment) {
    if (this.pointerHoveredKey === seg.key) return;
    this.emitHover(seg.key);
    const d = this.derived;
    const svgEl = this.renderRoot.querySelector('svg');
    const tip = this.tooltipEl;
    if (!d || !svgEl || !tip) return;
    const rect = svgEl.getBoundingClientRect();
    const midAngle = ((seg.offset + seg.dashLen / 2) / Math.max(1, d.circ)) * Math.PI * 2 - Math.PI / 2;
    const ringRadius = d.r + d.strokeW / 2;
    const ax = rect.left + d.cx + Math.cos(midAngle) * ringRadius;
    const ay = rect.top + d.cx + Math.sin(midAngle) * ringRadius;
    tip.showNearAnchor({ left: ax - 6, right: ax + 6, top: ay - 16 });
  }

  private emitSelect(slice: DonutSliceItem) {
    this.dispatchEvent(new CustomEvent('slice-select', { detail: slice, bubbles: true, composed: true }));
  }

  render() {
    const d = this.derived ?? this.computeDerived();
    const activeSlice = this.activeKey ? d.segments.find((s) => s.key === this.activeKey) : null;
    const hoveredSlice = this.pointerHoveredKey ? d.segments.find((s) => s.key === this.pointerHoveredKey) : null;

    return html`
      <div class="donut-wrap" style="width:${d.sz}px;height:${d.sz}px;" @mouseleave=${() => this.emitHover('')}>
        <svg
          width="${d.sz}"
          height="${d.sz}"
          viewBox="0 0 ${d.sz} ${d.sz}"
          role="img"
          aria-label="${this.centerLabel}: ${this.centerValue} across ${d.segments.length} segments"
        >
          <circle
            cx="${d.cx}"
            cy="${d.cx}"
            r="${d.r}"
            fill="none"
            stroke="var(--md-sys-color-surface-container-highest, #e6e0e9)"
            stroke-width="${d.strokeW}"
            opacity="0.55"
          />
          <g transform="rotate(-90 ${d.cx} ${d.cx})">
            ${d.segments.map((seg) => {
              const isAct = this.activeKey === seg.key;
              return svg`
                <circle
                  class="seg"
                  tabindex="0"
                  role="button"
                  aria-label="${seg.label}: ${seg.pct.toFixed(1)}% (${seg.formattedValue ?? formatFullNumber(seg.value)})"
                  cx="${d.cx}"
                  cy="${d.cx}"
                  r="${d.r}"
                  stroke="${seg.color}"
                  stroke-width="${isAct ? d.strokeW + 4 : d.strokeW}"
                  stroke-dasharray="${seg.dashLen.toFixed(2)} ${(d.circ - seg.dashLen).toFixed(2)}"
                  stroke-dashoffset="${(-seg.offset).toFixed(2)}"
                  stroke-linecap="butt"
                  opacity="${this.activeKey && !isAct ? '0.32' : '1'}"
                  @mouseenter=${() => this.onSliceEnter(seg)}
                  @focus=${() => this.onSliceEnter(seg)}
                  @blur=${() => this.emitHover('')}
                  @click=${() => this.emitSelect(seg)}
                  @keydown=${(e: KeyboardEvent) => {
                    if (e.key === 'Enter') this.emitSelect(seg);
                    else if (e.key === ' ') e.preventDefault();
                  }}
                  @keyup=${(e: KeyboardEvent) => {
                    if (e.key === ' ') this.emitSelect(seg);
                  }}
                />
              `;
            })}
          </g>
        </svg>

        <div class="center-readout tabular-nums" aria-hidden="true">
          <div class="center-val" style="${activeSlice ? `color:${activeSlice.color}` : ''}">
            ${activeSlice ? `${activeSlice.pct.toFixed(1)}%` : this.centerValue}
          </div>
          <div class="center-lbl">${activeSlice ? activeSlice.label : this.centerLabel}</div>
        </div>

        <aura-chart-tooltip>
          ${hoveredSlice
            ? html`
                <div class="tip-head">
                  <span class="tip-k"><i class="dot" aria-hidden="true" style="background:${hoveredSlice.color}"></i>${hoveredSlice.label}</span>
                  <span class="tip-v">${hoveredSlice.pct.toFixed(1)}%</span>
                </div>
                <div class="tip-row">
                  <span class="tip-k">Value</span>
                  <span class="tip-v">${hoveredSlice.formattedValue ?? formatFullNumber(hoveredSlice.value)}</span>
                </div>
                ${hoveredSlice.subtext
                  ? html`<div class="tip-row"><span class="tip-k">Detail</span><span class="tip-v">${hoveredSlice.subtext}</span></div>`
                  : null}
              `
            : null}
        </aura-chart-tooltip>
      </div>
    `;
  }
}
