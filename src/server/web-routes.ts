import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  parseOptionalInt as parseSharedInt,
  parseOptionalStr as parseSharedStr,
  parseRequestsQueryParams as parseSharedRequestsQueryParams
} from '../shared/analytics/request-query';
import { ModelPricingRegistry } from '../shared/pricing';
import type {
  OfflineSnapshotManifest,
  QuotaIngestPayload,
  RequestsQueryParams
} from '../types';
import type { AccountTracker } from './account-tracker';
import type { GlobalAnalyticsEngine } from './analytics-engine';
import { AuraMcpServer } from './mcp-server';
import { ASSETS_DIR, EMBEDDED_ASSETS, HERE } from './paths';
import { SessionBridgeService } from './session-bridge';
import { SessionMessengerService } from './session-messenger';

export interface WebRouteResponseCtor {
  new (
    body: string | Uint8Array,
    opts?: { contentType?: string; status?: number; headers?: Record<string, string> }
  ): unknown;
}

export interface WebRouteAppLike {
  page: (route: string, handler: () => unknown) => void;
  api: (route: string, handler: (data?: any) => unknown, method?: string) => void;
}

export interface WebRoutesDeps {
  analyticsEngine: GlobalAnalyticsEngine;
  accountTracker: AccountTracker;
  cacheDir: string;
  ResponseCtor: WebRouteResponseCtor;
  getPort: () => number;
  getWebBaseUrl?: () => string;
  ensureWebServerReady?: () => Promise<string | null>;
}

function parseOptionalInt(val: unknown): number | undefined {
  if (val === undefined || val === null || val === '') return undefined;
  return parseSharedInt(String(val));
}

function parseOptionalStr(val: unknown): string | undefined {
  return typeof val === 'string' ? parseSharedStr(val) : undefined;
}

export function parseRequestsQueryParams(data?: Record<string, unknown>): RequestsQueryParams {
  const sp = new URLSearchParams();
  if (data) {
    for (const [k, v] of Object.entries(data)) {
      if (v !== undefined && v !== null) sp.set(k, String(v));
    }
  }
  return parseSharedRequestsQueryParams(sp);
}

interface CachedTextAsset {
  filePath: string;
  mtimeMs: number;
  size: number;
  content: string;
  etag: string;
}

interface CachedBinaryAsset {
  filePath: string;
  mtimeMs: number;
  size: number;
  bytes: Buffer;
  etag: string;
}

const textAssetCache = new Map<string, CachedTextAsset>();
let logoAssetCache: CachedBinaryAsset | null = null;

function makeWeakEtag(mtimeMs: number, size: number): string {
  return `W/"${Math.trunc(mtimeMs).toString(36)}-${size.toString(36)}"`;
}

function resolveWebAssetPath(assetName: 'index.html' | 'web.js' | 'web.css'): string | null {
  const candidates = [
    path.join(HERE, 'web', assetName),
    path.join(HERE, 'web-server', 'web', assetName),
    path.resolve(HERE, '../../../server/web', assetName),
    path.resolve(HERE, '../../dist/server/web', assetName),
    path.resolve(HERE, '../web', assetName)
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function readWebTextAsset(
  assetName: 'index.html' | 'web.js' | 'web.css'
): { content: string; etag: string } {
  if (EMBEDDED_ASSETS) {
    const embedded =
      assetName === 'index.html'
        ? EMBEDDED_ASSETS.webHtml
        : assetName === 'web.js'
          ? EMBEDDED_ASSETS.webJs
          : EMBEDDED_ASSETS.webCss;
    if (embedded) {
      return {
        content: embedded,
        etag: `W/"emb-${assetName}-${Buffer.byteLength(embedded, 'utf8').toString(36)}"`
      };
    }
  }

  const cached = textAssetCache.get(assetName);
  let filePath = cached?.filePath || null;
  if (filePath) {
    try {
      const st = fs.statSync(filePath);
      if (st.mtimeMs === cached!.mtimeMs && st.size === cached!.size) {
        return { content: cached!.content, etag: cached!.etag };
      }
      const content = fs.readFileSync(filePath, 'utf8');
      const etag = makeWeakEtag(st.mtimeMs, st.size);
      textAssetCache.set(assetName, { filePath, mtimeMs: st.mtimeMs, size: st.size, content, etag });
      return { content, etag };
    } catch {
      textAssetCache.delete(assetName);
      filePath = null;
    }
  }

  filePath = resolveWebAssetPath(assetName);
  if (!filePath) return { content: '', etag: 'W/"0"' };
  try {
    const st = fs.statSync(filePath);
    const content = fs.readFileSync(filePath, 'utf8');
    const etag = makeWeakEtag(st.mtimeMs, st.size);
    textAssetCache.set(assetName, { filePath, mtimeMs: st.mtimeMs, size: st.size, content, etag });
    return { content, etag };
  } catch {
    return { content: '', etag: 'W/"0"' };
  }
}

export function readWebAssetText(assetName: 'index.html' | 'web.js' | 'web.css'): string {
  return readWebTextAsset(assetName).content;
}

export function resolveWebLogoPath(): string | null {
  const candidates = [
    path.join(HERE, 'web', 'logo.webp'),
    path.join(HERE, 'web-server', 'web', 'logo.webp'),
    path.resolve(HERE, '../../../server/web', 'logo.webp'),
    path.resolve(HERE, '../../dist/server/web', 'logo.webp'),
    path.resolve(HERE, '../web', 'logo.webp'),
    path.join(ASSETS_DIR, 'logo.webp')
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return p;
    }
  }
  return null;
}

export function readWebLogoAsset(): { bytes: Buffer; etag: string } | null {
  if (logoAssetCache) {
    try {
      const st = fs.statSync(logoAssetCache.filePath);
      if (st.mtimeMs === logoAssetCache.mtimeMs && st.size === logoAssetCache.size) {
        return { bytes: logoAssetCache.bytes, etag: logoAssetCache.etag };
      }
      const bytes = fs.readFileSync(logoAssetCache.filePath);
      const etag = makeWeakEtag(st.mtimeMs, st.size);
      logoAssetCache = {
        filePath: logoAssetCache.filePath,
        mtimeMs: st.mtimeMs,
        size: st.size,
        bytes,
        etag
      };
      return { bytes, etag };
    } catch {
      logoAssetCache = null;
    }
  }
  const logoPath = resolveWebLogoPath();
  if (!logoPath) return null;
  try {
    const st = fs.statSync(logoPath);
    const bytes = fs.readFileSync(logoPath);
    const etag = makeWeakEtag(st.mtimeMs, st.size);
    logoAssetCache = { filePath: logoPath, mtimeMs: st.mtimeMs, size: st.size, bytes, etag };
    return { bytes, etag };
  } catch {
    return null;
  }
}

function writeTextIfChanged(filePath: string, content: string): void {
  if (!content) return;
  try {
    if (fs.existsSync(filePath)) {
      const st = fs.statSync(filePath);
      if (st.size === Buffer.byteLength(content, 'utf8') && fs.readFileSync(filePath, 'utf8') === content) {
        return;
      }
    }
  } catch {}
  fs.writeFileSync(filePath, content, 'utf8');
}

export function materializeWebOfflineBundle(opts: {
  cacheDir: string;
  analyticsEngine: GlobalAnalyticsEngine;
  accountTracker: AccountTracker;
  maxRequests?: number;
  chunkSize?: number;
}): {
  webDir: string;
  offlineIndexPath: string;
  offlineFileUrl: string;
  manifest: OfflineSnapshotManifest | null;
} {
  const webDir = path.join(opts.cacheDir, 'web');
  fs.mkdirSync(webDir, { recursive: true });

  writeTextIfChanged(path.join(webDir, 'index.html'), readWebAssetText('index.html'));
  writeTextIfChanged(path.join(webDir, 'web.js'), readWebAssetText('web.js'));
  writeTextIfChanged(path.join(webDir, 'web.css'), readWebAssetText('web.css'));

  const logoSrc = resolveWebLogoPath();
  if (logoSrc) {
    const logoDest = path.join(webDir, 'logo.webp');
    try {
      const srcStat = fs.statSync(logoSrc);
      const destStat = fs.existsSync(logoDest) ? fs.statSync(logoDest) : null;
      if (!destStat || destStat.size !== srcStat.size || destStat.mtimeMs < srcStat.mtimeMs) {
        fs.copyFileSync(logoSrc, logoDest);
      }
    } catch {
      fs.copyFileSync(logoSrc, logoDest);
    }
  }

  const accountsData = {
    currentAccount: opts.accountTracker.getCurrentAccount(),
    activeAccounts: opts.accountTracker.getActiveAccounts(),
    timeline: opts.accountTracker.getTimeline(),
    timelines: opts.accountTracker.getTimelines()
  };

  let pricingData: unknown = null;
  try {
    const registry = ModelPricingRegistry.getInstance();
    const overview = opts.analyticsEngine.getGlobalOverview(false);
    const extraKeys = (overview.modelDistribution || []).flatMap((m) => [
      m.modelId,
      m.modelName
    ]);
    pricingData = registry.exportSnapshot(extraKeys);
  } catch {}

  const manifest = opts.analyticsEngine.exportOfflineSnapshots(
    webDir,
    accountsData,
    pricingData,
    {
      maxRequests: opts.maxRequests ?? 10_000,
      chunkSize: opts.chunkSize ?? 500
    }
  );

  const offlineIndexPath = path.join(webDir, 'index.html');
  return {
    webDir,
    offlineIndexPath,
    offlineFileUrl: pathToFileURL(offlineIndexPath).href,
    manifest
  };
}

export function readOfflineManifestSafe(cacheDir: string): OfflineSnapshotManifest | null {
  const manifestPath = path.join(cacheDir, 'web', 'snapshots', 'manifest.js');
  if (!fs.existsSync(manifestPath)) return null;
  try {
    const raw = fs.readFileSync(manifestPath, 'utf8');
    const prefix = 'window.__AURA_OFFLINE_MANIFEST__ = ';
    const idx = raw.indexOf(prefix);
    if (idx < 0) return null;
    const jsonPart = raw.slice(idx + prefix.length).trim().replace(/;$/, '');
    return JSON.parse(jsonPart) as OfflineSnapshotManifest;
  } catch {
    return null;
  }
}

function spawnDetached(cmd: string, args: string[]): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const child = spawn(cmd, args, {
      detached: true,
      stdio: 'ignore',
      shell: false
    });
    child.once('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    child.once('spawn', () => {
      child.unref();
      if (!settled) {
        settled = true;
        resolve();
      }
    });
  });
}

function assertExistingDirectory(rawPath: string): string {
  const resolved = path.resolve(rawPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Directory does not exist: ${resolved}`);
  }
  const st = fs.statSync(resolved);
  if (!st.isDirectory()) {
    throw new Error(`Path is not a directory: ${resolved}`);
  }
  return resolved;
}

export async function openUrlInSystemBrowser(targetUrl: string): Promise<void> {
  const cmd =
    process.platform === 'darwin'
      ? 'open'
      : process.platform === 'win32'
        ? 'rundll32'
        : 'xdg-open';
  const args =
    process.platform === 'win32' ? ['url.dll,FileProtocolHandler', targetUrl] : [targetUrl];
  await spawnDetached(cmd, args);
}

export async function openDirectoryInFileManager(rawPath: string): Promise<string> {
  const resolved = assertExistingDirectory(rawPath);
  const cmd =
    process.platform === 'darwin'
      ? 'open'
      : process.platform === 'win32'
        ? 'explorer'
        : 'xdg-open';
  await spawnDetached(cmd, [resolved]);
  return resolved;
}

const execFileAsync = promisify(execFile);
const SAFE_GIT_BRANCH_RE = /^(?![-/])[A-Za-z0-9._/@+-]{1,256}$/;

export async function openDirectoryInTerminal(rawPath: string): Promise<string> {
  const resolved = assertExistingDirectory(rawPath);
  const cmd =
    process.platform === 'darwin'
      ? 'open'
      : process.platform === 'win32'
        ? 'cmd'
        : 'x-terminal-emulator';
  const args =
    process.platform === 'darwin'
      ? ['-a', 'Terminal', resolved]
      : process.platform === 'win32'
        ? ['/c', 'start', '', '/D', resolved, 'cmd']
        : ['--working-directory', resolved];
  await spawnDetached(cmd, args);
  return resolved;
}

export async function switchGitBranch(rawPath: string, rawBranch: string): Promise<string> {
  const resolved = assertExistingDirectory(rawPath);
  const branch = rawBranch.trim();
  if (!SAFE_GIT_BRANCH_RE.test(branch) || branch.includes('..') || branch.endsWith('.lock') || branch.endsWith('/')) {
    throw new Error(`Invalid git branch name: ${branch}`);
  }
  await execFileAsync('git', ['-C', resolved, 'checkout', branch], {
    timeout: 5000,
    encoding: 'utf8'
  });
  return branch;
}

export function registerWebAndRequestRoutes(
  app: WebRouteAppLike,
  deps: WebRoutesDeps & { serveStaticWeb?: boolean }
): void {
  const {
    ResponseCtor,
    analyticsEngine,
    accountTracker,
    cacheDir,
    getPort,
    getWebBaseUrl,
    ensureWebServerReady,
    serveStaticWeb = true
  } = deps;

  const resolveWebOriginUrl = (): string => {
    if (getWebBaseUrl) return getWebBaseUrl().replace(/\/$/, '');
    return `http://127.0.0.1:${getPort()}`;
  };

  if (serveStaticWeb) {
    app.api(
      '/web',
      () =>
        new ResponseCtor('', {
          status: 302,
          contentType: 'text/plain',
          headers: { Location: '/web/' }
        }),
      'GET'
    );

    app.page('/web/', () => {
      const { content: html, etag } = readWebTextAsset('index.html');
      if (!html) {
        return new ResponseCtor('Web console assets not built yet. Run `bun run build`.', {
          status: 503,
          contentType: 'text/plain'
        });
      }
      return new ResponseCtor(html, {
        contentType: 'text/html; charset=utf-8',
        headers: {
          'Cache-Control': 'no-cache',
          ETag: etag
        }
      });
    });

    app.api(
      '/web/web.js',
      () => {
        const { content: js, etag } = readWebTextAsset('web.js');
        return new ResponseCtor(js, {
          contentType: 'application/javascript; charset=utf-8',
          headers: {
            'Cache-Control': 'no-cache',
            ETag: etag
          }
        });
      },
      'GET'
    );

    app.api(
      '/web/web.css',
      () => {
        const { content: css, etag } = readWebTextAsset('web.css');
        return new ResponseCtor(css, {
          contentType: 'text/css; charset=utf-8',
          headers: {
            'Cache-Control': 'no-cache',
            ETag: etag
          }
        });
      },
      'GET'
    );

    app.api(
      '/web/logo.webp',
      () => {
        const logo = readWebLogoAsset();
        if (!logo) {
          return new ResponseCtor(new Uint8Array(), { contentType: 'image/webp', status: 404 });
        }
        return new ResponseCtor(logo.bytes, {
          contentType: 'image/webp',
          headers: {
            'Cache-Control': 'public, max-age=86400',
            ETag: logo.etag
          }
        });
      },
      'GET'
    );
  } else {
    app.api(
      '/web',
      async () => {
        const readyUrl = ensureWebServerReady ? await ensureWebServerReady() : null;
        const target = `${readyUrl || resolveWebOriginUrl()}/web/`;
        return new ResponseCtor('', {
          status: 302,
          contentType: 'text/plain',
          headers: { Location: target }
        });
      },
      'GET'
    );
    app.page('/web/', () => {
      const target = `${resolveWebOriginUrl()}/web/`;
      return new ResponseCtor('', {
        status: 302,
        contentType: 'text/plain',
        headers: { Location: target }
      });
    });
  }

  app.api(
    '/api/harnesses',
    () => ({
      ok: true,
      data: analyticsEngine.getHarnessDescriptors()
    }),
    'GET'
  );

  app.api(
    '/api/analytics/requests',
    (data?: Record<string, unknown>) => {
      try {
        const force = data?.force === true || data?.force === '1' || data?.force === 'true';
        const params = parseRequestsQueryParams(data);
        return { ok: true, data: analyticsEngine.queryRequests(params, force) };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'GET'
  );

  app.api(
    '/api/analytics/request',
    (data?: Record<string, unknown>) => {
      try {
        const convId = typeof data?.conversationId === 'string' ? data.conversationId.trim() : '';
        const genSeq = Number(data?.genSeq);
        if (!convId || !Number.isInteger(genSeq) || genSeq < 0) {
          return new ResponseCtor(
            JSON.stringify({ ok: false, error: 'Valid conversationId and genSeq are required.' }),
            { contentType: 'application/json', status: 400 }
          );
        }
        const force = data?.force === true || data?.force === '1' || data?.force === 'true';
        const detail = analyticsEngine.getRequestDetail(convId, genSeq, force);
        if (!detail) {
          return new ResponseCtor(
            JSON.stringify({ ok: false, error: 'Request not found.' }),
            { contentType: 'application/json', status: 404 }
          );
        }
        return { ok: true, data: detail };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'GET'
  );

  app.api(
    '/api/analytics/sessions',
    (data?: Record<string, unknown>) => {
      try {
        const force = data?.force === true || data?.force === '1' || data?.force === 'true';
        const rawSource = parseOptionalStr(data?.source);
        const result = analyticsEngine.querySessions(
          {
            search: parseOptionalStr(data?.search),
            projectKey: parseOptionalStr(data?.projectKey),
            source: rawSource && rawSource !== 'all' ? rawSource : undefined,
            includeSubagents:
              data?.includeSubagents === true ||
              data?.includeSubagents === '1' ||
              data?.includeSubagents === 'true',
            page: parseOptionalInt(data?.page),
            pageSize: parseOptionalInt(data?.pageSize)
          },
          force
        );
        return { ok: true, data: result };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'GET'
  );

  app.api(
    '/api/web/info',
    () => {
      const webOrigin = resolveWebOriginUrl();
      const offlineIndexPath = path.join(cacheDir, 'web', 'index.html');
      return {
        ok: true,
        data: {
          webUrl: `${webOrigin}/web/`,
          offlineIndexPath,
          offlineFileUrl: pathToFileURL(offlineIndexPath).href,
          snapshotManifest: readOfflineManifestSafe(cacheDir)
        }
      };
    },
    'GET'
  );

  app.api(
    '/api/web/export-offline',
    (data?: Record<string, unknown>) => {
      try {
        const rawMax = parseOptionalInt(data?.maxRequests);
        const maxRequests =
          rawMax !== undefined ? Math.min(100_000, Math.max(500, rawMax)) : undefined;
        const result = materializeWebOfflineBundle({
          cacheDir,
          analyticsEngine,
          accountTracker,
          maxRequests
        });
        return { ok: true, data: result };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'POST'
  );

  app.api(
    '/api/quota/live',
    () => ({
      ok: true,
      data: analyticsEngine.getQuotaTracker().getLiveQuotaSources()
    }),
    'GET'
  );

  let ingestEvalTimer: ReturnType<typeof setTimeout> | null = null;
  let ingestCatchupTimer: ReturnType<typeof setTimeout> | null = null;

  app.api(
    '/api/quota/ingest',
    (data?: Record<string, unknown>) => {
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return new ResponseCtor(
          JSON.stringify({ ok: false, error: 'Invalid quota ingest payload.' }),
          { contentType: 'application/json', status: 400 }
        );
      }

      const payload = data as unknown as QuotaIngestPayload;
      const quotaTracker = analyticsEngine.getQuotaTracker();
      const result = quotaTracker.ingestQuotaSnapshot(payload);
      if (!result.accepted || !result.email) {
        return new ResponseCtor(
          JSON.stringify({ ok: false, error: 'Invalid or incomplete quota ingest payload.' }),
          { contentType: 'application/json', status: 400 }
        );
      }

      if (result.changed) {
        accountTracker.reconcileActiveAccount(result.email, result.source);
        analyticsEngine.invalidateOverviewCache();
        if (ingestEvalTimer) {
          clearTimeout(ingestEvalTimer);
        }
        const ingestedEmail = result.email;
        ingestEvalTimer = setTimeout(() => {
          ingestEvalTimer = null;
          try {
            analyticsEngine.getGlobalOverview(false);
            if (quotaTracker.hasPendingDrain(ingestedEmail) && !ingestCatchupTimer) {
              ingestCatchupTimer = setTimeout(() => {
                ingestCatchupTimer = null;
                try {
                  analyticsEngine.invalidateOverviewCache();
                  analyticsEngine.getGlobalOverview(false);
                } catch {}
              }, 1500);
              ingestCatchupTimer.unref?.();
            }
          } catch {}
        }, 120);
        ingestEvalTimer.unref?.();
      }

      return { ok: true, data: result };
    },
    'POST'
  );

  app.api(
    '/api/web/open',
    async () => {
      try {
        const readyOrigin = ensureWebServerReady ? await ensureWebServerReady() : null;
        const targetUrl = `${readyOrigin || resolveWebOriginUrl()}/web/`;
        await openUrlInSystemBrowser(targetUrl);
        return { ok: true, url: targetUrl };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'POST'
  );

  const bridgeService = new SessionBridgeService({
    adapters: analyticsEngine.getRegistry().listAdapters()
  });
  const messengerService = new SessionMessengerService({ bridge: bridgeService });
  const mcpServer = new AuraMcpServer({ bridge: bridgeService, messenger: messengerService });

  app.api(
    '/api/bridge/sessions',
    (data?: Record<string, unknown>) => {
      try {
        const sessions = bridgeService.listSessions({
          harness: parseOptionalStr(data?.harness),
          project: parseOptionalStr(data?.project),
          days: parseOptionalInt(data?.days),
          limit: parseOptionalInt(data?.limit),
          includeSubagents:
            data?.includeSubagents === true ||
            data?.includeSubagents === '1' ||
            data?.includeSubagents === 'true'
        });
        return { ok: true, data: { count: sessions.length, sessions } };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'GET'
  );

  app.api(
    '/api/bridge/search',
    (data?: Record<string, unknown>) => {
      try {
        const query = parseOptionalStr(data?.query) || parseOptionalStr(data?.q) || '';
        if (!query) {
          return { ok: false, error: 'Missing query parameter' };
        }
        const hits = bridgeService.searchSessions({
          query,
          harness: parseOptionalStr(data?.harness),
          project: parseOptionalStr(data?.project),
          limit: parseOptionalInt(data?.limit)
        });
        return { ok: true, data: { query, count: hits.length, matches: hits } };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'GET'
  );

  app.api(
    '/api/bridge/session',
    (data?: Record<string, unknown>) => {
      try {
        const sessionId = parseOptionalStr(data?.sessionId) || parseOptionalStr(data?.id) || '';
        if (!sessionId) {
          return { ok: false, error: 'Missing sessionId parameter' };
        }
        const rawDetail = parseOptionalStr(data?.detail);
        const detail =
          rawDetail === 'turns' || rawDetail === 'full_turn' ? rawDetail : 'compact';
        const result = bridgeService.readSession({
          sessionId,
          harness: parseOptionalStr(data?.harness),
          detail,
          startTurn: parseOptionalInt(data?.startTurn),
          endTurn: parseOptionalInt(data?.endTurn),
          turn: parseOptionalInt(data?.turn)
        });
        if (!result) {
          return new ResponseCtor(JSON.stringify({ ok: false, error: 'Session not found' }), {
            contentType: 'application/json',
            status: 404
          });
        }
        return { ok: true, data: result };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'GET'
  );

  app.api(
    '/api/bridge/send',
    async (data?: Record<string, unknown>) => {
      try {
        const prompt = parseOptionalStr(data?.prompt) || '';
        if (!prompt) {
          return { ok: false, error: 'Missing prompt parameter' };
        }
        const snap = await messengerService.send({
          harness: parseOptionalStr(data?.harness),
          prompt,
          sessionId: parseOptionalStr(data?.sessionId) || parseOptionalStr(data?.session_id),
          cwd: parseOptionalStr(data?.cwd),
          permissionMode:
            parseOptionalStr(data?.permissionMode) || parseOptionalStr(data?.permission_mode),
          model: parseOptionalStr(data?.model),
          waitSec: parseOptionalInt(data?.waitSec) ?? parseOptionalInt(data?.wait_sec),
          force: data?.force === true || data?.force === 'true' || data?.force === '1'
        });
        return { ok: snap.status !== 'error', data: snap, ...(snap.error ? { error: snap.error } : {}) };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'POST'
  );

  app.api(
    '/api/bridge/task',
    async (data?: Record<string, unknown>) => {
      try {
        const taskId = parseOptionalStr(data?.taskId) || parseOptionalStr(data?.task_id) || '';
        if (!taskId) {
          return { ok: false, error: 'Missing taskId parameter' };
        }
        const waitSec = parseOptionalInt(data?.waitSec) ?? parseOptionalInt(data?.wait_sec);
        const snap = await messengerService.getTask(taskId, waitSec);
        if (!snap) {
          return new ResponseCtor(JSON.stringify({ ok: false, error: 'Task not found' }), {
            contentType: 'application/json',
            status: 404
          });
        }
        return { ok: true, data: snap };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'GET'
  );

  app.api(
    '/mcp',
    async (data?: Record<string, unknown>) => {
      const reply = await mcpServer.handleMessage(data);
      if (!reply) {
        return new ResponseCtor('', {
          contentType: 'application/json',
          status: 202
        });
      }
      return reply;
    },
    'POST'
  );
}
