import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CloudPrivacyMode } from '../shared/cloud-protocol';
import { AURA_CACHE_DIR, AURA_CONFIG_DIR } from '../server/paths';

export interface AuraAgentConfig {
  cloudUrl: string;
  ingestToken: string;
  cfAccessClientId?: string;
  cfAccessClientSecret?: string;
  deviceId: string;
  deviceName: string;
  privacy: CloudPrivacyMode;
  hotDays: number;
  hotMaxRequests: number;
  syncIntervalSec: number;
  debounceSec: number;
}

export interface AgentSyncState {
  version: number;
  lastSyncAt: number;
  lastHotCursorTs: number;
  sessionSigs: Record<string, string>;
  archiveMonthSigs: Record<string, string>;
  overviewSigs: Record<string, string>;
  stateSig: string;
}

export const AGENT_CONFIG_PATH = path.join(AURA_CONFIG_DIR, 'agent.json');
export const AGENT_SYNC_STATE_PATH = path.join(AURA_CACHE_DIR, 'agent_sync_state.json');

export function generateStableDeviceId(): string {
  const raw = `${os.hostname()}|${os.platform()}|${os.arch()}|${os.userInfo().username}`;
  const hash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 8);
  const hostSlug = os
    .hostname()
    .toLowerCase()
    .replace(/\.local$/, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 20);
  return `${hostSlug || 'device'}-${hash}`;
}

export function loadAgentConfig(configPath = AGENT_CONFIG_PATH): AuraAgentConfig {
  let fileCfg: Partial<AuraAgentConfig> = {};
  try {
    if (fs.existsSync(configPath)) {
      fileCfg = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Partial<AuraAgentConfig>;
    }
  } catch {}

  const cloudUrl = (
    process.env.AURA_SERVER_URL ||
    process.env.AURA_CLOUD_URL ||
    fileCfg.cloudUrl ||
    ''
  )
    .trim()
    .replace(/\/+$/, '');
  const ingestToken = (process.env.AURA_INGEST_TOKEN || fileCfg.ingestToken || '').trim();
  const cfAccessClientId = (
    process.env.CF_ACCESS_CLIENT_ID ||
    fileCfg.cfAccessClientId ||
    ''
  ).trim();
  const cfAccessClientSecret = (
    process.env.CF_ACCESS_CLIENT_SECRET ||
    fileCfg.cfAccessClientSecret ||
    ''
  ).trim();
  const deviceId =
    (process.env.AURA_DEVICE_ID || fileCfg.deviceId || '').trim() || generateStableDeviceId();
  const deviceName =
    (process.env.AURA_DEVICE_NAME || fileCfg.deviceName || '').trim() ||
    os.hostname().replace(/\.local$/, '');

  const rawPrivacy = (process.env.AURA_PRIVACY || fileCfg.privacy || 'standard').trim();
  const privacy: CloudPrivacyMode =
    rawPrivacy === 'strict' || rawPrivacy === 'none' ? rawPrivacy : 'standard';

  const hotDays = Math.max(
    1,
    Math.min(365, Number(process.env.AURA_HOT_DAYS || fileCfg.hotDays || 14) || 14)
  );
  const hotMaxRequests = Math.max(
    500,
    Math.min(500_000, Number(process.env.AURA_HOT_MAX_REQUESTS || fileCfg.hotMaxRequests || 15_000) || 15_000)
  );
  const syncIntervalSec = Math.max(
    15,
    Number(process.env.AURA_SYNC_INTERVAL_SEC || fileCfg.syncIntervalSec || 60) || 60
  );
  const debounceSec = Math.max(
    5,
    Number(process.env.AURA_SYNC_DEBOUNCE_SEC || fileCfg.debounceSec || 15) || 15
  );

  return {
    cloudUrl,
    ingestToken,
    ...(cfAccessClientId ? { cfAccessClientId } : {}),
    ...(cfAccessClientSecret ? { cfAccessClientSecret } : {}),
    deviceId,
    deviceName,
    privacy,
    hotDays,
    hotMaxRequests,
    syncIntervalSec,
    debounceSec
  };
}

export function saveAgentConfig(cfg: AuraAgentConfig, configPath = AGENT_CONFIG_PATH): void {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
}

export function loadAgentSyncState(statePath = AGENT_SYNC_STATE_PATH): AgentSyncState {
  try {
    if (fs.existsSync(statePath)) {
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8')) as Partial<AgentSyncState>;
      if (parsed && parsed.version === 1) {
        return {
          version: 1,
          lastSyncAt: Number(parsed.lastSyncAt || 0),
          lastHotCursorTs: Number(parsed.lastHotCursorTs || 0),
          sessionSigs: parsed.sessionSigs || {},
          archiveMonthSigs: parsed.archiveMonthSigs || {},
          overviewSigs: parsed.overviewSigs || {},
          stateSig: String(parsed.stateSig || '')
        };
      }
    }
  } catch {}
  return {
    version: 1,
    lastSyncAt: 0,
    lastHotCursorTs: 0,
    sessionSigs: {},
    archiveMonthSigs: {},
    overviewSigs: {},
    stateSig: ''
  };
}

export function saveAgentSyncState(state: AgentSyncState, statePath = AGENT_SYNC_STATE_PATH): void {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  const tmp = `${statePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmp, statePath);
}
