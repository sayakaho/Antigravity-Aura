import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { GlobalAnalyticsEngine } from '../src/server/analytics-engine';
import { AccountTracker } from '../src/server/account-tracker';
import { parseRequestsQueryParams } from '../src/server/web-routes';
import { ModelPricingRegistry } from '../src/shared/pricing';

function encodeVarint(val: number): Buffer {
  const bytes: number[] = [];
  let v = BigInt(val);
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

function encodeTag(fieldNum: number, wireType: number): Buffer {
  return encodeVarint((fieldNum << 3) | wireType);
}

function encodeBytes(fieldNum: number, payload: Buffer): Buffer {
  return Buffer.concat([encodeTag(fieldNum, 2), encodeVarint(payload.length), payload]);
}

function encodeVarintField(fieldNum: number, val: number): Buffer {
  return Buffer.concat([encodeTag(fieldNum, 0), encodeVarint(val)]);
}

function buildStepMeta(tsSec: number): Buffer {
  const tsMsg = encodeVarintField(1, tsSec);
  return encodeBytes(1, tsMsg);
}

function buildToolPayload(toolName: string): Buffer {
  const f4 = encodeBytes(2, Buffer.from(toolName, 'utf8'));
  const f5 = encodeBytes(4, f4);
  return encodeBytes(5, f5);
}

function buildGenMetadataBlob(opts: {
  stepIdx: number;
  modelId: string;
  modelName: string;
  inTok: number;
  outTok: number;
  cacheRead: number;
  thinkTok?: number;
  ttftSec: number;
  streamSec: number;
  ctxLimit?: number;
  categories?: Array<{ id: number; label: string; tokens: number }>;
}): Buffer {
  const usage = Buffer.concat([
    encodeVarintField(2, opts.inTok),
    encodeVarintField(3, opts.outTok),
    encodeVarintField(5, opts.cacheRead),
    encodeVarintField(9, opts.thinkTok ?? 0)
  ]);

  const ttftNs = Math.round((opts.ttftSec % 1) * 1e9);
  const ttftMsg = Buffer.concat([
    encodeVarintField(1, Math.floor(opts.ttftSec)),
    encodeVarintField(2, ttftNs)
  ]);

  const streamNs = Math.round((opts.streamSec % 1) * 1e9);
  const streamMsg = Buffer.concat([
    encodeVarintField(1, Math.floor(opts.streamSec)),
    encodeVarintField(2, streamNs)
  ]);

  const breakdownEntries: Buffer[] = [];
  for (const cat of opts.categories || []) {
    const catBody = Buffer.concat([
      encodeBytes(1, Buffer.from(cat.label, 'utf8')),
      encodeVarintField(2, cat.id),
      encodeVarintField(4, cat.tokens)
    ]);
    breakdownEntries.push(encodeBytes(1, catBody));
  }
  const breakdownBuf = Buffer.concat(breakdownEntries);
  const ctxBudgetParts = [encodeVarintField(4, opts.ctxLimit ?? 200_000)];
  if (breakdownBuf.length > 0) {
    ctxBudgetParts.push(encodeBytes(3, breakdownBuf));
  }
  const ctxEnvelope = encodeBytes(10, Buffer.concat(ctxBudgetParts));

  const chat = Buffer.concat([
    encodeBytes(4, usage),
    encodeBytes(9, ctxEnvelope),
    encodeBytes(11, ttftMsg),
    encodeBytes(12, streamMsg),
    encodeBytes(19, Buffer.from(opts.modelId, 'utf8')),
    encodeBytes(21, Buffer.from(opts.modelName, 'utf8'))
  ]);

  return Buffer.concat([
    encodeBytes(1, chat),
    encodeBytes(2, encodeVarint(opts.stepIdx))
  ]);
}

describe('RequestIndexStore & Request Analytics API', () => {
  let tmpDir: string;
  let convDir: string;
  let engine: GlobalAnalyticsEngine;
  const mainConvId = '11111111-1111-4111-8111-111111111111';
  const subConvId = '22222222-2222-4222-8222-222222222222';

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aura-req-idx-'));
    convDir = path.join(tmpDir, 'conversations');
    fs.mkdirSync(convDir, { recursive: true });

    // Create conversation_summaries.db
    const sumDb = new DatabaseSync(path.join(tmpDir, 'conversation_summaries.db'));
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
    const insSum = sumDb.prepare(`
      INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insSum.run(
      mainConvId,
      'Refactor Auth Pipeline',
      6,
      '2026-11-28T10:00:00Z',
      'proj-aura',
      'antigravity',
      JSON.stringify(['file:///Users/dev/aura']),
      'completed',
      '',
      0
    );
    insSum.run(
      subConvId,
      'Research Subtask',
      2,
      '2026-11-28T10:05:00Z',
      'proj-aura',
      'research',
      '',
      'completed',
      mainConvId,
      1
    );
    sumDb.close();

    // Create main conversation DB with 3 gen_metadata requests + 1 cache break + tools
    const mainDb = new DatabaseSync(path.join(convDir, `${mainConvId}.db`));
    mainDb.exec(`
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB, step_payload BLOB);
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB NOT NULL);
    `);
    const insStep = mainDb.prepare('INSERT INTO steps VALUES (?, ?, ?, ?)');
    const insGen = mainDb.prepare('INSERT INTO gen_metadata VALUES (?, ?)');

    const baseTs = 1764320000;
    // User turn 1
    insStep.run(1, 14, buildStepMeta(baseTs), null);
    insStep.run(2, 12, buildStepMeta(baseTs + 2), null);
    insStep.run(3, 132, buildStepMeta(baseTs + 3), buildToolPayload('read_file'));
    insStep.run(4, 12, buildStepMeta(baseTs + 10), null);
    insStep.run(5, 132, buildStepMeta(baseTs + 11), buildToolPayload('edit_file'));
    // User turn 2 (cache break)
    insStep.run(6, 14, buildStepMeta(baseTs + 60), null);
    insStep.run(7, 12, buildStepMeta(baseTs + 65), null);

    insGen.run(
      0,
      buildGenMetadataBlob({
        stepIdx: 2,
        modelId: 'gemini-2.5-pro',
        modelName: 'Gemini 2.5 Pro',
        inTok: 1200,
        outTok: 300,
        cacheRead: 8800,
        thinkTok: 100,
        ttftSec: 1.2,
        streamSec: 3.0,
        categories: [
          { id: 1, label: 'System Prompt', tokens: 2000 },
          { id: 7, label: 'Chat Messages', tokens: 8000 }
        ]
      })
    );
    insGen.run(
      1,
      buildGenMetadataBlob({
        stepIdx: 4,
        modelId: 'gemini-2.5-pro',
        modelName: 'Gemini 2.5 Pro',
        inTok: 600,
        outTok: 400,
        cacheRead: 10000,
        thinkTok: 50,
        ttftSec: 0.9,
        streamSec: 2.5,
        categories: [
          { id: 1, label: 'System Prompt', tokens: 2000 },
          { id: 7, label: 'Chat Messages', tokens: 8600 }
        ]
      })
    );
    insGen.run(
      2,
      buildGenMetadataBlob({
        stepIdx: 7,
        modelId: 'claude-sonnet-4',
        modelName: 'Claude Sonnet 4',
        inTok: 12000,
        outTok: 500,
        cacheRead: 500,
        ttftSec: 3.8,
        streamSec: 5.0,
        categories: [
          { id: 1, label: 'System Prompt', tokens: 2000 },
          { id: 4, label: 'MCP Tools', tokens: 3500 },
          { id: 7, label: 'Chat Messages', tokens: 7000 }
        ]
      })
    );
    mainDb.close();

    // Create subagent conversation DB
    const subDb = new DatabaseSync(path.join(convDir, `${subConvId}.db`));
    subDb.exec(`
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB, step_payload BLOB);
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB NOT NULL);
    `);
    subDb.prepare('INSERT INTO steps VALUES (?, ?, ?, ?)').run(1, 14, buildStepMeta(baseTs + 120), null);
    subDb.prepare('INSERT INTO steps VALUES (?, ?, ?, ?)').run(2, 12, buildStepMeta(baseTs + 125), null);
    subDb.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(
      0,
      buildGenMetadataBlob({
        stepIdx: 2,
        modelId: 'gemini-2.5-flash',
        modelName: 'Gemini 2.5 Flash',
        inTok: 500,
        outTok: 200,
        cacheRead: 2500,
        ttftSec: 0.4,
        streamSec: 1.0
      })
    );
    subDb.close();

    const tracker = new AccountTracker({
      storageDir: tmpDir,
      cliLogPath: '',
      resolveAuthoritativeAccount: () => 'dev@example.com'
    });
    engine = new GlobalAnalyticsEngine(tmpDir, tracker);
  });

  afterEach(() => {
    engine?.dispose();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test('indexes requests incrementally, supports filtering, sorting, and cursor pagination', () => {
    const first = engine.queryRequests({ pageSize: 2, sortBy: 'ts', sortDir: 'desc' });
    expect(first.totalCount).toBe(4);
    expect(first.items.length).toBe(2);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toBeTruthy();

    // Verify subagent inherits root project name
    expect(first.items[0].isSubagent).toBe(true);
    expect(first.items[0].projectName).toBe('aura');
    expect(first.items[0].agentName).toBe('research');

    // Cursor pagination fetches remaining 2 rows without overlap
    const second = engine.queryRequests({
      pageSize: 2,
      sortBy: 'ts',
      sortDir: 'desc',
      cursor: first.nextCursor!
    });
    expect(second.items.length).toBe(2);
    expect(second.hasMore).toBe(false);
    const seenIds = new Set([...first.items, ...second.items].map((i) => i.requestId));
    expect(seenIds.size).toBe(4);

    // Filter by cache break issues
    const issues = engine.queryRequests({ cacheTier: 'break' });
    expect(issues.totalCount).toBe(1);
    expect(issues.items[0].modelId).toBe('claude-sonnet-4');
    expect(issues.items[0].isCacheBreak).toBe(true);
    expect(issues.summary.breakCount).toBe(1);

    // Tool association check on stepIdx=2 -> read_file
    const stepZero = second.items.find((r) => r.conversationId === mainConvId && r.genSeq === 0);
    expect(stepZero?.tools.map((t) => t.rawName)).toEqual(['read_file']);
    expect(stepZero?.userTurnIdx).toBe(1);
  });

  test('computes request detail with ContextBreakdown, delta diff, and cache break diagnosis', () => {
    const detail = engine.getRequestDetail(mainConvId, 2);
    expect(detail).not.toBeNull();
    expect(detail!.request.modelId).toBe('claude-sonnet-4');
    expect(detail!.contextBreakdown).not.toBeNull();
    expect(detail!.prevContextBreakdown).not.toBeNull();

    const mcpDelta = detail!.contextDelta.find((d) => d.key === 'mcp_tools');
    expect(mcpDelta?.currTokens).toBe(3500);
    expect(mcpDelta?.prevTokens).toBe(0);
    expect(mcpDelta?.deltaTokens).toBe(3500);

    expect(detail!.cacheDiagnosis.isCacheBreak).toBe(true);
    expect(
      detail!.cacheDiagnosis.reasons.some((r) => r.includes('Model switched'))
    ).toBe(true);
    expect(detail!.sessionStats.totalRequests).toBe(3);
  });

  test('queries sessions and exports chunked offline snapshots cleanly', () => {
    const rootSessions = engine.querySessions({ includeSubagents: false });
    expect(rootSessions.totalCount).toBe(1);
    expect(rootSessions.items[0].conversationId).toBe(mainConvId);
    expect(rootSessions.items[0].subagentCount).toBe(1);

    const allSessions = engine.querySessions({ includeSubagents: true });
    expect(allSessions.totalCount).toBe(2);

    const outWebDir = path.join(tmpDir, 'web-out');
    const manifest = engine.exportOfflineSnapshots(
      outWebDir,
      { currentAccount: 'dev@example.com' },
      { version: 1, models: {} },
      { maxRequests: 100, chunkSize: 2 }
    );
    expect(manifest).not.toBeNull();
    expect(manifest!.exportedRequests).toBe(4);
    expect(manifest!.chunks.length).toBe(2);
    expect(fs.existsSync(path.join(outWebDir, 'snapshots', 'overview.js'))).toBe(true);
    expect(fs.existsSync(path.join(outWebDir, 'snapshots', 'manifest.js'))).toBe(true);
    expect(fs.existsSync(path.join(outWebDir, manifest!.chunks[0].file))).toBe(true);
  });

  test('parseRequestsQueryParams sanitizes invalid sort keys and preserves valid filters', () => {
    const parsed = parseRequestsQueryParams({
      sortBy: 'DROP TABLE requests',
      sortDir: 'ASC',
      page: '2',
      pageSize: '25',
      cacheTier: 'issues',
      minTtft: '1.5',
      source: 'cli'
    });
    expect(parsed.sortBy).toBe('ts');
    expect(parsed.sortDir).toBe('asc');
    expect(parsed.page).toBe(2);
    expect(parsed.pageSize).toBe(25);
    expect(parsed.cacheTier).toBe('issues');
    expect(parsed.minTtft).toBe(1.5);
    expect(parsed.source).toBe('cli');
  });

  test('rebuilds legacy requests table missing cache_write even if schema_version was stamped', () => {
    engine.dispose();
    const indexDbPath = path.join(tmpDir, 'aura_requests_index.db');
    for (const ext of ['', '-wal', '-shm']) {
      if (fs.existsSync(`${indexDbPath}${ext}`)) fs.unlinkSync(`${indexDbPath}${ext}`);
    }

    const legacyDb = new DatabaseSync(indexDbPath);
    legacyDb.exec(`
      CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE session_sync_state (conversation_id TEXT PRIMARY KEY, source TEXT NOT NULL, sig TEXT NOT NULL, last_synced_ts INTEGER NOT NULL);
      CREATE TABLE requests (id INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL, conversation_id TEXT NOT NULL);
      INSERT INTO schema_meta (key, value) VALUES ('schema_version', '2');
    `);
    legacyDb.close();

    const tracker = new AccountTracker({ storageDir: tmpDir });
    engine = new GlobalAnalyticsEngine(tmpDir, tracker);
    const reqs = engine.queryRequests({ page: 1, pageSize: 10 });
    expect(reqs.totalCount).toBe(4);
    const sess = engine.querySessions({ includeSubagents: false });
    expect(sess.totalCount).toBe(1);
  });

  test('reprices historical zero-cost requests automatically once pricing becomes available', () => {
    const registry = ModelPricingRegistry.getInstance();
    const prevSnapshot = registry.exportSnapshot();

    try {
      const zeroConvId = '33333333-3333-4333-8333-333333333333';
      const sumDb = new DatabaseSync(path.join(tmpDir, 'conversation_summaries.db'));
      sumDb
        .prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(
          zeroConvId,
          'Zero Cost Session',
          1,
          '2026-11-28T10:10:00Z',
          'proj-aura',
          'antigravity',
          JSON.stringify(['file:///Users/dev/aura']),
          'completed',
          '',
          0
        );
      sumDb.close();

      const zDb = new DatabaseSync(path.join(convDir, `${zeroConvId}.db`));
      zDb.exec(`
        CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB, step_payload BLOB);
        CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB NOT NULL);
      `);
      zDb.prepare('INSERT INTO steps VALUES (?, ?, ?, ?)').run(0, 12, buildStepMeta(1764320200), null);
      zDb.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(
        0,
        buildGenMetadataBlob({
          stepIdx: 0,
          modelId: 'acme-m9',
          modelName: 'Acme M9',
          inTok: 1_000_000,
          outTok: 500_000,
          cacheRead: 0,
          ttftSec: 0.3,
          streamSec: 1.0
        })
      );
      zDb.close();

      const before = engine.queryRequests({ modelId: 'acme-m9' }, true);
      expect(before.totalCount).toBe(1);
      expect(before.items[0].costUsd).toBe(0);

      registry.ingestSnapshot({
        ...prevSnapshot,
        rates: {
          ...prevSnapshot.rates,
          'acme/acme-m9': { inputRate: 1.0, outputRate: 2.0, cacheRate: 0.1 }
        }
      });

      const after = engine.queryRequests({ modelId: 'acme-m9' });
      expect(after.totalCount).toBe(1);
      // 1M * $1.0 + 0.5M * $2.0 = $2.0
      expect(after.items[0].costUsd).toBe(2);
    } finally {
      registry.ingestSnapshot(prevSnapshot);
    }
  });

  test('skips unchanged sessions even on forced sync and serves cached identical queries until mutation', () => {
    const first = engine.queryRequests({ page: 1, pageSize: 10 });
    expect(first.totalCount).toBe(4);

    // Forced sync with no underlying file changes should not mutate or rebuild index
    const mutated = engine.syncRequestIndex(true);
    expect(mutated).toBe(false);

    // Query cache returns identical cached response reference when data is unchanged
    const second = engine.queryRequests({ page: 1, pageSize: 10 }, true);
    expect(second).toBe(first);
  });
});
