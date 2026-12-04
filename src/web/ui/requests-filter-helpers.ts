import { formatHarnessLabel } from '../../shared/harness';
import type { HarnessId, RequestsFacetOptions } from '../../types';

export type SourceFacetItem = NonNullable<RequestsFacetOptions['sources']>[number];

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
