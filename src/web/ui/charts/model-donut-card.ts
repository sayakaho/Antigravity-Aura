import { html, LitElement } from 'lit';
import type { OverviewModelSummary } from '../../../shared/analytics';
import { getModelColor } from '../../../shared/catalog';
import { formatCompactNumber } from '../../../shared/format';
import {
  formatBreakdownMetricSlice,
  formatBreakdownRowValues,
  renderDonutSplit
} from './breakdown-donut-card';
import {
  renderConnectedToggleGroup,
  SHARED_CHART_STYLES,
  SHARED_CHART_TOOLBAR_STYLES,
  SHARED_DONUT_CARD_STYLES,
  type ConnectedToggleOption
} from './shared';
import type { DonutSliceItem, TimelineMetricMode } from './types';

const METRIC_OPTIONS: ReadonlyArray<ConnectedToggleOption<TimelineMetricMode>> = [
  { value: 'tokens', label: 'Tokens' },
  { value: 'cost', label: 'Cost' },
  { value: 'requests', label: 'Requests' }
];

interface ModelRow {
  model: OverviewModelSummary;
  color: string;
  val: number;
  primaryVal: string;
  secondaryDetail: string;
  cacheRate: number;
}

interface ModelDerived {
  activeMode: TimelineMetricMode;
  metricOptions: ConnectedToggleOption<TimelineMetricMode>[];
  rows: ModelRow[];
  slices: DonutSliceItem[];
  centerValue: string;
  centerLabel: string;
}

export class AuraModelDonutCardElement extends LitElement {
  static properties = {
    models: { type: Array },
    heading: { type: String },
    metricMode: { type: String, state: true },
    hoverKey: { type: String, state: true }
  };

  static styles = [SHARED_CHART_STYLES, SHARED_CHART_TOOLBAR_STYLES, SHARED_DONUT_CARD_STYLES];

  declare models: OverviewModelSummary[];
  declare heading: string;
  declare metricMode: TimelineMetricMode;
  declare hoverKey: string;

  private derived: ModelDerived | null = null;

  constructor() {
    super();
    this.models = [];
    this.heading = 'Model Consumption';
    this.metricMode = 'tokens';
    this.hoverKey = '';
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    if (!this.derived || changed.has('models') || changed.has('metricMode')) {
      this.derived = this.computeDerived();
    }
  }

  private computeDerived(): ModelDerived {
    const allModels = (this.models || []).filter((m) => m.totalTokens > 0 || m.requests > 0 || m.cost > 0);
    const hasCost = allModels.some((m) => (m.cost || 0) > 0);
    const activeMode: TimelineMetricMode = this.metricMode === 'cost' && !hasCost ? 'tokens' : this.metricMode;

    const usedColors = new Set<string>();
    const rawRows = allModels
      .map((model, idx) => ({
        model,
        color: getModelColor(model.modelId, idx, usedColors),
        val: activeMode === 'cost' ? model.cost || 0 : activeMode === 'requests' ? model.requests || 0 : model.totalTokens || 0
      }))
      .filter((e) => e.val > 0)
      .sort((a, b) => b.val - a.val);

    const total = Math.max(activeMode === 'cost' ? 1e-6 : 1, rawRows.reduce((s, r) => s + r.val, 0));
    const slices: DonutSliceItem[] = [];
    const rows: ModelRow[] = rawRows.map(({ model, color, val }) => {
      slices.push(
        formatBreakdownMetricSlice(activeMode, {
          key: model.modelId,
          label: model.modelName,
          color,
          val,
          total,
          totalTokens: model.totalTokens,
          cost: model.cost || 0,
          requests: model.requests
        })
      );
      const { primaryVal, secondaryDetail } = formatBreakdownRowValues(activeMode, {
        val,
        total,
        totalTokens: model.totalTokens,
        cost: model.cost || 0,
        requests: model.requests
      });
      const rawPrompt = model.inputTok + model.cacheRead;
      return {
        model,
        color,
        val,
        primaryVal,
        secondaryDetail,
        cacheRate: rawPrompt > 0 ? Math.round((model.cacheRead / rawPrompt) * 100) : 0
      };
    });

    return {
      activeMode,
      metricOptions: METRIC_OPTIONS.map((o) => (o.value === 'cost' ? { ...o, disabled: !hasCost } : o)),
      rows,
      slices,
      centerValue: activeMode === 'cost' ? `$${total.toFixed(2)}` : formatCompactNumber(total),
      centerLabel: activeMode === 'cost' ? 'Model Cost' : activeMode === 'requests' ? 'Requests' : 'Model Tokens'
    };
  }

  private emitModelSelect(modelId: string): void {
    this.dispatchEvent(new CustomEvent('model-select', { detail: { modelId }, bubbles: true, composed: true }));
  }

  render() {
    const d = this.derived ?? this.computeDerived();
    return html`
      <section class="chart-shell tabular-nums" aria-labelledby="model-donut-heading">
        <div class="header">
          <div class="title-block">
            <h2 id="model-donut-heading" class="title">${this.heading}</h2>
            <div class="subtitle">Select a slice or model row to filter Request Stream</div>
          </div>
          <div class="chart-toolbar" role="toolbar" aria-label="Model consumption controls">
            <div class="toolbar-group" role="group" aria-label="Model breakdown metric">
              ${renderConnectedToggleGroup({
                ariaLabel: 'Model breakdown metric',
                value: d.activeMode,
                options: d.metricOptions,
                onChange: (next) => {
                  this.metricMode = next;
                  this.hoverKey = '';
                }
              })}
            </div>
          </div>
        </div>

        ${d.rows.length === 0
          ? html`<div class="empty">No model consumption recorded in range.</div>`
          : renderDonutSplit({
              slices: d.slices,
              centerValue: d.centerValue,
              centerLabel: d.centerLabel,
              activeKey: this.hoverKey,
              onHover: (key) => (this.hoverKey = key),
              onSelect: (slice) => this.emitModelSelect(slice.key),
              listContent: html`
                <div class="donut-list">
                  ${d.rows.map(({ model: m, color, primaryVal, secondaryDetail, cacheRate }) => html`
                    <button
                      type="button"
                      class="seg-item clickable ${this.hoverKey === m.modelId ? 'active' : ''}"
                      @mouseenter=${() => (this.hoverKey = m.modelId)}
                      @mouseleave=${() => (this.hoverKey = '')}
                      @focus=${() => (this.hoverKey = m.modelId)}
                      @blur=${() => (this.hoverKey = '')}
                      @click=${() => this.emitModelSelect(m.modelId)}
                    >
                      <div class="seg-top">
                        <div class="seg-left">
                          <i class="swatch-dot" aria-hidden="true" style="background:${color}"></i>
                          <div class="seg-title">
                            <span>${m.modelName}</span>
                            ${m.modelId && m.modelId !== m.modelName ? html`<span class="mono-badge">${m.modelId}</span>` : null}
                          </div>
                        </div>
                        <div class="seg-right">
                          <div class="seg-val">${primaryVal}</div>
                          <div class="seg-pct">${secondaryDetail}</div>
                        </div>
                      </div>
                      <div class="seg-meta">
                        ${d.activeMode !== 'requests' ? html`<span>${m.requests} reqs</span>` : null}
                        <span>TPS ${m.avgTps}</span>
                        <span>TTFT ${m.avgTtft}s</span>
                        <span>Cache ${cacheRate}%</span>
                        <span>In ${formatCompactNumber(m.inputTok)}</span>
                        <span>Out ${formatCompactNumber(m.outTok)}</span>
                        ${m.thinkTok > 0 ? html`<span>Think ${formatCompactNumber(m.thinkTok)}</span>` : null}
                      </div>
                    </button>
                  `)}
                </div>
              `
            })}
      </section>
    `;
  }
}
