import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { handleCloudApiRequest } from '../src/cloud/handler';
import { verifyCloudflareAccessJwt } from '../src/cloud/access';
import type {
  CloudEnv,
  D1Database,
  D1PreparedStatement,
  D1Result,
  R2Bucket,
  R2ObjectBody
} from '../src/cloud/env';
import { mergeGlobalOverviews } from '../src/shared/analytics/overview-merger';
import {
  maskEmailForCloud,
  sanitizeOverviewForCloud,
  type IngestRequestRow,
  type IngestSessionRow
} from '../src/shared/cloud-protocol';
import type { GlobalAnalyticsOverview, RequestRecordItem } from '../src/types';

function createMockD1(): { db: D1Database; sqlite: Database } {
  const sqlite = new Database(':memory:');
  const migrationSql = fs.readFileSync(
    path.resolve(import.meta.dir, '../migrations/0001_init.sql'),
    'utf8'
  );
  sqlite.exec(migrationSql);

  const makeStmt = (sql: string, bound: unknown[] = []): D1PreparedStatement => ({
    bind(...values: unknown[]) {
      return makeStmt(sql, values);
    },
    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      const row = sqlite.query(sql).get(...(bound as any[])) as Record<string, unknown> | null;
      if (!row) return null;
      if (colName) return (row[colName] as T) ?? null;
      return row as T;
    },
    async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
      sqlite.query(sql).run(...(bound as any[]));
      return { success: true };
    },
    async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
      const rows = sqlite.query(sql).all(...(bound as any[])) as T[];
      return { success: true, results: rows };
    }
  });

  const db: D1Database = {
    prepare(sql: string) {
      return makeStmt(sql);
    },
    async batch<T = Record<string, unknown>>(stmts: D1PreparedStatement[]) {
      const results: Array<D1Result<T>> = [];
      for (const s of stmts) {
        results.push(await s.run<T>());
      }
      return results;
    },
    async exec(sql: string) {
      sqlite.exec(sql);
    }
  };
  return { db, sqlite };
}

function createMockR2(): { bucket: R2Bucket; store: Map<string, Uint8Array> } {
  const store = new Map<string, Uint8Array>();
  const bucket: R2Bucket = {
    async get(key: string): Promise<R2ObjectBody | null> {
      const val = store.get(key);
      if (!val) return null;
      return {
        key,
        size: val.byteLength,
        etag: `"etag-${val.byteLength}"`,
        async arrayBuffer() {
          const copy = new Uint8Array(val.byteLength);
          copy.set(val);
          return copy.buffer;
        },
        async text() {
          return new TextDecoder().decode(val);
        },
        async json<T = unknown>() {
          return JSON.parse(new TextDecoder().decode(val)) as T;
        }
      };
    },
    async put(key: string, value: ArrayBuffer | ArrayBufferView | string | ReadableStream | Blob) {
      if (typeof value === 'string') {
        store.set(key, new TextEncoder().encode(value));
      } else if (value instanceof ArrayBuffer) {
        store.set(key, new Uint8Array(value));
      } else if (ArrayBuffer.isView(value)) {
        store.set(key, new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
      }
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    },
    async list(options?: { prefix?: string }) {
      const objects = Array.from(store.entries())
        .filter(([k]) => !options?.prefix || k.startsWith(options.prefix))
        .map(([key, val]) => ({ key, size: val.byteLength, etag: `"etag-${val.byteLength}"` }));
      return { objects, truncated: false };
    }
  };
  return { bucket, store };
}

function makeSampleOverview(overrides?: Partial<GlobalAnalyticsOverview>): GlobalAnalyticsOverview {
  return {
    totalConversations: 2,
    totalRequests: 10,
    totalTokens: { input: 1000, output: 500, cacheRead: 4000, thinking: 100, total: 5500 },
    cacheEfficiency: 80,
    avgTtft: 1.2,
    avgTokPerSec: 50,
    p50TokPerSec: 50,
    e2eTokPerSec: 50,
    avgTurnLatency: 3.0,
    topProjects: [{ projectId: 'aura', conversationCount: 2, tokenCount: 5500 }],
    projects: [
      {
        projectKey: 'proj:aura',
        name: 'aura',
        fullPath: '/Users/secret/WorkSpace/aura',
        displayPath: '~/WorkSpace/aura',
        isWorkspace: true,
        conversationCount: 2,
        tokenCount: 5500,
        inputTok: 1000,
        outTok: 500,
        cacheRead: 4000,
        requests: 10
      }
    ],
    timeRangeSeries: [
      {
        date: '2026-12-10',
        inputTok: 1000,
        outTok: 500,
        cacheRead: 4000,
        thinkTok: 100,
        requests: 10,
        effOutTok: 500,
        effSec: 10,
        ttftSum: 12,
        ttftCount: 10,
        tpsHist: { '50': 10 }
      }
    ],
    hourlySeries: [],
    modelDistribution: [
      {
        modelId: 'gemini-4',
        modelName: 'Gemini 4',
        totalTokens: 5500,
        inputTok: 1000,
        outTok: 500,
        cacheRead: 4000,
        thinkTok: 100,
        requests: 10,
        avgTps: 50,
        avgTtft: 1.2
      }
    ],
    dailyModelStats: {},
    toolDistribution: [
      { rawName: 'read_file', name: 'read_file', category: 'file', color: '#444', count: 5, percentage: 100 }
    ],
    dailyToolStats: { '2026-12-10': { read_file: 5 } },
    accountDistribution: [
      {
        account: 'alice@example.com',
        totalTokens: 5500,
        cost: 0.42,
        inputTok: 1000,
        outTok: 500,
        cacheRead: 4000,
        thinkTok: 100,
        requests: 10,
        conversationCount: 2
      }
    ],
    sources: [{ source: 'app', label: 'Antigravity App', requests: 10, conversations: 2, totalTokens: 5500 }],
    ...overrides
  };
}

describe('Aura Cloud Protocol & Merger', () => {
  test('merges two device overviews losslessly', () => {
    const a = makeSampleOverview();
    const b = makeSampleOverview({
      totalConversations: 3,
      totalRequests: 20,
      totalTokens: { input: 2000, output: 1000, cacheRead: 8000, thinking: 200, total: 11000 }
    });
    const merged = mergeGlobalOverviews([a, b]);
    expect(merged.totalConversations).toBe(5);
    expect(merged.totalRequests).toBe(30);
    expect(merged.totalTokens.total).toBe(16500);
    expect(merged.timeRangeSeries.length).toBe(1);
    expect(merged.timeRangeSeries[0].requests).toBe(20);
    expect(merged.projects?.[0].conversationCount).toBe(4);
    expect(merged.sources?.[0].requests).toBe(20);
  });

  test('sanitizes fullPath in standard mode and masks email in strict mode', () => {
    expect(maskEmailForCloud('alice@example.com')).toBe('al***@example.com');
    const std = sanitizeOverviewForCloud(makeSampleOverview(), 'standard');
    expect(std.projects?.[0].fullPath).toBe('');
    expect(std.accountDistribution?.[0].account).toBe('alice@example.com');

    const strict = sanitizeOverviewForCloud(makeSampleOverview(), 'strict');
    expect(strict.projects?.[0].fullPath).toBe('');
    expect(strict.accountDistribution?.[0].account).toBe('al***@example.com');
  });
});

describe('Aura Cloud Server (CF Pages Functions + D1 + R2)', () => {
  test('enforces dual tokens and supports hot D1 + cold R2 archive queries', async () => {
    const { db } = createMockD1();
    const { bucket, store } = createMockR2();
    const env: CloudEnv = {
      DB: db,
      BUCKET: bucket,
      INGEST_TOKEN: 'secret-ingest-key',
      VIEW_TOKEN: 'secret-view-key'
    };

    // Unauthenticated status reveals authRequired without leaking telemetry
    const statusUnauth = await handleCloudApiRequest(
      new Request('https://aura.pages.dev/api/status'),
      env
    );
    expect(statusUnauth.status).toBe(200);
    const statusJson = (await statusUnauth.json()) as any;
    expect(statusJson.cloud).toBe(true);
    expect(statusJson.authRequired).toBe(true);
    expect(statusJson.authenticated).toBe(false);

    // Unauthenticated overview is rejected
    const ovDenied = await handleCloudApiRequest(
      new Request('https://aura.pages.dev/api/analytics/overview'),
      env
    );
    expect(ovDenied.status).toBe(401);

    // Wrong ingest token is rejected
    const ingestDenied = await handleCloudApiRequest(
      new Request('https://aura.pages.dev/api/ingest/heartbeat', {
        method: 'POST',
        headers: { Authorization: 'Bearer wrong' },
        body: JSON.stringify({ deviceId: 'mac-1' })
      }),
      env
    );
    expect(ingestDenied.status).toBe(401);

    const ingestHeaders = {
      Authorization: 'Bearer secret-ingest-key',
      'Content-Type': 'application/json'
    };

    // 1. Heartbeat
    const hb = await handleCloudApiRequest(
      new Request('https://aura.pages.dev/api/ingest/heartbeat', {
        method: 'POST',
        headers: ingestHeaders,
        body: JSON.stringify({
          deviceId: 'mac-1',
          deviceName: 'MacBook Pro',
          platform: 'darwin',
          agentVersion: '0.5.4',
          harnesses: [{ id: 'app', displayName: 'Antigravity App', kind: 'ide', available: true }],
          totalRequests: 2,
          totalSessions: 1,
          minHotTs: 1796000000
        })
      }),
      env
    );
    expect(hb.status).toBe(200);

    // 2. Sessions batch
    const sessionRow: IngestSessionRow = {
      conversationId: 'conv-1',
      source: 'app',
      title: 'Refactor Aura Cloud',
      parentConversationId: '',
      isSubagent: false,
      agentName: '',
      projectKey: 'proj:aura',
      projectName: 'aura',
      lastModifiedTime: '2026-12-10T10:00:00Z',
      lastTs: 1796896800,
      requests: 2,
      inTok: 1000,
      outTok: 500,
      cacheRead: 4000,
      cacheWrite: 0,
      thinkTok: 100,
      costUsd: 0.42,
      avgTtftSec: 1.2,
      weightedTps: 50,
      cacheEfficiency: 80,
      breakCount: 0,
      subagentCount: 0,
      modelsCsv: 'Gemini 4'
    };
    const sessRes = await handleCloudApiRequest(
      new Request('https://aura.pages.dev/api/ingest/sessions', {
        method: 'POST',
        headers: ingestHeaders,
        body: JSON.stringify({ deviceId: 'mac-1', sessions: [sessionRow] })
      }),
      env
    );
    expect(sessRes.status).toBe(200);

    // 3. Hot request into D1
    const hotReq: IngestRequestRow = {
      conversationId: 'conv-1',
      genSeq: 1,
      requestId: 'req-1',
      source: 'app',
      projectKey: 'proj:aura',
      stepIdx: 1,
      userTurnIdx: 1,
      ts: 1796896800,
      dateKey: '2026-12-10',
      hourKey: '2026-12-10 10:00',
      account: 'alice@example.com',
      modelId: 'gemini-4',
      modelName: 'Gemini 4',
      inTok: 1000,
      outTok: 500,
      cacheRead: 4000,
      cacheWrite: 0,
      thinkTok: 100,
      respTok: 400,
      ctx: 5000,
      ctxLimit: 200000,
      ctxPct: 2.5,
      ttftSec: 1.2,
      streamSec: 10,
      totDur: 11.2,
      tps: 50,
      effOutTok: 500,
      effSec: 10,
      costUsd: 0.42,
      cacheHitPct: 80,
      cacheTier: 'healthy',
      isCacheBreak: false,
      toolCount: 1,
      toolsJson: '["read_file"]'
    };
    const reqIngest = await handleCloudApiRequest(
      new Request('https://aura.pages.dev/api/ingest/requests', {
        method: 'POST',
        headers: ingestHeaders,
        body: JSON.stringify({ deviceId: 'mac-1', requests: [hotReq] })
      }),
      env
    );
    expect(reqIngest.status).toBe(200);

    // 4. Cold historical archive into R2
    const oldItem: RequestRecordItem = {
      id: 99,
      requestId: 'req-old-1',
      conversationId: 'conv-old',
      conversationTitle: 'Old Spring Session',
      parentConversationId: '',
      isSubagent: false,
      agentName: '',
      source: 'cli',
      projectKey: 'proj:aura',
      projectName: 'aura',
      stepIdx: 1,
      genSeq: 1,
      userTurnIdx: 1,
      ts: 1775000000,
      dateKey: '2026-04-01',
      hourKey: '2026-04-01 00:00',
      account: 'alice@example.com',
      modelId: 'gemini-4',
      modelName: 'Gemini 4',
      inTok: 500,
      outTok: 250,
      cacheRead: 1500,
      thinkTok: 0,
      respTok: 250,
      ctx: 2000,
      ctxLimit: 200000,
      ctxPct: 1,
      ttftSec: 0.8,
      streamSec: 5,
      totDur: 5.8,
      tps: 50,
      effOutTok: 250,
      effSec: 5,
      costUsd: 0.15,
      cacheHitPct: 75,
      cacheTier: 'healthy',
      isCacheBreak: false,
      toolCount: 0,
      tools: []
    };
    const archiveGz = zlib.gzipSync(Buffer.from(JSON.stringify([oldItem])));
    const archRes = await handleCloudApiRequest(
      new Request(
        'https://aura.pages.dev/api/ingest/archive?deviceId=mac-1&monthKey=2026-04&count=1&minTs=1775000000&maxTs=1775000000',
        {
          method: 'PUT',
          headers: { Authorization: 'Bearer secret-ingest-key', 'Content-Encoding': 'gzip' },
          body: new Uint8Array(archiveGz)
        }
      ),
      env
    );
    expect(archRes.status).toBe(200);

    // 5. Overview into R2 + Commit
    const ovGz = zlib.gzipSync(Buffer.from(JSON.stringify(makeSampleOverview())));
    const ovPut = await handleCloudApiRequest(
      new Request('https://aura.pages.dev/api/ingest/overview?deviceId=mac-1&source=all', {
        method: 'PUT',
        headers: { Authorization: 'Bearer secret-ingest-key', 'Content-Encoding': 'gzip' },
        body: new Uint8Array(ovGz)
      }),
      env
    );
    expect(ovPut.status).toBe(200);

    const commitRes = await handleCloudApiRequest(
      new Request('https://aura.pages.dev/api/ingest/commit', {
        method: 'POST',
        headers: ingestHeaders,
        body: JSON.stringify({
          deviceId: 'mac-1',
          sources: ['app'],
          totalRequests: 2,
          totalSessions: 1,
          minHotTs: 1796000000
        })
      }),
      env
    );
    expect(commitRes.status).toBe(200);
    expect(store.has('overviews/_merged/all.json.gz')).toBe(true);

    // 6. Authenticated Read Queries
    const viewHeaders = { Authorization: 'Bearer secret-view-key' };

    const ovRead = await handleCloudApiRequest(
      new Request('https://aura.pages.dev/api/analytics/overview', { headers: viewHeaders }),
      env
    );
    expect(ovRead.status).toBe(200);
    const ovPayload = (await ovRead.json()) as any;
    expect(ovPayload.data.totalRequests).toBe(10);

    // Hot D1 request query joins session title cleanly
    const hotQuery = await handleCloudApiRequest(
      new Request('https://aura.pages.dev/api/analytics/requests?pageSize=20', { headers: viewHeaders }),
      env
    );
    expect(hotQuery.status).toBe(200);
    const hotPayload = (await hotQuery.json()) as any;
    expect(hotPayload.data.items.length).toBe(1);
    expect(hotPayload.data.items[0].conversationTitle).toBe('Refactor Aura Cloud');

    // Deep historical date range routes transparently to R2 cold archive!
    const coldQuery = await handleCloudApiRequest(
      new Request(
        'https://aura.pages.dev/api/analytics/requests?startTs=1774000000&endTs=1776000000',
        { headers: viewHeaders }
      ),
      env
    );
    expect(coldQuery.status).toBe(200);
    const coldPayload = (await coldQuery.json()) as any;
    expect(coldPayload.data.items.length).toBe(1);
    expect(coldPayload.data.items[0].conversationTitle).toBe('Old Spring Session');
  });

  test('verifies Cloudflare Access RS256 JWT signatures and rejects invalid aud/exp', async () => {
    const keyPair = (await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256'
      },
      true,
      ['sign', 'verify']
    )) as CryptoKeyPair;

    const pubJwk = (await crypto.subtle.exportKey('jwk', keyPair.publicKey)) as JsonWebKey & {
      kid?: string;
    };
    pubJwk.kid = 'test-kid-1';

    const b64u = (obj: unknown) =>
      Buffer.from(JSON.stringify(obj))
        .toString('base64')
        .replace(/=/g, '')
        .replace(/\+/g, '-')
        .replace(/\//g, '_');

    const signJwt = async (payload: Record<string, unknown>) => {
      const header = { alg: 'RS256', typ: 'JWT', kid: 'test-kid-1' };
      const signingInput = `${b64u(header)}.${b64u(payload)}`;
      const sigBuf = await crypto.subtle.sign(
        'RSASSA-PKCS1-v1_5',
        keyPair.privateKey,
        new TextEncoder().encode(signingInput)
      );
      const sigB64 = Buffer.from(sigBuf)
        .toString('base64')
        .replace(/=/g, '')
        .replace(/\+/g, '-')
        .replace(/\//g, '_');
      return `${signingInput}.${sigB64}`;
    };

    const validJwt = await signJwt({
      aud: ['aud-aura-prod'],
      email: 'oren@example.com',
      sub: 'user-123',
      exp: Math.floor(Date.now() / 1000) + 3600
    });

    const ok = await verifyCloudflareAccessJwt(
      validJwt,
      'example.cloudflareaccess.com',
      'aud-aura-prod',
      [pubJwk]
    );
    expect(ok.valid).toBe(true);
    expect(ok.email).toBe('oren@example.com');

    const wrongAud = await verifyCloudflareAccessJwt(
      validJwt,
      'example.cloudflareaccess.com',
      'other-aud',
      [pubJwk]
    );
    expect(wrongAud.valid).toBe(false);

    const expiredJwt = await signJwt({
      aud: ['aud-aura-prod'],
      email: 'oren@example.com',
      exp: Math.floor(Date.now() / 1000) - 60
    });
    const expired = await verifyCloudflareAccessJwt(
      expiredJwt,
      'example.cloudflareaccess.com',
      'aud-aura-prod',
      [pubJwk]
    );
    expect(expired.valid).toBe(false);
  });
});
