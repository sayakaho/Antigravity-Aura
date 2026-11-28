import { afterEach, describe, expect, test } from 'bun:test';
import {
  computeAccountDistributionItems,
  renderAccountDistribution
} from '../src/panel/analytics/metrics';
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

describe('Account Token Consumption UI & Distribution', () => {
  const origDocument = (globalThis as any).document;

  afterEach(() => {
    if (origDocument === undefined) {
      delete (globalThis as any).document;
    } else {
      (globalThis as any).document = origDocument;
    }
  });
  test('computeAccountDistributionItems handles all-time scope and session mode', () => {
    const overview = makeBaseOverview();

    // All-time scope returns precomputed accountDistribution
    const allTime = computeAccountDistributionItems(
      overview,
      'last-30-days',
      null,
      'all-time'
    );
    expect(allTime.length).toBe(2);
    expect(allTime[0].account).toBe('primary@example.com');
    expect(allTime[0].totalTokens).toBe(250);
    expect(allTime[0].isCurrent).toBe(true);
    expect(allTime[1].account).toBe('secondary@example.com');
    expect(allTime[1].totalTokens).toBe(100);

    // Session mode with active session accounts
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

    const sessionItems = computeAccountDistributionItems(
      overview,
      'session',
      fakeSession,
      'follow'
    );
    expect(sessionItems.length).toBe(1);
    expect(sessionItems[0].account).toBe('primary@example.com');
    expect(sessionItems[0].totalTokens).toBe(150);
  });

  test('computeAccountDistributionItems filters by date range in follow mode', () => {
    const overview = makeBaseOverview();
    const fixedNow = new Date('2026-11-14T12:00:00Z');

    // last-7-days should include both Nov 14 and Nov 10
    const last7 = computeAccountDistributionItems(
      overview,
      'last-7-days',
      null,
      'follow',
      '',
      '',
      fixedNow
    );
    expect(last7.length).toBe(2);

    // today should only include Nov 14 (primary account)
    const today = computeAccountDistributionItems(
      overview,
      'today',
      null,
      'follow',
      '',
      '',
      fixedNow
    );
    expect(today.length).toBe(1);
    expect(today[0].account).toBe('primary@example.com');
    expect(today[0].totalTokens).toBe(150); // 50 + 25 + 75
    expect(today[0].quotaCapacity?.fiveHourTokens).toBe(500_000);
    expect(today[0].quotaCapacity?.sevenDayTokens).toBe(3_500_000);
  });

  test('renderAccountDistribution renders HTML into container cleanly', () => {
    const overview = makeBaseOverview();

    // Mock minimal DOM container
    const container = {
      id: 'analytics-accounts-list',
      innerHTML: '',
      querySelectorAll: () => []
    };
    (globalThis as any).document = {
      getElementById: (id: string) => (id === 'analytics-accounts-list' ? container : null)
    };

    renderAccountDistribution(overview, 'last-30-days', null, 'all-time');

    expect(container.innerHTML).toContain('primary@example.com');
    expect(container.innerHTML).toContain('secondary@example.com');
    expect(container.innerHTML).toContain('account-current-badge');
    expect(container.innerHTML).toContain('Active');
    expect(container.innerHTML).toContain('5h');
    expect(container.innerHTML).toContain('7d');
    expect(container.innerHTML).toContain('~$0.18');
    expect(container.innerHTML).toContain('~$1.23');
  });

  test('renderAccountDistribution renders calibrating indicator when quota is uncalibrated', () => {
    const overview = makeBaseOverview();
    overview.accountDistribution![0].quotaCapacity = {
      status: 'calibrating',
      fiveHourUsed: 0,
      sevenDayUsed: 0
    };

    const container = {
      id: 'analytics-accounts-list',
      innerHTML: '',
      querySelectorAll: () => []
    };
    (globalThis as any).document = {
      getElementById: (id: string) => (id === 'analytics-accounts-list' ? container : null)
    };

    renderAccountDistribution(overview, 'last-30-days', null, 'all-time');
    expect(container.innerHTML).toContain('Calibrating Quota Capacity');
  });

  test('renderAccountDistribution renders API cost and sorts by commercial value', () => {
    const overview = makeBaseOverview();
    overview.accountDistribution = [
      {
        account: 'pro_user@example.com',
        cost: 15.5,
        totalTokens: 1_000_000,
        inputTok: 200_000,
        outTok: 800_000,
        cacheRead: 0,
        thinkTok: 0,
        requests: 50,
        conversationCount: 5,
        isCurrent: true,
        quotaCapacity: {
          fiveHourCost: 20.0,
          sevenDayCost: 100.0,
          status: 'calibrated'
        }
      },
      {
        account: 'flash_cached@example.com',
        cost: 2.1,
        totalTokens: 50_000_000, // Very high tokens due to cache, but low cost
        inputTok: 1_000_000,
        outTok: 200_000,
        cacheRead: 48_800_000,
        thinkTok: 0,
        requests: 10,
        conversationCount: 2,
        isCurrent: false
      }
    ];

    const container = {
      id: 'analytics-accounts-list',
      innerHTML: '',
      querySelectorAll: () => []
    };
    (globalThis as any).document = {
      getElementById: (id: string) => (id === 'analytics-accounts-list' ? container : null)
    };

    renderAccountDistribution(overview, 'last-30-days', null, 'all-time');

    // Should prioritize pro_user due to higher commercial cost ($15.50 vs $2.10)
    const proIdx = container.innerHTML.indexOf('pro_user@example.com');
    const flashIdx = container.innerHTML.indexOf('flash_cached@example.com');
    expect(proIdx).toBeLessThan(flashIdx);

    // Should render cost badges and capacity cost pills
    expect(container.innerHTML).toContain('Spent:');
    expect(container.innerHTML).toContain('$15.50');
    expect(container.innerHTML).toContain('$2.10');
    expect(container.innerHTML).toContain('$17.60'); // total cost
    expect(container.innerHTML).toContain('~$20.00');
    expect(container.innerHTML).toContain('~$100.00');
  });

  test('renderAccountDistribution renders plan pill with exact tooltip and GitHub-style heatmap', () => {
    const overview = makeBaseOverview();
    overview.accountDistribution = [
      {
        account: 'primary@example.com',
        cost: 10.0,
        totalTokens: 100_000,
        inputTok: 20_000,
        outTok: 80_000,
        cacheRead: 0,
        thinkTok: 0,
        requests: 5,
        conversationCount: 1,
        isCurrent: true,
        planDetails: {
          planName: 'Pro',
          teamsTier: 'TEAMS_TIER_PRO',
          monthlyPromptCredits: 50000,
          monthlyFlowCredits: 150000,
          userTierId: 'g1-pro-tier'
        },
        quotaCapacity: {
          status: 'calibrated',
          fiveHourCost: 20.0,
          sevenDayCost: 100.0,
          history: [
            {
              timestamp: Date.now(),
              dateKey: '2026-11-15',
              fiveHourCost: 20.5,
              sevenDayCost: 102.0,
              deltaCost: 0.35,
              deltaTokens: 85_000,
              planName: 'Pro',
              groupName: 'Gemini Models'
            }
          ]
        }
      }
    ];

    const container = {
      id: 'analytics-accounts-list',
      innerHTML: '',
      querySelectorAll: () => []
    };
    (globalThis as any).document = {
      getElementById: (id: string) => (id === 'analytics-accounts-list' ? container : null)
    };

    renderAccountDistribution(overview, 'last-30-days', null, 'all-time');

    // 1. Verify Plan Pill container and content
    expect(container.innerHTML).toContain('account-plan-pill');
    expect(container.innerHTML).toContain('>Pro<');

    // 2. Verify Hover Tooltip contains exact requested fields
    expect(container.innerHTML).toContain('&quot;planName&quot;: &quot;Pro&quot;');
    expect(container.innerHTML).toContain('&quot;teamsTier&quot;: &quot;TEAMS_TIER_PRO&quot;');
    expect(container.innerHTML).toContain('&quot;monthlyPromptCredits&quot;: 50000');
    expect(container.innerHTML).toContain('&quot;monthlyFlowCredits&quot;: 150000');
    expect(container.innerHTML).toContain('&quot;id&quot;: &quot;g1-pro-tier&quot;');

    // 3. Verify GitHub-style Heatmap Grid & Legend
    expect(container.innerHTML).toContain('quota-heatmap-container');
    expect(container.innerHTML).toContain('Capacity Activity (1 Year)');
    expect(container.innerHTML).toContain('Less');
    expect(container.innerHTML).toContain('More');
    expect(container.innerHTML).toContain('quota-heatmap-grid');
    expect(container.innerHTML).toContain('2026-11-15 · 5h: ~$20.50 · 7d: ~$102.00 (Pro · Gemini Models)');
  });

  test('renderAccountDistribution shows concurrent App and CLI active badges across follow ranges', () => {
    const overview = makeBaseOverview();
    overview.accountDistribution![0].activeClients = ['app'];
    overview.accountDistribution![1].isCurrent = true;
    overview.accountDistribution![1].activeClients = ['cli'];

    const container = {
      id: 'analytics-accounts-list',
      innerHTML: '',
      querySelectorAll: () => []
    };
    (globalThis as any).document = {
      getElementById: (id: string) => (id === 'analytics-accounts-list' ? container : null)
    };

    const fixedNow = new Date('2026-11-14T12:00:00Z');
    renderAccountDistribution(overview, 'last-7-days', null, 'follow', '', '', fixedNow);

    expect(container.innerHTML).toContain('Active · App');
    expect(container.innerHTML).toContain('Active · CLI');
  });

  test('renderAccountDistribution preserves per-account historical heatmap snapshots instead of overwriting with current account', () => {
    const overview = makeBaseOverview();
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86400 * 1000).toISOString().slice(0, 10);

    overview.dailyAccountStats = {
      [yesterday]: {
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
      [today]: {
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
              timestamp: Date.now(),
              dateKey: today,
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
              timestamp: Date.now() - 86400 * 1000,
              dateKey: yesterday,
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

    const container = {
      id: 'analytics-accounts-list',
      innerHTML: '',
      querySelectorAll: () => []
    };
    (globalThis as any).document = {
      getElementById: (id: string) => (id === 'analytics-accounts-list' ? container : null)
    };

    renderAccountDistribution(overview, 'last-30-days', null, 'all-time');
    expect(container.innerHTML).toContain(`${yesterday} · 5h: ~$22.00 · 7d: ~$88.00`);
    expect(container.innerHTML).toContain(`${today} · 5h: ~$30.00 · 7d: ~$110.00`);
  });

  test('renderAccountDistribution shows remaining percentage, window usage, and group in quota tooltip', () => {
    const overview = makeBaseOverview();
    overview.accountDistribution![0].quotaCapacity = {
      status: 'calibrated',
      fiveHourCost: 30.0,
      sevenDayCost: 110.0,
      fiveHourTokens: 200_000_000,
      sevenDayTokens: 800_000_000,
      fiveHourUsed: 12_500_000,
      sevenDayUsed: 150_000_000,
      fiveHourUsedCost: 4.5,
      sevenDayUsedCost: 44.0,
      fiveHourFraction: 0.85,
      weeklyFraction: 0.60,
      activeGroupId: 'Gemini Models'
    };

    const container = {
      id: 'analytics-accounts-list',
      innerHTML: '',
      querySelectorAll: () => []
    };
    (globalThis as any).document = {
      getElementById: (id: string) => (id === 'analytics-accounts-list' ? container : null)
    };

    renderAccountDistribution(overview, 'last-30-days', null, 'all-time');
    expect(container.innerHTML).toContain('· 85%');
    expect(container.innerHTML).toContain('· 60%');
    expect(container.innerHTML).toContain('Remaining Quota');
    expect(container.innerHTML).toContain('Window Usage');
    expect(container.innerHTML).toContain('$4.50 · 12.5M tok');
    expect(container.innerHTML).toContain('Est. Token Capacity');
    expect(container.innerHTML).toContain('~200.0M tok');
    expect(container.innerHTML).toContain('Quota Group');
    expect(container.innerHTML).toContain('Gemini Models');
    expect(container.innerHTML).not.toContain('Cached Context Capacity');
  });

  test('renderAccountDistribution defaults heatmap scroll to latest date and preserves manual scroll on refresh', () => {
    const overview = makeBaseOverview();
    const gridEl = {
      scrollWidth: 520,
      clientWidth: 380,
      scrollLeft: 0
    };
    const container = {
      id: 'analytics-accounts-list',
      innerHTML: '',
      querySelector: (selector: string) => (selector === '.quota-heatmap-grid' ? gridEl : null),
      querySelectorAll: () => []
    };
    (globalThis as any).document = {
      getElementById: (id: string) => (id === 'analytics-accounts-list' ? container : null)
    };

    renderAccountDistribution(overview, 'last-30-days', null, 'all-time');
    expect(container.innerHTML).toContain('quota-heatmap-footer');
    expect(gridEl.scrollLeft).toBe(520);

    // Simulate user scrolling left to inspect older history, then auto-refreshing with preserveScroll
    gridEl.scrollLeft = 40;
    overview.accountDistribution![0].cost = 99.0;
    renderAccountDistribution(overview, 'last-30-days', null, 'all-time', '', '', new Date(), {
      preserveScroll: true
    });
    expect(gridEl.scrollLeft).toBe(40);
  });
});
