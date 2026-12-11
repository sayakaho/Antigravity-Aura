import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { startSelfHostedHubServer } from '../src/cloud/node-server';
import { createFsObjectStore, createSqliteD1Adapter } from '../src/cloud/node-storage';
import { CLOUD_SCHEMA_SQL } from '../src/cloud/schema';
import { parseServerCliArgs } from '../src/server/web-standalone';
import type { GlobalAnalyticsOverview } from '../src/types';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});

function makeOverview(): GlobalAnalyticsOverview {
  return {
    totalConversations: 1,
    totalRequests: 2,
    totalTokens: { input: 500, output: 200, cacheRead: 1500, thinking: 50, total: 2200 },
    cacheEfficiency: 75,
    avgTtft: 0.9,
    avgTokPerSec: 60,
    p50TokPerSec: 60,
    e2eTokPerSec: 60,
    avgTurnLatency: 2.1,
    topProjects: [{ projectId: 'aura', conversationCount: 1, tokenCount: 2200 }],
    projects: [
      {
        projectKey: 'proj:aura',
        name: 'aura',
        fullPath: '',
        displayPath: '~/WorkSpace/aura',
        isWorkspace: true,
        conversationCount: 1,
        tokenCount: 2200,
        inputTok: 500,
        outTok: 200,
        cacheRead: 1500,
        requests: 2
      }
    ],
    timeRangeSeries: [
      {
        date: '2026-12-11',
        inputTok: 500,
        outTok: 200,
        cacheRead: 1500,
        thinkTok: 50,
        requests: 2,
        effOutTok: 200,
        effSec: 3.3,
        ttftSum: 1.8,
        ttftCount: 2,
        tpsHist: { '60': 2 }
      }
    ],
    hourlySeries: [],
    modelDistribution: [
      {
        modelId: 'gemini-4',
        modelName: 'Gemini 4',
        totalTokens: 2200,
        inputTok: 500,
        outTok: 200,
        cacheRead: 1500,
        thinkTok: 50,
        requests: 2,
        avgTps: 60,
        avgTtft: 0.9
      }
    ],
    dailyModelStats: {},
    toolDistribution: [],
    dailyToolStats: {},
    accountDistribution: [],
    sources: [{ source: 'app', label: 'Antigravity App', requests: 2, conversations: 1, totalTokens: 2200 }]
  };
}

describe('Aura Server CLI Mode Parsing', () => {
  test('defaults to local mode and parses hub mode flags & env', () => {
    expect(parseServerCliArgs([], {}).mode).toBe('local');
    expect(parseServerCliArgs(['--port', '8080'], {}).mode).toBe('local');
    expect(parseServerCliArgs(['hub', '--port=8787', '--ingest-token=abc'], {})).toMatchObject({
      mode: 'hub',
      port: 8787,
      ingestToken: 'abc'
    });
    expect(parseServerCliArgs(['--mode', 'remote', '--data-dir', '/tmp/hub'], {})).toMatchObject({
      mode: 'hub',
      dataDir: '/tmp/hub'
    });
    expect(parseServerCliArgs([], { AURA_SERVER_MODE: 'hub' }).mode).toBe('hub');
  });
});

describe('Self-Hosted Storage Adapters (SQLite + FS)', () => {
  test('embedded CLOUD_SCHEMA_SQL stays identical to migrations/0001_init.sql', () => {
    const fileSql = fs.readFileSync(
      path.resolve(import.meta.dir, '../migrations/0001_init.sql'),
      'utf8'
    );
    expect(CLOUD_SCHEMA_SQL.trim()).toBe(fileSql.trim());
  });

  test('FS object store supports put/get/list/delete and blocks traversal', async () => {
    const dir = makeTempDir('aura-fs-store-');
    const store = createFsObjectStore(dir);

    await store.put('overviews/dev-1/all.json.gz', new Uint8Array([1, 2, 3, 4]));
    await store.put('archives/dev-1/2026-12.json.gz', 'hello');

    const obj = await store.get('overviews/dev-1/all.json.gz');
    expect(obj).not.toBeNull();
    expect(obj!.size).toBe(4);
    expect(Array.from(new Uint8Array(await obj!.arrayBuffer()))).toEqual([1, 2, 3, 4]);

    const listed = await store.list({ prefix: 'overviews/' });
    expect(listed.objects.map((o) => o.key)).toEqual(['overviews/dev-1/all.json.gz']);

    await store.delete('overviews/dev-1/all.json.gz');
    expect(await store.get('overviews/dev-1/all.json.gz')).toBeNull();

    await expect(store.get('../escape.txt')).rejects.toThrow(/Unsafe object key/);
    await expect(store.put('a/../../escape.txt', 'bad')).rejects.toThrow(/Unsafe object key/);
  });

  test('SQLite D1 adapter persists across reopen and rolls back failed batches', async () => {
    const dir = makeTempDir('aura-sqlite-d1-');
    const dbPath = path.join(dir, 'hub.db');

    const first = await createSqliteD1Adapter(dbPath);
    await first.db
      .prepare(`INSERT INTO kv_state (key, value_json, updated_at) VALUES (?, ?, ?)`)
      .bind('k1', '"v1"', 100)
      .run();

    // Transaction rollback check: second statement violates PRIMARY KEY
    await expect(
      first.db.batch([
        first.db
          .prepare(`INSERT INTO kv_state (key, value_json, updated_at) VALUES (?, ?, ?)`)
          .bind('k2', '"v2"', 101),
        first.db
          .prepare(`INSERT INTO kv_state (key, value_json, updated_at) VALUES (?, ?, ?)`)
          .bind('k1', '"dup"', 102)
      ])
    ).rejects.toThrow();

    expect(await first.db.prepare(`SELECT value_json FROM kv_state WHERE key = 'k2'`).first()).toBeNull();
    first.close();

    const reopened = await createSqliteD1Adapter(dbPath);
    const row = await reopened.db
      .prepare(`SELECT value_json FROM kv_state WHERE key = 'k1'`)
      .first<{ value_json: string }>();
    expect(row?.value_json).toBe('"v1"');
    reopened.close();
  });
});

describe('Self-Hosted Hub HTTP Server (No Cloudflare)', () => {
  test('fails fast when INGEST_TOKEN is missing', async () => {
    const dir = makeTempDir('aura-hub-no-token-');
    await expect(
      startSelfHostedHubServer({
        host: '127.0.0.1',
        port: 0,
        dataDir: dir,
        ingestToken: '',
        quiet: true
      })
    ).rejects.toThrow(/Missing ingest token/);
  });

  test('runs full agent ingest, view auth, static UI serving, and restart persistence', async () => {
    const dataDir = makeTempDir('aura-hub-data-');
    const webDir = makeTempDir('aura-hub-web-');
    fs.writeFileSync(path.join(webDir, 'index.html'), '<html><body>Aura Hub</body></html>', 'utf8');
    fs.writeFileSync(path.join(webDir, 'web.js'), 'console.log("hub");', 'utf8');
    fs.writeFileSync(path.join(webDir, 'web.css'), 'body{color:#000}', 'utf8');

    const ingestToken = 'self-hosted-ingest-secret';
    const viewToken = 'self-hosted-view-secret';

    const hub = await startSelfHostedHubServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      webDir,
      ingestToken,
      viewToken,
      quiet: true
    });

    try {
      const base = `http://127.0.0.1:${hub.port}`;

      // 1. Static assets + ETag 304
      const htmlRes = await fetch(`${base}/`);
      expect(htmlRes.status).toBe(200);
      expect(await htmlRes.text()).toContain('Aura Hub');

      const jsRes = await fetch(`${base}/web.js`);
      expect(jsRes.status).toBe(200);
      const jsEtag = jsRes.headers.get('etag');
      expect(jsEtag).toBeTruthy();
      const js304 = await fetch(`${base}/web.js`, { headers: { 'If-None-Match': jsEtag! } });
      expect(js304.status).toBe(304);

      // 2. Unauthenticated status reports self-hosted deployment and authRequired
      const unauthStatus = (await (await fetch(`${base}/api/status`)).json()) as any;
      expect(unauthStatus.cloud).toBe(true);
      expect(unauthStatus.deployment).toBe('self-hosted');
      expect(unauthStatus.authRequired).toBe(true);
      expect(unauthStatus.authenticated).toBe(false);

      // 3. Agent ingest flow with gzipped payloads
      const nowSec = Math.floor(Date.now() / 1000);
      const ingestHeaders = {
        Authorization: `Bearer ${ingestToken}`,
        'Content-Type': 'application/json'
      };

      const hbRes = await fetch(`${base}/api/ingest/heartbeat`, {
        method: 'POST',
        headers: ingestHeaders,
        body: JSON.stringify({
          deviceId: 'vps-mac-1',
          deviceName: 'MacBook Pro',
          platform: 'darwin',
          agentVersion: '0.5.4',
          harnesses: [{ id: 'app', label: 'Antigravity App', available: true }],
          totalRequests: 2,
          totalSessions: 1,
          minHotTs: nowSec - 3600
        })
      });
      expect(hbRes.status).toBe(200);

      const sessGz = zlib.gzipSync(
        Buffer.from(
          JSON.stringify({
            deviceId: 'vps-mac-1',
            sessions: [
              {
                conversationId: 'conv-hub-1',
                source: 'app',
                title: 'Self-Hosted Test Session',
                parentConversationId: '',
                isSubagent: false,
                agentName: '',
                projectKey: 'proj:aura',
                projectName: 'aura',
                lastModifiedTime: new Date().toISOString(),
                lastTs: nowSec,
                requests: 2,
                inTok: 500,
                outTok: 200,
                cacheRead: 1500,
                cacheWrite: 0,
                thinkTok: 50,
                costUsd: 0.05,
                avgTtftSec: 0.9,
                weightedTps: 60,
                cacheEfficiency: 75,
                breakCount: 0,
                subagentCount: 0,
                modelsCsv: 'Gemini 4'
              }
            ]
          })
        )
      );
      const sessRes = await fetch(`${base}/api/ingest/sessions`, {
        method: 'POST',
        headers: { ...ingestHeaders, 'Content-Encoding': 'gzip' },
        body: new Uint8Array(sessGz)
      });
      expect(sessRes.status).toBe(200);

      const reqGz = zlib.gzipSync(
        Buffer.from(
          JSON.stringify({
            deviceId: 'vps-mac-1',
            requests: [
              {
                conversationId: 'conv-hub-1',
                genSeq: 1,
                requestId: 'r-1',
                source: 'app',
                projectKey: 'proj:aura',
                stepIdx: 1,
                userTurnIdx: 1,
                ts: nowSec,
                dateKey: '2026-12-11',
                hourKey: '2026-12-11T10',
                account: 'dev@example.com',
                modelId: 'gemini-4',
                modelName: 'Gemini 4',
                inTok: 250,
                outTok: 100,
                cacheRead: 750,
                cacheWrite: 0,
                thinkTok: 25,
                respTok: 75,
                ctx: 1000,
                ctxLimit: 100000,
                ctxPct: 1,
                ttftSec: 0.9,
                streamSec: 1.2,
                totDur: 2.1,
                tps: 60,
                effOutTok: 100,
                effSec: 1.6,
                costUsd: 0.025,
                cacheHitPct: 75,
                cacheTier: 'healthy',
                isCacheBreak: false,
                toolCount: 0,
                toolsJson: '[]'
              }
            ]
          })
        )
      );
      const reqRes = await fetch(`${base}/api/ingest/requests`, {
        method: 'POST',
        headers: { ...ingestHeaders, 'Content-Encoding': 'gzip' },
        body: new Uint8Array(reqGz)
      });
      expect(reqRes.status).toBe(200);

      const ovGz = zlib.gzipSync(Buffer.from(JSON.stringify(makeOverview())));
      const ovPut = await fetch(`${base}/api/ingest/overview?deviceId=vps-mac-1&source=all`, {
        method: 'PUT',
        headers: { ...ingestHeaders, 'Content-Encoding': 'gzip' },
        body: new Uint8Array(ovGz)
      });
      expect(ovPut.status).toBe(200);

      const commitRes = await fetch(`${base}/api/ingest/commit`, {
        method: 'POST',
        headers: ingestHeaders,
        body: JSON.stringify({
          deviceId: 'vps-mac-1',
          sources: ['app'],
          totalRequests: 2,
          totalSessions: 1,
          minHotTs: nowSec - 3600
        })
      });
      expect(commitRes.status).toBe(200);

      // 4. Authenticated queries succeed
      const viewHeaders = { Authorization: `Bearer ${viewToken}` };
      const authStatus = (await (await fetch(`${base}/api/status`, { headers: viewHeaders })).json()) as any;
      expect(authStatus.authenticated).toBe(true);
      expect(authStatus.deployment).toBe('self-hosted');
      expect(authStatus.devices).toHaveLength(1);

      const ovJson = (await (
        await fetch(`${base}/api/analytics/overview`, { headers: viewHeaders })
      ).json()) as any;
      expect(ovJson.ok).toBe(true);
      expect(ovJson.data.totalRequests).toBe(2);

      const listJson = (await (
        await fetch(`${base}/api/analytics/requests`, { headers: viewHeaders })
      ).json()) as any;
      expect(listJson.ok).toBe(true);
      expect(listJson.data.items).toHaveLength(1);
      expect(listJson.data.items[0].conversationTitle).toBe('Self-Hosted Test Session');
    } finally {
      await hub.close();
    }

    // 5. Restart against the same dataDir and verify SQLite + FS persistence
    const restarted = await startSelfHostedHubServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      webDir,
      ingestToken,
      viewToken,
      quiet: true
    });
    try {
      const base = `http://127.0.0.1:${restarted.port}`;
      const viewHeaders = { Authorization: `Bearer ${viewToken}` };
      const ovJson = (await (
        await fetch(`${base}/api/analytics/overview`, { headers: viewHeaders })
      ).json()) as any;
      expect(ovJson.ok).toBe(true);
      expect(ovJson.data.totalRequests).toBe(2);

      const devJson = (await (
        await fetch(`${base}/api/devices`, { headers: viewHeaders })
      ).json()) as any;
      expect(devJson.ok).toBe(true);
      expect(devJson.data[0].deviceId).toBe('vps-mac-1');
    } finally {
      await restarted.close();
    }
  });
});
