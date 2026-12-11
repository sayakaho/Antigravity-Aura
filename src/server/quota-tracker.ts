import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mergeAccountPlanDetails } from '../shared/account-display';
import { formatLocalDateAndHourKeys } from '../shared/format';
import { resolveAuraStorageDirs } from '../shared/storage-paths';
import type {
  AccountClientSource,
  AccountPlanDetails,
  AccountQuotaCapacity,
  CalibrationSnapshot,
  CliStatusLineQuotaEntry,
  LiveQuotaSourceSnapshot,
  QuotaCycleObservation,
  QuotaIngestPayload,
  QuotaIngestResult,
  QuotaWindowTransition
} from '../types';
import { writeFileAtomicSync } from './paths';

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
  response?: { groups?: UserQuotaGroup[]; description?: string };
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
    userTier?: { id?: string; name?: string; description?: string };
  };
}

export interface QuotaWindowBaselineSnapshot {
  base5hTokens: number;
  baseWeeklyTokens: number;
  base5hCost?: number;
  baseWeeklyCost?: number;
  frac5h?: number;
  fracWeekly?: number;
  ts5h?: number;
  tsWeekly?: number;
  resetTime5h?: string;
  resetTimeWeekly?: string;
  cycleAnchor5hFrac?: number;
  cycleAnchor5hTokens?: number;
  cycleAnchor5hCost?: number;
  cycleModel5h?: string;
  cycleAnchorWeeklyFrac?: number;
  cycleAnchorWeeklyTokens?: number;
  cycleAnchorWeeklyCost?: number;
  cycleModelWeekly?: string;
}

export interface QuotaObservationPoint extends QuotaWindowBaselineSnapshot {
  timestamp: number;
  activeGroupId?: string;
  pending5hSince?: number;
  pendingWeeklySince?: number;
  externalDrain5h?: boolean;
  externalDrainWeekly?: boolean;
  byGroup?: Record<string, QuotaWindowBaselineSnapshot>;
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

export interface PersistedCalibrationRecord extends GroupCalibrationRecord {
  activeGroupId?: string;
  byGroup?: Record<string, GroupCalibrationRecord>;
  planDetails?: AccountPlanDetails;
  history?: CalibrationSnapshot[];
  recentTransitions?: QuotaWindowTransition[];
  recentCycles?: QuotaCycleObservation[];
}

export interface QuotaTrackerOptions {
  storageDir?: string;
  lsAddress?: string;
  csrfToken?: string;
  fetchTimeoutMs?: number;
  cacheTtlMs?: number;
  disableLocalLsFetch?: boolean;
  ingestedSourceTtlMs?: number;
  readOnlyStorage?: boolean;
  externalDrainGraceMs?: number;
}

export interface QuotaOverrideSource {
  sourceKey?: string;
  modelId?: string;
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

type WindowKey = '5h' | 'weekly';

const DEFAULT_INGESTED_SOURCE_TTL_MS = 5 * 60_000;
const DEFAULT_EXTERNAL_DRAIN_GRACE_MS = 60_000;
const CYCLE_MIN_USED_FRACTION = 0.03;
const CYCLE_RESET_MATCH_TOLERANCE_MS = 5 * 60_000;
const CYCLE_ROLLOVER_MIN_SHIFT_MS = 30 * 60_000;
const TRANSITION_MIN_DELTA_Q_5H = 0.008;
const TRANSITION_MIN_DELTA_Q_WEEKLY = 0.002;
const BUCKET_MIN_TOTAL_FRACTION = 0.02;
const BUCKET_MIN_RETAINED_WEIGHT_RATIO = 0.6;
const COST_OUTLIER_DEVIATION_FACTOR = 1.8;
const TOKEN_OUTLIER_DEVIATION_FACTOR = 2.5;
const CYCLE_CROSS_CHECK_FACTOR = 1.8;
const PHYSICAL_EXTRAPOLATION_MAX_REMAINING_FRAC = 0.5;
const MAX_HISTORY_DAYS = 365;
const TRANSITION_AGGREGATION_COUNT = 6;
const CYCLE_AGGREGATION_COUNT = 6;
const TRANSITION_AGGREGATION_MAX_AGE_MS = 7 * 86400 * 1000;
const FALLBACK_COST_PER_M_TOKENS = 0.35;

const WINDOW_KEYS: readonly WindowKey[] = ['5h', 'weekly'];

const WINDOW_SPECS = {
  '5h': {
    tokensField: 'fiveHourTokens',
    costField: 'fiveHourCost',
    sampleCountField: 'sampleCount5h',
    deltaQField: 'deltaQ5h',
    baseTokensField: 'base5hTokens',
    baseCostField: 'base5hCost',
    fracField: 'frac5h',
    tsField: 'ts5h',
    resetTimeField: 'resetTime5h',
    pendingSinceField: 'pending5hSince',
    externalDrainField: 'externalDrain5h',
    cycleAnchorFracField: 'cycleAnchor5hFrac',
    cycleAnchorTokensField: 'cycleAnchor5hTokens',
    cycleAnchorCostField: 'cycleAnchor5hCost',
    cycleModelField: 'cycleModel5h',
    minDeltaQ: TRANSITION_MIN_DELTA_Q_5H,
    minDeltaTokens: 80_000,
    minDeltaCost: 0.15,
    durationMs: 5 * 3600 * 1000
  },
  weekly: {
    tokensField: 'sevenDayTokens',
    costField: 'sevenDayCost',
    sampleCountField: 'sampleCountWeekly',
    deltaQField: 'deltaQWeekly',
    baseTokensField: 'baseWeeklyTokens',
    baseCostField: 'baseWeeklyCost',
    fracField: 'fracWeekly',
    tsField: 'tsWeekly',
    resetTimeField: 'resetTimeWeekly',
    pendingSinceField: 'pendingWeeklySince',
    externalDrainField: 'externalDrainWeekly',
    cycleAnchorFracField: 'cycleAnchorWeeklyFrac',
    cycleAnchorTokensField: 'cycleAnchorWeeklyTokens',
    cycleAnchorCostField: 'cycleAnchorWeeklyCost',
    cycleModelField: 'cycleModelWeekly',
    minDeltaQ: TRANSITION_MIN_DELTA_Q_WEEKLY,
    minDeltaTokens: 150_000,
    minDeltaCost: 0.25,
    durationMs: 7 * 86400 * 1000
  }
} as const;

const BASELINE_SNAPSHOT_FIELDS: ReadonlyArray<keyof QuotaWindowBaselineSnapshot> = [
  'base5hTokens', 'baseWeeklyTokens', 'base5hCost', 'baseWeeklyCost',
  'frac5h', 'fracWeekly', 'ts5h', 'tsWeekly', 'resetTime5h', 'resetTimeWeekly',
  'cycleAnchor5hFrac', 'cycleAnchor5hTokens', 'cycleAnchor5hCost', 'cycleModel5h',
  'cycleAnchorWeeklyFrac', 'cycleAnchorWeeklyTokens', 'cycleAnchorWeeklyCost', 'cycleModelWeekly'
];

const THIRD_PARTY_GROUP_RE = /claude|gpt|3p|anthropic|openai|oss/i;

function isPositiveFinite(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0;
}

function readJsonObjectSync(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function copyBaselineSnapshot(
  dst: Partial<QuotaWindowBaselineSnapshot>,
  src: QuotaWindowBaselineSnapshot
): QuotaWindowBaselineSnapshot {
  for (const field of BASELINE_SNAPSHOT_FIELDS) {
    (dst as Record<string, unknown>)[field] = src[field];
  }
  return dst as QuotaWindowBaselineSnapshot;
}

function initBaselineSnapshot(
  tokens: number,
  cost: number | undefined,
  fracByWin: Record<WindowKey, number | undefined>,
  resetByWin: Record<WindowKey, string | undefined>,
  modelFamily: string | undefined,
  nowMs: number
): QuotaWindowBaselineSnapshot {
  const snap: Partial<QuotaWindowBaselineSnapshot> = {};
  for (const win of WINDOW_KEYS) {
    const spec = WINDOW_SPECS[win];
    snap[spec.baseTokensField] = tokens;
    snap[spec.baseCostField] = cost;
    snap[spec.fracField] = fracByWin[win];
    snap[spec.tsField] = nowMs;
    snap[spec.resetTimeField] = resetByWin[win];
    snap[spec.cycleAnchorFracField] = fracByWin[win];
    snap[spec.cycleAnchorTokensField] = tokens;
    snap[spec.cycleAnchorCostField] = cost;
    snap[spec.cycleModelField] = modelFamily;
  }
  return snap as QuotaWindowBaselineSnapshot;
}

function pickGroupCalibrationFields(src: GroupCalibrationRecord): GroupCalibrationRecord {
  return {
    fiveHourTokens: src.fiveHourTokens,
    sevenDayTokens: src.sevenDayTokens,
    fiveHourCost: src.fiveHourCost,
    sevenDayCost: src.sevenDayCost,
    sampleCount5h: src.sampleCount5h,
    sampleCountWeekly: src.sampleCountWeekly,
    lastUpdated: src.lastUpdated
  };
}

function hasAnyCalibratedValue(rec: Pick<GroupCalibrationRecord, 'fiveHourTokens' | 'sevenDayTokens' | 'fiveHourCost' | 'sevenDayCost'>): boolean {
  return Boolean(rec.fiveHourTokens || rec.sevenDayTokens || rec.fiveHourCost || rec.sevenDayCost);
}

function findCaseInsensitiveEntry<T>(
  map: Map<string, T>,
  account: string
): { key: string; value: T } | undefined {
  const exact = map.get(account);
  if (exact !== undefined) return { key: account, value: exact };
  const lower = account.trim().toLowerCase();
  for (const [key, value] of map.entries()) {
    if (key.toLowerCase() === lower) return { key, value };
  }
  return undefined;
}

function isSameQuotaBucketResetTime(a?: string, b?: string): boolean {
  const ta = (a || '').trim();
  const tb = (b || '').trim();
  if (!ta || !tb) return false;
  if (ta === tb) return true;
  const aMs = Date.parse(ta);
  const bMs = Date.parse(tb);
  return Number.isFinite(aMs) && Number.isFinite(bMs) && Math.abs(aMs - bMs) <= CYCLE_RESET_MATCH_TOLERANCE_MS;
}

function normalizeQuotaGroupKey(groupId?: string): string {
  return (groupId || '').trim() || 'default';
}

function findCycleObservationIndex(
  cycles: QuotaCycleObservation[] | undefined,
  windowType: WindowKey,
  groupKey: string,
  resetTime: string
): number {
  if (!cycles?.length) return -1;
  return cycles.findIndex(
    (c) =>
      c.windowType === windowType &&
      normalizeQuotaGroupKey(c.groupName) === groupKey &&
      isSameQuotaBucketResetTime(c.resetTime, resetTime)
  );
}

export function normalizeQuotaModelFamily(modelId?: string): string | undefined {
  const raw = (modelId || '').trim().toLowerCase();
  if (!raw || raw === 'unknown' || raw === 'unknown model') return undefined;
  const cleaned = raw
    .replace(/\((?:thinking|disabled|xhigh|high|medium|low|orchestrator)\)/g, ' ')
    .trim()
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/^-|-$/g, '')
    .replace(/(?:-\d{8}|-(?:thinking|disabled|xhigh|high|medium|low|preview|latest))$/i, '');
  return cleaned || undefined;
}

export function doesModelBelongToQuotaGroup(modelId: string, groupId?: string): boolean {
  if (!groupId || !modelId) return true;
  const g = groupId.toLowerCase();
  const m = modelId.toLowerCase();
  if (g.includes('gemini')) return m.includes('gemini');
  if (THIRD_PARTY_GROUP_RE.test(g)) return m !== 'unknown' && !m.includes('gemini');
  return true;
}

function inferGroupDisplayName(rawKey: string, explicitGroupId?: string, modelId?: string): string {
  const k = rawKey.toLowerCase();
  if (k.includes('gemini')) return 'Gemini Models';
  if (THIRD_PARTY_GROUP_RE.test(k)) return 'Claude and GPT models';
  if (explicitGroupId?.trim()) return explicitGroupId.trim();
  if (modelId) {
    const m = modelId.toLowerCase();
    if (m.includes('gemini')) return 'Gemini Models';
    if (m !== 'unknown') return 'Claude and GPT models';
  }
  return 'default';
}

function inferBucketWindow(rawKey: string): WindowKey | null {
  const k = rawKey.toLowerCase();
  if (k.includes('5h') || k.includes('five')) return '5h';
  if (k.includes('week') || k.includes('7d')) return 'weekly';
  return null;
}

function extractPlanDetailsFromUserStatus(
  status?: GetUserStatusResponse | null
): AccountPlanDetails | undefined {
  const planInfo = status?.userStatus?.planStatus?.planInfo;
  const userTier = status?.userStatus?.userTier;
  if (!planInfo?.planName && !userTier?.name && !userTier?.id) return undefined;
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
  const parts: string[] = [email.toLowerCase()];
  for (const g of summary.response?.groups || []) {
    const bParts = (g.buckets || []).map((b) => {
      const trimmed = (b.resetTime || '').trim();
      const ms = trimmed ? Date.parse(trimmed) : NaN;
      // 5-minute bucket avoids churning summaryVersion on integer reset_in_seconds jitter.
      const bucket = Number.isFinite(ms) ? String(Math.round(ms / 300_000)) : trimmed;
      return `${b.window}:${Number(b.remainingFraction).toFixed(6)}:${bucket}`;
    });
    parts.push(`${g.displayName || g.description || 'default'}[${bParts.join(',')}]`);
  }
  return parts.join('|');
}

function buildUserStatusFromPlan(
  email: string,
  planTier?: string,
  details?: AccountPlanDetails
): GetUserStatusResponse {
  const trimmedTier = planTier?.trim();
  if (!trimmedTier && !details?.planName && !details?.userTierName) {
    return { userStatus: { email } };
  }
  const planName =
    details?.planName ||
    (/ultra/i.test(trimmedTier || '') ? 'Ultra' : /pro/i.test(trimmedTier || '') ? 'Pro' : trimmedTier);
  return {
    userStatus: {
      email,
      planStatus: {
        planInfo: {
          planName,
          teamsTier: details?.teamsTier,
          monthlyPromptCredits: details?.monthlyPromptCredits,
          monthlyFlowCredits: details?.monthlyFlowCredits
        }
      },
      userTier: {
        id: details?.userTierId,
        name: details?.userTierName || trimmedTier || planName
      }
    }
  };
}

function isValidFraction(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
}

export function normalizeIngestedQuotaPayload(payload: QuotaIngestPayload): {
  source: AccountClientSource;
  email: string;
  observedAt: number;
  quotaSummary: RetrieveUserQuotaSummaryResponse;
  userStatus?: GetUserStatusResponse;
  signature: string;
} | null {
  if (!payload || (payload.source !== 'app' && payload.source !== 'cli')) return null;
  const rawEmail = (payload.email || payload.userStatus?.userStatus?.email || '').trim();
  if (!rawEmail || !rawEmail.includes('@')) return null;

  const observedAt = isPositiveFinite(payload.timestamp) ? payload.timestamp : Date.now();
  let quotaSummary: RetrieveUserQuotaSummaryResponse | null = null;

  if (payload.quotaSummary?.response?.groups?.length) {
    quotaSummary = payload.quotaSummary;
  } else if (Array.isArray(payload.groups) && payload.groups.length > 0) {
    const groups: UserQuotaGroup[] = payload.groups
      .map((g) => ({
        displayName: g.displayName || payload.activeGroupId || 'default',
        description: g.description,
        buckets: (g.buckets || [])
          .filter((b) => isValidFraction(b.remainingFraction))
          .map((b) => ({
            bucketId: b.bucketId || b.window,
            displayName: b.displayName || b.window,
            window: b.window,
            remainingFraction: b.remainingFraction,
            resetTime: b.resetTime || ''
          }))
      }))
      .filter((g) => g.buckets.length > 0);
    if (groups.length > 0) quotaSummary = { response: { groups } };
  } else if (payload.quota && typeof payload.quota === 'object') {
    const grouped = new Map<string, UserQuotaBucket[]>();
    for (const [key, entry] of Object.entries(payload.quota)) {
      if (!entry || entry.disabled === true) continue;
      const e = entry as CliStatusLineQuotaEntry;
      if (!isValidFraction(e.remaining_fraction)) continue;
      const win = inferBucketWindow(key);
      if (!win) continue;
      const groupName = inferGroupDisplayName(key, payload.activeGroupId, payload.modelId);
      let resetTime = typeof e.reset_time === 'string' ? e.reset_time.trim() : '';
      if (!resetTime && isPositiveFinite(e.reset_in_seconds)) {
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
      quotaSummary = {
        response: {
          groups: Array.from(grouped.entries()).map(([displayName, buckets]) => ({ displayName, buckets }))
        }
      };
    }
  }

  if (!quotaSummary) return null;
  const userStatus = payload.userStatus?.userStatus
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

interface WeightedCapacitySample {
  weight: number;
  numerator: number;
  ratio: number;
  modelFamily?: string;
}

function computeWeightedMedianRatio(samples: WeightedCapacitySample[]): number | undefined {
  if (samples.length === 0) return undefined;
  const sorted = [...samples].sort((a, b) => a.ratio - b.ratio);
  const totalWeight = sorted.reduce((sum, s) => sum + s.weight, 0);
  if (!(totalWeight > 0)) return undefined;
  const half = totalWeight * 0.5;
  let cum = 0;
  let median = sorted[0].ratio;
  for (const s of sorted) {
    cum += s.weight;
    if (cum >= half) {
      median = s.ratio;
      break;
    }
  }
  return median > 0 ? median : undefined;
}

function hasExtremeInternalSpread(
  samples: WeightedCapacitySample[],
  maxSpread = CYCLE_CROSS_CHECK_FACTOR
): boolean {
  if (samples.length < 2) return false;
  let minR = Infinity;
  let maxR = 0;
  for (const s of samples) {
    if (s.ratio > 0) {
      if (s.ratio < minR) minR = s.ratio;
      if (s.ratio > maxR) maxR = s.ratio;
    }
  }
  return minR > 0 && maxR / minR > maxSpread;
}

function computeTelescopingEstimate(
  samples: WeightedCapacitySample[],
  roundTo?: 'int' | 'cents',
  maxDeviationFactor = TOKEN_OUTLIER_DEVIATION_FACTOR,
  enforceReliabilityGate = false
): number | undefined {
  if (samples.length === 0) return undefined;
  const totalPoolWeight = samples.reduce((sum, s) => sum + s.weight, 0);
  let cleaned = samples;
  if (samples.length >= 3) {
    const median = computeWeightedMedianRatio(samples);
    if (median) {
      const filtered = samples.filter(
        (s) => s.ratio >= median / maxDeviationFactor && s.ratio <= median * maxDeviationFactor
      );
      if (filtered.length > 0) cleaned = filtered;
    }
  }
  let sumNum = 0;
  let sumWeight = 0;
  for (const s of cleaned) {
    sumNum += s.numerator;
    sumWeight += s.weight;
  }
  if (!(sumWeight > 0) || !(sumNum > 0)) return undefined;
  if (enforceReliabilityGate) {
    if (totalPoolWeight > 0 && sumWeight / totalPoolWeight < BUCKET_MIN_RETAINED_WEIGHT_RATIO) {
      return undefined;
    }
    if (cleaned.length >= 2 && hasExtremeInternalSpread(cleaned, maxDeviationFactor)) {
      return undefined;
    }
  }
  const val = sumNum / sumWeight;
  if (roundTo === 'int') return Math.round(val);
  if (roundTo === 'cents') return Math.round(val * 100) / 100;
  return val;
}

function selectModelFamilySamples(
  samples: WeightedCapacitySample[],
  preferredModelFamily?: string
): WeightedCapacitySample[] {
  if (!preferredModelFamily || samples.length === 0) return samples;
  const sameModel = samples.filter((s) => s.modelFamily === preferredModelFamily);
  if (sameModel.length === 0) return samples;
  const totalSameWeight = sameModel.reduce((sum, s) => sum + s.weight, 0);
  const hasUntaggedOnly = samples.every(
    (s) => !s.modelFamily || s.modelFamily === preferredModelFamily
  );
  if (sameModel.length >= 2) return sameModel;
  if (!hasUntaggedOnly && totalSameWeight >= 0.008) return sameModel;
  if (hasUntaggedOnly && totalSameWeight >= 0.02) return sameModel;
  return samples;
}

function collectBucketSamples<T>(
  items: T[] | undefined,
  maxCount: number,
  resolvedResetTime: string | undefined,
  extract: (item: T) => { weight: number; tokens: number; cost?: number; resetTime?: string; modelFamily?: string } | null
): { tokenSamples: WeightedCapacitySample[]; costSamples: WeightedCapacitySample[]; firstResetTime?: string } {
  const candidates: Array<{ weight: number; tokens: number; cost?: number; resetTime?: string; modelFamily?: string }> = [];
  if (items?.length) {
    for (let i = items.length - 1; i >= 0; i--) {
      const parsed = extract(items[i]);
      if (parsed) candidates.push(parsed);
    }
  }
  const firstResetTime = candidates.find((c) => Boolean(c.resetTime?.trim()))?.resetTime?.trim();
  const targetReset = resolvedResetTime || firstResetTime;
  const tokenSamples: WeightedCapacitySample[] = [];
  const costSamples: WeightedCapacitySample[] = [];
  for (const c of candidates) {
    if (targetReset && !isSameQuotaBucketResetTime(c.resetTime, targetReset)) continue;
    tokenSamples.push({
      weight: c.weight,
      numerator: c.tokens,
      ratio: c.tokens / c.weight,
      modelFamily: c.modelFamily
    });
    if (isPositiveFinite(c.cost)) {
      costSamples.push({
        weight: c.weight,
        numerator: c.cost,
        ratio: c.cost / c.weight,
        modelFamily: c.modelFamily
      });
    }
    if (tokenSamples.length >= maxCount) break;
  }
  return { tokenSamples, costSamples, firstResetTime };
}

function aggregateStableWindowCapacity(params: {
  cycles?: QuotaCycleObservation[];
  transitions?: QuotaWindowTransition[];
  windowType: WindowKey;
  groupName?: string;
  allowUntaggedGroup?: boolean;
  preferredModelFamily?: string;
  targetResetTime?: string;
  nowMs?: number;
}): { tokens?: number; cost?: number; insufficientEvidence?: boolean } {
  const { cycles, transitions, windowType, groupName, allowUntaggedGroup = true, preferredModelFamily } = params;
  const nowMs = params.nowMs ?? Date.now();
  const targetGroup = groupName?.trim();
  const minTransitionDeltaQ = WINDOW_SPECS[windowType].minDeltaQ;
  const matchesGroup = (g?: string) =>
    !targetGroup || targetGroup === 'default' || (g ? g === targetGroup : allowUntaggedGroup);

  let resolvedResetTime = (params.targetResetTime || '').trim() || undefined;
  const cycleRes = collectBucketSamples(cycles, CYCLE_AGGREGATION_COUNT, resolvedResetTime, (c) =>
    c.windowType === windowType &&
    nowMs - c.timestamp <= TRANSITION_AGGREGATION_MAX_AGE_MS &&
    matchesGroup(c.groupName) &&
    c.usedFraction >= CYCLE_MIN_USED_FRACTION &&
    c.usedTokens > 0
      ? { weight: c.usedFraction, tokens: c.usedTokens, cost: c.usedCost, resetTime: c.resetTime, modelFamily: c.modelFamily }
      : null
  );
  if (!resolvedResetTime && cycleRes.firstResetTime) resolvedResetTime = cycleRes.firstResetTime;

  const transRes = collectBucketSamples(transitions, TRANSITION_AGGREGATION_COUNT, resolvedResetTime, (t) =>
    t.windowType === windowType &&
    nowMs - t.timestamp <= TRANSITION_AGGREGATION_MAX_AGE_MS &&
    matchesGroup(t.groupName) &&
    t.deltaFraction >= minTransitionDeltaQ &&
    t.deltaTokens > 0
      ? { weight: t.deltaFraction, tokens: t.deltaTokens, cost: t.deltaCost, resetTime: t.resetTime, modelFamily: t.modelFamily }
      : null
  );
  if (!resolvedResetTime && transRes.firstResetTime) resolvedResetTime = transRes.firstResetTime;

  const pickPool = (
    cSamples: WeightedCapacitySample[],
    tSamples: WeightedCapacitySample[],
    factor: number
  ): WeightedCapacitySample[] => {
    if (cSamples.length === 0) return tSamples;
    if (cSamples.length < 3 && tSamples.length >= 3) {
      const cMed = computeWeightedMedianRatio(cSamples);
      const tMed = computeWeightedMedianRatio(tSamples);
      if (cMed && tMed && (cMed > tMed * factor || cMed < tMed / factor)) {
        return [...cSamples, ...tSamples];
      }
    }
    return cSamples;
  };

  const tokenPool = pickPool(cycleRes.tokenSamples, transRes.tokenSamples, TOKEN_OUTLIER_DEVIATION_FACTOR);
  const costPool = pickPool(cycleRes.costSamples, transRes.costSamples, COST_OUTLIER_DEVIATION_FACTOR);
  if (tokenPool.length === 0) return resolvedResetTime ? { insufficientEvidence: true } : {};

  const selectedTokens = selectModelFamilySamples(tokenPool, preferredModelFamily);
  const selectedCosts = selectModelFamilySamples(costPool, preferredModelFamily);

  if (resolvedResetTime && cycleRes.tokenSamples.length === 0) {
    if (selectedTokens.reduce((sum, s) => sum + s.weight, 0) < BUCKET_MIN_TOTAL_FRACTION) {
      return { insufficientEvidence: true };
    }
  }

  const tokens = computeTelescopingEstimate(selectedTokens, 'int', TOKEN_OUTLIER_DEVIATION_FACTOR);
  let cost = computeTelescopingEstimate(selectedCosts, 'cents', COST_OUTLIER_DEVIATION_FACTOR, true);
  if (selectedCosts.length > 0 && cost === undefined) return { insufficientEvidence: true };
  if (cost === undefined && isPositiveFinite(tokens)) {
    cost = Math.round(((tokens * FALLBACK_COST_PER_M_TOKENS) / 1_000_000) * 100) / 100;
  }
  return { tokens, cost };
}

function isSnapshotValid(h: CalibrationSnapshot): boolean {
  if (!h || typeof h !== 'object' || !h.dateKey) return false;
  for (const field of ['fiveHourCost', 'sevenDayCost', 'fiveHourTokens', 'sevenDayTokens'] as const) {
    if (h[field] !== undefined && !isPositiveFinite(h[field])) return false;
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
  for (const field of ['fiveHourCost', 'fiveHourTokens', 'sevenDayCost', 'sevenDayTokens', 'deltaQ5h', 'deltaQWeekly'] as const) {
    if (typeof incoming[field] === 'number') merged[field] = incoming[field];
  }
  if (incoming.userTier) merged.userTier = incoming.userTier;
  if (incoming.planName) merged.planName = incoming.planName;
  if (incoming.groupName) merged.groupName = incoming.groupName;
  return merged;
}

function normalizeDailyHistory(history: CalibrationSnapshot[]): CalibrationSnapshot[] {
  const byDate = new Map<string, CalibrationSnapshot>();
  const sorted = [...history].sort(
    (a, b) => (a.dateKey || '').localeCompare(b.dateKey || '') || (a.timestamp || 0) - (b.timestamp || 0)
  );
  for (const item of sorted) {
    if (!item?.dateKey) continue;
    const prev = byDate.get(item.dateKey);
    byDate.set(item.dateKey, prev ? mergeSnapshotIntoExisting(prev, item) : { ...item });
  }
  const normalized = Array.from(byDate.values()).sort((a, b) => a.dateKey.localeCompare(b.dateKey));
  return normalized.length > MAX_HISTORY_DAYS ? normalized.slice(-MAX_HISTORY_DAYS) : normalized;
}

function parseWindowStartMs(resetTime: string | undefined, durationMs: number): number | undefined {
  if (!resetTime) return undefined;
  const t = new Date(resetTime).getTime();
  return Number.isNaN(t) ? undefined : t - durationMs;
}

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
      const gId = g.displayName || g.description;
      if (g.buckets?.length && gId && doesModelBelongToQuotaGroup(preferredModelId, gId)) {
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
  if (!activeGroup && groups.length > 0) activeGroup = groups[0];

  const bucket5h = activeGroup?.buckets?.find((b) => b.window === '5h');
  const bucketWeekly = activeGroup?.buckets?.find((b) => b.window === 'weekly');

  return {
    frac5h: bucket5h?.remainingFraction,
    fracWeekly: bucketWeekly?.remainingFraction,
    activeGroup: activeGroup || undefined,
    activeGroupId: activeGroup?.displayName || activeGroup?.description,
    windowStart5hMs: parseWindowStartMs(bucket5h?.resetTime, WINDOW_SPECS['5h'].durationMs),
    windowStartWeeklyMs: parseWindowStartMs(bucketWeekly?.resetTime, WINDOW_SPECS.weekly.durationMs),
    resetTime5h: bucket5h?.resetTime,
    resetTimeWeekly: bucketWeekly?.resetTime
  };
}

function toOverrideSource(state: IngestedQuotaSourceState): QuotaOverrideSource {
  return {
    sourceKey: `ingest:${state.source}`,
    modelId: state.modelId,
    summary: state.quotaSummary,
    userStatus: state.userStatus,
    summaryVersion: state.summaryVersion,
    mirrorOnly: state.mirrorOnly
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
  private readOnlyStorage: boolean;
  private readonly externalDrainGraceMs: number;
  private calibrationDiskMtimeMs = 0;
  private lastDiskRefreshCheckMs = 0;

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
    this.readOnlyStorage = Boolean(options?.readOnlyStorage);
    this.externalDrainGraceMs = options?.externalDrainGraceMs ?? DEFAULT_EXTERNAL_DRAIN_GRACE_MS;

    this.loadCalibrations();
    this.loadBaselines();
    if (!this.disableLocalLsFetch) {
      void this.fetchQuotaSummary();
      void this.fetchUserStatus();
    }
  }

  public setReadOnlyStorage(readOnly: boolean): void {
    this.readOnlyStorage = readOnly;
  }

  public isReadOnlyStorage(): boolean {
    return this.readOnlyStorage;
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

    const incomingUserStatus =
      normalized.userStatus?.userStatus?.planStatus?.planInfo?.planName ||
      normalized.userStatus?.userStatus?.userTier?.name
        ? normalized.userStatus
        : undefined;
    let mergedUserStatus = incomingUserStatus;
    if (sameEmail && prev?.userStatus) {
      const mergedDetails = mergeAccountPlanDetails(
        extractPlanDetailsFromUserStatus(prev.userStatus),
        extractPlanDetailsFromUserStatus(incomingUserStatus)
      );
      mergedUserStatus = mergedDetails
        ? buildUserStatusFromPlan(normalized.email, undefined, mergedDetails)
        : prev.userStatus;
    }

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

    return { accepted: true, changed, email: normalized.email, source: normalized.source };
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
    if (localEmail) emails.add(localEmail);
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

    for (const src of ['app', 'cli'] as const) {
      const state = this.ingestedSources.get(src);
      if (state && nowMs - state.updatedAt > this.ingestedSourceTtlMs) {
        this.ingestedSources.delete(src);
      }
    }

    const activeApp = this.ingestedSources.get('app');
    const activeCli = this.ingestedSources.get('cli');
    const appMatches = activeApp?.email.toLowerCase() === lower ? activeApp : null;
    const cliMatches = activeCli?.email.toLowerCase() === lower ? activeCli : null;

    const localEmail = this.latestUserStatus?.userStatus?.email?.trim().toLowerCase();
    if (localEmail === lower && this.latestQuotaSummary) {
      if (cliMatches && this.lastFetchTime > 0 && cliMatches.updatedAt - this.lastFetchTime > 60_000) {
        return toOverrideSource(cliMatches);
      }
      return {
        sourceKey: 'local-ls',
        summary: this.latestQuotaSummary,
        userStatus: this.latestUserStatus,
        summaryVersion: this.quotaSummaryVersion,
        mirrorOnly: false
      };
    }

    if (appMatches && cliMatches) {
      return toOverrideSource(
        cliMatches.updatedAt - appMatches.updatedAt > 60_000 ? cliMatches : appMatches
      );
    }
    const single = appMatches || cliMatches;
    return single ? toOverrideSource(single) : null;
  }

  public getLatestPlanDetails(
    statusOverride?: GetUserStatusResponse | null
  ): AccountPlanDetails | undefined {
    return extractPlanDetailsFromUserStatus(statusOverride ?? this.latestUserStatus);
  }

  public getActiveQuotaWindows(
    preferredModelId?: string,
    summaryOverride?: RetrieveUserQuotaSummaryResponse | null
  ): ReturnType<typeof extractActiveQuotaFractions> {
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

  public getCalibrationRecord(account: string): PersistedCalibrationRecord | undefined {
    if (this.readOnlyStorage) this.refreshCalibrationsFromDiskIfChanged();
    return findCaseInsensitiveEntry(this.calibrations, account)?.value;
  }

  private sanitizeWindowCapacities(
    raw: Partial<GroupCalibrationRecord>,
    aggParams: {
      cycles?: QuotaCycleObservation[];
      transitions?: QuotaWindowTransition[];
      groupName?: string;
      allowUntaggedGroup: boolean;
      nowMs: number;
    }
  ): { caps: Pick<GroupCalibrationRecord, 'fiveHourTokens' | 'sevenDayTokens' | 'fiveHourCost' | 'sevenDayCost'>; dirty: boolean } {
    let dirty = false;
    const caps: Pick<GroupCalibrationRecord, 'fiveHourTokens' | 'sevenDayTokens' | 'fiveHourCost' | 'sevenDayCost'> = {};
    for (const win of WINDOW_KEYS) {
      const spec = WINDOW_SPECS[win];
      let tok = isPositiveFinite(raw[spec.tokensField]) ? raw[spec.tokensField] : undefined;
      let cost = isPositiveFinite(raw[spec.costField]) ? raw[spec.costField] : undefined;
      if ((raw[spec.tokensField] !== undefined && tok === undefined) || (raw[spec.costField] !== undefined && cost === undefined)) {
        dirty = true;
      }
      const agg = aggregateStableWindowCapacity({ ...aggParams, windowType: win });
      if (agg.insufficientEvidence) {
        if (tok !== undefined || cost !== undefined) dirty = true;
        tok = undefined;
        cost = undefined;
      } else {
        if (isPositiveFinite(agg.tokens) && agg.tokens !== tok) {
          tok = agg.tokens;
          dirty = true;
        }
        if (isPositiveFinite(agg.cost) && agg.cost !== cost) {
          cost = agg.cost;
          dirty = true;
        }
      }
      caps[spec.tokensField] = tok;
      caps[spec.costField] = cost;
    }
    return { caps, dirty };
  }

  private sanitizeCalibrationRecord(
    rec: Partial<PersistedCalibrationRecord>
  ): { record: PersistedCalibrationRecord; dirty: boolean } {
    let dirty = false;
    const cleanedHistory = Array.isArray(rec.history)
      ? normalizeDailyHistory(rec.history.filter(isSnapshotValid))
      : undefined;
    if (cleanedHistory && cleanedHistory.length !== rec.history?.length) dirty = true;

    const cleanedTransitions = Array.isArray(rec.recentTransitions)
      ? rec.recentTransitions.filter(
          (t) =>
            t &&
            typeof t === 'object' &&
            isPositiveFinite(t.deltaFraction) &&
            isPositiveFinite(t.deltaTokens) &&
            isPositiveFinite(t.measuredCapacityTokens) &&
            (t.measuredCapacityCost === undefined || isPositiveFinite(t.measuredCapacityCost)) &&
            t.deltaFraction >= (t.windowType === '5h' ? TRANSITION_MIN_DELTA_Q_5H : TRANSITION_MIN_DELTA_Q_WEEKLY)
        )
      : undefined;
    if (cleanedTransitions && cleanedTransitions.length !== rec.recentTransitions?.length) dirty = true;

    let cleanedCycles = Array.isArray(rec.recentCycles)
      ? rec.recentCycles.filter(
          (c) =>
            c &&
            typeof c === 'object' &&
            typeof c.cycleKey === 'string' &&
            c.usedFraction >= CYCLE_MIN_USED_FRACTION &&
            isPositiveFinite(c.usedTokens) &&
            isPositiveFinite(c.measuredCapacityTokens) &&
            (c.measuredCapacityCost === undefined || isPositiveFinite(c.measuredCapacityCost))
        )
      : undefined;

    if (cleanedCycles?.length && cleanedTransitions && cleanedTransitions.length >= 3) {
      const pruned = cleanedCycles.filter((c) => {
        const cGroup = normalizeQuotaGroupKey(c.groupName);
        const sameWin = cleanedTransitions.filter(
          (t) =>
            t.windowType === c.windowType &&
            (!t.groupName || cGroup === 'default' || normalizeQuotaGroupKey(t.groupName) === cGroup)
        );
        if (sameWin.length < 3 || !isPositiveFinite(c.usedCost)) return true;
        const costSamples = sameWin
          .slice(-TRANSITION_AGGREGATION_COUNT)
          .filter((t) => isPositiveFinite(t.deltaCost))
          .map((t) => ({ weight: t.deltaFraction, numerator: t.deltaCost!, ratio: t.deltaCost! / t.deltaFraction }));
        const median = computeWeightedMedianRatio(costSamples);
        if (!median) return true;
        const ratio = c.usedCost / c.usedFraction;
        return ratio <= median * CYCLE_CROSS_CHECK_FACTOR && ratio >= median / CYCLE_CROSS_CHECK_FACTOR;
      });
      if (pruned.length !== cleanedCycles.length) {
        cleanedCycles = pruned;
        dirty = true;
      }
    }
    if (cleanedCycles && cleanedCycles.length !== rec.recentCycles?.length) dirty = true;

    const referenceNowMs = isPositiveFinite(rec.lastUpdated) ? rec.lastUpdated : Date.now();
    let cleanedByGroup: Record<string, GroupCalibrationRecord> | undefined;
    if (rec.byGroup && typeof rec.byGroup === 'object') {
      cleanedByGroup = {};
      for (const [gKey, gVal] of Object.entries(rec.byGroup)) {
        if (!gVal || typeof gVal !== 'object') continue;
        const res = this.sanitizeWindowCapacities(gVal, {
          cycles: cleanedCycles,
          transitions: cleanedTransitions,
          groupName: gKey,
          allowUntaggedGroup: !rec.activeGroupId || normalizeQuotaGroupKey(rec.activeGroupId) === gKey,
          nowMs: isPositiveFinite(gVal.lastUpdated) ? gVal.lastUpdated : referenceNowMs
        });
        if (res.dirty) dirty = true;
        cleanedByGroup[gKey] = {
          ...res.caps,
          sampleCount5h: typeof gVal.sampleCount5h === 'number' ? gVal.sampleCount5h : 0,
          sampleCountWeekly: typeof gVal.sampleCountWeekly === 'number' ? gVal.sampleCountWeekly : 0,
          lastUpdated: typeof gVal.lastUpdated === 'number' ? gVal.lastUpdated : Date.now()
        };
      }
    }

    let topCaps: Pick<GroupCalibrationRecord, 'fiveHourTokens' | 'sevenDayTokens' | 'fiveHourCost' | 'sevenDayCost'> = {};
    const activeKey = typeof rec.activeGroupId === 'string' ? normalizeQuotaGroupKey(rec.activeGroupId) : undefined;
    const activeGroupCleaned = activeKey && cleanedByGroup ? cleanedByGroup[activeKey] : undefined;
    if (activeGroupCleaned) {
      for (const win of WINDOW_KEYS) {
        const spec = WINDOW_SPECS[win];
        if (activeGroupCleaned[spec.tokensField] !== rec[spec.tokensField]) dirty = true;
        if (activeGroupCleaned[spec.costField] !== rec[spec.costField]) dirty = true;
        topCaps[spec.tokensField] = activeGroupCleaned[spec.tokensField];
        topCaps[spec.costField] = activeGroupCleaned[spec.costField];
      }
    } else if (!cleanedByGroup) {
      const res = this.sanitizeWindowCapacities(rec, {
        cycles: cleanedCycles,
        transitions: cleanedTransitions,
        groupName: typeof rec.activeGroupId === 'string' ? rec.activeGroupId : undefined,
        allowUntaggedGroup: true,
        nowMs: referenceNowMs
      });
      if (res.dirty) dirty = true;
      topCaps = res.caps;
    } else {
      for (const win of WINDOW_KEYS) {
        const spec = WINDOW_SPECS[win];
        const tok = isPositiveFinite(rec[spec.tokensField]) ? rec[spec.tokensField] : undefined;
        const cost = isPositiveFinite(rec[spec.costField]) ? rec[spec.costField] : undefined;
        if ((rec[spec.tokensField] !== undefined && tok === undefined) || (rec[spec.costField] !== undefined && cost === undefined)) {
          dirty = true;
        }
        topCaps[spec.tokensField] = tok;
        topCaps[spec.costField] = cost;
      }
    }

    return {
      record: {
        ...topCaps,
        sampleCount5h: typeof rec.sampleCount5h === 'number' ? rec.sampleCount5h : 0,
        sampleCountWeekly: typeof rec.sampleCountWeekly === 'number' ? rec.sampleCountWeekly : 0,
        lastUpdated: typeof rec.lastUpdated === 'number' ? rec.lastUpdated : Date.now(),
        ...(typeof rec.activeGroupId === 'string' ? { activeGroupId: rec.activeGroupId } : {}),
        ...(cleanedByGroup ? { byGroup: cleanedByGroup } : {}),
        planDetails: rec.planDetails,
        history: cleanedHistory,
        recentTransitions: cleanedTransitions,
        recentCycles: cleanedCycles
      },
      dirty
    };
  }

  private loadCalibrationsFromDisk(clearExisting: boolean, persistIfDirty: boolean): void {
    if (!this.calibrationFilePath) return;
    try {
      if (!fs.existsSync(this.calibrationFilePath)) return;
      this.calibrationDiskMtimeMs = fs.statSync(this.calibrationFilePath).mtimeMs;
      const parsed = JSON.parse(fs.readFileSync(this.calibrationFilePath, 'utf8'));
      if (!parsed || typeof parsed !== 'object') return;
      if (clearExisting) this.calibrations.clear();
      let dirty = false;
      for (const [acc, rec] of Object.entries(parsed)) {
        if (!rec || typeof rec !== 'object') continue;
        const sanitized = this.sanitizeCalibrationRecord(rec as Partial<PersistedCalibrationRecord>);
        if (sanitized.dirty) {
          dirty = true;
          if (persistIfDirty) this.dirtyAccounts.add(acc);
        }
        this.calibrations.set(acc, sanitized.record);
      }
      if (persistIfDirty && dirty && !this.readOnlyStorage) this.saveCalibrations();
    } catch (err) {
      if (persistIfDirty) console.warn('[QuotaTracker] Failed to load quota_calibration.json:', err);
    }
  }

  private refreshCalibrationsFromDiskIfChanged(force = false): void {
    if (!this.calibrationFilePath) return;
    const now = Date.now();
    if (!force && now - this.lastDiskRefreshCheckMs < 1000) return;
    this.lastDiskRefreshCheckMs = now;
    try {
      if (!fs.existsSync(this.calibrationFilePath)) return;
      if (!force && fs.statSync(this.calibrationFilePath).mtimeMs === this.calibrationDiskMtimeMs) return;
      this.loadCalibrationsFromDisk(true, false);
    } catch {}
  }

  private loadCalibrations(): void {
    this.loadCalibrationsFromDisk(false, true);
  }

  private saveCalibrations(): void {
    if (this.readOnlyStorage || !this.calibrationFilePath || !this.storageDir) return;
    try {
      const merged = (readJsonObjectSync(this.calibrationFilePath) ?? {}) as Record<
        string,
        PersistedCalibrationRecord
      >;
      for (const [acc, rec] of this.calibrations.entries()) {
        const diskRec = merged[acc];
        if (
          this.dirtyAccounts.has(acc) ||
          !diskRec ||
          rec.lastUpdated >= (typeof diskRec.lastUpdated === 'number' ? diskRec.lastUpdated : 0)
        ) {
          merged[acc] = rec;
        } else {
          const sanitizedDisk = this.sanitizeCalibrationRecord(diskRec).record;
          merged[acc] = sanitizedDisk;
          this.calibrations.set(acc, sanitizedDisk);
        }
      }
      writeFileAtomicSync(this.calibrationFilePath, JSON.stringify(merged, null, 2));
      try {
        this.calibrationDiskMtimeMs = fs.statSync(this.calibrationFilePath).mtimeMs;
      } catch {}
      this.dirtyAccounts.clear();
    } catch (err) {
      console.error('[QuotaTracker] Failed to save quota_calibration.json:', err);
    }
  }

  private loadBaselines(): void {
    if (!this.baselinesFilePath) return;
    const parsed = readJsonObjectSync(this.baselinesFilePath);
    if (!parsed) return;
    const num = (v: unknown) => (typeof v === 'number' ? v : undefined);
    const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
    const bool = (v: unknown) => (typeof v === 'boolean' ? v : undefined);

    for (const [acc, base] of Object.entries(parsed)) {
      if (!base || typeof base !== 'object') continue;
      const b = base as Partial<QuotaObservationPoint>;
      if (typeof b.base5hTokens !== 'number' || typeof b.baseWeeklyTokens !== 'number') continue;
      let parsedByGroup: Record<string, QuotaWindowBaselineSnapshot> | undefined;
      if (b.byGroup && typeof b.byGroup === 'object') {
        parsedByGroup = {};
        for (const [gKey, gSnap] of Object.entries(b.byGroup)) {
          if (
            gSnap &&
            typeof gSnap === 'object' &&
            typeof gSnap.base5hTokens === 'number' &&
            typeof gSnap.baseWeeklyTokens === 'number'
          ) {
            parsedByGroup[gKey] = { ...gSnap };
          }
        }
      }
      const entry: QuotaObservationPoint = {
        timestamp: num(b.timestamp) ?? Date.now(),
        base5hTokens: b.base5hTokens,
        baseWeeklyTokens: b.baseWeeklyTokens,
        activeGroupId: str(b.activeGroupId),
        ...(parsedByGroup ? { byGroup: parsedByGroup } : {}),
        accountTokens: num(b.accountTokens) ?? b.base5hTokens
      };
      for (const win of WINDOW_KEYS) {
        const spec = WINDOW_SPECS[win];
        entry[spec.baseCostField] = num(b[spec.baseCostField]);
        entry[spec.fracField] = num(b[spec.fracField]);
        entry[spec.tsField] = num(b[spec.tsField]);
        entry[spec.pendingSinceField] = num(b[spec.pendingSinceField]);
        entry[spec.resetTimeField] = str(b[spec.resetTimeField]);
        entry[spec.externalDrainField] = bool(b[spec.externalDrainField]);
        entry[spec.cycleAnchorFracField] = num(b[spec.cycleAnchorFracField]);
        entry[spec.cycleAnchorTokensField] = num(b[spec.cycleAnchorTokensField]);
        entry[spec.cycleAnchorCostField] = num(b[spec.cycleAnchorCostField]);
        entry[spec.cycleModelField] = str(b[spec.cycleModelField]);
      }
      this.baselines.set(acc, entry);
    }
  }

  private saveBaselines(): void {
    if (this.readOnlyStorage || !this.baselinesFilePath || !this.storageDir) return;
    try {
      const serializable = (readJsonObjectSync(this.baselinesFilePath) ?? {}) as Record<
        string,
        QuotaObservationPoint
      >;
      for (const [acc, b] of this.baselines.entries()) serializable[acc] = b;
      writeFileAtomicSync(this.baselinesFilePath, JSON.stringify(serializable, null, 2));
    } catch {}
  }

  private async fetchLsRpc<T>(method: string): Promise<T | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.fetchTimeoutMs);
    try {
      const res = await fetch(
        `http://${this.lsAddress}/exa.language_server_pb.LanguageServerService/${method}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-codeium-csrf-token': this.csrfToken },
          body: '{}',
          signal: controller.signal
        }
      );
      return res.ok ? ((await res.json()) as T) : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private fetchCachedLsResource<T>(
    kind: 'status' | 'summary',
    force: boolean,
    method: string,
    onData: (data: T) => void
  ): Promise<T | null> {
    const getCached = () => (kind === 'status' ? this.latestUserStatus : this.latestQuotaSummary) as T | null;
    const getInFlight = () =>
      (kind === 'status' ? this.inFlightUserStatusFetch : this.inFlightFetch) as Promise<T | null> | null;
    const setInFlight = (p: Promise<T | null> | null) => {
      if (kind === 'status') this.inFlightUserStatusFetch = p as Promise<GetUserStatusResponse | null> | null;
      else this.inFlightFetch = p as Promise<RetrieveUserQuotaSummaryResponse | null> | null;
    };

    if (this.disableLocalLsFetch) return Promise.resolve(getCached());
    const cached = getCached();
    if (!force && cached && Date.now() - this.lastFetchTime < this.cacheTtlMs) {
      return Promise.resolve(cached);
    }
    const existing = getInFlight();
    if (existing) return existing;

    const fetchEpoch = this.cacheEpoch;
    const promise = this.fetchLsRpc<T>(method)
      .then((data) => {
        if (data && fetchEpoch === this.cacheEpoch) onData(data);
        return getCached();
      })
      .finally(() => {
        if (getInFlight() === promise) setInFlight(null);
      });
    setInFlight(promise);
    return promise;
  }

  public fetchUserStatus(force = false): Promise<GetUserStatusResponse | null> {
    return this.fetchCachedLsResource<GetUserStatusResponse>('status', force, 'GetUserStatus', (s) => {
      this.latestUserStatus = s;
    });
  }

  public fetchQuotaSummary(force = false): Promise<RetrieveUserQuotaSummaryResponse | null> {
    return this.fetchCachedLsResource<RetrieveUserQuotaSummaryResponse>(
      'summary',
      force,
      'RetrieveUserQuotaSummary',
      (summary) => {
        this.latestQuotaSummary = summary;
        this.lastFetchTime = Date.now();
        this.quotaSummaryVersion++;
      }
    );
  }

  private upsertDailyHistory(
    record: PersistedCalibrationRecord,
    snapshot: CalibrationSnapshot
  ): void {
    const list = record.history ? [...record.history] : [];
    const idx = list.findIndex((h) => h.dateKey === snapshot.dateKey);
    if (idx >= 0) list[idx] = mergeSnapshotIntoExisting(list[idx], snapshot);
    else list.push(snapshot);
    record.history = normalizeDailyHistory(list);
  }

  private resolveGroupCalibrationView(
    record: PersistedCalibrationRecord | undefined,
    activeGroupId?: string
  ): GroupCalibrationRecord {
    if (!record) return { sampleCount5h: 0, sampleCountWeekly: 0, lastUpdated: 0 };
    if (!activeGroupId) return pickGroupCalibrationFields(record);

    const groupKey = normalizeQuotaGroupKey(activeGroupId);
    const byGroupEntry = record.byGroup?.[groupKey];
    if (byGroupEntry) return byGroupEntry;

    const legacyGroup = record.activeGroupId || record.history?.[record.history.length - 1]?.groupName;
    if (!legacyGroup || legacyGroup === 'default' || legacyGroup === groupKey) {
      return pickGroupCalibrationFields(record);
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
      const legacyGroup = record.activeGroupId || record.history?.[record.history.length - 1]?.groupName;
      if (legacyGroup && legacyGroup !== groupKey && hasAnyCalibratedValue(record)) {
        record.byGroup[legacyGroup] = pickGroupCalibrationFields(record);
      }
    }
    record.byGroup[groupKey] = { ...groupRec };
    record.activeGroupId = groupKey;
    Object.assign(record, pickGroupCalibrationFields(groupRec));
  }

  public hasPendingDrain(account?: string): boolean {
    if (account) {
      const base = findCaseInsensitiveEntry(this.baselines, account)?.value;
      return Boolean(base && (base.pending5hSince !== undefined || base.pendingWeeklySince !== undefined));
    }
    for (const base of this.baselines.values()) {
      if (base.pending5hSince !== undefined || base.pendingWeeklySince !== undefined) return true;
    }
    return false;
  }

  private upsertCycleObservation(p: {
    record: PersistedCalibrationRecord;
    windowType: WindowKey;
    groupName?: string;
    resetTime: string;
    timestamp: number;
    anchorFraction: number;
    currFraction: number;
    usedFraction: number;
    usedTokens: number;
    usedCost?: number;
    modelFamily?: string;
  }): boolean {
    if (!(p.usedFraction >= CYCLE_MIN_USED_FRACTION) || !(p.usedTokens > 0)) return false;
    const groupKey = normalizeQuotaGroupKey(p.groupName);
    if (!p.record.recentCycles) p.record.recentCycles = [];
    const existingIdx = findCycleObservationIndex(p.record.recentCycles, p.windowType, groupKey, p.resetTime);
    const existing = existingIdx >= 0 ? p.record.recentCycles[existingIdx] : undefined;

    const measuredCapacityCost = isPositiveFinite(p.usedCost)
      ? Math.round((p.usedCost / p.usedFraction) * 100) / 100
      : undefined;
    const entry: QuotaCycleObservation = {
      cycleKey: existing?.cycleKey ?? `${groupKey}:${p.windowType}:${p.resetTime}`,
      windowType: p.windowType,
      ...(p.groupName ? { groupName: p.groupName } : {}),
      resetTime: existing?.resetTime ?? p.resetTime,
      timestamp: p.timestamp,
      anchorFraction: p.anchorFraction,
      currFraction: p.currFraction,
      usedFraction: p.usedFraction,
      usedTokens: p.usedTokens,
      ...(isPositiveFinite(p.usedCost) ? { usedCost: p.usedCost } : {}),
      measuredCapacityTokens: Math.round(p.usedTokens / p.usedFraction),
      ...(measuredCapacityCost !== undefined ? { measuredCapacityCost } : {}),
      ...(p.modelFamily ? { modelFamily: p.modelFamily } : {})
    };

    if (existingIdx >= 0) {
      p.record.recentCycles[existingIdx] = entry;
    } else {
      p.record.recentCycles.push(entry);
      if (p.record.recentCycles.length > 24) p.record.recentCycles = p.record.recentCycles.slice(-24);
    }
    return true;
  }

  private processWindowDifferential(p: {
    windowType: WindowKey;
    account: string;
    base: QuotaObservationPoint;
    record: PersistedCalibrationRecord;
    groupRec: GroupCalibrationRecord;
    currFrac: number;
    currTokens: number;
    currCost?: number;
    currResetTime?: string;
    modelFamily?: string;
    groupName?: string;
    dateKey: string;
    planDetails?: AccountPlanDetails;
    nowMs: number;
  }): { updated: boolean; baselineDirty: boolean } {
    const spec = WINDOW_SPECS[p.windowType];
    const { base, record, groupRec, currFrac, currTokens, currCost, currResetTime, nowMs } = p;
    const baseFrac = base[spec.fracField]!;
    const baseTokens = base[spec.baseTokensField] ?? base.accountTokens ?? currTokens;
    const baseCost = base[spec.baseCostField];
    const pendingSince = base[spec.pendingSinceField];
    const prevResetTime = base[spec.resetTimeField];

    const writeWindowState = (opts: {
      advanceBase: boolean;
      resetAnchor?: boolean;
      pending?: number;
      resetTime?: string;
      ts?: number;
      externalDrain?: boolean;
      anchorFrac?: number;
      anchorTokens?: number;
      anchorCost?: number;
      model?: string;
    }) => {
      if (opts.advanceBase) {
        base[spec.fracField] = currFrac;
        base[spec.baseTokensField] = currTokens;
        base[spec.baseCostField] = currCost;
      }
      if (opts.ts !== undefined) base[spec.tsField] = opts.ts;
      base[spec.pendingSinceField] = opts.pending;
      base[spec.resetTimeField] = opts.resetTime;
      base[spec.cycleAnchorFracField] = opts.resetAnchor ? currFrac : opts.anchorFrac;
      base[spec.cycleAnchorTokensField] = opts.resetAnchor ? currTokens : opts.anchorTokens;
      base[spec.cycleAnchorCostField] = opts.resetAnchor ? currCost : opts.anchorCost;
      base[spec.cycleModelField] = opts.resetAnchor ? p.modelFamily : opts.model;
      if (opts.externalDrain !== undefined) base[spec.externalDrainField] = opts.externalDrain;
    };

    const prevResetMs = prevResetTime ? Date.parse(prevResetTime) : NaN;
    const currResetMs = currResetTime ? Date.parse(currResetTime) : NaN;
    const resetRolledOver =
      Number.isFinite(prevResetMs) &&
      Number.isFinite(currResetMs) &&
      currResetMs - prevResetMs > CYCLE_ROLLOVER_MIN_SHIFT_MS;

    if (currFrac > baseFrac + 0.0005 || resetRolledOver) {
      let cleared = false;
      if (groupRec[spec.tokensField] !== undefined || groupRec[spec.costField] !== undefined) {
        groupRec[spec.tokensField] = undefined;
        groupRec[spec.costField] = undefined;
        groupRec.lastUpdated = nowMs;
        cleared = true;
      }
      writeWindowState({ advanceBase: true, resetAnchor: true, ts: nowMs, resetTime: currResetTime, externalDrain: false });
      return { updated: cleared, baselineDirty: true };
    }

    const deltaQ = baseFrac - currFrac;
    const deltaTokens = currTokens - baseTokens;
    const deltaCost =
      typeof currCost === 'number' && typeof baseCost === 'number' ? currCost - baseCost : undefined;

    if (deltaTokens < 0 || (typeof deltaCost === 'number' && deltaCost < 0)) {
      writeWindowState({ advanceBase: true, resetAnchor: true, ts: nowMs, resetTime: currResetTime || prevResetTime });
      return { updated: false, baselineDirty: true };
    }

    const isSuspectedExternalOrLag =
      (deltaQ >= 0.005 && deltaTokens < 10_000 && (deltaCost === undefined || deltaCost < 0.02)) ||
      (deltaQ >= spec.minDeltaQ &&
        deltaTokens < spec.minDeltaTokens &&
        (deltaCost === undefined || deltaCost < spec.minDeltaCost));

    if (isSuspectedExternalOrLag) {
      if (pendingSince === undefined) {
        base[spec.pendingSinceField] = nowMs;
        base[spec.resetTimeField] = currResetTime || prevResetTime;
        return { updated: false, baselineDirty: true };
      }
      if (nowMs - pendingSince < this.externalDrainGraceMs) {
        return { updated: false, baselineDirty: false };
      }
      writeWindowState({ advanceBase: true, resetAnchor: true, ts: nowMs, resetTime: currResetTime || prevResetTime, externalDrain: true });
      return { updated: false, baselineDirty: true };
    }

    const nextPendingSince =
      deltaTokens >= 10_000 || (typeof deltaCost === 'number' && deltaCost >= 0.02)
        ? undefined
        : pendingSince;

    const isTransitionTriggered =
      deltaQ >= spec.minDeltaQ &&
      (deltaTokens >= spec.minDeltaTokens ||
        (typeof deltaCost === 'number' && deltaCost >= spec.minDeltaCost));

    const anchorFrac = base[spec.cycleAnchorFracField] ?? baseFrac;
    const anchorTokens = base[spec.cycleAnchorTokensField] ?? baseTokens;
    const anchorCost = base[spec.cycleAnchorCostField] ?? baseCost;
    const cycleUsedQ = anchorFrac - currFrac;
    const cycleUsedTokens = currTokens - anchorTokens;
    const cycleUsedCost =
      typeof currCost === 'number' && typeof anchorCost === 'number' ? currCost - anchorCost : undefined;
    const prevModel = base[spec.cycleModelField];
    const cycleModel =
      prevModel && p.modelFamily && prevModel !== p.modelFamily ? 'mixed' : prevModel || p.modelFamily;

    const canUpdateCycle =
      Boolean(currResetTime) &&
      deltaQ > 1e-6 &&
      cycleUsedQ >= CYCLE_MIN_USED_FRACTION &&
      cycleUsedTokens >= spec.minDeltaTokens;

    const holdCycle = (dirtyFlag: boolean) => {
      if (dirtyFlag) {
        writeWindowState({
          advanceBase: false,
          pending: nextPendingSince,
          resetTime: currResetTime || prevResetTime,
          anchorFrac,
          anchorTokens,
          anchorCost,
          model: cycleModel
        });
      }
      return { updated: false, baselineDirty: dirtyFlag };
    };

    if (!isTransitionTriggered && !canUpdateCycle) {
      return holdCycle(nextPendingSince !== pendingSince || Boolean(currResetTime && !prevResetTime));
    }

    let measuredTokens: number | undefined;
    let measuredCost: number | undefined;
    if (isTransitionTriggered) {
      measuredTokens = Math.round(deltaTokens / deltaQ);
      if (typeof deltaCost === 'number' && deltaCost > 0) {
        measuredCost = Math.round((deltaCost / deltaQ) * 100) / 100;
      } else if (deltaTokens > 0) {
        measuredCost = Math.round((((deltaTokens * FALLBACK_COST_PER_M_TOKENS) / 1_000_000) / deltaQ) * 100) / 100;
      }
      if (isPositiveFinite(measuredTokens)) {
        if (!record.recentTransitions) record.recentTransitions = [];
        record.recentTransitions.push({
          timestamp: nowMs,
          account: p.account,
          windowType: p.windowType,
          prevFraction: baseFrac,
          currFraction: currFrac,
          deltaFraction: deltaQ,
          deltaTokens,
          deltaCost,
          measuredCapacityTokens: measuredTokens,
          measuredCapacityCost: measuredCost,
          ...(p.groupName ? { groupName: p.groupName } : {}),
          ...(p.modelFamily ? { modelFamily: p.modelFamily } : {}),
          ...(currResetTime ? { resetTime: currResetTime } : {})
        });
        if (record.recentTransitions.length > 30) {
          record.recentTransitions = record.recentTransitions.slice(-30);
        }
      }
    }

    const cycleUpdated =
      canUpdateCycle && currResetTime
        ? this.upsertCycleObservation({
            record,
            windowType: p.windowType,
            groupName: p.groupName,
            resetTime: currResetTime,
            timestamp: nowMs,
            anchorFraction: anchorFrac,
            currFraction: currFrac,
            usedFraction: cycleUsedQ,
            usedTokens: cycleUsedTokens,
            usedCost: cycleUsedCost,
            modelFamily: cycleModel
          })
        : false;

    if (!isTransitionTriggered && !cycleUpdated) {
      return holdCycle(nextPendingSince !== pendingSince);
    }

    const aggregated = aggregateStableWindowCapacity({
      cycles: record.recentCycles,
      transitions: record.recentTransitions,
      windowType: p.windowType,
      groupName: p.groupName,
      allowUntaggedGroup:
        !p.groupName ||
        !record.activeGroupId ||
        normalizeQuotaGroupKey(record.activeGroupId) === normalizeQuotaGroupKey(p.groupName),
      preferredModelFamily: p.modelFamily,
      targetResetTime: currResetTime || prevResetTime,
      nowMs
    });

    const finalTokens = aggregated.insufficientEvidence
      ? undefined
      : isPositiveFinite(aggregated.tokens)
        ? aggregated.tokens
        : measuredTokens;
    const finalCost = aggregated.insufficientEvidence
      ? undefined
      : isPositiveFinite(aggregated.cost)
        ? aggregated.cost
        : measuredCost;

    groupRec.lastUpdated = nowMs;
    if (aggregated.insufficientEvidence) {
      groupRec[spec.tokensField] = undefined;
      groupRec[spec.costField] = undefined;
    } else {
      if (isPositiveFinite(finalTokens)) groupRec[spec.tokensField] = finalTokens;
      if (isPositiveFinite(finalCost)) groupRec[spec.costField] = finalCost;
    }
    if (isTransitionTriggered) groupRec[spec.sampleCountField]++;

    this.upsertDailyHistory(record, {
      timestamp: nowMs,
      dateKey: p.dateKey,
      [spec.costField]: finalCost,
      [spec.tokensField]: finalTokens,
      userTier: p.planDetails?.userTierName || p.planDetails?.userTierId,
      planName: p.planDetails?.planName,
      deltaCost: isTransitionTriggered ? deltaCost || 0 : 0,
      deltaTokens: isTransitionTriggered ? deltaTokens : 0,
      ...(isTransitionTriggered ? { [spec.deltaQField]: deltaQ } : {}),
      groupName: p.groupName
    });

    writeWindowState({
      advanceBase: isTransitionTriggered,
      ts: nowMs,
      resetTime: currResetTime || prevResetTime,
      anchorFrac,
      anchorTokens,
      anchorCost,
      model: cycleModel
    });
    return { updated: true, baselineDirty: true };
  }

  private enforceWindowPhysicalLowerBound(p: {
    windowType: WindowKey;
    record: PersistedCalibrationRecord;
    groupRec: GroupCalibrationRecord;
    usedTokens: number;
    usedCost?: number;
    remainingFraction?: number;
    resetTime?: string;
    groupName?: string;
    modelFamily?: string;
  }): boolean {
    const spec = WINDOW_SPECS[p.windowType];
    const currCapTokens = p.groupRec[spec.tokensField];
    const currCapCost = p.groupRec[spec.costField];

    const canExtrapolate =
      Boolean(p.resetTime) &&
      typeof p.remainingFraction === 'number' &&
      p.remainingFraction >= 0 &&
      p.remainingFraction <= PHYSICAL_EXTRAPOLATION_MAX_REMAINING_FRAC;
    const usedFrac = canExtrapolate ? 1 - p.remainingFraction! : 1;

    const extrapolatedTokens = isPositiveFinite(p.usedTokens) ? Math.round(p.usedTokens / usedFrac) : undefined;
    const extrapolatedCost = isPositiveFinite(p.usedCost)
      ? Math.round((p.usedCost / usedFrac) * 100) / 100
      : undefined;

    let changed = false;
    if (isPositiveFinite(extrapolatedTokens) && isPositiveFinite(currCapTokens) && extrapolatedTokens > currCapTokens) {
      p.groupRec[spec.tokensField] = extrapolatedTokens;
      changed = true;
    }
    if (isPositiveFinite(extrapolatedCost) && isPositiveFinite(currCapCost) && extrapolatedCost > currCapCost) {
      p.groupRec[spec.costField] = extrapolatedCost;
      changed = true;
    }

    if (
      changed &&
      p.resetTime &&
      typeof p.remainingFraction === 'number' &&
      usedFrac >= CYCLE_MIN_USED_FRACTION &&
      isPositiveFinite(p.usedTokens)
    ) {
      const idx = findCycleObservationIndex(
        p.record.recentCycles,
        p.windowType,
        normalizeQuotaGroupKey(p.groupName),
        p.resetTime
      );
      const existing = idx >= 0 ? p.record.recentCycles?.[idx] : undefined;
      if (
        (extrapolatedTokens && extrapolatedTokens > (existing?.measuredCapacityTokens ?? 0)) ||
        (extrapolatedCost && extrapolatedCost > (existing?.measuredCapacityCost ?? 0))
      ) {
        this.upsertCycleObservation({
          record: p.record,
          windowType: p.windowType,
          groupName: p.groupName,
          resetTime: p.resetTime,
          timestamp: Date.now(),
          anchorFraction: 1,
          currFraction: p.remainingFraction,
          usedFraction: usedFrac,
          usedTokens: p.usedTokens,
          usedCost: p.usedCost,
          modelFamily: p.modelFamily
        });
      }
    }
    return changed;
  }

  private commitGroupCalibration(
    calKey: string,
    record: PersistedCalibrationRecord,
    groupKey: string,
    groupRec: GroupCalibrationRecord
  ): void {
    this.syncGroupIntoRecord(record, groupKey, groupRec);
    this.calibrations.set(calKey, record);
    this.dirtyAccounts.add(calKey);
    this.saveCalibrations();
  }

  public recordObservation(
    account: string,
    currentAccountTokens: number,
    frac5h?: number,
    fracWeekly?: number,
    currentAccountCost?: number,
    activeGroupId?: string,
    planDetailsOverride?: AccountPlanDetails,
    options?: {
      resetTime5h?: string;
      resetTimeWeekly?: string;
      preferredModelId?: string;
      nowMs?: number;
    }
  ): void {
    const nowMs = options?.nowMs ?? Date.now();
    const modelFamily = normalizeQuotaModelFamily(options?.preferredModelId);
    const currFracByWin: Record<WindowKey, number | undefined> = { '5h': frac5h, weekly: fracWeekly };
    const currResetByWin: Record<WindowKey, string | undefined> = {
      '5h': options?.resetTime5h,
      weekly: options?.resetTimeWeekly
    };

    const baseEntry = findCaseInsensitiveEntry(this.baselines, account);
    const baselineKey = baseEntry?.key ?? account;
    const base = baseEntry?.value;
    if (!base) {
      this.baselines.set(baselineKey, {
        timestamp: nowMs,
        accountTokens: currentAccountTokens,
        activeGroupId,
        ...initBaselineSnapshot(currentAccountTokens, currentAccountCost, currFracByWin, currResetByWin, modelFamily, nowMs)
      });
      this.saveBaselines();
      return;
    }

    let baselineDirty = false;
    if (activeGroupId && base.activeGroupId && activeGroupId !== base.activeGroupId) {
      if (!base.byGroup) base.byGroup = {};
      base.byGroup[normalizeQuotaGroupKey(base.activeGroupId)] = copyBaselineSnapshot({}, base);
      const savedGroup = base.byGroup[normalizeQuotaGroupKey(activeGroupId)];
      base.timestamp = nowMs;
      base.activeGroupId = activeGroupId;
      for (const win of WINDOW_KEYS) {
        const spec = WINDOW_SPECS[win];
        base[spec.pendingSinceField] = undefined;
        base[spec.externalDrainField] = false;
      }

      if (savedGroup) {
        copyBaselineSnapshot(base, savedGroup);
        baselineDirty = true;
      } else {
        base.accountTokens = currentAccountTokens;
        copyBaselineSnapshot(
          base,
          initBaselineSnapshot(currentAccountTokens, currentAccountCost, currFracByWin, currResetByWin, modelFamily, nowMs)
        );
        this.saveBaselines();
        return;
      }
    }
    if (activeGroupId && !base.activeGroupId) {
      base.activeGroupId = activeGroupId;
      baselineDirty = true;
    }

    for (const win of WINDOW_KEYS) {
      const spec = WINDOW_SPECS[win];
      const currFrac = currFracByWin[win];
      if (typeof base[spec.fracField] !== 'number' && typeof currFrac === 'number') {
        Object.assign(base, {
          [spec.fracField]: currFrac,
          [spec.baseTokensField]: currentAccountTokens,
          [spec.baseCostField]: currentAccountCost,
          [spec.tsField]: nowMs,
          [spec.resetTimeField]: currResetByWin[win],
          [spec.cycleAnchorFracField]: currFrac,
          [spec.cycleAnchorTokensField]: currentAccountTokens,
          [spec.cycleAnchorCostField]: currentAccountCost,
          [spec.cycleModelField]: modelFamily
        });
        baselineDirty = true;
      } else if (typeof base[spec.fracField] === 'number' && typeof base[spec.cycleAnchorFracField] !== 'number') {
        base[spec.cycleAnchorFracField] = base[spec.fracField];
        base[spec.cycleAnchorTokensField] = base[spec.baseTokensField];
        base[spec.cycleAnchorCostField] = base[spec.baseCostField];
        base[spec.cycleModelField] = modelFamily;
        baselineDirty = true;
      }
      if (typeof base[spec.baseCostField] !== 'number' && typeof currentAccountCost === 'number') {
        base[spec.baseCostField] = currentAccountCost;
        if (typeof base[spec.cycleAnchorCostField] !== 'number') {
          base[spec.cycleAnchorCostField] = currentAccountCost;
        }
        baselineDirty = true;
      }
    }

    const effectiveGroupName = activeGroupId || base.activeGroupId;
    const groupKey = normalizeQuotaGroupKey(effectiveGroupName);
    const existingCal = findCaseInsensitiveEntry(this.calibrations, account);
    const calKey = existingCal?.key ?? baselineKey;
    const existingRecord = existingCal?.value;
    const record: PersistedCalibrationRecord = existingRecord || {
      sampleCount5h: 0,
      sampleCountWeekly: 0,
      lastUpdated: nowMs
    };
    const groupRec: GroupCalibrationRecord = {
      ...this.resolveGroupCalibrationView(existingRecord, effectiveGroupName)
    };
    const planDetails = mergeAccountPlanDetails(
      existingRecord?.planDetails,
      planDetailsOverride || this.getLatestPlanDetails()
    );
    if (planDetails) record.planDetails = planDetails;

    const { dateKey } = formatLocalDateAndHourKeys(new Date(nowMs));
    let updated = false;

    for (const win of WINDOW_KEYS) {
      const spec = WINDOW_SPECS[win];
      const currFrac = currFracByWin[win];
      if (typeof base[spec.fracField] !== 'number' || typeof currFrac !== 'number') continue;

      const res = this.processWindowDifferential({
        windowType: win,
        account,
        base,
        record,
        groupRec,
        currFrac,
        currTokens: currentAccountTokens,
        currCost: currentAccountCost,
        currResetTime: currResetByWin[win],
        modelFamily,
        groupName: effectiveGroupName,
        dateKey,
        planDetails,
        nowMs
      });
      if (res.baselineDirty) baselineDirty = true;
      if (res.updated) {
        base.accountTokens = currentAccountTokens;
        base.timestamp = groupRec.lastUpdated;
        updated = true;
      }
    }

    if (baselineDirty) this.saveBaselines();
    if (updated) this.commitGroupCalibration(calKey, record, groupKey, groupRec);
  }

  private buildCapacityOutput(
    groupView: GroupCalibrationRecord,
    record: PersistedCalibrationRecord | undefined,
    planDetails: AccountPlanDetails | undefined,
    activeGroupId: string | undefined,
    live?: {
      tokens5h: number;
      tokens7d: number;
      cost5h?: number;
      cost7d?: number;
      frac5h?: number;
      fracWeekly?: number;
    }
  ): AccountQuotaCapacity {
    return {
      fiveHourTokens: groupView.fiveHourTokens,
      sevenDayTokens: groupView.sevenDayTokens,
      fiveHourCost: groupView.fiveHourCost,
      sevenDayCost: groupView.sevenDayCost,
      fiveHourUsed: live?.tokens5h,
      sevenDayUsed: live?.tokens7d,
      fiveHourUsedCost: live && typeof live.cost5h === 'number' ? Math.round(live.cost5h * 100) / 100 : undefined,
      sevenDayUsedCost: live && typeof live.cost7d === 'number' ? Math.round(live.cost7d * 100) / 100 : undefined,
      fiveHourFraction: live?.frac5h,
      weeklyFraction: live?.fracWeekly,
      activeGroupId,
      status: hasAnyCalibratedValue(groupView) ? 'calibrated' : 'calibrating',
      userTier: planDetails?.userTierName || planDetails?.userTierId,
      planName: planDetails?.planName,
      planDetails,
      history: record?.history,
      recentTransitions: record?.recentTransitions,
      recentCycles: record?.recentCycles
    };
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
    if (this.readOnlyStorage) this.refreshCalibrationsFromDiskIfChanged();

    if (!isCurrentAccount) {
      const record = findCaseInsensitiveEntry(this.calibrations, account)?.value;
      const groupView = this.resolveGroupCalibrationView(record, record?.activeGroupId);
      return this.buildCapacityOutput(groupView, record, record?.planDetails, record?.activeGroupId);
    }

    const resolvedOverride = overrideSource ?? this.resolveLiveSourceForAccount(account);
    const activeSummary = resolvedOverride ? resolvedOverride.summary : this.latestQuotaSummary;
    const activeStatus = resolvedOverride ? resolvedOverride.userStatus : this.latestUserStatus;
    const activeSummaryVersion = resolvedOverride ? resolvedOverride.summaryVersion : this.quotaSummaryVersion;
    const isMirrorOnly = Boolean(resolvedOverride?.mirrorOnly);
    const canonicalLower = account.trim().toLowerCase();
    const versionKey = resolvedOverride?.sourceKey ? `${canonicalLower}:${resolvedOverride.sourceKey}` : canonicalLower;

    if (!resolvedOverride && !this.disableLocalLsFetch) {
      if (Date.now() - this.lastFetchTime >= this.cacheTtlMs && !this.inFlightFetch) {
        void this.fetchQuotaSummary();
        void this.fetchUserStatus();
      }
    }

    const effectiveModelId = preferredModelId || resolvedOverride?.modelId;
    const { frac5h, fracWeekly, activeGroupId, resetTime5h, resetTimeWeekly } =
      extractActiveQuotaFractions(activeSummary, effectiveModelId);
    const resolvedPlanDetails = this.getLatestPlanDetails(activeStatus);

    if (
      !this.readOnlyStorage &&
      !isMirrorOnly &&
      typeof totalAccountTokens === 'number' &&
      activeSummary &&
      (this.lastObservedSummaryVersionByAccount.get(versionKey) !== activeSummaryVersion ||
        this.hasPendingDrain(account))
    ) {
      this.lastObservedSummaryVersionByAccount.set(versionKey, activeSummaryVersion);
      this.recordObservation(
        account,
        totalAccountTokens,
        frac5h,
        fracWeekly,
        totalAccountCost,
        activeGroupId,
        resolvedPlanDetails,
        { resetTime5h, resetTimeWeekly, preferredModelId: effectiveModelId }
      );
    }

    const existingCal = findCaseInsensitiveEntry(this.calibrations, account);
    const calKey = existingCal?.key ?? account;
    const existingRecord = existingCal?.value;
    const record: PersistedCalibrationRecord = existingRecord || {
      sampleCount5h: 0,
      sampleCountWeekly: 0,
      lastUpdated: Date.now()
    };

    const groupKey = normalizeQuotaGroupKey(activeGroupId);
    const groupRec: GroupCalibrationRecord = {
      ...this.resolveGroupCalibrationView(existingRecord, activeGroupId)
    };
    const effectiveModelFamily = normalizeQuotaModelFamily(effectiveModelId);
    const matchesActiveGroup = (g?: string) => !activeGroupId || !g || normalizeQuotaGroupKey(g) === groupKey;

    const resetByWin: Record<WindowKey, string | undefined> = { '5h': resetTime5h, weekly: resetTimeWeekly };
    for (const win of WINDOW_KEYS) {
      const targetReset = resetByWin[win];
      if (!targetReset) continue;
      const taggedResets = [
        ...(record.recentCycles || []).filter((c) => c.windowType === win && matchesActiveGroup(c.groupName)).map((c) => c.resetTime),
        ...(record.recentTransitions || []).filter((t) => t.windowType === win && t.resetTime && matchesActiveGroup(t.groupName)).map((t) => t.resetTime!)
      ];
      if (taggedResets.length > 0 && !taggedResets.some((rt) => isSameQuotaBucketResetTime(rt, targetReset))) {
        const spec = WINDOW_SPECS[win];
        groupRec[spec.tokensField] = undefined;
        groupRec[spec.costField] = undefined;
      }
    }

    if (!this.readOnlyStorage && !isMirrorOnly) {
      const winInputs: Record<WindowKey, { usedTokens: number; usedCost?: number; remainingFraction?: number; resetTime?: string }> = {
        '5h': { usedTokens: tokens5h, usedCost: cost5h, remainingFraction: frac5h, resetTime: resetTime5h },
        weekly: { usedTokens: tokens7d, usedCost: cost7d, remainingFraction: fracWeekly, resetTime: resetTimeWeekly }
      };
      const lowerBoundUpdated = WINDOW_KEYS.reduce(
        (changed, win) =>
          this.enforceWindowPhysicalLowerBound({
            windowType: win,
            record,
            groupRec,
            ...winInputs[win],
            groupName: activeGroupId,
            modelFamily: effectiveModelFamily
          }) || changed,
        false
      );

      if (lowerBoundUpdated) {
        groupRec.lastUpdated = Date.now();
        const planDetails = mergeAccountPlanDetails(record.planDetails, resolvedPlanDetails);
        if (planDetails) record.planDetails = planDetails;
        const { dateKey } = formatLocalDateAndHourKeys(new Date());
        this.upsertDailyHistory(record, {
          timestamp: groupRec.lastUpdated,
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
        this.commitGroupCalibration(calKey, record, groupKey, groupRec);
      }
    }

    const planDetails = mergeAccountPlanDetails(record?.planDetails, resolvedPlanDetails);
    return this.buildCapacityOutput(groupRec, record, planDetails, activeGroupId, {
      tokens5h,
      tokens7d,
      cost5h,
      cost7d,
      frac5h,
      fracWeekly
    });
  }
}
