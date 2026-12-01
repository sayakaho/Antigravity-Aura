import { estimateQuotaBucketCost } from '../account-display';
import { formatLocalDateKey } from '../format';
import type {
  AccountDailyStat,
  AccountQuotaCapacity,
  CalibrationSnapshot,
  GlobalAnalyticsOverview
} from '../../types';

export interface QuotaHeatmapCell {
  date: string;
  level: 0 | 1 | 2 | 3 | 4;
  hasActivity: boolean;
  hasSnap: boolean;
  cost: number;
  totalTokens: number;
  inTok: number;
  outTok: number;
  cacheRead: number;
  requests: number;
  fiveHourCost?: number;
  sevenDayCost?: number;
  planName: string;
  groupName?: string;
}

export interface QuotaHeatmapModel {
  startDate: string;
  endDate: string;
  maxCost: number;
  cells: QuotaHeatmapCell[];
}

function buildMergedHistoryMap(
  history: CalibrationSnapshot[] = []
): Map<string, CalibrationSnapshot> {
  const historyMap = new Map<string, CalibrationSnapshot>();
  const sorted = [...history].sort(
    (a, b) => (a.dateKey || '').localeCompare(b.dateKey || '') || (a.timestamp || 0) - (b.timestamp || 0)
  );
  for (const h of sorted) {
    if (!h?.dateKey) continue;
    const prev = historyMap.get(h.dateKey);
    if (!prev) {
      historyMap.set(h.dateKey, { ...h });
    } else {
      historyMap.set(h.dateKey, {
        ...prev,
        timestamp: Math.max(prev.timestamp || 0, h.timestamp || 0),
        deltaCost: (prev.deltaCost || 0) + (h.deltaCost || 0),
        deltaTokens: (prev.deltaTokens || 0) + (h.deltaTokens || 0),
        ...(typeof h.fiveHourCost === 'number' ? { fiveHourCost: h.fiveHourCost } : {}),
        ...(typeof h.fiveHourTokens === 'number' ? { fiveHourTokens: h.fiveHourTokens } : {}),
        ...(typeof h.sevenDayCost === 'number' ? { sevenDayCost: h.sevenDayCost } : {}),
        ...(typeof h.sevenDayTokens === 'number' ? { sevenDayTokens: h.sevenDayTokens } : {}),
        ...(h.userTier ? { userTier: h.userTier } : {}),
        ...(h.planName ? { planName: h.planName } : {}),
        ...(h.groupName ? { groupName: h.groupName } : {})
      });
    }
  }
  return historyMap;
}

function resolveSnapshotOnOrBefore(
  historyMap: Map<string, CalibrationSnapshot>,
  dateStr: string
): CalibrationSnapshot | undefined {
  const exact = historyMap.get(dateStr);
  if (exact) return exact;
  let bestBefore: CalibrationSnapshot | undefined;
  let earliest: CalibrationSnapshot | undefined;
  for (const h of historyMap.values()) {
    if (!earliest || h.dateKey < earliest.dateKey) earliest = h;
    if (h.dateKey <= dateStr && (!bestBefore || h.dateKey > bestBefore.dateKey)) {
      bestBefore = h;
    }
  }
  return bestBefore || earliest;
}

/**
 * Builds the 52-week (364-day) capacity and daily quota activity heatmap model.
 */
export function buildQuotaHeatmapData(
  overview: GlobalAnalyticsOverview | null | undefined,
  now = new Date()
): QuotaHeatmapModel {
  const dayList: string[] = [];
  for (let i = 363; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86_400_000);
    dayList.push(formatLocalDateKey(d));
  }

  const aggDailyStats: Record<string, AccountDailyStat> = {};
  if (overview?.dailyAccountStats) {
    for (const [dk, accMap] of Object.entries(overview.dailyAccountStats)) {
      for (const stat of Object.values(accMap)) {
        if (!aggDailyStats[dk]) {
          aggDailyStats[dk] = {
            account: 'all',
            inTok: 0,
            outTok: 0,
            cacheRead: 0,
            thinkTok: 0,
            requests: 0,
            cost: 0,
            conversationIds: []
          };
        }
        const a = aggDailyStats[dk];
        a.inTok += stat.inTok || 0;
        a.outTok += stat.outTok || 0;
        a.cacheRead += stat.cacheRead || 0;
        a.thinkTok = (a.thinkTok || 0) + (stat.thinkTok || 0);
        a.requests += stat.requests || 0;
        a.cost = (a.cost || 0) + (stat.cost || 0);
      }
    }
  }

  const accountDist = overview?.accountDistribution || [];
  const activeAccount =
    accountDist.find((a) => a.isCurrent) ||
    accountDist.find((a) => a.quotaCapacity) ||
    accountDist[0];
  const fallbackCapacity = activeAccount?.quotaCapacity;

  const perAccountCapacities = new Map<string, AccountQuotaCapacity>();
  for (const accItem of accountDist) {
    if (accItem.quotaCapacity) {
      perAccountCapacities.set(accItem.account, accItem.quotaCapacity);
    }
  }

  const fallbackHistoryMap = buildMergedHistoryMap(fallbackCapacity?.history || []);
  const accountHistoryMaps = new Map<string, Map<string, CalibrationSnapshot>>();
  const exactSnapOwnerByDate = new Map<string, string>();
  const exactSnapDates = new Set<string>(fallbackHistoryMap.keys());
  if (activeAccount) {
    for (const dk of fallbackHistoryMap.keys()) {
      exactSnapOwnerByDate.set(dk, activeAccount.account);
    }
  }
  for (const [acc, cap] of perAccountCapacities.entries()) {
    const m = buildMergedHistoryMap(cap.history || []);
    accountHistoryMaps.set(acc, m);
    for (const dk of m.keys()) {
      exactSnapDates.add(dk);
      if (!exactSnapOwnerByDate.has(dk)) {
        exactSnapOwnerByDate.set(dk, acc);
      }
    }
  }

  const rawDailyAccountStats = overview?.dailyAccountStats;
  const resolveDayContext = (
    dateStr: string
  ): { snap?: CalibrationSnapshot; cap?: AccountQuotaCapacity } => {
    if (perAccountCapacities.size > 0 && rawDailyAccountStats?.[dateStr]) {
      let bestAcc: string | null = null;
      let bestScore = -1;
      for (const [acc, st] of Object.entries(rawDailyAccountStats[dateStr])) {
        if (!perAccountCapacities.has(acc)) continue;
        const tok = (st.inTok || 0) + (st.outTok || 0) + (st.cacheRead || 0);
        const score = st.cost && st.cost > 0 ? st.cost * 1_000_000 : tok;
        if (score > bestScore) {
          bestScore = score;
          bestAcc = acc;
        }
      }
      if (bestAcc) {
        const accCap = perAccountCapacities.get(bestAcc);
        const accMap = accountHistoryMaps.get(bestAcc);
        const exactSnap = accMap?.get(dateStr);
        if (exactSnap) return { snap: exactSnap, cap: accCap };
        const resolved = accMap ? resolveSnapshotOnOrBefore(accMap, dateStr) : undefined;
        if (resolved || accCap) return { snap: resolved, cap: accCap };
      }
    }

    const ownerAcc = exactSnapOwnerByDate.get(dateStr);
    if (ownerAcc) {
      const ownerMap = accountHistoryMaps.get(ownerAcc);
      const ownerCap = perAccountCapacities.get(ownerAcc);
      const ownerSnap = ownerMap?.get(dateStr);
      if (ownerSnap || ownerCap) {
        return { snap: ownerSnap, cap: ownerCap };
      }
    }

    return {
      snap: resolveSnapshotOnOrBefore(fallbackHistoryMap, dateStr),
      cap: fallbackCapacity
    };
  };

  let maxCost = 0;
  const resolvedContexts = new Array<{ snap?: CalibrationSnapshot; cap?: AccountQuotaCapacity }>(
    dayList.length
  );
  for (let i = 0; i < dayList.length; i++) {
    const dateStr = dayList[i];
    const dayStat = aggDailyStats[dateStr];
    resolvedContexts[i] = resolveDayContext(dateStr);
    const dayCost = dayStat?.cost || 0;
    if (dayCost > maxCost) maxCost = dayCost;
  }
  if (maxCost <= 0) maxCost = 10;

  const cells: QuotaHeatmapCell[] = dayList.map((dateStr, idx) => {
    const { snap: effectiveSnap, cap: contextCap } = resolvedContexts[idx];
    const dayStat = aggDailyStats[dateStr];
    const inTok = dayStat?.inTok || 0;
    const outTok = dayStat?.outTok || 0;
    const cacheRead = dayStat?.cacheRead || 0;
    const totalTokens = inTok + outTok + cacheRead;
    const cost = dayStat?.cost || 0;
    const requests = dayStat?.requests || 0;
    const hasActivity = totalTokens > 0 || cost > 0;
    const hasSnap = exactSnapDates.has(dateStr);

    const effectiveCap = contextCap || fallbackCapacity;
    const fiveHourCost = estimateQuotaBucketCost(
      effectiveSnap?.fiveHourCost ?? effectiveCap?.fiveHourCost,
      effectiveSnap?.fiveHourTokens ?? effectiveCap?.fiveHourTokens
    );
    const sevenDayCost = estimateQuotaBucketCost(
      effectiveSnap?.sevenDayCost ?? effectiveCap?.sevenDayCost,
      effectiveSnap?.sevenDayTokens ?? effectiveCap?.sevenDayTokens
    );
    const planName =
      effectiveSnap?.planName ||
      effectiveSnap?.userTier ||
      effectiveCap?.planName ||
      effectiveCap?.userTier ||
      'Pro';

    let level: 0 | 1 | 2 | 3 | 4 = 0;
    if (hasActivity || hasSnap) {
      const ratio = hasActivity ? Math.min(1, Math.max(0.05, cost / maxCost)) : 0.05;
      if (ratio > 0.65) level = 4;
      else if (ratio > 0.4) level = 3;
      else if (ratio > 0.15) level = 2;
      else level = 1;
    }

    return {
      date: dateStr,
      level,
      hasActivity,
      hasSnap,
      cost,
      totalTokens,
      inTok,
      outTok,
      cacheRead,
      requests,
      ...(fiveHourCost !== undefined ? { fiveHourCost } : {}),
      ...(sevenDayCost !== undefined ? { sevenDayCost } : {}),
      planName,
      ...(effectiveSnap?.groupName ? { groupName: effectiveSnap.groupName } : {})
    };
  });

  return {
    startDate: dayList[0],
    endDate: dayList[dayList.length - 1],
    maxCost,
    cells
  };
}
