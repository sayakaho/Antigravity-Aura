import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveAuraStorageDirs } from '../shared/storage-paths';
import { ensureCliStatuslineBridge, sanitizeCoreServerEnv } from './cli-bridge';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = process.env.PLUGIN_ROOT || path.resolve(HERE, '..');

function resolveWebPort(): number {
  const parsed = Number(process.env.AURA_WEB_PORT || 51980);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 51980;
}

function resolveServerEntryPath(): string | null {
  const candidates = [
    path.join(PLUGIN_ROOT, 'sidecars', 'dashboard', 'web-server', 'cli.mjs'),
    path.resolve(PLUGIN_ROOT, '../../server/cli.mjs'),
    path.resolve(PLUGIN_ROOT, '../../../dist/server/cli.mjs')
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function isCoreServerAlive(port: number): Promise<boolean> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 250);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/status`, { signal: ctrl.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function readHookInputSafe(): Promise<{ transcriptPath?: string }> {
  const chunks: Buffer[] = [];
  const timer = setTimeout(() => {
    try {
      process.stdin.destroy();
    } catch {}
  }, 100);
  try {
    for await (const chunk of process.stdin) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    }
  } catch {} finally {
    clearTimeout(timer);
  }
  try {
    const text = Buffer.concat(chunks).toString('utf8').trim();
    if (!text) return {};
    return JSON.parse(text) as { transcriptPath?: string };
  } catch {
    return {};
  }
}

async function main(): Promise<void> {
  const webPort = resolveWebPort();
  const hookInput = await readHookInputSafe();

  const isCliContext =
    (typeof hookInput.transcriptPath === 'string' &&
      hookInput.transcriptPath.includes('antigravity-cli')) ||
    (typeof process.env.ANTIGRAVITY_APP_DATA_DIR === 'string' &&
      process.env.ANTIGRAVITY_APP_DATA_DIR.includes('antigravity-cli'));

  if (isCliContext) {
    try {
      ensureCliStatuslineBridge({ webPort });
    } catch {}
  }

  const alive = await isCoreServerAlive(webPort);
  if (!alive) {
    const entryPath = resolveServerEntryPath();
    if (entryPath) {
      try {
        const { cacheDir } = resolveAuraStorageDirs(
          process.platform,
          process.env,
          os.homedir(),
          path
        );
        fs.mkdirSync(cacheDir, { recursive: true });
        const logFd = fs.openSync(path.join(cacheDir, 'web-server.log'), 'a');
        const child = spawn(
          process.execPath,
          [entryPath, `--port=${webPort}`, '--host=127.0.0.1'],
          {
            detached: true,
            stdio: ['ignore', logFd, logFd],
            shell: false,
            env: sanitizeCoreServerEnv(process.env, webPort)
          }
        );
        child.unref();
        fs.closeSync(logFd);
      } catch {}
    }
  }
}

main()
  .catch(() => {})
  .finally(() => {
    process.stdout.write('{}\n');
    process.exit(0);
  });
