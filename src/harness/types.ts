import type {
  ContextBreakdownData,
  ConversationSummary,
  HarnessDescriptor,
  HarnessId,
  TimedSpeedSample
} from '../types';
import type { CacheEntry } from '../server/analytics/types';

export interface HarnessSessionEntry {
  conversationId: string;
  source: HarnessId;
  summary: ConversationSummary;
  backingPath?: string;
  signature?: string | null;
}

export interface HarnessStepRecord {
  stepIdx: number;
  genSeq: number;
  ts: number;
  modelId: string;
  modelName: string;
  inTok: number;
  outTok: number;
  cacheRead: number;
  cacheWrite?: number;
  thinkTok: number;
  respTok: number;
  ctx: number;
  ctxLimit: number;
  ttftSec: number;
  streamSec: number;
  totDur: number;
  tools: string[];
  account?: string;
}

export interface HarnessToolEvent {
  stepIdx: number;
  ts: number;
  rawName: string;
}

export interface HarnessSessionPayload {
  steps: HarnessStepRecord[];
  userTurnStepIndices: number[];
  userTurnTimestamps: number[];
  toolEvents: HarnessToolEvent[];
  sessionTurns: number;
  lastModifiedMs?: number;
}

export interface HarnessWatchEvent {
  harnessId: HarnessId;
  kind: 'summaries' | 'session';
  sessionId?: string;
}

/**
 * Unified contract implemented by every AI harness telemetry source (e.g. Antigravity, Claude Code, Codex).
 * Core analytics and request indexing consume normalized sessions/steps exclusively through this interface.
 */
export interface HarnessAdapter {
  readonly descriptor: HarnessDescriptor;

  getDescriptor(): HarnessDescriptor;

  getSummariesSignature(): string | null;

  listSessions(): HarnessSessionEntry[];

  getSummaryById(
    conversationId: string
  ): Pick<ConversationSummary, 'projectId' | 'workspaceUris'> | null;

  getSessionSignature(conversationId: string): string | null;

  loadSessionPayload(
    conversationId: string,
    summary?: ConversationSummary
  ): HarnessSessionPayload | null;

  loadSessionCacheEntry?(
    conversationId: string,
    signature: string,
    summary?: ConversationSummary
  ): CacheEntry | null;

  loadTimedSamples?(
    conversationId: string,
    summary?: ConversationSummary
  ): TimedSpeedSample[];

  loadContextBreakdown?(
    conversationId: string,
    stepIdx: number,
    genSeq?: number,
    ctxLimit?: number
  ): ContextBreakdownData | null;

  watch(onEvent: (event: HarnessWatchEvent) => void, debounceMs?: number): () => void;
}
