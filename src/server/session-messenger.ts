import { spawn, type ChildProcessByStdio } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { sanitizeCoreServerEnv } from './cli-bridge';
import { DEFAULT_CORE_WEB_PORT } from './paths';
import { SessionBridgeService, summarizeToolArg } from './session-bridge';

export type NormalizedClaudePermissionMode =
  | 'plan'
  | 'acceptEdits'
  | 'auto'
  | 'dontAsk'
  | 'bypassPermissions'
  | 'manual';
export type HarnessTaskStatus = 'running' | 'completed' | 'error';

export interface HarnessTaskToolCall {
  name: string;
  arg?: string;
}

export interface HarnessTaskSnapshot {
  taskId: string;
  status: HarnessTaskStatus;
  harness: 'claude_code';
  mode: 'new' | 'resume';
  sessionId?: string;
  cwd: string;
  permissionMode: NormalizedClaudePermissionMode | 'inherit' | string;
  replyText: string;
  toolsUsed: HarnessTaskToolCall[];
  model?: string;
  numTurns?: number;
  durationMs?: number;
  costUsd?: number;
  error?: string;
  startedAt: string;
  finishedAt?: string;
}

export interface SendToHarnessOptions {
  harness?: string;
  prompt: string;
  sessionId?: string;
  cwd?: string;
  permissionMode?: string;
  model?: string;
  waitSec?: number;
  force?: boolean;
}

export type MessengerSpawnFn = (
  command: string,
  args: string[],
  options: {
    cwd: string;
    env: Record<string, string | undefined>;
    stdio: ['ignore', 'pipe', 'pipe'];
  }
) => ChildProcessByStdio<null, Readable, Readable>;

export interface SessionMessengerOptions {
  bridge?: SessionBridgeService;
  claudeBin?: string;
  spawnFn?: MessengerSpawnFn;
  statSyncFn?: (filePath: string) => { mtimeMs: number; isDirectory?: () => boolean };
  existsSyncFn?: (filePath: string) => boolean;
  env?: Record<string, string | undefined>;
  defaultWebPort?: number;
  maxBridgeDepth?: number;
  activeSessionGraceMs?: number;
  maxTaskHistory?: number;
}

interface InternalTaskRecord {
  snapshot: HarnessTaskSnapshot;
  assistantTexts: string[];
  resultText?: string;
  stderrTail: string;
  stdoutBuffer: string;
  lockKey?: string;
  donePromise: Promise<HarnessTaskSnapshot>;
  resolveDone: (snap: HarnessTaskSnapshot) => void;
}

const DEFAULT_WAIT_SEC = 25;
const MAX_WAIT_SEC = 55;
const DEFAULT_MAX_BRIDGE_DEPTH = 2;
const DEFAULT_ACTIVE_GRACE_MS = 15_000;
const DEFAULT_MAX_TASK_HISTORY = 100;
const MAX_STDERR_CHARS = 4000;

function isClaudeTarget(harness: string): boolean {
  const norm = harness.trim().toLowerCase();
  return norm === 'claude-code' || norm === 'claude_code' || norm === 'cc';
}

function parseKnownPermissionMode(raw: string): NormalizedClaudePermissionMode | undefined {
  const norm = raw.trim();
  if (norm === 'plan') return 'plan';
  if (norm === 'accept_edits' || norm === 'acceptEdits') return 'acceptEdits';
  if (norm === 'auto') return 'auto';
  if (norm === 'dontAsk' || norm === 'dont_ask') return 'dontAsk';
  if (norm === 'bypassPermissions' || norm === 'bypass_permissions') return 'bypassPermissions';
  if (norm === 'manual') return 'manual';
  return undefined;
}

function normalizePermissionMode(raw?: string): NormalizedClaudePermissionMode | undefined {
  const norm = (raw || '').trim();
  if (!norm || norm === 'inherit') return undefined;
  const parsed = parseKnownPermissionMode(norm);
  if (parsed) return parsed;
  throw new Error(
    `Unsupported permission_mode "${raw}". Expected one of: inherit, plan, accept_edits, auto, dontAsk, bypass_permissions, manual.`
  );
}

const SESSION_DEFAULTS_TAIL_BYTES = 64 * 1024;

/**
 * Reads the last non-synthetic assistant model and user permissionMode from a Claude Code JSONL transcript
 * by scanning backwards in 64KB chunks from EOF so resumed runs inherit session settings without loading huge files.
 */
export function extractClaudeSessionDefaults(backingPath?: string): {
  model?: string;
  permissionMode?: NormalizedClaudePermissionMode;
} {
  if (!backingPath) return {};

  let fd: number | null = null;
  try {
    const st = fs.statSync(backingPath);
    if (!st.isFile() || st.size <= 0) return {};

    let model: string | undefined;
    let permissionMode: NormalizedClaudePermissionMode | undefined;

    const scanLinesReverse = (text: string): void => {
      const lines = text.split(/\r?\n/);
      for (let i = lines.length - 1; i >= 0; i--) {
        if (model && permissionMode) return;
        const line = lines[i].trim();
        if (!line) continue;
        if (!line.includes('"user"') && !line.includes('"assistant"')) continue;
        let rec: Record<string, unknown>;
        try {
          const parsed = JSON.parse(line) as unknown;
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
          rec = parsed as Record<string, unknown>;
        } catch {
          continue;
        }

        if (!permissionMode && rec.type === 'user' && typeof rec.permissionMode === 'string') {
          const parsedMode = parseKnownPermissionMode(rec.permissionMode);
          if (parsedMode) permissionMode = parsedMode;
        } else if (!model && rec.type === 'assistant' && rec.isApiErrorMessage !== true) {
          const msg = rec.message as Record<string, unknown> | undefined;
          const rawModel = typeof msg?.model === 'string' ? msg.model.trim() : '';
          if (rawModel && rawModel !== '<synthetic>') {
            model = rawModel;
          }
        }
      }
    };

    if (st.size <= SESSION_DEFAULTS_TAIL_BYTES) {
      scanLinesReverse(fs.readFileSync(backingPath, 'utf8'));
      return { model, permissionMode };
    }

    fd = fs.openSync(backingPath, 'r');
    let end = st.size;
    while (end > 0 && (!model || !permissionMode)) {
      const start = Math.max(0, end - SESSION_DEFAULTS_TAIL_BYTES);
      const len = end - start;
      const buf = Buffer.allocUnsafe(len);
      const bytesRead = fs.readSync(fd, buf, 0, len, start);
      if (bytesRead <= 0) break;

      const chunk = buf.toString('utf8', 0, bytesRead);
      if (start > 0) {
        const firstNl = chunk.indexOf('\n');
        if (firstNl >= 0) {
          scanLinesReverse(chunk.slice(firstNl + 1));
          const nextEnd = start + Buffer.byteLength(chunk.slice(0, firstNl), 'utf8');
          end = nextEnd < end ? nextEnd : start;
        } else {
          end = start;
        }
      } else {
        scanLinesReverse(chunk);
        break;
      }
    }

    return { model, permissionMode };
  } catch {
    return {};
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

function clampWaitSec(waitSec: number | undefined, fallback: number): number {
  if (typeof waitSec !== 'number' || !Number.isFinite(waitSec)) return fallback;
  return Math.max(0, Math.min(MAX_WAIT_SEC, Math.floor(waitSec)));
}

function appendBounded(current: string, chunk: string, limit: number): string {
  const next = current + chunk;
  return next.length <= limit ? next : next.slice(next.length - limit);
}

/**
 * Resolves the local `claude` CLI executable without hardcoding user-only assumptions.
 */
export function resolveClaudeExecutable(
  explicitBin: string | undefined,
  env: Record<string, string | undefined>,
  existsSyncFn: (p: string) => boolean = fs.existsSync
): string {
  const candidate = explicitBin?.trim() || env.AURA_CLAUDE_BIN?.trim();
  if (candidate) return candidate;

  const localCandidate = path.join(os.homedir(), '.local', 'bin', 'claude');
  if (existsSyncFn(localCandidate)) {
    return localCandidate;
  }
  return 'claude';
}

/**
 * Dispatches prompts to external harness CLIs (currently Claude Code `claude -p`)
 * with loop guards, per-session serialization, and sync-wait + background task tracking.
 */
export class SessionMessengerService {
  private readonly bridge: SessionBridgeService;
  private readonly claudeBin?: string;
  private readonly spawnFn: MessengerSpawnFn;
  private readonly statSyncFn: (p: string) => { mtimeMs: number; isDirectory?: () => boolean };
  private readonly existsSyncFn: (p: string) => boolean;
  private readonly baseEnv: Record<string, string | undefined>;
  private readonly defaultWebPort: number;
  private readonly maxBridgeDepth: number;
  private readonly activeSessionGraceMs: number;
  private readonly maxTaskHistory: number;

  private readonly tasks = new Map<string, InternalTaskRecord>();
  private readonly busySessions = new Map<string, string>();
  private readonly lastCompletedBySession = new Map<string, number>();

  constructor(options: SessionMessengerOptions = {}) {
    this.bridge = options.bridge ?? new SessionBridgeService();
    this.claudeBin = options.claudeBin;
    this.spawnFn =
      options.spawnFn ??
      ((command, args, opts) =>
        spawn(command, args, {
          cwd: opts.cwd,
          env: opts.env,
          stdio: opts.stdio
        }));
    this.statSyncFn = options.statSyncFn ?? ((p) => fs.statSync(p));
    this.existsSyncFn = options.existsSyncFn ?? ((p) => fs.existsSync(p));
    this.baseEnv = options.env ?? process.env;
    this.defaultWebPort = options.defaultWebPort ?? DEFAULT_CORE_WEB_PORT;
    this.maxBridgeDepth = options.maxBridgeDepth ?? DEFAULT_MAX_BRIDGE_DEPTH;
    this.activeSessionGraceMs = options.activeSessionGraceMs ?? DEFAULT_ACTIVE_GRACE_MS;
    this.maxTaskHistory = options.maxTaskHistory ?? DEFAULT_MAX_TASK_HISTORY;
  }

  public async send(options: SendToHarnessOptions): Promise<HarnessTaskSnapshot> {
    const prompt = (options.prompt || '').trim();
    if (!prompt) {
      throw new Error('Parameter "prompt" is required.');
    }

    const currentDepth = Math.max(0, Number(this.baseEnv.AURA_BRIDGE_DEPTH || '0') || 0);
    if (currentDepth >= this.maxBridgeDepth) {
      throw new Error(
        `Bridge recursion limit reached (AURA_BRIDGE_DEPTH=${currentDepth} >= ${this.maxBridgeDepth}). Refusing nested cross-harness dispatch.`
      );
    }

    const requestedSessionId = options.sessionId?.trim() || undefined;
    let resolvedSession = requestedSessionId ? this.bridge.findSession(requestedSessionId) : null;

    if (options.harness?.trim() && !isClaudeTarget(options.harness)) {
      throw new Error(
        `Harness "${options.harness}" is not enabled for send_to_harness yet. Currently only "claude-code" is supported in Step 2.`
      );
    }

    if (resolvedSession && resolvedSession.harness !== 'claude_code') {
      throw new Error(
        `Session "${resolvedSession.sessionId}" belongs to "${resolvedSession.source}". Step 2 currently supports dispatching only to "claude-code" sessions.`
      );
    }

    if (requestedSessionId && !resolvedSession) {
      // Narrow check with explicit claude-code filter in case prefix matched ambiguously across harnesses
      resolvedSession = this.bridge.findSession(requestedSessionId, 'claude-code');
      if (!resolvedSession) {
        throw new Error(
          `Claude Code session not found: ${requestedSessionId}. Omit session_id to start a new session.`
        );
      }
    }

    const targetSessionId = resolvedSession?.sessionId;
    if (targetSessionId) {
      const runningTaskId = this.busySessions.get(targetSessionId);
      if (runningTaskId) {
        throw new Error(
          `Session "${targetSessionId}" already has an active Aura task (${runningTaskId}). Poll it with get_harness_task.`
        );
      }

      if (!options.force && resolvedSession?.backingPath) {
        this.assertSessionNotExternallyActive(targetSessionId, resolvedSession.backingPath);
      }
    }

    const inheritedDefaults = resolvedSession
      ? extractClaudeSessionDefaults(resolvedSession.backingPath)
      : {};
    const explicitPermissionMode = normalizePermissionMode(options.permissionMode);
    const permissionMode = explicitPermissionMode ?? inheritedDefaults.permissionMode;
    const explicitModel =
      options.model?.trim() && options.model.trim() !== 'inherit'
        ? options.model.trim()
        : undefined;
    const targetModel = explicitModel ?? inheritedDefaults.model;
    const cwd = this.resolveTargetCwd(options.cwd, resolvedSession?.projectPath);
    const waitSec = clampWaitSec(options.waitSec, DEFAULT_WAIT_SEC);
    const mode: 'new' | 'resume' = targetSessionId ? 'resume' : 'new';

    const args = ['-p', '--output-format', 'stream-json', '--verbose'];
    if (permissionMode) {
      args.push('--permission-mode', permissionMode);
    }
    args.push('--permission-prompts', 'none');
    if (targetSessionId) {
      args.push('--resume', targetSessionId);
    }
    if (targetModel) {
      args.push('--model', targetModel);
    }
    args.push('--', prompt);

    const childEnv = this.buildChildEnv(currentDepth);
    const claudeExe = resolveClaudeExecutable(this.claudeBin, this.baseEnv, this.existsSyncFn);

    let child: ChildProcessByStdio<null, Readable, Readable>;
    try {
      child = this.spawnFn(claudeExe, args, {
        cwd,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (err) {
      throw new Error(
        `Failed to launch "${claudeExe}": ${err instanceof Error ? err.message : String(err)}`
      );
    }

    const taskId = `cc_${crypto.randomUUID().slice(0, 12)}`;
    let resolveDone!: (snap: HarnessTaskSnapshot) => void;
    const donePromise = new Promise<HarnessTaskSnapshot>((resolve) => {
      resolveDone = resolve;
    });

    const record: InternalTaskRecord = {
      snapshot: {
        taskId,
        status: 'running',
        harness: 'claude_code',
        mode,
        ...(targetSessionId ? { sessionId: targetSessionId } : {}),
        cwd,
        permissionMode: permissionMode ?? 'inherit',
        replyText: '',
        toolsUsed: [],
        ...(targetModel ? { model: targetModel } : {}),
        startedAt: new Date().toISOString()
      },
      assistantTexts: [],
      stderrTail: '',
      stdoutBuffer: '',
      lockKey: targetSessionId,
      donePromise,
      resolveDone
    };

    if (targetSessionId) {
      this.busySessions.set(targetSessionId, taskId);
    }
    this.storeTask(record);
    this.attachProcessListeners(record, child);

    if (waitSec <= 0) {
      return this.cloneSnapshot(record);
    }

    return await this.waitForTaskOrTimeout(record, waitSec * 1000);
  }

  public async getTask(taskId: string, waitSec?: number): Promise<HarnessTaskSnapshot | null> {
    const record = this.tasks.get(taskId.trim());
    if (!record) return null;

    const clampedWait = clampWaitSec(waitSec, 0);
    if (record.snapshot.status === 'running' && clampedWait > 0) {
      return await this.waitForTaskOrTimeout(record, clampedWait * 1000);
    }
    return this.cloneSnapshot(record);
  }

  private assertSessionNotExternallyActive(sessionId: string, backingPath: string): void {
    try {
      const stat = this.statSyncFn(backingPath);
      const ageMs = Date.now() - stat.mtimeMs;
      if (ageMs >= 0 && ageMs < this.activeSessionGraceMs) {
        const lastAuraCompletion = this.lastCompletedBySession.get(sessionId);
        // Allow immediate Aura-to-Aura follow-ups without tripping on our own recent write
        const modifiedAfterAura = !lastAuraCompletion || stat.mtimeMs > lastAuraCompletion + 1500;
        if (modifiedAfterAura) {
          throw new Error(
            `Session "${sessionId}" was modified ${(ageMs / 1000).toFixed(1)}s ago and may be active in another terminal/window. Pass force: true to resume anyway, or omit session_id to start a new session.`
          );
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('may be active in another')) {
        throw err;
      }
      // If stat fails for another reason (e.g. file moved), let CLI report the authoritative status.
    }
  }

  private resolveTargetCwd(explicitCwd?: string, sessionProjectPath?: string): string {
    const candidate = explicitCwd?.trim() || sessionProjectPath?.trim() || process.cwd();
    const resolved = path.resolve(candidate);
    if (!this.existsSyncFn(resolved)) {
      throw new Error(`Target working directory does not exist: ${resolved}`);
    }
    try {
      const st = this.statSyncFn(resolved);
      if (st.isDirectory && !st.isDirectory()) {
        throw new Error(`Target cwd is not a directory: ${resolved}`);
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('not a directory')) throw err;
    }
    return resolved;
  }

  private buildChildEnv(currentDepth: number): Record<string, string | undefined> {
    const clean = sanitizeCoreServerEnv(this.baseEnv, this.defaultWebPort);
    // Avoid nesting-guard blocks when Aura MCP or hook inherits parent Claude Code session markers
    delete clean.CLAUDECODE;
    delete clean.CLAUDE_CODE_ENTRYPOINT;
    clean.AURA_BRIDGE_DEPTH = String(currentDepth + 1);
    return clean;
  }

  private storeTask(record: InternalTaskRecord): void {
    this.tasks.set(record.snapshot.taskId, record);
    if (this.tasks.size <= this.maxTaskHistory) return;

    for (const [id, entry] of this.tasks) {
      if (entry.snapshot.status !== 'running') {
        this.tasks.delete(id);
        if (this.tasks.size <= this.maxTaskHistory) break;
      }
    }
  }

  private attachProcessListeners(
    record: InternalTaskRecord,
    child: ChildProcessByStdio<null, Readable, Readable>
  ): void {
    let settled = false;

    const finalize = (status: 'completed' | 'error', errorMessage?: string) => {
      if (settled) return;
      settled = true;

      if (record.stdoutBuffer.trim()) {
        this.consumeStreamLine(record, record.stdoutBuffer);
        record.stdoutBuffer = '';
      }

      if (record.lockKey && this.busySessions.get(record.lockKey) === record.snapshot.taskId) {
        this.busySessions.delete(record.lockKey);
        this.lastCompletedBySession.set(record.lockKey, Date.now());
      } else if (record.snapshot.sessionId) {
        this.lastCompletedBySession.set(record.snapshot.sessionId, Date.now());
      }

      record.snapshot.status = status;
      record.snapshot.finishedAt = new Date().toISOString();
      record.snapshot.replyText = this.buildReplyText(record);
      if (errorMessage) {
        record.snapshot.error = errorMessage;
      }

      record.resolveDone(this.cloneSnapshot(record));
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      record.stdoutBuffer += chunk;
      const lines = record.stdoutBuffer.split(/\r?\n/);
      record.stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim()) {
          this.consumeStreamLine(record, line);
        }
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      record.stderrTail = appendBounded(record.stderrTail, chunk, MAX_STDERR_CHARS);
    });

    child.on('error', (err) => {
      finalize('error', err instanceof Error ? err.message : String(err));
    });

    child.on('close', (code) => {
      if (record.snapshot.error) {
        finalize('error', record.snapshot.error);
        return;
      }
      if (code === 0) {
        finalize('completed');
        return;
      }
      const stderrMsg = record.stderrTail.trim();
      finalize(
        'error',
        stderrMsg || record.resultText || `claude process exited with code ${code ?? 'unknown'}`
      );
    });
  }

  private consumeStreamLine(record: InternalTaskRecord, line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;

    const event = parsed as Record<string, unknown>;
    if (typeof event.session_id === 'string' && event.session_id.trim()) {
      const sid = event.session_id.trim();
      if (!record.snapshot.sessionId) {
        record.snapshot.sessionId = sid;
      }
      if (!record.lockKey) {
        record.lockKey = sid;
        this.busySessions.set(sid, record.snapshot.taskId);
      }
    }

    if (event.type === 'system' && event.subtype === 'init') {
      if (typeof event.model === 'string' && event.model.trim()) {
        record.snapshot.model = event.model.trim();
      }
      if (typeof event.permissionMode === 'string' && event.permissionMode.trim()) {
        record.snapshot.permissionMode = event.permissionMode.trim();
      }
      return;
    }

    if (event.type === 'assistant') {
      const msg = event.message as Record<string, unknown> | undefined;
      if (msg && typeof msg === 'object') {
        if (typeof msg.model === 'string' && msg.model.trim() && msg.model !== '<synthetic>') {
          record.snapshot.model = msg.model.trim();
        }
        if (Array.isArray(msg.content)) {
          for (const block of msg.content) {
            if (!block || typeof block !== 'object') continue;
            const b = block as Record<string, unknown>;
            if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
              record.assistantTexts.push(b.text.trim());
            } else if (b.type === 'tool_use' && typeof b.name === 'string' && b.name.trim()) {
              const arg = summarizeToolArg(b.input);
              record.snapshot.toolsUsed.push({
                name: b.name.trim(),
                ...(arg ? { arg } : {})
              });
            }
          }
        }
      }
      if (event.is_api_error_message === true) {
        const lastText = record.assistantTexts[record.assistantTexts.length - 1];
        if (lastText) {
          record.snapshot.error = lastText;
        }
      }
      record.snapshot.replyText = this.buildReplyText(record);
      return;
    }

    if (event.type === 'result') {
      if (typeof event.result === 'string' && event.result.trim()) {
        record.resultText = event.result.trim();
      }
      if (typeof event.num_turns === 'number') {
        record.snapshot.numTurns = event.num_turns;
      }
      if (typeof event.duration_ms === 'number') {
        record.snapshot.durationMs = event.duration_ms;
      }
      if (typeof event.total_cost_usd === 'number') {
        record.snapshot.costUsd = event.total_cost_usd;
      }
      if (event.is_error === true) {
        record.snapshot.error = record.resultText || record.snapshot.error || 'Claude Code returned an error result.';
      }
      record.snapshot.replyText = this.buildReplyText(record);
    }
  }

  private buildReplyText(record: InternalTaskRecord): string {
    if (record.resultText) return record.resultText;
    return record.assistantTexts.join('\n\n').trim();
  }

  private cloneSnapshot(record: InternalTaskRecord): HarnessTaskSnapshot {
    return {
      ...record.snapshot,
      replyText: this.buildReplyText(record),
      toolsUsed: record.snapshot.toolsUsed.map((t) => ({ ...t }))
    };
  }

  private async waitForTaskOrTimeout(
    record: InternalTaskRecord,
    timeoutMs: number
  ): Promise<HarnessTaskSnapshot> {
    if (record.snapshot.status !== 'running' || timeoutMs <= 0) {
      return this.cloneSnapshot(record);
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        record.donePromise,
        new Promise<HarnessTaskSnapshot>((resolve) => {
          timer = setTimeout(() => {
            resolve(this.cloneSnapshot(record));
          }, timeoutMs);
        })
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
