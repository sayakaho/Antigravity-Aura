import { formatHarnessLabel } from '../shared/harness';
import { mergeGlobalOverviews } from '../shared/analytics/overview-merger';
import {
  buildRequestsAggSelectSql,
  buildRequestsBucketSelectSql,
  buildRequestsSummaryFromAggRow,
  mapChartBucketRow,
  pickChartBucketSec
} from '../shared/analytics/request-query';
import type {
  IngestCommitPayload,
  IngestHeartbeatPayload,
  IngestRequestRow,
  IngestRequestsPayload,
  IngestSessionRow,
  IngestSessionsPayload,
  IngestStatePayload
} from '../shared/cloud-protocol';
import type {
  GlobalAnalyticsOverview,
  RequestsChartPoint,
  RequestsFacetOptions,
  RequestsQuerySummary
} from '../types';
import {
  gunzipToText,
  gzipBytes,
  jsonResponse,
  readJsonBody,
  sanitizeKeyPart,
  type CloudEnv,
  type D1PreparedStatement
} from './env';

const SESSION_COLS = 24;
const SESSION_ROWS_PER_STMT = Math.floor(96 / SESSION_COLS); // 4 rows -> 96 bound params (<= 100 D1 limit)

const REQUEST_COLS = 35;
const REQUEST_ROWS_PER_STMT = Math.floor(96 / REQUEST_COLS); // 2 rows -> 70 bound params (<= 100 D1 limit)

const MAX_STATEMENTS_PER_BATCH = 50;

export function overviewR2Key(deviceId: string, source: string): string {
  return `overviews/${sanitizeKeyPart(deviceId)}/${sanitizeKeyPart(source)}.json.gz`;
}

export function mergedOverviewR2Key(source: string): string {
  return `overviews/_merged/${sanitizeKeyPart(source)}.json.gz`;
}

export function archiveR2Key(deviceId: string, monthKey: string): string {
  return `archives/${sanitizeKeyPart(deviceId)}/requests/${sanitizeKeyPart(monthKey)}.json.gz`;
}

async function execStatementsChunked(
  env: CloudEnv,
  stmts: D1PreparedStatement[]
): Promise<void> {
  for (let i = 0; i < stmts.length; i += MAX_STATEMENTS_PER_BATCH) {
    await env.DB.batch(stmts.slice(i, i + MAX_STATEMENTS_PER_BATCH));
  }
}

export async function handleIngestHeartbeat(request: Request, env: CloudEnv): Promise<Response> {
  const body = await readJsonBody<IngestHeartbeatPayload>(request);
  const deviceId = sanitizeKeyPart(body.deviceId || '');
  if (!deviceId || deviceId === 'default') {
    return jsonResponse({ ok: false, error: 'Missing deviceId' }, 400);
  }
  const nowSec = Math.floor(Date.now() / 1000);

  await env.DB.prepare(
    `
    INSERT INTO devices (
      device_id, device_name, platform, agent_version, harnesses_json,
      last_sync_at, total_requests, total_sessions, min_hot_ts, revision
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    ON CONFLICT(device_id) DO UPDATE SET
      device_name = excluded.device_name,
      platform = excluded.platform,
      agent_version = excluded.agent_version,
      harnesses_json = excluded.harnesses_json,
      last_sync_at = excluded.last_sync_at,
      total_requests = CASE WHEN excluded.total_requests > 0 THEN excluded.total_requests ELSE devices.total_requests END,
      total_sessions = CASE WHEN excluded.total_sessions > 0 THEN excluded.total_sessions ELSE devices.total_sessions END,
      min_hot_ts = CASE WHEN excluded.min_hot_ts > 0 THEN excluded.min_hot_ts ELSE devices.min_hot_ts END
    `
  )
    .bind(
      deviceId,
      String(body.deviceName || deviceId),
      String(body.platform || 'unknown'),
      String(body.agentVersion || '0.0.0'),
      JSON.stringify(Array.isArray(body.harnesses) ? body.harnesses : []),
      nowSec,
      Number(body.totalRequests || 0),
      Number(body.totalSessions || 0),
      Number(body.minHotTs || 0)
    )
    .run();

  const [latestRow, deviceRow, archives] = await Promise.all([
    env.DB.prepare(`SELECT ts AS max_ts FROM requests ORDER BY ts DESC LIMIT 1`).first<{
      max_ts: number;
    }>(),
    env.DB.prepare(`SELECT min_hot_ts, total_requests FROM devices WHERE device_id = ?`)
      .bind(deviceId)
      .first<{ min_hot_ts: number; total_requests: number }>(),
    env.DB.prepare(
      `SELECT month_key, request_count, max_ts, updated_at FROM archive_manifests WHERE device_id = ?`
    )
      .bind(deviceId)
      .all<{ month_key: string; request_count: number; max_ts: number; updated_at: number }>()
  ]);

  return jsonResponse({
    ok: true,
    data: {
      deviceId,
      serverTime: nowSec,
      hotRequestsCount: Number(deviceRow?.total_requests || 0),
      hotMaxTs: Number(latestRow?.max_ts || 0),
      hotMinTs: Number(deviceRow?.min_hot_ts || 0),
      archives: archives.results || []
    }
  });
}

export async function handleIngestSessions(request: Request, env: CloudEnv): Promise<Response> {
  const body = await readJsonBody<IngestSessionsPayload>(request);
  const deviceId = sanitizeKeyPart(body.deviceId || '');
  const rows: IngestSessionRow[] = Array.isArray(body.sessions) ? body.sessions : [];
  if (!deviceId || deviceId === 'default') {
    return jsonResponse({ ok: false, error: 'Missing deviceId' }, 400);
  }
  if (rows.length === 0) {
    return jsonResponse({ ok: true, data: { upserted: 0 } });
  }

  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += SESSION_ROWS_PER_STMT) {
    const chunk = rows.slice(i, i + SESSION_ROWS_PER_STMT);
    const placeholders = chunk
      .map(() => `(${Array(SESSION_COLS).fill('?').join(',')})`)
      .join(',');
    const params: unknown[] = [];
    for (const s of chunk) {
      params.push(
        deviceId,
        String(s.conversationId || ''),
        String(s.source || 'app'),
        String(s.title || ''),
        String(s.parentConversationId || ''),
        s.isSubagent ? 1 : 0,
        String(s.agentName || ''),
        String(s.projectKey || ''),
        String(s.projectName || ''),
        String(s.lastModifiedTime || ''),
        Number(s.lastTs || 0),
        Number(s.requests || 0),
        Number(s.inTok || 0),
        Number(s.outTok || 0),
        Number(s.cacheRead || 0),
        Number(s.cacheWrite || 0),
        Number(s.thinkTok || 0),
        Number(s.costUsd || 0),
        Number(s.avgTtftSec || 0),
        Number(s.weightedTps || 0),
        Number(s.cacheEfficiency || 0),
        Number(s.breakCount || 0),
        Number(s.subagentCount || 0),
        String(s.modelsCsv || '')
      );
    }
    stmts.push(
      env.DB.prepare(
        `
        INSERT INTO sessions (
          device_id, conversation_id, source, title, parent_conversation_id,
          is_subagent, agent_name, project_key, project_name, last_modified_time,
          last_ts, requests, in_tok, out_tok, cache_read, cache_write, think_tok,
          cost_usd, avg_ttft_sec, weighted_tps, cache_efficiency, break_count,
          subagent_count, models_csv
        ) VALUES ${placeholders}
        ON CONFLICT(device_id, conversation_id) DO UPDATE SET
          source = excluded.source,
          title = excluded.title,
          parent_conversation_id = excluded.parent_conversation_id,
          is_subagent = excluded.is_subagent,
          agent_name = excluded.agent_name,
          project_key = excluded.project_key,
          project_name = excluded.project_name,
          last_modified_time = excluded.last_modified_time,
          last_ts = excluded.last_ts,
          requests = excluded.requests,
          in_tok = excluded.in_tok,
          out_tok = excluded.out_tok,
          cache_read = excluded.cache_read,
          cache_write = excluded.cache_write,
          think_tok = excluded.think_tok,
          cost_usd = excluded.cost_usd,
          avg_ttft_sec = excluded.avg_ttft_sec,
          weighted_tps = excluded.weighted_tps,
          cache_efficiency = excluded.cache_efficiency,
          break_count = excluded.break_count,
          subagent_count = excluded.subagent_count,
          models_csv = excluded.models_csv
        `
      ).bind(...params)
    );
  }

  await execStatementsChunked(env, stmts);
  return jsonResponse({ ok: true, data: { upserted: rows.length } });
}

export async function handleIngestRequests(request: Request, env: CloudEnv): Promise<Response> {
  const body = await readJsonBody<IngestRequestsPayload>(request);
  const deviceId = sanitizeKeyPart(body.deviceId || '');
  const rows: IngestRequestRow[] = Array.isArray(body.requests) ? body.requests : [];
  if (!deviceId || deviceId === 'default') {
    return jsonResponse({ ok: false, error: 'Missing deviceId' }, 400);
  }
  if (rows.length === 0) {
    return jsonResponse({ ok: true, data: { upserted: 0 } });
  }

  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += REQUEST_ROWS_PER_STMT) {
    const chunk = rows.slice(i, i + REQUEST_ROWS_PER_STMT);
    const placeholders = chunk
      .map(() => `(${Array(REQUEST_COLS).fill('?').join(',')})`)
      .join(',');
    const params: unknown[] = [];
    for (const r of chunk) {
      params.push(
        deviceId,
        String(r.conversationId || ''),
        Number(r.genSeq || 0),
        String(r.requestId || ''),
        String(r.source || 'app'),
        String(r.projectKey || ''),
        Number(r.stepIdx || 0),
        Number(r.userTurnIdx || 0),
        Number(r.ts || 0),
        String(r.dateKey || ''),
        String(r.hourKey || ''),
        String(r.account || ''),
        String(r.modelId || ''),
        String(r.modelName || ''),
        Number(r.inTok || 0),
        Number(r.outTok || 0),
        Number(r.cacheRead || 0),
        Number(r.cacheWrite || 0),
        Number(r.thinkTok || 0),
        Number(r.respTok || 0),
        Number(r.ctx || 0),
        Number(r.ctxLimit || 0),
        Number(r.ctxPct || 0),
        Number(r.ttftSec || 0),
        Number(r.streamSec || 0),
        Number(r.totDur || 0),
        Number(r.tps || 0),
        Number(r.effOutTok || 0),
        Number(r.effSec || 0),
        Number(r.costUsd || 0),
        r.cacheHitPct === null || r.cacheHitPct === undefined ? null : Number(r.cacheHitPct),
        String(r.cacheTier || 'neutral'),
        r.isCacheBreak ? 1 : 0,
        Number(r.toolCount || 0),
        String(r.toolsJson || '[]')
      );
    }
    stmts.push(
      env.DB.prepare(
        `
        INSERT INTO requests (
          device_id, conversation_id, gen_seq, request_id, source, project_key,
          step_idx, user_turn_idx, ts, date_key, hour_key, account, model_id, model_name,
          in_tok, out_tok, cache_read, cache_write, think_tok, resp_tok,
          ctx, ctx_limit, ctx_pct, ttft_sec, stream_sec, tot_dur, tps,
          eff_out_tok, eff_sec, cost_usd, cache_hit_pct, cache_tier,
          is_cache_break, tool_count, tools_json
        ) VALUES ${placeholders}
        ON CONFLICT(device_id, conversation_id, gen_seq) DO UPDATE SET
          request_id = excluded.request_id,
          source = excluded.source,
          project_key = excluded.project_key,
          step_idx = excluded.step_idx,
          user_turn_idx = excluded.user_turn_idx,
          ts = excluded.ts,
          date_key = excluded.date_key,
          hour_key = excluded.hour_key,
          account = excluded.account,
          model_id = excluded.model_id,
          model_name = excluded.model_name,
          in_tok = excluded.in_tok,
          out_tok = excluded.out_tok,
          cache_read = excluded.cache_read,
          cache_write = excluded.cache_write,
          think_tok = excluded.think_tok,
          resp_tok = excluded.resp_tok,
          ctx = excluded.ctx,
          ctx_limit = excluded.ctx_limit,
          ctx_pct = excluded.ctx_pct,
          ttft_sec = excluded.ttft_sec,
          stream_sec = excluded.stream_sec,
          tot_dur = excluded.tot_dur,
          tps = excluded.tps,
          eff_out_tok = excluded.eff_out_tok,
          eff_sec = excluded.eff_sec,
          cost_usd = excluded.cost_usd,
          cache_hit_pct = excluded.cache_hit_pct,
          cache_tier = excluded.cache_tier,
          is_cache_break = excluded.is_cache_break,
          tool_count = excluded.tool_count,
          tools_json = excluded.tools_json
        `
      ).bind(...params)
    );
  }

  await execStatementsChunked(env, stmts);
  return jsonResponse({ ok: true, data: { upserted: rows.length } });
}

export async function handleIngestOverview(request: Request, env: CloudEnv): Promise<Response> {
  const url = new URL(request.url);
  const deviceId = sanitizeKeyPart(url.searchParams.get('deviceId') || '');
  const source = sanitizeKeyPart(url.searchParams.get('source') || 'all');
  if (!deviceId || deviceId === 'default') {
    return jsonResponse({ ok: false, error: 'Missing deviceId' }, 400);
  }

  const rawBuf = new Uint8Array(await request.arrayBuffer());
  if (rawBuf.byteLength === 0) {
    return jsonResponse({ ok: false, error: 'Empty overview payload' }, 400);
  }
  const isAlreadyGzip = rawBuf.length >= 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b;
  const gzBytes = isAlreadyGzip ? rawBuf : await gzipBytes(rawBuf);

  const key = overviewR2Key(deviceId, source);
  await env.BUCKET.put(key, gzBytes, {
    httpMetadata: {
      contentType: 'application/json; charset=utf-8',
      contentEncoding: 'gzip'
    }
  });

  return jsonResponse({
    ok: true,
    data: { key, bytes: gzBytes.byteLength }
  });
}

export async function handleIngestArchive(request: Request, env: CloudEnv): Promise<Response> {
  const url = new URL(request.url);
  const deviceId = sanitizeKeyPart(url.searchParams.get('deviceId') || '');
  const monthKey = sanitizeKeyPart(url.searchParams.get('monthKey') || '');
  const requestCount = Math.max(0, Number(url.searchParams.get('count') || 0));
  const minTs = Math.max(0, Number(url.searchParams.get('minTs') || 0));
  const maxTs = Math.max(0, Number(url.searchParams.get('maxTs') || 0));
  if (!deviceId || deviceId === 'default' || !/^\d{4}-\d{2}$/.test(monthKey)) {
    return jsonResponse({ ok: false, error: 'Valid deviceId and monthKey (YYYY-MM) are required' }, 400);
  }

  const rawBuf = new Uint8Array(await request.arrayBuffer());
  if (rawBuf.byteLength === 0) {
    return jsonResponse({ ok: false, error: 'Empty archive payload' }, 400);
  }
  const isAlreadyGzip = rawBuf.length >= 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b;
  const gzBytes = isAlreadyGzip ? rawBuf : await gzipBytes(rawBuf);

  const key = archiveR2Key(deviceId, monthKey);
  await env.BUCKET.put(key, gzBytes, {
    httpMetadata: {
      contentType: 'application/json; charset=utf-8',
      contentEncoding: 'gzip'
    }
  });

  const nowSec = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    `
    INSERT INTO archive_manifests (
      device_id, month_key, r2_key, request_count, min_ts, max_ts, byte_size, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(device_id, month_key) DO UPDATE SET
      r2_key = excluded.r2_key,
      request_count = excluded.request_count,
      min_ts = excluded.min_ts,
      max_ts = excluded.max_ts,
      byte_size = excluded.byte_size,
      updated_at = excluded.updated_at
    `
  )
    .bind(deviceId, monthKey, key, requestCount, minTs, maxTs, gzBytes.byteLength, nowSec)
    .run();

  return jsonResponse({
    ok: true,
    data: { key, monthKey, requestCount, bytes: gzBytes.byteLength }
  });
}

export async function handleIngestState(request: Request, env: CloudEnv): Promise<Response> {
  const body = await readJsonBody<IngestStatePayload>(request);
  const deviceId = sanitizeKeyPart(body.deviceId || '');
  if (!deviceId || deviceId === 'default') {
    return jsonResponse({ ok: false, error: 'Missing deviceId' }, 400);
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const stmts: D1PreparedStatement[] = [];

  if (body.accounts) {
    stmts.push(
      env.DB.prepare(
        `INSERT OR REPLACE INTO kv_state (key, value_json, updated_at) VALUES (?, ?, ?)`
      ).bind(`state:accounts:${deviceId}`, JSON.stringify(body.accounts), nowSec)
    );
  }
  if (body.quotaLive) {
    stmts.push(
      env.DB.prepare(
        `INSERT OR REPLACE INTO kv_state (key, value_json, updated_at) VALUES (?, ?, ?)`
      ).bind(`state:quota:${deviceId}`, JSON.stringify(body.quotaLive), nowSec)
    );
  }
  if (body.pricing) {
    stmts.push(
      env.DB.prepare(
        `INSERT OR REPLACE INTO kv_state (key, value_json, updated_at) VALUES (?, ?, ?)`
      ).bind('state:pricing', JSON.stringify(body.pricing), nowSec)
    );
  }

  if (stmts.length > 0) {
    await env.DB.batch(stmts);
  }
  return jsonResponse({ ok: true, data: { updated: stmts.length } });
}

function buildFacetsFromOverview(overview: GlobalAnalyticsOverview): RequestsFacetOptions {
  return {
    models: (overview.modelDistribution || []).map((m) => ({
      modelId: m.modelId,
      modelName: m.modelName,
      count: m.requests
    })),
    accounts: (overview.accountDistribution || []).map((a) => ({
      account: a.account,
      count: a.requests
    })),
    projects: (overview.projects || []).map((p) => ({
      projectKey: p.projectKey,
      projectName: p.name,
      count: p.requests
    })),
    sources: (overview.sources || []).map((s) => ({
      source: s.source,
      label: s.label || formatHarnessLabel(s.source),
      count: s.requests
    }))
  };
}

async function computeDefaultRequestsMeta(env: CloudEnv): Promise<{
  totalCount: number;
  summary: RequestsQuerySummary;
  chartSeries: RequestsChartPoint[];
}> {
  const aggRow = await env.DB.prepare(`${buildRequestsAggSelectSql()} FROM requests`).first<
    Record<string, unknown>
  >();

  const summary = buildRequestsSummaryFromAggRow(aggRow);
  const totalCount = summary.totalRequests;
  const minTs = Number(aggRow?.min_ts || 0);
  const maxTs = Number(aggRow?.max_ts || 0);

  let chartSeries: RequestsChartPoint[] = [];
  if (totalCount > 0 && maxTs > 0) {
    const bucketSec = pickChartBucketSec(minTs, maxTs);
    const bucketRes = await env.DB.prepare(
      `${buildRequestsBucketSelectSql()}
       FROM requests
       WHERE ts > 0
       GROUP BY bucket_start
       ORDER BY bucket_start ASC
       LIMIT 200`
    )
      .bind(bucketSec, bucketSec)
      .all<Record<string, unknown>>();

    chartSeries = (bucketRes.results || []).map(mapChartBucketRow);
  }

  return { totalCount, summary, chartSeries };
}

export async function handleIngestCommit(request: Request, env: CloudEnv): Promise<Response> {
  const body = await readJsonBody<IngestCommitPayload>(request);
  const deviceId = sanitizeKeyPart(body.deviceId || '');
  if (!deviceId || deviceId === 'default') {
    return jsonResponse({ ok: false, error: 'Missing deviceId' }, 400);
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof body.pruneBeforeTs === 'number' && body.pruneBeforeTs > 0) {
    await env.DB.prepare(`DELETE FROM requests WHERE device_id = ? AND ts > 0 AND ts < ?`)
      .bind(deviceId, Math.floor(body.pruneBeforeTs))
      .run();
  }

  const devicesRes = await env.DB.prepare(`SELECT device_id FROM devices`).all<{ device_id: string }>();
  const deviceIds = (devicesRes.results || []).map((r) => r.device_id);
  const sourceSet = new Set<string>(['all', ...(Array.isArray(body.sources) ? body.sources : [])]);

  let mergedAllOverview: GlobalAnalyticsOverview | null = null;
  for (const src of sourceSet) {
    const cleanSrc = sanitizeKeyPart(src);
    if (deviceIds.length === 1) {
      const obj = await env.BUCKET.get(overviewR2Key(deviceIds[0], cleanSrc));
      if (obj) {
        const raw = new Uint8Array(await obj.arrayBuffer());
        await env.BUCKET.put(mergedOverviewR2Key(cleanSrc), raw, {
          httpMetadata: {
            contentType: 'application/json; charset=utf-8',
            contentEncoding: 'gzip'
          }
        });
        if (cleanSrc === 'all') {
          try {
            mergedAllOverview = JSON.parse(await gunzipToText(raw)) as GlobalAnalyticsOverview;
          } catch {}
        }
      }
      continue;
    }

    const parts: GlobalAnalyticsOverview[] = [];
    await Promise.all(
      deviceIds.map(async (did) => {
        const obj = await env.BUCKET.get(overviewR2Key(did, cleanSrc));
        if (!obj) return;
        try {
          const text = await gunzipToText(await obj.arrayBuffer());
          parts.push(JSON.parse(text) as GlobalAnalyticsOverview);
        } catch {}
      })
    );
    if (parts.length > 0) {
      const merged = mergeGlobalOverviews(parts);
      if (cleanSrc === 'all') mergedAllOverview = merged;
      const gz = await gzipBytes(JSON.stringify(merged));
      await env.BUCKET.put(mergedOverviewR2Key(cleanSrc), gz, {
        httpMetadata: {
          contentType: 'application/json; charset=utf-8',
          contentEncoding: 'gzip'
        }
      });
    }
  }

  const [revRow, defaultRequestsMeta] = await Promise.all([
    env.DB.prepare(`SELECT value_json FROM kv_state WHERE key = 'meta:revision'`).first<{
      value_json: string;
    }>(),
    computeDefaultRequestsMeta(env)
  ]);
  const nextRevision = (revRow ? Number(JSON.parse(revRow.value_json) || 1) : 1) + 1;

  const commitStmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE devices
       SET last_sync_at = ?, total_requests = ?, total_sessions = ?, min_hot_ts = ?, revision = ?
       WHERE device_id = ?`
    ).bind(
      nowSec,
      Number(body.totalRequests || 0),
      Number(body.totalSessions || 0),
      Number(body.minHotTs || 0),
      nextRevision,
      deviceId
    ),
    env.DB.prepare(
      `INSERT OR REPLACE INTO kv_state (key, value_json, updated_at) VALUES ('meta:revision', ?, ?)`
    ).bind(JSON.stringify(nextRevision), nowSec),
    env.DB.prepare(
      `INSERT OR REPLACE INTO kv_state (key, value_json, updated_at) VALUES ('requests:default_meta', ?, ?)`
    ).bind(JSON.stringify(defaultRequestsMeta), nowSec)
  ];

  if (mergedAllOverview) {
    commitStmts.push(
      env.DB.prepare(
        `INSERT OR REPLACE INTO kv_state (key, value_json, updated_at) VALUES ('facets:global', ?, ?)`
      ).bind(JSON.stringify(buildFacetsFromOverview(mergedAllOverview)), nowSec)
    );
  }

  await env.DB.batch(commitStmts);

  return jsonResponse({
    ok: true,
    data: {
      deviceId,
      revision: nextRevision,
      mergedSources: Array.from(sourceSet)
    }
  });
}
