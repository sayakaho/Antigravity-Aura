import { canonicalizeTool } from '../shared/catalog';
import { formatHarnessLabel } from '../shared/harness';
import { computeWeightedTps } from '../shared/tps';
import { createEmptyOverview } from '../shared/analytics/overview-merger';
import {
  buildRequestsAggSelectSql,
  buildRequestsBucketSelectSql,
  buildRequestsSummaryFromAggRow,
  computeChartAndSummaryInMemory,
  mapChartBucketRow,
  mapRowToRequestItem,
  parseOptionalInt,
  parseOptionalStr,
  parseRequestsQueryParams,
  pickChartBucketSec,
  VALID_REQUEST_SORT_BY
} from '../shared/analytics/request-query';
import type { CloudAccountsSnapshot, CloudDeviceInfo } from '../shared/cloud-protocol';
import type {
  GlobalAnalyticsOverview,
  HarnessDescriptor,
  LiveQuotaSourceSnapshot,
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
  SessionsQueryResponse
} from '../types';
import {
  gunzipToText,
  jsonResponse,
  sanitizeKeyPart,
  type CloudEnv,
  type ViewAuthResult
} from './env';
import { mergedOverviewR2Key, overviewR2Key } from './ingest';

export async function listDevices(env: CloudEnv): Promise<CloudDeviceInfo[]> {
  const res = await env.DB.prepare(
    `SELECT device_id, device_name, platform, agent_version, harnesses_json,
            last_sync_at, total_requests, total_sessions, min_hot_ts, revision
     FROM devices
     ORDER BY last_sync_at DESC`
  ).all<Record<string, unknown>>();

  return (res.results || []).map((r) => {
    let harnesses: HarnessDescriptor[] = [];
    try {
      const parsed = JSON.parse(String(r.harnesses_json || '[]'));
      if (Array.isArray(parsed)) harnesses = parsed;
    } catch {}
    return {
      deviceId: String(r.device_id || ''),
      deviceName: String(r.device_name || r.device_id || ''),
      platform: String(r.platform || 'unknown'),
      agentVersion: String(r.agent_version || ''),
      harnesses,
      lastSyncAt: Number(r.last_sync_at || 0),
      totalRequests: Number(r.total_requests || 0),
      totalSessions: Number(r.total_sessions || 0),
      minHotTs: Number(r.min_hot_ts || 0),
      revision: Number(r.revision || 1)
    };
  });
}

function mergeHarnesses(devices: CloudDeviceInfo[]): HarnessDescriptor[] {
  const map = new Map<string, HarnessDescriptor>();
  for (const dev of devices) {
    for (const h of dev.harnesses || []) {
      const existing = map.get(h.id);
      if (!existing) {
        map.set(h.id, { ...h });
      } else {
        existing.available = Boolean(existing.available || h.available);
      }
    }
  }
  return Array.from(map.values());
}

export async function handleGetStatus(
  env: CloudEnv,
  auth: ViewAuthResult
): Promise<Response> {
  const deployment = env.DEPLOYMENT || 'cloudflare';
  if (!auth.authenticated) {
    return jsonResponse({
      connected: false,
      standalone: true,
      cloud: true,
      deployment,
      authRequired: true,
      authenticated: false,
      authMethod: auth.authMethod,
      targetCount: 0,
      cdpPort: null,
      patchVersion: deployment === 'self-hosted' ? 'hub' : 'cloud',
      cssLength: 0,
      preset: 'claude',
      modules: {},
      metrics: null,
      analyticsRevision: 0,
      harnesses: [],
      devices: []
    });
  }

  const [revRow, devices] = await Promise.all([
    env.DB.prepare(`SELECT value_json FROM kv_state WHERE key = 'meta:revision'`).first<{
      value_json: string;
    }>(),
    listDevices(env)
  ]);

  const revision = revRow ? Number(JSON.parse(revRow.value_json) || 1) : 1;
  return jsonResponse({
    connected: true,
    standalone: true,
    cloud: true,
    deployment,
    authRequired: auth.authRequired,
    authenticated: true,
    authMethod: auth.authMethod,
    userEmail: auth.userEmail,
    targetCount: devices.length,
    cdpPort: null,
    patchVersion: deployment === 'self-hosted' ? 'hub-1.0' : 'cloud-1.0',
    cssLength: 0,
    preset: 'claude',
    modules: {},
    metrics: null,
    activeCascadeId: '',
    analyticsRevision: revision,
    harnesses: mergeHarnesses(devices),
    devices
  });
}

export async function handleGetDevices(env: CloudEnv): Promise<Response> {
  const devices = await listDevices(env);
  return jsonResponse({ ok: true, data: devices });
}

export async function handleGetHarnesses(env: CloudEnv): Promise<Response> {
  const devices = await listDevices(env);
  return jsonResponse({ ok: true, data: mergeHarnesses(devices) });
}

export async function handleGetOverview(request: Request, env: CloudEnv): Promise<Response> {
  const url = new URL(request.url);
  const rawSource = parseOptionalStr(url.searchParams.get('source'));
  const source = rawSource && rawSource !== 'all' ? sanitizeKeyPart(rawSource) : 'all';
  const rawDevice = parseOptionalStr(url.searchParams.get('device'));
  const device = rawDevice && rawDevice !== 'all' ? sanitizeKeyPart(rawDevice) : null;

  // 0 D1 row reads: serve pre-rendered overview JSON directly from R2.
  const key = device ? overviewR2Key(device, source) : mergedOverviewR2Key(source);
  const obj = await env.BUCKET.get(key);
  if (!obj) {
    return jsonResponse({ ok: true, data: createEmptyOverview() });
  }

  const text = await gunzipToText(await obj.arrayBuffer());
  const data = JSON.parse(text) as GlobalAnalyticsOverview;
  return jsonResponse({ ok: true, data }, 200, {
    ETag: obj.etag
  });
}

function parseCloudRequestsParams(url: URL): RequestsQueryParams & { device?: string } {
  const base = parseRequestsQueryParams(url.searchParams);
  const rawDevice = parseOptionalStr(url.searchParams.get('device'));
  const device = rawDevice && rawDevice !== 'all' ? sanitizeKeyPart(rawDevice) : undefined;
  return { ...base, device };
}

function matchesArchiveFilter(
  r: RequestRecordItem,
  params: RequestsQueryParams & { device?: string }
): boolean {
  if (params.startTs && r.ts < params.startTs) return false;
  if (params.endTs && r.ts > params.endTs) return false;
  if (params.modelId && params.modelId !== 'all' && r.modelId !== params.modelId) return false;
  if (params.account && params.account !== 'all' && r.account !== params.account) return false;
  if (params.projectKey && params.projectKey !== 'all' && r.projectKey !== params.projectKey)
    return false;
  if (params.conversationId && r.conversationId !== params.conversationId) return false;
  if (params.source && params.source !== 'all' && r.source !== params.source) return false;
  if (params.cacheTier) {
    if (params.cacheTier === 'issues') {
      if (r.cacheTier !== 'degraded' && r.cacheTier !== 'break') return false;
    } else if (r.cacheTier !== params.cacheTier) {
      return false;
    }
  }
  if (params.minTtft && r.ttftSec < params.minTtft) return false;
  if (params.minTotDur && r.totDur < params.minTotDur) return false;
  if (params.search && params.search.trim()) {
    const q = params.search.trim().toLowerCase();
    const hay =
      `${r.conversationTitle} ${r.conversationId} ${r.projectName} ${r.modelName} ${r.account} ${(r.tools || []).map((t) => t.rawName).join(' ')}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

async function queryFromR2Archives(
  env: CloudEnv,
  params: RequestsQueryParams & { device?: string },
  cachedFacets: RequestsFacetOptions
): Promise<RequestsQueryResponse> {
  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (params.device) {
    clauses.push('device_id = ?');
    binds.push(params.device);
  }
  if (params.startTs) {
    clauses.push('max_ts >= ?');
    binds.push(params.startTs);
  }
  if (params.endTs) {
    clauses.push('min_ts <= ?');
    binds.push(params.endTs);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const manifestRes = await env.DB.prepare(
    `SELECT device_id, month_key, r2_key, min_ts, max_ts FROM archive_manifests ${where} ORDER BY month_key DESC LIMIT 12`
  )
    .bind(...binds)
    .all<{ device_id: string; month_key: string; r2_key: string; min_ts: number; max_ts: number }>();

  const manifests = manifestRes.results || [];
  const allRows: RequestRecordItem[] = [];
  const seen = new Set<string>();

  await Promise.all(
    manifests.map(async (m) => {
      const obj = await env.BUCKET.get(m.r2_key);
      if (!obj) return;
      try {
        const text = await gunzipToText(await obj.arrayBuffer());
        const arr = JSON.parse(text) as RequestRecordItem[];
        for (const item of arr) {
          if (!matchesArchiveFilter(item, params)) continue;
          const k = `${m.device_id}:${item.conversationId}:${item.genSeq}`;
          if (seen.has(k)) continue;
          seen.add(k);
          allRows.push(item);
        }
      } catch {}
    })
  );

  const sortBy = params.sortBy || 'ts';
  const dir = params.sortDir === 'asc' ? 1 : -1;
  const sortVal = (r: RequestRecordItem): number => {
    switch (sortBy) {
      case 'tot_dur':
        return r.totDur;
      case 'ttft_sec':
        return r.ttftSec;
      case 'cost_usd':
        return r.costUsd;
      case 'ctx_pct':
        return r.ctxPct;
      case 'tps':
        return r.tps;
      case 'in_tok':
        return r.inTok;
      case 'out_tok':
        return r.outTok;
      default:
        return r.ts;
    }
  };
  allRows.sort((a, b) => (sortVal(a) - sortVal(b)) * dir || (a.genSeq - b.genSeq) * dir);

  const pageSize = Math.min(200, Math.max(1, params.pageSize || 50));
  const page = Math.max(1, params.page || 1);
  const start = (page - 1) * pageSize;
  const pageItems = allRows.slice(start, start + pageSize);
  const { summary, chartSeries } = computeChartAndSummaryInMemory(allRows);

  return {
    items: pageItems,
    totalCount: allRows.length,
    page,
    pageSize,
    nextCursor: null,
    hasMore: start + pageItems.length < allRows.length,
    summary,
    chartSeries,
    facets: cachedFacets
  };
}

export async function handleQueryRequests(request: Request, env: CloudEnv): Promise<Response> {
  const url = new URL(request.url);
  const params = parseCloudRequestsParams(url);
  const pageSize = Math.min(200, Math.max(1, params.pageSize || 50));
  const page = Math.max(1, params.page || 1);

  const [facetsRow, devices] = await Promise.all([
    env.DB.prepare(`SELECT value_json FROM kv_state WHERE key = 'facets:global'`).first<{
      value_json: string;
    }>(),
    listDevices(env)
  ]);

  const cachedFacets: RequestsFacetOptions = facetsRow
    ? (JSON.parse(facetsRow.value_json) as RequestsFacetOptions)
    : { models: [], accounts: [], projects: [], sources: [] };

  const minHotTs = devices.reduce((acc, d) => {
    if (params.device && d.deviceId !== params.device) return acc;
    if (d.minHotTs > 0 && (acc === 0 || d.minHotTs < acc)) return d.minHotTs;
    return acc;
  }, 0);

  // Transparently route deep historical date filters to R2 compressed monthly archives.
  if (params.startTs && minHotTs > 0 && params.startTs < minHotTs) {
    const res = await queryFromR2Archives(env, params, cachedFacets);
    return jsonResponse({ ok: true, data: res });
  }

  const clauses: string[] = [];
  const binds: unknown[] = [];

  if (params.device) {
    clauses.push('r.device_id = ?');
    binds.push(params.device);
  }
  if (params.startTs && params.startTs > 0) {
    clauses.push('r.ts >= ?');
    binds.push(params.startTs);
  }
  if (params.endTs && params.endTs > 0) {
    clauses.push('r.ts <= ?');
    binds.push(params.endTs);
  }
  if (params.modelId && params.modelId !== 'all') {
    clauses.push('r.model_id = ?');
    binds.push(params.modelId);
  }
  if (params.account && params.account !== 'all') {
    clauses.push('r.account = ?');
    binds.push(params.account);
  }
  if (params.projectKey && params.projectKey !== 'all') {
    clauses.push('r.project_key = ?');
    binds.push(params.projectKey);
  }
  if (params.conversationId) {
    clauses.push('r.conversation_id = ?');
    binds.push(params.conversationId);
  }
  if (params.source && params.source !== 'all') {
    clauses.push('r.source = ?');
    binds.push(params.source);
  }
  if (params.cacheTier) {
    if (params.cacheTier === 'issues') {
      clauses.push("r.cache_tier IN ('degraded', 'break')");
    } else {
      clauses.push('r.cache_tier = ?');
      binds.push(params.cacheTier);
    }
  }
  if (params.minTtft && params.minTtft > 0) {
    clauses.push('r.ttft_sec >= ?');
    binds.push(params.minTtft);
  }
  if (params.minTotDur && params.minTotDur > 0) {
    clauses.push('r.tot_dur >= ?');
    binds.push(params.minTotDur);
  }
  if (params.search && params.search.trim()) {
    const q = `%${params.search.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    clauses.push(
      "(s.title LIKE ? ESCAPE '\\' OR r.conversation_id LIKE ? ESCAPE '\\' OR s.project_name LIKE ? ESCAPE '\\' OR r.model_name LIKE ? ESCAPE '\\' OR r.account LIKE ? ESCAPE '\\' OR r.tools_json LIKE ? ESCAPE '\\')"
    );
    binds.push(q, q, q, q, q, q);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const sortCol = params.sortBy && VALID_REQUEST_SORT_BY.has(params.sortBy) ? params.sortBy : 'ts';
  const sortDirSql = params.sortDir === 'asc' ? 'ASC' : 'DESC';

  // Keyset cursor support for default ts DESC browsing (scans only pageSize + 1 rows!)
  let cursorClause = '';
  const pageBinds = [...binds];
  if (params.cursor && sortCol === 'ts' && sortDirSql === 'DESC') {
    try {
      const parsed = JSON.parse(atob(params.cursor)) as { ts: number; d: string; c: string; g: number };
      if (Number.isFinite(parsed.ts)) {
        cursorClause =
          (whereSql ? ' AND ' : ' WHERE ') +
          '(r.ts < ? OR (r.ts = ? AND (r.device_id < ? OR (r.device_id = ? AND (r.conversation_id < ? OR (r.conversation_id = ? AND r.gen_seq < ?))))))';
        pageBinds.push(parsed.ts, parsed.ts, parsed.d, parsed.d, parsed.c, parsed.c, parsed.g);
      }
    } catch {}
  }

  const offset = cursorClause ? 0 : (page - 1) * pageSize;
  const pageSql = `
    SELECT r.rowid, r.*, s.title AS conversation_title, s.parent_conversation_id,
           s.is_subagent, s.agent_name, s.project_name
    FROM requests r
    LEFT JOIN sessions s ON s.device_id = r.device_id AND s.conversation_id = r.conversation_id
    ${whereSql}${cursorClause}
    ORDER BY r.${sortCol} ${sortDirSql}, r.device_id ${sortDirSql}, r.conversation_id ${sortDirSql}, r.gen_seq ${sortDirSql}
    LIMIT ? OFFSET ?
  `;

  const isUnfiltered = clauses.length === 0;
  if (isUnfiltered) {
    const [rowsRes, defaultMetaRow] = await Promise.all([
      env.DB.prepare(pageSql)
        .bind(...pageBinds, pageSize + 1, offset)
        .all<Record<string, unknown>>(),
      env.DB.prepare(`SELECT value_json FROM kv_state WHERE key = 'requests:default_meta'`).first<{
        value_json: string;
      }>()
    ]);

    if (defaultMetaRow?.value_json) {
      const cachedMeta = JSON.parse(defaultMetaRow.value_json) as {
        totalCount: number;
        summary: RequestsQuerySummary;
        chartSeries: RequestsChartPoint[];
      };
      const rawRows = rowsRes.results || [];
      const hasMore = rawRows.length > pageSize;
      const sliced = hasMore ? rawRows.slice(0, pageSize) : rawRows;
      const items = sliced.map((r, i) => mapRowToRequestItem(r, offset + i + 1));

      let nextCursor: string | null = null;
      if (hasMore && sortCol === 'ts' && sortDirSql === 'DESC' && sliced.length > 0) {
        const last = sliced[sliced.length - 1];
        nextCursor = btoa(
          JSON.stringify({
            ts: Number(last.ts || 0),
            d: String(last.device_id || ''),
            c: String(last.conversation_id || ''),
            g: Number(last.gen_seq || 0)
          })
        );
      }

      const response: RequestsQueryResponse = {
        items,
        totalCount: cachedMeta.totalCount,
        page,
        pageSize,
        nextCursor,
        hasMore,
        summary: cachedMeta.summary,
        chartSeries: cachedMeta.chartSeries,
        facets: cachedFacets
      };
      return jsonResponse({ ok: true, data: response });
    }
  }

  const aggSql = `
    ${buildRequestsAggSelectSql('r')}
    FROM requests r
    LEFT JOIN sessions s ON s.device_id = r.device_id AND s.conversation_id = r.conversation_id
    ${whereSql}
  `;

  const [rowsRes, aggRow] = await Promise.all([
    env.DB.prepare(pageSql)
      .bind(...pageBinds, pageSize + 1, offset)
      .all<Record<string, unknown>>(),
    env.DB.prepare(aggSql)
      .bind(...binds)
      .first<Record<string, unknown>>()
  ]);

  const rawRows = rowsRes.results || [];
  // If filtering by specific conversationId and hot D1 has 0 rows, fall back to R2 cold archives.
  if (rawRows.length === 0 && params.conversationId) {
    const archiveRes = await queryFromR2Archives(env, params, cachedFacets);
    return jsonResponse({ ok: true, data: archiveRes });
  }

  const hasMore = rawRows.length > pageSize;
  const sliced = hasMore ? rawRows.slice(0, pageSize) : rawRows;
  const items = sliced.map((r, i) => mapRowToRequestItem(r, offset + i + 1));

  let nextCursor: string | null = null;
  if (hasMore && sortCol === 'ts' && sortDirSql === 'DESC' && sliced.length > 0) {
    const last = sliced[sliced.length - 1];
    nextCursor = btoa(
      JSON.stringify({
        ts: Number(last.ts || 0),
        d: String(last.device_id || ''),
        c: String(last.conversation_id || ''),
        g: Number(last.gen_seq || 0)
      })
    );
  }

  const summary = buildRequestsSummaryFromAggRow(aggRow);
  const totalCount = summary.totalRequests;
  const minTs = Number(aggRow?.min_ts || 0);
  const maxTs = Number(aggRow?.max_ts || 0);

  let chartSeries: RequestsChartPoint[] = [];
  if (totalCount > 0 && maxTs > 0) {
    const bucketSec = pickChartBucketSec(minTs, maxTs);
    const bucketRes = await env.DB.prepare(
      `
      ${buildRequestsBucketSelectSql('r')}
      FROM requests r
      LEFT JOIN sessions s ON s.device_id = r.device_id AND s.conversation_id = r.conversation_id
      ${whereSql ? `${whereSql} AND r.ts > 0` : 'WHERE r.ts > 0'}
      GROUP BY bucket_start
      ORDER BY bucket_start ASC
      LIMIT 200
      `
    )
      .bind(bucketSec, bucketSec, ...binds)
      .all<Record<string, unknown>>();

    chartSeries = (bucketRes.results || []).map(mapChartBucketRow);
  }

  const response: RequestsQueryResponse = {
    items,
    totalCount,
    page,
    pageSize,
    nextCursor,
    hasMore,
    summary,
    chartSeries,
    facets: cachedFacets
  };
  return jsonResponse({ ok: true, data: response });
}

async function loadConversationRequests(
  env: CloudEnv,
  conversationId: string,
  device?: string
): Promise<RequestRecordItem[]> {
  const deviceClause = device ? 'AND r.device_id = ?' : '';
  const binds = device ? [conversationId, device] : [conversationId];
  const rowsRes = await env.DB.prepare(
    `
    SELECT r.rowid, r.*, s.title AS conversation_title, s.parent_conversation_id,
           s.is_subagent, s.agent_name, s.project_name
    FROM requests r
    LEFT JOIN sessions s ON s.device_id = r.device_id AND s.conversation_id = r.conversation_id
    WHERE r.conversation_id = ? ${deviceClause}
    ORDER BY r.gen_seq ASC
    `
  )
    .bind(...binds)
    .all<Record<string, unknown>>();

  const hot = (rowsRes.results || []).map((r, i) => mapRowToRequestItem(r, i + 1));
  if (hot.length > 0) return hot;

  // Fallback to R2 monthly archive using session's last_ts to target the exact month(s)
  const sessRow = await env.DB.prepare(
    `SELECT device_id, last_ts FROM sessions WHERE conversation_id = ? LIMIT 1`
  )
    .bind(conversationId)
    .first<{ device_id: string; last_ts: number }>();

  const manifestsRes = await env.DB.prepare(
    sessRow?.last_ts
      ? `SELECT r2_key FROM archive_manifests WHERE device_id = ? AND min_ts <= ? + 86400 AND max_ts >= ? - 2592000 ORDER BY month_key DESC LIMIT 3`
      : `SELECT r2_key FROM archive_manifests ORDER BY month_key DESC LIMIT 6`
  )
    .bind(...(sessRow?.last_ts ? [sessRow.device_id, sessRow.last_ts, sessRow.last_ts] : []))
    .all<{ r2_key: string }>();

  const out: RequestRecordItem[] = [];
  for (const m of manifestsRes.results || []) {
    const obj = await env.BUCKET.get(m.r2_key);
    if (!obj) continue;
    try {
      const arr = JSON.parse(await gunzipToText(await obj.arrayBuffer())) as RequestRecordItem[];
      for (const item of arr) {
        if (item.conversationId === conversationId) out.push(item);
      }
      if (out.length > 0) break;
    } catch {}
  }
  return out.sort((a, b) => a.genSeq - b.genSeq);
}

export async function handleGetRequestDetail(request: Request, env: CloudEnv): Promise<Response> {
  const url = new URL(request.url);
  const convId = parseOptionalStr(url.searchParams.get('conversationId')) || '';
  const genSeq = Number(url.searchParams.get('genSeq'));
  const rawDevice = parseOptionalStr(url.searchParams.get('device'));
  const device = rawDevice && rawDevice !== 'all' ? sanitizeKeyPart(rawDevice) : undefined;

  if (!convId || !Number.isInteger(genSeq) || genSeq < 0) {
    return jsonResponse({ ok: false, error: 'Valid conversationId and genSeq are required.' }, 400);
  }

  const ordered = await loadConversationRequests(env, convId, device);
  const idx = ordered.findIndex((r) => r.genSeq === genSeq);
  if (idx < 0) {
    return jsonResponse({ ok: false, error: 'Request not found.' }, 404);
  }

  const req = ordered[idx];
  const prev = idx > 0 ? ordered[idx - 1] : null;
  const turnSteps: RequestNeighborStep[] = ordered
    .filter((r) =>
      req.userTurnIdx > 0
        ? r.userTurnIdx === req.userTurnIdx
        : Math.abs(r.genSeq - req.genSeq) <= 4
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

  const reasons: string[] = [];
  if (req.isCacheBreak) {
    reasons.push(
      `Prompt cache hit dropped${prev?.cacheHitPct != null ? ` from ${prev.cacheHitPct}%` : ''} to ${req.cacheHitPct ?? 0}%.`
    );
  }
  if (prev && req.ctx < prev.ctx * 0.7) {
    reasons.push(`Context size contracted from ${prev.ctx} to ${req.ctx} tokens (compaction/reset).`);
  }
  if (reasons.length === 0) {
    reasons.push('Cloud telemetry record (raw local conversation protobufs are intentionally excluded for privacy).');
  }

  const detail: RequestDetailResponse = {
    request: req,
    contextBreakdown: null,
    prevContextBreakdown: null,
    contextDelta: [],
    cacheDiagnosis: {
      tier: req.cacheTier,
      isCacheBreak: req.isCacheBreak,
      prevCacheHitPct: prev ? prev.cacheHitPct : null,
      currCacheHitPct: req.cacheHitPct,
      prevCtx: prev ? prev.ctx : 0,
      currCtx: req.ctx,
      reasons
    },
    turnSteps,
    sessionStats: {
      totalRequests: ordered.length,
      totalCostUsd: Math.round(ordered.reduce((a, r) => a + r.costUsd, 0) * 10000) / 10000,
      totalTokens: ordered.reduce((a, r) => a + r.inTok + r.outTok + r.cacheRead, 0)
    }
  };
  return jsonResponse({ ok: true, data: detail });
}

export async function handleQuerySessions(request: Request, env: CloudEnv): Promise<Response> {
  const url = new URL(request.url);
  const search = parseOptionalStr(url.searchParams.get('search'));
  const projectKey = parseOptionalStr(url.searchParams.get('projectKey'));
  const rawSource = parseOptionalStr(url.searchParams.get('source'));
  const source = rawSource && rawSource !== 'all' ? rawSource : undefined;
  const rawDevice = parseOptionalStr(url.searchParams.get('device'));
  const device = rawDevice && rawDevice !== 'all' ? sanitizeKeyPart(rawDevice) : undefined;
  const includeSubagents =
    url.searchParams.get('includeSubagents') === '1' ||
    url.searchParams.get('includeSubagents') === 'true';
  const page = Math.max(1, parseOptionalInt(url.searchParams.get('page')) || 1);
  const pageSize = Math.min(100, Math.max(1, parseOptionalInt(url.searchParams.get('pageSize')) || 30));

  const clauses: string[] = [];
  const binds: unknown[] = [];

  if (!includeSubagents) {
    clauses.push('is_subagent = 0');
  }
  if (device) {
    clauses.push('device_id = ?');
    binds.push(device);
  }
  if (source) {
    clauses.push('source = ?');
    binds.push(source);
  }
  if (projectKey && projectKey !== 'all') {
    clauses.push('project_key = ?');
    binds.push(projectKey);
  }
  if (search) {
    const q = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    clauses.push("(title LIKE ? ESCAPE '\\' OR conversation_id LIKE ? ESCAPE '\\' OR project_name LIKE ? ESCAPE '\\')");
    binds.push(q, q, q);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const [countRow, rowsRes, sourcesRes] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) AS cnt FROM sessions ${whereSql}`)
      .bind(...binds)
      .first<{ cnt: number }>(),
    env.DB.prepare(
      `SELECT * FROM sessions ${whereSql} ORDER BY last_ts DESC LIMIT ? OFFSET ?`
    )
      .bind(...binds, pageSize + 1, (page - 1) * pageSize)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT source, COUNT(*) AS cnt FROM sessions ${includeSubagents ? '' : 'WHERE is_subagent = 0'} GROUP BY source ORDER BY cnt DESC`
    ).all<{ source: string; cnt: number }>()
  ]);

  const rawRows = rowsRes.results || [];
  const hasMore = rawRows.length > pageSize;
  const sliced = hasMore ? rawRows.slice(0, pageSize) : rawRows;

  const items: SessionListItem[] = sliced.map((r) => {
    const inTok = Number(r.in_tok || 0);
    const outTok = Number(r.out_tok || 0);
    const cacheRead = Number(r.cache_read || 0);
    return {
      conversationId: String(r.conversation_id || ''),
      title: String(r.title || String(r.conversation_id || '').slice(0, 8)),
      parentConversationId: String(r.parent_conversation_id || ''),
      isSubagent: Number(r.is_subagent || 0) === 1,
      agentName: String(r.agent_name || ''),
      source: String(r.source || 'app'),
      projectKey: String(r.project_key || ''),
      projectName: String(r.project_name || ''),
      lastModifiedTime: String(r.last_modified_time || ''),
      lastTs: Number(r.last_ts || 0),
      requests: Number(r.requests || 0),
      inTok,
      outTok,
      cacheRead,
      ...(Number(r.cache_write || 0) > 0 ? { cacheWrite: Number(r.cache_write) } : {}),
      thinkTok: Number(r.think_tok || 0),
      totalTokens: inTok + outTok + cacheRead,
      costUsd: Math.round(Number(r.cost_usd || 0) * 10000) / 10000,
      avgTtftSec: Number(r.avg_ttft_sec || 0),
      weightedTps: Number(r.weighted_tps || 0),
      cacheEfficiency: Number(r.cache_efficiency || 0),
      breakCount: Number(r.break_count || 0),
      subagentCount: Number(r.subagent_count || 0),
      models: String(r.models_csv || '')
        .split(',')
        .map((m) => m.trim())
        .filter(Boolean)
    };
  });

  const payload: SessionsQueryResponse = {
    items,
    totalCount: Number(countRow?.cnt || items.length),
    page,
    pageSize,
    hasMore,
    sources: (sourcesRes.results || []).map((s) => ({
      source: s.source,
      label: formatHarnessLabel(s.source),
      count: Number(s.cnt || 0)
    }))
  };
  return jsonResponse({ ok: true, data: payload });
}

export async function handleGetSessionDetails(request: Request, env: CloudEnv): Promise<Response> {
  const url = new URL(request.url);
  const convId = parseOptionalStr(url.searchParams.get('id')) || '';
  const rawDevice = parseOptionalStr(url.searchParams.get('device'));
  const device = rawDevice && rawDevice !== 'all' ? sanitizeKeyPart(rawDevice) : undefined;
  if (!convId) {
    return jsonResponse({ ok: false, error: 'No session id specified' }, 400);
  }

  const records = await loadConversationRequests(env, convId, device);
  if (records.length === 0) {
    return jsonResponse({ ok: false, error: 'No metrics found for this session' }, 404);
  }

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
  const toolCounts = new Map<string, number>();
  const modelMap = new Map<
    string,
    {
      modelId: string;
      modelName: string;
      inTok: number;
      outTok: number;
      cacheRead: number;
      thinkTok: number;
      requests: number;
      ttftSum: number;
      effOut: number;
      effSec: number;
    }
  >();

  const steps = records.map((r) => {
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
    for (const t of r.tools || []) {
      toolCounts.set(t.rawName, (toolCounts.get(t.rawName) || 0) + 1);
    }
    const m = modelMap.get(r.modelId) || {
      modelId: r.modelId,
      modelName: r.modelName,
      inTok: 0,
      outTok: 0,
      cacheRead: 0,
      thinkTok: 0,
      requests: 0,
      ttftSum: 0,
      effOut: 0,
      effSec: 0
    };
    m.inTok += r.inTok;
    m.outTok += r.outTok;
    m.cacheRead += r.cacheRead;
    m.thinkTok += r.thinkTok;
    m.requests++;
    m.ttftSum += r.ttftSec;
    m.effOut += r.effOutTok;
    m.effSec += r.effSec;
    modelMap.set(r.modelId, m);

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

  const totalTools = Array.from(toolCounts.values()).reduce((a, b) => a + b, 0);
  const prompt = inTok + cacheRead;
  const first = records[0];

  const data: SessionAnalyticsData = {
    cascadeId: convId,
    project: first.projectName
      ? {
          projectKey: first.projectKey,
          name: first.projectName,
          fullPath: '',
          displayPath: first.projectName,
          isWorkspace: true
        }
      : undefined,
    totalTokens: {
      input: inTok,
      output: outTok,
      cacheRead,
      thinking: thinkTok,
      total: inTok + outTok + cacheRead
    },
    totalRequests: steps.length,
    cacheEfficiency: prompt > 0 ? Math.round((cacheRead / prompt) * 1000) / 10 : 0,
    avgTtft: ttftCnt > 0 ? Math.round((ttftSum / ttftCnt) * 100) / 100 : 0,
    avgTokPerSec: computeWeightedTps(effOut, effSec),
    avgTurnLatency: durCnt > 0 ? Math.round((durSum / durCnt) * 100) / 100 : 0,
    models: Array.from(modelMap.values()).map((m) => ({
      modelId: m.modelId,
      modelName: m.modelName,
      totalTokens: m.inTok + m.outTok + m.cacheRead,
      inputTok: m.inTok,
      outTok: m.outTok,
      cacheRead: m.cacheRead,
      thinkTok: m.thinkTok,
      requests: m.requests,
      avgTps: computeWeightedTps(m.effOut, m.effSec),
      avgTtft: m.requests > 0 ? Math.round((m.ttftSum / m.requests) * 100) / 100 : 0
    })),
    tools: Array.from(toolCounts.entries())
      .map(([rawName, count]) => {
        const info = canonicalizeTool(rawName);
        return {
          rawName,
          name: info.name,
          category: info.category,
          color: info.color,
          count,
          percentage: totalTools > 0 ? Math.round((count / totalTools) * 1000) / 10 : 0
        };
      })
      .sort((a, b) => b.count - a.count),
    steps
  };

  return jsonResponse({ ok: true, data });
}

export async function handleGetAccounts(env: CloudEnv): Promise<Response> {
  const rows = await env.DB.prepare(
    `SELECT value_json FROM kv_state WHERE key LIKE 'state:accounts:%' ORDER BY updated_at DESC`
  ).all<{ value_json: string }>();

  const snapshots = (rows.results || [])
    .map((r) => {
      try {
        return JSON.parse(r.value_json) as CloudAccountsSnapshot;
      } catch {
        return null;
      }
    })
    .filter((s): s is CloudAccountsSnapshot => Boolean(s));

  if (snapshots.length === 0) {
    return jsonResponse({
      ok: true,
      data: {
        currentAccount: '',
        activeAccounts: { app: '', cli: '' },
        timeline: [],
        timelines: { app: [], cli: [] }
      }
    });
  }

  const latest = snapshots[0];
  return jsonResponse({ ok: true, data: latest });
}

export async function handleGetQuotaLive(env: CloudEnv): Promise<Response> {
  const rows = await env.DB.prepare(
    `SELECT value_json FROM kv_state WHERE key LIKE 'state:quota:%' ORDER BY updated_at DESC`
  ).all<{ value_json: string }>();

  const merged: LiveQuotaSourceSnapshot[] = [];
  for (const r of rows.results || []) {
    try {
      const arr = JSON.parse(r.value_json);
      if (Array.isArray(arr)) merged.push(...arr);
    } catch {}
  }
  return jsonResponse({ ok: true, data: merged });
}

export async function handleGetPricing(env: CloudEnv): Promise<Response> {
  const row = await env.DB.prepare(`SELECT value_json FROM kv_state WHERE key = 'state:pricing'`)
    .first<{ value_json: string }>();
  if (!row) {
    return jsonResponse({ ok: true, data: null });
  }
  return jsonResponse({ ok: true, data: JSON.parse(row.value_json) });
}
