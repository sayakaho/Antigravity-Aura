import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_HUB_HOST, DEFAULT_HUB_PORT } from '../cloud/node-server';
import { AURA_CONFIG_DIR } from '../server/paths';

export interface AuraHubConfig {
  host: string;
  port: number;
  dataDir: string;
  ingestToken: string;
  viewToken?: string;
}

export interface HubFlagOverrides {
  host?: string;
  port?: number;
  dataDir?: string;
  ingestToken?: string;
  viewToken?: string;
}

export const HUB_CONFIG_PATH = path.join(AURA_CONFIG_DIR, 'hub.json');

export function generateSecureToken(byteLength = 24): string {
  return crypto.randomBytes(byteLength).toString('base64url');
}

export function loadHubConfigFile(configPath = HUB_CONFIG_PATH): Partial<AuraHubConfig> {
  try {
    if (!fs.existsSync(configPath)) return {};
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Partial<AuraHubConfig>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveHubConfig(cfg: AuraHubConfig, configPath = HUB_CONFIG_PATH): void {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600
  });
}

export function resolveEffectiveHubConfig(
  overrides: HubFlagOverrides = {},
  env: Record<string, string | undefined> = process.env,
  configPath = HUB_CONFIG_PATH
): AuraHubConfig {
  const fileCfg = loadHubConfigFile(configPath);

  const host = (
    overrides.host ||
    env.AURA_HOST ||
    fileCfg.host ||
    DEFAULT_HUB_HOST
  ).trim();

  const rawPort =
    overrides.port !== undefined
      ? overrides.port
      : Number(env.AURA_PORT || env.AURA_WEB_PORT || env.PORT || fileCfg.port || DEFAULT_HUB_PORT);
  const port = Number.isInteger(rawPort) && rawPort > 0 ? rawPort : DEFAULT_HUB_PORT;

  const dataDir = path.resolve(
    overrides.dataDir ||
      env.AURA_DATA_DIR ||
      fileCfg.dataDir ||
      path.join(AURA_CONFIG_DIR, 'hub')
  );

  const ingestToken = (
    overrides.ingestToken ??
    env.AURA_INGEST_TOKEN ??
    env.INGEST_TOKEN ??
    fileCfg.ingestToken ??
    ''
  ).trim();

  const viewToken = (
    overrides.viewToken ??
    env.AURA_VIEW_TOKEN ??
    env.VIEW_TOKEN ??
    fileCfg.viewToken ??
    ''
  ).trim();

  return {
    host,
    port,
    dataDir,
    ingestToken,
    ...(viewToken ? { viewToken } : {})
  };
}
