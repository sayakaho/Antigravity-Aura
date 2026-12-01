/**
 * Standalone headless HTTP server CLI for Aura Web Console.
 * Runs independently of Antigravity IDE / sidecar_sdk on a fixed loopback port (default 51980)
 * without requiring UI authentication tokens.
 */

import { ensureCliStatuslineBridge } from './cli-bridge';
import { DEFAULT_AURA_WEB_HOST, resolveAuraWebPort, startStandaloneWebServer } from './web-server';

function parseCliArgs(argv: string[]): { port?: number; host?: string; watch?: boolean } {
  const opts: { port?: number; host?: string; watch?: boolean } = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port' && argv[i + 1]) {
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
    }
  }
  return opts;
}

const cliOpts = parseCliArgs(process.argv.slice(2));
const targetPort = resolveAuraWebPort(cliOpts.port);
const targetHost = cliOpts.host || DEFAULT_AURA_WEB_HOST;

try {
  ensureCliStatuslineBridge({ webPort: targetPort });
  const handle = await startStandaloneWebServer(cliOpts);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(sig, () => {
      void handle.close().then(() => process.exit(0));
    });
  }
} catch (err) {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  if (code === 'EADDRINUSE') {
    try {
      const probe = await fetch(`http://${targetHost}:${targetPort}/api/status`);
      if (probe.ok) {
        console.log(
          `[Aura Web Server] Already running at http://${targetHost}:${targetPort}/web/ (reusing existing instance).`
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
