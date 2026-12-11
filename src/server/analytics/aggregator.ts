import { AccountTracker, isUntrackedAccount } from '../account-tracker';
import { doesModelBelongToQuotaGroup, QuotaTracker } from '../quota-tracker';
import { canonicalizeTool, canonicalModelName } from '../../shared/catalog';
import { formatLocalDateAndHourKeys, formatLocalDateKey } from '../../shared/format';
import { resolveSummaryProjectInfo, type ResolvedProjectInfo } from '../../shared/project';
import {
  isSubagentSummary,
  resolveSubagentAgentName,
  type SessionTreeIndex
} from '../../shared/session';
import { computeWeightedTps } from '../../shared/tps';
import type {
  AccountClientSource,
  AccountDailyStat,
  AccountHourlyStat,
  AccountTokenStat,
  ConversationSummary,
  DailySeriesPoint,
  GlobalAnalyticsOverview,
  HourlySeriesPoint,
  ModelDailyStat,
  ProjectDailyStat,
  ProjectStatItem,
  RangePerfFields,
  SubagentDailyStat,
  SubagentStatItem,
  TurnLatencySample
} from '../../types';
import {
  accumulateAccountDailyStat,
  accumulateAccountHourlyStat,
  accumulateModelDailyStat,
  shiftDateKey
} from './session-loader';
import type { CacheEntry, ModelBucket } from './types';

export function mergeBreakdownPerf(target: RangePerfFields, src: RangePerfFields): void {
  target.effOutTok = (target.effOutTok || 0) + (src.effOutTok || 0);
  target.effSec = (target.effSec || 0) + (src.effSec || 0);
  target.ttftSum = (target.ttftSum || 0) + (src.ttftSum || 0);
  target.ttftCount = (target.ttftCount || 0) + (src.ttftCount || 0);
  target.turnDurSum = (target.turnDurSum || 0) + (src.turnDurSum || 0);
  target.validTurnCount = (target.validTurnCount || 0) + (src.validTurnCount || 0);
  if (src.tpsHist) {
    if (!target.tpsHist) target.tpsHist = {};
    for (const [k, cnt] of Object.entries(src.tpsHist)) {
      target.tpsHist[k] = (target.tpsHist[k] || 0) + cnt;
    }
  }
}

function addUniqueConvId(
  list: string[],
  id: string,
  seen?: WeakMap<string[], Set<string>>
): boolean {
  if (seen) {
    let set = seen.get(list);
    if (!set) {
      set = new Set(list);
      seen.set(list, set);
    }
    if (set.has(id)) return false;
    set.add(id);
    list.push(id);
    return true;
  }
  if (list.includes(id)) return false;
  list.push(id);
  return true;
}

export function accumulateDailyProjectStat(
  target: Record<string, Record<string, ProjectDailyStat>>,
  dateKey: string,
  projInfo: ResolvedProjectInfo,
  rootConvId: string | null,
  inTok: number,
  outTok: number,
  cacheRead: number,
  requests: number,
  seen?: WeakMap<string[], Set<string>>
): void {
  if (!dateKey || dateKey.startsWith('0001')) return;
  if (!target[dateKey]) target[dateKey] = {};
  if (!target[dateKey][projInfo.projectKey]) {
    target[dateKey][projInfo.projectKey] = {
      projectKey: projInfo.projectKey,
      name: projInfo.name,
      fullPath: projInfo.fullPath,
      displayPath: projInfo.displayPath,
      badgeText: projInfo.badgeText,
      isWorkspace: projInfo.isWorkspace,
      inTok: 0,
      outTok: 0,
      cacheRead: 0,
      requests: 0,
      conversationIds: []
    };
  }
  const stat = target[dateKey][projInfo.projectKey];
  stat.inTok += inTok;
  stat.outTok += outTok;
  stat.cacheRead += cacheRead;
  stat.requests += requests;
  if (rootConvId) {
    addUniqueConvId(stat.conversationIds, rootConvId, seen);
  }
}

export function accumulateDailySubagentStat(
  target: Record<string, Record<string, SubagentDailyStat>>,
  dateKey: string,
  agentName: string,
  subConvId: string,
  inTok: number,
  outTok: number,
  cacheRead: number,
  thinkTok: number,
  requests: number,
  seen?: WeakMap<string[], Set<string>>
): void {
  if (!dateKey || dateKey.startsWith('0001')) return;
  if (!target[dateKey]) target[dateKey] = {};
  if (!target[dateKey][agentName]) {
    target[dateKey][agentName] = {
      agentName,
      runs: 0,
      inTok: 0,
      outTok: 0,
      cacheRead: 0,
      thinkTok: 0,
      requests: 0,
      conversationIds: []
    };
  }
  const stat = target[dateKey][agentName];
  stat.inTok += inTok;
  stat.outTok += outTok;
  stat.cacheRead += cacheRead;
  stat.thinkTok += thinkTok;
  stat.requests += requests;
  if (subConvId && addUniqueConvId(stat.conversationIds, subConvId, seen)) {
    stat.runs = stat.conversationIds.length;
  }
}

export interface BuildOverviewOptions {
  summaries: ConversationSummary[];
  sessionTree: SessionTreeIndex;
  entries: Map<string, CacheEntry>;
  accountTracker: AccountTracker;
  quotaTracker: QuotaTracker;
  homeDir: string;
}

const MAX_RECENT_LATENCY_SAMPLES_PER_DAY = 120;
const MAX_HISTORIC_LATENCY_SAMPLES_PER_DAY = 24;
const RECENT_LATENCY_WINDOW_DAYS = 14;
const HOURLY_OVERVIEW_WINDOW_DAYS = 7;
const TPS_HIST_FAST_MAX = 2000;

function downsampleLatencySamples(
  samples: TurnLatencySample[],
  maxPoints = MAX_RECENT_LATENCY_SAMPLES_PER_DAY
): TurnLatencySample[] {
  if (samples.length <= maxPoints) return samples;
  if (maxPoints <= 1) return [samples[0]];
  const out: TurnLatencySample[] = [];
  const step = samples.length / maxPoints;
  for (let i = 0; i < maxPoints; i++) {
    out.push(samples[Math.floor(i * step)]);
  }
  return out;
}

export function buildGlobalOverview(opts: BuildOverviewOptions): GlobalAnalyticsOverview {
  const { summaries, sessionTree, entries, accountTracker, quotaTracker, homeDir } = opts;

  let totalIn = 0;
  let totalOut = 0;
  let totalCache = 0;
  let totalThink = 0;
  let totalRequests = 0;
  let ttftSum = 0;
  let ttftCount = 0;
  let globalEffOutTokens = 0;
  let globalEffSeconds = 0;
  const tpsCounts = new Uint32Array(TPS_HIST_FAST_MAX + 1);
  let tpsOverflow: Map<number, number> | null = null;
  let totalTpsCount = 0;
  let globalTurnDurSum = 0;
  let globalValidTurnCount = 0;

  const seenConvIds = new WeakMap<string[], Set<string>>();
  const globalRootSessionIds = new Set<string>();
  const projectRootSessionIds: Record<string, Set<string>> = {};
  const projectStats: Record<string, ProjectStatItem> = {};
  const globalDailyProjectStats: Record<string, Record<string, ProjectDailyStat>> = {};
  const dateSeries: Record<string, DailySeriesPoint> = {};
  const hourSeries: Record<string, HourlySeriesPoint> = {};
  const globalModelMap: Record<string, ModelBucket> = {};
  const globalDailyModelStats: Record<string, Record<string, ModelDailyStat>> = {};
  const globalHourlyModelStats: Record<string, Record<string, ModelDailyStat>> = {};
  const globalDailyToolStats: Record<string, Record<string, number>> = {};
  const globalToolsMap: Record<string, number> = {};
  const globalSubagentMap: Record<string, SubagentStatItem> = {};
  const globalDailySubagentStats: Record<string, Record<string, SubagentDailyStat>> = {};
  const globalDailyAccountStats: Record<string, Record<string, AccountDailyStat>> = {};
  const globalHourlyAccountStats: Record<string, Record<string, AccountHourlyStat>> = {};

  for (const s of summaries) {
    const convId = s.conversationId;
    const entry = entries.get(convId);
    if (!entry) continue;

    const isSubagent = isSubagentSummary(s);
    const rootConvId = sessionTree.resolveRootConversationId(convId);

    totalIn += entry.inTok;
    totalOut += entry.outTok;
    totalCache += entry.cacheRead;
    totalThink += entry.thinkTok;
    const convReq = entry.reqCount || s.stepCount || 1;
    totalRequests += convReq;

    if ((entry.ttftCount || 0) > 0 && (entry.ttftSum || 0) > 0) {
      ttftSum += entry.ttftSum || 0;
      ttftCount += entry.ttftCount || 0;
    } else if (entry.ttft > 0) {
      ttftSum += entry.ttft;
      ttftCount++;
    }
    if (entry.effSec && entry.effSec > 0) {
      globalEffOutTokens += entry.effOutTok || 0;
      globalEffSeconds += entry.effSec;
    }
    if (entry.turnDurSum) {
      globalTurnDurSum += entry.turnDurSum;
      globalValidTurnCount += entry.validTurnCount || 0;
    }

    const projInfo = resolveSummaryProjectInfo(s, homeDir);
    if (!projectStats[projInfo.projectKey]) {
      projectStats[projInfo.projectKey] = {
        projectKey: projInfo.projectKey,
        name: projInfo.name,
        fullPath: projInfo.fullPath,
        displayPath: projInfo.displayPath,
        badgeText: projInfo.badgeText,
        isWorkspace: projInfo.isWorkspace,
        conversationCount: 0,
        tokenCount: 0,
        inputTok: 0,
        outTok: 0,
        cacheRead: 0,
        requests: 0
      };
      projectRootSessionIds[projInfo.projectKey] = new Set<string>();
    }
    const pStat = projectStats[projInfo.projectKey];
    if (rootConvId) {
      globalRootSessionIds.add(rootConvId);
      projectRootSessionIds[projInfo.projectKey].add(rootConvId);
    }
    pStat.tokenCount += entry.inTok + entry.outTok + entry.cacheRead;
    pStat.inputTok += entry.inTok;
    pStat.outTok += entry.outTok;
    pStat.cacheRead += entry.cacheRead;
    pStat.requests += convReq;

    const hasSubagentActivity =
      isSubagent && (entry.inTok + entry.outTok + entry.cacheRead > 0 || entry.reqCount > 0);
    const subagentName = hasSubagentActivity ? resolveSubagentAgentName(s.agentName) : '';
    if (hasSubagentActivity) {
      if (!globalSubagentMap[subagentName]) {
        globalSubagentMap[subagentName] = {
          agentName: subagentName,
          runs: 0,
          totalTokens: 0,
          inputTok: 0,
          outTok: 0,
          cacheRead: 0,
          thinkTok: 0,
          requests: 0
        };
      }
      const sg = globalSubagentMap[subagentName];
      sg.runs += 1;
      sg.inputTok += entry.inTok;
      sg.outTok += entry.outTok;
      sg.cacheRead += entry.cacheRead;
      sg.thinkTok += entry.thinkTok;
      sg.totalTokens += entry.inTok + entry.outTok + entry.cacheRead;
      sg.requests += convReq;
    }

    if (entry.dailyBreakdown && Object.keys(entry.dailyBreakdown).length > 0) {
      for (const [dateKey, d] of Object.entries(entry.dailyBreakdown)) {
        if (d.tpsHist) {
          for (const [k, cnt] of Object.entries(d.tpsHist)) {
            const v = Math.round(Number(k));
            if (!Number.isFinite(v) || v < 0 || cnt <= 0) continue;
            if (v <= TPS_HIST_FAST_MAX) {
              tpsCounts[v] += cnt;
            } else {
              if (!tpsOverflow) tpsOverflow = new Map<number, number>();
              tpsOverflow.set(v, (tpsOverflow.get(v) || 0) + cnt);
            }
            totalTpsCount += cnt;
          }
        }
        accumulateDailyProjectStat(
          globalDailyProjectStats,
          dateKey,
          projInfo,
          rootConvId,
          d.inTok,
          d.outTok,
          d.cacheRead,
          d.requests,
          seenConvIds
        );
        if (hasSubagentActivity) {
          accumulateDailySubagentStat(
            globalDailySubagentStats,
            dateKey,
            subagentName,
            convId,
            d.inTok,
            d.outTok,
            d.cacheRead,
            d.thinkTok || 0,
            d.requests,
            seenConvIds
          );
        }
        if (!dateSeries[dateKey]) {
          dateSeries[dateKey] = {
            date: dateKey,
            inputTok: 0,
            outTok: 0,
            cacheRead: 0,
            thinkTok: 0,
            requests: 0,
            userTurns: 0,
            effOutTok: 0,
            effSec: 0,
            ttftSum: 0,
            ttftCount: 0,
            turnDurSum: 0,
            validTurnCount: 0,
            tpsHist: {},
            latencySamples: []
          };
        }
        dateSeries[dateKey].inputTok += d.inTok;
        dateSeries[dateKey].outTok += d.outTok;
        dateSeries[dateKey].cacheRead += d.cacheRead;
        dateSeries[dateKey].thinkTok = (dateSeries[dateKey].thinkTok || 0) + (d.thinkTok || 0);
        dateSeries[dateKey].requests += d.requests;
        mergeBreakdownPerf(dateSeries[dateKey], d);
        const dayLatencySamples = entry.dailyLatencySamples?.[dateKey];
        if (dayLatencySamples && dayLatencySamples.length > 0) {
          if (!dateSeries[dateKey].latencySamples) {
            dateSeries[dateKey].latencySamples = [];
          }
          dateSeries[dateKey].latencySamples!.push(...dayLatencySamples);
        }
      }
    } else {
      const { dateKey } = formatLocalDateAndHourKeys(
        s.lastModifiedTime ? new Date(s.lastModifiedTime) : new Date(entry.lastModified)
      );
      accumulateDailyProjectStat(
        globalDailyProjectStats,
        dateKey,
        projInfo,
        rootConvId,
        entry.inTok,
        entry.outTok,
        entry.cacheRead,
        convReq,
        seenConvIds
      );
      if (hasSubagentActivity) {
        accumulateDailySubagentStat(
          globalDailySubagentStats,
          dateKey,
          subagentName,
          convId,
          entry.inTok,
          entry.outTok,
          entry.cacheRead,
          entry.thinkTok,
          convReq,
          seenConvIds
        );
      }
      if (!dateSeries[dateKey]) {
        dateSeries[dateKey] = {
          date: dateKey,
          inputTok: 0,
          outTok: 0,
          cacheRead: 0,
          thinkTok: 0,
          requests: 0,
          userTurns: 0,
          effOutTok: 0,
          effSec: 0,
          ttftSum: 0,
          ttftCount: 0,
          turnDurSum: 0,
          validTurnCount: 0,
          tpsHist: {},
          latencySamples: []
        };
      }
      dateSeries[dateKey].inputTok += entry.inTok;
      dateSeries[dateKey].outTok += entry.outTok;
      dateSeries[dateKey].cacheRead += entry.cacheRead;
      dateSeries[dateKey].thinkTok = (dateSeries[dateKey].thinkTok || 0) + entry.thinkTok;
      dateSeries[dateKey].requests += convReq;
    }

    if (entry.hourlyBreakdown) {
      for (const [hourKey, h] of Object.entries(entry.hourlyBreakdown)) {
        if (!hourSeries[hourKey]) {
          hourSeries[hourKey] = {
            hourKey,
            inputTok: 0,
            outTok: 0,
            cacheRead: 0,
            thinkTok: 0,
            requests: 0,
            userTurns: 0,
            effOutTok: 0,
            effSec: 0,
            ttftSum: 0,
            ttftCount: 0,
            turnDurSum: 0,
            validTurnCount: 0,
            tpsHist: {}
          };
        }
        hourSeries[hourKey].inputTok += h.inTok;
        hourSeries[hourKey].outTok += h.outTok;
        hourSeries[hourKey].cacheRead += h.cacheRead;
        hourSeries[hourKey].thinkTok = (hourSeries[hourKey].thinkTok || 0) + (h.thinkTok || 0);
        hourSeries[hourKey].requests += h.requests;
        mergeBreakdownPerf(hourSeries[hourKey], h);
      }
    }

    if (!isSubagent && entry.dailyUserTurns) {
      for (const [dKey, turns] of Object.entries(entry.dailyUserTurns)) {
        if (!dateSeries[dKey]) {
          dateSeries[dKey] = {
            date: dKey,
            inputTok: 0,
            outTok: 0,
            cacheRead: 0,
            thinkTok: 0,
            requests: 0,
            userTurns: 0,
            effOutTok: 0,
            effSec: 0,
            ttftSum: 0,
            ttftCount: 0,
            turnDurSum: 0,
            validTurnCount: 0,
            tpsHist: {},
            latencySamples: []
          };
        }
        dateSeries[dKey].userTurns = (dateSeries[dKey].userTurns || 0) + turns;
      }
    }

    if (!isSubagent && entry.hourlyUserTurns) {
      for (const [hKey, turns] of Object.entries(entry.hourlyUserTurns)) {
        if (!hourSeries[hKey]) {
          hourSeries[hKey] = {
            hourKey: hKey,
            inputTok: 0,
            outTok: 0,
            cacheRead: 0,
            thinkTok: 0,
            requests: 0,
            userTurns: 0,
            effOutTok: 0,
            effSec: 0,
            ttftSum: 0,
            ttftCount: 0,
            turnDurSum: 0,
            validTurnCount: 0,
            tpsHist: {}
          };
        }
        hourSeries[hKey].userTurns = (hourSeries[hKey].userTurns || 0) + turns;
      }
    }

    if (entry.models) {
      for (const [mKey, m] of Object.entries(entry.models)) {
        if (!globalModelMap[mKey]) {
          globalModelMap[mKey] = {
            modelId: m.modelId,
            modelName: m.modelName,
            inTok: 0,
            outTok: 0,
            cacheRead: 0,
            thinkTok: 0,
            streamSec: 0,
            ttftSec: 0,
            effOutTok: 0,
            effSec: 0,
            count: 0
          };
        }
        const gm = globalModelMap[mKey];
        if ((!gm.modelName || gm.modelName === 'Unknown Model') && m.modelName) {
          gm.modelName = m.modelName;
        }
        gm.inTok += m.inTok;
        gm.outTok += m.outTok;
        gm.cacheRead += m.cacheRead;
        gm.thinkTok += m.thinkTok;
        gm.streamSec += m.streamSec;
        gm.ttftSec += m.ttftSec;
        gm.effOutTok += m.effOutTok;
        gm.effSec += m.effSec;
        gm.count += m.count;
      }
    }

    if (entry.dailyModelStats) {
      for (const [dKey, dModels] of Object.entries(entry.dailyModelStats)) {
        for (const [mKey, dm] of Object.entries(dModels)) {
          const effectiveId = dm.modelId || mKey;
          const effectiveName = dm.modelName || canonicalModelName(effectiveId);
          accumulateModelDailyStat(
            globalDailyModelStats,
            dKey,
            mKey,
            effectiveId,
            effectiveName,
            dm.inTok,
            dm.outTok,
            dm.cacheRead,
            dm.thinkTok,
            dm.streamSec,
            dm.ttftSec,
            dm.effOutTok || 0,
            dm.effSec || 0,
            dm.requests,
            dm.cacheWrite || 0
          );
        }
      }
    }

    if (entry.hourlyModelStats) {
      for (const [hKey, hModels] of Object.entries(entry.hourlyModelStats)) {
        for (const [mKey, hm] of Object.entries(hModels)) {
          const effectiveId = hm.modelId || mKey;
          const effectiveName = hm.modelName || canonicalModelName(effectiveId);
          accumulateModelDailyStat(
            globalHourlyModelStats,
            hKey,
            mKey,
            effectiveId,
            effectiveName,
            hm.inTok,
            hm.outTok,
            hm.cacheRead,
            hm.thinkTok,
            hm.streamSec,
            hm.ttftSec,
            hm.effOutTok || 0,
            hm.effSec || 0,
            hm.requests,
            hm.cacheWrite || 0
          );
        }
      }
    }

    if (entry.tools) {
      for (const [tName, tCount] of Object.entries(entry.tools)) {
        globalToolsMap[tName] = (globalToolsMap[tName] || 0) + tCount;
      }
    }
    if (entry.dailyTools) {
      for (const [dKey, dTools] of Object.entries(entry.dailyTools)) {
        if (!globalDailyToolStats[dKey]) globalDailyToolStats[dKey] = {};
        for (const [tName, tCount] of Object.entries(dTools)) {
          globalDailyToolStats[dKey][tName] = (globalDailyToolStats[dKey][tName] || 0) + tCount;
        }
      }
    }
    if (entry.dailyAccountStats) {
      for (const [dateKey, dayAccounts] of Object.entries(entry.dailyAccountStats)) {
        for (const [accountKey, st] of Object.entries(dayAccounts)) {
          accumulateAccountDailyStat(
            globalDailyAccountStats,
            dateKey,
            accountKey,
            st.inTok,
            st.outTok,
            st.cacheRead,
            st.thinkTok,
            st.requests,
            rootConvId || convId,
            st.cost || 0,
            seenConvIds
          );
        }
      }
    }
    if (entry.hourlyAccountStats) {
      for (const [hourKey, hourAccounts] of Object.entries(entry.hourlyAccountStats)) {
        for (const [accountKey, st] of Object.entries(hourAccounts)) {
          accumulateAccountHourlyStat(
            globalHourlyAccountStats,
            hourKey,
            accountKey,
            st.inTok,
            st.outTok,
            st.cacheRead,
            st.thinkTok,
            st.requests,
            st.cost || 0
          );
        }
      }
    }
  }

  const totalRaw = totalIn + totalCache;
  const efficiency = totalRaw > 0 ? Math.round((totalCache / totalRaw) * 1000) / 10 : 0;
  const avgTtft = ttftCount > 0 ? Math.round((ttftSum / ttftCount) * 100) / 100 : 0;

  const avgRate = computeWeightedTps(globalEffOutTokens, globalEffSeconds);
  let p50Rate = avgRate;
  if (totalTpsCount > 0) {
    const targetIdx = Math.floor(totalTpsCount * 0.5);
    let seen = 0;
    let found = false;
    for (let v = 0; v <= TPS_HIST_FAST_MAX; v++) {
      const c = tpsCounts[v];
      if (c > 0) {
        seen += c;
        if (seen > targetIdx) {
          p50Rate = v;
          found = true;
          break;
        }
      }
    }
    if (!found && tpsOverflow) {
      const posKeys = Array.from(tpsOverflow.keys()).sort((a, b) => a - b);
      for (const k of posKeys) {
        seen += tpsOverflow.get(k) || 0;
        if (seen > targetIdx) {
          p50Rate = k;
          break;
        }
      }
    }
  }

  const avgTurnLatency =
    globalValidTurnCount > 0
      ? Math.round((globalTurnDurSum / globalValidTurnCount) * 100) / 100
      : 0;

  for (const [projKey, pStat] of Object.entries(projectStats)) {
    pStat.conversationCount = projectRootSessionIds[projKey]?.size ?? 0;
  }

  const projects = Object.values(projectStats).sort(
    (a, b) =>
      b.tokenCount - a.tokenCount ||
      b.conversationCount - a.conversationCount ||
      a.name.localeCompare(b.name)
  );

  const topProjects = projects.slice(0, 5).map((p) => ({
    projectId: p.name,
    conversationCount: p.conversationCount,
    tokenCount: p.tokenCount
  }));

  const sortedDatesDescKeys = Object.keys(dateSeries).sort();
  const latestDateKey =
    sortedDatesDescKeys.length > 0 ? sortedDatesDescKeys[sortedDatesDescKeys.length - 1] : '';
  const latencyRecentCutoffKey = latestDateKey
    ? shiftDateKey(latestDateKey, -(RECENT_LATENCY_WINDOW_DAYS - 1))
    : '';

  const timeRangeSeries = Object.values(dateSeries)
    .map((pt) => {
      if (!pt.latencySamples || pt.latencySamples.length === 0) return pt;
      const cap =
        !latencyRecentCutoffKey || pt.date >= latencyRecentCutoffKey
          ? MAX_RECENT_LATENCY_SAMPLES_PER_DAY
          : MAX_HISTORIC_LATENCY_SAMPLES_PER_DAY;
      return pt.latencySamples.length > cap
        ? { ...pt, latencySamples: downsampleLatencySamples(pt.latencySamples, cap) }
        : pt;
    })
    .sort((a, b) => a.date.localeCompare(b.date));

  const sortedHourKeys = Object.keys(hourSeries).sort();
  const latestHourDateKey =
    sortedHourKeys.length > 0 ? sortedHourKeys[sortedHourKeys.length - 1].slice(0, 10) : '';
  const hourlyCutoffDateKey = latestHourDateKey
    ? shiftDateKey(latestHourDateKey, -(HOURLY_OVERVIEW_WINDOW_DAYS - 1))
    : '';

  const hourlySeries = Object.values(hourSeries)
    .filter((h) => !hourlyCutoffDateKey || h.hourKey.slice(0, 10) >= hourlyCutoffDateKey)
    .sort((a, b) => a.hourKey.localeCompare(b.hourKey));

  if (hourlyCutoffDateKey) {
    for (const hKey of Object.keys(globalHourlyModelStats)) {
      if (hKey.slice(0, 10) < hourlyCutoffDateKey) {
        delete globalHourlyModelStats[hKey];
      }
    }
    for (const hKey of Object.keys(globalHourlyAccountStats)) {
      if (hKey.slice(0, 10) < hourlyCutoffDateKey) {
        delete globalHourlyAccountStats[hKey];
      }
    }
  }

  const modelDistribution = Object.values(globalModelMap)
    .filter(
      (m) =>
        (m.inTok + m.outTok + m.cacheRead > 0 || m.count > 0) &&
        m.modelId !== 'unknown' &&
        !m.modelName.toLowerCase().includes('unknown')
    )
    .map((m) => ({
      modelId: m.modelId,
      modelName: m.modelName,
      totalTokens: m.inTok + m.outTok + m.cacheRead,
      inputTok: m.inTok,
      outTok: m.outTok,
      cacheRead: m.cacheRead,
      thinkTok: m.thinkTok,
      requests: m.count,
      avgTps: computeWeightedTps(m.effOutTok, m.effSec),
      avgTtft: m.count > 0 ? Math.round((m.ttftSec / m.count) * 100) / 100 : 0
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens);

  const totalToolCalls = Object.values(globalToolsMap).reduce((a, b) => a + b, 0);
  const toolDistribution = Object.entries(globalToolsMap)
    .map(([rawName, count]) => {
      const info = canonicalizeTool(rawName);
      return {
        rawName,
        name: info.name,
        category: info.category,
        color: info.color,
        count,
        percentage: totalToolCalls > 0 ? Math.round((count / totalToolCalls) * 1000) / 10 : 0
      };
    })
    .sort((a, b) => b.count - a.count);

  const subagentDistribution = Object.values(globalSubagentMap).sort(
    (a, b) =>
      b.totalTokens - a.totalTokens ||
      b.runs - a.runs ||
      a.agentName.localeCompare(b.agentName)
  );

  const currentAccount = accountTracker.getCurrentAccount();
  const activeAccounts =
    typeof accountTracker.getActiveAccounts === 'function'
      ? accountTracker.getActiveAccounts()
      : currentAccount
        ? { app: currentAccount }
        : {};
  const resolveActiveClientsFor = (acc: string): AccountClientSource[] => {
    const clients: AccountClientSource[] = [];
    if (activeAccounts.app && activeAccounts.app === acc) clients.push('app');
    if (activeAccounts.cli && activeAccounts.cli === acc) clients.push('cli');
    return clients;
  };
  const liveLsEmail = quotaTracker.getLatestUserStatus()?.userStatus?.email?.trim() || null;
  const globalAccountMap: Record<string, AccountTokenStat> = {};
  const accountSessionIds: Record<string, Set<string>> = {};

  for (const dayAccounts of Object.values(globalDailyAccountStats)) {
    for (const [acc, st] of Object.entries(dayAccounts)) {
      if (!globalAccountMap[acc]) {
        const isUntracked = isUntrackedAccount(acc);
        const activeClients = isUntracked ? [] : resolveActiveClientsFor(acc);
        globalAccountMap[acc] = {
          account: acc,
          totalTokens: 0,
          cost: 0,
          inputTok: 0,
          outTok: 0,
          cacheRead: 0,
          thinkTok: 0,
          requests: 0,
          conversationCount: 0,
          isCurrent: !isUntracked && (activeClients.length > 0 || acc === currentAccount),
          ...(activeClients.length > 0 ? { activeClients } : {}),
          isUntracked
        };
        accountSessionIds[acc] = new Set<string>();
      }
      const item = globalAccountMap[acc];
      item.inputTok += st.inTok;
      item.outTok += st.outTok;
      item.cacheRead += st.cacheRead;
      item.thinkTok += st.thinkTok;
      item.totalTokens += st.inTok + st.outTok + st.cacheRead;
      item.cost = (item.cost || 0) + (st.cost || 0);
      item.requests += st.requests;
      for (const cid of st.conversationIds || []) {
        accountSessionIds[acc].add(cid);
      }
    }
  }

  for (const [acc, ids] of Object.entries(accountSessionIds)) {
    if (globalAccountMap[acc]) {
      globalAccountMap[acc].conversationCount = ids.size;
    }
  }

  const now = new Date();
  const nowMs = now.getTime();
  const nowSec = Math.floor(nowMs / 1000);

  // Collect exact step-level samples (for precision window slicing & group filtering),
  // monotonic all-time per-account group totals (for drift-free differential calibration),
  // and identify each account's most recently used modelId.
  const recentStepsByAccount = new Map<
    string,
    Array<{ ts: number; modelId: string; tokens: number; cost: number }>
  >();
  const accountGroupTotalsByAccount = new Map<
    string,
    Record<string, { tokens: number; cost: number }>
  >();
  const latestModelByAccount = new Map<string, { ts: number; modelId: string }>();

  for (const entry of entries.values()) {
    if (entry.accountGroupTotals) {
      for (const [acc, groups] of Object.entries(entry.accountGroupTotals)) {
        let accGroups = accountGroupTotalsByAccount.get(acc);
        if (!accGroups) {
          accGroups = {};
          accountGroupTotalsByAccount.set(acc, accGroups);
        }
        for (const [gKey, tot] of Object.entries(groups)) {
          if (!accGroups[gKey]) {
            accGroups[gKey] = { tokens: 0, cost: 0 };
          }
          accGroups[gKey].tokens += tot.tokens;
          accGroups[gKey].cost += tot.cost;
        }
      }
    }

    if (!entry.recentAccountSteps) continue;
    for (const st of entry.recentAccountSteps) {
      let arr = recentStepsByAccount.get(st.acc);
      if (!arr) {
        arr = [];
        recentStepsByAccount.set(st.acc, arr);
      }
      arr.push({ ts: st.ts, modelId: st.modelId, tokens: st.tokens, cost: st.cost });

      if (st.modelId && st.modelId !== 'unknown') {
        const prevLatest = latestModelByAccount.get(st.acc);
        if (!prevLatest || st.ts >= prevLatest.ts) {
          latestModelByAccount.set(st.acc, { ts: st.ts, modelId: st.modelId });
        }
      }
    }
  }

  function resolveMonotonicGroupObservation(
    accGroups: Record<string, { tokens: number; cost: number }>,
    activeGroupId?: string
  ): { tokens: number; cost: number } {
    const matchesGemini = doesModelBelongToQuotaGroup('gemini-test', activeGroupId);
    const matchesOther = doesModelBelongToQuotaGroup('claude-test', activeGroupId);
    let tokens = 0;
    let cost = 0;
    for (const [bucket, tot] of Object.entries(accGroups)) {
      if (bucket === 'gemini' && !matchesGemini) continue;
      if (bucket === 'other' && !matchesOther) continue;
      if (bucket === 'unknown' && activeGroupId && (!matchesGemini || !matchesOther)) continue;
      tokens += tot.tokens;
      cost += tot.cost;
    }
    return { tokens, cost };
  }

  function parseHourKeyInterval(hourKey: string): { startMs: number; endMs: number } {
    const [datePart, timePart] = hourKey.split(' ');
    if (!datePart || !timePart) return { startMs: 0, endMs: 0 };
    const [y, m, d] = datePart.split('-').map(Number);
    const [hr, min] = timePart.split(':').map(Number);
    const startMs = new Date(y, m - 1, d, hr, min || 0, 0).getTime();
    return { startMs, endMs: startMs + 3600 * 1000 - 1 };
  }

  function computeIntervalOverlapRatio(
    startMs: number,
    endMs: number,
    windowStartMs: number,
    windowEndMs: number
  ): number {
    const overlapStart = Math.max(startMs, windowStartMs);
    const overlapEnd = Math.min(endMs, windowEndMs);
    if (overlapEnd < overlapStart) return 0;
    const span = endMs - startMs + 1;
    if (span <= 0) return 0;
    return Math.min(1, (overlapEnd - overlapStart + 1) / span);
  }

  const liveQuotaEmails = quotaTracker.getAllLiveQuotaEmails(nowMs);

  for (const [acc, item] of Object.entries(globalAccountMap)) {
    if (!item.isUntracked) {
      const liveSource = quotaTracker.resolveLiveSourceForAccount(acc, nowMs);
      const shouldCalibrate =
        Boolean(liveSource) ||
        (liveLsEmail
          ? acc.toLowerCase() === liveLsEmail.toLowerCase()
          : Boolean(
              liveQuotaEmails.size === 0 &&
                currentAccount &&
                acc.toLowerCase() === currentAccount.toLowerCase()
            ));

      if (shouldCalibrate) {
        const cliLiveModelId =
          liveSource?.sourceKey === 'ingest:cli' &&
          liveSource.modelId &&
          liveSource.modelId !== 'unknown'
            ? liveSource.modelId
            : undefined;
        const preferredModelId =
          cliLiveModelId || latestModelByAccount.get(acc)?.modelId || liveSource?.modelId;
        const quotaWindows = quotaTracker.getActiveQuotaWindows(
          preferredModelId,
          liveSource ? liveSource.summary : undefined
        );
        const activeGroupId = quotaWindows.activeGroupId;
        const is5hFullWithoutReset =
          quotaWindows.windowStart5hMs === undefined &&
          typeof quotaWindows.frac5h === 'number' &&
          quotaWindows.frac5h >= 0.9999;
        const isWeeklyFullWithoutReset =
          quotaWindows.windowStartWeeklyMs === undefined &&
          typeof quotaWindows.fracWeekly === 'number' &&
          quotaWindows.fracWeekly >= 0.9999;
        const windowStart5hMs =
          quotaWindows.windowStart5hMs ?? (is5hFullWithoutReset ? nowMs : nowMs - 5 * 3600 * 1000);
        const windowStartWeeklyMs =
          quotaWindows.windowStartWeeklyMs ??
          (isWeeklyFullWithoutReset ? nowMs : nowMs - 7 * 86400 * 1000);
        const windowStart5hSec = Math.floor(windowStart5hMs / 1000);
        const windowStartWeeklySec = Math.floor(windowStartWeeklyMs / 1000);
        const stepCeilingSec = nowSec + 5;

        let tokens5h = 0;
        let cost5h = 0;
        let tokens7d = 0;
        let cost7d = 0;

        const accountRecentSteps = recentStepsByAccount.get(acc);
        if (accountRecentSteps && accountRecentSteps.length > 0) {
          for (const st of accountRecentSteps) {
            if (!doesModelBelongToQuotaGroup(st.modelId, activeGroupId)) continue;
            if (!is5hFullWithoutReset && st.ts >= windowStart5hSec && st.ts <= stepCeilingSec) {
              tokens5h += st.tokens;
              cost5h += st.cost;
            }
            if (
              !isWeeklyFullWithoutReset &&
              st.ts >= windowStartWeeklySec &&
              st.ts <= stepCeilingSec
            ) {
              tokens7d += st.tokens;
              cost7d += st.cost;
            }
          }
        } else {
          // Fallback for environments without step-level samples (e.g. legacy caches or mock tests).
          // Weight hourly buckets by their overlap with the exact rolling/discrete window to avoid full-hour overcounting.
          for (const hk of Object.keys(globalHourlyAccountStats)) {
            const st = globalHourlyAccountStats[hk]?.[acc];
            if (!st) continue;
            const { startMs, endMs } = parseHourKeyInterval(hk);
            if (!is5hFullWithoutReset) {
              const ratio5h = computeIntervalOverlapRatio(startMs, endMs, windowStart5hMs, nowMs);
              if (ratio5h > 0) {
                tokens5h += Math.round((st.inTok + st.outTok + st.cacheRead) * ratio5h);
                cost5h += (st.cost || 0) * ratio5h;
              }
            }
            if (!isWeeklyFullWithoutReset) {
              const ratio7d = computeIntervalOverlapRatio(
                startMs,
                endMs,
                windowStartWeeklyMs,
                nowMs
              );
              if (ratio7d > 0) {
                tokens7d += Math.round((st.inTok + st.outTok + st.cacheRead) * ratio7d);
                cost7d += (st.cost || 0) * ratio7d;
              }
            }
          }

          if (
            !isWeeklyFullWithoutReset &&
            tokens7d === 0 &&
            cost7d === 0 &&
            Object.keys(globalDailyAccountStats).length > 0
          ) {
            const startDateKey = formatLocalDateKey(new Date(windowStartWeeklyMs));
            for (const [dk, dayAccounts] of Object.entries(globalDailyAccountStats)) {
              if (dk >= startDateKey) {
                const st = dayAccounts[acc];
                if (st) {
                  tokens7d += st.inTok + st.outTok + st.cacheRead;
                  cost7d += st.cost || 0;
                }
              }
            }
          }
        }

        // Prefer monotonic all-time per-group totals so differential baselines never shrink
        // when 10-day recentAccountSteps roll over.
        let observationTokens = item.totalTokens;
        let observationCost = item.cost;
        const accGroupTotals = accountGroupTotalsByAccount.get(acc);
        if (accGroupTotals) {
          const resolved = resolveMonotonicGroupObservation(accGroupTotals, activeGroupId);
          observationTokens = resolved.tokens;
          observationCost = resolved.cost;
        } else if (accountRecentSteps && accountRecentSteps.length > 0 && activeGroupId) {
          let groupRecentTokens = 0;
          let groupRecentCost = 0;
          for (const st of accountRecentSteps) {
            if (doesModelBelongToQuotaGroup(st.modelId, activeGroupId)) {
              groupRecentTokens += st.tokens;
              groupRecentCost += st.cost;
            }
          }
          observationTokens = groupRecentTokens;
          observationCost = groupRecentCost;
        }

        const cap = quotaTracker.getAccountQuotaCapacity(
          acc,
          tokens5h,
          tokens7d,
          observationTokens,
          observationCost,
          cost5h,
          cost7d,
          true,
          preferredModelId,
          liveSource || undefined
        );
        item.quotaCapacity = cap;
        item.userTier = cap.userTier;
        item.planName = cap.planName;
        item.planDetails = cap.planDetails;
      } else {
        // Inactive account: strictly read-only snapshot.
        // Zero computation, zero calibration updates, zero cross-account contamination.
        const cap = quotaTracker.getAccountQuotaCapacity(
          acc,
          0,
          0,
          undefined,
          undefined,
          undefined,
          undefined,
          false
        );
        item.quotaCapacity = cap;
        item.userTier = cap.userTier;
        item.planName = cap.planName;
        item.planDetails = cap.planDetails;
      }
    }
  }

  const accountDistribution = Object.values(globalAccountMap).sort((a, b) => {
    if (a.isUntracked && !b.isUntracked) return 1;
    if (!a.isUntracked && b.isUntracked) return -1;
    const costDiff = (b.cost || 0) - (a.cost || 0);
    if (Math.abs(costDiff) > 0.0001) return costDiff;
    return b.totalTokens - a.totalTokens || b.requests - a.requests;
  });

  return {
    totalConversations: globalRootSessionIds.size,
    totalRequests,
    totalTokens: {
      input: totalIn,
      output: totalOut,
      cacheRead: totalCache,
      thinking: totalThink,
      total: totalIn + totalOut + totalCache
    },
    cacheEfficiency: efficiency,
    avgTtft,
    avgTokPerSec: avgRate,
    p50TokPerSec: p50Rate,
    e2eTokPerSec: p50Rate,
    avgTurnLatency,
    topProjects,
    projects,
    dailyProjectStats: globalDailyProjectStats,
    timeRangeSeries,
    hourlySeries,
    modelDistribution,
    dailyModelStats: globalDailyModelStats,
    hourlyModelStats: globalHourlyModelStats,
    toolDistribution,
    dailyToolStats: globalDailyToolStats,
    subagentDistribution,
    dailySubagentStats: globalDailySubagentStats,
    accountDistribution,
    dailyAccountStats: globalDailyAccountStats,
    hourlyAccountStats: globalHourlyAccountStats
  };
}
