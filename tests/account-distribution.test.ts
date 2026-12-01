import { describe, expect, test } from 'bun:test';
import { buildOverviewViewModel } from '../src/shared/analytics/overview-model';
import { buildQuotaHeatmapData } from '../src/shared/analytics/quota-heatmap';
import type { GlobalAnalyticsOverview, SessionAnalyticsData } from '../src/types';

function makeBaseOverview(): GlobalAnalyticsOverview {
  return {
    totalConversations: 2,
    totalRequests: 5,
    totalTokens: { input: 100, output: 50, cacheRead: 200, thinking: 0, total: 350 },
    cacheEfficiency: 66.7,
    avgTtft: 1.0,
    avgTokPerSec: 100,
    topProjects: [],
    projects: [],
    timeRangeSeries: [],
    modelDistribution: [],
    dailyModelStats: {},
    toolDistribution: [],
    dailyToolStats: {},
    accountDistribution: [
      {
        account: 'primary@example.com',
        totalTokens: 250,
        inputTok: 80,
        outTok: 40,
        cacheRead: 130,
        thinkTok: 0,
        requests: 4,
        conversationCount: 2,
        isCurrent: true,
        quotaCapacity: {
          fiveHourTokens: 500_000,
          sevenDayTokens: 3_500_000,
          status: 'calibrated'
        }
      },
      {
        account: 'secondary@example.com',
        totalTokens: 100,
        inputTok: 20,
        outTok: 10,
        cacheRead: 70,
        thinkTok: 0,
        requests: 1,
        conversationCount: 1,
        isCurrent: false
      }
    ],
    dailyAccountStats: {
      '2026-11-14': {
        'primary@example.com': {
          account: 'primary@example.com',
          inTok: 50,
          outTok: 25,
          cacheRead: 75,
          thinkTok: 0,
          requests: 2,
          conversationIds: ['c1']
        }
      },
      '2026-11-10': {
        'secondary@example.com': {
          account: 'secondary@example.com',
          inTok: 20,
          outTok: 10,
          cacheRead: 70,
          thinkTok: 0,
          requests: 1,
          conversationIds: ['c2']
        }
      }
    }
  };
}

describe('Account Token Consumption & Quota Model', () => {
  test('buildOverviewViewModel handles all-time scope, follow-range filtering, and session mode for accounts', () => {
    const overview = makeBaseOverview();

    const allTimeVm = buildOverviewViewModel(overview, null, {
      range: 'last-30-days',
      accountScope: 'all-time'
    });
    expect(allTimeVm!.accounts).toHaveLength(2);
    expect(allTimeVm!.accounts[0].account).toBe('primary@example.com');
    expect(allTimeVm!.accounts[0].totalTokens).toBe(250);
    expect(allTimeVm!.accounts[0].isCurrent).toBe(true);
    expect(allTimeVm!.accounts[1].account).toBe('secondary@example.com');
    expect(allTimeVm!.accounts[1].totalTokens).toBe(100);

    const fakeSession: SessionAnalyticsData = {
      cascadeId: 'c1',
      totalTokens: { input: 50, output: 25, cacheRead: 75, thinking: 0, total: 150 },
      totalRequests: 2,
      cacheEfficiency: 50,
      avgTtft: 1.0,
      avgTokPerSec: 100,
      steps: [],
      accounts: [
        {
          account: 'primary@example.com',
          totalTokens: 150,
          inputTok: 50,
          outTok: 25,
          cacheRead: 75,
          thinkTok: 0,
          requests: 2,
          conversationCount: 1,
          isCurrent: true
        }
      ]
    };

    const sessionVm = buildOverviewViewModel(overview, fakeSession, {
      range: 'session',
      accountScope: 'follow'
    });
    expect(sessionVm!.accounts).toHaveLength(1);
    expect(sessionVm!.accounts[0].account).toBe('primary@example.com');
    expect(sessionVm!.accounts[0].totalTokens).toBe(150);
    expect(sessionVm!.accounts[0].quotaCapacity?.fiveHourTokens).toBe(500_000);
  });

  test('buildOverviewViewModel filters account stats by date range in follow mode and propagates quota & client badges', () => {
    const overview = makeBaseOverview();
    overview.accountDistribution![0].activeClients = ['app'];
    overview.accountDistribution![1].activeClients = ['cli'];
    overview.accountDistribution![1].isCurrent = true;
    const fixedNow = new Date('2026-11-14T12:00:00Z');

    const last7Vm = buildOverviewViewModel(overview, null, {
      range: 'last-7-days',
      accountScope: 'follow',
      now: fixedNow
    });
    expect(last7Vm!.accounts).toHaveLength(2);
    expect(last7Vm!.accounts.find((a) => a.account === 'primary@example.com')?.activeClients).toEqual(['app']);
    expect(last7Vm!.accounts.find((a) => a.account === 'secondary@example.com')?.activeClients).toEqual(['cli']);

    const todayVm = buildOverviewViewModel(overview, null, {
      range: 'today',
      accountScope: 'follow',
      now: fixedNow
    });
    expect(todayVm!.accounts).toHaveLength(1);
    expect(todayVm!.accounts[0].account).toBe('primary@example.com');
    expect(todayVm!.accounts[0].totalTokens).toBe(150);
    expect(todayVm!.accounts[0].quotaCapacity?.fiveHourTokens).toBe(500_000);
    expect(todayVm!.accounts[0].quotaCapacity?.sevenDayTokens).toBe(3_500_000);
  });

  test('buildQuotaHeatmapData preserves per-account historical snapshots without overwriting with current account', () => {
    const fixedNow = new Date('2026-11-15T12:00:00Z');
    const overview = makeBaseOverview();
    overview.dailyAccountStats = {
      '2026-11-14': {
        'secondary@example.com': {
          account: 'secondary@example.com',
          cost: 12.0,
          inTok: 100_000,
          outTok: 50_000,
          cacheRead: 0,
          thinkTok: 0,
          requests: 3,
          conversationIds: ['c2']
        }
      },
      '2026-11-15': {
        'primary@example.com': {
          account: 'primary@example.com',
          cost: 8.0,
          inTok: 80_000,
          outTok: 20_000,
          cacheRead: 0,
          thinkTok: 0,
          requests: 2,
          conversationIds: ['c1']
        }
      }
    };
    overview.accountDistribution = [
      {
        account: 'primary@example.com',
        cost: 8.0,
        totalTokens: 100_000,
        inputTok: 80_000,
        outTok: 20_000,
        cacheRead: 0,
        thinkTok: 0,
        requests: 2,
        conversationCount: 1,
        isCurrent: true,
        quotaCapacity: {
          status: 'calibrated',
          fiveHourCost: 30.0,
          sevenDayCost: 110.0,
          history: [
            {
              timestamp: fixedNow.getTime(),
              dateKey: '2026-11-15',
              fiveHourCost: 30.0,
              sevenDayCost: 110.0,
              deltaCost: 0.5,
              deltaTokens: 100_000,
              planName: 'Pro',
              groupName: 'Gemini Models'
            }
          ]
        }
      },
      {
        account: 'secondary@example.com',
        cost: 12.0,
        totalTokens: 150_000,
        inputTok: 100_000,
        outTok: 50_000,
        cacheRead: 0,
        thinkTok: 0,
        requests: 3,
        conversationCount: 1,
        isCurrent: false,
        quotaCapacity: {
          status: 'calibrated',
          fiveHourCost: 22.0,
          sevenDayCost: 88.0,
          history: [
            {
              timestamp: fixedNow.getTime() - 86400 * 1000,
              dateKey: '2026-11-14',
              fiveHourCost: 22.0,
              sevenDayCost: 88.0,
              deltaCost: 0.4,
              deltaTokens: 150_000,
              planName: 'Pro',
              groupName: 'Gemini Models'
            }
          ]
        }
      }
    ];

    const heatmap = buildQuotaHeatmapData(overview, fixedNow);
    const yesterdayCell = heatmap.cells.find((c) => c.date === '2026-11-14');
    const todayCell = heatmap.cells.find((c) => c.date === '2026-11-15');
    expect(yesterdayCell?.fiveHourCost).toBe(22.0);
    expect(yesterdayCell?.sevenDayCost).toBe(88.0);
    expect(todayCell?.fiveHourCost).toBe(30.0);
    expect(todayCell?.sevenDayCost).toBe(110.0);
  });

  test('buildQuotaHeatmapData derives maxCost from daily spend and omits uncalibrated bucket estimates', () => {
    const fixedNow = new Date('2026-11-15T12:00:00Z');
    const overview = makeBaseOverview();
    overview.dailyAccountStats = {
      '2026-11-14': {
        'a@example.com': {
          account: 'a@example.com',
          cost: 2.0,
          inTok: 100_000,
          outTok: 10_000,
          cacheRead: 0,
          thinkTok: 0,
          requests: 1,
          conversationIds: ['c1']
        }
      },
      '2026-11-15': {
        'a@example.com': {
          account: 'a@example.com',
          cost: 10.0,
          inTok: 500_000,
          outTok: 50_000,
          cacheRead: 0,
          thinkTok: 0,
          requests: 2,
          conversationIds: ['c2']
        }
      }
    };
    overview.accountDistribution = [
      {
        account: 'a@example.com',
        cost: 12.0,
        totalTokens: 660_000,
        inputTok: 600_000,
        outTok: 60_000,
        cacheRead: 0,
        thinkTok: 0,
        requests: 3,
        conversationCount: 2,
        isCurrent: true,
        quotaCapacity: {
          status: 'calibrated',
          fiveHourCost: 80.0,
          sevenDayCost: 240.0
        }
      },
      {
        account: 'uncalibrated@example.com',
        cost: 0,
        totalTokens: 0,
        inputTok: 0,
        outTok: 0,
        cacheRead: 0,
        thinkTok: 0,
        requests: 0,
        conversationCount: 0,
        isCurrent: false,
        quotaCapacity: { status: 'calibrating' }
      }
    ];

    const heatmap = buildQuotaHeatmapData(overview, fixedNow);
    // maxCost should be max daily spend ($10.0), not diluted by $80.0 5h quota cap
    expect(heatmap.maxCost).toBe(10.0);
    const maxDayCell = heatmap.cells.find((c) => c.date === '2026-11-15');
    expect(maxDayCell?.level).toBe(4);

    // Uncalibrated account overview must not fabricate $35/$100 defaults
    const uncalOverview = makeBaseOverview();
    uncalOverview.dailyAccountStats = {
      '2026-11-15': {
        'u@example.com': {
          account: 'u@example.com',
          cost: 1.5,
          inTok: 100_000,
          outTok: 10_000,
          cacheRead: 0,
          thinkTok: 0,
          requests: 1,
          conversationIds: ['c3']
        }
      }
    };
    uncalOverview.accountDistribution = [
      {
        account: 'u@example.com',
        cost: 1.5,
        totalTokens: 110_000,
        inputTok: 100_000,
        outTok: 10_000,
        cacheRead: 0,
        thinkTok: 0,
        requests: 1,
        conversationCount: 1,
        isCurrent: true,
        quotaCapacity: { status: 'calibrating' }
      }
    ];
    const uncalHeatmap = buildQuotaHeatmapData(uncalOverview, fixedNow);
    const uncalCell = uncalHeatmap.cells.find((c) => c.date === '2026-11-15');
    expect(uncalCell?.fiveHourCost).toBeUndefined();
    expect(uncalCell?.sevenDayCost).toBeUndefined();
  });
});
