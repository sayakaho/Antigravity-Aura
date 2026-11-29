import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';
import { GlobalAnalyticsEngine } from '../src/server/analytics-engine';
import type {
  HarnessAdapter,
  HarnessSessionEntry,
  HarnessSessionPayload,
  HarnessWatchEvent
} from '../src/harness/types';
import type { ContextBreakdownData, ConversationSummary, HarnessDescriptor } from '../src/types';

function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'aura-harness-test-'));
}

class MockClaudeCodeAdapter implements HarnessAdapter {
  public readonly descriptor: HarnessDescriptor = {
    id: 'claude-code',
    displayName: 'Claude Code',
    shortLabel: 'Claude Code',
    kind: 'cli',
    available: true,
    supportsAccountTracking: false,
    supportsSubagents: false,
    supportsContextBreakdown: true
  };

  private sig = 'cc-v1';
  private listener: ((event: HarnessWatchEvent) => void) | null = null;
  private readonly sessionId = 'cc-session-001';
  private readonly nowSec = Math.floor(Date.now() / 1000) - 60;

  getDescriptor(): HarnessDescriptor {
    return this.descriptor;
  }

  getSummariesSignature(): string | null {
    return this.sig;
  }

  listSessions(): HarnessSessionEntry[] {
    const summary: ConversationSummary = {
      conversationId: this.sessionId,
      title: 'Refactor build pipeline',
      stepCount: 2,
      lastModifiedTime: new Date(this.nowSec * 1000).toISOString(),
      projectId: 'aura-project',
      agentName: '',
      workspaceUris: 'file:///tmp/aura-project',
      status: 'completed',
      parentConversationId: '',
      nestingDepth: 0
    };
    return [
      {
        conversationId: this.sessionId,
        source: 'claude-code',
        summary,
        signature: this.sig
      }
    ];
  }

  getSummaryById(
    conversationId: string
  ): Pick<ConversationSummary, 'projectId' | 'workspaceUris'> | null {
    if (conversationId !== this.sessionId) return null;
    return {
      projectId: 'aura-project',
      workspaceUris: 'file:///tmp/aura-project'
    };
  }

  getSessionSignature(conversationId: string): string | null {
    return conversationId === this.sessionId ? this.sig : null;
  }

  loadSessionPayload(conversationId: string): HarnessSessionPayload | null {
    if (conversationId !== this.sessionId) return null;
    return {
      steps: [
        {
          stepIdx: 1,
          genSeq: 0,
          ts: this.nowSec - 20,
          modelId: 'claude-4-sonnet',
          modelName: 'Claude 4 Sonnet',
          inTok: 1200,
          outTok: 300,
          cacheRead: 8000,
          thinkTok: 100,
          respTok: 200,
          ctx: 9500,
          ctxLimit: 200_000,
          ttftSec: 0.8,
          streamSec: 3.0,
          totDur: 3.8,
          tools: ['read_file', 'edit_file'],
          account: 'claude-local'
        },
        {
          stepIdx: 2,
          genSeq: 1,
          ts: this.nowSec,
          modelId: 'claude-4-sonnet',
          modelName: 'Claude 4 Sonnet',
          inTok: 400,
          outTok: 150,
          cacheRead: 9100,
          thinkTok: 0,
          respTok: 150,
          ctx: 9650,
          ctxLimit: 200_000,
          ttftSec: 0.5,
          streamSec: 1.5,
          totDur: 2.0,
          tools: ['run_command'],
          account: 'claude-local'
        }
      ],
      userTurnStepIndices: [1],
      userTurnTimestamps: [this.nowSec - 20],
      toolEvents: [
        { stepIdx: 1, ts: this.nowSec - 20, rawName: 'read_file' },
        { stepIdx: 1, ts: this.nowSec - 20, rawName: 'edit_file' },
        { stepIdx: 2, ts: this.nowSec, rawName: 'run_command' }
      ],
      sessionTurns: 1,
      lastModifiedMs: this.nowSec * 1000
    };
  }

  loadContextBreakdown(
    conversationId: string,
    _stepIdx: number,
    _genSeq = 0,
    ctxLimit = 200_000
  ): ContextBreakdownData | null {
    if (conversationId !== this.sessionId) return null;
    return {
      usedTokens: 9500,
      limitTokens: ctxLimit,
      freeTokens: Math.max(0, ctxLimit - 9500),
      usedPct: Math.round((9500 / ctxLimit) * 1000) / 10,
      loadedSkills: [],
      loadedMcpServers: [],
      loadedAgents: [],
      categories: [
        {
          id: 1,
          key: 'system_prompt',
          label: 'System Prompt',
          tokens: 2500,
          pct: 26.3,
          items: []
        },
        {
          id: 2,
          key: 'memory_files',
          label: 'Memory Files',
          tokens: 7000,
          pct: 73.7,
          items: []
        }
      ]
    };
  }

  watch(onEvent: (event: HarnessWatchEvent) => void): () => void {
    this.listener = onEvent;
    return () => {
      this.listener = null;
    };
  }

  emitMutation(): void {
    this.sig = 'cc-v2';
    this.listener?.({
      harnessId: 'claude-code',
      kind: 'session',
      sessionId: this.sessionId
    });
  }
}

describe('Multi-harness adapter integration', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('GlobalAnalyticsEngine and RequestIndexStore ingest non-Antigravity adapters end-to-end', async () => {
    const dir = createTempDir();
    tempDirs.push(dir);
    const mockAdapter = new MockClaudeCodeAdapter();

    const engine = new GlobalAnalyticsEngine(dir, undefined, undefined, {
      extraAdapters: [mockAdapter]
    });

    try {
      const descriptors = engine.getHarnessDescriptors();
      expect(descriptors.map((d) => d.id)).toContain('app');
      expect(descriptors.map((d) => d.id)).toContain('claude-code');

      const overview = engine.getGlobalOverview(true);
      expect(overview.totalRequests).toBe(2);
      expect(overview.totalTokens.input).toBe(1600);
      expect(overview.totalTokens.output).toBe(450);
      expect(overview.totalTokens.cacheRead).toBe(17100);

      const session = engine.getSessionDetails('cc-session-001');
      expect(session).not.toBeNull();
      expect(session?.totalRequests).toBe(2);
      expect(session?.sessionTurns).toBe(1);
      expect(session?.steps.length).toBe(2);

      const reqRes = engine.queryRequests({ source: 'claude-code' });
      expect(reqRes.totalCount).toBe(2);
      expect(reqRes.items[0]?.source).toBe('claude-code');
      expect(reqRes.facets.sources?.some((s) => s.source === 'claude-code' && s.count === 2)).toBe(
        true
      );

      const detail = engine.getRequestDetail('cc-session-001', 0);
      expect(detail).not.toBeNull();
      expect(detail?.contextBreakdown?.usedTokens).toBe(9500);

      const sessionsRes = engine.querySessions({ source: 'claude-code' });
      expect(sessionsRes.totalCount).toBe(1);
      expect(sessionsRes.items[0]?.source).toBe('claude-code');
      expect(sessionsRes.sources?.some((s) => s.source === 'claude-code')).toBe(true);

      engine.startWatching(20);
      const revBefore = engine.getRevision();
      mockAdapter.emitMutation();
      await new Promise((r) => setTimeout(r, 60));
      expect(engine.getRevision()).toBe(revBefore + 1);
    } finally {
      engine.dispose();
    }
  });
});
