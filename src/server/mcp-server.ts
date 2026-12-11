import { getAppVersion } from './paths';
import type { SessionBridgeService } from './session-bridge';
import { SessionMessengerService, type HarnessTaskSnapshot } from './session-messenger';

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface AuraMcpServerOptions {
  bridge: SessionBridgeService;
  messenger?: SessionMessengerService;
  version?: string;
}

const MCP_PROTOCOL_VERSION = '2024-11-05';

function makeError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown
): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {})
    }
  };
}

function makeToolResult(text: string, isError = false) {
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {})
  };
}

function asOptionalStr(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim() ? val.trim() : undefined;
}

function asOptionalInt(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return Math.floor(val);
  if (typeof val === 'string' && val.trim()) {
    const parsed = Number(val.trim());
    if (Number.isFinite(parsed)) return Math.floor(parsed);
  }
  return undefined;
}

const TOOL_DEFINITIONS = [
  {
    name: 'list_harness_sessions',
    description:
      'List recent conversations across Antigravity (App & CLI) and Claude Code (CLI & Desktop). Returns session IDs, titles, project paths, turn counts, and timestamps.',
    inputSchema: {
      type: 'object',
      properties: {
        harness: {
          type: 'string',
          enum: ['all', 'antigravity', 'claude-code', 'claude_code', 'app', 'cli'],
          description: 'Filter by source harness (defaults to "all").'
        },
        project: {
          type: 'string',
          description: 'Optional project name or path substring filter.'
        },
        days: {
          type: 'number',
          description: 'Only include sessions updated within the last N days.'
        },
        limit: {
          type: 'number',
          description: 'Maximum number of sessions to return (default 20, max 100).'
        },
        include_subagents: {
          type: 'boolean',
          description: 'Include child/subagent sessions (default false).'
        }
      }
    }
  },
  {
    name: 'search_harness_sessions',
    description:
      'Search across Antigravity and Claude Code conversation titles, projects, and message transcripts. Returns matching sessions with hit turn numbers and text snippets.',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: {
          type: 'string',
          description: 'Keywords, file name, error snippet, or topic to search for.'
        },
        harness: {
          type: 'string',
          enum: ['all', 'antigravity', 'claude-code', 'claude_code', 'app', 'cli'],
          description: 'Filter by source harness (defaults to "all").'
        },
        project: {
          type: 'string',
          description: 'Optional project name or path substring filter.'
        },
        limit: {
          type: 'number',
          description: 'Maximum matching sessions to return (default 10, max 30).'
        }
      }
    }
  },
  {
    name: 'read_harness_session',
    description:
      'Read an Antigravity or Claude Code conversation as on-the-fly projected Compact JSONL (no markdown disk copy). Start with detail="compact"; when truncated_fields appears on a turn, use detail="turns" or detail="full_turn" for that specific turn.',
    inputSchema: {
      type: 'object',
      required: ['session_id'],
      properties: {
        session_id: {
          type: 'string',
          description: 'Target conversation/session UUID (or unique prefix).'
        },
        harness: {
          type: 'string',
          enum: ['all', 'antigravity', 'claude-code', 'claude_code', 'app', 'cli'],
          description: 'Optional harness hint when resolving session_id.'
        },
        detail: {
          type: 'string',
          enum: ['compact', 'turns', 'full_turn'],
          description:
            'compact: metadata + all turns summarized with truncated_fields markers (default). turns: full cleaned text for start_turn..end_turn. full_turn: full text + tool_results for a single turn.'
        },
        start_turn: {
          type: 'number',
          description: '1-based start turn when detail="turns".'
        },
        end_turn: {
          type: 'number',
          description: '1-based inclusive end turn when detail="turns".'
        },
        turn: {
          type: 'number',
          description: '1-based target turn number when detail="full_turn".'
        }
      }
    }
  },
  {
    name: 'send_to_harness',
    description:
      'Dispatch a prompt to an external harness CLI session (currently Claude Code via `claude -p`). Omit session_id to start a new session, or pass session_id to resume an existing Claude Code session. Waits up to wait_sec (default 25s) and returns completed output or a running task_id.',
    inputSchema: {
      type: 'object',
      properties: {
        harness: {
          type: 'string',
          enum: ['claude-code', 'claude_code'],
          description: 'Target harness (currently supports "claude-code", default "claude-code").'
        },
        prompt: {
          type: 'string',
          description: 'Prompt text to send to the target harness.'
        },
        session_id: {
          type: 'string',
          description:
            'Existing Claude Code session ID (or unique prefix) to resume. Omit to create a new session.'
        },
        cwd: {
          type: 'string',
          description:
            'Working directory for the session. Defaults to the session project path when resuming, or the server cwd for new sessions.'
        },
        permission_mode: {
          type: 'string',
          enum: [
            'inherit',
            'plan',
            'accept_edits',
            'auto',
            'dontAsk',
            'bypass_permissions',
            'manual'
          ],
          description:
            'Optional permission mode override. Omit or pass "inherit" to inherit the target session permission mode (when resuming) or user Claude Code settings.'
        },
        model: {
          type: 'string',
          description:
            'Optional model override passed via --model. Omit or pass "inherit" to inherit the target session model (when resuming) or user Claude Code settings.'
        },
        wait_sec: {
          type: 'number',
          description: 'Seconds to wait synchronously before returning a running task_id (0..55, default 25).'
        },
        force: {
          type: 'boolean',
          description:
            'Bypass the recent external modification guard when resuming a recently active session (default false).'
        }
      },
      required: ['prompt']
    }
  },
  {
    name: 'get_harness_task',
    description:
      'Poll or wait for a cross-harness task started by send_to_harness.',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: {
          type: 'string',
          description: 'Task ID returned by send_to_harness.'
        },
        wait_sec: {
          type: 'number',
          description: 'Optional long-poll wait in seconds (0..55, default 0).'
        }
      },
      required: ['task_id']
    }
  }
] as const;

function formatTaskSnapshot(snap: HarnessTaskSnapshot): Record<string, unknown> {
  return {
    task_id: snap.taskId,
    status: snap.status,
    harness: snap.harness,
    mode: snap.mode,
    ...(snap.sessionId ? { session_id: snap.sessionId } : {}),
    cwd: snap.cwd,
    permission_mode: snap.permissionMode,
    ...(snap.model ? { model: snap.model } : {}),
    reply_text: snap.replyText,
    tools_used: snap.toolsUsed,
    ...(snap.numTurns !== undefined ? { num_turns: snap.numTurns } : {}),
    ...(snap.durationMs !== undefined ? { duration_ms: snap.durationMs } : {}),
    ...(snap.costUsd !== undefined ? { cost_usd: snap.costUsd } : {}),
    ...(snap.error ? { error: snap.error } : {}),
    started_at: snap.startedAt,
    ...(snap.finishedAt ? { finished_at: snap.finishedAt } : {})
  };
}

/**
 * Transport-agnostic JSON-RPC 2.0 MCP server exposing cross-harness session discovery,
 * Compact JSONL reading, and cross-harness prompt dispatch.
 */
export class AuraMcpServer {
  private readonly bridge: SessionBridgeService;
  private readonly messenger: SessionMessengerService;
  private readonly version: string;

  constructor(options: AuraMcpServerOptions) {
    this.bridge = options.bridge;
    this.messenger = options.messenger ?? new SessionMessengerService({ bridge: this.bridge });
    this.version = options.version || getAppVersion();
  }

  public async handleMessage(raw: unknown): Promise<JsonRpcResponse | null> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return makeError(null, -32600, 'Invalid Request');
    }

    const req = raw as JsonRpcRequest;
    const id = req.id !== undefined ? req.id : null;
    const isNotification = req.id === undefined;

    if (typeof req.method !== 'string' || !req.method.trim()) {
      return isNotification ? null : makeError(id, -32600, 'Invalid Request: missing method');
    }

    const method = req.method.trim();
    const params =
      req.params && typeof req.params === 'object' && !Array.isArray(req.params)
        ? req.params
        : {};

    if (method.startsWith('notifications/')) {
      return null;
    }

    try {
      let result: unknown;
      switch (method) {
        case 'initialize': {
          const clientProto = asOptionalStr(params.protocolVersion);
          result = {
            protocolVersion: clientProto || MCP_PROTOCOL_VERSION,
            capabilities: {
              tools: { listChanged: false },
              resources: { listChanged: false }
            },
            serverInfo: {
              name: 'aura-bridge',
              version: this.version
            }
          };
          break;
        }
        case 'ping':
          result = {};
          break;
        case 'tools/list':
          result = { tools: TOOL_DEFINITIONS };
          break;
        case 'tools/call':
          result = await this.handleToolCall(params);
          break;
        case 'resources/list':
          result = this.handleResourcesList();
          break;
        case 'resources/read':
          result = this.handleResourcesRead(params);
          break;
        default:
          return isNotification ? null : makeError(id, -32601, `Method not found: ${method}`);
      }

      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id,
        result
      };
    } catch (err) {
      if (isNotification) return null;
      return makeError(
        id,
        -32603,
        err instanceof Error ? err.message : 'Internal MCP server error'
      );
    }
  }

  private async handleToolCall(params: Record<string, unknown>) {
    const name = asOptionalStr(params.name);
    const args =
      params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};

    if (!name) {
      return makeToolResult('Missing tool name.', true);
    }

    if (name === 'list_harness_sessions') {
      const sessions = this.bridge.listSessions({
        harness: asOptionalStr(args.harness),
        project: asOptionalStr(args.project),
        days: asOptionalInt(args.days),
        limit: asOptionalInt(args.limit),
        includeSubagents: args.include_subagents === true
      });
      return makeToolResult(
        JSON.stringify({ count: sessions.length, sessions }, null, 2)
      );
    }

    if (name === 'search_harness_sessions') {
      const query = asOptionalStr(args.query);
      if (!query) {
        return makeToolResult('Parameter "query" is required.', true);
      }
      const hits = this.bridge.searchSessions({
        query,
        harness: asOptionalStr(args.harness),
        project: asOptionalStr(args.project),
        limit: asOptionalInt(args.limit)
      });
      return makeToolResult(
        JSON.stringify(
          {
            query,
            count: hits.length,
            matches: hits.map((h) => ({
              session_id: h.session.sessionId,
              harness: h.session.harness,
              source: h.session.source,
              title: h.session.title,
              project: h.session.projectPath || h.session.projectName,
              updated_at: h.session.updatedAt,
              turns: h.session.turns,
              hit_turns: h.hitTurns
            }))
          },
          null,
          2
        )
      );
    }

    if (name === 'read_harness_session') {
      const sessionId = asOptionalStr(args.session_id);
      if (!sessionId) {
        return makeToolResult('Parameter "session_id" is required.', true);
      }
      const rawDetail = asOptionalStr(args.detail);
      const detail =
        rawDetail === 'turns' || rawDetail === 'full_turn' ? rawDetail : 'compact';

      const res = this.bridge.readSession({
        sessionId,
        harness: asOptionalStr(args.harness),
        detail,
        startTurn: asOptionalInt(args.start_turn),
        endTurn: asOptionalInt(args.end_turn),
        turn: asOptionalInt(args.turn)
      });
      if (!res) {
        return makeToolResult(`Session not found: ${sessionId}`, true);
      }
      return makeToolResult(res.jsonl);
    }

    if (name === 'send_to_harness') {
      const prompt = asOptionalStr(args.prompt);
      if (!prompt) {
        return makeToolResult('Parameter "prompt" is required.', true);
      }
      try {
        const snap = await this.messenger.send({
          harness: asOptionalStr(args.harness),
          prompt,
          sessionId: asOptionalStr(args.session_id),
          cwd: asOptionalStr(args.cwd),
          permissionMode: asOptionalStr(args.permission_mode),
          model: asOptionalStr(args.model),
          waitSec: asOptionalInt(args.wait_sec),
          force: args.force === true
        });
        return makeToolResult(
          JSON.stringify(formatTaskSnapshot(snap), null, 2),
          snap.status === 'error'
        );
      } catch (err) {
        return makeToolResult(err instanceof Error ? err.message : String(err), true);
      }
    }

    if (name === 'get_harness_task') {
      const taskId = asOptionalStr(args.task_id);
      if (!taskId) {
        return makeToolResult('Parameter "task_id" is required.', true);
      }
      const snap = await this.messenger.getTask(taskId, asOptionalInt(args.wait_sec));
      if (!snap) {
        return makeToolResult(`Task not found: ${taskId}`, true);
      }
      return makeToolResult(
        JSON.stringify(formatTaskSnapshot(snap), null, 2),
        snap.status === 'error'
      );
    }

    return makeToolResult(`Unknown tool: ${name}`, true);
  }

  private handleResourcesList() {
    const sessions = this.bridge.listSessions({ limit: 20 });
    return {
      resources: sessions.map((s) => ({
        uri: `aura://session/${s.source}/${s.sessionId}`,
        name: `[${s.source}] ${s.title}`,
        description: `${s.projectName || s.projectPath || 'unknown'} · ${s.turns} turns · ${s.updatedAt}`,
        mimeType: 'application/x-ndjson'
      }))
    };
  }

  private handleResourcesRead(params: Record<string, unknown>) {
    const uri = asOptionalStr(params.uri);
    if (!uri || !uri.startsWith('aura://session/')) {
      throw new Error(`Unsupported resource URI: ${uri || '(empty)'}`);
    }
    const rest = uri.slice('aura://session/'.length);
    const parts = rest.split('/').filter(Boolean);
    const harness = parts.length >= 2 ? parts[0] : undefined;
    const sessionId = parts.length >= 2 ? parts.slice(1).join('/') : parts[0];
    if (!sessionId) {
      throw new Error(`Invalid session resource URI: ${uri}`);
    }
    const res = this.bridge.readSession({ sessionId, harness, detail: 'compact' });
    if (!res) {
      throw new Error(`Session not found for URI: ${uri}`);
    }
    return {
      contents: [
        {
          uri,
          mimeType: 'application/x-ndjson',
          text: res.jsonl
        }
      ]
    };
  }
}
