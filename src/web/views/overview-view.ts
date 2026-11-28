import { css, html, LitElement } from 'lit';
import '@m3e/web/button';
import '@m3e/web/card';
import '@m3e/web/chips';
import '@m3e/web/loading-indicator';
import '@m3e/web/segmented-button';
import {
  createTimeFilterContext,
  getRangeDisplayTitle,
  type TimeRangeOption
} from '../../panel/analytics/time-range';
import { buildSessionOverviewSeries } from '../../shared/cache-health';
import { canonicalizeTool, getModelColor, getModelPricingRates } from '../../shared/catalog';
import {
  formatCompactNumber,
  formatDateLabel,
  formatFullNumber
} from '../../shared/format';
import { computeBucketTps, computeStepTps, computeWeightedTps } from '../../shared/tps';
import type {
  GlobalAnalyticsOverview,
  SessionAnalyticsData
} from '../../types';
import type { DonutSliceItem, TimelineBarItem } from '../components/charts';
import '../components/charts';
import type { AuraWebDataClient } from '../data-client';

const RANGE_OPTIONS: Array<{ val: TimeRangeOption; label: string }> = [
  { val: 'session', label: 'Session' },
  { val: 'today', label: 'Today' },
  { val: 'yesterday', label: 'Yesterday' },
  { val: 'this-week', label: 'This Week' },
  { val: 'this-month', label: 'This Month' },
  { val: 'last-7-days', label: '7 Days' },
  { val: 'last-30-days', label: '30 Days' },
  { val: 'custom', label: 'Custom' }
];

const ACCOUNT_PALETTE = ['#D97757', '#3B82F6', '#10B981', '#8B5CF6', '#F59E0B', '#EC4899'];

export class AuraOverviewViewElement extends LitElement {
  static properties = {
    client: { type: Object },
    overview: { type: Object },
    sessionData: { type: Object },
    loading: { type: Boolean },
    range: { type: String },
    customStart: { type: String },
    customEnd: { type: String },
    projectScope: { type: String },
    accountScope: { type: String },
    hoverModelKey: { type: String, state: true },
    hoverToolKey: { type: String, state: true },
    hoverAccountKey: { type: String, state: true },
    hoverTokenMixKey: { type: String, state: true }
  };

  static styles = css`
    :host {
      display: block;
    }
    *,
    *::before,
    *::after {
      box-sizing: border-box;
    }
    .toolbar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 14px;
      flex-wrap: wrap;
      margin-bottom: 18px;
    }
    .seg-scroll {
      max-width: 100%;
      overflow-x: auto;
      scrollbar-width: none;
    }
    .seg-scroll::-webkit-scrollbar {
      display: none;
    }
    .custom-dates {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      background: var(--md-sys-color-surface-container);
      padding: 6px 12px;
      border-radius: 9999px;
    }
    .custom-dates input {
      border: none;
      background: transparent;
      color: var(--md-sys-color-on-surface);
      font: inherit;
      font-size: 13px;
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
      gap: 12px;
      margin-bottom: 18px;
    }
    .kpi-card {
      background: var(--md-sys-color-surface-container-low);
      border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 28%, transparent);
      border-radius: var(--aura-shape-xl, 28px);
      padding: 18px 20px;
      transition: transform 220ms var(--aura-spring, ease), background 180ms ease;
    }
    .kpi-card:hover {
      transform: translateY(-2px);
      background: var(--md-sys-color-surface-container);
    }
    .kpi-label {
      font-size: 11.5px;
      font-weight: 700;
      color: var(--md-sys-color-on-surface-variant);
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }
    .kpi-val {
      font-size: 27px;
      font-weight: 800;
      line-height: 1.15;
      margin: 6px 0 4px 0;
      color: var(--md-sys-color-on-surface);
      letter-spacing: -0.025em;
    }
    .kpi-sub {
      font-size: 12px;
      color: var(--md-sys-color-on-surface-variant);
    }
    .stack {
      display: flex;
      flex-direction: column;
      gap: 18px;
    }
    .two-col {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(380px, 1fr));
      gap: 18px;
    }
    @media (max-width: 520px) {
      .two-col {
        grid-template-columns: minmax(0, 1fr);
      }
    }
    .card-panel {
      background: var(--md-sys-color-surface-container-low);
      border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 28%, transparent);
      border-radius: var(--aura-shape-xl, 28px);
      padding: 20px 24px;
      min-width: 0;
    }
    .card-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      margin-bottom: 16px;
      flex-wrap: wrap;
    }
    .card-title {
      font-size: 15.5px;
      font-weight: 700;
      margin: 0;
      color: var(--md-sys-color-on-surface);
      letter-spacing: -0.01em;
    }
    .card-desc {
      font-size: 12px;
      color: var(--md-sys-color-on-surface-variant);
      margin-top: 2px;
    }
    .donut-split {
      display: flex;
      align-items: center;
      gap: 24px;
      flex-wrap: wrap;
    }
    .donut-legend-list {
      flex: 1 1 280px;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .legend-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      padding: 9px 12px;
      border-radius: 14px;
      background: var(--md-sys-color-surface-container);
      transition: background 140ms ease, transform 160ms var(--aura-spring, ease);
    }
    .legend-row.clickable {
      cursor: pointer;
    }
    .legend-row:hover,
    .legend-row.active {
      background: var(--md-sys-color-surface-container-high);
    }
    .legend-row.clickable:hover {
      transform: translateX(2px);
    }
    .legend-left {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .swatch-dot {
      width: 10px;
      height: 10px;
      border-radius: 9999px;
      flex-shrink: 0;
    }
    .legend-main {
      min-width: 0;
    }
    .legend-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--md-sys-color-on-surface);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .legend-sub {
      font-size: 11.5px;
      color: var(--md-sys-color-on-surface-variant);
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 2px;
    }
    .legend-right {
      text-align: right;
      flex-shrink: 0;
    }
    .legend-val {
      font-size: 13px;
      font-weight: 700;
      color: var(--md-sys-color-on-surface);
    }
    .legend-pct {
      font-size: 11px;
      color: var(--md-sys-color-on-surface-variant);
    }
    .rank-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .rank-row {
      display: flex;
      flex-direction: column;
      gap: 5px;
      padding: 10px 14px;
      border-radius: 14px;
      background: var(--md-sys-color-surface-container);
      cursor: pointer;
      transition: background 140ms ease;
    }
    .rank-row:hover {
      background: var(--md-sys-color-surface-container-high);
    }
    .rank-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      font-size: 13px;
      font-weight: 600;
    }
    .rank-track {
      height: 3px;
      border-radius: 9999px;
      background: var(--md-sys-color-surface-container-highest);
      overflow: hidden;
    }
    .rank-fill {
      height: 100%;
      border-radius: 9999px;
      background: var(--md-sys-color-primary);
    }
    .loading-box {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 12px;
      padding: 64px;
      color: var(--md-sys-color-on-surface-variant);
    }
  `;

  declare client: AuraWebDataClient;
  declare overview: GlobalAnalyticsOverview | null;
  declare sessionData: SessionAnalyticsData | null;
  declare loading: boolean;
  declare range: TimeRangeOption;
  declare customStart: string;
  declare customEnd: string;
  declare projectScope: 'follow' | 'all-time';
  declare accountScope: 'follow' | 'all-time';
  declare hoverModelKey: string;
  declare hoverToolKey: string;
  declare hoverAccountKey: string;
  declare hoverTokenMixKey: string;

  constructor() {
    super();
    this.overview = null;
    this.sessionData = null;
    this.loading = false;
    this.range = 'last-7-days';
    this.customStart = '';
    this.customEnd = '';
    this.projectScope = 'follow';
    this.accountScope = 'follow';
    this.hoverModelKey = '';
    this.hoverToolKey = '';
    this.hoverAccountKey = '';
    this.hoverTokenMixKey = '';
  }

  private onRangeSelect(next: TimeRangeOption) {
    this.range = next;
    if (next === 'custom' && (!this.customStart || !this.customEnd)) {
      const ctx = createTimeFilterContext('last-7-days');
      this.customStart = ctx.startDate;
      this.customEnd = ctx.endDate;
    }
  }

  private filterRequests(detail: Record<string, string>) {
    this.dispatchEvent(
      new CustomEvent('filter-requests', {
        detail,
        bubbles: true,
        composed: true
      })
    );
  }

  private computeViewModel() {
    const ov = this.overview;
    if (!ov) return null;

    const timeCtx = createTimeFilterContext(this.range, this.customStart, this.customEnd);
    const dateSet = new Set(timeCtx.dates);

    if (this.range === 'session') {
      const sess = this.sessionData;
      const steps = sess?.steps || [];
      const series = buildSessionOverviewSeries(steps);
      const bars: TimelineBarItem[] = series.map((st, idx) => ({
        label: `#${idx + 1}`,
        sublabel: `Step ${st.idx}`,
        inTok: st.inTok,
        cacheRead: st.cacheRead,
        outTok: st.outTok,
        thinkTok: st.thinkTok,
        requests: 1,
        tps: Math.round(computeStepTps(st.outTok, st.ttft, st.stream, st.totDur).displayTps),
        ttft: st.ttft,
        cacheHitPct: st.cacheHitRate,
        isBreak: st.isCacheBreak
      }));

      const models = (sess?.models || []).map((m) => {
        const rates = getModelPricingRates(m.modelId, m.modelName);
        const cost =
          (m.inputTok * rates.inputRate +
            m.outTok * rates.outputRate +
            m.cacheRead * rates.cacheRate) /
          1_000_000;
        return { ...m, cost };
      });
      const totalCost = models.reduce((a, b) => a + b.cost, 0);

      const speedSeries = (sess?.speedTimeline?.slots || []).map((slot) => {
        const d = new Date(slot.bucketStartSec * 1000);
        const label = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        const modelMap: Record<string, { modelName: string; tps: number }> = {};
        for (const [mId, st] of Object.entries(slot.models)) {
          modelMap[mId] = {
            modelName: st.modelName,
            tps: computeWeightedTps(st.effOutTok, st.effSec)
          };
        }
        return { label, models: modelMap };
      });

      const scatterSamples = steps
        .filter((s) => s.ttft > 0 && s.totDur > 0)
        .map((s) => ({
          ttft: Math.round(s.ttft * 100) / 100,
          totDur: Math.round(s.totDur * 100) / 100,
          outTok: s.outTok,
          speed: Math.round(computeStepTps(s.outTok, s.ttft, s.stream, s.totDur).displayTps)
        }));

      return {
        timeCtx,
        tokens: sess?.totalTokens || { input: 0, output: 0, cacheRead: 0, thinking: 0, total: 0 },
        requests: sess?.totalRequests || 0,
        turns: sess?.sessionTurns || 0,
        cacheEff: sess?.cacheEfficiency || 0,
        avgTps: sess?.avgTokPerSec || 0,
        p50Tps: sess?.p50TokPerSec || 0,
        avgTtft: sess?.avgTtft || 0,
        avgDur: sess?.avgTurnLatency || 0,
        totalCost,
        bars,
        showCacheOverlay: true,
        models,
        speedSeries,
        scatterSamples,
        tools: sess?.tools || [],
        subagents: sess?.subagents?.items || [],
        projects: sess?.project
          ? [
              {
                projectKey: sess.project.projectKey,
                name: sess.project.name,
                displayPath: sess.project.displayPath,
                totalTokens: sess.totalTokens.total,
                requests: sess.totalRequests,
                conversations: 1
              }
            ]
          : [],
        accounts: sess?.accounts || []
      };
    }

    const isHourly = this.range === 'today' || this.range === 'yesterday';
    let inTok = 0;
    let outTok = 0;
    let cacheRead = 0;
    let thinkTok = 0;
    let requests = 0;
    let turns = 0;
    let effOut = 0;
    let effSec = 0;
    let ttftSum = 0;
    let ttftCount = 0;
    let durSum = 0;
    let durCount = 0;
    const scatterSamples: Array<{ ttft: number; totDur: number; outTok: number; speed: number }> = [];
    const bars: TimelineBarItem[] = [];

    if (isHourly && ov.hourlySeries) {
      const targetDate = timeCtx.startDate;
      const hourMap = new Map<string, (typeof ov.hourlySeries)[number]>();
      for (const h of ov.hourlySeries) {
        if (h.hourKey.startsWith(targetDate)) {
          hourMap.set(h.hourKey.slice(11, 13), h);
        }
      }
      for (let hr = 0; hr < 24; hr++) {
        const hh = String(hr).padStart(2, '0');
        const h = hourMap.get(hh);
        if (h) {
          inTok += h.inputTok;
          outTok += h.outTok;
          cacheRead += h.cacheRead;
          thinkTok += h.thinkTok || 0;
          requests += h.requests;
          turns += h.userTurns || 0;
          effOut += h.effOutTok || 0;
          effSec += h.effSec || 0;
          ttftSum += h.ttftSum || 0;
          ttftCount += h.ttftCount || 0;
          durSum += h.turnDurSum || 0;
          durCount += h.validTurnCount || 0;
        }
        bars.push({
          label: `${hh}:00`,
          inTok: h?.inputTok || 0,
          cacheRead: h?.cacheRead || 0,
          outTok: h?.outTok || 0,
          thinkTok: h?.thinkTok || 0,
          requests: h?.requests || 0,
          tps: h ? computeBucketTps(h) : 0,
          ttft: h && h.ttftCount ? Math.round(((h.ttftSum || 0) / h.ttftCount) * 100) / 100 : 0
        });
      }
      for (const d of ov.timeRangeSeries) {
        if (d.date === targetDate && d.latencySamples) {
          scatterSamples.push(...d.latencySamples);
        }
      }
    } else {
      const dayMap = new Map(ov.timeRangeSeries.map((d) => [d.date, d]));
      for (const dk of timeCtx.dates) {
        const d = dayMap.get(dk);
        if (d) {
          inTok += d.inputTok;
          outTok += d.outTok;
          cacheRead += d.cacheRead;
          thinkTok += d.thinkTok || 0;
          requests += d.requests;
          turns += d.userTurns || 0;
          effOut += d.effOutTok || 0;
          effSec += d.effSec || 0;
          ttftSum += d.ttftSum || 0;
          ttftCount += d.ttftCount || 0;
          durSum += d.turnDurSum || 0;
          durCount += d.validTurnCount || 0;
          if (d.latencySamples) scatterSamples.push(...d.latencySamples);
        }
        bars.push({
          label: formatDateLabel(dk),
          sublabel: dk,
          inTok: d?.inputTok || 0,
          cacheRead: d?.cacheRead || 0,
          outTok: d?.outTok || 0,
          thinkTok: d?.thinkTok || 0,
          requests: d?.requests || 0,
          tps: d ? computeBucketTps(d) : 0,
          ttft: d && d.ttftCount ? Math.round(((d.ttftSum || 0) / d.ttftCount) * 100) / 100 : 0
        });
      }
    }

    const modelAcc = new Map<
      string,
      {
        modelId: string;
        modelName: string;
        inTok: number;
        outTok: number;
        cacheRead: number;
        thinkTok: number;
        requests: number;
        effOutTok: number;
        effSec: number;
        ttftSec: number;
      }
    >();
    const speedSeries: Array<{ label: string; models: Record<string, { modelName: string; tps: number }> }> = [];

    if (isHourly && ov.hourlyModelStats) {
      for (let hr = 0; hr < 24; hr++) {
        const key = `${timeCtx.startDate} ${String(hr).padStart(2, '0')}:00`;
        const bucket = ov.hourlyModelStats[key] || {};
        const slotModels: Record<string, { modelName: string; tps: number }> = {};
        for (const [mId, st] of Object.entries(bucket)) {
          const cur = modelAcc.get(mId) || {
            modelId: mId,
            modelName: st.modelName || mId,
            inTok: 0,
            outTok: 0,
            cacheRead: 0,
            thinkTok: 0,
            requests: 0,
            effOutTok: 0,
            effSec: 0,
            ttftSec: 0
          };
          cur.inTok += st.inTok;
          cur.outTok += st.outTok;
          cur.cacheRead += st.cacheRead;
          cur.thinkTok += st.thinkTok;
          cur.requests += st.requests;
          cur.effOutTok += st.effOutTok || 0;
          cur.effSec += st.effSec || 0;
          cur.ttftSec += st.ttftSec;
          modelAcc.set(mId, cur);

          const tps = computeBucketTps(st);
          if (tps > 0) slotModels[mId] = { modelName: cur.modelName, tps };
        }
        speedSeries.push({ label: `${String(hr).padStart(2, '0')}:00`, models: slotModels });
      }
    } else {
      for (const dk of timeCtx.dates) {
        const bucket = ov.dailyModelStats[dk] || {};
        const slotModels: Record<string, { modelName: string; tps: number }> = {};
        for (const [mId, st] of Object.entries(bucket)) {
          const cur = modelAcc.get(mId) || {
            modelId: mId,
            modelName: st.modelName || mId,
            inTok: 0,
            outTok: 0,
            cacheRead: 0,
            thinkTok: 0,
            requests: 0,
            effOutTok: 0,
            effSec: 0,
            ttftSec: 0
          };
          cur.inTok += st.inTok;
          cur.outTok += st.outTok;
          cur.cacheRead += st.cacheRead;
          cur.thinkTok += st.thinkTok;
          cur.requests += st.requests;
          cur.effOutTok += st.effOutTok || 0;
          cur.effSec += st.effSec || 0;
          cur.ttftSec += st.ttftSec;
          modelAcc.set(mId, cur);

          const tps = computeBucketTps(st);
          if (tps > 0) slotModels[mId] = { modelName: cur.modelName, tps };
        }
        speedSeries.push({ label: formatDateLabel(dk), models: slotModels });
      }
    }

    const models = Array.from(modelAcc.values())
      .map((m) => {
        const rates = getModelPricingRates(m.modelId, m.modelName);
        const cost =
          (m.inTok * rates.inputRate + m.outTok * rates.outputRate + m.cacheRead * rates.cacheRate) /
          1_000_000;
        return {
          modelId: m.modelId,
          modelName: m.modelName,
          totalTokens: m.inTok + m.outTok + m.cacheRead,
          inputTok: m.inTok,
          outTok: m.outTok,
          cacheRead: m.cacheRead,
          thinkTok: m.thinkTok,
          requests: m.requests,
          avgTps: computeWeightedTps(m.effOutTok, m.effSec),
          avgTtft: m.requests > 0 ? Math.round((m.ttftSec / m.requests) * 100) / 100 : 0,
          cost
        };
      })
      .sort((a, b) => b.totalTokens - a.totalTokens);

    const totalCost = models.reduce((a, b) => a + b.cost, 0);

    const toolCounts = new Map<string, number>();
    let totalTools = 0;
    for (const [dk, dayTools] of Object.entries(ov.dailyToolStats || {})) {
      if (!dateSet.has(dk)) continue;
      for (const [raw, cnt] of Object.entries(dayTools)) {
        toolCounts.set(raw, (toolCounts.get(raw) || 0) + cnt);
        totalTools += cnt;
      }
    }
    const tools = Array.from(toolCounts.entries())
      .map(([rawName, count]) => {
        const info = canonicalizeTool(rawName);
        return {
          rawName,
          name: info.name,
          category: info.category,
          color: info.color,
          count,
          percentage: totalTools > 0 ? Math.round((count / totalTools) * 1000) / 10 : 0
        };
      })
      .sort((a, b) => b.count - a.count);

    const subMap = new Map<
      string,
      { agentName: string; runs: number; totalTokens: number; requests: number; convIds: Set<string> }
    >();
    for (const [dk, daySubs] of Object.entries(ov.dailySubagentStats || {})) {
      if (!dateSet.has(dk)) continue;
      for (const [name, st] of Object.entries(daySubs)) {
        const cur = subMap.get(name) || {
          agentName: name,
          runs: 0,
          totalTokens: 0,
          requests: 0,
          convIds: new Set<string>()
        };
        cur.totalTokens += st.inTok + st.outTok + st.cacheRead;
        cur.requests += st.requests;
        for (const cid of st.conversationIds || []) cur.convIds.add(cid);
        cur.runs = cur.convIds.size || cur.runs + st.runs;
        subMap.set(name, cur);
      }
    }

    const projects =
      this.projectScope === 'all-time'
        ? (ov.projects || []).map((p) => ({
            projectKey: p.projectKey,
            name: p.name,
            displayPath: p.displayPath,
            totalTokens: p.tokenCount,
            requests: p.requests,
            conversations: p.conversationCount
          }))
        : (() => {
            const pMap = new Map<
              string,
              {
                projectKey: string;
                name: string;
                displayPath: string;
                totalTokens: number;
                requests: number;
                convIds: Set<string>;
              }
            >();
            for (const [dk, dayProj] of Object.entries(ov.dailyProjectStats || {})) {
              if (!dateSet.has(dk)) continue;
              for (const [pk, st] of Object.entries(dayProj)) {
                const cur = pMap.get(pk) || {
                  projectKey: pk,
                  name: st.name,
                  displayPath: st.displayPath,
                  totalTokens: 0,
                  requests: 0,
                  convIds: new Set<string>()
                };
                cur.totalTokens += st.inTok + st.outTok + st.cacheRead;
                cur.requests += st.requests;
                for (const cid of st.conversationIds || []) cur.convIds.add(cid);
                pMap.set(pk, cur);
              }
            }
            return Array.from(pMap.values())
              .map((p) => ({
                projectKey: p.projectKey,
                name: p.name,
                displayPath: p.displayPath,
                totalTokens: p.totalTokens,
                requests: p.requests,
                conversations: p.convIds.size
              }))
              .sort((a, b) => b.totalTokens - a.totalTokens);
          })();

    const accounts =
      this.accountScope === 'all-time'
        ? ov.accountDistribution || []
        : (() => {
            const aMap = new Map<
              string,
              {
                account: string;
                totalTokens: number;
                cost: number;
                inputTok: number;
                outTok: number;
                cacheRead: number;
                thinkTok: number;
                requests: number;
                convIds: Set<string>;
              }
            >();
            for (const [dk, dayAcc] of Object.entries(ov.dailyAccountStats || {})) {
              if (!dateSet.has(dk)) continue;
              for (const [acc, st] of Object.entries(dayAcc)) {
                const cur = aMap.get(acc) || {
                  account: acc,
                  totalTokens: 0,
                  cost: 0,
                  inputTok: 0,
                  outTok: 0,
                  cacheRead: 0,
                  thinkTok: 0,
                  requests: 0,
                  convIds: new Set<string>()
                };
                cur.inputTok += st.inTok;
                cur.outTok += st.outTok;
                cur.cacheRead += st.cacheRead;
                cur.thinkTok += st.thinkTok;
                cur.totalTokens += st.inTok + st.outTok + st.cacheRead;
                cur.cost += st.cost || 0;
                cur.requests += st.requests;
                for (const cid of st.conversationIds || []) cur.convIds.add(cid);
                aMap.set(acc, cur);
              }
            }
            return Array.from(aMap.values())
              .map((a) => ({
                ...a,
                conversationCount: a.convIds.size
              }))
              .sort((a, b) => (b.cost || 0) - (a.cost || 0) || b.totalTokens - a.totalTokens);
          })();

    const rawPrompt = inTok + cacheRead;
    return {
      timeCtx,
      tokens: {
        input: inTok,
        output: outTok,
        cacheRead,
        thinking: thinkTok,
        total: inTok + outTok + cacheRead
      },
      requests,
      turns,
      cacheEff: rawPrompt > 0 ? Math.round((cacheRead / rawPrompt) * 1000) / 10 : 0,
      avgTps: computeWeightedTps(effOut, effSec),
      p50Tps: ov.p50TokPerSec || computeWeightedTps(effOut, effSec),
      avgTtft: ttftCount > 0 ? Math.round((ttftSum / ttftCount) * 100) / 100 : 0,
      avgDur: durCount > 0 ? Math.round((durSum / durCount) * 100) / 100 : 0,
      totalCost,
      bars,
      showCacheOverlay: false,
      models,
      speedSeries,
      scatterSamples,
      tools,
      subagents: Array.from(subMap.values()).sort((a, b) => b.totalTokens - a.totalTokens),
      projects,
      accounts
    };
  }

  render() {
    if (this.loading && !this.overview) {
      return html`
        <div class="loading-box">
          <m3e-loading-indicator variant="contained"></m3e-loading-indicator>
          <span>Loading telemetry overview...</span>
        </div>
      `;
    }

    const vm = this.computeViewModel();
    if (!vm) {
      return html`<div class="loading-box">No analytics data found yet.</div>`;
    }

    const visibleModels = vm.models.filter((m) => m.totalTokens > 0);
    const usedModelColors = new Set<string>();
    const modelColors = visibleModels.map((m, idx) => getModelColor(m.modelId, idx, usedModelColors));
    const totalModelTok = Math.max(1, visibleModels.reduce((s, m) => s + m.totalTokens, 0));
    const modelSlices: DonutSliceItem[] = visibleModels.map((m, idx) => ({
      key: m.modelId,
      label: m.modelName,
      value: m.totalTokens,
      color: modelColors[idx]
    }));

    const totalToolCalls = Math.max(1, vm.tools.reduce((s, t) => s + t.count, 0));
    const toolSlices: DonutSliceItem[] = vm.tools.slice(0, 8).map((t) => ({
      key: t.rawName,
      label: t.rawName,
      value: t.count,
      color: t.color
    }));

    const tokenMixSlices: DonutSliceItem[] = [
      { key: 'cache', label: 'Cache Read', value: vm.tokens.cacheRead, color: 'var(--aura-tok-cache)' },
      { key: 'input', label: 'Uncached Input', value: vm.tokens.input, color: 'var(--aura-tok-in)' },
      { key: 'output', label: 'Output', value: vm.tokens.output, color: 'var(--aura-tok-out)' },
      { key: 'think', label: 'Thinking', value: vm.tokens.thinking, color: 'var(--aura-tok-think)' }
    ].filter((s) => s.value > 0);

    const totalAccTok = Math.max(1, vm.accounts.reduce((s, a) => s + a.totalTokens, 0));
    const accountSlices: DonutSliceItem[] = vm.accounts.map((a, idx) => ({
      key: a.account,
      label: a.account,
      value: a.totalTokens,
      color: ACCOUNT_PALETTE[idx % ACCOUNT_PALETTE.length]
    }));

    const maxProjTok = Math.max(1, ...vm.projects.map((p) => p.totalTokens));

    return html`
      <div class="toolbar">
        <div class="seg-scroll">
          <m3e-segmented-button hide-selection-indicator>
            ${RANGE_OPTIONS.map(
              (opt) => html`
                <m3e-button-segment
                  ?checked=${this.range === opt.val}
                  @click=${() => this.onRangeSelect(opt.val)}
                >
                  ${opt.label}
                </m3e-button-segment>
              `
            )}
          </m3e-segmented-button>
        </div>

        ${this.range === 'custom'
          ? html`
              <div class="custom-dates">
                <input
                  id="ov-custom-start"
                  name="customStart"
                  aria-label="Start date"
                  type="date"
                  .value=${this.customStart}
                  @change=${(e: Event) =>
                    (this.customStart = (e.target as HTMLInputElement).value)}
                />
                <span>to</span>
                <input
                  id="ov-custom-end"
                  name="customEnd"
                  aria-label="End date"
                  type="date"
                  .value=${this.customEnd}
                  @change=${(e: Event) =>
                    (this.customEnd = (e.target as HTMLInputElement).value)}
                />
              </div>
            `
          : null}
      </div>

      <!-- KPI Bento Grid -->
      <div class="kpi-grid tabular-nums">
        <div class="kpi-card">
          <div class="kpi-label">Total Tokens · ${getRangeDisplayTitle(this.range)}</div>
          <div class="kpi-val">${formatCompactNumber(vm.tokens.total, 2)}</div>
          <div class="kpi-sub">
            In ${formatCompactNumber(vm.tokens.input)} · Cache
            ${formatCompactNumber(vm.tokens.cacheRead)} · Out
            ${formatCompactNumber(vm.tokens.output)}
          </div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Estimated API Cost</div>
          <div class="kpi-val">$${vm.totalCost.toFixed(2)}</div>
          <div class="kpi-sub">Per-model input, cache & output rates</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Cache Efficiency</div>
          <div class="kpi-val" style="color:var(--aura-tier-healthy)">${vm.cacheEff}%</div>
          <div class="kpi-sub">${formatFullNumber(vm.tokens.cacheRead)} cached prompt tokens</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Throughput (TPS)</div>
          <div class="kpi-val">${vm.avgTps} tok/s</div>
          <div class="kpi-sub">Weighted generation speed (P50: ${vm.p50Tps})</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Latency</div>
          <div class="kpi-val">${vm.avgTtft.toFixed(2)}s</div>
          <div class="kpi-sub">Avg TTFT · Turn duration ${vm.avgDur.toFixed(2)}s</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Requests & Turns</div>
          <div class="kpi-val">${formatFullNumber(vm.requests)}</div>
          <div class="kpi-sub">
            ${formatFullNumber(vm.turns)} user turns · Think
            ${formatCompactNumber(vm.tokens.thinking)}
          </div>
        </div>
      </div>

      <div class="stack">
        <aura-timeline-chart
          .items=${vm.bars}
          title="Activity Timeline · ${getRangeDisplayTitle(this.range)}"
          subtitle="${vm.timeCtx.startDate} to ${vm.timeCtx.endDate} · Hover bars for breakdown"
          ?showCacheOverlay=${vm.showCacheOverlay}
        ></aura-timeline-chart>

        <aura-speed-trend-chart
          .series=${vm.speedSeries}
          title="Model Speed Trends (TPS)"
        ></aura-speed-trend-chart>

        <aura-latency-scatter-chart
          .samples=${vm.scatterSamples}
        ></aura-latency-scatter-chart>

        <!-- Model Token Consumption & Token Composition Rings -->
        <div class="two-col">
          <div class="card-panel tabular-nums">
            <div class="card-head">
              <div>
                <h3 class="card-title">Model Token Consumption</h3>
                <div class="card-desc">Click a slice or model row to filter Request Stream</div>
              </div>
            </div>
            <div class="donut-split">
              <aura-donut-chart
                .slices=${modelSlices}
                .size=${192}
                .thickness=${26}
                centerValue="${formatCompactNumber(totalModelTok)}"
                centerLabel="Model Tokens"
                .activeKey=${this.hoverModelKey}
                @slice-hover=${(e: CustomEvent<{ key: string }>) =>
                  (this.hoverModelKey = e.detail.key)}
                @slice-select=${(e: CustomEvent<DonutSliceItem>) =>
                  this.filterRequests({ modelId: e.detail.key })}
              ></aura-donut-chart>

              <div class="donut-legend-list">
                ${visibleModels.map((m, idx) => {
                  const pct = ((m.totalTokens / totalModelTok) * 100).toFixed(1);
                  const active = this.hoverModelKey === m.modelId;
                  return html`
                    <div
                      class="legend-row clickable ${active ? 'active' : ''}"
                      @mouseenter=${() => (this.hoverModelKey = m.modelId)}
                      @mouseleave=${() => (this.hoverModelKey = '')}
                      @click=${() => this.filterRequests({ modelId: m.modelId })}
                    >
                      <div class="legend-left">
                        <i class="swatch-dot" style="background:${modelColors[idx]}"></i>
                        <div class="legend-main">
                          <div class="legend-title">${m.modelName}</div>
                          <div class="legend-sub">
                            <span>${m.requests} reqs</span>
                            <span>TPS ${m.avgTps}</span>
                            <span>TTFT ${m.avgTtft}s</span>
                          </div>
                        </div>
                      </div>
                      <div class="legend-right">
                        <div class="legend-val">${formatCompactNumber(m.totalTokens)}</div>
                        <div class="legend-pct">${pct}% · $${m.cost.toFixed(2)}</div>
                      </div>
                    </div>
                  `;
                })}
              </div>
            </div>
          </div>

          <!-- Token Composition & Tool Ecosystem Donut -->
          <div class="card-panel tabular-nums">
            <div class="card-head">
              <div>
                <h3 class="card-title">Token Mix & Tool Ecosystem</h3>
                <div class="card-desc">Prompt cache ratio alongside autonomous tool shares</div>
              </div>
            </div>
            <div style="display:flex;flex-direction:column;gap:18px;">
              <div class="donut-split">
                <aura-donut-chart
                  .slices=${tokenMixSlices}
                  .size=${154}
                  .thickness=${20}
                  centerValue="${vm.cacheEff}%"
                  centerLabel="Cache Hit"
                  .activeKey=${this.hoverTokenMixKey}
                  @slice-hover=${(e: CustomEvent<{ key: string }>) =>
                    (this.hoverTokenMixKey = e.detail.key)}
                ></aura-donut-chart>
                <div class="donut-legend-list" style="flex:1 1 200px;">
                  ${tokenMixSlices.map((s) => {
                    const tot = Math.max(1, tokenMixSlices.reduce((a, b) => a + b.value, 0));
                    const pct = ((s.value / tot) * 100).toFixed(1);
                    return html`
                      <div
                        class="legend-row ${this.hoverTokenMixKey === s.key ? 'active' : ''}"
                        style="padding:7px 11px;"
                        @mouseenter=${() => (this.hoverTokenMixKey = s.key)}
                        @mouseleave=${() => (this.hoverTokenMixKey = '')}
                      >
                        <div class="legend-left">
                          <i class="swatch-dot" style="background:${s.color}"></i>
                          <div class="legend-title">${s.label}</div>
                        </div>
                        <div class="legend-right">
                          <span class="legend-val">${formatCompactNumber(s.value)}</span>
                          <span class="legend-pct"> (${pct}%)</span>
                        </div>
                      </div>
                    `;
                  })}
                </div>
              </div>

              ${toolSlices.length > 0
                ? html`
                    <div
                      style="padding-top:16px;border-top:1px solid color-mix(in srgb,var(--md-sys-color-outline-variant) 28%,transparent);"
                      class="donut-split"
                    >
                      <aura-donut-chart
                        .slices=${toolSlices}
                        .size=${154}
                        .thickness=${20}
                        centerValue="${formatCompactNumber(totalToolCalls)}"
                        centerLabel="Tool Calls"
                        .activeKey=${this.hoverToolKey}
                        @slice-hover=${(e: CustomEvent<{ key: string }>) =>
                          (this.hoverToolKey = e.detail.key)}
                      ></aura-donut-chart>
                      <div class="donut-legend-list" style="flex:1 1 200px;">
                        ${vm.tools.slice(0, 6).map((t) => html`
                          <div
                            class="legend-row ${this.hoverToolKey === t.rawName ? 'active' : ''}"
                            style="padding:7px 11px;"
                            @mouseenter=${() => (this.hoverToolKey = t.rawName)}
                            @mouseleave=${() => (this.hoverToolKey = '')}
                          >
                            <div class="legend-left">
                              <i class="swatch-dot" style="background:${t.color}"></i>
                              <div class="legend-main">
                                <div class="legend-title">${t.rawName}</div>
                                <div class="legend-sub"><span>${t.category}</span></div>
                              </div>
                            </div>
                            <div class="legend-right">
                              <div class="legend-val">${t.count}</div>
                              <div class="legend-pct">${t.percentage}%</div>
                            </div>
                          </div>
                        `)}
                      </div>
                    </div>
                  `
                : html`<div style="font-size:13px;color:var(--md-sys-color-on-surface-variant);padding:12px;">No tool calls recorded in range.</div>`}
            </div>
          </div>
        </div>

        <div class="two-col">
          <!-- Accounts with Donut + Compact Breakdown -->
          <div class="card-panel tabular-nums">
            <div class="card-head">
              <div>
                <h3 class="card-title">Account Consumption</h3>
                <div class="card-desc">Click any account to filter Request Stream</div>
              </div>
              <m3e-segmented-button hide-selection-indicator>
                <m3e-button-segment
                  ?checked=${this.accountScope === 'follow'}
                  @click=${() => (this.accountScope = 'follow')}
                >
                  Range
                </m3e-button-segment>
                <m3e-button-segment
                  ?checked=${this.accountScope === 'all-time'}
                  @click=${() => (this.accountScope = 'all-time')}
                >
                  All Time
                </m3e-button-segment>
              </m3e-segmented-button>
            </div>
            <div class="donut-split">
              <aura-donut-chart
                .slices=${accountSlices}
                .size=${168}
                .thickness=${22}
                centerValue="${vm.accounts.length}"
                centerLabel="Accounts"
                .activeKey=${this.hoverAccountKey}
                @slice-hover=${(e: CustomEvent<{ key: string }>) =>
                  (this.hoverAccountKey = e.detail.key)}
                @slice-select=${(e: CustomEvent<DonutSliceItem>) =>
                  this.filterRequests({ account: e.detail.key })}
              ></aura-donut-chart>
              <div class="donut-legend-list">
                ${vm.accounts.map((a, idx) => {
                  const pct = ((a.totalTokens / totalAccTok) * 100).toFixed(1);
                  const color = ACCOUNT_PALETTE[idx % ACCOUNT_PALETTE.length];
                  return html`
                    <div
                      class="legend-row clickable ${this.hoverAccountKey === a.account ? 'active' : ''}"
                      @mouseenter=${() => (this.hoverAccountKey = a.account)}
                      @mouseleave=${() => (this.hoverAccountKey = '')}
                      @click=${() => this.filterRequests({ account: a.account })}
                    >
                      <div class="legend-left">
                        <i class="swatch-dot" style="background:${color}"></i>
                        <div class="legend-main">
                          <div class="legend-title">${a.account}</div>
                          <div class="legend-sub">
                            <span>${a.requests} reqs</span>
                            <span>${a.conversationCount} sessions</span>
                          </div>
                        </div>
                      </div>
                      <div class="legend-right">
                        <div class="legend-val">${formatCompactNumber(a.totalTokens)}</div>
                        <div class="legend-pct">
                          ${pct}%${a.cost ? ` · $${a.cost.toFixed(2)}` : ''}
                        </div>
                      </div>
                    </div>
                  `;
                })}
              </div>
            </div>
          </div>

          <!-- Projects Leaderboard -->
          <div class="card-panel tabular-nums">
            <div class="card-head">
              <div>
                <h3 class="card-title">Workspace & Project Distribution</h3>
                <div class="card-desc">Click any project to inspect its requests</div>
              </div>
              <m3e-segmented-button hide-selection-indicator>
                <m3e-button-segment
                  ?checked=${this.projectScope === 'follow'}
                  @click=${() => (this.projectScope = 'follow')}
                >
                  Range
                </m3e-button-segment>
                <m3e-button-segment
                  ?checked=${this.projectScope === 'all-time'}
                  @click=${() => (this.projectScope = 'all-time')}
                >
                  All Time
                </m3e-button-segment>
              </m3e-segmented-button>
            </div>
            <div class="rank-list">
              ${vm.projects.slice(0, 8).map((p) => {
                const pct = (p.totalTokens / maxProjTok) * 100;
                return html`
                  <div
                    class="rank-row"
                    @click=${() => this.filterRequests({ projectKey: p.projectKey })}
                  >
                    <div class="rank-top">
                      <span>${p.name}</span>
                      <span>${formatCompactNumber(p.totalTokens)} · ${p.requests} reqs</span>
                    </div>
                    <div class="rank-track">
                      <div class="rank-fill" style="width:${pct.toFixed(1)}%"></div>
                    </div>
                    ${p.displayPath
                      ? html`<div class="legend-sub" style="margin-top:0">${p.conversations} sessions · ${p.displayPath}</div>`
                      : null}
                  </div>
                `;
              })}
            </div>
          </div>
        </div>

        ${vm.subagents.length > 0
          ? html`
              <div class="card-panel tabular-nums">
                <div class="card-head">
                  <div>
                    <h3 class="card-title">Subagent Execution</h3>
                    <div class="card-desc">Delegated autonomous agent runs & token share</div>
                  </div>
                </div>
                <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;">
                  ${vm.subagents.map(
                    (s) => html`
                      <div class="legend-row">
                        <div class="legend-main">
                          <div class="legend-title">${s.agentName}</div>
                          <div class="legend-sub">
                            <span>${s.runs} runs</span>
                            <span>${s.requests} requests</span>
                          </div>
                        </div>
                        <div class="legend-val">${formatCompactNumber(s.totalTokens)}</div>
                      </div>
                    `
                  )}
                </div>
              </div>
            `
          : null}
      </div>
    `;
  }
}

if (!customElements.get('aura-overview-view')) {
  customElements.define('aura-overview-view', AuraOverviewViewElement);
}
