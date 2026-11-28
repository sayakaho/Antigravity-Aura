import {
  canonicalModelName,
  getModelColor,
  getModelPricingRates,
  resolveCanonicalModelId,
  type PricingTooltipModelEntry
} from '../catalog';
import {
  formatCompactNumber,
  formatDateLabel,
  formatFullDate,
  formatLocalDateKey
} from '../format';
import { computeStepTps, computeWeightedTps } from '../tps';
import type {
  DailySeriesPoint,
  GlobalAnalyticsOverview,
  HourlySeriesPoint,
  RangePerfFields,
  SessionAnalyticsData
} from '../../types';
import {
  resolveTimeFilterContext,
  type TimeFilterContext,
  type TimeRangeOption
} from './time-range';

export interface ChartColumnData {
  label: string;
  tooltipHeader: string;
  inputTok: number;
  outTok: number;
  cacheRead: number;
  ctx?: number;
  requests: number;
  subText?: string;
}

export interface ProcessedRangeMetrics {
  columns: ChartColumnData[];
  totalTokens: { input: number; output: number; cacheRead: number; thinking: number; total: number };
  totalRequests: number;
  userTurns: number;
  cacheEfficiency: number;
  avgTtft: number;
  avgTokPerSec: number;
  p50TokPerSec: number;
  avgTurnLatency: number;
}

export interface RangePerfResult {
  avgTokPerSec: number;
  p50TokPerSec: number;
  avgTtft: number;
  avgTurnLatency: number;
}

export interface CostAndSavings {
  actualCost: number;
  savedCost: number;
  savedRatio: number;
  modelBreakdown: PricingTooltipModelEntry[];
}

export function computeRangePerf(
  buckets: RangePerfFields[],
  requestsCount: number,
  overview: GlobalAnalyticsOverview
): RangePerfResult {
  if (requestsCount <= 0) {
    return { avgTokPerSec: 0, p50TokPerSec: 0, avgTtft: 0, avgTurnLatency: 0 };
  }

  let effOut = 0;
  let effSec = 0;
  let ttftSum = 0;
  let ttftCount = 0;
  let turnDurSum = 0;
  let validTurnCount = 0;
  const mergedHist: Record<number, number> = {};
  let histTotal = 0;
  let hasPerfFields = false;

  for (const b of buckets) {
    if (!b) continue;
    if (
      b.effSec !== undefined ||
      b.ttftCount !== undefined ||
      b.validTurnCount !== undefined ||
      b.tpsHist !== undefined
    ) {
      hasPerfFields = true;
    }
    effOut += b.effOutTok || 0;
    effSec += b.effSec || 0;
    ttftSum += b.ttftSum || 0;
    ttftCount += b.ttftCount || 0;
    turnDurSum += b.turnDurSum || 0;
    validTurnCount += b.validTurnCount || 0;
    if (b.tpsHist) {
      for (const [k, cnt] of Object.entries(b.tpsHist)) {
        const c = Number(cnt) || 0;
        if (c > 0) {
          const tpsVal = Number(k);
          mergedHist[tpsVal] = (mergedHist[tpsVal] || 0) + c;
          histTotal += c;
        }
      }
    }
  }

  if (!hasPerfFields) {
    return {
      avgTokPerSec: overview.avgTokPerSec,
      p50TokPerSec: overview.p50TokPerSec ?? overview.avgTokPerSec,
      avgTtft: overview.avgTtft,
      avgTurnLatency: overview.avgTurnLatency ?? 0
    };
  }

  const avgTokPerSec = effSec > 0 ? computeWeightedTps(effOut, effSec) : 0;

  let p50TokPerSec = avgTokPerSec;
  if (histTotal > 0) {
    const targetIdx = Math.floor(histTotal * 0.5);
    const keys = Object.keys(mergedHist)
      .map(Number)
      .sort((a, b) => a - b);
    let cum = 0;
    for (const k of keys) {
      cum += mergedHist[k];
      if (cum > targetIdx) {
        p50TokPerSec = k;
        break;
      }
    }
  }

  const avgTtft = ttftCount > 0 ? Math.round((ttftSum / ttftCount) * 100) / 100 : 0;
  const avgTurnLatency =
    validTurnCount > 0 ? Math.round((turnDurSum / validTurnCount) * 100) / 100 : 0;

  return { avgTokPerSec, p50TokPerSec, avgTtft, avgTurnLatency };
}

export function computeProcessedColumns(
  overview: GlobalAnalyticsOverview,
  timeContextOrRange: TimeFilterContext | TimeRangeOption,
  activeSessionData: SessionAnalyticsData | null,
  customStart = '',
  customEnd = '',
  now = new Date()
): ProcessedRangeMetrics {
  const timeCtx = resolveTimeFilterContext(timeContextOrRange, customStart, customEnd, now);
  const { range, startDate, endDate, dates: dateList } = timeCtx;
  const effectiveNow = timeCtx.now;

  if (range === 'session') {
    if (!activeSessionData || activeSessionData.steps.length === 0) {
      return {
        columns: [],
        totalTokens: { input: 0, output: 0, cacheRead: 0, thinking: 0, total: 0 },
        totalRequests: 0,
        userTurns: 0,
        cacheEfficiency: 0,
        avgTtft: 0,
        avgTokPerSec: 0,
        p50TokPerSec: 0,
        avgTurnLatency: 0
      };
    }

    const s = activeSessionData;
    const columns: ChartColumnData[] = s.steps.map((st) => {
      const ctx = st.ctx || st.inTok + st.cacheRead;
      const tps = computeStepTps(st.outTok, st.ttft, st.stream, st.totDur);
      return {
        label: `#${st.idx + 1}`,
        tooltipHeader: `Session Turn #${st.idx + 1}`,
        inputTok: st.inTok,
        outTok: st.outTok,
        cacheRead: st.cacheRead,
        ctx,
        requests: 1,
        subText: `Context: ${formatCompactNumber(ctx)} · Speed: ${Math.round(tps.displayTps)} tok/s`
      };
    });

    return {
      columns,
      totalTokens: s.totalTokens,
      totalRequests: s.totalRequests,
      userTurns: s.sessionTurns ?? s.steps.length,
      cacheEfficiency: s.cacheEfficiency,
      avgTtft: s.avgTtft,
      avgTokPerSec: s.avgTokPerSec,
      p50TokPerSec: s.p50TokPerSec ?? s.avgTokPerSec,
      avgTurnLatency: s.avgTurnLatency ?? 0
    };
  }

  if (range === 'today' || range === 'yesterday') {
    const targetDate =
      range === 'today'
        ? formatLocalDateKey(effectiveNow)
        : formatLocalDateKey(
            new Date(
              effectiveNow.getFullYear(),
              effectiveNow.getMonth(),
              effectiveNow.getDate() - 1
            )
          );

    const hourlyMap: Record<string, ChartColumnData> = {};
    const matchedHourlyBuckets: HourlySeriesPoint[] = [];

    for (let h = 0; h < 24; h++) {
      const hh = String(h).padStart(2, '0');
      const hourKey = `${targetDate} ${hh}:00`;
      hourlyMap[hourKey] = {
        label: `${hh}:00`,
        tooltipHeader: `${targetDate} ${hh}:00 - ${hh}:59`,
        inputTok: 0,
        outTok: 0,
        cacheRead: 0,
        requests: 0
      };
    }

    let thinkTok = 0;
    let userTurns = 0;
    for (const hItem of overview.hourlySeries || []) {
      if (hItem.hourKey && hItem.hourKey.startsWith(targetDate)) {
        matchedHourlyBuckets.push(hItem);
        thinkTok += hItem.thinkTok || 0;
        userTurns += hItem.userTurns || 0;
        const key = hItem.hourKey.slice(0, 16);
        if (hourlyMap[key]) {
          hourlyMap[key].inputTok += hItem.inputTok;
          hourlyMap[key].outTok += hItem.outTok;
          hourlyMap[key].cacheRead += hItem.cacheRead;
          hourlyMap[key].requests += hItem.requests;
        }
      }
    }

    const columns = Object.values(hourlyMap);
    let inTok = 0;
    let outTok = 0;
    let cacheTok = 0;
    let reqs = 0;
    for (const c of columns) {
      inTok += c.inputTok;
      outTok += c.outTok;
      cacheTok += c.cacheRead;
      reqs += c.requests;
    }

    const perf = computeRangePerf(matchedHourlyBuckets, reqs, overview);
    const totalTok = inTok + outTok + cacheTok;
    const rawTotal = inTok + cacheTok;
    const efficiency = reqs === 0 || rawTotal <= 0 ? 0 : (cacheTok / rawTotal) * 100;

    return {
      columns,
      totalTokens: {
        input: inTok,
        output: outTok,
        cacheRead: cacheTok,
        thinking: thinkTok,
        total: totalTok
      },
      totalRequests: reqs,
      userTurns,
      cacheEfficiency: efficiency,
      avgTtft: perf.avgTtft,
      avgTokPerSec: perf.avgTokPerSec,
      p50TokPerSec: perf.p50TokPerSec,
      avgTurnLatency: perf.avgTurnLatency
    };
  }

  const dateMap: Record<string, DailySeriesPoint> = {};
  for (const item of overview.timeRangeSeries || []) {
    if (item.date && !item.date.startsWith('0001')) {
      dateMap[item.date] = item;
    }
  }

  const startMs = new Date(`${startDate}T00:00:00`).getTime();
  const endMs = new Date(`${endDate}T00:00:00`).getTime();
  const daySpan = Math.round((endMs - startMs) / 86400000);

  let thinkTok = 0;
  let userTurns = 0;
  const matchedDailyBuckets: DailySeriesPoint[] = [];
  for (const dStr of dateList) {
    if (dateMap[dStr]) {
      matchedDailyBuckets.push(dateMap[dStr]);
      thinkTok += dateMap[dStr].thinkTok || 0;
      userTurns += dateMap[dStr].userTurns || 0;
    }
  }

  let columns: ChartColumnData[];
  if (daySpan > 90) {
    const weeklyMap: Record<string, ChartColumnData> = {};
    for (const dStr of dateList) {
      const item = dateMap[dStr];
      const d = new Date(`${dStr}T00:00:00`);
      const weekNum = Math.floor(d.getDate() / 7) + 1;
      const weekKey = `${dStr.slice(0, 7)} W${weekNum}`;
      if (!weeklyMap[weekKey]) {
        weeklyMap[weekKey] = {
          label: weekKey.slice(5),
          tooltipHeader: `Week of ${dStr}`,
          inputTok: 0,
          outTok: 0,
          cacheRead: 0,
          requests: 0
        };
      }
      if (item) {
        weeklyMap[weekKey].inputTok += item.inputTok;
        weeklyMap[weekKey].outTok += item.outTok;
        weeklyMap[weekKey].cacheRead += item.cacheRead;
        weeklyMap[weekKey].requests += item.requests;
      }
    }
    columns = Object.values(weeklyMap);
  } else {
    columns = dateList.map((dateStr) => {
      const item = dateMap[dateStr];
      return {
        label: formatDateLabel(dateStr),
        tooltipHeader: formatFullDate(dateStr),
        inputTok: item?.inputTok || 0,
        outTok: item?.outTok || 0,
        cacheRead: item?.cacheRead || 0,
        requests: item?.requests || 0
      };
    });
  }

  let inTok = 0;
  let outTok = 0;
  let cacheTok = 0;
  let reqs = 0;
  for (const c of columns) {
    inTok += c.inputTok;
    outTok += c.outTok;
    cacheTok += c.cacheRead;
    reqs += c.requests;
  }

  const totalTok = inTok + outTok + cacheTok;
  const rawTotal = inTok + cacheTok;
  const efficiency = reqs === 0 || rawTotal <= 0 ? 0 : (cacheTok / rawTotal) * 100;
  const perf = computeRangePerf(matchedDailyBuckets, reqs, overview);

  return {
    columns,
    totalTokens: {
      input: inTok,
      output: outTok,
      cacheRead: cacheTok,
      thinking: thinkTok,
      total: totalTok
    },
    totalRequests: reqs,
    userTurns,
    cacheEfficiency: efficiency,
    avgTtft: perf.avgTtft,
    avgTokPerSec: perf.avgTokPerSec,
    p50TokPerSec: perf.p50TokPerSec,
    avgTurnLatency: perf.avgTurnLatency
  };
}

export function computeApiCostAndSavings(
  metrics: ProcessedRangeMetrics,
  timeContextOrRange: TimeFilterContext | TimeRangeOption,
  overview: GlobalAnalyticsOverview | null,
  activeSessionData: SessionAnalyticsData | null,
  customStart = '',
  customEnd = '',
  now = new Date()
): CostAndSavings {
  const timeCtx = resolveTimeFilterContext(timeContextOrRange, customStart, customEnd, now);
  const { range, dates } = timeCtx;
  let actualCost = 0;
  let baselineCost = 0;

  const modelUsage = new Map<
    string,
    { modelId: string; modelName: string; inTok: number; outTok: number; cacheRead: number }
  >();

  const accumulateUsage = (
    modelId: string,
    modelName: string,
    inTok: number,
    outTok: number,
    cacheRead: number
  ): void => {
    const key = modelId || modelName;
    if (!key) return;
    let bucket = modelUsage.get(key);
    if (!bucket) {
      bucket = {
        modelId: modelId || key,
        modelName: modelName || canonicalModelName(key),
        inTok: 0,
        outTok: 0,
        cacheRead: 0
      };
      modelUsage.set(key, bucket);
    }
    bucket.inTok += inTok;
    bucket.outTok += outTok;
    bucket.cacheRead += cacheRead;
  };

  if (range === 'session') {
    if (activeSessionData) {
      const sessionModels = (activeSessionData.models || []).filter(
        (m) => m.inputTok + m.outTok + m.cacheRead > 0 && !m.modelName.toLowerCase().includes('unknown')
      );
      if (sessionModels.length > 0) {
        for (const m of sessionModels) {
          const effName = m.modelName || canonicalModelName(m.modelId);
          const effId = resolveCanonicalModelId(m.modelId, effName);
          accumulateUsage(effId, effName, m.inputTok, m.outTok, m.cacheRead);
        }
      }
    }
  } else if (overview?.dailyModelStats) {
    for (const d of dates) {
      const dayModels = overview.dailyModelStats[d];
      if (!dayModels) continue;
      for (const [mKey, st] of Object.entries(dayModels)) {
        const mName = st.modelName || (mKey === st.modelId ? canonicalModelName(mKey) : mKey);
        const mId = resolveCanonicalModelId(st.modelId || mKey, mName);
        if (
          mId === 'unknown' ||
          !mKey ||
          mKey.toLowerCase().includes('unknown') ||
          mName.toLowerCase().includes('unknown') ||
          st.inTok + st.outTok + st.cacheRead === 0
        ) {
          continue;
        }
        accumulateUsage(mId, mName, st.inTok, st.outTok, st.cacheRead);
      }
    }
  }

  const modelBreakdown: PricingTooltipModelEntry[] = [];
  if (modelUsage.size > 0) {
    const usedColors = new Set<string>();
    const sortedBuckets = Array.from(modelUsage.values()).sort(
      (a, b) => b.inTok + b.outTok + b.cacheRead - (a.inTok + a.outTok + a.cacheRead)
    );
    sortedBuckets.forEach((b, idx) => {
      const rates = getModelPricingRates(b.modelId, b.modelName);
      const cost =
        (b.inTok * rates.inputRate + b.outTok * rates.outputRate + b.cacheRead * rates.cacheRate) /
        1_000_000;
      const base =
        ((b.inTok + b.cacheRead) * rates.inputRate + b.outTok * rates.outputRate) / 1_000_000;
      actualCost += cost;
      baselineCost += base;
      modelBreakdown.push({
        modelId: b.modelId,
        modelName: b.modelName,
        color: getModelColor(b.modelId || b.modelName, idx, usedColors),
        rates,
        cost,
        tokens: b.inTok + b.outTok + b.cacheRead
      });
    });
    modelBreakdown.sort((a, b) => (b.cost || 0) - (a.cost || 0) || (b.tokens || 0) - (a.tokens || 0));
  } else if (
    (range === 'session' && activeSessionData && metrics.totalTokens.total > 0) ||
    (range !== 'session' && metrics.totalTokens.total > 0 && !overview?.dailyModelStats)
  ) {
    const rates = getModelPricingRates('gemini-3.8-flash');
    actualCost =
      (metrics.totalTokens.input * rates.inputRate +
        metrics.totalTokens.output * rates.outputRate +
        metrics.totalTokens.cacheRead * rates.cacheRate) /
      1_000_000;
    baselineCost =
      ((metrics.totalTokens.input + metrics.totalTokens.cacheRead) * rates.inputRate +
        metrics.totalTokens.output * rates.outputRate) /
      1_000_000;
  }

  const savedCost = Math.max(0, baselineCost - actualCost);
  const savedRatio = baselineCost > 0 ? (savedCost / baselineCost) * 100 : 0;
  return { actualCost, savedCost, savedRatio, modelBreakdown };
}
