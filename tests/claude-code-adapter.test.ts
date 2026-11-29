import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';
import { ClaudeCodeHarnessAdapter } from '../src/harness/adapters/claude-code';
import { GlobalAnalyticsEngine } from '../src/server/analytics-engine';
import { canonicalizeTool, computeStepCostUsd, getModelPricingRates } from '../src/shared/catalog';

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeJsonl(filePath: string, lines: unknown[]): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(
    filePath,
    lines.map((item) => JSON.stringify(item)).join('\n') + '\n',
    'utf8'
  );
}

describe('ClaudeCodeHarnessAdapter & Multi-source Analytics', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('deduplicates multi-chunk assistant messages, extracts user turns/title, and maps subagents', () => {
    const claudeDir = createTempDir('aura-cc-home-');
    const engineDir = createTempDir('aura-cc-engine-');
    tempDirs.push(claudeDir, engineDir);

    const projectDir = path.join(claudeDir, 'projects', '-Users-dev-myapp');
    const mainSessionId = '11111111-2222-3333-4444-555555555555';
    const mainFile = path.join(projectDir, `${mainSessionId}.jsonl`);
    const workspacePath = '/Users/dev/myapp';

    const t0 = '2026-11-29T10:00:00.000Z';
    const t1 = '2026-11-29T10:00:04.000Z';
    const t2 = '2026-11-29T10:00:05.000Z';
    const t3 = '2026-11-29T10:00:08.000Z';
    const t4 = '2026-11-29T10:00:12.000Z';

    writeJsonl(mainFile, [
      {
        type: 'user',
        timestamp: t0,
        sessionId: mainSessionId,
        cwd: workspacePath,
        isSidechain: false,
        message: {
          role: 'user',
          content: '<ide_opened_file>foo.ts</ide_opened_file> Fix authentication bug in login flow'
        }
      },
      // Two streamed chunks sharing the exact same message.id and usage
      {
        type: 'assistant',
        timestamp: t1,
        sessionId: mainSessionId,
        cwd: workspacePath,
        isSidechain: false,
        message: {
          id: 'msg_001',
          model: 'claude-sonnet-4-5-20250929',
          role: 'assistant',
          content: [{ type: 'thinking', thinking: 'Checking auth handler' }],
          usage: {
            input_tokens: 1000,
            cache_creation_input_tokens: 2000,
            cache_read_input_tokens: 5000,
            output_tokens: 300,
            output_tokens_details: { thinking_tokens: 120 }
          }
        }
      },
      {
        type: 'assistant',
        timestamp: t2,
        sessionId: mainSessionId,
        cwd: workspacePath,
        isSidechain: false,
        message: {
          id: 'msg_001',
          model: 'claude-sonnet-4-5-20250929',
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 'tool_1', name: 'Read', input: { file_path: 'auth.ts' } },
            { type: 'tool_use', id: 'tool_2', name: 'Grep', input: { pattern: 'token' } }
          ],
          usage: {
            input_tokens: 1000,
            cache_creation_input_tokens: 2000,
            cache_read_input_tokens: 5000,
            output_tokens: 300,
            output_tokens_details: { thinking_tokens: 120 }
          }
        }
      },
      // Tool result user message must NOT increment userTurns
      {
        type: 'user',
        timestamp: t3,
        sessionId: mainSessionId,
        cwd: workspacePath,
        isSidechain: false,
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tool_1', content: 'ok' }]
        }
      },
      // Synthetic placeholder response must be ignored
      {
        type: 'assistant',
        timestamp: t3,
        sessionId: mainSessionId,
        message: {
          id: 'msg_syn',
          model: '<synthetic>',
          role: 'assistant',
          content: [{ type: 'text', text: 'aborted' }],
          usage: { input_tokens: 0, output_tokens: 0 }
        }
      },
      // Second real LLM step in the same user turn
      {
        type: 'assistant',
        timestamp: t4,
        sessionId: mainSessionId,
        cwd: workspacePath,
        isSidechain: false,
        message: {
          id: 'msg_002',
          model: 'claude-sonnet-4-5-20250929',
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'tool_3', name: 'Edit', input: {} }],
          usage: {
            input_tokens: 200,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 8000,
            output_tokens: 150
          }
        }
      }
    ]);

    // Nested subagent with .meta.json
    const nestedSubFile = path.join(projectDir, mainSessionId, 'subagents', 'agent-sub1.jsonl');
    const nestedMetaFile = path.join(projectDir, mainSessionId, 'subagents', 'agent-sub1.meta.json');
    writeJsonl(nestedSubFile, [
      {
        type: 'assistant',
        timestamp: t3,
        sessionId: mainSessionId,
        cwd: workspacePath,
        isSidechain: true,
        message: {
          id: 'msg_sub_1',
          model: 'claude-haiku-4-5-20251001',
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'tool_sub_1', name: 'Bash', input: {} }],
          usage: {
            input_tokens: 500,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 1000,
            output_tokens: 100
          }
        }
      }
    ]);
    fs.writeFileSync(
      nestedMetaFile,
      JSON.stringify({ agentType: 'Explore', description: 'Scan auth routes' }),
      'utf8'
    );

    // Legacy flat subagent file
    const flatSubFile = path.join(projectDir, 'agent-legacy1.jsonl');
    writeJsonl(flatSubFile, [
      {
        type: 'assistant',
        timestamp: t4,
        sessionId: mainSessionId,
        cwd: workspacePath,
        isSidechain: true,
        message: {
          id: 'msg_flat_1',
          model: 'claude-haiku-4-5-20251001',
          role: 'assistant',
          content: [{ type: 'text', text: 'Done' }],
          usage: {
            input_tokens: 300,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
            output_tokens: 50
          }
        }
      }
    ]);

    const adapter = new ClaudeCodeHarnessAdapter({ baseDir: claudeDir });
    expect(adapter.getDescriptor().available).toBe(true);

    const sessions = adapter.listSessions();
    expect(sessions.length).toBe(3);

    const mainEntry = sessions.find((s) => s.conversationId === mainSessionId);
    expect(mainEntry).toBeDefined();
    expect(mainEntry?.summary.title).toBe('Fix authentication bug in login flow');
    expect(mainEntry?.summary.stepCount).toBe(2);
    expect(mainEntry?.summary.workspaceUris).toContain('file:///Users/dev/myapp');

    const nestedSubEntry = sessions.find(
      (s) => s.conversationId === `${mainSessionId}__agent-sub1`
    );
    expect(nestedSubEntry?.summary.parentConversationId).toBe(mainSessionId);
    expect(nestedSubEntry?.summary.agentName).toBe('Explore');
    expect(nestedSubEntry?.summary.nestingDepth).toBe(1);

    const flatSubEntry = sessions.find((s) => s.conversationId === 'agent-legacy1');
    expect(flatSubEntry?.summary.parentConversationId).toBe(mainSessionId);
    expect(flatSubEntry?.summary.nestingDepth).toBe(1);

    const payload = adapter.loadSessionPayload(mainSessionId);
    expect(payload).not.toBeNull();
    expect(payload?.steps.length).toBe(2);
    expect(payload?.sessionTurns).toBe(1);
    expect(payload?.userTurnStepIndices).toEqual([1]);

    // Step 1: inTok = 1000 + 2000 (cacheWrite), cacheRead = 5000, outTok = 300, thinkTok = 120
    expect(payload?.steps[0].inTok).toBe(3000);
    expect(payload?.steps[0].cacheWrite).toBe(2000);
    expect(payload?.steps[0].cacheRead).toBe(5000);
    expect(payload?.steps[0].outTok).toBe(300);
    expect(payload?.steps[0].thinkTok).toBe(120);
    expect(payload?.steps[0].respTok).toBe(180);
    expect(payload?.steps[0].ctx).toBe(8000);
    expect(payload?.steps[0].tools).toEqual(['Read', 'Grep']);

    // Engine integration & overview source filter
    const engine = new GlobalAnalyticsEngine(engineDir, undefined, undefined, {
      adapters: [adapter]
    });
    const overviewAll = engine.getGlobalOverview(true);
    expect(overviewAll.totalConversations).toBe(1);
    expect(overviewAll.totalRequests).toBe(4);
    expect(overviewAll.subagentDistribution?.length).toBe(2);
    expect(overviewAll.sources).toEqual([
      {
        source: 'claude-code',
        label: 'Claude Code',
        requests: 4,
        conversations: 1,
        totalTokens: 18_600
      }
    ]);

    const overviewFiltered = engine.getGlobalOverview(true, 'claude-code');
    expect(overviewFiltered.totalRequests).toBe(4);
    const overviewOther = engine.getGlobalOverview(true, 'app');
    expect(overviewOther.totalRequests).toBe(0);
    expect(overviewOther.sources?.length).toBe(1);

    const reqRes = engine.queryRequests({ source: 'claude-code' });
    expect(reqRes.totalCount).toBe(4);
    expect(reqRes.facets.sources?.[0]?.source).toBe('claude-code');

    const sessRes = engine.querySessions({ source: 'claude-code' });
    expect(sessRes.totalCount).toBe(1);
    expect(sessRes.items[0].subagentCount).toBe(2);

    const sessionDetail = engine.getSessionDetails(mainSessionId);
    expect(sessionDetail).not.toBeNull();
    expect(sessionDetail?.subagents?.totalRuns).toBe(2);
    expect(sessionDetail?.totalTokens.total).toBe(18_600);

    engine.dispose();
  });

  test('maps Claude Code tool names and computes cacheWrite 1.25x pricing', () => {
    expect(canonicalizeTool('Bash').category).toBe('Execution');
    expect(canonicalizeTool('Read').category).toBe('Inspection');
    expect(canonicalizeTool('MultiEdit').category).toBe('Modification');
    expect(canonicalizeTool('Grep').category).toBe('Discovery');
    expect(canonicalizeTool('Agent').category).toBe('Agentic');
    expect(canonicalizeTool('mcp__github__search_code').category).toBe('MCP Tool');

    const rates = getModelPricingRates('claude-sonnet-4-5-20250929');
    expect(rates.inputRate).toBe(3);
    expect(rates.outputRate).toBe(15);
    expect(rates.cacheRate).toBe(0.3);

    // 1M uncached input ($3) + 1M cacheWrite (1.25 * $3 = $3.75) + 0 out + 0 cacheRead = $6.75
    const cost = computeStepCostUsd(rates, 2_000_000, 0, 0, 1_000_000);
    expect(cost).toBeCloseTo(6.75, 5);
  });

  test('extracts TTFT, TPS, thinking tokens, pricing, untracked flag, and context breakdown for Claude Code', () => {
    const claudeDir = createTempDir('aura-cc-align-home-');
    const engineDir = createTempDir('aura-cc-align-engine-');
    tempDirs.push(claudeDir, engineDir);

    const projectDir = path.join(claudeDir, 'projects', '-Users-dev-align');
    const sessId = '22222222-3333-4444-5555-666666666666';
    const file = path.join(projectDir, `${sessId}.jsonl`);

    writeJsonl(file, [
      {
        type: 'api-request-shape',
        sessionId: sessId,
        shapeHash: 'shape-1',
        shape: {
          system: [{ type: 'text', text: 'System prompt '.repeat(80) }],
          tools: [
            { name: 'Bash', description: 'Run shell commands' },
            { name: 'mcp__github__get_issue', description: 'Fetch issue' }
          ]
        }
      },
      {
        type: 'user',
        timestamp: '2026-11-29T12:00:00.000Z',
        sessionId: sessId,
        cwd: '/Users/dev/align',
        message: { role: 'user', content: 'Analyze speed & thinking alignment' }
      },
      {
        type: 'api-request',
        id: 'req-1',
        timestamp: '2026-11-29T12:00:00.100Z',
        shapeHash: 'shape-1',
        params: { output_config: { effort: 'high' } }
      },
      {
        type: 'assistant',
        timestamp: '2026-11-29T12:00:05.100Z',
        sessionId: sessId,
        cwd: '/Users/dev/align',
        requestRef: 'req-1',
        effort: 'high',
        thinkingDurationMs: 3000,
        message: {
          id: 'msg-align-1',
          model: 'deepseek-v4.1-flash',
          content: [{ type: 'thinking', thinking: 'x'.repeat(900) }],
          usage: {
            input_tokens: 1000,
            cache_creation_input_tokens: 500,
            cache_read_input_tokens: 8500,
            output_tokens: 400,
            output_tokens_details: { thinking_tokens: 0 }
          }
        }
      },
      {
        type: 'assistant',
        timestamp: '2026-11-29T12:00:06.100Z',
        sessionId: sessId,
        cwd: '/Users/dev/align',
        requestRef: 'req-1',
        message: {
          id: 'msg-align-1',
          model: 'deepseek-v4.1-flash',
          content: [{ type: 'text', text: 'y'.repeat(100) }],
          usage: {
            input_tokens: 1000,
            cache_creation_input_tokens: 500,
            cache_read_input_tokens: 8500,
            output_tokens: 400,
            output_tokens_details: { thinking_tokens: 0 }
          }
        }
      }
    ]);

    const adapter = new ClaudeCodeHarnessAdapter({ baseDir: claudeDir });
    const payload = adapter.loadSessionPayload(sessId);
    expect(payload).not.toBeNull();
    expect(payload?.steps.length).toBe(1);

    const step = payload!.steps[0];
    // Start 00.100 -> first chunk ends 05.100 minus 3000ms thinking => first token at 02.100 (TTFT = 2.0s)
    // Stream ends at 06.100 => streamSec = 4.0s, totDur = 6.0s
    expect(step.ttftSec).toBeCloseTo(2, 2);
    expect(step.streamSec).toBeCloseTo(4, 2);
    expect(step.totDur).toBeCloseTo(6, 2);
    // Out = 400 split 900/(900+100) => 360 thinkTok, 40 respTok
    expect(step.thinkTok).toBe(360);
    expect(step.respTok).toBe(40);

    const engine = new GlobalAnalyticsEngine(engineDir, undefined, undefined, {
      adapters: [adapter]
    });
    const overview = engine.getGlobalOverview(true);
    expect(overview.avgTtft).toBeCloseTo(2, 2);
    expect(overview.avgTokPerSec).toBe(100);
    expect(overview.avgTurnLatency).toBeCloseTo(6, 2);
    expect(overview.totalTokens.thinking).toBe(360);
    expect(overview.accountDistribution?.[0]?.isUntracked).toBe(true);

    const reqRes = engine.queryRequests({ source: 'claude-code' });
    expect(reqRes.items[0]?.tps).toBe(100);
    expect(reqRes.items[0]?.costUsd).toBeGreaterThan(0);

    const detail = engine.getRequestDetail(sessId, 0);
    expect(detail?.contextBreakdown).not.toBeNull();
    expect(detail?.contextBreakdown?.usedTokens).toBe(10_000);
    expect(detail?.contextBreakdown?.categories.some((c) => c.key === 'mcp_tools')).toBe(true);
    expect(detail?.contextBreakdown?.loadedMcpServers).toEqual(['github']);

    engine.dispose();
  });
});
