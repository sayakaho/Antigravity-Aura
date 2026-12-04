import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { buildOverviewViewModel, buildQuotaHeatmapData } from '../src/shared/analytics';
import { mergeKnownSources } from '../src/web/ui/requests-filter-helpers';
import type { GlobalAnalyticsOverview, SessionAnalyticsData } from '../src/types';

const SRC_ROOT = path.resolve(import.meta.dir, '..', 'src');

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTsFiles(full));
    } else if (entry.name.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

function makeOverview(): GlobalAnalyticsOverview {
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
    projects: [
      {
        projectKey: 'proj-all',
        name: 'AllTimeRepo',
        fullPath: '/all/repo',
        displayPath: '/all/repo',
        isWorkspace: true,
        conversationCount: 4,
        tokenCount: 99000,
        inputTok: 30000,
        outTok: 9000,
        cacheRead: 60000,
        requests: 20
      }
    ],
    timeRangeSeries: [
      {
        date: '2026-11-08',
        inputTok: 2000,
        outTok: 500,
        cacheRead: 4000,
        thinkTok: 50,
        requests: 2,
        userTurns: 1,
        effOutTok: 500,
        effSec: 5,
        ttftSum: 2.0,
        ttftCount: 2,
        turnDurSum: 6.0,
        validTurnCount: 2
      },
      {
        date: '2026-11-09',
        inputTok: 4000,
        outTok: 1000,
        cacheRead: 8000,
        thinkTok: 150,
        requests: 4,
        userTurns: 2,
        effOutTok: 1000,
        effSec: 5,
        ttftSum: 10.0,
        ttftCount: 2,
        turnDurSum: 14.0,
        validTurnCount: 2,
        latencySamples: [{ ts: 1700000100, ttft: 1.2, totDur: 4.5, stream: 3.3, outTok: 300, speed: 150 }]
      }
    ],
    hourlySeries: [
      {
        hourKey: '2026-11-09 10:00',
        inputTok: 4000,
        outTok: 1000,
        cacheRead: 8000,
        thinkTok: 150,
        requests: 4,
        userTurns: 2,
        effOutTok: 1000,
        effSec: 5,
        ttftSum: 10.0,
        ttftCount: 2,
        turnDurSum: 14.0,
        validTurnCount: 2
      }
    ],
    modelDistribution: [],
    dailyModelStats: {
      '2026-11-09': {
        'gemini-3.8-flash': {
          modelId: 'gemini-3.8-flash',
          modelName: 'Gemini 3.8 Flash',
          inTok: 4000,
          outTok: 1000,
          cacheRead: 8000,
          thinkTok: 150,
          streamSec: 5,
          ttftSec: 10,
          effOutTok: 1000,
          effSec: 5,
          requests: 4
        }
      }
    },
    hourlyModelStats: {
      '2026-11-09 10:00': {
        'gemini-3.8-flash': {
          modelId: 'gemini-3.8-flash',
          modelName: 'Gemini 3.8 Flash',
          inTok: 4000,
          outTok: 1000,
          cacheRead: 8000,
          thinkTok: 150,
          streamSec: 5,
          ttftSec: 10,
          effOutTok: 1000,
          effSec: 5,
          requests: 4
        }
      }
    },
    toolDistribution: [],
    dailyToolStats: {
      '2026-11-09': { read_file: 3, run_command: 1 }
    },
    dailyProjectStats: {
      '2026-11-09': {
        'proj-day': {
          projectKey: 'proj-day',
          name: 'DayRepo',
          fullPath: '/day/repo',
          displayPath: '/day/repo',
          isWorkspace: true,
          inTok: 4000,
          outTok: 1000,
          cacheRead: 8000,
          requests: 4,
          conversationIds: ['c1']
        }
      }
    },
    dailySubagentStats: {
      '2026-11-09': {
        research: {
          agentName: 'research',
          runs: 1,
          inTok: 100,
          outTok: 50,
          cacheRead: 200,
          thinkTok: 0,
          requests: 1,
          conversationIds: ['c1']
        }
      }
    },
    accountDistribution: [
      {
        account: 'all@example.com',
        totalTokens: 50000,
        cost: 2.5,
        inputTok: 10000,
        outTok: 5000,
        cacheRead: 35000,
        thinkTok: 0,
        requests: 10,
        conversationCount: 2
      }
    ],
    dailyAccountStats: {
      '2026-11-09': {
        'day@example.com': {
          account: 'day@example.com',
          inTok: 4000,
          outTok: 1000,
          cacheRead: 8000,
          thinkTok: 150,
          cost: 0.4,
          requests: 4,
          conversationIds: ['c1']
        }
      }
    }
  };
}

describe('Shared analytics ViewModel & architecture boundaries', () => {
  test('buildOverviewViewModel aggregates daily, hourly, scope, and session modes', () => {
    const overview = makeOverview();
    const fixedNow = new Date('2026-11-09T12:00:00');

    const weekly = buildOverviewViewModel(overview, null, {
      range: 'last-7-days',
      projectScope: 'follow',
      accountScope: 'follow',
      now: fixedNow
    });
    expect(weekly).not.toBeNull();
    expect(weekly!.tokens).toEqual({
      input: 6000,
      output: 1500,
      cacheRead: 12000,
      thinking: 200,
      total: 19500
    });
    expect(weekly!.requests).toBe(6);
    expect(weekly!.turns).toBe(3);
    expect(weekly!.avgTps).toBe(150);
    expect(weekly!.projects[0]?.projectKey).toBe('proj-day');
    expect(weekly!.accounts[0]?.account).toBe('day@example.com');
    expect(weekly!.tools[0]?.count).toBe(3);
    expect(weekly!.subagents[0]?.agentName).toBe('research');
    expect(weekly!.scatterSamples).toHaveLength(1);

    const hourlyAllTime = buildOverviewViewModel(overview, null, {
      range: 'today',
      projectScope: 'all-time',
      accountScope: 'all-time',
      now: fixedNow
    });
    expect(hourlyAllTime!.bars).toHaveLength(24);
    expect(hourlyAllTime!.speedSeries).toHaveLength(24);
    expect(hourlyAllTime!.projects[0]?.projectKey).toBe('proj-all');
    expect(hourlyAllTime!.accounts[0]?.account).toBe('all@example.com');

    const sess: SessionAnalyticsData = {
      cascadeId: 'sess-1',
      totalRequests: 1,
      sessionTurns: 1,
      totalTokens: { input: 500, output: 100, cacheRead: 1000, thinking: 20, total: 1600 },
      cacheEfficiency: 66.7,
      avgTtft: 1.0,
      avgTokPerSec: 100,
      steps: [
        {
          idx: 0,
          inTok: 500,
          outTok: 100,
          cacheRead: 1000,
          thinkTok: 20,
          respTok: 80,
          ctx: 1500,
          ttft: 1.0,
          stream: 1.0,
          totDur: 2.0
        }
      ],
      tools: [],
      models: []
    };
    const sessVm = buildOverviewViewModel(overview, sess, { range: 'session', now: fixedNow });
    expect(sessVm!.showCacheOverlay).toBe(true);
    expect(sessVm!.bars).toHaveLength(1);
    expect(sessVm!.scatterSamples).toHaveLength(1);

    // Empty range must not leak global all-time p50TokPerSec
    const emptyYesterday = buildOverviewViewModel(
      { ...overview, p50TokPerSec: 180 },
      null,
      { range: 'yesterday', now: fixedNow }
    );
    expect(emptyYesterday!.requests).toBe(0);
    expect(emptyYesterday!.p50Tps).toBe(0);
  });

  test('buildOverviewViewModel computes All Time range, KPI deltas, and timeline model/account stacks', () => {
    const overview = makeOverview();
    const fixedNow = new Date('2026-11-09T12:00:00');
    // Extend fixture with an earlier baseline day (2026-10-15) and prior-to-yesterday day (2026-11-07)
    const extended: GlobalAnalyticsOverview = {
      ...overview,
      timeRangeSeries: [
        {
          date: '2026-10-15',
          inputTok: 1000,
          outTok: 500,
          cacheRead: 2000,
          thinkTok: 50,
          requests: 2,
          userTurns: 1,
          effOutTok: 400,
          effSec: 4,
          ttftSum: 3.0,
          ttftCount: 2,
          turnDurSum: 6.0,
          validTurnCount: 1
        },
        {
          date: '2026-11-07',
          inputTok: 2000,
          outTok: 500,
          cacheRead: 4000,
          thinkTok: 50,
          requests: 2,
          userTurns: 1,
          effOutTok: 500,
          effSec: 5,
          ttftSum: 6.0,
          ttftCount: 2,
          turnDurSum: 8.0,
          validTurnCount: 1
        },
        ...overview.timeRangeSeries
      ],
      dailyModelStats: {
        '2026-10-15': {
          'claude-opus-4-6': {
            modelId: 'claude-opus-4-6',
            modelName: 'Claude Opus 4.6',
            inTok: 1000,
            outTok: 500,
            cacheRead: 2000,
            thinkTok: 50,
            streamSec: 4,
            ttftSec: 3.0,
            effOutTok: 400,
            effSec: 4,
            requests: 2
          }
        },
        '2026-11-07': {
          'claude-opus-4-6': {
            modelId: 'claude-opus-4-6',
            modelName: 'Claude Opus 4.6',
            inTok: 2000,
            outTok: 500,
            cacheRead: 4000,
            thinkTok: 50,
            streamSec: 5,
            ttftSec: 6.0,
            effOutTok: 500,
            effSec: 5,
            requests: 2
          }
        },
        ...overview.dailyModelStats
      },
      dailyAccountStats: {
        '2026-11-07': {
          'day@example.com': {
            account: 'day@example.com',
            inTok: 2000,
            outTok: 500,
            cacheRead: 4000,
            thinkTok: 50,
            cost: 0.2,
            requests: 2,
            conversationIds: ['c0']
          }
        },
        ...overview.dailyAccountStats
      }
    };

    const allTime = buildOverviewViewModel(extended, null, { range: 'all-time', now: fixedNow });
    expect(allTime).not.toBeNull();
    expect(allTime!.timeCtx.startDate).toBe('2026-10-15');
    expect(allTime!.timeCtx.endDate).toBe('2026-11-09');
    expect(allTime!.requests).toBe(10);
    expect(allTime!.deltas).toBeUndefined();
    const firstBar = allTime!.bars[0];
    const lastBar = allTime!.bars[allTime!.bars.length - 1];
    expect(firstBar.models?.[0]?.key).toBe('claude-opus-4-6');
    expect(lastBar.models?.[0]?.key).toBe('gemini-3.8-flash');
    expect(lastBar.accounts?.[0]?.key).toBe('day@example.com');
    expect(lastBar.cost).toBeGreaterThan(0);

    // Daily Today vs Yesterday deltas (Today 5.0s TTFT vs Yesterday 1.0s => slower TTFT is negative)
    const noHourly = {
      ...extended,
      hourlySeries: undefined,
      hourlyModelStats: undefined,
      hourlyAccountStats: undefined
    };
    const todaySingleDay = buildOverviewViewModel(noHourly, null, {
      range: 'today',
      now: fixedNow
    });
    expect(todaySingleDay!.deltas?.comparisonLabel).toBe('vs yesterday');
    expect(todaySingleDay!.deltas?.requests).toMatchObject({
      text: '+100%',
      direction: 'up',
      polarity: 'neutral'
    });
    expect(todaySingleDay!.deltas?.avgTtft).toMatchObject({
      text: '+4.00s',
      direction: 'up',
      polarity: 'negative'
    });
    expect(todaySingleDay!.deltas?.avgTps).toMatchObject({
      text: '+100%',
      direction: 'up',
      polarity: 'positive'
    });

    // Yesterday vs prior day: 1.0s TTFT vs 3.0s => faster TTFT is positive
    const yesterdayDelta = buildOverviewViewModel(noHourly, null, {
      range: 'yesterday',
      now: fixedNow
    });
    expect(yesterdayDelta!.deltas?.comparisonLabel).toBe('vs prior day');
    expect(yesterdayDelta!.deltas?.avgTtft).toMatchObject({
      text: '-2.00s',
      direction: 'down',
      polarity: 'positive'
    });
  });

  test('web app defaults to overview tab and caches overview view model', () => {
    const webIndex = fs.readFileSync(path.join(SRC_ROOT, 'web', 'index.ts'), 'utf8');
    expect(webIndex).toContain(
      "this.activeTab = this.webPrefs.defaultTab !== 'last' ? this.webPrefs.defaultTab : 'overview';"
    );
    expect(webIndex).toContain('visitedTabs.has(\'overview\')');

    const overviewView = fs.readFileSync(path.join(SRC_ROOT, 'web', 'views', 'overview-view.ts'), 'utf8');
    expect(overviewView).toContain('protected willUpdate(');
    expect(overviewView).toContain('content-visibility: auto');
    expect(overviewView).toContain("val: 'all-time'");
    expect(overviewView).toContain('kpi-delta');
    expect(overviewView).toContain('aura-quota-heatmap');
    expect(overviewView).toContain("this.accountScope === 'all-time'");
    expect(overviewView).toContain('accountViewMode');
    expect(overviewView).toContain('showAllTools');
    expect(overviewView).toContain('showAllProjects');

    const timelineChart = fs.readFileSync(
      path.join(SRC_ROOT, 'web', 'ui', 'charts', 'timeline-chart.ts'),
      'utf8'
    );
    expect(timelineChart).toContain('timeline-mode-change');
    expect(timelineChart).toContain('m3e-button-group');
    expect(timelineChart).toContain('m3e-filter-chip-set');
    expect(timelineChart).toContain('By Model');
    expect(timelineChart).toContain('By Account');
    expect(timelineChart).toContain('Cache Hit %');
    expect(timelineChart).toContain('cacheLineEnabled');

    const reqTrendChart = fs.readFileSync(
      path.join(SRC_ROOT, 'web', 'ui', 'charts', 'request-trend-chart.ts'),
      'utf8'
    );
    const speedTrendChart = fs.readFileSync(
      path.join(SRC_ROOT, 'web', 'ui', 'charts', 'speed-trend-chart.ts'),
      'utf8'
    );
    const scatterChart = fs.readFileSync(
      path.join(SRC_ROOT, 'web', 'ui', 'charts', 'latency-scatter-chart.ts'),
      'utf8'
    );
    for (const src of [timelineChart, reqTrendChart, speedTrendChart, scatterChart]) {
      expect(src).toContain('SHARED_CHART_TOOLBAR_STYLES');
      expect(src).toContain('role="toolbar"');
    }
    expect(reqTrendChart).toContain('m3e-button-group');
    expect(reqTrendChart).toContain('lineOverlayEnabled');
    expect(reqTrendChart).not.toContain('mode-pills');
    expect(speedTrendChart).toContain('focusedModelId');
    expect(speedTrendChart).toContain('Data Points');
    expect(scatterChart).toContain('m3e-button-group');
    expect(scatterChart).toContain('P95 Focus');
    expect(scatterChart).toContain('All Turns');

    const modelDonutCard = fs.readFileSync(
      path.join(SRC_ROOT, 'web', 'ui', 'charts', 'model-donut-card.ts'),
      'utf8'
    );
    const mixEcoCard = fs.readFileSync(
      path.join(SRC_ROOT, 'web', 'ui', 'charts', 'mix-ecosystem-card.ts'),
      'utf8'
    );
    const accountDonutCard = fs.readFileSync(
      path.join(SRC_ROOT, 'web', 'ui', 'charts', 'account-donut-card.ts'),
      'utf8'
    );
    const projectDonutCard = fs.readFileSync(
      path.join(SRC_ROOT, 'web', 'ui', 'charts', 'project-donut-card.ts'),
      'utf8'
    );
    expect(overviewView).toContain('<aura-model-donut-card');
    expect(overviewView).toContain('<aura-mix-ecosystem-card');
    expect(overviewView).toContain('<aura-account-donut-card');
    expect(overviewView).toContain('<aura-project-donut-card');
    for (const src of [modelDonutCard, mixEcoCard, accountDonutCard, projectDonutCard]) {
      expect(src).toContain('SHARED_CHART_TOOLBAR_STYLES');
      expect(src).toContain('SHARED_DONUT_CARD_STYLES');
      expect(src).toContain('renderConnectedToggleGroup');
      expect(src).toContain('role="toolbar"');
      expect(src).not.toContain('m3e-linear-progress-indicator');
    }
    expect(modelDonutCard).toContain('model-select');
    expect(modelDonutCard).toContain("value: 'cost'");
    expect(modelDonutCard).toContain("value: 'requests'");
    expect(mixEcoCard).toContain('Exclude Cache');
    expect(mixEcoCard).toContain('By Tool');
    expect(mixEcoCard).toContain('By Category');
    expect(mixEcoCard).toContain('m3e-filter-chip-set');
    expect(accountDonutCard).toContain('account-select');
    expect(accountDonutCard).toContain('account-scope-change');
    expect(accountDonutCard).toContain('account-view-change');
    expect(accountDonutCard).toContain("value: 'heatmap'");
    expect(projectDonutCard).toContain('project-select');
    expect(projectDonutCard).toContain('project-scope-change');
    expect(projectDonutCard).toContain('open-project-dir');
    expect(projectDonutCard).toContain("value: 'conversations'");

    const sessionsView = fs.readFileSync(
      path.join(SRC_ROOT, 'web', 'views', 'sessions-view.ts'),
      'utf8'
    );
    expect(sessionsView).toContain('open-session-overview');
    expect(sessionsView).toContain('Open in Session Overview');
    expect(webIndex).toContain('handleOpenSessionOverview');
    expect(webIndex).toContain('pinnedSessionId');
    expect(overviewView).toContain('openSessionOverview');
    expect(overviewView).toContain('clear-pinned-session');
  });

  test('buildOverviewViewModel preserves quota/plan metadata and buildQuotaHeatmapData builds 364-day grid', () => {
    const base = makeOverview();
    const richOverview: GlobalAnalyticsOverview = {
      ...base,
      accountDistribution: [
        {
          account: 'day@example.com',
          totalTokens: 13000,
          cost: 0.4,
          inputTok: 4000,
          outTok: 1000,
          cacheRead: 8000,
          thinkTok: 150,
          requests: 4,
          conversationCount: 1,
          isCurrent: true,
          activeClients: ['app', 'cli'],
          planName: 'Google AI Pro',
          planDetails: {
            planName: 'Google AI Pro',
            teamsTier: 'TEAMS_TIER_PRO',
            monthlyPromptCredits: 50000,
            monthlyFlowCredits: 150000
          },
          quotaCapacity: {
            status: 'calibrated',
            fiveHourCost: 35,
            sevenDayCost: 100,
            fiveHourFraction: 0.85,
            weeklyFraction: 0.92,
            history: [
              {
                timestamp: 1700000000,
                dateKey: '2026-11-08',
                fiveHourCost: 35,
                sevenDayCost: 100,
                deltaCost: 0.2,
                deltaTokens: 5000,
                planName: 'Google AI Pro'
              }
            ]
          }
        }
      ]
    };

    const fixedNow = new Date('2026-11-09T12:00:00');
    const vm = buildOverviewViewModel(richOverview, null, {
      range: 'last-7-days',
      projectScope: 'follow',
      accountScope: 'follow',
      now: fixedNow
    });
    expect(vm!.accounts[0]?.isCurrent).toBe(true);
    expect(vm!.accounts[0]?.activeClients).toEqual(['app', 'cli']);
    expect(vm!.accounts[0]?.quotaCapacity?.fiveHourFraction).toBe(0.85);
    expect(vm!.accounts[0]?.planDetails?.planName).toBe('Google AI Pro');
    expect(vm!.projects[0]?.fullPath).toBe('/day/repo');
    expect(vm!.projects[0]?.isWorkspace).toBe(true);
    expect(vm!.subagentSummary).toMatchObject({
      subagentTokens: 350,
      mainTokens: 19150,
      totalRuns: 1
    });
    expect(vm!.subagents[0]).toMatchObject({
      agentName: 'research',
      inputTok: 100,
      outTok: 50,
      cacheRead: 200
    });

    const heatmap = buildQuotaHeatmapData(richOverview, fixedNow);
    expect(heatmap.cells).toHaveLength(364);
    expect(heatmap.endDate).toBe('2026-11-09');
    const todayCell = heatmap.cells[heatmap.cells.length - 1];
    expect(todayCell.date).toBe('2026-11-09');
    expect(todayCell.hasActivity).toBe(true);
    expect(todayCell.cost).toBeCloseTo(0.4, 5);
    expect(todayCell.fiveHourCost).toBe(35);
    expect(todayCell.sevenDayCost).toBe(100);
    expect(todayCell.level).toBeGreaterThanOrEqual(1);
  });

  test('enforces clean dependency direction across web, panel, and shared/analytics', () => {
    const webFiles = walkTsFiles(path.join(SRC_ROOT, 'web'));
    for (const file of webFiles) {
      const code = fs.readFileSync(file, 'utf8');
      expect(code).not.toMatch(/from\s+['"][^'"]*panel\//);
    }

    const panelFiles = walkTsFiles(path.join(SRC_ROOT, 'panel'));
    for (const file of panelFiles) {
      const code = fs.readFileSync(file, 'utf8');
      expect(code).not.toMatch(/from\s+['"][^'"]*web\//);
    }

    const sharedAnalyticsFiles = walkTsFiles(path.join(SRC_ROOT, 'shared', 'analytics'));
    for (const file of sharedAnalyticsFiles) {
      const code = fs.readFileSync(file, 'utf8');
      expect(code).not.toMatch(/from\s+['"][^'"]*(panel|web|server|injection)\//);
      expect(code).not.toContain('document.');
      expect(code).not.toContain('window.');
    }

    const webUiFiles = walkTsFiles(path.join(SRC_ROOT, 'web', 'ui'));
    for (const file of webUiFiles) {
      const code = fs.readFileSync(file, 'utf8');
      expect(code).not.toMatch(/from\s+['"][^'"]*(views|components|data-client)/);
    }
  });

  test('mergeKnownSources preserves prior sources without hardcoded fallback and requests/chart chip sets are semantically split', () => {
    const initial = mergeKnownSources(
      [],
      [
        { source: 'app', label: 'Antigravity App', count: 12 },
        { source: 'cli', label: 'Antigravity CLI', count: 4 }
      ],
      ''
    );
    expect(initial.map((s) => s.source)).toEqual(['app', 'cli']);

    // Narrowing to one source or zero matches keeps known sources instead of vanishing or fabricating hardcoded ones
    const narrowed = mergeKnownSources(
      initial,
      [{ source: 'app', label: 'Antigravity App', count: 2 }],
      ''
    );
    expect(narrowed).toEqual([
      { source: 'app', label: 'Antigravity App', count: 2 },
      { source: 'cli', label: 'Antigravity CLI', count: 0 }
    ]);

    const emptyWithExternal = mergeKnownSources([], [], 'claude-code');
    expect(emptyWithExternal).toEqual([
      { source: 'claude-code', label: 'Claude Code', count: 0 }
    ]);

    const requestsView = fs.readFileSync(
      path.join(SRC_ROOT, 'web', 'views', 'requests-view.ts'),
      'utf8'
    );
    expect(requestsView).toContain('aria-label="Filter by cache status"');
    expect(requestsView).toContain('multi class="req-chip-set" aria-label="Filter by latency threshold"');
    expect(requestsView).toContain('aria-label="Filter by source"');
    expect(requestsView).toContain("if (filter.source !== undefined) this.sourceFilter = filter.source || '';");
    expect(requestsView).toContain('Healthy Cache');

    for (const chartRel of [
      'timeline-chart.ts',
      'speed-trend-chart.ts',
      'mix-ecosystem-card.ts',
      'request-trend-chart.ts'
    ]) {
      const chartSrc = fs.readFileSync(path.join(SRC_ROOT, 'web', 'ui', 'charts', chartRel), 'utf8');
      expect(chartSrc).toMatch(/<m3e-filter-chip-set[^>]*\bmulti\b[^>]*>[\s\S]*class="overlay-chip"/);
    }
  });
});
