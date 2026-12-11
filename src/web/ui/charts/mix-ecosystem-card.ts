import { html, LitElement } from 'lit';
import { live } from 'lit/directives/live.js';
import '@m3e/web/chips';
import type { M3eFilterChipElement } from '@m3e/web/chips';
import type { OverviewToolSummary, OverviewViewModel } from '../../../shared/analytics';
import { formatCompactNumber, formatFullNumber } from '../../../shared/format';
import {
  buildTopSlicesWithOther,
  OTHER_SLICE_KEY,
  renderDonutSplit,
  renderShowMoreRow
} from './breakdown-donut-card';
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

interface CategoryEntry {
  category: string;
  count: number;
  toolCount: number;
  color: string;
  percentage: number;
}

interface MixEcoDerived {
  nonCacheTok: number;
  canExcludeCache: boolean;
  hideCache: boolean;
  mixSlices: DonutSliceItem[];
  mixTotal: number;
  totalToolCalls: number;
  categories: CategoryEntry[];
  activeCategory: string;
  catSlices: DonutSliceItem[];
  filteredTools: OverviewToolSummary[];
  scopedCalls: number;
  toolSlices: DonutSliceItem[];
}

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

  private derived: MixEcoDerived | null = null;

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

  protected willUpdate(changed: Map<string, unknown>): void {
    if (
      !this.derived ||
      changed.has('tokens') ||
      changed.has('tools') ||
      changed.has('excludeCache') ||
      changed.has('selectedCategory')
    ) {
      this.derived = this.computeDerived();
    }
  }

  private computeDerived(): MixEcoDerived {
    const tok = this.tokens || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: 0 };
    const nonCacheTok = tok.input + tok.output + tok.thinking;
    const canExcludeCache = tok.cacheRead > 0 && nonCacheTok > 0;
    const hideCache = this.excludeCache && canExcludeCache;

    const mixSlices: DonutSliceItem[] = [
      ...(hideCache
        ? []
        : [{ key: 'cache', label: 'Cache Read', value: tok.cacheRead, color: 'var(--aura-tok-cache)', formattedValue: formatFullNumber(tok.cacheRead) }]),
      { key: 'input', label: 'Uncached Input', value: tok.input, color: 'var(--aura-tok-in)', formattedValue: formatFullNumber(tok.input) },
      { key: 'output', label: 'Output', value: tok.output, color: 'var(--aura-tok-out)', formattedValue: formatFullNumber(tok.output) },
      { key: 'think', label: 'Thinking', value: tok.thinking, color: 'var(--aura-tok-think)', formattedValue: formatFullNumber(tok.thinking) }
    ].filter((s) => s.value > 0);
    const mixTotal = Math.max(1, mixSlices.reduce((s, sl) => s + sl.value, 0));

    const allTools = this.tools || [];
    const totalToolCalls = allTools.reduce((s, t) => s + t.count, 0);
    const byCat = new Map<string, CategoryEntry>();
    for (const t of allTools) {
      const prev = byCat.get(t.category);
      if (prev) {
        prev.count += t.count;
        prev.toolCount += 1;
      } else {
        byCat.set(t.category, { category: t.category, count: t.count, toolCount: 1, color: t.color, percentage: 0 });
      }
    }
    const denom = Math.max(1, totalToolCalls);
    const categories = [...byCat.values()]
      .sort((a, b) => b.count - a.count)
      .map((e) => ({ ...e, percentage: (e.count / denom) * 100 }));

    const activeCategory =
      this.selectedCategory && categories.some((c) => c.category === this.selectedCategory) ? this.selectedCategory : '';

    const catSlices: DonutSliceItem[] = categories.map((c) => ({
      key: c.category,
      label: c.category,
      value: c.count,
      color: c.color,
      formattedValue: `${formatFullNumber(c.count)} calls`,
      subtext: `${c.toolCount} ${c.toolCount === 1 ? 'tool' : 'tools'}`
    }));

    const filteredTools = activeCategory ? allTools.filter((t) => t.category === activeCategory) : allTools;
    const scopedCalls = Math.max(1, filteredTools.reduce((s, t) => s + t.count, 0));
    const { slices: toolSlices } = buildTopSlicesWithOther({
      items: filteredTools,
      limit: 8,
      getKey: (t) => t.rawName,
      getVal: (t) => t.count,
      toSlice: (t) => ({
        key: t.rawName,
        label: t.name || t.rawName,
        value: t.count,
        color: t.color,
        formattedValue: `${formatFullNumber(t.count)} calls`,
        subtext: t.category
      }),
      makeOtherSlice: (otherItems, otherCalls) => ({
        key: OTHER_SLICE_KEY,
        label: `Other (${otherItems.length})`,
        value: otherCalls,
        color: '#94A3B8',
        formattedValue: `${formatFullNumber(otherCalls)} calls`
      })
    });

    return {
      nonCacheTok,
      canExcludeCache,
      hideCache,
      mixSlices,
      mixTotal,
      totalToolCalls,
      categories,
      activeCategory,
      catSlices,
      filteredTools,
      scopedCalls,
      toolSlices
    };
  }

  private renderTokenMix(d: MixEcoDerived) {
    if (d.mixSlices.length === 0) return html`<div class="empty">No token composition data in range.</div>`;
    const cacheRead = this.tokens?.cacheRead || 0;
    return renderDonutSplit({
      slices: d.mixSlices,
      centerValue: d.hideCache ? formatCompactNumber(d.nonCacheTok) : `${this.cacheEff}%`,
      centerLabel: d.hideCache ? 'Active Tokens' : 'Cache Hit',
      activeKey: this.hoverKey,
      onHover: (key) => (this.hoverKey = key),
      listContent: html`
        <div class="donut-list">
          ${d.mixSlices.map((s) => html`
            <div
              class="seg-item ${this.hoverKey === s.key ? 'active' : ''}"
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
                  <span class="seg-pct"> (${((s.value / d.mixTotal) * 100).toFixed(1)}%)</span>
                </div>
              </div>
            </div>
          `)}
          ${d.hideCache
            ? html`
                <div class="seg-item muted">
                  <div class="seg-top">
                    <div class="seg-left">
                      <i class="swatch-dot" aria-hidden="true" style="background:var(--aura-tok-cache)"></i>
                      <span class="seg-title">Cache Read (Excluded)</span>
                    </div>
                    <div class="seg-right">
                      <span class="seg-val">${formatCompactNumber(cacheRead)}</span>
                      <span class="seg-pct"> (${this.cacheEff}% Hit)</span>
                    </div>
                  </div>
                </div>
              `
            : null}
        </div>
      `
    });
  }

  private renderToolEcosystem(d: MixEcoDerived) {
    if (!this.tools?.length) return html`<div class="empty">No tool calls recorded in range.</div>`;

    if (this.toolGroupMode === 'category') {
      const drillCategory = (cat: string) => {
        this.selectedCategory = cat;
        this.toolGroupMode = 'tool';
        this.hoverKey = '';
      };
      return renderDonutSplit({
        slices: d.catSlices,
        centerValue: formatCompactNumber(Math.max(1, d.totalToolCalls)),
        centerLabel: `${d.categories.length} Categories`,
        activeKey: this.hoverKey,
        onHover: (key) => (this.hoverKey = key),
        onSelect: (slice) => drillCategory(slice.key),
        listContent: html`
          <div class="donut-list">
            ${d.categories.map((c) => html`
              <button
                type="button"
                class="seg-item clickable ${this.hoverKey === c.category ? 'active' : ''}"
                @mouseenter=${() => (this.hoverKey = c.category)}
                @mouseleave=${() => (this.hoverKey = '')}
                @focus=${() => (this.hoverKey = c.category)}
                @blur=${() => (this.hoverKey = '')}
                @click=${() => drillCategory(c.category)}
              >
                <div class="seg-top">
                  <div class="seg-left">
                    <span class="cat-badge" style="background:${c.color}20;color:${c.color};border-color:${c.color}44">${c.category}</span>
                    <span class="seg-title">${c.toolCount} ${c.toolCount === 1 ? 'tool' : 'tools'}</span>
                  </div>
                  <div class="seg-right">
                    <div class="seg-val">${formatFullNumber(c.count)}</div>
                    <div class="seg-pct">${c.percentage.toFixed(1)}%</div>
                  </div>
                </div>
              </button>
            `)}
          </div>
        `
      });
    }

    const displayedTools = this.showAllTools ? d.filteredTools : d.filteredTools.slice(0, 6);
    return html`
      ${d.categories.length > 1
        ? html`
            <div class="legend-bar">
              <m3e-filter-chip-set class="breakdown-chips" aria-label="Filter tools by category">
                ${d.categories.map(
                  (c) => html`
                    <m3e-filter-chip
                      value=${c.category}
                      .selected=${live(d.activeCategory === c.category)}
                      @change=${(e: Event) => {
                        this.selectedCategory = (e.currentTarget as M3eFilterChipElement).selected ? c.category : '';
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

      ${renderDonutSplit({
        slices: d.toolSlices,
        centerValue: formatCompactNumber(d.scopedCalls),
        centerLabel: d.activeCategory ? `${d.activeCategory} Calls` : 'Tool Calls',
        activeKey: this.hoverKey,
        onHover: (key) => (this.hoverKey = key),
        listContent: html`
          <div style="flex:1 1 14rem;min-width:0;width:100%;">
            <div class="donut-list">
              ${displayedTools.map((t) => html`
                <div
                  class="seg-item ${this.hoverKey === t.rawName ? 'active' : ''}"
                  @mouseenter=${() => (this.hoverKey = t.rawName)}
                  @mouseleave=${() => (this.hoverKey = '')}
                >
                  <div class="seg-top">
                    <div class="seg-left">
                      <span class="cat-badge" style="background:${t.color}20;color:${t.color};border-color:${t.color}44">${t.category}</span>
                      <div class="seg-title">
                        <span>${t.name}</span>
                        ${t.rawName !== t.name ? html`<span class="mono-badge">${t.rawName}</span>` : null}
                      </div>
                    </div>
                    <div class="seg-right">
                      <div class="seg-val">${formatFullNumber(t.count)}</div>
                      <div class="seg-pct">${(d.activeCategory ? (t.count / d.scopedCalls) * 100 : t.percentage).toFixed(1)}%</div>
                    </div>
                  </div>
                </div>
              `)}
            </div>
            ${renderShowMoreRow({
              totalCount: d.filteredTools.length,
              limit: 6,
              expanded: this.showAllTools,
              unitLabel: 'tools',
              onToggle: () => this.dispatchEvent(new CustomEvent('toggle-show-all', { bubbles: true, composed: true }))
            })}
          </div>
        `
      })}
    `;
  }

  render() {
    const d = this.derived ?? this.computeDerived();
    const allTools = this.tools || [];
    const cacheRead = this.tokens?.cacheRead || 0;
    const tabOptions: ReadonlyArray<ConnectedToggleOption<EcosystemTab>> = [
      { value: 'mix', label: 'Token Mix' },
      { value: 'tools', label: allTools.length > 0 ? `Tools (${allTools.length})` : 'Tools' }
    ];
    const subtitleText =
      this.activeTab === 'mix'
        ? d.hideCache
          ? `Cache Read (${formatCompactNumber(cacheRead)}) excluded · Active input/output/thinking share`
          : `Prompt cache efficiency (${this.cacheEff}% hit) across active token classes`
        : allTools.length > 0
          ? `${formatFullNumber(d.totalToolCalls)} tool calls across ${allTools.length} tools`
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
            ${this.activeTab === 'mix' && d.canExcludeCache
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
        ${this.activeTab === 'mix' ? this.renderTokenMix(d) : this.renderToolEcosystem(d)}
      </section>
    `;
  }
}
