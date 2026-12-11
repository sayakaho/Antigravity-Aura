import type {
  AccountTimelineEntry,
  GlobalAnalyticsOverview,
  HarnessDescriptor,
  HarnessId,
  LiveQuotaSourceSnapshot,
  RequestRecordItem,
  SessionListItem
} from '../types';
import type { ModelPricingSnapshot } from './pricing';

export type CloudPrivacyMode = 'standard' | 'strict' | 'none';

export interface CloudDeviceInfo {
  deviceId: string;
  deviceName: string;
  platform: string;
  agentVersion: string;
  harnesses: HarnessDescriptor[];
  lastSyncAt: number;
  totalRequests: number;
  totalSessions: number;
  minHotTs: number;
  revision: number;
}

export interface CloudAccountsSnapshot {
  currentAccount: string;
  activeAccounts: { app: string; cli: string };
  timeline: AccountTimelineEntry[];
  timelines: { app: AccountTimelineEntry[]; cli: AccountTimelineEntry[] };
}

export interface IngestSessionRow {
  conversationId: string;
  source: HarnessId;
  title: string;
  parentConversationId: string;
  isSubagent: boolean;
  agentName: string;
  projectKey: string;
  projectName: string;
  lastModifiedTime: string;
  lastTs: number;
  requests: number;
  inTok: number;
  outTok: number;
  cacheRead: number;
  cacheWrite: number;
  thinkTok: number;
  costUsd: number;
  avgTtftSec: number;
  weightedTps: number;
  cacheEfficiency: number;
  breakCount: number;
  subagentCount: number;
  modelsCsv: string;
}

export interface IngestRequestRow {
  conversationId: string;
  genSeq: number;
  requestId: string;
  source: HarnessId;
  projectKey: string;
  stepIdx: number;
  userTurnIdx: number;
  ts: number;
  dateKey: string;
  hourKey: string;
  account: string;
  modelId: string;
  modelName: string;
  inTok: number;
  outTok: number;
  cacheRead: number;
  cacheWrite: number;
  thinkTok: number;
  respTok: number;
  ctx: number;
  ctxLimit: number;
  ctxPct: number;
  ttftSec: number;
  streamSec: number;
  totDur: number;
  tps: number;
  effOutTok: number;
  effSec: number;
  costUsd: number;
  cacheHitPct: number | null;
  cacheTier: 'neutral' | 'healthy' | 'degraded' | 'break';
  isCacheBreak: boolean;
  toolCount: number;
  toolsJson: string;
}

export interface IngestHeartbeatPayload {
  deviceId: string;
  deviceName: string;
  platform: string;
  agentVersion: string;
  harnesses: HarnessDescriptor[];
  totalRequests: number;
  totalSessions: number;
  minHotTs: number;
}

export interface IngestSessionsPayload {
  deviceId: string;
  sessions: IngestSessionRow[];
}

export interface IngestRequestsPayload {
  deviceId: string;
  requests: IngestRequestRow[];
}

export interface IngestStatePayload {
  deviceId: string;
  accounts?: CloudAccountsSnapshot;
  quotaLive?: LiveQuotaSourceSnapshot[];
  pricing?: ModelPricingSnapshot;
}

export interface IngestCommitPayload {
  deviceId: string;
  sources: string[];
  pruneBeforeTs?: number;
  totalRequests: number;
  totalSessions: number;
  minHotTs: number;
}

export interface CloudArchiveManifestItem {
  deviceId: string;
  monthKey: string;
  r2Key: string;
  requestCount: number;
  minTs: number;
  maxTs: number;
  byteSize: number;
  updatedAt: number;
}

export function maskEmailForCloud(email: string): string {
  const trimmed = (email || '').trim();
  if (!trimmed || !trimmed.includes('@')) return trimmed;
  const [local, domain] = trimmed.split('@');
  if (!local || !domain) return trimmed;
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***@${domain}`;
}

export function sanitizeOverviewForCloud(
  overview: GlobalAnalyticsOverview,
  privacy: CloudPrivacyMode
): GlobalAnalyticsOverview {
  if (privacy === 'none') return overview;
  const clone = structuredClone(overview);

  if (clone.projects) {
    for (const p of clone.projects) {
      p.fullPath = '';
      p.displayPath = p.name;
    }
  }
  if (clone.dailyProjectStats) {
    for (const dayMap of Object.values(clone.dailyProjectStats)) {
      for (const p of Object.values(dayMap)) {
        p.fullPath = '';
        p.displayPath = p.name;
      }
    }
  }

  if (privacy === 'strict') {
    if (clone.accountDistribution) {
      for (const a of clone.accountDistribution) {
        if (!a.isUntracked) a.account = maskEmailForCloud(a.account);
      }
    }
    if (clone.dailyAccountStats) {
      for (const [day, map] of Object.entries(clone.dailyAccountStats)) {
        const next: typeof map = {};
        for (const [acc, stat] of Object.entries(map)) {
          const masked = acc.includes('@') ? maskEmailForCloud(acc) : acc;
          next[masked] = { ...stat, account: masked };
        }
        clone.dailyAccountStats[day] = next;
      }
    }
    if (clone.hourlyAccountStats) {
      for (const [hour, map] of Object.entries(clone.hourlyAccountStats)) {
        const next: typeof map = {};
        for (const [acc, stat] of Object.entries(map)) {
          const masked = acc.includes('@') ? maskEmailForCloud(acc) : acc;
          next[masked] = { ...stat, account: masked };
        }
        clone.hourlyAccountStats[hour] = next;
      }
    }
  }

  return clone;
}

export function sanitizeSessionForCloud(
  session: SessionListItem,
  privacy: CloudPrivacyMode
): IngestSessionRow {
  return {
    conversationId: session.conversationId,
    source: session.source,
    title: privacy === 'strict' ? `Session ${session.conversationId.slice(0, 8)}` : session.title,
    parentConversationId: session.parentConversationId,
    isSubagent: session.isSubagent,
    agentName: session.agentName,
    projectKey: session.projectKey,
    projectName: session.projectName,
    lastModifiedTime: session.lastModifiedTime,
    lastTs: session.lastTs,
    requests: session.requests,
    inTok: session.inTok,
    outTok: session.outTok,
    cacheRead: session.cacheRead,
    cacheWrite: session.cacheWrite || 0,
    thinkTok: session.thinkTok,
    costUsd: session.costUsd,
    avgTtftSec: session.avgTtftSec,
    weightedTps: session.weightedTps,
    cacheEfficiency: session.cacheEfficiency,
    breakCount: session.breakCount,
    subagentCount: session.subagentCount,
    modelsCsv: (session.models || []).join(',')
  };
}

export function sanitizeRequestForCloud(
  req: RequestRecordItem,
  privacy: CloudPrivacyMode
): RequestRecordItem {
  if (privacy === 'none') return req;
  if (privacy === 'standard') return req;
  return {
    ...req,
    conversationTitle: `Session ${req.conversationId.slice(0, 8)}`,
    account: req.account.includes('@') ? maskEmailForCloud(req.account) : req.account
  };
}
