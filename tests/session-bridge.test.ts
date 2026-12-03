import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AntigravityHarnessAdapter } from '../src/harness/adapters/antigravity';
import { ClaudeCodeHarnessAdapter } from '../src/harness/adapters/claude-code';
import { AuraMcpServer } from '../src/server/mcp-server';
import { SessionBridgeService } from '../src/server/session-bridge';
import { openWritableDb } from '../src/server/sqlite-proto';

let tmpRoot = '';
let bridge!: SessionBridgeService;
let mcp!: AuraMcpServer;

const CC_SESSION_ID = '11111111-2222-3333-4444-555555555555';
const AG_SESSION_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

beforeAll(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aura-bridge-test-'));

  // 1. Fixture Claude Code session
  const claudeDir = path.join(tmpRoot, 'claude');
  const ccProjectDir = path.join(claudeDir, 'projects', '-Users-test-aura');
  fs.mkdirSync(ccProjectDir, { recursive: true });
  const ccJsonlPath = path.join(ccProjectDir, `${CC_SESSION_ID}.jsonl`);

  const longExplanation = 'A'.repeat(720);
  const ccLines = [
    {
      type: 'file-history-snapshot',
      snapshot: { messageId: 'snap-1' }
    },
    {
      type: 'user',
      sessionId: CC_SESSION_ID,
      cwd: '/Users/test/aura',
      timestamp: '2026-12-01T10:00:00Z',
      message: {
        role: 'user',
        content:
          '<ide_opened_file>src/foo.ts</ide_opened_file><system-reminder>internal</system-reminder>Why did CDP reload flicker?'
      }
    },
    {
      type: 'assistant',
      sessionId: CC_SESSION_ID,
      requestId: 'req-1',
      timestamp: '2026-12-01T10:00:05Z',
      message: {
        id: 'msg-1',
        model: 'gemini-4-argon-c',
        content: [
          { type: 'thinking', thinking: 'secret draft thought that must be omitted' },
          { type: 'text', text: longExplanation },
          {
            type: 'tool_use',
            id: 'tool-1',
            name: 'Read',
            input: { file_path: 'src/server/cdp-client.ts' }
          }
        ],
        usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 20 }
      }
    },
    {
      type: 'user',
      sessionId: CC_SESSION_ID,
      timestamp: '2026-12-01T10:00:06Z',
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'tool-1',
            content: 'export function checkReload() { return true; }'
          }
        ]
      }
    },
    {
      type: 'user',
      sessionId: CC_SESSION_ID,
      timestamp: '2026-12-01T10:01:00Z',
      message: {
        role: 'user',
        content: 'Fix the debounce window.'
      }
    },
    {
      type: 'assistant',
      sessionId: CC_SESSION_ID,
      requestId: 'req-2',
      timestamp: '2026-12-01T10:01:10Z',
      message: {
        id: 'msg-2',
        model: 'gemini-4-argon-c',
        content: [{ type: 'text', text: 'Updated early_reload_ts throttle and tests pass.' }],
        usage: { input_tokens: 150, output_tokens: 30, cache_read_input_tokens: 80 }
      }
    }
  ];
  fs.writeFileSync(ccJsonlPath, ccLines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');
  fs.writeFileSync(
    path.join(ccProjectDir, 'sessions-index.json'),
    JSON.stringify({
      entries: [
        {
          sessionId: CC_SESSION_ID,
          fullPath: ccJsonlPath,
          summary: 'Fix CDP reload flicker',
          projectPath: '/Users/test/aura',
          modified: '2026-12-01T10:01:10Z'
        }
      ]
    }),
    'utf8'
  );

  // 2. Fixture Antigravity CLI session (summaries db + brain transcript)
  const agDir = path.join(tmpRoot, 'antigravity-cli');
  fs.mkdirSync(path.join(agDir, 'conversations'), { recursive: true });
  const logsDir = path.join(agDir, 'brain', AG_SESSION_ID, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });

  const sumDb = openWritableDb(path.join(agDir, 'conversation_summaries.db'));
  if (!sumDb) throw new Error('Failed to create fixture conversation_summaries.db');
  sumDb.exec(`
    CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY,
      title TEXT,
      step_count INTEGER,
      last_modified_time TEXT,
      project_id TEXT,
      agent_name TEXT,
      workspace_uris TEXT,
      status TEXT,
      parent_conversation_id TEXT,
      nesting_depth INTEGER
    );
  `);
  sumDb
    .prepare(
      `INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run!(
    AG_SESSION_ID,
    'Auth Middleware Refactor',
    4,
    '2026-12-02T09:00:00Z',
    'proj-auth',
    'coder',
    'file:///Users/test/auth-api',
    'IDLE',
    '',
    0
  );
  sumDb.flushToDisk?.();
  sumDb.close();

  const agTranscript = [
    {
      step_index: 0,
      type: 'USER_INPUT',
      created_at: '2026-12-02T08:55:00Z',
      content:
        '<USER_REQUEST>\nRefactor JWT verify middleware\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\ntime: now\n</ADDITIONAL_METADATA>'
    },
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-02T08:55:05Z',
      model: 'gemini-4-hydrogen-high',
      content: 'Inspecting auth middleware now.',
      tool_calls: [{ name: 'read_file', args: { Path: '/Users/test/auth-api/jwt.ts' } }]
    },
    {
      step_index: 2,
      type: 'GENERIC',
      created_at: '2026-12-02T08:55:06Z',
      content: 'export function verifyJwt(token: string) { return Boolean(token); }'
    }
  ];
  fs.writeFileSync(
    path.join(logsDir, 'transcript_full.jsonl'),
    agTranscript.map((l) => JSON.stringify(l)).join('\n') + '\n',
    'utf8'
  );

  bridge = new SessionBridgeService({
    adapters: [
      new AntigravityHarnessAdapter({ id: 'cli', baseDir: agDir }),
      new ClaudeCodeHarnessAdapter({
        baseDir: claudeDir,
        cacheDir: path.join(tmpRoot, 'cache')
      })
    ]
  });
  mcp = new AuraMcpServer({ bridge, version: '0.5.2-test' });
});

afterAll(() => {
  if (tmpRoot && fs.existsSync(tmpRoot)) {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

describe('SessionBridgeService & AuraMcpServer', () => {
  test('lists sessions across Antigravity and Claude Code with filters', () => {
    const all = bridge.listSessions();
    expect(all.length).toBe(2);
    expect(all[0]?.sessionId).toBe(AG_SESSION_ID);
    expect(all[1]?.sessionId).toBe(CC_SESSION_ID);

    const ccOnly = bridge.listSessions({ harness: 'claude_code' });
    expect(ccOnly.length).toBe(1);
    expect(ccOnly[0]?.title).toBe('Fix CDP reload flicker');

    const projFiltered = bridge.listSessions({ project: 'auth-api' });
    expect(projFiltered.length).toBe(1);
    expect(projFiltered[0]?.sessionId).toBe(AG_SESSION_ID);
  });

  test('searches across transcripts and returns hit turn snippets', () => {
    const hits = bridge.searchSessions({ query: 'early_reload_ts' });
    expect(hits.length).toBe(1);
    expect(hits[0]?.session.sessionId).toBe(CC_SESSION_ID);
    expect(hits[0]?.hitTurns[0]?.turn).toBe(2);
    expect(hits[0]?.hitTurns[0]?.role).toBe('assistant');

    const agHits = bridge.searchSessions({ query: 'JWT verify', harness: 'antigravity' });
    expect(agHits.length).toBe(1);
    expect(agHits[0]?.session.sessionId).toBe(AG_SESSION_ID);
    expect(agHits[0]?.hitTurns[0]?.turn).toBe(1);
  });

  test('projects Claude Code session to Compact JSONL with noise stripped and truncated_fields', () => {
    const compact = bridge.readSession({ sessionId: CC_SESSION_ID, detail: 'compact' });
    expect(compact).not.toBeNull();
    expect(compact!.transcriptAvailable).toBe(true);
    expect(compact!.jsonl).not.toContain('<system-reminder>');
    expect(compact!.jsonl).not.toContain('secret draft thought');
    expect(compact!.jsonl).not.toContain('verifyJwt');

    const rows = compact!.jsonl.split('\n').map((l) => JSON.parse(l));
    expect(rows[0].meta.harness).toBe('claude_code');
    expect(rows[0].meta.turns).toBe(2);
    expect(rows[1].role).toBe('user');
    expect(rows[1].text).toBe('Why did CDP reload flicker?');
    expect(rows[2].role).toBe('assistant');
    expect(rows[2].truncated_fields).toEqual(['text', 'tool_results']);
    expect(rows[2].tools).toEqual([{ name: 'Read', arg: 'src/server/cdp-client.ts' }]);

    const fullTurn = bridge.readSession({
      sessionId: CC_SESSION_ID,
      detail: 'full_turn',
      turn: 1
    });
    const fullRows = fullTurn!.jsonl.split('\n').map((l) => JSON.parse(l));
    const asstFull = fullRows.find((r) => r.role === 'assistant');
    expect(asstFull.text.length).toBe(720);
    expect(asstFull.tool_results).toEqual(['export function checkReload() { return true; }']);
  });

  test('projects Antigravity transcript to Compact JSONL cleanly', () => {
    const agCompact = bridge.readSession({ sessionId: AG_SESSION_ID, detail: 'compact' });
    expect(agCompact).not.toBeNull();
    expect(agCompact!.jsonl).not.toContain('<ADDITIONAL_METADATA>');
    const rows = agCompact!.jsonl.split('\n').map((l) => JSON.parse(l));
    expect(rows[0].meta.harness).toBe('antigravity');
    expect(rows[1].text).toBe('Refactor JWT verify middleware');
    expect(rows[2].tools).toEqual([{ name: 'read_file', arg: '/Users/test/auth-api/jwt.ts' }]);
    expect(rows[2].truncated_fields).toEqual(['tool_results']);
  });

  test('handles MCP initialize, tools/list, tools/call, and resources', async () => {
    const initRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05' }
    });
    expect(initRes?.result).toBeDefined();

    const notifRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      method: 'notifications/initialized'
    });
    expect(notifRes).toBeNull();

    const listToolsRes = (await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list'
    })) as any;
    expect(listToolsRes.result.tools.map((t: any) => t.name)).toEqual([
      'list_harness_sessions',
      'search_harness_sessions',
      'read_harness_session',
      'send_to_harness',
      'get_harness_task'
    ]);

    const readToolRes = (await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'read_harness_session',
        arguments: { session_id: CC_SESSION_ID.slice(0, 8), detail: 'compact' }
      }
    })) as any;
    expect(readToolRes.result.isError).toBeUndefined();
    expect(readToolRes.result.content[0].text).toContain('Why did CDP reload flicker?');

    const resourcesRes = (await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'resources/list'
    })) as any;
    expect(resourcesRes.result.resources.length).toBe(2);

    const readResourceRes = (await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'resources/read',
      params: { uri: `aura://session/cli/${AG_SESSION_ID}` }
    })) as any;
    expect(readResourceRes.result.contents[0].text).toContain('Refactor JWT verify middleware');
  });
});
