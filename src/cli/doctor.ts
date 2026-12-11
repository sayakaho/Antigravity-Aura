import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_CONFIG_PATH, loadAgentConfig } from '../agent/config';
import {
  ANTIGRAVITY_CLI_DATA_DIR,
  ANTIGRAVITY_DATA_DIR,
  AURA_CACHE_DIR,
  AURA_CONFIG_DIR,
  CLAUDE_CODE_DATA_DIR,
  DEFAULT_CORE_WEB_PORT
} from '../server/paths';
import { HUB_CONFIG_PATH, resolveEffectiveHubConfig } from './hub-config';
import { ALL_PLUGIN_TARGETS, getPluginStatus } from './plugin-manager';
import {
  getRoleRuntimeStatus,
  probeHttpStatus,
  resolveAuraHome,
  type AuraRole
} from './process-manager';
import { getSystemServiceStatus } from './service-manager';

export interface DoctorCheckItem {
  name: string;
  ok: boolean;
  level: 'ok' | 'warn' | 'fail';
  detail: string;
}

async function detectSqliteSupport(cliDir: string): Promise<{ ok: boolean; detail: string }> {
  if (typeof (globalThis as Record<string, unknown>).Bun !== 'undefined') {
    return { ok: true, detail: 'bun:sqlite (native)' };
  }
  try {
    await import('node:sqlite');
    return { ok: true, detail: 'node:sqlite (native)' };
  } catch {
    const wasmCandidates = [
      path.join(cliDir, 'sql-wasm.wasm'),
      path.resolve(cliDir, '../../node_modules/sql.js/dist/sql-wasm.wasm')
    ];
    for (const wasm of wasmCandidates) {
      if (fs.existsSync(wasm)) {
        return { ok: true, detail: `sql.js WASM fallback (${wasm})` };
      }
    }
    return { ok: false, detail: 'Neither node:sqlite nor sql-wasm.wasm found' };
  }
}

export async function runDoctorChecks(): Promise<DoctorCheckItem[]> {
  const checks: DoctorCheckItem[] = [];
  const isBun = typeof (globalThis as Record<string, unknown>).Bun !== 'undefined';
  const runtimeVersion = isBun
    ? `Bun ${(globalThis as any).Bun.version}`
    : `Node ${process.version}`;
  const nodeMajor = Number(process.versions.node?.split('.')[0] || 0);
  const runtimeOk = isBun || nodeMajor >= 18;
  checks.push({
    name: 'Runtime',
    ok: runtimeOk,
    level: runtimeOk ? 'ok' : 'fail',
    detail: runtimeOk ? runtimeVersion : `${runtimeVersion} (requires Node >= 18 or Bun >= 1.2)`
  });

  const cliDir = path.dirname(fileURLToPath(import.meta.url));
  const sqlite = await detectSqliteSupport(cliDir);
  checks.push({
    name: 'SQLite Driver',
    ok: sqlite.ok,
    level: sqlite.ok ? 'ok' : 'fail',
    detail: sqlite.detail
  });

  const webCandidates = [
    path.join(cliDir, 'web', 'index.html'),
    path.resolve(cliDir, '../../dist/server/web/index.html'),
    path.join(resolveAuraHome(), 'web', 'index.html')
  ];
  const webFound = webCandidates.find((p) => fs.existsSync(p));
  checks.push({
    name: 'Web UI Bundle',
    ok: Boolean(webFound),
    level: webFound ? 'ok' : 'warn',
    detail: webFound ? path.dirname(webFound) : 'Not built or missing web/index.html'
  });

  checks.push({
    name: 'Storage Dirs',
    ok: true,
    level: 'ok',
    detail: `config=${AURA_CONFIG_DIR}, cache=${AURA_CACHE_DIR}`
  });

  const dataSources: string[] = [];
  if (fs.existsSync(ANTIGRAVITY_DATA_DIR)) dataSources.push('Antigravity IDE');
  if (fs.existsSync(ANTIGRAVITY_CLI_DATA_DIR)) dataSources.push('Antigravity CLI');
  if (fs.existsSync(path.join(CLAUDE_CODE_DATA_DIR, 'projects'))) dataSources.push('Claude Code');
  checks.push({
    name: 'Local Data Sources',
    ok: dataSources.length > 0,
    level: dataSources.length > 0 ? 'ok' : 'warn',
    detail:
      dataSources.length > 0
        ? dataSources.join(', ')
        : 'No local Antigravity or Claude Code telemetry directories found yet'
  });

  const hubCfg = resolveEffectiveHubConfig();
  const roles: AuraRole[] = ['local', 'hub', 'agent'];
  for (const role of roles) {
    const rt = await getRoleRuntimeStatus(
      role,
      role === 'hub'
        ? { host: hubCfg.host, port: hubCfg.port }
        : role === 'local'
          ? { port: DEFAULT_CORE_WEB_PORT }
          : {}
    );
    const svc = getSystemServiceStatus(role);
    const parts: string[] = [];
    parts.push(rt.running ? `running (pid=${rt.pid ?? 'external'}${rt.url ? `, ${rt.url}` : ''})` : 'stopped');
    if (svc.installed) {
      parts.push(`service=${svc.detail}`);
    }
    checks.push({
      name: `Role: ${role}`,
      ok: true,
      level: 'ok',
      detail: parts.join(' | ')
    });
  }

  if (fs.existsSync(HUB_CONFIG_PATH)) {
    checks.push({
      name: 'Hub Config',
      ok: Boolean(hubCfg.ingestToken),
      level: hubCfg.ingestToken ? 'ok' : 'warn',
      detail: `${HUB_CONFIG_PATH} (${hubCfg.host}:${hubCfg.port}, data=${hubCfg.dataDir})`
    });
  }

  const agentCfg = loadAgentConfig();
  if (fs.existsSync(AGENT_CONFIG_PATH) || agentCfg.cloudUrl) {
    let reachDetail = 'not configured';
    let reachOk = false;
    if (agentCfg.cloudUrl) {
      const probe = await probeHttpStatus(agentCfg.cloudUrl, 1500);
      reachOk = probe.ok;
      reachDetail = probe.ok
        ? `${agentCfg.cloudUrl} (reachable)`
        : `${agentCfg.cloudUrl} (unreachable or protected)`;
    }
    checks.push({
      name: 'Agent Remote Hub',
      ok: reachOk,
      level: reachOk ? 'ok' : 'warn',
      detail: reachDetail
    });
  }

  for (const pluginId of ALL_PLUGIN_TARGETS) {
    const st = getPluginStatus(pluginId);
    const detail = st.installed
      ? `${st.mode} v${st.version || 'unknown'} -> ${st.installPath}${
          st.mcpRegistered !== undefined ? ` (mcp=${st.mcpRegistered ? 'yes' : 'no'})` : ''
        }`
      : 'not installed';
    checks.push({
      name: `Plugin: ${pluginId}`,
      ok: !st.installed || st.healthy,
      level: !st.installed ? 'ok' : st.healthy ? 'ok' : 'warn',
      detail
    });
  }

  return checks;
}

export function printDoctorReport(checks: DoctorCheckItem[]): void {
  console.log('Aura Doctor\n');
  for (const item of checks) {
    const badge = item.level === 'ok' ? '[OK]  ' : item.level === 'warn' ? '[WARN]' : '[FAIL]';
    console.log(`  ${badge} ${item.name.padEnd(20)} ${item.detail}`);
  }
}
