import { css, html, LitElement, svg } from 'lit';
import { formatFullNumber } from '../../../shared/format';
import type { AuraChartTooltipElement } from '../chart-tooltip';
import '../chart-tooltip';
import type { DonutSliceItem } from './types';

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

  private get tooltipEl(): AuraChartTooltipElement | null {
    return this.renderRoot.querySelector('aura-chart-tooltip') as AuraChartTooltipElement | null;
  }

  private hideTooltip(immediate = false): void {
    const tip = this.tooltipEl;
    if (tip) {
      void tip.hide(immediate);
    }
  }

  private emitHover(key: string) {
    this.pointerHoveredKey = key;
    if (!key) this.hideTooltip();
    this.dispatchEvent(new CustomEvent('slice-hover', { detail: { key }, bubbles: true, composed: true }));
  }

  private onSliceEnter(
    seg: DonutSliceItem & { pct: number; dashLen: number; offset: number },
    cx: number,
    r: number,
    strokeW: number,
    circ: number
  ) {
    if (this.pointerHoveredKey === seg.key) return;
    this.emitHover(seg.key);
    const svgEl = this.renderRoot.querySelector('svg');
    const tip = this.tooltipEl;
    if (!svgEl || !tip) return;
    const rect = svgEl.getBoundingClientRect();
    const midAngle = ((seg.offset + seg.dashLen / 2) / Math.max(1, circ)) * Math.PI * 2 - Math.PI / 2;
    const ringRadius = r + strokeW / 2;
    const ax = rect.left + cx + Math.cos(midAngle) * ringRadius;
    const ay = rect.top + cx + Math.sin(midAngle) * ringRadius;
    tip.showNearAnchor({
      left: ax - 6,
      right: ax + 6,
      top: ay - 16
    });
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
    const hoveredSlice = this.pointerHoveredKey
      ? segments.find((s) => s.key === this.pointerHoveredKey)
      : null;
    const readoutVal = activeSlice ? `${activeSlice.pct.toFixed(1)}%` : this.centerValue;
    const readoutLbl = activeSlice ? activeSlice.label : this.centerLabel;

    return html`
      <div
        class="donut-wrap"
        style="width:${sz}px;height:${sz}px;"
        @mouseleave=${() => this.emitHover('')}
      >
        <svg
          width="${sz}"
          height="${sz}"
          viewBox="0 0 ${sz} ${sz}"
          role="img"
          aria-label="${this.centerLabel}: ${this.centerValue} across ${segments.length} segments"
        >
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
                  tabindex="0"
                  role="button"
                  aria-label="${seg.label}: ${seg.pct.toFixed(1)}% (${seg.formattedValue ?? formatFullNumber(seg.value)})"
                  cx="${cx}"
                  cy="${cx}"
                  r="${r}"
                  stroke="${seg.color}"
                  stroke-width="${isAct ? strokeW + 4 : strokeW}"
                  stroke-dasharray="${seg.dashLen.toFixed(2)} ${(circ - seg.dashLen).toFixed(2)}"
                  stroke-dashoffset="${(-seg.offset).toFixed(2)}"
                  stroke-linecap="butt"
                  opacity="${dimmed ? '0.32' : '1'}"
                  @mouseenter=${() => this.onSliceEnter(seg, cx, r, strokeW, circ)}
                  @focus=${() => this.onSliceEnter(seg, cx, r, strokeW, circ)}
                  @blur=${() => this.emitHover('')}
                  @click=${() => this.emitSelect(seg)}
                  @keydown=${(e: KeyboardEvent) => {
                    if (e.key === 'Enter') {
                      this.emitSelect(seg);
                    } else if (e.key === ' ') {
                      e.preventDefault();
                    }
                  }}
                  @keyup=${(e: KeyboardEvent) => {
                    if (e.key === ' ') {
                      this.emitSelect(seg);
                    }
                  }}
                />
              `;
            })}
          </g>
        </svg>

        <div class="center-readout tabular-nums" aria-hidden="true">
          <div class="center-val" style="${activeSlice ? `color:${activeSlice.color}` : ''}">${readoutVal}</div>
          <div class="center-lbl">${readoutLbl}</div>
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
                  ? html`
                      <div class="tip-row">
                        <span class="tip-k">Detail</span>
                        <span class="tip-v">${hoveredSlice.subtext}</span>
                      </div>
                    `
                  : null}
              `
            : null}
        </aura-chart-tooltip>
      </div>
    `;
  }
}
