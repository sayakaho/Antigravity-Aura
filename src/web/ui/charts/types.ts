export type TimelineMetricMode = 'tokens' | 'cost' | 'requests';
export type TimelineStackMode = 'mix' | 'models' | 'accounts';

export interface TimelineDimensionEntry {
  key: string;
  label: string;
  color: string;
  tokens: number;
  requests: number;
  cost: number;
}

export interface TimelineBarItem {
  label: string;
  sublabel?: string;
  inTok: number;
  cacheRead: number;
  outTok: number;
  thinkTok: number;
  requests: number;
  cost?: number;
  models?: TimelineDimensionEntry[];
  accounts?: TimelineDimensionEntry[];
  tps?: number;
  ttft?: number;
  cacheHitPct?: number | null;
  isBreak?: boolean;
}

export interface DonutSliceItem {
  key: string;
  label: string;
  value: number;
  color: string;
  subtext?: string;
  formattedValue?: string;
}
