import { formatHarnessLabel } from '../shared/harness';
import type { HarnessDescriptor, HarnessId } from '../types';
import type { HarnessAdapter, HarnessSessionEntry, HarnessWatchEvent } from './types';

export { formatHarnessLabel };

export class HarnessAdapterRegistry {
  private readonly adapters = new Map<HarnessId, HarnessAdapter>();

  constructor(initialAdapters: HarnessAdapter[] = []) {
    for (const adapter of initialAdapters) {
      this.register(adapter);
    }
  }

  public register(adapter: HarnessAdapter): void {
    this.adapters.set(adapter.descriptor.id, adapter);
  }

  public get(id: HarnessId): HarnessAdapter | undefined {
    return this.adapters.get(id);
  }

  public listAdapters(): HarnessAdapter[] {
    return Array.from(this.adapters.values());
  }

  public listDescriptors(): HarnessDescriptor[] {
    return this.listAdapters().map((adapter) => adapter.getDescriptor());
  }

  public getMergedSummariesSignature(): string {
    return this.listAdapters()
      .map((adapter) => `${adapter.descriptor.id}:${adapter.getSummariesSignature() ?? 'missing'}`)
      .join('|');
  }

  public collectAllSessions(): {
    entries: HarnessSessionEntry[];
    adapterByConvId: Map<string, HarnessAdapter>;
  } {
    const byId = new Map<string, HarnessSessionEntry>();
    const adapterByConvId = new Map<string, HarnessAdapter>();

    for (const adapter of this.listAdapters()) {
      for (const entry of adapter.listSessions()) {
        const existing = byId.get(entry.conversationId);
        if (!existing) {
          byId.set(entry.conversationId, entry);
          adapterByConvId.set(entry.conversationId, adapter);
          continue;
        }
        const existingHasSig = Boolean(existing.signature);
        const nextHasSig = Boolean(entry.signature);
        const preferNextAdapter =
          (!existingHasSig && nextHasSig) ||
          (existingHasSig === nextHasSig && entry.summary.stepCount > existing.summary.stepCount);
        const nextSummary =
          entry.summary.stepCount > existing.summary.stepCount ? entry.summary : existing.summary;
        const winner = preferNextAdapter ? entry : existing;

        byId.set(entry.conversationId, {
          conversationId: entry.conversationId,
          source: winner.source,
          summary: nextSummary,
          backingPath: winner.backingPath,
          signature: winner.signature
        });
        if (preferNextAdapter) {
          adapterByConvId.set(entry.conversationId, adapter);
        }
      }
    }

    const entries = Array.from(byId.values()).sort((a, b) =>
      b.summary.lastModifiedTime.localeCompare(a.summary.lastModifiedTime)
    );
    return { entries, adapterByConvId };
  }

  public watchAll(
    onEvent: (event: HarnessWatchEvent) => void,
    debounceMs = 400
  ): () => void {
    const disposers = this.listAdapters().map((adapter) => adapter.watch(onEvent, debounceMs));
    return () => {
      for (const dispose of disposers) {
        try {
          dispose();
        } catch {}
      }
    };
  }
}
