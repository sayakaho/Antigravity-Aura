import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getHarnessPluginTarget, listHarnessPluginTargetIds } from '../src/harness-targets/targets';

const home = os.homedir();
const harnessArg = process.argv.find((a) => a.startsWith('--harness='));
const harnessId = (harnessArg ? harnessArg.slice('--harness='.length) : 'antigravity').trim().toLowerCase();

const target = getHarnessPluginTarget(harnessId);
if (!target) {
  console.error(
    `[Aura Link] Unknown harness "${harnessId}". Available: ${listHarnessPluginTargetIds().join(', ')}`
  );
  process.exit(1);
}

const HARNESS_PLUGIN_DIRS: Record<string, string> = {
  antigravity: path.join(home, '.gemini', 'config', 'plugins')
};

const pluginsDir = HARNESS_PLUGIN_DIRS[harnessId];
if (!pluginsDir) {
  console.error(`[Aura Link] No plugin installation directory configured for harness "${harnessId}".`);
  process.exit(1);
}

const targetLink = path.join(pluginsDir, 'aura-dashboard');
const distPath = path.resolve(import.meta.dir, '..', 'dist', target.outputSubdir);

if (!fs.existsSync(distPath)) {
  console.error(
    `[Aura Link] ${distPath} does not exist. Please run "bun run build -- --target=plugin:${harnessId}" first.`
  );
  process.exit(1);
}

if (!fs.existsSync(pluginsDir)) {
  fs.mkdirSync(pluginsDir, { recursive: true });
}

if (fs.existsSync(targetLink)) {
  try {
    const stat = fs.lstatSync(targetLink);
    if (stat.isSymbolicLink()) {
      fs.unlinkSync(targetLink);
    }
  } catch (err) {
    console.error('[Aura Link] Failed to remove existing symlink:', err);
  }
}

try {
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(distPath, targetLink, linkType);
  console.log(`[Aura Link] Successfully linked ${target.displayName} plugin: ${targetLink} -> ${distPath}`);
  console.log(`[Aura Link] Please restart ${target.displayName} to load the plugin.`);
} catch (err) {
  console.error('[Aura Link] Symlink creation failed:', err);
  process.exit(1);
}
