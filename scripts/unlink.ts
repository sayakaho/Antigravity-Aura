import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = os.homedir();
const harnessArg = process.argv.find((a) => a.startsWith('--harness='));
const harnessId = (harnessArg ? harnessArg.slice('--harness='.length) : 'antigravity').trim().toLowerCase();

const HARNESS_PLUGIN_DIRS: Record<string, string> = {
  antigravity: path.join(home, '.gemini', 'config', 'plugins')
};

const pluginsDir = HARNESS_PLUGIN_DIRS[harnessId];
if (!pluginsDir) {
  console.error(`[Aura Unlink] No plugin directory configured for harness "${harnessId}".`);
  process.exit(1);
}

const targetLink = path.join(pluginsDir, 'aura-dashboard');

if (fs.existsSync(targetLink)) {
  try {
    const stat = fs.lstatSync(targetLink);
    if (stat.isSymbolicLink()) {
      fs.unlinkSync(targetLink);
      console.log(`[Aura Unlink] Successfully unlinked: ${targetLink}`);
    } else {
      console.warn(`[Aura Unlink] ${targetLink} is not a symlink. Skipping for safety.`);
    }
  } catch (err) {
    console.error('[Aura Unlink] Error unlinking:', err);
  }
} else {
  console.log('[Aura Unlink] No existing plugin link found.');
}
