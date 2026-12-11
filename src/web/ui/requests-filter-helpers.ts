import { html, nothing, type TemplateResult } from 'lit';
import { live } from 'lit/directives/live.js';
import { repeat } from 'lit/directives/repeat.js';
import type { M3eFilterChipElement } from '@m3e/web/chips';
import { formatHarnessLabel } from '../../shared/harness';
import type { HarnessId, RequestsFacetOptions } from '../../types';

export type SourceFacetItem = NonNullable<RequestsFacetOptions['sources']>[number];

const SHORT_DATE_TIME_FMT =
  typeof Intl !== 'undefined'
    ? new Intl.DateTimeFormat(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      })
    : null;

const FULL_DATE_TIME_FMT =
  typeof Intl !== 'undefined'
    ? new Intl.DateTimeFormat(undefined, {
        dateStyle: 'medium',
        timeStyle: 'medium'
      })
    : null;

export function formatShortLocalDateTime(ts: number): string {
  if (!ts) return '-';
  const d = new Date(ts * 1000);
  return SHORT_DATE_TIME_FMT ? SHORT_DATE_TIME_FMT.format(d) : d.toLocaleString();
}

export function formatFullLocalDateTime(ts: number): string {
  if (!ts) return '-';
  const d = new Date(ts * 1000);
  return FULL_DATE_TIME_FMT ? FULL_DATE_TIME_FMT.format(d) : d.toLocaleString();
}

/**
 * Accumulates known request sources across facet responses so source filter chips
 * stay stable when unrelated filters narrow or empty the current slice.
 */
export function mergeKnownSources(
  existing: ReadonlyArray<SourceFacetItem>,
  facetSources: ReadonlyArray<SourceFacetItem>,
  activeSource: HarnessId
): SourceFacetItem[] {
  const bySource = new Map<string, SourceFacetItem>();
  for (const item of existing) {
    if (!item.source) continue;
    bySource.set(item.source, { ...item, count: 0 });
  }
  for (const item of facetSources) {
    if (!item.source) continue;
    bySource.set(item.source, {
      source: item.source,
      label: item.label || formatHarnessLabel(item.source),
      count: item.count
    });
  }
  const normalizedActive = activeSource.trim();
  if (normalizedActive && !bySource.has(normalizedActive)) {
    bySource.set(normalizedActive, {
      source: normalizedActive,
      label: formatHarnessLabel(normalizedActive, true),
      count: 0
    });
  }
  return Array.from(bySource.values());
}

export function renderSourceFilterChips<T extends { source: string }>(opts: {
  items: ReadonlyArray<T>;
  activeSource: HarnessId;
  ariaLabel: string;
  chipSetClass?: string;
  allLabel?: string;
  formatItem: (item: T) => string;
  onSelect: (next: HarnessId) => void;
}): TemplateResult | typeof nothing {
  if (opts.items.length <= 1 && !opts.activeSource) return nothing;
  return html`
    <m3e-filter-chip-set class=${opts.chipSetClass || ''} aria-label=${opts.ariaLabel}>
      ${opts.allLabel
        ? html`
            <m3e-filter-chip
              value="all"
              .selected=${live(!opts.activeSource)}
              @beforeinput=${(e: Event) => {
                if (!opts.activeSource) e.preventDefault();
              }}
              @change=${(e: Event) => {
                if ((e.currentTarget as M3eFilterChipElement).selected) opts.onSelect('');
              }}
            >
              ${opts.allLabel}
            </m3e-filter-chip>
          `
        : nothing}
      ${repeat(
        opts.items,
        (item) => item.source,
        (item) => html`
          <m3e-filter-chip
            value=${item.source}
            .selected=${live(opts.activeSource === item.source)}
            @change=${(e: Event) => {
              const chip = e.currentTarget as M3eFilterChipElement;
              opts.onSelect(chip.selected ? item.source : '');
            }}
          >
            ${opts.formatItem(item)}
          </m3e-filter-chip>
        `
      )}
    </m3e-filter-chip-set>
  `;
}
