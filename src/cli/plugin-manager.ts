import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomicSync } from '../server/paths';
import { resolveAuraHome } from './process-manager';

export type PluginTargetId = 'antigravity' | 'claude-code';

export interface PluginInstallOptions {
  copy?: boolean;
  force?: boolean;
  pluginOnly?: boolean;
  homeDir?: string;
  sourceBaseDir?: string;
  skipCliEnable?: boolean;
}

export interface PluginStatusEntry {
  id: PluginTargetId;
  installed: boolean;
  healthy: boolean;
  installPath: string;
  sourcePath: string | null;
  mode: 'symlink' | 'copy' | 'none';
  version?: string;
  mcpRegistered?: boolean;
}

export interface PluginActionResult {
  id: PluginTargetId;
  action: 'installed' | 'uninstalled' | 'skipped';
  installPath: string;
  sourcePath?: string;
  notes: string[];
}

export const ALL_PLUGIN_TARGETS: readonly PluginTargetId[] = ['antigravity', 'claude-code'];

export function parsePluginTargets(raw?: string): PluginTargetId[] {
  const normalized = (raw || 'all').trim().toLowerCase();
  if (!normalized || normalized === 'all') {
    return [...ALL_PLUGIN_TARGETS];
  }
  if (normalized === 'antigravity' || normalized === 'agy') {
    return ['antigravity'];
  }
  if (normalized === 'claude-code' || normalized === 'claude' || normalized === 'cc') {
    return ['claude-code'];
  }
  throw new Error(
    `Unknown plugin target "${raw}". Available: antigravity, claude-code, all.`
  );
}

export function resolveBundledPluginDir(
  id: PluginTargetId,
  sourceBaseDir?: string,
  homeDir = os.homedir()
): string | null {
  const currentDir = sourceBaseDir || path.dirname(fileURLToPath(import.meta.url));
  const auraHome = resolveAuraHome(process.env, homeDir);
  const candidates = [
    path.join(currentDir, 'plugins', id),
    path.resolve(currentDir, '../plugins', id),
    path.resolve(currentDir, '../../dist/plugins', id),
    path.join(auraHome, 'plugins', id)
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  return null;
}

export function getPluginInstallPath(id: PluginTargetId, homeDir = os.homedir()): string {
  if (id === 'antigravity') {
    return path.join(homeDir, '.gemini', 'config', 'plugins', 'aura-dashboard');
  }
  const claudeDir =
    homeDir === os.homedir() && process.env.CLAUDE_CONFIG_DIR?.trim()
      ? process.env.CLAUDE_CONFIG_DIR.trim()
      : path.join(homeDir, '.claude');
  return path.join(claudeDir, 'plugins', 'aura-bridge');
}

function getClaudeDirs(homeDir: string): {
  claudeDir: string;
  claudeJsonPath: string;
  commandsDir: string;
  skillsDir: string;
} {
  const claudeDir =
    homeDir === os.homedir() && process.env.CLAUDE_CONFIG_DIR?.trim()
      ? process.env.CLAUDE_CONFIG_DIR.trim()
      : path.join(homeDir, '.claude');
  return {
    claudeDir,
    claudeJsonPath: path.join(homeDir, '.claude.json'),
    commandsDir: path.join(claudeDir, 'commands'),
    skillsDir: path.join(claudeDir, 'skills')
  };
}

function copyDirRecursive(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function readInstalledPluginVersion(id: PluginTargetId, installPath: string): string | undefined {
  const manifestPath =
    id === 'antigravity'
      ? path.join(installPath, 'plugin.json')
      : path.join(installPath, '.claude-plugin', 'plugin.json');
  try {
    if (!fs.existsSync(manifestPath)) return undefined;
    const json = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { version?: string };
    return typeof json.version === 'string' ? json.version : undefined;
  } catch {
    return undefined;
  }
}

function removePathSafe(targetPath: string, allowDirectoryRemoval: boolean): void {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(targetPath);
  } catch {
    return;
  }
  if (st.isSymbolicLink() || st.isFile()) {
    fs.unlinkSync(targetPath);
    return;
  }
  if (st.isDirectory()) {
    if (!allowDirectoryRemoval) {
      throw new Error(
        `Existing directory at ${targetPath} is not a symlink. Pass --force to replace it.`
      );
    }
    fs.rmSync(targetPath, { recursive: true, force: true });
  }
}

function linkOrCopy(src: string, dest: string, copy: boolean, force: boolean): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  removePathSafe(dest, force);
  if (copy) {
    copyDirRecursive(src, dest);
  } else {
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(src, dest, linkType);
  }
}

function registerClaudeCodeBridge(
  installPath: string,
  homeDir: string,
  copy: boolean
): string[] {
  const notes: string[] = [];
  const { claudeJsonPath, commandsDir, skillsDir } = getClaudeDirs(homeDir);
  const mcpServerPath = path.join(installPath, 'mcp', 'server.mjs');

  let claudeJson: Record<string, any> = {};
  if (fs.existsSync(claudeJsonPath)) {
    try {
      claudeJson = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8')) as Record<string, any>;
    } catch {
      throw new Error(`Failed to parse existing ${claudeJsonPath}; refusing to overwrite.`);
    }
  }
  if (!claudeJson.mcpServers || typeof claudeJson.mcpServers !== 'object') {
    claudeJson.mcpServers = {};
  }
  claudeJson.mcpServers['aura-bridge'] = {
    type: 'stdio',
    command: 'node',
    args: [mcpServerPath]
  };
  writeFileAtomicSync(claudeJsonPath, JSON.stringify(claudeJson, null, 2) + '\n');
  notes.push(`Registered MCP server "aura-bridge" in ${claudeJsonPath}`);

  const srcCmd = path.join(installPath, 'commands', 'agy.md');
  if (fs.existsSync(srcCmd)) {
    fs.mkdirSync(commandsDir, { recursive: true });
    const destCmd = path.join(commandsDir, 'agy.md');
    removePathSafe(destCmd, true);
    if (copy) {
      fs.copyFileSync(srcCmd, destCmd);
    } else {
      fs.symlinkSync(srcCmd, destCmd);
    }
    notes.push(`Installed /agy command at ${destCmd}`);
  }

  const srcSkill = path.join(installPath, 'skills', 'antigravity-bridge');
  if (fs.existsSync(srcSkill)) {
    fs.mkdirSync(skillsDir, { recursive: true });
    const destSkill = path.join(skillsDir, 'antigravity-bridge');
    linkOrCopy(srcSkill, destSkill, copy, true);
    notes.push(`Installed antigravity-bridge skill at ${destSkill}`);
  }

  return notes;
}

function unregisterClaudeCodeBridge(homeDir: string): string[] {
  const notes: string[] = [];
  const { claudeJsonPath, commandsDir, skillsDir } = getClaudeDirs(homeDir);

  if (fs.existsSync(claudeJsonPath)) {
    try {
      const claudeJson = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8')) as Record<string, any>;
      if (claudeJson.mcpServers && 'aura-bridge' in claudeJson.mcpServers) {
        delete claudeJson.mcpServers['aura-bridge'];
        writeFileAtomicSync(claudeJsonPath, JSON.stringify(claudeJson, null, 2) + '\n');
        notes.push(`Removed MCP server "aura-bridge" from ${claudeJsonPath}`);
      }
    } catch {}
  }

  const destCmd = path.join(commandsDir, 'agy.md');
  try {
    if (fs.lstatSync(destCmd)) {
      fs.rmSync(destCmd, { recursive: true, force: true });
      notes.push(`Removed ${destCmd}`);
    }
  } catch {}

  const destSkill = path.join(skillsDir, 'antigravity-bridge');
  try {
    if (fs.lstatSync(destSkill)) {
      fs.rmSync(destSkill, { recursive: true, force: true });
      notes.push(`Removed ${destSkill}`);
    }
  } catch {}

  return notes;
}

export function installPlugin(
  id: PluginTargetId,
  opts: PluginInstallOptions = {}
): PluginActionResult {
  const homeDir = opts.homeDir || os.homedir();
  const sourcePath = resolveBundledPluginDir(id, opts.sourceBaseDir, homeDir);
  const installPath = getPluginInstallPath(id, homeDir);
  if (!sourcePath) {
    throw new Error(
      `Bundled plugin "${id}" not found. Reinstall Aura CLI or run "bun run build:plugins" in the source repo.`
    );
  }

  const copy = Boolean(opts.copy);
  const notes: string[] = [];
  const alreadyAuraInstalled = Boolean(readInstalledPluginVersion(id, installPath));
  linkOrCopy(sourcePath, installPath, copy, Boolean(opts.force) || alreadyAuraInstalled);

  if (id === 'antigravity') {
    if (!opts.skipCliEnable) {
      const res = spawnSync('agy', ['plugin', 'enable', 'aura-dashboard'], {
        encoding: 'utf8',
        stdio: 'pipe'
      });
      if (res.status === 0) {
        notes.push('Enabled plugin via `agy plugin enable aura-dashboard`.');
      } else {
        notes.push('Restart Antigravity IDE / CLI to activate the plugin.');
      }
    }
  } else if (id === 'claude-code' && !opts.pluginOnly) {
    notes.push(...registerClaudeCodeBridge(installPath, homeDir, copy));
  }

  return {
    id,
    action: 'installed',
    installPath,
    sourcePath,
    notes
  };
}

export function uninstallPlugin(
  id: PluginTargetId,
  opts: { homeDir?: string; force?: boolean } = {}
): PluginActionResult {
  const homeDir = opts.homeDir || os.homedir();
  const installPath = getPluginInstallPath(id, homeDir);
  const notes: string[] = [];

  let existed = false;
  try {
    fs.lstatSync(installPath);
    existed = true;
  } catch {}

  if (existed) {
    const isAuraDir = Boolean(readInstalledPluginVersion(id, installPath));
    removePathSafe(installPath, Boolean(opts.force) || isAuraDir);
  }

  if (id === 'claude-code') {
    notes.push(...unregisterClaudeCodeBridge(homeDir));
  }

  return {
    id,
    action: existed || notes.length > 0 ? 'uninstalled' : 'skipped',
    installPath,
    notes
  };
}

export function getPluginStatus(
  id: PluginTargetId,
  opts: { homeDir?: string; sourceBaseDir?: string } = {}
): PluginStatusEntry {
  const homeDir = opts.homeDir || os.homedir();
  const installPath = getPluginInstallPath(id, homeDir);
  const sourcePath = resolveBundledPluginDir(id, opts.sourceBaseDir, homeDir);

  let mode: 'symlink' | 'copy' | 'none' = 'none';
  let installed = false;
  let healthy = false;
  let version: string | undefined;

  try {
    const st = fs.lstatSync(installPath);
    installed = true;
    mode = st.isSymbolicLink() ? 'symlink' : 'copy';
    if (fs.existsSync(installPath)) {
      version = readInstalledPluginVersion(id, installPath);
      healthy = Boolean(version);
    }
  } catch {}

  let mcpRegistered: boolean | undefined;
  if (id === 'claude-code') {
    const { claudeJsonPath } = getClaudeDirs(homeDir);
    mcpRegistered = false;
    try {
      if (fs.existsSync(claudeJsonPath)) {
        const json = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8')) as Record<string, any>;
        mcpRegistered = Boolean(json?.mcpServers?.['aura-bridge']);
      }
    } catch {}
  }

  return {
    id,
    installed,
    healthy,
    installPath,
    sourcePath,
    mode,
    ...(version ? { version } : {}),
    ...(mcpRegistered !== undefined ? { mcpRegistered } : {})
  };
}
