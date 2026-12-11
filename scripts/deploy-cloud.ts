/**
 * Builds and deploys Aura Cloud (Web Console + Pages Worker) using the official `cf` CLI.
 */

import { build } from 'bun';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = path.resolve(import.meta.dir, '..');
const WEB_DIST_DIR = path.join(ROOT_DIR, 'dist', 'server', 'web');
const CLOUD_DIST_DIR = path.join(ROOT_DIR, 'dist', 'cloud');
const PROJECT_NAME = process.env.AURA_CF_PAGES_PROJECT || 'aura-dashboard';
const BRANCH = process.env.AURA_CF_PAGES_BRANCH || 'main';

function runStep(cmd: string, args: string[]): void {
  const res = spawnSync(cmd, args, {
    cwd: ROOT_DIR,
    stdio: 'inherit'
  });
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(' ')}`);
  }
}

async function main(): Promise<void> {
  console.log('[Aura Cloud Deploy] Building web assets...');
  runStep('bun', ['run', 'scripts/build.ts', '--target=web']);

  const webHtml = fs.readFileSync(path.join(WEB_DIST_DIR, 'index.html'), 'utf8');
  const webJs = fs.readFileSync(path.join(WEB_DIST_DIR, 'web.js'), 'utf8');
  const webCss = fs.readFileSync(path.join(WEB_DIST_DIR, 'web.css'), 'utf8');
  const logoPath = path.join(WEB_DIST_DIR, 'logo.webp');
  const logoB64 = fs.existsSync(logoPath) ? fs.readFileSync(logoPath).toString('base64') : '';

  fs.mkdirSync(CLOUD_DIST_DIR, { recursive: true });
  console.log('[Aura Cloud Deploy] Bundling Pages _worker.js...');
  const workerRes = await build({
    entrypoints: [path.join(ROOT_DIR, 'src', 'cloud', 'pages-worker.ts')],
    outdir: CLOUD_DIST_DIR,
    naming: '_worker.js',
    target: 'browser',
    format: 'esm',
    minify: true,
    sourcemap: 'none',
    define: {
      __AURA_CLOUD_WEB_HTML__: JSON.stringify(webHtml),
      __AURA_CLOUD_WEB_JS__: JSON.stringify(webJs),
      __AURA_CLOUD_WEB_CSS__: JSON.stringify(webCss),
      __AURA_CLOUD_LOGO_B64__: JSON.stringify(logoB64)
    }
  });

  if (!workerRes.success) {
    throw new Error(`Worker bundle failed:\n${workerRes.logs.map(String).join('\n')}`);
  }

  const workerPath = path.join(CLOUD_DIST_DIR, '_worker.js');
  const sizeKb = (fs.statSync(workerPath).size / 1024).toFixed(1);
  console.log(`[Aura Cloud Deploy] Deploying ${workerPath} (${sizeKb} KB) via cf CLI...`);

  runStep('cf', [
    'pages',
    'deployments',
    'create',
    PROJECT_NAME,
    '--branch',
    BRANCH,
    '--manifest',
    '{}',
    '--worker-js',
    `@${workerPath}`
  ]);
}

main().catch((err) => {
  console.error('[Aura Cloud Deploy] Fatal error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
