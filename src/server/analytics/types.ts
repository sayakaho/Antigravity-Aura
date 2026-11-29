import type {
  AccountDailyStat,
  AccountHourlyStat,
  HarnessId,
  ModelDailyStat,
  RangePerfFields,
  TurnLatencySample
} from '../../types';

export interface TokenBreakdown extends RangePerfFields {
  inTok: number;
  outTok: number;
  cacheRead: number;
  thinkTok?: number;
  requests: number;
}

export interface ModelBucket {
  modelId: string;
  modelName: string;
  inTok: number;
  outTok: number;
  cacheRead: number;
  cacheWrite?: number;
  thinkTok: number;
  streamSec: number;
  ttftSec: number;
  effOutTok: number;
  effSec: number;
  count: number;
}

export interface AccountStepSample {
  ts: number;
  acc: string;
  modelId: string;
  tokens: number;
  cost: number;
}

export interface GroupTokenCostTotal {
  tokens: number;
  cost: number;
}

export interface CacheEntry {
  sig: string;
  source?: HarnessId;
  inTok: number;
  outTok: number;
  cacheRead: number;
  thinkTok: number;
  ttft: number;
  ttftSum?: number;
  ttftCount?: number;
  stream: number;
  reqCount: number;
  lastModified: number;
  dailyBreakdown?: Record<string, TokenBreakdown>;
  hourlyBreakdown?: Record<string, TokenBreakdown>;
  models?: Record<string, ModelBucket>;
  dailyModelStats?: Record<string, Record<string, ModelDailyStat>>;
  hourlyModelStats?: Record<string, Record<string, ModelDailyStat>>;
  tools?: Record<string, number>;
  dailyTools?: Record<string, Record<string, number>>;
  dailyUserTurns?: Record<string, number>;
  hourlyUserTurns?: Record<string, number>;
  dailyLatencySamples?: Record<string, TurnLatencySample[]>;
  effOutTok?: number;
  effSec?: number;
  tpsList?: number[];
  turnDurSum?: number;
  validTurnCount?: number;
  dailyAccountStats?: Record<string, Record<string, AccountDailyStat>>;
  hourlyAccountStats?: Record<string, Record<string, AccountHourlyStat>>;
  accountGroupTotals?: Record<string, Record<string, GroupTokenCostTotal>>;
  recentAccountSteps?: AccountStepSample[];
}

export interface AnalyticsCache {
  version: number;
  sessions: Record<string, CacheEntry>;
}
