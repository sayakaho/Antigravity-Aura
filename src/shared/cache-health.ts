import type { CacheHealthSummary, ConversationStepMetric } from '../types';

export interface OverviewStepPoint extends ConversationStepMetric {
  effectiveCtx: number;
  isActionTurn: boolean;
  cacheHitRate: number | null;
  isCacheBreak: boolean;
}

export type CacheHealthTier = 'neutral' | 'healthy' | 'degraded' | 'break';

export function buildSessionOverviewSeries(steps: ConversationStepMetric[]): OverviewStepPoint[] {
  let lastValidCtx = 0;
  let prevLlmHitRate: number | null = null;
  let prevLlmPromptTok = 0;
  let prevLlmInTok = 0;

  return steps.map((st) => {
    const promptTok = st.inTok + st.cacheRead;
    const rawCtx = st.ctx || promptTok;
    const isActionTurn = rawCtx === 0 && st.inTok === 0 && st.outTok === 0 && st.cacheRead === 0;

    if (isActionTurn) {
      return {
        ...st,
        effectiveCtx: lastValidCtx,
        isActionTurn: true,
        cacheHitRate: null,
        isCacheBreak: false
      };
    }

    lastValidCtx = rawCtx;
    const cacheHitRate =
      promptTok > 0 ? Math.max(0, Math.min(100, (st.cacheRead / promptTok) * 100)) : null;

    const isCacheBreak =
      cacheHitRate !== null &&
      prevLlmHitRate !== null &&
      prevLlmPromptTok >= 2000 &&
      prevLlmHitRate >= 40 &&
      st.inTok >= 2000 &&
      (cacheHitRate <= 20 || (prevLlmHitRate - cacheHitRate >= 45 && st.inTok > prevLlmInTok));

    if (cacheHitRate !== null && promptTok > 0) {
      prevLlmHitRate = cacheHitRate;
      prevLlmPromptTok = promptTok;
      prevLlmInTok = st.inTok;
    }

    return {
      ...st,
      effectiveCtx: rawCtx,
      isActionTurn: false,
      cacheHitRate,
      isCacheBreak
    };
  });
}

/** 逐 turn 健康分级；Action turn 沿用上一档，首个 LLM turn 仅判定 neutral / healthy。 */
export function classifyCacheHealthTiers(steps: OverviewStepPoint[]): CacheHealthTier[] {
  let hasSeenLlmTurn = false;
  let lastTier: CacheHealthTier = 'neutral';
  return steps.map((st) => {
    if (st.isActionTurn || st.cacheHitRate === null) {
      return lastTier;
    }
    let tier: CacheHealthTier;
    if (!hasSeenLlmTurn) {
      hasSeenLlmTurn = true;
      tier = st.cacheHitRate >= 75 ? 'healthy' : 'neutral';
    } else if (st.isCacheBreak || st.cacheHitRate < 35) {
      tier = 'break';
    } else if (st.cacheHitRate < 75) {
      tier = 'degraded';
    } else {
      tier = 'healthy';
    }
    lastTier = tier;
    return tier;
  });
}

const TIER_SEVERITY: Record<CacheHealthTier, number> = {
  neutral: 0,
  healthy: 1,
  degraded: 2,
  break: 3
};

export const CACHE_HEALTH_MAX_POINTS = 120;

/**
 * 生成 Overview 卡片使用的紧凑缓存健康摘要；超过 maxPoints 时按桶均值降采样，桶内取最严重的分级。
 */
export function summarizeCacheHealth(
  steps: ConversationStepMetric[],
  maxPoints = CACHE_HEALTH_MAX_POINTS
): CacheHealthSummary | null {
  const series = buildSessionOverviewSeries(steps).filter((s) => !s.isActionTurn);
  if (series.length === 0) return null;

  const tiers = classifyCacheHealthTiers(series);
  const hits = series.map((s) => s.cacheHitRate ?? 0);
  const breakCount = series.filter((s) => s.isCacheBreak).length;

  let outHits = hits;
  let outTiers = tiers;
  if (series.length > maxPoints) {
    const bucketSize = series.length / maxPoints;
    outHits = [];
    outTiers = [];
    for (let b = 0; b < maxPoints; b++) {
      const from = Math.floor(b * bucketSize);
      const to = Math.max(from + 1, Math.floor((b + 1) * bucketSize));
      let sum = 0;
      let worst: CacheHealthTier = 'neutral';
      for (let i = from; i < to; i++) {
        sum += hits[i];
        if (TIER_SEVERITY[tiers[i]] > TIER_SEVERITY[worst]) worst = tiers[i];
      }
      outHits.push(sum / (to - from));
      outTiers.push(worst);
    }
  }

  return {
    hits: outHits.map((h) => Math.round(h * 10) / 10),
    tiers: outTiers,
    turnCount: series.length,
    breakCount
  };
}
