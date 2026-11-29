import { css, html, LitElement } from 'lit';
import '@m3e/web/button';
import '@m3e/web/chips';
import '@m3e/web/divider';
import '@m3e/web/icon-button';
import '@m3e/web/loading-indicator';
import { formatCompactNumber, formatFullNumber } from '../../shared/format';
import { formatHarnessLabel } from '../../shared/harness';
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
    error: { type: String },
    inDialog: { type: Boolean, attribute: 'in-dialog' },
    showRowNav: { type: Boolean, attribute: 'show-row-nav' },
    hasPrev: { type: Boolean },
    hasNext: { type: Boolean },
    backLabel: { type: String, attribute: 'back-label' },
    hideSessionBtn: { type: Boolean, attribute: 'hide-session-btn' },
    activeCtxKey: { type: String, state: true }
  };

  static styles = css`
    :host {
      display: block;
      height: 100%;
      width: 100%;
      box-sizing: border-box;
      overflow-y: auto;
      overscroll-behavior: contain;
      background: var(--md-sys-color-surface-container-low);
      border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 30%, transparent);
      border-radius: var(--aura-shape-xl, 28px);
      padding: 0 1.25rem 1.25rem 1.25rem;
    }
    *,
    *::before,
    *::after {
      box-sizing: border-box;
    }
    :focus-visible {
      outline: 2px solid var(--md-sys-color-primary, #9b4528);
      outline-offset: 2px;
    }
    .center-load {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 0.75rem;
      padding: 3rem 1rem;
      color: var(--md-sys-color-on-surface-variant);
      font-size: 0.8125rem;
      line-height: 1.5;
      text-align: center;
    }
    .top-bar-minimal {
      position: sticky;
      top: 0;
      z-index: 3;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 0.5rem;
      padding: 0.9rem 0 0.25rem 0;
      background: var(--md-sys-color-surface-container-low);
    }
    .header {
      position: sticky;
      top: 0;
      z-index: 3;
      display: flex;
      flex-direction: column;
      gap: 0.55rem;
      padding: 1rem 0 0.85rem 0;
      margin-bottom: 0.9rem;
      background: var(--md-sys-color-surface-container-low);
      border-bottom: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 22%, transparent);
    }
    .header-main {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 0.75rem;
      width: 100%;
    }
    .drill-nav-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 0.5rem;
      width: 100%;
    }
    .back-btn {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
      min-block-size: 2rem;
      padding: 0.25rem 0.75rem 0.25rem 0.5rem;
      border-radius: 9999px;
      border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 38%, transparent);
      background: var(--md-sys-color-surface-container);
      color: var(--md-sys-color-on-surface);
      font: inherit;
      font-size: 0.78125rem;
      font-weight: 600;
      cursor: pointer;
      transition: background 140ms ease;
    }
    .back-btn:hover {
      background: var(--md-sys-color-surface-container-high);
    }
    .title {
      font-size: 1.125rem;
      font-weight: 700;
      line-height: 1.3;
      color: var(--md-sys-color-on-surface);
      margin: 0;
      word-break: break-word;
    }
    .meta-line {
      display: flex;
      flex-wrap: wrap;
      gap: 0.45rem;
      margin-top: 0.375rem;
      font-size: 0.75rem;
      line-height: 1.4;
      color: var(--md-sys-color-on-surface-variant);
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 0.3rem;
      padding: 0.2rem 0.625rem;
      border-radius: 9999px;
      font-size: 0.6875rem;
      font-weight: 600;
      line-height: 1.3;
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
      padding: 1rem;
      margin-bottom: 0.875rem;
    }
    .section-head {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 0.5rem;
      flex-wrap: wrap;
      margin-bottom: 0.75rem;
    }
    .section-title {
      font-size: 0.71875rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--md-sys-color-on-surface-variant);
      margin: 0 0 0.75rem 0;
    }
    .section-head .section-title {
      margin-bottom: 0;
    }
    .wf-caption {
      font-size: 0.6875rem;
      color: var(--md-sys-color-on-surface-variant);
    }
    .waterfall-bar {
      display: flex;
      height: 12px;
      border-radius: 9999px;
      overflow: hidden;
      background: var(--md-sys-color-surface-container-highest);
      margin-bottom: 0.625rem;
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
      grid-template-columns: repeat(auto-fit, minmax(7rem, 1fr));
      gap: 0.5rem;
    }
    .kv-cell {
      background: var(--md-sys-color-surface-container-low);
      border-radius: 14px;
      padding: 0.625rem 0.75rem;
    }
    .kv-label {
      font-size: 0.6875rem;
      line-height: 1.3;
      color: var(--md-sys-color-on-surface-variant);
    }
    .kv-val {
      font-size: 0.96875rem;
      font-weight: 700;
      line-height: 1.3;
      margin-top: 2px;
      color: var(--md-sys-color-on-surface);
    }
    .reason-list {
      margin: 0.5rem 0 0 0;
      padding-left: 1.125rem;
      font-size: 0.78125rem;
      line-height: 1.45;
      color: var(--md-sys-color-on-surface);
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
    }
    .ctx-visual {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.75rem;
      margin-top: 0.75rem;
    }
    .delta-list {
      width: 100%;
      display: flex;
      flex-direction: column;
      gap: 0.3125rem;
    }
    .delta-row {
      width: 100%;
      border: none;
      font: inherit;
      color: inherit;
      text-align: left;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 0.5rem;
      font-size: 0.75rem;
      padding: 0.4375rem 0.625rem;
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
      gap: 0.375rem;
    }
    .step-item {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 0.5rem;
      padding: 0.5rem 0.75rem;
      border-radius: 12px;
      background: var(--md-sys-color-surface-container-low);
      cursor: pointer;
      border: none;
      text-align: left;
      color: inherit;
      font: inherit;
      font-size: 0.75rem;
      line-height: 1.4;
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
      gap: 0.375rem;
    }
  `;

  declare detail: RequestDetailResponse | null;
  declare loading: boolean;
  declare error: string;
  declare inDialog: boolean;
  declare showRowNav: boolean;
  declare hasPrev: boolean;
  declare hasNext: boolean;
  declare backLabel: string;
  declare hideSessionBtn: boolean;
  declare activeCtxKey: string;

  constructor() {
    super();
    this.detail = null;
    this.loading = false;
    this.error = '';
    this.inDialog = false;
    this.showRowNav = false;
    this.hasPrev = false;
    this.hasNext = false;
    this.backLabel = '';
    this.hideSessionBtn = false;
    this.activeCtxKey = '';
  }

  public focusCloseButton(): void {
    const target = (this.renderRoot.querySelector('#btn-back-inspector') ??
      this.renderRoot.querySelector('#btn-close-inspector')) as HTMLElement | null;
    target?.focus({ preventScroll: true });
  }

  private formatDateTime(ts: number): string {
    if (!ts) return '-';
    return new Date(ts * 1000).toLocaleString();
  }

  private renderRowNavBtns() {
    if (!this.showRowNav) return null;
    return html`
      <m3e-icon-button
        id="btn-prev-request"
        aria-label="Previous request"
        ?disabled=${!this.hasPrev}
        @click=${() =>
          this.dispatchEvent(new CustomEvent('step-prev', { bubbles: true, composed: true }))}
      >
        <aura-icon name="chevron_up" size="18"></aura-icon>
      </m3e-icon-button>
      <aura-tooltip for="btn-prev-request" position="below" ?disabled=${!this.hasPrev}>
        Previous request
      </aura-tooltip>

      <m3e-icon-button
        id="btn-next-request"
        aria-label="Next request"
        ?disabled=${!this.hasNext}
        @click=${() =>
          this.dispatchEvent(new CustomEvent('step-next', { bubbles: true, composed: true }))}
      >
        <aura-icon name="chevron_down" size="18"></aura-icon>
      </m3e-icon-button>
      <aura-tooltip for="btn-next-request" position="below" ?disabled=${!this.hasNext}>
        Next request
      </aura-tooltip>
    `;
  }

  private emitClose() {
    this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
  }

  private renderBackBtn() {
    if (!this.backLabel) return null;
    return html`
      <button
        type="button"
        id="btn-back-inspector"
        class="back-btn"
        aria-label="${this.backLabel}"
        @click=${() => this.emitClose()}
      >
        <aura-icon name="arrow_back" size="16" aria-hidden="true"></aura-icon>
        <span>${this.backLabel}</span>
      </button>
    `;
  }

  private renderCloseBtn() {
    if (this.backLabel) return null;
    return html`
      <m3e-icon-button
        id="btn-close-inspector"
        aria-label="Close inspector"
        @click=${() => this.emitClose()}
      >
        <aura-icon name="close" size="18"></aura-icon>
      </m3e-icon-button>
      <aura-tooltip for="btn-close-inspector" position="below">Close inspector</aura-tooltip>
    `;
  }

  render() {
    if (this.loading) {
      return html`
        <div class="top-bar-minimal">
          <div>${this.renderBackBtn()}</div>
          <div style="display:flex;gap:4px;align-items:center;">
            ${this.renderRowNavBtns()} ${this.renderCloseBtn()}
          </div>
        </div>
        <div class="center-load" role="status" aria-live="polite">
          <m3e-loading-indicator variant="contained"></m3e-loading-indicator>
          <span>Inspecting request metadata & protobuf context...</span>
        </div>
      `;
    }

    if (this.error) {
      return html`
        <div class="top-bar-minimal">
          <div>${this.renderBackBtn()}</div>
          <div style="display:flex;gap:4px;align-items:center;">
            ${this.renderRowNavBtns()} ${this.renderCloseBtn()}
          </div>
        </div>
        <div class="center-load" role="alert">
          <aura-icon name="warning" size="28" style="color:var(--aura-tier-break)"></aura-icon>
          <span>${this.error}</span>
          <m3e-button
            variant="tonal"
            size="small"
            @click=${() =>
              this.dispatchEvent(new CustomEvent('retry-detail', { bubbles: true, composed: true }))}
          >
            Retry
          </m3e-button>
        </div>
      `;
    }

    if (!this.detail) {
      return html`
        <div class="top-bar-minimal">
          <div>${this.renderBackBtn()}</div>
          <div style="display:flex;gap:4px;align-items:center;">${this.renderCloseBtn()}</div>
        </div>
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

    const headingEl = this.inDialog
      ? html`<h1 id="inspector-title" class="title">${r.modelName}</h1>`
      : html`<h2 id="inspector-title" class="title">${r.modelName}</h2>`;

    return html`
      <div class="header">
        ${this.backLabel
          ? html`
              <div class="drill-nav-row">
                ${this.renderBackBtn()}
                <div style="display:flex;gap:4px;align-items:center;flex-shrink:0;">
                  ${this.renderRowNavBtns()}
                </div>
              </div>
            `
          : null}
        <div class="header-main">
          <div>
            ${headingEl}
            <div class="meta-line tabular-nums">
              <span class="pill">${formatHarnessLabel(r.source, true)}</span>
              <span class="pill tier-${r.cacheTier}">Cache: ${r.cacheTier}</span>
              ${r.isSubagent ? html`<span class="pill">Subagent: ${r.agentName || 'worker'}</span>` : null}
            </div>
            <div class="meta-line">
              <time datetime="${r.ts ? new Date(r.ts * 1000).toISOString() : ''}">
                ${this.formatDateTime(r.ts)}
              </time>
              <span>·</span>
              <span>${r.projectName}</span>
              <span>·</span>
              <span>${r.account}</span>
            </div>
            ${r.conversationTitle
              ? html`<div class="meta-line" style="color:var(--md-sys-color-on-surface);font-weight:500;">${r.conversationTitle}</div>`
              : null}
          </div>
          ${!this.backLabel
            ? html`
                <div style="display:flex;gap:4px;align-items:center;flex-shrink:0;">
                  ${this.renderRowNavBtns()}
                  ${!this.hideSessionBtn
                    ? html`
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
                      `
                    : null}
                  ${this.renderCloseBtn()}
                </div>
              `
            : !this.hideSessionBtn
              ? html`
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
                `
              : null}
        </div>
      </div>

      <!-- Timing Waterfall -->
      <div class="section tabular-nums">
        <div class="section-head">
          <h3 class="section-title">Timing Breakdown</h3>
          <span class="wf-caption">TTFT ${ttftPct}% · Stream ${streamPct}%</span>
        </div>
        <div
          class="waterfall-bar"
          role="img"
          aria-label="TTFT ${ttftPct}% and stream ${streamPct}% of total duration"
        >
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
                    const isActive = this.activeCtxKey === d.key;
                    return html`
                      <button
                        type="button"
                        class="delta-row ${isActive ? 'active' : ''}"
                        aria-pressed="${isActive}"
                        @mouseenter=${() => (this.activeCtxKey = d.key)}
                        @mouseleave=${() => (this.activeCtxKey = '')}
                        @focus=${() => (this.activeCtxKey = d.key)}
                        @blur=${() => {
                          if (this.activeCtxKey === d.key) this.activeCtxKey = '';
                        }}
                        @click=${() => {
                          this.activeCtxKey = isActive ? '' : d.key;
                        }}
                      >
                        <span style="display:inline-flex;align-items:center;gap:6px;">
                          <i
                            style="width:8px;height:8px;border-radius:9999px;display:inline-block;background:${CTX_COLORS[d.key] || '#94a3b8'}"
                            aria-hidden="true"
                          ></i>
                          ${d.label}
                        </span>
                        <span>
                          <b>${formatCompactNumber(d.currTokens)}</b>
                          ${d.deltaTokens !== 0
                            ? html` <span class="${deltaClass}">(${sign}${formatCompactNumber(d.deltaTokens)})</span>`
                            : null}
                        </span>
                      </button>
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
                    >
                      ${t.rawName}
                      ${t.category ? html`<small style="opacity:0.75;font-weight:500;">· ${t.category}</small>` : null}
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
