import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { buildOverviewViewModel } from '../src/shared/analytics';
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
});
