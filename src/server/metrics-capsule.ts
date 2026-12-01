import path from 'node:path';
import { summarizeCacheHealth } from '../shared/cache-health';
import { CONTEXT_CATEGORY_COLORS, getContextCategoryLabels } from '../shared/context-meta';
import { escapeHtml, formatCompactNumber, formatFullNumber } from '../shared/format';
import { computeStepCostUsd, ModelPricingRegistry } from '../shared/pricing';
import { computeStepTps } from '../shared/tps';
import type { AuraConfig, ContextBreakdownData, LiveMetricsPayload } from '../types';
import {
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
  speed: string;
  speedSubStream: (e2e: string) => string;
  speedSubE2e: string;
  latency: string;
  ttftLabel: string;
  streamShort: string;
  usedLabel: string;
  freeSpace: string;
  freeShort: string;
  stepInput: string;
  stepOutput: string;
  turnTotal: (steps: number) => string;
  newShort: string;
  cachedShort: string;
  thinkShort: string;
  respShort: string;
  sessionMeta: (turns: number, calls: number) => string;
  sessionShort: string;
  cacheLabel: string;
  hitRate: (rate: string) => string;
  totalOutputShort: string;
  openSessionWeb: string;
  preferences: string;
  openPreferencesHint: string;
  cacheBreakTag: string;
  envMcp: (n: number) => string;
  envSkills: (n: number) => string;
  envAgents: (n: number) => string;
}

const MICRO_ICON_PATHS = {
  bolt: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
  clock: '<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/>',
  out: '<line x1="7" y1="17" x2="17" y2="7"/><polyline points="8 7 17 7 17 16"/>',
  new: '<circle cx="12" cy="12" r="9"/><path d="m16 12-4-4-4 4M12 16V8"/>',
  cached:
    '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/>',
  think:
    '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6M10 22h4"/>',
  resp: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  arrowUpRight: '<path d="M7 17 17 7"/><path d="M7 7h10v10"/>',
  external:
    '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>',
  sliders:
    '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>'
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
    contextWindow: 'Context Window',
    stepsBadge: (steps) => `${steps} steps`,
    speed: 'Speed',
    speedSubStream: (e2e) => `Stream · E2E ${e2e}`,
    speedSubE2e: 'End-to-End',
    latency: 'Latency',
    ttftLabel: 'TTFT',
    streamShort: 'Gen',
    usedLabel: 'Used',
    freeSpace: 'Free space',
    freeShort: 'Free',
    stepInput: 'Step Input',
    stepOutput: 'Step Output',
    turnTotal: (steps) => `Turn (${steps} steps)`,
    newShort: 'New',
    cachedShort: 'Cached',
    thinkShort: 'Think',
    respShort: 'Resp',
    sessionMeta: (turns, calls) =>
      `${turns} ${turns === 1 ? 'turn' : 'turns'} · ${calls} ${calls === 1 ? 'call' : 'calls'}`,
    sessionShort: 'Session',
    cacheLabel: 'Cache',
    hitRate: (rate) => `${rate}% hit`,
    totalOutputShort: 'Out',
    openSessionWeb: 'Open Session in Web',
    preferences: 'Preferences',
    openPreferencesHint: 'Open Aura Preferences sidebar (Right-click trigger)',
    cacheBreakTag: 'Break',
    envMcp: (n) => `${n} MCP`,
    envSkills: (n) => `${n} ${n === 1 ? 'Skill' : 'Skills'}`,
    envAgents: (n) => `${n} ${n === 1 ? 'Agent' : 'Agents'}`
  },
  'zh-CN': {
    latestCall: '实时遥测',
    contextWindow: '上下文窗口',
    stepsBadge: (steps) => `${steps} 步`,
    speed: '生成速率',
    speedSubStream: (e2e) => `流式 · E2E ${e2e}`,
    speedSubE2e: '端到端',
    latency: '响应耗时',
    ttftLabel: '首字',
    streamShort: '生成',
    usedLabel: '已用',
    freeSpace: '剩余可用',
    freeShort: '余',
    stepInput: '本步输入',
    stepOutput: '本步输出',
    turnTotal: (steps) => `本轮 (${steps}步)`,
    newShort: '新增',
    cachedShort: '缓存',
    thinkShort: '思考',
    respShort: '正文',
    sessionMeta: (turns, calls) => `${turns} 轮 · ${calls} 调用`,
    sessionShort: '会话',
    cacheLabel: '缓存',
    hitRate: (rate) => `命中 ${rate}%`,
    totalOutputShort: '总出',
    openSessionWeb: '前往 Web 端查看会话',
    preferences: '偏好',
    openPreferencesHint: '打开 Aura 偏好设置侧边栏（也可右键点击）',
    cacheBreakTag: '缓存失效',
    envMcp: (n) => `${n} MCP`,
    envSkills: (n) => `${n} 技能`,
    envAgents: (n) => `${n} 代理`
  },
  'ja-JP': {
    latestCall: 'リアルタイムテレメトリ',
    contextWindow: 'コンテキストウィンドウ',
    stepsBadge: (steps) => `${steps} ステップ`,
    speed: '生成速度',
    speedSubStream: (e2e) => `生成 · E2E ${e2e}`,
    speedSubE2e: 'エンドツーエンド',
    latency: 'レイテンシ',
    ttftLabel: 'TTFT',
    streamShort: '生成',
    usedLabel: '使用済み',
    freeSpace: '空き容量',
    freeShort: '残り',
    stepInput: 'ステップ入力',
    stepOutput: 'ステップ出力',
    turnTotal: (steps) => `ターン (${steps} 歩)`,
    newShort: '新規',
    cachedShort: 'キャッシュ',
    thinkShort: '思考',
    respShort: '本文',
    sessionMeta: (turns, calls) => `${turns} ターン · ${calls} 回`,
    sessionShort: '累計',
    cacheLabel: 'キャッシュ',
    hitRate: (rate) => `ヒット ${rate}%`,
    totalOutputShort: '総出力',
    openSessionWeb: 'Web でセッションを開く',
    preferences: '設定',
    openPreferencesHint: 'Aura 環境設定を開く（右クリック可）',
    cacheBreakTag: '破損',
    envMcp: (n) => `${n} MCP`,
    envSkills: (n) => `${n} スキル`,
    envAgents: (n) => `${n} エージェント`
  },
  'ko-KR': {
    latestCall: '실시간 텔레메트리',
    contextWindow: '컨텍스트 창',
    stepsBadge: (steps) => `${steps}단계`,
    speed: '생성 속도',
    speedSubStream: (e2e) => `스트림 · E2E ${e2e}`,
    speedSubE2e: '엔드투엔드',
    latency: '지연시간',
    ttftLabel: 'TTFT',
    streamShort: '생성',
    usedLabel: '사용됨',
    freeSpace: '여유 공간',
    freeShort: '여유',
    stepInput: '단계 입력',
    stepOutput: '단계 출력',
    turnTotal: (steps) => `턴 (${steps}단계)`,
    newShort: '신규',
    cachedShort: '캐시',
    thinkShort: '생각',
    respShort: '응답',
    sessionMeta: (turns, calls) => `${turns}턴 · ${calls}회`,
    sessionShort: '누적',
    cacheLabel: '캐시',
    hitRate: (rate) => `적중 ${rate}%`,
    totalOutputShort: '총출력',
    openSessionWeb: 'Web에서 세션 열기',
    preferences: '설정',
    openPreferencesHint: 'Aura 환경설정 열기 (우클릭 가능)',
    cacheBreakTag: '무효화',
    envMcp: (n) => `${n} MCP`,
    envSkills: (n) => `${n} 스킬`,
    envAgents: (n) => `${n} 에이전트`
  }
};

function formatRatioPct(part: number, total: number): string {
  if (!total || total <= 0 || !Number.isFinite(part) || part <= 0) return '0%';
  const pct = (part / total) * 100;
  if (pct < 0.1) return '<0.1%';
  const fixed = pct.toFixed(1);
  return `${fixed.endsWith('.0') ? fixed.slice(0, -2) : fixed}%`;
}

function renderCardFooterHtml(
  t: MetricsTooltipLocale,
  icoArrow: string,
  icoSliders: string
): string {
  return [
    `<div class="ag-pop-footer">`,
    `<button type="button" class="ag-pop-btn ag-pop-btn-web" data-ag-tt-action="open-web"><span>${t.openSessionWeb}</span>${icoArrow}</button>`,
    `<button type="button" class="ag-pop-btn ag-pop-btn-pref" data-ag-tt-action="open-settings" title="${t.openPreferencesHint}">${icoSliders}<span>${t.preferences}</span></button>`,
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
  speedSub: string;
  totDur: number;
  ttftSec: number;
  streamSec: number;
  inTok: number;
  cacheRead: number;
  outTok: number;
  thinkTok: number;
  respTok: number;
  turnOut: number;
  turnThink: number;
  turnResp: number;
  turnDur: number;
  userStepsCount: number;
  totalCalls: number;
  totalOut: number;
  totalCostUsd: number;
  lastCacheRate: string;
  latestIsBreak: boolean;
  icoBolt: string;
  icoClock: string;
  footerHtml: string;
}): string {
  const {
    t,
    genIndex,
    turnSteps,
    displayTps,
    speedSub,
    totDur,
    ttftSec,
    streamSec,
    inTok,
    cacheRead,
    outTok,
    thinkTok,
    respTok,
    turnOut,
    turnThink,
    turnResp,
    turnDur,
    userStepsCount,
    totalCalls,
    totalOut,
    totalCostUsd,
    lastCacheRate,
    latestIsBreak,
    icoBolt,
    icoClock,
    footerHtml
  } = opts;

  const latestBadge =
    turnSteps > 1 ? `Gen #${genIndex} · ${t.stepsBadge(turnSteps)}` : `Gen #${genIndex}`;
  const cachePillHtml = latestIsBreak
    ? `<span class="ag-pop-status is-crit">${t.cacheBreakTag} · ${lastCacheRate}%</span>`
    : `<span class="ag-pop-status is-ok">${t.hitRate(lastCacheRate)}</span>`;

  const [cachePctW, newPctW] = buildFlowSegmentWidths(cacheRead, inTok);
  const [thinkPctW, respPctW] = buildFlowSegmentWidths(thinkTok, respTok);

  const turnRowHtml =
    turnSteps > 1
      ? `<div class="ag-flow-turn"><span class="ag-flow-turn-lbl">${t.turnTotal(turnSteps)}</span><span class="ag-flow-turn-val">${formatFullNumber(turnOut)} · ${t.thinkShort} ${formatFullNumber(turnThink)} / ${t.respShort} ${formatFullNumber(turnResp)} · ${turnDur.toFixed(1)}s</span></div>`
      : '';

  return [
    `<div class="ag-pop-hdr">`,
    `<span class="ag-pop-title-group"><span class="ag-pop-title">${t.latestCall}</span><span class="ag-pop-gen">${latestBadge}</span></span>`,
    cachePillHtml,
    `</div>`,
    `<div class="ag-pop-hero">`,
    `<div class="ag-pop-stat">`,
    `<div class="ag-pop-stat-lbl">${icoBolt}<span>${t.speed}</span></div>`,
    `<div class="ag-pop-stat-val">${displayTps.toFixed(1)}<span class="ag-pop-stat-unit">t/s</span></div>`,
    `<div class="ag-pop-stat-sub">${speedSub}</div>`,
    `</div>`,
    `<div class="ag-pop-hero-sep" aria-hidden="true"></div>`,
    `<div class="ag-pop-stat">`,
    `<div class="ag-pop-stat-lbl">${icoClock}<span>${t.latency}</span></div>`,
    `<div class="ag-pop-stat-val">${totDur.toFixed(2)}<span class="ag-pop-stat-unit">s</span></div>`,
    `<div class="ag-pop-stat-sub">${t.ttftLabel} ${ttftSec.toFixed(2)}s · ${t.streamShort} ${streamSec.toFixed(2)}s</div>`,
    `</div>`,
    `</div>`,
    `<div class="ag-pop-flows">`,
    `<div class="ag-flow-item">`,
    `<div class="ag-flow-top"><span class="ag-flow-lbl">${t.stepInput}</span><span class="ag-flow-legend"><span class="ag-flow-pair"><i class="ag-flow-dot is-cached"></i>${t.cachedShort} <b>${formatFullNumber(cacheRead)}</b></span><span class="ag-flow-pair"><i class="ag-flow-dot is-new"></i>${t.newShort} <b>${formatFullNumber(inTok)}</b></span></span></div>`,
    `<div class="ag-flow-bar"><span class="ag-flow-fill is-cached" style="width:${cachePctW}%"></span><span class="ag-flow-fill is-new" style="width:${newPctW}%"></span></div>`,
    `</div>`,
    `<div class="ag-flow-item">`,
    `<div class="ag-flow-top"><span class="ag-flow-lbl">${t.stepOutput}</span><span class="ag-flow-legend"><span class="ag-flow-total">${formatFullNumber(outTok)}</span><span class="ag-flow-pair"><i class="ag-flow-dot is-think"></i>${t.thinkShort} <b>${formatFullNumber(thinkTok)}</b></span><span class="ag-flow-pair"><i class="ag-flow-dot is-resp"></i>${t.respShort} <b>${formatFullNumber(respTok)}</b></span></span></div>`,
    `<div class="ag-flow-bar"><span class="ag-flow-fill is-think" style="width:${thinkPctW}%"></span><span class="ag-flow-fill is-resp" style="width:${respPctW}%"></span></div>`,
    `</div>`,
    turnRowHtml,
    `</div>`,
    `<div class="ag-pop-session">`,
    `<span class="ag-pop-session-meta">${t.sessionMeta(userStepsCount, totalCalls)} · ${t.totalOutputShort} ${formatCompactNumber(totalOut, 2)}</span>`,
    `<span class="ag-pop-cost">Est. ${formatUsdCompact(totalCostUsd)}</span>`,
    `</div>`,
    footerHtml
  ].join('');
}

function buildContextCardHtml(opts: {
  t: MetricsTooltipLocale;
  language: AuraConfig['language'];
  ctxTok: number;
  contextLimitTokens: number;
  limitKStr: string;
  ctxPct: number;
  clampedCtxPct: number;
  ctxClass: string;
  inTok: number;
  cacheRead: number;
  lastCacheRate: string;
  sessionCacheRate: string;
  latestIsBreak: boolean;
  contextBreakdown?: ContextBreakdownData;
  footerHtml: string;
}): string {
  const {
    t,
    language,
    ctxTok,
    contextLimitTokens,
    limitKStr,
    ctxPct,
    clampedCtxPct,
    ctxClass,
    inTok,
    cacheRead,
    lastCacheRate,
    sessionCacheRate,
    latestIsBreak,
    contextBreakdown,
    footerHtml
  } = opts;
  const catLabels = getContextCategoryLabels(language);
  const activeCats = (contextBreakdown?.categories ?? [])
    .filter((c) => c.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens);

  const barHtml =
    activeCats.length > 0
      ? `<div class="ag-ctx-bar" role="img" aria-label="${ctxPct}%">${activeCats
          .map((cat) => {
            const widthPct = Math.max(0.8, Math.min(100, cat.pct));
            const color = CONTEXT_CATEGORY_COLORS[cat.key];
            return `<span class="ag-ctx-seg" style="width:${widthPct}%;background-color:${color}"></span>`;
          })
          .join('')}</div>`
      : `<div class="ag-ctx-bar" role="img" aria-label="${ctxPct}%"><span class="ag-ctx-seg ag-ctx-seg-single ${ctxClass}" style="width:${clampedCtxPct}%"></span></div>`;

  const rowsParts: string[] = [];
  const limitForRatio = contextBreakdown?.limitTokens ?? contextLimitTokens;
  if (activeCats.length > 0) {
    const visibleCats = activeCats.slice(0, 5);
    const tailCats = activeCats.slice(5);
    for (const cat of visibleCats) {
      const label = catLabels[cat.key] || cat.label;
      rowsParts.push(
        `<div class="ag-ctx-row"><span class="ag-ctx-dot" style="background-color:${CONTEXT_CATEGORY_COLORS[cat.key]}"></span><span class="ag-ctx-lbl">${escapeHtml(label)}</span><span class="ag-ctx-tok">${formatCompactNumber(cat.tokens, 2)}</span><span class="ag-ctx-pct">${formatRatioPct(cat.tokens, limitForRatio)}</span></div>`
      );
    }
    if (tailCats.length > 0) {
      const tailTokens = tailCats.reduce((sum, c) => sum + c.tokens, 0);
      rowsParts.push(
        `<div class="ag-ctx-row"><span class="ag-ctx-dot" style="background-color:${CONTEXT_CATEGORY_COLORS.other}"></span><span class="ag-ctx-lbl">${escapeHtml(catLabels.other)} (+${tailCats.length})</span><span class="ag-ctx-tok">${formatCompactNumber(tailTokens, 2)}</span><span class="ag-ctx-pct">${formatRatioPct(tailTokens, limitForRatio)}</span></div>`
      );
    }
  } else {
    rowsParts.push(
      `<div class="ag-ctx-row"><span class="ag-ctx-dot ag-ctx-dot-accent ${ctxClass}"></span><span class="ag-ctx-lbl">${t.usedLabel}</span><span class="ag-ctx-tok">${formatCompactNumber(ctxTok, 2)}</span><span class="ag-ctx-pct">${ctxPct}%</span></div>`
    );
  }

  const freeTok = Math.max(0, contextBreakdown?.freeTokens ?? contextLimitTokens - ctxTok);
  const freeRowHtml = `<div class="ag-ctx-row ag-ctx-row-free"><span class="ag-ctx-dot ag-ctx-dot-free"></span><span class="ag-ctx-lbl">${t.freeSpace}</span><span class="ag-ctx-tok">${formatCompactNumber(freeTok, 2)}</span><span class="ag-ctx-pct">${formatRatioPct(freeTok, limitForRatio)}</span></div>`;

  const envParts: string[] = [];
  if (contextBreakdown?.loadedMcpServers.length) {
    envParts.push(t.envMcp(contextBreakdown.loadedMcpServers.length));
  }
  if (contextBreakdown?.loadedSkills.length) {
    envParts.push(t.envSkills(contextBreakdown.loadedSkills.length));
  }
  if (contextBreakdown?.loadedAgents.length) {
    envParts.push(t.envAgents(contextBreakdown.loadedAgents.length));
  }
  const envRightText =
    envParts.length > 0
      ? envParts.join(' · ')
      : `${formatCompactNumber(inTok, 2)} ${t.newShort} · ${formatCompactNumber(cacheRead, 2)} ${t.cachedShort}`;

  const cacheLeftHtml = latestIsBreak
    ? `<span class="ag-pop-status is-crit">${t.cacheBreakTag} · ${lastCacheRate}%</span>`
    : `<span class="ag-pop-session-meta">${t.cacheLabel} ${lastCacheRate}% · ${t.sessionShort} ${sessionCacheRate}%</span>`;

  return [
    `<div class="ag-ctx-hero">`,
    `<div class="ag-ctx-hero-left">`,
    `<div class="ag-ctx-gauge">${renderContextRingSvg(clampedCtxPct, ctxClass, 36, 1.9)}</div>`,
    `<div class="ag-ctx-hero-copy">`,
    `<div class="ag-ctx-hero-top"><span class="ag-ctx-hero-pct ${ctxClass}">${ctxPct}%</span><span class="ag-ctx-hero-title">${t.contextWindow}</span></div>`,
    `<div class="ag-ctx-hero-sub">${formatCompactNumber(ctxTok, 2)} / ${limitKStr}</div>`,
    `</div>`,
    `</div>`,
    `<span class="ag-ctx-free-badge">${t.freeShort} ${formatCompactNumber(freeTok, 2)}</span>`,
    `</div>`,
    barHtml,
    `<div class="ag-ctx-panel">${rowsParts.join('')}<div class="ag-ctx-divider"></div>${freeRowHtml}</div>`,
    `<div class="ag-pop-session">${cacheLeftHtml}<span class="ag-ctx-env">${escapeHtml(envRightText)}</span></div>`,
    footerHtml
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

    const turnSlice = rawTurnSteps > 0 ? validSteps.slice(-rawTurnSteps) : [];
    const turnSteps = turnSlice.length;
    let turnOut = 0;
    let turnThink = 0;
    let turnResp = 0;
    let turnDur = 0;
    for (const s of turnSlice) {
      turnOut += s.outTok;
      turnThink += s.thinkTok;
      turnResp += s.respTok;
      turnDur += s.totDur;
    }

    const last = validSteps[validSteps.length - 1];
    const contextLimitTokens = resolveDynamicContextLimit(
      registry,
      activeModel,
      last.modelName,
      last.modelEnum,
      last.rawModelId,
      last.ctxLimit
    );
    const contextBreakdown = latestRowData
      ? (extractContextBreakdown(latestRowData, contextLimitTokens) ?? undefined)
      : undefined;
    const tps = computeStepTps(last.outTok, last.ttftSec, last.streamSec, last.totDur);
    const ctxPct = Math.round((last.ctx / contextLimitTokens) * 100);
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

    // Left inline telemetry segments (borderless, no green status dot, no context ring)
    const icoBolt = renderMicroIcon('bolt', { className: 'ag-pill-ico', size: 11 });
    const icoClock = renderMicroIcon('clock', { className: 'ag-pill-ico', size: 11 });
    const icoOut = renderMicroIcon('out', { className: 'ag-pill-ico', size: 11 });

    const inlineHtml = [
      `<span class="ag-pill-seg ag-pill-seg-speed">`,
      icoBolt,
      `<span class="ag-pill-val">${Math.round(tps.displayTps)}</span>`,
      `<span class="ag-pill-unit">t/s</span>`,
      `</span>`,
      `<span class="ag-pill-seg ag-pill-seg-ttft">`,
      icoClock,
      `<span class="ag-pill-val">${last.ttftSec.toFixed(1)}</span>`,
      `<span class="ag-pill-unit">s</span>`,
      `</span>`,
      `<span class="ag-pill-seg ag-pill-seg-out">`,
      icoOut,
      `<span class="ag-pill-val">${formatCompactNumber(last.outTok, 2)}</span>`,
      `</span>`
    ].join('');

    // Right inline context ring trigger (independent hovercard)
    const contextInlineHtml = `<span class="ag-ctx-pill-inner ${ctxClass}">${renderContextRingSvg(clampedCtxPct, ctxClass, 13)}<span class="ag-pill-val">${ctxPct}%</span></span>`;

    const speedSub = tps.usedStream ? t.speedSubStream(tps.e2eTps.toFixed(1)) : t.speedSubE2e;
    const icoKpiBolt = renderMicroIcon('bolt', { className: 'ag-pop-stat-ico', size: 11 });
    const icoKpiClock = renderMicroIcon('clock', { className: 'ag-pop-stat-ico', size: 11 });
    const icoArrow = renderMicroIcon('arrowUpRight', { className: 'ag-pop-btn-ico', size: 12 });
    const icoSliders = renderMicroIcon('sliders', { className: 'ag-pop-btn-ico', size: 11 });

    const footerHtml = renderCardFooterHtml(t, icoArrow, icoSliders);

    const tooltipHtml = buildTelemetryCardHtml({
      t,
      genIndex: last.idx + 1,
      turnSteps,
      displayTps: tps.displayTps,
      speedSub,
      totDur: last.totDur,
      ttftSec: last.ttftSec,
      streamSec: last.streamSec,
      inTok: last.inTok,
      cacheRead: last.cacheRead,
      outTok: last.outTok,
      thinkTok: last.thinkTok,
      respTok: last.respTok,
      turnOut,
      turnThink,
      turnResp,
      turnDur,
      userStepsCount,
      totalCalls: validSteps.length,
      totalOut,
      totalCostUsd,
      lastCacheRate,
      latestIsBreak,
      icoBolt: icoKpiBolt,
      icoClock: icoKpiClock,
      footerHtml
    });

    const contextTooltipHtml = buildContextCardHtml({
      t,
      language,
      ctxTok: last.ctx,
      contextLimitTokens,
      limitKStr,
      ctxPct,
      clampedCtxPct,
      ctxClass,
      inTok: last.inTok,
      cacheRead: last.cacheRead,
      lastCacheRate,
      sessionCacheRate,
      latestIsBreak,
      contextBreakdown,
      footerHtml
    });

    const payload: LiveMetricsPayload = {
      cascadeId,
      hasData: true,
      sig,
      displayTps: Math.round(tps.displayTps),
      ttft: last.ttftSec,
      ctxTok: last.ctx,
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
