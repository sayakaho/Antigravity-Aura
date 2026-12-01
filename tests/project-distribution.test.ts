import { describe, expect, test } from 'bun:test';
import { buildOverviewViewModel } from '../src/shared/analytics/overview-model';
import { formatDisplayPath, resolveSummaryProjectInfo } from '../src/shared/project';
import type { GlobalAnalyticsOverview, ProjectStatItem, SessionAnalyticsData } from '../src/types';

function makeBaseOverview(): GlobalAnalyticsOverview {
  return {
    totalConversations: 3,
    totalRequests: 10,
    totalTokens: { input: 300, output: 100, cacheRead: 600, thinking: 0, total: 1000 },
    cacheEfficiency: 66.7,
    avgTtft: 1.5,
    avgTokPerSec: 120,
    topProjects: [],
    projects: [],
    dailyProjectStats: {},
    timeRangeSeries: [],
    modelDistribution: [],
    dailyModelStats: {},
    toolDistribution: [],
    dailyToolStats: {}
  };
}

describe('Workspace & Project Distribution', () => {
  test('resolveSummaryProjectInfo keeps full local path distinct, decodes URIs, and merges no-workspace entries', () => {
    const p1 = resolveSummaryProjectInfo(
      {
        projectId: 'id-1',
        workspaceUris: '["file:///Users/oren/WorkSpace/Apps/app"]'
      },
      '/Users/oren'
    );
    const p2 = resolveSummaryProjectInfo(
      {
        projectId: 'id-2',
        workspaceUris: '["file:///Users/oren/Downloads/app"]'
      },
      '/Users/oren'
    );
    expect(p1.name).toBe('app');
    expect(p2.name).toBe('app');
    expect(p1.projectKey).not.toBe(p2.projectKey);
    expect(p1.fullPath).toBe('/Users/oren/WorkSpace/Apps/app');
    expect(p1.displayPath).toBe('~/WorkSpace/Apps/app');
    expect(p1.isWorkspace).toBe(true);

    const spaces = resolveSummaryProjectInfo(
      {
        projectId: 'id-3',
        workspaceUris: '["file:///Users/oren/Documents/Oren%20Vault/Skills"]'
      },
      '/Users/oren'
    );
    expect(spaces.fullPath).toBe('/Users/oren/Documents/Oren Vault/Skills');
    expect(spaces.displayPath).toBe('~/Documents/Oren Vault/Skills');

    const win = resolveSummaryProjectInfo({
      projectId: 'id-4',
      workspaceUris: '["file:///C:/Users/oren/My%20Repo"]'
    });
    expect(win.fullPath).toBe('C:\\Users\\oren\\My Repo');
    expect(win.name).toBe('My Repo');

    expect(formatDisplayPath('/Users/oren2/foo', '/Users/oren')).toBe('/Users/oren2/foo');

    const outside = resolveSummaryProjectInfo({
      projectId: 'outside-of-project',
      workspaceUris: ''
    });
    const emptyProj = resolveSummaryProjectInfo({
      projectId: '',
      workspaceUris: ''
    });
    expect(outside.projectKey).toBe(emptyProj.projectKey);
    expect(outside.name).toBe('Conversations');
    expect(outside.isWorkspace).toBe(false);
    expect(outside.badgeText).toBe('outside-of-project');
  });

  test('buildOverviewViewModel deduplicates multi-day conversations in follow mode and supports all-time without 5-item cap', () => {
    const overview = makeBaseOverview();
    const allProjects: ProjectStatItem[] = Array.from({ length: 7 }, (_, i) => ({
      projectKey: `/Users/oren/proj-${i + 1}`,
      name: `proj-${i + 1}`,
      fullPath: `/Users/oren/proj-${i + 1}`,
      displayPath: `~/proj-${i + 1}`,
      badgeText: `~/proj-${i + 1}`,
      isWorkspace: true,
      conversationCount: i + 1,
      tokenCount: (7 - i) * 100,
      inputTok: (7 - i) * 20,
      outTok: (7 - i) * 10,
      cacheRead: (7 - i) * 70,
      requests: i + 1
    }));
    overview.projects = allProjects;

    overview.dailyProjectStats = {
      '2026-11-08': {
        '/Users/oren/proj-1': {
          projectKey: '/Users/oren/proj-1',
          name: 'proj-1',
          fullPath: '/Users/oren/proj-1',
          displayPath: '~/proj-1',
          badgeText: '~/proj-1',
          isWorkspace: true,
          inTok: 100,
          outTok: 50,
          cacheRead: 250,
          requests: 2,
          conversationIds: ['conv-shared', 'conv-a']
        }
      },
      '2026-11-09': {
        '/Users/oren/proj-1': {
          projectKey: '/Users/oren/proj-1',
          name: 'proj-1',
          fullPath: '/Users/oren/proj-1',
          displayPath: '~/proj-1',
          badgeText: '~/proj-1',
          isWorkspace: true,
          inTok: 50,
          outTok: 50,
          cacheRead: 100,
          requests: 1,
          conversationIds: ['conv-shared']
        },
        __no_workspace__: {
          projectKey: '__no_workspace__',
          name: 'Conversations',
          fullPath: '',
          displayPath: '',
          badgeText: 'outside-of-project',
          isWorkspace: false,
          inTok: 100,
          outTok: 100,
          cacheRead: 200,
          requests: 2,
          conversationIds: ['conv-b']
        }
      }
    };

    const fixedNow = new Date('2026-11-09T12:00:00');
    const followVm = buildOverviewViewModel(overview, null, {
      range: 'last-7-days',
      projectScope: 'follow',
      now: fixedNow
    });
    expect(followVm).not.toBeNull();
    expect(followVm!.projects).toHaveLength(2);
    expect(followVm!.projects[0].name).toBe('proj-1');
    expect(followVm!.projects[0].totalTokens).toBe(600);
    // conv-shared was active on both Nov 8 and Nov 9 -> counted once, plus conv-a = 2
    expect(followVm!.projects[0].conversations).toBe(2);
    expect(followVm!.projects[1].name).toBe('Conversations');
    expect(followVm!.projects[1].totalTokens).toBe(400);
    expect(followVm!.projects[1].badgeText).toBe('outside-of-project');

    const allTimeVm = buildOverviewViewModel(overview, null, {
      range: 'today',
      projectScope: 'all-time',
      now: fixedNow
    });
    expect(allTimeVm!.projects).toHaveLength(7);

    const sessionData: SessionAnalyticsData = {
      cascadeId: '00000000-0000-0000-0000-000000000001',
      project: {
        projectKey: '/Users/oren/WorkSpace/Apps/aura',
        name: 'aura',
        fullPath: '/Users/oren/WorkSpace/Apps/aura',
        displayPath: '~/WorkSpace/Apps/aura',
        badgeText: '~/WorkSpace/Apps/aura',
        isWorkspace: true
      },
      totalTokens: { input: 100, output: 50, cacheRead: 250, thinking: 0, total: 400 },
      totalRequests: 2,
      cacheEfficiency: 71.4,
      avgTtft: 1.0,
      avgTokPerSec: 100,
      steps: [{ idx: 0, inTok: 100, outTok: 50, cacheRead: 250, ctx: 350, thinkTok: 0, respTok: 50, ttft: 1, stream: 1, totDur: 2 }]
    };
    const sessionVm = buildOverviewViewModel(overview, sessionData, {
      range: 'session',
      projectScope: 'follow',
      now: fixedNow
    });
    expect(sessionVm!.projects).toHaveLength(1);
    expect(sessionVm!.projects[0].name).toBe('aura');
    expect(sessionVm!.projects[0].totalTokens).toBe(400);
    expect(sessionVm!.projects[0].conversations).toBe(1);
  });
});
