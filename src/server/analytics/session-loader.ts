import { AccountTracker } from '../account-tracker';
import { computeStepCostUsd, getModelPricingRates, resolveCanonicalModelId } from '../../shared/catalog';
import { formatLocalDateAndHourKeys } from '../../shared/format';
import { computeStepTps } from '../../shared/tps';
import type {
  AccountDailyStat,
  AccountHourlyStat,
  HarnessId,
  ModelDailyStat,
  TimedSpeedSample,
  TurnLatencySample
} from '../../types';
import type { HarnessSessionPayload } from '../../harness/types';
import type {
  AccountStepSample,
  CacheEntry,
  GroupTokenCostTotal,
  ModelBucket,
  TokenBreakdown
} from './types';

export type { CacheEntry, ModelBucket, TokenBreakdown };

const MAX_SESSION_DAY_LATENCY_SAMPLES = 60;
const MAX_HISTORIC_SESSION_DAY_LATENCY_SAMPLES = 24;

export function shiftDateKey(dateKey: string, deltaDays: number): string {
  const parts = dateKey.split('-');
  if (parts.length !== 3) return dateKey;
  const ms =
    Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])) + deltaDays * 86_400_000;
  if (!Number.isFinite(ms)) return dateKey;
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function downsampleSessionDayLatencySamples(
  samples: TurnLatencySample[],
  maxPoints = MAX_SESSION_DAY_LATENCY_SAMPLES
): TurnLatencySample[] {
  if (samples.length <= maxPoints) return samples;
  if (maxPoints <= 1) return [samples[0]];
  const out: TurnLatencySample[] = [];
  const lastIdx = samples.length - 1;
  for (let i = 0; i < maxPoints; i++) {
    const idx = Math.round((i * lastIdx) / (maxPoints - 1));
    out.push(samples[idx]);
  }
  return out;
}

export function capDailyLatencySamplesMap(
  map: Record<string, TurnLatencySample[]>,
  maxPerDay = MAX_SESSION_DAY_LATENCY_SAMPLES,
  recentCutoffDateKey?: string,
  historicMaxPerDay = MAX_HISTORIC_SESSION_DAY_LATENCY_SAMPLES
): boolean {
  let modified = false;
  for (const [dateKey, list] of Object.entries(map)) {
    if (!Array.isArray(list)) continue;
    const cap =
      recentCutoffDateKey && dateKey < recentCutoffDateKey ? historicMaxPerDay : maxPerDay;
    if (list.length > cap) {
      map[dateKey] = downsampleSessionDayLatencySamples(list, cap);
      modified = true;
    }
  }
  return modified;
}

export function pruneOldHourlyRecords(
  map: Record<string, unknown> | undefined,
  cutoffDateKey: string
): boolean {
  if (!map || !cutoffDateKey) return false;
  let modified = false;
  for (const hourKey of Object.keys(map)) {
    if (hourKey.slice(0, 10) < cutoffDateKey) {
      delete map[hourKey];
      modified = true;
    }
  }
  return modified;
}

export function createEmptyBreakdown(): TokenBreakdown {
  return {
    inTok: 0,
    outTok: 0,
    cacheRead: 0,
    thinkTok: 0,
    requests: 0,
    effOutTok: 0,
    effSec: 0,
    ttftSum: 0,
    ttftCount: 0,
    turnDurSum: 0,
    validTurnCount: 0,
    tpsHist: {}
  };
}

export function createEmptyModelDailyStat(modelId: string, modelName = ''): ModelDailyStat {
  return {
    modelId,
    modelName: modelName || undefined,
    inTok: 0,
    outTok: 0,
    cacheRead: 0,
    thinkTok: 0,
    streamSec: 0,
    ttftSec: 0,
    effOutTok: 0,
    effSec: 0,
    requests: 0
  };
}

export function recordStepIntoBreakdown(
  bucket: TokenBreakdown,
  inTok: number,
  outTok: number,
  cacheRead: number,
  thinkTok: number,
  ttftSec: number,
  stepEffOut: number,
  stepEffSec: number,
  hasValidTps: boolean,
  roundedTps: number,
  totDur: number
): void {
  bucket.inTok += inTok;
  bucket.outTok += outTok;
  bucket.cacheRead += cacheRead;
  bucket.thinkTok = (bucket.thinkTok || 0) + thinkTok;
  bucket.requests += 1;
  if (ttftSec > 0) {
    bucket.ttftSum = (bucket.ttftSum || 0) + ttftSec;
    bucket.ttftCount = (bucket.ttftCount || 0) + 1;
  }
  if (outTok > 0 && totDur > 0) {
    bucket.turnDurSum = (bucket.turnDurSum || 0) + totDur;
    bucket.validTurnCount = (bucket.validTurnCount || 0) + 1;
  }
  if (hasValidTps) {
    bucket.effOutTok = (bucket.effOutTok || 0) + stepEffOut;
    bucket.effSec = (bucket.effSec || 0) + stepEffSec;
    if (!bucket.tpsHist) bucket.tpsHist = {};
    const key = String(roundedTps);
    bucket.tpsHist[key] = (bucket.tpsHist[key] || 0) + 1;
  }
}

export function accumulateModelDailyStat(
  targetMap: Record<string, Record<string, ModelDailyStat>>,
  key: string,
  modelKey: string,
  modelId: string,
  modelName: string,
  inTok: number,
  outTok: number,
  cacheRead: number,
  thinkTok: number,
  streamSec: number,
  ttftSec: number,
  effOutTok: number,
  effSec: number,
  requests: number,
  cacheWrite = 0
): void {
  if (!targetMap[key]) targetMap[key] = {};
  if (!targetMap[key][modelKey]) {
    targetMap[key][modelKey] = createEmptyModelDailyStat(modelId, modelName);
  }
  const st = targetMap[key][modelKey];
  if ((!st.modelName || st.modelName === 'Unknown Model') && modelName) {
    st.modelName = modelName;
  }
  st.inTok += inTok;
  st.outTok += outTok;
  st.cacheRead += cacheRead;
  if (cacheWrite > 0) {
    st.cacheWrite = (st.cacheWrite || 0) + cacheWrite;
  }
  st.thinkTok += thinkTok;
  st.streamSec += streamSec;
  st.ttftSec += ttftSec;
  st.effOutTok = (st.effOutTok || 0) + effOutTok;
  st.effSec = (st.effSec || 0) + effSec;
  st.requests += requests;
}

export function accumulateAccountDailyStat(
  target: Record<string, Record<string, AccountDailyStat>>,
  dateKey: string,
  account: string,
  inTok: number,
  outTok: number,
  cacheRead: number,
  thinkTok: number,
  requests: number,
  cascadeId?: string,
  cost = 0,
  seen?: WeakMap<string[], Set<string>>
): void {
  if (!target[dateKey]) target[dateKey] = {};
  if (!target[dateKey][account]) {
    target[dateKey][account] = {
      account,
      cost: 0,
      inTok: 0,
      outTok: 0,
      cacheRead: 0,
      thinkTok: 0,
      requests: 0,
      conversationIds: []
    };
  }
  const item = target[dateKey][account];
  item.cost = (item.cost || 0) + cost;
  item.inTok += inTok;
  item.outTok += outTok;
  item.cacheRead += cacheRead;
  item.thinkTok += thinkTok;
  item.requests += requests;
  if (cascadeId) {
    if (seen) {
      let set = seen.get(item.conversationIds);
      if (!set) {
        set = new Set(item.conversationIds);
        seen.set(item.conversationIds, set);
      }
      if (!set.has(cascadeId)) {
        set.add(cascadeId);
        item.conversationIds.push(cascadeId);
      }
    } else if (!item.conversationIds.includes(cascadeId)) {
      item.conversationIds.push(cascadeId);
    }
  }
}

export function accumulateAccountHourlyStat(
  target: Record<string, Record<string, AccountHourlyStat>>,
  hourKey: string,
  account: string,
  inTok: number,
  outTok: number,
  cacheRead: number,
  thinkTok: number,
  requests: number,
  cost = 0
): void {
  if (!target[hourKey]) target[hourKey] = {};
  if (!target[hourKey][account]) {
    target[hourKey][account] = {
      account,
      cost: 0,
      inTok: 0,
      outTok: 0,
      cacheRead: 0,
      thinkTok: 0,
      requests: 0
    };
  }
  const item = target[hourKey][account];
  item.cost = (item.cost || 0) + cost;
  item.inTok += inTok;
  item.outTok += outTok;
  item.cacheRead += cacheRead;
  item.thinkTok += thinkTok;
  item.requests += requests;
}

export function parseEpochSecFromIso(isoStr?: string): number {
  if (!isoStr) return 0;
  const ms = Date.parse(isoStr);
  return Number.isFinite(ms) && ms > 1_000_000_000_000 ? Math.floor(ms / 1000) : 0;
}

export function buildCacheEntryFromPayload(
  payload: HarnessSessionPayload,
  sig: string,
  accountTracker: AccountTracker,
  lastModifiedTime?: string,
  source: HarnessId = 'app'
): CacheEntry {
  const stMtimeMs = payload.lastModifiedMs ?? Date.now();
  const fallbackDate = lastModifiedTime ? new Date(lastModifiedTime) : new Date(stMtimeMs);
  const fallbackTsSec =
    parseEpochSecFromIso(lastModifiedTime) || Math.floor(stMtimeMs / 1000);

  const tools: Record<string, number> = {};
  const dailyTools: Record<string, Record<string, number>> = {};
  const dailyUserTurns: Record<string, number> = {};
  const hourlyUserTurns: Record<string, number> = {};

  for (const turnTs of payload.userTurnTimestamps) {
    const stepDate = turnTs > 1_000_000_000 ? new Date(turnTs * 1000) : fallbackDate;
    const { dateKey, hourKey } = formatLocalDateAndHourKeys(stepDate);
    dailyUserTurns[dateKey] = (dailyUserTurns[dateKey] || 0) + 1;
    hourlyUserTurns[hourKey] = (hourlyUserTurns[hourKey] || 0) + 1;
  }

  for (const te of payload.toolEvents) {
    tools[te.rawName] = (tools[te.rawName] || 0) + 1;
    const stepDate = te.ts > 1_000_000_000 ? new Date(te.ts * 1000) : fallbackDate;
    const { dateKey } = formatLocalDateAndHourKeys(stepDate);
    if (!dailyTools[dateKey]) dailyTools[dateKey] = {};
    dailyTools[dateKey][te.rawName] = (dailyTools[dateKey][te.rawName] || 0) + 1;
  }

  let sIn = 0;
  let sOut = 0;
  let sCache = 0;
  let sThink = 0;
  let sTtft = 0;
  let sTtftCount = 0;
  let sStream = 0;
  let count = 0;
  let sEffOut = 0;
  let sEffSec = 0;
  let sTurnDurSum = 0;
  let sValidTurnCount = 0;
  const dailyBreakdown: Record<string, TokenBreakdown> = {};
  const hourlyBreakdown: Record<string, TokenBreakdown> = {};
  const dailyLatencySamples: Record<string, TurnLatencySample[]> = {};
  const models: Record<string, ModelBucket> = {};
  const dailyModelStats: Record<string, Record<string, ModelDailyStat>> = {};
  const hourlyModelStats: Record<string, Record<string, ModelDailyStat>> = {};
  const dailyAccountStats: Record<string, Record<string, AccountDailyStat>> = {};
  const hourlyAccountStats: Record<string, Record<string, AccountHourlyStat>> = {};
  const accountGroupTotals: Record<string, Record<string, GroupTokenCostTotal>> = {};
  const recentAccountSteps: AccountStepSample[] = [];
  const recentCutoffSec = Math.floor(Date.now() / 1000) - 10 * 86400;

  for (const step of payload.steps) {
    sIn += step.inTok;
    sOut += step.outTok;
    sCache += step.cacheRead;
    sThink += step.thinkTok;
    if (step.ttftSec > 0) {
      sTtft += step.ttftSec;
      sTtftCount++;
    }
    sStream += step.streamSec;
    count++;

    const tpsRes = computeStepTps(step.outTok, step.ttftSec, step.streamSec, step.totDur);
    const stepEffOut = step.outTok > 0 && tpsRes.effectiveSec > 0 ? step.outTok : 0;
    const stepEffSec = stepEffOut > 0 ? tpsRes.effectiveSec : 0;
    const hasValidTps = stepEffSec > 0 && tpsRes.displayTps > 0;
    const roundedTps = hasValidTps ? Math.round(tpsRes.displayTps) : 0;

    if (step.outTok > 0 && tpsRes.totDur > 0) {
      sTurnDurSum += tpsRes.totDur;
      sValidTurnCount++;
    }
    if (hasValidTps) {
      sEffOut += stepEffOut;
      sEffSec += stepEffSec;
    }

    const turnTs = step.ts > 1_000_000_000 ? step.ts : fallbackTsSec;
    const turnDate = turnTs > 1_000_000_000 ? new Date(turnTs * 1000) : fallbackDate;
    const { dateKey, hourKey } = formatLocalDateAndHourKeys(turnDate);

    const turnDur = tpsRes.totDur > 0 ? tpsRes.totDur : step.ttftSec + step.streamSec;
    if (step.ttftSec > 0 && turnDur > 0) {
      if (!dailyLatencySamples[dateKey]) dailyLatencySamples[dateKey] = [];
      dailyLatencySamples[dateKey].push({
        ts: turnTs > 1_000_000_000 ? turnTs : 0,
        ttft: Math.round(step.ttftSec * 100) / 100,
        totDur: Math.round(turnDur * 100) / 100,
        stream: Math.round(step.streamSec * 100) / 100,
        outTok: step.outTok,
        speed: Math.round(tpsRes.displayTps)
      });
    }

    if (!dailyBreakdown[dateKey]) dailyBreakdown[dateKey] = createEmptyBreakdown();
    recordStepIntoBreakdown(
      dailyBreakdown[dateKey],
      step.inTok,
      step.outTok,
      step.cacheRead,
      step.thinkTok,
      step.ttftSec,
      stepEffOut,
      stepEffSec,
      hasValidTps,
      roundedTps,
      tpsRes.totDur
    );

    if (!hourlyBreakdown[hourKey]) hourlyBreakdown[hourKey] = createEmptyBreakdown();
    recordStepIntoBreakdown(
      hourlyBreakdown[hourKey],
      step.inTok,
      step.outTok,
      step.cacheRead,
      step.thinkTok,
      step.ttftSec,
      stepEffOut,
      stepEffSec,
      hasValidTps,
      roundedTps,
      tpsRes.totDur
    );

    const modelKey = resolveCanonicalModelId(step.modelId, step.modelName);
    if (!models[modelKey]) {
      models[modelKey] = {
        modelId: modelKey,
        modelName: step.modelName,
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
    const mb = models[modelKey];
    mb.inTok += step.inTok;
    mb.outTok += step.outTok;
    mb.cacheRead += step.cacheRead;
    if (step.cacheWrite) {
      mb.cacheWrite = (mb.cacheWrite || 0) + step.cacheWrite;
    }
    mb.thinkTok += step.thinkTok;
    mb.streamSec += step.streamSec;
    mb.ttftSec += step.ttftSec;
    mb.effOutTok += stepEffOut;
    mb.effSec += stepEffSec;
    mb.count += 1;

    accumulateModelDailyStat(
      dailyModelStats,
      dateKey,
      modelKey,
      modelKey,
      step.modelName,
      step.inTok,
      step.outTok,
      step.cacheRead,
      step.thinkTok,
      step.streamSec,
      step.ttftSec,
      stepEffOut,
      stepEffSec,
      1,
      step.cacheWrite || 0
    );
    accumulateModelDailyStat(
      hourlyModelStats,
      hourKey,
      modelKey,
      modelKey,
      step.modelName,
      step.inTok,
      step.outTok,
      step.cacheRead,
      step.thinkTok,
      step.streamSec,
      step.ttftSec,
      stepEffOut,
      stepEffSec,
      1,
      step.cacheWrite || 0
    );

    const stepTs = turnTs > 1_000_000_000 ? turnTs : Math.floor(turnDate.getTime() / 1000);
    const account =
      step.account ||
      (source === 'app' || source === 'cli'
        ? accountTracker.matchAccountForTimestamp(stepTs, source)
        : 'untracked');
    const modelRates = getModelPricingRates(modelKey, step.modelName);
    const stepCost = computeStepCostUsd(
      modelRates,
      step.inTok,
      step.outTok,
      step.cacheRead,
      step.cacheWrite || 0
    );

    accumulateAccountDailyStat(
      dailyAccountStats,
      dateKey,
      account,
      step.inTok,
      step.outTok,
      step.cacheRead,
      step.thinkTok,
      1,
      undefined,
      stepCost
    );
    accumulateAccountHourlyStat(
      hourlyAccountStats,
      hourKey,
      account,
      step.inTok,
      step.outTok,
      step.cacheRead,
      step.thinkTok,
      1,
      stepCost
    );
    const stepTokens = step.inTok + step.outTok + step.cacheRead;
    const groupBucket =
      modelKey === 'unknown'
        ? 'unknown'
        : modelKey.toLowerCase().includes('gemini')
          ? 'gemini'
          : 'other';
    if (!accountGroupTotals[account]) accountGroupTotals[account] = {};
    if (!accountGroupTotals[account][groupBucket]) {
      accountGroupTotals[account][groupBucket] = { tokens: 0, cost: 0 };
    }
    accountGroupTotals[account][groupBucket].tokens += stepTokens;
    accountGroupTotals[account][groupBucket].cost += stepCost;

    if (stepTs >= recentCutoffSec) {
      recentAccountSteps.push({
        ts: stepTs,
        acc: account,
        modelId: modelKey,
        tokens: stepTokens,
        cost: stepCost
      });
    }
  }

  capDailyLatencySamplesMap(dailyLatencySamples);

  return {
    sig,
    source,
    inTok: sIn,
    outTok: sOut,
    cacheRead: sCache,
    thinkTok: sThink,
    ttft: sTtftCount > 0 ? sTtft / sTtftCount : 0,
    ttftSum: sTtft,
    ttftCount: sTtftCount,
    stream: sStream,
    reqCount: count || 1,
    lastModified: stMtimeMs,
    dailyBreakdown,
    hourlyBreakdown,
    models,
    dailyModelStats,
    hourlyModelStats,
    dailyAccountStats,
    hourlyAccountStats,
    accountGroupTotals,
    recentAccountSteps,
    tools,
    dailyTools,
    dailyUserTurns,
    hourlyUserTurns,
    dailyLatencySamples,
    effOutTok: sEffOut,
    effSec: sEffSec,
    turnDurSum: sTurnDurSum,
    validTurnCount: sValidTurnCount
  };
}

export function extractTimedSamplesFromPayload(
  payload: HarnessSessionPayload,
  fallbackTsSec = 0
): TimedSpeedSample[] {
  const samples: TimedSpeedSample[] = [];
  for (const step of payload.steps) {
    const tpsRes = computeStepTps(step.outTok, step.ttftSec, step.streamSec, step.totDur);
    const stepEffOut = step.outTok > 0 && tpsRes.effectiveSec > 0 ? step.outTok : 0;
    const stepEffSec = stepEffOut > 0 ? tpsRes.effectiveSec : 0;
    if (stepEffOut <= 0 || stepEffSec <= 0 || tpsRes.displayTps <= 0) continue;

    const modelKey = resolveCanonicalModelId(step.modelId, step.modelName);
    if (modelKey === 'unknown' || step.modelName.toLowerCase().includes('unknown')) continue;

    const ts = step.ts > 1_000_000_000 ? step.ts : fallbackTsSec;
    if (!ts || ts <= 1_000_000_000) continue;

    samples.push({
      ts,
      modelId: modelKey,
      modelName: step.modelName,
      effOutTok: stepEffOut,
      effSec: stepEffSec
    });
  }
  return samples;
}
