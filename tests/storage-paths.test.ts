import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GlobalAnalyticsEngine } from '../src/server/analytics-engine';
import { AccountTracker } from '../src/server/account-tracker';
import { QuotaTracker } from '../src/server/quota-tracker';
import { resolveAuraStorageDirs } from '../src/shared/storage-paths';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Cross-platform storage directory resolution', () => {
  test('uses XDG defaults (~/.config/aura & ~/.cache/aura) on macOS and Linux', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const dirs = resolveAuraStorageDirs(platform, {}, '/Users/tester', path.posix);
      expect(dirs.configDir).toBe('/Users/tester/.config/aura');
      expect(dirs.cacheDir).toBe('/Users/tester/.cache/aura');

      const xdgDirs = resolveAuraStorageDirs(
        platform,
        {
          XDG_CONFIG_HOME: '/custom/xdg-config',
          XDG_CACHE_HOME: '/custom/xdg-cache'
        },
        '/Users/tester',
        path.posix
      );
      expect(xdgDirs.configDir).toBe('/custom/xdg-config/aura');
      expect(xdgDirs.cacheDir).toBe('/custom/xdg-cache/aura');
    }
  });

  test('uses APPDATA and LOCALAPPDATA on Windows with standard fallbacks', () => {
    const winDefault = resolveAuraStorageDirs(
      'win32',
      {},
      'C:\\Users\\tester',
      path.win32
    );
    expect(winDefault.configDir).toBe('C:\\Users\\tester\\AppData\\Roaming\\aura');
    expect(winDefault.cacheDir).toBe('C:\\Users\\tester\\AppData\\Local\\aura\\Cache');

    const winEnv = resolveAuraStorageDirs(
      'win32',
      {
        APPDATA: 'D:\\Roaming',
        LOCALAPPDATA: 'D:\\Local'
      },
      'C:\\Users\\tester',
      path.win32
    );
    expect(winEnv.configDir).toBe('D:\\Roaming\\aura');
    expect(winEnv.cacheDir).toBe('D:\\Local\\aura\\Cache');
  });

  test('honors explicit AURA_CONFIG_DIR and AURA_CACHE_DIR overrides on every platform', () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      const impl = platform === 'win32' ? path.win32 : path.posix;
      const customConfig = platform === 'win32' ? 'E:\\AuraCfg' : '/opt/aura-cfg';
      const customCache = platform === 'win32' ? 'E:\\AuraCache' : '/var/cache/aura';
      const dirs = resolveAuraStorageDirs(
        platform,
        { AURA_CONFIG_DIR: customConfig, AURA_CACHE_DIR: customCache },
        '/home/tester',
        impl
      );
      expect(dirs.configDir).toBe(customConfig);
      expect(dirs.cacheDir).toBe(customCache);
    }
  });
});

describe('GlobalAnalyticsEngine source/cache directory isolation', () => {
  test('writes cache and SQLite index into cacheDir without polluting source baseDir', () => {
    const root = makeTempDir('aura-storage-iso-');
    const sourceDir = path.join(root, 'antigravity-source');
    const configDir = path.join(root, 'aura-config');
    const cacheDir = path.join(root, 'aura-cache');
    fs.mkdirSync(path.join(sourceDir, 'conversations'), { recursive: true });

    const accountTracker = new AccountTracker({ storageDir: configDir });
    const quotaTracker = new QuotaTracker({ storageDir: configDir });
    const engine = new GlobalAnalyticsEngine(sourceDir, accountTracker, quotaTracker, {
      cacheDir
    });

    engine.queryRequests({ page: 1, pageSize: 10 });
    engine.dispose();

    expect(fs.existsSync(path.join(cacheDir, 'aura_requests_index.db'))).toBe(true);
    expect(fs.existsSync(path.join(sourceDir, 'aura_requests_index.db'))).toBe(false);
    expect(fs.existsSync(path.join(sourceDir, 'aura_analytics_cache_v20.json'))).toBe(false);
    expect(fs.existsSync(path.join(sourceDir, 'account_timeline.json'))).toBe(false);
    expect(fs.existsSync(path.join(sourceDir, 'quota_calibration.json'))).toBe(false);
  });
});
