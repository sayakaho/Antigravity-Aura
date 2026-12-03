import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { ChildProcessByStdio } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import { AntigravityHarnessAdapter } from '../src/harness/adapters/antigravity';
import { ClaudeCodeHarnessAdapter } from '../src/harness/adapters/claude-code';
import { AuraMcpServer } from '../src/server/mcp-server';
import { SessionBridgeService } from '../src/server/session-bridge';
import {
  SessionMessengerService,
  type MessengerSpawnFn
} from '../src/server/session-messenger';
import { openWritableDb } from '../src/server/sqlite-proto';

class MockChildProcess extends EventEmitter {
  public stdout = new PassThrough();
  public stderr = new PassThrough();
}

let tmpRoot = '';
let projectDir = '';
let ccJsonlPath = '';
let bridge!: SessionBridgeService;

const CC_SESSION_ID = '11111111-2222-3333-4444-555555555555';
const AG_SESSION_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

beforeAll(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aura-messenger-test-'));
  projectDir = path.join(tmpRoot, 'proj-aura');
  fs.mkdirSync(projectDir, { recursive: true });

  const claudeDir = path.join(tmpRoot, 'claude');
  const ccProjectDir = path.join(claudeDir, 'projects', '-tmp-proj-aura');
  fs.mkdirSync(ccProjectDir, { recursive: true });
  ccJsonlPath = path.join(ccProjectDir, `${CC_SESSION_ID}.jsonl`);
  fs.writeFileSync(
    ccJsonlPath,
    `${JSON.stringify({
      type: 'user',
      sessionId: CC_SESSION_ID,
      cwd: projectDir,
      permissionMode: 'bypassPermissions',
      timestamp: '2026-12-01T10:00:00Z',
      message: { role: 'user', content: 'Initial task' }
    })}\n${JSON.stringify({
      type: 'assistant',
      sessionId: CC_SESSION_ID,
      requestId: 'req-init-1',
      timestamp: '2026-12-01T10:00:05Z',
      message: {
        id: 'msg-init-1',
        role: 'assistant',
        model: 'deepseek-v4.1-flash',
        content: [{ type: 'text', text: 'Ready.' }],
        usage: { input_tokens: 100, output_tokens: 20 }
      }
    })}\n`
  );
  // Make the fixture file appear idle (> 1 minute old) so active-session mtime check passes by default
  const stale = new Date(Date.now() - 120_000);
  fs.utimesSync(ccJsonlPath, stale, stale);

  const agDir = path.join(tmpRoot, 'antigravity');
  const dbDir = path.join(agDir, 'conversations');
  fs.mkdirSync(dbDir, { recursive: true });
  const dbPath = path.join(agDir, 'conversation_summaries.db');
  const db = openWritableDb(dbPath);
  if (!db) throw new Error('Failed to create fixture conversation_summaries.db');
  db.exec(`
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
  db.prepare(
    `INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run!(
    AG_SESSION_ID,
    'Antigravity Session',
    1,
    '2026-12-01T12:00:00Z',
    'proj-aura',
    'coder',
    `file://${projectDir}`,
    'IDLE',
    '',
    0
  );
  db.flushToDisk?.();
  db.close();

  bridge = new SessionBridgeService({
    adapters: [
      new ClaudeCodeHarnessAdapter({ baseDir: claudeDir }),
      new AntigravityHarnessAdapter({
        id: 'app',
        baseDir: agDir,
        displayName: 'Antigravity App',
        shortLabel: 'App',
        kind: 'ide'
      })
    ]
  });
});

afterAll(() => {
  if (tmpRoot && fs.existsSync(tmpRoot)) {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

describe('SessionMessengerService (Claude Code)', () => {
  test('starts a new session, strips env markers, increments depth, and parses stream-json', async () => {
    const captured: Array<{ command: string; args: string[]; cwd: string; env: Record<string, string | undefined> }> = [];
    const spawnFn: MessengerSpawnFn = (command, args, opts) => {
      captured.push({ command, args, cwd: opts.cwd, env: opts.env });
      const child = new MockChildProcess();
      queueMicrotask(() => {
        child.stdout.write(
          `${JSON.stringify({
            type: 'system',
            subtype: 'init',
            session_id: 'new-cc-session-999',
            model: 'claude-sonnet-4-6',
            permissionMode: 'bypassPermissions'
          })}\n`
        );
        child.stdout.write(
          `${JSON.stringify({
            type: 'assistant',
            session_id: 'new-cc-session-999',
            message: {
              role: 'assistant',
              model: 'claude-sonnet-4-6',
              content: [
                { type: 'tool_use', name: 'Read', input: { file_path: 'src/index.ts' } },
                { type: 'text', text: 'Checked src/index.ts.' }
              ]
            }
          })}\n`
        );
        child.stdout.write(
          `${JSON.stringify({
            type: 'result',
            subtype: 'success',
            is_error: false,
            session_id: 'new-cc-session-999',
            result: 'Final analysis: OK',
            num_turns: 1,
            duration_ms: 420,
            total_cost_usd: 0.0012
          })}\n`
        );
        child.stdout.end();
        child.emit('close', 0);
      });
      return child as unknown as ChildProcessByStdio<null, Readable, Readable>;
    };

    const messenger = new SessionMessengerService({
      bridge,
      claudeBin: '/mock/bin/claude',
      spawnFn,
      env: {
        PATH: process.env.PATH,
        ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9999',
        ANTIGRAVITY_CSRF_TOKEN: 'secret-token',
        CLAUDECODE: '1',
        CLAUDE_CODE_ENTRYPOINT: 'cli'
      }
    });

    const snap = await messenger.send({
      prompt: 'Inspect architecture',
      cwd: projectDir
    });

    expect(captured).toHaveLength(1);
    expect(captured[0].command).toBe('/mock/bin/claude');
    expect(captured[0].cwd).toBe(projectDir);
    expect(captured[0].args).toEqual([
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-prompts',
      'none',
      '--',
      'Inspect architecture'
    ]);
    expect(captured[0].env.ANTIGRAVITY_LS_ADDRESS).toBeUndefined();
    expect(captured[0].env.ANTIGRAVITY_CSRF_TOKEN).toBeUndefined();
    expect(captured[0].env.CLAUDECODE).toBeUndefined();
    expect(captured[0].env.CLAUDE_CODE_ENTRYPOINT).toBeUndefined();
    expect(captured[0].env.AURA_BRIDGE_DEPTH).toBe('1');

    expect(snap.status).toBe('completed');
    expect(snap.mode).toBe('new');
    expect(snap.permissionMode).toBe('bypassPermissions');
    expect(snap.model).toBe('claude-sonnet-4-6');
    expect(snap.sessionId).toBe('new-cc-session-999');
    expect(snap.replyText).toBe('Final analysis: OK');
    expect(snap.toolsUsed).toEqual([{ name: 'Read', arg: 'src/index.ts' }]);
    expect(snap.numTurns).toBe(1);
    expect(snap.costUsd).toBe(0.0012);
  });

  test('resumes existing Claude session by prefix and infers cwd from session projectPath', async () => {
    const captured: Array<{ args: string[]; cwd: string }> = [];
    const spawnFn: MessengerSpawnFn = (_cmd, args, opts) => {
      captured.push({ args, cwd: opts.cwd });
      const child = new MockChildProcess();
      queueMicrotask(() => {
        child.stdout.write(
          `${JSON.stringify({
            type: 'result',
            subtype: 'success',
            is_error: false,
            session_id: CC_SESSION_ID,
            result: 'Resumed OK'
          })}\n`
        );
        child.stdout.end();
        child.emit('close', 0);
      });
      return child as unknown as ChildProcessByStdio<null, Readable, Readable>;
    };

    const messenger = new SessionMessengerService({
      bridge,
      claudeBin: '/mock/bin/claude',
      spawnFn
    });

    const snapInherited = await messenger.send({
      sessionId: '11111111',
      prompt: 'Inherit session config'
    });

    expect(captured[0].cwd).toBe(projectDir);
    expect(captured[0].args).toContain('--resume');
    expect(captured[0].args).toContain(CC_SESSION_ID);
    expect(captured[0].args).toContain('--permission-mode');
    expect(captured[0].args).toContain('bypassPermissions');
    expect(captured[0].args).toContain('--model');
    expect(captured[0].args).toContain('deepseek-v4.1-flash');
    expect(snapInherited.mode).toBe('resume');
    expect(snapInherited.sessionId).toBe(CC_SESSION_ID);
    expect(snapInherited.permissionMode).toBe('bypassPermissions');
    expect(snapInherited.model).toBe('deepseek-v4.1-flash');
    expect(snapInherited.replyText).toBe('Resumed OK');

    const snapExplicit = await messenger.send({
      sessionId: CC_SESSION_ID,
      prompt: 'Explicit override',
      permissionMode: 'accept_edits',
      model: 'claude-opus-4-6-thinking'
    });
    expect(captured[1].args).toContain('acceptEdits');
    expect(captured[1].args).toContain('claude-opus-4-6-thinking');
    expect(snapExplicit.permissionMode).toBe('acceptEdits');
    expect(snapExplicit.model).toBe('claude-opus-4-6-thinking');
  });

  test('supports async execution (wait_sec=0) + getTask polling and blocks concurrent resume on same session', async () => {
    let activeChild!: MockChildProcess;
    const spawnFn: MessengerSpawnFn = () => {
      activeChild = new MockChildProcess();
      queueMicrotask(() => {
        activeChild.stdout.write(
          `${JSON.stringify({
            type: 'assistant',
            session_id: CC_SESSION_ID,
            message: {
              role: 'assistant',
              content: [{ type: 'text', text: 'Working on step 1...' }]
            }
          })}\n`
        );
      });
      return activeChild as unknown as ChildProcessByStdio<null, Readable, Readable>;
    };

    const messenger = new SessionMessengerService({
      bridge,
      claudeBin: '/mock/bin/claude',
      spawnFn
    });

    const initial = await messenger.send({
      sessionId: CC_SESSION_ID,
      prompt: 'Long task',
      waitSec: 0
    });
    expect(initial.status).toBe('running');

    await expect(
      messenger.send({
        sessionId: CC_SESSION_ID,
        prompt: 'Concurrent write'
      })
    ).rejects.toThrow('already has an active Aura task');

    setTimeout(() => {
      activeChild.stdout.write(
        `${JSON.stringify({
          type: 'result',
          subtype: 'success',
          is_error: false,
          session_id: CC_SESSION_ID,
          result: 'Background finished'
        })}\n`
      );
      activeChild.stdout.end();
      activeChild.emit('close', 0);
    }, 30);

    const polled = await messenger.getTask(initial.taskId, 5);
    expect(polled).not.toBeNull();
    expect(polled!.status).toBe('completed');
    expect(polled!.replyText).toBe('Background finished');
  });

  test('enforces external active mtime guard unless force=true, recursion guard, and non-claude rejection', async () => {
    const messengerFresh = new SessionMessengerService({
      bridge,
      claudeBin: '/mock/bin/claude',
      statSyncFn: (p) =>
        p === ccJsonlPath
          ? { mtimeMs: Date.now() - 1000, isDirectory: () => false }
          : fs.statSync(p),
      spawnFn: () => {
        const child = new MockChildProcess();
        queueMicrotask(() => {
          child.stdout.write(
            `${JSON.stringify({
              type: 'result',
              is_error: false,
              session_id: CC_SESSION_ID,
              result: 'Forced resume OK'
            })}\n`
          );
          child.stdout.end();
          child.emit('close', 0);
        });
        return child as unknown as ChildProcessByStdio<null, Readable, Readable>;
      }
    });

    await expect(
      messengerFresh.send({ sessionId: CC_SESSION_ID, prompt: 'Check lock' })
    ).rejects.toThrow('may be active in another terminal/window');

    const forced = await messengerFresh.send({
      sessionId: CC_SESSION_ID,
      prompt: 'Force resume',
      force: true
    });
    expect(forced.status).toBe('completed');
    expect(forced.replyText).toBe('Forced resume OK');

    await expect(
      messengerFresh.send({ sessionId: AG_SESSION_ID, prompt: 'Try ag session' })
    ).rejects.toThrow('currently supports dispatching only to "claude-code"');

    const deepMessenger = new SessionMessengerService({
      bridge,
      env: { AURA_BRIDGE_DEPTH: '2' }
    });
    await expect(
      deepMessenger.send({ prompt: 'Nested', cwd: projectDir })
    ).rejects.toThrow('recursion limit reached');
  });

  test('MCP server exposes send_to_harness and get_harness_task tools', async () => {
    const spawnFn: MessengerSpawnFn = () => {
      const child = new MockChildProcess();
      queueMicrotask(() => {
        child.stdout.write(
          `${JSON.stringify({
            type: 'result',
            is_error: false,
            session_id: 'mcp-cc-1',
            result: 'MCP response OK'
          })}\n`
        );
        child.stdout.end();
        child.emit('close', 0);
      });
      return child as unknown as ChildProcessByStdio<null, Readable, Readable>;
    };

    const messenger = new SessionMessengerService({
      bridge,
      claudeBin: '/mock/bin/claude',
      spawnFn
    });
    const mcp = new AuraMcpServer({ bridge, messenger });

    const listResp = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const tools = (listResp?.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
    expect(tools).toContain('send_to_harness');
    expect(tools).toContain('get_harness_task');

    const callResp = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'send_to_harness',
        arguments: {
          harness: 'claude-code',
          prompt: 'Hello via MCP',
          cwd: projectDir
        }
      }
    });
    const text = (callResp?.result as { content: Array<{ text: string }> }).content[0].text;
    const parsed = JSON.parse(text) as { task_id: string; status: string; reply_text: string; session_id: string };
    expect(parsed.status).toBe('completed');
    expect(parsed.session_id).toBe('mcp-cc-1');
    expect(parsed.reply_text).toBe('MCP response OK');

    const taskResp = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'get_harness_task',
        arguments: { task_id: parsed.task_id }
      }
    });
    const taskParsed = JSON.parse(
      (taskResp?.result as { content: Array<{ text: string }> }).content[0].text
    ) as { status: string };
    expect(taskParsed.status).toBe('completed');
  });
});
