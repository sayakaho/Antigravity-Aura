import type { CloudDeviceInfo } from '../shared/cloud-protocol';
import type { ModelPricingSnapshot } from '../shared/pricing';
import { formatHarnessLabel } from '../shared/harness';
import { ModelPricingRegistry } from '../shared/pricing';
import { computeWeightedTps } from '../shared/tps';
import type {
  GlobalAnalyticsOverview,
  HarnessDescriptor,
  HarnessId,
  OfflineSnapshotManifest,
  RequestDetailResponse,
  RequestNeighborStep,
  RequestRecordItem,
  RequestsChartPoint,
  RequestsFacetOptions,
  RequestsQueryParams,
  RequestsQueryResponse,
  RequestsQuerySummary,
  SessionAnalyticsData,
  SessionListItem,
  SessionsQueryResponse,
  SidecarStatusResponse
} from '../types';

export type RuntimeMode = 'live' | 'offline';

export type WebDeploymentType = 'local' | 'self-hosted' | 'cloudflare';

export interface WebRuntimeInfo {
  mode: RuntimeMode;
  standalone: boolean;
  cloud: boolean;
  deployment: WebDeploymentType;
  authRequired: boolean;
  authenticated: boolean;
  authMethod: 'cf-access' | 'token' | 'none';
  userEmail: string;
  devices: CloudDeviceInfo[];
  activeDeviceId: string;
  hasWriteToken: boolean;
  harnesses: HarnessDescriptor[];
  offlineManifest: OfflineSnapshotManifest | null;
  offlineIndexPath: string;
  offlineFileUrl: string;
  webUrl: string;
}

declare global {
  interface Window {
    __AURA_OFFLINE_OVERVIEW__?: GlobalAnalyticsOverview;
    __AURA_OFFLINE_PRICING__?: ModelPricingSnapshot;
    __AURA_OFFLINE_SESSIONS__?: SessionListItem[];
    __AURA_OFFLINE_MANIFEST__?: OfflineSnapshotManifest;
    __AURA_OFFLINE_CHUNK__?: (idx: number, rows: RequestRecordItem[]) => void;
  }
}

const CHART_BUCKET_CANDIDATES = [60, 300, 900, 1800, 3600, 14400, 86400] as const;
const CLOUD_TOKEN_STORAGE_KEY = 'aura.web.cloudToken';
const CLOUD_DEVICE_STORAGE_KEY = 'aura.web.deviceId';

function loadScriptOnce(src: string): Promise<boolean> {
  return new Promise((resolve) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve(true);
    s.onerror = () => resolve(false);
    document.head.appendChild(s);
  });
}

function emptyRequestsResponse(pageSize: number): RequestsQueryResponse {
  return {
    items: [],
    totalCount: 0,
    page: 1,
    pageSize,
    nextCursor: null,
    hasMore: false,
    summary: {
      totalRequests: 0,
      totalInputTok: 0,
      totalOutputTok: 0,
      totalCacheRead: 0,
      totalThinkTok: 0,
      totalTokens: 0,
      totalCostUsd: 0,
      avgTtftSec: 0,
      avgTotDurSec: 0,
      weightedTps: 0,
      cacheEfficiency: 0,
      breakCount: 0,
      degradedCount: 0
    },
    chartSeries: [],
    facets: { models: [], accounts: [], projects: [], sources: [] }
  };
}

export class AuraWebDataClient {
  private mode: RuntimeMode = 'live';
  private modeResolved = false;
  private modePromise: Promise<RuntimeMode> | null = null;
  private lastStatus: SidecarStatusResponse | null = null;
  private pricingCache: ModelPricingSnapshot | null = null;
  private standalone = false;
  private cloud = false;
  private deployment: WebDeploymentType = 'local';
  private authRequired = false;
  private authenticated = true;
  private authMethod: 'cf-access' | 'token' | 'none' = 'none';
  private userEmail = '';
  private devices: CloudDeviceInfo[] = [];
  private activeDeviceId = '';
  private token: string | null = null;
  private harnesses: HarnessDescriptor[] = [];
  private offlineLoaded = false;
  private offlineManifest: OfflineSnapshotManifest | null = null;
  private readonly loadedChunks = new Map<number, RequestRecordItem[]>();
  private readonly pendingChunks = new Map<number, Promise<RequestRecordItem[]>>();
  private webInfo = { webUrl: '', offlineIndexPath: '', offlineFileUrl: '' };

  constructor() {
    const urlToken = new URLSearchParams(window.location.search).get('token')?.trim();
    if (urlToken) {
      this.token = urlToken;
      try {
        localStorage.setItem(CLOUD_TOKEN_STORAGE_KEY, urlToken);
      } catch {}
    } else {
      try {
        const stored = localStorage.getItem(CLOUD_TOKEN_STORAGE_KEY)?.trim();
        if (stored) this.token = stored;
      } catch {}
    }
    try {
      const savedDev = localStorage.getItem(CLOUD_DEVICE_STORAGE_KEY)?.trim();
      if (savedDev) this.activeDeviceId = savedDev;
    } catch {}
    if (typeof window !== 'undefined') {
      window.__AURA_OFFLINE_CHUNK__ = (idx, rows) => {
        this.loadedChunks.set(idx, Array.isArray(rows) ? rows : []);
      };
    }
  }

  public setCloudToken(token: string): void {
    const clean = token.trim();
    this.token = clean || null;
    try {
      if (clean) localStorage.setItem(CLOUD_TOKEN_STORAGE_KEY, clean);
      else localStorage.removeItem(CLOUD_TOKEN_STORAGE_KEY);
    } catch {}
  }

  public clearCloudToken(): void {
    this.setCloudToken('');
    if (this.cloud && this.authRequired) this.authenticated = false;
  }

  public setDeviceFilter(deviceId: string): void {
    this.activeDeviceId = deviceId && deviceId !== 'all' ? deviceId.trim() : '';
    try {
      if (this.activeDeviceId) localStorage.setItem(CLOUD_DEVICE_STORAGE_KEY, this.activeDeviceId);
      else localStorage.removeItem(CLOUD_DEVICE_STORAGE_KEY);
    } catch {}
  }

  public getDeviceFilter(): string {
    return this.activeDeviceId;
  }

  public getLastStatus(): SidecarStatusResponse | null {
    return this.lastStatus;
  }

  private buildAuthHeaders(): Record<string, string> {
    if (!this.token) return {};
    return { Authorization: `Bearer ${this.token}`, 'x-sidecar-token': this.token };
  }

  public getRuntimeInfo(): WebRuntimeInfo {
    return {
      mode: this.mode,
      standalone: this.standalone,
      cloud: this.cloud,
      deployment: this.deployment,
      authRequired: this.authRequired,
      authenticated: this.authenticated,
      authMethod: this.authMethod,
      userEmail: this.userEmail,
      devices: this.devices,
      activeDeviceId: this.activeDeviceId,
      hasWriteToken: Boolean(this.token) || this.standalone,
      harnesses: this.harnesses,
      offlineManifest: this.offlineManifest,
      offlineIndexPath: this.webInfo.offlineIndexPath,
      offlineFileUrl: this.webInfo.offlineFileUrl,
      webUrl: this.webInfo.webUrl
    };
  }

  public ensureModeReady(): Promise<RuntimeMode> {
    if (this.modeResolved) return Promise.resolve(this.mode);
    return this.modePromise ?? this.detectMode();
  }

  public detectMode(): Promise<RuntimeMode> {
    const run = (async (): Promise<RuntimeMode> => {
      if (window.location.protocol === 'file:') {
        this.mode = 'offline';
        this.lastStatus = null;
        await this.ensureOfflineBootstrap();
        this.modeResolved = true;
        return 'offline';
      }

      try {
        const res = await fetch('/api/status', {
          cache: 'no-store',
          headers: this.buildAuthHeaders()
        });
        if (res.ok) {
          const status = (await res.json()) as SidecarStatusResponse & {
            standalone?: boolean;
            cloud?: boolean;
            deployment?: 'cloudflare' | 'self-hosted';
            authRequired?: boolean;
            authenticated?: boolean;
            authMethod?: 'cf-access' | 'token' | 'none';
            userEmail?: string;
            devices?: CloudDeviceInfo[];
          };
          this.lastStatus = status;
          this.mode = 'live';
          this.standalone = Boolean(status.standalone);
          this.cloud = Boolean(status.cloud);
          this.deployment = this.cloud
            ? status.deployment === 'self-hosted'
              ? 'self-hosted'
              : 'cloudflare'
            : 'local';
          this.authRequired = Boolean(status.authRequired);
          this.authenticated = status.authenticated !== false;
          this.authMethod = status.authMethod || 'none';
          this.userEmail = typeof status.userEmail === 'string' ? status.userEmail : '';
          this.devices = Array.isArray(status.devices) ? status.devices : [];
          if (
            this.activeDeviceId &&
            this.devices.length > 0 &&
            !this.devices.some((d) => d.deviceId === this.activeDeviceId)
          ) {
            this.setDeviceFilter('');
          }
          this.harnesses = Array.isArray(status.harnesses) ? status.harnesses : [];
          this.modeResolved = true;
          return 'live';
        }
      } catch {}

      this.mode = 'offline';
      this.lastStatus = null;
      await this.ensureOfflineBootstrap();
      this.modeResolved = true;
      return 'offline';
    })();

    this.modePromise = run;
    return run;
  }

  public async refreshWebInfo(): Promise<void> {
    await this.ensureModeReady();
    if (this.mode === 'offline') return;
    try {
      const res = await this.apiGet<{
        ok: boolean;
        data?: {
          webUrl: string;
          offlineIndexPath: string;
          offlineFileUrl: string;
          snapshotManifest: OfflineSnapshotManifest | null;
        };
      }>('/api/web/info');
      if (res?.ok && res.data) {
        this.webInfo = {
          webUrl: res.data.webUrl || '',
          offlineIndexPath: res.data.offlineIndexPath || '',
          offlineFileUrl: res.data.offlineFileUrl || ''
        };
        if (res.data.snapshotManifest) this.offlineManifest = res.data.snapshotManifest;
      }
    } catch {}
  }

  private async ensureOfflineBootstrap(): Promise<void> {
    if (this.offlineLoaded) return;
    await Promise.all([
      loadScriptOnce('./snapshots/overview.js'),
      loadScriptOnce('./snapshots/manifest.js')
    ]);
    this.offlineManifest = window.__AURA_OFFLINE_MANIFEST__ || null;
    if (window.__AURA_OFFLINE_PRICING__) {
      this.pricingCache = window.__AURA_OFFLINE_PRICING__;
      ModelPricingRegistry.getInstance().ingestSnapshot(window.__AURA_OFFLINE_PRICING__);
    }
    this.offlineLoaded = true;
  }

  private async loadOfflineChunk(chunkIdx: number): Promise<RequestRecordItem[]> {
    const existing = this.loadedChunks.get(chunkIdx);
    if (existing) return existing;
    const pending = this.pendingChunks.get(chunkIdx);
    if (pending) return pending;

    const chunkMeta = this.offlineManifest?.chunks[chunkIdx];
    if (!chunkMeta) return [];

    const promise = loadScriptOnce(`./${chunkMeta.file}`).then(() => {
      this.pendingChunks.delete(chunkIdx);
      return this.loadedChunks.get(chunkIdx) || [];
    });
    this.pendingChunks.set(chunkIdx, promise);
    return promise;
  }

  private async collectOfflineRecords(params: RequestsQueryParams): Promise<RequestRecordItem[]> {
    await this.ensureOfflineBootstrap();
    const manifest = this.offlineManifest;
    if (!manifest || manifest.chunks.length === 0) return [];

    const hasNarrowFilter = Boolean(
      params.modelId ||
        params.account ||
        params.projectKey ||
        params.conversationId ||
        params.source ||
        params.cacheTier ||
        params.minTtft ||
        params.minTotDur ||
        params.search ||
        params.startTs ||
        params.endTs ||
        (params.sortBy && params.sortBy !== 'ts')
    );

    const candidateIndices: number[] = [];
    for (const chunk of manifest.chunks) {
      if (params.startTs && chunk.maxTs > 0 && chunk.maxTs < params.startTs) continue;
      if (params.endTs && chunk.minTs > 0 && chunk.minTs > params.endTs) continue;
      candidateIndices.push(chunk.index);
    }

    const page = Math.max(1, params.page || 1);
    const pageSize = Math.min(200, Math.max(1, params.pageSize || 50));
    const neededCount = page * pageSize + pageSize;
    const toLoad = hasNarrowFilter
      ? candidateIndices
      : candidateIndices.slice(0, Math.max(2, Math.ceil(neededCount / manifest.chunkSize) + 1));

    await Promise.all(toLoad.map((idx) => this.loadOfflineChunk(idx)));

    const merged: RequestRecordItem[] = [];
    for (const idx of candidateIndices) {
      const chunk = this.loadedChunks.get(idx);
      if (chunk) merged.push(...chunk);
    }
    return merged;
  }

  private async apiGet<T>(
    url: string,
    options?: { signal?: AbortSignal; throwOnError?: boolean }
  ): Promise<T | null> {
    const res = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      headers: this.buildAuthHeaders(),
      signal: options?.signal
    });
    if (!res.ok) {
      if (res.status === 401 && this.cloud) this.authenticated = false;
      if (options?.throwOnError) throw new Error(`Request failed with HTTP ${res.status}`);
      return null;
    }
    return (await res.json()) as T;
  }

  private async apiPost<T>(url: string, body?: unknown): Promise<{ ok: boolean; data?: T; error?: string }> {
    const targetUrl =
      this.token && !this.cloud && !url.includes('token=')
        ? `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(this.token)}`
        : url;
    const res = await fetch(targetUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...this.buildAuthHeaders() },
      body: body !== undefined ? JSON.stringify(body) : '{}'
    });
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; data?: T; error?: string };
    if (!res.ok || json.ok === false) return { ok: false, error: json.error || `HTTP ${res.status}` };
    return { ok: true, data: json.data ?? (json as unknown as T) };
  }

  public async getStatus(): Promise<SidecarStatusResponse | null> {
    if (this.mode === 'offline') return null;
    try {
      const status = await this.apiGet<SidecarStatusResponse>('/api/status');
      if (status) this.lastStatus = status;
      return status;
    } catch {
      return null;
    }
  }

  public async getOverview(force = false, source?: HarnessId): Promise<GlobalAnalyticsOverview | null> {
    await this.ensureModeReady();
    if (this.mode === 'offline') {
      await this.ensureOfflineBootstrap();
      return window.__AURA_OFFLINE_OVERVIEW__ || null;
    }
    const qp = new URLSearchParams();
    if (force) qp.set('force', '1');
    if (source && source !== 'all') qp.set('source', source);
    if (this.cloud && this.activeDeviceId) qp.set('device', this.activeDeviceId);
    const qs = qp.toString();
    const res = await this.apiGet<{ ok?: boolean; data?: GlobalAnalyticsOverview }>(
      qs ? `/api/analytics/overview?${qs}` : '/api/analytics/overview'
    );
    return res?.ok && res.data ? res.data : null;
  }

  public async getSessionDetails(
    conversationId?: string,
    force = false,
    options?: { signal?: AbortSignal }
  ): Promise<SessionAnalyticsData | null> {
    await this.ensureModeReady();
    if (this.mode === 'offline') {
      const records = await this.collectOfflineRecords({ conversationId, pageSize: 200 });
      if (!records.length) return null;
      let inTok = 0;
      let outTok = 0;
      let cacheRead = 0;
      let thinkTok = 0;
      let ttftSum = 0;
      let ttftCnt = 0;
      let effOut = 0;
      let effSec = 0;
      let durSum = 0;
      let durCnt = 0;
      const steps = records
        .slice()
        .sort((a, b) => a.genSeq - b.genSeq)
        .map((r) => {
          inTok += r.inTok;
          outTok += r.outTok;
          cacheRead += r.cacheRead;
          thinkTok += r.thinkTok;
          if (r.ttftSec > 0) {
            ttftSum += r.ttftSec;
            ttftCnt++;
          }
          if (r.outTok > 0 && r.totDur > 0) {
            durSum += r.totDur;
            durCnt++;
          }
          effOut += r.effOutTok;
          effSec += r.effSec;
          return {
            idx: r.stepIdx,
            stepIdx: r.stepIdx,
            inTok: r.inTok,
            outTok: r.outTok,
            cacheRead: r.cacheRead,
            thinkTok: r.thinkTok,
            respTok: r.respTok,
            ctx: r.ctx,
            ttft: r.ttftSec,
            stream: r.streamSec,
            totDur: r.totDur
          };
        });
      const prompt = inTok + cacheRead;
      return {
        cascadeId: records[0].conversationId,
        totalTokens: { input: inTok, output: outTok, cacheRead, thinking: thinkTok, total: inTok + outTok + cacheRead },
        totalRequests: steps.length,
        cacheEfficiency: prompt > 0 ? Math.round((cacheRead / prompt) * 1000) / 10 : 0,
        avgTtft: ttftCnt > 0 ? Math.round((ttftSum / ttftCnt) * 100) / 100 : 0,
        avgTokPerSec: computeWeightedTps(effOut, effSec),
        avgTurnLatency: durCnt > 0 ? Math.round((durSum / durCnt) * 100) / 100 : 0,
        steps
      };
    }

    const qp = new URLSearchParams();
    if (conversationId) qp.set('id', conversationId);
    if (force) qp.set('force', '1');
    if (this.cloud && this.activeDeviceId) qp.set('device', this.activeDeviceId);
    const qs = qp.toString();
    const res = await this.apiGet<{ ok?: boolean; data?: SessionAnalyticsData }>(
      qs ? `/api/analytics/session?${qs}` : '/api/analytics/session',
      options
    );
    return res?.ok && res.data ? res.data : null;
  }

  public async getPricing(force = false): Promise<ModelPricingSnapshot | null> {
    if (!force && this.pricingCache) return this.pricingCache;
    await this.ensureModeReady();
    if (this.mode === 'offline') {
      await this.ensureOfflineBootstrap();
      return this.pricingCache ?? window.__AURA_OFFLINE_PRICING__ ?? null;
    }
    const res = await this.apiGet<{ ok?: boolean; data?: ModelPricingSnapshot }>(
      force ? '/api/pricing?force=1' : '/api/pricing'
    );
    if (res?.ok && res.data) {
      this.pricingCache = res.data;
      ModelPricingRegistry.getInstance().ingestSnapshot(res.data);
      return res.data;
    }
    return this.pricingCache;
  }

  public async queryRequests(
    params: RequestsQueryParams = {},
    force = false,
    options?: { signal?: AbortSignal; throwOnError?: boolean }
  ): Promise<RequestsQueryResponse> {
    await this.ensureModeReady();
    if (this.mode === 'offline') return this.queryRequestsOffline(params);

    const qp = new URLSearchParams();
    if (force) qp.set('force', '1');
    if (params.startTs) qp.set('startTs', String(params.startTs));
    if (params.endTs) qp.set('endTs', String(params.endTs));
    if (params.modelId && params.modelId !== 'all') qp.set('modelId', params.modelId);
    if (params.account && params.account !== 'all') qp.set('account', params.account);
    if (params.projectKey && params.projectKey !== 'all') qp.set('projectKey', params.projectKey);
    if (params.conversationId) qp.set('conversationId', params.conversationId);
    if (params.source) qp.set('source', params.source);
    if (this.cloud && this.activeDeviceId) qp.set('device', this.activeDeviceId);
    if (params.cacheTier) qp.set('cacheTier', params.cacheTier);
    if (params.minTtft) qp.set('minTtft', String(params.minTtft));
    if (params.minTotDur) qp.set('minTotDur', String(params.minTotDur));
    if (params.search) qp.set('search', params.search);
    if (params.sortBy) qp.set('sortBy', params.sortBy);
    if (params.sortDir) qp.set('sortDir', params.sortDir);
    if (params.cursor) qp.set('cursor', params.cursor);
    if (params.page) qp.set('page', String(params.page));
    if (params.pageSize) qp.set('pageSize', String(params.pageSize));

    const res = await this.apiGet<{ ok?: boolean; data?: RequestsQueryResponse; error?: string }>(
      `/api/analytics/requests?${qp.toString()}`,
      options
    );
    if (res?.ok && res.data) return res.data;
    if (options?.throwOnError) throw new Error(res?.error || 'Failed to query requests');
    return emptyRequestsResponse(params.pageSize || 50);
  }

  private async queryRequestsOffline(params: RequestsQueryParams): Promise<RequestsQueryResponse> {
    const allLoaded = await this.collectOfflineRecords(params);
    const searchQuery = params.search?.trim().toLowerCase() || '';
    const modelFilter = params.modelId && params.modelId !== 'all' ? params.modelId : '';
    const accountFilter = params.account && params.account !== 'all' ? params.account : '';
    const projectFilter = params.projectKey && params.projectKey !== 'all' ? params.projectKey : '';
    const sourceFilter = params.source && params.source !== 'all' ? params.source : '';

    const filtered: RequestRecordItem[] = [];
    const modelCounts = new Map<string, { modelId: string; modelName: string; count: number }>();
    const accountCounts = new Map<string, number>();
    const projectCounts = new Map<string, { projectKey: string; projectName: string; count: number }>();
    const sourceCounts = new Map<string, number>();

    let sumIn = 0;
    let sumOut = 0;
    let sumCache = 0;
    let sumThink = 0;
    let sumCost = 0;
    let sumTtft = 0;
    let cntTtft = 0;
    let sumDur = 0;
    let cntDur = 0;
    let sumEffOut = 0;
    let sumEffSec = 0;
    let breakCount = 0;
    let degradedCount = 0;
    let minTs = Number.MAX_SAFE_INTEGER;
    let maxTs = 0;

    for (const r of allLoaded) {
      if (params.startTs && r.ts < params.startTs) continue;
      if (params.endTs && r.ts > params.endTs) continue;
      if (params.conversationId && r.conversationId !== params.conversationId) continue;
      if (params.cacheTier) {
        if (params.cacheTier === 'issues') {
          if (r.cacheTier !== 'degraded' && r.cacheTier !== 'break') continue;
        } else if (r.cacheTier !== params.cacheTier) {
          continue;
        }
      }
      if (params.minTtft && r.ttftSec < params.minTtft) continue;
      if (params.minTotDur && r.totDur < params.minTotDur) continue;
      if (searchQuery) {
        const hay = `${r.conversationTitle} ${r.conversationId} ${r.projectName} ${r.modelName} ${r.account} ${r.tools.map((t) => t.rawName).join(' ')}`.toLowerCase();
        if (!hay.includes(searchQuery)) continue;
      }

      const okModel = !modelFilter || r.modelId === modelFilter;
      const okAccount = !accountFilter || r.account === accountFilter;
      const okProject = !projectFilter || r.projectKey === projectFilter;
      const okSource = !sourceFilter || r.source === sourceFilter;

      if (okAccount && okProject && okSource) {
        const cur = modelCounts.get(r.modelId);
        if (cur) cur.count++;
        else modelCounts.set(r.modelId, { modelId: r.modelId, modelName: r.modelName, count: 1 });
      }
      if (okModel && okProject && okSource) {
        accountCounts.set(r.account, (accountCounts.get(r.account) || 0) + 1);
      }
      if (okModel && okAccount && okSource) {
        const cur = projectCounts.get(r.projectKey);
        if (cur) cur.count++;
        else projectCounts.set(r.projectKey, { projectKey: r.projectKey, projectName: r.projectName, count: 1 });
      }
      if (okModel && okAccount && okProject) {
        sourceCounts.set(r.source, (sourceCounts.get(r.source) || 0) + 1);
      }

      if (!(okModel && okAccount && okProject && okSource)) continue;

      filtered.push(r);
      sumIn += r.inTok;
      sumOut += r.outTok;
      sumCache += r.cacheRead;
      sumThink += r.thinkTok;
      sumCost += r.costUsd;
      if (r.ttftSec > 0) {
        sumTtft += r.ttftSec;
        cntTtft++;
      }
      if (r.outTok > 0 && r.totDur > 0) {
        sumDur += r.totDur;
        cntDur++;
      }
      sumEffOut += r.effOutTok;
      sumEffSec += r.effSec;
      if (r.isCacheBreak) breakCount++;
      if (r.cacheTier === 'degraded') degradedCount++;
      if (r.ts > 0 && r.ts < minTs) minTs = r.ts;
      if (r.ts > maxTs) maxTs = r.ts;
    }

    const facets: RequestsFacetOptions = {
      models: Array.from(modelCounts.values()).sort((a, b) => b.count - a.count),
      accounts: Array.from(accountCounts.entries())
        .map(([account, count]) => ({ account, count }))
        .sort((a, b) => b.count - a.count),
      projects: Array.from(projectCounts.values()).sort((a, b) => b.count - a.count),
      sources: Array.from(sourceCounts.entries())
        .map(([source, count]) => ({ source, label: formatHarnessLabel(source), count }))
        .sort((a, b) => b.count - a.count)
    };

    const summary: RequestsQuerySummary = {
      totalRequests: filtered.length,
      totalInputTok: sumIn,
      totalOutputTok: sumOut,
      totalCacheRead: sumCache,
      totalThinkTok: sumThink,
      totalTokens: sumIn + sumOut + sumCache,
      totalCostUsd: Math.round(sumCost * 10000) / 10000,
      avgTtftSec: cntTtft > 0 ? Math.round((sumTtft / cntTtft) * 100) / 100 : 0,
      avgTotDurSec: cntDur > 0 ? Math.round((sumDur / cntDur) * 100) / 100 : 0,
      weightedTps: computeWeightedTps(sumEffOut, sumEffSec),
      cacheEfficiency: sumIn + sumCache > 0 ? Math.round((sumCache / (sumIn + sumCache)) * 1000) / 10 : 0,
      breakCount,
      degradedCount
    };

    const chartSeries: RequestsChartPoint[] = [];
    if (filtered.length > 0 && maxTs > 0) {
      const span = Math.max(60, maxTs - (minTs === Number.MAX_SAFE_INTEGER ? maxTs : minTs));
      const bucketSec =
        CHART_BUCKET_CANDIDATES.find((c) => span / c <= 180) ??
        CHART_BUCKET_CANDIDATES[CHART_BUCKET_CANDIDATES.length - 1];
      const buckets = new Map<
        number,
        {
          requests: number;
          tokens: number;
          costUsd: number;
          sumTtft: number;
          cntTtft: number;
          sumDur: number;
          cntDur: number;
          sumEffOut: number;
          sumEffSec: number;
          sumIn: number;
          sumCache: number;
          breakCount: number;
        }
      >();
      for (const r of filtered) {
        if (r.ts <= 0) continue;
        const bStart = Math.floor(r.ts / bucketSec) * bucketSec;
        let b = buckets.get(bStart);
        if (!b) {
          b = { requests: 0, tokens: 0, costUsd: 0, sumTtft: 0, cntTtft: 0, sumDur: 0, cntDur: 0, sumEffOut: 0, sumEffSec: 0, sumIn: 0, sumCache: 0, breakCount: 0 };
          buckets.set(bStart, b);
        }
        b.requests++;
        b.tokens += r.inTok + r.outTok + r.cacheRead;
        b.costUsd += r.costUsd;
        if (r.ttftSec > 0) { b.sumTtft += r.ttftSec; b.cntTtft++; }
        if (r.outTok > 0 && r.totDur > 0) { b.sumDur += r.totDur; b.cntDur++; }
        b.sumEffOut += r.effOutTok;
        b.sumEffSec += r.effSec;
        b.sumIn += r.inTok;
        b.sumCache += r.cacheRead;
        if (r.isCacheBreak) b.breakCount++;
      }
      for (const [bucketStartTs, b] of Array.from(buckets.entries()).sort((a, b) => a[0] - b[0])) {
        const prompt = b.sumIn + b.sumCache;
        chartSeries.push({
          bucketStartTs,
          requests: b.requests,
          tokens: b.tokens,
          costUsd: Math.round(b.costUsd * 10000) / 10000,
          avgTtftSec: b.cntTtft > 0 ? Math.round((b.sumTtft / b.cntTtft) * 100) / 100 : 0,
          avgTotDurSec: b.cntDur > 0 ? Math.round((b.sumDur / b.cntDur) * 100) / 100 : 0,
          weightedTps: computeWeightedTps(b.sumEffOut, b.sumEffSec),
          cacheEfficiency: prompt > 0 ? Math.round((b.sumCache / prompt) * 1000) / 10 : 0,
          breakCount: b.breakCount
        });
      }
    }

    const sortBy = params.sortBy || 'ts';
    const dir = params.sortDir === 'asc' ? 1 : -1;
    const getSortVal = (r: RequestRecordItem): number => {
      switch (sortBy) {
        case 'tot_dur': return r.totDur;
        case 'ttft_sec': return r.ttftSec;
        case 'cost_usd': return r.costUsd;
        case 'ctx_pct': return r.ctxPct;
        case 'tps': return r.tps;
        case 'in_tok': return r.inTok;
        case 'out_tok': return r.outTok;
        default: return r.ts;
      }
    };
    filtered.sort((a, b) => {
      const diff = getSortVal(a) - getSortVal(b);
      return diff !== 0 ? diff * dir : (a.id - b.id) * dir;
    });

    const pageSize = Math.min(200, Math.max(1, params.pageSize || 50));
    const page = Math.max(1, params.page || 1);
    const startIdx = (page - 1) * pageSize;
    const items = filtered.slice(startIdx, startIdx + pageSize);
    const totalCount =
      !modelFilter &&
      !accountFilter &&
      !projectFilter &&
      !params.conversationId &&
      !sourceFilter &&
      !params.cacheTier &&
      !searchQuery &&
      !params.startTs &&
      !params.endTs &&
      this.offlineManifest
        ? this.offlineManifest.exportedRequests
        : filtered.length;

    return { items, totalCount, page, pageSize, nextCursor: null, hasMore: startIdx + items.length < totalCount, summary, chartSeries, facets };
  }

  public async getRequestDetail(
    conversationId: string,
    genSeq: number,
    options?: { signal?: AbortSignal; throwOnError?: boolean }
  ): Promise<RequestDetailResponse | null> {
    await this.ensureModeReady();
    if (this.mode === 'offline') {
      const records = await this.collectOfflineRecords({ conversationId, pageSize: 200 });
      const ordered = records
        .filter((r) => r.conversationId === conversationId)
        .sort((a, b) => a.genSeq - b.genSeq);
      const idx = ordered.findIndex((r) => r.genSeq === genSeq);
      if (idx < 0) return null;
      const request = ordered[idx];
      const prev = idx > 0 ? ordered[idx - 1] : null;
      const turnSteps: RequestNeighborStep[] = ordered
        .filter((r) =>
          request.userTurnIdx > 0
            ? r.userTurnIdx === request.userTurnIdx
            : Math.abs(r.genSeq - request.genSeq) <= 4
        )
        .map((r) => ({
          genSeq: r.genSeq,
          stepIdx: r.stepIdx,
          ts: r.ts,
          modelName: r.modelName,
          inTok: r.inTok,
          outTok: r.outTok,
          cacheRead: r.cacheRead,
          cacheHitPct: r.cacheHitPct,
          cacheTier: r.cacheTier,
          ttftSec: r.ttftSec,
          totDur: r.totDur,
          tps: r.tps
        }));
      return {
        request,
        contextBreakdown: null,
        prevContextBreakdown: null,
        contextDelta: [],
        cacheDiagnosis: {
          tier: request.cacheTier,
          isCacheBreak: request.isCacheBreak,
          prevCacheHitPct: prev ? prev.cacheHitPct : null,
          currCacheHitPct: request.cacheHitPct,
          prevCtx: prev ? prev.ctx : 0,
          currCtx: request.ctx,
          reasons: [
            'Offline snapshot mode: full protobuf context breakdown requires Live Sidecar or `bun run web`.'
          ]
        },
        turnSteps,
        sessionStats: {
          totalRequests: ordered.length,
          totalCostUsd: ordered.reduce((acc, r) => acc + r.costUsd, 0),
          totalTokens: ordered.reduce((acc, r) => acc + r.inTok + r.outTok + r.cacheRead, 0)
        }
      };
    }

    const deviceParam =
      this.cloud && this.activeDeviceId ? `&device=${encodeURIComponent(this.activeDeviceId)}` : '';
    const res = await this.apiGet<{ ok?: boolean; data?: RequestDetailResponse; error?: string }>(
      `/api/analytics/request?conversationId=${encodeURIComponent(conversationId)}&genSeq=${genSeq}${deviceParam}`,
      options
    );
    if (res?.ok) return res.data ?? null;
    if (options?.throwOnError) throw new Error(res?.error || 'Failed to load request detail');
    return null;
  }

  public async querySessions(
    params: {
      search?: string;
      projectKey?: string;
      source?: HarnessId;
      includeSubagents?: boolean;
      page?: number;
      pageSize?: number;
    },
    options?: { signal?: AbortSignal }
  ): Promise<SessionsQueryResponse> {
    await this.ensureModeReady();
    if (this.mode === 'offline') {
      await this.ensureOfflineBootstrap();
      const all = window.__AURA_OFFLINE_SESSIONS__ || [];
      const q = params.search?.trim().toLowerCase() || '';
      const filtered = all.filter((s) => {
        if (!params.includeSubagents && s.isSubagent) return false;
        if (params.projectKey && params.projectKey !== 'all' && s.projectKey !== params.projectKey) return false;
        if (params.source && s.source !== params.source) return false;
        if (q && !`${s.title} ${s.conversationId} ${s.projectName}`.toLowerCase().includes(q)) return false;
        return true;
      });
      const pageSize = Math.min(100, Math.max(1, params.pageSize || 30));
      const page = Math.max(1, params.page || 1);
      const start = (page - 1) * pageSize;
      const items = filtered.slice(start, start + pageSize);
      return { items, totalCount: filtered.length, page, pageSize, hasMore: start + items.length < filtered.length };
    }

    const qp = new URLSearchParams();
    if (params.search) qp.set('search', params.search);
    if (params.projectKey && params.projectKey !== 'all') qp.set('projectKey', params.projectKey);
    if (params.source) qp.set('source', params.source);
    if (this.cloud && this.activeDeviceId) qp.set('device', this.activeDeviceId);
    if (params.includeSubagents) qp.set('includeSubagents', '1');
    if (params.page) qp.set('page', String(params.page));
    if (params.pageSize) qp.set('pageSize', String(params.pageSize));
    const res = await this.apiGet<{ ok?: boolean; data?: SessionsQueryResponse }>(
      `/api/analytics/sessions?${qp.toString()}`,
      options
    );
    return res?.ok && res.data
      ? res.data
      : { items: [], totalCount: 0, page: 1, pageSize: 30, hasMore: false };
  }

  public async exportOfflineSnapshot(opts?: { maxRequests?: number }): Promise<{
    ok: boolean;
    data?: { webDir: string; offlineIndexPath: string; offlineFileUrl: string; manifest: OfflineSnapshotManifest | null };
    error?: string;
  }> {
    const payload =
      opts?.maxRequests && Number.isFinite(opts.maxRequests)
        ? { maxRequests: Math.floor(opts.maxRequests) }
        : {};
    const res = await this.apiPost<{
      webDir: string;
      offlineIndexPath: string;
      offlineFileUrl: string;
      manifest: OfflineSnapshotManifest | null;
    }>('/api/web/export-offline', payload);
    if (res.ok && res.data?.manifest) {
      this.offlineManifest = res.data.manifest;
      this.webInfo = {
        ...this.webInfo,
        offlineIndexPath: res.data.offlineIndexPath,
        offlineFileUrl: res.data.offlineFileUrl
      };
    }
    return res;
  }

  public async openDirectory(dirPath: string): Promise<{ ok: boolean; error?: string }> {
    return this.apiPost('/api/open-directory', { path: dirPath });
  }
}
