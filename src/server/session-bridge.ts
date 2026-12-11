import fs from 'node:fs';
import path from 'node:path';
import { AntigravityHarnessAdapter } from '../harness/adapters/antigravity';
import {
  ClaudeCodeHarnessAdapter,
  forEachJsonlLine,
  IDE_CONTEXT_TAG_RE,
  isRealUserTurnRecord,
  SKIP_NON_CONVERSATION_LINE_RE
} from '../harness/adapters/claude-code';
import type { HarnessAdapter, HarnessSessionEntry } from '../harness/types';
import { resolveSummaryProjectInfo } from '../shared/project';
import { parseEpochSecFromIso } from './analytics/session-loader';
import {
  ANTIGRAVITY_CLI_DATA_DIR,
  ANTIGRAVITY_DATA_DIR,
  CLAUDE_CODE_DATA_DIR,
  getFileMtimeSig
} from './paths';

export type BridgeHarnessFamily = 'antigravity' | 'claude_code';
export type BridgeHarnessFilter = 'all' | 'antigravity' | 'claude-code' | 'claude_code' | 'app' | 'cli';
export type BridgeSessionDetailMode = 'compact' | 'turns' | 'full_turn';

export interface BridgeSessionListItem {
  sessionId: string;
  harness: BridgeHarnessFamily;
  source: string;
  title: string;
  projectPath: string;
  projectName: string;
  updatedAt: string;
  updatedTs: number;
  turns: number;
  stepCount: number;
  isSubagent: boolean;
  parentConversationId: string;
}

export interface BridgeToolCall {
  name: string;
  arg?: string;
}

export interface BridgeTurn {
  turn: number;
  ts?: string;
  userText: string;
  assistantText: string;
  model?: string;
  tools: BridgeToolCall[];
  toolResults: string[];
}

export interface BridgeSearchHit {
  session: BridgeSessionListItem;
  score: number;
  hitTurns: Array<{
    turn: number;
    role: 'user' | 'assistant';
    snippet: string;
  }>;
}

export interface BridgeReadSessionResult {
  session: BridgeSessionListItem;
  detail: BridgeSessionDetailMode;
  transcriptAvailable: boolean;
  sourcePath?: string;
  lines: Record<string, unknown>[];
  jsonl: string;
}

export interface SessionBridgeOptions {
  adapters?: HarnessAdapter[];
}

const COMPACT_TEXT_LIMIT = 600;
const TURNS_TEXT_LIMIT = 4000;
const FULL_TURN_TOOL_RESULT_TOTAL_LIMIT = 24_000;
const FULL_TURN_SINGLE_RESULT_LIMIT = 6000;
const COMPACT_MAX_TURNS = 40;
const MAX_LIST_LIMIT = 100;

const AG_METADATA_BLOCK_RE =
  /<(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>[\s\S]*?<\/(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>/gi;
const AG_USER_REQUEST_RE = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i;

function isClaudeSource(source: string): boolean {
  const norm = source.trim().toLowerCase();
  return norm === 'claude-code' || norm === 'claude_code';
}

function resolveHarnessFamily(source: string): BridgeHarnessFamily {
  return isClaudeSource(source) ? 'claude_code' : 'antigravity';
}

function matchesHarnessFilter(entrySource: string, filter?: string): boolean {
  const norm = (filter || 'all').trim().toLowerCase();
  if (!norm || norm === 'all') return true;
  if (norm === 'antigravity') return !isClaudeSource(entrySource);
  if (norm === 'claude_code' || norm === 'claude-code' || norm === 'cc') {
    return isClaudeSource(entrySource);
  }
  return entrySource.toLowerCase() === norm;
}

function normalizeTextValue(raw: string): string {
  return raw.replace(/\r\n/g, '\n').trim();
}

function stripClaudeNoise(raw: string): string {
  return normalizeTextValue(raw.replace(IDE_CONTEXT_TAG_RE, '\n'));
}

function stripAntigravityPromptWrapper(raw: string): string {
  const reqMatch = AG_USER_REQUEST_RE.exec(raw);
  const body = reqMatch ? reqMatch[1] : raw.replace(AG_METADATA_BLOCK_RE, '');
  return normalizeTextValue(body);
}

function truncateWithFlag(
  text: string,
  limit: number
): { value: string; truncated: boolean } {
  if (text.length <= limit) {
    return { value: text, truncated: false };
  }
  return {
    value: `${text.slice(0, Math.max(0, limit - 3)).trimEnd()}...`,
    truncated: true
  };
}

export function summarizeToolArg(args: unknown): string | undefined {
  if (!args) return undefined;
  let obj: Record<string, unknown> | null = null;
  if (typeof args === 'string') {
    const trimmed = args.trim();
    if (!trimmed) return undefined;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      return trimmed.length > 120 ? `${trimmed.slice(0, 117)}...` : trimmed;
    }
  } else if (typeof args === 'object' && !Array.isArray(args)) {
    obj = args as Record<string, unknown>;
  }
  if (!obj) return undefined;

  const preferredKeys = [
    'file_path',
    'path',
    'Path',
    'CommandLine',
    'command',
    'pattern',
    'query',
    'url',
    'session_id',
    'description'
  ];
  for (const key of preferredKeys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) {
      const clean = val.trim().replace(/^"+|"+$/g, '');
      return clean.length > 140 ? `${clean.slice(0, 137)}...` : clean;
    }
  }
  for (const val of Object.values(obj)) {
    if (typeof val === 'string' && val.trim()) {
      const clean = val.trim();
      return clean.length > 140 ? `${clean.slice(0, 137)}...` : clean;
    }
  }
  return undefined;
}

function extractToolResultText(content: unknown): string {
  if (typeof content === 'string') {
    return stripClaudeNoise(content);
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      if (obj.type === 'text' && typeof obj.text === 'string') {
        const clean = stripClaudeNoise(obj.text);
        if (clean) parts.push(clean);
      }
    }
    return parts.join('\n').trim();
  }
  return '';
}

function extractClaudeUserText(content: unknown): string {
  if (typeof content === 'string') {
    return stripClaudeNoise(content);
  }
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    const block = item as Record<string, unknown>;
    if (block.type === 'tool_result') continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      const clean = stripClaudeNoise(block.text);
      if (clean) parts.push(clean);
    }
  }
  return parts.join('\n').trim();
}

function ensureCurrentTurn(turns: BridgeTurn[], ts?: string): BridgeTurn {
  if (turns.length === 0) {
    const initial: BridgeTurn = {
      turn: 1,
      ts,
      userText: '',
      assistantText: '',
      tools: [],
      toolResults: []
    };
    turns.push(initial);
    return initial;
  }
  return turns[turns.length - 1];
}

function parseClaudeSessionTurnsFromText(rawText: string): BridgeTurn[] {
  if (!rawText.trim()) return [];

  const turns: BridgeTurn[] = [];
  const seenAssistantMsgKeys = new Map<string, number>();
  const seenToolIds = new Set<string>();

  forEachJsonlLine(rawText, (line) => {
    if (SKIP_NON_CONVERSATION_LINE_RE.test(line)) return;
    let rec: Record<string, unknown>;
    try {
      rec = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }

    const ts = typeof rec.timestamp === 'string' && rec.timestamp.trim() ? rec.timestamp.trim() : undefined;

    if (rec.type === 'user') {
      const msg = rec.message as Record<string, unknown> | undefined;
      if (isRealUserTurnRecord(rec)) {
        const userText = extractClaudeUserText(msg?.content);
        if (userText) {
          turns.push({
            turn: turns.length + 1,
            ts,
            userText,
            assistantText: '',
            tools: [],
            toolResults: []
          });
        }
      } else if (Array.isArray(msg?.content)) {
        const targetTurn = ensureCurrentTurn(turns, ts);
        for (const item of msg.content) {
          if (!item || typeof item !== 'object') continue;
          const blk = item as Record<string, unknown>;
          if (blk.type === 'tool_result') {
            const resText = extractToolResultText(blk.content);
            if (resText) targetTurn.toolResults.push(resText);
          }
        }
      }
      return;
    }

    if (rec.type === 'assistant') {
      const msg = rec.message as Record<string, unknown> | undefined;
      if (!msg) return;
      const rawModel = typeof msg.model === 'string' ? msg.model.trim() : '';
      if (rawModel === '<synthetic>') return;

      const msgKey =
        (typeof msg.id === 'string' && msg.id.trim()) ||
        (typeof rec.requestId === 'string' && rec.requestId.trim()) ||
        (typeof rec.requestRef === 'string' && rec.requestRef.trim()) ||
        '';

      let targetTurn: BridgeTurn;
      if (msgKey && seenAssistantMsgKeys.has(msgKey)) {
        targetTurn = turns[seenAssistantMsgKeys.get(msgKey)!] || ensureCurrentTurn(turns, ts);
      } else {
        targetTurn = ensureCurrentTurn(turns, ts);
        if (msgKey) {
          seenAssistantMsgKeys.set(msgKey, turns.length - 1);
        }
      }

      if (rawModel && !targetTurn.model) {
        targetTurn.model = rawModel;
      }

      const content = msg.content;
      if (typeof content === 'string') {
        const clean = stripClaudeNoise(content);
        if (clean) {
          targetTurn.assistantText = targetTurn.assistantText
            ? `${targetTurn.assistantText}\n${clean}`
            : clean;
        }
      } else if (Array.isArray(content)) {
        for (const item of content) {
          if (!item || typeof item !== 'object') continue;
          const blk = item as Record<string, unknown>;
          if (blk.type === 'text' && typeof blk.text === 'string') {
            const clean = stripClaudeNoise(blk.text);
            if (clean && !targetTurn.assistantText.endsWith(clean)) {
              targetTurn.assistantText = targetTurn.assistantText
                ? `${targetTurn.assistantText}\n\n${clean}`
                : clean;
            }
          } else if (blk.type === 'tool_use' && typeof blk.name === 'string') {
            const toolId = typeof blk.id === 'string' && blk.id.trim() ? blk.id.trim() : '';
            if (!toolId || !seenToolIds.has(toolId)) {
              if (toolId) seenToolIds.add(toolId);
              targetTurn.tools.push({
                name: blk.name,
                arg: summarizeToolArg(blk.input)
              });
            }
          }
        }
      }
    }
  });

  return turns;
}

function resolveAntigravityTranscriptPath(baseDir: string, conversationId: string): string | null {
  const logsDir = path.join(baseDir, 'brain', conversationId, '.system_generated', 'logs');
  const fullPath = path.join(logsDir, 'transcript_full.jsonl');
  if (fs.existsSync(fullPath)) return fullPath;
  const compactPath = path.join(logsDir, 'transcript.jsonl');
  if (fs.existsSync(compactPath)) return compactPath;
  return null;
}

function parseAntigravityTranscriptTurnsFromText(rawText: string): BridgeTurn[] {
  if (!rawText.trim()) return [];

  const turns: BridgeTurn[] = [];

  forEachJsonlLine(rawText, (line) => {
    let rec: Record<string, unknown>;
    try {
      rec = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = typeof rec.type === 'string' ? rec.type : '';
    const ts = typeof rec.created_at === 'string' ? rec.created_at : undefined;
    const rawContent = typeof rec.content === 'string' ? rec.content : '';

    if (type === 'USER_INPUT') {
      const userText = stripAntigravityPromptWrapper(rawContent);
      if (userText) {
        turns.push({
          turn: turns.length + 1,
          ts,
          userText,
          assistantText: '',
          tools: [],
          toolResults: []
        });
      }
      return;
    }

    if (type === 'PLANNER_RESPONSE') {
      const targetTurn = ensureCurrentTurn(turns, ts);
      if (typeof rec.model === 'string' && rec.model.trim() && !targetTurn.model) {
        targetTurn.model = rec.model.trim();
      }
      const clean = normalizeTextValue(rawContent);
      if (clean) {
        targetTurn.assistantText = targetTurn.assistantText
          ? `${targetTurn.assistantText}\n\n${clean}`
          : clean;
      }
      if (Array.isArray(rec.tool_calls)) {
        for (const call of rec.tool_calls) {
          if (!call || typeof call !== 'object') continue;
          const c = call as Record<string, unknown>;
          if (typeof c.name === 'string' && c.name.trim()) {
            targetTurn.tools.push({
              name: c.name.trim(),
              arg: summarizeToolArg(c.args)
            });
          }
        }
      }
      return;
    }

    if (type === 'GENERIC') {
      const clean = normalizeTextValue(rawContent);
      if (clean) {
        const targetTurn = ensureCurrentTurn(turns, ts);
        targetTurn.toolResults.push(clean);
      }
    }
  });

  return turns;
}

function buildSnippet(text: string, queryLower: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= 140) return clean;
  const idx = clean.toLowerCase().indexOf(queryLower);
  if (idx < 0) return `${clean.slice(0, 137)}...`;
  const start = Math.max(0, idx - 45);
  const end = Math.min(clean.length, start + 140);
  return `${start > 0 ? '...' : ''}${clean.slice(start, end)}${end < clean.length ? '...' : ''}`;
}

export function createDefaultBridgeAdapters(): HarnessAdapter[] {
  return [
    new AntigravityHarnessAdapter({
      id: 'app',
      baseDir: ANTIGRAVITY_DATA_DIR,
      displayName: 'Antigravity App',
      shortLabel: 'App',
      kind: 'ide'
    }),
    new AntigravityHarnessAdapter({
      id: 'cli',
      baseDir: ANTIGRAVITY_CLI_DATA_DIR,
      displayName: 'Antigravity CLI',
      shortLabel: 'CLI',
      kind: 'cli'
    }),
    new ClaudeCodeHarnessAdapter({
      baseDir: CLAUDE_CODE_DATA_DIR
    })
  ];
}

/**
 * Cross-harness session discovery, full-text search, and on-the-fly Compact JSONL projection.
 */
const MAX_TURNS_CACHE_SIZE = 32;

export class SessionBridgeService {
  private readonly adapters: HarnessAdapter[];
  private readonly turnsCache = new Map<string, { sig: string; turns: BridgeTurn[] }>();

  constructor(options: SessionBridgeOptions = {}) {
    this.adapters = options.adapters ?? createDefaultBridgeAdapters();
  }

  private collectEntries(harnessFilter?: string): Array<{
    entry: HarnessSessionEntry;
    adapter: HarnessAdapter;
    item: BridgeSessionListItem;
  }> {
    const items: Array<{
      entry: HarnessSessionEntry;
      adapter: HarnessAdapter;
      item: BridgeSessionListItem;
    }> = [];

    for (const adapter of this.adapters) {
      const descriptor = adapter.getDescriptor();
      if (!descriptor.available) continue;
      if (!matchesHarnessFilter(descriptor.id, harnessFilter)) continue;

      for (const entry of adapter.listSessions()) {
        const summary = entry.summary;
        const proj = resolveSummaryProjectInfo(summary);
        const sec = parseEpochSecFromIso(summary.lastModifiedTime);
        const updatedTs = sec > 0 ? sec * 1000 : 0;
        const isSubagent =
          Boolean(summary.parentConversationId) || (summary.nestingDepth ?? 0) > 0;

        items.push({
          entry,
          adapter,
          item: {
            sessionId: entry.conversationId,
            harness: resolveHarnessFamily(entry.source),
            source: entry.source,
            title: summary.title || entry.conversationId.slice(0, 8),
            projectPath: proj.fullPath || proj.displayPath,
            projectName: proj.name,
            updatedAt: summary.lastModifiedTime || (updatedTs ? new Date(updatedTs).toISOString() : ''),
            updatedTs,
            turns: Math.max(0, summary.stepCount || 0),
            stepCount: Math.max(0, summary.stepCount || 0),
            isSubagent,
            parentConversationId: summary.parentConversationId || ''
          }
        });
      }
    }

    items.sort((a, b) => b.item.updatedTs - a.item.updatedTs);
    return items;
  }

  public listSessions(opts: {
    harness?: BridgeHarnessFilter | string;
    project?: string;
    days?: number;
    limit?: number;
    includeSubagents?: boolean;
  } = {}): BridgeSessionListItem[] {
    const includeSubagents = opts.includeSubagents === true;
    const projectNeedle = (opts.project || '').trim().toLowerCase();
    const minTs =
      opts.days && opts.days > 0 ? Date.now() - opts.days * 86_400_000 : 0;
    const limit = Math.min(MAX_LIST_LIMIT, Math.max(1, opts.limit ?? 20));

    const out: BridgeSessionListItem[] = [];
    for (const { item } of this.collectEntries(opts.harness)) {
      if (!includeSubagents && item.isSubagent) continue;
      if (minTs > 0 && item.updatedTs > 0 && item.updatedTs < minTs) continue;
      if (projectNeedle) {
        const matchProject =
          item.projectPath.toLowerCase().includes(projectNeedle) ||
          item.projectName.toLowerCase().includes(projectNeedle);
        if (!matchProject) continue;
      }
      out.push(item);
      if (out.length >= limit) break;
    }
    return out;
  }

  private resolveEntryById(
    sessionId: string,
    harnessFilter?: string
  ): { entry: HarnessSessionEntry; adapter: HarnessAdapter; item: BridgeSessionListItem } | null {
    const needle = sessionId.trim();
    if (!needle) return null;
    const all = this.collectEntries(harnessFilter);
    const exact = all.find((x) => x.item.sessionId === needle);
    if (exact) return exact;
    const prefixMatches = all.filter((x) => x.item.sessionId.startsWith(needle));
    return prefixMatches.length === 1 ? prefixMatches[0] : null;
  }

  public findSession(
    sessionId: string,
    harnessFilter?: string
  ): (BridgeSessionListItem & { backingPath?: string }) | null {
    const resolved = this.resolveEntryById(sessionId, harnessFilter);
    if (!resolved) return null;
    return {
      ...resolved.item,
      backingPath: resolved.entry.backingPath
    };
  }

  private getCachedTurns(sourcePath: string, sig: string): BridgeTurn[] | null {
    const cached = this.turnsCache.get(sourcePath);
    if (!cached || cached.sig !== sig) return null;
    this.turnsCache.delete(sourcePath);
    this.turnsCache.set(sourcePath, cached);
    return cached.turns;
  }

  private setCachedTurns(sourcePath: string, sig: string, turns: BridgeTurn[]): void {
    if (this.turnsCache.has(sourcePath)) this.turnsCache.delete(sourcePath);
    this.turnsCache.set(sourcePath, { sig, turns });
    if (this.turnsCache.size > MAX_TURNS_CACHE_SIZE) {
      const oldest = this.turnsCache.keys().next().value;
      if (oldest) this.turnsCache.delete(oldest);
    }
  }

  private resolveTranscriptFile(
    entry: HarnessSessionEntry,
    adapter: HarnessAdapter
  ): { filePath: string; isClaude: boolean } | null {
    if (isClaudeSource(entry.source)) {
      return entry.backingPath ? { filePath: entry.backingPath, isClaude: true } : null;
    }
    const baseDir =
      adapter instanceof AntigravityHarnessAdapter
        ? adapter.getBaseDir()
        : entry.backingPath
          ? path.dirname(path.dirname(entry.backingPath))
          : '';
    if (!baseDir) return null;
    const transcriptPath = resolveAntigravityTranscriptPath(baseDir, entry.conversationId);
    return transcriptPath ? { filePath: transcriptPath, isClaude: false } : null;
  }

  private loadParsedTranscriptFile(
    filePath: string,
    isClaude: boolean,
    preScreenTokens?: string[]
  ): BridgeTurn[] | null {
    const sig = getFileMtimeSig(filePath);
    if (sig === '0:0') return null;

    const cached = this.getCachedTurns(filePath, sig);
    if (cached) return cached;

    let rawText = '';
    try {
      rawText = fs.readFileSync(filePath, 'utf8');
    } catch {
      return null;
    }

    if (preScreenTokens && preScreenTokens.length > 0) {
      const rawLower = rawText.toLowerCase();
      if (!preScreenTokens.every((tok) => rawLower.includes(tok))) {
        return null;
      }
    }

    const turns = isClaude
      ? parseClaudeSessionTurnsFromText(rawText)
      : parseAntigravityTranscriptTurnsFromText(rawText);
    this.setCachedTurns(filePath, sig, turns);
    return turns;
  }

  private loadTurnsForEntry(
    entry: HarnessSessionEntry,
    adapter: HarnessAdapter,
    opts?: { preScreenTokens?: string[]; skipDbFallback?: boolean }
  ): { turns: BridgeTurn[]; transcriptAvailable: boolean; sourcePath?: string } {
    const transcript = this.resolveTranscriptFile(entry, adapter);
    if (transcript) {
      const turns = this.loadParsedTranscriptFile(
        transcript.filePath,
        transcript.isClaude,
        opts?.preScreenTokens
      );
      if (turns) {
        return {
          turns,
          transcriptAvailable: turns.length > 0,
          sourcePath: transcript.filePath
        };
      }
      if (transcript.isClaude || opts?.skipDbFallback) {
        return {
          turns: [],
          transcriptAvailable: false,
          sourcePath: transcript.filePath
        };
      }
    }

    if (opts?.skipDbFallback) {
      return { turns: [], transcriptAvailable: false, sourcePath: entry.backingPath };
    }

    const payload = adapter.loadSessionPayload(entry.conversationId, entry.summary);
    if (!payload || payload.steps.length === 0) {
      return { turns: [], transcriptAvailable: false, sourcePath: entry.backingPath };
    }
    const summaryTurns: BridgeTurn[] = payload.userTurnTimestamps.map((tsSec, idx) => ({
      turn: idx + 1,
      ts: tsSec > 0 ? new Date(tsSec * 1000).toISOString() : undefined,
      userText: '',
      assistantText: '',
      tools: [],
      toolResults: []
    }));
    if (summaryTurns.length === 0) {
      summaryTurns.push({
        turn: 1,
        userText: '',
        assistantText: '',
        model: payload.steps[0]?.modelName,
        tools: payload.toolEvents.slice(0, 12).map((t) => ({ name: t.rawName })),
        toolResults: []
      });
    }
    return {
      turns: summaryTurns,
      transcriptAvailable: false,
      sourcePath: entry.backingPath
    };
  }

  public searchSessions(opts: {
    query: string;
    harness?: BridgeHarnessFilter | string;
    project?: string;
    limit?: number;
  }): BridgeSearchHit[] {
    const query = (opts.query || '').trim();
    if (!query) return [];
    const queryLower = query.toLowerCase();
    const tokens = queryLower.split(/\s+/).filter(Boolean);
    const projectNeedle = (opts.project || '').trim().toLowerCase();
    const limit = Math.min(30, Math.max(1, opts.limit ?? 10));

    const candidates = this.collectEntries(opts.harness).filter(({ item }) => {
      if (!projectNeedle) return true;
      return (
        item.projectPath.toLowerCase().includes(projectNeedle) ||
        item.projectName.toLowerCase().includes(projectNeedle)
      );
    });

    const hits: BridgeSearchHit[] = [];
    for (const { entry, adapter, item } of candidates.slice(0, 80)) {
      let score = 0;
      const titleLower = item.title.toLowerCase();
      const projLower = `${item.projectName} ${item.projectPath}`.toLowerCase();
      if (titleLower.includes(queryLower)) score += 10;
      else if (tokens.every((t) => titleLower.includes(t))) score += 6;
      if (projLower.includes(queryLower)) score += 3;

      const hitTurns: BridgeSearchHit['hitTurns'] = [];
      const { turns, transcriptAvailable } = this.loadTurnsForEntry(entry, adapter, {
        preScreenTokens: tokens,
        skipDbFallback: true
      });
      if (transcriptAvailable) {
        for (const t of turns) {
          const userLow = t.userText.toLowerCase();
          const asstLow = t.assistantText.toLowerCase();
          const toolsLow = t.tools.map((x) => `${x.name} ${x.arg || ''}`).join(' ').toLowerCase();

          const userMatches =
            userLow.includes(queryLower) || tokens.every((tok) => userLow.includes(tok));
          const asstMatches =
            asstLow.includes(queryLower) ||
            toolsLow.includes(queryLower) ||
            tokens.every((tok) => asstLow.includes(tok) || toolsLow.includes(tok));

          if (userMatches) {
            score += 4;
            if (hitTurns.length < 4) {
              hitTurns.push({
                turn: t.turn,
                role: 'user',
                snippet: buildSnippet(t.userText, tokens[0] || queryLower)
              });
            }
          }
          if (asstMatches) {
            score += 3;
            if (hitTurns.length < 4) {
              const sourceText = t.assistantText || toolsLow;
              hitTurns.push({
                turn: t.turn,
                role: 'assistant',
                snippet: buildSnippet(sourceText, tokens[0] || queryLower)
              });
            }
          }
        }
      }

      if (score > 0) {
        hits.push({ session: item, score, hitTurns });
      }
    }

    hits.sort((a, b) => b.score - a.score || b.session.updatedTs - a.session.updatedTs);
    return hits.slice(0, limit);
  }

  public readSession(opts: {
    sessionId: string;
    harness?: BridgeHarnessFilter | string;
    detail?: BridgeSessionDetailMode;
    startTurn?: number;
    endTurn?: number;
    turn?: number;
  }): BridgeReadSessionResult | null {
    const resolved = this.resolveEntryById(opts.sessionId, opts.harness);
    if (!resolved) return null;

    const detail: BridgeSessionDetailMode = opts.detail || 'compact';
    const { entry, adapter, item } = resolved;
    const { turns, transcriptAvailable, sourcePath } = this.loadTurnsForEntry(entry, adapter);
    const totalTurns = turns.length || item.turns;

    const metaObj: Record<string, unknown> = {
      harness: item.harness,
      source: item.source,
      session_id: item.sessionId,
      title: item.title,
      project: item.projectPath || item.projectName,
      turns: totalTurns,
      updated_at: item.updatedAt,
      transcript_available: transcriptAvailable
    };
    if (sourcePath) {
      metaObj.source_path = sourcePath;
    }

    const lines: Record<string, unknown>[] = [{ meta: metaObj }];

    if (!transcriptAvailable) {
      metaObj.note = 'Transcript log unavailable; returning session metadata only.';
      return {
        session: item,
        detail,
        transcriptAvailable: false,
        sourcePath,
        lines,
        jsonl: lines.map((l) => JSON.stringify(l)).join('\n')
      };
    }

    if (detail === 'compact' || detail === 'turns') {
      let selectedTurns: BridgeTurn[];
      let textLimit: number;
      if (detail === 'compact') {
        const startIdx = Math.max(0, turns.length - COMPACT_MAX_TURNS);
        if (startIdx > 0) {
          metaObj.omitted_earlier_turns = startIdx;
        }
        selectedTurns = turns.slice(startIdx);
        textLimit = COMPACT_TEXT_LIMIT;
      } else {
        const endT = Math.min(turns.length, Math.max(1, opts.endTurn ?? turns.length));
        const startT = Math.max(1, Math.min(endT, opts.startTurn ?? Math.max(1, endT - 4)));
        selectedTurns = turns.filter((t) => t.turn >= startT && t.turn <= endT);
        textLimit = TURNS_TEXT_LIMIT;
      }
      for (const t of selectedTurns) {
        if (t.userText) {
          const u = truncateWithFlag(t.userText, textLimit);
          lines.push({
            turn: t.turn,
            ...(t.ts ? { ts: t.ts } : {}),
            role: 'user',
            text: u.value,
            ...(u.truncated ? { truncated_fields: ['text'] } : {})
          });
        }
        if (t.assistantText || t.tools.length > 0 || t.toolResults.length > 0) {
          const a = truncateWithFlag(t.assistantText, textLimit);
          const truncatedFields: string[] = [];
          if (a.truncated) truncatedFields.push('text');
          if (t.toolResults.length > 0) truncatedFields.push('tool_results');
          lines.push({
            turn: t.turn,
            ...(t.ts ? { ts: t.ts } : {}),
            role: 'assistant',
            ...(t.model ? { model: t.model } : {}),
            ...(t.tools.length > 0 ? { tools: t.tools } : {}),
            ...(a.value ? { text: a.value } : {}),
            ...(truncatedFields.length > 0 ? { truncated_fields: truncatedFields } : {})
          });
        }
      }
    } else {
      const targetNum =
        opts.turn && opts.turn >= 1 ? Math.min(turns.length, opts.turn) : turns.length;
      const t = turns.find((x) => x.turn === targetNum) || turns[turns.length - 1];
      if (t) {
        if (t.userText) {
          lines.push({
            turn: t.turn,
            ...(t.ts ? { ts: t.ts } : {}),
            role: 'user',
            text: t.userText
          });
        }
        const boundedResults: string[] = [];
        let usedChars = 0;
        let resultsCapped = false;
        for (const res of t.toolResults) {
          if (usedChars >= FULL_TURN_TOOL_RESULT_TOTAL_LIMIT) {
            resultsCapped = true;
            break;
          }
          const remaining = FULL_TURN_TOOL_RESULT_TOTAL_LIMIT - usedChars;
          const cap = Math.min(FULL_TURN_SINGLE_RESULT_LIMIT, remaining);
          const piece = truncateWithFlag(res, cap);
          if (piece.truncated) resultsCapped = true;
          boundedResults.push(piece.value);
          usedChars += piece.value.length;
        }
        lines.push({
          turn: t.turn,
          ...(t.ts ? { ts: t.ts } : {}),
          role: 'assistant',
          ...(t.model ? { model: t.model } : {}),
          ...(t.tools.length > 0 ? { tools: t.tools } : {}),
          ...(t.assistantText ? { text: t.assistantText } : {}),
          ...(boundedResults.length > 0 ? { tool_results: boundedResults } : {}),
          ...(resultsCapped ? { truncated_fields: ['tool_results_capped'] } : {})
        });
      }
    }

    return {
      session: { ...item, turns: totalTurns },
      detail,
      transcriptAvailable,
      sourcePath,
      lines,
      jsonl: lines.map((l) => JSON.stringify(l)).join('\n')
    };
  }
}
