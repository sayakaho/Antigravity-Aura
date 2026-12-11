#!/usr/bin/env node
/**
 * Unified Aura CLI (`aura`).
 *
 * Manages local telemetry console, self-hosted multi-device Hub, sync Agent,
 * OS background services (launchd / systemd), Harness plugins, diagnostics, and upgrades.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_CONFIG_PATH, loadAgentConfig } from '../agent/config';
import { runAgentCli } from '../agent/index';
import { DEFAULT_AURA_WEB_HOST, resolveAuraWebPort } from '../server/web-server';
import { runServerCli } from '../server/web-standalone';
import { printDoctorReport, runDoctorChecks } from './doctor';
import {
  generateSecureToken,
  HUB_CONFIG_PATH,
  resolveEffectiveHubConfig,
  saveHubConfig
} from './hub-config';
import {
  ALL_PLUGIN_TARGETS,
  getPluginStatus,
  installPlugin,
  parsePluginTargets,
  uninstallPlugin
} from './plugin-manager';
import {
  getRoleRuntimeStatus,
  openUrlInBrowser,
  showRoleLogs,
  startBackgroundRole,
  stopBackgroundRole,
  type AuraRole
} from './process-manager';
import {
  getSystemServiceStatus,
  installSystemService,
  restartSystemService,
  uninstallSystemService
} from './service-manager';
import { runUpgrade } from './upgrade';

declare const __AURA_VERSION__: string | undefined;

export function getCliVersion(): string {
  try {
    if (typeof __AURA_VERSION__ === 'string' && __AURA_VERSION__) {
      return __AURA_VERSION__;
    }
  } catch {}
  try {
    const pkgPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
      if (pkg.version) return pkg.version;
    }
  } catch {}
  return '0.0.0-dev';
}

export interface ParsedCliFlags {
  positional: string[];
  flags: Record<string, string | boolean>;
}

export function parseCliArgs(argv: string[]): ParsedCliFlags {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '-h') {
      flags.help = true;
      continue;
    }
    if (arg === '-v') {
      flags.version = true;
      continue;
    }
    if (arg === '-f') {
      flags.follow = true;
      flags.foreground = true;
      continue;
    }
    if (arg === '-n' && argv[i + 1]) {
      flags.lines = argv[++i];
      continue;
    }
    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx > 2) {
        flags[arg.slice(2, eqIdx)] = arg.slice(eqIdx + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('-')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
      continue;
    }
    positional.push(arg);
  }

  return { positional, flags };
}

function getStringFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key];
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function getPortFlag(flags: Record<string, string | boolean>): number | undefined {
  const raw = getStringFlag(flags, 'port');
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

function parseRole(raw: string | undefined, fallback: AuraRole = 'local'): AuraRole {
  const val = (raw || fallback).trim().toLowerCase();
  if (val === 'local' || val === 'web' || val === 'server') return 'local';
  if (val === 'hub' || val === 'remote' || val === 'cloud') return 'hub';
  if (val === 'agent') return 'agent';
  throw new Error(`Unknown role "${raw}". Expected one of: local, hub, agent.`);
}

export function printMainHelp(): void {
  console.log(`Aura CLI v${getCliVersion()} — AI Harness Telemetry, Self-Hosted Hub & Plugin Manager

Usage:
  aura                                    Start local console in background (or show URL)
  aura start [--port 51980] [--host 127.0.0.1] [--foreground] [--open]
  aura stop                               Stop local console
  aura restart                            Restart local console
  aura open                               Start (if needed) and open Web UI in browser
  aura status                             Show status of local/hub/agent, services, and plugins
  aura logs [local|hub|agent] [-n 80] [-f]

Hub (Self-Hosted Multi-Device Server):
  aura hub init [--host 0.0.0.0] [--port 51980] [--data-dir <dir>] [--ingest-token <t>] [--view-token <t>]
  aura hub start [--foreground] [--host ...] [--port ...] [--data-dir ...]
  aura hub stop | restart | status | logs

Agent (Multi-Device Telemetry Collector):
  aura agent init --url <hub_url> --token <ingest_token> [--name <device>] [--privacy standard|strict|none]
  aura agent sync [--force] [--dry-run]
  aura agent start [--foreground]         Run sync daemon in background (or --foreground)
  aura agent stop | restart | daemon | status | logs

System Services (launchd on macOS / systemd on Linux):
  aura service install [local|hub|agent] [--system]
  aura service uninstall [local|hub|agent] [--system]
  aura service restart [local|hub|agent] [--system]
  aura service status

Plugins (Antigravity IDE/CLI & Claude Code):
  aura plugin install [antigravity|claude-code|all] [--copy] [--force] [--plugin-only]
  aura plugin uninstall [antigravity|claude-code|all]
  aura plugin status

Maintenance:
  aura doctor                             Verify runtime, data sources, services, and plugins
  aura upgrade [--version vX.Y.Z] [--check]
  aura --version
`);
}

function buildServerForwardArgs(
  mode: 'local' | 'hub',
  flags: Record<string, string | boolean>
): string[] {
  const args: string[] = [mode === 'hub' ? 'hub' : 'local'];
  const host = getStringFlag(flags, 'host');
  const port = getPortFlag(flags);
  const dataDir = getStringFlag(flags, 'data-dir');
  const webDir = getStringFlag(flags, 'web-dir');
  const ingestToken = getStringFlag(flags, 'ingest-token');
  const viewToken = getStringFlag(flags, 'view-token');

  if (host) args.push('--host', host);
  if (port) args.push('--port', String(port));
  if (flags['no-watch']) args.push('--no-watch');
  if (dataDir) args.push('--data-dir', dataDir);
  if (webDir) args.push('--web-dir', webDir);
  if (ingestToken) args.push('--ingest-token', ingestToken);
  if (viewToken) args.push('--view-token', viewToken);
  return args;
}

async function handleLocalStart(flags: Record<string, string | boolean>): Promise<void> {
  const port = resolveAuraWebPort(getPortFlag(flags));
  const host = getStringFlag(flags, 'host') || process.env.AURA_HOST || DEFAULT_AURA_WEB_HOST;

  if (flags.foreground) {
    await runServerCli(buildServerForwardArgs('local', flags));
    return;
  }

  const forwardArgs = ['start', '--foreground', '--host', host, '--port', String(port)];
  if (flags['no-watch']) forwardArgs.push('--no-watch');

  const status = await startBackgroundRole('local', forwardArgs, { host, port });
  console.log(`Aura local console ready -> ${status.url} (pid ${status.pid ?? 'external'})`);
  console.log(`Logs -> ${status.logFile}`);
  if (flags.open && status.url) {
    openUrlInBrowser(status.url);
  }
}

async function handleHubCommand(subArgv: string[]): Promise<void> {
  const { positional, flags } = parseCliArgs(subArgv);
  const sub = positional[0] || 'status';

  if (flags.help || sub === 'help') {
    console.log(`Usage:
  aura hub init [--host 0.0.0.0] [--port 51980] [--data-dir <dir>] [--ingest-token <secret>] [--view-token <secret>] [--no-view-token]
  aura hub start [--foreground] [--host ...] [--port ...] [--data-dir ...] [--ingest-token ...] [--view-token ...]
  aura hub stop
  aura hub restart
  aura hub status
  aura hub logs [-n 80] [-f]`);
    return;
  }

  switch (sub) {
    case 'init': {
      const existing = resolveEffectiveHubConfig({
        host: getStringFlag(flags, 'host'),
        port: getPortFlag(flags),
        dataDir: getStringFlag(flags, 'data-dir'),
        ingestToken: getStringFlag(flags, 'ingest-token'),
        viewToken: flags['no-view-token'] ? '' : getStringFlag(flags, 'view-token')
      });
      const ingestToken = existing.ingestToken || generateSecureToken(24);
      const viewToken = flags['no-view-token']
        ? undefined
        : existing.viewToken || (flags['generate-view-token'] ? generateSecureToken(18) : undefined);

      const nextCfg = {
        host: existing.host,
        port: existing.port,
        dataDir: existing.dataDir,
        ingestToken,
        ...(viewToken ? { viewToken } : {})
      };
      saveHubConfig(nextCfg);
      console.log(`Saved Aura Hub config to ${HUB_CONFIG_PATH}`);
      console.log(`  Listen:       http://${nextCfg.host}:${nextCfg.port}/`);
      console.log(`  Data Dir:     ${nextCfg.dataDir}`);
      console.log(`  Ingest Token: ${nextCfg.ingestToken}`);
      console.log(`  View Token:   ${nextCfg.viewToken || '(disabled - open read)'}`);
      console.log('\nNext steps:');
      console.log('  1. Start Hub:         aura hub start  (or: aura service install hub)');
      console.log(
        `  2. Connect an Agent:  aura agent init --url http://<your-host>:${nextCfg.port} --token ${nextCfg.ingestToken}`
      );
      return;
    }

    case 'start': {
      const cfg = resolveEffectiveHubConfig({
        host: getStringFlag(flags, 'host'),
        port: getPortFlag(flags),
        dataDir: getStringFlag(flags, 'data-dir'),
        ingestToken: getStringFlag(flags, 'ingest-token'),
        viewToken: getStringFlag(flags, 'view-token')
      });
      if (!cfg.ingestToken) {
        throw new Error(
          'Hub is not initialized (missing ingest token). Run `aura hub init` first or pass --ingest-token.'
        );
      }

      if (flags.foreground) {
        const serverArgs = [
          'hub',
          '--host',
          cfg.host,
          '--port',
          String(cfg.port),
          '--data-dir',
          cfg.dataDir,
          '--ingest-token',
          cfg.ingestToken
        ];
        if (cfg.viewToken) serverArgs.push('--view-token', cfg.viewToken);
        const webDir = getStringFlag(flags, 'web-dir');
        if (webDir) serverArgs.push('--web-dir', webDir);
        await runServerCli(serverArgs);
        return;
      }

      const forwardArgs = ['hub', 'start', '--foreground'];
      if (getStringFlag(flags, 'host')) forwardArgs.push('--host', cfg.host);
      if (getPortFlag(flags)) forwardArgs.push('--port', String(cfg.port));
      if (getStringFlag(flags, 'data-dir')) forwardArgs.push('--data-dir', cfg.dataDir);
      if (getStringFlag(flags, 'ingest-token')) forwardArgs.push('--ingest-token', cfg.ingestToken);
      if (getStringFlag(flags, 'view-token')) forwardArgs.push('--view-token', cfg.viewToken || '');

      const st = await startBackgroundRole('hub', forwardArgs, {
        host: cfg.host,
        port: cfg.port
      });
      console.log(`Aura Hub ready -> ${st.url} (pid ${st.pid ?? 'external'})`);
      console.log(`Logs -> ${st.logFile}`);
      return;
    }

    case 'stop': {
      const cfg = resolveEffectiveHubConfig();
      const res = await stopBackgroundRole('hub', { host: cfg.host, port: cfg.port });
      console.log(
        res.stopped ? `Stopped Aura Hub (pid ${res.pids.join(', ')}).` : 'Aura Hub is not running.'
      );
      return;
    }

    case 'restart': {
      const cfg = resolveEffectiveHubConfig();
      await stopBackgroundRole('hub', { host: cfg.host, port: cfg.port });
      await handleHubCommand(['start', ...subArgv.slice(1)]);
      return;
    }

    case 'logs': {
      await showRoleLogs('hub', {
        lines: Number(getStringFlag(flags, 'lines') || 80),
        follow: Boolean(flags.follow)
      });
      return;
    }

    case 'status': {
      const cfg = resolveEffectiveHubConfig();
      const rt = await getRoleRuntimeStatus('hub', { host: cfg.host, port: cfg.port });
      const svc = getSystemServiceStatus('hub');
      console.log('Aura Hub Status');
      console.log(`  Config:  ${fs.existsSync(HUB_CONFIG_PATH) ? HUB_CONFIG_PATH : '(not initialized)'}`);
      console.log(`  State:   ${rt.running ? `running (pid ${rt.pid ?? 'external'})` : 'stopped'}`);
      console.log(`  Listen:  http://${cfg.host}:${cfg.port}/`);
      console.log(`  Data:    ${cfg.dataDir}`);
      console.log(`  Service: ${svc.detail || 'not supported'}`);
      console.log(`  Logs:    ${rt.logFile}`);
      return;
    }

    default:
      throw new Error(`Unknown hub subcommand "${sub}". Run \`aura hub --help\`.`);
  }
}

async function handleAgentCommand(subArgv: string[]): Promise<void> {
  const { positional, flags } = parseCliArgs(subArgv);
  const sub = positional[0] || 'status';

  if (sub === 'start') {
    const cfg = loadAgentConfig();
    if (!cfg.cloudUrl || !cfg.ingestToken) {
      throw new Error(
        `Aura Agent is not configured (${AGENT_CONFIG_PATH}). Run \`aura agent init --url <url> --token <token>\` first.`
      );
    }
    if (flags.foreground) {
      await runAgentCli(['daemon', ...subArgv.slice(1).filter((a) => a !== '--foreground' && a !== '-f')], 'aura agent');
      return;
    }
    const forwardArgs = ['agent', 'daemon', ...subArgv.slice(1)];
    const st = await startBackgroundRole('agent', forwardArgs);
    console.log(`Aura Agent daemon started (pid ${st.pid}).`);
    console.log(`Logs -> ${st.logFile}`);
    return;
  }

  if (sub === 'stop') {
    const res = await stopBackgroundRole('agent');
    console.log(
      res.stopped ? `Stopped Aura Agent (pid ${res.pids.join(', ')}).` : 'Aura Agent is not running.'
    );
    return;
  }

  if (sub === 'restart') {
    await stopBackgroundRole('agent');
    await handleAgentCommand(['start', ...subArgv.slice(1)]);
    return;
  }

  if (sub === 'logs') {
    await showRoleLogs('agent', {
      lines: Number(getStringFlag(flags, 'lines') || 80),
      follow: Boolean(flags.follow)
    });
    return;
  }

  if (sub === 'status') {
    await runAgentCli(['status'], 'aura agent');
    const rt = await getRoleRuntimeStatus('agent');
    const svc = getSystemServiceStatus('agent');
    console.log(`  Daemon:           ${rt.running ? `running (pid ${rt.pid})` : 'stopped'}`);
    console.log(`  Service:          ${svc.detail || 'not supported'}`);
    console.log(`  Logs:             ${rt.logFile}`);
    return;
  }

  await runAgentCli(subArgv, 'aura agent');
}

async function handleServiceCommand(subArgv: string[]): Promise<void> {
  const { positional, flags } = parseCliArgs(subArgv);
  const action = positional[0] || 'status';
  const system = Boolean(flags.system);

  if (flags.help || action === 'help') {
    console.log(`Usage:
  aura service install [local|hub|agent] [--system]
  aura service uninstall [local|hub|agent] [--system]
  aura service restart [local|hub|agent] [--system]
  aura service status [--system]`);
    return;
  }

  if (action === 'status') {
    console.log('Aura System Services');
    for (const role of ['local', 'hub', 'agent'] as AuraRole[]) {
      const st = getSystemServiceStatus(role, { system });
      console.log(`  ${role.padEnd(8)} ${(st.detail || 'unsupported').padEnd(30)} ${st.unitPath}`);
    }
    return;
  }

  const role = parseRole(positional[1], 'local');

  if (action === 'install') {
    if (role === 'hub') {
      const cfg = resolveEffectiveHubConfig();
      if (!cfg.ingestToken) {
        throw new Error('Cannot install hub service before `aura hub init`.');
      }
    } else if (role === 'agent') {
      const cfg = loadAgentConfig();
      if (!cfg.cloudUrl || !cfg.ingestToken) {
        throw new Error('Cannot install agent service before `aura agent init`.');
      }
    }
    const status = await installSystemService(role, { system });
    console.log(`Installed and started "${role}" service (${status.detail}).`);
    console.log(`  Unit file: ${status.unitPath}`);
    return;
  }

  if (action === 'uninstall' || action === 'remove') {
    const res = await uninstallSystemService(role, { system });
    console.log(
      res.removed
        ? `Uninstalled "${role}" service (${res.unitPath}).`
        : `Service "${role}" was not installed (${res.unitPath}).`
    );
    return;
  }

  if (action === 'restart') {
    const status = await restartSystemService(role, { system });
    console.log(`Restarted "${role}" service (${status.detail}).`);
    return;
  }

  throw new Error(`Unknown service action "${action}". Run \`aura service --help\`.`);
}

function handlePluginCommand(subArgv: string[]): void {
  const { positional, flags } = parseCliArgs(subArgv);
  const action = positional[0] || 'status';

  if (flags.help || action === 'help') {
    console.log(`Usage:
  aura plugin install [antigravity|claude-code|all] [--copy] [--force] [--plugin-only]
  aura plugin uninstall [antigravity|claude-code|all] [--force]
  aura plugin status`);
    return;
  }

  if (action === 'status') {
    console.log('Aura Harness Plugins');
    for (const id of ALL_PLUGIN_TARGETS) {
      const st = getPluginStatus(id);
      const state = st.installed
        ? `${st.healthy ? 'installed' : 'broken'} (${st.mode}, v${st.version || '?'})`
        : 'not installed';
      const extra =
        st.mcpRegistered !== undefined ? ` [mcp: ${st.mcpRegistered ? 'registered' : 'no'}]` : '';
      console.log(`  ${id.padEnd(13)} ${state}${extra}`);
      console.log(`                path: ${st.installPath}`);
    }
    return;
  }

  const targets = parsePluginTargets(positional[1]);

  if (action === 'install') {
    for (const id of targets) {
      const res = installPlugin(id, {
        copy: Boolean(flags.copy),
        force: Boolean(flags.force),
        pluginOnly: Boolean(flags['plugin-only'])
      });
      console.log(`Installed ${res.id} plugin -> ${res.installPath}`);
      for (const note of res.notes) {
        console.log(`  - ${note}`);
      }
    }
    return;
  }

  if (action === 'uninstall' || action === 'remove') {
    for (const id of targets) {
      const res = uninstallPlugin(id, { force: Boolean(flags.force) });
      console.log(
        res.action === 'uninstalled'
          ? `Uninstalled ${res.id} plugin (${res.installPath}).`
          : `Plugin ${res.id} is not installed.`
      );
      for (const note of res.notes) {
        console.log(`  - ${note}`);
      }
    }
    return;
  }

  throw new Error(`Unknown plugin action "${action}". Run \`aura plugin --help\`.`);
}

async function printOverviewStatus(): Promise<void> {
  const hubCfg = resolveEffectiveHubConfig();
  const localPort = resolveAuraWebPort();

  console.log(`Aura CLI v${getCliVersion()}\n`);
  console.log('Runtime Roles:');
  for (const role of ['local', 'hub', 'agent'] as AuraRole[]) {
    const rt = await getRoleRuntimeStatus(
      role,
      role === 'hub'
        ? { host: hubCfg.host, port: hubCfg.port }
        : role === 'local'
          ? { port: localPort }
          : {}
    );
    const svc = getSystemServiceStatus(role);
    const runText = rt.running
      ? `running (pid ${rt.pid ?? 'external'}${rt.url ? `, ${rt.url}` : ''})`
      : 'stopped';
    const svcText = svc.installed ? ` | service: ${svc.detail}` : '';
    console.log(`  ${role.padEnd(8)} ${runText}${svcText}`);
  }

  console.log('\nPlugins:');
  for (const id of ALL_PLUGIN_TARGETS) {
    const st = getPluginStatus(id);
    const txt = st.installed
      ? `installed (${st.mode}, v${st.version || '?'}${st.mcpRegistered ? ', mcp' : ''})`
      : 'not installed';
    console.log(`  ${id.padEnd(13)} ${txt}`);
  }
}

export async function runAuraCli(argv: string[] = process.argv.slice(2)): Promise<void> {
  // Sidecar / legacy server invocations pass flags directly (e.g. `node aura.mjs --port=51980`)
  const first = argv[0];
  if (
    first &&
    (first.startsWith('--port') ||
      first.startsWith('--host') ||
      first === '--no-watch' ||
      first.startsWith('--mode'))
  ) {
    await runServerCli(argv);
    return;
  }

  const { positional, flags } = parseCliArgs(argv);
  const cmd = positional[0];

  if (!cmd && (flags.version || flags.V)) {
    console.log(`aura v${getCliVersion()}`);
    return;
  }
  if (cmd === 'version') {
    console.log(`aura v${getCliVersion()}`);
    return;
  }
  if (!cmd && flags.help) {
    printMainHelp();
    return;
  }
  if (cmd === 'help') {
    printMainHelp();
    return;
  }

  if (!cmd) {
    await handleLocalStart(flags);
    return;
  }

  switch (cmd) {
    case 'start':
    case 'local':
    case 'web':
    case 'server':
      await handleLocalStart(flags);
      return;

    case 'open': {
      await handleLocalStart({ ...flags, open: true });
      return;
    }

    case 'stop': {
      const port = resolveAuraWebPort(getPortFlag(flags));
      const host = getStringFlag(flags, 'host') || DEFAULT_AURA_WEB_HOST;
      const res = await stopBackgroundRole('local', { host, port });
      console.log(
        res.stopped
          ? `Stopped Aura local console (pid ${res.pids.join(', ')}).`
          : 'Aura local console is not running.'
      );
      return;
    }

    case 'restart': {
      const port = resolveAuraWebPort(getPortFlag(flags));
      const host = getStringFlag(flags, 'host') || DEFAULT_AURA_WEB_HOST;
      await stopBackgroundRole('local', { host, port });
      await handleLocalStart(flags);
      return;
    }

    case 'status':
      await printOverviewStatus();
      return;

    case 'logs': {
      const role = parseRole(positional[1], 'local');
      await showRoleLogs(role, {
        lines: Number(getStringFlag(flags, 'lines') || 80),
        follow: Boolean(flags.follow)
      });
      return;
    }

    case 'hub':
      await handleHubCommand(argv.slice(1));
      return;

    case 'agent':
      await handleAgentCommand(argv.slice(1));
      return;

    case 'service':
      await handleServiceCommand(argv.slice(1));
      return;

    case 'plugin':
    case 'plugins':
      handlePluginCommand(argv.slice(1));
      return;

    case 'doctor': {
      const checks = await runDoctorChecks();
      printDoctorReport(checks);
      if (checks.some((c) => c.level === 'fail')) {
        process.exitCode = 1;
      }
      return;
    }

    case 'upgrade':
    case 'update':
      await runUpgrade({
        version: getStringFlag(flags, 'version'),
        checkOnly: Boolean(flags.check),
        currentVersion: getCliVersion()
      });
      return;

    default:
      console.error(`Unknown command "${cmd}". Run \`aura --help\` for usage.`);
      process.exit(1);
  }
}

function isDirectEntry(): boolean {
  if (typeof (import.meta as { main?: boolean }).main === 'boolean') {
    return Boolean((import.meta as { main?: boolean }).main);
  }
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
  }
}

if (isDirectEntry()) {
  runAuraCli().catch((err) => {
    console.error(`[aura] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
