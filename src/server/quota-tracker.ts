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
  QuotaCycleObservation,
  QuotaIngestPayload,
  QuotaIngestResult,
  QuotaWindowTransition
} from '../types';
import { formatLocalDateAndHourKeys } from '../shared/format';
import { mergeAccountPlanDetails } from '../shared/account-display';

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

function isSameQuotaBucketResetTime(a?: string, b?: string): boolean {
  const ta = (a || '').trim();
  const tb = (b || '').trim();
  if (!ta || !tb) return false;
  if (ta === tb) return true;
  const aMs = Date.parse(ta);
  const bMs = Date.parse(tb);
  return (
    Number.isFinite(aMs) &&
    Number.isFinite(bMs) &&
    Math.abs(aMs - bMs) <= CYCLE_RESET_MATCH_TOLERANCE_MS
  );
}

const MAX_HISTORY_DAYS = 365;
const TRANSITION_AGGREGATION_COUNT = 6;
const CYCLE_AGGREGATION_COUNT = 6;
const TRANSITION_AGGREGATION_MAX_AGE_MS = 7 * 86400 * 1000;
const FALLBACK_COST_PER_M_TOKENS = 0.35;

function isPositiveFinite(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0;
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

function normalizeResetTimeBucketForSignature(resetTime?: string): string {
  const trimmed = (resetTime || '').trim();
  if (!trimmed) return '';
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return trimmed;
  // Bucket to 5-minute intervals so integer reset_in_seconds + Date.now() ms jitter
  // does not churn summaryVersion when remainingFraction is unchanged.
  return String(Math.round(ms / 300_000));
}

function buildQuotaSummarySignature(
  email: string,
  summary: RetrieveUserQuotaSummaryResponse
): string {
  const groups = summary.response?.groups || [];
  const parts: string[] = [email.toLowerCase()];
  for (const g of groups) {
    const bParts = (g.buckets || []).map(
      (b) =>
        `${b.window}:${Number(b.remainingFraction).toFixed(6)}:${normalizeResetTimeBucketForSignature(b.resetTime)}`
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

function filterOutliersByWeightedMedian(
  samples: WeightedCapacitySample[],
  maxDeviationFactor = TOKEN_OUTLIER_DEVIATION_FACTOR
): WeightedCapacitySample[] {
  if (samples.length < 3) return samples;
  const median = computeWeightedMedianRatio(samples);
  if (!median) return samples;

  const minAllowed = median / maxDeviationFactor;
  const maxAllowed = median * maxDeviationFactor;
  const filtered = samples.filter((s) => s.ratio >= minAllowed && s.ratio <= maxAllowed);
  return filtered.length > 0 ? filtered : samples;
}

function computeTelescopingEstimate(
  samples: WeightedCapacitySample[],
  roundTo?: 'int' | 'cents',
  maxDeviationFactor = TOKEN_OUTLIER_DEVIATION_FACTOR,
  enforceReliabilityGate = false
): number | undefined {
  if (samples.length === 0) return undefined;
  const totalPoolWeight = samples.reduce((sum, s) => sum + s.weight, 0);
  const cleaned = filterOutliersByWeightedMedian(samples, maxDeviationFactor);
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
  const hasUntaggedOnly = samples.every((s) => !s.modelFamily || s.modelFamily === preferredModelFamily);
  // Prevent a single small noisy sample from discarding the entire untagged or multi-sample history.
  if (sameModel.length >= 2) {
    return sameModel;
  }
  if (!hasUntaggedOnly && totalSameWeight >= 0.008) {
    return sameModel;
  }
  if (hasUntaggedOnly && totalSameWeight >= 0.02) {
    return sameModel;
  }
  return samples;
}

function hasExtremeInternalSpread(samples: WeightedCapacitySample[], maxSpread = CYCLE_CROSS_CHECK_FACTOR): boolean {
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

function aggregateStableWindowCapacity(
  params: {
    cycles?: QuotaCycleObservation[];
    transitions?: QuotaWindowTransition[];
    windowType: '5h' | 'weekly';
    groupName?: string;
    allowUntaggedGroup?: boolean;
    preferredModelFamily?: string;
    targetResetTime?: string;
    nowMs?: number;
  }
): { tokens?: number; cost?: number; insufficientEvidence?: boolean } {
  const {
    cycles,
    transitions,
    windowType,
    groupName,
    allowUntaggedGroup = true,
    preferredModelFamily,
    targetResetTime
  } = params;
  const nowMs = params.nowMs ?? Date.now();
  const targetGroup = groupName?.trim();
  const minTransitionDeltaQ =
    windowType === '5h' ? TRANSITION_MIN_DELTA_Q_5H : TRANSITION_MIN_DELTA_Q_WEEKLY;

  const matchesGroup = (sampleGroup?: string): boolean => {
    if (!targetGroup || targetGroup === 'default') return true;
    if (sampleGroup) return sampleGroup === targetGroup;
    return allowUntaggedGroup;
  };

  let resolvedResetTime = (targetResetTime || '').trim() || undefined;
  const candidateCycles: QuotaCycleObservation[] = [];
  if (cycles && cycles.length > 0) {
    for (let i = cycles.length - 1; i >= 0; i--) {
      const c = cycles[i];
      if (c.windowType !== windowType) continue;
      if (nowMs - c.timestamp > TRANSITION_AGGREGATION_MAX_AGE_MS) continue;
      if (!matchesGroup(c.groupName)) continue;
      if (!(c.usedFraction >= CYCLE_MIN_USED_FRACTION) || !(c.usedTokens > 0)) continue;
      candidateCycles.push(c);
    }
    if (!resolvedResetTime && candidateCycles.length > 0) {
      // Without an explicit target bucket, isolate to the most recent cycle bucket only.
      resolvedResetTime = candidateCycles[0].resetTime;
    }
  }

  const cycleTokenSamples: WeightedCapacitySample[] = [];
  const cycleCostSamples: WeightedCapacitySample[] = [];
  for (const c of candidateCycles) {
    if (resolvedResetTime && !isSameQuotaBucketResetTime(c.resetTime, resolvedResetTime)) {
      continue;
    }
    cycleTokenSamples.push({
      weight: c.usedFraction,
      numerator: c.usedTokens,
      ratio: c.usedTokens / c.usedFraction,
      modelFamily: c.modelFamily
    });
    if (isPositiveFinite(c.usedCost)) {
      cycleCostSamples.push({
        weight: c.usedFraction,
        numerator: c.usedCost,
        ratio: c.usedCost / c.usedFraction,
        modelFamily: c.modelFamily
      });
    }
    if (cycleTokenSamples.length >= CYCLE_AGGREGATION_COUNT) break;
  }

  const candidateTransitions: QuotaWindowTransition[] = [];
  if (transitions && transitions.length > 0) {
    for (let i = transitions.length - 1; i >= 0; i--) {
      const t = transitions[i];
      if (t.windowType !== windowType) continue;
      if (nowMs - t.timestamp > TRANSITION_AGGREGATION_MAX_AGE_MS) continue;
      if (!matchesGroup(t.groupName)) continue;
      if (!(t.deltaFraction >= minTransitionDeltaQ) || !(t.deltaTokens > 0)) continue;
      candidateTransitions.push(t);
    }
    if (!resolvedResetTime) {
      const latestResetTrans = candidateTransitions.find((t) => Boolean(t.resetTime?.trim()));
      if (latestResetTrans?.resetTime) {
        resolvedResetTime = latestResetTrans.resetTime.trim();
      }
    }
  }

  const transTokenSamples: WeightedCapacitySample[] = [];
  const transCostSamples: WeightedCapacitySample[] = [];
  for (const t of candidateTransitions) {
    if (resolvedResetTime && !isSameQuotaBucketResetTime(t.resetTime, resolvedResetTime)) {
      continue;
    }
    transTokenSamples.push({
      weight: t.deltaFraction,
      numerator: t.deltaTokens,
      ratio: t.deltaTokens / t.deltaFraction,
      modelFamily: t.modelFamily
    });
    if (isPositiveFinite(t.deltaCost)) {
      transCostSamples.push({
        weight: t.deltaFraction,
        numerator: t.deltaCost,
        ratio: t.deltaCost / t.deltaFraction,
        modelFamily: t.modelFamily
      });
    }
    if (transTokenSamples.length >= TRANSITION_AGGREGATION_COUNT) break;
  }

  const pickWindowSamples = (
    cSamples: WeightedCapacitySample[],
    tSamples: WeightedCapacitySample[],
    deviationFactor: number
  ): WeightedCapacitySample[] => {
    if (cSamples.length === 0) return tSamples;
    // Cross-check a single cycle against same-bucket transitions so a corrupted cycle anchor
    // can be rejected when multiple incremental transitions within this bucket disagree.
    if (cSamples.length < 3 && tSamples.length >= 3) {
      const cMedian = computeWeightedMedianRatio(cSamples);
      const tMedian = computeWeightedMedianRatio(tSamples);
      if (
        cMedian &&
        tMedian &&
        (cMedian > tMedian * deviationFactor || cMedian < tMedian / deviationFactor)
      ) {
        return [...cSamples, ...tSamples];
      }
    }
    return cSamples;
  };

  const tokenPool = pickWindowSamples(
    cycleTokenSamples,
    transTokenSamples,
    TOKEN_OUTLIER_DEVIATION_FACTOR
  );
  const costPool = pickWindowSamples(
    cycleCostSamples,
    transCostSamples,
    COST_OUTLIER_DEVIATION_FACTOR
  );

  if (tokenPool.length === 0) {
    return resolvedResetTime ? { insufficientEvidence: true } : {};
  }

  const selectedTokenSamples = selectModelFamilySamples(tokenPool, preferredModelFamily);
  const selectedCostSamples = selectModelFamilySamples(costPool, preferredModelFamily);

  // When a bucket resetTime is tracked, require meaningful fraction coverage (>= 2%) in this
  // single bucket before marking it calibrated; otherwise wait in calibrating state.
  if (resolvedResetTime && cycleTokenSamples.length === 0) {
    const coveredFraction = selectedTokenSamples.reduce((sum, s) => sum + s.weight, 0);
    if (coveredFraction < BUCKET_MIN_TOTAL_FRACTION) {
      return { insufficientEvidence: true };
    }
  }

  const tokens = computeTelescopingEstimate(
    selectedTokenSamples,
    'int',
    TOKEN_OUTLIER_DEVIATION_FACTOR
  );
  let cost = computeTelescopingEstimate(
    selectedCostSamples,
    'cents',
    COST_OUTLIER_DEVIATION_FACTOR,
    true
  );
  if (selectedCostSamples.length > 0 && cost === undefined) {
    return { insufficientEvidence: true };
  }
  if (cost === undefined && isPositiveFinite(tokens)) {
    const fallbackTotalCost = (tokens * FALLBACK_COST_PER_M_TOKENS) / 1_000_000;
    cost = Math.round(fallbackTotalCost * 100) / 100;
  }

  return { tokens, cost };
}

function isSnapshotValid(h: CalibrationSnapshot): boolean {
  if (!h || typeof h !== 'object' || !h.dateKey) return false;
  if (h.fiveHourCost !== undefined && !isPositiveFinite(h.fiveHourCost)) return false;
  if (h.sevenDayCost !== undefined && !isPositiveFinite(h.sevenDayCost)) return false;
  if (h.fiveHourTokens !== undefined && !isPositiveFinite(h.fiveHourTokens)) return false;
  if (h.sevenDayTokens !== undefined && !isPositiveFinite(h.sevenDayTokens)) return false;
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
      // Warm up background fetch on startup so first evaluation does not hit uninitialized state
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
      if (mergedDetails) {
        mergedUserStatus = buildUserStatusFromPlan(normalized.email, undefined, mergedDetails);
      } else {
        mergedUserStatus = prev.userStatus;
      }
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

    const appIngest = this.ingestedSources.get('app');
    if (appIngest && nowMs - appIngest.updatedAt > this.ingestedSourceTtlMs) {
      this.ingestedSources.delete('app');
    }
    const cliIngest = this.ingestedSources.get('cli');
    if (cliIngest && nowMs - cliIngest.updatedAt > this.ingestedSourceTtlMs) {
      this.ingestedSources.delete('cli');
    }

    const activeAppIngest = this.ingestedSources.get('app');
    const activeCliIngest = this.ingestedSources.get('cli');
    const cliMatches =
      activeCliIngest && activeCliIngest.email.toLowerCase() === lower ? activeCliIngest : null;
    const appMatches =
      activeAppIngest && activeAppIngest.email.toLowerCase() === lower ? activeAppIngest : null;

    const localEmail = this.latestUserStatus?.userStatus?.email?.trim().toLowerCase();
    const localMatches = Boolean(localEmail && localEmail === lower && this.latestQuotaSummary);

    // Prefer app / local-ls when both clients are logged into the same account because LS reports
    // all quota groups, unless app is stale by > 60s relative to a freshly updated cli source.
    if (localMatches && this.latestQuotaSummary) {
      if (cliMatches && this.lastFetchTime > 0 && cliMatches.updatedAt - this.lastFetchTime > 60_000) {
        return {
          sourceKey: 'ingest:cli',
          modelId: cliMatches.modelId,
          summary: cliMatches.quotaSummary,
          userStatus: cliMatches.userStatus,
          summaryVersion: cliMatches.summaryVersion,
          mirrorOnly: cliMatches.mirrorOnly
        };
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
      const chosen = cliMatches.updatedAt - appMatches.updatedAt > 60_000 ? cliMatches : appMatches;
      return {
        sourceKey: `ingest:${chosen.source}`,
        modelId: chosen.modelId,
        summary: chosen.quotaSummary,
        userStatus: chosen.userStatus,
        summaryVersion: chosen.summaryVersion,
        mirrorOnly: chosen.mirrorOnly
      };
    }

    const single = appMatches || cliMatches;
    if (single) {
      return {
        sourceKey: `ingest:${single.source}`,
        modelId: single.modelId,
        summary: single.quotaSummary,
        userStatus: single.userStatus,
        summaryVersion: single.summaryVersion,
        mirrorOnly: single.mirrorOnly
      };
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

  private findCalibrationEntry(
    account: string
  ): { key: string; record: PersistedCalibrationRecord } | undefined {
    const exact = this.calibrations.get(account);
    if (exact) return { key: account, record: exact };
    const lower = account.trim().toLowerCase();
    for (const [key, record] of this.calibrations.entries()) {
      if (key.toLowerCase() === lower) return { key, record };
    }
    return undefined;
  }

  private findCalibrationRecord(account: string): PersistedCalibrationRecord | undefined {
    return this.findCalibrationEntry(account)?.record;
  }

  private findBaselineEntry(
    account: string
  ): { key: string; base: QuotaObservationPoint } | undefined {
    const exact = this.baselines.get(account);
    if (exact) return { key: account, base: exact };
    const lower = account.trim().toLowerCase();
    for (const [key, base] of this.baselines.entries()) {
      if (key.toLowerCase() === lower) return { key, base };
    }
    return undefined;
  }

  public getCalibrationRecord(account: string): PersistedCalibrationRecord | undefined {
    if (this.readOnlyStorage) {
      this.refreshCalibrationsFromDiskIfChanged();
    }
    return this.findCalibrationRecord(account);
  }

  private sanitizeCalibrationRecord(
    rec: Partial<PersistedCalibrationRecord>
  ): { record: PersistedCalibrationRecord; dirty: boolean } {
    let dirty = false;
    let fiveHourCost = isPositiveFinite(rec.fiveHourCost) ? rec.fiveHourCost : undefined;
    let sevenDayCost = isPositiveFinite(rec.sevenDayCost) ? rec.sevenDayCost : undefined;
    let fiveHourTokens = isPositiveFinite(rec.fiveHourTokens) ? rec.fiveHourTokens : undefined;
    let sevenDayTokens = isPositiveFinite(rec.sevenDayTokens) ? rec.sevenDayTokens : undefined;

    if (rec.fiveHourCost !== undefined && fiveHourCost === undefined) dirty = true;
    if (rec.sevenDayCost !== undefined && sevenDayCost === undefined) dirty = true;
    if (rec.fiveHourTokens !== undefined && fiveHourTokens === undefined) dirty = true;
    if (rec.sevenDayTokens !== undefined && sevenDayTokens === undefined) dirty = true;

    let cleanedHistory: CalibrationSnapshot[] | undefined;
    if (Array.isArray(rec.history)) {
      const filtered = rec.history.filter(isSnapshotValid);
      cleanedHistory = normalizeDailyHistory(filtered);
      if (cleanedHistory.length !== rec.history.length) {
        dirty = true;
      }
    }

    const cleanedTransitions = Array.isArray(rec.recentTransitions)
      ? rec.recentTransitions.filter((t) => {
          if (
            !t ||
            typeof t !== 'object' ||
            !isPositiveFinite(t.deltaFraction) ||
            !isPositiveFinite(t.deltaTokens) ||
            !isPositiveFinite(t.measuredCapacityTokens) ||
            (t.measuredCapacityCost !== undefined && !isPositiveFinite(t.measuredCapacityCost))
          ) {
            return false;
          }
          const minDq =
            t.windowType === '5h' ? TRANSITION_MIN_DELTA_Q_5H : TRANSITION_MIN_DELTA_Q_WEEKLY;
          return t.deltaFraction >= minDq;
        })
      : undefined;
    if (
      Array.isArray(rec.recentTransitions) &&
      cleanedTransitions &&
      cleanedTransitions.length !== rec.recentTransitions.length
    ) {
      dirty = true;
    }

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

    if (cleanedCycles && cleanedCycles.length > 0 && cleanedTransitions && cleanedTransitions.length >= 3) {
      const prunedCycles = cleanedCycles.filter((c) => {
        const cGroup = normalizeQuotaGroupKey(c.groupName);
        const sameWindowTrans = cleanedTransitions.filter(
          (t) =>
            t.windowType === c.windowType &&
            (!t.groupName || cGroup === 'default' || normalizeQuotaGroupKey(t.groupName) === cGroup)
        );
        if (sameWindowTrans.length < 3) return true;
        const costSamples: WeightedCapacitySample[] = [];
        for (const t of sameWindowTrans.slice(-TRANSITION_AGGREGATION_COUNT)) {
          if (isPositiveFinite(t.deltaCost)) {
            costSamples.push({
              weight: t.deltaFraction,
              numerator: t.deltaCost,
              ratio: t.deltaCost / t.deltaFraction
            });
          }
        }
        const transCostMedian = computeWeightedMedianRatio(costSamples);
        if (transCostMedian && isPositiveFinite(c.usedCost)) {
          const cycleCostRatio = c.usedCost / c.usedFraction;
          if (
            cycleCostRatio > transCostMedian * CYCLE_CROSS_CHECK_FACTOR ||
            cycleCostRatio < transCostMedian / CYCLE_CROSS_CHECK_FACTOR
          ) {
            return false;
          }
        }
        return true;
      });
      if (prunedCycles.length !== cleanedCycles.length) {
        cleanedCycles = prunedCycles;
        dirty = true;
      }
    }

    if (
      Array.isArray(rec.recentCycles) &&
      cleanedCycles &&
      cleanedCycles.length !== rec.recentCycles.length
    ) {
      dirty = true;
    }

    const referenceNowMs =
      typeof rec.lastUpdated === 'number' && rec.lastUpdated > 0 ? rec.lastUpdated : Date.now();

    let cleanedByGroup: Record<string, GroupCalibrationRecord> | undefined;
    if (rec.byGroup && typeof rec.byGroup === 'object') {
      cleanedByGroup = {};
      for (const [gKey, gVal] of Object.entries(rec.byGroup)) {
        if (!gVal || typeof gVal !== 'object') continue;
        let g5hCost = isPositiveFinite(gVal.fiveHourCost) ? gVal.fiveHourCost : undefined;
        let g7dCost = isPositiveFinite(gVal.sevenDayCost) ? gVal.sevenDayCost : undefined;
        let g5hTok = isPositiveFinite(gVal.fiveHourTokens) ? gVal.fiveHourTokens : undefined;
        let g7dTok = isPositiveFinite(gVal.sevenDayTokens) ? gVal.sevenDayTokens : undefined;
        if (gVal.fiveHourCost !== undefined && g5hCost === undefined) dirty = true;
        if (gVal.sevenDayCost !== undefined && g7dCost === undefined) dirty = true;
        if (gVal.fiveHourTokens !== undefined && g5hTok === undefined) dirty = true;
        if (gVal.sevenDayTokens !== undefined && g7dTok === undefined) dirty = true;

        const allowUntagged =
          !rec.activeGroupId || normalizeQuotaGroupKey(rec.activeGroupId) === gKey;
        const groupNowMs =
          typeof gVal.lastUpdated === 'number' && gVal.lastUpdated > 0
            ? gVal.lastUpdated
            : referenceNowMs;
        const agg5h = aggregateStableWindowCapacity({
          cycles: cleanedCycles,
          transitions: cleanedTransitions,
          windowType: '5h',
          groupName: gKey,
          allowUntaggedGroup: allowUntagged,
          nowMs: groupNowMs
        });
        if (agg5h.insufficientEvidence) {
          if (g5hTok !== undefined || g5hCost !== undefined) dirty = true;
          g5hTok = undefined;
          g5hCost = undefined;
        } else {
          if (isPositiveFinite(agg5h.tokens) && agg5h.tokens !== g5hTok) {
            g5hTok = agg5h.tokens;
            dirty = true;
          }
          if (isPositiveFinite(agg5h.cost) && agg5h.cost !== g5hCost) {
            g5hCost = agg5h.cost;
            dirty = true;
          }
        }

        const agg7d = aggregateStableWindowCapacity({
          cycles: cleanedCycles,
          transitions: cleanedTransitions,
          windowType: 'weekly',
          groupName: gKey,
          allowUntaggedGroup: allowUntagged,
          nowMs: groupNowMs
        });
        if (agg7d.insufficientEvidence) {
          if (g7dTok !== undefined || g7dCost !== undefined) dirty = true;
          g7dTok = undefined;
          g7dCost = undefined;
        } else {
          if (isPositiveFinite(agg7d.tokens) && agg7d.tokens !== g7dTok) {
            g7dTok = agg7d.tokens;
            dirty = true;
          }
          if (isPositiveFinite(agg7d.cost) && agg7d.cost !== g7dCost) {
            g7dCost = agg7d.cost;
            dirty = true;
          }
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

    const activeKey = typeof rec.activeGroupId === 'string' ? normalizeQuotaGroupKey(rec.activeGroupId) : undefined;
    const activeGroupCleaned = activeKey && cleanedByGroup ? cleanedByGroup[activeKey] : undefined;
    if (activeGroupCleaned) {
      if (activeGroupCleaned.fiveHourTokens !== fiveHourTokens) {
        fiveHourTokens = activeGroupCleaned.fiveHourTokens;
        dirty = true;
      }
      if (activeGroupCleaned.sevenDayTokens !== sevenDayTokens) {
        sevenDayTokens = activeGroupCleaned.sevenDayTokens;
        dirty = true;
      }
      if (activeGroupCleaned.fiveHourCost !== fiveHourCost) {
        fiveHourCost = activeGroupCleaned.fiveHourCost;
        dirty = true;
      }
      if (activeGroupCleaned.sevenDayCost !== sevenDayCost) {
        sevenDayCost = activeGroupCleaned.sevenDayCost;
        dirty = true;
      }
    } else if (!cleanedByGroup) {
      const agg5h = aggregateStableWindowCapacity({
        cycles: cleanedCycles,
        transitions: cleanedTransitions,
        windowType: '5h',
        groupName: typeof rec.activeGroupId === 'string' ? rec.activeGroupId : undefined,
        allowUntaggedGroup: true,
        nowMs: referenceNowMs
      });
      if (agg5h.insufficientEvidence) {
        if (fiveHourTokens !== undefined || fiveHourCost !== undefined) dirty = true;
        fiveHourTokens = undefined;
        fiveHourCost = undefined;
      } else {
        if (isPositiveFinite(agg5h.tokens) && agg5h.tokens !== fiveHourTokens) {
          fiveHourTokens = agg5h.tokens;
          dirty = true;
        }
        if (isPositiveFinite(agg5h.cost) && agg5h.cost !== fiveHourCost) {
          fiveHourCost = agg5h.cost;
          dirty = true;
        }
      }
      const agg7d = aggregateStableWindowCapacity({
        cycles: cleanedCycles,
        transitions: cleanedTransitions,
        windowType: 'weekly',
        groupName: typeof rec.activeGroupId === 'string' ? rec.activeGroupId : undefined,
        allowUntaggedGroup: true,
        nowMs: referenceNowMs
      });
      if (agg7d.insufficientEvidence) {
        if (sevenDayTokens !== undefined || sevenDayCost !== undefined) dirty = true;
        sevenDayTokens = undefined;
        sevenDayCost = undefined;
      } else {
        if (isPositiveFinite(agg7d.tokens) && agg7d.tokens !== sevenDayTokens) {
          sevenDayTokens = agg7d.tokens;
          dirty = true;
        }
        if (isPositiveFinite(agg7d.cost) && agg7d.cost !== sevenDayCost) {
          sevenDayCost = agg7d.cost;
          dirty = true;
        }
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
        recentTransitions: cleanedTransitions,
        recentCycles: cleanedCycles
      },
      dirty
    };
  }

  private refreshCalibrationsFromDiskIfChanged(force = false): void {
    if (!this.calibrationFilePath) return;
    const now = Date.now();
    if (!force && now - this.lastDiskRefreshCheckMs < 1000) return;
    this.lastDiskRefreshCheckMs = now;
    try {
      if (!fs.existsSync(this.calibrationFilePath)) return;
      const st = fs.statSync(this.calibrationFilePath);
      if (!force && st.mtimeMs === this.calibrationDiskMtimeMs) return;
      this.calibrationDiskMtimeMs = st.mtimeMs;
      const raw = fs.readFileSync(this.calibrationFilePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return;
      this.calibrations.clear();
      for (const [acc, rec] of Object.entries(parsed)) {
        if (rec && typeof rec === 'object') {
          const sanitized = this.sanitizeCalibrationRecord(rec as Partial<PersistedCalibrationRecord>);
          this.calibrations.set(acc, sanitized.record);
        }
      }
    } catch {}
  }

  private loadCalibrations(): void {
    if (!this.calibrationFilePath) return;
    try {
      if (fs.existsSync(this.calibrationFilePath)) {
        const st = fs.statSync(this.calibrationFilePath);
        this.calibrationDiskMtimeMs = st.mtimeMs;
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
          if (dirty && !this.readOnlyStorage) {
            this.saveCalibrations();
          }
        }
      }
    } catch (err) {
      console.warn('[QuotaTracker] Failed to load quota_calibration.json:', err);
    }
  }

  private saveCalibrations(): void {
    if (this.readOnlyStorage || !this.calibrationFilePath || !this.storageDir) return;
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
    try {
      if (fs.existsSync(this.baselinesFilePath)) {
        const raw = fs.readFileSync(this.baselinesFilePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          for (const [acc, base] of Object.entries(parsed)) {
            if (base && typeof base === 'object') {
              const b = base as Partial<QuotaObservationPoint>;
              if (typeof b.base5hTokens === 'number' && typeof b.baseWeeklyTokens === 'number') {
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
                this.baselines.set(acc, {
                  timestamp: typeof b.timestamp === 'number' ? b.timestamp : Date.now(),
                  base5hTokens: b.base5hTokens,
                  baseWeeklyTokens: b.baseWeeklyTokens,
                  base5hCost: typeof b.base5hCost === 'number' ? b.base5hCost : undefined,
                  baseWeeklyCost: typeof b.baseWeeklyCost === 'number' ? b.baseWeeklyCost : undefined,
                  frac5h: typeof b.frac5h === 'number' ? b.frac5h : undefined,
                  fracWeekly: typeof b.fracWeekly === 'number' ? b.fracWeekly : undefined,
                  activeGroupId: typeof b.activeGroupId === 'string' ? b.activeGroupId : undefined,
                  ts5h: typeof b.ts5h === 'number' ? b.ts5h : undefined,
                  tsWeekly: typeof b.tsWeekly === 'number' ? b.tsWeekly : undefined,
                  pending5hSince: typeof b.pending5hSince === 'number' ? b.pending5hSince : undefined,
                  pendingWeeklySince: typeof b.pendingWeeklySince === 'number' ? b.pendingWeeklySince : undefined,
                  resetTime5h: typeof b.resetTime5h === 'string' ? b.resetTime5h : undefined,
                  resetTimeWeekly: typeof b.resetTimeWeekly === 'string' ? b.resetTimeWeekly : undefined,
                  externalDrain5h: typeof b.externalDrain5h === 'boolean' ? b.externalDrain5h : undefined,
                  externalDrainWeekly: typeof b.externalDrainWeekly === 'boolean' ? b.externalDrainWeekly : undefined,
                  cycleAnchor5hFrac: typeof b.cycleAnchor5hFrac === 'number' ? b.cycleAnchor5hFrac : undefined,
                  cycleAnchor5hTokens: typeof b.cycleAnchor5hTokens === 'number' ? b.cycleAnchor5hTokens : undefined,
                  cycleAnchor5hCost: typeof b.cycleAnchor5hCost === 'number' ? b.cycleAnchor5hCost : undefined,
                  cycleModel5h: typeof b.cycleModel5h === 'string' ? b.cycleModel5h : undefined,
                  cycleAnchorWeeklyFrac: typeof b.cycleAnchorWeeklyFrac === 'number' ? b.cycleAnchorWeeklyFrac : undefined,
                  cycleAnchorWeeklyTokens: typeof b.cycleAnchorWeeklyTokens === 'number' ? b.cycleAnchorWeeklyTokens : undefined,
                  cycleAnchorWeeklyCost: typeof b.cycleAnchorWeeklyCost === 'number' ? b.cycleAnchorWeeklyCost : undefined,
                  cycleModelWeekly: typeof b.cycleModelWeekly === 'string' ? b.cycleModelWeekly : undefined,
                  ...(parsedByGroup ? { byGroup: parsedByGroup } : {}),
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
    if (this.readOnlyStorage || !this.baselinesFilePath || !this.storageDir) return;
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

  public hasPendingDrain(account?: string): boolean {
    if (account) {
      const base = this.findBaselineEntry(account)?.base;
      return Boolean(base && (base.pending5hSince !== undefined || base.pendingWeeklySince !== undefined));
    }
    for (const base of this.baselines.values()) {
      if (base.pending5hSince !== undefined || base.pendingWeeklySince !== undefined) {
        return true;
      }
    }
    return false;
  }

  private upsertCycleObservation(params: {
    record: PersistedCalibrationRecord;
    windowType: '5h' | 'weekly';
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
    const {
      record,
      windowType,
      groupName,
      resetTime,
      timestamp,
      anchorFraction,
      currFraction,
      usedFraction,
      usedTokens,
      usedCost,
      modelFamily
    } = params;
    if (!(usedFraction >= CYCLE_MIN_USED_FRACTION) || !(usedTokens > 0)) {
      return false;
    }

    const groupKey = normalizeQuotaGroupKey(groupName);
    const resetMs = Date.parse(resetTime);
    const cycleKey = `${groupKey}:${windowType}:${resetTime}`;
    if (!record.recentCycles) record.recentCycles = [];

    const existingIdx = record.recentCycles.findIndex((c) => {
      if (c.windowType !== windowType) return false;
      if (normalizeQuotaGroupKey(c.groupName) !== groupKey) return false;
      if (c.resetTime === resetTime) return true;
      const existingResetMs = Date.parse(c.resetTime);
      return (
        Number.isFinite(resetMs) &&
        Number.isFinite(existingResetMs) &&
        Math.abs(resetMs - existingResetMs) <= CYCLE_RESET_MATCH_TOLERANCE_MS
      );
    });

    const measuredCapacityTokens = Math.round(usedTokens / usedFraction);
    let measuredCapacityCost: number | undefined;
    if (isPositiveFinite(usedCost)) {
      measuredCapacityCost = Math.round((usedCost / usedFraction) * 100) / 100;
    }

    const entry: QuotaCycleObservation = {
      cycleKey: existingIdx >= 0 ? record.recentCycles[existingIdx].cycleKey : cycleKey,
      windowType,
      ...(groupName ? { groupName } : {}),
      resetTime: existingIdx >= 0 ? record.recentCycles[existingIdx].resetTime : resetTime,
      timestamp,
      anchorFraction,
      currFraction,
      usedFraction,
      usedTokens,
      ...(isPositiveFinite(usedCost) ? { usedCost } : {}),
      measuredCapacityTokens,
      ...(measuredCapacityCost !== undefined ? { measuredCapacityCost } : {}),
      ...(modelFamily ? { modelFamily } : {})
    };

    if (existingIdx >= 0) {
      record.recentCycles[existingIdx] = entry;
    } else {
      record.recentCycles.push(entry);
      if (record.recentCycles.length > 24) {
        record.recentCycles = record.recentCycles.slice(-24);
      }
    }
    return true;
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
    pendingSince?: number;
    prevResetTime?: string;
    currResetTime?: string;
    cycleAnchorFrac?: number;
    cycleAnchorTokens?: number;
    cycleAnchorCost?: number;
    cycleModelFamily?: string;
    modelFamily?: string;
    groupName?: string;
    dateKey: string;
    planDetails?: AccountPlanDetails;
    nowMs: number;
  }): {
    updated: boolean;
    baselineDirty: boolean;
    nextFrac: number;
    nextTokens: number;
    nextCost?: number;
    nextTs?: number;
    nextPendingSince?: number;
    nextResetTime?: string;
    nextCycleAnchorFrac?: number;
    nextCycleAnchorTokens?: number;
    nextCycleAnchorCost?: number;
    nextCycleModelFamily?: string;
    externalDrainConfirmed?: boolean;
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
      pendingSince,
      prevResetTime,
      currResetTime,
      cycleAnchorFrac,
      cycleAnchorTokens,
      cycleAnchorCost,
      cycleModelFamily,
      modelFamily,
      groupName,
      dateKey,
      planDetails,
      nowMs
    } = params;

    const prevResetMs = prevResetTime ? Date.parse(prevResetTime) : NaN;
    const currResetMs = currResetTime ? Date.parse(currResetTime) : NaN;
    const resetRolledOver =
      Number.isFinite(prevResetMs) &&
      Number.isFinite(currResetMs) &&
      currResetMs - prevResetMs > CYCLE_ROLLOVER_MIN_SHIFT_MS;

    if (currFrac > baseFrac + 0.0005 || resetRolledOver) {
      let clearedPreviousBucket = false;
      if (windowType === '5h') {
        if (groupRec.fiveHourTokens !== undefined || groupRec.fiveHourCost !== undefined) {
          groupRec.fiveHourTokens = undefined;
          groupRec.fiveHourCost = undefined;
          groupRec.lastUpdated = nowMs;
          clearedPreviousBucket = true;
        }
      } else if (groupRec.sevenDayTokens !== undefined || groupRec.sevenDayCost !== undefined) {
        groupRec.sevenDayTokens = undefined;
        groupRec.sevenDayCost = undefined;
        groupRec.lastUpdated = nowMs;
        clearedPreviousBucket = true;
      }
      return {
        updated: clearedPreviousBucket,
        baselineDirty: true,
        nextFrac: currFrac,
        nextTokens: currTokens,
        nextCost: currCost,
        nextTs: nowMs,
        nextPendingSince: undefined,
        nextResetTime: currResetTime,
        nextCycleAnchorFrac: currFrac,
        nextCycleAnchorTokens: currTokens,
        nextCycleAnchorCost: currCost,
        nextCycleModelFamily: modelFamily,
        externalDrainConfirmed: false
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
        nextCost: currCost,
        nextTs: nowMs,
        nextPendingSince: undefined,
        nextResetTime: currResetTime || prevResetTime,
        nextCycleAnchorFrac: currFrac,
        nextCycleAnchorTokens: currTokens,
        nextCycleAnchorCost: currCost,
        nextCycleModelFamily: modelFamily
      };
    }

    const minDeltaQ = windowType === '5h' ? TRANSITION_MIN_DELTA_Q_5H : TRANSITION_MIN_DELTA_Q_WEEKLY;
    const minDeltaTokens = windowType === '5h' ? 80_000 : 150_000;
    const minDeltaCost = windowType === '5h' ? 0.15 : 0.25;

    // Hold baseline steady during short async DB flush lag instead of discarding deltaQ;
    // only reset as external/cross-device drain after externalDrainGraceMs elapses without matching local usage.
    const isSuspectedExternalOrLag =
      (deltaQ >= 0.005 && deltaTokens < 10_000 && (deltaCost === undefined || deltaCost < 0.02)) ||
      (deltaQ >= minDeltaQ &&
        deltaTokens < minDeltaTokens &&
        (deltaCost === undefined || deltaCost < minDeltaCost));

    if (isSuspectedExternalOrLag) {
      if (pendingSince === undefined) {
        return {
          updated: false,
          baselineDirty: true,
          nextFrac: baseFrac,
          nextTokens: baseTokens,
          nextCost: baseCost,
          nextPendingSince: nowMs,
          nextResetTime: currResetTime || prevResetTime,
          nextCycleAnchorFrac: cycleAnchorFrac,
          nextCycleAnchorTokens: cycleAnchorTokens,
          nextCycleAnchorCost: cycleAnchorCost,
          nextCycleModelFamily: cycleModelFamily
        };
      }
      if (nowMs - pendingSince < this.externalDrainGraceMs) {
        return {
          updated: false,
          baselineDirty: false,
          nextFrac: baseFrac,
          nextTokens: baseTokens,
          nextCost: baseCost,
          nextPendingSince: pendingSince,
          nextResetTime: currResetTime || prevResetTime,
          nextCycleAnchorFrac: cycleAnchorFrac,
          nextCycleAnchorTokens: cycleAnchorTokens,
          nextCycleAnchorCost: cycleAnchorCost,
          nextCycleModelFamily: cycleModelFamily
        };
      }
      return {
        updated: false,
        baselineDirty: true,
        nextFrac: currFrac,
        nextTokens: currTokens,
        nextCost: currCost,
        nextTs: nowMs,
        nextPendingSince: undefined,
        nextResetTime: currResetTime || prevResetTime,
        nextCycleAnchorFrac: currFrac,
        nextCycleAnchorTokens: currTokens,
        nextCycleAnchorCost: currCost,
        nextCycleModelFamily: modelFamily,
        externalDrainConfirmed: true
      };
    }

    const nextPendingSince =
      deltaTokens >= 10_000 || (typeof deltaCost === 'number' && deltaCost >= 0.02)
        ? undefined
        : pendingSince;

    const isTransitionTriggered =
      deltaQ >= minDeltaQ &&
      (deltaTokens >= minDeltaTokens || (typeof deltaCost === 'number' && deltaCost >= minDeltaCost));

    const effectiveCycleAnchorFrac = cycleAnchorFrac ?? baseFrac;
    const effectiveCycleAnchorTokens = cycleAnchorTokens ?? baseTokens;
    const effectiveCycleAnchorCost = cycleAnchorCost ?? baseCost;
    const cycleUsedQ = effectiveCycleAnchorFrac - currFrac;
    const cycleUsedTokens = currTokens - effectiveCycleAnchorTokens;
    const cycleUsedCost =
      typeof currCost === 'number' && typeof effectiveCycleAnchorCost === 'number'
        ? currCost - effectiveCycleAnchorCost
        : undefined;

    const effectiveCycleModelFamily =
      cycleModelFamily && modelFamily && cycleModelFamily !== modelFamily
        ? 'mixed'
        : cycleModelFamily || modelFamily;

    const hasWindowProgress = deltaQ > 1e-6;

    const canUpdateCycle =
      Boolean(currResetTime) &&
      hasWindowProgress &&
      cycleUsedQ >= CYCLE_MIN_USED_FRACTION &&
      cycleUsedTokens >= minDeltaTokens;

    if (!isTransitionTriggered && !canUpdateCycle) {
      return {
        updated: false,
        baselineDirty: nextPendingSince !== pendingSince || Boolean(currResetTime && !prevResetTime),
        nextFrac: baseFrac,
        nextTokens: baseTokens,
        nextCost: baseCost,
        nextPendingSince,
        nextResetTime: currResetTime || prevResetTime,
        nextCycleAnchorFrac: effectiveCycleAnchorFrac,
        nextCycleAnchorTokens: effectiveCycleAnchorTokens,
        nextCycleAnchorCost: effectiveCycleAnchorCost,
        nextCycleModelFamily: effectiveCycleModelFamily
      };
    }

    let measuredTokens: number | undefined;
    let measuredCost: number | undefined;
    if (isTransitionTriggered) {
      measuredTokens = Math.round(deltaTokens / deltaQ);
      if (typeof deltaCost === 'number' && deltaCost > 0) {
        measuredCost = Math.round((deltaCost / deltaQ) * 100) / 100;
      } else if (deltaTokens > 0) {
        const fallbackCost = (deltaTokens * FALLBACK_COST_PER_M_TOKENS) / 1_000_000;
        measuredCost = Math.round((fallbackCost / deltaQ) * 100) / 100;
      }

      if (isPositiveFinite(measuredTokens)) {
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
          ...(groupName ? { groupName } : {}),
          ...(modelFamily ? { modelFamily } : {}),
          ...(currResetTime ? { resetTime: currResetTime } : {})
        });
        if (record.recentTransitions.length > 30) {
          record.recentTransitions = record.recentTransitions.slice(-30);
        }
      }
    }

    let cycleUpdated = false;
    if (canUpdateCycle && currResetTime) {
      cycleUpdated = this.upsertCycleObservation({
        record,
        windowType,
        groupName,
        resetTime: currResetTime,
        timestamp: nowMs,
        anchorFraction: effectiveCycleAnchorFrac,
        currFraction: currFrac,
        usedFraction: cycleUsedQ,
        usedTokens: cycleUsedTokens,
        usedCost: cycleUsedCost,
        modelFamily: effectiveCycleModelFamily
      });
    }

    if (!isTransitionTriggered && !cycleUpdated) {
      return {
        updated: false,
        baselineDirty: nextPendingSince !== pendingSince,
        nextFrac: baseFrac,
        nextTokens: baseTokens,
        nextCost: baseCost,
        nextPendingSince,
        nextResetTime: currResetTime || prevResetTime,
        nextCycleAnchorFrac: effectiveCycleAnchorFrac,
        nextCycleAnchorTokens: effectiveCycleAnchorTokens,
        nextCycleAnchorCost: effectiveCycleAnchorCost,
        nextCycleModelFamily: effectiveCycleModelFamily
      };
    }

    const allowUntaggedGroup =
      !groupName ||
      !record.activeGroupId ||
      normalizeQuotaGroupKey(record.activeGroupId) === normalizeQuotaGroupKey(groupName);

    const aggregated = aggregateStableWindowCapacity({
      cycles: record.recentCycles,
      transitions: record.recentTransitions,
      windowType,
      groupName,
      allowUntaggedGroup,
      preferredModelFamily: modelFamily,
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
    if (windowType === '5h') {
      if (aggregated.insufficientEvidence) {
        groupRec.fiveHourTokens = undefined;
        groupRec.fiveHourCost = undefined;
      } else {
        if (isPositiveFinite(finalTokens)) {
          groupRec.fiveHourTokens = finalTokens;
        }
        if (isPositiveFinite(finalCost)) {
          groupRec.fiveHourCost = finalCost;
        }
      }
      if (isTransitionTriggered) {
        groupRec.sampleCount5h++;
      }
      this.upsertDailyHistory(record, {
        timestamp: nowMs,
        dateKey,
        fiveHourCost: finalCost,
        fiveHourTokens: finalTokens,
        userTier: planDetails?.userTierName || planDetails?.userTierId,
        planName: planDetails?.planName,
        deltaCost: isTransitionTriggered ? deltaCost || 0 : 0,
        deltaTokens: isTransitionTriggered ? deltaTokens : 0,
        ...(isTransitionTriggered ? { deltaQ5h: deltaQ } : {}),
        groupName
      });
    } else {
      if (aggregated.insufficientEvidence) {
        groupRec.sevenDayTokens = undefined;
        groupRec.sevenDayCost = undefined;
      } else {
        if (isPositiveFinite(finalTokens)) {
          groupRec.sevenDayTokens = finalTokens;
        }
        if (isPositiveFinite(finalCost)) {
          groupRec.sevenDayCost = finalCost;
        }
      }
      if (isTransitionTriggered) {
        groupRec.sampleCountWeekly++;
      }
      this.upsertDailyHistory(record, {
        timestamp: nowMs,
        dateKey,
        sevenDayCost: finalCost,
        sevenDayTokens: finalTokens,
        userTier: planDetails?.userTierName || planDetails?.userTierId,
        planName: planDetails?.planName,
        deltaCost: isTransitionTriggered ? deltaCost || 0 : 0,
        deltaTokens: isTransitionTriggered ? deltaTokens : 0,
        ...(isTransitionTriggered ? { deltaQWeekly: deltaQ } : {}),
        groupName
      });
    }

    return {
      updated: true,
      baselineDirty: true,
      nextFrac: isTransitionTriggered ? currFrac : baseFrac,
      nextTokens: isTransitionTriggered ? currTokens : baseTokens,
      nextCost: isTransitionTriggered ? currCost : baseCost,
      nextTs: nowMs,
      nextPendingSince: undefined,
      nextResetTime: currResetTime || prevResetTime,
      nextCycleAnchorFrac: effectiveCycleAnchorFrac,
      nextCycleAnchorTokens: effectiveCycleAnchorTokens,
      nextCycleAnchorCost: effectiveCycleAnchorCost,
      nextCycleModelFamily: effectiveCycleModelFamily
    };
  }

  private enforceWindowPhysicalLowerBound(params: {
    windowType: '5h' | 'weekly';
    record: PersistedCalibrationRecord;
    groupRec: GroupCalibrationRecord;
    usedTokens: number;
    usedCost?: number;
    remainingFraction?: number;
    resetTime?: string;
    groupName?: string;
    modelFamily?: string;
  }): boolean {
    const {
      windowType,
      record,
      groupRec,
      usedTokens,
      usedCost,
      remainingFraction,
      resetTime,
      groupName,
      modelFamily
    } = params;
    const is5h = windowType === '5h';

    const currCapTokens = is5h ? groupRec.fiveHourTokens : groupRec.sevenDayTokens;
    const currCapCost = is5h ? groupRec.fiveHourCost : groupRec.sevenDayCost;

    // Only extrapolate physical lower bound (used / (1 - frac)) when resetTime aligns the window start
    // AND at least 50% of the bucket is consumed so unaligned or small-fraction noise cannot amplify 6x+.
    const canExtrapolate =
      Boolean(resetTime) &&
      typeof remainingFraction === 'number' &&
      remainingFraction >= 0 &&
      remainingFraction <= PHYSICAL_EXTRAPOLATION_MAX_REMAINING_FRAC;
    const usedFrac = canExtrapolate ? 1 - remainingFraction : 1;

    const extrapolatedTokens = isPositiveFinite(usedTokens)
      ? Math.round(usedTokens / usedFrac)
      : undefined;
    const extrapolatedCost = isPositiveFinite(usedCost)
      ? Math.round((usedCost / usedFrac) * 100) / 100
      : undefined;

    const tokensExceeded =
      isPositiveFinite(extrapolatedTokens) &&
      isPositiveFinite(currCapTokens) &&
      currCapTokens < extrapolatedTokens;

    const costExceeded =
      isPositiveFinite(extrapolatedCost) &&
      isPositiveFinite(currCapCost) &&
      currCapCost < extrapolatedCost;

    if (!tokensExceeded && !costExceeded) {
      return false;
    }

    let changed = false;

    if (isPositiveFinite(extrapolatedTokens) && isPositiveFinite(currCapTokens) && extrapolatedTokens > currCapTokens) {
      if (is5h) groupRec.fiveHourTokens = extrapolatedTokens;
      else groupRec.sevenDayTokens = extrapolatedTokens;
      changed = true;
    }

    if (isPositiveFinite(extrapolatedCost) && isPositiveFinite(currCapCost) && extrapolatedCost > currCapCost) {
      if (is5h) groupRec.fiveHourCost = extrapolatedCost;
      else groupRec.sevenDayCost = extrapolatedCost;
      changed = true;
    }

    // Keep recentCycles aligned with the raised physical lower bound so subsequent
    // aggregateStableWindowCapacity calls do not revert it when the next window starts.
    if (
      changed &&
      resetTime &&
      typeof remainingFraction === 'number' &&
      usedFrac >= CYCLE_MIN_USED_FRACTION &&
      isPositiveFinite(usedTokens)
    ) {
      const groupKey = normalizeQuotaGroupKey(groupName);
      const resetMs = Date.parse(resetTime);
      const existingCycle = record.recentCycles?.find((c) => {
        if (c.windowType !== windowType) return false;
        if (normalizeQuotaGroupKey(c.groupName) !== groupKey) return false;
        if (c.resetTime === resetTime) return true;
        const existingResetMs = Date.parse(c.resetTime);
        return (
          Number.isFinite(resetMs) &&
          Number.isFinite(existingResetMs) &&
          Math.abs(resetMs - existingResetMs) <= CYCLE_RESET_MATCH_TOLERANCE_MS
        );
      });
      const existingCapCost = existingCycle?.measuredCapacityCost ?? 0;
      const existingCapTokens = existingCycle?.measuredCapacityTokens ?? 0;
      if (
        (extrapolatedTokens && extrapolatedTokens > existingCapTokens) ||
        (extrapolatedCost && extrapolatedCost > existingCapCost)
      ) {
        this.upsertCycleObservation({
          record,
          windowType,
          groupName,
          resetTime,
          timestamp: Date.now(),
          anchorFraction: 1,
          currFraction: remainingFraction,
          usedFraction: usedFrac,
          usedTokens,
          usedCost,
          modelFamily
        });
      }
    }

    return changed;
  }

  /**
   * Cycle-Anchored & Differential Calibration Algorithm
   * Combines cycle-level integral observations (anchored per reset window) with async-lag-tolerant
   * incremental differentials and weighted-median outlier filtering without artificial upper bounds.
   */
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
    const resetTime5h = options?.resetTime5h;
    const resetTimeWeekly = options?.resetTimeWeekly;

    const baseEntry = this.findBaselineEntry(account);
    const baselineKey = baseEntry?.key ?? account;
    const base = baseEntry?.base;
    if (!base) {
      this.baselines.set(baselineKey, {
        timestamp: nowMs,
        accountTokens: currentAccountTokens,
        base5hTokens: currentAccountTokens,
        baseWeeklyTokens: currentAccountTokens,
        base5hCost: currentAccountCost,
        baseWeeklyCost: currentAccountCost,
        frac5h,
        fracWeekly,
        activeGroupId,
        ts5h: nowMs,
        tsWeekly: nowMs,
        resetTime5h,
        resetTimeWeekly,
        cycleAnchor5hFrac: frac5h,
        cycleAnchor5hTokens: currentAccountTokens,
        cycleAnchor5hCost: currentAccountCost,
        cycleModel5h: modelFamily,
        cycleAnchorWeeklyFrac: fracWeekly,
        cycleAnchorWeeklyTokens: currentAccountTokens,
        cycleAnchorWeeklyCost: currentAccountCost,
        cycleModelWeekly: modelFamily
      });
      this.saveBaselines();
      return;
    }

    let baselineDirty = false;

    // Preserve per-group baseline and cycle anchors when switching between quota groups
    if (activeGroupId && base.activeGroupId && activeGroupId !== base.activeGroupId) {
      if (!base.byGroup) base.byGroup = {};
      base.byGroup[normalizeQuotaGroupKey(base.activeGroupId)] = {
        base5hTokens: base.base5hTokens,
        baseWeeklyTokens: base.baseWeeklyTokens,
        base5hCost: base.base5hCost,
        baseWeeklyCost: base.baseWeeklyCost,
        frac5h: base.frac5h,
        fracWeekly: base.fracWeekly,
        ts5h: base.ts5h,
        tsWeekly: base.tsWeekly,
        resetTime5h: base.resetTime5h,
        resetTimeWeekly: base.resetTimeWeekly,
        cycleAnchor5hFrac: base.cycleAnchor5hFrac,
        cycleAnchor5hTokens: base.cycleAnchor5hTokens,
        cycleAnchor5hCost: base.cycleAnchor5hCost,
        cycleModel5h: base.cycleModel5h,
        cycleAnchorWeeklyFrac: base.cycleAnchorWeeklyFrac,
        cycleAnchorWeeklyTokens: base.cycleAnchorWeeklyTokens,
        cycleAnchorWeeklyCost: base.cycleAnchorWeeklyCost,
        cycleModelWeekly: base.cycleModelWeekly
      };

      const nextGroupKey = normalizeQuotaGroupKey(activeGroupId);
      const savedGroup = base.byGroup[nextGroupKey];
      base.timestamp = nowMs;
      base.activeGroupId = activeGroupId;
      base.pending5hSince = undefined;
      base.pendingWeeklySince = undefined;
      base.externalDrain5h = false;
      base.externalDrainWeekly = false;

      if (savedGroup) {
        base.base5hTokens = savedGroup.base5hTokens;
        base.baseWeeklyTokens = savedGroup.baseWeeklyTokens;
        base.base5hCost = savedGroup.base5hCost;
        base.baseWeeklyCost = savedGroup.baseWeeklyCost;
        base.frac5h = savedGroup.frac5h;
        base.fracWeekly = savedGroup.fracWeekly;
        base.ts5h = savedGroup.ts5h;
        base.tsWeekly = savedGroup.tsWeekly;
        base.resetTime5h = savedGroup.resetTime5h;
        base.resetTimeWeekly = savedGroup.resetTimeWeekly;
        base.cycleAnchor5hFrac = savedGroup.cycleAnchor5hFrac;
        base.cycleAnchor5hTokens = savedGroup.cycleAnchor5hTokens;
        base.cycleAnchor5hCost = savedGroup.cycleAnchor5hCost;
        base.cycleModel5h = savedGroup.cycleModel5h;
        base.cycleAnchorWeeklyFrac = savedGroup.cycleAnchorWeeklyFrac;
        base.cycleAnchorWeeklyTokens = savedGroup.cycleAnchorWeeklyTokens;
        base.cycleAnchorWeeklyCost = savedGroup.cycleAnchorWeeklyCost;
        base.cycleModelWeekly = savedGroup.cycleModelWeekly;
        baselineDirty = true;
      } else {
        base.accountTokens = currentAccountTokens;
        base.base5hTokens = currentAccountTokens;
        base.baseWeeklyTokens = currentAccountTokens;
        base.base5hCost = currentAccountCost;
        base.baseWeeklyCost = currentAccountCost;
        base.frac5h = frac5h;
        base.fracWeekly = fracWeekly;
        base.ts5h = nowMs;
        base.tsWeekly = nowMs;
        base.resetTime5h = resetTime5h;
        base.resetTimeWeekly = resetTimeWeekly;
        base.cycleAnchor5hFrac = frac5h;
        base.cycleAnchor5hTokens = currentAccountTokens;
        base.cycleAnchor5hCost = currentAccountCost;
        base.cycleModel5h = modelFamily;
        base.cycleAnchorWeeklyFrac = fracWeekly;
        base.cycleAnchorWeeklyTokens = currentAccountTokens;
        base.cycleAnchorWeeklyCost = currentAccountCost;
        base.cycleModelWeekly = modelFamily;
        this.saveBaselines();
        return;
      }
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
      base.ts5h = nowMs;
      base.resetTime5h = resetTime5h;
      base.cycleAnchor5hFrac = frac5h;
      base.cycleAnchor5hTokens = currentAccountTokens;
      base.cycleAnchor5hCost = currentAccountCost;
      base.cycleModel5h = modelFamily;
      baselineDirty = true;
    }
    if (typeof base.frac5h === 'number' && typeof base.cycleAnchor5hFrac !== 'number') {
      base.cycleAnchor5hFrac = base.frac5h;
      base.cycleAnchor5hTokens = base.base5hTokens;
      base.cycleAnchor5hCost = base.base5hCost;
      base.cycleModel5h = modelFamily;
      baselineDirty = true;
    }
    if (typeof base.fracWeekly !== 'number' && typeof fracWeekly === 'number') {
      base.fracWeekly = fracWeekly;
      base.baseWeeklyTokens = currentAccountTokens;
      base.baseWeeklyCost = currentAccountCost;
      base.tsWeekly = nowMs;
      base.resetTimeWeekly = resetTimeWeekly;
      base.cycleAnchorWeeklyFrac = fracWeekly;
      base.cycleAnchorWeeklyTokens = currentAccountTokens;
      base.cycleAnchorWeeklyCost = currentAccountCost;
      base.cycleModelWeekly = modelFamily;
      baselineDirty = true;
    }
    if (typeof base.fracWeekly === 'number' && typeof base.cycleAnchorWeeklyFrac !== 'number') {
      base.cycleAnchorWeeklyFrac = base.fracWeekly;
      base.cycleAnchorWeeklyTokens = base.baseWeeklyTokens;
      base.cycleAnchorWeeklyCost = base.baseWeeklyCost;
      base.cycleModelWeekly = modelFamily;
      baselineDirty = true;
    }
    if (typeof base.base5hCost !== 'number' && typeof currentAccountCost === 'number') {
      base.base5hCost = currentAccountCost;
      if (typeof base.cycleAnchor5hCost !== 'number') base.cycleAnchor5hCost = currentAccountCost;
      baselineDirty = true;
    }
    if (typeof base.baseWeeklyCost !== 'number' && typeof currentAccountCost === 'number') {
      base.baseWeeklyCost = currentAccountCost;
      if (typeof base.cycleAnchorWeeklyCost !== 'number') base.cycleAnchorWeeklyCost = currentAccountCost;
      baselineDirty = true;
    }

    const effectiveGroupName = activeGroupId || base.activeGroupId;
    const groupKey = normalizeQuotaGroupKey(effectiveGroupName);
    const existingCalEntry = this.findCalibrationEntry(account);
    const calKey = existingCalEntry?.key ?? baselineKey;
    const existingRecord = existingCalEntry?.record;
    const record: PersistedCalibrationRecord = existingRecord || {
      sampleCount5h: 0,
      sampleCountWeekly: 0,
      lastUpdated: nowMs
    };

    const existingGroupView = this.resolveGroupCalibrationView(existingRecord, effectiveGroupName);
    const groupRec: GroupCalibrationRecord = { ...existingGroupView };

    const planDetails = mergeAccountPlanDetails(
      existingRecord?.planDetails,
      planDetailsOverride || this.getLatestPlanDetails()
    );
    if (planDetails) {
      record.planDetails = planDetails;
    }

    const { dateKey } = formatLocalDateAndHourKeys(new Date(nowMs));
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
        pendingSince: base.pending5hSince,
        prevResetTime: base.resetTime5h,
        currResetTime: resetTime5h,
        cycleAnchorFrac: base.cycleAnchor5hFrac,
        cycleAnchorTokens: base.cycleAnchor5hTokens,
        cycleAnchorCost: base.cycleAnchor5hCost,
        cycleModelFamily: base.cycleModel5h,
        modelFamily,
        groupName: effectiveGroupName,
        dateKey,
        planDetails,
        nowMs
      });
      if (res5h.baselineDirty) {
        base.frac5h = res5h.nextFrac;
        base.base5hTokens = res5h.nextTokens;
        base.base5hCost = res5h.nextCost;
        if (res5h.nextTs !== undefined) base.ts5h = res5h.nextTs;
        base.pending5hSince = res5h.nextPendingSince;
        base.resetTime5h = res5h.nextResetTime;
        base.cycleAnchor5hFrac = res5h.nextCycleAnchorFrac;
        base.cycleAnchor5hTokens = res5h.nextCycleAnchorTokens;
        base.cycleAnchor5hCost = res5h.nextCycleAnchorCost;
        base.cycleModel5h = res5h.nextCycleModelFamily;
        if (res5h.externalDrainConfirmed !== undefined) {
          base.externalDrain5h = res5h.externalDrainConfirmed;
        }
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
        pendingSince: base.pendingWeeklySince,
        prevResetTime: base.resetTimeWeekly,
        currResetTime: resetTimeWeekly,
        cycleAnchorFrac: base.cycleAnchorWeeklyFrac,
        cycleAnchorTokens: base.cycleAnchorWeeklyTokens,
        cycleAnchorCost: base.cycleAnchorWeeklyCost,
        cycleModelFamily: base.cycleModelWeekly,
        modelFamily,
        groupName: effectiveGroupName,
        dateKey,
        planDetails,
        nowMs
      });
      if (resWeekly.baselineDirty) {
        base.fracWeekly = resWeekly.nextFrac;
        base.baseWeeklyTokens = resWeekly.nextTokens;
        base.baseWeeklyCost = resWeekly.nextCost;
        if (resWeekly.nextTs !== undefined) base.tsWeekly = resWeekly.nextTs;
        base.pendingWeeklySince = resWeekly.nextPendingSince;
        base.resetTimeWeekly = resWeekly.nextResetTime;
        base.cycleAnchorWeeklyFrac = resWeekly.nextCycleAnchorFrac;
        base.cycleAnchorWeeklyTokens = resWeekly.nextCycleAnchorTokens;
        base.cycleAnchorWeeklyCost = resWeekly.nextCycleAnchorCost;
        base.cycleModelWeekly = resWeekly.nextCycleModelFamily;
        if (resWeekly.externalDrainConfirmed !== undefined) {
          base.externalDrainWeekly = resWeekly.externalDrainConfirmed;
        }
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
      this.calibrations.set(calKey, record);
      this.dirtyAccounts.add(calKey);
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
    if (this.readOnlyStorage) {
      this.refreshCalibrationsFromDiskIfChanged();
    }

    // READ-ONLY SHORT-CIRCUIT FOR INACTIVE ACCOUNTS:
    // Do NOT calculate, do NOT update, do NOT touch RPCs or write calibrations for accounts that are not currently active.
    if (!isCurrentAccount) {
      const record = this.findCalibrationRecord(account);
      const groupView = this.resolveGroupCalibrationView(record, record?.activeGroupId);
      const planDetails = record?.planDetails;
      const isCalibrated = !!(
        groupView.fiveHourTokens ||
        groupView.sevenDayTokens ||
        groupView.fiveHourCost ||
        groupView.sevenDayCost
      );
      return {
        fiveHourTokens: groupView.fiveHourTokens,
        sevenDayTokens: groupView.sevenDayTokens,
        fiveHourCost: groupView.fiveHourCost,
        sevenDayCost: groupView.sevenDayCost,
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
        recentTransitions: record?.recentTransitions,
        recentCycles: record?.recentCycles
      };
    }

    const resolvedOverride = overrideSource ?? this.resolveLiveSourceForAccount(account);
    const activeSummary = resolvedOverride ? resolvedOverride.summary : this.latestQuotaSummary;
    const activeStatus = resolvedOverride ? resolvedOverride.userStatus : this.latestUserStatus;
    const activeSummaryVersion = resolvedOverride
      ? resolvedOverride.summaryVersion
      : this.quotaSummaryVersion;
    const isMirrorOnly = Boolean(resolvedOverride?.mirrorOnly);
    const canonicalLower = account.trim().toLowerCase();
    const versionKey = resolvedOverride?.sourceKey
      ? `${canonicalLower}:${resolvedOverride.sourceKey}`
      : canonicalLower;

    if (!resolvedOverride && !this.disableLocalLsFetch) {
      const now = Date.now();
      if (now - this.lastFetchTime >= this.cacheTtlMs && !this.inFlightFetch) {
        void this.fetchQuotaSummary();
        void this.fetchUserStatus();
      }
    }

    const effectiveModelId = preferredModelId || resolvedOverride?.modelId;
    const { frac5h, fracWeekly, activeGroupId, resetTime5h, resetTimeWeekly } =
      extractActiveQuotaFractions(activeSummary, effectiveModelId);

    const resolvedPlanDetails = this.getLatestPlanDetails(activeStatus);

    // CRITICAL: Drive calibration ONLY for active, non-mirrored sources when not in read-only storage mode,
    // and trigger when either a fresh quota summary arrived OR an async pending drain is waiting for DB flush.
    const lastObservedVer = this.lastObservedSummaryVersionByAccount.get(versionKey);
    const hasPending = this.hasPendingDrain(account);
    if (
      !this.readOnlyStorage &&
      !isMirrorOnly &&
      typeof totalAccountTokens === 'number' &&
      activeSummary &&
      (lastObservedVer !== activeSummaryVersion || hasPending)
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
        {
          resetTime5h,
          resetTimeWeekly,
          preferredModelId: effectiveModelId
        }
      );
    }

    const existingCalEntry = this.findCalibrationEntry(account);
    const calKey = existingCalEntry?.key ?? account;
    const existingRecord = existingCalEntry?.record;
    const record = existingRecord || {
      sampleCount5h: 0,
      sampleCountWeekly: 0,
      lastUpdated: Date.now()
    };

    const groupKey = normalizeQuotaGroupKey(activeGroupId);
    const groupRec: GroupCalibrationRecord = {
      ...this.resolveGroupCalibrationView(existingRecord, activeGroupId)
    };
    const effectiveModelFamily = normalizeQuotaModelFamily(effectiveModelId);

    const hasTaggedResetSamplesForWindow = (win: '5h' | 'weekly'): boolean => {
      const hasCycle = Boolean(
        record.recentCycles?.some(
          (c) =>
            c.windowType === win &&
            (!activeGroupId || !c.groupName || normalizeQuotaGroupKey(c.groupName) === groupKey)
        )
      );
      if (hasCycle) return true;
      return Boolean(
        record.recentTransitions?.some(
          (t) =>
            t.windowType === win &&
            Boolean(t.resetTime) &&
            (!activeGroupId || !t.groupName || normalizeQuotaGroupKey(t.groupName) === groupKey)
        )
      );
    };

    const hasMatchingBucketSample = (win: '5h' | 'weekly', targetReset: string): boolean => {
      const cycleMatch = Boolean(
        record.recentCycles?.some(
          (c) =>
            c.windowType === win &&
            (!activeGroupId || !c.groupName || normalizeQuotaGroupKey(c.groupName) === groupKey) &&
            isSameQuotaBucketResetTime(c.resetTime, targetReset)
        )
      );
      if (cycleMatch) return true;
      return Boolean(
        record.recentTransitions?.some(
          (t) =>
            t.windowType === win &&
            (!activeGroupId || !t.groupName || normalizeQuotaGroupKey(t.groupName) === groupKey) &&
            isSameQuotaBucketResetTime(t.resetTime, targetReset)
        )
      );
    };

    if (resetTime5h && hasTaggedResetSamplesForWindow('5h') && !hasMatchingBucketSample('5h', resetTime5h)) {
      groupRec.fiveHourTokens = undefined;
      groupRec.fiveHourCost = undefined;
    }
    if (
      resetTimeWeekly &&
      hasTaggedResetSamplesForWindow('weekly') &&
      !hasMatchingBucketSample('weekly', resetTimeWeekly)
    ) {
      groupRec.sevenDayTokens = undefined;
      groupRec.sevenDayCost = undefined;
    }

    if (!this.readOnlyStorage && !isMirrorOnly) {
      const updated5h = this.enforceWindowPhysicalLowerBound({
        windowType: '5h',
        record,
        groupRec,
        usedTokens: tokens5h,
        usedCost: cost5h,
        remainingFraction: frac5h,
        resetTime: resetTime5h,
        groupName: activeGroupId,
        modelFamily: effectiveModelFamily
      });
      const updated7d = this.enforceWindowPhysicalLowerBound({
        windowType: 'weekly',
        record,
        groupRec,
        usedTokens: tokens7d,
        usedCost: cost7d,
        remainingFraction: fracWeekly,
        resetTime: resetTimeWeekly,
        groupName: activeGroupId,
        modelFamily: effectiveModelFamily
      });

      if (updated5h || updated7d) {
        groupRec.lastUpdated = Date.now();
        this.syncGroupIntoRecord(record, groupKey, groupRec);
        const planDetails = mergeAccountPlanDetails(record.planDetails, resolvedPlanDetails);
        if (planDetails) {
          record.planDetails = planDetails;
        }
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
        this.calibrations.set(calKey, record);
        this.dirtyAccounts.add(calKey);
        this.saveCalibrations();
      }
    }

    const planDetails = mergeAccountPlanDetails(record?.planDetails, resolvedPlanDetails);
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
      recentTransitions: record?.recentTransitions,
      recentCycles: record?.recentCycles
    };
  }
}
