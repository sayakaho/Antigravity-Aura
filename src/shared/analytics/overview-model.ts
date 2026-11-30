import { buildSessionOverviewSeries } from '../cache-health';
import {
  canonicalizeTool,
  canonicalModelName,
  computeStepCostUsd,
  getAccountColor,
  getModelColor,
  getModelPricingRates
} from '../catalog';
import { formatDateLabel, formatLocalDateKey } from '../format';
import { computeBucketTps, computeStepTps, computeWeightedTps } from '../tps';
import type {
  AccountDailyStat,
  AccountHourlyStat,
  AccountTokenStat,
  GlobalAnalyticsOverview,
  ModelDailyStat,
  SessionAnalyticsData,
  SubagentBreakdownSummary,
  SubagentStatItem
} from '../../types';
import {
  createTimeFilterContext,
  generateContinuousDateList,
  getComparisonWindow,
  type TimeFilterContext,
  type TimeRangeOption
} from './time-range';

export type OverviewScopeMode = 'follow' | 'all-time';
export type OverviewDeltaDirection = 'up' | 'down' | 'flat';
export type OverviewDeltaPolarity = 'positive' | 'negative' | 'neutral';

export interface OverviewTimelineBucket {
  key: string;
  label: string;
  color: string;
  tokens: number;
  requests: number;
  cost: number;
}

export interface OverviewKpiDelta {
  text: string;
  direction: OverviewDeltaDirection;
  polarity: OverviewDeltaPolarity;
  ariaLabel: string;
}

export interface OverviewKpiDeltas {
  comparisonLabel: string;
  tokens?: OverviewKpiDelta;
  cost?: OverviewKpiDelta;
  cacheEff?: OverviewKpiDelta;
  avgTps?: OverviewKpiDelta;
  avgTtft?: OverviewKpiDelta;
  requests?: OverviewKpiDelta;
}

export interface OverviewBarPoint {
  label: string;
  sublabel?: string;
  inTok: number;
  cacheRead: number;
  outTok: number;
  thinkTok: number;
  requests: number;
  cost?: number;
  models?: OverviewTimelineBucket[];
  accounts?: OverviewTimelineBucket[];
  tps?: number;
  ttft?: number;
  cacheHitPct?: number | null;
  isBreak?: boolean;
}

export interface OverviewModelSummary {
  modelId: string;
  modelName: string;
  totalTokens: number;
  inputTok: number;
  outTok: number;
  cacheRead: number;
  thinkTok: number;
  requests: number;
  avgTps: number;
  avgTtft: number;
  cost: number;
}

export interface OverviewSpeedSlot {
  label: string;
  models: Record<string, { modelName: string; tps: number }>;
}

export interface OverviewScatterSample {
  ttft: number;
  totDur: number;
  outTok: number;
  speed: number;
}

export interface OverviewToolSummary {
  rawName: string;
  name: string;
  category: string;
  color: string;
  count: number;
  percentage: number;
}

export interface OverviewSubagentSummary extends SubagentStatItem {}

export interface OverviewProjectSummary {
  projectKey: string;
  name: string;
  fullPath: string;
  displayPath: string;
  badgeText?: string;
  isWorkspace: boolean;
  totalTokens: number;
  requests: number;
  conversations: number;
}

export interface OverviewViewModelOptions {
  range: TimeRangeOption;
  customStart?: string;
  customEnd?: string;
  projectScope?: OverviewScopeMode;
  accountScope?: OverviewScopeMode;
  now?: Date;
}

export interface OverviewViewModel {
  timeCtx: TimeFilterContext;
  tokens: { input: number; output: number; cacheRead: number; thinking: number; total: number };
  requests: number;
  turns: number;
  cacheEff: number;
  avgTps: number;
  p50Tps: number;
  avgTtft: number;
  avgDur: number;
  totalCost: number;
  deltas?: OverviewKpiDeltas;
  bars: OverviewBarPoint[];
  showCacheOverlay: boolean;
  models: OverviewModelSummary[];
  speedSeries: OverviewSpeedSlot[];
  scatterSamples: OverviewScatterSample[];
  tools: OverviewToolSummary[];
  subagents: OverviewSubagentSummary[];
  subagentSummary?: SubagentBreakdownSummary;
  projects: OverviewProjectSummary[];
  accounts: AccountTokenStat[];
}

function estimateModelCost(
  modelId: string,
  modelName: string,
  inTok: number,
  outTok: number,
  cacheRead: number,
  cacheWrite = 0
): number {
  const rates = getModelPricingRates(modelId, modelName);
  return computeStepCostUsd(rates, inTok, outTok, cacheRead, cacheWrite);
}

function accumulateModelSlots(
  slotKeys: string[],
  labelForKey: (key: string) => string,
  statsSource: Record<string, Record<string, ModelDailyStat>> | undefined
): {
  models: OverviewModelSummary[];
  speedSeries: OverviewSpeedSlot[];
  totalCost: number;
} {
  const modelAcc = new Map<
    string,
    {
      modelId: string;
      modelName: string;
      inTok: number;
      outTok: number;
      cacheRead: number;
      cacheWrite: number;
      thinkTok: number;
      requests: number;
      effOutTok: number;
      effSec: number;
      ttftSec: number;
    }
  >();
  const speedSeries: OverviewSpeedSlot[] = [];

  for (const key of slotKeys) {
    const bucket = statsSource?.[key] || {};
    const slotModels: Record<string, { modelName: string; tps: number }> = {};
    for (const [mId, st] of Object.entries(bucket)) {
      const cur = modelAcc.get(mId) || {
        modelId: mId,
        modelName: st.modelName || mId,
        inTok: 0,
        outTok: 0,
        cacheRead: 0,
        cacheWrite: 0,
        thinkTok: 0,
        requests: 0,
        effOutTok: 0,
        effSec: 0,
        ttftSec: 0
      };
      cur.inTok += st.inTok;
      cur.outTok += st.outTok;
      cur.cacheRead += st.cacheRead;
      cur.cacheWrite += st.cacheWrite || 0;
      cur.thinkTok += st.thinkTok;
      cur.requests += st.requests;
      cur.effOutTok += st.effOutTok || 0;
      cur.effSec += st.effSec || 0;
      cur.ttftSec += st.ttftSec;
      modelAcc.set(mId, cur);

      const tps = computeBucketTps(st);
      if (tps > 0) {
        slotModels[mId] = { modelName: cur.modelName, tps };
      }
    }
    speedSeries.push({ label: labelForKey(key), models: slotModels });
  }

  const models: OverviewModelSummary[] = Array.from(modelAcc.values())
    .map((m) => ({
      modelId: m.modelId,
      modelName: m.modelName,
      totalTokens: m.inTok + m.outTok + m.cacheRead,
      inputTok: m.inTok,
      outTok: m.outTok,
      cacheRead: m.cacheRead,
      thinkTok: m.thinkTok,
      requests: m.requests,
      avgTps: computeWeightedTps(m.effOutTok, m.effSec),
      avgTtft: m.requests > 0 ? Math.round((m.ttftSec / m.requests) * 100) / 100 : 0,
      cost: estimateModelCost(m.modelId, m.modelName, m.inTok, m.outTok, m.cacheRead, m.cacheWrite)
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens);

  const totalCost = models.reduce((sum, item) => sum + item.cost, 0);
  return { models, speedSeries, totalCost };
}

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

function resolveAllTimeContext(overview: GlobalAnalyticsOverview, now = new Date()): TimeFilterContext {
  const keys = new Set<string>();
  for (const d of overview.timeRangeSeries || []) {
    if (DATE_KEY_RE.test(d.date)) keys.add(d.date);
  }
  const statMaps = [
    overview.dailyModelStats,
    overview.dailyToolStats,
    overview.dailySubagentStats,
    overview.dailyProjectStats,
    overview.dailyAccountStats
  ];
  for (const map of statMaps) {
    if (!map) continue;
    for (const dk of Object.keys(map)) {
      if (DATE_KEY_RE.test(dk)) keys.add(dk);
    }
  }
  const sorted = Array.from(keys).sort();
  if (sorted.length === 0) {
    const today = formatLocalDateKey(now);
    return {
      range: 'all-time',
      customStart: '',
      customEnd: '',
      startDate: today,
      endDate: today,
      dates: [today],
      now
    };
  }
  const startDate = sorted[0];
  const endDate = sorted[sorted.length - 1];
  const spanDays =
    Math.round((new Date(`${endDate}T00:00:00`).getTime() - new Date(`${startDate}T00:00:00`).getTime()) / DAY_MS) + 1;
  const dates = spanDays <= 731 ? generateContinuousDateList(startDate, endDate) : sorted;
  return {
    range: 'all-time',
    customStart: '',
    customEnd: '',
    startDate,
    endDate,
    dates,
    now
  };
}

interface WindowAggregateSummary {
  totalTokens: number;
  rawPrompt: number;
  cacheEff: number;
  avgTps: number;
  avgTtft: number;
  ttftCount: number;
  requests: number;
  totalCost: number;
}

function summarizeDailyDates(
  overview: GlobalAnalyticsOverview,
  dateKeys: string[]
): WindowAggregateSummary {
  const dayMap = new Map((overview.timeRangeSeries || []).map((d) => [d.date, d]));
  let inTok = 0;
  let outTok = 0;
  let cacheRead = 0;
  let requests = 0;
  let effOut = 0;
  let effSec = 0;
  let ttftSum = 0;
  let ttftCount = 0;
  let totalCost = 0;

  for (const dk of dateKeys) {
    const d = dayMap.get(dk);
    if (d) {
      inTok += d.inputTok;
      outTok += d.outTok;
      cacheRead += d.cacheRead;
      requests += d.requests;
      effOut += d.effOutTok || 0;
      effSec += d.effSec || 0;
      ttftSum += d.ttftSum || 0;
      ttftCount += d.ttftCount || 0;
    }
    const dayModels = overview.dailyModelStats?.[dk];
    if (dayModels) {
      for (const [mId, st] of Object.entries(dayModels)) {
        totalCost += estimateModelCost(
          mId,
          st.modelName || mId,
          st.inTok,
          st.outTok,
          st.cacheRead,
          st.cacheWrite || 0
        );
      }
    }
  }

  // Fallback to hourly series when a single-day fixture only populates hourly buckets
  if (requests === 0 && dateKeys.length === 1 && overview.hourlySeries?.length) {
    const targetDate = dateKeys[0];
    for (const h of overview.hourlySeries) {
      if (!h.hourKey.startsWith(targetDate)) continue;
      inTok += h.inputTok;
      outTok += h.outTok;
      cacheRead += h.cacheRead;
      requests += h.requests;
      effOut += h.effOutTok || 0;
      effSec += h.effSec || 0;
      ttftSum += h.ttftSum || 0;
      ttftCount += h.ttftCount || 0;
    }
    if (overview.hourlyModelStats) {
      totalCost = 0;
      for (const [hk, hourModels] of Object.entries(overview.hourlyModelStats)) {
        if (!hk.startsWith(targetDate)) continue;
        for (const [mId, st] of Object.entries(hourModels)) {
          totalCost += estimateModelCost(
            mId,
            st.modelName || mId,
            st.inTok,
            st.outTok,
            st.cacheRead,
            st.cacheWrite || 0
          );
        }
      }
    }
  }

  const rawPrompt = inTok + cacheRead;
  return {
    totalTokens: inTok + outTok + cacheRead,
    rawPrompt,
    cacheEff: rawPrompt > 0 ? Math.round((cacheRead / rawPrompt) * 1000) / 10 : 0,
    avgTps: computeWeightedTps(effOut, effSec),
    avgTtft: ttftCount > 0 ? Math.round((ttftSum / ttftCount) * 100) / 100 : 0,
    ttftCount,
    requests,
    totalCost
  };
}

function buildPctDelta(
  curr: number,
  prev: number,
  metricLabel: string,
  comparisonLabel: string,
  higherIsBetter: boolean | null
): OverviewKpiDelta | undefined {
  if (prev <= 0) return undefined;
  const rawPct = ((curr - prev) / prev) * 100;
  if (Math.abs(rawPct) < 0.05) {
    return {
      text: '0%',
      direction: 'flat',
      polarity: 'neutral',
      ariaLabel: `${metricLabel} unchanged ${comparisonLabel}`
    };
  }
  const absPct = Math.abs(rawPct);
  const rounded = absPct >= 10 ? Math.round(absPct) : Math.round(absPct * 10) / 10;
  const direction: OverviewDeltaDirection = rawPct > 0 ? 'up' : 'down';
  const polarity: OverviewDeltaPolarity =
    higherIsBetter === null
      ? 'neutral'
      : (rawPct > 0) === higherIsBetter
        ? 'positive'
        : 'negative';
  return {
    text: `${rawPct > 0 ? '+' : '-'}${rounded}%`,
    direction,
    polarity,
    ariaLabel: `${metricLabel} ${direction} ${rounded}% ${comparisonLabel}`
  };
}

function computeKpiDeltas(
  overview: GlobalAnalyticsOverview,
  timeCtx: TimeFilterContext,
  currTotals: WindowAggregateSummary
): OverviewKpiDeltas | undefined {
  const win = getComparisonWindow(timeCtx);
  if (!win) return undefined;

  const prev = summarizeDailyDates(overview, win.previousDates);
  const curr =
    timeCtx.range === 'this-week' || timeCtx.range === 'this-month'
      ? summarizeDailyDates(overview, win.currentDates)
      : currTotals;
  if (prev.requests <= 0 || curr.requests <= 0) return undefined;

  let cacheEff: OverviewKpiDelta | undefined;
  if (curr.rawPrompt > 0 && prev.rawPrompt > 0) {
    const diffPp = Math.round((curr.cacheEff - prev.cacheEff) * 10) / 10;
    const direction: OverviewDeltaDirection = diffPp > 0 ? 'up' : diffPp < 0 ? 'down' : 'flat';
    const polarity: OverviewDeltaPolarity =
      diffPp > 0 ? 'positive' : diffPp < 0 ? 'negative' : 'neutral';
    cacheEff = {
      text: diffPp === 0 ? '0.0pp' : `${diffPp > 0 ? '+' : ''}${diffPp.toFixed(1)}pp`,
      direction,
      polarity,
      ariaLabel:
        diffPp === 0
          ? `Cache efficiency unchanged ${win.label}`
          : `Cache efficiency ${direction} ${Math.abs(diffPp).toFixed(1)} percentage points ${win.label}`
    };
  }

  let avgTtft: OverviewKpiDelta | undefined;
  if (curr.ttftCount > 0 && prev.ttftCount > 0) {
    const diffSec = Math.round((curr.avgTtft - prev.avgTtft) * 100) / 100;
    const direction: OverviewDeltaDirection = diffSec > 0 ? 'up' : diffSec < 0 ? 'down' : 'flat';
    // Faster TTFT (negative diff) is healthy
    const polarity: OverviewDeltaPolarity =
      diffSec < 0 ? 'positive' : diffSec > 0 ? 'negative' : 'neutral';
    avgTtft = {
      text: diffSec === 0 ? '0.00s' : `${diffSec > 0 ? '+' : ''}${diffSec.toFixed(2)}s`,
      direction,
      polarity,
      ariaLabel:
        diffSec === 0
          ? `Average TTFT unchanged ${win.label}`
          : `Average TTFT ${diffSec < 0 ? 'faster' : 'slower'} by ${Math.abs(diffSec).toFixed(2)} seconds ${win.label}`
    };
  }

  return {
    comparisonLabel: win.label,
    tokens: buildPctDelta(curr.totalTokens, prev.totalTokens, 'Total tokens', win.label, null),
    cost: buildPctDelta(curr.totalCost, prev.totalCost, 'Estimated cost', win.label, null),
    cacheEff,
    avgTps:
      curr.avgTps > 0 && prev.avgTps > 0
        ? buildPctDelta(curr.avgTps, prev.avgTps, 'Throughput', win.label, true)
        : undefined,
    avgTtft,
    requests: buildPctDelta(curr.requests, prev.requests, 'Requests', win.label, null)
  };
}

function buildSlotDimensions(
  modelBucket: Record<string, ModelDailyStat> | undefined,
  accountBucket: Record<string, AccountDailyStat | AccountHourlyStat> | undefined,
  modelColorMap: Map<string, { label: string; color: string }>,
  accountColorMap: Map<string, string>
): {
  cost: number;
  models: OverviewTimelineBucket[];
  accounts: OverviewTimelineBucket[];
} {
  let slotCost = 0;
  const models: OverviewTimelineBucket[] = [];
  if (modelBucket) {
    for (const [mId, st] of Object.entries(modelBucket)) {
      const tokens = st.inTok + st.outTok + st.cacheRead;
      const cost = estimateModelCost(mId, st.modelName || mId, st.inTok, st.outTok, st.cacheRead);
      slotCost += cost;
      if (tokens <= 0 && st.requests <= 0 && cost <= 0) continue;
      const meta = modelColorMap.get(mId);
      models.push({
        key: mId,
        label: meta?.label || st.modelName || canonicalModelName(mId),
        color: meta?.color || getModelColor(mId, models.length),
        tokens,
        requests: st.requests,
        cost
      });
    }
    models.sort((a, b) => b.tokens - a.tokens);
  }

  const accounts: OverviewTimelineBucket[] = [];
  if (accountBucket) {
    for (const [acc, st] of Object.entries(accountBucket)) {
      const tokens = st.inTok + st.outTok + st.cacheRead;
      const cost = st.cost || 0;
      if (tokens <= 0 && st.requests <= 0 && cost <= 0) continue;
      accounts.push({
        key: acc,
        label: acc,
        color: accountColorMap.get(acc) || getAccountColor(accounts.length),
        tokens,
        requests: st.requests,
        cost
      });
    }
    accounts.sort((a, b) => b.tokens - a.tokens);
  }

  return { cost: slotCost, models, accounts };
}

/**
 * Pure domain transformer building a unified Overview view-model from raw telemetry payloads.
 */
export function buildOverviewViewModel(
  overview: GlobalAnalyticsOverview | null,
  sessionData: SessionAnalyticsData | null,
  options: OverviewViewModelOptions
): OverviewViewModel | null {
  if (!overview) return null;

  const projectScope = options.projectScope ?? 'follow';
  const accountScope = options.accountScope ?? 'follow';
  const timeCtx =
    options.range === 'all-time'
      ? resolveAllTimeContext(overview, options.now)
      : createTimeFilterContext(
          options.range,
          options.customStart ?? '',
          options.customEnd ?? '',
          options.now
        );
  const dateSet = new Set(timeCtx.dates);

  if (options.range === 'session') {
    const sess = sessionData;
    const steps = sess?.steps || [];
    const series = buildSessionOverviewSeries(steps);
    const bars: OverviewBarPoint[] = series.map((st, idx) => ({
      label: `#${idx + 1}`,
      sublabel: `Step ${st.idx}`,
      inTok: st.inTok,
      cacheRead: st.cacheRead,
      outTok: st.outTok,
      thinkTok: st.thinkTok,
      requests: 1,
      tps: Math.round(computeStepTps(st.outTok, st.ttft, st.stream, st.totDur).displayTps),
      ttft: st.ttft,
      cacheHitPct: st.cacheHitRate,
      isBreak: st.isCacheBreak
    }));

    const models: OverviewModelSummary[] = (sess?.models || []).map((m) => ({
      ...m,
      cost: estimateModelCost(m.modelId, m.modelName, m.inputTok, m.outTok, m.cacheRead)
    }));
    const totalCost = models.reduce((sum, item) => sum + item.cost, 0);

    const speedSeries: OverviewSpeedSlot[] = (sess?.speedTimeline?.slots || []).map((slot) => {
      const d = new Date(slot.bucketStartSec * 1000);
      const label = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      const modelMap: Record<string, { modelName: string; tps: number }> = {};
      for (const [mId, st] of Object.entries(slot.models)) {
        modelMap[mId] = {
          modelName: st.modelName,
          tps: computeWeightedTps(st.effOutTok, st.effSec)
        };
      }
      return { label, models: modelMap };
    });

    const scatterSamples: OverviewScatterSample[] = steps
      .filter((s) => s.ttft > 0 && s.totDur > 0)
      .map((s) => ({
        ttft: Math.round(s.ttft * 100) / 100,
        totDur: Math.round(s.totDur * 100) / 100,
        outTok: s.outTok,
        speed: Math.round(computeStepTps(s.outTok, s.ttft, s.stream, s.totDur).displayTps)
      }));

    const baseAccountMap = new Map((overview.accountDistribution || []).map((a) => [a.account, a]));
    const sessionAccounts: AccountTokenStat[] = (sess?.accounts || []).map((a) => {
      const base = baseAccountMap.get(a.account);
      if (!base) return a;
      return {
        ...a,
        isCurrent: a.isCurrent ?? base.isCurrent,
        activeClients: a.activeClients || base.activeClients,
        userTier: a.userTier || base.userTier,
        planName: a.planName || base.planName,
        planDetails: a.planDetails || base.planDetails,
        quotaCapacity: a.quotaCapacity || base.quotaCapacity
      };
    });

    const sessionSubagents = sess?.subagents?.items
      ? [...sess.subagents.items].sort(
          (a, b) => b.totalTokens - a.totalTokens || b.runs - a.runs || a.agentName.localeCompare(b.agentName)
        )
      : [];

    return {
      timeCtx,
      tokens: sess?.totalTokens || { input: 0, output: 0, cacheRead: 0, thinking: 0, total: 0 },
      requests: sess?.totalRequests || 0,
      turns: sess?.sessionTurns || 0,
      cacheEff: sess?.cacheEfficiency || 0,
      avgTps: sess?.avgTokPerSec || 0,
      p50Tps: sess?.p50TokPerSec || 0,
      avgTtft: sess?.avgTtft || 0,
      avgDur: sess?.avgTurnLatency || 0,
      totalCost,
      bars,
      showCacheOverlay: true,
      models,
      speedSeries,
      scatterSamples,
      tools: sess?.tools || [],
      subagents: sessionSubagents,
      subagentSummary:
        sess?.subagents && sessionSubagents.length > 0
          ? { ...sess.subagents, items: sessionSubagents }
          : undefined,
      projects: sess?.project
        ? [
            {
              projectKey: sess.project.projectKey,
              name: sess.project.name,
              fullPath: sess.project.fullPath,
              displayPath: sess.project.displayPath,
              badgeText: sess.project.badgeText,
              isWorkspace: sess.project.isWorkspace,
              totalTokens: sess.totalTokens.total,
              requests: sess.totalRequests,
              conversations: 1
            }
          ]
        : [],
      accounts: sessionAccounts
    };
  }

  const isHourly = options.range === 'today' || options.range === 'yesterday';
  let inTok = 0;
  let outTok = 0;
  let cacheRead = 0;
  let thinkTok = 0;
  let requests = 0;
  let turns = 0;
  let effOut = 0;
  let effSec = 0;
  let ttftSum = 0;
  let ttftCount = 0;
  let durSum = 0;
  let durCount = 0;
  const scatterSamples: OverviewScatterSample[] = [];
  const bars: OverviewBarPoint[] = [];

  if (isHourly && overview.hourlySeries) {
    const targetDate = timeCtx.startDate;
    const hourMap = new Map<string, (typeof overview.hourlySeries)[number]>();
    for (const h of overview.hourlySeries) {
      if (h.hourKey.startsWith(targetDate)) {
        hourMap.set(h.hourKey.slice(11, 13), h);
      }
    }
    for (let hr = 0; hr < 24; hr++) {
      const hh = String(hr).padStart(2, '0');
      const h = hourMap.get(hh);
      if (h) {
        inTok += h.inputTok;
        outTok += h.outTok;
        cacheRead += h.cacheRead;
        thinkTok += h.thinkTok || 0;
        requests += h.requests;
        turns += h.userTurns || 0;
        effOut += h.effOutTok || 0;
        effSec += h.effSec || 0;
        ttftSum += h.ttftSum || 0;
        ttftCount += h.ttftCount || 0;
        durSum += h.turnDurSum || 0;
        durCount += h.validTurnCount || 0;
      }
      bars.push({
        label: `${hh}:00`,
        inTok: h?.inputTok || 0,
        cacheRead: h?.cacheRead || 0,
        outTok: h?.outTok || 0,
        thinkTok: h?.thinkTok || 0,
        requests: h?.requests || 0,
        tps: h ? computeBucketTps(h) : 0,
        ttft: h && h.ttftCount ? Math.round(((h.ttftSum || 0) / h.ttftCount) * 100) / 100 : 0
      });
    }
    for (const d of overview.timeRangeSeries) {
      if (d.date === targetDate && d.latencySamples) {
        scatterSamples.push(...d.latencySamples);
      }
    }
  } else {
    const dayMap = new Map(overview.timeRangeSeries.map((d) => [d.date, d]));
    for (const dk of timeCtx.dates) {
      const d = dayMap.get(dk);
      if (d) {
        inTok += d.inputTok;
        outTok += d.outTok;
        cacheRead += d.cacheRead;
        thinkTok += d.thinkTok || 0;
        requests += d.requests;
        turns += d.userTurns || 0;
        effOut += d.effOutTok || 0;
        effSec += d.effSec || 0;
        ttftSum += d.ttftSum || 0;
        ttftCount += d.ttftCount || 0;
        durSum += d.turnDurSum || 0;
        durCount += d.validTurnCount || 0;
        if (d.latencySamples) scatterSamples.push(...d.latencySamples);
      }
      bars.push({
        label: formatDateLabel(dk),
        sublabel: dk,
        inTok: d?.inputTok || 0,
        cacheRead: d?.cacheRead || 0,
        outTok: d?.outTok || 0,
        thinkTok: d?.thinkTok || 0,
        requests: d?.requests || 0,
        tps: d ? computeBucketTps(d) : 0,
        ttft: d && d.ttftCount ? Math.round(((d.ttftSum || 0) / d.ttftCount) * 100) / 100 : 0
      });
    }
  }

  const hourlyKeys = Array.from({ length: 24 }, (_, hr) => `${timeCtx.startDate} ${String(hr).padStart(2, '0')}:00`);
  const { models, speedSeries, totalCost } =
    isHourly && overview.hourlyModelStats
      ? accumulateModelSlots(hourlyKeys, (key) => key.slice(11, 16), overview.hourlyModelStats)
      : accumulateModelSlots(timeCtx.dates, (dk) => formatDateLabel(dk), overview.dailyModelStats);

  const toolCounts = new Map<string, number>();
  let totalTools = 0;
  for (const [dk, dayTools] of Object.entries(overview.dailyToolStats || {})) {
    if (!dateSet.has(dk)) continue;
    for (const [raw, cnt] of Object.entries(dayTools)) {
      toolCounts.set(raw, (toolCounts.get(raw) || 0) + cnt);
      totalTools += cnt;
    }
  }
  const tools: OverviewToolSummary[] = Array.from(toolCounts.entries())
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
    .sort((a, b) => b.count - a.count);

  const subMap = new Map<
    string,
    {
      agentName: string;
      runs: number;
      totalTokens: number;
      inputTok: number;
      outTok: number;
      cacheRead: number;
      thinkTok: number;
      requests: number;
      convIds: Set<string>;
    }
  >();
  for (const [dk, daySubs] of Object.entries(overview.dailySubagentStats || {})) {
    if (!dateSet.has(dk)) continue;
    for (const [agentKey, st] of Object.entries(daySubs)) {
      const name = (st.agentName || agentKey || '').trim() || 'subagent';
      const cur = subMap.get(name) || {
        agentName: name,
        runs: 0,
        totalTokens: 0,
        inputTok: 0,
        outTok: 0,
        cacheRead: 0,
        thinkTok: 0,
        requests: 0,
        convIds: new Set<string>()
      };
      cur.inputTok += st.inTok;
      cur.outTok += st.outTok;
      cur.cacheRead += st.cacheRead;
      cur.thinkTok += st.thinkTok || 0;
      cur.totalTokens += st.inTok + st.outTok + st.cacheRead;
      cur.requests += st.requests;
      if (st.conversationIds && st.conversationIds.length > 0) {
        for (const cid of st.conversationIds) cur.convIds.add(cid);
        cur.runs = cur.convIds.size;
      } else {
        cur.runs += st.runs;
      }
      subMap.set(name, cur);
    }
  }
  const subagents: OverviewSubagentSummary[] = Array.from(subMap.values())
    .map(({ convIds: _convIds, ...rest }) => rest)
    .filter((item) => item.totalTokens > 0 || item.requests > 0)
    .sort((a, b) => b.totalTokens - a.totalTokens || b.runs - a.runs || a.agentName.localeCompare(b.agentName));

  const projects: OverviewProjectSummary[] =
    projectScope === 'all-time'
      ? (overview.projects || []).map((p) => ({
          projectKey: p.projectKey,
          name: p.name,
          fullPath: p.fullPath,
          displayPath: p.displayPath,
          badgeText: p.badgeText,
          isWorkspace: p.isWorkspace,
          totalTokens: p.tokenCount,
          requests: p.requests,
          conversations: p.conversationCount
        }))
      : (() => {
          const pMap = new Map<
            string,
            {
              projectKey: string;
              name: string;
              fullPath: string;
              displayPath: string;
              badgeText?: string;
              isWorkspace: boolean;
              totalTokens: number;
              requests: number;
              convIds: Set<string>;
            }
          >();
          for (const [dk, dayProj] of Object.entries(overview.dailyProjectStats || {})) {
            if (!dateSet.has(dk)) continue;
            for (const [pk, st] of Object.entries(dayProj)) {
              const cur = pMap.get(pk) || {
                projectKey: st.projectKey || pk,
                name: st.name,
                fullPath: st.fullPath,
                displayPath: st.displayPath,
                badgeText: st.badgeText,
                isWorkspace: st.isWorkspace,
                totalTokens: 0,
                requests: 0,
                convIds: new Set<string>()
              };
              cur.totalTokens += st.inTok + st.outTok + st.cacheRead;
              cur.requests += st.requests;
              for (const cid of st.conversationIds || []) cur.convIds.add(cid);
              pMap.set(pk, cur);
            }
          }
          return Array.from(pMap.values())
            .map((p) => ({
              projectKey: p.projectKey,
              name: p.name,
              fullPath: p.fullPath,
              displayPath: p.displayPath,
              badgeText: p.badgeText,
              isWorkspace: p.isWorkspace,
              totalTokens: p.totalTokens,
              requests: p.requests,
              conversations: p.convIds.size
            }))
            .sort((a, b) => b.totalTokens - a.totalTokens || b.conversations - a.conversations);
        })();

  const baseAccountMap = new Map((overview.accountDistribution || []).map((a) => [a.account, a]));
  const accounts: AccountTokenStat[] =
    accountScope === 'all-time'
      ? overview.accountDistribution || []
      : (() => {
          const aMap = new Map<
            string,
            {
              account: string;
              totalTokens: number;
              cost: number;
              inputTok: number;
              outTok: number;
              cacheRead: number;
              thinkTok: number;
              requests: number;
              convIds: Set<string>;
            }
          >();
          for (const [dk, dayAcc] of Object.entries(overview.dailyAccountStats || {})) {
            if (!dateSet.has(dk)) continue;
            for (const [acc, st] of Object.entries(dayAcc)) {
              const cur = aMap.get(acc) || {
                account: acc,
                totalTokens: 0,
                cost: 0,
                inputTok: 0,
                outTok: 0,
                cacheRead: 0,
                thinkTok: 0,
                requests: 0,
                convIds: new Set<string>()
              };
              cur.inputTok += st.inTok;
              cur.outTok += st.outTok;
              cur.cacheRead += st.cacheRead;
              cur.thinkTok += st.thinkTok;
              cur.totalTokens += st.inTok + st.outTok + st.cacheRead;
              cur.cost += st.cost || 0;
              cur.requests += st.requests;
              for (const cid of st.conversationIds || []) cur.convIds.add(cid);
              aMap.set(acc, cur);
            }
          }
          return Array.from(aMap.values())
            .map((a): AccountTokenStat => {
              const base = baseAccountMap.get(a.account);
              const isUntracked =
                Boolean(base?.isUntracked) ||
                a.account === 'Untracked (Historical)' ||
                a.account.startsWith('Untracked');
              return {
                account: a.account,
                totalTokens: a.totalTokens,
                cost: a.cost,
                inputTok: a.inputTok,
                outTok: a.outTok,
                cacheRead: a.cacheRead,
                thinkTok: a.thinkTok,
                requests: a.requests,
                conversationCount: a.convIds.size,
                isCurrent: Boolean(base?.isCurrent) && !isUntracked,
                ...(base?.activeClients ? { activeClients: base.activeClients } : {}),
                isUntracked,
                ...(base?.userTier ? { userTier: base.userTier } : {}),
                ...(base?.planName ? { planName: base.planName } : {}),
                ...(base?.planDetails ? { planDetails: base.planDetails } : {}),
                ...(base?.quotaCapacity ? { quotaCapacity: base.quotaCapacity } : {})
              };
            })
            .filter(
              (a) => a.totalTokens > 0 || a.requests > 0 || (typeof a.cost === 'number' && a.cost > 0)
            )
            .sort((a, b) => {
              if (a.isUntracked && !b.isUntracked) return 1;
              if (!a.isUntracked && b.isUntracked) return -1;
              return (b.cost || 0) - (a.cost || 0) || b.totalTokens - a.totalTokens;
            });
        })();

  const rawPrompt = inTok + cacheRead;
  const totalTokens = inTok + outTok + cacheRead;
  const cacheEff = rawPrompt > 0 ? Math.round((cacheRead / rawPrompt) * 1000) / 10 : 0;
  const avgTps = computeWeightedTps(effOut, effSec);
  const avgTtft = ttftCount > 0 ? Math.round((ttftSum / ttftCount) * 100) / 100 : 0;

  // Build deterministic model and account color maps aligned with Overview donut cards
  const modelColorMap = new Map<string, { label: string; color: string }>();
  const usedModelColors = new Set<string>();
  models
    .filter((m) => m.totalTokens > 0)
    .forEach((m, idx) => {
      modelColorMap.set(m.modelId, {
        label: m.modelName,
        color: getModelColor(m.modelId, idx, usedModelColors)
      });
    });

  // Always derive timeline account colors from the active range accounts so colors match Follow-Range donut
  const accountColorMap = new Map<string, string>();
  const timelineAccounts = (() => {
    const map = new Map<string, number>();
    const keys = isHourly ? hourlyKeys : timeCtx.dates;
    const src = isHourly ? overview.hourlyAccountStats : overview.dailyAccountStats;
    for (const k of keys) {
      const bucket = src?.[k];
      if (!bucket) continue;
      for (const [acc, st] of Object.entries(bucket)) {
        map.set(acc, (map.get(acc) || 0) + (st.cost || 0) * 1_000_000 + st.inTok + st.outTok + st.cacheRead);
      }
    }
    return Array.from(map.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([acc]) => acc);
  })();
  const colorOrderAccounts =
    accountScope === 'follow' ? accounts.map((a) => a.account) : timelineAccounts;
  colorOrderAccounts.forEach((acc, idx) => {
    accountColorMap.set(acc, getAccountColor(idx));
  });

  if (isHourly) {
    hourlyKeys.forEach((hk, idx) => {
      const dim = buildSlotDimensions(
        overview.hourlyModelStats?.[hk],
        overview.hourlyAccountStats?.[hk],
        modelColorMap,
        accountColorMap
      );
      if (bars[idx]) {
        bars[idx].cost = dim.cost;
        bars[idx].models = dim.models;
        bars[idx].accounts = dim.accounts;
      }
    });
  } else {
    timeCtx.dates.forEach((dk, idx) => {
      const dim = buildSlotDimensions(
        overview.dailyModelStats?.[dk],
        overview.dailyAccountStats?.[dk],
        modelColorMap,
        accountColorMap
      );
      if (bars[idx]) {
        bars[idx].cost = dim.cost;
        bars[idx].models = dim.models;
        bars[idx].accounts = dim.accounts;
      }
    });
  }

  const deltas = computeKpiDeltas(overview, timeCtx, {
    totalTokens,
    rawPrompt,
    cacheEff,
    avgTps,
    avgTtft,
    ttftCount,
    requests,
    totalCost
  });

  const subagentTokens = subagents.reduce((sum, item) => sum + item.totalTokens, 0);
  const subagentRequests = subagents.reduce((sum, item) => sum + item.requests, 0);
  const subagentRuns = subagents.reduce((sum, item) => sum + item.runs, 0);
  const subagentSummary: SubagentBreakdownSummary | undefined =
    subagents.length > 0
      ? {
          mainTokens: Math.max(0, totalTokens - subagentTokens),
          subagentTokens,
          mainRequests: Math.max(0, requests - subagentRequests),
          subagentRequests,
          totalRuns: subagentRuns,
          items: subagents
        }
      : undefined;

  return {
    timeCtx,
    tokens: {
      input: inTok,
      output: outTok,
      cacheRead,
      thinking: thinkTok,
      total: totalTokens
    },
    requests,
    turns,
    cacheEff,
    avgTps,
    p50Tps: requests > 0 ? overview.p50TokPerSec || avgTps : 0,
    avgTtft,
    avgDur: durCount > 0 ? Math.round((durSum / durCount) * 100) / 100 : 0,
    totalCost,
    deltas,
    bars,
    showCacheOverlay: false,
    models,
    speedSeries,
    scatterSamples,
    tools,
    subagents,
    subagentSummary,
    projects,
    accounts
  };
}
