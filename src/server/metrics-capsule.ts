import path from 'node:path';
import { summarizeCacheHealth } from '../shared/cache-health';
import {
  applyLiveContextTotals,
  CONTEXT_CATEGORY_COLORS
} from '../shared/context-meta';
import { escapeHtml, formatCompactNumber, formatFullNumber } from '../shared/format';
import { computeStepCostUsd, ModelPricingRegistry } from '../shared/pricing';
import { computeStepTps } from '../shared/tps';
import type { AuraConfig, ContextBreakdownData, ContextCategoryKey, LiveMetricsPayload } from '../types';
import {
  extractCompactionStepTokens,
  extractContextBreakdown,
  extractGenMetadataStep,
  getDbSignature,
  hasSqlite,
  openDb
} from './sqlite-proto';

const FALLBACK_CONTEXT_LIMIT_TOKENS = 256000;

export interface ParseConversationMetricsOptions {
  activeModel?: string;
  registry?: ModelPricingRegistry;
}

type ParsedMetricRow = ReturnType<typeof extractGenMetadataStep> & { idx: number };

interface MetricsCacheEntry {
  sig: string;
  language: AuraConfig['language'];
  activeModel: string;
  modelName: string;
  modelEnum: string;
  rawModelId: string;
  dbCtxLimit: number;
  contextLimitTokens: number;
  parsedRows?: ParsedMetricRow[];
  lastRowIdx?: number;
  payload: LiveMetricsPayload;
}

interface MetricsTooltipLocale {
  latestCall: string;
  contextWindow: string;
  stepsBadge: (steps: number) => string;
  speedSubStream: (e2e: string) => string;
  speedSubE2e: string;
  ttftLabel: string;
  streamShort: string;
  totalDurShort: string;
  coarseInstructions: string;
  coarseTools: string;
  coarseConversation: string;
  coarseUsed: string;
  freeShort: string;
  stepInput: string;
  stepOutput: string;
  newShort: string;
  cachedShort: string;
  thinkShort: string;
  respShort: string;
  sessionMeta: (turns: number, calls: number) => string;
  cacheLabel: string;
  hitRate: (rate: string) => string;
  totalOutputShort: string;
  openSessionWeb: string;
  toggleOverviewHint: string;
  cacheBreakTag: string;
}

const MICRO_ICON_PATHS = {
  activity: '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>',
  arrowUpRight: '<path d="M7 17 17 7"/><path d="M7 7h10v10"/>',
  chevronRight: '<path d="m9 18 6-6-6-6"/>'
} as const;

function renderMicroIcon(
  kind: keyof typeof MICRO_ICON_PATHS,
  opts?: { className?: string; size?: number; label?: string }
): string {
  const cls = opts?.className ?? 'ag-tt-ico';
  const size = opts?.size ?? 11;
  const a11y = opts?.label
    ? `role="img" aria-label="${opts.label}"`
    : 'aria-hidden="true"';
  return `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" ${a11y}>${MICRO_ICON_PATHS[kind]}</svg>`;
}

function renderContextRingSvg(pct: number, ctxClass: string, size = 12, strokeWidth = 2.2): string {
  const radius = 5.5;
  const circ = 2 * Math.PI * radius;
  const clamped = Math.min(100, Math.max(0, pct));
  const filled = ((clamped / 100) * circ).toFixed(2);
  return [
    `<svg class="ag-pill-ring ${ctxClass}" width="${size}" height="${size}" viewBox="0 0 16 16" aria-hidden="true">`,
    `<circle class="ag-ring-track" cx="8" cy="8" r="${radius}" fill="none" stroke-width="${strokeWidth}"/>`,
    `<circle class="ag-ring-fill" cx="8" cy="8" r="${radius}" fill="none" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-dasharray="${filled} ${circ.toFixed(2)}" transform="rotate(-90 8 8)"/>`,
    `</svg>`
  ].join('');
}

function formatUsdCompact(costUsd: number): string {
  if (!Number.isFinite(costUsd) || costUsd <= 0) return '$0.00';
  if (costUsd < 0.01) return '<$0.01';
  if (costUsd >= 10) return `$${costUsd.toFixed(1)}`;
  return `$${costUsd.toFixed(2)}`;
}

const METRICS_I18N: Record<AuraConfig['language'], MetricsTooltipLocale> = {
  default: {
    latestCall: 'Live Telemetry',
    contextWindow: 'Context window',
    stepsBadge: (steps) => `${steps} steps`,
    speedSubStream: (e2e) => `Stream · E2E ${e2e}`,
    speedSubE2e: 'End-to-End',
    ttftLabel: 'TTFT',
    streamShort: 'Gen',
    totalDurShort: 'Total',
    coarseInstructions: 'Instructions & rules',
    coarseTools: 'Tools & extensions',
    coarseConversation: 'Conversation',
    coarseUsed: 'Used',
    freeShort: 'Free',
    stepInput: 'Step Input',
    stepOutput: 'Step Output',
    newShort: 'New',
    cachedShort: 'Cached',
    thinkShort: 'Think',
    respShort: 'Resp',
    sessionMeta: (turns, calls) =>
      `${turns} ${turns === 1 ? 'turn' : 'turns'} · ${calls} ${calls === 1 ? 'call' : 'calls'}`,
    cacheLabel: 'Cache',
    hitRate: (rate) => `${rate}% hit`,
    totalOutputShort: 'Out',
    openSessionWeb: 'Open Session in Web',
    toggleOverviewHint: 'Toggle Overview context breakdown',
    cacheBreakTag: 'Break'
  },
  'zh-CN': {
    latestCall: '实时遥测',
    contextWindow: '上下文窗口',
    stepsBadge: (steps) => `${steps} 步`,
    speedSubStream: (e2e) => `流式 · E2E ${e2e}`,
    speedSubE2e: '端到端',
    ttftLabel: '首字',
    streamShort: '生成',
    totalDurShort: '总计',
    coarseInstructions: '指令与规则',
    coarseTools: '工具与扩展',
    coarseConversation: '对话消息',
    coarseUsed: '已使用',
    freeShort: '剩余',
    stepInput: '本步输入',
    stepOutput: '本步输出',
    newShort: '新增',
    cachedShort: '缓存',
    thinkShort: '思考',
    respShort: '正文',
    sessionMeta: (turns, calls) => `${turns} 轮 · ${calls} 调用`,
    cacheLabel: '缓存',
    hitRate: (rate) => `命中 ${rate}%`,
    totalOutputShort: '总出',
    openSessionWeb: '前往 Web 端查看会话',
    toggleOverviewHint: '展开或收起 Overview 面板',
    cacheBreakTag: '缓存失效'
  },
  'ja-JP': {
    latestCall: 'リアルタイムテレメトリ',
    contextWindow: 'コンテキストウィンドウ',
    stepsBadge: (steps) => `${steps} ステップ`,
    speedSubStream: (e2e) => `生成 · E2E ${e2e}`,
    speedSubE2e: 'エンドツーエンド',
    ttftLabel: 'TTFT',
    streamShort: '生成',
    totalDurShort: '合計',
    coarseInstructions: '指示・ルール',
    coarseTools: 'ツール・拡張',
    coarseConversation: '会話',
    coarseUsed: '使用済み',
    freeShort: '空き',
    stepInput: 'ステップ入力',
    stepOutput: 'ステップ出力',
    newShort: '新規',
    cachedShort: 'キャッシュ',
    thinkShort: '思考',
    respShort: '本文',
    sessionMeta: (turns, calls) => `${turns} ターン · ${calls} 回`,
    cacheLabel: 'キャッシュ',
    hitRate: (rate) => `ヒット ${rate}%`,
    totalOutputShort: '総出力',
    openSessionWeb: 'Web でセッションを開く',
    toggleOverviewHint: 'Overview パネルを開閉',
    cacheBreakTag: '破損'
  },
  'ko-KR': {
    latestCall: '실시간 텔레메트리',
    contextWindow: '컨텍스트 창',
    stepsBadge: (steps) => `${steps}단계`,
    speedSubStream: (e2e) => `스트림 · E2E ${e2e}`,
    speedSubE2e: '엔드투엔드',
    ttftLabel: 'TTFT',
    streamShort: '생성',
    totalDurShort: '총',
    coarseInstructions: '지침 및 규칙',
    coarseTools: '도구 및 확장',
    coarseConversation: '대화',
    coarseUsed: '사용됨',
    freeShort: '여유',
    stepInput: '단계 입력',
    stepOutput: '단계 출력',
    newShort: '신규',
    cachedShort: '캐시',
    thinkShort: '생각',
    respShort: '응답',
    sessionMeta: (turns, calls) => `${turns}턴 · ${calls}회`,
    cacheLabel: '캐시',
    hitRate: (rate) => `적중 ${rate}%`,
    totalOutputShort: '총출력',
    openSessionWeb: 'Web에서 세션 열기',
    toggleOverviewHint: 'Overview 패널 열기/닫기',
    cacheBreakTag: '무효화'
  }
};

function formatRatioPct(part: number, total: number): string {
  if (!total || total <= 0 || !Number.isFinite(part) || part <= 0) return '0%';
  const pct = (part / total) * 100;
  if (pct < 0.1) return '<0.1%';
  const fixed = pct.toFixed(1);
  return `${fixed.endsWith('.0') ? fixed.slice(0, -2) : fixed}%`;
}

function renderCardFooterHtml(t: MetricsTooltipLocale, icoArrow: string): string {
  return [
    `<div class="ag-pop-footer">`,
    `<button type="button" class="ag-pop-btn ag-pop-btn-web" data-ag-tt-action="open-web"><span>${t.openSessionWeb}</span>${icoArrow}</button>`,
    `</div>`
  ].join('');
}

function buildFlowSegmentWidths(primary: number, secondary: number): [string, string] {
  const sum = primary + secondary;
  if (sum <= 0) return ['0', '0'];
  const p = (primary / sum) * 100;
  return [p.toFixed(1), (100 - p).toFixed(1)];
}

function buildTelemetryCardHtml(opts: {
  t: MetricsTooltipLocale;
  genIndex: number;
  turnSteps: number;
  displayTps: number;
  e2eTps: number;
  usedStream: boolean;
  speedSub: string;
  totDur: number;
  ttftSec: number;
  streamSec: number;
  inTok: number;
  cacheRead: number;
  outTok: number;
  thinkTok: number;
  respTok: number;
  userStepsCount: number;
  totalCalls: number;
  totalOut: number;
  totalCostUsd: number;
  lastCacheRate: string;
  latestIsBreak: boolean;
  footerHtml: string;
}): string {
  const {
    t,
    genIndex,
    turnSteps,
    displayTps,
    e2eTps,
    usedStream,
    speedSub,
    totDur,
    ttftSec,
    streamSec,
    inTok,
    cacheRead,
    outTok,
    thinkTok,
    respTok,
    userStepsCount,
    totalCalls,
    totalOut,
    totalCostUsd,
    lastCacheRate,
    latestIsBreak,
    footerHtml
  } = opts;

  const latestBadge =
    turnSteps > 1 ? `Gen #${genIndex} · ${t.stepsBadge(turnSteps)}` : `Gen #${genIndex}`;
  const cachePillHtml = latestIsBreak
    ? `<span class="ag-pop-status is-crit">${t.cacheBreakTag} · ${lastCacheRate}%</span>`
    : `<span class="ag-pop-status is-ok">${t.hitRate(lastCacheRate)}</span>`;
  const e2eHtml = usedStream
    ? `<span class="ag-pop-kpi-e2e">E2E ${e2eTps.toFixed(1)}</span>`
    : '';

  const [cachePctW, newPctW] = buildFlowSegmentWidths(cacheRead, inTok);
  const [thinkPctW, respPctW] = buildFlowSegmentWidths(thinkTok, respTok);

  return [
    `<div class="ag-pop-hdr">`,
    `<span class="ag-pop-title-group"><span class="ag-pop-title">${t.latestCall}</span><span class="ag-pop-gen">${latestBadge}</span></span>`,
    cachePillHtml,
    `</div>`,
    `<div class="ag-pop-kpi">`,
    `<div class="ag-pop-kpi-top"><span class="ag-pop-kpi-speed" title="${escapeHtml(speedSub)}"><span class="ag-pop-stat-val">${displayTps.toFixed(1)}</span><span class="ag-pop-stat-unit">t/s</span></span>${e2eHtml}</div>`,
    `<div class="ag-pop-kpi-lat">${t.ttftLabel} <b>${ttftSec.toFixed(2)}s</b> · ${t.streamShort} <b>${streamSec.toFixed(2)}s</b> · ${t.totalDurShort} <b>${totDur.toFixed(2)}s</b></div>`,
    `</div>`,
    `<div class="ag-pop-flows">`,
    `<div class="ag-flow-item">`,
    `<div class="ag-flow-top"><span class="ag-flow-lbl">${t.stepInput}</span><span class="ag-flow-legend"><span class="ag-flow-total">${formatFullNumber(cacheRead + inTok)}</span><span class="ag-flow-pair"><i class="ag-flow-dot is-cached"></i>${t.cachedShort} <b>${formatFullNumber(cacheRead)}</b></span><span class="ag-flow-pair"><i class="ag-flow-dot is-new"></i>${t.newShort} <b>${formatFullNumber(inTok)}</b></span></span></div>`,
    `<div class="ag-flow-bar"><span class="ag-flow-fill is-cached" style="width:${cachePctW}%"></span><span class="ag-flow-fill is-new" style="width:${newPctW}%"></span></div>`,
    `</div>`,
    `<div class="ag-flow-item">`,
    `<div class="ag-flow-top"><span class="ag-flow-lbl">${t.stepOutput}</span><span class="ag-flow-legend"><span class="ag-flow-total">${formatFullNumber(outTok)}</span><span class="ag-flow-pair"><i class="ag-flow-dot is-think"></i>${t.thinkShort} <b>${formatFullNumber(thinkTok)}</b></span><span class="ag-flow-pair"><i class="ag-flow-dot is-resp"></i>${t.respShort} <b>${formatFullNumber(respTok)}</b></span></span></div>`,
    `<div class="ag-flow-bar"><span class="ag-flow-fill is-think" style="width:${thinkPctW}%"></span><span class="ag-flow-fill is-resp" style="width:${respPctW}%"></span></div>`,
    `</div>`,
    `</div>`,
    `<div class="ag-pop-session">`,
    `<span class="ag-pop-session-meta">${t.sessionMeta(userStepsCount, totalCalls)} · ${t.totalOutputShort} ${formatCompactNumber(totalOut, 2)}</span>`,
    `<span class="ag-pop-cost">Est. ${formatUsdCompact(totalCostUsd)}</span>`,
    `</div>`,
    footerHtml
  ].join('');
}

const COARSE_CONTEXT_GROUPS: Array<{
  key: 'instructions' | 'tools' | 'conversation';
  color: string;
  members: Set<ContextCategoryKey>;
}> = [
  {
    key: 'instructions',
    color: CONTEXT_CATEGORY_COLORS.system_prompt,
    members: new Set<ContextCategoryKey>(['system_prompt', 'memory_files', 'other'])
  },
  {
    key: 'tools',
    color: CONTEXT_CATEGORY_COLORS.mcp_tools,
    members: new Set<ContextCategoryKey>(['system_tools', 'mcp_tools', 'skills', 'custom_agents', 'plugins'])
  },
  {
    key: 'conversation',
    color: CONTEXT_CATEGORY_COLORS.chat_messages,
    members: new Set<ContextCategoryKey>(['chat_messages'])
  }
];

function buildContextCardHtml(opts: {
  t: MetricsTooltipLocale;
  ctxTok: number;
  ctxDelta: number | null;
  contextLimitTokens: number;
  limitKStr: string;
  ctxPct: number;
  clampedCtxPct: number;
  ctxClass: string;
  lastCacheRate: string;
  latestIsBreak: boolean;
  contextBreakdown?: ContextBreakdownData;
  icoChevronRight: string;
}): string {
  const {
    t,
    ctxTok,
    ctxDelta,
    contextLimitTokens,
    limitKStr,
    ctxPct,
    clampedCtxPct,
    ctxClass,
    lastCacheRate,
    latestIsBreak,
    contextBreakdown,
    icoChevronRight
  } = opts;
  const cats = (contextBreakdown?.categories ?? []).filter((c) => c.tokens > 0);
  const limitForRatio = contextBreakdown?.limitTokens ?? contextLimitTokens;

  const coarseLabelByKey: Record<'instructions' | 'tools' | 'conversation', string> = {
    instructions: t.coarseInstructions,
    tools: t.coarseTools,
    conversation: t.coarseConversation
  };

  const rawCoarseItems = COARSE_CONTEXT_GROUPS.map((group) => {
    const tokens = cats
      .filter((c) => group.members.has(c.key))
      .reduce((sum, c) => sum + c.tokens, 0);
    return {
      key: group.key,
      label: coarseLabelByKey[group.key],
      color: group.color,
      tokens
    };
  }).filter((item) => item.tokens > 0);

  const rawCoarseSum = rawCoarseItems.reduce((sum, item) => sum + item.tokens, 0);
  const scale = ctxTok > 0 && rawCoarseSum > 0 ? ctxTok / rawCoarseSum : 1;
  const coarseItems = rawCoarseItems.map((item) => {
    const tokens = scale === 1 ? item.tokens : Math.max(1, Math.round(item.tokens * scale));
    const pct = limitForRatio > 0 ? (tokens / limitForRatio) * 100 : 0;
    return {
      ...item,
      tokens,
      pct
    };
  });

  const barHtml =
    coarseItems.length > 0
      ? `<div class="ag-ctx-bar" role="img" aria-label="${ctxPct}%">${coarseItems
          .map((item) => {
            const widthPct = Math.max(0.8, Math.min(100, item.pct));
            return `<span class="ag-ctx-seg" style="width:${widthPct}%;background-color:${item.color}" title="${escapeHtml(item.label)}: ${formatCompactNumber(item.tokens, 2)} (${formatRatioPct(item.tokens, limitForRatio)})"></span>`;
          })
          .join('')}</div>`
      : `<div class="ag-ctx-bar" role="img" aria-label="${ctxPct}%"><span class="ag-ctx-seg ag-ctx-seg-single ${ctxClass}" style="width:${clampedCtxPct}%"></span></div>`;

  const freeTok = Math.max(0, limitForRatio - ctxTok);
  const usedFallbackRow =
    coarseItems.length === 0 && ctxTok > 0
      ? `<div class="ag-ctx-row"><span class="ag-ctx-dot ag-ctx-dot-single ${ctxClass}"></span><span class="ag-ctx-lbl">${escapeHtml(t.coarseUsed)}</span><span class="ag-ctx-tok">${formatCompactNumber(ctxTok, 2)}</span></div>`
      : '';
  const coarseRowsHtml = coarseItems
    .map(
      (item) =>
        `<div class="ag-ctx-row"><span class="ag-ctx-dot" style="background-color:${item.color}"></span><span class="ag-ctx-lbl">${escapeHtml(item.label)}</span><span class="ag-ctx-tok">${formatCompactNumber(item.tokens, 2)}</span></div>`
    )
    .join('');
  const freeRowHtml = `<div class="ag-ctx-row ag-ctx-free"><span class="ag-ctx-dot ag-ctx-dot-free"></span><span class="ag-ctx-lbl">${escapeHtml(t.freeShort)}</span><span class="ag-ctx-tok">${formatCompactNumber(freeTok, 2)}</span></div>`;

  const deltaPart =
    ctxDelta !== null && ctxDelta !== 0
      ? `<span class="ag-ctx-delta ${ctxDelta > 0 ? 'is-up' : 'is-down'}">${ctxDelta > 0 ? '+' : '-'}${formatCompactNumber(Math.abs(ctxDelta), 1)}</span>`
      : '';
  const cachePart = latestIsBreak
    ? `<span class="ag-ctx-meta-break">${t.cacheBreakTag} ${lastCacheRate}%</span>`
    : `<span>${t.cacheLabel} ${lastCacheRate}%</span>`;

  return [
    `<div class="ag-ctx-head">`,
    `<span class="ag-ctx-head-title">${t.contextWindow}</span>`,
    `<span class="ag-ctx-head-right">`,
    `<span class="ag-ctx-head-ratio">${formatCompactNumber(ctxTok, 2)} / ${limitKStr} <span class="ag-ctx-head-pct ${ctxClass}">(${ctxPct}%)</span></span>`,
    `<button type="button" class="ag-ctx-expand-btn" data-ag-tt-action="toggle-overview" title="${t.toggleOverviewHint}" aria-label="${t.toggleOverviewHint}">${icoChevronRight}</button>`,
    `</span>`,
    `</div>`,
    barHtml,
    `<div class="ag-ctx-rows">${coarseRowsHtml || usedFallbackRow}${freeRowHtml}</div>`,
    `<div class="ag-ctx-meta">`,
    `<span class="ag-ctx-meta-left">${deltaPart}</span>`,
    cachePart,
    `</div>`
  ].join('');
}

const MAX_METRICS_CACHE_SIZE = 30;
const metricsCache = new Map<string, MetricsCacheEntry>();

function setMetricsCache(dbPath: string, entry: MetricsCacheEntry): void {
  if (metricsCache.has(dbPath)) metricsCache.delete(dbPath);
  metricsCache.set(dbPath, entry);
  if (metricsCache.size > MAX_METRICS_CACHE_SIZE) {
    const oldestKey = metricsCache.keys().next().value;
    if (oldestKey) metricsCache.delete(oldestKey);
  }
}

function resolveDynamicContextLimit(
  registry: ModelPricingRegistry,
  activeModel: string,
  modelName: string,
  modelEnum: string,
  rawModelId: string,
  dbCtxLimit: number
): number {
  const fromRegistry = registry.getModelContextLimit([
    activeModel,
    modelName,
    modelEnum,
    rawModelId
  ]);
  if (fromRegistry !== null) return fromRegistry;
  if (dbCtxLimit > 0) return dbCtxLimit;
  return FALLBACK_CONTEXT_LIMIT_TOKENS;
}

function buildPostCompactionContext(opts: {
  lastCtx: number;
  contextLimitTokens: number;
  rawContextBreakdown?: ContextBreakdownData;
  compactionMetadata?: Buffer | Uint8Array;
  compactionPayload?: Buffer | Uint8Array;
}): {
  ctxTok: number;
  ctxPct: number;
  ctxDelta: number;
  contextBreakdown?: ContextBreakdownData;
} {
  const { lastCtx, contextLimitTokens, rawContextBreakdown, compactionMetadata, compactionPayload } = opts;
  const { compactedChatTokens } = extractCompactionStepTokens(compactionMetadata, compactionPayload);

  if (!rawContextBreakdown) {
    const ctxTok = compactedChatTokens > 0 ? Math.min(lastCtx, compactedChatTokens) : 0;
    const ctxPct = contextLimitTokens > 0 ? Math.round((ctxTok / contextLimitTokens) * 100) : 0;
    return {
      ctxTok,
      ctxPct,
      ctxDelta: ctxTok - lastCtx
    };
  }

  const fixedCats = rawContextBreakdown.categories.filter((c) => c.key !== 'chat_messages');
  const prevChatCat = rawContextBreakdown.categories.find((c) => c.key === 'chat_messages');
  const fixedSum = fixedCats.reduce((sum, c) => sum + c.tokens, 0);
  const scale =
    rawContextBreakdown.usedTokens > 0
      ? Math.min(1.05, Math.max(0.65, lastCtx / rawContextBreakdown.usedTokens))
      : 1;
  const ctxTok = Math.min(
    lastCtx,
    Math.max(compactedChatTokens, Math.round(fixedSum * scale + compactedChatTokens))
  );
  const ctxPct = contextLimitTokens > 0 ? Math.round((ctxTok / contextLimitTokens) * 100) : 0;

  const updatedCats = [...fixedCats];
  if (compactedChatTokens > 0) {
    updatedCats.push({
      id: prevChatCat?.id ?? 7,
      key: 'chat_messages',
      label: prevChatCat?.label || 'Chat Messages',
      tokens: compactedChatTokens,
      pct: 0,
      items: []
    });
  }
  for (const cat of updatedCats) {
    cat.pct = contextLimitTokens > 0 ? Math.round((cat.tokens / contextLimitTokens) * 1000) / 10 : 0;
  }

  const nextBreakdown = applyLiveContextTotals(
    {
      ...rawContextBreakdown,
      limitTokens: contextLimitTokens,
      categories: updatedCats
    },
    ctxTok,
    ctxPct
  );

  return {
    ctxTok,
    ctxPct,
    ctxDelta: ctxTok - lastCtx,
    contextBreakdown: nextBreakdown
  };
}

export function parseConversationMetrics(
  cascadeId: string,
  conversationsDir: string,
  config: AuraConfig,
  options?: ParseConversationMetricsOptions
): LiveMetricsPayload | null {
  if (!hasSqlite()) return null;
  if (!cascadeId || !/^[0-9a-f-]{36}$/i.test(cascadeId)) return null;

  const dbPath = path.join(conversationsDir, `${cascadeId}.db`);
  const sig = getDbSignature(dbPath);
  if (!sig) return { cascadeId, hasData: false };

  const language: AuraConfig['language'] =
    config.language === 'zh-CN' || config.language === 'ja-JP' || config.language === 'ko-KR'
      ? config.language
      : 'default';
  const activeModel = (options?.activeModel || '').trim();
  const registry = options?.registry ?? ModelPricingRegistry.getInstance();

  const cached = metricsCache.get(dbPath);
  if (cached && cached.sig === sig && cached.language === language) {
    if (!cached.payload.hasData) {
      return cached.payload;
    }
    const expectedLimit = resolveDynamicContextLimit(
      registry,
      activeModel,
      cached.modelName,
      cached.modelEnum,
      cached.rawModelId,
      cached.dbCtxLimit
    );
    if (cached.contextLimitTokens === expectedLimit) {
      return cached.payload;
    }
  }

  const db = openDb(dbPath);
  if (!db) {
    return cached?.payload ?? { cascadeId, hasData: false };
  }

  try {
    const metaRow = db
      .prepare('SELECT COUNT(*) AS cnt, COALESCE(MAX(idx), -1) AS maxIdx FROM gen_metadata')
      .get() as { cnt?: number; maxIdx?: number } | undefined;
    const totalGenCount = Number(metaRow?.cnt ?? 0);
    if (totalGenCount === 0) {
      const emptyPayload: LiveMetricsPayload = { cascadeId, hasData: false, sig };
      setMetricsCache(dbPath, {
        sig,
        language,
        activeModel,
        modelName: '',
        modelEnum: '',
        rawModelId: '',
        dbCtxLimit: 0,
        contextLimitTokens: FALLBACK_CONTEXT_LIMIT_TOKENS,
        parsedRows: [],
        lastRowIdx: -1,
        payload: emptyPayload
      });
      return emptyPayload;
    }

    let parsedRows: ParsedMetricRow[] | null = null;
    let latestRowData: Buffer | Uint8Array | undefined;

    if (
      cached?.parsedRows &&
      cached.parsedRows.length > 0 &&
      typeof cached.lastRowIdx === 'number' &&
      totalGenCount >= cached.parsedRows.length
    ) {
      const tailRows = db
        .prepare('SELECT idx, data FROM gen_metadata WHERE idx >= ? ORDER BY idx ASC')
        .all(cached.lastRowIdx);
      const prefixCount = cached.parsedRows.length - 1;
      if (tailRows && tailRows.length > 0 && prefixCount + tailRows.length === totalGenCount) {
        parsedRows = cached.parsedRows.slice(0, prefixCount);
        for (const r of tailRows) {
          parsedRows.push({ ...extractGenMetadataStep(r.data), idx: Number(r.idx) });
        }
        latestRowData = tailRows[tailRows.length - 1]?.data;
      }
    }

    if (!parsedRows) {
      const rows = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx ASC').all();
      if (!rows || rows.length === 0) {
        const emptyPayload: LiveMetricsPayload = { cascadeId, hasData: false, sig };
        setMetricsCache(dbPath, {
          sig,
          language,
          activeModel,
          modelName: '',
          modelEnum: '',
          rawModelId: '',
          dbCtxLimit: 0,
          contextLimitTokens: FALLBACK_CONTEXT_LIMIT_TOKENS,
          parsedRows: [],
          lastRowIdx: -1,
          payload: emptyPayload
        });
        return emptyPayload;
      }
      parsedRows = rows.map((r) => ({ ...extractGenMetadataStep(r.data), idx: Number(r.idx) }));
      latestRowData = rows[rows.length - 1]?.data;
    }

    const userStat = db
      .prepare('SELECT COUNT(*) AS cnt, COALESCE(MAX(idx), -1) AS lastIdx FROM steps WHERE step_type = 14')
      .get();
    const lastUserStepIdx = Number(userStat?.lastIdx ?? -1);
    const userStepsCount = Number(userStat?.cnt ?? 0);
    const turnStat = db
      .prepare('SELECT COUNT(*) AS cnt FROM steps WHERE step_type = 15 AND idx > ?')
      .get(lastUserStepIdx);
    const rawTurnSteps = Number(turnStat?.cnt ?? 0);

    let latestCompaction: {
      idx: number;
      metadata?: Buffer | Uint8Array;
      step_payload?: Buffer | Uint8Array;
    } | null = null;
    try {
      const row = db
        .prepare(
          'SELECT idx, metadata, step_payload FROM steps WHERE step_type = 23 ORDER BY idx DESC LIMIT 1'
        )
        .get() as
        | { idx?: number; metadata?: Buffer | Uint8Array; step_payload?: Buffer | Uint8Array }
        | undefined;
      if (row && typeof row.idx === 'number') {
        latestCompaction = {
          idx: row.idx,
          metadata: row.metadata,
          step_payload: row.step_payload
        };
      }
    } catch {
      try {
        const row = db
          .prepare('SELECT idx FROM steps WHERE step_type = 23 ORDER BY idx DESC LIMIT 1')
          .get() as { idx?: number } | undefined;
        if (row && typeof row.idx === 'number') {
          latestCompaction = { idx: row.idx };
        }
      } catch {}
    }

    let totalIn = 0;
    let totalCache = 0;
    let totalOut = 0;
    let totalThink = 0;
    let totalResp = 0;
    let totalCostUsd = 0;

    const validSteps: ParsedMetricRow[] = [];
    for (const parsed of parsedRows) {
      totalIn += parsed.inTok;
      totalCache += parsed.cacheRead;
      totalOut += parsed.outTok;
      totalThink += parsed.thinkTok;
      totalResp += parsed.respTok;
      if (parsed.ctx > 0 || parsed.outTok > 0) {
        validSteps.push(parsed);
        const stepRates = registry.getModelPricingRates(
          parsed.rawModelId || parsed.modelName || activeModel,
          parsed.modelName || activeModel
        );
        totalCostUsd += computeStepCostUsd(
          stepRates,
          parsed.inTok,
          parsed.outTok,
          parsed.cacheRead
        );
      }
    }

    if (validSteps.length === 0) {
      const emptyPayload: LiveMetricsPayload = { cascadeId, hasData: false, sig };
      setMetricsCache(dbPath, {
        sig,
        language,
        activeModel,
        modelName: '',
        modelEnum: '',
        rawModelId: '',
        dbCtxLimit: 0,
        contextLimitTokens: FALLBACK_CONTEXT_LIMIT_TOKENS,
        parsedRows,
        lastRowIdx: parsedRows[parsedRows.length - 1]?.idx ?? -1,
        payload: emptyPayload
      });
      return emptyPayload;
    }

    const turnSteps = rawTurnSteps > 0 ? Math.min(rawTurnSteps, validSteps.length) : 0;

    const last = validSteps[validSteps.length - 1];
    const contextLimitTokens = resolveDynamicContextLimit(
      registry,
      activeModel,
      last.modelName,
      last.modelEnum,
      last.rawModelId,
      last.ctxLimit
    );
    const ctxPctRaw = Math.round((last.ctx / contextLimitTokens) * 100);
    const rawContextBreakdown = latestRowData
      ? (extractContextBreakdown(latestRowData, contextLimitTokens) ?? undefined)
      : undefined;

    let isPostCompaction = false;
    if (latestCompaction) {
      if (last.stepIdx !== null) {
        isPostCompaction = latestCompaction.idx > last.stepIdx;
      } else {
        try {
          const maxStep15 = db
            .prepare('SELECT COALESCE(MAX(idx), -1) AS maxIdx FROM steps WHERE step_type = 15')
            .get() as { maxIdx?: number } | undefined;
          isPostCompaction = latestCompaction.idx > Number(maxStep15?.maxIdx ?? -1);
        } catch {
          isPostCompaction = true;
        }
      }
    }

    const postCompaction = isPostCompaction && latestCompaction
      ? buildPostCompactionContext({
          lastCtx: last.ctx,
          contextLimitTokens,
          rawContextBreakdown,
          compactionMetadata: latestCompaction.metadata,
          compactionPayload: latestCompaction.step_payload
        })
      : null;

    const effectiveCtxTok = postCompaction ? postCompaction.ctxTok : last.ctx;
    const ctxPct = postCompaction ? postCompaction.ctxPct : ctxPctRaw;
    const contextBreakdown = postCompaction
      ? postCompaction.contextBreakdown
      : rawContextBreakdown
        ? applyLiveContextTotals(rawContextBreakdown, last.ctx, ctxPctRaw)
        : undefined;
    const tps = computeStepTps(last.outTok, last.ttftSec, last.streamSec, last.totDur);
    const clampedCtxPct = Math.min(100, Math.max(0, ctxPct));
    const ctxClass = ctxPct >= 90 ? 'ag-ctx-crit' : ctxPct >= 75 ? 'ag-ctx-warn' : 'ag-ctx-ok';
    const lastCacheRate = last.ctx > 0 ? ((last.cacheRead / last.ctx) * 100).toFixed(1) : '0.0';
    const sessionCacheRate =
      totalIn + totalCache > 0 ? ((totalCache / (totalIn + totalCache)) * 100).toFixed(1) : '0.0';
    const limitKStr = `${Math.round(contextLimitTokens / 1000)}k`;
    const t = METRICS_I18N[language];

    const cacheHealth =
      summarizeCacheHealth(
        validSteps.map((s) => ({
          idx: s.idx,
          inTok: s.inTok,
          outTok: s.outTok,
          cacheRead: s.cacheRead,
          ctx: s.ctx,
          thinkTok: s.thinkTok,
          respTok: s.respTok,
          ttft: s.ttftSec,
          stream: s.streamSec,
          totDur: s.totDur
        }))
      ) ?? undefined;
    const latestIsBreak = cacheHealth?.tiers[cacheHealth.tiers.length - 1] === 'break';

    // Left inline telemetry segments (single activity icon + compact English labels, space-separated)
    const icoActivity = renderMicroIcon('activity', { className: 'ag-pill-ico ag-pill-ico-main', size: 12 });

    const inlineHtml = [
      icoActivity,
      `<span class="ag-pill-seg ag-pill-seg-speed">`,
      `<span class="ag-pill-val">${Math.round(tps.displayTps)}</span>`,
      `<span class="ag-pill-unit">t/s</span>`,
      `</span>`,
      `<span class="ag-pill-seg ag-pill-seg-ttft">`,
      `<span class="ag-pill-lbl">TTFT</span>`,
      `<span class="ag-pill-val">${last.ttftSec.toFixed(1)}<span class="ag-pill-unit">s</span></span>`,
      `</span>`,
      `<span class="ag-pill-seg ag-pill-seg-out">`,
      `<span class="ag-pill-lbl">Out</span>`,
      `<span class="ag-pill-val">${formatCompactNumber(last.outTok, 2)}</span>`,
      `</span>`
    ].join('');

    // Inline context ring html kept for backwards-compatible payload consumers
    const contextInlineHtml = `<span class="ag-ctx-pill-inner ${ctxClass}">${renderContextRingSvg(clampedCtxPct, ctxClass, 13)}<span class="ag-pill-val">${ctxPct}%</span></span>`;

    const speedSub = tps.usedStream ? t.speedSubStream(tps.e2eTps.toFixed(1)) : t.speedSubE2e;
    const icoArrow = renderMicroIcon('arrowUpRight', { className: 'ag-pop-btn-ico', size: 12 });
    const icoChevronRight = renderMicroIcon('chevronRight', { className: 'ag-ctx-expand-ico', size: 13 });
    const ctxDelta = postCompaction
      ? postCompaction.ctxDelta
      : validSteps.length >= 2
        ? last.ctx - validSteps[validSteps.length - 2].ctx
        : null;

    const footerHtml = renderCardFooterHtml(t, icoArrow);

    const tooltipHtml = buildTelemetryCardHtml({
      t,
      genIndex: last.idx + 1,
      turnSteps,
      displayTps: tps.displayTps,
      e2eTps: tps.e2eTps,
      usedStream: tps.usedStream,
      speedSub,
      totDur: last.totDur,
      ttftSec: last.ttftSec,
      streamSec: last.streamSec,
      inTok: last.inTok,
      cacheRead: last.cacheRead,
      outTok: last.outTok,
      thinkTok: last.thinkTok,
      respTok: last.respTok,
      userStepsCount,
      totalCalls: validSteps.length,
      totalOut,
      totalCostUsd,
      lastCacheRate,
      latestIsBreak,
      footerHtml
    });

    const contextTooltipHtml = buildContextCardHtml({
      t,
      ctxTok: effectiveCtxTok,
      ctxDelta,
      contextLimitTokens,
      limitKStr,
      ctxPct,
      clampedCtxPct,
      ctxClass,
      lastCacheRate,
      latestIsBreak,
      contextBreakdown,
      icoChevronRight
    });

    const payload: LiveMetricsPayload = {
      cascadeId,
      hasData: true,
      sig,
      displayTps: Math.round(tps.displayTps),
      ttft: last.ttftSec,
      ctxTok: effectiveCtxTok,
      ctxPct,
      outTok: last.outTok,
      inlineHtml,
      tooltipHtml,
      contextInlineHtml,
      contextTooltipHtml,
      contextBreakdown,
      cacheHealth,
      sessionCacheHitPct: Number(sessionCacheRate),
      lastCacheHitPct: Number(lastCacheRate)
    };
    setMetricsCache(dbPath, {
      sig,
      language,
      activeModel,
      modelName: last.modelName,
      modelEnum: last.modelEnum,
      rawModelId: last.rawModelId,
      dbCtxLimit: last.ctxLimit,
      contextLimitTokens,
      parsedRows,
      lastRowIdx: parsedRows[parsedRows.length - 1]?.idx ?? -1,
      payload
    });
    return payload;
  } catch {
    return cached?.payload ?? { cascadeId, hasData: false };
  } finally {
    try {
      db.close();
    } catch {}
  }
}
