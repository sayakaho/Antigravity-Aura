import { afterEach, describe, expect, test } from 'bun:test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  generateSecureToken,
  resolveEffectiveHubConfig,
  saveHubConfig
} from '../src/cli/hub-config';
import { parseCliArgs } from '../src/cli/index';
import {
  getPluginInstallPath,
  getPluginStatus,
  installPlugin,
  parsePluginTargets,
  uninstallPlugin
} from '../src/cli/plugin-manager';
import {
  clearRolePidRecord,
  readRolePidRecord,
  writeRolePidRecord
} from '../src/cli/process-manager';
import {
  renderLaunchdPlist,
  renderSystemdUnit,
  resolveServiceFilePath
} from '../src/cli/service-manager';
import { verifySha256File } from '../src/cli/upgrade';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Aura CLI argument parsing', () => {
  test('parses positional args, value flags, boolean flags, and short options', () => {
    const parsed = parseCliArgs([
      'hub',
      'start',
      '--port',
      '52000',
      '--host=0.0.0.0',
      '-f',
      '-n',
      '120',
      '--no-watch'
    ]);
    expect(parsed.positional).toEqual(['hub', 'start']);
    expect(parsed.flags.port).toBe('52000');
    expect(parsed.flags.host).toBe('0.0.0.0');
    expect(parsed.flags.foreground).toBe(true);
    expect(parsed.flags.follow).toBe(true);
    expect(parsed.flags.lines).toBe('120');
    expect(parsed.flags['no-watch']).toBe(true);
  });
});

describe('Hub config persistence and precedence', () => {
  test('merges CLI overrides > env > hub.json > defaults', () => {
    const dir = makeTempDir('aura-hub-cfg-');
    const cfgPath = path.join(dir, 'hub.json');
    const token = generateSecureToken(24);
    expect(token.length).toBeGreaterThanOrEqual(30);

    saveHubConfig(
      {
        host: '127.0.0.1',
        port: 51988,
        dataDir: path.join(dir, 'data'),
        ingestToken: token,
        viewToken: 'file-view'
      },
      cfgPath
    );

    const fromFile = resolveEffectiveHubConfig({}, {}, cfgPath);
    expect(fromFile.host).toBe('127.0.0.1');
    expect(fromFile.port).toBe(51988);
    expect(fromFile.ingestToken).toBe(token);
    expect(fromFile.viewToken).toBe('file-view');

    const withEnv = resolveEffectiveHubConfig(
      {},
      { AURA_PORT: '53000', AURA_VIEW_TOKEN: 'env-view' },
      cfgPath
    );
    expect(withEnv.port).toBe(53000);
    expect(withEnv.viewToken).toBe('env-view');

    const withCli = resolveEffectiveHubConfig(
      { host: '0.0.0.0', port: 54000, ingestToken: 'cli-ingest' },
      { AURA_PORT: '53000', AURA_INGEST_TOKEN: 'env-ingest' },
      cfgPath
    );
    expect(withCli.host).toBe('0.0.0.0');
    expect(withCli.port).toBe(54000);
    expect(withCli.ingestToken).toBe('cli-ingest');
  });
});

describe('Service unit rendering (launchd & systemd)', () => {
  const sampleSpec = {
    role: 'hub' as const,
    label: 'dev.aura.hub',
    unitName: 'aura-hub.service',
    description: 'Aura Self-Hosted Multi-Device Telemetry Hub',
    programArgs: ['/usr/local/bin/node', '/opt/aura/aura.mjs', 'hub', 'start', '--foreground'],
    workingDirectory: '/opt/aura',
    logFile: '/var/log/aura/hub.log',
    env: {
      PATH: '/usr/local/bin:/usr/bin:/bin',
      AURA_HOME: '/opt/aura'
    }
  };

  test('renders valid macOS launchd plist with XML escaping', () => {
    const plist = renderLaunchdPlist({
      ...sampleSpec,
      env: { ...sampleSpec.env, CUSTOM: 'a&b<c>' }
    });
    expect(plist).toContain('<string>dev.aura.hub</string>');
    expect(plist).toContain('<string>--foreground</string>');
    expect(plist).toContain('<string>a&amp;b&lt;c&gt;</string>');
    expect(plist).toContain('<key>RunAtLoad</key>');
  });

  test('renders systemd units for user and system scopes', () => {
    const userUnit = renderSystemdUnit(sampleSpec, 'user');
    expect(userUnit).toContain('ExecStart=/usr/local/bin/node /opt/aura/aura.mjs hub start --foreground');
    expect(userUnit).toContain('WantedBy=default.target');
    expect(userUnit).toContain('StandardOutput=append:/var/log/aura/hub.log');

    const sysUnit = renderSystemdUnit(sampleSpec, 'system');
    expect(sysUnit).toContain('WantedBy=multi-user.target');
  });

  test('resolves platform-specific service file paths', () => {
    expect(resolveServiceFilePath('local', 'user', 'darwin', '/Users/alice')).toBe(
      '/Users/alice/Library/LaunchAgents/dev.aura.local.plist'
    );
    expect(resolveServiceFilePath('hub', 'system', 'linux', '/root')).toBe(
      '/etc/systemd/system/aura-hub.service'
    );
    expect(resolveServiceFilePath('agent', 'user', 'linux', '/home/bob')).toBe(
      '/home/bob/.config/systemd/user/aura-agent.service'
    );
  });
});

describe('Plugin manager lifecycle (isolated sandbox)', () => {
  function setupFakeBundle(baseDir: string): void {
    const agyDir = path.join(baseDir, 'plugins', 'antigravity');
    fs.mkdirSync(agyDir, { recursive: true });
    fs.writeFileSync(
      path.join(agyDir, 'plugin.json'),
      JSON.stringify({ name: 'aura-dashboard', version: '0.5.4' }),
      'utf8'
    );

    const ccDir = path.join(baseDir, 'plugins', 'claude-code');
    fs.mkdirSync(path.join(ccDir, '.claude-plugin'), { recursive: true });
    fs.mkdirSync(path.join(ccDir, 'mcp'), { recursive: true });
    fs.mkdirSync(path.join(ccDir, 'commands'), { recursive: true });
    fs.mkdirSync(path.join(ccDir, 'skills', 'antigravity-bridge'), { recursive: true });
    fs.writeFileSync(
      path.join(ccDir, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: 'aura-bridge', version: '0.5.4' }),
      'utf8'
    );
    fs.writeFileSync(path.join(ccDir, 'mcp', 'server.mjs'), 'export {};\n', 'utf8');
    fs.writeFileSync(path.join(ccDir, 'commands', 'agy.md'), '# agy\n', 'utf8');
    fs.writeFileSync(
      path.join(ccDir, 'skills', 'antigravity-bridge', 'SKILL.md'),
      '# skill\n',
      'utf8'
    );
  }

  test('parses plugin target aliases', () => {
    expect(parsePluginTargets('all')).toEqual(['antigravity', 'claude-code']);
    expect(parsePluginTargets('agy')).toEqual(['antigravity']);
    expect(parsePluginTargets('cc')).toEqual(['claude-code']);
    expect(() => parsePluginTargets('unknown')).toThrow();
  });

  test('installs, inspects, and cleanly uninstalls Antigravity and Claude Code plugins', () => {
    const homeDir = makeTempDir('aura-home-');
    const bundleDir = makeTempDir('aura-bundle-');
    setupFakeBundle(bundleDir);

    const claudeJsonPath = path.join(homeDir, '.claude.json');
    fs.writeFileSync(
      claudeJsonPath,
      JSON.stringify({ mcpServers: { existing: { command: 'echo' } }, theme: 'dark' }),
      'utf8'
    );

    const agyRes = installPlugin('antigravity', {
      homeDir,
      sourceBaseDir: bundleDir,
      skipCliEnable: true
    });
    expect(agyRes.action).toBe('installed');
    expect(fs.existsSync(getPluginInstallPath('antigravity', homeDir))).toBe(true);

    const ccRes = installPlugin('claude-code', {
      homeDir,
      sourceBaseDir: bundleDir
    });
    expect(ccRes.action).toBe('installed');

    const agyStatus = getPluginStatus('antigravity', { homeDir, sourceBaseDir: bundleDir });
    expect(agyStatus.installed).toBe(true);
    expect(agyStatus.healthy).toBe(true);
    expect(agyStatus.version).toBe('0.5.4');
    expect(agyStatus.mode).toBe('symlink');

    const ccStatus = getPluginStatus('claude-code', { homeDir, sourceBaseDir: bundleDir });
    expect(ccStatus.installed).toBe(true);
    expect(ccStatus.healthy).toBe(true);
    expect(ccStatus.mcpRegistered).toBe(true);
    expect(fs.existsSync(path.join(homeDir, '.claude', 'commands', 'agy.md'))).toBe(true);
    expect(
      fs.existsSync(path.join(homeDir, '.claude', 'skills', 'antigravity-bridge', 'SKILL.md'))
    ).toBe(true);

    const afterInstallJson = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8'));
    expect(afterInstallJson.mcpServers.existing).toEqual({ command: 'echo' });
    expect(afterInstallJson.mcpServers['aura-bridge'].command).toBe('node');
    expect(afterInstallJson.theme).toBe('dark');

    uninstallPlugin('claude-code', { homeDir });
    uninstallPlugin('antigravity', { homeDir });

    const afterUninstallJson = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8'));
    expect(afterUninstallJson.mcpServers.existing).toEqual({ command: 'echo' });
    expect(afterUninstallJson.mcpServers['aura-bridge']).toBeUndefined();
    expect(getPluginStatus('antigravity', { homeDir, sourceBaseDir: bundleDir }).installed).toBe(
      false
    );
    expect(getPluginStatus('claude-code', { homeDir, sourceBaseDir: bundleDir }).installed).toBe(
      false
    );
  });
});

describe('Process PID records & SHA256 verification', () => {
  test('reads, writes, and clears JSON PID records', () => {
    const runDir = makeTempDir('aura-run-');
    writeRolePidRecord(
      { pid: 99999, role: 'hub', host: '0.0.0.0', port: 51980, startedAt: 1700000000000 },
      runDir
    );
    const read = readRolePidRecord('hub', runDir);
    expect(read?.pid).toBe(99999);
    expect(read?.port).toBe(51980);

    clearRolePidRecord('hub', runDir);
    expect(readRolePidRecord('hub', runDir)).toBeNull();
  });

  test('verifies SHA256 archive checksums accurately', () => {
    const dir = makeTempDir('aura-sha-');
    const file = path.join(dir, 'aura.tar.gz');
    const payload = Buffer.from('aura-cli-release-archive-payload');
    fs.writeFileSync(file, payload);
    const digest = crypto.createHash('sha256').update(payload).digest('hex');

    expect(verifySha256File(file, `${digest}  aura.tar.gz\n`)).toBe(true);
    expect(verifySha256File(file, `${'0'.repeat(64)}  aura.tar.gz\n`)).toBe(false);
    expect(() => verifySha256File(file, 'not-a-valid-hash')).toThrow();
  });
});
