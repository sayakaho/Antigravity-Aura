import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AccountTracker, isUntrackedAccount } from './account-tracker';
import { QuotaTracker } from './quota-tracker';
import {
  canonicalizeTool,
  computeStepCostUsd,
  getModelPricingRates,
  resolveCanonicalModelId
} from '../shared/catalog';
import { ModelPricingRegistry } from '../shared/pricing';
import { resolveSummaryProjectInfo } from '../shared/project';
import {
  buildSessionTreeIndex,
  isSubagentSummary,
  resolveSubagentAgentName,
  type SessionTreeIndex
} from '../shared/session';
import { buildSessionSpeedTimeline, computeStepTps, computeWeightedTps } from '../shared/tps';
import { AntigravityHarnessAdapter } from '../harness/adapters/antigravity';
import { formatHarnessLabel, HarnessAdapterRegistry } from '../harness/registry';
import type {
  HarnessAdapter,
  HarnessSessionEntry,
  HarnessSessionPayload,
  HarnessWatchEvent
} from '../harness/types';
import type {
  AccountClientSource,
  AccountTokenStat,
  ConversationSummary,
  GlobalAnalyticsOverview,
  HarnessDescriptor,
  HarnessId,
  OfflineSnapshotManifest,
  RequestDetailResponse,
  RequestsQueryParams,
  RequestsQueryResponse,
  SessionAnalyticsData,
  SessionsQueryResponse,
  SubagentBreakdownSummary,
  SubagentStatItem,
  TimedSpeedSample
} from '../types';
import {
  buildCacheEntryFromPayload,
  capDailyLatencySamplesMap,
  extractTimedSamplesFromPayload,
  pruneOldHourlyRecords,
  shiftDateKey
} from './analytics/session-loader';
import type {
  AnalyticsCache,
  CacheEntry,
  TokenBreakdown,
  ModelBucket
} from './analytics/types';
import {
  buildGlobalOverview
} from './analytics/aggregator';
import { RequestIndexStore } from './analytics/request-index';
import { writeFileAtomicSync } from './paths';

export type { CacheEntry, TokenBreakdown, ModelBucket };

const CACHE_FILE_NAME = 'aura_analytics_cache_v20.json';

function isLegacyCacheFile(fileName: string): boolean {
  if (fileName === CACHE_FILE_NAME) return false;
  if (fileName.startsWith(CACHE_FILE_NAME + '.tmp.')) return true;
  if (!fileName.startsWith('aura_analytics_cache')) return false;
  return fileName.endsWith('.json') || fileName.includes('.json.tmp.');
}

const MAX_SESSION_DETAILS_CACHE_SIZE = 20;
const MAX_OVERVIEW_CACHE_ENTRIES = 2;

export interface GlobalAnalyticsEngineOptions {
  cliBaseDir?: string;
  cacheDir?: string;
  adapters?: HarnessAdapter[];
  extraAdapters?: HarnessAdapter[];
}

export class GlobalAnalyticsEngine {
  private readonly baseDir: string;
  private readonly cacheDir: string;
  private readonly registry: HarnessAdapterRegistry;
  private readonly cachePath: string;
  private readonly accountTracker: AccountTracker;
  private readonly quotaTracker: QuotaTracker;
  private readonly requestIndex: RequestIndexStore;
  private cache: AnalyticsCache;
  private readonly timedSamplesCache = new Map<
    string,
    { sig: string; samples: TimedSpeedSample[] }
  >();
  private readonly sessionDetailsCache = new Map<
    string,
    { compositeSig: string; data: SessionAnalyticsData }
  >();
  private readonly lastKnownSessionSigs = new Map<string, string>();
  private lastKnownSummariesSig: string | null = null;
  private summariesCache: {
    sig: string;
    entries: HarnessSessionEntry[];
    summaries: ConversationSummary[];
    tree: SessionTreeIndex;
    adapterByConvId: Map<string, HarnessAdapter>;
  } | null = null;
  private overviewCache = new Map<
    string,
    {
      revision: number;
      summariesSig: string;
      data: GlobalAnalyticsOverview;
    }
  >();
  private revision = 1;
  private isWatching = false;
  private stopWatchers: (() => void) | null = null;
  private watchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingWatchDirty = false;
  private pendingSummariesCheck = false;
  private readonly pendingConvIds = new Set<string>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private cacheDirty = false;
  private isWritingCache = false;
  private writeFailureCount = 0;

  constructor(
    baseDir: string,
    accountTracker?: AccountTracker,
    quotaTracker?: QuotaTracker,
    options?: GlobalAnalyticsEngineOptions
  ) {
    this.baseDir = baseDir;
    this.cacheDir = options?.cacheDir || baseDir;
    const cliBaseDir =
      options?.cliBaseDir && options.cliBaseDir !== baseDir ? options.cliBaseDir : null;
    this.cachePath = path.join(this.cacheDir, CACHE_FILE_NAME);
    this.accountTracker =
      accountTracker ||
      new AccountTracker({
        storageDir: this.cacheDir,
        ...(options?.cliBaseDir
          ? { cliLogPath: path.join(options.cliBaseDir, 'cli.log') }
          : { cliLogPath: '' })
      });
    this.quotaTracker =
      quotaTracker ||
      new QuotaTracker({
        storageDir: this.cacheDir
      });

    if (options?.adapters && options.adapters.length > 0) {
      this.registry = new HarnessAdapterRegistry(options.adapters);
    } else {
      const defaultAdapters: HarnessAdapter[] = [
        new AntigravityHarnessAdapter({ id: 'app', baseDir })
      ];
      if (cliBaseDir) {
        defaultAdapters.push(
          new AntigravityHarnessAdapter({ id: 'cli', baseDir: cliBaseDir })
        );
      }
      if (options?.extraAdapters) {
        defaultAdapters.push(...options.extraAdapters);
      }
      this.registry = new HarnessAdapterRegistry(defaultAdapters);
    }

    this.requestIndex = new RequestIndexStore(this.cacheDir);
    this.pruneObsoleteCaches();
    this.cache = this.loadCache();
    if (this.cacheDirty) {
      this.scheduleSaveCache(true, 15_000);
    }
  }

  public getRegistry(): HarnessAdapterRegistry {
    return this.registry;
  }

  public getHarnessDescriptors(): HarnessDescriptor[] {
    return this.registry.listDescriptors();
  }

  private resolveAdapterForSession(
    convId: string,
    preferredSource?: HarnessId,
    adapterMap?: Map<string, HarnessAdapter>,
    knownSignature?: string | null
  ): HarnessAdapter | undefined {
    const explicit = preferredSource ? this.registry.get(preferredSource) : undefined;
    const mapped = (adapterMap ?? this.summariesCache?.adapterByConvId)?.get(convId);

    if (explicit) {
      if (knownSignature || mapped === explicit || explicit.getSessionSignature(convId)) {
        return explicit;
      }
    }
    if (mapped && mapped !== explicit) {
      if (knownSignature || mapped.getSessionSignature(convId)) {
        return mapped;
      }
    }
    for (const adapter of this.registry.listAdapters()) {
      if (adapter === explicit || adapter === mapped) continue;
      if (adapter.getSessionSignature(convId)) {
        return adapter;
      }
    }
    return explicit ?? mapped ?? this.registry.listAdapters()[0];
  }

  public getAccountTracker(): AccountTracker {
    return this.accountTracker;
  }

  public getQuotaTracker(): QuotaTracker {
    return this.quotaTracker;
  }

  public getRevision(): number {
    return this.revision;
  }

  public invalidateOverviewCache(): void {
    this.overviewCache.clear();
    this.revision++;
  }

  public startWatching(debounceMs = 400): void {
    if (this.isWatching) return;
    this.isWatching = true;
    this.stopWatchers = this.registry.watchAll((event: HarnessWatchEvent) => {
      if (event.kind === 'summaries') {
        this.pendingSummariesCheck = true;
      } else if (event.sessionId) {
        this.pendingConvIds.add(event.sessionId);
      } else {
        this.pendingWatchDirty = true;
      }
      this.scheduleWatchFlush(debounceMs);
    }, debounceMs);
  }

  private scheduleWatchFlush(debounceMs = 400): void {
    if (this.watchDebounceTimer) {
      clearTimeout(this.watchDebounceTimer);
    }
    this.watchDebounceTimer = setTimeout(() => {
      this.flushWatchChanges();
    }, debounceMs);
  }

  private computeMergedSummariesSig(): string {
    return this.registry.getMergedSummariesSignature();
  }

  private flushWatchChanges(): void {
    this.watchDebounceTimer = null;
    let mutated = this.pendingWatchDirty;
    this.pendingWatchDirty = false;

    if (this.pendingSummariesCheck) {
      this.pendingSummariesCheck = false;
      const sig = this.computeMergedSummariesSig();
      if (sig !== this.lastKnownSummariesSig) {
        mutated = true;
        this.summariesCache = null;
      }
    }

    for (const convId of this.pendingConvIds) {
      const adapter = this.resolveAdapterForSession(convId);
      const sig = adapter ? adapter.getSessionSignature(convId) : null;
      const prevSig = this.lastKnownSessionSigs.get(convId);
      if (sig !== prevSig) {
        mutated = true;
        this.lastKnownSessionSigs.set(convId, sig ?? 'missing');
        this.sessionDetailsCache.delete(convId);
        this.timedSamplesCache.delete(convId);
      }
    }
    this.pendingConvIds.clear();

    if (mutated) {
      this.revision += 1;
      this.overviewCache.clear();
      this.requestIndex.invalidateSyncKey();
    }
  }

  public notifySessionSignature(convId: string, sig: string | null): boolean {
    if (!convId) return false;
    const prevSig = this.lastKnownSessionSigs.get(convId);
    const normalizedSig = sig ?? 'missing';
    if (prevSig === normalizedSig) return false;

    this.lastKnownSessionSigs.set(convId, normalizedSig);
    this.sessionDetailsCache.delete(convId);
    this.timedSamplesCache.delete(convId);
    this.revision += 1;
    this.overviewCache.clear();
    this.requestIndex.invalidateSyncKey();
    return true;
  }

  private recordObservedSessionSignature(convId: string, sig: string): void {
    const prevSig = this.lastKnownSessionSigs.get(convId);
    if (!prevSig) {
      this.lastKnownSessionSigs.set(convId, sig);
      return;
    }
    if (prevSig !== sig) {
      this.notifySessionSignature(convId, sig);
    }
  }

  public dispose(): void {
    this.isWatching = false;
    if (this.watchDebounceTimer) {
      clearTimeout(this.watchDebounceTimer);
      this.watchDebounceTimer = null;
    }
    if (this.stopWatchers) {
      try {
        this.stopWatchers();
      } catch {}
      this.stopWatchers = null;
    }
    this.pendingConvIds.clear();
    this.requestIndex.close();
    this.flushCache();
  }

  private setSessionDetailsCache(
    convId: string,
    entry: { compositeSig: string; data: SessionAnalyticsData }
  ): void {
    if (this.sessionDetailsCache.has(convId)) {
      this.sessionDetailsCache.delete(convId);
    }
    this.sessionDetailsCache.set(convId, entry);
    if (this.sessionDetailsCache.size > MAX_SESSION_DETAILS_CACHE_SIZE) {
      const oldestKey = this.sessionDetailsCache.keys().next().value;
      if (oldestKey) this.sessionDetailsCache.delete(oldestKey);
    }
  }

  private pruneObsoleteCaches(): void {
    try {
      if (!fs.existsSync(this.cacheDir)) return;
      const entries = fs.readdirSync(this.cacheDir);
      for (const name of entries) {
        if (isLegacyCacheFile(name)) {
          try {
            fs.unlinkSync(path.join(this.cacheDir, name));
          } catch {}
        }
      }
    } catch {}
  }

  private loadCache(): AnalyticsCache {
    try {
      if (fs.existsSync(this.cachePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.cachePath, 'utf8')) as Partial<AnalyticsCache>;
        if (parsed && parsed.sessions && typeof parsed.sessions === 'object') {
          const cache: AnalyticsCache = { version: parsed.version || 1, sessions: parsed.sessions };
          if (this.compactCacheInPlace(cache)) {
            this.cacheDirty = true;
          }
          return cache;
        }
      }
    } catch {}
    return { version: 1, sessions: {} };
  }

  private compactCacheInPlace(cache: AnalyticsCache): boolean {
    const recentCutoffSec = Math.floor(Date.now() / 1000) - 10 * 86400;
    let latestDateKey = '';
    for (const entry of Object.values(cache.sessions)) {
      if (!entry || typeof entry !== 'object') continue;
      if (entry.dailyBreakdown) {
        for (const dKey of Object.keys(entry.dailyBreakdown)) {
          if (dKey > latestDateKey) latestDateKey = dKey;
        }
      }
      if (entry.hourlyBreakdown) {
        for (const hKey of Object.keys(entry.hourlyBreakdown)) {
          const dKey = hKey.slice(0, 10);
          if (dKey > latestDateKey) latestDateKey = dKey;
        }
      }
    }
    const hourlyCutoffKey = latestDateKey ? shiftDateKey(latestDateKey, -6) : '';
    const latencyRecentCutoffKey = latestDateKey ? shiftDateKey(latestDateKey, -13) : '';

    let compacted = false;
    for (const entry of Object.values(cache.sessions)) {
      if (!entry || typeof entry !== 'object') continue;
      if (
        entry.dailyLatencySamples &&
        capDailyLatencySamplesMap(entry.dailyLatencySamples, 60, latencyRecentCutoffKey, 24)
      ) {
        compacted = true;
      }
      if (hourlyCutoffKey) {
        if (pruneOldHourlyRecords(entry.hourlyBreakdown, hourlyCutoffKey)) compacted = true;
        if (pruneOldHourlyRecords(entry.hourlyModelStats, hourlyCutoffKey)) compacted = true;
        if (pruneOldHourlyRecords(entry.hourlyAccountStats, hourlyCutoffKey)) compacted = true;
        if (pruneOldHourlyRecords(entry.hourlyUserTurns, hourlyCutoffKey)) compacted = true;
      }
      if (Array.isArray(entry.recentAccountSteps) && entry.recentAccountSteps.length > 0) {
        const kept = entry.recentAccountSteps.filter((st) => st && st.ts >= recentCutoffSec);
        if (kept.length !== entry.recentAccountSteps.length) {
          if (kept.length === 0) {
            delete entry.recentAccountSteps;
          } else {
            entry.recentAccountSteps = kept;
          }
          compacted = true;
        }
      }
    }
    return compacted;
  }

  private scheduleSaveCache(resetFailures = true, delayMs = 15_000): void {
    if (resetFailures) {
      this.writeFailureCount = 0;
    }
    this.cacheDirty = true;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.writeCacheAtomicAsync();
    }, delayMs);
  }

  private async writeCacheAtomicAsync(): Promise<void> {
    if (!this.cacheDirty || this.isWritingCache) return;
    this.isWritingCache = true;
    const tmpPath = `${this.cachePath}.tmp.${Date.now()}`;
    try {
      await fsPromises.mkdir(path.dirname(this.cachePath), { recursive: true });
      const data = JSON.stringify(this.cache);
      await fsPromises.writeFile(tmpPath, data, 'utf8');
      await fsPromises.rename(tmpPath, this.cachePath);
      this.cacheDirty = false;
      this.writeFailureCount = 0;
    } catch {
      this.writeFailureCount += 1;
      try {
        if (fs.existsSync(tmpPath)) await fsPromises.unlink(tmpPath);
      } catch {}
      if (this.writeFailureCount <= 3) {
        this.scheduleSaveCache(false, 1000 * Math.pow(2, this.writeFailureCount));
      }
    } finally {
      this.isWritingCache = false;
    }
  }

  public flushCache(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.cacheDirty) return;
    try {
      writeFileAtomicSync(this.cachePath, JSON.stringify(this.cache));
      this.cacheDirty = false;
    } catch {}
  }

  private getSummariesWithTree(): {
    entries: HarnessSessionEntry[];
    summaries: ConversationSummary[];
    tree: SessionTreeIndex;
    sig: string | null;
    adapterByConvId: Map<string, HarnessAdapter>;
  } {
    const mergedSig = this.computeMergedSummariesSig();
    if (this.summariesCache && this.summariesCache.sig === mergedSig) {
      return this.summariesCache;
    }

    const { entries, adapterByConvId } = this.registry.collectAllSessions();
    const hasAnySource = entries.length > 0 || this.registry.listAdapters().some((a) => Boolean(a.getSummariesSignature()));

    if (!hasAnySource) {
      if (this.summariesCache) return this.summariesCache;
      this.summariesCache = null;
      this.lastKnownSummariesSig = null;
      return {
        entries: [],
        summaries: [],
        tree: buildSessionTreeIndex([]),
        sig: null,
        adapterByConvId
      };
    }

    const summaries = entries.map((e) => e.summary);
    const tree = buildSessionTreeIndex(summaries);
    this.summariesCache = { sig: mergedSig, entries, summaries, tree, adapterByConvId };
    this.lastKnownSummariesSig = mergedSig;
    return this.summariesCache;
  }

  public getSummaries(): ConversationSummary[] {
    return [...this.getSummariesWithTree().summaries];
  }

  public getSummaryById(
    convId: string
  ): Pick<ConversationSummary, 'projectId' | 'workspaceUris'> | null {
    for (const adapter of this.registry.listAdapters()) {
      const found = adapter.getSummaryById(convId);
      if (found) return found;
    }
    return null;
  }

  private buildOrLoadCacheEntry(
    convId: string,
    adapter: HarnessAdapter,
    sig: string,
    summary?: ConversationSummary,
    preloadedPayload?: HarnessSessionPayload | null
  ): CacheEntry | null {
    const source = adapter.descriptor.id;
    const existing = this.cache.sessions[convId];
    if (existing && existing.sig === sig && (existing.source || 'app') === source) {
      return existing;
    }
    const payload =
      preloadedPayload !== undefined ? preloadedPayload : adapter.loadSessionPayload(convId, summary);
    if (!payload) return null;
    const parsed = buildCacheEntryFromPayload(
      payload,
      sig,
      this.accountTracker,
      summary?.lastModifiedTime,
      source
    );
    this.cache.sessions[convId] = parsed;
    return parsed;
  }

  public getGlobalOverview(force = false, source?: HarnessId): GlobalAnalyticsOverview {
    const normalizedSource = source && source.trim() && source.trim() !== 'all' ? source.trim() : '';
    const cacheKey = normalizedSource || 'all';
    const {
      entries: sessionEntries,
      summaries,
      tree: sessionTree,
      sig: summariesSig,
      adapterByConvId
    } = this.getSummariesWithTree();

    const cachedOverview = this.overviewCache.get(cacheKey);
    if (
      !force &&
      this.isWatching &&
      cachedOverview &&
      cachedOverview.revision === this.revision &&
      cachedOverview.summariesSig === summariesSig
    ) {
      return cachedOverview.data;
    }

    const homeDir = os.homedir();
    let cacheUpdated = false;
    const entriesMap = new Map<string, CacheEntry>();
    const sourceByConvId = new Map<string, HarnessId>();

    for (const item of sessionEntries) {
      const convId = item.conversationId;
      const adapter = this.resolveAdapterForSession(
        convId,
        item.source,
        adapterByConvId,
        item.signature
      );
      if (!adapter) continue;
      const sig = item.signature ?? adapter.getSessionSignature(convId);
      if (!sig) continue;
      this.recordObservedSessionSignature(convId, sig);

      const prevEntry = this.cache.sessions[convId];
      const entry = this.buildOrLoadCacheEntry(convId, adapter, sig, item.summary);
      if (!entry) continue;
      if (entry !== prevEntry) {
        cacheUpdated = true;
      }
      entriesMap.set(convId, entry);
      sourceByConvId.set(convId, entry.source || item.source || adapter.descriptor.id);
    }

    if (cacheUpdated) {
      this.scheduleSaveCache();
    }

    const sourceAgg = new Map<
      HarnessId,
      { requests: number; totalTokens: number; rootConvIds: Set<string> }
    >();
    for (const s of summaries) {
      const entry = entriesMap.get(s.conversationId);
      if (!entry) continue;
      const src = sourceByConvId.get(s.conversationId) || 'app';
      let bucket = sourceAgg.get(src);
      if (!bucket) {
        bucket = { requests: 0, totalTokens: 0, rootConvIds: new Set<string>() };
        sourceAgg.set(src, bucket);
      }
      bucket.requests += entry.reqCount || s.stepCount || 1;
      bucket.totalTokens += entry.inTok + entry.outTok + entry.cacheRead;
      if (!isSubagentSummary(s)) {
        const rootId = sessionTree.resolveRootConversationId(s.conversationId) || s.conversationId;
        bucket.rootConvIds.add(rootId);
      }
    }
    const sourcesSummary = Array.from(sourceAgg.entries())
      .map(([src, b]) => ({
        source: src,
        label: formatHarnessLabel(src),
        requests: b.requests,
        conversations: b.rootConvIds.size,
        totalTokens: b.totalTokens
      }))
      .sort((a, b) => b.totalTokens - a.totalTokens || b.requests - a.requests);

    let scopedSummaries = summaries;
    let scopedTree = sessionTree;
    let scopedEntries = entriesMap;
    if (normalizedSource) {
      scopedSummaries = summaries.filter((s) => sourceByConvId.get(s.conversationId) === normalizedSource);
      scopedTree = buildSessionTreeIndex(scopedSummaries);
      scopedEntries = new Map<string, CacheEntry>();
      for (const s of scopedSummaries) {
        const entry = entriesMap.get(s.conversationId);
        if (entry) scopedEntries.set(s.conversationId, entry);
      }
    }

    const result = buildGlobalOverview({
      summaries: scopedSummaries,
      sessionTree: scopedTree,
      entries: scopedEntries,
      accountTracker: this.accountTracker,
      quotaTracker: this.quotaTracker,
      homeDir
    });
    result.sources = sourcesSummary;

    if (this.overviewCache.has(cacheKey)) {
      this.overviewCache.delete(cacheKey);
    } else if (this.overviewCache.size >= MAX_OVERVIEW_CACHE_ENTRIES) {
      const oldestKey = this.overviewCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.overviewCache.delete(oldestKey);
      }
    }
    this.overviewCache.set(cacheKey, {
      revision: this.revision,
      summariesSig: summariesSig ?? 'missing',
      data: result
    });
    return result;
  }

  private getOrReadSubagentTimedSamples(
    subId: string,
    sig: string,
    loadPayload: () => HarnessSessionPayload | null
  ): TimedSpeedSample[] {
    const cached = this.timedSamplesCache.get(subId);
    if (cached && cached.sig === sig) {
      this.timedSamplesCache.delete(subId);
      this.timedSamplesCache.set(subId, cached);
      return cached.samples;
    }

    const payload = loadPayload();
    const samples = payload ? extractTimedSamplesFromPayload(payload) : [];

    if (this.timedSamplesCache.size >= 500) {
      const oldestKey = this.timedSamplesCache.keys().next().value;
      if (oldestKey) this.timedSamplesCache.delete(oldestKey);
    }
    this.timedSamplesCache.set(subId, { sig, samples });
    return samples;
  }

  public getSessionDetails(convId: string, force = false): SessionAnalyticsData | null {
    if (!convId || /[\0/\\]/.test(convId)) return null;
    const { tree: sessionTree, adapterByConvId } = this.getSummariesWithTree();
    const adapter = this.resolveAdapterForSession(convId, undefined, adapterByConvId);
    if (!adapter) return null;
    const convSource = adapter.descriptor.id;
    const mainSig = adapter.getSessionSignature(convId);
    if (!mainSig) {
      this.sessionDetailsCache.delete(convId);
      this.lastKnownSessionSigs.delete(convId);
      return null;
    }

    const descendantIds = sessionTree.collectDescendantIds(convId);
    const resolvedDescendants: Array<{
      subId: string;
      subAdapter: HarnessAdapter | undefined;
      subSig: string | null;
    }> = [];
    const subSigParts: string[] = [];
    for (const subId of descendantIds) {
      const subAdapter = this.resolveAdapterForSession(subId, undefined, adapterByConvId);
      const subSig = subAdapter ? subAdapter.getSessionSignature(subId) : null;
      resolvedDescendants.push({ subId, subAdapter, subSig });
      subSigParts.push(`${subId}:${subSig ?? 'missing'}`);
    }
    const compositeSig = `${convSource}|${mainSig}|${subSigParts.join(',')}`;

    if (!force) {
      const cachedDetails = this.sessionDetailsCache.get(convId);
      if (cachedDetails && cachedDetails.compositeSig === compositeSig) {
        this.sessionDetailsCache.delete(convId);
        this.sessionDetailsCache.set(convId, cachedDetails);
        return cachedDetails.data;
      }
    }

    const mainSummaryMeta = sessionTree.summaryById.get(convId);
    const payload = adapter.loadSessionPayload(convId, mainSummaryMeta);
    if (!payload) return null;

    if (payload.steps.length === 0 && descendantIds.length === 0) {
      this.sessionDetailsCache.delete(convId);
      return null;
    }
    this.recordObservedSessionSignature(convId, mainSig);

    const sessionToolsMap: Record<string, number> = {};
    for (const te of payload.toolEvents) {
      sessionToolsMap[te.rawName] = (sessionToolsMap[te.rawName] || 0) + 1;
    }
    const sessionTurns = payload.sessionTurns;
    const fallbackTsSec = Math.floor((payload.lastModifiedMs ?? Date.now()) / 1000);

    let mainIn = 0;
    let mainOut = 0;
    let mainCache = 0;
    let totalIn = 0;
    let totalOut = 0;
    let totalCache = 0;
    let totalThink = 0;
    let ttftSum = 0;
    let validCount = 0;
    let sessionEffOut = 0;
    let sessionEffSec = 0;
    const sessionTpsList: number[] = [];
    let sessionTurnDurSum = 0;
    let sessionValidTurnCount = 0;
    const sessionModelsMap: Record<string, ModelBucket> = {};
    const allSpeedSamples: TimedSpeedSample[] = [];
    const sessionAccountMap: Record<string, AccountTokenStat> = {};
    const activeAccounts = this.accountTracker.getActiveAccounts();
    const resolveActiveClientsFor = (acc: string): AccountClientSource[] => {
      const clients: AccountClientSource[] = [];
      if (activeAccounts.app === acc) clients.push('app');
      if (activeAccounts.cli === acc) clients.push('cli');
      return clients;
    };

    const steps = payload.steps.map((parsed) => {
      mainIn += parsed.inTok;
      mainOut += parsed.outTok;
      mainCache += parsed.cacheRead;
      totalIn += parsed.inTok;
      totalOut += parsed.outTok;
      totalCache += parsed.cacheRead;
      totalThink += parsed.thinkTok;

      if (parsed.ttftSec > 0) {
        ttftSum += parsed.ttftSec;
        validCount++;
      }

      const tpsRes = computeStepTps(parsed.outTok, parsed.ttftSec, parsed.streamSec, parsed.totDur);
      const stepEffOut = parsed.outTok > 0 && tpsRes.effectiveSec > 0 ? parsed.outTok : 0;
      const stepEffSec = stepEffOut > 0 ? tpsRes.effectiveSec : 0;
      const hasValidTps = stepEffSec > 0 && tpsRes.displayTps > 0;
      const roundedTps = hasValidTps ? Math.round(tpsRes.displayTps) : 0;

      if (parsed.outTok > 0 && tpsRes.totDur > 0) {
        sessionTurnDurSum += tpsRes.totDur;
        sessionValidTurnCount++;
      }
      if (hasValidTps) {
        sessionEffOut += stepEffOut;
        sessionEffSec += stepEffSec;
        sessionTpsList.push(roundedTps);
      }

      const resolvedTs = parsed.ts > 1_000_000_000 ? parsed.ts : fallbackTsSec;
      const modelKey = resolveCanonicalModelId(parsed.modelId, parsed.modelName);

      if (
        stepEffOut > 0 &&
        stepEffSec > 0 &&
        tpsRes.displayTps > 0 &&
        resolvedTs &&
        resolvedTs > 1_000_000_000 &&
        modelKey !== 'unknown' &&
        !parsed.modelName.toLowerCase().includes('unknown')
      ) {
        allSpeedSamples.push({
          ts: resolvedTs,
          modelId: modelKey,
          modelName: parsed.modelName,
          effOutTok: stepEffOut,
          effSec: stepEffSec
        });
      }

      if (!sessionModelsMap[modelKey]) {
        sessionModelsMap[modelKey] = {
          modelId: modelKey,
          modelName: parsed.modelName,
          inTok: 0,
          outTok: 0,
          cacheRead: 0,
          thinkTok: 0,
          streamSec: 0,
          ttftSec: 0,
          effOutTok: 0,
          effSec: 0,
          count: 0
        };
      }
      const mb = sessionModelsMap[modelKey];
      mb.inTok += parsed.inTok;
      mb.outTok += parsed.outTok;
      mb.cacheRead += parsed.cacheRead;
      mb.thinkTok += parsed.thinkTok;
      mb.streamSec += parsed.streamSec;
      mb.ttftSec += parsed.ttftSec;
      mb.effOutTok += stepEffOut;
      mb.effSec += stepEffSec;
      mb.count += 1;

      const stepAccount =
        parsed.account ||
        (convSource === 'app' || convSource === 'cli'
          ? this.accountTracker.matchAccountForTimestamp(resolvedTs, convSource)
          : 'untracked');
      if (!sessionAccountMap[stepAccount]) {
        const isUntracked = stepAccount.toLowerCase() === 'untracked' || isUntrackedAccount(stepAccount);
        const activeClients = isUntracked ? [] : resolveActiveClientsFor(stepAccount);
        sessionAccountMap[stepAccount] = {
          account: stepAccount,
          totalTokens: 0,
          inputTok: 0,
          outTok: 0,
          cacheRead: 0,
          thinkTok: 0,
          requests: 0,
          conversationCount: 1,
          isCurrent: !isUntracked && activeClients.length > 0,
          ...(activeClients.length > 0 ? { activeClients } : {}),
          isUntracked: stepAccount.toLowerCase() === 'untracked'
        };
      }
      const accItem = sessionAccountMap[stepAccount];
      const stepModelRates = getModelPricingRates(modelKey, parsed.modelName);
      const stepCost = computeStepCostUsd(
        stepModelRates,
        parsed.inTok,
        parsed.outTok,
        parsed.cacheRead,
        parsed.cacheWrite || 0
      );
      accItem.cost = (accItem.cost || 0) + stepCost;
      accItem.inputTok += parsed.inTok;
      accItem.outTok += parsed.outTok;
      accItem.cacheRead += parsed.cacheRead;
      accItem.thinkTok += parsed.thinkTok;
      accItem.totalTokens += parsed.inTok + parsed.outTok + parsed.cacheRead;
      accItem.requests += 1;

      return {
        idx: parsed.stepIdx,
        stepIdx: parsed.stepIdx,
        inTok: parsed.inTok,
        outTok: parsed.outTok,
        cacheRead: parsed.cacheRead,
        thinkTok: parsed.thinkTok,
        respTok: parsed.respTok,
        ctx: parsed.ctx,
        ttft: parsed.ttftSec,
        ttftSec: parsed.ttftSec,
        stream: parsed.streamSec,
        streamSec: parsed.streamSec,
        totDur: parsed.totDur,
        tokPerSec: Math.round(tpsRes.displayTps),
        modelId: modelKey,
        modelName: parsed.modelName,
        account: stepAccount
      };
    });

    const subagentItemsMap = new Map<string, SubagentStatItem>();
    let subagentTokens = 0;
    let subagentRequests = 0;
    const processedSubConvIds = new Set<string>();
    let subagentCacheUpdated = false;

    for (const { subId, subAdapter, subSig } of resolvedDescendants) {
      if (processedSubConvIds.has(subId)) continue;
      processedSubConvIds.add(subId);
      if (!subAdapter || !subSig) continue;

      const subMeta = sessionTree.summaryById.get(subId);
      this.recordObservedSessionSignature(subId, subSig);

      let loadedSubPayload: HarnessSessionPayload | null | undefined;
      const getSubPayload = (): HarnessSessionPayload | null => {
        if (loadedSubPayload === undefined) {
          loadedSubPayload = subAdapter.loadSessionPayload(subId, subMeta);
        }
        return loadedSubPayload;
      };

      const subSamples = this.getOrReadSubagentTimedSamples(subId, subSig, getSubPayload);
      if (subSamples.length > 0) {
        allSpeedSamples.push(...subSamples);
      }

      const prevSubEntry = this.cache.sessions[subId];
      const entry =
        prevSubEntry &&
        prevSubEntry.sig === subSig &&
        (prevSubEntry.source || 'app') === subAdapter.descriptor.id
          ? prevSubEntry
          : this.buildOrLoadCacheEntry(subId, subAdapter, subSig, subMeta, getSubPayload());
      if (!entry) continue;
      if (entry !== prevSubEntry) {
        subagentCacheUpdated = true;
      }

      const agentName = resolveSubagentAgentName(subMeta?.agentName);
      let statItem = subagentItemsMap.get(agentName);
      if (!statItem) {
        statItem = {
          agentName,
          runs: 0,
          totalTokens: 0,
          inputTok: 0,
          outTok: 0,
          cacheRead: 0,
          thinkTok: 0,
          requests: 0
        };
        subagentItemsMap.set(agentName, statItem);
      }

      statItem.runs += 1;
      statItem.inputTok += entry.inTok;
      statItem.outTok += entry.outTok;
      statItem.cacheRead += entry.cacheRead;
      statItem.thinkTok += entry.thinkTok;
      const entryTokens = entry.inTok + entry.outTok + entry.cacheRead;
      statItem.totalTokens += entryTokens;
      statItem.requests += entry.reqCount;

      subagentTokens += entryTokens;
      subagentRequests += entry.reqCount;
      totalIn += entry.inTok;
      totalOut += entry.outTok;
      totalCache += entry.cacheRead;
      totalThink += entry.thinkTok;

      if (entry.models) {
        for (const [mKey, mb] of Object.entries(entry.models)) {
          if (!sessionModelsMap[mKey]) {
            sessionModelsMap[mKey] = {
              modelId: mb.modelId,
              modelName: mb.modelName,
              inTok: 0,
              outTok: 0,
              cacheRead: 0,
              thinkTok: 0,
              streamSec: 0,
              ttftSec: 0,
              effOutTok: 0,
              effSec: 0,
              count: 0
            };
          }
          const sm = sessionModelsMap[mKey];
          sm.inTok += mb.inTok;
          sm.outTok += mb.outTok;
          sm.cacheRead += mb.cacheRead;
          sm.thinkTok += mb.thinkTok;
          sm.streamSec += mb.streamSec;
          sm.ttftSec += mb.ttftSec;
          sm.effOutTok += mb.effOutTok;
          sm.effSec += mb.effSec;
          sm.count += mb.count;
        }
      }

      if (entry.tools) {
        for (const [tName, cnt] of Object.entries(entry.tools)) {
          sessionToolsMap[tName] = (sessionToolsMap[tName] || 0) + cnt;
        }
      }

      if (entry.dailyAccountStats) {
        for (const dayAcc of Object.values(entry.dailyAccountStats)) {
          for (const [accKey, st] of Object.entries(dayAcc)) {
            if (!sessionAccountMap[accKey]) {
              const isUntracked = accKey.toLowerCase() === 'untracked' || isUntrackedAccount(accKey);
              const activeClients = isUntracked ? [] : resolveActiveClientsFor(accKey);
              sessionAccountMap[accKey] = {
                account: accKey,
                totalTokens: 0,
                cost: 0,
                inputTok: 0,
                outTok: 0,
                cacheRead: 0,
                thinkTok: 0,
                requests: 0,
                conversationCount: 1,
                isCurrent: !isUntracked && activeClients.length > 0,
                ...(activeClients.length > 0 ? { activeClients } : {}),
                isUntracked: accKey.toLowerCase() === 'untracked'
              };
            }
            const item = sessionAccountMap[accKey];
            item.inputTok += st.inTok;
            item.outTok += st.outTok;
            item.cacheRead += st.cacheRead;
            item.thinkTok += st.thinkTok;
            item.totalTokens += st.inTok + st.outTok + st.cacheRead;
            item.cost = (item.cost || 0) + (st.cost || 0);
            item.requests += st.requests;
          }
        }
      }
    }

    if (subagentCacheUpdated) {
      this.scheduleSaveCache();
    }

    const totalRaw = totalIn + totalCache;
    const efficiency = totalRaw > 0 ? Math.round((totalCache / totalRaw) * 1000) / 10 : 0;
    const avgTtft = validCount > 0 ? Math.round((ttftSum / validCount) * 100) / 100 : 0;
    const avgTokPerSec = computeWeightedTps(sessionEffOut, sessionEffSec);

    const sessionModels = Object.values(sessionModelsMap)
      .filter(
        (m) =>
          (m.inTok + m.outTok + m.cacheRead > 0 || m.count > 0) &&
          m.modelId !== 'unknown' &&
          !m.modelName.toLowerCase().includes('unknown')
      )
      .map((m) => ({
        modelId: m.modelId,
        modelName: m.modelName,
        totalTokens: m.inTok + m.outTok + m.cacheRead,
        inputTok: m.inTok,
        outTok: m.outTok,
        cacheRead: m.cacheRead,
        thinkTok: m.thinkTok,
        requests: m.count,
        avgTps: computeWeightedTps(m.effOutTok, m.effSec),
        avgTtft: m.count > 0 ? Math.round((m.ttftSec / m.count) * 100) / 100 : 0
      }))
      .sort((a, b) => b.totalTokens - a.totalTokens);

    const totalToolCount = Object.values(sessionToolsMap).reduce((a, b) => a + b, 0);
    const sessionTools = Object.entries(sessionToolsMap)
      .map(([rawName, count]) => {
        const info = canonicalizeTool(rawName);
        return {
          rawName,
          name: info.name,
          category: info.category,
          color: info.color,
          count,
          percentage: totalToolCount > 0 ? Math.round((count / totalToolCount) * 1000) / 10 : 0
        };
      })
      .sort((a, b) => b.count - a.count);

    let p50Rate = avgTokPerSec;
    if (sessionTpsList.length > 0) {
      sessionTpsList.sort((a, b) => a - b);
      p50Rate = sessionTpsList[Math.floor(sessionTpsList.length * 0.5)];
    }

    const avgTurnLatency =
      sessionValidTurnCount > 0
        ? Math.round((sessionTurnDurSum / sessionValidTurnCount) * 100) / 100
        : 0;

    const summaryMeta = mainSummaryMeta ?? this.getSummaryById(convId);
    const project = summaryMeta
      ? resolveSummaryProjectInfo(summaryMeta, os.homedir())
      : undefined;
    const speedTimeline = buildSessionSpeedTimeline(allSpeedSamples);

    const subagentItems = Array.from(subagentItemsMap.values()).sort(
      (a, b) =>
        b.totalTokens - a.totalTokens ||
        b.runs - a.runs ||
        a.agentName.localeCompare(b.agentName)
    );

    const subagentsBreakdown: SubagentBreakdownSummary | undefined =
      subagentItems.length > 0 || descendantIds.length > 0
        ? {
            mainTokens: mainIn + mainOut + mainCache,
            subagentTokens,
            mainRequests: steps.length,
            subagentRequests,
            totalRuns: descendantIds.length,
            items: subagentItems
          }
        : undefined;

    const accountDistribution = Object.values(sessionAccountMap).sort((a, b) => {
      if (a.isUntracked && !b.isUntracked) return 1;
      if (!a.isUntracked && b.isUntracked) return -1;
      const costDiff = (b.cost || 0) - (a.cost || 0);
      if (Math.abs(costDiff) > 0.0001) return costDiff;
      return b.totalTokens - a.totalTokens || b.requests - a.requests;
    });

    const data: SessionAnalyticsData = {
      cascadeId: convId,
      project,
      totalTokens: {
        input: totalIn,
        output: totalOut,
        cacheRead: totalCache,
        thinking: totalThink,
        total: totalIn + totalOut + totalCache
      },
      totalRequests: steps.length + subagentRequests,
      sessionTurns,
      cacheEfficiency: efficiency,
      avgTtft,
      avgTokPerSec,
      p50TokPerSec: p50Rate,
      e2eTokPerSec: p50Rate,
      avgTurnLatency,
      models: sessionModels,
      tools: sessionTools,
      accounts: accountDistribution,
      steps,
      speedTimeline,
      subagents: subagentsBreakdown
    };

    this.setSessionDetailsCache(convId, { compositeSig, data });
    return data;
  }

  public syncRequestIndex(force = false): boolean {
    const { entries, tree, sig, adapterByConvId } = this.getSummariesWithTree();
    const pricingVersion = ModelPricingRegistry.getInstance().getVersion();
    const syncKey = `${this.revision}|${pricingVersion}|${sig ?? 'missing'}`;
    return this.requestIndex.sync(
      {
        entries,
        sessionTree: tree,
        resolveAdapter: (convId, source, knownSig) =>
          this.resolveAdapterForSession(convId, source, adapterByConvId, knownSig),
        accountTracker: this.accountTracker,
        homeDir: os.homedir(),
        syncKey
      },
      force
    );
  }

  public queryRequests(params: RequestsQueryParams = {}, force = false): RequestsQueryResponse {
    this.syncRequestIndex(force);
    return this.requestIndex.queryRequests(params);
  }

  public getRequestDetail(
    conversationId: string,
    genSeq: number,
    force = false
  ): RequestDetailResponse | null {
    if (!conversationId || /[\0/\\]/.test(conversationId)) return null;
    if (!Number.isInteger(genSeq) || genSeq < 0) return null;
    this.syncRequestIndex(force);
    return this.requestIndex.getRequestDetail(conversationId, genSeq, (convId, source) =>
      this.resolveAdapterForSession(convId, source)
    );
  }

  public querySessions(
    params: {
      search?: string;
      projectKey?: string;
      source?: HarnessId;
      includeSubagents?: boolean;
      page?: number;
      pageSize?: number;
    } = {},
    force = false
  ): SessionsQueryResponse {
    const { summaries } = this.getSummariesWithTree();
    this.syncRequestIndex(force);
    return this.requestIndex.querySessions(params, summaries);
  }

  public exportOfflineSnapshots(
    outputDir: string,
    accountsData: unknown,
    pricingData: unknown,
    opts?: { maxRequests?: number; chunkSize?: number }
  ): OfflineSnapshotManifest | null {
    const { summaries } = this.getSummariesWithTree();
    this.syncRequestIndex(false);
    const overview = this.getGlobalOverview(false);
    const sessions = this.requestIndex.querySessions({ page: 1, pageSize: 100 }, summaries).items;
    return this.requestIndex.exportOfflineSnapshots(
      outputDir,
      overview,
      accountsData,
      pricingData,
      sessions,
      opts
    );
  }
}
