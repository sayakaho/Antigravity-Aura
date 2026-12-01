/**
 * Aura Dashboard · Local Development Fast Reload Script
 *
 * Rebuilds target artifacts, safely stops any existing Aura Web Server on the target port,
 * launches the updated `dist/server/cli.mjs` in the background, and waits for health check.
 *
 * Usage:
 *   bun run reload                # Full build + restart :51980 + hot-reload Antigravity client
 *   bun run reload:web            # Rebuild web UI only (fast) + restart :51980 server
 *   bun run reload -- --no-build  # Restart server & hot-reload client without rebuilding
 *   bun run reload -- --window    # Full build + force Antigravity host window Page.reload
 *   bun run reload -- --open      # Rebuild, restart, and open browser
 *   bun run stop:server           # Stop running background server
 */

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { AURA_CACHE_DIR, getFileMtimeSig } from '../src/server/paths';
import { DEFAULT_AURA_WEB_HOST, resolveAuraWebPort } from '../src/server/web-server';
import { parseBuildArgs, runBuild } from './build';

const ROOT_DIR = path.resolve(import.meta.dir, '..');
const SERVER_ENTRY = path.join(ROOT_DIR, 'dist', 'server', 'cli.mjs');
const PID_FILE = path.join(AURA_CACHE_DIR, 'web-server.pid');
const LOG_FILE = path.join(AURA_CACHE_DIR, 'web-server.log');
const SIDECAR_PID_FILE = path.join(AURA_CACHE_DIR, 'sidecar.pid');
const RELOAD_STAMP_FILE = path.join(AURA_CACHE_DIR, '.reload-stamp');

interface ReloadCliOptions {
  noBuild: boolean;
  stopOnly: boolean;
  openBrowser: boolean;
  reloadWindow: boolean;
  port: number;
  host: string;
  buildArgv: string[];
}

function parseReloadArgs(argv: string[]): ReloadCliOptions {
  let noBuild = false;
  let stopOnly = false;
  let openBrowser = false;
  let reloadWindow = false;
  let explicitPort: number | undefined;
  let host = DEFAULT_AURA_WEB_HOST;
  const buildArgv: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--no-build') {
      noBuild = true;
    } else if (arg === '--stop') {
      stopOnly = true;
    } else if (arg === '--open') {
      openBrowser = true;
    } else if (arg === '--window') {
      reloadWindow = true;
    } else if (arg === '--port' && argv[i + 1]) {
      const p = Number(argv[++i]);
      if (Number.isInteger(p) && p > 0) explicitPort = p;
    } else if (arg.startsWith('--port=')) {
      const p = Number(arg.slice('--port='.length));
      if (Number.isInteger(p) && p > 0) explicitPort = p;
    } else if (arg.startsWith('--host=')) {
      host = arg.slice('--host='.length) || host;
    } else {
      buildArgv.push(arg);
    }
  }

  const port = resolveAuraWebPort(explicitPort);
  if (!buildArgv.some((a) => a.startsWith('--web-port='))) {
    buildArgv.push(`--web-port=${port}`);
  }

  return { noBuild, stopOnly, openBrowser, reloadWindow, port, host, buildArgv };
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function probeAuraServer(baseUrl: string): Promise<boolean> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 500);
    const res = await fetch(`${baseUrl}/api/status`, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) return false;
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return Boolean(json && typeof json.analyticsRevision === 'number');
  } catch {
    return false;
  }
}

function readRecordedPid(): number | null {
  try {
    if (!fs.existsSync(PID_FILE)) return null;
    const raw = fs.readFileSync(PID_FILE, 'utf8').trim();
    const pid = Number(raw);
    return Number.isInteger(pid) && pid > 1 ? pid : null;
  } catch {
    return null;
  }
}

function findListeningPidsOnPort(port: number): number[] {
  if (process.platform === 'win32') return [];
  try {
    const out = execFileSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });
    return out
      .split(/\r?\n/)
      .map((line) => Number(line.trim()))
      .filter((pid) => Number.isInteger(pid) && pid > 1 && pid !== process.pid);
  } catch {
    return [];
  }
}

async function stopExistingAuraServer(port: number, baseUrl: string): Promise<void> {
  const targetPids = new Set<number>();
  const recordedPid = readRecordedPid();
  if (recordedPid && isProcessAlive(recordedPid)) {
    targetPids.add(recordedPid);
  }

  const listeningPids = findListeningPidsOnPort(port);
  if (listeningPids.length > 0) {
    const isAura = await probeAuraServer(baseUrl);
    if (isAura) {
      for (const pid of listeningPids) {
        targetPids.add(pid);
      }
    } else if (!recordedPid) {
      throw new Error(
        `Port ${port} is occupied by a non-Aura process (PID ${listeningPids.join(', ')}).`
      );
    }
  }

  if (targetPids.size === 0) {
    try {
      if (fs.existsSync(PID_FILE)) fs.unlinkSync(PID_FILE);
    } catch {}
    return;
  }

  console.log(`[Aura Reload] Stopping existing server (PID ${Array.from(targetPids).join(', ')})...`);
  for (const pid of targetPids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {}
  }

  const deadline = Date.now() + 2500;
  while (Date.now() < deadline) {
    const anyAlive = Array.from(targetPids).some(isProcessAlive);
    if (!anyAlive && findListeningPidsOnPort(port).length === 0) {
      break;
    }
    await new Promise((r) => setTimeout(r, 80));
  }

  for (const pid of targetPids) {
    if (isProcessAlive(pid)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {}
    }
  }

  try {
    if (fs.existsSync(PID_FILE)) fs.unlinkSync(PID_FILE);
  } catch {}
}

function openUrlInBrowser(url: string): void {
  const cmd =
    process.platform === 'darwin'
      ? 'open'
      : process.platform === 'win32'
        ? 'rundll32'
        : 'xdg-open';
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', shell: false });
  child.unref();
}

interface SidecarPidRecord {
  pid: number;
  sidecarDir?: string;
  mainMtimeSig?: string;
}

function readSidecarPidRecord(): SidecarPidRecord | null {
  try {
    if (!fs.existsSync(SIDECAR_PID_FILE)) return null;
    const raw = JSON.parse(fs.readFileSync(SIDECAR_PID_FILE, 'utf8')) as Partial<SidecarPidRecord>;
    if (typeof raw?.pid === 'number' && Number.isInteger(raw.pid) && raw.pid > 1) {
      return {
        pid: raw.pid,
        sidecarDir: typeof raw.sidecarDir === 'string' ? raw.sidecarDir : undefined,
        mainMtimeSig: typeof raw.mainMtimeSig === 'string' ? raw.mainMtimeSig : undefined
      };
    }
  } catch {}
  return null;
}

function triggerRunningSidecarReload(reloadWindow: boolean): void {
  fs.mkdirSync(AURA_CACHE_DIR, { recursive: true });
  const stampPayload = `${reloadWindow ? 'window' : 'hot'}:${Date.now()}\n`;
  fs.writeFileSync(RELOAD_STAMP_FILE, stampPayload, 'utf8');

  const rec = readSidecarPidRecord();
  if (!rec || !isProcessAlive(rec.pid)) {
    try {
      if (rec && fs.existsSync(SIDECAR_PID_FILE)) {
        fs.unlinkSync(SIDECAR_PID_FILE);
      }
    } catch {}
    console.log(
      '[Aura Reload] Antigravity Sidecar hot-reload PID not found (reload window / restart Antigravity once if running an older Sidecar build).'
    );
    return;
  }

  if (process.platform !== 'win32') {
    try {
      process.kill(rec.pid, 'SIGUSR2');
    } catch {}
  }

  const currentMainSig = rec.sidecarDir
    ? getFileMtimeSig(path.join(rec.sidecarDir, 'main.mjs'))
    : '';
  const serverCoreChanged = Boolean(
    rec.mainMtimeSig && currentMainSig && currentMainSig !== '0:0' && rec.mainMtimeSig !== currentMainSig
  );
  const modeLabel = reloadWindow ? 'full window reload' : 'hot-reloaded UI & metrics';
  console.log(`[Aura Reload] Signaled Antigravity client (${modeLabel}, Sidecar PID ${rec.pid})`);
  if (serverCoreChanged) {
    console.log(
      '[Aura Reload] Note: main.mjs server core changed on disk; UI/panel/metrics-capsule are hot-reloaded, restart Antigravity only if CDP/server core logic changed.'
    );
  }
}

async function main(): Promise<void> {
  const opts = parseReloadArgs(process.argv.slice(2));
  const baseUrl = `http://${opts.host}:${opts.port}`;
  const webUrl = `${baseUrl}/web/`;
  const { selection } = parseBuildArgs(opts.buildArgv);
  const includesAntigravity =
    opts.noBuild || selection.plugins.some((p) => p.id === 'antigravity');

  if (!opts.stopOnly && !opts.noBuild) {
    await runBuild(false, selection);
  }

  await stopExistingAuraServer(opts.port, baseUrl);

  if (opts.stopOnly) {
    console.log('[Aura Reload] Server stopped.');
    return;
  }

  if (!fs.existsSync(SERVER_ENTRY)) {
    throw new Error(`Missing ${SERVER_ENTRY}. Run "bun run build" first.`);
  }

  fs.mkdirSync(path.dirname(PID_FILE), { recursive: true });
  const logFd = fs.openSync(LOG_FILE, 'w');
  const childEnv: Record<string, string | undefined> = {
    ...process.env,
    AURA_WEB_PORT: String(opts.port)
  };
  delete childEnv.ANTIGRAVITY_SIDECAR_WEB_PORT;
  delete childEnv.ANTIGRAVITY_SIDECAR_UI_TOKEN;

  const child = spawn('node', [SERVER_ENTRY, `--port=${opts.port}`, `--host=${opts.host}`], {
    cwd: ROOT_DIR,
    detached: true,
    stdio: ['ignore', logFd, logFd],
    shell: false,
    env: childEnv
  });
  child.unref();
  fs.closeSync(logFd);

  if (child.pid) {
    fs.writeFileSync(PID_FILE, `${child.pid}\n`, 'utf8');
  }

  let ready = false;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if (await probeAuraServer(baseUrl)) {
      ready = true;
      break;
    }
  }

  if (!ready) {
    throw new Error(`Server failed to become ready at ${baseUrl}. Check log: ${LOG_FILE}`);
  }

  console.log(`[Aura Reload] Ready -> ${webUrl} (PID ${child.pid ?? 'unknown'})`);
  console.log(`[Aura Reload] Log   -> ${LOG_FILE}`);

  if (includesAntigravity) {
    triggerRunningSidecarReload(opts.reloadWindow);
  }

  if (opts.openBrowser) {
    openUrlInBrowser(webUrl);
  }
}

main().catch((err) => {
  console.error('[Aura Reload] Error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
