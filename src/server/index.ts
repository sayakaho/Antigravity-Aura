import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { toPanelConfigDTO } from '../shared/config-schema';
import { ModelPricingRegistry } from '../shared/pricing';
import { resolveAnalyticsSessionId } from '../shared/session';
import type { AccountSwitchTarget, SidecarStatusResponse } from '../types';
import { GlobalAnalyticsEngine } from './analytics-engine';
import { ClaudeCodeHarnessAdapter } from '../harness/adapters/claude-code';
import { AccountTracker } from './account-tracker';
import { enrichAccountsWithQuota } from './account-quota';
import { AccountVault } from './account-vault';
import { ensureCliStatuslineBridge, sanitizeCoreServerEnv } from './cli-bridge';
import { restartLanguageServer } from './language-server';
import { CdpManager } from './cdp-client';
import { ensureHostCdpReady, type HostHealResult } from './host-healer';
import { QuotaTracker } from './quota-tracker';
import { SessionBridgeService } from './session-bridge';
import { SessionMessengerService } from './session-messenger';
import {
  getActiveConfig,
  getBundleSnapshot,
  getSystemFonts,
  loadAndNormalizeDiskConfig,
  rebuildBundleIfNeeded,
  saveConfigPatch
} from './config-bundle';
import {
  ANTIGRAVITY_CLI_DATA_DIR,
  ANTIGRAVITY_DATA_DIR,
  ASSETS_DIR,
  AURA_CACHE_DIR,
  AURA_CONFIG_DIR,
  CLAUDE_CODE_DATA_DIR,
  EMBEDDED_ASSETS,
  getFileMtimeSig,
  HERE,
  initDataDirectory,
  readTextSafe,
  RUNTIME_CLIENT_SOURCE
} from './paths';
import {
  materializeWebOfflineBundle,
  openDirectoryInFileManager,
  openDirectoryInTerminal,
  openUrlInSystemBrowser,
  registerWebAndRequestRoutes,
  switchGitBranch
} from './web-routes';

const isRealSidecarRuntime = Boolean(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT);

// Defensive fallback for local debugging outside Antigravity host
if (!process.env.ANTIGRAVITY_SIDECAR_WEB_PORT) {
  process.env.ANTIGRAVITY_SIDECAR_WEB_PORT = '51980';
  process.env.ANTIGRAVITY_LS_ADDRESS = process.env.ANTIGRAVITY_LS_ADDRESS || 'localhost:5387';
  process.env.ANTIGRAVITY_CSRF_TOKEN = process.env.ANTIGRAVITY_CSRF_TOKEN || 'local-test';
}

interface SidecarSdkModule {
  SidecarApp: new () => {
    page: (route: string, handler: () => unknown) => void;
    api: (route: string, handler: (data?: any) => unknown, method?: string) => void;
    run: () => Promise<unknown>;
    close: () => Promise<void>;
  };
  Response: new (
    body: string | Uint8Array,
    opts?: { contentType?: string; status?: number; headers?: Record<string, string> }
  ) => unknown;
}

let sdk: SidecarSdkModule;
try {
  sdk = (await import('sidecar_sdk')) as SidecarSdkModule;
} catch {
  const sdkPath = path.join(
    os.homedir(),
    '.gemini',
    'antigravity',
    'lib',
    'node_modules',
    'sidecar_sdk',
    'index.mjs'
  );
  sdk = (await import(pathToFileURL(sdkPath).href)) as SidecarSdkModule;
}

const { SidecarApp, Response } = sdk;

let hostHealResult: HostHealResult = {
  mode: 'relaunch',
  status: 'skipped',
  success: true,
  healed: false,
  alreadyPatched: false,
  needsRestart: false,
  reason: 'pending-cdp-check'
};

initDataDirectory();
ModelPricingRegistry.getInstance(AURA_CACHE_DIR);
rebuildBundleIfNeeded(true);

const cliLogPath = path.join(ANTIGRAVITY_CLI_DATA_DIR, 'cli.log');

const accountVault = new AccountVault({
  storageDir: AURA_CONFIG_DIR,
  cliLogPath,
  runtimeSource: RUNTIME_CLIENT_SOURCE
});
let cdpManager!: CdpManager;
const accountTracker = new AccountTracker({
  storageDir: AURA_CONFIG_DIR,
  cliLogPath,
  defaultSource: RUNTIME_CLIENT_SOURCE,
  resolveAuthoritativeAccount: (source = RUNTIME_CLIENT_SOURCE) =>
    accountVault.getActiveAccountEmail(source),
  onAccountSwitch: () => {
    void cdpManager?.syncAccounts();
  }
});
const quotaTracker = new QuotaTracker({
  storageDir: AURA_CONFIG_DIR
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
      })
    ]
  }
);
analyticsEngine.startWatching();

let accountSwitchLock: Promise<unknown> = Promise.resolve();
let configUpdateLock: Promise<unknown> = Promise.resolve();

async function withConfigUpdateLock<T>(task: () => Promise<T> | T): Promise<T> {
  const prevLock = configUpdateLock;
  let releaseLock!: () => void;
  configUpdateLock = new Promise<void>((resolve) => {
    releaseLock = resolve;
  });
  await prevLock;
  try {
    return await task();
  } finally {
    releaseLock();
  }
}

async function executeAccountSwitch(
  email: string,
  opts?: { target?: AccountSwitchTarget; reloadWindow?: boolean; reloadDelayMs?: number }
): Promise<{
  success: boolean;
  email: string;
  target: AccountSwitchTarget;
  switchedTargets: Array<'app' | 'cli'>;
  failedTargets?: Array<{ target: 'app' | 'cli'; error: string }>;
  reloaded: boolean;
}> {
  const prevLock = accountSwitchLock;
  let releaseLock!: () => void;
  accountSwitchLock = new Promise<void>((resolve) => {
    releaseLock = resolve;
  });

  await prevLock;
  try {
    const target: AccountSwitchTarget = opts?.target || RUNTIME_CLIENT_SOURCE;
    const result = accountVault.switchAccount(email, target);
    const nowSec = Math.floor(Date.now() / 1000);
    for (const src of result.switchedTargets) {
      accountTracker.recordAccountSwitch(result.email, nowSec, src);
    }

    const switchedCurrentHost = result.switchedTargets.includes(RUNTIME_CLIENT_SOURCE);
    if (switchedCurrentHost) {
      analyticsEngine.getQuotaTracker().resetLiveCache();
    }
    await cdpManager?.syncAccounts();

    const shouldReload = switchedCurrentHost && opts?.reloadWindow !== false;
    if (shouldReload) {
      try {
        await restartLanguageServer();
      } catch (lsErr) {
        console.warn('[Sidecar Account] Failed to restart Language Server:', lsErr);
      }
      setTimeout(async () => {
        try {
          await cdpManager?.reloadHostWindow();
        } catch (reloadErr) {
          console.warn('[Sidecar Account] Failed to trigger host window reload:', reloadErr);
        }
        void Promise.allSettled([
          analyticsEngine.getQuotaTracker().fetchUserStatus(true),
          analyticsEngine.getQuotaTracker().fetchQuotaSummary(true)
        ]).then(() => {
          analyticsEngine.invalidateOverviewCache();
          void cdpManager?.syncAccounts();
        });
      }, opts?.reloadDelayMs ?? 300);
    }

    return { ...result, reloaded: shouldReload };
  } finally {
    releaseLock();
  }
}

const sidecarBridgeService = new SessionBridgeService({
  adapters: analyticsEngine.getRegistry().listAdapters()
});
const sidecarMessengerService = new SessionMessengerService({
  bridge: sidecarBridgeService
});

cdpManager = new CdpManager({
  accountVault,
  analyticsEngine,
  onAccountSwitchRequest: async (email, target) => {
    return executeAccountSwitch(email, { target, reloadWindow: true, reloadDelayMs: 50 });
  },
  onSessionDbChange: (cascadeId, sig) => {
    analyticsEngine.notifySessionSignature(cascadeId, sig);
  },
  onOpenWebConsole: async (opts) => {
    const readyOrigin = await ensureStandaloneWebServerReady();
    const baseOrigin = (readyOrigin || `http://127.0.0.1:${resolveFixedWebPort()}`).replace(/\/$/, '');
    const cid =
      typeof opts?.conversationId === 'string' && /^[0-9a-f-]{36}$/i.test(opts.conversationId)
        ? opts.conversationId
        : '';
    const tab =
      opts?.tab && ['overview', 'requests', 'sessions', 'preferences'].includes(opts.tab)
        ? opts.tab
        : cid
          ? 'sessions'
          : '';
    const query = cid ? `?conversationId=${encodeURIComponent(cid)}` : '';
    const hash = tab ? `#${tab}` : '';
    await openUrlInSystemBrowser(`${baseOrigin}/web/${query}${hash}`);
  },
  onBridgeAction: async (payload) => {
    const action = typeof payload.action === 'string' ? payload.action.trim() : '';
    if (action === 'sessions') {
      const query = typeof payload.query === 'string' ? payload.query.trim() : '';
      const limit =
        typeof payload.limit === 'number' && Number.isFinite(payload.limit)
          ? Math.min(30, Math.max(1, Math.floor(payload.limit)))
          : 20;
      if (query) {
        const hits = sidecarBridgeService.searchSessions({
          query,
          harness: 'claude-code',
          limit
        });
        return {
          sessions: hits.map((h) => ({
            sessionId: h.session.sessionId,
            title: h.session.title,
            projectName: h.session.projectName,
            projectPath: h.session.projectPath,
            updatedAt: h.session.updatedAt,
            updatedTs: h.session.updatedTs,
            turns: h.session.turns,
            snippet: h.hitTurns[0]?.snippet || ''
          }))
        };
      }
      const sessions = sidecarBridgeService.listSessions({
        harness: 'claude-code',
        limit
      });
      return {
        sessions: sessions.map((s) => ({
          sessionId: s.sessionId,
          title: s.title,
          projectName: s.projectName,
          projectPath: s.projectPath,
          updatedAt: s.updatedAt,
          updatedTs: s.updatedTs,
          turns: s.turns
        }))
      };
    }

    if (action === 'send') {
      const prompt = typeof payload.prompt === 'string' ? payload.prompt.trim() : '';
      if (!prompt) {
        throw new Error('Missing prompt');
      }
      return await sidecarMessengerService.send({
        harness: 'claude-code',
        prompt,
        sessionId: typeof payload.sessionId === 'string' ? payload.sessionId.trim() : undefined,
        cwd: typeof payload.cwd === 'string' ? payload.cwd.trim() : undefined,
        permissionMode:
          typeof payload.permissionMode === 'string' ? payload.permissionMode.trim() : undefined,
        model: typeof payload.model === 'string' ? payload.model.trim() : undefined,
        waitSec:
          typeof payload.waitSec === 'number' && Number.isFinite(payload.waitSec)
            ? payload.waitSec
            : 35,
        force: payload.force === true
      });
    }

    if (action === 'task') {
      const taskId = typeof payload.taskId === 'string' ? payload.taskId.trim() : '';
      if (!taskId) throw new Error('Missing taskId');
      return await sidecarMessengerService.getTask(taskId, 20);
    }

    if (action === 'save-titlebar-prefs') {
      const rawTitlebar = payload.titlebar;
      return await withConfigUpdateLock(async () => {
        const { nextConfig } = saveConfigPatch({ titlebar: rawTitlebar });
        await cdpManager.syncTitlebarPrefs(nextConfig.titlebar);
        return { titlebar: nextConfig.titlebar };
      });
    }

    if (action === 'open-directory') {
      const dirPath = typeof payload.path === 'string' ? payload.path.trim() : '';
      if (!dirPath) throw new Error('Missing path');
      await openDirectoryInFileManager(dirPath);
      return { opened: true };
    }

    if (action === 'open-in-terminal') {
      const dirPath = typeof payload.path === 'string' ? payload.path.trim() : '';
      if (!dirPath) throw new Error('Missing path');
      await openDirectoryInTerminal(dirPath);
      return { opened: true };
    }

    if (action === 'switch-git-branch') {
      const dirPath = typeof payload.path === 'string' ? payload.path.trim() : '';
      const branch = typeof payload.branch === 'string' ? payload.branch.trim() : '';
      if (!dirPath || !branch) throw new Error('Missing path or branch');
      const switched = await switchGitBranch(dirPath, branch);
      return { switched };
    }

    throw new Error(`Unsupported bridge action: ${action || 'unknown'}`);
  }
});
const app = new SidecarApp();

function readPanelAsset(filename: string, embeddedFallback?: string): string {
  const diskPath = path.join(HERE, filename);
  if (fs.existsSync(diskPath)) {
    return readTextSafe(diskPath, embeddedFallback ?? '');
  }
  return embeddedFallback ?? '';
}

app.page('/', () => readPanelAsset('index.html', EMBEDDED_ASSETS?.panelHtml));

app.api(
  '/app.js',
  () =>
    new Response(readPanelAsset('app.js', EMBEDDED_ASSETS?.panelJs), {
      contentType: 'application/javascript',
      headers: { 'Cache-Control': 'no-cache, no-store, must-revalidate' }
    }),
  'GET'
);

app.api(
  '/styles.css',
  () =>
    new Response(readPanelAsset('styles.css', EMBEDDED_ASSETS?.panelCss), {
      contentType: 'text/css',
      headers: { 'Cache-Control': 'no-cache, no-store, must-revalidate' }
    }),
  'GET'
);

app.api(
  '/logo.webp',
  () => {
    const logoPath = path.join(ASSETS_DIR, 'logo.webp');
    if (!fs.existsSync(logoPath)) {
      return new Response(new Uint8Array(), { contentType: 'image/webp', status: 404 });
    }
    return new Response(fs.readFileSync(logoPath), {
      contentType: 'image/webp'
    });
  },
  'GET'
);

function isForceRefreshQuery(data?: Record<string, unknown>): boolean {
  const raw = data?.force;
  return raw === true || raw === '1' || raw === 'true';
}

app.api(
  '/api/analytics/overview',
  (data?: Record<string, unknown>) => {
    try {
      const rawSource = typeof data?.source === 'string' ? data.source.trim() : '';
      const source = rawSource && rawSource !== 'all' ? rawSource : undefined;
      return {
        ok: true,
        data: analyticsEngine.getGlobalOverview(isForceRefreshQuery(data), source)
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
  'GET'
);

app.api(
  '/api/analytics/session',
  (data?: Record<string, unknown>) => {
    const rawId = resolveAnalyticsSessionId(data, cdpManager.getLastActiveCascadeId());
    if (!rawId) {
      return { ok: false, error: 'No active session detected' };
    }
    try {
      const sessionData = analyticsEngine.getSessionDetails(rawId, isForceRefreshQuery(data));
      if (!sessionData) {
        return { ok: false, error: 'No metrics found for this session' };
      }
      return { ok: true, data: sessionData };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
  'GET'
);

app.api(
  '/api/analytics/accounts',
  () => {
    return {
      ok: true,
      data: {
        currentAccount: accountTracker.getCurrentAccount(),
        activeAccounts: accountTracker.getActiveAccounts(),
        timeline: accountTracker.getTimeline(),
        timelines: accountTracker.getTimelines()
      }
    };
  },
  'GET'
);

app.api(
  '/api/pricing',
  async (data?: Record<string, unknown>) => {
    try {
      const force = isForceRefreshQuery(data);
      const registry = ModelPricingRegistry.getInstance();
      if (force) {
        await Promise.allSettled([
          registry.fetchAvailableModels(),
          registry.fetchOnlinePricing(true)
        ]);
      } else {
        void registry.fetchAvailableModels();
        void registry.fetchOnlinePricing(false);
      }
      const overview = analyticsEngine.getGlobalOverview(false);
      const extraKeys = (overview.modelDistribution || []).flatMap((m) => [
        m.modelId,
        m.modelName
      ]);
      return { ok: true, data: registry.exportSnapshot(extraKeys) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
  'GET'
);

app.api(
  '/api/config',
  () => ({
    ok: true,
    config: toPanelConfigDTO(loadAndNormalizeDiskConfig())
  }),
  'GET'
);

app.api('/api/config', async (data: unknown) => {
  try {
    return await withConfigUpdateLock(async () => {
      const { nextConfig, bundleChanged, languageChanged } = saveConfigPatch(data);
      await cdpManager.applyHotConfig(nextConfig, bundleChanged || languageChanged);
      return { ok: true, config: toPanelConfigDTO(nextConfig) };
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return new Response(JSON.stringify({ ok: false, error: msg }), {
      contentType: 'application/json',
      status: 400
    });
  }
});

app.api(
  '/api/system-fonts',
  async () => {
    const fonts = await getSystemFonts(() => cdpManager.queryHostFonts());
    return { ok: true, fonts };
  },
  'GET'
);

app.api(
  '/api/status',
  (): SidecarStatusResponse => {
    const snap = getBundleSnapshot();
    return {
      connected: cdpManager.getTargetCount() > 0,
      targetCount: cdpManager.getTargetCount(),
      cdpPort: cdpManager.getLastDetectedPort(),
      patchVersion: snap.patchVersion,
      cssLength: snap.cssBytes,
      preset: snap.config.presets.light,
      modules: snap.modules,
      metrics: cdpManager.getLatestMetrics(),
      activeCascadeId: cdpManager.getLastActiveCascadeId(),
      analyticsRevision: analyticsEngine.getRevision(),
      harnesses: analyticsEngine.getHarnessDescriptors(),
      hostHealState: {
        mode: hostHealResult.mode,
        status: hostHealResult.status,
        healed: hostHealResult.healed,
        alreadyPatched: hostHealResult.alreadyPatched,
        needsRestart: hostHealResult.needsRestart,
        reason: hostHealResult.reason,
        error: hostHealResult.error
      }
    };
  },
  'GET'
);

app.api('/api/reload', async () => {
  await cdpManager.reloadAll({ reloadSidecarFrames: true });
  const snap = getBundleSnapshot();
  return {
    ok: true,
    targetCount: cdpManager.getTargetCount(),
    cssLength: snap.cssBytes,
    version: snap.patchVersion
  };
});

app.api('/api/reload-window', async () => {
  const reloaded = await cdpManager.reloadHostWindow();
  return {
    ok: true,
    reloaded,
    targetCount: cdpManager.getTargetCount()
  };
});

app.api(
  '/api/accounts/vault',
  () => {
    try {
      const result = enrichAccountsWithQuota(accountVault.listAccounts(), analyticsEngine);
      return { ok: true, data: result };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
  'GET'
);

app.api(
  '/api/accounts/save-current',
  (data?: any) => {
    try {
      const source = data?.source === 'cli' || data?.source === 'app' ? data.source : undefined;
      const result = accountVault.saveCurrentAccount(source);
      return { ok: true, data: result };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
  'POST'
);

app.api(
  '/api/accounts/switch',
  async (data: any) => {
    try {
      const email = typeof data === 'string' ? data : data?.email;
      if (!email || typeof email !== 'string') {
        return { ok: false, error: 'Target email is required.' };
      }
      const target: AccountSwitchTarget =
        data?.target === 'app' || data?.target === 'cli' || data?.target === 'both'
          ? data.target
          : RUNTIME_CLIENT_SOURCE;
      const dataResult = await executeAccountSwitch(email, {
        target,
        reloadWindow: data?.reloadWindow !== false,
        reloadDelayMs: 300
      });
      return { ok: true, data: dataResult };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
  'POST'
);

app.api(
  '/api/accounts/delete',
  (data: any) => {
    try {
      const email = typeof data === 'string' ? data : data?.email;
      if (!email || typeof email !== 'string') {
        return { ok: false, error: 'Target email is required.' };
      }
      const result = accountVault.deleteAccount(email);
      return { ok: true, data: result };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
  'POST'
);

app.api('/api/open-directory', async (data: unknown) => {
  let payload: unknown = data;
  if (typeof data === 'string') {
    try {
      payload = JSON.parse(data);
    } catch {
      payload = null;
    }
  }

  const targetPath =
    payload && typeof payload === 'object' && typeof (payload as { path?: unknown }).path === 'string'
      ? (payload as { path: string }).path.trim()
      : '';

  if (!targetPath) {
    return new Response(JSON.stringify({ ok: false, error: 'Missing directory path' }), {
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
    return new Response(JSON.stringify({ ok: false, error: msg }), {
      contentType: 'application/json',
      status
    });
  }
});

function resolveFixedWebPort(): number {
  const parsed = Number(process.env.AURA_WEB_PORT || 51980);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 51980;
}

async function isWebServerAlive(baseUrl: string): Promise<boolean> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 500);
    const res = await fetch(`${baseUrl}/api/status`, { signal: ctrl.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

let pendingWebEnsure: Promise<string | null> | null = null;

async function ensureStandaloneWebServerReady(): Promise<string | null> {
  if (pendingWebEnsure) return pendingWebEnsure;

  pendingWebEnsure = (async () => {
    const webPort = resolveFixedWebPort();
    const baseUrl = `http://127.0.0.1:${webPort}`;
    if (await isWebServerAlive(baseUrl)) {
      return baseUrl;
    }

    const candidates: Array<{ runtime: string; entryPath: string; args: string[] }> = [
      {
        runtime: process.execPath,
        entryPath: path.join(HERE, 'web-server', 'cli.mjs'),
        args: [path.join(HERE, 'web-server', 'cli.mjs'), `--port=${webPort}`]
      },
      {
        runtime: process.execPath,
        entryPath: path.resolve(HERE, '../../../server/cli.mjs'),
        args: [path.resolve(HERE, '../../../server/cli.mjs'), `--port=${webPort}`]
      },
      {
        runtime: process.execPath,
        entryPath: path.resolve(HERE, '../../dist/server/cli.mjs'),
        args: [path.resolve(HERE, '../../dist/server/cli.mjs'), `--port=${webPort}`]
      },
      {
        runtime: 'bun',
        entryPath: path.join(HERE, 'web-standalone.ts'),
        args: ['run', path.join(HERE, 'web-standalone.ts'), `--port=${webPort}`]
      }
    ];

    const entry = candidates.find((c) => fs.existsSync(c.entryPath));
    if (!entry) {
      return null;
    }

    try {
      const childEnv = sanitizeCoreServerEnv(process.env, webPort);

      const child = spawn(entry.runtime, entry.args, {
        detached: true,
        stdio: 'ignore',
        shell: false,
        env: childEnv
      });
      child.unref();
    } catch {
      return null;
    }

    for (let i = 0; i < 25; i++) {
      await new Promise((r) => setTimeout(r, 120));
      if (await isWebServerAlive(baseUrl)) {
        return baseUrl;
      }
    }
    return null;
  })().finally(() => {
    pendingWebEnsure = null;
  });

  return pendingWebEnsure;
}

registerWebAndRequestRoutes(app, {
  analyticsEngine,
  accountTracker,
  cacheDir: AURA_CACHE_DIR,
  ResponseCtor: Response,
  getPort: () => resolveFixedWebPort(),
  getWebBaseUrl: () => `http://127.0.0.1:${resolveFixedWebPort()}`,
  ensureWebServerReady: ensureStandaloneWebServerReady,
  serveStaticWeb: false
});

let syncTimer: ReturnType<typeof setTimeout> | null = null;
let offlineExportTimer: ReturnType<typeof setTimeout> | null = null;
let stopped = false;
let lastAccountReconcileMs = 0;
let lastExportedRevision = -1;
let lastOfflineExportMs = 0;
const OFFLINE_EXPORT_MIN_INTERVAL_MS = 5 * 60 * 1000;

const SIDECAR_PID_FILE = path.join(AURA_CACHE_DIR, 'sidecar.pid');
const RELOAD_STAMP_FILE = path.join(AURA_CACHE_DIR, '.reload-stamp');
let lastReloadStampSig = getFileMtimeSig(RELOAD_STAMP_FILE);
let hotReloadInFlight: Promise<void> | null = null;

function writeSidecarPidFile(): void {
  if (!isRealSidecarRuntime) return;
  try {
    fs.mkdirSync(AURA_CACHE_DIR, { recursive: true });
    const record = {
      pid: process.pid,
      sidecarDir: HERE,
      mainMtimeSig: getFileMtimeSig(path.join(HERE, 'main.mjs')),
      startedAt: Date.now()
    };
    fs.writeFileSync(SIDECAR_PID_FILE, JSON.stringify(record) + '\n', 'utf8');
  } catch (err) {
    console.warn('[Sidecar Engine] Failed to write sidecar.pid:', err);
  }
}

function cleanupSidecarPidFile(): void {
  if (!isRealSidecarRuntime) return;
  try {
    if (!fs.existsSync(SIDECAR_PID_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(SIDECAR_PID_FILE, 'utf8')) as { pid?: number };
    if (raw?.pid === process.pid) {
      fs.unlinkSync(SIDECAR_PID_FILE);
    }
  } catch {}
}

function parseReloadStampMode(): 'hot' | 'window' {
  const raw = readTextSafe(RELOAD_STAMP_FILE, '').trim();
  return raw.startsWith('window:') ? 'window' : 'hot';
}

function triggerHotReload(mode: 'hot' | 'window', source: string): Promise<void> {
  if (stopped) return Promise.resolve();
  if (hotReloadInFlight) return hotReloadInFlight;
  hotReloadInFlight = (async () => {
    try {
      if (mode === 'window') {
        await cdpManager.reloadHostWindow();
      } else {
        await cdpManager.reloadAll({ reloadSidecarFrames: true });
      }
      console.log(
        `[Sidecar HotReload] Refreshed (${mode}) via ${source} -> ${cdpManager.getTargetCount()} target(s)`
      );
    } catch (err) {
      console.warn('[Sidecar HotReload] Failed:', err);
    }
  })().finally(() => {
    hotReloadInFlight = null;
  });
  return hotReloadInFlight;
}

function scheduleOfflineExport(delayMs = 5000, forceWindow = false): void {
  if (stopped || offlineExportTimer) return;
  const now = Date.now();
  const elapsed = now - lastOfflineExportMs;
  const effectiveDelay =
    !forceWindow && lastOfflineExportMs > 0 && elapsed < OFFLINE_EXPORT_MIN_INTERVAL_MS
      ? Math.max(delayMs, OFFLINE_EXPORT_MIN_INTERVAL_MS - elapsed)
      : delayMs;
  offlineExportTimer = setTimeout(() => {
    offlineExportTimer = null;
    if (stopped) return;
    const rev = analyticsEngine.getRevision();
    if (rev === lastExportedRevision) return;
    try {
      materializeWebOfflineBundle({
        cacheDir: AURA_CACHE_DIR,
        analyticsEngine,
        accountTracker
      });
      lastExportedRevision = rev;
      lastOfflineExportMs = Date.now();
    } catch (err) {
      console.warn('[Sidecar Web] Offline snapshot export failed:', err);
    }
  }, effectiveDelay);
}

let lastPushedAppQuotaVersion = -1;
let lastMirrorPullMs = 0;
let quotaSyncInFlight: Promise<void> | null = null;

async function syncQuotaWithCoreServer(forcePush = false): Promise<void> {
  if (!isRealSidecarRuntime || stopped) return;
  if (quotaSyncInFlight) return quotaSyncInFlight;

  quotaSyncInFlight = (async () => {
    const baseUrl = `http://127.0.0.1:${resolveFixedWebPort()}`;
    const localSummary = quotaTracker.getLatestQuotaSummary();
    const localStatus = quotaTracker.getLatestUserStatus();
    const localEmail = localStatus?.userStatus?.email?.trim();
    const currentVer = quotaTracker.getQuotaSummaryVersion();

    if (localSummary && localEmail && (forcePush || currentVer !== lastPushedAppQuotaVersion)) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 800);
        const res = await fetch(`${baseUrl}/api/quota/ingest`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            source: RUNTIME_CLIENT_SOURCE,
            email: localEmail,
            quotaSummary: localSummary,
            userStatus: localStatus,
            timestamp: Date.now()
          }),
          signal: ctrl.signal
        });
        clearTimeout(timer);
        if (res.ok) {
          lastPushedAppQuotaVersion = currentVer;
          if (!quotaTracker.isReadOnlyStorage()) {
            quotaTracker.setReadOnlyStorage(true);
          }
        }
      } catch {}
    }

    const now = Date.now();
    if (now - lastMirrorPullMs >= 10_000) {
      lastMirrorPullMs = now;
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 800);
        const res = await fetch(`${baseUrl}/api/quota/live`, { signal: ctrl.signal });
        clearTimeout(timer);
        if (res.ok) {
          const json = (await res.json()) as {
            ok?: boolean;
            data?: Array<{
              source: 'app' | 'cli';
              email: string;
              planTier?: string;
              modelId?: string;
              updatedAt: number;
              quotaSummary?: unknown;
              userStatus?: unknown;
            }>;
          };
          if (json?.ok && Array.isArray(json.data)) {
            let mirrorChanged = false;
            for (const item of json.data) {
              if (!item || item.source === RUNTIME_CLIENT_SOURCE) continue;
              const ingestRes = quotaTracker.ingestQuotaSnapshot(
                {
                  source: item.source,
                  email: item.email,
                  planTier: item.planTier,
                  modelId: item.modelId,
                  timestamp: item.updatedAt,
                  quotaSummary: item.quotaSummary as any,
                  userStatus: item.userStatus as any
                },
                { mirrorOnly: true }
              );
              if (ingestRes.accepted && ingestRes.changed) {
                accountTracker.reconcileActiveAccount(ingestRes.email || item.email, item.source);
                mirrorChanged = true;
              }
            }
            if (mirrorChanged) {
              analyticsEngine.invalidateOverviewCache();
              void cdpManager?.syncAccounts();
            }
          }
        }
      } catch {}
    }
  })().finally(() => {
    quotaSyncInFlight = null;
  });

  return quotaSyncInFlight;
}

function scheduleNextSync(): void {
  if (stopped) return;
  const intervalMs = getActiveConfig().telemetry.interval;
  syncTimer = setTimeout(async () => {
    const now = Date.now();
    if (now - lastAccountReconcileMs >= 10_000) {
      lastAccountReconcileMs = now;
      accountTracker.reconcileActiveAccount(undefined, 'app');
      accountTracker.reconcileActiveAccount(undefined, 'cli');
    }
    void syncQuotaWithCoreServer();
    const stampSig = getFileMtimeSig(RELOAD_STAMP_FILE);
    if (stampSig !== lastReloadStampSig) {
      lastReloadStampSig = stampSig;
      await triggerHotReload(parseReloadStampMode(), '.reload-stamp');
    } else {
      await cdpManager.sync(false);
    }
    if (analyticsEngine.getRevision() !== lastExportedRevision) {
      scheduleOfflineExport(30_000);
    }
    scheduleNextSync();
  }, intervalMs);
}

if (process.platform !== 'win32') {
  process.on('SIGUSR2', () => {
    lastReloadStampSig = getFileMtimeSig(RELOAD_STAMP_FILE);
    void triggerHotReload(parseReloadStampMode(), 'SIGUSR2');
  });
}

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(sig, () => {
    console.log(`[Sidecar Engine] Received ${sig}, shutting down gracefully...`);
    stopped = true;
    cleanupSidecarPidFile();
    if (syncTimer) clearTimeout(syncTimer);
    if (offlineExportTimer) clearTimeout(offlineExportTimer);
    try {
      if (analyticsEngine.getRevision() !== lastExportedRevision) {
        materializeWebOfflineBundle({
          cacheDir: AURA_CACHE_DIR,
          analyticsEngine,
          accountTracker
        });
      }
    } catch {}
    cdpManager.closeAll();
    analyticsEngine.dispose();
    void app.close().then(() => process.exit(0));
  });
}

writeSidecarPidFile();
await app.run();
console.log('[Sidecar Engine] Web UI running, initiating CDP sync...');
if (isRealSidecarRuntime && !stopped) {
  try {
    ensureCliStatuslineBridge({ webPort: resolveFixedWebPort() });
  } catch {}
  void ensureStandaloneWebServerReady().then((readyOrigin) => {
    if (readyOrigin && !stopped) {
      quotaTracker.setReadOnlyStorage(true);
      void syncQuotaWithCoreServer(true);
    }
  });
}
await cdpManager.sync(true);
if (cdpManager.getTargetCount() === 0 && isRealSidecarRuntime && !stopped) {
  // Brief grace period in case the host is still finalizing its initial window/port file
  await new Promise((resolve) => setTimeout(resolve, 500));
  if (!stopped) {
    await cdpManager.sync(false);
  }
}
if (!stopped) {
  hostHealResult = ensureHostCdpReady({
    isSidecarRuntime: isRealSidecarRuntime,
    storageDir: AURA_CACHE_DIR,
    cdpTargetCount: cdpManager.getTargetCount()
  });
}
scheduleOfflineExport(10_000, true);
scheduleNextSync();
