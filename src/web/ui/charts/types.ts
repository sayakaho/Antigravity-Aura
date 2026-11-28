export interface TimelineBarItem {
  label: string;
  sublabel?: string;
  inTok: number;
  cacheRead: number;
  outTok: number;
  thinkTok: number;
  requests: number;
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
}
