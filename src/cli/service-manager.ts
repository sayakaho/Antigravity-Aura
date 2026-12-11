import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  getRoleLogFile,
  LOGS_DIR,
  resolveAuraHome,
  resolveSelfInvocation,
  stopBackgroundRole,
  type AuraRole
} from './process-manager';

export type ServiceScope = 'user' | 'system';

export interface ServiceUnitSpec {
  role: AuraRole;
  label: string;
  unitName: string;
  description: string;
  programArgs: string[];
  workingDirectory: string;
  logFile: string;
  env: Record<string, string>;
}

export interface ServiceStatusInfo {
  role: AuraRole;
  platform: NodeJS.Platform;
  supported: boolean;
  scope: ServiceScope;
  unitPath: string;
  installed: boolean;
  active: boolean;
  detail?: string;
}

const ROLE_DESCRIPTIONS: Record<AuraRole, string> = {
  local: 'Aura Local Telemetry Web Console',
  hub: 'Aura Self-Hosted Multi-Device Telemetry Hub',
  agent: 'Aura Telemetry Sync Agent Daemon'
};

export function getLaunchdLabel(role: AuraRole): string {
  return `dev.aura.${role}`;
}

export function getSystemdUnitName(role: AuraRole): string {
  return `aura-${role}.service`;
}

export function resolveServiceScope(
  requestedSystem: boolean,
  platform: NodeJS.Platform = process.platform
): ServiceScope {
  if (platform === 'linux' && (requestedSystem || (typeof process.getuid === 'function' && process.getuid() === 0))) {
    return 'system';
  }
  return 'user';
}

export function resolveServiceFilePath(
  role: AuraRole,
  scope: ServiceScope,
  platform: NodeJS.Platform = process.platform,
  homeDir = os.homedir()
): string {
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'LaunchAgents', `${getLaunchdLabel(role)}.plist`);
  }
  if (scope === 'system') {
    return path.join('/etc/systemd/system', getSystemdUnitName(role));
  }
  return path.join(homeDir, '.config', 'systemd', 'user', getSystemdUnitName(role));
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function renderLaunchdPlist(spec: ServiceUnitSpec): string {
  const argsXml = spec.programArgs
    .map((arg) => `      <string>${xmlEscape(arg)}</string>`)
    .join('\n');
  const envEntries = Object.entries(spec.env)
    .filter(([, v]) => Boolean(v))
    .map(
      ([k, v]) => `      <key>${xmlEscape(k)}</key>\n      <string>${xmlEscape(v)}</string>`
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>${xmlEscape(spec.label)}</string>
    <key>ProgramArguments</key>
    <array>
${argsXml}
    </array>
    <key>WorkingDirectory</key>
    <string>${xmlEscape(spec.workingDirectory)}</string>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <dict>
      <key>SuccessfulExit</key>
      <false/>
    </dict>
    <key>StandardOutPath</key>
    <string>${xmlEscape(spec.logFile)}</string>
    <key>StandardErrorPath</key>
    <string>${xmlEscape(spec.logFile)}</string>
    <key>EnvironmentVariables</key>
    <dict>
${envEntries}
    </dict>
  </dict>
</plist>
`;
}

function systemdQuote(arg: string): string {
  if (/^[A-Za-z0-9_./:=+-]+$/.test(arg)) return arg;
  return `"${arg.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function renderSystemdUnit(spec: ServiceUnitSpec, scope: ServiceScope): string {
  const execStart = spec.programArgs.map(systemdQuote).join(' ');
  const envLines = Object.entries(spec.env)
    .filter(([, v]) => Boolean(v))
    .map(([k, v]) => `Environment=${systemdQuote(`${k}=${v}`)}`)
    .join('\n');
  const wantedBy = scope === 'system' ? 'multi-user.target' : 'default.target';

  return `[Unit]
Description=${spec.description}
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${systemdQuote(spec.workingDirectory)}
ExecStart=${execStart}
Restart=on-failure
RestartSec=3
${envLines}
StandardOutput=append:${spec.logFile}
StandardError=append:${spec.logFile}

[Install]
WantedBy=${wantedBy}
`;
}

export function buildServiceUnitSpec(
  role: AuraRole,
  extraArgs: string[] = []
): ServiceUnitSpec {
  const invocation = resolveSelfInvocation();
  const roleArgs =
    role === 'local'
      ? ['start', '--foreground', ...extraArgs]
      : role === 'hub'
        ? ['hub', 'start', '--foreground', ...extraArgs]
        : ['agent', 'daemon', ...extraArgs];

  const env: Record<string, string> = {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: os.homedir(),
    AURA_HOME: resolveAuraHome()
  };
  if (process.env.AURA_CONFIG_DIR) env.AURA_CONFIG_DIR = process.env.AURA_CONFIG_DIR;
  if (process.env.AURA_CACHE_DIR) env.AURA_CACHE_DIR = process.env.AURA_CACHE_DIR;

  return {
    role,
    label: getLaunchdLabel(role),
    unitName: getSystemdUnitName(role),
    description: ROLE_DESCRIPTIONS[role],
    programArgs: [invocation.execPath, ...invocation.baseArgs, ...roleArgs],
    workingDirectory: path.dirname(invocation.scriptPath),
    logFile: getRoleLogFile(role),
    env
  };
}

function runCmd(cmd: string, args: string[]): { status: number; stdout: string; stderr: string } {
  const res = spawnSync(cmd, args, { encoding: 'utf8' });
  return {
    status: res.status ?? 1,
    stdout: (res.stdout || '').trim(),
    stderr: (res.stderr || '').trim()
  };
}

export async function installSystemService(
  role: AuraRole,
  opts: { system?: boolean; extraArgs?: string[] } = {}
): Promise<ServiceStatusInfo> {
  const platform = process.platform;
  if (platform !== 'darwin' && platform !== 'linux') {
    throw new Error(
      `System service installation is supported on macOS (launchd) and Linux (systemd). Current platform: ${platform}.`
    );
  }

  const scope = resolveServiceScope(Boolean(opts.system), platform);
  const unitPath = resolveServiceFilePath(role, scope, platform);
  const spec = buildServiceUnitSpec(role, opts.extraArgs);

  await stopBackgroundRole(role);
  fs.mkdirSync(LOGS_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(unitPath), { recursive: true });

  if (platform === 'darwin') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
    const domain = `gui/${uid}`;
    runCmd('launchctl', ['bootout', `${domain}/${spec.label}`]);
    fs.writeFileSync(unitPath, renderLaunchdPlist(spec), 'utf8');
    const boot = runCmd('launchctl', ['bootstrap', domain, unitPath]);
    if (boot.status !== 0) {
      throw new Error(`launchctl bootstrap failed: ${boot.stderr || boot.stdout}`);
    }
    runCmd('launchctl', ['kickstart', '-k', `${domain}/${spec.label}`]);
    return getSystemServiceStatus(role, { system: opts.system });
  }

  fs.writeFileSync(unitPath, renderSystemdUnit(spec, scope), 'utf8');
  const ctlArgs = scope === 'system' ? [] : ['--user'];
  const reload = runCmd('systemctl', [...ctlArgs, 'daemon-reload']);
  if (reload.status !== 0) {
    throw new Error(`systemctl daemon-reload failed: ${reload.stderr || reload.stdout}`);
  }
  const enable = runCmd('systemctl', [...ctlArgs, 'enable', '--now', spec.unitName]);
  if (enable.status !== 0) {
    throw new Error(`systemctl enable --now failed: ${enable.stderr || enable.stdout}`);
  }
  return getSystemServiceStatus(role, { system: opts.system });
}

export async function uninstallSystemService(
  role: AuraRole,
  opts: { system?: boolean } = {}
): Promise<{ removed: boolean; unitPath: string }> {
  const platform = process.platform;
  const scope = resolveServiceScope(Boolean(opts.system), platform);
  const unitPath = resolveServiceFilePath(role, scope, platform);

  if (platform === 'darwin') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
    runCmd('launchctl', ['bootout', `gui/${uid}/${getLaunchdLabel(role)}`]);
  } else if (platform === 'linux') {
    const ctlArgs = scope === 'system' ? [] : ['--user'];
    runCmd('systemctl', [...ctlArgs, 'disable', '--now', getSystemdUnitName(role)]);
  }

  const existed = fs.existsSync(unitPath);
  if (existed) {
    fs.unlinkSync(unitPath);
  }
  if (platform === 'linux') {
    const ctlArgs = scope === 'system' ? [] : ['--user'];
    runCmd('systemctl', [...ctlArgs, 'daemon-reload']);
  }

  return { removed: existed, unitPath };
}

export async function restartSystemService(
  role: AuraRole,
  opts: { system?: boolean } = {}
): Promise<ServiceStatusInfo> {
  const platform = process.platform;
  const scope = resolveServiceScope(Boolean(opts.system), platform);
  if (platform === 'darwin') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
    const res = runCmd('launchctl', ['kickstart', '-k', `gui/${uid}/${getLaunchdLabel(role)}`]);
    if (res.status !== 0) {
      throw new Error(`launchctl kickstart failed: ${res.stderr || res.stdout}`);
    }
  } else if (platform === 'linux') {
    const ctlArgs = scope === 'system' ? [] : ['--user'];
    const res = runCmd('systemctl', [...ctlArgs, 'restart', getSystemdUnitName(role)]);
    if (res.status !== 0) {
      throw new Error(`systemctl restart failed: ${res.stderr || res.stdout}`);
    }
  } else {
    throw new Error(`System service restart is not supported on ${platform}.`);
  }
  return getSystemServiceStatus(role, { system: opts.system });
}

export function getSystemServiceStatus(
  role: AuraRole,
  opts: { system?: boolean } = {}
): ServiceStatusInfo {
  const platform = process.platform;
  const supported = platform === 'darwin' || platform === 'linux';
  const scope = resolveServiceScope(Boolean(opts.system), platform);
  const unitPath = resolveServiceFilePath(role, scope, platform);
  const installed = supported && fs.existsSync(unitPath);

  if (!supported) {
    return { role, platform, supported: false, scope, unitPath, installed: false, active: false };
  }

  if (platform === 'darwin') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
    const res = runCmd('launchctl', ['print', `gui/${uid}/${getLaunchdLabel(role)}`]);
    const active = res.status === 0 && /state\s*=\s*running/i.test(res.stdout);
    return {
      role,
      platform,
      supported: true,
      scope,
      unitPath,
      installed,
      active,
      detail: active ? 'running (launchd)' : installed ? 'loaded/stopped (launchd)' : 'not installed'
    };
  }

  const ctlArgs = scope === 'system' ? [] : ['--user'];
  const res = runCmd('systemctl', [...ctlArgs, 'is-active', getSystemdUnitName(role)]);
  const active = res.status === 0 && res.stdout === 'active';
  return {
    role,
    platform,
    supported: true,
    scope,
    unitPath,
    installed,
    active,
    detail: active ? `active (systemd ${scope})` : installed ? `${res.stdout || 'inactive'} (systemd ${scope})` : 'not installed'
  };
}
