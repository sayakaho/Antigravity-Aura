export interface PluginBuildMetadata {
  name: string;
  displayName: string;
  version: string;
  description: string;
  homepage?: string;
  repository?: string;
  author?: { name: string } | string;
  keywords?: string[];
  suggestedPrompts?: string[];
}

export interface GeneratedConfigFile {
  relativePath: string;
  content: string;
}

export interface HarnessPluginBuildOptions {
  webPort?: number;
  webHost?: string;
}

export interface HarnessPluginTarget {
  readonly id: string;
  readonly displayName: string;
  readonly outputSubdir: string;
  readonly includeSkills?: boolean;
  readonly includeSidecarRuntime?: boolean;
  generateConfigs(
    meta: PluginBuildMetadata,
    options?: HarnessPluginBuildOptions
  ): GeneratedConfigFile[];
}
