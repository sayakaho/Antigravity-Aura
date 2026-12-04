import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  canonicalizeTool,
  computeStepCostUsd,
  getModelPricingRates,
  resolveCanonicalModelId
} from '../../shared/catalog';
import { ModelPricingRegistry } from '../../shared/pricing';
import { buildSessionOverviewSeries, classifyCacheHealthTiers, type CacheHealthTier } from '../../shared/cache-health';
import { formatLocalDateAndHourKeys } from '../../shared/format';
import { resolveSummaryProjectInfo } from '../../shared/project';
import { isSubagentSummary, resolveSubagentAgentName, type SessionTreeIndex } from '../../shared/session';
import { computeStepTps, computeWeightedTps } from '../../shared/tps';
import { formatHarnessLabel } from '../../harness/registry';
import type { HarnessAdapter, HarnessSessionEntry } from '../../harness/types';
import type {
  ContextBreakdownData,
  ContextCategoryKey,
  ConversationStepMetric,
  ConversationSummary,
  GlobalAnalyticsOverview,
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
  RequestSortBy,
  RequestSortDir,
  RequestToolBadge,
  SessionListItem,
  SessionsQueryResponse
} from '../../types';
import type { AccountTracker } from '../account-tracker';
import {
  openWritableDb,
  type SqliteStatement,
  type WritableSqliteDatabase
} from '../sqlite-proto';

const INDEX_DB_FILENAME = 'aura_requests_index.db';
const INDEX_SCHEMA_VERSION = '3';

const SORT_COLUMN_MAP: Record<RequestSortBy, string> = {
  ts: 'ts',
  tot_dur: 'tot_dur',
  ttft_sec: 'ttft_sec',
  cost_usd: 'cost_usd',
  ctx_pct: 'ctx_pct',
  tps: 'tps',
  in_tok: 'in_tok',
  out_tok: 'out_tok'
};

const CHART_BUCKET_CANDIDATES = [60, 300, 900, 1800, 3600, 14400, 86400] as const;

function runStmt(stmt: SqliteStatement, ...params: unknown[]): void {
  if (typeof stmt.run === 'function') {
    stmt.run(...params);
  } else {
    stmt.all(...params);
  }
}

function escapeLikePattern(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function findUserTurnIndex(sortedTurnStepIndices: number[], stepIdx: number): number {
  if (sortedTurnStepIndices.length === 0 || stepIdx <= 0) return 0;
  let lo = 0;
  let hi = sortedTurnStepIndices.length - 1;
  let match = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sortedTurnStepIndices[mid] <= stepIdx) {
      match = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return match >= 0 ? match + 1 : 0;
}

function parseToolsJson(raw: unknown): RequestToolBadge[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    const out: RequestToolBadge[] = [];
    for (const item of arr) {
      if (typeof item === 'string' && item.trim()) {
        const info = canonicalizeTool(item);
        out.push({ rawName: item, name: info.name, category: info.category, color: info.color });
      }
    }
    return out;
  } catch {
    return [];
  }
}

function mapRowToRequestItem(row: Record<string, any>): RequestRecordItem {
  const tools = parseToolsJson(row.tools_json);
  const tierRaw = String(row.cache_tier || 'neutral');
  const cacheTier: CacheHealthTier =
    tierRaw === 'healthy' || tierRaw === 'degraded' || tierRaw === 'break' ? tierRaw : 'neutral';

  return {
    id: Number(row.id || 0),
    requestId: String(row.request_id || ''),
    conversationId: String(row.conversation_id || ''),
    conversationTitle: String(row.conversation_title || ''),
    parentConversationId: String(row.parent_conversation_id || ''),
    isSubagent: Number(row.is_subagent || 0) === 1,
    agentName: String(row.agent_name || ''),
    source: String(row.source || 'app'),
    projectKey: String(row.project_key || ''),
    projectName: String(row.project_name || ''),
    stepIdx: Number(row.step_idx || 0),
    genSeq: Number(row.gen_seq || 0),
    userTurnIdx: Number(row.user_turn_idx || 0),
    ts: Number(row.ts || 0),
    dateKey: String(row.date_key || ''),
    hourKey: String(row.hour_key || ''),
    account: String(row.account || ''),
    modelId: String(row.model_id || ''),
    modelName: String(row.model_name || ''),
    inTok: Number(row.in_tok || 0),
    outTok: Number(row.out_tok || 0),
    cacheRead: Number(row.cache_read || 0),
    ...(Number(row.cache_write || 0) > 0 ? { cacheWrite: Number(row.cache_write) } : {}),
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
    cacheTier,
    isCacheBreak: Number(row.is_cache_break || 0) === 1,
    toolCount: Number(row.tool_count || 0),
    tools
  };
}

interface FilterSqlResult {
  whereSql: string;
  params: unknown[];
}

function buildWhereClause(
  params: RequestsQueryParams,
  excludeDimension?: 'model' | 'account' | 'project' | 'source'
): FilterSqlResult {
  const clauses: string[] = [];
  const values: unknown[] = [];

  if (typeof params.startTs === 'number' && Number.isFinite(params.startTs) && params.startTs > 0) {
    clauses.push('ts >= ?');
    values.push(Math.floor(params.startTs));
  }
  if (typeof params.endTs === 'number' && Number.isFinite(params.endTs) && params.endTs > 0) {
    clauses.push('ts <= ?');
    values.push(Math.floor(params.endTs));
  }
  if (excludeDimension !== 'model' && params.modelId && params.modelId !== 'all') {
    clauses.push('model_id = ?');
    values.push(params.modelId);
  }
  if (excludeDimension !== 'account' && params.account && params.account !== 'all') {
    clauses.push('account = ?');
    values.push(params.account);
  }
  if (excludeDimension !== 'project' && params.projectKey && params.projectKey !== 'all') {
    clauses.push('project_key = ?');
    values.push(params.projectKey);
  }
  if (params.conversationId && params.conversationId.trim()) {
    clauses.push('conversation_id = ?');
    values.push(params.conversationId.trim());
  }
  if (excludeDimension !== 'source' && params.source && params.source.trim() && params.source !== 'all') {
    clauses.push('source = ?');
    values.push(params.source.trim());
  }
  if (params.cacheTier) {
    if (params.cacheTier === 'issues') {
      clauses.push("cache_tier IN ('degraded', 'break')");
    } else if (
      params.cacheTier === 'neutral' ||
      params.cacheTier === 'healthy' ||
      params.cacheTier === 'degraded' ||
      params.cacheTier === 'break'
    ) {
      clauses.push('cache_tier = ?');
      values.push(params.cacheTier);
    }
  }
  if (typeof params.minTtft === 'number' && Number.isFinite(params.minTtft) && params.minTtft > 0) {
    clauses.push('ttft_sec >= ?');
    values.push(params.minTtft);
  }
  if (
    typeof params.minTotDur === 'number' &&
    Number.isFinite(params.minTotDur) &&
    params.minTotDur > 0
  ) {
    clauses.push('tot_dur >= ?');
    values.push(params.minTotDur);
  }
  if (params.search && params.search.trim()) {
    const q = `%${escapeLikePattern(params.search.trim())}%`;
    clauses.push(
      "(conversation_title LIKE ? ESCAPE '\\' OR conversation_id LIKE ? ESCAPE '\\' OR project_name LIKE ? ESCAPE '\\' OR model_name LIKE ? ESCAPE '\\' OR account LIKE ? ESCAPE '\\' OR tools_json LIKE ? ESCAPE '\\')"
    );
    values.push(q, q, q, q, q, q);
  }

  return {
    whereSql: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
    params: values
  };
}

export interface SyncSessionInput {
  entries: HarnessSessionEntry[];
  sessionTree: SessionTreeIndex;
  resolveAdapter: (convId: string, source?: HarnessId) => HarnessAdapter | undefined;
  accountTracker: AccountTracker;
  homeDir?: string;
  syncKey: string;
}

export class RequestIndexStore {
  private readonly dbPath: string;
  private db: WritableSqliteDatabase | null = null;
  private lastSyncKey: string | null = null;
  private lastRepricedPricingVersion = -1;
  private mutationVersion = 0;
  private readonly queryCache = new Map<string, unknown>();

  private getCachedQuery<T>(key: string): T | undefined {
    if (!this.queryCache.has(key)) return undefined;
    const val = this.queryCache.get(key) as T;
    this.queryCache.delete(key);
    this.queryCache.set(key, val);
    return val;
  }

  private setCachedQuery(key: string, val: unknown): void {
    if (this.queryCache.has(key)) {
      this.queryCache.delete(key);
    } else if (this.queryCache.size >= 24) {
      const oldest = this.queryCache.keys().next().value;
      if (oldest !== undefined) this.queryCache.delete(oldest);
    }
    this.queryCache.set(key, val);
  }

  private bumpMutationVersion(): void {
    this.mutationVersion += 1;
    this.queryCache.clear();
  }

  constructor(baseDir: string) {
    this.dbPath = path.join(baseDir, INDEX_DB_FILENAME);
  }

  private ensureOpen(): WritableSqliteDatabase | null {
    if (this.db) return this.db;
    const db = openWritableDb(this.dbPath);
    if (!db) return null;

    const createTablesSql = `
      CREATE TABLE IF NOT EXISTS schema_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS session_sync_state (
        conversation_id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        sig TEXT NOT NULL,
        last_synced_ts INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        request_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        conversation_title TEXT NOT NULL,
        parent_conversation_id TEXT NOT NULL,
        is_subagent INTEGER NOT NULL,
        agent_name TEXT NOT NULL,
        source TEXT NOT NULL,
        project_key TEXT NOT NULL,
        project_name TEXT NOT NULL,
        step_idx INTEGER NOT NULL,
        gen_seq INTEGER NOT NULL,
        user_turn_idx INTEGER NOT NULL,
        ts INTEGER NOT NULL,
        date_key TEXT NOT NULL,
        hour_key TEXT NOT NULL,
        account TEXT NOT NULL,
        model_id TEXT NOT NULL,
        model_name TEXT NOT NULL,
        in_tok INTEGER NOT NULL,
        out_tok INTEGER NOT NULL,
        cache_read INTEGER NOT NULL,
        cache_write INTEGER NOT NULL DEFAULT 0,
        think_tok INTEGER NOT NULL,
        resp_tok INTEGER NOT NULL,
        ctx INTEGER NOT NULL,
        ctx_limit INTEGER NOT NULL,
        ctx_pct REAL NOT NULL,
        ttft_sec REAL NOT NULL,
        stream_sec REAL NOT NULL,
        tot_dur REAL NOT NULL,
        tps INTEGER NOT NULL,
        eff_out_tok INTEGER NOT NULL,
        eff_sec REAL NOT NULL,
        cost_usd REAL NOT NULL,
        cache_hit_pct REAL,
        cache_tier TEXT NOT NULL,
        is_cache_break INTEGER NOT NULL,
        tool_count INTEGER NOT NULL,
        tools_json TEXT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_req_unique ON requests(conversation_id, gen_seq);
      CREATE INDEX IF NOT EXISTS idx_req_ts ON requests(ts DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_req_model_ts ON requests(model_id, ts DESC);
      CREATE INDEX IF NOT EXISTS idx_req_account_ts ON requests(account, ts DESC);
      CREATE INDEX IF NOT EXISTS idx_req_project_ts ON requests(project_key, ts DESC);
      CREATE INDEX IF NOT EXISTS idx_req_cache_ts ON requests(cache_tier, ts DESC);
      CREATE INDEX IF NOT EXISTS idx_req_source_ts ON requests(source, ts DESC);
      CREATE INDEX IF NOT EXISTS idx_req_subagent_conv ON requests(is_subagent, conversation_id, ts DESC);
      CREATE INDEX IF NOT EXISTS idx_req_conv ON requests(conversation_id, step_idx, gen_seq);
    `;

    try {
      db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA temp_store = MEMORY;
        PRAGMA busy_timeout = 3000;
        PRAGMA wal_autocheckpoint = 1000;
        PRAGMA journal_size_limit = 8388608;

        CREATE TABLE IF NOT EXISTS schema_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
      `);

      const verRow = db
        .prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'")
        .get() as { value?: string } | undefined;
      const colRows = db.prepare('PRAGMA table_info(requests)').all() as Array<{ name?: string }>;
      const hasRequestsTable = (colRows || []).length > 0;
      const hasCacheWrite = (colRows || []).some((c) => c.name === 'cache_write');

      if (!verRow || verRow.value !== INDEX_SCHEMA_VERSION || (hasRequestsTable && !hasCacheWrite)) {
        db.exec(`
          DROP TABLE IF EXISTS requests;
          DROP TABLE IF EXISTS session_sync_state;
        `);
      }

      db.exec(createTablesSql);
      if (!verRow || verRow.value !== INDEX_SCHEMA_VERSION || (hasRequestsTable && !hasCacheWrite)) {
        runStmt(
          db.prepare("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('schema_version', ?)"),
          INDEX_SCHEMA_VERSION
        );
      }

      db.flushToDisk?.();
      this.db = db;
      return db;
    } catch {
      try {
        db.close();
      } catch {}
      return null;
    }
  }

  public close(): void {
    if (this.db) {
      try {
        this.db.flushToDisk?.();
        try {
          this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        } catch {}
        this.db.close();
      } catch {}
      this.db = null;
    }
  }

  public invalidateSyncKey(): void {
    this.lastSyncKey = null;
  }

  public repriceZeroCostRequests(
    pricingVersion = ModelPricingRegistry.getInstance().getVersion()
  ): number {
    if (pricingVersion === this.lastRepricedPricingVersion) {
      return 0;
    }
    const db = this.ensureOpen();
    if (!db) return 0;

    const distinctModels = db
      .prepare(
        'SELECT DISTINCT model_id, model_name FROM requests WHERE cost_usd <= 0 AND (in_tok + out_tok + cache_read) > 0'
      )
      .all() as Array<{ model_id?: string; model_name?: string }>;

    const repriceTargets: Array<{
      modelId: string;
      modelName: string;
      rates: ReturnType<typeof getModelPricingRates>;
    }> = [];

    for (const row of distinctModels || []) {
      const modelId = String(row.model_id || '');
      const modelName = String(row.model_name || '');
      const rates = getModelPricingRates(modelId, modelName);
      if (rates.inputRate > 0 || rates.outputRate > 0 || rates.cacheRate > 0) {
        repriceTargets.push({ modelId, modelName, rates });
      }
    }

    if (repriceTargets.length === 0) {
      this.lastRepricedPricingVersion = pricingVersion;
      return 0;
    }

    const selectRowsStmt = db.prepare(
      'SELECT id, in_tok, out_tok, cache_read, cache_write FROM requests WHERE model_id = ? AND model_name = ? AND cost_usd <= 0 AND (in_tok + out_tok + cache_read) > 0'
    );
    const updateCostStmt = db.prepare('UPDATE requests SET cost_usd = ? WHERE id = ?');

    let updated = 0;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const target of repriceTargets) {
        const rows = selectRowsStmt.all(target.modelId, target.modelName) as Array<{
          id: number;
          in_tok: number;
          out_tok: number;
          cache_read: number;
          cache_write: number;
        }>;
        for (const r of rows || []) {
          const costUsd = computeStepCostUsd(
            target.rates,
            Number(r.in_tok || 0),
            Number(r.out_tok || 0),
            Number(r.cache_read || 0),
            Number(r.cache_write || 0)
          );
          const rounded = Math.round(costUsd * 1_000_000) / 1_000_000;
          if (rounded > 0) {
            runStmt(updateCostStmt, rounded, r.id);
            updated++;
          }
        }
      }
      db.exec('COMMIT');
      this.lastRepricedPricingVersion = pricingVersion;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {}
      throw err;
    }

    return updated;
  }

  public sync(input: SyncSessionInput, force = false): boolean {
    const currentPricingVersion = ModelPricingRegistry.getInstance().getVersion();
    if (!force && this.lastSyncKey === input.syncKey) {
      const repriced = this.repriceZeroCostRequests(currentPricingVersion);
      if (repriced > 0 && this.db) {
        this.bumpMutationVersion();
        this.db.flushToDisk?.();
        try {
          this.db.exec('PRAGMA wal_checkpoint(PASSIVE)');
        } catch {}
        return true;
      }
      return false;
    }

    const db = this.ensureOpen();
    if (!db) return false;

    const homeDir = input.homeDir || os.homedir();
    const existingSyncRows = db
      .prepare('SELECT conversation_id, source, sig FROM session_sync_state')
      .all() as Array<{ conversation_id: string; source: string; sig: string }>;

    const syncedMap = new Map<string, { source: string; sig: string }>();
    for (const r of existingSyncRows || []) {
      syncedMap.set(String(r.conversation_id), {
        source: String(r.source || 'app'),
        sig: String(r.sig || '')
      });
    }

    const activeConvIds = new Set<string>();
    const deleteReqStmt = db.prepare('DELETE FROM requests WHERE conversation_id = ?');
    const deleteTailReqStmt = db.prepare(
      'DELETE FROM requests WHERE conversation_id = ? AND gen_seq >= ?'
    );
    const countReqStmt = db.prepare(
      'SELECT COUNT(*) AS cnt, COALESCE(MAX(gen_seq), -1) AS maxSeq FROM requests WHERE conversation_id = ?'
    );
    const tailRowsStmt = db.prepare(
      'SELECT gen_seq, step_idx, conversation_title, project_key, in_tok, out_tok, cache_read FROM requests WHERE conversation_id = ? ORDER BY gen_seq DESC LIMIT 2'
    );
    const deleteSyncStmt = db.prepare('DELETE FROM session_sync_state WHERE conversation_id = ?');
    const upsertSyncStmt = db.prepare(
      'INSERT OR REPLACE INTO session_sync_state (conversation_id, source, sig, last_synced_ts) VALUES (?, ?, ?, ?)'
    );
    const insertReqStmt = db.prepare(`
      INSERT INTO requests (
        request_id, conversation_id, conversation_title, parent_conversation_id, is_subagent,
        agent_name, source, project_key, project_name, step_idx, gen_seq, user_turn_idx,
        ts, date_key, hour_key, account, model_id, model_name,
        in_tok, out_tok, cache_read, cache_write, think_tok, resp_tok, ctx, ctx_limit, ctx_pct,
        ttft_sec, stream_sec, tot_dur, tps, eff_out_tok, eff_sec, cost_usd,
        cache_hit_pct, cache_tier, is_cache_break, tool_count, tools_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let anyMutated = false;

    for (const entry of input.entries) {
      const summary = entry.summary;
      const convId = entry.conversationId;
      if (!convId) continue;
      activeConvIds.add(convId);

      const adapter = input.resolveAdapter(convId, entry.source);
      if (!adapter) continue;
      const source = entry.source;
      if (entry.signature === null) continue;
      const sig = entry.signature ?? adapter.getSessionSignature(convId);
      if (!sig) continue;

      const prev = syncedMap.get(convId);
      if (prev && prev.sig === sig && prev.source === source) {
        continue;
      }

      const payload = adapter.loadSessionPayload(convId, summary);
      if (!payload) continue;

      try {
        const userTurnStepIndices = [...payload.userTurnStepIndices].sort((a, b) => a - b);
        const parsedSteps = payload.steps.map((step, idx) => {
          const genSeq = Number.isInteger(step.genSeq) ? step.genSeq : idx;
          const tpsRes = computeStepTps(
            step.outTok,
            step.ttftSec,
            step.streamSec,
            step.totDur
          );
          const stepEffOut = step.outTok > 0 && tpsRes.effectiveSec > 0 ? step.outTok : 0;
          const stepEffSec = stepEffOut > 0 ? tpsRes.effectiveSec : 0;
          const tps =
            stepEffSec > 0 && tpsRes.displayTps > 0 ? Math.round(tpsRes.displayTps) : 0;
          const modelId = resolveCanonicalModelId(step.modelId, step.modelName);
          const modelName = step.modelName || modelId;
          const resolvedTs =
            step.ts > 1_000_000_000
              ? step.ts
              : Math.floor((payload.lastModifiedMs ?? Date.now()) / 1000);

          const metric: ConversationStepMetric = {
            idx: step.stepIdx,
            inTok: step.inTok,
            outTok: step.outTok,
            cacheRead: step.cacheRead,
            ctx: step.ctx,
            thinkTok: step.thinkTok,
            respTok: step.respTok,
            ttft: step.ttftSec,
            stream: step.streamSec,
            totDur: tpsRes.totDur
          };

          return {
            genSeq,
            stepIdx: step.stepIdx,
            step,
            tpsRes,
            stepEffOut,
            stepEffSec,
            tps,
            modelId,
            modelName,
            resolvedTs,
            metric
          };
        });

        const overviewSeries = buildSessionOverviewSeries(parsedSteps.map((s) => s.metric));
        const tiers = classifyCacheHealthTiers(overviewSeries);

        const isSub = isSubagentSummary(summary);
        const agentName = isSub ? resolveSubagentAgentName(summary.agentName) : '';
        const rootConvId = isSub
          ? input.sessionTree.resolveRootConversationId(convId) || summary.parentConversationId || ''
          : '';
        const summaryForProject =
          isSub && rootConvId
            ? input.sessionTree.summaryById.get(rootConvId) || summary
            : summary;
        const projInfo = resolveSummaryProjectInfo(summaryForProject, homeDir);
        const title = (summary.title || '').trim() || convId.slice(0, 8);

        let startIdx = 0;
        let tailDeleteFromSeq: number | null = null;
        if (parsedSteps.length >= 2) {
          const cntRow = countReqStmt.get(convId) as { cnt?: number; maxSeq?: number } | undefined;
          const existingCnt = Number(cntRow?.cnt || 0);
          const existingMaxSeq = Number(cntRow?.maxSeq ?? -1);
          if (
            existingCnt >= 2 &&
            parsedSteps.length >= existingCnt &&
            existingMaxSeq === parsedSteps[existingCnt - 1]?.genSeq
          ) {
            const tailRows = tailRowsStmt.all(convId) as Array<Record<string, any>>;
            const lastRow = tailRows?.[0];
            const prevRow = tailRows?.[1];
            const prevStep = parsedSteps[existingCnt - 2];
            if (
              lastRow &&
              prevRow &&
              Number(lastRow.gen_seq) === existingMaxSeq &&
              Number(prevRow.gen_seq) === prevStep.genSeq &&
              Number(prevRow.step_idx) === prevStep.stepIdx &&
              String(prevRow.conversation_title || '') === title &&
              String(prevRow.project_key || '') === projInfo.projectKey &&
              Number(prevRow.in_tok) === prevStep.step.inTok &&
              Number(prevRow.out_tok) === prevStep.step.outTok &&
              Number(prevRow.cache_read) === prevStep.step.cacheRead
            ) {
              startIdx = existingCnt - 1;
              tailDeleteFromSeq = existingMaxSeq;
            }
          }
        }

        db.exec('BEGIN IMMEDIATE');
        try {
          if (tailDeleteFromSeq !== null) {
            runStmt(deleteTailReqStmt, convId, tailDeleteFromSeq);
          } else {
            runStmt(deleteReqStmt, convId);
          }

          for (let i = startIdx; i < parsedSteps.length; i++) {
            const st = parsedSteps[i];
            const stepTools = st.step.tools.slice(0, 12);

            const turnDate =
              st.resolvedTs > 1_000_000_000 ? new Date(st.resolvedTs * 1000) : new Date();
            const { dateKey, hourKey } = formatLocalDateAndHourKeys(turnDate);
            const account =
              st.step.account ||
              (source === 'app' || source === 'cli'
                ? input.accountTracker.matchAccountForTimestamp(st.resolvedTs, source)
                : 'untracked');
            const rates = getModelPricingRates(st.modelId, st.modelName);
            const cacheWrite = st.step.cacheWrite || 0;
            const costUsd = computeStepCostUsd(
              rates,
              st.step.inTok,
              st.step.outTok,
              st.step.cacheRead,
              cacheWrite
            );

            const ctxLimit = st.step.ctxLimit > 0 ? st.step.ctxLimit : 0;
            const ctxPct =
              ctxLimit > 0
                ? Math.round((st.step.ctx / ctxLimit) * 1000) / 10
                : 0;
            const cacheHitPct =
              overviewSeries[i]?.cacheHitRate !== null &&
              overviewSeries[i]?.cacheHitRate !== undefined
                ? Math.round(overviewSeries[i].cacheHitRate! * 10) / 10
                : null;
            const cacheTier = tiers[i] || 'neutral';
            const isCacheBreak = overviewSeries[i]?.isCacheBreak ? 1 : 0;
            const userTurnIdx = findUserTurnIndex(userTurnStepIndices, st.stepIdx);

            runStmt(
              insertReqStmt,
              `${convId}:${st.genSeq}`,
              convId,
              title,
              summary.parentConversationId || '',
              isSub ? 1 : 0,
              agentName,
              source,
              projInfo.projectKey,
              projInfo.name,
              st.stepIdx,
              st.genSeq,
              userTurnIdx,
              st.resolvedTs,
              dateKey,
              hourKey,
              account,
              st.modelId,
              st.modelName,
              st.step.inTok,
              st.step.outTok,
              st.step.cacheRead,
              cacheWrite,
              st.step.thinkTok,
              st.step.respTok,
              st.step.ctx,
              ctxLimit,
              ctxPct,
              Math.round(st.step.ttftSec * 1000) / 1000,
              Math.round(st.step.streamSec * 1000) / 1000,
              Math.round(st.tpsRes.totDur * 1000) / 1000,
              st.tps,
              st.stepEffOut,
              Math.round(st.stepEffSec * 1000) / 1000,
              Math.round(costUsd * 1_000_000) / 1_000_000,
              cacheHitPct,
              cacheTier,
              isCacheBreak,
              stepTools.length,
              JSON.stringify(stepTools)
            );
          }

          runStmt(upsertSyncStmt, convId, source, sig, Math.floor(Date.now() / 1000));
          db.exec('COMMIT');
          anyMutated = true;
        } catch (err) {
          try {
            db.exec('ROLLBACK');
          } catch {}
          throw err;
        }
      } catch {
        // Skip malformed individual conversation without breaking global indexing
      }
    }

    // Remove deleted sessions whose backing storage is gone
    const staleIds: string[] = [];
    for (const [oldConvId, oldInfo] of syncedMap.entries()) {
      if (!activeConvIds.has(oldConvId)) {
        const adapter = input.resolveAdapter(oldConvId, oldInfo.source);
        if (!adapter || !adapter.getSessionSignature(oldConvId)) {
          staleIds.push(oldConvId);
        }
      }
    }
    if (staleIds.length > 0) {
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const id of staleIds) {
          runStmt(deleteReqStmt, id);
          runStmt(deleteSyncStmt, id);
        }
        db.exec('COMMIT');
        anyMutated = true;
      } catch {
        try {
          db.exec('ROLLBACK');
        } catch {}
      }
    }

    const repriced = this.repriceZeroCostRequests(currentPricingVersion);
    if (repriced > 0) {
      anyMutated = true;
    }

    if (anyMutated) {
      this.bumpMutationVersion();
      db.flushToDisk?.();
      try {
        db.exec('PRAGMA wal_checkpoint(PASSIVE)');
      } catch {}
    }
    this.lastSyncKey = input.syncKey;
    return anyMutated;
  }

  public queryRequests(params: RequestsQueryParams = {}): RequestsQueryResponse {
    const db = this.ensureOpen();
    if (!db) {
      return {
        items: [],
        totalCount: 0,
        page: 1,
        pageSize: 50,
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
        facets: { models: [], accounts: [], projects: [] }
      };
    }

    const pageSize = Math.min(200, Math.max(1, Math.floor(Number(params.pageSize) || 50)));
    const page = Math.max(1, Math.floor(Number(params.page) || 1));
    const sortBy: RequestSortBy =
      params.sortBy && params.sortBy in SORT_COLUMN_MAP ? params.sortBy : 'ts';
    const sortCol = SORT_COLUMN_MAP[sortBy];
    const sortDir: RequestSortDir = params.sortDir === 'asc' ? 'ASC' as any : 'DESC' as any;
    const sqlDir = params.sortDir === 'asc' ? 'ASC' : 'DESC';

    const cacheKey = `req:${this.mutationVersion}:${JSON.stringify([
      params.startTs || 0,
      params.endTs || 0,
      params.modelId || '',
      params.account || '',
      params.projectKey || '',
      params.conversationId || '',
      params.source || '',
      params.cacheTier || '',
      params.minTtft || 0,
      params.minTotDur || 0,
      params.search || '',
      sortBy,
      sqlDir,
      params.cursor || '',
      page,
      pageSize
    ])}`;
    const cachedRes = this.getCachedQuery<RequestsQueryResponse>(cacheKey);
    if (cachedRes) return cachedRes;

    const baseFilter = buildWhereClause(params);
    const sumRow = db
      .prepare(
        `
        SELECT
          COUNT(*) AS totalCount,
          COALESCE(SUM(in_tok), 0) AS sumIn,
          COALESCE(SUM(out_tok), 0) AS sumOut,
          COALESCE(SUM(cache_read), 0) AS sumCache,
          COALESCE(SUM(think_tok), 0) AS sumThink,
          COALESCE(SUM(cost_usd), 0) AS sumCost,
          COALESCE(SUM(CASE WHEN ttft_sec > 0 THEN ttft_sec ELSE 0 END), 0) AS sumTtft,
          COALESCE(SUM(CASE WHEN ttft_sec > 0 THEN 1 ELSE 0 END), 0) AS cntTtft,
          COALESCE(SUM(CASE WHEN out_tok > 0 AND tot_dur > 0 THEN tot_dur ELSE 0 END), 0) AS sumDur,
          COALESCE(SUM(CASE WHEN out_tok > 0 AND tot_dur > 0 THEN 1 ELSE 0 END), 0) AS cntDur,
          COALESCE(SUM(eff_out_tok), 0) AS sumEffOut,
          COALESCE(SUM(eff_sec), 0) AS sumEffSec,
          COALESCE(SUM(CASE WHEN is_cache_break = 1 THEN 1 ELSE 0 END), 0) AS breakCount,
          COALESCE(SUM(CASE WHEN cache_tier = 'degraded' THEN 1 ELSE 0 END), 0) AS degradedCount,
          MIN(ts) AS minTs,
          MAX(ts) AS maxTs
        FROM requests
        ${baseFilter.whereSql}
      `
      )
      .get(...baseFilter.params) as Record<string, any> | undefined;

    const totalCount = Number(sumRow?.totalCount || 0);
    const totalInputTok = Number(sumRow?.sumIn || 0);
    const totalOutputTok = Number(sumRow?.sumOut || 0);
    const totalCacheRead = Number(sumRow?.sumCache || 0);
    const totalThinkTok = Number(sumRow?.sumThink || 0);
    const totalRawPrompt = totalInputTok + totalCacheRead;
    const cntTtft = Number(sumRow?.cntTtft || 0);
    const cntDur = Number(sumRow?.cntDur || 0);

    const summary: RequestsQuerySummary = {
      totalRequests: totalCount,
      totalInputTok,
      totalOutputTok,
      totalCacheRead,
      totalThinkTok,
      totalTokens: totalInputTok + totalOutputTok + totalCacheRead,
      totalCostUsd: Math.round(Number(sumRow?.sumCost || 0) * 10000) / 10000,
      avgTtftSec: cntTtft > 0 ? Math.round((Number(sumRow?.sumTtft || 0) / cntTtft) * 100) / 100 : 0,
      avgTotDurSec: cntDur > 0 ? Math.round((Number(sumRow?.sumDur || 0) / cntDur) * 100) / 100 : 0,
      weightedTps: computeWeightedTps(Number(sumRow?.sumEffOut || 0), Number(sumRow?.sumEffSec || 0)),
      cacheEfficiency:
        totalRawPrompt > 0 ? Math.round((totalCacheRead / totalRawPrompt) * 1000) / 10 : 0,
      breakCount: Number(sumRow?.breakCount || 0),
      degradedCount: Number(sumRow?.degradedCount || 0)
    };

    // Facets (scoped without the target dimension so users can switch cleanly)
    const modelFilter = buildWhereClause(params, 'model');
    const accountFilter = buildWhereClause(params, 'account');
    const projectFilter = buildWhereClause(params, 'project');
    const sourceFilter = buildWhereClause(params, 'source');

    const modelRows = db
      .prepare(
        `SELECT model_id, MAX(model_name) AS model_name, COUNT(*) AS cnt FROM requests ${modelFilter.whereSql} GROUP BY model_id ORDER BY cnt DESC LIMIT 40`
      )
      .all(...modelFilter.params) as Array<Record<string, any>>;

    const accountRows = db
      .prepare(
        `SELECT account, COUNT(*) AS cnt FROM requests ${accountFilter.whereSql} GROUP BY account ORDER BY cnt DESC LIMIT 40`
      )
      .all(...accountFilter.params) as Array<Record<string, any>>;

    const projectRows = db
      .prepare(
        `SELECT project_key, MAX(project_name) AS project_name, COUNT(*) AS cnt FROM requests ${projectFilter.whereSql} GROUP BY project_key ORDER BY cnt DESC LIMIT 60`
      )
      .all(...projectFilter.params) as Array<Record<string, any>>;

    const sourceRows = db
      .prepare(
        `SELECT source, COUNT(*) AS cnt FROM requests ${sourceFilter.whereSql} GROUP BY source ORDER BY cnt DESC LIMIT 20`
      )
      .all(...sourceFilter.params) as Array<Record<string, any>>;

    const facets: RequestsFacetOptions = {
      models: (modelRows || []).map((r) => ({
        modelId: String(r.model_id || ''),
        modelName: String(r.model_name || r.model_id || ''),
        count: Number(r.cnt || 0)
      })),
      accounts: (accountRows || []).map((r) => ({
        account: String(r.account || ''),
        count: Number(r.cnt || 0)
      })),
      projects: (projectRows || []).map((r) => ({
        projectKey: String(r.project_key || ''),
        projectName: String(r.project_name || ''),
        count: Number(r.cnt || 0)
      })),
      sources: (sourceRows || [])
        .map((r) => {
          const source = String(r.source || '').trim();
          return {
            source,
            label: formatHarnessLabel(source),
            count: Number(r.cnt || 0)
          };
        })
        .filter((s) => Boolean(s.source))
    };

    // Server-side time bucket aggregation for charts (never sends raw N*10k rows)
    const chartSeries: RequestsChartPoint[] = [];
    const minTs = Number(sumRow?.minTs || 0);
    const maxTs = Number(sumRow?.maxTs || 0);
    if (totalCount > 0 && maxTs > 0) {
      const span = Math.max(60, maxTs - minTs);
      let bucketSec: number = CHART_BUCKET_CANDIDATES[CHART_BUCKET_CANDIDATES.length - 1];
      for (const candidate of CHART_BUCKET_CANDIDATES) {
        if (span / candidate <= 180) {
          bucketSec = candidate;
          break;
        }
      }
      const chartFilterSql = baseFilter.whereSql
        ? `${baseFilter.whereSql} AND ts > 0`
        : 'WHERE ts > 0';
      const bucketRows = db
        .prepare(
          `
          SELECT
            (CAST(ts / ${bucketSec} AS INTEGER) * ${bucketSec}) AS bucketStartTs,
            COUNT(*) AS requests,
            COALESCE(SUM(in_tok + out_tok + cache_read), 0) AS tokens,
            COALESCE(SUM(cost_usd), 0) AS costUsd,
            COALESCE(SUM(CASE WHEN ttft_sec > 0 THEN ttft_sec ELSE 0 END), 0) AS sumTtft,
            COALESCE(SUM(CASE WHEN ttft_sec > 0 THEN 1 ELSE 0 END), 0) AS cntTtft,
            COALESCE(SUM(CASE WHEN out_tok > 0 AND tot_dur > 0 THEN tot_dur ELSE 0 END), 0) AS sumDur,
            COALESCE(SUM(CASE WHEN out_tok > 0 AND tot_dur > 0 THEN 1 ELSE 0 END), 0) AS cntDur,
            COALESCE(SUM(eff_out_tok), 0) AS sumEffOut,
            COALESCE(SUM(eff_sec), 0) AS sumEffSec,
            COALESCE(SUM(in_tok), 0) AS sumIn,
            COALESCE(SUM(cache_read), 0) AS sumCache,
            COALESCE(SUM(CASE WHEN is_cache_break = 1 THEN 1 ELSE 0 END), 0) AS breakCount
          FROM requests
          ${chartFilterSql}
          GROUP BY bucketStartTs
          ORDER BY bucketStartTs ASC
          LIMIT 240
        `
        )
        .all(...baseFilter.params) as Array<Record<string, any>>;

      for (const br of bucketRows || []) {
        const bIn = Number(br.sumIn || 0);
        const bCache = Number(br.sumCache || 0);
        const bPrompt = bIn + bCache;
        const bCntTtft = Number(br.cntTtft || 0);
        const bCntDur = Number(br.cntDur || 0);
        chartSeries.push({
          bucketStartTs: Number(br.bucketStartTs || 0),
          requests: Number(br.requests || 0),
          tokens: Number(br.tokens || 0),
          costUsd: Math.round(Number(br.costUsd || 0) * 10000) / 10000,
          avgTtftSec: bCntTtft > 0 ? Math.round((Number(br.sumTtft || 0) / bCntTtft) * 100) / 100 : 0,
          avgTotDurSec: bCntDur > 0 ? Math.round((Number(br.sumDur || 0) / bCntDur) * 100) / 100 : 0,
          weightedTps: computeWeightedTps(Number(br.sumEffOut || 0), Number(br.sumEffSec || 0)),
          cacheEfficiency: bPrompt > 0 ? Math.round((bCache / bPrompt) * 1000) / 10 : 0,
          breakCount: Number(br.breakCount || 0)
        });
      }
    }

    // Keyset cursor pagination or indexed page offset
    let itemsWhere = baseFilter.whereSql;
    const itemParams = [...baseFilter.params];
    let useOffset = false;

    if (params.cursor && params.cursor.includes('|')) {
      const [rawSortVal, rawId] = params.cursor.split('|');
      const cursorVal = Number(rawSortVal);
      const cursorId = Number(rawId);
      if (Number.isFinite(cursorVal) && Number.isFinite(cursorId)) {
        const op = sqlDir === 'ASC' ? '>' : '<';
        const cursorCond = `(${sortCol} ${op} ? OR (${sortCol} = ? AND id ${op} ?))`;
        itemsWhere = itemsWhere ? `${itemsWhere} AND ${cursorCond}` : `WHERE ${cursorCond}`;
        itemParams.push(cursorVal, cursorVal, cursorId);
      } else {
        useOffset = true;
      }
    } else {
      useOffset = true;
    }

    const offsetSql = useOffset ? `OFFSET ${(page - 1) * pageSize}` : '';
    const rows = db
      .prepare(
        `
        SELECT *
        FROM requests
        ${itemsWhere}
        ORDER BY ${sortCol} ${sqlDir}, id ${sqlDir}
        LIMIT ?
        ${offsetSql}
      `
      )
      .all(...itemParams, pageSize + 1) as Array<Record<string, any>>;

    const hasMore = rows.length > pageSize;
    const pageRows = hasMore ? rows.slice(0, pageSize) : rows;
    const items = pageRows.map(mapRowToRequestItem);
    const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;
    const nextCursor =
      hasMore && lastRow ? `${Number(lastRow[sortCol] ?? 0)}|${Number(lastRow.id)}` : null;

    void sortDir;

    const reqResponse: RequestsQueryResponse = {
      items,
      totalCount,
      page,
      pageSize,
      nextCursor,
      hasMore,
      summary,
      chartSeries,
      facets
    };
    this.setCachedQuery(cacheKey, reqResponse);
    return reqResponse;
  }

  public getRequestDetail(
    conversationId: string,
    genSeq: number,
    resolveAdapter: (convId: string, source?: HarnessId) => HarnessAdapter | undefined
  ): RequestDetailResponse | null {
    const db = this.ensureOpen();
    if (!db) return null;

    const targetRow = db
      .prepare('SELECT * FROM requests WHERE conversation_id = ? AND gen_seq = ? LIMIT 1')
      .get(conversationId, genSeq) as Record<string, any> | undefined;
    if (!targetRow) return null;

    const request = mapRowToRequestItem(targetRow);
    const prevRow = db
      .prepare(
        'SELECT * FROM requests WHERE conversation_id = ? AND gen_seq < ? ORDER BY gen_seq DESC LIMIT 1'
      )
      .get(conversationId, genSeq) as Record<string, any> | undefined;
    const prevItem = prevRow ? mapRowToRequestItem(prevRow) : null;

    const sessStatsRow = db
      .prepare(
        'SELECT COUNT(*) AS totalRequests, COALESCE(SUM(cost_usd), 0) AS totalCostUsd, COALESCE(SUM(in_tok + out_tok + cache_read), 0) AS totalTokens FROM requests WHERE conversation_id = ?'
      )
      .get(conversationId) as Record<string, any> | undefined;

    let neighborRows: Array<Record<string, any>> = [];
    if (request.userTurnIdx > 0) {
      neighborRows = db
        .prepare(
          'SELECT gen_seq, step_idx, ts, model_name, in_tok, out_tok, cache_read, cache_hit_pct, cache_tier, ttft_sec, tot_dur, tps FROM requests WHERE conversation_id = ? AND user_turn_idx = ? ORDER BY gen_seq ASC LIMIT 40'
        )
        .all(conversationId, request.userTurnIdx) as Array<Record<string, any>>;
    } else {
      neighborRows = db
        .prepare(
          'SELECT gen_seq, step_idx, ts, model_name, in_tok, out_tok, cache_read, cache_hit_pct, cache_tier, ttft_sec, tot_dur, tps FROM requests WHERE conversation_id = ? AND gen_seq BETWEEN ? AND ? ORDER BY gen_seq ASC'
        )
        .all(conversationId, Math.max(0, genSeq - 4), genSeq + 4) as Array<Record<string, any>>;
    }

    const turnSteps: RequestNeighborStep[] = (neighborRows || []).map((nr) => {
      const rawTier = String(nr.cache_tier || 'neutral');
      const cacheTier: CacheHealthTier =
        rawTier === 'healthy' || rawTier === 'degraded' || rawTier === 'break'
          ? rawTier
          : 'neutral';
      return {
        genSeq: Number(nr.gen_seq || 0),
        stepIdx: Number(nr.step_idx || 0),
        ts: Number(nr.ts || 0),
        modelName: String(nr.model_name || ''),
        inTok: Number(nr.in_tok || 0),
        outTok: Number(nr.out_tok || 0),
        cacheRead: Number(nr.cache_read || 0),
        cacheHitPct:
          nr.cache_hit_pct === null || nr.cache_hit_pct === undefined
            ? null
            : Number(nr.cache_hit_pct),
        cacheTier,
        ttftSec: Number(nr.ttft_sec || 0),
        totDur: Number(nr.tot_dur || 0),
        tps: Number(nr.tps || 0)
      };
    });

    // Lazy load raw context breakdown from the originating harness adapter
    let contextBreakdown: ContextBreakdownData | null = null;
    let prevContextBreakdown: ContextBreakdownData | null = null;
    const adapter = resolveAdapter(conversationId, request.source);
    if (adapter?.loadContextBreakdown) {
      contextBreakdown = adapter.loadContextBreakdown(
        conversationId,
        request.stepIdx,
        genSeq,
        request.ctxLimit > 0 ? request.ctxLimit : undefined
      );
      if (prevItem) {
        prevContextBreakdown = adapter.loadContextBreakdown(
          conversationId,
          prevItem.stepIdx,
          prevItem.genSeq,
          prevItem.ctxLimit > 0 ? prevItem.ctxLimit : undefined
        );
      }
    }

    const contextDelta: RequestDetailResponse['contextDelta'] = [];
    if (contextBreakdown) {
      const catMap = new Map<
        ContextCategoryKey,
        { label: string; prevTokens: number; currTokens: number }
      >();
      if (prevContextBreakdown) {
        for (const cat of prevContextBreakdown.categories) {
          catMap.set(cat.key, {
            label: cat.label,
            prevTokens: cat.tokens,
            currTokens: 0
          });
        }
      }
      for (const cat of contextBreakdown.categories) {
        const existing = catMap.get(cat.key);
        if (existing) {
          existing.currTokens = cat.tokens;
          existing.label = cat.label || existing.label;
        } else {
          catMap.set(cat.key, {
            label: cat.label,
            prevTokens: 0,
            currTokens: cat.tokens
          });
        }
      }
      for (const [key, item] of catMap.entries()) {
        contextDelta.push({
          key,
          label: item.label,
          prevTokens: item.prevTokens,
          currTokens: item.currTokens,
          deltaTokens: item.currTokens - item.prevTokens
        });
      }
      contextDelta.sort((a, b) => Math.abs(b.deltaTokens) - Math.abs(a.deltaTokens));
    }

    const reasons: string[] = [];
    if (!prevItem) {
      reasons.push('Initial request in conversation (cold prompt cache baseline).');
    } else {
      if (prevItem.modelId !== request.modelId) {
        reasons.push(`Model switched from ${prevItem.modelName} to ${request.modelName}.`);
      }
      const ctxDiff = request.ctx - prevItem.ctx;
      if (ctxDiff !== 0) {
        const sign = ctxDiff > 0 ? '+' : '';
        reasons.push(`Prompt context changed by ${sign}${ctxDiff.toLocaleString('en-US')} tokens.`);
      }
      if (
        prevItem.cacheHitPct !== null &&
        request.cacheHitPct !== null &&
        prevItem.cacheHitPct - request.cacheHitPct >= 25
      ) {
        reasons.push(
          `Cache hit dropped from ${prevItem.cacheHitPct}% to ${request.cacheHitPct}% (${request.inTok.toLocaleString('en-US')} uncached input tokens).`
        );
      }
      const significantDeltas = contextDelta.filter((d) => Math.abs(d.deltaTokens) >= 500).slice(0, 2);
      for (const d of significantDeltas) {
        const sign = d.deltaTokens > 0 ? '+' : '';
        reasons.push(`${d.label}: ${sign}${d.deltaTokens.toLocaleString('en-US')} tokens.`);
      }
      if (reasons.length === 0) {
        reasons.push('Prompt prefix remained stable with normal incremental context growth.');
      }
    }

    return {
      request,
      contextBreakdown,
      prevContextBreakdown,
      contextDelta,
      cacheDiagnosis: {
        tier: request.cacheTier,
        isCacheBreak: request.isCacheBreak,
        prevCacheHitPct: prevItem ? prevItem.cacheHitPct : null,
        currCacheHitPct: request.cacheHitPct,
        prevCtx: prevItem ? prevItem.ctx : 0,
        currCtx: request.ctx,
        reasons
      },
      turnSteps,
      sessionStats: {
        totalRequests: Number(sessStatsRow?.totalRequests || 0),
        totalCostUsd: Math.round(Number(sessStatsRow?.totalCostUsd || 0) * 10000) / 10000,
        totalTokens: Number(sessStatsRow?.totalTokens || 0)
      }
    };
  }

  public querySessions(
    params: {
      search?: string;
      projectKey?: string;
      source?: HarnessId;
      includeSubagents?: boolean;
      page?: number;
      pageSize?: number;
    },
    summaries: ConversationSummary[]
  ): SessionsQueryResponse {
    const db = this.ensureOpen();
    if (!db) {
      return { items: [], totalCount: 0, page: 1, pageSize: 30, hasMore: false, sources: [] };
    }

    const pageSize = Math.min(100, Math.max(1, Math.floor(Number(params.pageSize) || 30)));
    const page = Math.max(1, Math.floor(Number(params.page) || 1));
    const sessCacheKey = `sess:${this.mutationVersion}:${this.lastSyncKey || ''}:${JSON.stringify([
      params.search || '',
      params.projectKey || '',
      params.source || '',
      Boolean(params.includeSubagents),
      page,
      pageSize
    ])}`;
    const cachedSess = this.getCachedQuery<SessionsQueryResponse>(sessCacheKey);
    if (cachedSess) return cachedSess;

    const clauses: string[] = [];
    const values: unknown[] = [];
    const facetClauses: string[] = [];
    const facetValues: unknown[] = [];
    if (!params.includeSubagents) {
      clauses.push('is_subagent = 0');
      facetClauses.push('is_subagent = 0');
    }
    if (params.projectKey && params.projectKey !== 'all') {
      clauses.push('project_key = ?');
      values.push(params.projectKey);
      facetClauses.push('project_key = ?');
      facetValues.push(params.projectKey);
    }
    if (params.source && params.source.trim() && params.source !== 'all') {
      clauses.push('source = ?');
      values.push(params.source.trim());
    }
    if (params.search && params.search.trim()) {
      const q = `%${escapeLikePattern(params.search.trim())}%`;
      const searchCond =
        "(conversation_title LIKE ? ESCAPE '\\' OR conversation_id LIKE ? ESCAPE '\\' OR project_name LIKE ? ESCAPE '\\')";
      clauses.push(searchCond);
      values.push(q, q, q);
      facetClauses.push(searchCond);
      facetValues.push(q, q, q);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const facetWhereSql = facetClauses.length > 0 ? `WHERE ${facetClauses.join(' AND ')}` : '';

    const sourceFacetRows = db
      .prepare(
        `SELECT source, COUNT(DISTINCT conversation_id) AS cnt FROM requests ${facetWhereSql} GROUP BY source ORDER BY cnt DESC`
      )
      .all(...facetValues) as Array<Record<string, any>>;
    const sources = (sourceFacetRows || [])
      .map((r) => {
        const source = String(r.source || '').trim();
        return {
          source,
          label: formatHarnessLabel(source),
          count: Number(r.cnt || 0)
        };
      })
      .filter((s) => Boolean(s.source));

    const countRow = db
      .prepare(`SELECT COUNT(DISTINCT conversation_id) AS cnt FROM requests ${whereSql}`)
      .get(...values) as { cnt?: number } | undefined;
    const totalCount = Number(countRow?.cnt || 0);

    const rows = db
      .prepare(
        `
        SELECT
          conversation_id,
          MAX(conversation_title) AS title,
          MAX(parent_conversation_id) AS parent_conversation_id,
          MAX(is_subagent) AS is_subagent,
          MAX(agent_name) AS agent_name,
          MAX(source) AS source,
          MAX(project_key) AS project_key,
          MAX(project_name) AS project_name,
          MAX(ts) AS last_ts,
          COUNT(*) AS requests,
          COALESCE(SUM(in_tok), 0) AS in_tok,
          COALESCE(SUM(out_tok), 0) AS out_tok,
          COALESCE(SUM(cache_read), 0) AS cache_read,
          COALESCE(SUM(think_tok), 0) AS think_tok,
          COALESCE(SUM(cost_usd), 0) AS cost_usd,
          COALESCE(SUM(CASE WHEN ttft_sec > 0 THEN ttft_sec ELSE 0 END), 0) AS sum_ttft,
          COALESCE(SUM(CASE WHEN ttft_sec > 0 THEN 1 ELSE 0 END), 0) AS cnt_ttft,
          COALESCE(SUM(eff_out_tok), 0) AS sum_eff_out,
          COALESCE(SUM(eff_sec), 0) AS sum_eff_sec,
          COALESCE(SUM(CASE WHEN is_cache_break = 1 THEN 1 ELSE 0 END), 0) AS break_count,
          GROUP_CONCAT(DISTINCT model_name) AS models_csv
        FROM requests
        ${whereSql}
        GROUP BY conversation_id
        ORDER BY last_ts DESC
        LIMIT ?
        OFFSET ?
      `
      )
      .all(...values, pageSize + 1, (page - 1) * pageSize) as Array<Record<string, any>>;

    const subagentCountMap = new Map<string, number>();
    const summaryMap = new Map<string, ConversationSummary>();
    for (const s of summaries) {
      summaryMap.set(s.conversationId, s);
      const p = (s.parentConversationId || '').trim();
      if (p) {
        subagentCountMap.set(p, (subagentCountMap.get(p) || 0) + 1);
      }
    }

    const hasMore = rows.length > pageSize;
    const sliced = hasMore ? rows.slice(0, pageSize) : rows;
    const items: SessionListItem[] = sliced.map((r) => {
      const convId = String(r.conversation_id || '');
      const inTok = Number(r.in_tok || 0);
      const outTok = Number(r.out_tok || 0);
      const cacheRead = Number(r.cache_read || 0);
      const thinkTok = Number(r.think_tok || 0);
      const rawPrompt = inTok + cacheRead;
      const cntTtft = Number(r.cnt_ttft || 0);
      const meta = summaryMap.get(convId);

      return {
        conversationId: convId,
        title: String(r.title || convId.slice(0, 8)),
        parentConversationId: String(r.parent_conversation_id || ''),
        isSubagent: Number(r.is_subagent || 0) === 1,
        agentName: String(r.agent_name || ''),
        source: String(r.source || 'app'),
        projectKey: String(r.project_key || ''),
        projectName: String(r.project_name || ''),
        lastModifiedTime: meta?.lastModifiedTime || '',
        lastTs: Number(r.last_ts || 0),
        requests: Number(r.requests || 0),
        inTok,
        outTok,
        cacheRead,
        thinkTok,
        totalTokens: inTok + outTok + cacheRead,
        costUsd: Math.round(Number(r.cost_usd || 0) * 10000) / 10000,
        avgTtftSec: cntTtft > 0 ? Math.round((Number(r.sum_ttft || 0) / cntTtft) * 100) / 100 : 0,
        weightedTps: computeWeightedTps(
          Number(r.sum_eff_out || 0),
          Number(r.sum_eff_sec || 0)
        ),
        cacheEfficiency: rawPrompt > 0 ? Math.round((cacheRead / rawPrompt) * 1000) / 10 : 0,
        breakCount: Number(r.break_count || 0),
        subagentCount: subagentCountMap.get(convId) || 0,
        models: String(r.models_csv || '')
          .split(',')
          .map((m) => m.trim())
          .filter(Boolean)
      };
    });

    const sessResponse: SessionsQueryResponse = {
      items,
      totalCount,
      page,
      pageSize,
      hasMore,
      sources
    };
    this.setCachedQuery(sessCacheKey, sessResponse);
    return sessResponse;
  }

  public exportOfflineSnapshots(
    outputDir: string,
    overview: GlobalAnalyticsOverview,
    accountsData: unknown,
    pricingData: unknown,
    sessionsData: SessionListItem[],
    opts?: { maxRequests?: number; chunkSize?: number }
  ): OfflineSnapshotManifest | null {
    const db = this.ensureOpen();
    if (!db) return null;

    const maxRequests = Math.max(1, opts?.maxRequests ?? 10_000);
    const chunkSize = Math.max(1, opts?.chunkSize ?? 500);
    const snapshotsDir = path.join(outputDir, 'snapshots');
    const chunksDir = path.join(snapshotsDir, 'chunks');
    fs.mkdirSync(chunksDir, { recursive: true });

    // Remove stale chunk files before writing fresh chunks
    try {
      for (const name of fs.readdirSync(chunksDir)) {
        if (name.endsWith('.js')) {
          fs.unlinkSync(path.join(chunksDir, name));
        }
      }
    } catch {}

    const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM requests').get() as
      | { cnt?: number }
      | undefined;
    const totalRequestsIndexed = Number(countRow?.cnt || 0);

    const rows = db
      .prepare('SELECT * FROM requests ORDER BY ts DESC, id DESC LIMIT ?')
      .all(maxRequests) as Array<Record<string, any>>;
    const items = (rows || []).map(mapRowToRequestItem);

    const chunks: OfflineSnapshotManifest['chunks'] = [];
    for (let i = 0; i < items.length; i += chunkSize) {
      const slice = items.slice(i, i + chunkSize);
      const chunkIdx = chunks.length;
      const fileName = `chunk-${String(chunkIdx).padStart(3, '0')}.js`;
      let minTs = Number.MAX_SAFE_INTEGER;
      let maxTs = 0;
      for (const item of slice) {
        if (item.ts > 0 && item.ts < minTs) minTs = item.ts;
        if (item.ts > maxTs) maxTs = item.ts;
      }
      if (minTs === Number.MAX_SAFE_INTEGER) minTs = 0;

      const chunkPayload = `window.__AURA_OFFLINE_CHUNK__ && window.__AURA_OFFLINE_CHUNK__(${chunkIdx}, ${JSON.stringify(slice)});\n`;
      fs.writeFileSync(path.join(chunksDir, fileName), chunkPayload, 'utf8');
      chunks.push({
        file: `snapshots/chunks/${fileName}`,
        index: chunkIdx,
        count: slice.length,
        minTs,
        maxTs
      });
    }

    const manifest: OfflineSnapshotManifest = {
      generatedAt: Math.floor(Date.now() / 1000),
      totalRequestsIndexed,
      exportedRequests: items.length,
      chunkSize,
      chunks
    };

    const overviewJs = [
      `window.__AURA_OFFLINE_OVERVIEW__ = ${JSON.stringify(overview)};`,
      `window.__AURA_OFFLINE_ACCOUNTS__ = ${JSON.stringify(accountsData)};`,
      `window.__AURA_OFFLINE_PRICING__ = ${JSON.stringify(pricingData)};`,
      `window.__AURA_OFFLINE_SESSIONS__ = ${JSON.stringify(sessionsData)};`
    ].join('\n');
    fs.writeFileSync(path.join(snapshotsDir, 'overview.js'), overviewJs, 'utf8');
    fs.writeFileSync(
      path.join(snapshotsDir, 'manifest.js'),
      `window.__AURA_OFFLINE_MANIFEST__ = ${JSON.stringify(manifest)};\n`,
      'utf8'
    );

    return manifest;
  }
}
