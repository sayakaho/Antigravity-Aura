import { describe, expect, test } from 'bun:test';
import { buildOverviewViewModel } from '../src/shared/analytics/overview-model';
import { computeProcessedColumns } from '../src/shared/analytics/range-metrics';
import { buildSessionOverviewSeries } from '../src/shared/cache-health';
import type { GlobalAnalyticsOverview, SessionAnalyticsData } from '../src/types';

function makeOverviewFixture(): GlobalAnalyticsOverview {
  return {
    totalConversations: 1,
    totalRequests: 5,
    totalTokens: { input: 24000, output: 2000, cacheRead: 22000, thinking: 0, total: 48000 },
    cacheEfficiency: 47.8,
    avgTtft: 1.0,
    avgTokPerSec: 120,
    topProjects: [],
    timeRangeSeries: [],
    hourlySeries: [],
    modelDistribution: [],
    dailyModelStats: {},
    hourlyModelStats: {},
    toolDistribution: [],
    dailyToolStats: {}
  };
}

function makeStep(idx: number, inTok: number, cacheRead: number, outTok = 300) {
  return {
    idx,
    inTok,
    outTok,
    cacheRead,
    ctx: inTok + cacheRead,
    thinkTok: 0,
    respTok: outTok,
    ttft: 0.8,
    stream: 2.0,
    totDur: 2.8
  };
}

function makeSessionFixture(steps: SessionAnalyticsData['steps']): SessionAnalyticsData {
  return {
    cascadeId: '00000000-0000-0000-0000-000000000099',
    totalTokens: {
      input: steps.reduce((s, x) => s + x.inTok, 0),
      output: steps.reduce((s, x) => s + x.outTok, 0),
      cacheRead: steps.reduce((s, x) => s + x.cacheRead, 0),
      thinking: 0,
      total: steps.reduce((s, x) => s + x.inTok + x.outTok + x.cacheRead, 0)
    },
    totalRequests: steps.length,
    cacheEfficiency: 50,
    avgTtft: 0.8,
    avgTokPerSec: 120,
    steps
  };
}

describe('Session Overview Cache Hit Rate & Turn Metrics', () => {
  test('buildSessionOverviewSeries computes hit rates, ignores action turns, and flags real cache breaks', () => {
    const series = buildSessionOverviewSeries([
      makeStep(0, 10000, 0), // cold start -> 0%, NOT a break
      makeStep(1, 1000, 10000), // 90.9%
      makeStep(2, 0, 0, 0), // action turn -> carries ctx, hitRate=null, NOT a break
      makeStep(3, 12000, 0), // cache break -> 0%, break=true
      makeStep(4, 1000, 12000), // recovered -> 92.3%
      makeStep(5, 15000, 85000) // huge user message while prefix stays cached -> 85%, NOT a break
    ]);

    expect(series[0].cacheHitRate).toBe(0);
    expect(series[0].isCacheBreak).toBe(false);

    expect(series[1].cacheHitRate).toBeCloseTo(90.91, 1);
    expect(series[1].isCacheBreak).toBe(false);

    expect(series[2].isActionTurn).toBe(true);
    expect(series[2].effectiveCtx).toBe(11000);
    expect(series[2].cacheHitRate).toBeNull();
    expect(series[2].isCacheBreak).toBe(false);

    expect(series[3].cacheHitRate).toBe(0);
    expect(series[3].isCacheBreak).toBe(true);

    expect(series[4].cacheHitRate).toBeCloseTo(92.31, 1);
    expect(series[4].isCacheBreak).toBe(false);

    expect(series[5].cacheHitRate).toBeCloseTo(85, 1);
    expect(series[5].isCacheBreak).toBe(false);
  });

  test('buildOverviewViewModel & computeProcessedColumns use sessionTurns and preserve thinking token breakdown', () => {
    const steps = [
      makeStep(0, 1000, 1000, 200),
      makeStep(1, 1000, 1000, 200),
      makeStep(2, 1000, 1000, 200),
      makeStep(3, 1000, 1000, 200),
      makeStep(4, 1000, 1000, 200)
    ];
    const session: SessionAnalyticsData = {
      ...makeSessionFixture(steps),
      totalTokens: { input: 5000, output: 1000, cacheRead: 4000, thinking: 0, total: 10000 },
      totalRequests: 5,
      sessionTurns: 2
    };
    const overview = makeOverviewFixture();
    const processed = computeProcessedColumns(overview, 'session', session);
    expect(processed.totalRequests).toBe(5);
    expect(processed.userTurns).toBe(2);

    const vm = buildOverviewViewModel(overview, session, { range: 'session' });
    expect(vm).not.toBeNull();
    expect(vm!.requests).toBe(5);
    expect(vm!.turns).toBe(2);
    expect(vm!.tokens.total).toBe(10000);
    expect(vm!.showCacheOverlay).toBe(true);

    const thinkingSession: SessionAnalyticsData = {
      ...session,
      totalTokens: { input: 19218, output: 672, cacheRead: 14606, thinking: 420, total: 34496 }
    };
    const thinkingVm = buildOverviewViewModel(overview, thinkingSession, { range: 'session' });
    expect(thinkingVm!.tokens.thinking).toBe(420);
    expect(thinkingVm!.tokens.cacheRead).toBe(14606);
    expect(thinkingVm!.tokens.output).toBe(672);
  });
});
