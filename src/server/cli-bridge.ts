import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveAuraStorageDirs } from '../shared/storage-paths';
import { ANTIGRAVITY_CLI_DATA_DIR, AURA_CONFIG_DIR } from './paths';

export const BRIDGE_SCRIPT_FILENAME = 'cli-statusline-bridge.mjs';
export const BRIDGE_MARKER = 'cli-statusline-bridge.mjs';

const STRIPPED_CORE_SERVER_ENV_KEYS = [
  'ANTIGRAVITY_SIDECAR_WEB_PORT',
  'ANTIGRAVITY_SIDECAR_UI_TOKEN',
  'ANTIGRAVITY_LS_ADDRESS',
  'ANTIGRAVITY_CSRF_TOKEN',
  'ANTIGRAVITY_LS_VERSION',
  'ANTIGRAVITY_AGENTAPI_EXE',
  'ANTIGRAVITY_APP_DATA_DIR',
  'ANTIGRAVITY_TRAJECTORY_ID',
  'ANTIGRAVITY_CONVERSATION_ID',
  'ANTIGRAVITY_PROJECT_ID',
  'ANTIGRAVITY_AGENT',
  'ANTIGRAVITY_SOURCE_METADATA'
] as const;

export function sanitizeCoreServerEnv(
  baseEnv: Record<string, string | undefined>,
  webPort: number
): Record<string, string | undefined> {
  const next: Record<string, string | undefined> = {
    ...baseEnv,
    AURA_WEB_PORT: String(webPort)
  };
  for (const key of STRIPPED_CORE_SERVER_ENV_KEYS) {
    delete next[key];
  }
  return next;
}

export function isCliQuotaBridgeEnabled(
  configDir: string = AURA_CONFIG_DIR,
  env: Record<string, string | undefined> = process.env
): boolean {
  const envRaw = env.AURA_CLI_QUOTA_BRIDGE?.trim().toLowerCase();
  if (envRaw === '0' || envRaw === 'false' || envRaw === 'off') {
    return false;
  }
  try {
    const cfgPath = path.join(configDir, 'config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Record<string, unknown>;
      if (parsed?.cliQuotaBridge === false) {
        return false;
      }
    }
  } catch {}
  return true;
}

export function renderCliStatuslineBridgeSource(defaultPort = 51980): string {
  return `#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_PORT = ${Number.isInteger(defaultPort) && defaultPort > 0 ? defaultPort : 51980};
const THROTTLE_MS = 5000;

function parseArgs(argv) {
  let port = Number(process.env.AURA_WEB_PORT || DEFAULT_PORT);
  if (!Number.isInteger(port) || port <= 0) port = DEFAULT_PORT;
  let silent = false;
  let upstream = '';

  for (const arg of argv) {
    if (arg === '--silent') {
      silent = true;
    } else if (arg.startsWith('--port=')) {
      const p = Number(arg.slice('--port='.length));
      if (Number.isInteger(p) && p > 0) port = p;
    } else if (arg.startsWith('--upstream=')) {
      const raw = arg.slice('--upstream='.length);
      try {
        upstream = Buffer.from(raw, 'base64').toString('utf8').trim();
      } catch {}
    }
  }
  return { port, silent, upstream };
}

function expandLeadingTilde(cmd) {
  const home = os.homedir();
  if (cmd === '~') return home;
  if (cmd.startsWith('~/') || cmd.startsWith('~\\\\')) {
    return path.join(home, cmd.slice(2));
  }
  return cmd;
}

function shouldThrottleIngest(stampPath, signature) {
  try {
    if (!fs.existsSync(stampPath)) return false;
    const raw = fs.readFileSync(stampPath, 'utf8').trim();
    const sep = raw.indexOf('|');
    if (sep <= 0) return false;
    const ts = Number(raw.slice(0, sep));
    const prevSig = raw.slice(sep + 1);
    if (prevSig === signature && Number.isFinite(ts) && Date.now() - ts < THROTTLE_MS) {
      return true;
    }
  } catch {}
  return false;
}

function writeThrottleStamp(stampPath, signature) {
  try {
    fs.writeFileSync(stampPath, \`\${Date.now()}|\${signature}\`, 'utf8');
  } catch {}
}

async function readStdinBuffer() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

function spawnUpstream(cmd, stdinBuf) {
  if (!cmd) return Promise.resolve(0);
  const expanded = expandLeadingTilde(cmd);
  return new Promise((resolve) => {
    const child = spawn(expanded, {
      shell: true,
      stdio: ['pipe', 'inherit', 'inherit']
    });
    child.on('error', () => resolve(0));
    child.on('close', (code) => resolve(typeof code === 'number' ? code : 0));
    try {
      child.stdin.end(stdinBuf);
    } catch {}
  });
}

function buildQuotaSigPayload(quota) {
  const out = {};
  for (const key of Object.keys(quota).sort()) {
    const entry = quota[key];
    if (!entry || typeof entry !== 'object') continue;
    const resetBucket = entry.reset_time
      ? String(entry.reset_time)
      : typeof entry.reset_in_seconds === 'number' && Number.isFinite(entry.reset_in_seconds)
        ? String(Math.round((Date.now() / 1000 + entry.reset_in_seconds) / 300))
        : '';
    out[key] = [
      typeof entry.remaining_fraction === 'number' ? Number(entry.remaining_fraction).toFixed(6) : '',
      entry.disabled === true ? 1 : 0,
      resetBucket
    ];
  }
  return JSON.stringify(out);
}

async function postQuotaIngest(port, rawText) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return;
  }
  if (!parsed || typeof parsed !== 'object') return;
  const email = typeof parsed.email === 'string' ? parsed.email.trim() : '';
  const quota = parsed.quota;
  if (!email || !email.includes('@') || !quota || typeof quota !== 'object') return;

  const modelId =
    typeof parsed.model?.id === 'string'
      ? parsed.model.id
      : typeof parsed.model?.display_name === 'string'
        ? parsed.model.display_name
        : undefined;
  const planTier = typeof parsed.plan_tier === 'string' ? parsed.plan_tier : undefined;
  const sig = \`\${email.toLowerCase()}|\${modelId || ''}|\${buildQuotaSigPayload(quota)}\`;
  const stampPath = path.join(os.tmpdir(), \`aura-cli-ingest-\${process.getuid?.() ?? 'u'}.stamp\`);
  if (shouldThrottleIngest(stampPath, sig)) {
    return;
  }
  writeThrottleStamp(stampPath, sig);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 450);
  try {
    await fetch(\`http://127.0.0.1:\${port}/api/quota/ingest\`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'cli',
        email,
        planTier,
        modelId,
        quota,
        timestamp: Date.now()
      }),
      signal: ctrl.signal
    });
  } catch {
  } finally {
    clearTimeout(timer);
  }
}

const opts = parseArgs(process.argv.slice(2));
const stdinBuf = await readStdinBuffer();
const rawText = stdinBuf.toString('utf8');

const [upstreamCode] = await Promise.all([
  !opts.silent && opts.upstream ? spawnUpstream(opts.upstream, stdinBuf) : Promise.resolve(0),
  postQuotaIngest(opts.port, rawText)
]);

process.exit(upstreamCode);
`;
}

function writeFileIfChangedAtomic(filePath: string, content: string, mode?: number): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  try {
    if (fs.existsSync(filePath) && fs.readFileSync(filePath, 'utf8') === content) {
      return;
    }
  } catch {}
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  try {
    fs.writeFileSync(
      tmpPath,
      content,
      mode !== undefined ? { encoding: 'utf8', mode } : { encoding: 'utf8' }
    );
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

function formatShellQuoted(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function extractUpstreamFromBridgeCommand(command: string): string | null {
  const m = command.match(/--upstream=([A-Za-z0-9+/=]+)/);
  if (!m) return null;
  try {
    return Buffer.from(m[1], 'base64').toString('utf8').trim() || null;
  } catch {
    return null;
  }
}

export interface CliBridgeSetupOptions {
  configDir?: string;
  cliDataDir?: string;
  webPort?: number;
  enabled?: boolean;
}

export interface CliBridgeSetupResult {
  action: 'configured' | 'restored' | 'unchanged' | 'skipped';
  bridgeScriptPath: string;
  settingsPath: string;
}

/**
 * Installs/updates the CLI statusLine wrapper bridge idempotently so CLI quota
 * snapshots flow to the unified Aura Server without modifying user scripts.
 */
export function ensureCliStatuslineBridge(
  options: CliBridgeSetupOptions = {}
): CliBridgeSetupResult {
  const configDir =
    options.configDir ||
    resolveAuraStorageDirs(process.platform, process.env, os.homedir(), path).configDir ||
    AURA_CONFIG_DIR;
  const cliDataDir = options.cliDataDir || ANTIGRAVITY_CLI_DATA_DIR;
  const webPort =
    options.webPort && Number.isInteger(options.webPort) && options.webPort > 0
      ? options.webPort
      : 51980;
  const enabled = options.enabled ?? isCliQuotaBridgeEnabled(configDir);

  const bridgeScriptPath = path.join(configDir, 'bin', BRIDGE_SCRIPT_FILENAME);
  const settingsPath = path.join(cliDataDir, 'settings.json');

  if (!fs.existsSync(cliDataDir) && !fs.existsSync(settingsPath)) {
    return { action: 'skipped', bridgeScriptPath, settingsPath };
  }

  let settings: Record<string, any> = {};
  if (fs.existsSync(settingsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        settings = parsed as Record<string, any>;
      } else {
        return { action: 'skipped', bridgeScriptPath, settingsPath };
      }
    } catch {
      return { action: 'skipped', bridgeScriptPath, settingsPath };
    }
  }

  const currentStatusLine =
    settings.statusLine && typeof settings.statusLine === 'object'
      ? (settings.statusLine as { type?: string; command?: string; enabled?: boolean })
      : undefined;
  const currentCmd = typeof currentStatusLine?.command === 'string' ? currentStatusLine.command.trim() : '';
  const isAlreadyBridge = currentCmd.includes(BRIDGE_MARKER);

  if (!enabled) {
    if (!isAlreadyBridge) {
      return { action: 'unchanged', bridgeScriptPath, settingsPath };
    }
    const upstream = extractUpstreamFromBridgeCommand(currentCmd);
    const nextSettings = { ...settings };
    if (upstream) {
      nextSettings.statusLine = {
        ...currentStatusLine,
        command: upstream
      };
    } else {
      delete nextSettings.statusLine;
    }
    writeFileIfChangedAtomic(settingsPath, JSON.stringify(nextSettings, null, 2) + '\n');
    return { action: 'restored', bridgeScriptPath, settingsPath };
  }

  writeFileIfChangedAtomic(
    bridgeScriptPath,
    renderCliStatuslineBridgeSource(webPort),
    0o755
  );

  // Respect explicit user opt-out if they configured a custom command and disabled it.
  if (!isAlreadyBridge && currentCmd && currentStatusLine?.enabled === false) {
    return { action: 'skipped', bridgeScriptPath, settingsPath };
  }

  const upstreamCmd = isAlreadyBridge
    ? extractUpstreamFromBridgeCommand(currentCmd)
    : currentCmd || null;

  const execNode = process.platform === 'win32' ? 'node' : 'node';
  const scriptArg = formatShellQuoted(bridgeScriptPath);
  const nextCommand = upstreamCmd
    ? `${execNode} ${scriptArg} --port=${webPort} --upstream=${Buffer.from(upstreamCmd, 'utf8').toString('base64')}`
    : `${execNode} ${scriptArg} --port=${webPort} --silent`;

  if (
    isAlreadyBridge &&
    currentCmd === nextCommand &&
    currentStatusLine?.enabled === true
  ) {
    return { action: 'unchanged', bridgeScriptPath, settingsPath };
  }

  const nextSettings = {
    ...settings,
    statusLine: {
      type: typeof currentStatusLine?.type === 'string' ? currentStatusLine.type : '',
      command: nextCommand,
      enabled: true
    }
  };

  writeFileIfChangedAtomic(settingsPath, JSON.stringify(nextSettings, null, 2) + '\n');
  return { action: 'configured', bridgeScriptPath, settingsPath };
}
