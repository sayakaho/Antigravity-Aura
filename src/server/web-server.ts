import { createServer, type Server } from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { ClaudeCodeHarnessAdapter } from '../harness/adapters/claude-code';
import type { HarnessAdapter } from '../harness/types';
import { toPanelConfigDTO } from '../shared/config-schema';
import { ModelPricingRegistry } from '../shared/pricing';
import { resolveAnalyticsSessionId } from '../shared/session';
import { AccountTracker } from './account-tracker';
import { enrichAccountsWithQuota } from './account-quota';
import { AccountVault } from './account-vault';
import { GlobalAnalyticsEngine } from './analytics-engine';
import { getBundleSnapshot, loadAndNormalizeDiskConfig } from './config-bundle';
import {
  ANTIGRAVITY_CLI_DATA_DIR,
  ANTIGRAVITY_DATA_DIR,
  AURA_CACHE_DIR,
  AURA_CONFIG_DIR,
  CLAUDE_CODE_DATA_DIR,
  initDataDirectory,
  RUNTIME_CLIENT_SOURCE
} from './paths';
import { QuotaTracker } from './quota-tracker';
import {
  materializeWebOfflineBundle,
  openDirectoryInFileManager,
  readWebLogoAsset,
  registerWebAndRequestRoutes,
  type WebRouteAppLike
} from './web-routes';

export const DEFAULT_AURA_WEB_PORT = 51980;
export const DEFAULT_AURA_WEB_HOST = '127.0.0.1';

const staticGzipCache = new Map<string, Buffer>();

function getCachedGzip(etag: string | undefined, buf: Buffer): Buffer {
  if (!etag) return zlib.gzipSync(buf);
  const cached = staticGzipCache.get(etag);
  if (cached) return cached;
  const gz = zlib.gzipSync(buf);
  if (staticGzipCache.size >= 16) {
    const oldest = staticGzipCache.keys().next().value;
    if (oldest !== undefined) staticGzipCache.delete(oldest);
  }
  staticGzipCache.set(etag, gz);
  return gz;
}

export class StandaloneResponse {
  body: string | Uint8Array;
  contentType: string;
  status: number;
  headers?: Record<string, string>;

  constructor(
    body: string | Uint8Array,
    opts?: { contentType?: string; status?: number; headers?: Record<string, string> }
  ) {
    this.body = body;
    this.contentType = opts?.contentType || 'text/plain';
    this.status = opts?.status || 200;
    this.headers = opts?.headers;
  }
}

export function resolveAuraWebPort(explicitPort?: number): number {
  if (explicitPort && Number.isInteger(explicitPort) && explicitPort > 0) {
    return explicitPort;
  }
  const raw =
    process.env.AURA_WEB_PORT ||
    process.env.ANTIGRAVITY_SIDECAR_WEB_PORT ||
    String(DEFAULT_AURA_WEB_PORT);
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_AURA_WEB_PORT;
}

export interface StandaloneWebServerOptions {
  port?: number;
  host?: string;
  watch?: boolean;
  extraAdapters?: HarnessAdapter[];
}

export interface StandaloneWebServerHandle {
  port: number;
  host: string;
  url: string;
  server: Server;
  analyticsEngine: GlobalAnalyticsEngine;
  close: () => Promise<void>;
}

export async function startStandaloneWebServer(
  options: StandaloneWebServerOptions = {}
): Promise<StandaloneWebServerHandle> {
  const port = resolveAuraWebPort(options.port);
  const host = options.host || DEFAULT_AURA_WEB_HOST;
  const webBaseUrl = `http://${host}:${port}`;

  initDataDirectory();
  ModelPricingRegistry.getInstance(AURA_CACHE_DIR);

  const cliLogPath = path.join(ANTIGRAVITY_CLI_DATA_DIR, 'cli.log');
  const accountVault = new AccountVault({
    storageDir: AURA_CONFIG_DIR,
    cliLogPath,
    runtimeSource: RUNTIME_CLIENT_SOURCE
  });
  const accountTracker = new AccountTracker({
    storageDir: AURA_CONFIG_DIR,
    cliLogPath,
    defaultSource: RUNTIME_CLIENT_SOURCE,
    resolveAuthoritativeAccount: (source = RUNTIME_CLIENT_SOURCE) =>
      accountVault.getActiveAccountEmail(source)
  });
  const quotaTracker = new QuotaTracker({
    storageDir: AURA_CONFIG_DIR,
    disableLocalLsFetch: !process.env.ANTIGRAVITY_LS_ADDRESS
  });
  const analyticsEngine = new GlobalAnalyticsEngine(
    ANTIGRAVITY_DATA_DIR,
    accountTracker,
    quotaTracker,
    {
      cliBaseDir: ANTIGRAVITY_CLI_DATA_DIR,
      cacheDir: AURA_CACHE_DIR,
      extraAdapters: [
        new ClaudeCodeHarnessAdapter({
          baseDir: CLAUDE_CODE_DATA_DIR,
          cacheDir: AURA_CACHE_DIR
        }),
        ...(options.extraAdapters || [])
      ]
    }
  );
  if (options.watch !== false) {
    analyticsEngine.startWatching();
  }

  const getHandlers = new Map<string, (data?: Record<string, unknown>) => unknown>();
  const postHandlers = new Map<string, (data?: Record<string, unknown>) => unknown>();

  const standaloneApp: WebRouteAppLike = {
    page(route, handler) {
      getHandlers.set(route, () => handler());
    },
    api(route, handler, method = 'POST') {
      const upper = method.toUpperCase();
      if (upper === 'GET') {
        getHandlers.set(route, handler);
      } else if (upper === 'POST') {
        postHandlers.set(route, handler);
      }
    }
  };

  getHandlers.set('/', () =>
    new StandaloneResponse('', {
      status: 302,
      contentType: 'text/plain',
      headers: { Location: '/web/' }
    })
  );

  getHandlers.set('/favicon.ico', () => {
    const logo = readWebLogoAsset();
    if (!logo) {
      return new StandaloneResponse(new Uint8Array(), { contentType: 'image/webp', status: 404 });
    }
    return new StandaloneResponse(logo.bytes, {
      contentType: 'image/webp',
      headers: {
        'Cache-Control': 'public, max-age=86400',
        ETag: logo.etag
      }
    });
  });

  getHandlers.set('/api/status', () => {
    const snap = getBundleSnapshot();
    return {
      connected: false,
      standalone: true,
      targetCount: 0,
      cdpPort: null,
      patchVersion: snap.patchVersion,
      cssLength: snap.cssBytes,
      preset: snap.config.presets.light,
      modules: snap.modules,
      metrics: null,
      activeCascadeId: '',
      analyticsRevision: analyticsEngine.getRevision(),
      harnesses: analyticsEngine.getHarnessDescriptors()
    };
  });

  getHandlers.set('/api/config', () => ({
    ok: true,
    readOnly: true,
    config: toPanelConfigDTO(loadAndNormalizeDiskConfig())
  }));

  getHandlers.set('/api/analytics/overview', (data) => {
    const force = data?.force === true || data?.force === '1' || data?.force === 'true';
    const rawSource = typeof data?.source === 'string' ? data.source.trim() : '';
    const source = rawSource && rawSource !== 'all' ? rawSource : undefined;
    return { ok: true, data: analyticsEngine.getGlobalOverview(force, source) };
  });

  getHandlers.set('/api/analytics/session', (data) => {
    const rawId = resolveAnalyticsSessionId(data, '');
    if (!rawId) return { ok: false, error: 'No session id specified' };
    const force = data?.force === true || data?.force === '1' || data?.force === 'true';
    const sessionData = analyticsEngine.getSessionDetails(rawId, force);
    if (!sessionData) return { ok: false, error: 'No metrics found for this session' };
    return { ok: true, data: sessionData };
  });

  getHandlers.set('/api/analytics/accounts', () => ({
    ok: true,
    data: {
      currentAccount: accountTracker.getCurrentAccount(),
      activeAccounts: accountTracker.getActiveAccounts(),
      timeline: accountTracker.getTimeline(),
      timelines: accountTracker.getTimelines()
    }
  }));

  getHandlers.set('/api/accounts/vault', () => ({
    ok: true,
    data: enrichAccountsWithQuota(accountVault.listAccounts(), analyticsEngine)
  }));

  getHandlers.set('/api/pricing', async (data) => {
    const force = data?.force === true || data?.force === '1' || data?.force === 'true';
    const registry = ModelPricingRegistry.getInstance();
    if (force) {
      await Promise.allSettled([
        ...(process.env.ANTIGRAVITY_LS_ADDRESS ? [registry.fetchAvailableModels()] : []),
        registry.fetchOnlinePricing(true)
      ]);
    } else {
      if (process.env.ANTIGRAVITY_LS_ADDRESS) {
        void registry.fetchAvailableModels();
      }
      void registry.fetchOnlinePricing(false);
    }
    const overview = analyticsEngine.getGlobalOverview(false);
    const extraKeys = (overview.modelDistribution || []).flatMap((m) => [m.modelId, m.modelName]);
    return { ok: true, data: registry.exportSnapshot(extraKeys) };
  });

  postHandlers.set('/api/open-directory', async (data) => {
    const targetPath = typeof data?.path === 'string' ? data.path.trim() : '';
    if (!targetPath) {
      return new StandaloneResponse(JSON.stringify({ ok: false, error: 'Missing directory path' }), {
        contentType: 'application/json',
        status: 400
      });
    }
    try {
      const openedPath = await openDirectoryInFileManager(targetPath);
      return { ok: true, path: openedPath };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes('does not exist') || msg.includes('not a directory') ? 404 : 500;
      return new StandaloneResponse(JSON.stringify({ ok: false, error: msg }), {
        contentType: 'application/json',
        status
      });
    }
  });

  registerWebAndRequestRoutes(standaloneApp, {
    analyticsEngine,
    accountTracker,
    cacheDir: AURA_CACHE_DIR,
    ResponseCtor: StandaloneResponse,
    getPort: () => port,
    getWebBaseUrl: () => webBaseUrl,
    serveStaticWeb: true
  });

  const server = createServer((req, res) => {
    const corsHeaders: Record<string, string> = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    };

    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }

    const url = new URL(req.url || '/', webBaseUrl);
    const map = req.method === 'POST' ? postHandlers : req.method === 'GET' ? getHandlers : null;
    const handler = map?.get(url.pathname);
    if (!handler) {
      res.writeHead(404, { 'Content-Type': 'application/json', ...corsHeaders });
      res.end(JSON.stringify({ ok: false, error: 'Not found' }));
      return;
    }

    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', async () => {
      try {
        const data: Record<string, unknown> = {};
        for (const [k, v] of url.searchParams.entries()) {
          data[k] = v;
        }
        if (body) {
          Object.assign(data, JSON.parse(body));
        }
        const acceptEncoding = String(req.headers['accept-encoding'] || '');
        const supportsGzip = /\bgzip\b/i.test(acceptEncoding);
        const sendPayload = (
          status: number,
          headers: Record<string, string>,
          payload: string | Uint8Array,
          contentType: string
        ) => {
          const buf = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : Buffer.from(payload);
          const compressible =
            supportsGzip &&
            buf.byteLength >= 2048 &&
            /^(?:text\/|application\/(?:javascript|json))/i.test(contentType);
          if (compressible) {
            const gz = getCachedGzip(headers.ETag || headers.etag, buf);
            res.writeHead(status, {
              ...corsHeaders,
              'Content-Type': contentType,
              ...headers,
              'Content-Encoding': 'gzip',
              Vary: 'Accept-Encoding'
            });
            res.end(gz);
            return;
          }
          res.writeHead(status, {
            ...corsHeaders,
            'Content-Type': contentType,
            ...headers
          });
          res.end(buf);
        };

        const result = await handler(data);
        if (result instanceof StandaloneResponse) {
          const respHeaders = result.headers || {};
          const etag = respHeaders.ETag || respHeaders.etag;
          const ifNoneMatch = req.headers['if-none-match'];
          const stripWeak = (t: string) => t.trim().replace(/^W\//i, '');
          if (
            etag &&
            typeof ifNoneMatch === 'string' &&
            ifNoneMatch.split(',').some((t) => stripWeak(t) === stripWeak(etag))
          ) {
            res.writeHead(304, {
              ...corsHeaders,
              ...respHeaders
            });
            res.end();
            return;
          }
          sendPayload(result.status, respHeaders, result.body, result.contentType);
          return;
        }
        sendPayload(200, {}, JSON.stringify(result), 'application/json; charset=utf-8');
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json', ...corsHeaders });
        res.end(
          JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) })
        );
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const webUrl = `${webBaseUrl}/web/`;
  console.log(`[Aura Web Server] Listening on ${webUrl}`);
  let closed = false;
  let warmupImmediate: ReturnType<typeof setImmediate> | null = null;
  const warmupTimer =
    process.env.AURA_DISABLE_OFFLINE_WARMUP === '1'
      ? null
      : setTimeout(() => {
          warmupImmediate = setImmediate(() => {
            warmupImmediate = null;
            if (closed) return;
            try {
              const info = materializeWebOfflineBundle({
                cacheDir: AURA_CACHE_DIR,
                analyticsEngine,
                accountTracker
              });
              console.log(`[Aura Web Server] Offline snapshot synced: ${info.offlineIndexPath}`);
            } catch (err) {
              console.warn('[Aura Web Server] Failed to sync offline snapshot:', err);
            }
          });
        }, 5_000);
  warmupTimer?.unref?.();

  return {
    port,
    host,
    url: webUrl,
    server,
    analyticsEngine,
    close: () =>
      new Promise<void>((resolve) => {
        closed = true;
        if (warmupTimer) clearTimeout(warmupTimer);
        if (warmupImmediate) clearImmediate(warmupImmediate);
        analyticsEngine.dispose();
        server.close(() => resolve());
      })
  };
}
