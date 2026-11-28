/**
 * Standalone headless HTTP server for Aura Web Console when Antigravity IDE is closed.
 * Reuses the exact same GlobalAnalyticsEngine & RequestIndexStore without sidecar_sdk.
 */

import { createServer } from 'node:http';
import path from 'node:path';
import { toPanelConfigDTO } from '../shared/config-schema';
import { ModelPricingRegistry } from '../shared/pricing';
import { resolveAnalyticsSessionId } from '../shared/session';
import { AccountTracker } from './account-tracker';
import { AccountVault } from './account-vault';
import { GlobalAnalyticsEngine } from './analytics-engine';
import { getBundleSnapshot, loadAndNormalizeDiskConfig } from './config-bundle';
import {
  ANTIGRAVITY_CLI_DATA_DIR,
  ANTIGRAVITY_DATA_DIR,
  initDataDirectory,
  RUNTIME_CLIENT_SOURCE,
  SHARED_ACCOUNT_STORAGE_DIR,
  USER_DIR
} from './paths';
import {
  materializeWebOfflineBundle,
  registerWebAndRequestRoutes,
  type WebRouteAppLike
} from './web-routes';

class StandaloneResponse {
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

const port = Number(process.env.AURA_WEB_PORT || process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || 51980);

initDataDirectory();

const cliLogPath = path.join(ANTIGRAVITY_CLI_DATA_DIR, 'cli.log');
const accountVault = new AccountVault({
  storageDir: SHARED_ACCOUNT_STORAGE_DIR,
  cliLogPath,
  runtimeSource: RUNTIME_CLIENT_SOURCE
});
const accountTracker = new AccountTracker({
  storageDir: SHARED_ACCOUNT_STORAGE_DIR,
  cliLogPath,
  defaultSource: RUNTIME_CLIENT_SOURCE,
  resolveAuthoritativeAccount: (source = RUNTIME_CLIENT_SOURCE) =>
    accountVault.getActiveAccountEmail(source)
});
const analyticsEngine = new GlobalAnalyticsEngine(ANTIGRAVITY_DATA_DIR, accountTracker, undefined, {
  cliBaseDir: ANTIGRAVITY_CLI_DATA_DIR
});
analyticsEngine.startWatching();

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
    analyticsRevision: analyticsEngine.getRevision()
  };
});

getHandlers.set('/api/config', () => ({
  ok: true,
  readOnly: true,
  config: toPanelConfigDTO(loadAndNormalizeDiskConfig())
}));

getHandlers.set('/api/analytics/overview', (data) => {
  const force = data?.force === true || data?.force === '1' || data?.force === 'true';
  return { ok: true, data: analyticsEngine.getGlobalOverview(force) };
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
  data: accountVault.listAccounts()
}));

getHandlers.set('/api/pricing', async (data) => {
  const force = data?.force === true || data?.force === '1' || data?.force === 'true';
  const registry = ModelPricingRegistry.getInstance();
  await Promise.allSettled([registry.fetchAvailableModels(), registry.fetchOnlinePricing(force)]);
  const overview = analyticsEngine.getGlobalOverview(false);
  const extraKeys = (overview.modelDistribution || []).flatMap((m) => [m.modelId, m.modelName]);
  return { ok: true, data: registry.exportSnapshot(extraKeys) };
});

registerWebAndRequestRoutes(standaloneApp, {
  analyticsEngine,
  accountTracker,
  userDir: USER_DIR,
  ResponseCtor: StandaloneResponse,
  getPort: () => port
});

const server = createServer((req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
  const map = req.method === 'POST' ? postHandlers : req.method === 'GET' ? getHandlers : null;
  const handler = map?.get(url.pathname);
  if (!handler) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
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
      const result = await handler(data);
      if (result instanceof StandaloneResponse) {
        res.writeHead(result.status, {
          'Content-Type': result.contentType,
          ...result.headers
        });
        res.end(typeof result.body === 'string' ? result.body : Buffer.from(result.body));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
  });
});

server.listen(port, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${port}/web/`;
  console.log(`[Aura Web Standalone] Listening on ${url}`);
  try {
    const info = materializeWebOfflineBundle({
      userDir: USER_DIR,
      analyticsEngine,
      accountTracker
    });
    console.log(`[Aura Web Standalone] Offline snapshot synced: ${info.offlineIndexPath}`);
  } catch (err) {
    console.warn('[Aura Web Standalone] Failed to sync offline snapshot:', err);
  }
});

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(sig, () => {
    analyticsEngine.dispose();
    server.close(() => process.exit(0));
  });
}
