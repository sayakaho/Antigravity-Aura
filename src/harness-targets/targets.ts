import fs from 'node:fs';
import path from 'node:path';
import type {
  GeneratedConfigFile,
  HarnessPluginBuildOptions,
  HarnessPluginTarget,
  PluginBuildMetadata
} from './types';

function toJson(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n';
}

function resolveAuthorObject(author: PluginBuildMetadata['author']): { name: string } {
  if (typeof author === 'string' && author.trim()) {
    return { name: author.trim() };
  }
  if (author && typeof author === 'object' && typeof author.name === 'string' && author.name.trim()) {
    return { name: author.name.trim() };
  }
  return { name: 'Aura Team' };
}

export const antigravityPluginTarget: HarnessPluginTarget = {
  id: 'antigravity',
  displayName: 'Antigravity IDE & CLI',
  outputSubdir: path.join('plugins', 'antigravity'),
  includeSkills: true,
  includeSidecarRuntime: true,
  generateConfigs(meta: PluginBuildMetadata): GeneratedConfigFile[] {
    const pluginManifest = {
      name: meta.name,
      displayName: meta.displayName,
      version: meta.version,
      description: meta.description,
      logo: 'assets/logo.webp',
      ...(meta.homepage ? { homepage: meta.homepage } : {}),
      ...(meta.repository ? { repository: meta.repository } : {}),
      author: resolveAuthorObject(meta.author),
      ...(meta.suggestedPrompts ? { suggestedPrompts: meta.suggestedPrompts } : {})
    };

    const sidecarManifest = {
      command: 'node',
      args: ['main.mjs'],
      restart_policy: 'always',
      display_name: meta.displayName,
      description:
        'Antigravity real-time telemetry, context inspector, and system preferences',
      has_web_ui: true,
      ui_config: {
        display_name: meta.displayName,
        views: [
          {
            path: '/',
            entrypoint: 'SIDECAR_UI_ENTRYPOINT_AUX_PANE',
            title: meta.displayName
          }
        ]
      }
    };

    const hooksConfig = {
      'aura-session-keepalive': {
        SessionStart: [
          {
            type: 'command',
            command: 'node ./hooks/session-start.mjs',
            timeout: 5
          }
        ]
      }
    };

    return [
      {
        relativePath: 'plugin.json',
        content: toJson(pluginManifest)
      },
      {
        relativePath: 'hooks.json',
        content: toJson(hooksConfig)
      },
      {
        relativePath: path.join('sidecars', 'dashboard', 'package.json'),
        content: toJson({ type: 'module' })
      },
      {
        relativePath: path.join('sidecars', 'dashboard', 'sidecar.json'),
        content: toJson(sidecarManifest)
      }
    ];
  }
};

export interface GenericHarnessPluginSpec {
  id: string;
  displayName: string;
  configPath: string;
  includeSkills?: boolean;
  buildManifest: (
    meta: PluginBuildMetadata,
    context: { webUrl: string; webPort: number }
  ) => Record<string, unknown>;
}

/**
 * Reusable factory for registering future harness plugin config generators
 * without duplicating manifest formatting or file emission logic.
 */
export function createHarnessPluginTarget(
  spec: GenericHarnessPluginSpec
): HarnessPluginTarget {
  return {
    id: spec.id,
    displayName: spec.displayName,
    outputSubdir: path.join('plugins', spec.id),
    includeSkills: spec.includeSkills ?? true,
    includeSidecarRuntime: false,
    generateConfigs(
      meta: PluginBuildMetadata,
      options?: HarnessPluginBuildOptions
    ): GeneratedConfigFile[] {
      const host = options?.webHost || '127.0.0.1';
      const port = options?.webPort || 51980;
      const webUrl = `http://${host}:${port}/web/`;
      return [
        {
          relativePath: spec.configPath,
          content: toJson(spec.buildManifest(meta, { webUrl, webPort: port }))
        }
      ];
    }
  };
}

export const HARNESS_PLUGIN_TARGETS: readonly HarnessPluginTarget[] = [
  antigravityPluginTarget
];

export function getHarnessPluginTarget(id: string): HarnessPluginTarget | undefined {
  const normalized = id.trim().toLowerCase();
  return HARNESS_PLUGIN_TARGETS.find((target) => target.id === normalized);
}

export function listHarnessPluginTargetIds(): string[] {
  return HARNESS_PLUGIN_TARGETS.map((target) => target.id);
}

export function writeGeneratedConfigFiles(
  outputDir: string,
  files: GeneratedConfigFile[]
): void {
  for (const file of files) {
    const dest = path.join(outputDir, file.relativePath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, file.content, 'utf8');
  }
}
