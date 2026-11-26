import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AccountPlanDetails,
  AccountQuotaCapacity,
  CalibrationSnapshot,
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

export interface PersistedCalibrationRecord {
  fiveHourTokens?: number;
  sevenDayTokens?: number;
  fiveHourCost?: number;
  sevenDayCost?: number;
  sampleCount5h: number;
  sampleCountWeekly: number;
  lastUpdated: number;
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
}

const MIN_5H_TOKENS = 1_000_000;
const MAX_5H_TOKENS = 2_000_000_000;
const MIN_5H_COST = 5;
const MAX_5H_COST = 200;

const MIN_WEEKLY_TOKENS = 10_000_000;
const MAX_WEEKLY_TOKENS = 5_000_000_000;
const MIN_WEEKLY_COST = 20;
const MAX_WEEKLY_COST = 500;

const MAX_HISTORY_DAYS = 365;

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
    return !m.includes('gemini');
  }
  return true;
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

  private latestQuotaSummary: RetrieveUserQuotaSummaryResponse | null = null;
  private latestUserStatus: GetUserStatusResponse | null = null;
  private lastFetchTime = 0;
  private inFlightFetch: Promise<RetrieveUserQuotaSummaryResponse | null> | null = null;
  private inFlightUserStatusFetch: Promise<GetUserStatusResponse | null> | null = null;

  private readonly baselines = new Map<string, QuotaObservationPoint>();
  private readonly calibrations = new Map<string, PersistedCalibrationRecord>();
  private readonly dirtyAccounts = new Set<string>();

  constructor(options?: QuotaTrackerOptions) {
    this.storageDir = options?.storageDir || path.join(os.homedir(), '.gemini', 'antigravity');
    this.calibrationFilePath = path.join(this.storageDir, 'quota_calibration.json');
    this.baselinesFilePath = path.join(this.storageDir, 'quota_baselines.json');

    this.lsAddress = options?.lsAddress || process.env.ANTIGRAVITY_LS_ADDRESS || 'localhost:5387';
    this.csrfToken = options?.csrfToken || process.env.ANTIGRAVITY_CSRF_TOKEN || '';
    this.fetchTimeoutMs = options?.fetchTimeoutMs || 1500;
    this.cacheTtlMs = options?.cacheTtlMs || 20_000;

    this.loadCalibrations();
    this.loadBaselines();
    // Warm up background fetch on startup so first evaluation does not hit uninitialized state
    void this.fetchQuotaSummary();
    void this.fetchUserStatus();
  }

  public getLatestQuotaSummary(): RetrieveUserQuotaSummaryResponse | null {
    return this.latestQuotaSummary;
  }

  public getLatestUserStatus(): GetUserStatusResponse | null {
    return this.latestUserStatus;
  }

  public resetLiveCache(): void {
    this.latestUserStatus = null;
    this.latestQuotaSummary = null;
    this.lastFetchTime = 0;
  }

  public getLatestPlanDetails(): AccountPlanDetails | undefined {
    const status = this.latestUserStatus?.userStatus;
    const planInfo = status?.planStatus?.planInfo;
    const userTier = status?.userTier;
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

  public getActiveQuotaWindows(preferredModelId?: string): {
    frac5h?: number;
    fracWeekly?: number;
    activeGroup?: UserQuotaGroup;
    activeGroupId?: string;
    windowStart5hMs?: number;
    windowStartWeeklyMs?: number;
    resetTime5h?: string;
    resetTimeWeekly?: string;
  } {
    return extractActiveQuotaFractions(this.latestQuotaSummary, preferredModelId);
  }

  public setLatestQuotaSummaryForTesting(summary: RetrieveUserQuotaSummaryResponse | null): void {
    this.latestQuotaSummary = summary;
    this.lastFetchTime = Date.now();
  }

  public setLatestUserStatusForTesting(status: GetUserStatusResponse | null): void {
    this.latestUserStatus = status;
  }

  public setCalibrationForTesting(account: string, record: PersistedCalibrationRecord): void {
    this.calibrations.set(account, record);
    this.dirtyAccounts.add(account);
  }

  public getCalibrationRecord(account: string): PersistedCalibrationRecord | undefined {
    return this.calibrations.get(account);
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

    return {
      record: {
        fiveHourTokens,
        sevenDayTokens,
        fiveHourCost,
        sevenDayCost,
        sampleCount5h: typeof rec.sampleCount5h === 'number' ? rec.sampleCount5h : 0,
        sampleCountWeekly: typeof rec.sampleCountWeekly === 'number' ? rec.sampleCountWeekly : 0,
        lastUpdated: typeof rec.lastUpdated === 'number' ? rec.lastUpdated : Date.now(),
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
    const now = Date.now();
    if (!force && this.latestUserStatus && now - this.lastFetchTime < this.cacheTtlMs) {
      return this.latestUserStatus;
    }
    if (this.inFlightUserStatusFetch) {
      return this.inFlightUserStatusFetch;
    }
    this.inFlightUserStatusFetch = this.performUserStatusFetch()
      .then((status) => {
        if (status) {
          this.latestUserStatus = status;
        }
        return this.latestUserStatus;
      })
      .finally(() => {
        this.inFlightUserStatusFetch = null;
      });
    return this.inFlightUserStatusFetch;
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
    const now = Date.now();
    if (!force && this.latestQuotaSummary && now - this.lastFetchTime < this.cacheTtlMs) {
      return this.latestQuotaSummary;
    }

    if (this.inFlightFetch) {
      return this.inFlightFetch;
    }

    this.inFlightFetch = this.performFetch()
      .then((summary) => {
        if (summary) {
          this.latestQuotaSummary = summary;
          this.lastFetchTime = Date.now();
        }
        return this.latestQuotaSummary;
      })
      .finally(() => {
        this.inFlightFetch = null;
      });

    return this.inFlightFetch;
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

  /**
   * Differential Calibration Algorithm (ΔTokens / ΔQuota)
   * Captures pure marginal token/cost capacity over incremental quota drops without EMA smoothing.
   */
  public recordObservation(
    account: string,
    currentAccountTokens: number,
    frac5h?: number,
    fracWeekly?: number,
    currentAccountCost?: number,
    activeGroupId?: string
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

    let updated = false;

    const record = this.calibrations.get(account) || {
      sampleCount5h: 0,
      sampleCountWeekly: 0,
      lastUpdated: Date.now()
    };

    const planDetails = this.getLatestPlanDetails();
    if (planDetails) {
      record.planDetails = planDetails;
    }

    const { dateKey } = formatLocalDateAndHourKeys(new Date());

    // 1. Five Hour Differential Window (ΔTokens / ΔQ_5h)
    if (typeof base.frac5h === 'number' && typeof frac5h === 'number') {
      if (frac5h > base.frac5h + 0.05) {
        // Window reset occurred on server (e.g. from 20% to 100%)
        base.frac5h = frac5h;
        base.base5hTokens = currentAccountTokens;
        base.base5hCost = currentAccountCost;
        baselineDirty = true;
      } else {
        const deltaQ5h = base.frac5h - frac5h;
        const deltaTokens5h =
          currentAccountTokens - (base.base5hTokens ?? base.accountTokens ?? currentAccountTokens);
        const deltaCost5h =
          typeof currentAccountCost === 'number' && typeof base.base5hCost === 'number'
            ? currentAccountCost - base.base5hCost
            : undefined;

        if (deltaTokens5h < 0 || (typeof deltaCost5h === 'number' && deltaCost5h < 0)) {
          // Total token counter shrank (e.g. account/group reassignment); re-anchor baseline cleanly
          base.frac5h = frac5h;
          base.base5hTokens = currentAccountTokens;
          base.base5hCost = currentAccountCost;
          baselineDirty = true;
        } else if (
          deltaQ5h >= 0.005 &&
          deltaTokens5h < 10_000 &&
          (deltaCost5h === undefined || deltaCost5h < 0.02)
        ) {
          // External/cross-device drain guard: quota dropped without corresponding local usage
          base.frac5h = frac5h;
          base.base5hTokens = currentAccountTokens;
          base.base5hCost = currentAccountCost;
          baselineDirty = true;
        } else {
          // Trigger on either >=0.3% quota drop with 80k tokens OR >=$0.15 cost drop
          const isTrigger5h =
            deltaQ5h >= 0.003 &&
            (deltaTokens5h >= 80_000 || (typeof deltaCost5h === 'number' && deltaCost5h >= 0.15));

          if (isTrigger5h) {
            const measured5h = Math.round(deltaTokens5h / deltaQ5h);
            let measured5hCost: number | undefined;
            if (typeof deltaCost5h === 'number' && deltaCost5h > 0) {
              measured5hCost = Math.round((deltaCost5h / deltaQ5h) * 100) / 100;
            } else if (deltaTokens5h > 0) {
              const fallbackCost = (deltaTokens5h * 0.35) / 1_000_000;
              measured5hCost = Math.round((fallbackCost / deltaQ5h) * 100) / 100;
            }

            const tokensValid = measured5h >= MIN_5H_TOKENS && measured5h <= MAX_5H_TOKENS;
            const costValid =
              measured5hCost === undefined ||
              (measured5hCost >= MIN_5H_COST && measured5hCost <= MAX_5H_COST);

            if (tokensValid && costValid) {
              // Direct latest measurement (no EMA smoothing) so budget changes are immediately visible
              if (typeof measured5hCost === 'number') {
                record.fiveHourCost = measured5hCost;
              }
              record.fiveHourTokens = measured5h;
              record.sampleCount5h++;
              record.lastUpdated = Date.now();

              this.upsertDailyHistory(record, {
                timestamp: record.lastUpdated,
                dateKey,
                fiveHourCost: measured5hCost,
                fiveHourTokens: measured5h,
                userTier: planDetails?.userTierName || planDetails?.userTierId,
                planName: planDetails?.planName,
                deltaCost: deltaCost5h || 0,
                deltaTokens: deltaTokens5h,
                deltaQ5h,
                groupName: activeGroupId || base.activeGroupId
              });

              if (!record.recentTransitions) record.recentTransitions = [];
              record.recentTransitions.push({
                timestamp: record.lastUpdated,
                account,
                windowType: '5h',
                prevFraction: base.frac5h,
                currFraction: frac5h,
                deltaFraction: deltaQ5h,
                deltaTokens: deltaTokens5h,
                deltaCost: deltaCost5h,
                measuredCapacityTokens: measured5h,
                measuredCapacityCost: measured5hCost
              });
              if (record.recentTransitions.length > 30) {
                record.recentTransitions = record.recentTransitions.slice(-30);
              }

              base.frac5h = frac5h;
              base.base5hTokens = currentAccountTokens;
              base.base5hCost = currentAccountCost;
              base.accountTokens = currentAccountTokens;
              base.timestamp = record.lastUpdated;
              updated = true;
              baselineDirty = true;
            }
          }
        }
      }
    }

    // 2. Weekly Differential Window (ΔTokens / ΔQ_weekly)
    if (typeof base.fracWeekly === 'number' && typeof fracWeekly === 'number') {
      if (fracWeekly > base.fracWeekly + 0.05) {
        // Weekly window reset occurred on server
        base.fracWeekly = fracWeekly;
        base.baseWeeklyTokens = currentAccountTokens;
        base.baseWeeklyCost = currentAccountCost;
        baselineDirty = true;
      } else {
        const deltaQWeekly = base.fracWeekly - fracWeekly;
        const deltaTokensWeekly =
          currentAccountTokens - (base.baseWeeklyTokens ?? base.accountTokens ?? currentAccountTokens);
        const deltaCostWeekly =
          typeof currentAccountCost === 'number' && typeof base.baseWeeklyCost === 'number'
            ? currentAccountCost - base.baseWeeklyCost
            : undefined;

        if (deltaTokensWeekly < 0 || (typeof deltaCostWeekly === 'number' && deltaCostWeekly < 0)) {
          base.fracWeekly = fracWeekly;
          base.baseWeeklyTokens = currentAccountTokens;
          base.baseWeeklyCost = currentAccountCost;
          baselineDirty = true;
        } else if (
          deltaQWeekly >= 0.005 &&
          deltaTokensWeekly < 10_000 &&
          (deltaCostWeekly === undefined || deltaCostWeekly < 0.02)
        ) {
          base.fracWeekly = fracWeekly;
          base.baseWeeklyTokens = currentAccountTokens;
          base.baseWeeklyCost = currentAccountCost;
          baselineDirty = true;
        } else {
          // Trigger on either >=0.2% quota drop with 150k tokens OR >=$0.25 cost drop
          const isTriggerWeekly =
            deltaQWeekly >= 0.002 &&
            (deltaTokensWeekly >= 150_000 || (typeof deltaCostWeekly === 'number' && deltaCostWeekly >= 0.25));

          if (isTriggerWeekly) {
            const measuredWeekly = Math.round(deltaTokensWeekly / deltaQWeekly);
            let measuredWeeklyCost: number | undefined;
            if (typeof deltaCostWeekly === 'number' && deltaCostWeekly > 0) {
              measuredWeeklyCost = Math.round((deltaCostWeekly / deltaQWeekly) * 100) / 100;
            } else if (deltaTokensWeekly > 0) {
              const fallbackCost = (deltaTokensWeekly * 0.35) / 1_000_000;
              measuredWeeklyCost = Math.round((fallbackCost / deltaQWeekly) * 100) / 100;
            }

            const tokensValid =
              measuredWeekly >= MIN_WEEKLY_TOKENS && measuredWeekly <= MAX_WEEKLY_TOKENS;
            const costValid =
              measuredWeeklyCost === undefined ||
              (measuredWeeklyCost >= MIN_WEEKLY_COST && measuredWeeklyCost <= MAX_WEEKLY_COST);

            if (tokensValid && costValid) {
              // Direct latest measurement (no EMA smoothing) so budget changes are immediately visible
              if (typeof measuredWeeklyCost === 'number') {
                record.sevenDayCost = measuredWeeklyCost;
              }
              record.sevenDayTokens = measuredWeekly;
              record.sampleCountWeekly++;
              record.lastUpdated = Date.now();

              this.upsertDailyHistory(record, {
                timestamp: record.lastUpdated,
                dateKey,
                sevenDayCost: measuredWeeklyCost,
                sevenDayTokens: measuredWeekly,
                userTier: planDetails?.userTierName || planDetails?.userTierId,
                planName: planDetails?.planName,
                deltaCost: deltaCostWeekly || 0,
                deltaTokens: deltaTokensWeekly,
                deltaQWeekly,
                groupName: activeGroupId || base.activeGroupId
              });

              if (!record.recentTransitions) record.recentTransitions = [];
              record.recentTransitions.push({
                timestamp: record.lastUpdated,
                account,
                windowType: 'weekly',
                prevFraction: base.fracWeekly,
                currFraction: fracWeekly,
                deltaFraction: deltaQWeekly,
                deltaTokens: deltaTokensWeekly,
                deltaCost: deltaCostWeekly,
                measuredCapacityTokens: measuredWeekly,
                measuredCapacityCost: measuredWeeklyCost
              });
              if (record.recentTransitions.length > 30) {
                record.recentTransitions = record.recentTransitions.slice(-30);
              }

              base.fracWeekly = fracWeekly;
              base.baseWeeklyTokens = currentAccountTokens;
              base.baseWeeklyCost = currentAccountCost;
              base.accountTokens = currentAccountTokens;
              base.timestamp = record.lastUpdated;
              updated = true;
              baselineDirty = true;
            }
          }
        }
      }
    }

    if (baselineDirty) {
      this.saveBaselines();
    }

    if (updated) {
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
    preferredModelId?: string
  ): AccountQuotaCapacity {
    // READ-ONLY SHORT-CIRCUIT FOR INACTIVE ACCOUNTS:
    // Do NOT calculate, do NOT update, do NOT touch RPCs or write calibrations for accounts that are not currently active.
    if (!isCurrentAccount) {
      const record = this.calibrations.get(account);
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
        fiveHourFraction: undefined,
        weeklyFraction: undefined,
        status: isCalibrated ? 'calibrated' : 'calibrating',
        userTier: planDetails?.userTierName || planDetails?.userTierId,
        planName: planDetails?.planName,
        planDetails,
        history: record?.history,
        recentTransitions: record?.recentTransitions
      };
    }

    const now = Date.now();
    if (now - this.lastFetchTime >= this.cacheTtlMs && !this.inFlightFetch) {
      void this.fetchQuotaSummary();
      void this.fetchUserStatus();
    }

    const { frac5h, fracWeekly, activeGroupId } = extractActiveQuotaFractions(
      this.latestQuotaSummary,
      preferredModelId
    );

    // CRITICAL: Drive differential calibration ONLY for the currently active account.
    if (typeof totalAccountTokens === 'number') {
      this.recordObservation(
        account,
        totalAccountTokens,
        frac5h,
        fracWeekly,
        totalAccountCost,
        activeGroupId
      );
    }

    const record = this.calibrations.get(account) || {
      sampleCount5h: 0,
      sampleCountWeekly: 0,
      lastUpdated: Date.now()
    };

    let updated = false;

    // Physical Invariant Enforcer for active account: capacity cannot be less than observed window usage
    if (
      typeof cost5h === 'number' &&
      cost5h > 0 &&
      cost5h <= MAX_5H_COST &&
      record.fiveHourCost &&
      record.fiveHourCost < cost5h
    ) {
      record.fiveHourCost = Math.round(cost5h * 100) / 100;
      updated = true;
    }
    if (
      typeof cost7d === 'number' &&
      cost7d > 0 &&
      cost7d <= MAX_WEEKLY_COST &&
      record.sevenDayCost &&
      record.sevenDayCost < cost7d
    ) {
      record.sevenDayCost = Math.round(cost7d * 100) / 100;
      updated = true;
    }
    if (
      typeof tokens5h === 'number' &&
      tokens5h > 0 &&
      tokens5h <= MAX_5H_TOKENS &&
      record.fiveHourTokens &&
      record.fiveHourTokens < tokens5h
    ) {
      record.fiveHourTokens = tokens5h;
      updated = true;
    }
    if (
      typeof tokens7d === 'number' &&
      tokens7d > 0 &&
      tokens7d <= MAX_WEEKLY_TOKENS &&
      record.sevenDayTokens &&
      record.sevenDayTokens < tokens7d
    ) {
      record.sevenDayTokens = tokens7d;
      updated = true;
    }

    if (updated) {
      record.lastUpdated = Date.now();
      const planDetails = record.planDetails || this.getLatestPlanDetails();
      const { dateKey } = formatLocalDateAndHourKeys(new Date());
      this.upsertDailyHistory(record, {
        timestamp: record.lastUpdated,
        dateKey,
        fiveHourCost: record.fiveHourCost,
        fiveHourTokens: record.fiveHourTokens,
        sevenDayCost: record.sevenDayCost,
        sevenDayTokens: record.sevenDayTokens,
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

    const planDetails = record?.planDetails || this.getLatestPlanDetails();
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
      fiveHourUsed: tokens5h,
      sevenDayUsed: tokens7d,
      fiveHourFraction: frac5h,
      weeklyFraction: fracWeekly,
      status: isCalibrated ? 'calibrated' : 'calibrating',
      userTier: planDetails?.userTierName || planDetails?.userTierId,
      planName: planDetails?.planName,
      planDetails,
      history: record?.history,
      recentTransitions: record?.recentTransitions
    };
  }
}
