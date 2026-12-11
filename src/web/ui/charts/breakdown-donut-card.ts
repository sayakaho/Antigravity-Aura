import { html, nothing, type TemplateResult } from 'lit';
import '@m3e/web/button';
import type { OverviewScopeMode } from '../../../shared/analytics';
import { formatCompactNumber, formatFullNumber } from '../../../shared/format';
import './donut-chart';
import type { ConnectedToggleOption } from './shared';
import type { DonutSliceItem, TimelineMetricMode } from './types';

export const OTHER_SLICE_KEY = '__other__';

export const SCOPE_TOGGLE_OPTIONS: ReadonlyArray<ConnectedToggleOption<OverviewScopeMode>> = [
  { value: 'follow', label: 'Range' },
  { value: 'all-time', label: 'All Time' }
];

export function formatBreakdownMetricSlice(
  mode: TimelineMetricMode,
  opts: {
    key: string;
    label: string;
    color: string;
    val: number;
    total: number;
    totalTokens: number;
    cost: number;
    requests: number;
  }
): DonutSliceItem {
  const { key, label, color, val, total, totalTokens, cost, requests } = opts;
  const pct = (val / total) * 100;
  if (mode === 'cost') {
    return {
      key,
      label,
      value: val,
      color,
      formattedValue: `$${val.toFixed(2)}`,
      subtext: `${formatCompactNumber(totalTokens)} tok · ${requests} reqs`
    };
  }
  if (mode === 'requests') {
    return {
      key,
      label,
      value: val,
      color,
      formattedValue: `${formatFullNumber(val)} reqs`,
      subtext:
        cost > 0
          ? `$${cost.toFixed(2)} · ${formatCompactNumber(totalTokens)} tok`
          : `${formatCompactNumber(totalTokens)} tok`
    };
  }
  return {
    key,
    label,
    value: val,
    color,
    formattedValue: formatFullNumber(val),
    subtext: `${pct.toFixed(1)}% · ${requests} reqs`
  };
}

export function formatBreakdownRowValues(
  mode: TimelineMetricMode,
  opts: { val: number; total: number; totalTokens: number; cost: number; requests: number }
): { primaryVal: string; secondaryDetail: string } {
  const pct = (opts.val / opts.total) * 100;
  if (mode === 'cost') {
    return {
      primaryVal: `$${opts.cost.toFixed(2)}`,
      secondaryDetail: `${pct.toFixed(1)}% · ${formatCompactNumber(opts.totalTokens)} tok`
    };
  }
  if (mode === 'requests') {
    return {
      primaryVal: formatFullNumber(opts.requests),
      secondaryDetail: `${pct.toFixed(1)}% · ${formatCompactNumber(opts.totalTokens)} tok`
    };
  }
  return {
    primaryVal: formatCompactNumber(opts.totalTokens),
    secondaryDetail:
      opts.cost > 0
        ? `${pct.toFixed(1)}% · $${opts.cost.toFixed(2)}`
        : `${pct.toFixed(1)}% · ${opts.requests} reqs`
  };
}

export function resolveActiveDonutKey(
  hoverKey: string,
  topKeys: ReadonlySet<string>,
  hasOther: boolean
): string {
  if (!hoverKey) return '';
  if (topKeys.has(hoverKey) || hoverKey === OTHER_SLICE_KEY) return hoverKey;
  return hasOther ? OTHER_SLICE_KEY : '';
}

export function buildTopSlicesWithOther<T>(opts: {
  items: ReadonlyArray<T>;
  limit: number;
  getKey: (item: T) => string;
  getVal: (item: T) => number;
  toSlice: (item: T) => DonutSliceItem;
  makeOtherSlice: (otherItems: T[], otherVal: number) => DonutSliceItem;
}): {
  topItems: T[];
  topKeys: Set<string>;
  slices: DonutSliceItem[];
  hasOther: boolean;
} {
  const topItems = opts.items.slice(0, opts.limit);
  const otherItems = opts.items.slice(opts.limit);
  const otherVal = otherItems.reduce((sum, r) => sum + opts.getVal(r), 0);
  const topKeys = new Set(topItems.map(opts.getKey));
  const slices = topItems.map(opts.toSlice);
  if (otherVal > 0) {
    slices.push(opts.makeOtherSlice(otherItems, otherVal));
  }
  return { topItems, topKeys, slices, hasOther: otherVal > 0 };
}

export function renderDonutSplit(opts: {
  slices: DonutSliceItem[];
  centerValue: string;
  centerLabel: string;
  activeKey: string;
  onHover: (key: string) => void;
  onSelect?: (slice: DonutSliceItem) => void;
  listContent: TemplateResult;
}): TemplateResult {
  return html`
    <div class="donut-split">
      <aura-donut-chart
        .slices=${opts.slices}
        .size=${192}
        .thickness=${26}
        centerValue=${opts.centerValue}
        centerLabel=${opts.centerLabel}
        .activeKey=${opts.activeKey}
        @slice-hover=${(e: CustomEvent<{ key: string }>) => opts.onHover(e.detail.key)}
        @slice-select=${(e: CustomEvent<DonutSliceItem>) => opts.onSelect?.(e.detail)}
      ></aura-donut-chart>
      ${opts.listContent}
    </div>
  `;
}

export function renderShowMoreRow(opts: {
  totalCount: number;
  limit: number;
  expanded: boolean;
  unitLabel: string;
  onToggle: () => void;
}): TemplateResult | typeof nothing {
  if (opts.totalCount <= opts.limit) return nothing;
  return html`
    <div class="show-more-row">
      <m3e-button
        variant="text"
        size="small"
        aria-expanded=${opts.expanded ? 'true' : 'false'}
        @click=${opts.onToggle}
      >
        ${opts.expanded ? `Show top ${opts.limit}` : `Show all ${opts.totalCount} ${opts.unitLabel}`}
      </m3e-button>
    </div>
  `;
}
