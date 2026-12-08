import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { ModelPricingRegistry } from '../shared/pricing';
import type {
  HarnessId,
  OfflineSnapshotManifest,
  QuotaIngestPayload,
  RequestSortBy,
  RequestSortDir,
  RequestsQueryParams
} from '../types';
import type { AccountTracker } from './account-tracker';
import type { GlobalAnalyticsEngine } from './analytics-engine';
import { AuraMcpServer } from './mcp-server';
import { ASSETS_DIR, EMBEDDED_ASSETS, HERE, readTextSafe } from './paths';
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

const VALID_SORT_BY = new Set<RequestSortBy>([
  'ts',
  'tot_dur',
  'ttft_sec',
  'cost_usd',
  'ctx_pct',
  'tps',
  'in_tok',
  'out_tok'
]);

const VALID_CACHE_TIERS = new Set(['neutral', 'healthy', 'degraded', 'break', 'issues']);

function parseOptionalInt(val: unknown): number | undefined {
  if (val === undefined || val === null || val === '') return undefined;
  const n = Number(val);
  return Number.isFinite(n) ? Math.floor(n) : undefined;
}

function parseOptionalFloat(val: unknown): number | undefined {
  if (val === undefined || val === null || val === '') return undefined;
  const n = Number(val);
  return Number.isFinite(n) ? n : undefined;
}

function parseOptionalStr(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function parseRequestsQueryParams(data?: Record<string, unknown>): RequestsQueryParams {
  const rawSortBy = parseOptionalStr(data?.sortBy) as RequestSortBy | undefined;
  const sortBy = rawSortBy && VALID_SORT_BY.has(rawSortBy) ? rawSortBy : 'ts';
  const rawSortDir = parseOptionalStr(data?.sortDir)?.toLowerCase();
  const sortDir: RequestSortDir = rawSortDir === 'asc' ? 'asc' : 'desc';
  const rawSource = parseOptionalStr(data?.source);
  const source: HarnessId | undefined =
    rawSource && rawSource !== 'all' ? rawSource : undefined;
  const rawCacheTier = parseOptionalStr(data?.cacheTier);
  const cacheTier =
    rawCacheTier && VALID_CACHE_TIERS.has(rawCacheTier)
      ? (rawCacheTier as RequestsQueryParams['cacheTier'])
      : undefined;

  return {
    startTs: parseOptionalInt(data?.startTs),
    endTs: parseOptionalInt(data?.endTs),
    modelId: parseOptionalStr(data?.modelId),
    account: parseOptionalStr(data?.account),
    projectKey: parseOptionalStr(data?.projectKey),
    conversationId: parseOptionalStr(data?.conversationId),
    source,
    cacheTier,
    minTtft: parseOptionalFloat(data?.minTtft),
    minTotDur: parseOptionalFloat(data?.minTotDur),
    search: parseOptionalStr(data?.search),
    sortBy,
    sortDir,
    cursor: parseOptionalStr(data?.cursor),
    page: parseOptionalInt(data?.page),
    pageSize: parseOptionalInt(data?.pageSize)
  };
}

const webAssetEtagCache = new Map<string, { len: number; head: string; tail: string; etag: string }>();

function getWebAssetEtag(key: string, content: string | Uint8Array): string {
  const len = content.length;
  const head = typeof content === 'string' ? content.slice(0, 64) : Buffer.from(content.subarray(0, 64)).toString('hex');
  const tail =
    typeof content === 'string'
      ? content.slice(Math.max(0, len - 64))
      : Buffer.from(content.subarray(Math.max(0, len - 64))).toString('hex');
  const cached = webAssetEtagCache.get(key);
  if (cached && cached.len === len && cached.head === head && cached.tail === tail) {
    return cached.etag;
  }
  const digest = crypto.createHash('sha1').update(content).digest('base64url').slice(0, 16);
  const etag = `"${digest}"`;
  webAssetEtagCache.set(key, { len, head, tail, etag });
  return etag;
}

export function readWebAssetText(assetName: 'index.html' | 'web.js' | 'web.css'): string {
  if (EMBEDDED_ASSETS) {
    if (assetName === 'index.html' && EMBEDDED_ASSETS.webHtml) return EMBEDDED_ASSETS.webHtml;
    if (assetName === 'web.js' && EMBEDDED_ASSETS.webJs) return EMBEDDED_ASSETS.webJs;
    if (assetName === 'web.css' && EMBEDDED_ASSETS.webCss) return EMBEDDED_ASSETS.webCss;
  }
  const candidates = [
    path.join(HERE, 'web', assetName),
    path.join(HERE, 'web-server', 'web', assetName),
    path.resolve(HERE, '../../../server/web', assetName),
    path.resolve(HERE, '../../dist/server/web', assetName),
    path.resolve(HERE, '../web', assetName)
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return readTextSafe(p, '');
    }
  }
  return '';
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

export async function openUrlInSystemBrowser(targetUrl: string): Promise<void> {
  const cmd =
    process.platform === 'darwin'
      ? 'open'
      : process.platform === 'win32'
        ? 'rundll32'
        : 'xdg-open';
  const args =
    process.platform === 'win32' ? ['url.dll,FileProtocolHandler', targetUrl] : [targetUrl];

  await new Promise<void>((resolve, reject) => {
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

export async function openDirectoryInFileManager(rawPath: string): Promise<string> {
  const resolved = path.resolve(rawPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Directory does not exist: ${resolved}`);
  }
  const st = fs.statSync(resolved);
  if (!st.isDirectory()) {
    throw new Error(`Path is not a directory: ${resolved}`);
  }

  const cmd =
    process.platform === 'darwin'
      ? 'open'
      : process.platform === 'win32'
        ? 'explorer'
        : 'xdg-open';

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const child = spawn(cmd, [resolved], {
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

  return resolved;
}

const execFileAsync = promisify(execFile);
const SAFE_GIT_BRANCH_RE = /^(?![-/])[A-Za-z0-9._/@+-]{1,256}$/;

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

  await new Promise<void>((resolve, reject) => {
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
      const html = readWebAssetText('index.html');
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
          ETag: getWebAssetEtag('index.html', html)
        }
      });
    });

    app.api(
      '/web/web.js',
      () => {
        const js = readWebAssetText('web.js');
        return new ResponseCtor(js, {
          contentType: 'application/javascript; charset=utf-8',
          headers: {
            'Cache-Control': 'no-cache',
            ETag: getWebAssetEtag('web.js', js)
          }
        });
      },
      'GET'
    );

    app.api(
      '/web/web.css',
      () => {
        const css = readWebAssetText('web.css');
        return new ResponseCtor(css, {
          contentType: 'text/css; charset=utf-8',
          headers: {
            'Cache-Control': 'no-cache',
            ETag: getWebAssetEtag('web.css', css)
          }
        });
      },
      'GET'
    );

    app.api(
      '/web/logo.webp',
      () => {
        const logoPath = resolveWebLogoPath();
        if (!logoPath) {
          return new ResponseCtor(new Uint8Array(), { contentType: 'image/webp', status: 404 });
        }
        const bytes = fs.readFileSync(logoPath);
        return new ResponseCtor(bytes, {
          contentType: 'image/webp',
          headers: {
            'Cache-Control': 'public, max-age=86400',
            ETag: getWebAssetEtag('logo.webp', bytes)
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
