import { buildSessionOverviewSeries } from '../cache-health';
import { canonicalizeTool, getModelPricingRates } from '../catalog';
import { formatDateLabel } from '../format';
import { computeBucketTps, computeStepTps, computeWeightedTps } from '../tps';
import type {
  AccountTokenStat,
  GlobalAnalyticsOverview,
  ModelDailyStat,
  SessionAnalyticsData
} from '../../types';
import {
  createTimeFilterContext,
  type TimeFilterContext,
  type TimeRangeOption
} from './time-range';

export type OverviewScopeMode = 'follow' | 'all-time';

export interface OverviewBarPoint {
  label: string;
  sublabel?: string;
  inTok: number;
  cacheRead: number;
  outTok: number;
  thinkTok: number;
  requests: number;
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

export interface OverviewSubagentSummary {
  agentName: string;
  runs: number;
  totalTokens: number;
  requests: number;
}

export interface OverviewProjectSummary {
  projectKey: string;
  name: string;
  displayPath: string;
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
  bars: OverviewBarPoint[];
  showCacheOverlay: boolean;
  models: OverviewModelSummary[];
  speedSeries: OverviewSpeedSlot[];
  scatterSamples: OverviewScatterSample[];
  tools: OverviewToolSummary[];
  subagents: OverviewSubagentSummary[];
  projects: OverviewProjectSummary[];
  accounts: AccountTokenStat[];
}

function estimateModelCost(
  modelId: string,
  modelName: string,
  inTok: number,
  outTok: number,
  cacheRead: number
): number {
  const rates = getModelPricingRates(modelId, modelName);
  return (inTok * rates.inputRate + outTok * rates.outputRate + cacheRead * rates.cacheRate) / 1_000_000;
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
        thinkTok: 0,
        requests: 0,
        effOutTok: 0,
        effSec: 0,
        ttftSec: 0
      };
      cur.inTok += st.inTok;
      cur.outTok += st.outTok;
      cur.cacheRead += st.cacheRead;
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
      cost: estimateModelCost(m.modelId, m.modelName, m.inTok, m.outTok, m.cacheRead)
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens);

  const totalCost = models.reduce((sum, item) => sum + item.cost, 0);
  return { models, speedSeries, totalCost };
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
  const timeCtx = createTimeFilterContext(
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
      subagents: sess?.subagents?.items || [],
      projects: sess?.project
        ? [
            {
              projectKey: sess.project.projectKey,
              name: sess.project.name,
              displayPath: sess.project.displayPath,
              totalTokens: sess.totalTokens.total,
              requests: sess.totalRequests,
              conversations: 1
            }
          ]
        : [],
      accounts: sess?.accounts || []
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
    { agentName: string; runs: number; totalTokens: number; requests: number; convIds: Set<string> }
  >();
  for (const [dk, daySubs] of Object.entries(overview.dailySubagentStats || {})) {
    if (!dateSet.has(dk)) continue;
    for (const [name, st] of Object.entries(daySubs)) {
      const cur = subMap.get(name) || {
        agentName: name,
        runs: 0,
        totalTokens: 0,
        requests: 0,
        convIds: new Set<string>()
      };
      cur.totalTokens += st.inTok + st.outTok + st.cacheRead;
      cur.requests += st.requests;
      for (const cid of st.conversationIds || []) cur.convIds.add(cid);
      cur.runs = cur.convIds.size || cur.runs + st.runs;
      subMap.set(name, cur);
    }
  }

  const projects: OverviewProjectSummary[] =
    projectScope === 'all-time'
      ? (overview.projects || []).map((p) => ({
          projectKey: p.projectKey,
          name: p.name,
          displayPath: p.displayPath,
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
              displayPath: string;
              totalTokens: number;
              requests: number;
              convIds: Set<string>;
            }
          >();
          for (const [dk, dayProj] of Object.entries(overview.dailyProjectStats || {})) {
            if (!dateSet.has(dk)) continue;
            for (const [pk, st] of Object.entries(dayProj)) {
              const cur = pMap.get(pk) || {
                projectKey: pk,
                name: st.name,
                displayPath: st.displayPath,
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
              displayPath: p.displayPath,
              totalTokens: p.totalTokens,
              requests: p.requests,
              conversations: p.convIds.size
            }))
            .sort((a, b) => b.totalTokens - a.totalTokens);
        })();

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
            .map((a) => ({
              ...a,
              conversationCount: a.convIds.size
            }))
            .sort((a, b) => (b.cost || 0) - (a.cost || 0) || b.totalTokens - a.totalTokens);
        })();

  const rawPrompt = inTok + cacheRead;
  return {
    timeCtx,
    tokens: {
      input: inTok,
      output: outTok,
      cacheRead,
      thinking: thinkTok,
      total: inTok + outTok + cacheRead
    },
    requests,
    turns,
    cacheEff: rawPrompt > 0 ? Math.round((cacheRead / rawPrompt) * 1000) / 10 : 0,
    avgTps: computeWeightedTps(effOut, effSec),
    p50Tps: overview.p50TokPerSec || computeWeightedTps(effOut, effSec),
    avgTtft: ttftCount > 0 ? Math.round((ttftSum / ttftCount) * 100) / 100 : 0,
    avgDur: durCount > 0 ? Math.round((durSum / durCount) * 100) / 100 : 0,
    totalCost,
    bars,
    showCacheOverlay: false,
    models,
    speedSeries,
    scatterSamples,
    tools,
    subagents: Array.from(subMap.values()).sort((a, b) => b.totalTokens - a.totalTokens),
    projects,
    accounts
  };
}
