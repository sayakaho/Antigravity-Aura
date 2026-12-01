import { describe, expect, test } from 'bun:test';
import { buildOverviewViewModel } from '../src/shared/analytics/overview-model';
import {
  computeApiCostAndSavings,
  computeProcessedColumns,
  computeRangePerf
} from '../src/shared/analytics/range-metrics';
import { createTimeFilterContext } from '../src/shared/analytics/time-range';
import {
  alignLocalBucketStartSec,
  buildSessionSpeedTimeline,
  computeBucketTps,
  computeStepTps,
  computeWeightedTps
} from '../src/shared/tps';
import { getModelPricingRates } from '../src/shared/pricing';
import type { GlobalAnalyticsOverview, SessionAnalyticsData } from '../src/types';

function makeOverviewFixture(): GlobalAnalyticsOverview {
  return {
    totalConversations: 2,
    totalRequests: 6,
    totalTokens: { input: 6000, output: 1500, cacheRead: 12000, thinking: 200, total: 19500 },
    cacheEfficiency: 66.7,
    avgTtft: 3.0,
    avgTokPerSec: 120,
    p50TokPerSec: 115,
    avgTurnLatency: 6.5,
    topProjects: [],
    timeRangeSeries: [
      {
        date: '2026-11-01',
        inputTok: 2000,
        outTok: 500,
        cacheRead: 4000,
        requests: 2,
        effOutTok: 500,
        effSec: 5,
        ttftSum: 2.0,
        ttftCount: 2,
        turnDurSum: 6.0,
        validTurnCount: 2,
        tpsHist: { '100': 2 }
      },
      {
        date: '2026-11-09',
        inputTok: 4000,
        outTok: 1000,
        cacheRead: 8000,
        requests: 4,
        effOutTok: 1000,
        effSec: 5,
        ttftSum: 10.0,
        ttftCount: 2,
        turnDurSum: 14.0,
        validTurnCount: 2,
        tpsHist: { '200': 2 }
      }
    ],
    hourlySeries: [
      {
        hourKey: '2026-11-09 10:00',
        inputTok: 4000,
        outTok: 1000,
        cacheRead: 8000,
        requests: 4,
        effOutTok: 1000,
        effSec: 5,
        ttftSum: 10.0,
        ttftCount: 2,
        turnDurSum: 14.0,
        validTurnCount: 2,
        tpsHist: { '200': 2 }
      }
    ],
    modelDistribution: [],
    dailyModelStats: {
      '2026-11-09': {
        'Gemini 3.8 Flash': {
          modelId: 'gemini-3.8-flash',
          inTok: 4000,
          outTok: 1000,
          cacheRead: 8000,
          thinkTok: 0,
          streamSec: 5,
          ttftSec: 10,
          effOutTok: 1000,
          effSec: 5,
          requests: 4
        }
      }
    },
    hourlyModelStats: {},
    toolDistribution: [],
    dailyToolStats: {}
  };
}

describe('Unified TPS & Analytics Metrics', () => {
  test('computeStepTps follows unified capsule rule (stream in (0, 600] else E2E)', () => {
    const normalStream = computeStepTps(500, 1.0, 5.0);
    expect(normalStream.usedStream).toBe(true);
    expect(normalStream.displayTps).toBe(100);
    expect(normalStream.effectiveSec).toBe(5.0);

    const shortStream = computeStepTps(200, 1.9, 0.1);
    expect(shortStream.usedStream).toBe(false);
    expect(shortStream.e2eTps).toBeCloseTo(100, 6);
    expect(shortStream.displayTps).toBeCloseTo(100, 6);
    expect(shortStream.effectiveSec).toBe(2.0);

    const burstStream = computeStepTps(400, 1.5, 0.5); // 800 > 600 cap
    expect(burstStream.usedStream).toBe(false);
    expect(burstStream.displayTps).toBeCloseTo(200, 6);
    expect(burstStream.effectiveSec).toBe(2.0);
  });

  test('computeWeightedTps and computeBucketTps agree on token-weighted rate', () => {
    expect(computeWeightedTps(1500, 10)).toBe(150);
    expect(computeBucketTps({ effOutTok: 1000, effSec: 4 })).toBe(250);
    expect(computeBucketTps({ outTok: 200, ttftSec: 1, streamSec: 2 })).toBe(100);
  });

  test('computeRangePerf dynamically recalculates TPS & TTFT across ranges', () => {
    const overview = makeOverviewFixture();
    const fixedNow = new Date('2026-11-09T12:00:00');

    const todayMetrics = computeProcessedColumns(overview, 'today', null, '', '', fixedNow);
    expect(todayMetrics.avgTokPerSec).toBe(200);
    expect(todayMetrics.p50TokPerSec).toBe(200);
    expect(todayMetrics.avgTtft).toBe(5.0);
    expect(todayMetrics.avgTurnLatency).toBe(7.0);

    const day1Only = computeProcessedColumns(
      overview,
      'custom',
      null,
      '2026-11-01',
      '2026-11-01',
      fixedNow
    );
    expect(day1Only.avgTokPerSec).toBe(100);
    expect(day1Only.p50TokPerSec).toBe(100);
    expect(day1Only.avgTtft).toBe(1.0);
    expect(day1Only.avgTurnLatency).toBe(3.0);

    const zeroReq = computeRangePerf(overview.timeRangeSeries, 0, overview);
    expect(zeroReq).toEqual({ avgTokPerSec: 0, p50TokPerSec: 0, avgTtft: 0, avgTurnLatency: 0 });
  });

  test('computeApiCostAndSavings uses session model pricing rather than hardcoded Flash', () => {
    const overview = makeOverviewFixture();
    const session: SessionAnalyticsData = {
      cascadeId: '00000000-0000-0000-0000-000000000001',
      totalTokens: { input: 1_000_000, output: 1_000_000, cacheRead: 0, thinking: 0, total: 2_000_000 },
      totalRequests: 1,
      cacheEfficiency: 0,
      avgTtft: 1.0,
      avgTokPerSec: 100,
      steps: [
        {
          idx: 0,
          inTok: 1_000_000,
          outTok: 1_000_000,
          cacheRead: 0,
          ctx: 1_000_000,
          thinkTok: 0,
          respTok: 1_000_000,
          ttft: 1.0,
          stream: 10.0,
          totDur: 11.0
        }
      ],
      models: [
        {
          modelId: 'claude-opus-4-6-thinking',
          modelName: 'Claude Opus 4.6 Thinking',
          totalTokens: 2_000_000,
          inputTok: 1_000_000,
          outTok: 1_000_000,
          cacheRead: 0,
          thinkTok: 0,
          requests: 1,
          avgTps: 100,
          avgTtft: 1.0
        }
      ]
    };

    const metrics = computeProcessedColumns(overview, 'session', session);
    const cost = computeApiCostAndSavings(metrics, 'session', overview, session);
    const expectedRates = getModelPricingRates('claude-opus-4-6-thinking');
    const expectedCost =
      (1_000_000 * expectedRates.inputRate + 1_000_000 * expectedRates.outputRate) / 1_000_000;
    expect(cost.actualCost).toBeCloseTo(expectedCost, 5);
    expect(cost.actualCost).not.toBeCloseTo(4.5, 2);
    expect(cost.modelBreakdown.length).toBe(1);
    expect(cost.modelBreakdown[0].modelName).toBe('Claude Opus 4.6 Thinking');
  });

  test('computeProcessedColumns aggregates ranges >90 days into weekly buckets and handles empty custom dates', () => {
    const overview = makeOverviewFixture();
    const longRange = computeProcessedColumns(
      overview,
      'custom',
      null,
      '2026-01-01',
      '2026-06-01'
    );
    expect(longRange.columns.some((c) => c.label.includes('W'))).toBe(true);

    const emptyCustom = computeProcessedColumns(
      overview,
      'custom',
      null,
      '',
      '',
      new Date('2026-11-09T12:00:00')
    );
    expect(emptyCustom.columns.length).toBe(30);
  });

  test('buildOverviewViewModel keeps distinct modelIds separate with consistent colors and latency samples across ranges', () => {
    const overview = makeOverviewFixture();
    overview.dailyModelStats['2026-11-09'] = {
      'gemini-3.8-flash-s': {
        modelId: 'gemini-3.8-flash-s',
        modelName: 'Gemini 3.8 Flash (High)',
        inTok: 14000,
        outTok: 581,
        cacheRead: 0,
        thinkTok: 482,
        streamSec: 4.76,
        ttftSec: 1.0,
        effOutTok: 581,
        effSec: 4.76,
        requests: 1
      },
      'gemini-3.8-flash-n': {
        modelId: 'gemini-3.8-flash-n',
        modelName: 'Gemini 3.8 Flash (High)',
        inTok: 8000,
        outTok: 300,
        cacheRead: 4000,
        thinkTok: 0,
        streamSec: 3.0,
        ttftSec: 1.0,
        effOutTok: 300,
        effSec: 3.0,
        requests: 2
      }
    };
    overview.timeRangeSeries[0].latencySamples = [
      { ts: 1793500000, ttft: 1.0, totDur: 3.0, stream: 2.0, outTok: 200, speed: 100 }
    ];
    overview.timeRangeSeries[1].latencySamples = [
      { ts: 1794190000, ttft: 4.0, totDur: 8.0, stream: 4.0, outTok: 400, speed: 100 },
      { ts: 1794190300, ttft: 6.0, totDur: 12.0, stream: 6.0, outTok: 600, speed: 100 }
    ];

    const fixedNow = new Date('2026-11-09T12:00:00');
    const customVm = buildOverviewViewModel(overview, null, {
      range: 'custom',
      customStart: '2026-11-09',
      customEnd: '2026-11-09',
      now: fixedNow
    });
    expect(customVm!.models).toHaveLength(2);
    expect(customVm!.models.map((m) => m.modelId)).toEqual(['gemini-3.8-flash-s', 'gemini-3.8-flash-n']);
    expect(customVm!.models[0].totalTokens).toBe(14581);
    expect(customVm!.models[1].totalTokens).toBe(12300);

    const todayVm = buildOverviewViewModel(overview, null, { range: 'today', now: fixedNow });
    expect(todayVm!.scatterSamples).toHaveLength(2);

    const day1Vm = buildOverviewViewModel(overview, null, {
      range: 'custom',
      customStart: '2026-11-01',
      customEnd: '2026-11-01',
      now: fixedNow
    });
    expect(day1Vm!.scatterSamples).toHaveLength(1);

    const yesterdayVm = buildOverviewViewModel(overview, null, { range: 'yesterday', now: fixedNow });
    expect(yesterdayVm!.scatterSamples).toHaveLength(0);
  });

  test('buildSessionSpeedTimeline adapts granularity via active buckets, aligns to local clock, and aggregates weighted TPS', () => {
    const baseSec = Math.floor(new Date('2026-11-10T10:00:12').getTime() / 1000);
    const burst2Sec = baseSec + 14 * 3600 + 45;
    const timeline = buildSessionSpeedTimeline([
      { ts: baseSec, modelId: 'gemini-3.8-flash-s', modelName: 'Gemini 3.8 Flash (High)', effOutTok: 400, effSec: 2 },
      { ts: baseSec + 10, modelId: 'gemini-3.8-flash-s', modelName: 'Gemini 3.8 Flash (High)', effOutTok: 200, effSec: 4 },
      { ts: baseSec + 35, modelId: 'gemini-3.8-flash-n', modelName: 'Gemini 3.8 Flash (High)', effOutTok: 140, effSec: 2 },
      { ts: burst2Sec, modelId: 'gemini-3.8-flash-s', modelName: 'Gemini 3.8 Flash (High)', effOutTok: 500, effSec: 2 },
      { ts: 123, modelId: 'gemini-3.8-flash-s', modelName: 'Gemini 3.8 Flash (High)', effOutTok: 100, effSec: 1 },
      { ts: baseSec, modelId: 'unknown', modelName: 'Unknown Model', effOutTok: 100, effSec: 1 }
    ]);

    expect(timeline).toBeDefined();
    expect(timeline!.bucketSizeSec).toBe(30);
    expect(timeline!.slots.length).toBe(3);
    expect(timeline!.slots[0].bucketStartSec).toBe(alignLocalBucketStartSec(baseSec, 30));

    const firstStat = timeline!.slots[0].models['gemini-3.8-flash-s'];
    expect(firstStat.requests).toBe(2);
    expect(computeBucketTps(firstStat)).toBe(100);

    const denseSamples = Array.from({ length: 100 }, (_, i) => ({
      ts: baseSec + i * 30,
      modelId: 'gemini-3.8-flash-s',
      modelName: 'Gemini 3.8 Flash (High)',
      effOutTok: 300,
      effSec: 2
    }));
    const denseTimeline = buildSessionSpeedTimeline(denseSamples);
    expect(denseTimeline).toBeDefined();
    expect(denseTimeline!.bucketSizeSec).toBe(120);
    expect(denseTimeline!.slots.length).toBeLessThanOrEqual(36);
  });

  test('range metrics scope userTurns, thinking tokens, and session empty model/tool/cost without global fallback', () => {
    const overview = makeOverviewFixture();
    overview.totalConversations = 99;
    overview.totalTokens.thinking = 777;
    overview.timeRangeSeries[0].thinkTok = 50;
    overview.timeRangeSeries[0].userTurns = 3;
    overview.timeRangeSeries[1].thinkTok = 120;
    overview.timeRangeSeries[1].userTurns = 5;
    overview.hourlySeries![0].thinkTok = 120;
    overview.hourlySeries![0].userTurns = 5;
    overview.modelDistribution = [
      {
        modelId: 'global-only-model',
        modelName: 'Global Only Model',
        totalTokens: 1000,
        inputTok: 500,
        outTok: 500,
        cacheRead: 0,
        thinkTok: 0,
        requests: 1,
        avgTps: 100,
        avgTtft: 1
      }
    ];
    overview.toolDistribution = [
      {
        rawName: 'global_tool',
        name: 'Global Tool',
        category: 'File',
        color: '#3B82F6',
        count: 10,
        percentage: 100
      }
    ];

    const fixedNow = new Date('2026-11-09T12:00:00');
    const todayMetrics = computeProcessedColumns(overview, 'today', null, '', '', fixedNow);
    expect(todayMetrics.userTurns).toBe(5);
    expect(todayMetrics.totalTokens.thinking).toBe(120);

    const day1Metrics = computeProcessedColumns(
      overview,
      'custom',
      null,
      '2026-11-01',
      '2026-11-01',
      fixedNow
    );
    expect(day1Metrics.userTurns).toBe(3);
    expect(day1Metrics.totalTokens.thinking).toBe(50);

    const emptyYesterday = computeProcessedColumns(overview, 'yesterday', null, '', '', fixedNow);
    expect(emptyYesterday.userTurns).toBe(0);
    expect(emptyYesterday.totalTokens.thinking).toBe(0);

    const emptySession: SessionAnalyticsData = {
      cascadeId: '00000000-0000-0000-0000-000000000004',
      totalTokens: { input: 0, output: 0, cacheRead: 0, thinking: 0, total: 0 },
      totalRequests: 0,
      cacheEfficiency: 0,
      avgTtft: 0,
      avgTokPerSec: 0,
      steps: [],
      models: [],
      tools: []
    };

    const sessionCostWithNull = computeApiCostAndSavings(
      computeProcessedColumns(overview, 'session', null),
      'session',
      overview,
      null
    );
    expect(sessionCostWithNull.actualCost).toBe(0);

    const emptySessionVm = buildOverviewViewModel(overview, emptySession, { range: 'session', now: fixedNow });
    expect(emptySessionVm!.models).toEqual([]);
    expect(emptySessionVm!.tools).toEqual([]);
    expect(emptySessionVm!.speedSeries).toEqual([]);
  });

  test('unified TimeFilterContext passes smoothly to computeProcessedColumns & computeApiCostAndSavings', () => {
    const overview = makeOverviewFixture();
    const fixedNow = new Date('2026-11-09T12:00:00');
    const timeCtx = createTimeFilterContext('last-7-days', '', '', fixedNow);

    const fromCtx = computeProcessedColumns(overview, timeCtx, null);
    const fromLegacy = computeProcessedColumns(overview, 'last-7-days', null, '', '', fixedNow);

    expect(fromCtx.totalTokens).toEqual(fromLegacy.totalTokens);
    expect(fromCtx.totalRequests).toBe(fromLegacy.totalRequests);
    expect(fromCtx.columns.length).toBe(fromLegacy.columns.length);

    const costCtx = computeApiCostAndSavings(fromCtx, timeCtx, overview, null);
    const costLegacy = computeApiCostAndSavings(fromLegacy, 'last-7-days', overview, null, '', '', fixedNow);
    expect(costCtx).toEqual(costLegacy);
  });
});
