export interface PathJoinLike {
  join: (...parts: string[]) => string;
}

export interface AuraStorageDirs {
  configDir: string;
  cacheDir: string;
}

/**
 * Resolves Aura's persistent config and cache directories across macOS, Linux, and Windows.
 * Explicit `AURA_CONFIG_DIR` / `AURA_CACHE_DIR` overrides take precedence on every platform.
 */
export function resolveAuraStorageDirs(
  platform: string,
  env: Record<string, string | undefined>,
  homeDir: string,
  pathImpl: PathJoinLike
): AuraStorageDirs {
  const explicitConfigDir = env.AURA_CONFIG_DIR?.trim();
  const explicitCacheDir = env.AURA_CACHE_DIR?.trim();

  if (platform === 'win32') {
    const appData = env.APPDATA?.trim() || pathImpl.join(homeDir, 'AppData', 'Roaming');
    const localAppData = env.LOCALAPPDATA?.trim() || pathImpl.join(homeDir, 'AppData', 'Local');
    return {
      configDir: explicitConfigDir || pathImpl.join(appData, 'aura'),
      cacheDir: explicitCacheDir || pathImpl.join(localAppData, 'aura', 'Cache')
    };
  }

  const xdgConfigHome = env.XDG_CONFIG_HOME?.trim() || pathImpl.join(homeDir, '.config');
  const xdgCacheHome = env.XDG_CACHE_HOME?.trim() || pathImpl.join(homeDir, '.cache');
  return {
    configDir: explicitConfigDir || pathImpl.join(xdgConfigHome, 'aura'),
    cacheDir: explicitCacheDir || pathImpl.join(xdgCacheHome, 'aura')
  };
}
