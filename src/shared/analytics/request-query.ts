import { canonicalizeTool } from '../catalog';
import { computeWeightedTps } from '../tps';
import type {
  RequestRecordItem,
  RequestsChartPoint,
  RequestsQueryParams,
  RequestsQuerySummary,
  RequestSortBy,
  RequestSortDir,
  RequestToolBadge
} from '../../types';

export const CHART_BUCKET_CANDIDATES = [60, 300, 900, 1800, 3600, 14400, 86400] as const;

export const VALID_REQUEST_SORT_BY = new Set<RequestSortBy>([
  'ts',
  'tot_dur',
  'ttft_sec',
  'cost_usd',
  'ctx_pct',
  'tps',
  'in_tok',
  'out_tok'
]);

export const VALID_CACHE_TIERS = new Set(['neutral', 'healthy', 'degraded', 'break', 'issues']);

export function parseOptionalInt(val: string | null | undefined): number | undefined {
  if (!val) return undefined;
  const n = Number(val);
  return Number.isFinite(n) ? Math.floor(n) : undefined;
}

export function parseOptionalFloat(val: string | null | undefined): number | undefined {
  if (!val) return undefined;
  const n = Number(val);
  return Number.isFinite(n) ? n : undefined;
}

export function parseOptionalStr(val: string | null | undefined): string | undefined {
  if (!val) return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function parseRequestsQueryParams(sp: URLSearchParams): RequestsQueryParams {
  const rawSortBy = parseOptionalStr(sp.get('sortBy')) as RequestSortBy | undefined;
  const sortBy = rawSortBy && VALID_REQUEST_SORT_BY.has(rawSortBy) ? rawSortBy : 'ts';
  const rawSortDir = parseOptionalStr(sp.get('sortDir'))?.toLowerCase();
  const sortDir: RequestSortDir = rawSortDir === 'asc' ? 'asc' : 'desc';
  const rawSource = parseOptionalStr(sp.get('source'));
  const source = rawSource && rawSource !== 'all' ? rawSource : undefined;
  const rawCacheTier = parseOptionalStr(sp.get('cacheTier'));
  const cacheTier =
    rawCacheTier && VALID_CACHE_TIERS.has(rawCacheTier)
      ? (rawCacheTier as RequestsQueryParams['cacheTier'])
      : undefined;

  return {
    startTs: parseOptionalInt(sp.get('startTs')),
    endTs: parseOptionalInt(sp.get('endTs')),
    modelId: parseOptionalStr(sp.get('modelId')),
    account: parseOptionalStr(sp.get('account')),
    projectKey: parseOptionalStr(sp.get('projectKey')),
    conversationId: parseOptionalStr(sp.get('conversationId')),
    source,
    cacheTier,
    minTtft: parseOptionalFloat(sp.get('minTtft')),
    minTotDur: parseOptionalFloat(sp.get('minTotDur')),
    search: parseOptionalStr(sp.get('search')),
    sortBy,
    sortDir,
    cursor: parseOptionalStr(sp.get('cursor')),
    page: parseOptionalInt(sp.get('page')),
    pageSize: parseOptionalInt(sp.get('pageSize'))
  };
}

export function normalizeCacheTier(raw: unknown): 'neutral' | 'healthy' | 'degraded' | 'break' {
  const s = String(raw || 'neutral');
  return s === 'healthy' || s === 'degraded' || s === 'break' ? s : 'neutral';
}

export function parseToolsJson(raw: unknown): RequestToolBadge[] {
  if (typeof raw !== 'string' || !raw || raw === '[]') return [];
  try {
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr) || arr.length === 0) return [];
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

export function mapRowToRequestItem(
  row: Record<string, unknown>,
  idFallback = 0
): RequestRecordItem {
  const convId = String(row.conversation_id || '');
  const cacheWrite = Number(row.cache_write || 0);
  return {
    id: Number(row.id ?? row.rowid ?? idFallback) || 0,
    requestId: String(row.request_id || ''),
    conversationId: convId,
    conversationTitle: String(row.conversation_title || convId.slice(0, 8)),
    parentConversationId: String(row.parent_conversation_id || ''),
    isSubagent: Number(row.is_subagent || 0) === 1,
    agentName: String(row.agent_name || ''),
    source: String(row.source || 'app'),
    projectKey: String(row.project_key || ''),
    projectName: String(row.project_name || row.project_key || ''),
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
    ...(cacheWrite > 0 ? { cacheWrite } : {}),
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
    tools: parseToolsJson(row.tools_json)
  };
}

export function pickChartBucketSec(minTs: number, maxTs: number, maxBuckets = 180): number {
  const effectiveMin = minTs > 0 && minTs < Number.MAX_SAFE_INTEGER ? minTs : maxTs;
  const span = Math.max(60, maxTs - effectiveMin);
  for (const candidate of CHART_BUCKET_CANDIDATES) {
    if (span / candidate <= maxBuckets) return candidate;
  }
  return CHART_BUCKET_CANDIDATES[CHART_BUCKET_CANDIDATES.length - 1];
}

export function buildRequestsSummaryFromAggRow(
  aggRow: Record<string, unknown> | null | undefined
): RequestsQuerySummary {
  const totalCount = Number(aggRow?.total_requests || 0);
  const sumIn = Number(aggRow?.sum_in || 0);
  const sumOut = Number(aggRow?.sum_out || 0);
  const sumCache = Number(aggRow?.sum_cache || 0);
  const cntTtft = Number(aggRow?.cnt_ttft || 0);
  const cntDur = Number(aggRow?.cnt_dur || 0);
  const prompt = sumIn + sumCache;
  return {
    totalRequests: totalCount,
    totalInputTok: sumIn,
    totalOutputTok: sumOut,
    totalCacheRead: sumCache,
    totalThinkTok: Number(aggRow?.sum_think || 0),
    totalTokens: sumIn + sumOut + sumCache,
    totalCostUsd: Math.round(Number(aggRow?.sum_cost || 0) * 10000) / 10000,
    avgTtftSec: cntTtft > 0 ? Math.round((Number(aggRow?.sum_ttft || 0) / cntTtft) * 100) / 100 : 0,
    avgTotDurSec: cntDur > 0 ? Math.round((Number(aggRow?.sum_dur || 0) / cntDur) * 100) / 100 : 0,
    weightedTps: computeWeightedTps(
      Number(aggRow?.sum_eff_out || 0),
      Number(aggRow?.sum_eff_sec || 0)
    ),
    cacheEfficiency: prompt > 0 ? Math.round((sumCache / prompt) * 1000) / 10 : 0,
    breakCount: Number(aggRow?.break_count || 0),
    degradedCount: Number(aggRow?.degraded_count || 0)
  };
}

export function mapChartBucketRow(row: Record<string, unknown>): RequestsChartPoint {
  const bIn = Number(row.sum_in || 0);
  const bCache = Number(row.sum_cache || 0);
  const bCntTtft = Number(row.cnt_ttft || 0);
  const bCntDur = Number(row.cnt_dur || 0);
  const prompt = bIn + bCache;
  return {
    bucketStartTs: Number(row.bucket_start || 0),
    requests: Number(row.requests || 0),
    tokens: Number(row.tokens || 0),
    costUsd: Math.round(Number(row.cost_usd || 0) * 10000) / 10000,
    avgTtftSec: bCntTtft > 0 ? Math.round((Number(row.sum_ttft || 0) / bCntTtft) * 100) / 100 : 0,
    avgTotDurSec: bCntDur > 0 ? Math.round((Number(row.sum_dur || 0) / bCntDur) * 100) / 100 : 0,
    weightedTps: computeWeightedTps(
      Number(row.sum_eff_out || 0),
      Number(row.sum_eff_sec || 0)
    ),
    cacheEfficiency: prompt > 0 ? Math.round((bCache / prompt) * 1000) / 10 : 0,
    breakCount: Number(row.break_count || 0)
  };
}

export function computeChartAndSummaryInMemory(items: RequestRecordItem[]): {
  summary: RequestsQuerySummary;
  chartSeries: RequestsChartPoint[];
} {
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

  for (const r of items) {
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

  const prompt = sumIn + sumCache;
  const summary: RequestsQuerySummary = {
    totalRequests: items.length,
    totalInputTok: sumIn,
    totalOutputTok: sumOut,
    totalCacheRead: sumCache,
    totalThinkTok: sumThink,
    totalTokens: sumIn + sumOut + sumCache,
    totalCostUsd: Math.round(sumCost * 10000) / 10000,
    avgTtftSec: cntTtft > 0 ? Math.round((sumTtft / cntTtft) * 100) / 100 : 0,
    avgTotDurSec: cntDur > 0 ? Math.round((sumDur / cntDur) * 100) / 100 : 0,
    weightedTps: computeWeightedTps(sumEffOut, sumEffSec),
    cacheEfficiency: prompt > 0 ? Math.round((sumCache / prompt) * 1000) / 10 : 0,
    breakCount,
    degradedCount
  };

  const chartSeries: RequestsChartPoint[] = [];
  if (items.length > 0 && maxTs > 0) {
    const bucketSec = pickChartBucketSec(minTs, maxTs);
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

    for (const r of items) {
      if (r.ts <= 0) continue;
      const bStart = Math.floor(r.ts / bucketSec) * bucketSec;
      let b = buckets.get(bStart);
      if (!b) {
        b = {
          requests: 0,
          tokens: 0,
          costUsd: 0,
          sumTtft: 0,
          cntTtft: 0,
          sumDur: 0,
          cntDur: 0,
          sumEffOut: 0,
          sumEffSec: 0,
          sumIn: 0,
          sumCache: 0,
          breakCount: 0
        };
        buckets.set(bStart, b);
      }
      b.requests++;
      b.tokens += r.inTok + r.outTok + r.cacheRead;
      b.costUsd += r.costUsd;
      if (r.ttftSec > 0) {
        b.sumTtft += r.ttftSec;
        b.cntTtft++;
      }
      if (r.outTok > 0 && r.totDur > 0) {
        b.sumDur += r.totDur;
        b.cntDur++;
      }
      b.sumEffOut += r.effOutTok;
      b.sumEffSec += r.effSec;
      b.sumIn += r.inTok;
      b.sumCache += r.cacheRead;
      if (r.isCacheBreak) b.breakCount++;
    }

    for (const [bucketStartTs, b] of Array.from(buckets.entries()).sort((a, c) => a[0] - c[0])) {
      const bPrompt = b.sumIn + b.sumCache;
      chartSeries.push({
        bucketStartTs,
        requests: b.requests,
        tokens: b.tokens,
        costUsd: Math.round(b.costUsd * 10000) / 10000,
        avgTtftSec: b.cntTtft > 0 ? Math.round((b.sumTtft / b.cntTtft) * 100) / 100 : 0,
        avgTotDurSec: b.cntDur > 0 ? Math.round((b.sumDur / b.cntDur) * 100) / 100 : 0,
        weightedTps: computeWeightedTps(b.sumEffOut, b.sumEffSec),
        cacheEfficiency: bPrompt > 0 ? Math.round((b.sumCache / bPrompt) * 1000) / 10 : 0,
        breakCount: b.breakCount
      });
    }
  }

  return { summary, chartSeries };
}

export function buildRequestsAggSelectSql(tableAlias = ''): string {
  const p = tableAlias ? `${tableAlias}.` : '';
  return `
    SELECT
      COUNT(*) AS total_requests,
      COALESCE(SUM(${p}in_tok), 0) AS sum_in,
      COALESCE(SUM(${p}out_tok), 0) AS sum_out,
      COALESCE(SUM(${p}cache_read), 0) AS sum_cache,
      COALESCE(SUM(${p}think_tok), 0) AS sum_think,
      COALESCE(SUM(${p}cost_usd), 0) AS sum_cost,
      COALESCE(SUM(CASE WHEN ${p}ttft_sec > 0 THEN ${p}ttft_sec ELSE 0 END), 0) AS sum_ttft,
      COALESCE(SUM(CASE WHEN ${p}ttft_sec > 0 THEN 1 ELSE 0 END), 0) AS cnt_ttft,
      COALESCE(SUM(CASE WHEN ${p}out_tok > 0 AND ${p}tot_dur > 0 THEN ${p}tot_dur ELSE 0 END), 0) AS sum_dur,
      COALESCE(SUM(CASE WHEN ${p}out_tok > 0 AND ${p}tot_dur > 0 THEN 1 ELSE 0 END), 0) AS cnt_dur,
      COALESCE(SUM(${p}eff_out_tok), 0) AS sum_eff_out,
      COALESCE(SUM(${p}eff_sec), 0) AS sum_eff_sec,
      COALESCE(SUM(CASE WHEN ${p}is_cache_break = 1 THEN 1 ELSE 0 END), 0) AS break_count,
      COALESCE(SUM(CASE WHEN ${p}cache_tier = 'degraded' THEN 1 ELSE 0 END), 0) AS degraded_count,
      COALESCE(MIN(CASE WHEN ${p}ts > 0 THEN ${p}ts END), 0) AS min_ts,
      COALESCE(MAX(${p}ts), 0) AS max_ts
  `;
}

export function buildRequestsBucketSelectSql(tableAlias = ''): string {
  const p = tableAlias ? `${tableAlias}.` : '';
  return `
    SELECT
      CAST(${p}ts / ? AS INTEGER) * ? AS bucket_start,
      COUNT(*) AS requests,
      COALESCE(SUM(${p}in_tok + ${p}out_tok + ${p}cache_read), 0) AS tokens,
      COALESCE(SUM(${p}cost_usd), 0) AS cost_usd,
      COALESCE(SUM(CASE WHEN ${p}ttft_sec > 0 THEN ${p}ttft_sec ELSE 0 END), 0) AS sum_ttft,
      COALESCE(SUM(CASE WHEN ${p}ttft_sec > 0 THEN 1 ELSE 0 END), 0) AS cnt_ttft,
      COALESCE(SUM(CASE WHEN ${p}out_tok > 0 AND ${p}tot_dur > 0 THEN ${p}tot_dur ELSE 0 END), 0) AS sum_dur,
      COALESCE(SUM(CASE WHEN ${p}out_tok > 0 AND ${p}tot_dur > 0 THEN 1 ELSE 0 END), 0) AS cnt_dur,
      COALESCE(SUM(${p}eff_out_tok), 0) AS sum_eff_out,
      COALESCE(SUM(${p}eff_sec), 0) AS sum_eff_sec,
      COALESCE(SUM(${p}in_tok), 0) AS sum_in,
      COALESCE(SUM(${p}cache_read), 0) AS sum_cache,
      COALESCE(SUM(CASE WHEN ${p}is_cache_break = 1 THEN 1 ELSE 0 END), 0) AS break_count
  `;
}
