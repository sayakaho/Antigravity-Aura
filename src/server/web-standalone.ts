/**
 * Standalone Aura Server CLI.
 *
 * Supports two runtime modes:
 *  - `local` (default): Reads local AI harness data directly on 127.0.0.1:51980 (no cloud/agent needed).
 *  - `hub` (aliases: `remote`, `cloud`): Self-hosted remote aggregation server backed by local SQLite
 *    and filesystem storage for multi-device `aura-agent` sync on any standard server (no Cloudflare required).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_HUB_HOST, startSelfHostedHubServer } from '../cloud/node-server';
import { ensureCliStatuslineBridge } from './cli-bridge';
import { DEFAULT_AURA_WEB_HOST, resolveAuraWebPort, startStandaloneWebServer } from './web-server';

export type ServerRuntimeMode = 'local' | 'hub';

export interface ParsedServerCliArgs {
  mode: ServerRuntimeMode;
  help: boolean;
  port?: number;
  host?: string;
  watch?: boolean;
  dataDir?: string;
  webDir?: string;
  ingestToken?: string;
  viewToken?: string;
}

function normalizeServerMode(raw: string | undefined): ServerRuntimeMode {
  const val = (raw || '').trim().toLowerCase();
  if (val === 'hub' || val === 'remote' || val === 'cloud') {
    return 'hub';
  }
  return 'local';
}

export function parseServerCliArgs(
  argv: string[],
  env: Record<string, string | undefined> = process.env
): ParsedServerCliArgs {
  const opts: ParsedServerCliArgs = {
    mode: normalizeServerMode(env.AURA_SERVER_MODE),
    help: false
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === 'local' || arg === 'hub' || arg === 'remote' || arg === 'cloud') {
      opts.mode = normalizeServerMode(arg);
    } else if (arg === '--mode' && argv[i + 1]) {
      opts.mode = normalizeServerMode(argv[++i]);
    } else if (arg.startsWith('--mode=')) {
      opts.mode = normalizeServerMode(arg.slice('--mode='.length));
    } else if (arg === '--port' && argv[i + 1]) {
      const p = Number(argv[++i]);
      if (Number.isInteger(p) && p > 0) opts.port = p;
    } else if (arg.startsWith('--port=')) {
      const p = Number(arg.slice('--port='.length));
      if (Number.isInteger(p) && p > 0) opts.port = p;
    } else if (arg === '--host' && argv[i + 1]) {
      opts.host = argv[++i];
    } else if (arg.startsWith('--host=')) {
      opts.host = arg.slice('--host='.length);
    } else if (arg === '--no-watch') {
      opts.watch = false;
    } else if (arg === '--data-dir' && argv[i + 1]) {
      opts.dataDir = argv[++i];
    } else if (arg.startsWith('--data-dir=')) {
      opts.dataDir = arg.slice('--data-dir='.length);
    } else if (arg === '--web-dir' && argv[i + 1]) {
      opts.webDir = argv[++i];
    } else if (arg.startsWith('--web-dir=')) {
      opts.webDir = arg.slice('--web-dir='.length);
    } else if (arg === '--ingest-token' && argv[i + 1]) {
      opts.ingestToken = argv[++i];
    } else if (arg.startsWith('--ingest-token=')) {
      opts.ingestToken = arg.slice('--ingest-token='.length);
    } else if (arg === '--view-token' && argv[i + 1]) {
      opts.viewToken = argv[++i];
    } else if (arg.startsWith('--view-token=')) {
      opts.viewToken = arg.slice('--view-token='.length);
    }
  }

  return opts;
}

function printHelp(): void {
  console.log(`Aura Server — Local Telemetry Console & Self-Hosted Remote Hub

Usage:
  # 1. Pure Local Mode (default — reads local IDE/CLI/Claude Code data, no cloud or agent needed)
  aura-server [--port 51980] [--host 127.0.0.1] [--no-watch]

  # 2. Self-Hosted Hub Mode (standard server for multi-device aura-agent sync, no Cloudflare needed)
  aura-server hub --ingest-token <secret> [--view-token <secret>] [--host 0.0.0.0] [--port 51980] [--data-dir <dir>]
  aura-server --mode hub --ingest-token <secret> [--view-token <secret>]

Environment variables:
  AURA_SERVER_MODE   local | hub (default: local)
  AURA_HOST          Bind address (local default: 127.0.0.1, hub default: 0.0.0.0)
  AURA_PORT          Listening port (default: 51980, also checks AURA_WEB_PORT / PORT)
  AURA_DATA_DIR      Hub SQLite & object storage directory (hub mode only)
  AURA_INGEST_TOKEN  Required bearer token for aura-agent ingestion (alias: INGEST_TOKEN)
  AURA_VIEW_TOKEN    Optional dashboard access token (alias: VIEW_TOKEN)
`);
}

export async function runServerCli(argv: string[] = process.argv.slice(2)): Promise<void> {
  const cliOpts = parseServerCliArgs(argv);

  if (cliOpts.help) {
    printHelp();
    process.exit(0);
  }

  if (cliOpts.mode === 'hub') {
    const targetHost = cliOpts.host || process.env.AURA_HOST || DEFAULT_HUB_HOST;
    try {
      const handle = await startSelfHostedHubServer({
        host: targetHost,
        port: cliOpts.port,
        dataDir: cliOpts.dataDir,
        webDir: cliOpts.webDir,
        ingestToken: cliOpts.ingestToken,
        viewToken: cliOpts.viewToken
      });
      for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
        process.on(sig, () => {
          void handle.close().then(() => process.exit(0));
        });
      }
    } catch (err) {
      console.error(
        '[Aura Hub Server] Fatal startup error:',
        err instanceof Error ? err.message : err
      );
      process.exit(1);
    }
    return;
  }

  const targetPort = resolveAuraWebPort(cliOpts.port);
  const targetHost = cliOpts.host || process.env.AURA_HOST || DEFAULT_AURA_WEB_HOST;

  try {
    ensureCliStatuslineBridge({ webPort: targetPort });
    const handle = await startStandaloneWebServer({
      port: cliOpts.port,
      host: targetHost,
      watch: cliOpts.watch
    });
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
      process.on(sig, () => {
        void handle.close().then(() => process.exit(0));
      });
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'EADDRINUSE') {
      try {
        const probeHost = targetHost === '0.0.0.0' ? '127.0.0.1' : targetHost;
        const probe = await fetch(`http://${probeHost}:${targetPort}/api/status`);
        if (probe.ok) {
          console.log(
            `[Aura Web Server] Already running at http://${probeHost}:${targetPort}/web/ (reusing existing instance).`
          );
          process.exit(0);
        }
      } catch {}
      console.error(`[Aura Web Server] Port ${targetPort} is already in use on ${targetHost}.`);
      process.exit(1);
    }
    console.error('[Aura Web Server] Fatal startup error:', err);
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
  void runServerCli();
}
