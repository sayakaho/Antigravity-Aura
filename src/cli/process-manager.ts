import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sanitizeCoreServerEnv } from '../server/cli-bridge';
import { AURA_CACHE_DIR, DEFAULT_CORE_WEB_PORT } from '../server/paths';

export type AuraRole = 'local' | 'hub' | 'agent';

export interface RolePidRecord {
  pid: number;
  role: AuraRole;
  host?: string;
  port?: number;
  startedAt?: number;
  args?: string[];
}

export interface RoleRuntimeStatus {
  role: AuraRole;
  running: boolean;
  pid: number | null;
  url?: string;
  logFile: string;
  startedAt?: number;
}

export interface SelfInvocation {
  execPath: string;
  scriptPath: string;
  baseArgs: string[];
}

export const RUN_DIR = path.join(AURA_CACHE_DIR, 'run');
export const LOGS_DIR = path.join(AURA_CACHE_DIR, 'logs');
const LEGACY_WEB_PID_FILE = path.join(AURA_CACHE_DIR, 'web-server.pid');

export function getRolePidFile(role: AuraRole, runDir = RUN_DIR): string {
  return path.join(runDir, `${role}.pid`);
}

export function getRoleLogFile(role: AuraRole, logsDir = LOGS_DIR): string {
  return path.join(logsDir, `${role}.log`);
}

export function resolveAuraHome(
  env: Record<string, string | undefined> = process.env,
  homeDir = os.homedir()
): string {
  return env.AURA_HOME?.trim() || path.join(homeDir, '.local', 'share', 'aura');
}

export function resolveSelfInvocation(): SelfInvocation {
  const execPath = process.execPath;
  const entry = process.argv[1];
  if (entry && fs.existsSync(entry)) {
    const resolved = fs.realpathSync(entry);
    return { execPath, scriptPath: resolved, baseArgs: [resolved] };
  }
  const currentFile = fileURLToPath(import.meta.url);
  return { execPath, scriptPath: currentFile, baseArgs: [currentFile] };
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function readRolePidRecord(role: AuraRole, runDir = RUN_DIR): RolePidRecord | null {
  const pidFile = getRolePidFile(role, runDir);
  const candidates = role === 'local' ? [pidFile, LEGACY_WEB_PID_FILE] : [pidFile];

  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      const raw = fs.readFileSync(file, 'utf8').trim();
      if (!raw) continue;
      if (raw.startsWith('{')) {
        const parsed = JSON.parse(raw) as Partial<RolePidRecord>;
        if (typeof parsed.pid === 'number' && Number.isInteger(parsed.pid) && parsed.pid > 1) {
          return {
            pid: parsed.pid,
            role,
            host: typeof parsed.host === 'string' ? parsed.host : undefined,
            port: typeof parsed.port === 'number' ? parsed.port : undefined,
            startedAt: typeof parsed.startedAt === 'number' ? parsed.startedAt : undefined,
            args: Array.isArray(parsed.args) ? parsed.args : undefined
          };
        }
      } else {
        const pid = Number(raw);
        if (Number.isInteger(pid) && pid > 1) {
          return { pid, role };
        }
      }
    } catch {}
  }
  return null;
}

export function writeRolePidRecord(record: RolePidRecord, runDir = RUN_DIR): void {
  fs.mkdirSync(runDir, { recursive: true });
  const pidFile = getRolePidFile(record.role, runDir);
  fs.writeFileSync(pidFile, JSON.stringify(record, null, 2) + '\n', 'utf8');
}

export function clearRolePidRecord(role: AuraRole, runDir = RUN_DIR): void {
  const files =
    role === 'local'
      ? [getRolePidFile(role, runDir), LEGACY_WEB_PID_FILE]
      : [getRolePidFile(role, runDir)];
  for (const file of files) {
    try {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    } catch {}
  }
}

export function findListeningPidsOnPort(port: number): number[] {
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

export async function probeHttpStatus(
  baseUrl: string,
  timeoutMs = 600
): Promise<{ ok: boolean; payload?: Record<string, unknown> }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/api/status`, { signal: controller.signal });
    if (!res.ok) return { ok: false };
    const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { ok: true, payload: payload ?? undefined };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

export function buildDisplayUrl(host: string, port: number, role: 'local' | 'hub'): string {
  const probeHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  return role === 'local'
    ? `http://${probeHost}:${port}/web/`
    : `http://${probeHost}:${port}/`;
}

export function openUrlInBrowser(url: string): void {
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

export async function getRoleRuntimeStatus(
  role: AuraRole,
  opts: { host?: string; port?: number } = {}
): Promise<RoleRuntimeStatus> {
  const logFile = getRoleLogFile(role);
  const rec = readRolePidRecord(role);

  if (rec && isProcessAlive(rec.pid)) {
    const host = opts.host || rec.host || (role === 'hub' ? '0.0.0.0' : '127.0.0.1');
    const port = opts.port || rec.port || DEFAULT_CORE_WEB_PORT;
    return {
      role,
      running: true,
      pid: rec.pid,
      ...(role !== 'agent' ? { url: buildDisplayUrl(host, port, role) } : {}),
      logFile,
      startedAt: rec.startedAt
    };
  }

  if (rec && !isProcessAlive(rec.pid)) {
    clearRolePidRecord(role);
  }

  if (role !== 'agent') {
    const host = opts.host || (role === 'hub' ? '0.0.0.0' : '127.0.0.1');
    const port = opts.port || DEFAULT_CORE_WEB_PORT;
    const probeHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
    const probe = await probeHttpStatus(`http://${probeHost}:${port}`);
    if (probe.ok) {
      const isHubPayload =
        probe.payload?.cloud === true ||
        probe.payload?.mode === 'hub' ||
        probe.payload?.deployment === 'self-hosted';
      const matchesRole =
        (role === 'hub' && isHubPayload) || (role === 'local' && !isHubPayload);
      if (matchesRole) {
        const pids = findListeningPidsOnPort(port);
        return {
          role,
          running: true,
          pid: pids[0] ?? null,
          url: buildDisplayUrl(host, port, role),
          logFile
        };
      }
    }
  }

  return { role, running: false, pid: null, logFile };
}

export async function startBackgroundRole(
  role: AuraRole,
  cliArgs: string[],
  opts: { host?: string; port?: number; waitMs?: number } = {}
): Promise<RoleRuntimeStatus> {
  const existing = await getRoleRuntimeStatus(role, { host: opts.host, port: opts.port });
  if (existing.running) {
    return existing;
  }

  fs.mkdirSync(LOGS_DIR, { recursive: true });
  fs.mkdirSync(RUN_DIR, { recursive: true });
  const logFile = getRoleLogFile(role);
  const logFd = fs.openSync(logFile, 'a');

  const invocation = resolveSelfInvocation();
  const spawnArgs = [...invocation.baseArgs, ...cliArgs];
  const childEnv =
    role === 'local' && opts.port
      ? sanitizeCoreServerEnv(process.env, opts.port)
      : { ...process.env };

  const child = spawn(invocation.execPath, spawnArgs, {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    shell: false,
    env: childEnv
  });
  child.unref();
  fs.closeSync(logFd);

  if (!child.pid) {
    throw new Error(`Failed to spawn background ${role} process.`);
  }

  const startedAt = Date.now();
  writeRolePidRecord({
    pid: child.pid,
    role,
    host: opts.host,
    port: opts.port,
    startedAt,
    args: cliArgs
  });

  if (role === 'agent') {
    await new Promise((r) => setTimeout(r, 450));
    if (!isProcessAlive(child.pid)) {
      clearRolePidRecord(role);
      throw new Error(`Aura agent exited immediately after startup. Check logs: ${logFile}`);
    }
    return { role, running: true, pid: child.pid, logFile, startedAt };
  }

  const host = opts.host || (role === 'hub' ? '0.0.0.0' : '127.0.0.1');
  const port = opts.port || DEFAULT_CORE_WEB_PORT;
  const probeHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const baseUrl = `http://${probeHost}:${port}`;
  const deadline = Date.now() + (opts.waitMs ?? 6000);

  while (Date.now() < deadline) {
    if (!isProcessAlive(child.pid)) {
      clearRolePidRecord(role);
      throw new Error(`Aura ${role} exited during startup. Check logs: ${logFile}`);
    }
    const probe = await probeHttpStatus(baseUrl, 400);
    if (probe.ok) {
      return {
        role,
        running: true,
        pid: child.pid,
        url: buildDisplayUrl(host, port, role),
        logFile,
        startedAt
      };
    }
    await new Promise((r) => setTimeout(r, 120));
  }

  throw new Error(`Aura ${role} did not become ready at ${baseUrl} in time. Check logs: ${logFile}`);
}

export async function stopBackgroundRole(
  role: AuraRole,
  opts: { host?: string; port?: number } = {}
): Promise<{ stopped: boolean; pids: number[] }> {
  const targetPids = new Set<number>();
  const rec = readRolePidRecord(role);
  if (rec && isProcessAlive(rec.pid)) {
    targetPids.add(rec.pid);
  }

  if (role !== 'agent') {
    const host = opts.host || rec?.host || (role === 'hub' ? '0.0.0.0' : '127.0.0.1');
    const port = opts.port || rec?.port || DEFAULT_CORE_WEB_PORT;
    const probeHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
    const listeningPids = findListeningPidsOnPort(port);
    if (listeningPids.length > 0) {
      const probe = await probeHttpStatus(`http://${probeHost}:${port}`, 400);
      if (probe.ok) {
        const isHubPayload =
        probe.payload?.cloud === true ||
        probe.payload?.mode === 'hub' ||
        probe.payload?.deployment === 'self-hosted';
        if ((role === 'hub' && isHubPayload) || (role === 'local' && !isHubPayload)) {
          for (const pid of listeningPids) targetPids.add(pid);
        }
      }
    }
  }

  if (targetPids.size === 0) {
    clearRolePidRecord(role);
    return { stopped: false, pids: [] };
  }

  const pids = Array.from(targetPids);
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {}
  }

  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (!pids.some(isProcessAlive)) break;
    await new Promise((r) => setTimeout(r, 80));
  }

  for (const pid of pids) {
    if (isProcessAlive(pid)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {}
    }
  }

  clearRolePidRecord(role);
  return { stopped: true, pids };
}

export async function showRoleLogs(
  role: AuraRole,
  opts: { lines?: number; follow?: boolean } = {}
): Promise<void> {
  const logFile = getRoleLogFile(role);
  if (!fs.existsSync(logFile)) {
    console.log(`No log file found for ${role} (${logFile}).`);
    return;
  }

  const linesCount = Math.max(1, opts.lines ?? 80);
  const content = fs.readFileSync(logFile, 'utf8');
  const lines = content.split(/\r?\n/);
  const tail = lines.slice(-linesCount).join('\n');
  if (tail) {
    process.stdout.write(tail.endsWith('\n') ? tail : `${tail}\n`);
  }

  if (!opts.follow) return;

  let offset = fs.statSync(logFile).size;
  const watcher = fs.watch(logFile, () => {
    try {
      const st = fs.statSync(logFile);
      if (st.size < offset) {
        offset = 0;
      }
      if (st.size > offset) {
        const fd = fs.openSync(logFile, 'r');
        try {
          const buf = Buffer.alloc(st.size - offset);
          fs.readSync(fd, buf, 0, buf.length, offset);
          process.stdout.write(buf);
          offset = st.size;
        } finally {
          fs.closeSync(fd);
        }
      }
    } catch {}
  });

  await new Promise<void>((resolve) => {
    const cleanup = () => {
      watcher.close();
      resolve();
    };
    process.once('SIGINT', cleanup);
    process.once('SIGTERM', cleanup);
  });
}
