import fs from 'node:fs';
import path from 'node:path';
import { canonicalModelName, resolveCanonicalModelId } from '../../shared/catalog';
import type {
  AccountClientSource,
  ContextBreakdownData,
  ConversationSummary,
  HarnessDescriptor
} from '../../types';
import {
  extractContextBreakdown,
  extractGenMetadataStep,
  extractTimestampFromStepMeta,
  extractToolInfo,
  getDbSignature,
  openDb
} from '../../server/sqlite-proto';
import { getFileMtimeSec, parseEpochSecFromIso } from '../../server/analytics/session-loader';
import type {
  HarnessAdapter,
  HarnessSessionEntry,
  HarnessSessionPayload,
  HarnessStepRecord,
  HarnessToolEvent,
  HarnessWatchEvent
} from '../types';

const SESSION_DB_FILE_RE = /^([0-9a-f-]{36})\.db(?:-(?:wal|journal))?$/i;
const SUMMARIES_DB_FILE_RE = /^conversation_summaries\.db(?:-(?:wal|journal))?$/i;

export interface AntigravityAdapterOptions {
  id: AccountClientSource | string;
  baseDir: string;
  displayName?: string;
  shortLabel?: string;
  kind?: HarnessDescriptor['kind'];
}

export class AntigravityHarnessAdapter implements HarnessAdapter {
  public readonly descriptor: HarnessDescriptor;
  private readonly baseDir: string;

  constructor(options: AntigravityAdapterOptions) {
    this.baseDir = options.baseDir;
    const isCli = options.id === 'cli';
    this.descriptor = {
      id: options.id,
      displayName: options.displayName || (isCli ? 'Antigravity CLI' : 'Antigravity App'),
      shortLabel: options.shortLabel || (isCli ? 'CLI' : 'App'),
      kind: options.kind || (isCli ? 'cli' : 'ide'),
      available: fs.existsSync(options.baseDir),
      dataDir: options.baseDir,
      supportsAccountTracking: true,
      supportsSubagents: true,
      supportsContextBreakdown: true
    };
  }

  public getDescriptor(): HarnessDescriptor {
    return {
      ...this.descriptor,
      available: fs.existsSync(this.baseDir)
    };
  }

  public getBaseDir(): string {
    return this.baseDir;
  }

  public getSummariesDbPath(): string {
    return path.join(this.baseDir, 'conversation_summaries.db');
  }

  public getConversationDbPath(conversationId: string): string {
    return path.join(this.baseDir, 'conversations', `${conversationId}.db`);
  }

  public getSummariesSignature(): string | null {
    return getDbSignature(this.getSummariesDbPath());
  }

  public getSessionSignature(conversationId: string): string | null {
    return getDbSignature(this.getConversationDbPath(conversationId));
  }

  public listSessions(): HarnessSessionEntry[] {
    const dbPath = this.getSummariesDbPath();
    const sig = getDbSignature(dbPath);
    if (!sig) return [];

    const db = openDb(dbPath);
    if (!db) return [];

    const entries: HarnessSessionEntry[] = [];
    try {
      const rows = db
        .prepare(
          `
          SELECT conversation_id, title, step_count, last_modified_time, project_id, agent_name, workspace_uris, status, parent_conversation_id, nesting_depth
          FROM conversation_summaries
          ORDER BY last_modified_time DESC
        `
        )
        .all();

      for (const r of rows || []) {
        const conversationId = String(r.conversation_id || '');
        if (!conversationId) continue;
        const summary: ConversationSummary = {
          conversationId,
          title: String(r.title || ''),
          stepCount: Number(r.step_count || 0),
          lastModifiedTime: String(r.last_modified_time || ''),
          projectId: String(r.project_id || ''),
          agentName: String(r.agent_name || ''),
          workspaceUris: String(r.workspace_uris || ''),
          status: String(r.status || ''),
          parentConversationId: String(r.parent_conversation_id || ''),
          nestingDepth: Number(r.nesting_depth || 0)
        };
        const convDbPath = this.getConversationDbPath(conversationId);
        entries.push({
          conversationId,
          source: this.descriptor.id,
          summary,
          backingPath: convDbPath,
          signature: getDbSignature(convDbPath)
        });
      }
    } catch {
      return [];
    } finally {
      try {
        db.close();
      } catch {}
    }

    return entries;
  }

  public getSummaryById(
    conversationId: string
  ): Pick<ConversationSummary, 'projectId' | 'workspaceUris'> | null {
    const dbPath = this.getSummariesDbPath();
    if (!fs.existsSync(dbPath)) return null;
    const db = openDb(dbPath);
    if (!db) return null;

    try {
      const row = db
        .prepare(
          `
          SELECT project_id, workspace_uris
          FROM conversation_summaries
          WHERE conversation_id = ?
          LIMIT 1
        `
        )
        .get(conversationId);
      if (!row) return null;
      return {
        projectId: String(row.project_id || ''),
        workspaceUris: String(row.workspace_uris || '')
      };
    } catch {
      return null;
    } finally {
      try {
        db.close();
      } catch {}
    }
  }

  public loadSessionPayload(
    conversationId: string,
    summary?: ConversationSummary
  ): HarnessSessionPayload | null {
    const dbPath = this.getConversationDbPath(conversationId);
    const db = openDb(dbPath);
    if (!db) return null;

    let lastModifiedMs = Date.now();
    try {
      lastModifiedMs = fs.statSync(dbPath).mtimeMs;
    } catch {}

    const fallbackTsSec =
      parseEpochSecFromIso(summary?.lastModifiedTime) ||
      getFileMtimeSec(dbPath) ||
      Math.floor(lastModifiedMs / 1000);

    try {
      const stepTimeMap = new Map<number, number>();
      const userTurnStepIndices: number[] = [];
      const userTurnTimestamps: number[] = [];
      const toolEvents: HarnessToolEvent[] = [];
      let sessionTurns = 0;

      try {
        const stepRows = db
          .prepare('SELECT idx, step_type, metadata FROM steps ORDER BY idx ASC')
          .all();
        for (const sr of stepRows || []) {
          const idxNum = Number(sr.idx);
          const ts = extractTimestampFromStepMeta(sr.metadata);
          if (ts) stepTimeMap.set(idxNum, ts);
          if (Number(sr.step_type) === 14) {
            sessionTurns += 1;
            userTurnStepIndices.push(idxNum);
            userTurnTimestamps.push(ts && ts > 1_000_000_000 ? ts : fallbackTsSec);
          }
        }

        const toolRows = db
          .prepare(
            'SELECT idx, step_payload FROM steps WHERE step_type = 132 AND step_payload IS NOT NULL ORDER BY idx ASC'
          )
          .all();
        for (const tr of toolRows || []) {
          const toolName = extractToolInfo(tr.step_payload);
          if (toolName) {
            const idxNum = Number(tr.idx);
            const ts = stepTimeMap.get(idxNum);
            toolEvents.push({
              stepIdx: idxNum,
              ts: ts && ts > 1_000_000_000 ? ts : fallbackTsSec,
              rawName: toolName
            });
          }
        }
      } catch {
        try {
          const turnRow = db
            .prepare('SELECT COUNT(*) AS cnt FROM steps WHERE step_type = 14')
            .get();
          sessionTurns = Number(turnRow?.cnt ?? 0);
        } catch {}
        try {
          const toolRows = db
            .prepare(
              'SELECT idx, step_payload FROM steps WHERE step_type = 132 AND step_payload IS NOT NULL ORDER BY idx ASC'
            )
            .all();
          for (const tr of toolRows || []) {
            const toolName = extractToolInfo(tr.step_payload);
            if (toolName) {
              toolEvents.push({
                stepIdx: Number(tr.idx),
                ts: fallbackTsSec,
                rawName: toolName
              });
            }
          }
        } catch {}
      }

      userTurnStepIndices.sort((a, b) => a - b);

      const genRows = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx ASC').all();
      const rawSteps: HarnessStepRecord[] = (genRows || []).map((r, genSeq) => {
        const parsed = extractGenMetadataStep(r.data);
        const stepIdx = parsed.stepIdx !== null ? parsed.stepIdx : Number(r.idx ?? genSeq);
        const stepTs = stepTimeMap.get(stepIdx);
        const ts = stepTs && stepTs > 1_000_000_000 ? stepTs : fallbackTsSec;
        const modelId = resolveCanonicalModelId(parsed.rawModelId, parsed.modelName);
        const modelName = canonicalModelName(modelId, parsed.modelName);

        return {
          stepIdx,
          genSeq,
          ts,
          modelId,
          modelName,
          inTok: parsed.inTok,
          outTok: parsed.outTok,
          cacheRead: parsed.cacheRead,
          thinkTok: parsed.thinkTok,
          respTok: parsed.respTok,
          ctx: parsed.ctx,
          ctxLimit: parsed.ctxLimit,
          ttftSec: parsed.ttftSec,
          streamSec: parsed.streamSec,
          totDur: parsed.totDur,
          tools: []
        };
      });

      // Attach per-step tool slice while preserving full toolEvents for session-level rollups
      for (let i = 0; i < rawSteps.length; i++) {
        const currIdx = rawSteps[i].stepIdx;
        const nextIdx =
          i + 1 < rawSteps.length ? rawSteps[i + 1].stepIdx : Number.MAX_SAFE_INTEGER;
        for (const te of toolEvents) {
          if (te.stepIdx >= currIdx && te.stepIdx < nextIdx) {
            rawSteps[i].tools.push(te.rawName);
            if (rawSteps[i].tools.length >= 12) break;
          }
        }
      }

      return {
        steps: rawSteps,
        userTurnStepIndices,
        userTurnTimestamps,
        toolEvents,
        sessionTurns,
        lastModifiedMs
      };
    } catch {
      return null;
    } finally {
      try {
        db.close();
      } catch {}
    }
  }

  public loadContextBreakdown(
    conversationId: string,
    _stepIdx: number,
    genSeq = 0,
    ctxLimit?: number
  ): ContextBreakdownData | null {
    const dbPath = this.getConversationDbPath(conversationId);
    const db = openDb(dbPath);
    if (!db) return null;

    try {
      const genRows = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx ASC').all();
      const rowData = genRows[genSeq]?.data;
      if (!rowData) return null;
      return extractContextBreakdown(rowData, ctxLimit && ctxLimit > 0 ? ctxLimit : undefined);
    } catch {
      return null;
    } finally {
      try {
        db.close();
      } catch {}
    }
  }

  public watch(onEvent: (event: HarnessWatchEvent) => void): () => void {
    const watchers: fs.FSWatcher[] = [];
    let convWatcher: fs.FSWatcher | null = null;

    const ensureConvWatcher = () => {
      if (convWatcher) return;
      const convDir = path.join(this.baseDir, 'conversations');
      try {
        if (fs.existsSync(convDir)) {
          convWatcher = fs.watch(convDir, (_eventType, filename) => {
            if (!filename) {
              onEvent({ harnessId: this.descriptor.id, kind: 'session' });
              return;
            }
            const m = SESSION_DB_FILE_RE.exec(filename);
            if (m) {
              onEvent({
                harnessId: this.descriptor.id,
                kind: 'session',
                sessionId: m[1]
              });
            }
          });
          watchers.push(convWatcher);
        }
      } catch {}
    };

    try {
      if (fs.existsSync(this.baseDir)) {
        const baseWatcher = fs.watch(this.baseDir, (_eventType, filename) => {
          if (!filename) {
            onEvent({ harnessId: this.descriptor.id, kind: 'summaries' });
            return;
          }
          if (SUMMARIES_DB_FILE_RE.test(filename)) {
            onEvent({ harnessId: this.descriptor.id, kind: 'summaries' });
            return;
          }
          if (filename === 'conversations') {
            ensureConvWatcher();
            onEvent({ harnessId: this.descriptor.id, kind: 'summaries' });
          }
        });
        watchers.push(baseWatcher);
      }
    } catch {}

    ensureConvWatcher();

    return () => {
      while (watchers.length > 0) {
        const w = watchers.pop();
        if (w) {
          try {
            w.close();
          } catch {}
        }
      }
      convWatcher = null;
    };
  }
}
