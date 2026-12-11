import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { canonicalModelName, resolveCanonicalModelId } from '../../shared/catalog';
import { ModelPricingRegistry } from '../../shared/pricing';
import { parseEpochSecFromIso } from '../../server/analytics/session-loader';
import type {
  ContextBreakdownCategory,
  ContextBreakdownData,
  ConversationSummary,
  HarnessDescriptor,
  HarnessId
} from '../../types';
import type {
  HarnessAdapter,
  HarnessSessionEntry,
  HarnessSessionPayload,
  HarnessStepRecord,
  HarnessToolEvent,
  HarnessWatchEvent
} from '../types';

const SUBAGENT_FILE_RE = /^(agent-[^.]+)\.jsonl$/i;
const SESSION_JSONL_RE = /\.jsonl$/i;
const CLAUDE_PARSER_SIG_VERSION = 'v2';
const CLAUDE_INDEX_CACHE_VERSION = 2;
const MAX_CLAUDE_TIMING_MS = 600_000;
const FALLBACK_START_MAX_GAP_MS = 180_000;
const DISCOVERY_THROTTLE_MS = 5_000;
const MAX_CONTEXT_CACHE_ENTRIES = 16;
export const SKIP_NON_CONVERSATION_LINE_RE =
  /^\{"type":"(?:api-request-blob|api-request-shape|file-history-snapshot|file-history-delta|attachment|last-prompt|mode|permission-mode|atis-latch|tools-used|cost-state)"[,}]/;
const CONTEXT_BREAKDOWN_SKIP_LINE_RE =
  /^\{"type":"(?:api-request-blob|file-history-snapshot|file-history-delta|last-prompt|mode|permission-mode|atis-latch|tools-used|cost-state|system|progress|custom-title|summary)"[,}]/;
export const IDE_CONTEXT_TAG_RE = /<(?:ide_opened_file|ide_selection|system-reminder|local-command-[^>]+|command-[^>]+)>[\s\S]*?<\/(?:ide_opened_file|ide_selection|system-reminder|local-command-[^>]+|command-[^>]+)>/gi;

const CLAUDE_MODEL_ALIASES: Record<string, string[]> = {
  'gemini-3.8-flash-n': ['gemini-3.8-flash-low', 'gemini-3.8-flash'],
  'gemini-3.8-flash-s': ['gemini-3.8-flash-high', 'gemini-3.8-flash'],
  'gemini-4-argon-c': ['gemini-4-argon-disabled', 'gemini-4-argon-high', 'gemini-4-argon']
};

export interface ClaudeCodeAdapterOptions {
  id?: HarnessId;
  baseDir?: string;
  projectsDir?: string;
  cacheDir?: string;
  displayName?: string;
  shortLabel?: string;
}

interface DiscoveredSessionFile {
  conversationId: string;
  filePath: string;
  fileSig: string;
  mtimeMs: number;
  encodedProjectName: string;
  parentConversationId?: string;
  isSubagent: boolean;
  metaPath?: string;
}

interface SessionIndexRecord {
  sessionId?: string;
  fullPath?: string;
  firstPrompt?: string;
  summary?: string;
  customTitle?: string;
  projectPath?: string;
  created?: string;
  modified?: string;
  isSidechain?: boolean;
}

interface SubagentMetaRecord {
  agentType?: string;
  description?: string;
  model?: string;
}

interface HistoryIndexRecord {
  display?: string;
  project?: string;
  timestamp?: number;
}

interface AssistantGroup {
  key: string;
  ts: number;
  startTsMs: number;
  fallbackPrevTsMs: number;
  firstChunkTsMs: number;
  lastChunkTsMs: number;
  firstThinkingDurMs: number;
  firstToolStreamMs: number;
  requestRef: string;
  effort: string;
  modelId: string;
  inTok: number;
  cacheWrite: number;
  cacheRead: number;
  outTok: number;
  explicitThinkTok: number;
  thinkingChars: number;
  responseChars: number;
  hasUsage: boolean;
  tools: string[];
  seenToolIds: Set<string>;
}

interface ParsedClaudeSession {
  sessionId: string;
  cwd: string;
  title: string;
  parentConversationId: string;
  agentName: string;
  isSidechain: boolean;
  lastTimestampIso: string;
  steps: HarnessStepRecord[];
  userTurnStepIndices: number[];
  userTurnTimestamps: number[];
  toolEvents: HarnessToolEvent[];
  sessionTurns: number;
}

function getFileSignature(filePath: string): { sig: string; mtimeMs: number } | null {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size === 0) return null;
    return { sig: `${CLAUDE_PARSER_SIG_VERSION}:${st.mtimeMs}:${st.size}`, mtimeMs: st.mtimeMs };
  } catch {
    return null;
  }
}

function estimateJsonCharLength(val: unknown, depth = 0): number {
  if (val === null || val === undefined) return 4;
  if (typeof val === 'string') return val.length + 2;
  if (typeof val === 'number' || typeof val === 'boolean') return 6;
  if (depth > 8) return 16;
  if (Array.isArray(val)) {
    let total = 2;
    for (let i = 0; i < val.length; i++) {
      total += estimateJsonCharLength(val[i], depth + 1) + 1;
    }
    return total;
  }
  if (typeof val === 'object') {
    let total = 2;
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      total += k.length + 4 + estimateJsonCharLength(v, depth + 1);
    }
    return total;
  }
  return 8;
}

export function forEachJsonlLine(rawText: string, visitor: (line: string, lineIdx: number) => void): void {
  let start = 0;
  let lineIdx = 0;
  const len = rawText.length;
  while (start < len) {
    let end = rawText.indexOf('\n', start);
    if (end === -1) end = len;
    const line = rawText.slice(start, end).trim();
    if (line.length > 0) {
      visitor(line, lineIdx);
    }
    lineIdx++;
    start = end + 1;
  }
}

function readJsonFileSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function buildClaudeModelCandidates(rawModelId: string, effort?: string): string[] {
  const candidates: string[] = [];
  const push = (val?: string) => {
    const v = (val || '').trim();
    if (v && !candidates.includes(v)) candidates.push(v);
  };
  const trimmed = (rawModelId || '').trim();
  const lower = trimmed.toLowerCase();
  const cleanNo1m = trimmed.replace(/\[1m\]/gi, '').trim();
  const cleanEffort = (effort || '').trim().toLowerCase();

  push(trimmed);
  for (const alias of CLAUDE_MODEL_ALIASES[lower] || []) {
    push(alias);
  }
  if (cleanEffort && cleanNo1m && !/(?:low|medium|high|xhigh|disabled|thinking)$/i.test(cleanNo1m)) {
    push(`${cleanNo1m}-${cleanEffort === 'max' ? 'xhigh' : cleanEffort}`);
  }
  push(cleanNo1m);
  return candidates;
}

function resolveClaudeContextLimit(modelId: string, effort?: string): number {
  const lower = (modelId || '').toLowerCase();
  if (!lower || lower === 'unknown') return 200_000;
  if (lower.includes('[1m]') || lower.includes('1m-context')) return 1_000_000;

  const candidates = buildClaudeModelCandidates(modelId, effort);
  const registryLimit = ModelPricingRegistry.getInstance().getModelContextLimit(candidates);
  if (registryLimit && registryLimit > 0) {
    return registryLimit;
  }

  if (lower.includes('gemini-4')) return 512_000;
  if (lower.includes('gemini-3.8')) return 256_000;
  if (lower.includes('gemini')) return 1_000_000;
  return 200_000;
}

function normalizePromptTitle(raw: string): string {
  if (!raw) return '';
  const cleaned = raw
    .replace(IDE_CONTEXT_TAG_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > 80 ? `${cleaned.slice(0, 77).trimEnd()}...` : cleaned;
}

function extractUserTextFromContent(content: unknown): string {
  if (typeof content === 'string') {
    return normalizePromptTitle(content);
  }
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  let hasNonToolResult = false;
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    const block = item as Record<string, unknown>;
    if (block.type === 'tool_result') continue;
    hasNonToolResult = true;
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    }
  }
  if (!hasNonToolResult) return '';
  return normalizePromptTitle(parts.join(' '));
}

export function isRealUserTurnRecord(record: Record<string, unknown>): boolean {
  if (record.type !== 'user') return false;
  if (record.isMeta === true || record.isCompactSummary === true) return false;
  const msg = record.message as Record<string, unknown> | undefined;
  const content = msg?.content;
  if (typeof content === 'string') {
    const trimmed = content.trim();
    if (!trimmed) return false;
    if (trimmed.startsWith('<local-command-stdout>') || trimmed.startsWith('<task-notification>')) {
      return false;
    }
    return true;
  }
  if (Array.isArray(content)) {
    return content.some(
      (item) =>
        item &&
        typeof item === 'object' &&
        (item as Record<string, unknown>).type !== 'tool_result'
    );
  }
  return false;
}

function parseTimestampMs(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 1_000_000_000_000 ? raw : raw * 1000;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const ms = Date.parse(raw);
    return Number.isFinite(ms) && ms > 1_000_000_000_000 ? ms : 0;
  }
  return 0;
}

function parseTimestampSec(raw: unknown): number {
  const ms = parseTimestampMs(raw);
  return ms > 0 ? Math.floor(ms / 1000) : 0;
}

function formatModelDisplayName(rawModelId: string, modelId: string, effort?: string): string {
  const lower = (rawModelId || modelId || '').toLowerCase();
  if (!lower || lower === 'unknown' || lower === '<synthetic>') return 'Unknown Model';

  const registry = ModelPricingRegistry.getInstance();
  const candidates = buildClaudeModelCandidates(rawModelId || modelId, effort);
  const fromRegistry = registry.getModelDisplayName(candidates);
  if (fromRegistry) {
    return lower.includes('[1m]') && !fromRegistry.includes('1M')
      ? `${fromRegistry} (1M)`
      : fromRegistry;
  }

  if (lower === 'gemini-3.8-flash-n') return 'Gemini 3.8 Flash (Low)';
  if (lower === 'gemini-3.8-flash-s') return 'Gemini 3.8 Flash (High)';

  if (lower.startsWith('claude-')) {
    const clean = modelId
      .replace(/-\d{8}$/, '')
      .replace(/\[1m\]/i, ' (1M)')
      .replace(/(\d)-(\d)/g, '$1.$2');
    return canonicalModelName(clean);
  }
  return canonicalModelName(modelId);
}

function buildWorkspaceUris(cwd: string): string {
  if (!cwd) return '';
  try {
    return JSON.stringify([pathToFileURL(cwd).href]);
  } catch {
    return JSON.stringify([cwd]);
  }
}

export function resolveDefaultClaudeConfigDir(): string {
  const explicit = process.env.CLAUDE_CONFIG_DIR?.trim();
  if (explicit) return explicit;
  return path.join(os.homedir(), '.claude');
}

interface ParsedContextShape {
  systemChars: number;
  sysTools: Array<{ name: string; chars: number }>;
  mcpTools: Array<{ name: string; chars: number }>;
  mcpServers: string[];
}

interface ParsedContextStepMeta {
  key: string;
  ctx: number;
  ctxLimit: number;
  shapeHash: string;
  attachmentChars: number;
  chatChars: number;
  hasUsage: boolean;
  hasTools: boolean;
}

interface ParsedContextCacheEntry {
  fileSig: string;
  shapes: Map<string, ParsedContextShape>;
  filteredSteps: ParsedContextStepMeta[];
}

export class ClaudeCodeHarnessAdapter implements HarnessAdapter {
  public readonly descriptor: HarnessDescriptor;
  private readonly baseDir: string;
  private readonly projectsDir: string;
  private readonly historyPath: string;
  private readonly indexCachePath?: string;

  private readonly fileEntryCache = new Map<string, { fileSig: string; entry: HarnessSessionEntry | null }>();
  private readonly payloadCache = new Map<string, { fileSig: string; payload: HarnessSessionPayload }>();
  private readonly contextCache = new Map<string, ParsedContextCacheEntry>();
  private readonly sessionIndexCache = new Map<string, { fileSig: string; entries: SessionIndexRecord[] }>();
  private readonly convFileMap = new Map<string, DiscoveredSessionFile>();
  private readonly missingConvIds = new Map<string, number>();
  private lastFullDiscoveryMs = 0;
  private indexCacheSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private isSavingIndexCache = false;
  private indexCacheDirty = false;
  private watchActive = false;
  private discoveryCache: {
    scannedAtMs: number;
    dirty: boolean;
    files: DiscoveredSessionFile[];
    indexBySessionId: Map<string, SessionIndexRecord>;
    fileByConvId: Map<string, DiscoveredSessionFile>;
    summariesSig: string;
  } | null = null;
  private historyCache: { sig: string; bySessionId: Map<string, HistoryIndexRecord> } = {
    sig: '',
    bySessionId: new Map()
  };

  constructor(options: ClaudeCodeAdapterOptions = {}) {
    this.baseDir = options.baseDir || resolveDefaultClaudeConfigDir();
    this.projectsDir = options.projectsDir || path.join(this.baseDir, 'projects');
    this.historyPath = path.join(this.baseDir, 'history.jsonl');
    this.indexCachePath = options.cacheDir
      ? path.join(options.cacheDir, 'aura_claude_sessions_v2.json')
      : undefined;
    const id = options.id || 'claude-code';
    this.descriptor = {
      id,
      displayName: options.displayName || 'Claude Code',
      shortLabel: options.shortLabel || 'Claude Code',
      kind: 'cli',
      available: fs.existsSync(this.projectsDir),
      dataDir: this.projectsDir,
      supportsAccountTracking: false,
      supportsSubagents: true,
      supportsContextBreakdown: true
    };
    this.loadIndexCacheFromDisk();
  }

  private loadIndexCacheFromDisk(): void {
    if (!this.indexCachePath) return;
    try {
      if (!fs.existsSync(this.indexCachePath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.indexCachePath, 'utf8')) as {
        version?: number;
        entries?: Record<string, { fileSig: string; entry: HarnessSessionEntry | null }>;
      };
      if (
        parsed?.version === CLAUDE_INDEX_CACHE_VERSION &&
        parsed.entries &&
        typeof parsed.entries === 'object'
      ) {
        for (const [k, v] of Object.entries(parsed.entries)) {
          if (v && typeof v.fileSig === 'string') {
            this.fileEntryCache.set(k, v);
          }
        }
      }
    } catch {}
  }

  private scheduleSaveIndexCache(): void {
    if (!this.indexCachePath) return;
    this.indexCacheDirty = true;
    if (this.indexCacheSaveTimer) {
      clearTimeout(this.indexCacheSaveTimer);
    }
    this.indexCacheSaveTimer = setTimeout(() => {
      this.indexCacheSaveTimer = null;
      void this.flushIndexCacheAsync();
    }, 1000);
    this.indexCacheSaveTimer.unref?.();
  }

  private async flushIndexCacheAsync(): Promise<void> {
    if (!this.indexCachePath || !this.indexCacheDirty || this.isSavingIndexCache) return;
    this.isSavingIndexCache = true;
    this.indexCacheDirty = false;
    const tmpPath = `${this.indexCachePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      await fsPromises.mkdir(path.dirname(this.indexCachePath), { recursive: true });
      const serializable: Record<string, { fileSig: string; entry: HarnessSessionEntry | null }> = {};
      for (const [k, v] of this.fileEntryCache.entries()) {
        serializable[k] = v;
      }
      await fsPromises.writeFile(
        tmpPath,
        JSON.stringify({ version: CLAUDE_INDEX_CACHE_VERSION, entries: serializable }),
        'utf8'
      );
      await fsPromises.rename(tmpPath, this.indexCachePath);
    } catch {
      try {
        await fsPromises.unlink(tmpPath);
      } catch {}
    } finally {
      this.isSavingIndexCache = false;
      if (this.indexCacheDirty) {
        this.scheduleSaveIndexCache();
      }
    }
  }

  private cachePayload(conversationId: string, fileSig: string, payload: HarnessSessionPayload): void {
    if (this.payloadCache.has(conversationId)) {
      this.payloadCache.delete(conversationId);
    }
    this.payloadCache.set(conversationId, { fileSig, payload });
    if (this.payloadCache.size > 40) {
      const oldest = this.payloadCache.keys().next().value;
      if (oldest) this.payloadCache.delete(oldest);
    }
  }

  public getDescriptor(): HarnessDescriptor {
    return {
      ...this.descriptor,
      available: fs.existsSync(this.projectsDir)
    };
  }

  private refreshHistoryCache(): Map<string, HistoryIndexRecord> {
    const sigInfo = getFileSignature(this.historyPath);
    if (!sigInfo) {
      this.historyCache = { sig: '', bySessionId: new Map() };
      return this.historyCache.bySessionId;
    }
    if (this.historyCache.sig === sigInfo.sig) {
      return this.historyCache.bySessionId;
    }

    const bySessionId = new Map<string, HistoryIndexRecord>();
    try {
      const lines = fs.readFileSync(this.historyPath, 'utf8').split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const obj = JSON.parse(trimmed) as Record<string, unknown>;
          const sid = typeof obj.sessionId === 'string' ? obj.sessionId.trim() : '';
          if (!sid || bySessionId.has(sid)) continue;
          const display = typeof obj.display === 'string' ? normalizePromptTitle(obj.display) : '';
          const project = typeof obj.project === 'string' ? obj.project.trim() : '';
          if (display || project) {
            bySessionId.set(sid, {
              display,
              project,
              timestamp: typeof obj.timestamp === 'number' ? obj.timestamp : undefined
            });
          }
        } catch {}
      }
    } catch {}

    this.historyCache = { sig: sigInfo.sig, bySessionId };
    return bySessionId;
  }

  private discoverSessionFiles(): {
    files: DiscoveredSessionFile[];
    indexBySessionId: Map<string, SessionIndexRecord>;
  } {
    const files: DiscoveredSessionFile[] = [];
    const indexBySessionId = new Map<string, SessionIndexRecord>();
    if (!fs.existsSync(this.projectsDir)) {
      return { files, indexBySessionId };
    }

    let projDirs: fs.Dirent[] = [];
    try {
      projDirs = fs.readdirSync(this.projectsDir, { withFileTypes: true });
    } catch {
      return { files, indexBySessionId };
    }

    for (const projDirent of projDirs) {
      if (!projDirent.isDirectory() || projDirent.name.startsWith('.')) continue;
      const projDir = path.join(this.projectsDir, projDirent.name);

      const indexPath = path.join(projDir, 'sessions-index.json');
      const idxSig = getFileSignature(indexPath);
      if (idxSig) {
        const cachedIdx = this.sessionIndexCache.get(indexPath);
        let idxEntries: SessionIndexRecord[];
        if (cachedIdx && cachedIdx.fileSig === idxSig.sig) {
          idxEntries = cachedIdx.entries;
        } else {
          const indexJson = readJsonFileSafe<{ entries?: SessionIndexRecord[] }>(indexPath);
          idxEntries = Array.isArray(indexJson?.entries) ? indexJson.entries : [];
          this.sessionIndexCache.set(indexPath, { fileSig: idxSig.sig, entries: idxEntries });
        }
        for (const rec of idxEntries) {
          if (rec?.sessionId) {
            indexBySessionId.set(rec.sessionId, rec);
          }
        }
      }

      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(projDir, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const item of entries) {
        const fullPath = path.join(projDir, item.name);
        if (item.isFile() && SESSION_JSONL_RE.test(item.name)) {
          const sigInfo = getFileSignature(fullPath);
          if (!sigInfo) continue;
          const baseName = item.name.slice(0, -'.jsonl'.length);
          const subMatch = SUBAGENT_FILE_RE.exec(item.name);
          files.push({
            conversationId: baseName,
            filePath: fullPath,
            fileSig: sigInfo.sig,
            mtimeMs: sigInfo.mtimeMs,
            encodedProjectName: projDirent.name,
            isSubagent: Boolean(subMatch)
          });
        } else if (item.isDirectory() && !item.name.startsWith('.')) {
          const subagentsDir = path.join(fullPath, 'subagents');
          let subFiles: fs.Dirent[] = [];
          try {
            subFiles = fs.readdirSync(subagentsDir, { withFileTypes: true });
          } catch {
            continue;
          }
          const subFileNames = new Set<string>();
          for (const sub of subFiles) {
            subFileNames.add(sub.name);
          }
          for (const sub of subFiles) {
            if (!sub.isFile() || !SESSION_JSONL_RE.test(sub.name)) continue;
            const subPath = path.join(subagentsDir, sub.name);
            const sigInfo = getFileSignature(subPath);
            if (!sigInfo) continue;
            const subBase = sub.name.slice(0, -'.jsonl'.length);
            const metaFileName = `${subBase}.meta.json`;
            files.push({
              conversationId: `${item.name}__${subBase}`,
              filePath: subPath,
              fileSig: sigInfo.sig,
              mtimeMs: sigInfo.mtimeMs,
              encodedProjectName: projDirent.name,
              parentConversationId: item.name,
              isSubagent: true,
              metaPath: subFileNames.has(metaFileName)
                ? path.join(subagentsDir, metaFileName)
                : undefined
            });
          }
        }
      }
    }

    return { files, indexBySessionId };
  }

  private static computeSummariesSig(files: DiscoveredSessionFile[]): string {
    if (files.length === 0) return 'empty';
    return files
      .map((f) => `${f.conversationId}:${f.fileSig}`)
      .sort()
      .join('|');
  }

  private getDiscoverySnapshot(): {
    files: DiscoveredSessionFile[];
    indexBySessionId: Map<string, SessionIndexRecord>;
    summariesSig: string;
  } {
    const now = Date.now();
    if (
      this.watchActive &&
      this.discoveryCache &&
      !this.discoveryCache.dirty &&
      now - this.discoveryCache.scannedAtMs < 30_000
    ) {
      return this.discoveryCache;
    }

    const { files, indexBySessionId } = this.discoverSessionFiles();
    this.lastFullDiscoveryMs = now;
    this.missingConvIds.clear();
    const fileByConvId = new Map<string, DiscoveredSessionFile>();
    for (const f of files) {
      fileByConvId.set(f.conversationId, f);
      this.convFileMap.set(f.conversationId, f);
    }
    const summariesSig = ClaudeCodeHarnessAdapter.computeSummariesSig(files);
    const snapshot = {
      scannedAtMs: now,
      dirty: false,
      files,
      indexBySessionId,
      fileByConvId,
      summariesSig
    };
    this.discoveryCache = snapshot;
    return snapshot;
  }

  public getSummariesSignature(): string | null {
    if (!fs.existsSync(this.projectsDir)) return null;
    return this.getDiscoverySnapshot().summariesSig;
  }

  private recordMissingConvId(conversationId: string, nowMs: number): void {
    if (this.missingConvIds.size >= 1000) {
      this.missingConvIds.clear();
    }
    this.missingConvIds.set(conversationId, nowMs);
  }

  private resolveDiscoveredFile(conversationId: string): DiscoveredSessionFile | undefined {
    const cached = this.convFileMap.get(conversationId);
    if (cached) {
      if (fs.existsSync(cached.filePath)) {
        return cached;
      }
      this.convFileMap.delete(conversationId);
    }

    const now = Date.now();
    const isDirty = Boolean(this.discoveryCache?.dirty);
    if (!isDirty) {
      const missedAt = this.missingConvIds.get(conversationId);
      if (missedAt !== undefined && now - missedAt < DISCOVERY_THROTTLE_MS) {
        return undefined;
      }
      if (this.lastFullDiscoveryMs > 0 && now - this.lastFullDiscoveryMs < DISCOVERY_THROTTLE_MS) {
        this.recordMissingConvId(conversationId, now);
        return undefined;
      }
    }

    const { files } = this.discoverSessionFiles();
    this.lastFullDiscoveryMs = now;
    this.missingConvIds.clear();
    for (const f of files) {
      this.convFileMap.set(f.conversationId, f);
    }
    const found = this.convFileMap.get(conversationId);
    if (!found) {
      this.recordMissingConvId(conversationId, now);
    }
    return found;
  }

  public getSessionSignature(conversationId: string): string | null {
    const discovered = this.resolveDiscoveredFile(conversationId);
    if (!discovered) return null;
    const sigInfo = getFileSignature(discovered.filePath);
    return sigInfo ? sigInfo.sig : null;
  }

  private parseSessionJsonl(
    filePath: string,
    fallbackMtimeMs: number,
    metaPath?: string,
    parentHint?: string
  ): ParsedClaudeSession | null {
    let rawText = '';
    try {
      rawText = fs.readFileSync(filePath, 'utf8');
    } catch {
      return null;
    }
    if (!rawText.trim()) return null;

    let sessionId = '';
    let cwd = '';
    let customTitle = '';
    let firstUserTitle = '';
    let isSidechain = false;
    let lastTimestampIso = '';
    let pendingUserTurnTs: number | null = null;
    let lastPrecedingEventTsMs = 0;

    const apiRequestStarts = new Map<string, { tsMs: number; effort: string }>();
    const assistantGroups = new Map<string, AssistantGroup>();
    const groupOrder: string[] = [];
    const fallbackTsSec = Math.floor(fallbackMtimeMs / 1000);

    forEachJsonlLine(rawText, (line, lineIdx) => {
      if (SKIP_NON_CONVERSATION_LINE_RE.test(line)) return;

      let rec: Record<string, unknown>;
      try {
        rec = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }

      if (!sessionId && typeof rec.sessionId === 'string' && rec.sessionId.trim()) {
        sessionId = rec.sessionId.trim();
      }
      if (!cwd && typeof rec.cwd === 'string' && rec.cwd.trim()) {
        cwd = rec.cwd.trim();
      }
      if (rec.isSidechain === true) {
        isSidechain = true;
      }
      if (typeof rec.timestamp === 'string' && rec.timestamp.trim()) {
        lastTimestampIso = rec.timestamp.trim();
      }
      if (rec.type === 'custom-title' && typeof rec.customTitle === 'string' && rec.customTitle.trim()) {
        customTitle = rec.customTitle.trim();
      }

      const recTsMs = parseTimestampMs(rec.timestamp);

      if (rec.type === 'api-request') {
        const reqId = typeof rec.id === 'string' ? rec.id.trim() : '';
        if (reqId && recTsMs > 0) {
          const params = rec.params as Record<string, unknown> | undefined;
          const outCfg = params?.output_config as Record<string, unknown> | undefined;
          const reqEffort = typeof outCfg?.effort === 'string' ? outCfg.effort.trim() : '';
          apiRequestStarts.set(reqId, { tsMs: recTsMs, effort: reqEffort });
        }
        if (recTsMs > 0) lastPrecedingEventTsMs = recTsMs;
        return;
      }

      if (rec.type === 'user') {
        if (recTsMs > 0) lastPrecedingEventTsMs = recTsMs;
        if (isRealUserTurnRecord(rec)) {
          const tsSec = recTsMs > 0 ? Math.floor(recTsMs / 1000) : fallbackTsSec;
          pendingUserTurnTs = tsSec;
          if (!firstUserTitle) {
            const msg = rec.message as Record<string, unknown> | undefined;
            const extracted = extractUserTextFromContent(msg?.content);
            if (extracted && !extracted.startsWith('/')) {
              firstUserTitle = extracted;
            } else if (!firstUserTitle && extracted) {
              firstUserTitle = extracted;
            }
          }
        }
        return;
      }

      if (rec.type === 'system') {
        if (recTsMs > 0) lastPrecedingEventTsMs = recTsMs;
        return;
      }

      if (rec.type === 'assistant') {
        const msg = rec.message as Record<string, unknown> | undefined;
        if (!msg) return;

        const rawModel = typeof msg.model === 'string' ? msg.model.trim() : '';
        if (rawModel === '<synthetic>') return;

        const msgId = typeof msg.id === 'string' && msg.id.trim() ? msg.id.trim() : '';
        const reqRef = typeof rec.requestRef === 'string' && rec.requestRef.trim() ? rec.requestRef.trim() : '';
        const reqId =
          typeof rec.requestId === 'string' && rec.requestId.trim() ? rec.requestId.trim() : reqRef;
        const groupKey = msgId || reqId || (typeof rec.uuid === 'string' ? rec.uuid : `line-${lineIdx}`);
        const recEffort = typeof rec.effort === 'string' ? rec.effort.trim() : '';
        const chunkThinkDur =
          typeof rec.thinkingDurationMs === 'number' && Number.isFinite(rec.thinkingDurationMs) && rec.thinkingDurationMs > 0
            ? rec.thinkingDurationMs
            : 0;
        const chunkToolStream =
          typeof rec.toolInputStreamMs === 'number' && Number.isFinite(rec.toolInputStreamMs) && rec.toolInputStreamMs > 0
            ? rec.toolInputStreamMs
            : 0;

        let group = assistantGroups.get(groupKey);
        if (!group) {
          const apiMeta = reqId ? apiRequestStarts.get(reqId) : undefined;
          group = {
            key: groupKey,
            ts: recTsMs > 0 ? Math.floor(recTsMs / 1000) : fallbackTsSec,
            startTsMs: apiMeta?.tsMs || 0,
            fallbackPrevTsMs: lastPrecedingEventTsMs,
            firstChunkTsMs: recTsMs,
            lastChunkTsMs: recTsMs,
            firstThinkingDurMs: chunkThinkDur,
            firstToolStreamMs: chunkToolStream,
            requestRef: reqId,
            effort: recEffort || apiMeta?.effort || '',
            modelId: rawModel || 'unknown',
            inTok: 0,
            cacheWrite: 0,
            cacheRead: 0,
            outTok: 0,
            explicitThinkTok: 0,
            thinkingChars: 0,
            responseChars: 0,
            hasUsage: false,
            tools: [],
            seenToolIds: new Set<string>()
          };
          assistantGroups.set(groupKey, group);
          groupOrder.push(groupKey);

          if (pendingUserTurnTs !== null) {
            // Track pending turn timestamp on the group via side map
            (group as AssistantGroup & { _turnTs?: number })._turnTs = pendingUserTurnTs;
            pendingUserTurnTs = null;
          }
        } else {
          if (recTsMs > 0) {
            if (group.firstChunkTsMs === 0 || recTsMs < group.firstChunkTsMs) {
              group.firstChunkTsMs = recTsMs;
              if (chunkThinkDur > 0) group.firstThinkingDurMs = chunkThinkDur;
              if (chunkToolStream > 0) group.firstToolStreamMs = chunkToolStream;
            }
            if (recTsMs > group.lastChunkTsMs) {
              group.lastChunkTsMs = recTsMs;
            }
            group.ts = Math.floor(group.lastChunkTsMs / 1000);
          }
          if (!group.effort && recEffort) {
            group.effort = recEffort;
          }
          if (!group.startTsMs && reqId) {
            const apiMeta = apiRequestStarts.get(reqId);
            if (apiMeta) {
              group.startTsMs = apiMeta.tsMs;
              if (!group.effort && apiMeta.effort) group.effort = apiMeta.effort;
            }
          }
          if (rawModel && (group.modelId === 'unknown' || group.modelId === '<synthetic>')) {
            group.modelId = rawModel;
          }
        }

        if (recTsMs > 0) lastPrecedingEventTsMs = recTsMs;

        const usage = msg.usage as Record<string, unknown> | undefined;
        if (usage && typeof usage === 'object') {
          const rawIn = Number(usage.input_tokens || 0);
          const cacheWrite = Number(usage.cache_creation_input_tokens || 0);
          const cacheRead = Number(usage.cache_read_input_tokens || 0);
          const outTok = Number(usage.output_tokens || 0);
          const details = usage.output_tokens_details as Record<string, unknown> | undefined;
          const thinkTok = Number(details?.thinking_tokens || 0);

          if (rawIn > 0 || cacheWrite > 0 || cacheRead > 0 || outTok > 0) {
            group.inTok = rawIn + cacheWrite;
            group.cacheWrite = cacheWrite;
            group.cacheRead = cacheRead;
            group.outTok = outTok;
            if (thinkTok > 0) group.explicitThinkTok = thinkTok;
            group.hasUsage = true;
          }
        }

        const content = msg.content;
        if (Array.isArray(content)) {
          for (const block of content) {
            if (!block || typeof block !== 'object') continue;
            const b = block as Record<string, unknown>;
            if (b.type === 'thinking' && typeof b.thinking === 'string') {
              group.thinkingChars += b.thinking.length;
            } else if (b.type === 'text' && typeof b.text === 'string') {
              group.responseChars += b.text.length;
            } else if (b.type === 'tool_use' && typeof b.name === 'string' && b.name.trim()) {
              const toolName = b.name.trim();
              const toolId = typeof b.id === 'string' && b.id.trim() ? b.id.trim() : `${toolName}:${group.tools.length}`;
              if (!group.seenToolIds.has(toolId)) {
                group.seenToolIds.add(toolId);
                group.tools.push(toolName);
                const inputLen = b.input !== undefined ? estimateJsonCharLength(b.input) : 0;
                group.responseChars += toolName.length + inputLen;
              }
            }
          }
        }
      }
    });

    const steps: HarnessStepRecord[] = [];
    const userTurnStepIndices: number[] = [];
    const userTurnTimestamps: number[] = [];
    const toolEvents: HarnessToolEvent[] = [];

    for (const key of groupOrder) {
      const g = assistantGroups.get(key) as (AssistantGroup & { _turnTs?: number }) | undefined;
      if (!g) continue;
      if (!g.hasUsage && g.tools.length === 0) continue;

      const stepIdx = steps.length + 1;
      const genSeq = steps.length;
      const modelId = resolveCanonicalModelId(g.modelId);
      const modelName = formatModelDisplayName(g.modelId, modelId, g.effort);
      const ctx = g.inTok + g.cacheRead;
      const ctxLimit = resolveClaudeContextLimit(g.modelId, g.effort);

      let thinkTok = g.explicitThinkTok;
      if (thinkTok <= 0 && g.outTok > 0 && g.thinkingChars > 0) {
        const totalChars = g.thinkingChars + g.responseChars;
        if (totalChars > 0) {
          thinkTok = Math.min(
            g.outTok,
            Math.max(1, Math.round((g.outTok * g.thinkingChars) / totalChars))
          );
        }
      }
      const respTok = Math.max(0, g.outTok - thinkTok);

      let ttftSec = 0;
      let streamSec = 0;
      let totDur = 0;
      let startMs = g.startTsMs;
      if (
        startMs <= 0 &&
        g.fallbackPrevTsMs > 0 &&
        g.firstChunkTsMs >= g.fallbackPrevTsMs &&
        g.firstChunkTsMs - g.fallbackPrevTsMs <= FALLBACK_START_MAX_GAP_MS
      ) {
        startMs = g.fallbackPrevTsMs;
      }
      if (startMs > 0 && g.firstChunkTsMs >= startMs && g.lastChunkTsMs >= g.firstChunkTsMs) {
        const blockBackMs = g.firstThinkingDurMs > 0 ? g.firstThinkingDurMs : g.firstToolStreamMs;
        const streamStartMs =
          blockBackMs > 0 ? Math.max(startMs, g.firstChunkTsMs - blockBackMs) : g.firstChunkTsMs;
        const rawTotMs = g.lastChunkTsMs - startMs;
        if (rawTotMs > 0 && rawTotMs <= MAX_CLAUDE_TIMING_MS) {
          ttftSec = Math.round(Math.max(0, streamStartMs - startMs)) / 1000;
          streamSec = Math.round(Math.max(0, g.lastChunkTsMs - streamStartMs)) / 1000;
          totDur = Math.round(rawTotMs) / 1000;
        }
      }

      if (g._turnTs !== undefined) {
        userTurnStepIndices.push(stepIdx);
        userTurnTimestamps.push(g._turnTs);
      }

      for (const toolName of g.tools) {
        toolEvents.push({
          stepIdx,
          ts: g.ts,
          rawName: toolName
        });
      }

      steps.push({
        stepIdx,
        genSeq,
        ts: g.ts,
        modelId,
        modelName,
        inTok: g.inTok,
        outTok: g.outTok,
        cacheRead: g.cacheRead,
        ...(g.cacheWrite > 0 ? { cacheWrite: g.cacheWrite } : {}),
        thinkTok,
        respTok,
        ctx,
        ctxLimit,
        ttftSec,
        streamSec,
        totDur,
        tools: g.tools.slice(0, 12)
      });
    }

    let agentName = '';
    const meta = metaPath ? readJsonFileSafe<SubagentMetaRecord>(metaPath) : null;
    if (meta) {
      agentName = (meta.agentType || meta.description || '').trim();
    }

    const parentConversationId = parentHint || (isSidechain && sessionId ? sessionId : '');
    const title = customTitle || (meta?.description || '').trim() || firstUserTitle;

    return {
      sessionId,
      cwd,
      title,
      parentConversationId,
      agentName,
      isSidechain: Boolean(parentConversationId),
      lastTimestampIso: lastTimestampIso || new Date(fallbackMtimeMs).toISOString(),
      steps,
      userTurnStepIndices,
      userTurnTimestamps,
      toolEvents,
      sessionTurns: userTurnStepIndices.length
    };
  }

  public listSessions(): HarnessSessionEntry[] {
    if (!fs.existsSync(this.projectsDir)) return [];

    const { files, indexBySessionId } = this.getDiscoverySnapshot();
    const historyBySession = this.refreshHistoryCache();

    this.convFileMap.clear();
    const entries: HarnessSessionEntry[] = [];
    const activePaths = new Set<string>();
    let indexMutated = false;

    for (const file of files) {
      this.convFileMap.set(file.conversationId, file);
      activePaths.add(file.filePath);

      const cached = this.fileEntryCache.get(file.filePath);
      if (cached && cached.fileSig === file.fileSig) {
        if (cached.entry) entries.push(cached.entry);
        continue;
      }

      indexMutated = true;
      const parsed = this.parseSessionJsonl(
        file.filePath,
        file.mtimeMs,
        file.metaPath,
        file.parentConversationId
      );
      if (!parsed || parsed.steps.length === 0) {
        this.fileEntryCache.set(file.filePath, { fileSig: file.fileSig, entry: null });
        continue;
      }

      this.cachePayload(file.conversationId, file.fileSig, {
        steps: parsed.steps,
        userTurnStepIndices: parsed.userTurnStepIndices,
        userTurnTimestamps: parsed.userTurnTimestamps,
        toolEvents: parsed.toolEvents,
        sessionTurns: parsed.sessionTurns,
        lastModifiedMs: file.mtimeMs
      });

      const baseSessionId = file.parentConversationId || parsed.sessionId || file.conversationId;
      const idxMeta = indexBySessionId.get(baseSessionId);
      const histMeta = historyBySession.get(baseSessionId);
      const cwd = parsed.cwd || idxMeta?.projectPath || histMeta?.project || '';
      const customTitleJson =
        !file.isSubagent
          ? readJsonFileSafe<{ customTitle?: string }>(
              path.join(path.dirname(file.filePath), file.conversationId, 'custom-title.json')
            )
          : null;

      const resolvedTitle =
        customTitleJson?.customTitle?.trim() ||
        (!file.isSubagent ? idxMeta?.customTitle?.trim() || idxMeta?.summary?.trim() : '') ||
        parsed.title ||
        (!file.isSubagent ? normalizePromptTitle(idxMeta?.firstPrompt || '') || histMeta?.display || '' : '') ||
        file.conversationId.slice(0, 8);

      const parentConvId =
        file.parentConversationId ||
        (file.isSubagent && parsed.sessionId && parsed.sessionId !== file.conversationId
          ? parsed.sessionId
          : parsed.parentConversationId);

      const isSub = Boolean(parentConvId) || file.isSubagent;
      const agentName = isSub
        ? parsed.agentName || file.conversationId.replace(/^.*__/, '')
        : '';

      const summary: ConversationSummary = {
        conversationId: file.conversationId,
        title: resolvedTitle,
        stepCount: parsed.steps.length,
        lastModifiedTime: parsed.lastTimestampIso,
        projectId: cwd ? path.basename(cwd) : file.encodedProjectName,
        agentName,
        workspaceUris: buildWorkspaceUris(cwd),
        status: 'completed',
        parentConversationId: parentConvId,
        nestingDepth: isSub ? 1 : 0
      };

      const entry: HarnessSessionEntry = {
        conversationId: file.conversationId,
        source: this.descriptor.id,
        summary,
        backingPath: file.filePath,
        signature: file.fileSig
      };

      this.fileEntryCache.set(file.filePath, { fileSig: file.fileSig, entry });
      entries.push(entry);
    }

    for (const cachedPath of this.fileEntryCache.keys()) {
      if (!activePaths.has(cachedPath)) {
        this.fileEntryCache.delete(cachedPath);
        indexMutated = true;
      }
    }

    if (indexMutated) {
      this.scheduleSaveIndexCache();
    }

    entries.sort((a, b) => b.summary.lastModifiedTime.localeCompare(a.summary.lastModifiedTime));
    return entries;
  }

  public getSummaryById(
    conversationId: string
  ): Pick<ConversationSummary, 'projectId' | 'workspaceUris'> | null {
    const discovered = this.resolveDiscoveredFile(conversationId);
    if (!discovered) return null;
    const cached = this.fileEntryCache.get(discovered.filePath);
    if (cached?.entry) {
      return {
        projectId: cached.entry.summary.projectId,
        workspaceUris: cached.entry.summary.workspaceUris
      };
    }
    const parsed = this.parseSessionJsonl(
      discovered.filePath,
      discovered.mtimeMs,
      discovered.metaPath,
      discovered.parentConversationId
    );
    if (!parsed) return null;
    return {
      projectId: parsed.cwd ? path.basename(parsed.cwd) : discovered.encodedProjectName,
      workspaceUris: buildWorkspaceUris(parsed.cwd)
    };
  }

  public loadSessionPayload(conversationId: string): HarnessSessionPayload | null {
    const discovered = this.resolveDiscoveredFile(conversationId);
    if (!discovered) return null;
    const sigInfo = getFileSignature(discovered.filePath);
    if (!sigInfo) return null;

    const cached = this.payloadCache.get(conversationId);
    if (cached && cached.fileSig === sigInfo.sig) {
      return cached.payload;
    }

    const parsed = this.parseSessionJsonl(
      discovered.filePath,
      sigInfo.mtimeMs,
      discovered.metaPath,
      discovered.parentConversationId
    );
    if (!parsed) return null;

    const payload: HarnessSessionPayload = {
      steps: parsed.steps,
      userTurnStepIndices: parsed.userTurnStepIndices,
      userTurnTimestamps: parsed.userTurnTimestamps,
      toolEvents: parsed.toolEvents,
      sessionTurns: parsed.sessionTurns,
      lastModifiedMs: sigInfo.mtimeMs
    };
    this.cachePayload(conversationId, sigInfo.sig, payload);
    return payload;
  }

  private getOrParseContextCache(
    conversationId: string,
    filePath: string,
    fileSig: string
  ): ParsedContextCacheEntry | null {
    const cached = this.contextCache.get(conversationId);
    if (cached && cached.fileSig === fileSig) {
      this.contextCache.delete(conversationId);
      this.contextCache.set(conversationId, cached);
      return cached;
    }

    let rawText = '';
    try {
      rawText = fs.readFileSync(filePath, 'utf8');
    } catch {
      return null;
    }
    if (!rawText.trim()) return null;

    const shapes = new Map<string, ParsedContextShape>();
    const reqShapeMap = new Map<string, string>();
    const stepsMeta: ParsedContextStepMeta[] = [];
    const stepByKey = new Map<string, ParsedContextStepMeta>();

    let cumChatChars = 0;
    let cumAttachmentChars = 0;
    let latestShapeHash = '';

    forEachJsonlLine(rawText, (line, lineIdx) => {
      if (CONTEXT_BREAKDOWN_SKIP_LINE_RE.test(line)) return;

      let rec: Record<string, unknown>;
      try {
        rec = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }

      if (rec.type === 'api-request-shape') {
        const shapeHash = typeof rec.shapeHash === 'string' ? rec.shapeHash : '';
        const shape = rec.shape as Record<string, unknown> | undefined;
        if (shapeHash && shape && typeof shape === 'object') {
          let systemChars = 0;
          if (Array.isArray(shape.system)) {
            for (const blk of shape.system) {
              if (blk && typeof blk === 'object' && typeof (blk as { text?: unknown }).text === 'string') {
                systemChars += (blk as { text: string }).text.length;
              }
            }
          } else if (typeof shape.system === 'string') {
            systemChars = shape.system.length;
          }

          const sysTools: Array<{ name: string; chars: number }> = [];
          const mcpTools: Array<{ name: string; chars: number }> = [];
          const mcpServerSet = new Set<string>();
          if (Array.isArray(shape.tools)) {
            for (const t of shape.tools) {
              if (!t || typeof t !== 'object') continue;
              const name = typeof (t as { name?: unknown }).name === 'string' ? (t as { name: string }).name : '';
              const chars = estimateJsonCharLength(t);
              if (name.startsWith('mcp__')) {
                mcpTools.push({ name, chars });
                const parts = name.split('__');
                if (parts[1]) mcpServerSet.add(parts[1]);
              } else if (name) {
                sysTools.push({ name, chars });
              }
            }
          }
          shapes.set(shapeHash, {
            systemChars,
            sysTools,
            mcpTools,
            mcpServers: Array.from(mcpServerSet)
          });
          latestShapeHash = shapeHash;
        }
        return;
      }

      if (rec.type === 'api-request') {
        const id = typeof rec.id === 'string' ? rec.id : '';
        const sh = typeof rec.shapeHash === 'string' ? rec.shapeHash : '';
        if (id && sh) reqShapeMap.set(id, sh);
        if (sh) latestShapeHash = sh;
        return;
      }

      if (rec.type === 'attachment') {
        cumAttachmentChars += estimateJsonCharLength(rec.attachment || '');
        return;
      }

      if (rec.type === 'user') {
        const msg = rec.message as Record<string, unknown> | undefined;
        if (msg?.content !== undefined) {
          cumChatChars +=
            typeof msg.content === 'string'
              ? msg.content.length
              : estimateJsonCharLength(msg.content);
        }
        return;
      }

      if (rec.type === 'assistant') {
        const msg = rec.message as Record<string, unknown> | undefined;
        if (!msg) return;
        const rawModel = typeof msg.model === 'string' ? msg.model.trim() : '';
        if (rawModel === '<synthetic>') return;

        const msgId = typeof msg.id === 'string' && msg.id.trim() ? msg.id.trim() : '';
        const reqRef = typeof rec.requestRef === 'string' && rec.requestRef.trim() ? rec.requestRef.trim() : '';
        const reqId =
          typeof rec.requestId === 'string' && rec.requestId.trim() ? rec.requestId.trim() : reqRef;
        const key = msgId || reqId || (typeof rec.uuid === 'string' ? rec.uuid : `line-${lineIdx}`);

        let entry = stepByKey.get(key);
        if (!entry) {
          entry = {
            key,
            ctx: 0,
            ctxLimit: resolveClaudeContextLimit(
              rawModel || 'unknown',
              typeof rec.effort === 'string' ? rec.effort : undefined
            ),
            shapeHash: (reqId && reqShapeMap.get(reqId)) || latestShapeHash,
            attachmentChars: cumAttachmentChars,
            chatChars: cumChatChars,
            hasUsage: false,
            hasTools: false
          };
          stepByKey.set(key, entry);
          stepsMeta.push(entry);
        }

        const usage = msg.usage as Record<string, unknown> | undefined;
        if (usage && typeof usage === 'object') {
          const rawIn = Number(usage.input_tokens || 0);
          const cw = Number(usage.cache_creation_input_tokens || 0);
          const cr = Number(usage.cache_read_input_tokens || 0);
          const out = Number(usage.output_tokens || 0);
          if (rawIn > 0 || cw > 0 || cr > 0 || out > 0) {
            entry.ctx = rawIn + cw + cr;
            entry.hasUsage = true;
          }
        }

        if (Array.isArray(msg.content)) {
          for (const b of msg.content) {
            if (!b || typeof b !== 'object') continue;
            const blk = b as Record<string, unknown>;
            if (blk.type === 'tool_use') entry.hasTools = true;
            cumChatChars += estimateJsonCharLength(blk);
          }
        }
      }
    });

    const parsed: ParsedContextCacheEntry = {
      fileSig,
      shapes,
      filteredSteps: stepsMeta.filter((s) => s.hasUsage || s.hasTools)
    };
    if (this.contextCache.has(conversationId)) {
      this.contextCache.delete(conversationId);
    } else if (this.contextCache.size >= MAX_CONTEXT_CACHE_ENTRIES) {
      const oldest = this.contextCache.keys().next().value;
      if (oldest !== undefined) this.contextCache.delete(oldest);
    }
    this.contextCache.set(conversationId, parsed);
    return parsed;
  }

  public loadContextBreakdown(
    conversationId: string,
    stepIdx: number,
    genSeq: number,
    limitTokens?: number
  ): ContextBreakdownData | null {
    const discovered = this.resolveDiscoveredFile(conversationId);
    if (!discovered) return null;
    const sigInfo = getFileSignature(discovered.filePath);
    if (!sigInfo) return null;

    const parsed = this.getOrParseContextCache(conversationId, discovered.filePath, sigInfo.sig);
    if (!parsed) return null;

    const { shapes, filteredSteps } = parsed;
    const target = filteredSteps[genSeq] || filteredSteps[Math.max(0, stepIdx - 1)];
    if (!target || target.ctx <= 0) return null;

    const usedTokens = target.ctx;
    const effectiveLimit =
      limitTokens && limitTokens > 0 ? limitTokens : target.ctxLimit || 200_000;
    const shape = target.shapeHash ? shapes.get(target.shapeHash) : undefined;

    const sysPromptChars = shape?.systemChars || 0;
    const sysToolTotalChars = (shape?.sysTools || []).reduce((a, b) => a + b.chars, 0);
    const mcpToolTotalChars = (shape?.mcpTools || []).reduce((a, b) => a + b.chars, 0);
    const rulesChars = target.attachmentChars;
    const chatChars = Math.max(1, target.chatChars);
    const totalChars =
      sysPromptChars + sysToolTotalChars + mcpToolTotalChars + rulesChars + chatChars;

    if (totalChars <= 0) return null;

    const allocTokens = (chars: number) => Math.round((usedTokens * chars) / totalChars);
    const sysTok = sysPromptChars > 0 ? allocTokens(sysPromptChars) : 0;
    const toolTok = sysToolTotalChars > 0 ? allocTokens(sysToolTotalChars) : 0;
    const mcpTok = mcpToolTotalChars > 0 ? allocTokens(mcpToolTotalChars) : 0;
    const rulesTok = rulesChars > 0 ? allocTokens(rulesChars) : 0;
    const chatTok = Math.max(0, usedTokens - sysTok - toolTok - mcpTok - rulesTok);

    const categories: ContextBreakdownCategory[] = [];
    const pushCat = (
      id: number,
      key: ContextBreakdownCategory['key'],
      label: string,
      tokens: number,
      items: Array<{ name: string; tokens: number }> = []
    ) => {
      if (tokens <= 0) return;
      categories.push({
        id,
        key,
        label,
        tokens,
        pct: effectiveLimit > 0 ? Math.round((tokens / effectiveLimit) * 1000) / 10 : 0,
        items
      });
    };

    pushCat(1, 'system_prompt', 'System Prompt', sysTok);
    pushCat(
      2,
      'system_tools',
      'Tools',
      toolTok,
      (shape?.sysTools || [])
        .map((t) => ({
          name: t.name,
          tokens: sysToolTotalChars > 0 ? Math.round((toolTok * t.chars) / sysToolTotalChars) : 0
        }))
        .sort((a, b) => b.tokens - a.tokens)
    );
    pushCat(
      4,
      'mcp_tools',
      'MCP Tools',
      mcpTok,
      (shape?.mcpTools || [])
        .map((t) => ({
          name: t.name,
          tokens: mcpToolTotalChars > 0 ? Math.round((mcpTok * t.chars) / mcpToolTotalChars) : 0
        }))
        .sort((a, b) => b.tokens - a.tokens)
    );
    pushCat(3, 'memory_files', 'Rules & Attachments', rulesTok);
    pushCat(7, 'chat_messages', 'Chat Messages', chatTok);

    const freeTokens = Math.max(0, effectiveLimit - usedTokens);
    const usedPct = effectiveLimit > 0 ? Math.round((usedTokens / effectiveLimit) * 1000) / 10 : 0;

    return {
      usedTokens,
      limitTokens: effectiveLimit,
      freeTokens,
      usedPct,
      categories,
      loadedSkills: [],
      loadedMcpServers: shape?.mcpServers || [],
      loadedAgents: []
    };
  }

  public watch(onEvent: (event: HarnessWatchEvent) => void): () => void {
    const watchers: fs.FSWatcher[] = [];
    if (!fs.existsSync(this.projectsDir)) {
      return () => {};
    }
    this.watchActive = true;

    const emitForFilename = (filename: string | null) => {
      if (!filename) {
        if (this.discoveryCache) this.discoveryCache.dirty = true;
        this.missingConvIds.clear();
        onEvent({ harnessId: this.descriptor.id, kind: 'summaries' });
        return;
      }
      const normalized = filename.replace(/\\/g, '/');
      if (normalized.endsWith('.jsonl')) {
        const parts = normalized.split('/').filter(Boolean);
        let convId = '';
        if (parts.length >= 3 && parts[parts.length - 2] === 'subagents') {
          const parentId = parts[parts.length - 3];
          const subBase = parts[parts.length - 1].slice(0, -'.jsonl'.length);
          convId = `${parentId}__${subBase}`;
        } else {
          convId = parts[parts.length - 1].slice(0, -'.jsonl'.length);
        }

        const cachedFile = convId ? this.discoveryCache?.fileByConvId.get(convId) ?? this.convFileMap.get(convId) : undefined;
        if (convId && cachedFile) {
          const nextSig = getFileSignature(cachedFile.filePath);
          if (nextSig) {
            if (nextSig.sig !== cachedFile.fileSig) {
              cachedFile.fileSig = nextSig.sig;
              cachedFile.mtimeMs = nextSig.mtimeMs;
              if (this.discoveryCache) {
                this.discoveryCache.summariesSig = ClaudeCodeHarnessAdapter.computeSummariesSig(
                  this.discoveryCache.files
                );
              }
            }
          } else if (this.discoveryCache) {
            this.discoveryCache.dirty = true;
          }
          onEvent({ harnessId: this.descriptor.id, kind: 'session', sessionId: convId });
        } else {
          if (this.discoveryCache) this.discoveryCache.dirty = true;
          this.missingConvIds.clear();
          onEvent({ harnessId: this.descriptor.id, kind: 'summaries' });
          if (convId) {
            onEvent({ harnessId: this.descriptor.id, kind: 'session', sessionId: convId });
          }
        }
        return;
      }
      if (normalized.endsWith('.meta.json') || normalized.endsWith('sessions-index.json')) {
        if (this.discoveryCache) this.discoveryCache.dirty = true;
        onEvent({ harnessId: this.descriptor.id, kind: 'summaries' });
      }
    };

    try {
      const rootWatcher = fs.watch(this.projectsDir, { recursive: true }, (_eventType, filename) => {
        emitForFilename(filename ? String(filename) : null);
      });
      watchers.push(rootWatcher);
    } catch {
      // Fallback for platforms where recursive fs.watch is unsupported (e.g. Linux)
      try {
        const baseWatcher = fs.watch(this.projectsDir, (_eventType, filename) => {
          emitForFilename(filename ? String(filename) : null);
        });
        watchers.push(baseWatcher);
        const dirs = fs.readdirSync(this.projectsDir, { withFileTypes: true });
        for (const d of dirs) {
          if (!d.isDirectory() || d.name.startsWith('.')) continue;
          try {
            const subW = fs.watch(path.join(this.projectsDir, d.name), (_ev, fn) => {
              emitForFilename(fn ? `${d.name}/${fn}` : null);
            });
            watchers.push(subW);
          } catch {}
        }
      } catch {}
    }

    return () => {
      this.watchActive = false;
      this.discoveryCache = null;
      while (watchers.length > 0) {
        const w = watchers.pop();
        if (w) {
          try {
            w.close();
          } catch {}
        }
      }
    };
  }
}
