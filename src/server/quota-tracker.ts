import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveAuraStorageDirs } from '../shared/storage-paths';
import type {
  AccountClientSource,
  AccountPlanDetails,
  AccountQuotaCapacity,
  CalibrationSnapshot,
  CliStatusLineQuotaEntry,
  LiveQuotaSourceSnapshot,
  QuotaIngestPayload,
  QuotaIngestResult,
  QuotaWindowTransition
} from '../types';
import { formatLocalDateAndHourKeys } from '../shared/format';

export interface UserQuotaBucket {
  bucketId: string;
  displayName: string;
  description?: string;
  window: '5h' | 'weekly' | string;
  remainingFraction: number;
  resetTime: string;
}

export interface UserQuotaGroup {
  displayName: string;
  description?: string;
  buckets?: UserQuotaBucket[];
}

export interface RetrieveUserQuotaSummaryResponse {
  response?: {
    groups?: UserQuotaGroup[];
    description?: string;
  };
}

export interface GetUserStatusResponse {
  userStatus?: {
    name?: string;
    email?: string;
    planStatus?: {
      planInfo?: {
        teamsTier?: string;
        planName?: string;
        monthlyPromptCredits?: number;
        monthlyFlowCredits?: number;
      };
    };
    userTier?: {
      id?: string;
      name?: string;
      description?: string;
    };
  };
}

export interface QuotaObservationPoint {
  timestamp: number;
  base5hTokens: number;
  baseWeeklyTokens: number;
  base5hCost?: number;
  baseWeeklyCost?: number;
  frac5h?: number;
  fracWeekly?: number;
  activeGroupId?: string;
  // Backward compatibility alias for tests accessing accountTokens directly
  accountTokens?: number;
}

export interface GroupCalibrationRecord {
  fiveHourTokens?: number;
  sevenDayTokens?: number;
  fiveHourCost?: number;
  sevenDayCost?: number;
  sampleCount5h: number;
  sampleCountWeekly: number;
  lastUpdated: number;
}

export interface PersistedCalibrationRecord {
  fiveHourTokens?: number;
  sevenDayTokens?: number;
  fiveHourCost?: number;
  sevenDayCost?: number;
  sampleCount5h: number;
  sampleCountWeekly: number;
  lastUpdated: number;
  activeGroupId?: string;
  byGroup?: Record<string, GroupCalibrationRecord>;
  planDetails?: AccountPlanDetails;
  history?: CalibrationSnapshot[];
  recentTransitions?: QuotaWindowTransition[];
}

export interface QuotaTrackerOptions {
  storageDir?: string;
  lsAddress?: string;
  csrfToken?: string;
  fetchTimeoutMs?: number;
  cacheTtlMs?: number;
  disableLocalLsFetch?: boolean;
  ingestedSourceTtlMs?: number;
}

export interface QuotaOverrideSource {
  sourceKey?: string;
  summary: RetrieveUserQuotaSummaryResponse | null;
  userStatus?: GetUserStatusResponse | null;
  summaryVersion: number;
  mirrorOnly?: boolean;
}

interface IngestedQuotaSourceState {
  source: AccountClientSource;
  email: string;
  planTier?: string;
  modelId?: string;
  updatedAt: number;
  summaryVersion: number;
  signature: string;
  mirrorOnly: boolean;
  quotaSummary: RetrieveUserQuotaSummaryResponse;
  userStatus?: GetUserStatusResponse;
}

const DEFAULT_INGESTED_SOURCE_TTL_MS = 5 * 60_000;

const MIN_5H_TOKENS = 1_000_000;
const MAX_5H_TOKENS = 2_000_000_000;
const MIN_5H_COST = 5;
const MAX_5H_COST = 200;

const MIN_WEEKLY_TOKENS = 10_000_000;
const MAX_WEEKLY_TOKENS = 5_000_000_000;
const MIN_WEEKLY_COST = 20;
const MAX_WEEKLY_COST = 500;

const MAX_HISTORY_DAYS = 365;
const TRANSITION_AGGREGATION_COUNT = 6;
const TRANSITION_AGGREGATION_MAX_AGE_MS = 7 * 86400 * 1000;
const FALLBACK_COST_PER_M_TOKENS = 0.35;

export function doesModelBelongToQuotaGroup(modelId: string, groupId?: string): boolean {
  if (!groupId || !modelId) return true;
  const g = groupId.toLowerCase();
  const m = modelId.toLowerCase();
  if (g.includes('gemini')) {
    return m.includes('gemini');
  }
  if (
    g.includes('claude') ||
    g.includes('gpt') ||
    g.includes('3p') ||
    g.includes('anthropic') ||
    g.includes('openai')
  ) {
    return m !== 'unknown' && !m.includes('gemini');
  }
  return true;
}

function normalizeQuotaGroupKey(groupId?: string): string {
  const g = (groupId || '').trim();
  return g || 'default';
}

function inferGroupDisplayName(rawKey: string, explicitGroupId?: string, modelId?: string): string {
  const k = rawKey.toLowerCase();
  if (k.includes('gemini')) return 'Gemini Models';
  if (k.includes('claude') || k.includes('gpt') || k.includes('3p') || k.includes('anthropic') || k.includes('openai') || k.includes('oss')) {
    return 'Claude and GPT models';
  }
  if (explicitGroupId?.trim()) return explicitGroupId.trim();
  if (modelId) {
    const m = modelId.toLowerCase();
    if (m.includes('gemini')) return 'Gemini Models';
    if (m !== 'unknown') return 'Claude and GPT models';
  }
  return 'default';
}

function inferBucketWindow(rawKey: string): '5h' | 'weekly' | null {
  const k = rawKey.toLowerCase();
  if (k.includes('5h') || k.includes('five')) return '5h';
  if (k.includes('week') || k.includes('7d')) return 'weekly';
  return null;
}

function extractPlanDetailsFromUserStatus(
  status?: GetUserStatusResponse | null
): AccountPlanDetails | undefined {
  const userStatus = status?.userStatus;
  const planInfo = userStatus?.planStatus?.planInfo;
  const userTier = userStatus?.userTier;
  if (!planInfo?.planName && !userTier?.name && !userTier?.id) {
    return undefined;
  }
  return {
    planName: planInfo?.planName,
    teamsTier: planInfo?.teamsTier,
    monthlyPromptCredits: planInfo?.monthlyPromptCredits,
    monthlyFlowCredits: planInfo?.monthlyFlowCredits,
    userTierId: userTier?.id,
    userTierName: userTier?.name
  };
}

function buildQuotaSummarySignature(
  email: string,
  summary: RetrieveUserQuotaSummaryResponse
): string {
  const groups = summary.response?.groups || [];
  const parts: string[] = [email.toLowerCase()];
  for (const g of groups) {
    const bParts = (g.buckets || []).map(
      (b) => `${b.window}:${Number(b.remainingFraction).toFixed(6)}:${b.resetTime || ''}`
    );
    parts.push(`${g.displayName || g.description || 'default'}[${bParts.join(',')}]`);
  }
  return parts.join('|');
}

function buildUserStatusFromPlan(
  email: string,
  planTier?: string,
  explicitPlanDetails?: AccountPlanDetails
): GetUserStatusResponse | undefined {
  const trimmedTier = planTier?.trim();
  const explicitName = explicitPlanDetails?.planName || explicitPlanDetails?.userTierName;
  if (!trimmedTier && !explicitName) {
    return {
      userStatus: {
        email
      }
    };
  }
  const normalizedPlanName =
    explicitPlanDetails?.planName ||
    (/ultra/i.test(trimmedTier || '')
      ? 'Ultra'
      : /pro/i.test(trimmedTier || '')
        ? 'Pro'
        : trimmedTier);
  return {
    userStatus: {
      email,
      planStatus: {
        planInfo: {
          planName: normalizedPlanName,
          teamsTier: explicitPlanDetails?.teamsTier,
          monthlyPromptCredits: explicitPlanDetails?.monthlyPromptCredits,
          monthlyFlowCredits: explicitPlanDetails?.monthlyFlowCredits
        }
      },
      userTier: {
        id: explicitPlanDetails?.userTierId,
        name: explicitPlanDetails?.userTierName || trimmedTier || normalizedPlanName
      }
    }
  };
}

export function normalizeIngestedQuotaPayload(payload: QuotaIngestPayload): {
  source: AccountClientSource;
  email: string;
  observedAt: number;
  quotaSummary: RetrieveUserQuotaSummaryResponse;
  userStatus?: GetUserStatusResponse;
  signature: string;
} | null {
  if (!payload || (payload.source !== 'app' && payload.source !== 'cli')) {
    return null;
  }
  const rawEmail = (payload.email || payload.userStatus?.userStatus?.email || '').trim();
  if (!rawEmail || !rawEmail.includes('@')) {
    return null;
  }
  const observedAt =
    typeof payload.timestamp === 'number' && Number.isFinite(payload.timestamp) && payload.timestamp > 0
      ? payload.timestamp
      : Date.now();

  let quotaSummary: RetrieveUserQuotaSummaryResponse | null = null;
  if (payload.quotaSummary?.response?.groups && payload.quotaSummary.response.groups.length > 0) {
    quotaSummary = payload.quotaSummary;
  } else if (Array.isArray(payload.groups) && payload.groups.length > 0) {
    const groups: UserQuotaGroup[] = payload.groups
      .map((g) => ({
        displayName: g.displayName || payload.activeGroupId || 'default',
        description: g.description,
        buckets: (g.buckets || [])
          .filter(
            (b) =>
              typeof b.remainingFraction === 'number' &&
              Number.isFinite(b.remainingFraction) &&
              b.remainingFraction >= 0 &&
              b.remainingFraction <= 1
          )
          .map((b) => ({
            bucketId: b.bucketId || b.window,
            displayName: b.displayName || b.window,
            window: b.window,
            remainingFraction: b.remainingFraction,
            resetTime: b.resetTime || ''
          }))
      }))
      .filter((g) => g.buckets && g.buckets.length > 0);
    if (groups.length > 0) {
      quotaSummary = { response: { groups } };
    }
  } else if (payload.quota && typeof payload.quota === 'object') {
    const grouped = new Map<string, UserQuotaBucket[]>();
    for (const [key, entry] of Object.entries(payload.quota)) {
      if (!entry || entry.disabled === true) continue;
      const e = entry as CliStatusLineQuotaEntry;
      if (
        typeof e.remaining_fraction !== 'number' ||
        !Number.isFinite(e.remaining_fraction) ||
        e.remaining_fraction < 0 ||
        e.remaining_fraction > 1
      ) {
        continue;
      }
      const win = inferBucketWindow(key);
      if (!win) continue;
      const groupName = inferGroupDisplayName(key, payload.activeGroupId, payload.modelId);
      let resetTime = typeof e.reset_time === 'string' ? e.reset_time.trim() : '';
      if (!resetTime && typeof e.reset_in_seconds === 'number' && Number.isFinite(e.reset_in_seconds) && e.reset_in_seconds > 0) {
        resetTime = new Date(observedAt + e.reset_in_seconds * 1000).toISOString();
      }
      const list = grouped.get(groupName) || [];
      list.push({
        bucketId: key,
        displayName: win === '5h' ? 'Five Hour Limit Remaining' : 'Weekly Limit Remaining',
        window: win,
        remainingFraction: e.remaining_fraction,
        resetTime
      });
      grouped.set(groupName, list);
    }
    if (grouped.size > 0) {
      const groups: UserQuotaGroup[] = Array.from(grouped.entries()).map(([displayName, buckets]) => ({
        displayName,
        buckets
      }));
      quotaSummary = { response: { groups } };
    }
  }

  if (!quotaSummary) {
    return null;
  }

  const userStatus =
    payload.userStatus?.userStatus
      ? payload.userStatus
      : buildUserStatusFromPlan(rawEmail, payload.planTier, payload.planDetails);

  return {
    source: payload.source,
    email: rawEmail,
    observedAt,
    quotaSummary,
    userStatus,
    signature: buildQuotaSummarySignature(rawEmail, quotaSummary)
  };
}

function aggregateStableWindowCapacity(
  transitions: QuotaWindowTransition[] | undefined,
  windowType: '5h' | 'weekly',
  groupName?: string,
  nowMs = Date.now()
): { tokens?: number; cost?: number } {
  if (!transitions || transitions.length === 0) return {};

  const targetGroup = groupName?.trim();
  const matching: QuotaWindowTransition[] = [];
  for (let i = transitions.length - 1; i >= 0; i--) {
    const t = transitions[i];
    if (t.windowType !== windowType) continue;
    if (nowMs - t.timestamp > TRANSITION_AGGREGATION_MAX_AGE_MS) break;
    if (targetGroup && t.groupName && t.groupName !== targetGroup) continue;
    if (!(t.deltaFraction > 0) || !(t.deltaTokens > 0)) continue;
    matching.push(t);
    if (matching.length >= TRANSITION_AGGREGATION_COUNT) break;
  }

  if (matching.length === 0) return {};

  // Telescoping sum ratio (ΣΔTokens / ΣΔQ and ΣΔCost / ΣΔQ) cancels boundary timing skew
  // between async quota RPCs and local SQLite step commits.
  let sumTokens = 0;
  let sumDeltaQTokens = 0;
  let sumCost = 0;
  let sumDeltaQCost = 0;

  for (const t of matching) {
    sumTokens += t.deltaTokens;
    sumDeltaQTokens += t.deltaFraction;
    if (typeof t.deltaCost === 'number' && t.deltaCost > 0) {
      sumCost += t.deltaCost;
      sumDeltaQCost += t.deltaFraction;
    }
  }

  const tokens = sumDeltaQTokens > 0 ? Math.round(sumTokens / sumDeltaQTokens) : undefined;
  let cost: number | undefined;
  if (sumDeltaQCost > 0 && sumCost > 0) {
    cost = Math.round((sumCost / sumDeltaQCost) * 100) / 100;
  } else if (typeof tokens === 'number' && tokens > 0) {
    const fallbackTotalCost = (tokens * FALLBACK_COST_PER_M_TOKENS) / 1_000_000;
    cost = Math.round(fallbackTotalCost * 100) / 100;
  }

  return { tokens, cost };
}

function isSnapshotCostWithinBounds(h: CalibrationSnapshot): boolean {
  if (typeof h.fiveHourCost === 'number' && (h.fiveHourCost < MIN_5H_COST || h.fiveHourCost > MAX_5H_COST)) {
    return false;
  }
  if (typeof h.sevenDayCost === 'number' && (h.sevenDayCost < MIN_WEEKLY_COST || h.sevenDayCost > MAX_WEEKLY_COST)) {
    return false;
  }
  return true;
}

function mergeSnapshotIntoExisting(
  target: CalibrationSnapshot,
  incoming: CalibrationSnapshot
): CalibrationSnapshot {
  const merged: CalibrationSnapshot = {
    ...target,
    timestamp: Math.max(target.timestamp || 0, incoming.timestamp || 0),
    dateKey: target.dateKey || incoming.dateKey,
    deltaCost: (target.deltaCost || 0) + (incoming.deltaCost || 0),
    deltaTokens: (target.deltaTokens || 0) + (incoming.deltaTokens || 0)
  };
  if (typeof incoming.fiveHourCost === 'number') merged.fiveHourCost = incoming.fiveHourCost;
  if (typeof incoming.fiveHourTokens === 'number') merged.fiveHourTokens = incoming.fiveHourTokens;
  if (typeof incoming.sevenDayCost === 'number') merged.sevenDayCost = incoming.sevenDayCost;
  if (typeof incoming.sevenDayTokens === 'number') merged.sevenDayTokens = incoming.sevenDayTokens;
  if (typeof incoming.deltaQ5h === 'number') merged.deltaQ5h = incoming.deltaQ5h;
  if (typeof incoming.deltaQWeekly === 'number') merged.deltaQWeekly = incoming.deltaQWeekly;
  if (incoming.userTier) merged.userTier = incoming.userTier;
  if (incoming.planName) merged.planName = incoming.planName;
  if (incoming.groupName) merged.groupName = incoming.groupName;
  return merged;
}

function normalizeDailyHistory(history: CalibrationSnapshot[]): CalibrationSnapshot[] {
  const byDate = new Map<string, CalibrationSnapshot>();
  const sorted = [...history].sort((a, b) => (a.dateKey || '').localeCompare(b.dateKey || '') || (a.timestamp || 0) - (b.timestamp || 0));
  for (const item of sorted) {
    if (!item?.dateKey) continue;
    const prev = byDate.get(item.dateKey);
    byDate.set(item.dateKey, prev ? mergeSnapshotIntoExisting(prev, item) : { ...item });
  }
  const normalized = Array.from(byDate.values()).sort((a, b) => a.dateKey.localeCompare(b.dateKey));
  return normalized.length > MAX_HISTORY_DAYS ? normalized.slice(-MAX_HISTORY_DAYS) : normalized;
}

function writeJsonAtomicSync(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

/**
 * Extracts the actively burning quota group and its 5h/weekly remaining fractions.
 */
export function extractActiveQuotaFractions(
  quotaSummary: RetrieveUserQuotaSummaryResponse | null,
  preferredModelId?: string
): {
  frac5h?: number;
  fracWeekly?: number;
  activeGroup?: UserQuotaGroup;
  activeGroupId?: string;
  windowStart5hMs?: number;
  windowStartWeeklyMs?: number;
  resetTime5h?: string;
  resetTimeWeekly?: string;
} {
  const groups = quotaSummary?.response?.groups || [];
  let activeGroup: UserQuotaGroup | null = null;

  if (preferredModelId) {
    for (const g of groups) {
      if (!g.buckets || g.buckets.length === 0) continue;
      const gId = g.displayName || g.description;
      if (gId && doesModelBelongToQuotaGroup(preferredModelId, gId)) {
        activeGroup = g;
        break;
      }
    }
  }

  if (!activeGroup) {
    let minFraction = 1.0;
    for (const g of groups) {
      for (const b of g.buckets || []) {
        if (typeof b.remainingFraction === 'number' && b.remainingFraction < minFraction) {
          minFraction = b.remainingFraction;
          activeGroup = g;
        }
      }
    }
  }

  if (!activeGroup && groups.length > 0) {
    activeGroup = groups[0];
  }

  const bucket5h = activeGroup?.buckets?.find((b) => b.window === '5h');
  const bucketWeekly = activeGroup?.buckets?.find((b) => b.window === 'weekly');

  let windowStart5hMs: number | undefined;
  if (bucket5h?.resetTime) {
    const t = new Date(bucket5h.resetTime).getTime();
    if (!isNaN(t)) {
      windowStart5hMs = t - 5 * 3600 * 1000;
    }
  }

  let windowStartWeeklyMs: number | undefined;
  if (bucketWeekly?.resetTime) {
    const t = new Date(bucketWeekly.resetTime).getTime();
    if (!isNaN(t)) {
      windowStartWeeklyMs = t - 7 * 86400 * 1000;
    }
  }

  return {
    frac5h: bucket5h?.remainingFraction,
    fracWeekly: bucketWeekly?.remainingFraction,
    activeGroup: activeGroup || undefined,
    activeGroupId: activeGroup?.displayName || activeGroup?.description,
    windowStart5hMs,
    windowStartWeeklyMs,
    resetTime5h: bucket5h?.resetTime,
    resetTimeWeekly: bucketWeekly?.resetTime
  };
}

export class QuotaTracker {
  private readonly storageDir?: string;
  private readonly calibrationFilePath?: string;
  private readonly baselinesFilePath?: string;
  private readonly lsAddress: string;
  private readonly csrfToken: string;
  private readonly fetchTimeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly disableLocalLsFetch: boolean;
  private readonly ingestedSourceTtlMs: number;

  private latestQuotaSummary: RetrieveUserQuotaSummaryResponse | null = null;
  private latestUserStatus: GetUserStatusResponse | null = null;
  private lastFetchTime = 0;
  private quotaSummaryVersion = 0;
  private cacheEpoch = 0;
  private inFlightFetch: Promise<RetrieveUserQuotaSummaryResponse | null> | null = null;
  private inFlightUserStatusFetch: Promise<GetUserStatusResponse | null> | null = null;

  private readonly baselines = new Map<string, QuotaObservationPoint>();
  private readonly calibrations = new Map<string, PersistedCalibrationRecord>();
  private readonly dirtyAccounts = new Set<string>();
  private readonly lastObservedSummaryVersionByAccount = new Map<string, number>();
  private readonly ingestedSources = new Map<AccountClientSource, IngestedQuotaSourceState>();

  constructor(options?: QuotaTrackerOptions) {
    this.storageDir =
      options?.storageDir ||
      resolveAuraStorageDirs(process.platform, process.env, os.homedir(), path).configDir;
    this.calibrationFilePath = path.join(this.storageDir, 'quota_calibration.json');
    this.baselinesFilePath = path.join(this.storageDir, 'quota_baselines.json');

    this.lsAddress = options?.lsAddress || process.env.ANTIGRAVITY_LS_ADDRESS || 'localhost:5387';
    this.csrfToken = options?.csrfToken || process.env.ANTIGRAVITY_CSRF_TOKEN || '';
    this.fetchTimeoutMs = options?.fetchTimeoutMs || 1500;
    this.cacheTtlMs = options?.cacheTtlMs || 20_000;
    this.disableLocalLsFetch = Boolean(options?.disableLocalLsFetch);
    this.ingestedSourceTtlMs = options?.ingestedSourceTtlMs || DEFAULT_INGESTED_SOURCE_TTL_MS;

    this.loadCalibrations();
    this.loadBaselines();
    if (!this.disableLocalLsFetch) {
      // Warm up background fetch on startup so first evaluation does not hit uninitialized state
      void this.fetchQuotaSummary();
      void this.fetchUserStatus();
    }
  }

  public getLatestQuotaSummary(): RetrieveUserQuotaSummaryResponse | null {
    return this.latestQuotaSummary;
  }

  public getLatestUserStatus(): GetUserStatusResponse | null {
    return this.latestUserStatus;
  }

  public resetLiveCache(): void {
    this.cacheEpoch++;
    this.latestUserStatus = null;
    this.latestQuotaSummary = null;
    this.lastFetchTime = 0;
    this.quotaSummaryVersion = 0;
    this.inFlightFetch = null;
    this.inFlightUserStatusFetch = null;
    this.lastObservedSummaryVersionByAccount.clear();
  }

  public ingestQuotaSnapshot(
    payload: QuotaIngestPayload,
    opts?: { mirrorOnly?: boolean }
  ): QuotaIngestResult {
    const normalized = normalizeIngestedQuotaPayload(payload);
    if (!normalized) {
      return {
        accepted: false,
        changed: false,
        email: null,
        source: payload?.source === 'app' ? 'app' : 'cli'
      };
    }

    const prev = this.ingestedSources.get(normalized.source);
    const sameEmail = Boolean(prev && prev.email.toLowerCase() === normalized.email.toLowerCase());
    const changed = !prev || !sameEmail || prev.signature !== normalized.signature;
    const nextVersion = prev ? (changed ? prev.summaryVersion + 1 : prev.summaryVersion) : 1;

    const mergedUserStatus =
      normalized.userStatus?.userStatus?.planStatus?.planInfo?.planName ||
      normalized.userStatus?.userStatus?.userTier?.name
        ? normalized.userStatus
        : sameEmail && prev?.userStatus
          ? prev.userStatus
          : normalized.userStatus;

    this.ingestedSources.set(normalized.source, {
      source: normalized.source,
      email: normalized.email,
      planTier: payload.planTier?.trim() || (sameEmail ? prev?.planTier : undefined),
      modelId: payload.modelId?.trim() || (sameEmail ? prev?.modelId : undefined),
      updatedAt: normalized.observedAt,
      summaryVersion: nextVersion,
      signature: normalized.signature,
      mirrorOnly: Boolean(opts?.mirrorOnly),
      quotaSummary: normalized.quotaSummary,
      userStatus: mergedUserStatus
    });

    return {
      accepted: true,
      changed,
      email: normalized.email,
      source: normalized.source
    };
  }

  public getLiveQuotaSources(nowMs = Date.now()): LiveQuotaSourceSnapshot[] {
    const active: LiveQuotaSourceSnapshot[] = [];
    for (const [source, state] of this.ingestedSources.entries()) {
      if (nowMs - state.updatedAt > this.ingestedSourceTtlMs) {
        this.ingestedSources.delete(source);
        continue;
      }
      active.push({
        source: state.source,
        email: state.email,
        planTier: state.planTier,
        modelId: state.modelId,
        updatedAt: state.updatedAt,
        summaryVersion: state.summaryVersion,
        quotaSummary: state.quotaSummary,
        userStatus: state.userStatus
      });
    }
    return active;
  }

  public getAllLiveQuotaEmails(nowMs = Date.now()): Set<string> {
    const emails = new Set<string>();
    const localEmail = this.latestUserStatus?.userStatus?.email?.trim().toLowerCase();
    if (localEmail) {
      emails.add(localEmail);
    }
    for (const src of this.getLiveQuotaSources(nowMs)) {
      emails.add(src.email.toLowerCase());
    }
    return emails;
  }

  public resolveLiveSourceForAccount(
    account: string,
    nowMs = Date.now()
  ): QuotaOverrideSource | null {
    const lower = account.trim().toLowerCase();
    if (!lower) return null;

    const localEmail = this.latestUserStatus?.userStatus?.email?.trim().toLowerCase();
    if (localEmail && localEmail === lower && this.latestQuotaSummary) {
      return {
        sourceKey: 'local-ls',
        summary: this.latestQuotaSummary,
        userStatus: this.latestUserStatus,
        summaryVersion: this.quotaSummaryVersion,
        mirrorOnly: false
      };
    }

    // Prefer 'app' over 'cli' when both clients are logged into the same account
    // so only one authoritative stream drives differential calibration.
    const orderedSources: AccountClientSource[] = ['app', 'cli'];
    for (const src of orderedSources) {
      const state = this.ingestedSources.get(src);
      if (!state) continue;
      if (nowMs - state.updatedAt > this.ingestedSourceTtlMs) {
        this.ingestedSources.delete(src);
        continue;
      }
      if (state.email.toLowerCase() === lower) {
        return {
          sourceKey: `ingest:${src}`,
          summary: state.quotaSummary,
          userStatus: state.userStatus,
          summaryVersion: state.summaryVersion,
          mirrorOnly: state.mirrorOnly
        };
      }
    }

    return null;
  }

  public getLatestPlanDetails(statusOverride?: GetUserStatusResponse | null): AccountPlanDetails | undefined {
    return extractPlanDetailsFromUserStatus(statusOverride ?? this.latestUserStatus);
  }

  public getActiveQuotaWindows(
    preferredModelId?: string,
    summaryOverride?: RetrieveUserQuotaSummaryResponse | null
  ): {
    frac5h?: number;
    fracWeekly?: number;
    activeGroup?: UserQuotaGroup;
    activeGroupId?: string;
    windowStart5hMs?: number;
    windowStartWeeklyMs?: number;
    resetTime5h?: string;
    resetTimeWeekly?: string;
  } {
    return extractActiveQuotaFractions(
      summaryOverride === undefined ? this.latestQuotaSummary : summaryOverride,
      preferredModelId
    );
  }

  public setLatestQuotaSummaryForTesting(summary: RetrieveUserQuotaSummaryResponse | null): void {
    this.latestQuotaSummary = summary;
    this.lastFetchTime = Date.now();
    this.quotaSummaryVersion++;
  }

  public setLatestUserStatusForTesting(status: GetUserStatusResponse | null): void {
    this.latestUserStatus = status;
  }

  public setCalibrationForTesting(account: string, record: PersistedCalibrationRecord): void {
    this.calibrations.set(account, record);
    this.dirtyAccounts.add(account);
  }

  public getQuotaSummaryVersion(): number {
    return this.quotaSummaryVersion;
  }

  private findCalibrationRecord(account: string): PersistedCalibrationRecord | undefined {
    const exact = this.calibrations.get(account);
    if (exact) return exact;
    const lower = account.trim().toLowerCase();
    for (const [key, rec] of this.calibrations.entries()) {
      if (key.toLowerCase() === lower) return rec;
    }
    return undefined;
  }

  public getCalibrationRecord(account: string): PersistedCalibrationRecord | undefined {
    return this.findCalibrationRecord(account);
  }

  private sanitizeCalibrationRecord(
    rec: Partial<PersistedCalibrationRecord>
  ): { record: PersistedCalibrationRecord; dirty: boolean } {
    let dirty = false;
    let fiveHourCost = typeof rec.fiveHourCost === 'number' ? rec.fiveHourCost : undefined;
    let sevenDayCost = typeof rec.sevenDayCost === 'number' ? rec.sevenDayCost : undefined;
    let fiveHourTokens = typeof rec.fiveHourTokens === 'number' ? rec.fiveHourTokens : undefined;
    let sevenDayTokens = typeof rec.sevenDayTokens === 'number' ? rec.sevenDayTokens : undefined;

    if (typeof fiveHourCost === 'number' && (fiveHourCost > MAX_5H_COST || fiveHourCost < MIN_5H_COST)) {
      fiveHourCost = 35.0;
      dirty = true;
    }
    if (typeof sevenDayCost === 'number' && (sevenDayCost > MAX_WEEKLY_COST || sevenDayCost < MIN_WEEKLY_COST)) {
      sevenDayCost = 100.0;
      dirty = true;
    }
    if (typeof fiveHourTokens === 'number' && (fiveHourTokens > MAX_5H_TOKENS || fiveHourTokens < MIN_5H_TOKENS)) {
      fiveHourTokens = 250_000_000;
      dirty = true;
    }
    if (typeof sevenDayTokens === 'number' && (sevenDayTokens > MAX_WEEKLY_TOKENS || sevenDayTokens < MIN_WEEKLY_TOKENS)) {
      sevenDayTokens = 850_000_000;
      dirty = true;
    }

    let cleanedHistory: CalibrationSnapshot[] | undefined;
    if (Array.isArray(rec.history)) {
      const filtered = rec.history.filter(isSnapshotCostWithinBounds);
      cleanedHistory = normalizeDailyHistory(filtered);
      if (cleanedHistory.length !== rec.history.length) {
        dirty = true;
      }
    }

    const cleanedTransitions = Array.isArray(rec.recentTransitions)
      ? rec.recentTransitions.filter(
          (t) => !t.measuredCapacityCost || t.measuredCapacityCost <= MAX_WEEKLY_COST
        )
      : undefined;
    if (Array.isArray(rec.recentTransitions) && cleanedTransitions && cleanedTransitions.length !== rec.recentTransitions.length) {
      dirty = true;
    }

    let cleanedByGroup: Record<string, GroupCalibrationRecord> | undefined;
    if (rec.byGroup && typeof rec.byGroup === 'object') {
      cleanedByGroup = {};
      for (const [gKey, gVal] of Object.entries(rec.byGroup)) {
        if (!gVal || typeof gVal !== 'object') continue;
        let g5hCost = typeof gVal.fiveHourCost === 'number' ? gVal.fiveHourCost : undefined;
        let g7dCost = typeof gVal.sevenDayCost === 'number' ? gVal.sevenDayCost : undefined;
        let g5hTok = typeof gVal.fiveHourTokens === 'number' ? gVal.fiveHourTokens : undefined;
        let g7dTok = typeof gVal.sevenDayTokens === 'number' ? gVal.sevenDayTokens : undefined;
        if (typeof g5hCost === 'number' && (g5hCost > MAX_5H_COST || g5hCost < MIN_5H_COST)) {
          g5hCost = 35.0;
          dirty = true;
        }
        if (typeof g7dCost === 'number' && (g7dCost > MAX_WEEKLY_COST || g7dCost < MIN_WEEKLY_COST)) {
          g7dCost = 100.0;
          dirty = true;
        }
        if (typeof g5hTok === 'number' && (g5hTok > MAX_5H_TOKENS || g5hTok < MIN_5H_TOKENS)) {
          g5hTok = 250_000_000;
          dirty = true;
        }
        if (typeof g7dTok === 'number' && (g7dTok > MAX_WEEKLY_TOKENS || g7dTok < MIN_WEEKLY_TOKENS)) {
          g7dTok = 850_000_000;
          dirty = true;
        }
        cleanedByGroup[gKey] = {
          fiveHourTokens: g5hTok,
          sevenDayTokens: g7dTok,
          fiveHourCost: g5hCost,
          sevenDayCost: g7dCost,
          sampleCount5h: typeof gVal.sampleCount5h === 'number' ? gVal.sampleCount5h : 0,
          sampleCountWeekly: typeof gVal.sampleCountWeekly === 'number' ? gVal.sampleCountWeekly : 0,
          lastUpdated: typeof gVal.lastUpdated === 'number' ? gVal.lastUpdated : Date.now()
        };
      }
    }

    return {
      record: {
        fiveHourTokens,
        sevenDayTokens,
        fiveHourCost,
        sevenDayCost,
        sampleCount5h: typeof rec.sampleCount5h === 'number' ? rec.sampleCount5h : 0,
        sampleCountWeekly: typeof rec.sampleCountWeekly === 'number' ? rec.sampleCountWeekly : 0,
        lastUpdated: typeof rec.lastUpdated === 'number' ? rec.lastUpdated : Date.now(),
        ...(typeof rec.activeGroupId === 'string' ? { activeGroupId: rec.activeGroupId } : {}),
        ...(cleanedByGroup ? { byGroup: cleanedByGroup } : {}),
        planDetails: rec.planDetails,
        history: cleanedHistory,
        recentTransitions: cleanedTransitions
      },
      dirty
    };
  }

  private loadCalibrations(): void {
    if (!this.calibrationFilePath) return;
    try {
      if (fs.existsSync(this.calibrationFilePath)) {
        const raw = fs.readFileSync(this.calibrationFilePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          let dirty = false;
          for (const [acc, rec] of Object.entries(parsed)) {
            if (rec && typeof rec === 'object') {
              const sanitized = this.sanitizeCalibrationRecord(rec as Partial<PersistedCalibrationRecord>);
              if (sanitized.dirty) {
                dirty = true;
                this.dirtyAccounts.add(acc);
              }
              this.calibrations.set(acc, sanitized.record);
            }
          }
          if (dirty) {
            this.saveCalibrations();
          }
        }
      }
    } catch (err) {
      console.warn('[QuotaTracker] Failed to load quota_calibration.json:', err);
    }
  }

  private saveCalibrations(): void {
    if (!this.calibrationFilePath || !this.storageDir) return;
    try {
      const merged: Record<string, PersistedCalibrationRecord> = {};
      if (fs.existsSync(this.calibrationFilePath)) {
        try {
          const raw = fs.readFileSync(this.calibrationFilePath, 'utf8');
          const diskParsed = JSON.parse(raw);
          if (diskParsed && typeof diskParsed === 'object') {
            for (const [acc, rec] of Object.entries(diskParsed)) {
              if (rec && typeof rec === 'object') {
                merged[acc] = this.sanitizeCalibrationRecord(rec as Partial<PersistedCalibrationRecord>).record;
              }
            }
          }
        } catch {}
      }

      for (const [acc, rec] of this.calibrations.entries()) {
        const diskRec = merged[acc];
        if (this.dirtyAccounts.has(acc) || !diskRec || rec.lastUpdated >= diskRec.lastUpdated) {
          merged[acc] = rec;
        } else {
          this.calibrations.set(acc, diskRec);
        }
      }

      writeJsonAtomicSync(this.calibrationFilePath, merged);
      this.dirtyAccounts.clear();
    } catch (err) {
      console.error('[QuotaTracker] Failed to save quota_calibration.json:', err);
    }
  }

  private loadBaselines(): void {
    if (!this.baselinesFilePath) return;
    try {
      if (fs.existsSync(this.baselinesFilePath)) {
        const raw = fs.readFileSync(this.baselinesFilePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          for (const [acc, base] of Object.entries(parsed)) {
            if (base && typeof base === 'object') {
              const b = base as Partial<QuotaObservationPoint>;
              if (typeof b.base5hTokens === 'number' && typeof b.baseWeeklyTokens === 'number') {
                this.baselines.set(acc, {
                  timestamp: typeof b.timestamp === 'number' ? b.timestamp : Date.now(),
                  base5hTokens: b.base5hTokens,
                  baseWeeklyTokens: b.baseWeeklyTokens,
                  base5hCost: typeof b.base5hCost === 'number' ? b.base5hCost : undefined,
                  baseWeeklyCost: typeof b.baseWeeklyCost === 'number' ? b.baseWeeklyCost : undefined,
                  frac5h: typeof b.frac5h === 'number' ? b.frac5h : undefined,
                  fracWeekly: typeof b.fracWeekly === 'number' ? b.fracWeekly : undefined,
                  activeGroupId: typeof b.activeGroupId === 'string' ? b.activeGroupId : undefined,
                  accountTokens: typeof b.accountTokens === 'number' ? b.accountTokens : b.base5hTokens
                });
              }
            }
          }
        }
      }
    } catch {}
  }

  private saveBaselines(): void {
    if (!this.baselinesFilePath || !this.storageDir) return;
    try {
      const serializable: Record<string, QuotaObservationPoint> = {};
      if (fs.existsSync(this.baselinesFilePath)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(this.baselinesFilePath, 'utf8'));
          if (parsed && typeof parsed === 'object') {
            for (const [acc, b] of Object.entries(parsed)) {
              if (b && typeof b === 'object') {
                serializable[acc] = b as QuotaObservationPoint;
              }
            }
          }
        } catch {}
      }
      for (const [acc, b] of this.baselines.entries()) {
        serializable[acc] = b;
      }
      writeJsonAtomicSync(this.baselinesFilePath, serializable);
    } catch {}
  }

  public async fetchUserStatus(force = false): Promise<GetUserStatusResponse | null> {
    if (this.disableLocalLsFetch) {
      return this.latestUserStatus;
    }
    const now = Date.now();
    if (!force && this.latestUserStatus && now - this.lastFetchTime < this.cacheTtlMs) {
      return this.latestUserStatus;
    }
    if (this.inFlightUserStatusFetch) {
      return this.inFlightUserStatusFetch;
    }
    const fetchEpoch = this.cacheEpoch;
    const promise = this.performUserStatusFetch()
      .then((status) => {
        if (status && fetchEpoch === this.cacheEpoch) {
          this.latestUserStatus = status;
        }
        return this.latestUserStatus;
      })
      .finally(() => {
        if (this.inFlightUserStatusFetch === promise) {
          this.inFlightUserStatusFetch = null;
        }
      });
    this.inFlightUserStatusFetch = promise;
    return promise;
  }

  private async performUserStatusFetch(): Promise<GetUserStatusResponse | null> {
    const url = `http://${this.lsAddress}/exa.language_server_pb.LanguageServerService/GetUserStatus`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.fetchTimeoutMs);

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-codeium-csrf-token': this.csrfToken
        },
        body: '{}',
        signal: controller.signal
      });

      if (!res.ok) return null;
      const data = (await res.json()) as GetUserStatusResponse;
      return data;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  public async fetchQuotaSummary(force = false): Promise<RetrieveUserQuotaSummaryResponse | null> {
    if (this.disableLocalLsFetch) {
      return this.latestQuotaSummary;
    }
    const now = Date.now();
    if (!force && this.latestQuotaSummary && now - this.lastFetchTime < this.cacheTtlMs) {
      return this.latestQuotaSummary;
    }

    if (this.inFlightFetch) {
      return this.inFlightFetch;
    }

    const fetchEpoch = this.cacheEpoch;
    const promise = this.performFetch()
      .then((summary) => {
        if (summary && fetchEpoch === this.cacheEpoch) {
          this.latestQuotaSummary = summary;
          this.lastFetchTime = Date.now();
          this.quotaSummaryVersion++;
        }
        return this.latestQuotaSummary;
      })
      .finally(() => {
        if (this.inFlightFetch === promise) {
          this.inFlightFetch = null;
        }
      });
    this.inFlightFetch = promise;

    return promise;
  }

  private async performFetch(): Promise<RetrieveUserQuotaSummaryResponse | null> {
    const url = `http://${this.lsAddress}/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.fetchTimeoutMs);

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-codeium-csrf-token': this.csrfToken
        },
        body: '{}',
        signal: controller.signal
      });

      if (!res.ok) return null;
      const data = (await res.json()) as RetrieveUserQuotaSummaryResponse;
      return data;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private upsertDailyHistory(
    record: PersistedCalibrationRecord,
    snapshot: CalibrationSnapshot
  ): void {
    const list = record.history ? [...record.history] : [];
    const idx = list.findIndex((h) => h.dateKey === snapshot.dateKey);
    if (idx >= 0) {
      list[idx] = mergeSnapshotIntoExisting(list[idx], snapshot);
    } else {
      list.push(snapshot);
    }
    record.history = normalizeDailyHistory(list);
  }

  private resolveGroupCalibrationView(
    record: PersistedCalibrationRecord | undefined,
    activeGroupId?: string
  ): {
    fiveHourTokens?: number;
    sevenDayTokens?: number;
    fiveHourCost?: number;
    sevenDayCost?: number;
    sampleCount5h: number;
    sampleCountWeekly: number;
    lastUpdated: number;
  } {
    if (!record) {
      return { sampleCount5h: 0, sampleCountWeekly: 0, lastUpdated: 0 };
    }
    if (!activeGroupId) {
      return {
        fiveHourTokens: record.fiveHourTokens,
        sevenDayTokens: record.sevenDayTokens,
        fiveHourCost: record.fiveHourCost,
        sevenDayCost: record.sevenDayCost,
        sampleCount5h: record.sampleCount5h,
        sampleCountWeekly: record.sampleCountWeekly,
        lastUpdated: record.lastUpdated
      };
    }

    const groupKey = normalizeQuotaGroupKey(activeGroupId);
    const byGroupEntry = record.byGroup?.[groupKey];
    if (byGroupEntry) {
      return byGroupEntry;
    }

    // Backward compatibility: legacy or 'default' records without an explicit named group
    // can seed the first resolved named group; only distinct named groups stay isolated.
    const inferredLegacyGroup =
      record.activeGroupId ||
      record.history?.[record.history.length - 1]?.groupName;
    if (!inferredLegacyGroup || inferredLegacyGroup === 'default' || inferredLegacyGroup === groupKey) {
      return {
        fiveHourTokens: record.fiveHourTokens,
        sevenDayTokens: record.sevenDayTokens,
        fiveHourCost: record.fiveHourCost,
        sevenDayCost: record.sevenDayCost,
        sampleCount5h: record.sampleCount5h,
        sampleCountWeekly: record.sampleCountWeekly,
        lastUpdated: record.lastUpdated
      };
    }

    return { sampleCount5h: 0, sampleCountWeekly: 0, lastUpdated: record.lastUpdated };
  }

  private syncGroupIntoRecord(
    record: PersistedCalibrationRecord,
    groupKey: string,
    groupRec: GroupCalibrationRecord
  ): void {
    if (!record.byGroup) {
      record.byGroup = {};
      const legacyGroup =
        record.activeGroupId ||
        record.history?.[record.history.length - 1]?.groupName;
      if (
        legacyGroup &&
        legacyGroup !== groupKey &&
        (record.fiveHourTokens || record.sevenDayTokens || record.fiveHourCost || record.sevenDayCost)
      ) {
        record.byGroup[legacyGroup] = {
          fiveHourTokens: record.fiveHourTokens,
          sevenDayTokens: record.sevenDayTokens,
          fiveHourCost: record.fiveHourCost,
          sevenDayCost: record.sevenDayCost,
          sampleCount5h: record.sampleCount5h,
          sampleCountWeekly: record.sampleCountWeekly,
          lastUpdated: record.lastUpdated
        };
      }
    }
    record.byGroup[groupKey] = { ...groupRec };
    record.activeGroupId = groupKey;
    record.fiveHourTokens = groupRec.fiveHourTokens;
    record.sevenDayTokens = groupRec.sevenDayTokens;
    record.fiveHourCost = groupRec.fiveHourCost;
    record.sevenDayCost = groupRec.sevenDayCost;
    record.sampleCount5h = groupRec.sampleCount5h;
    record.sampleCountWeekly = groupRec.sampleCountWeekly;
    record.lastUpdated = groupRec.lastUpdated;
  }

  private processWindowDifferential(params: {
    windowType: '5h' | 'weekly';
    account: string;
    record: PersistedCalibrationRecord;
    groupRec: GroupCalibrationRecord;
    baseFrac: number;
    currFrac: number;
    baseTokens: number;
    currTokens: number;
    baseCost?: number;
    currCost?: number;
    groupName?: string;
    dateKey: string;
    planDetails?: AccountPlanDetails;
  }): {
    updated: boolean;
    baselineDirty: boolean;
    nextFrac: number;
    nextTokens: number;
    nextCost?: number;
  } {
    const {
      windowType,
      account,
      record,
      groupRec,
      baseFrac,
      currFrac,
      baseTokens,
      currTokens,
      baseCost,
      currCost,
      groupName,
      dateKey,
      planDetails
    } = params;

    if (currFrac > baseFrac + 0.05) {
      return {
        updated: false,
        baselineDirty: true,
        nextFrac: currFrac,
        nextTokens: currTokens,
        nextCost: currCost
      };
    }

    const deltaQ = baseFrac - currFrac;
    const deltaTokens = currTokens - baseTokens;
    const deltaCost =
      typeof currCost === 'number' && typeof baseCost === 'number'
        ? currCost - baseCost
        : undefined;

    if (deltaTokens < 0 || (typeof deltaCost === 'number' && deltaCost < 0)) {
      return {
        updated: false,
        baselineDirty: true,
        nextFrac: currFrac,
        nextTokens: currTokens,
        nextCost: currCost
      };
    }

    if (
      deltaQ >= 0.005 &&
      deltaTokens < 10_000 &&
      (deltaCost === undefined || deltaCost < 0.02)
    ) {
      return {
        updated: false,
        baselineDirty: true,
        nextFrac: currFrac,
        nextTokens: currTokens,
        nextCost: currCost
      };
    }

    const minDeltaQ = windowType === '5h' ? 0.003 : 0.002;
    const minDeltaTokens = windowType === '5h' ? 80_000 : 150_000;
    const minDeltaCost = windowType === '5h' ? 0.15 : 0.25;
    const isTriggered =
      deltaQ >= minDeltaQ &&
      (deltaTokens >= minDeltaTokens || (typeof deltaCost === 'number' && deltaCost >= minDeltaCost));

    if (!isTriggered) {
      return {
        updated: false,
        baselineDirty: false,
        nextFrac: baseFrac,
        nextTokens: baseTokens,
        nextCost: baseCost
      };
    }

    const measuredTokens = Math.round(deltaTokens / deltaQ);
    let measuredCost: number | undefined;
    if (typeof deltaCost === 'number' && deltaCost > 0) {
      measuredCost = Math.round((deltaCost / deltaQ) * 100) / 100;
    } else if (deltaTokens > 0) {
      const fallbackCost = (deltaTokens * FALLBACK_COST_PER_M_TOKENS) / 1_000_000;
      measuredCost = Math.round((fallbackCost / deltaQ) * 100) / 100;
    }

    const minTokens = windowType === '5h' ? MIN_5H_TOKENS : MIN_WEEKLY_TOKENS;
    const maxTokens = windowType === '5h' ? MAX_5H_TOKENS : MAX_WEEKLY_TOKENS;
    const minCost = windowType === '5h' ? MIN_5H_COST : MIN_WEEKLY_COST;
    const maxCost = windowType === '5h' ? MAX_5H_COST : MAX_WEEKLY_COST;

    const tokensValid = measuredTokens >= minTokens && measuredTokens <= maxTokens;
    const costValid =
      measuredCost === undefined || (measuredCost >= minCost && measuredCost <= maxCost);

    if (!tokensValid || !costValid) {
      return {
        updated: false,
        baselineDirty: false,
        nextFrac: baseFrac,
        nextTokens: baseTokens,
        nextCost: baseCost
      };
    }

    const nowMs = Date.now();
    if (!record.recentTransitions) record.recentTransitions = [];
    record.recentTransitions.push({
      timestamp: nowMs,
      account,
      windowType,
      prevFraction: baseFrac,
      currFraction: currFrac,
      deltaFraction: deltaQ,
      deltaTokens,
      deltaCost,
      measuredCapacityTokens: measuredTokens,
      measuredCapacityCost: measuredCost,
      ...(groupName ? { groupName } : {})
    });
    if (record.recentTransitions.length > 30) {
      record.recentTransitions = record.recentTransitions.slice(-30);
    }

    const aggregated = aggregateStableWindowCapacity(
      record.recentTransitions,
      windowType,
      groupName,
      nowMs
    );
    const finalTokens =
      typeof aggregated.tokens === 'number' &&
      aggregated.tokens >= minTokens &&
      aggregated.tokens <= maxTokens
        ? aggregated.tokens
        : measuredTokens;
    const finalCost =
      typeof aggregated.cost === 'number' &&
      aggregated.cost >= minCost &&
      aggregated.cost <= maxCost
        ? aggregated.cost
        : measuredCost;

    groupRec.lastUpdated = nowMs;
    if (windowType === '5h') {
      groupRec.fiveHourTokens = finalTokens;
      if (typeof finalCost === 'number') {
        groupRec.fiveHourCost = finalCost;
      }
      groupRec.sampleCount5h++;
      this.upsertDailyHistory(record, {
        timestamp: nowMs,
        dateKey,
        fiveHourCost: finalCost,
        fiveHourTokens: finalTokens,
        userTier: planDetails?.userTierName || planDetails?.userTierId,
        planName: planDetails?.planName,
        deltaCost: deltaCost || 0,
        deltaTokens,
        deltaQ5h: deltaQ,
        groupName
      });
    } else {
      groupRec.sevenDayTokens = finalTokens;
      if (typeof finalCost === 'number') {
        groupRec.sevenDayCost = finalCost;
      }
      groupRec.sampleCountWeekly++;
      this.upsertDailyHistory(record, {
        timestamp: nowMs,
        dateKey,
        sevenDayCost: finalCost,
        sevenDayTokens: finalTokens,
        userTier: planDetails?.userTierName || planDetails?.userTierId,
        planName: planDetails?.planName,
        deltaCost: deltaCost || 0,
        deltaTokens,
        deltaQWeekly: deltaQ,
        groupName
      });
    }

    return {
      updated: true,
      baselineDirty: true,
      nextFrac: currFrac,
      nextTokens: currTokens,
      nextCost: currCost
    };
  }

  private enforceWindowPhysicalLowerBound(params: {
    windowType: '5h' | 'weekly';
    groupRec: GroupCalibrationRecord;
    usedTokens: number;
    usedCost?: number;
    remainingFraction?: number;
  }): boolean {
    const { windowType, groupRec, usedTokens, usedCost, remainingFraction } = params;
    const is5h = windowType === '5h';
    const minTokens = is5h ? MIN_5H_TOKENS : MIN_WEEKLY_TOKENS;
    const maxTokens = is5h ? MAX_5H_TOKENS : MAX_WEEKLY_TOKENS;
    const minCost = is5h ? MIN_5H_COST : MIN_WEEKLY_COST;
    const maxCost = is5h ? MAX_5H_COST : MAX_WEEKLY_COST;

    const currCapTokens = is5h ? groupRec.fiveHourTokens : groupRec.sevenDayTokens;
    const currCapCost = is5h ? groupRec.fiveHourCost : groupRec.sevenDayCost;

    const tokensExceeded =
      typeof usedTokens === 'number' &&
      usedTokens > 0 &&
      usedTokens <= maxTokens &&
      typeof currCapTokens === 'number' &&
      currCapTokens < usedTokens;

    const costExceeded =
      typeof usedCost === 'number' &&
      usedCost > 0 &&
      usedCost <= maxCost &&
      typeof currCapCost === 'number' &&
      currCapCost < usedCost;

    if (!tokensExceeded && !costExceeded) {
      return false;
    }

    // When remainingFraction is known and at least 15% of the bucket is consumed,
    // extrapolate the physical lower bound (used / (1 - frac)) instead of clamping to used alone.
    const usedFrac =
      typeof remainingFraction === 'number' && remainingFraction >= 0 && remainingFraction <= 0.85
        ? 1 - remainingFraction
        : 1;

    let changed = false;

    if (typeof usedTokens === 'number' && usedTokens > 0) {
      const extrapolatedTokens = Math.min(maxTokens, Math.round(usedTokens / usedFrac));
      if (
        extrapolatedTokens >= minTokens &&
        typeof currCapTokens === 'number' &&
        extrapolatedTokens > currCapTokens &&
        (tokensExceeded || costExceeded)
      ) {
        if (is5h) groupRec.fiveHourTokens = extrapolatedTokens;
        else groupRec.sevenDayTokens = extrapolatedTokens;
        changed = true;
      }
    }

    if (typeof usedCost === 'number' && usedCost > 0) {
      const extrapolatedCost = Math.min(maxCost, Math.round((usedCost / usedFrac) * 100) / 100);
      if (
        extrapolatedCost >= minCost &&
        typeof currCapCost === 'number' &&
        extrapolatedCost > currCapCost &&
        (tokensExceeded || costExceeded)
      ) {
        if (is5h) groupRec.fiveHourCost = extrapolatedCost;
        else groupRec.sevenDayCost = extrapolatedCost;
        changed = true;
      }
    }

    return changed;
  }

  /**
   * Differential Calibration Algorithm (ΔTokens / ΔQuota)
   * Uses telescoping transition ratios over recent same-group samples to cancel async boundary skew.
   */
  public recordObservation(
    account: string,
    currentAccountTokens: number,
    frac5h?: number,
    fracWeekly?: number,
    currentAccountCost?: number,
    activeGroupId?: string,
    planDetailsOverride?: AccountPlanDetails
  ): void {
    const base = this.baselines.get(account);
    if (!base) {
      this.baselines.set(account, {
        timestamp: Date.now(),
        accountTokens: currentAccountTokens,
        base5hTokens: currentAccountTokens,
        baseWeeklyTokens: currentAccountTokens,
        base5hCost: currentAccountCost,
        baseWeeklyCost: currentAccountCost,
        frac5h,
        fracWeekly,
        activeGroupId
      });
      this.saveBaselines();
      return;
    }

    let baselineDirty = false;

    // If quota group changed dynamically (e.g. from Gemini to 3P), reset baseline to prevent cross-group pollution
    if (activeGroupId && base.activeGroupId && activeGroupId !== base.activeGroupId) {
      base.timestamp = Date.now();
      base.activeGroupId = activeGroupId;
      base.accountTokens = currentAccountTokens;
      base.base5hTokens = currentAccountTokens;
      base.baseWeeklyTokens = currentAccountTokens;
      base.base5hCost = currentAccountCost;
      base.baseWeeklyCost = currentAccountCost;
      base.frac5h = frac5h;
      base.fracWeekly = fracWeekly;
      this.saveBaselines();
      return;
    }
    if (activeGroupId && !base.activeGroupId) {
      base.activeGroupId = activeGroupId;
      baselineDirty = true;
    }

    // Self-healing: if baseline fraction was recorded as undefined (e.g. cold start), repair it now
    if (typeof base.frac5h !== 'number' && typeof frac5h === 'number') {
      base.frac5h = frac5h;
      base.base5hTokens = currentAccountTokens;
      base.base5hCost = currentAccountCost;
      baselineDirty = true;
    }
    if (typeof base.fracWeekly !== 'number' && typeof fracWeekly === 'number') {
      base.fracWeekly = fracWeekly;
      base.baseWeeklyTokens = currentAccountTokens;
      base.baseWeeklyCost = currentAccountCost;
      baselineDirty = true;
    }
    if (typeof base.base5hCost !== 'number' && typeof currentAccountCost === 'number') {
      base.base5hCost = currentAccountCost;
      baselineDirty = true;
    }
    if (typeof base.baseWeeklyCost !== 'number' && typeof currentAccountCost === 'number') {
      base.baseWeeklyCost = currentAccountCost;
      baselineDirty = true;
    }

    const effectiveGroupName = activeGroupId || base.activeGroupId;
    const groupKey = normalizeQuotaGroupKey(effectiveGroupName);
    const existingRecord = this.calibrations.get(account);
    const record: PersistedCalibrationRecord = existingRecord || {
      sampleCount5h: 0,
      sampleCountWeekly: 0,
      lastUpdated: Date.now()
    };

    const existingGroupView = this.resolveGroupCalibrationView(existingRecord, effectiveGroupName);
    const groupRec: GroupCalibrationRecord = { ...existingGroupView };

    const planDetails = planDetailsOverride || this.getLatestPlanDetails();
    if (planDetails) {
      record.planDetails = planDetails;
    }

    const { dateKey } = formatLocalDateAndHourKeys(new Date());
    let updated = false;

    if (typeof base.frac5h === 'number' && typeof frac5h === 'number') {
      const res5h = this.processWindowDifferential({
        windowType: '5h',
        account,
        record,
        groupRec,
        baseFrac: base.frac5h,
        currFrac: frac5h,
        baseTokens: base.base5hTokens ?? base.accountTokens ?? currentAccountTokens,
        currTokens: currentAccountTokens,
        baseCost: base.base5hCost,
        currCost: currentAccountCost,
        groupName: effectiveGroupName,
        dateKey,
        planDetails
      });
      if (res5h.baselineDirty) {
        base.frac5h = res5h.nextFrac;
        base.base5hTokens = res5h.nextTokens;
        base.base5hCost = res5h.nextCost;
        baselineDirty = true;
      }
      if (res5h.updated) {
        base.accountTokens = currentAccountTokens;
        base.timestamp = groupRec.lastUpdated;
        updated = true;
      }
    }

    if (typeof base.fracWeekly === 'number' && typeof fracWeekly === 'number') {
      const resWeekly = this.processWindowDifferential({
        windowType: 'weekly',
        account,
        record,
        groupRec,
        baseFrac: base.fracWeekly,
        currFrac: fracWeekly,
        baseTokens: base.baseWeeklyTokens ?? base.accountTokens ?? currentAccountTokens,
        currTokens: currentAccountTokens,
        baseCost: base.baseWeeklyCost,
        currCost: currentAccountCost,
        groupName: effectiveGroupName,
        dateKey,
        planDetails
      });
      if (resWeekly.baselineDirty) {
        base.fracWeekly = resWeekly.nextFrac;
        base.baseWeeklyTokens = resWeekly.nextTokens;
        base.baseWeeklyCost = resWeekly.nextCost;
        baselineDirty = true;
      }
      if (resWeekly.updated) {
        base.accountTokens = currentAccountTokens;
        base.timestamp = groupRec.lastUpdated;
        updated = true;
      }
    }

    if (baselineDirty) {
      this.saveBaselines();
    }

    if (updated) {
      this.syncGroupIntoRecord(record, groupKey, groupRec);
      this.calibrations.set(account, record);
      this.dirtyAccounts.add(account);
      this.saveCalibrations();
    }
  }

  public getAccountQuotaCapacity(
    account: string,
    tokens5h: number,
    tokens7d: number,
    totalAccountTokens?: number,
    totalAccountCost?: number,
    cost5h?: number,
    cost7d?: number,
    isCurrentAccount: boolean = false,
    preferredModelId?: string,
    overrideSource?: QuotaOverrideSource
  ): AccountQuotaCapacity {
    // READ-ONLY SHORT-CIRCUIT FOR INACTIVE ACCOUNTS:
    // Do NOT calculate, do NOT update, do NOT touch RPCs or write calibrations for accounts that are not currently active.
    if (!isCurrentAccount) {
      const record = this.findCalibrationRecord(account);
      const planDetails = record?.planDetails;
      const isCalibrated = !!(
        record?.fiveHourTokens ||
        record?.sevenDayTokens ||
        record?.fiveHourCost ||
        record?.sevenDayCost
      );
      return {
        fiveHourTokens: record?.fiveHourTokens,
        sevenDayTokens: record?.sevenDayTokens,
        fiveHourCost: record?.fiveHourCost,
        sevenDayCost: record?.sevenDayCost,
        fiveHourUsed: undefined,
        sevenDayUsed: undefined,
        fiveHourUsedCost: undefined,
        sevenDayUsedCost: undefined,
        fiveHourFraction: undefined,
        weeklyFraction: undefined,
        activeGroupId: record?.activeGroupId,
        status: isCalibrated ? 'calibrated' : 'calibrating',
        userTier: planDetails?.userTierName || planDetails?.userTierId,
        planName: planDetails?.planName,
        planDetails,
        history: record?.history,
        recentTransitions: record?.recentTransitions
      };
    }

    const resolvedOverride = overrideSource ?? this.resolveLiveSourceForAccount(account);
    const activeSummary = resolvedOverride ? resolvedOverride.summary : this.latestQuotaSummary;
    const activeStatus = resolvedOverride ? resolvedOverride.userStatus : this.latestUserStatus;
    const activeSummaryVersion = resolvedOverride
      ? resolvedOverride.summaryVersion
      : this.quotaSummaryVersion;
    const isMirrorOnly = Boolean(resolvedOverride?.mirrorOnly);
    const versionKey = resolvedOverride?.sourceKey
      ? `${account}:${resolvedOverride.sourceKey}`
      : account;

    if (!resolvedOverride && !this.disableLocalLsFetch) {
      const now = Date.now();
      if (now - this.lastFetchTime >= this.cacheTtlMs && !this.inFlightFetch) {
        void this.fetchQuotaSummary();
        void this.fetchUserStatus();
      }
    }

    const { frac5h, fracWeekly, activeGroupId } = extractActiveQuotaFractions(
      activeSummary,
      preferredModelId
    );

    const resolvedPlanDetails = this.getLatestPlanDetails(activeStatus);

    // CRITICAL: Drive differential calibration ONLY for active, non-mirrored sources
    // and only when a fresh quota summary snapshot has arrived to prevent async skew.
    const lastObservedVer = this.lastObservedSummaryVersionByAccount.get(versionKey);
    if (
      !isMirrorOnly &&
      typeof totalAccountTokens === 'number' &&
      activeSummary &&
      lastObservedVer !== activeSummaryVersion
    ) {
      this.lastObservedSummaryVersionByAccount.set(versionKey, activeSummaryVersion);
      this.recordObservation(
        account,
        totalAccountTokens,
        frac5h,
        fracWeekly,
        totalAccountCost,
        activeGroupId,
        resolvedPlanDetails
      );
    }

    const existingRecord = this.findCalibrationRecord(account);
    const record = existingRecord || {
      sampleCount5h: 0,
      sampleCountWeekly: 0,
      lastUpdated: Date.now()
    };

    const groupKey = normalizeQuotaGroupKey(activeGroupId);
    const groupRec: GroupCalibrationRecord = {
      ...this.resolveGroupCalibrationView(existingRecord, activeGroupId)
    };

    if (!isMirrorOnly) {
      const updated5h = this.enforceWindowPhysicalLowerBound({
        windowType: '5h',
        groupRec,
        usedTokens: tokens5h,
        usedCost: cost5h,
        remainingFraction: frac5h
      });
      const updated7d = this.enforceWindowPhysicalLowerBound({
        windowType: 'weekly',
        groupRec,
        usedTokens: tokens7d,
        usedCost: cost7d,
        remainingFraction: fracWeekly
      });

      if (updated5h || updated7d) {
        groupRec.lastUpdated = Date.now();
        this.syncGroupIntoRecord(record, groupKey, groupRec);
        const planDetails = record.planDetails || resolvedPlanDetails;
        const { dateKey } = formatLocalDateAndHourKeys(new Date());
        this.upsertDailyHistory(record, {
          timestamp: record.lastUpdated,
          dateKey,
          fiveHourCost: groupRec.fiveHourCost,
          fiveHourTokens: groupRec.fiveHourTokens,
          sevenDayCost: groupRec.sevenDayCost,
          sevenDayTokens: groupRec.sevenDayTokens,
          userTier: planDetails?.userTierName || planDetails?.userTierId,
          planName: planDetails?.planName,
          deltaCost: 0,
          deltaTokens: 0,
          groupName: activeGroupId
        });
        this.calibrations.set(account, record);
        this.dirtyAccounts.add(account);
        this.saveCalibrations();
      }
    }

    const planDetails = record?.planDetails || resolvedPlanDetails;
    const isCalibrated = !!(
      groupRec.fiveHourTokens ||
      groupRec.sevenDayTokens ||
      groupRec.fiveHourCost ||
      groupRec.sevenDayCost
    );

    return {
      fiveHourTokens: groupRec.fiveHourTokens,
      sevenDayTokens: groupRec.sevenDayTokens,
      fiveHourCost: groupRec.fiveHourCost,
      sevenDayCost: groupRec.sevenDayCost,
      fiveHourUsed: tokens5h,
      sevenDayUsed: tokens7d,
      fiveHourUsedCost: typeof cost5h === 'number' ? Math.round(cost5h * 100) / 100 : undefined,
      sevenDayUsedCost: typeof cost7d === 'number' ? Math.round(cost7d * 100) / 100 : undefined,
      fiveHourFraction: frac5h,
      weeklyFraction: fracWeekly,
      activeGroupId,
      status: isCalibrated ? 'calibrated' : 'calibrating',
      userTier: planDetails?.userTierName || planDetails?.userTierId,
      planName: planDetails?.planName,
      planDetails,
      history: record?.history,
      recentTransitions: record?.recentTransitions
    };
  }
}
