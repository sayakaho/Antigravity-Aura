import crypto from 'node:crypto';
import path from 'node:path';
import zlib from 'node:zlib';
import { ClaudeCodeHarnessAdapter } from '../harness/adapters/claude-code';
import { mapRowToRequestItem, normalizeCacheTier } from '../shared/analytics/request-query';
import {
  maskEmailForCloud,
  sanitizeOverviewForCloud,
  sanitizeRequestForCloud,
  sanitizeSessionForCloud,
  type CloudAccountsSnapshot,
  type CloudPrivacyMode,
  type IngestRequestRow,
  type IngestSessionRow
} from '../shared/cloud-protocol';
import { ModelPricingRegistry } from '../shared/pricing';
import { AccountTracker } from '../server/account-tracker';
import { AccountVault } from '../server/account-vault';
import { GlobalAnalyticsEngine } from '../server/analytics-engine';
import {
  ANTIGRAVITY_CLI_DATA_DIR,
  ANTIGRAVITY_DATA_DIR,
  AURA_CACHE_DIR,
  AURA_CONFIG_DIR,
  CLAUDE_CODE_DATA_DIR,
  getAppVersion,
  initDataDirectory,
  RUNTIME_CLIENT_SOURCE
} from '../server/paths';
import { QuotaTracker } from '../server/quota-tracker';
import { openDb } from '../server/sqlite-proto';
import type { RequestRecordItem, SessionListItem } from '../types';
import {
  loadAgentSyncState,
  saveAgentSyncState,
  type AgentSyncState,
  type AuraAgentConfig
} from './config';

export interface SyncRunOptions {
  force?: boolean;
  dryRun?: boolean;
  includeArchives?: boolean;
  onLog?: (msg: string) => void;
}

export interface SyncRunSummary {
  deviceId: string;
  totalLocalSessions: number;
  totalLocalRequests: number;
  uploadedSessions: number;
  uploadedHotRequests: number;
  uploadedArchives: number;
  uploadedOverviews: number;
  stateUpdated: boolean;
  cloudRevision: number;
  elapsedMs: number;
}

export interface AgentRuntimeContext {
  analyticsEngine: GlobalAnalyticsEngine;
  accountTracker: AccountTracker;
  quotaTracker: QuotaTracker;
  indexDbPath: string;
}

export function createAgentRuntime(): AgentRuntimeContext {
  initDataDirectory();
  ModelPricingRegistry.getInstance(AURA_CACHE_DIR);

  const cliLogPath = path.join(ANTIGRAVITY_CLI_DATA_DIR, 'cli.log');
  const accountVault = new AccountVault({
    storageDir: AURA_CONFIG_DIR,
    cliLogPath,
    runtimeSource: RUNTIME_CLIENT_SOURCE
  });
  const accountTracker = new AccountTracker({
    storageDir: AURA_CONFIG_DIR,
    cliLogPath,
    defaultSource: RUNTIME_CLIENT_SOURCE,
    resolveAuthoritativeAccount: (source = RUNTIME_CLIENT_SOURCE) =>
      accountVault.getActiveAccountEmail(source)
  });
  const quotaTracker = new QuotaTracker({
    storageDir: AURA_CONFIG_DIR,
    disableLocalLsFetch: !process.env.ANTIGRAVITY_LS_ADDRESS
  });
  const analyticsEngine = new GlobalAnalyticsEngine(
    ANTIGRAVITY_DATA_DIR,
    accountTracker,
    quotaTracker,
    {
      cliBaseDir: ANTIGRAVITY_CLI_DATA_DIR,
      cacheDir: AURA_CACHE_DIR,
      extraAdapters: [
        new ClaudeCodeHarnessAdapter({
          baseDir: CLAUDE_CODE_DATA_DIR,
          cacheDir: AURA_CACHE_DIR
        })
      ]
    }
  );

  return {
    analyticsEngine,
    accountTracker,
    quotaTracker,
    indexDbPath: path.join(AURA_CACHE_DIR, 'aura_requests_index.db')
  };
}

function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, 24);
}

function rowToIngestRequest(row: Record<string, unknown>, privacy: CloudPrivacyMode): IngestRequestRow {
  const rawAcc = String(row.account || '');
  const account = privacy === 'strict' && rawAcc.includes('@') ? maskEmailForCloud(rawAcc) : rawAcc;
  return {
    conversationId: String(row.conversation_id || ''),
    genSeq: Number(row.gen_seq || 0),
    requestId: String(row.request_id || ''),
    source: String(row.source || 'app'),
    projectKey: String(row.project_key || ''),
    stepIdx: Number(row.step_idx || 0),
    userTurnIdx: Number(row.user_turn_idx || 0),
    ts: Number(row.ts || 0),
    dateKey: String(row.date_key || ''),
    hourKey: String(row.hour_key || ''),
    account,
    modelId: String(row.model_id || ''),
    modelName: String(row.model_name || ''),
    inTok: Number(row.in_tok || 0),
    outTok: Number(row.out_tok || 0),
    cacheRead: Number(row.cache_read || 0),
    cacheWrite: Number(row.cache_write || 0),
    thinkTok: Number(row.think_tok || 0),
    respTok: Number(row.resp_tok || 0),
    ctx: Number(row.ctx || 0),
    ctxLimit: Number(row.ctx_limit || 0),
    ctxPct: Number(row.ctx_pct || 0),
    ttftSec: Number(row.ttft_sec || 0),
    streamSec: Number(row.stream_sec || 0),
    totDur: Number(row.tot_dur || 0),
    tps: Number(row.tps || 0),
    effOutTok: Number(row.eff_out_tok || 0),
    effSec: Number(row.eff_sec || 0),
    costUsd: Number(row.cost_usd || 0),
    cacheHitPct:
      row.cache_hit_pct === null || row.cache_hit_pct === undefined
        ? null
        : Number(row.cache_hit_pct),
    cacheTier: normalizeCacheTier(row.cache_tier),
    isCacheBreak: Number(row.is_cache_break || 0) === 1,
    toolCount: Number(row.tool_count || 0),
    toolsJson: String(row.tools_json || '[]')
  };
}

function rowToArchiveRequestItem(
  row: Record<string, unknown>,
  privacy: CloudPrivacyMode
): RequestRecordItem {
  return sanitizeRequestForCloud(mapRowToRequestItem(row), privacy);
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T, idx: number) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  let nextIdx = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIdx < items.length) {
      const i = nextIdx++;
      await worker(items[i], i);
    }
  });
  await Promise.all(runners);
}

async function cloudFetch<T>(
  cfg: AuraAgentConfig,
  endpoint: string,
  init: { method: 'POST' | 'PUT' | 'GET'; body?: Uint8Array | string; contentEncoding?: 'gzip' }
): Promise<T> {
  const url = `${cfg.cloudUrl}${endpoint}`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${cfg.ingestToken}`
  };
  if (cfg.cfAccessClientId && cfg.cfAccessClientSecret) {
    headers['CF-Access-Client-Id'] = cfg.cfAccessClientId;
    headers['CF-Access-Client-Secret'] = cfg.cfAccessClientSecret;
  }
  if (init.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (init.contentEncoding) {
    headers['Content-Encoding'] = init.contentEncoding;
  }

  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: init.method,
        headers,
        body: init.body as unknown as BodyInit | undefined
      });
      const text = await res.text();
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} on ${endpoint}: ${text.slice(0, 240)}`);
      }
      return JSON.parse(text) as T;
    } catch (err) {
      lastErr = err;
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

function collectAllSessions(engine: GlobalAnalyticsEngine): SessionListItem[] {
  const all: SessionListItem[] = [];
  let page = 1;
  while (true) {
    const res = engine.querySessions({ includeSubagents: true, page, pageSize: 100 }, false);
    all.push(...res.items);
    if (!res.hasMore || res.items.length === 0) break;
    page++;
  }
  return all;
}

function sanitizeAccounts(
  tracker: AccountTracker,
  privacy: CloudPrivacyMode
): CloudAccountsSnapshot {
  const mask = (acc: string | null | undefined) => {
    const val = (acc || '').trim();
    return privacy === 'strict' && val.includes('@') ? maskEmailForCloud(val) : val;
  };
  const timelines = tracker.getTimelines();
  const active = tracker.getActiveAccounts();
  return {
    currentAccount: mask(tracker.getCurrentAccount()),
    activeAccounts: {
      app: mask(active.app),
      cli: mask(active.cli)
    },
    timeline: tracker.getTimeline().map((e) => ({ ...e, account: mask(e.account) })),
    timelines: {
      app: timelines.app.map((e) => ({ ...e, account: mask(e.account) })),
      cli: timelines.cli.map((e) => ({ ...e, account: mask(e.account) }))
    }
  };
}

export async function runCloudSyncOnce(
  cfg: AuraAgentConfig,
  runtime: AgentRuntimeContext,
  opts: SyncRunOptions = {}
): Promise<SyncRunSummary> {
  if (!cfg.cloudUrl || !cfg.ingestToken) {
    throw new Error('Missing cloudUrl or ingestToken. Run `aura-agent init --url ... --token ...` first.');
  }

  const log = opts.onLog || ((m: string) => console.log(`[aura-agent] ${m}`));
  const startedAt = Date.now();
  const state: AgentSyncState = opts.force
    ? {
        version: 1,
        lastSyncAt: 0,
        lastHotCursorTs: 0,
        sessionSigs: {},
        archiveMonthSigs: {},
        overviewSigs: {},
        stateSig: ''
      }
    : loadAgentSyncState();

  log('Refreshing local analytics index...');
  runtime.analyticsEngine.syncRequestIndex(false);
  const allSessions = collectAllSessions(runtime.analyticsEngine);
  const harnesses = runtime.analyticsEngine.getHarnessDescriptors();
  const availableSources = harnesses.filter((h) => h.available).map((h) => h.id);

  const db = openDb(runtime.indexDbPath);
  if (!db) {
    throw new Error(`Failed to open local index DB at ${runtime.indexDbPath}`);
  }

  let totalLocalRequests = 0;
  let hotRows: IngestRequestRow[] = [];
  let minHotTs = 0;
  let hotCutoffTs = 0;
  let dirtyMonths: Array<{ monthKey: string; count: number; minTs: number; maxTs: number; sig: string }> = [];

  try {
    const cntRow = db.prepare(`SELECT COUNT(*) AS cnt FROM requests`).get() as
      | { cnt?: number }
      | undefined;
    totalLocalRequests = Number(cntRow?.cnt || 0);

    const nowSec = Math.floor(Date.now() / 1000);
    hotCutoffTs = nowSec - cfg.hotDays * 86400;

    // Determine effective hot window: newest rows within hotDays AND capped by hotMaxRequests
    const hotBoundRow = db
      .prepare(
        `SELECT MIN(ts) AS min_ts, MAX(ts) AS max_ts FROM (
           SELECT ts FROM requests WHERE ts >= ? ORDER BY ts DESC LIMIT ?
         )`
      )
      .get(hotCutoffTs, cfg.hotMaxRequests) as { min_ts?: number; max_ts?: number } | undefined;
    minHotTs = Number(hotBoundRow?.min_ts || hotCutoffTs);

    // Filter dirty sessions only
    const dirtySessions: IngestSessionRow[] = [];
    const dirtySessionIds = new Set<string>();
    const nextSessionSigs: Record<string, string> = { ...state.sessionSigs };
    for (const s of allSessions) {
      const sig = `${s.lastTs}:${s.requests}:${s.costUsd}:${s.title.length}:${s.subagentCount}`;
      if (state.sessionSigs[s.conversationId] !== sig) {
        dirtySessions.push(sanitizeSessionForCloud(s, cfg.privacy));
        dirtySessionIds.add(s.conversationId);
        nextSessionSigs[s.conversationId] = sig;
      }
    }

    // Fetch only truly new hot requests (ts > lastHotCursorTs) or rows belonging to dirty sessions
    const deltaStartTs =
      state.lastHotCursorTs > 0 ? Math.max(minHotTs, state.lastHotCursorTs - 60) : minHotTs;

    const rawHotRows = db
      .prepare(
        `SELECT * FROM requests WHERE ts >= ? ORDER BY ts DESC, id DESC LIMIT ?`
      )
      .all(deltaStartTs, cfg.hotMaxRequests) as Array<Record<string, unknown>>;

    hotRows = rawHotRows
      .filter((r) => {
        if (state.lastHotCursorTs === 0) return true;
        const ts = Number(r.ts || 0);
        const convId = String(r.conversation_id || '');
        return ts > state.lastHotCursorTs || dirtySessionIds.has(convId);
      })
      .map((r) => rowToIngestRequest(r, cfg.privacy));

    if (opts.includeArchives !== false) {
      const monthRows = db
        .prepare(
          `SELECT substr(date_key, 1, 7) AS month_key,
                  COUNT(*) AS cnt,
                  MIN(ts) AS min_ts,
                  MAX(ts) AS max_ts
           FROM requests
           WHERE length(date_key) >= 7
           GROUP BY month_key
           ORDER BY month_key ASC`
        )
        .all() as Array<{ month_key: string; cnt: number; min_ts: number; max_ts: number }>;

      for (const m of monthRows) {
        if (!/^\d{4}-\d{2}$/.test(m.month_key)) continue;
        const sig = `${m.cnt}:${m.max_ts}:${m.min_ts}`;
        if (state.archiveMonthSigs[m.month_key] !== sig) {
          dirtyMonths.push({
            monthKey: m.month_key,
            count: Number(m.cnt),
            minTs: Number(m.min_ts || 0),
            maxTs: Number(m.max_ts || 0),
            sig
          });
        }
      }
    }

    // Pre-check overviews & state locally so idle sync makes ZERO cloud HTTP/D1/R2 calls
    const overviewSources = ['all', ...availableSources];
    const dirtyOverviews: Array<{ src: string; jsonStr: string; sig: string }> = [];
    const nextOverviewSigs: Record<string, string> = { ...state.overviewSigs };
    let overviewAll = runtime.analyticsEngine.getGlobalOverview(false);
    for (const src of overviewSources) {
      const rawOverview =
        src === 'all' ? overviewAll : runtime.analyticsEngine.getGlobalOverview(false, src);
      const sanitized = sanitizeOverviewForCloud(rawOverview, cfg.privacy);
      const jsonStr = JSON.stringify(sanitized);
      const sig = sha256Hex(jsonStr);
      if (state.overviewSigs[src] !== sig) {
        dirtyOverviews.push({ src, jsonStr, sig });
        nextOverviewSigs[src] = sig;
      }
    }

    const accounts = sanitizeAccounts(runtime.accountTracker, cfg.privacy);
    const quotaLive = runtime.quotaTracker.getLiveQuotaSources();
    const extraKeys = (overviewAll.modelDistribution || []).flatMap((m) => [m.modelId, m.modelName]);
    const pricing = ModelPricingRegistry.getInstance().exportSnapshot(extraKeys);
    const statePayload = { deviceId: cfg.deviceId, accounts, quotaLive, pricing };
    const stateJson = JSON.stringify(statePayload);
    const nextStateSig = sha256Hex(stateJson);
    const isStateDirty = state.stateSig !== nextStateSig;

    if (
      !opts.force &&
      dirtySessions.length === 0 &&
      hotRows.length === 0 &&
      dirtyMonths.length === 0 &&
      dirtyOverviews.length === 0 &&
      !isStateDirty
    ) {
      return {
        deviceId: cfg.deviceId,
        totalLocalSessions: allSessions.length,
        totalLocalRequests,
        uploadedSessions: 0,
        uploadedHotRequests: 0,
        uploadedArchives: 0,
        uploadedOverviews: 0,
        stateUpdated: false,
        cloudRevision: 0,
        elapsedMs: Date.now() - startedAt
      };
    }

    if (opts.dryRun) {
      log(
        `[DRY RUN] device=${cfg.deviceId} totalSessions=${allSessions.length} (dirty=${dirtySessions.length}), ` +
          `totalRequests=${totalLocalRequests}, hotDelta=${hotRows.length}, dirtyArchiveMonths=${dirtyMonths.length}, dirtyOverviews=${dirtyOverviews.length}`
      );
      return {
        deviceId: cfg.deviceId,
        totalLocalSessions: allSessions.length,
        totalLocalRequests,
        uploadedSessions: dirtySessions.length,
        uploadedHotRequests: hotRows.length,
        uploadedArchives: dirtyMonths.length,
        uploadedOverviews: dirtyOverviews.length,
        stateUpdated: isStateDirty,
        cloudRevision: 0,
        elapsedMs: Date.now() - startedAt
      };
    }

    // 1. Heartbeat & device registration
    log(`Connecting to ${cfg.cloudUrl} as device "${cfg.deviceName}" (${cfg.deviceId})...`);
    await cloudFetch(cfg, '/api/ingest/heartbeat', {
      method: 'POST',
      body: JSON.stringify({
        deviceId: cfg.deviceId,
        deviceName: cfg.deviceName,
        platform: process.platform,
        agentVersion: getAppVersion(),
        harnesses,
        totalRequests: totalLocalRequests,
        totalSessions: allSessions.length,
        minHotTs
      })
    });

    // 2. Upload dirty sessions in batches of 150
    let uploadedSessions = 0;
    const SESSION_BATCH_SIZE = 150;
    for (let i = 0; i < dirtySessions.length; i += SESSION_BATCH_SIZE) {
      const batch = dirtySessions.slice(i, i + SESSION_BATCH_SIZE);
      const gz = zlib.gzipSync(
        Buffer.from(JSON.stringify({ deviceId: cfg.deviceId, sessions: batch }))
      );
      await cloudFetch(cfg, '/api/ingest/sessions', {
        method: 'POST',
        body: new Uint8Array(gz),
        contentEncoding: 'gzip'
      });
      uploadedSessions += batch.length;
    }
    if (uploadedSessions > 0) {
      log(`Synced ${uploadedSessions}/${allSessions.length} changed sessions to D1.`);
    }

    // 3. Upload delta hot requests in batches of 200
    let uploadedHotRequests = 0;
    const REQ_BATCH_SIZE = 200;
    for (let i = 0; i < hotRows.length; i += REQ_BATCH_SIZE) {
      const batch = hotRows.slice(i, i + REQ_BATCH_SIZE);
      const gz = zlib.gzipSync(
        Buffer.from(JSON.stringify({ deviceId: cfg.deviceId, requests: batch }))
      );
      await cloudFetch(cfg, '/api/ingest/requests', {
        method: 'POST',
        body: new Uint8Array(gz),
        contentEncoding: 'gzip'
      });
      uploadedHotRequests += batch.length;
      if (hotRows.length >= 1000 && uploadedHotRequests % 2000 === 0) {
        log(`Uploaded ${uploadedHotRequests}/${hotRows.length} hot requests to D1...`);
      }
    }
    if (uploadedHotRequests > 0) {
      log(`Synced ${uploadedHotRequests} hot requests to D1 (minHotTs=${minHotTs}).`);
    }

    // 4. Upload dirty monthly compressed archives to R2 (bounded concurrency)
    let uploadedArchives = 0;
    const nextArchiveSigs: Record<string, string> = { ...state.archiveMonthSigs };
    const monthStmt = db.prepare(
      `SELECT * FROM requests WHERE substr(date_key, 1, 7) = ? ORDER BY ts DESC, id DESC`
    );
    const preparedArchives = dirtyMonths.map((m) => {
      const monthRows = monthStmt.all(m.monthKey) as Array<Record<string, unknown>>;
      const items = monthRows.map((r) => rowToArchiveRequestItem(r, cfg.privacy));
      const gz = zlib.gzipSync(Buffer.from(JSON.stringify(items)));
      return { m, count: items.length, gz };
    });
    await runWithConcurrency(preparedArchives, 3, async ({ m, count, gz }) => {
      const qs = new URLSearchParams({
        deviceId: cfg.deviceId,
        monthKey: m.monthKey,
        count: String(count),
        minTs: String(m.minTs),
        maxTs: String(m.maxTs)
      });
      await cloudFetch(cfg, `/api/ingest/archive?${qs.toString()}`, {
        method: 'PUT',
        body: new Uint8Array(gz),
        contentEncoding: 'gzip'
      });
      nextArchiveSigs[m.monthKey] = m.sig;
      uploadedArchives++;
      log(`Archived ${m.monthKey} -> R2 (${count} reqs, ${(gz.byteLength / 1024).toFixed(1)} KB gz).`);
    });

    // 5. Upload pre-aggregated Overview snapshots to R2 concurrently
    let uploadedOverviews = 0;
    await runWithConcurrency(dirtyOverviews, 4, async (ov) => {
      const gz = zlib.gzipSync(Buffer.from(ov.jsonStr));
      const qs = new URLSearchParams({ deviceId: cfg.deviceId, source: ov.src });
      await cloudFetch(cfg, `/api/ingest/overview?${qs.toString()}`, {
        method: 'PUT',
        body: new Uint8Array(gz),
        contentEncoding: 'gzip'
      });
      uploadedOverviews++;
    });
    if (uploadedOverviews > 0) {
      log(`Uploaded ${uploadedOverviews} pre-rendered overview snapshot(s) to R2.`);
    }

    // 6. Upload accounts, quota, and pricing state if changed
    let stateUpdated = false;
    if (isStateDirty) {
      const gz = zlib.gzipSync(Buffer.from(stateJson));
      await cloudFetch(cfg, '/api/ingest/state', {
        method: 'POST',
        body: new Uint8Array(gz),
        contentEncoding: 'gzip'
      });
      stateUpdated = true;
    }

    // 7. Commit: triggers R2 multi-device overview merge + global facet cache refresh + hot prune
    const commitRes = await cloudFetch<{ ok: boolean; data?: { revision?: number } }>(
      cfg,
      '/api/ingest/commit',
      {
        method: 'POST',
        body: JSON.stringify({
          deviceId: cfg.deviceId,
          sources: availableSources,
          pruneBeforeTs: minHotTs > 0 ? minHotTs : undefined,
          totalRequests: totalLocalRequests,
          totalSessions: allSessions.length,
          minHotTs
        })
      }
    );

    const maxHotTs = hotRows.reduce((acc, r) => (r.ts > acc ? r.ts : acc), state.lastHotCursorTs);
    saveAgentSyncState({
      version: 1,
      lastSyncAt: Math.floor(Date.now() / 1000),
      lastHotCursorTs: maxHotTs,
      sessionSigs: nextSessionSigs,
      archiveMonthSigs: nextArchiveSigs,
      overviewSigs: nextOverviewSigs,
      stateSig: nextStateSig
    });

    const elapsedMs = Date.now() - startedAt;
    const rev = Number(commitRes?.data?.revision || 0);
    log(
      `Sync committed (rev=${rev}) in ${(elapsedMs / 1000).toFixed(2)}s: ` +
        `sessions=${uploadedSessions}, hotReqs=${uploadedHotRequests}, archives=${uploadedArchives}, overviews=${uploadedOverviews}.`
    );

    return {
      deviceId: cfg.deviceId,
      totalLocalSessions: allSessions.length,
      totalLocalRequests,
      uploadedSessions,
      uploadedHotRequests,
      uploadedArchives,
      uploadedOverviews,
      stateUpdated,
      cloudRevision: rev,
      elapsedMs
    };
  } finally {
    try {
      db.close();
    } catch {}
  }
}
