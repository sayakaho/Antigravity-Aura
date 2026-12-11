import { canonicalizeTool, canonicalModelName } from '../catalog';
import { computeWeightedTps } from '../tps';
import type {
  AccountDailyStat,
  AccountHourlyStat,
  AccountTokenStat,
  DailySeriesPoint,
  GlobalAnalyticsOverview,
  HourlySeriesPoint,
  ModelDailyStat,
  ModelTokenStat,
  ProjectDailyStat,
  ProjectStatItem,
  RangePerfFields,
  SubagentDailyStat,
  SubagentStatItem,
  ToolStatItem,
  TurnLatencySample
} from '../../types';

function mergePerfFields(target: RangePerfFields, src: RangePerfFields): void {
  target.effOutTok = (target.effOutTok || 0) + (src.effOutTok || 0);
  target.effSec = (target.effSec || 0) + (src.effSec || 0);
  target.ttftSum = (target.ttftSum || 0) + (src.ttftSum || 0);
  target.ttftCount = (target.ttftCount || 0) + (src.ttftCount || 0);
  target.turnDurSum = (target.turnDurSum || 0) + (src.turnDurSum || 0);
  target.validTurnCount = (target.validTurnCount || 0) + (src.validTurnCount || 0);
  if (src.tpsHist) {
    if (!target.tpsHist) target.tpsHist = {};
    for (const [k, cnt] of Object.entries(src.tpsHist)) {
      target.tpsHist[k] = (target.tpsHist[k] || 0) + cnt;
    }
  }
}

function downsampleSamples(samples: TurnLatencySample[], maxPoints: number): TurnLatencySample[] {
  if (samples.length <= maxPoints) return samples;
  const sorted = samples.slice().sort((a, b) => a.ts - b.ts);
  const out: TurnLatencySample[] = [];
  const step = sorted.length / maxPoints;
  for (let i = 0; i < maxPoints; i++) {
    out.push(sorted[Math.floor(i * step)]);
  }
  return out;
}

function computeP50FromHist(hist: Map<number, number>): number {
  let total = 0;
  for (const cnt of hist.values()) total += cnt;
  if (total === 0) return 0;
  const half = Math.floor(total * 0.5);
  const sorted = Array.from(hist.entries()).sort((a, b) => a[0] - b[0]);
  let acc = 0;
  for (const [bucket, cnt] of sorted) {
    acc += cnt;
    if (acc > half) return bucket;
  }
  return sorted[sorted.length - 1]?.[0] || 0;
}

export function createEmptyOverview(): GlobalAnalyticsOverview {
  return {
    totalConversations: 0,
    totalRequests: 0,
    totalTokens: { input: 0, output: 0, cacheRead: 0, thinking: 0, total: 0 },
    cacheEfficiency: 0,
    avgTtft: 0,
    avgTokPerSec: 0,
    p50TokPerSec: 0,
    e2eTokPerSec: 0,
    avgTurnLatency: 0,
    topProjects: [],
    projects: [],
    dailyProjectStats: {},
    timeRangeSeries: [],
    hourlySeries: [],
    modelDistribution: [],
    dailyModelStats: {},
    hourlyModelStats: {},
    toolDistribution: [],
    dailyToolStats: {},
    subagentDistribution: [],
    dailySubagentStats: {},
    accountDistribution: [],
    dailyAccountStats: {},
    hourlyAccountStats: {},
    sources: []
  };
}

/**
 * Deterministically merges GlobalAnalyticsOverview snapshots from multiple devices.
 * Preserves all daily/hourly series, histograms, latency samples, and dimension breakdowns.
 */
export function mergeGlobalOverviews(
  overviews: GlobalAnalyticsOverview[]
): GlobalAnalyticsOverview {
  const valid = overviews.filter(Boolean);
  if (valid.length === 0) return createEmptyOverview();
  if (valid.length === 1) return valid[0];

  let totalConversations = 0;
  let totalRequests = 0;
  let inTok = 0;
  let outTok = 0;
  let cacheRead = 0;
  let thinking = 0;

  let globalEffOut = 0;
  let globalEffSec = 0;
  let globalTtftSum = 0;
  let globalTtftCount = 0;
  let globalTurnDurSum = 0;
  let globalValidTurnCount = 0;
  const globalTpsHist = new Map<number, number>();

  const dailyMap = new Map<string, DailySeriesPoint>();
  const hourlyMap = new Map<string, HourlySeriesPoint>();
  const modelAgg = new Map<
    string,
    {
      modelId: string;
      modelName: string;
      inputTok: number;
      outTok: number;
      cacheRead: number;
      thinkTok: number;
      requests: number;
      ttftWeightedSum: number;
      effOutTok: number;
      effSec: number;
    }
  >();
  const dailyModelStats: Record<string, Record<string, ModelDailyStat>> = {};
  const hourlyModelStats: Record<string, Record<string, ModelDailyStat>> = {};
  const projectMap = new Map<string, ProjectStatItem>();
  const dailyProjectStats: Record<string, Record<string, ProjectDailyStat>> = {};
  const toolCounts = new Map<string, number>();
  const dailyToolStats: Record<string, Record<string, number>> = {};
  const subagentMap = new Map<string, SubagentStatItem>();
  const dailySubagentStats: Record<string, Record<string, SubagentDailyStat>> = {};
  const accountMap = new Map<string, AccountTokenStat>();
  const dailyAccountStats: Record<string, Record<string, AccountDailyStat>> = {};
  const hourlyAccountStats: Record<string, Record<string, AccountHourlyStat>> = {};
  const sourceMap = new Map<
    string,
    { source: string; label: string; requests: number; conversations: number; totalTokens: number }
  >();

  for (const ov of valid) {
    totalConversations += ov.totalConversations || 0;
    totalRequests += ov.totalRequests || 0;
    inTok += ov.totalTokens?.input || 0;
    outTok += ov.totalTokens?.output || 0;
    cacheRead += ov.totalTokens?.cacheRead || 0;
    thinking += ov.totalTokens?.thinking || 0;

    for (const day of ov.timeRangeSeries || []) {
      let cur = dailyMap.get(day.date);
      if (!cur) {
        cur = {
          date: day.date,
          inputTok: 0,
          outTok: 0,
          cacheRead: 0,
          thinkTok: 0,
          requests: 0,
          userTurns: 0,
          latencySamples: []
        };
        dailyMap.set(day.date, cur);
      }
      cur.inputTok += day.inputTok || 0;
      cur.outTok += day.outTok || 0;
      cur.cacheRead += day.cacheRead || 0;
      cur.thinkTok = (cur.thinkTok || 0) + (day.thinkTok || 0);
      cur.requests += day.requests || 0;
      cur.userTurns = (cur.userTurns || 0) + (day.userTurns || 0);
      mergePerfFields(cur, day);
      if (day.latencySamples?.length) {
        cur.latencySamples = cur.latencySamples
          ? cur.latencySamples.concat(day.latencySamples)
          : day.latencySamples.slice();
      }

      globalEffOut += day.effOutTok || 0;
      globalEffSec += day.effSec || 0;
      globalTtftSum += day.ttftSum || 0;
      globalTtftCount += day.ttftCount || 0;
      globalTurnDurSum += day.turnDurSum || 0;
      globalValidTurnCount += day.validTurnCount || 0;
      if (day.tpsHist) {
        for (const [k, cnt] of Object.entries(day.tpsHist)) {
          const b = Number(k);
          if (Number.isFinite(b) && cnt > 0) {
            globalTpsHist.set(b, (globalTpsHist.get(b) || 0) + cnt);
          }
        }
      }
    }

    for (const hr of ov.hourlySeries || []) {
      let cur = hourlyMap.get(hr.hourKey);
      if (!cur) {
        cur = {
          hourKey: hr.hourKey,
          inputTok: 0,
          outTok: 0,
          cacheRead: 0,
          thinkTok: 0,
          requests: 0,
          userTurns: 0
        };
        hourlyMap.set(hr.hourKey, cur);
      }
      cur.inputTok += hr.inputTok || 0;
      cur.outTok += hr.outTok || 0;
      cur.cacheRead += hr.cacheRead || 0;
      cur.thinkTok = (cur.thinkTok || 0) + (hr.thinkTok || 0);
      cur.requests += hr.requests || 0;
      cur.userTurns = (cur.userTurns || 0) + (hr.userTurns || 0);
      mergePerfFields(cur, hr);
    }

    for (const [date, mMap] of Object.entries(ov.dailyModelStats || {})) {
      if (!dailyModelStats[date]) dailyModelStats[date] = {};
      for (const [mKey, stat] of Object.entries(mMap)) {
        const cur = dailyModelStats[date][mKey];
        if (!cur) {
          dailyModelStats[date][mKey] = { ...stat };
        } else {
          cur.inTok += stat.inTok || 0;
          cur.outTok += stat.outTok || 0;
          cur.cacheRead += stat.cacheRead || 0;
          cur.cacheWrite = (cur.cacheWrite || 0) + (stat.cacheWrite || 0);
          cur.thinkTok += stat.thinkTok || 0;
          cur.streamSec += stat.streamSec || 0;
          cur.ttftSec += stat.ttftSec || 0;
          cur.effOutTok = (cur.effOutTok || 0) + (stat.effOutTok || 0);
          cur.effSec = (cur.effSec || 0) + (stat.effSec || 0);
          cur.requests += stat.requests || 0;
        }
      }
    }

    for (const [hour, mMap] of Object.entries(ov.hourlyModelStats || {})) {
      if (!hourlyModelStats[hour]) hourlyModelStats[hour] = {};
      for (const [mKey, stat] of Object.entries(mMap)) {
        const cur = hourlyModelStats[hour][mKey];
        if (!cur) {
          hourlyModelStats[hour][mKey] = { ...stat };
        } else {
          cur.inTok += stat.inTok || 0;
          cur.outTok += stat.outTok || 0;
          cur.cacheRead += stat.cacheRead || 0;
          cur.cacheWrite = (cur.cacheWrite || 0) + (stat.cacheWrite || 0);
          cur.thinkTok += stat.thinkTok || 0;
          cur.streamSec += stat.streamSec || 0;
          cur.ttftSec += stat.ttftSec || 0;
          cur.effOutTok = (cur.effOutTok || 0) + (stat.effOutTok || 0);
          cur.effSec = (cur.effSec || 0) + (stat.effSec || 0);
          cur.requests += stat.requests || 0;
        }
      }
    }

    for (const m of ov.modelDistribution || []) {
      const cur = modelAgg.get(m.modelId) || {
        modelId: m.modelId,
        modelName: m.modelName || canonicalModelName(m.modelId),
        inputTok: 0,
        outTok: 0,
        cacheRead: 0,
        thinkTok: 0,
        requests: 0,
        ttftWeightedSum: 0,
        effOutTok: 0,
        effSec: 0
      };
      cur.inputTok += m.inputTok || 0;
      cur.outTok += m.outTok || 0;
      cur.cacheRead += m.cacheRead || 0;
      cur.thinkTok += m.thinkTok || 0;
      cur.requests += m.requests || 0;
      cur.ttftWeightedSum += (m.avgTtft || 0) * (m.requests || 0);
      if (m.avgTps > 0 && m.outTok > 0) {
        cur.effOutTok += m.outTok;
        cur.effSec += m.outTok / m.avgTps;
      }
      modelAgg.set(m.modelId, cur);
    }

    for (const p of ov.projects || []) {
      const cur = projectMap.get(p.projectKey);
      if (!cur) {
        projectMap.set(p.projectKey, { ...p });
      } else {
        cur.conversationCount += p.conversationCount || 0;
        cur.tokenCount += p.tokenCount || 0;
        cur.inputTok += p.inputTok || 0;
        cur.outTok += p.outTok || 0;
        cur.cacheRead += p.cacheRead || 0;
        cur.requests += p.requests || 0;
      }
    }

    for (const [date, pMap] of Object.entries(ov.dailyProjectStats || {})) {
      if (!dailyProjectStats[date]) dailyProjectStats[date] = {};
      for (const [pk, stat] of Object.entries(pMap)) {
        const cur = dailyProjectStats[date][pk];
        if (!cur) {
          dailyProjectStats[date][pk] = {
            ...stat,
            conversationIds: [...(stat.conversationIds || [])]
          };
        } else {
          cur.inTok += stat.inTok || 0;
          cur.outTok += stat.outTok || 0;
          cur.cacheRead += stat.cacheRead || 0;
          cur.requests += stat.requests || 0;
          const seen = new Set(cur.conversationIds);
          for (const cid of stat.conversationIds || []) {
            if (!seen.has(cid)) {
              seen.add(cid);
              cur.conversationIds.push(cid);
            }
          }
        }
      }
    }

    for (const t of ov.toolDistribution || []) {
      toolCounts.set(t.rawName, (toolCounts.get(t.rawName) || 0) + (t.count || 0));
    }
    for (const [date, tMap] of Object.entries(ov.dailyToolStats || {})) {
      if (!dailyToolStats[date]) dailyToolStats[date] = {};
      for (const [raw, cnt] of Object.entries(tMap)) {
        dailyToolStats[date][raw] = (dailyToolStats[date][raw] || 0) + (cnt || 0);
      }
    }

    for (const sa of ov.subagentDistribution || []) {
      const cur = subagentMap.get(sa.agentName);
      if (!cur) {
        subagentMap.set(sa.agentName, { ...sa });
      } else {
        cur.runs += sa.runs || 0;
        cur.requests += sa.requests || 0;
        cur.inputTok += sa.inputTok || 0;
        cur.outTok += sa.outTok || 0;
        cur.cacheRead += sa.cacheRead || 0;
        cur.thinkTok += sa.thinkTok || 0;
        cur.totalTokens += sa.totalTokens || 0;
      }
    }
    for (const [date, saMap] of Object.entries(ov.dailySubagentStats || {})) {
      if (!dailySubagentStats[date]) dailySubagentStats[date] = {};
      for (const [name, stat] of Object.entries(saMap)) {
        const cur = dailySubagentStats[date][name];
        if (!cur) {
          dailySubagentStats[date][name] = {
            ...stat,
            conversationIds: [...(stat.conversationIds || [])]
          };
        } else {
          cur.inTok += stat.inTok || 0;
          cur.outTok += stat.outTok || 0;
          cur.cacheRead += stat.cacheRead || 0;
          cur.thinkTok += stat.thinkTok || 0;
          cur.requests += stat.requests || 0;
          const seen = new Set(cur.conversationIds);
          for (const cid of stat.conversationIds || []) {
            if (!seen.has(cid)) {
              seen.add(cid);
              cur.conversationIds.push(cid);
            }
          }
          cur.runs = cur.conversationIds.length;
        }
      }
    }

    for (const acc of ov.accountDistribution || []) {
      const cur = accountMap.get(acc.account);
      if (!cur) {
        accountMap.set(acc.account, {
          ...acc,
          activeClients: acc.activeClients ? [...acc.activeClients] : undefined
        });
      } else {
        cur.totalTokens += acc.totalTokens || 0;
        cur.cost = (cur.cost || 0) + (acc.cost || 0);
        cur.inputTok += acc.inputTok || 0;
        cur.outTok += acc.outTok || 0;
        cur.cacheRead += acc.cacheRead || 0;
        cur.thinkTok += acc.thinkTok || 0;
        cur.requests += acc.requests || 0;
        cur.conversationCount += acc.conversationCount || 0;
        cur.isCurrent = Boolean(cur.isCurrent || acc.isCurrent);
        if (acc.activeClients?.length) {
          const set = new Set([...(cur.activeClients || []), ...acc.activeClients]);
          cur.activeClients = Array.from(set);
        }
        if (acc.quotaCapacity && (!cur.quotaCapacity || acc.quotaCapacity.status === 'calibrated')) {
          cur.quotaCapacity = acc.quotaCapacity;
        }
        if (acc.planName && !cur.planName) cur.planName = acc.planName;
        if (acc.userTier && !cur.userTier) cur.userTier = acc.userTier;
        if (acc.planDetails && !cur.planDetails) cur.planDetails = acc.planDetails;
      }
    }
    for (const [date, aMap] of Object.entries(ov.dailyAccountStats || {})) {
      if (!dailyAccountStats[date]) dailyAccountStats[date] = {};
      for (const [acc, stat] of Object.entries(aMap)) {
        const cur = dailyAccountStats[date][acc];
        if (!cur) {
          dailyAccountStats[date][acc] = {
            ...stat,
            conversationIds: [...(stat.conversationIds || [])]
          };
        } else {
          cur.cost = (cur.cost || 0) + (stat.cost || 0);
          cur.inTok += stat.inTok || 0;
          cur.outTok += stat.outTok || 0;
          cur.cacheRead += stat.cacheRead || 0;
          cur.cacheWrite = (cur.cacheWrite || 0) + (stat.cacheWrite || 0);
          cur.thinkTok += stat.thinkTok || 0;
          cur.requests += stat.requests || 0;
          const seen = new Set(cur.conversationIds);
          for (const cid of stat.conversationIds || []) {
            if (!seen.has(cid)) {
              seen.add(cid);
              cur.conversationIds.push(cid);
            }
          }
        }
      }
    }
    for (const [hour, aMap] of Object.entries(ov.hourlyAccountStats || {})) {
      if (!hourlyAccountStats[hour]) hourlyAccountStats[hour] = {};
      for (const [acc, stat] of Object.entries(aMap)) {
        const cur = hourlyAccountStats[hour][acc];
        if (!cur) {
          hourlyAccountStats[hour][acc] = { ...stat };
        } else {
          cur.cost = (cur.cost || 0) + (stat.cost || 0);
          cur.inTok += stat.inTok || 0;
          cur.outTok += stat.outTok || 0;
          cur.cacheRead += stat.cacheRead || 0;
          cur.cacheWrite = (cur.cacheWrite || 0) + (stat.cacheWrite || 0);
          cur.thinkTok += stat.thinkTok || 0;
          cur.requests += stat.requests || 0;
        }
      }
    }

    for (const s of ov.sources || []) {
      const cur = sourceMap.get(s.source);
      if (!cur) {
        sourceMap.set(s.source, { ...s });
      } else {
        cur.requests += s.requests || 0;
        cur.conversations += s.conversations || 0;
        cur.totalTokens += s.totalTokens || 0;
      }
    }
  }

  const timeRangeSeries = Array.from(dailyMap.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((day, idx, arr) => ({
      ...day,
      latencySamples: day.latencySamples?.length
        ? downsampleSamples(day.latencySamples, arr.length - idx <= 14 ? 120 : 24)
        : undefined
    }));

  const hourlySeries = Array.from(hourlyMap.values()).sort((a, b) =>
    a.hourKey.localeCompare(b.hourKey)
  );

  const modelDistribution: ModelTokenStat[] = Array.from(modelAgg.values())
    .map((m) => ({
      modelId: m.modelId,
      modelName: m.modelName,
      totalTokens: m.inputTok + m.outTok + m.cacheRead,
      inputTok: m.inputTok,
      outTok: m.outTok,
      cacheRead: m.cacheRead,
      thinkTok: m.thinkTok,
      requests: m.requests,
      avgTps: computeWeightedTps(m.effOutTok, m.effSec),
      avgTtft: m.requests > 0 ? Math.round((m.ttftWeightedSum / m.requests) * 100) / 100 : 0
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens);

  const projects = Array.from(projectMap.values()).sort(
    (a, b) => b.tokenCount - a.tokenCount || b.requests - a.requests
  );

  const topProjects = projects.slice(0, 10).map((p) => ({
    projectId: p.name,
    conversationCount: p.conversationCount,
    tokenCount: p.tokenCount
  }));

  const totalToolCount = Array.from(toolCounts.values()).reduce((a, b) => a + b, 0);
  const toolDistribution: ToolStatItem[] = Array.from(toolCounts.entries())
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

  const subagentDistribution = Array.from(subagentMap.values()).sort(
    (a, b) => b.totalTokens - a.totalTokens || b.runs - a.runs
  );

  const accountDistribution = Array.from(accountMap.values()).sort((a, b) => {
    if (a.isUntracked && !b.isUntracked) return 1;
    if (!a.isUntracked && b.isUntracked) return -1;
    const costDiff = (b.cost || 0) - (a.cost || 0);
    if (Math.abs(costDiff) > 0.0001) return costDiff;
    return b.totalTokens - a.totalTokens || b.requests - a.requests;
  });

  const sources = Array.from(sourceMap.values()).sort(
    (a, b) => b.totalTokens - a.totalTokens || b.requests - a.requests
  );

  const rawPrompt = inTok + cacheRead;
  const cacheEfficiency = rawPrompt > 0 ? Math.round((cacheRead / rawPrompt) * 1000) / 10 : 0;
  const avgTtft =
    globalTtftCount > 0 ? Math.round((globalTtftSum / globalTtftCount) * 100) / 100 : 0;
  const avgTokPerSec = computeWeightedTps(globalEffOut, globalEffSec);
  const p50TokPerSec = globalTpsHist.size > 0 ? computeP50FromHist(globalTpsHist) : avgTokPerSec;
  const avgTurnLatency =
    globalValidTurnCount > 0
      ? Math.round((globalTurnDurSum / globalValidTurnCount) * 100) / 100
      : 0;

  return {
    totalConversations,
    totalRequests,
    totalTokens: {
      input: inTok,
      output: outTok,
      cacheRead,
      thinking,
      total: inTok + outTok + cacheRead
    },
    cacheEfficiency,
    avgTtft,
    avgTokPerSec,
    p50TokPerSec,
    e2eTokPerSec: p50TokPerSec,
    avgTurnLatency,
    topProjects,
    projects,
    dailyProjectStats,
    timeRangeSeries,
    hourlySeries,
    modelDistribution,
    dailyModelStats,
    hourlyModelStats,
    toolDistribution,
    dailyToolStats,
    subagentDistribution,
    dailySubagentStats,
    accountDistribution,
    dailyAccountStats,
    hourlyAccountStats,
    sources
  };
}
