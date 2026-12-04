import { html, LitElement } from 'lit';
import { live } from 'lit/directives/live.js';
import '@m3e/web/chips';
import type { M3eFilterChipElement } from '@m3e/web/chips';
import type { OverviewToolSummary, OverviewViewModel } from '../../../shared/analytics';
import { formatCompactNumber, formatFullNumber } from '../../../shared/format';
import './donut-chart';
import {
  renderConnectedToggleGroup,
  SHARED_CHART_STYLES,
  SHARED_CHART_TOOLBAR_STYLES,
  SHARED_DONUT_CARD_STYLES,
  type ConnectedToggleOption
} from './shared';
import type { DonutSliceItem } from './types';

type EcosystemTab = 'mix' | 'tools';
type ToolGroupMode = 'tool' | 'category';

const TOOL_GROUP_OPTIONS: ReadonlyArray<ConnectedToggleOption<ToolGroupMode>> = [
  { value: 'tool', label: 'By Tool' },
  { value: 'category', label: 'By Category' }
];

export class AuraMixEcosystemCardElement extends LitElement {
  static properties = {
    tokens: { type: Object },
    cacheEff: { type: Number },
    tools: { type: Array },
    showAllTools: { type: Boolean },
    heading: { type: String },
    activeTab: { type: String, state: true },
    excludeCache: { type: Boolean, state: true },
    toolGroupMode: { type: String, state: true },
    selectedCategory: { type: String, state: true },
    hoverKey: { type: String, state: true }
  };

  static styles = [SHARED_CHART_STYLES, SHARED_CHART_TOOLBAR_STYLES, SHARED_DONUT_CARD_STYLES];

  declare tokens: OverviewViewModel['tokens'] | null;
  declare cacheEff: number;
  declare tools: OverviewToolSummary[];
  declare showAllTools: boolean;
  declare heading: string;
  declare activeTab: EcosystemTab;
  declare excludeCache: boolean;
  declare toolGroupMode: ToolGroupMode;
  declare selectedCategory: string;
  declare hoverKey: string;

  constructor() {
    super();
    this.tokens = null;
    this.cacheEff = 0;
    this.tools = [];
    this.showAllTools = false;
    this.heading = 'Token Mix & Tool Ecosystem';
    this.activeTab = 'mix';
    this.excludeCache = false;
    this.toolGroupMode = 'tool';
    this.selectedCategory = '';
    this.hoverKey = '';
  }

  private renderTokenMix() {
    const tok = this.tokens || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: 0 };
    const nonCacheTok = tok.input + tok.output + tok.thinking;
    const canExcludeCache = tok.cacheRead > 0 && nonCacheTok > 0;
    const hideCache = this.excludeCache && canExcludeCache;

    const slices: DonutSliceItem[] = [
      ...(hideCache
        ? []
        : [
            {
              key: 'cache',
              label: 'Cache Read',
              value: tok.cacheRead,
              color: 'var(--aura-tok-cache)',
              formattedValue: formatFullNumber(tok.cacheRead)
            }
          ]),
      {
        key: 'input',
        label: 'Uncached Input',
        value: tok.input,
        color: 'var(--aura-tok-in)',
        formattedValue: formatFullNumber(tok.input)
      },
      {
        key: 'output',
        label: 'Output',
        value: tok.output,
        color: 'var(--aura-tok-out)',
        formattedValue: formatFullNumber(tok.output)
      },
      {
        key: 'think',
        label: 'Thinking',
        value: tok.thinking,
        color: 'var(--aura-tok-think)',
        formattedValue: formatFullNumber(tok.thinking)
      }
    ].filter((s) => s.value > 0);

    const total = Math.max(
      1,
      slices.reduce((sum, s) => sum + s.value, 0)
    );

    if (slices.length === 0) {
      return html`<div class="empty">No token composition data in range.</div>`;
    }

    return html`
      <div class="donut-split">
        <aura-donut-chart
          .slices=${slices}
          .size=${192}
          .thickness=${26}
          centerValue=${hideCache ? formatCompactNumber(nonCacheTok) : `${this.cacheEff}%`}
          centerLabel=${hideCache ? 'Active Tokens' : 'Cache Hit'}
          .activeKey=${this.hoverKey}
          @slice-hover=${(e: CustomEvent<{ key: string }>) => (this.hoverKey = e.detail.key)}
        ></aura-donut-chart>

        <div class="donut-list">
          ${slices.map((s) => {
            const pct = (s.value / total) * 100;
            const active = this.hoverKey === s.key;
            return html`
              <div
                class="seg-item ${active ? 'active' : ''}"
                @mouseenter=${() => (this.hoverKey = s.key)}
                @mouseleave=${() => (this.hoverKey = '')}
              >
                <div class="seg-top">
                  <div class="seg-left">
                    <i class="swatch-dot" aria-hidden="true" style="background:${s.color}"></i>
                    <span class="seg-title">${s.label}</span>
                  </div>
                  <div class="seg-right">
                    <span class="seg-val">${formatCompactNumber(s.value)}</span>
                    <span class="seg-pct"> (${pct.toFixed(1)}%)</span>
                  </div>
                </div>
              </div>
            `;
          })}

          ${hideCache
            ? html`
                <div class="seg-item muted">
                  <div class="seg-top">
                    <div class="seg-left">
                      <i
                        class="swatch-dot"
                        aria-hidden="true"
                        style="background:var(--aura-tok-cache)"
                      ></i>
                      <span class="seg-title">Cache Read (Excluded)</span>
                    </div>
                    <div class="seg-right">
                      <span class="seg-val">${formatCompactNumber(tok.cacheRead)}</span>
                      <span class="seg-pct"> (${this.cacheEff}% Hit)</span>
                    </div>
                  </div>
                </div>
              `
            : null}
        </div>
      </div>
    `;
  }

  private buildCategoryEntries(allTools: OverviewToolSummary[], totalCalls: number) {
    const byCat = new Map<
      string,
      { category: string; count: number; toolCount: number; color: string; percentage: number }
    >();
    for (const t of allTools) {
      const prev = byCat.get(t.category);
      if (prev) {
        prev.count += t.count;
        prev.toolCount += 1;
      } else {
        byCat.set(t.category, {
          category: t.category,
          count: t.count,
          toolCount: 1,
          color: t.color,
          percentage: 0
        });
      }
    }
    return [...byCat.values()]
      .sort((a, b) => b.count - a.count)
      .map((entry) => ({
        ...entry,
        percentage: (entry.count / Math.max(1, totalCalls)) * 100
      }));
  }

  private renderToolEcosystem() {
    const allTools = this.tools || [];
    if (allTools.length === 0) {
      return html`<div class="empty">No tool calls recorded in range.</div>`;
    }

    const totalAllCalls = Math.max(
      1,
      allTools.reduce((sum, t) => sum + t.count, 0)
    );
    const categories = this.buildCategoryEntries(allTools, totalAllCalls);
    const activeCategory =
      this.selectedCategory && categories.some((c) => c.category === this.selectedCategory)
        ? this.selectedCategory
        : '';

    if (this.toolGroupMode === 'category') {
      const catSlices: DonutSliceItem[] = categories.map((c) => ({
        key: c.category,
        label: c.category,
        value: c.count,
        color: c.color,
        formattedValue: `${formatFullNumber(c.count)} calls`,
        subtext: `${c.toolCount} ${c.toolCount === 1 ? 'tool' : 'tools'}`
      }));

      return html`
        <div class="donut-split">
          <aura-donut-chart
            .slices=${catSlices}
            .size=${192}
            .thickness=${26}
            centerValue=${formatCompactNumber(totalAllCalls)}
            centerLabel=${`${categories.length} Categories`}
            .activeKey=${this.hoverKey}
            @slice-hover=${(e: CustomEvent<{ key: string }>) => (this.hoverKey = e.detail.key)}
            @slice-select=${(e: CustomEvent<DonutSliceItem>) => {
              this.selectedCategory = e.detail.key;
              this.toolGroupMode = 'tool';
              this.hoverKey = '';
            }}
          ></aura-donut-chart>

          <div class="donut-list">
            ${categories.map((c) => {
              const active = this.hoverKey === c.category;
              return html`
                <button
                  type="button"
                  class="seg-item clickable ${active ? 'active' : ''}"
                  @mouseenter=${() => (this.hoverKey = c.category)}
                  @mouseleave=${() => (this.hoverKey = '')}
                  @focus=${() => (this.hoverKey = c.category)}
                  @blur=${() => (this.hoverKey = '')}
                  @click=${() => {
                    this.selectedCategory = c.category;
                    this.toolGroupMode = 'tool';
                    this.hoverKey = '';
                  }}
                >
                  <div class="seg-top">
                    <div class="seg-left">
                      <span
                        class="cat-badge"
                        style="background:${c.color}20;color:${c.color};border-color:${c.color}44"
                      >
                        ${c.category}
                      </span>
                      <span class="seg-title">
                        ${c.toolCount} ${c.toolCount === 1 ? 'tool' : 'tools'}
                      </span>
                    </div>
                    <div class="seg-right">
                      <div class="seg-val">${formatFullNumber(c.count)}</div>
                      <div class="seg-pct">${c.percentage.toFixed(1)}%</div>
                    </div>
                  </div>
                </button>
              `;
            })}
          </div>
        </div>
      `;
    }

    const filteredTools = activeCategory
      ? allTools.filter((t) => t.category === activeCategory)
      : allTools;
    const scopedCalls = Math.max(
      1,
      filteredTools.reduce((sum, t) => sum + t.count, 0)
    );
    const topTools = filteredTools.slice(0, 8);
    const otherCalls = filteredTools.slice(8).reduce((sum, t) => sum + t.count, 0);
    const toolSlices: DonutSliceItem[] = topTools.map((t) => ({
      key: t.rawName,
      label: t.name || t.rawName,
      value: t.count,
      color: t.color,
      formattedValue: `${formatFullNumber(t.count)} calls`,
      subtext: t.category
    }));
    if (otherCalls > 0) {
      toolSlices.push({
        key: '__other__',
        label: `Other (${filteredTools.length - 8})`,
        value: otherCalls,
        color: '#94A3B8',
        formattedValue: `${formatFullNumber(otherCalls)} calls`
      });
    }

    const displayedTools = this.showAllTools ? filteredTools : filteredTools.slice(0, 6);

    return html`
      ${categories.length > 1
        ? html`
            <div class="legend-bar">
              <m3e-filter-chip-set class="breakdown-chips" aria-label="Filter tools by category">
                ${categories.map(
                  (c) => html`
                    <m3e-filter-chip
                      value=${c.category}
                      .selected=${live(activeCategory === c.category)}
                      @change=${(e: Event) => {
                        const chip = e.currentTarget as M3eFilterChipElement;
                        this.selectedCategory = chip.selected ? c.category : '';
                        this.hoverKey = '';
                      }}
                    >
                      <span slot="icon" class="chip-dot" style="background:${c.color}" aria-hidden="true"></span>
                      ${c.category}
                    </m3e-filter-chip>
                  `
                )}
              </m3e-filter-chip-set>
            </div>
          `
        : null}

      <div class="donut-split">
        <aura-donut-chart
          .slices=${toolSlices}
          .size=${192}
          .thickness=${26}
          centerValue=${formatCompactNumber(scopedCalls)}
          centerLabel=${activeCategory ? `${activeCategory} Calls` : 'Tool Calls'}
          .activeKey=${this.hoverKey}
          @slice-hover=${(e: CustomEvent<{ key: string }>) => (this.hoverKey = e.detail.key)}
        ></aura-donut-chart>

        <div style="flex:1 1 14rem;min-width:0;width:100%;">
          <div class="donut-list">
            ${displayedTools.map((t) => {
              const barPct = activeCategory ? (t.count / scopedCalls) * 100 : t.percentage;
              const active = this.hoverKey === t.rawName;
              return html`
                <div
                  class="seg-item ${active ? 'active' : ''}"
                  @mouseenter=${() => (this.hoverKey = t.rawName)}
                  @mouseleave=${() => (this.hoverKey = '')}
                >
                  <div class="seg-top">
                    <div class="seg-left">
                      <span
                        class="cat-badge"
                        style="background:${t.color}20;color:${t.color};border-color:${t.color}44"
                      >
                        ${t.category}
                      </span>
                      <div class="seg-title">
                        <span>${t.name}</span>
                        ${t.rawName !== t.name
                          ? html`<span class="mono-badge">${t.rawName}</span>`
                          : null}
                      </div>
                    </div>
                    <div class="seg-right">
                      <div class="seg-val">${formatFullNumber(t.count)}</div>
                      <div class="seg-pct">${barPct.toFixed(1)}%</div>
                    </div>
                  </div>
                </div>
              `;
            })}
          </div>

          ${filteredTools.length > 6
            ? html`
                <div class="show-more-row">
                  <m3e-button
                    variant="text"
                    size="small"
                    aria-expanded=${this.showAllTools ? 'true' : 'false'}
                    @click=${() => {
                      this.dispatchEvent(
                        new CustomEvent('toggle-show-all', { bubbles: true, composed: true })
                      );
                    }}
                  >
                    ${this.showAllTools ? 'Show top 6' : `Show all ${filteredTools.length} tools`}
                  </m3e-button>
                </div>
              `
            : null}
        </div>
      </div>
    `;
  }

  render() {
    const tok = this.tokens || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: 0 };
    const allTools = this.tools || [];
    const totalToolCalls = allTools.reduce((sum, t) => sum + t.count, 0);
    const nonCacheTok = tok.input + tok.output + tok.thinking;
    const canExcludeCache = tok.cacheRead > 0 && nonCacheTok > 0;
    const hideCache = this.excludeCache && canExcludeCache;

    const tabOptions: ReadonlyArray<ConnectedToggleOption<EcosystemTab>> = [
      { value: 'mix', label: 'Token Mix' },
      { value: 'tools', label: allTools.length > 0 ? `Tools (${allTools.length})` : 'Tools' }
    ];

    const subtitleText =
      this.activeTab === 'mix'
        ? hideCache
          ? `Cache Read (${formatCompactNumber(tok.cacheRead)}) excluded · Active input/output/thinking share`
          : `Prompt cache efficiency (${this.cacheEff}% hit) across active token classes`
        : allTools.length > 0
          ? `${formatFullNumber(totalToolCalls)} tool calls across ${allTools.length} tools`
          : 'Autonomous tool shares across the selected range';

    return html`
      <section class="chart-shell tabular-nums" aria-labelledby="mix-eco-heading">
        <div class="header">
          <div class="title-block">
            <h2 id="mix-eco-heading" class="title">${this.heading}</h2>
            <div class="subtitle">${subtitleText}</div>
          </div>

          <div class="chart-toolbar" role="toolbar" aria-label="Token mix and tool ecosystem controls">
            <div class="toolbar-group" role="group" aria-label="Panel view">
              ${renderConnectedToggleGroup({
                ariaLabel: 'Panel view',
                value: this.activeTab,
                options: tabOptions,
                onChange: (next) => {
                  this.activeTab = next;
                  this.hoverKey = '';
                }
              })}
            </div>

            ${this.activeTab === 'mix' && canExcludeCache
              ? html`
                  <span class="tb-sep" role="separator" aria-orientation="vertical"></span>
                  <div class="toolbar-group" role="group" aria-label="Token filter">
                    <m3e-filter-chip-set multi class="breakdown-chips" aria-label="Token filter">
                      <m3e-filter-chip
                        class="overlay-chip"
                        variant="outlined"
                        .selected=${live(this.excludeCache)}
                        @change=${(e: Event) => {
                          this.excludeCache = (e.currentTarget as M3eFilterChipElement).selected;
                          this.hoverKey = '';
                        }}
                      >
                        Exclude Cache
                      </m3e-filter-chip>
                    </m3e-filter-chip-set>
                  </div>
                `
              : this.activeTab === 'tools' && allTools.length > 0
                ? html`
                    <span class="tb-sep" role="separator" aria-orientation="vertical"></span>
                    <div class="toolbar-group" role="group" aria-label="Tool grouping">
                      ${renderConnectedToggleGroup({
                        ariaLabel: 'Tool grouping',
                        value: this.toolGroupMode,
                        options: TOOL_GROUP_OPTIONS,
                        onChange: (next) => {
                          this.toolGroupMode = next;
                          this.hoverKey = '';
                        }
                      })}
                    </div>
                  `
                : null}
          </div>
        </div>

        ${this.activeTab === 'mix' ? this.renderTokenMix() : this.renderToolEcosystem()}
      </section>
    `;
  }
}
