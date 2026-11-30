import { html, LitElement } from 'lit';
import type { OverviewModelSummary } from '../../../shared/analytics';
import { getModelColor } from '../../../shared/catalog';
import { formatCompactNumber, formatFullNumber } from '../../../shared/format';
import './donut-chart';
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

function getModelMetricValue(model: OverviewModelSummary, mode: TimelineMetricMode): number {
  if (mode === 'cost') return model.cost || 0;
  if (mode === 'requests') return model.requests || 0;
  return model.totalTokens || 0;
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

  constructor() {
    super();
    this.models = [];
    this.heading = 'Model Consumption';
    this.metricMode = 'tokens';
    this.hoverKey = '';
  }

  private emitModelSelect(modelId: string): void {
    this.dispatchEvent(
      new CustomEvent('model-select', {
        detail: { modelId },
        bubbles: true,
        composed: true
      })
    );
  }

  render() {
    const allModels = (this.models || []).filter(
      (m) => m.totalTokens > 0 || m.requests > 0 || m.cost > 0
    );
    const hasCost = allModels.some((m) => (m.cost || 0) > 0);
    const activeMode: TimelineMetricMode =
      this.metricMode === 'cost' && !hasCost ? 'tokens' : this.metricMode;

    // Assign palette colors before sorting by active metric so colors remain stable across toggles.
    const usedColors = new Set<string>();
    const coloredModels = allModels.map((model, idx) => ({
      model,
      color: getModelColor(model.modelId, idx, usedColors)
    }));

    const rows = coloredModels
      .map((entry) => ({
        ...entry,
        val: getModelMetricValue(entry.model, activeMode)
      }))
      .filter((entry) => entry.val > 0)
      .sort((a, b) => b.val - a.val);

    const total = Math.max(
      activeMode === 'cost' ? 1e-6 : 1,
      rows.reduce((sum, r) => sum + r.val, 0)
    );

    const slices: DonutSliceItem[] = rows.map(({ model, color, val }) => {
      const pct = (val / total) * 100;
      if (activeMode === 'cost') {
        return {
          key: model.modelId,
          label: model.modelName,
          value: val,
          color,
          formattedValue: `$${val.toFixed(2)}`,
          subtext: `${formatCompactNumber(model.totalTokens)} tok · ${model.requests} reqs`
        };
      }
      if (activeMode === 'requests') {
        return {
          key: model.modelId,
          label: model.modelName,
          value: val,
          color,
          formattedValue: `${formatFullNumber(val)} reqs`,
          subtext:
            model.cost > 0
              ? `$${model.cost.toFixed(2)} · ${formatCompactNumber(model.totalTokens)} tok`
              : `${formatCompactNumber(model.totalTokens)} tok`
        };
      }
      return {
        key: model.modelId,
        label: model.modelName,
        value: val,
        color,
        formattedValue: formatFullNumber(val),
        subtext: `${pct.toFixed(1)}% · ${model.requests} reqs`
      };
    });

    const centerValue =
      activeMode === 'cost'
        ? `$${total.toFixed(2)}`
        : formatCompactNumber(total);
    const centerLabel =
      activeMode === 'cost'
        ? 'Model Cost'
        : activeMode === 'requests'
          ? 'Requests'
          : 'Model Tokens';

    const metricOptions = METRIC_OPTIONS.map((opt) =>
      opt.value === 'cost' ? { ...opt, disabled: !hasCost } : opt
    );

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
                value: activeMode,
                options: metricOptions,
                onChange: (next) => {
                  this.metricMode = next;
                  this.hoverKey = '';
                }
              })}
            </div>
          </div>
        </div>

        ${rows.length === 0
          ? html`<div class="empty">No model consumption recorded in range.</div>`
          : html`
              <div class="donut-split">
                <aura-donut-chart
                  .slices=${slices}
                  .size=${192}
                  .thickness=${26}
                  centerValue=${centerValue}
                  centerLabel=${centerLabel}
                  .activeKey=${this.hoverKey}
                  @slice-hover=${(e: CustomEvent<{ key: string }>) =>
                    (this.hoverKey = e.detail.key)}
                  @slice-select=${(e: CustomEvent<DonutSliceItem>) =>
                    this.emitModelSelect(e.detail.key)}
                ></aura-donut-chart>

                <div class="donut-list">
                  ${rows.map(({ model: m, color, val }) => {
                    const pct = (val / total) * 100;
                    const active = this.hoverKey === m.modelId;
                    const rawPrompt = m.inputTok + m.cacheRead;
                    const cacheRate =
                      rawPrompt > 0 ? Math.round((m.cacheRead / rawPrompt) * 100) : 0;

                    const primaryVal =
                      activeMode === 'cost'
                        ? `$${m.cost.toFixed(2)}`
                        : activeMode === 'requests'
                          ? formatFullNumber(m.requests)
                          : formatCompactNumber(m.totalTokens);

                    const secondaryDetail =
                      activeMode === 'cost'
                        ? `${pct.toFixed(1)}% · ${formatCompactNumber(m.totalTokens)} tok`
                        : activeMode === 'requests'
                          ? `${pct.toFixed(1)}% · ${formatCompactNumber(m.totalTokens)} tok`
                          : m.cost > 0
                            ? `${pct.toFixed(1)}% · $${m.cost.toFixed(2)}`
                            : `${pct.toFixed(1)}% · ${m.requests} reqs`;

                    return html`
                      <button
                        type="button"
                        class="seg-item clickable ${active ? 'active' : ''}"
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
                              ${m.modelId && m.modelId !== m.modelName
                                ? html`<span class="mono-badge">${m.modelId}</span>`
                                : null}
                            </div>
                          </div>
                          <div class="seg-right">
                            <div class="seg-val">${primaryVal}</div>
                            <div class="seg-pct">${secondaryDetail}</div>
                          </div>
                        </div>

                        <div class="seg-meta">
                          ${activeMode !== 'requests' ? html`<span>${m.requests} reqs</span>` : null}
                          <span>TPS ${m.avgTps}</span>
                          <span>TTFT ${m.avgTtft}s</span>
                          <span>Cache ${cacheRate}%</span>
                          <span>In ${formatCompactNumber(m.inputTok)}</span>
                          <span>Out ${formatCompactNumber(m.outTok)}</span>
                          ${m.thinkTok > 0
                            ? html`<span>Think ${formatCompactNumber(m.thinkTok)}</span>`
                            : null}
                        </div>
                      </button>
                    `;
                  })}
                </div>
              </div>
            `}
      </section>
    `;
  }
}
