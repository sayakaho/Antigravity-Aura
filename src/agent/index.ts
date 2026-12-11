/**
 * Standalone Aura Telemetry Agent CLI
 * Completely independent of IDE plugins — watches local AI harness data
 * (Antigravity App/CLI, Claude Code, etc.) and incrementally syncs structured
 * analytics to a remote Aura Hub server (self-hosted Node/Bun or Cloudflare Pages).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AGENT_CONFIG_PATH,
  loadAgentConfig,
  loadAgentSyncState,
  saveAgentConfig,
  type AuraAgentConfig
} from './config';
import { createAgentRuntime, runCloudSyncOnce } from './sync-engine';
import type { CloudPrivacyMode } from '../shared/cloud-protocol';

function parseFlags(argv: string[]): { command: string; flags: Record<string, string | boolean> } {
  const command = argv[0] && !argv[0].startsWith('-') ? argv[0] : 'help';
  const flags: Record<string, string | boolean> = {};
  const startIdx = command === 'help' && argv[0]?.startsWith('-') ? 0 : 1;
  for (let i = startIdx; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const eqIdx = arg.indexOf('=');
    if (eqIdx > 2) {
      flags[arg.slice(2, eqIdx)] = arg.slice(eqIdx + 1);
    } else {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    }
  }
  return { command, flags };
}

export function printAgentHelp(cmdName = 'aura agent'): void {
  console.log(`Aura Agent — Standalone Telemetry Sync CLI

Usage:
  ${cmdName} init --url <server_url> --token <ingest_token> [--cf-access-id <id> --cf-access-secret <secret>] [--name <device>] [--privacy standard|strict|none] [--hot-days 14] [--hot-max 15000]
  ${cmdName} sync [--force] [--dry-run] [--hot-days 14] [--hot-max 15000] [--no-archives]
  ${cmdName} daemon [--interval 60] [--debounce 15] [--force-initial]
  ${cmdName} status

Works with both self-hosted \`aura hub\` and Cloudflare Pages deployments.

Environment overrides:
  AURA_SERVER_URL (or AURA_CLOUD_URL), AURA_INGEST_TOKEN, AURA_DEVICE_ID, AURA_DEVICE_NAME, AURA_PRIVACY
  Optional (Cloudflare Access only): CF_ACCESS_CLIENT_ID, CF_ACCESS_CLIENT_SECRET
`);
}

function applyFlagOverrides(cfg: AuraAgentConfig, flags: Record<string, string | boolean>): AuraAgentConfig {
  const next = { ...cfg };
  if (typeof flags.url === 'string' && flags.url.trim()) {
    next.cloudUrl = flags.url.trim().replace(/\/+$/, '');
  }
  if (typeof flags.token === 'string' && flags.token.trim()) {
    next.ingestToken = flags.token.trim();
  }
  if (typeof flags['cf-access-id'] === 'string' && flags['cf-access-id'].trim()) {
    next.cfAccessClientId = flags['cf-access-id'].trim();
  }
  if (typeof flags['cf-access-secret'] === 'string' && flags['cf-access-secret'].trim()) {
    next.cfAccessClientSecret = flags['cf-access-secret'].trim();
  }
  if (typeof flags.name === 'string' && flags.name.trim()) {
    next.deviceName = flags.name.trim();
  }
  if (typeof flags['device-id'] === 'string' && flags['device-id'].trim()) {
    next.deviceId = flags['device-id'].trim();
  }
  if (typeof flags.privacy === 'string') {
    const p = flags.privacy.trim();
    if (p === 'standard' || p === 'strict' || p === 'none') {
      next.privacy = p as CloudPrivacyMode;
    }
  }
  if (typeof flags['hot-days'] === 'string') {
    const n = Number(flags['hot-days']);
    if (Number.isFinite(n) && n >= 1) next.hotDays = Math.floor(n);
  }
  if (typeof flags['hot-max'] === 'string') {
    const n = Number(flags['hot-max']);
    if (Number.isFinite(n) && n >= 500) next.hotMaxRequests = Math.floor(n);
  }
  if (typeof flags.interval === 'string') {
    const n = Number(flags.interval);
    if (Number.isFinite(n) && n >= 15) next.syncIntervalSec = Math.floor(n);
  }
  if (typeof flags.debounce === 'string') {
    const n = Number(flags.debounce);
    if (Number.isFinite(n) && n >= 5) next.debounceSec = Math.floor(n);
  }
  return next;
}

async function runDaemon(cfg: AuraAgentConfig, forceInitial: boolean): Promise<void> {
  const runtime = createAgentRuntime();
  let syncInFlight = false;
  let pendingTrigger = false;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSeenRevision = runtime.analyticsEngine.getRevision();

  const triggerSync = async (force = false) => {
    if (syncInFlight) {
      pendingTrigger = true;
      return;
    }
    syncInFlight = true;
    try {
      await runCloudSyncOnce(cfg, runtime, { force });
      lastSeenRevision = runtime.analyticsEngine.getRevision();
    } catch (err) {
      console.error('[aura-agent] Sync failed (will retry):', err instanceof Error ? err.message : err);
    } finally {
      syncInFlight = false;
      if (pendingTrigger) {
        pendingTrigger = false;
        scheduleDebouncedSync();
      }
    }
  };

  const scheduleDebouncedSync = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void triggerSync(false);
    }, cfg.debounceSec * 1000);
  };

  console.log(
    `[aura-agent] Daemon started for "${cfg.deviceName}" (${cfg.deviceId}) -> ${cfg.cloudUrl} ` +
      `(debounce=${cfg.debounceSec}s, interval=${cfg.syncIntervalSec}s)`
  );

  await triggerSync(forceInitial);
  runtime.analyticsEngine.startWatching(1000);

  // Poll engine revision & periodic fallback sync
  const pollTimer = setInterval(() => {
    const rev = runtime.analyticsEngine.getRevision();
    if (rev !== lastSeenRevision) {
      lastSeenRevision = rev;
      scheduleDebouncedSync();
    }
  }, 3000);

  const periodicTimer = setInterval(() => {
    void triggerSync(false);
  }, cfg.syncIntervalSec * 1000);

  const shutdown = () => {
    console.log('\n[aura-agent] Shutting down daemon...');
    clearInterval(pollTimer);
    clearInterval(periodicTimer);
    if (debounceTimer) clearTimeout(debounceTimer);
    runtime.analyticsEngine.dispose();
    process.exit(0);
  };

  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(sig, shutdown);
  }
}

export async function runAgentCli(
  argv: string[] = process.argv.slice(2),
  cmdName = 'aura-agent'
): Promise<void> {
  const { command, flags } = parseFlags(argv);
  const baseCfg = loadAgentConfig();
  const cfg = applyFlagOverrides(baseCfg, flags);

  switch (command) {
    case 'init': {
      if (!cfg.cloudUrl || !cfg.ingestToken) {
        console.error(`Error: --url and --token are required for \`${cmdName} init\`.`);
        process.exit(1);
      }
      saveAgentConfig(cfg);
      console.log(`Saved Aura Agent config to ${AGENT_CONFIG_PATH}`);
      console.log(`  Server URL:  ${cfg.cloudUrl}`);
      console.log(`  Device:      ${cfg.deviceName} (${cfg.deviceId})`);
      console.log(`  Privacy:     ${cfg.privacy}`);
      console.log(`  Hot Window:  ${cfg.hotDays}d (max ${cfg.hotMaxRequests} hot rows; older archived in object store)`);
      break;
    }

    case 'sync': {
      const runtime = createAgentRuntime();
      try {
        const res = await runCloudSyncOnce(cfg, runtime, {
          force: Boolean(flags.force),
          dryRun: Boolean(flags['dry-run']),
          includeArchives: !Boolean(flags['no-archives'])
        });
        if (
          !flags['dry-run'] &&
          res.uploadedSessions === 0 &&
          res.uploadedHotRequests === 0 &&
          res.uploadedArchives === 0 &&
          res.uploadedOverviews === 0 &&
          !res.stateUpdated
        ) {
          console.log(
            `[aura-agent] Up to date (0 cloud requests sent, checked in ${res.elapsedMs}ms).`
          );
        }
      } finally {
        runtime.analyticsEngine.dispose();
      }
      break;
    }

    case 'daemon': {
      await runDaemon(cfg, Boolean(flags['force-initial']));
      break;
    }

    case 'status': {
      const state = loadAgentSyncState();
      console.log('Aura Agent Status');
      console.log(`  Config file:      ${AGENT_CONFIG_PATH}`);
      console.log(`  Server URL:       ${cfg.cloudUrl || '(not configured)'}`);
      console.log(`  Device:           ${cfg.deviceName} (${cfg.deviceId})`);
      console.log(`  Privacy:          ${cfg.privacy}`);
      console.log(`  Hot Window:       ${cfg.hotDays}d / max ${cfg.hotMaxRequests} rows`);
      console.log(
        `  Last Sync:        ${state.lastSyncAt ? new Date(state.lastSyncAt * 1000).toISOString() : 'never'}`
      );
      console.log(`  Tracked Sessions: ${Object.keys(state.sessionSigs).length}`);
      console.log(`  Archived Months:  ${Object.keys(state.archiveMonthSigs).sort().join(', ') || '(none)'}`);
      break;
    }

    case 'help':
    default:
      printAgentHelp(cmdName);
      break;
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
  runAgentCli().catch((err) => {
    console.error('[aura-agent] Fatal error:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
