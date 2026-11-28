import { css, html, LitElement } from 'lit';
import '@m3e/web/button';
import '@m3e/web/chips';
import '@m3e/web/divider';
import '@m3e/web/icon-button';
import '@m3e/web/loading-indicator';
import { formatCompactNumber, formatFullNumber } from '../../shared/format';
import type { ContextCategoryKey, RequestDetailResponse } from '../../types';
import type { DonutSliceItem } from '../ui/charts';
import '../ui/charts';
import '../ui/tooltip';

const CTX_COLORS: Record<ContextCategoryKey, string> = {
  system_prompt: '#6366f1',
  system_tools: '#f59e0b',
  memory_files: '#8b5cf6',
  mcp_tools: '#06b6d4',
  skills: '#10b981',
  custom_agents: '#ec4899',
  plugins: '#14b8a6',
  chat_messages: '#d97757',
  other: '#94a3b8'
};

export class AuraRequestInspectorElement extends LitElement {
  static properties = {
    detail: { type: Object },
    loading: { type: Boolean },
    activeCtxKey: { type: String, state: true }
  };

  static styles = css`
    :host {
      display: block;
      height: 100%;
      width: 100%;
      box-sizing: border-box;
      overflow-y: auto;
      background: var(--md-sys-color-surface-container-low);
      border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 30%, transparent);
      border-radius: var(--aura-shape-xl, 28px);
      padding: 20px;
    }
    *,
    *::before,
    *::after {
      box-sizing: border-box;
    }
    .center-load {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 12px;
      padding: 64px 16px;
      color: var(--md-sys-color-on-surface-variant);
      font-size: 13px;
      text-align: center;
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12px;
      margin-bottom: 16px;
    }
    .title {
      font-size: 18px;
      font-weight: 700;
      color: var(--md-sys-color-on-surface);
      margin: 0;
      word-break: break-word;
    }
    .meta-line {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 6px;
      font-size: 12px;
      color: var(--md-sys-color-on-surface-variant);
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 10px;
      border-radius: 9999px;
      font-size: 11px;
      font-weight: 600;
      background: var(--md-sys-color-secondary-container);
      color: var(--md-sys-color-on-secondary-container);
    }
    .pill.tier-healthy {
      background: color-mix(in srgb, var(--aura-tier-healthy) 18%, transparent);
      color: var(--aura-tier-healthy);
    }
    .pill.tier-degraded {
      background: color-mix(in srgb, var(--aura-tier-degraded) 18%, transparent);
      color: var(--aura-tier-degraded);
    }
    .pill.tier-break {
      background: color-mix(in srgb, var(--aura-tier-break) 18%, transparent);
      color: var(--aura-tier-break);
    }
    .section {
      background: var(--md-sys-color-surface-container);
      border-radius: var(--aura-shape-lg, 20px);
      padding: 16px;
      margin-bottom: 14px;
    }
    .section-title {
      font-size: 11.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--md-sys-color-on-surface-variant);
      margin: 0 0 12px 0;
    }
    .waterfall-bar {
      display: flex;
      height: 12px;
      border-radius: 9999px;
      overflow: hidden;
      background: var(--md-sys-color-surface-container-highest);
      margin-bottom: 10px;
    }
    .wf-ttft {
      background: #f59e0b;
    }
    .wf-stream {
      background: var(--md-sys-color-primary);
    }
    .timing-grid,
    .kv-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(112px, 1fr));
      gap: 8px;
    }
    .kv-cell {
      background: var(--md-sys-color-surface-container-low);
      border-radius: 14px;
      padding: 10px 12px;
    }
    .kv-label {
      font-size: 11px;
      color: var(--md-sys-color-on-surface-variant);
    }
    .kv-val {
      font-size: 15.5px;
      font-weight: 700;
      margin-top: 2px;
      color: var(--md-sys-color-on-surface);
    }
    .reason-list {
      margin: 8px 0 0 0;
      padding-left: 18px;
      font-size: 12.5px;
      color: var(--md-sys-color-on-surface);
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .ctx-visual {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 12px;
      margin-top: 12px;
    }
    .delta-list {
      width: 100%;
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .delta-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 12px;
      padding: 6px 10px;
      border-radius: 10px;
      background: var(--md-sys-color-surface-container-low);
      cursor: pointer;
      transition: background 140ms ease;
    }
    .delta-row:hover,
    .delta-row.active {
      background: var(--md-sys-color-surface-container-high);
    }
    .delta-pos {
      color: var(--aura-tier-degraded);
      font-weight: 600;
    }
    .delta-neg {
      color: var(--aura-tier-healthy);
      font-weight: 600;
    }
    .step-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .step-item {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      padding: 8px 12px;
      border-radius: 12px;
      background: var(--md-sys-color-surface-container-low);
      cursor: pointer;
      border: none;
      text-align: left;
      color: inherit;
      font: inherit;
      font-size: 12px;
      transition: background 150ms ease;
    }
    .step-item:hover {
      background: var(--md-sys-color-surface-container-high);
    }
    .step-item.active {
      background: var(--md-sys-color-primary-container);
      color: var(--md-sys-color-on-primary-container);
      font-weight: 600;
    }
    .chip-wrap {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
  `;

  declare detail: RequestDetailResponse | null;
  declare loading: boolean;
  declare activeCtxKey: string;

  constructor() {
    super();
    this.detail = null;
    this.loading = false;
    this.activeCtxKey = '';
  }

  private formatDateTime(ts: number): string {
    if (!ts) return '-';
    return new Date(ts * 1000).toLocaleString();
  }

  render() {
    if (this.loading) {
      return html`
        <div class="center-load">
          <m3e-loading-indicator variant="contained"></m3e-loading-indicator>
          <span>Inspecting request metadata & protobuf context...</span>
        </div>
      `;
    }

    if (!this.detail) {
      return html`
        <div class="center-load">
          <aura-icon name="bolt" size="28"></aura-icon>
          <span>Select any request row to inspect timing, cache health & context breakdown.</span>
        </div>
      `;
    }

    const { request: r, contextBreakdown, contextDelta, cacheDiagnosis, turnSteps, sessionStats } =
      this.detail;
    const totalDur = Math.max(0.01, r.totDur || r.ttftSec + r.streamSec);
    const ttftPct = Math.min(100, Math.round((r.ttftSec / totalDur) * 100));
    const streamPct = 100 - ttftPct;

    const ctxSlices: DonutSliceItem[] = (contextBreakdown?.categories || [])
      .filter((c) => c.tokens > 0)
      .map((c) => ({
        key: c.key,
        label: c.label,
        value: c.tokens,
        color: CTX_COLORS[c.key] || '#94a3b8'
      }));

    return html`
      <div class="header">
        <div>
          <h2 class="title">${r.modelName}</h2>
          <div class="meta-line tabular-nums">
            <span class="pill">${r.source.toUpperCase()}</span>
            <span class="pill tier-${r.cacheTier}">Cache: ${r.cacheTier}</span>
            ${r.isSubagent ? html`<span class="pill">Subagent: ${r.agentName || 'worker'}</span>` : null}
          </div>
          <div class="meta-line">
            <span>${this.formatDateTime(r.ts)}</span>
            <span>·</span>
            <span>${r.projectName}</span>
            <span>·</span>
            <span>${r.account}</span>
          </div>
        </div>
        <div style="display:flex;gap:6px;align-items:center;">
          <m3e-button
            variant="tonal"
            size="extra-small"
            @click=${() =>
              this.dispatchEvent(
                new CustomEvent('inspect-session', {
                  detail: r.conversationId,
                  bubbles: true,
                  composed: true
                })
              )}
          >
            Session
          </m3e-button>
          <m3e-icon-button
            id="btn-close-inspector"
            aria-label="Close inspector"
            @click=${() =>
              this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }))}
          >
            <aura-icon name="close" size="18"></aura-icon>
          </m3e-icon-button>
          <aura-tooltip for="btn-close-inspector" position="below">Close inspector</aura-tooltip>
        </div>
      </div>

      <!-- Timing Waterfall -->
      <div class="section tabular-nums">
        <h3 class="section-title">Timing Breakdown</h3>
        <div class="waterfall-bar" title="TTFT ${ttftPct}% / Stream ${streamPct}%">
          <div class="wf-ttft" style="width:${ttftPct}%"></div>
          <div class="wf-stream" style="width:${streamPct}%"></div>
        </div>
        <div class="timing-grid">
          <div class="kv-cell">
            <div class="kv-label">TTFT (Wait)</div>
            <div class="kv-val">${r.ttftSec.toFixed(2)}s</div>
          </div>
          <div class="kv-cell">
            <div class="kv-label">Stream / Total</div>
            <div class="kv-val">${r.streamSec.toFixed(2)}s / ${r.totDur.toFixed(2)}s</div>
          </div>
          <div class="kv-cell">
            <div class="kv-label">Throughput</div>
            <div class="kv-val">${r.tps} tok/s</div>
          </div>
        </div>
      </div>

      <!-- Token & Cost Grid -->
      <div class="section tabular-nums">
        <h3 class="section-title">Tokens & Cost</h3>
        <div class="kv-grid">
          <div class="kv-cell">
            <div class="kv-label">Uncached Input</div>
            <div class="kv-val">${formatCompactNumber(r.inTok)}</div>
          </div>
          <div class="kv-cell">
            <div class="kv-label">Cache Read</div>
            <div class="kv-val" style="color:var(--aura-tier-healthy)">
              ${formatCompactNumber(r.cacheRead)}
            </div>
          </div>
          <div class="kv-cell">
            <div class="kv-label">Output (Think)</div>
            <div class="kv-val">
              ${formatCompactNumber(r.outTok)}
              ${r.thinkTok > 0 ? html`<small style="font-weight:400"> (${formatCompactNumber(r.thinkTok)})</small>` : null}
            </div>
          </div>
          <div class="kv-cell">
            <div class="kv-label">Context Window</div>
            <div class="kv-val">
              ${formatCompactNumber(r.ctx)}
              ${r.ctxPct > 0 ? html`<small style="font-weight:400"> (${r.ctxPct}%)</small>` : null}
            </div>
          </div>
          <div class="kv-cell">
            <div class="kv-label">Cache Hit</div>
            <div class="kv-val">${r.cacheHitPct !== null ? `${r.cacheHitPct}%` : '-'}</div>
          </div>
          <div class="kv-cell">
            <div class="kv-label">Est. Cost</div>
            <div class="kv-val">$${r.costUsd.toFixed(4)}</div>
          </div>
        </div>
      </div>

      <!-- Cache Diagnosis & Context Breakdown -->
      <div class="section tabular-nums">
        <h3 class="section-title">Cache Health & Context Breakdown</h3>
        <div style="font-size:12px;color:var(--md-sys-color-on-surface-variant)">
          Prev Ctx: <b>${formatFullNumber(cacheDiagnosis.prevCtx)}</b> ➔ Curr Ctx:
          <b>${formatFullNumber(cacheDiagnosis.currCtx)}</b>
          ${cacheDiagnosis.prevCacheHitPct !== null
            ? html` · Hit: <b>${cacheDiagnosis.prevCacheHitPct}%</b> ➔ <b>${cacheDiagnosis.currCacheHitPct ?? 0}%</b>`
            : null}
        </div>
        <ul class="reason-list">
          ${cacheDiagnosis.reasons.map((reason) => html`<li>${reason}</li>`)}
        </ul>

        ${contextBreakdown
          ? html`
              <div class="ctx-visual">
                ${ctxSlices.length > 0
                  ? html`
                      <aura-donut-chart
                        .slices=${ctxSlices}
                        .size=${154}
                        .thickness=${20}
                        centerValue="${formatCompactNumber(contextBreakdown.usedTokens)}"
                        centerLabel="Context"
                        .activeKey=${this.activeCtxKey}
                        @slice-hover=${(e: CustomEvent<{ key: string }>) =>
                          (this.activeCtxKey = e.detail.key)}
                      ></aura-donut-chart>
                    `
                  : null}

                <div class="delta-list">
                  ${contextDelta.map((d) => {
                    const sign = d.deltaTokens > 0 ? '+' : '';
                    const deltaClass =
                      d.deltaTokens > 0 ? 'delta-pos' : d.deltaTokens < 0 ? 'delta-neg' : '';
                    return html`
                      <div
                        class="delta-row ${this.activeCtxKey === d.key ? 'active' : ''}"
                        @mouseenter=${() => (this.activeCtxKey = d.key)}
                        @mouseleave=${() => (this.activeCtxKey = '')}
                      >
                        <span style="display:inline-flex;align-items:center;gap:6px;">
                          <i
                            style="width:8px;height:8px;border-radius:9999px;display:inline-block;background:${CTX_COLORS[d.key] || '#94a3b8'}"
                          ></i>
                          ${d.label}
                        </span>
                        <span>
                          <b>${formatCompactNumber(d.currTokens)}</b>
                          ${d.deltaTokens !== 0
                            ? html` <span class="${deltaClass}">(${sign}${formatCompactNumber(d.deltaTokens)})</span>`
                            : null}
                        </span>
                      </div>
                    `;
                  })}
                </div>
              </div>

              ${contextBreakdown.loadedSkills.length > 0 ||
              contextBreakdown.loadedMcpServers.length > 0 ||
              contextBreakdown.loadedAgents.length > 0
                ? html`
                    <div style="margin-top:12px;">
                      <div class="kv-label" style="margin-bottom:6px;">Loaded Inventory</div>
                      <div class="chip-wrap">
                        ${contextBreakdown.loadedMcpServers.map(
                          (m) => html`<span class="pill">MCP: ${m}</span>`
                        )}
                        ${contextBreakdown.loadedSkills.map(
                          (s) => html`<span class="pill">Skill: ${s}</span>`
                        )}
                        ${contextBreakdown.loadedAgents.map(
                          (a) => html`<span class="pill">Agent: ${a}</span>`
                        )}
                      </div>
                    </div>
                  `
                : null}
            `
          : null}
      </div>

      <!-- Tool Calls -->
      ${r.tools.length > 0
        ? html`
            <div class="section">
              <h3 class="section-title">Triggered Tool Calls (${r.tools.length})</h3>
              <div class="chip-wrap">
                ${r.tools.map(
                  (t) => html`
                    <span
                      class="pill"
                      style="background:color-mix(in srgb, ${t.color} 18%, transparent);color:${t.color}"
                      title="${t.category}"
                    >
                      ${t.rawName}
                    </span>
                  `
                )}
              </div>
            </div>
          `
        : null}

      <!-- Neighboring Turn Steps -->
      <div class="section tabular-nums">
        <h3 class="section-title">
          Turn Sequence · Session Total ${sessionStats.totalRequests} Reqs ($${sessionStats.totalCostUsd.toFixed(3)})
        </h3>
        <div class="step-list">
          ${turnSteps.map(
            (st) => html`
              <button
                type="button"
                class="step-item ${st.genSeq === r.genSeq ? 'active' : ''}"
                @click=${() =>
                  this.dispatchEvent(
                    new CustomEvent('select-step', {
                      detail: { conversationId: r.conversationId, genSeq: st.genSeq },
                      bubbles: true,
                      composed: true
                    })
                  )}
              >
                <span>#${st.genSeq} (Step ${st.stepIdx}) · ${st.modelName}</span>
                <span>
                  In ${formatCompactNumber(st.inTok)} · Cache
                  ${st.cacheHitPct !== null ? `${st.cacheHitPct}%` : '-'} ·
                  ${st.totDur.toFixed(2)}s
                </span>
              </button>
            `
          )}
        </div>
      </div>
    `;
  }
}

if (!customElements.get('aura-request-inspector')) {
  customElements.define('aura-request-inspector', AuraRequestInspectorElement);
}
