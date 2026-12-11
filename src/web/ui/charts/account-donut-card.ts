import { css, html, LitElement } from 'lit';
import type { OverviewScopeMode } from '../../../shared/analytics';
import { estimateQuotaBucketCost, resolveAccountPlanPresentation } from '../../../shared/account-display';
import { getAccountColor } from '../../../shared/catalog';
import { formatCompactNumber, formatFullNumber } from '../../../shared/format';
import type { AccountQuotaCapacity, AccountTokenStat } from '../../../types';
import type { AuraChartTooltipElement } from '../chart-tooltip';
import '../chart-tooltip';
import {
  formatBreakdownMetricSlice,
  formatBreakdownRowValues,
  renderDonutSplit,
  SCOPE_TOGGLE_OPTIONS
} from './breakdown-donut-card';
import {
  renderConnectedToggleGroup,
  SHARED_CHART_STYLES,
  SHARED_CHART_TOOLBAR_STYLES,
  SHARED_DONUT_CARD_STYLES,
  type ConnectedToggleOption
} from './shared';
import type { DonutSliceItem, TimelineMetricMode } from './types';

type AccountViewMode = 'donut' | 'heatmap';

type AccountRichTip =
  | { kind: 'plan'; account: AccountTokenStat }
  | { kind: 'quota-5h' | 'quota-7d'; account: AccountTokenStat; cap: AccountQuotaCapacity };

const METRIC_OPTIONS: ReadonlyArray<ConnectedToggleOption<TimelineMetricMode>> = [
  { value: 'cost', label: 'Cost' },
  { value: 'tokens', label: 'Tokens' },
  { value: 'requests', label: 'Requests' }
];

const VIEW_OPTIONS: ReadonlyArray<ConnectedToggleOption<AccountViewMode>> = [
  { value: 'donut', label: 'Donut' },
  { value: 'heatmap', label: 'Heatmap' }
];

interface AccountRow {
  account: AccountTokenStat;
  color: string;
  val: number;
  primaryVal: string;
  secondaryDetail: string;
  cacheRate: number;
  untracked: boolean;
  activeSuffix: string;
}

interface AccountDerived {
  isHeatmap: boolean;
  activeMode: TimelineMetricMode;
  metricOptions: ConnectedToggleOption<TimelineMetricMode>[];
  rows: AccountRow[];
  slices: DonutSliceItem[];
  centerValue: string;
  centerLabel: string;
  summaryText: string;
}

function isUntrackedAccount(account: AccountTokenStat): boolean {
  return Boolean(account.isUntracked) || account.account.startsWith('Untracked');
}

export class AuraAccountDonutCardElement extends LitElement {
  static properties = {
    accounts: { type: Array },
    heading: { type: String },
    accountScope: { type: String },
    viewMode: { type: String },
    metricMode: { type: String, state: true },
    hoverKey: { type: String, state: true },
    richTip: { type: Object, state: true }
  };

  static styles = [
    SHARED_CHART_STYLES,
    SHARED_CHART_TOOLBAR_STYLES,
    SHARED_DONUT_CARD_STYLES,
    css`
      .account-badges-inline { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 0.3125rem; }
      .status-badge {
        display: inline-flex; align-items: center; padding: 0.0625rem 0.4375rem; border-radius: 9999px;
        font-size: 0.625rem; font-weight: 700;
        background: color-mix(in oklab, var(--aura-tier-healthy) 16%, transparent);
        color: light-dark(#047857, #34d399);
      }
      .status-badge.muted { background: var(--md-sys-color-surface-container-highest); color: var(--md-sys-color-on-surface-variant); }
      .account-meta-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 0.375rem; padding-inline-start: 1.1875rem; margin-top: 0.25rem; }
      .info-pill {
        display: inline-flex; align-items: center; gap: 0.25rem; min-block-size: 1.5rem;
        border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 42%, transparent);
        background: var(--md-sys-color-surface-container-low); color: var(--md-sys-color-on-surface-variant);
        border-radius: 9999px; padding: 0.125rem 0.5625rem; font: inherit; font-size: 0.6875rem; font-weight: 600; cursor: default;
      }
      .info-pill strong { color: var(--md-sys-color-on-surface); font-weight: 700; }
      .info-pill.plan { background: color-mix(in srgb, var(--md-sys-color-secondary-container) 75%, transparent); color: var(--md-sys-color-on-secondary-container); border-color: transparent; }
      .info-pill.plan.trial { background: color-mix(in srgb, var(--md-sys-color-tertiary-container, #fed7aa) 78%, transparent); color: var(--md-sys-color-on-tertiary-container, #9a3412); border-color: color-mix(in srgb, var(--md-sys-color-tertiary, #f97316) 40%, transparent); }
      .info-pill.plan.ultra { background: color-mix(in srgb, var(--md-sys-color-primary-container) 82%, transparent); color: var(--md-sys-color-on-primary-container); }
      .info-pill.calibrating { opacity: 0.78; font-style: italic; }
      .info-pill:focus-visible { outline: 2px solid var(--md-sys-color-primary); outline-offset: 1px; }
      .heatmap-accounts { margin-top: 0.75rem; }
    `
  ];

  declare accounts: AccountTokenStat[];
  declare heading: string;
  declare accountScope: OverviewScopeMode;
  declare viewMode: AccountViewMode;
  declare metricMode: TimelineMetricMode;
  declare hoverKey: string;
  declare richTip: AccountRichTip | null;

  private derived: AccountDerived | null = null;

  constructor() {
    super();
    this.accounts = [];
    this.heading = 'Account Consumption';
    this.accountScope = 'follow';
    this.viewMode = 'donut';
    this.metricMode = 'cost';
    this.hoverKey = '';
    this.richTip = null;
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.hideRichTip(true);
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    if (
      !this.derived ||
      changed.has('accounts') ||
      changed.has('metricMode') ||
      changed.has('accountScope') ||
      changed.has('viewMode')
    ) {
      this.derived = this.computeDerived();
    }
  }

  private computeDerived(): AccountDerived {
    const allAccounts = (this.accounts || []).filter((a) => a.totalTokens > 0 || a.requests > 0 || (a.cost || 0) > 0);
    const hasCost = allAccounts.some((a) => (a.cost || 0) > 0);
    const activeMode: TimelineMetricMode = this.metricMode === 'cost' && !hasCost ? 'tokens' : this.metricMode;
    const isHeatmap = this.accountScope === 'all-time' && this.viewMode === 'heatmap';

    const rawRows = allAccounts
      .map((account, idx) => ({
        account,
        color: getAccountColor(idx),
        val: activeMode === 'cost' ? account.cost || 0 : activeMode === 'requests' ? account.requests || 0 : account.totalTokens || 0
      }))
      .filter((e) => e.val > 0 || isHeatmap)
      .sort((a, b) => {
        const au = isUntrackedAccount(a.account);
        const bu = isUntrackedAccount(b.account);
        if (au !== bu) return au ? 1 : -1;
        return b.val - a.val || b.account.totalTokens - a.account.totalTokens;
      });

    const total = Math.max(activeMode === 'cost' ? 1e-6 : 1, rawRows.reduce((s, r) => s + r.val, 0));
    const totalTok = allAccounts.reduce((s, a) => s + a.totalTokens, 0);
    const totalCost = allAccounts.reduce((s, a) => s + (a.cost || 0), 0);

    const slices: DonutSliceItem[] = [];
    const rows: AccountRow[] = rawRows.map(({ account: a, color, val }) => {
      if (val > 0) {
        slices.push(
          formatBreakdownMetricSlice(activeMode, {
            key: a.account,
            label: a.account,
            color,
            val,
            total,
            totalTokens: a.totalTokens,
            cost: a.cost || 0,
            requests: a.requests
          })
        );
      }
      const { primaryVal, secondaryDetail } = formatBreakdownRowValues(activeMode, {
        val,
        total,
        totalTokens: a.totalTokens,
        cost: a.cost || 0,
        requests: a.requests
      });
      const rawPrompt = a.inputTok + a.cacheRead;
      return {
        account: a,
        color,
        val,
        primaryVal,
        secondaryDetail,
        cacheRate: rawPrompt > 0 ? Math.round((a.cacheRead / rawPrompt) * 100) : 0,
        untracked: isUntrackedAccount(a),
        activeSuffix: a.activeClients?.length
          ? ` · ${a.activeClients.map((c) => (c === 'cli' ? 'CLI' : 'App')).join(' + ')}`
          : ''
      };
    });

    return {
      isHeatmap,
      activeMode,
      metricOptions: METRIC_OPTIONS.map((o) => (o.value === 'cost' ? { ...o, disabled: !hasCost } : o)),
      rows,
      slices,
      centerValue: activeMode === 'cost' ? `$${total.toFixed(2)}` : formatCompactNumber(total),
      centerLabel: activeMode === 'cost' ? 'Account Cost' : activeMode === 'requests' ? 'Requests' : 'Account Tokens',
      summaryText:
        allAccounts.length > 0
          ? `${allAccounts.length} ${allAccounts.length === 1 ? 'account' : 'accounts'} · ${
              hasCost ? `$${totalCost.toFixed(2)} (${formatCompactNumber(totalTok)} tok)` : `${formatCompactNumber(totalTok)} tokens`
            } · Select a slice or account to filter`
          : 'Select an account to filter Request Stream'
    };
  }

  private get richTooltipEl(): AuraChartTooltipElement | null {
    return this.renderRoot.querySelector('#account-rich-tooltip') as AuraChartTooltipElement | null;
  }

  private showAccountRichTip(tip: AccountRichTip, ev: Event): void {
    const el = ev.currentTarget as HTMLElement | null;
    if (!el) return;
    this.richTip = tip;
    const rect = el.getBoundingClientRect();
    this.richTooltipEl?.showNearAnchor({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
  }

  private hideRichTip(immediate = false): void {
    this.richTip = null;
    void this.richTooltipEl?.hide(immediate);
  }

  private emit(name: string, detail: unknown) {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  private renderRichTooltipContent() {
    const t = this.richTip;
    if (!t) return null;
    if (t.kind === 'plan') {
      const p = t.account.planDetails || t.account.quotaCapacity?.planDetails;
      const tierName = p?.userTierName || t.account.userTier || t.account.quotaCapacity?.userTier;
      const planName = p?.planName || t.account.planName || t.account.quotaCapacity?.planName;
      if (!planName && !tierName) return null;
      const planInfo = resolveAccountPlanPresentation({ planName, userTierName: p?.userTierName || tierName, userTierId: p?.userTierId, teamsTier: p?.teamsTier });
      return html`
        <div class="tip-head"><span>Account Subscription</span><span>${planInfo.fullTierName}</span></div>
        ${planName ? html`<div class="tip-row"><span class="tip-k">Plan</span><span class="tip-v">${planName}</span></div>` : null}
        ${p?.teamsTier ? html`<div class="tip-row"><span class="tip-k">Teams Tier</span><span class="tip-v">${p.teamsTier}</span></div>` : null}
        ${typeof p?.monthlyPromptCredits === 'number' ? html`<div class="tip-row"><span class="tip-k">Monthly Prompt Credits</span><span class="tip-v">${formatFullNumber(p.monthlyPromptCredits)}</span></div>` : null}
        ${typeof p?.monthlyFlowCredits === 'number' ? html`<div class="tip-row"><span class="tip-k">Monthly Flow Credits</span><span class="tip-v">${formatFullNumber(p.monthlyFlowCredits)}</span></div>` : null}
        ${p?.userTierId ? html`<div class="tip-foot">Tier ID: ${p.userTierId}</div>` : null}
      `;
    }

    const is5h = t.kind === 'quota-5h';
    const cap = t.cap;
    const bucketCost = is5h ? estimateQuotaBucketCost(cap.fiveHourCost, cap.fiveHourTokens) : estimateQuotaBucketCost(cap.sevenDayCost, cap.sevenDayTokens);
    const frac = is5h ? cap.fiveHourFraction : cap.weeklyFraction;
    const usedTok = is5h ? cap.fiveHourUsed : cap.sevenDayUsed;
    const usedCost = is5h ? cap.fiveHourUsedCost : cap.sevenDayUsedCost;
    const capTok = is5h ? cap.fiveHourTokens : cap.sevenDayTokens;
    const usageText = [
      typeof usedCost === 'number' ? `$${usedCost.toFixed(2)}` : '',
      typeof usedTok === 'number' ? `${formatCompactNumber(usedTok)} tok` : ''
    ].filter(Boolean).join(' · ');

    return html`
      <div class="tip-head">
        <span>${is5h ? '5-Hour Rolling Budget' : '7-Day Rolling Budget'}</span>
        <span>${bucketCost !== undefined ? `~$${bucketCost.toFixed(2)}` : 'Calibrated'}</span>
      </div>
      ${typeof frac === 'number' ? html`<div class="tip-row"><span class="tip-k">Remaining Quota</span><span class="tip-v">${(frac * 100).toFixed(1)}%</span></div>` : null}
      ${usageText ? html`<div class="tip-row"><span class="tip-k">Window Usage</span><span class="tip-v">${usageText}</span></div>` : null}
      ${typeof capTok === 'number' && capTok > 0 ? html`<div class="tip-row"><span class="tip-k">Est. Token Capacity</span><span class="tip-v">~${formatCompactNumber(capTok)} tok</span></div>` : null}
      ${cap.activeGroupId ? html`<div class="tip-row"><span class="tip-k">Quota Group</span><span class="tip-v">${cap.activeGroupId}</span></div>` : null}
    `;
  }

  private renderQuotaPill(label: string, kind: 'quota-5h' | 'quota-7d', a: AccountTokenStat, cap: AccountQuotaCapacity, cost: number | undefined, frac: number | undefined) {
    if (cost === undefined) return html`<span class="info-pill calibrating">${label}: Calibrating...</span>`;
    return html`
      <button
        type="button"
        class="info-pill"
        @mouseenter=${(e: Event) => this.showAccountRichTip({ kind, account: a, cap }, e)}
        @mouseleave=${() => this.hideRichTip()}
        @focus=${(e: Event) => this.showAccountRichTip({ kind, account: a, cap }, e)}
        @blur=${() => this.hideRichTip()}
      >
        <span>${label}</span>
        <strong>~$${cost.toFixed(2)}</strong>
        ${typeof frac === 'number' ? html`<span>· ${Math.round(frac * 100)}%</span>` : null}
      </button>
    `;
  }

  private renderAccountMetaPills(a: AccountTokenStat) {
    const plan = a.planDetails || a.quotaCapacity?.planDetails;
    const cap = a.quotaCapacity;
    const rawPlanName = plan?.planName || a.planName || cap?.planName;
    const rawTierName = plan?.userTierName || a.userTier || cap?.userTier;
    if (!rawPlanName && !rawTierName && !cap) return null;

    const planInfo = resolveAccountPlanPresentation({ planName: rawPlanName, userTierName: rawTierName, userTierId: plan?.userTierId, teamsTier: plan?.teamsTier });
    const hasPlanBadge = Boolean((rawPlanName || rawTierName) && planInfo.badgeLabel);
    const planPillClass = ['info-pill', 'plan', planInfo.isTrial ? 'trial' : '', planInfo.isUltra ? 'ultra' : ''].filter(Boolean).join(' ');

    return html`
      ${hasPlanBadge
        ? html`
            <button
              type="button"
              class="${planPillClass}"
              aria-label="${planInfo.fullTierName}"
              @mouseenter=${(e: Event) => this.showAccountRichTip({ kind: 'plan', account: a }, e)}
              @mouseleave=${() => this.hideRichTip()}
              @focus=${(e: Event) => this.showAccountRichTip({ kind: 'plan', account: a }, e)}
              @blur=${() => this.hideRichTip()}
            >
              ${planInfo.badgeLabel}
            </button>
          `
        : null}
      ${cap
        ? cap.status === 'calibrated'
          ? html`
              ${this.renderQuotaPill('5h', 'quota-5h', a, cap, estimateQuotaBucketCost(cap.fiveHourCost, cap.fiveHourTokens), cap.fiveHourFraction)}
              ${this.renderQuotaPill('7d', 'quota-7d', a, cap, estimateQuotaBucketCost(cap.sevenDayCost, cap.sevenDayTokens), cap.weeklyFraction)}
            `
          : html`<span class="info-pill calibrating">Calibrating Quota Capacity...</span>`
        : null}
    `;
  }

  private renderAccountRows(d: AccountDerived, listClass = 'donut-list') {
    return html`
      <div class=${listClass}>
        ${d.rows.map(({ account: a, color, primaryVal, secondaryDetail, cacheRate, untracked, activeSuffix }) => {
          const pills = this.renderAccountMetaPills(a);
          return html`
            <div
              class="seg-item ${this.hoverKey === a.account ? 'active' : ''}"
              @mouseenter=${() => (this.hoverKey = a.account)}
              @mouseleave=${() => (this.hoverKey = '')}
            >
              <button
                type="button"
                class="seg-row-btn"
                @focus=${() => (this.hoverKey = a.account)}
                @blur=${() => (this.hoverKey = '')}
                @click=${() => this.emit('account-select', { account: a.account })}
              >
                <div class="seg-top">
                  <div class="seg-left">
                    <i class="swatch-dot" aria-hidden="true" style="background:${color}"></i>
                    <div class="seg-title account-badges-inline">
                      <span>${a.account}</span>
                      ${untracked
                        ? html`<span class="status-badge muted">Pre-tracking</span>`
                        : a.isCurrent
                          ? html`<span class="status-badge">Active${activeSuffix}</span>`
                          : null}
                    </div>
                  </div>
                  <div class="seg-right">
                    <div class="seg-val">${primaryVal}</div>
                    <div class="seg-pct">${secondaryDetail}</div>
                  </div>
                </div>
                <div class="seg-meta">
                  ${d.activeMode !== 'requests' ? html`<span>${a.requests} reqs</span>` : null}
                  <span>${a.conversationCount} ${a.conversationCount === 1 ? 'session' : 'sessions'}</span>
                  <span>Cache ${cacheRate}%</span>
                  <span>In ${formatCompactNumber(a.inputTok)}</span>
                  <span>Out ${formatCompactNumber(a.outTok)}</span>
                  ${a.thinkTok > 0 ? html`<span>Think ${formatCompactNumber(a.thinkTok)}</span>` : null}
                </div>
              </button>
              ${pills ? html`<div class="account-meta-bar">${pills}</div>` : null}
            </div>
          `;
        })}
      </div>
    `;
  }

  render() {
    const d = this.derived ?? this.computeDerived();
    return html`
      <section class="chart-shell tabular-nums" aria-labelledby="account-donut-heading">
        <div class="header">
          <div class="title-block">
            <h2 id="account-donut-heading" class="title">${this.heading}</h2>
            <div class="subtitle">${d.summaryText}</div>
          </div>
          <div class="chart-toolbar" role="toolbar" aria-label="Account consumption controls">
            ${!d.isHeatmap && d.slices.length > 0
              ? html`
                  <div class="toolbar-group" role="group" aria-label="Account breakdown metric">
                    ${renderConnectedToggleGroup({
                      ariaLabel: 'Account breakdown metric',
                      value: d.activeMode,
                      options: d.metricOptions,
                      onChange: (next) => {
                        this.metricMode = next;
                        this.hoverKey = '';
                      }
                    })}
                  </div>
                  <span class="tb-sep" role="separator" aria-orientation="vertical"></span>
                `
              : null}
            ${this.accountScope === 'all-time'
              ? html`
                  <div class="toolbar-group" role="group" aria-label="Account chart mode">
                    ${renderConnectedToggleGroup({
                      ariaLabel: 'Account chart mode',
                      value: this.viewMode,
                      options: VIEW_OPTIONS,
                      onChange: (viewMode) => {
                        this.hoverKey = '';
                        this.emit('account-view-change', { viewMode });
                      }
                    })}
                  </div>
                  <span class="tb-sep" role="separator" aria-orientation="vertical"></span>
                `
              : null}
            <div class="toolbar-group" role="group" aria-label="Account time scope">
              ${renderConnectedToggleGroup({
                ariaLabel: 'Account time scope',
                value: this.accountScope,
                options: SCOPE_TOGGLE_OPTIONS,
                onChange: (scope) => {
                  this.hoverKey = '';
                  this.emit('account-scope-change', { scope });
                }
              })}
            </div>
          </div>
        </div>

        ${d.isHeatmap
          ? html`
              <slot name="heatmap"></slot>
              ${d.rows.length > 0 ? this.renderAccountRows(d, 'donut-list heatmap-accounts') : null}
            `
          : d.slices.length === 0
            ? html`<div class="empty">No account consumption recorded in range.</div>`
            : renderDonutSplit({
                slices: d.slices,
                centerValue: d.centerValue,
                centerLabel: d.centerLabel,
                activeKey: this.hoverKey,
                onHover: (key) => (this.hoverKey = key),
                onSelect: (slice) => this.emit('account-select', { account: slice.key }),
                listContent: this.renderAccountRows(d)
              })}

        <aura-chart-tooltip id="account-rich-tooltip">${this.renderRichTooltipContent()}</aura-chart-tooltip>
      </section>
    `;
  }
}
