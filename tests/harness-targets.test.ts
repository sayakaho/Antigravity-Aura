import { describe, expect, test } from 'bun:test';
import {
  createHarnessPluginTarget,
  getHarnessPluginTarget,
  HARNESS_PLUGIN_TARGETS,
  listHarnessPluginTargetIds
} from '../src/harness-targets/targets';
import type { PluginBuildMetadata } from '../src/harness-targets/types';
import { parseBuildArgs } from '../scripts/build';

const SAMPLE_META: PluginBuildMetadata = {
  name: 'aura-dashboard',
  displayName: 'Aura Dashboard',
  version: '0.4.0',
  description: 'Multi-harness AI analytics & UI suite',
  homepage: 'https://example.com/aura',
  repository: 'https://example.com/aura.git',
  author: { name: 'Aura Team' },
  keywords: ['analytics', 'telemetry'],
  suggestedPrompts: ['Inspect request TPS and cache breaks']
};

describe('Harness plugin targets & multi-target build args', () => {
  test('antigravity and claude-code plugin targets are registered by default', () => {
    const ids = listHarnessPluginTargetIds();
    expect(ids).toEqual(['antigravity', 'claude-code']);
    expect(HARNESS_PLUGIN_TARGETS.length).toBe(2);

    const agFiles = getHarnessPluginTarget('antigravity')!.generateConfigs(SAMPLE_META);
    const agPluginJson = JSON.parse(
      agFiles.find((f) => f.relativePath === 'plugin.json')!.content
    );
    const agMcpJson = JSON.parse(
      agFiles.find((f) => f.relativePath === 'mcp_config.json')!.content
    );
    const agSidecarJson = JSON.parse(
      agFiles.find((f) => f.relativePath.endsWith('sidecar.json'))!.content
    );
    expect(agPluginJson.name).toBe('aura-dashboard');
    expect(agPluginJson.logo).toBe('assets/logo.webp');
    expect(agMcpJson.mcpServers['aura-bridge'].args).toEqual(['./mcp/server.mjs']);
    expect(agFiles.some((f) => f.relativePath.endsWith('cc/SKILL.md'))).toBe(true);
    expect(agSidecarJson.command).toBe('node');
    expect(agSidecarJson.args).toEqual(['main.mjs']);

    const ccFiles = getHarnessPluginTarget('claude-code')!.generateConfigs(SAMPLE_META);
    const ccPluginJson = JSON.parse(
      ccFiles.find((f) => f.relativePath === '.claude-plugin/plugin.json')!.content
    );
    const ccMcpJson = JSON.parse(
      ccFiles.find((f) => f.relativePath === '.mcp.json')!.content
    );
    expect(ccPluginJson.name).toBe('aura-bridge');
    expect(ccMcpJson.mcpServers['aura-bridge'].args).toEqual([
      '${CLAUDE_PLUGIN_ROOT}/mcp/server.mjs'
    ]);
    expect(ccFiles.some((f) => f.relativePath === 'commands/agy.md')).toBe(true);
    expect(ccFiles.some((f) => f.relativePath === 'skills/antigravity-bridge/SKILL.md')).toBe(true);
    const agyCmd = ccFiles.find((f) => f.relativePath === 'commands/agy.md')!.content;
    expect(agyCmd).toContain('argument-hint:');
    expect(agyCmd).toContain('$ARGUMENTS');
  });

  test('createHarnessPluginTarget generates custom native manifests for additional harnesses', () => {
    const customTarget = createHarnessPluginTarget({
      id: 'claude-code',
      displayName: 'Claude Code',
      configPath: '.claude-plugin/plugin.json',
      buildManifest: (meta, { webUrl, webPort }) => ({
        name: meta.name,
        version: meta.version,
        webUrl,
        webPort
      })
    });

    const files = customTarget.generateConfigs(SAMPLE_META, { webPort: 52123 });
    expect(files.length).toBe(1);
    expect(files[0]?.relativePath).toBe('.claude-plugin/plugin.json');
    const parsed = JSON.parse(files[0]!.content);
    expect(parsed.webUrl).toBe('http://127.0.0.1:52123/web/');
    expect(parsed.webPort).toBe(52123);
  });

  test('parseBuildArgs handles selective and full multi-target selections', () => {
    const all = parseBuildArgs([]);
    expect(all.selection.web).toBe(true);
    expect(all.selection.server).toBe(true);
    expect(all.selection.embedServer).toBe(false);
    expect(all.selection.plugins.map((p) => p.id)).toEqual(['antigravity', 'claude-code']);

    const webOnly = parseBuildArgs(['--target=web']);
    expect(webOnly.selection.web).toBe(true);
    expect(webOnly.selection.server).toBe(false);
    expect(webOnly.selection.plugins.length).toBe(0);

    const agOnly = parseBuildArgs(['--target=plugin:antigravity', '--web-port=53000', '--embed-server']);
    expect(agOnly.selection.web).toBe(true);
    expect(agOnly.selection.server).toBe(true);
    expect(agOnly.selection.embedServer).toBe(true);
    expect(agOnly.selection.plugins.map((p) => p.id)).toEqual(['antigravity']);
    expect(agOnly.selection.webPort).toBe(53000);
  });
});
