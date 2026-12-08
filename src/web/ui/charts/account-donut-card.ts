import { css, html, LitElement } from 'lit';
import type { OverviewScopeMode } from '../../../shared/analytics';
import {
  estimateQuotaBucketCost,
  resolveAccountPlanPresentation
} from '../../../shared/account-display';
import { getAccountColor } from '../../../shared/catalog';
import { formatCompactNumber, formatFullNumber } from '../../../shared/format';
import type { AccountQuotaCapacity, AccountTokenStat } from '../../../types';
import type { AuraChartTooltipElement } from '../chart-tooltip';
import '../chart-tooltip';
import './donut-chart';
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

const SCOPE_OPTIONS: ReadonlyArray<ConnectedToggleOption<OverviewScopeMode>> = [
  { value: 'follow', label: 'Range' },
  { value: 'all-time', label: 'All Time' }
];

function isUntrackedAccount(account: AccountTokenStat): boolean {
  return Boolean(account.isUntracked) || account.account.startsWith('Untracked');
}

function getAccountMetricValue(account: AccountTokenStat, mode: TimelineMetricMode): number {
  if (mode === 'cost') return account.cost || 0;
  if (mode === 'requests') return account.requests || 0;
  return account.totalTokens || 0;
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
      .account-badges-inline {
        display: inline-flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 0.3125rem;
      }
      .status-badge {
        display: inline-flex;
        align-items: center;
        padding: 0.0625rem 0.4375rem;
        border-radius: 9999px;
        font-size: 0.625rem;
        font-weight: 700;
        background: color-mix(in oklab, var(--aura-tier-healthy) 16%, transparent);
        color: light-dark(#047857, #34d399);
      }
      .status-badge.muted {
        background: var(--md-sys-color-surface-container-highest);
        color: var(--md-sys-color-on-surface-variant);
      }
      .account-meta-bar {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 0.375rem;
        padding-inline-start: 1.1875rem;
        margin-top: 0.25rem;
      }
      .info-pill {
        display: inline-flex;
        align-items: center;
        gap: 0.25rem;
        min-block-size: 1.5rem;
        border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 42%, transparent);
        background: var(--md-sys-color-surface-container-low);
        color: var(--md-sys-color-on-surface-variant);
        border-radius: 9999px;
        padding: 0.125rem 0.5625rem;
        font: inherit;
        font-size: 0.6875rem;
        font-weight: 600;
        cursor: default;
      }
      .info-pill strong {
        color: var(--md-sys-color-on-surface);
        font-weight: 700;
      }
      .info-pill.plan {
        background: color-mix(in srgb, var(--md-sys-color-secondary-container) 75%, transparent);
        color: var(--md-sys-color-on-secondary-container);
        border-color: transparent;
      }
      .info-pill.plan.trial {
        background: color-mix(in srgb, var(--md-sys-color-tertiary-container, #fed7aa) 78%, transparent);
        color: var(--md-sys-color-on-tertiary-container, #9a3412);
        border-color: color-mix(in srgb, var(--md-sys-color-tertiary, #f97316) 40%, transparent);
      }
      .info-pill.plan.ultra {
        background: color-mix(in srgb, var(--md-sys-color-primary-container) 82%, transparent);
        color: var(--md-sys-color-on-primary-container);
      }
      .info-pill.calibrating {
        opacity: 0.78;
        font-style: italic;
      }
      .info-pill:focus-visible {
        outline: 2px solid var(--md-sys-color-primary);
        outline-offset: 1px;
      }
      .heatmap-accounts {
        margin-top: 0.75rem;
      }
    `
  ];

  declare accounts: AccountTokenStat[];
  declare heading: string;
  declare accountScope: OverviewScopeMode;
  declare viewMode: AccountViewMode;
  declare metricMode: TimelineMetricMode;
  declare hoverKey: string;
  declare richTip: AccountRichTip | null;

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

  private get richTooltipEl(): AuraChartTooltipElement | null {
    return this.renderRoot.querySelector('#account-rich-tooltip') as AuraChartTooltipElement | null;
  }

  private showAccountRichTip(tip: AccountRichTip, ev: Event): void {
    const el = ev.currentTarget as HTMLElement | null;
    if (!el) return;
    this.richTip = tip;
    const rect = el.getBoundingClientRect();
    this.richTooltipEl?.showNearAnchor({
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom
    });
  }

  private hideRichTip(immediate = false): void {
    this.richTip = null;
    void this.richTooltipEl?.hide(immediate);
  }

  private emitAccountSelect(account: string): void {
    this.dispatchEvent(
      new CustomEvent('account-select', {
        detail: { account },
        bubbles: true,
        composed: true
      })
    );
  }

  private emitScopeChange(scope: OverviewScopeMode): void {
    this.dispatchEvent(
      new CustomEvent('account-scope-change', {
        detail: { scope },
        bubbles: true,
        composed: true
      })
    );
  }

  private emitViewChange(viewMode: AccountViewMode): void {
    this.dispatchEvent(
      new CustomEvent('account-view-change', {
        detail: { viewMode },
        bubbles: true,
        composed: true
      })
    );
  }

  private renderRichTooltipContent() {
    const t = this.richTip;
    if (!t) return null;

    if (t.kind === 'plan') {
      const p = t.account.planDetails || t.account.quotaCapacity?.planDetails;
      const tierName = p?.userTierName || t.account.userTier || t.account.quotaCapacity?.userTier;
      const planName = p?.planName || t.account.planName || t.account.quotaCapacity?.planName;
      if (!planName && !tierName) return null;
      const planInfo = resolveAccountPlanPresentation({
        planName,
        userTierName: p?.userTierName || tierName,
        userTierId: p?.userTierId,
        teamsTier: p?.teamsTier
      });
      return html`
        <div class="tip-head">
          <span>Account Subscription</span>
          <span>${planInfo.fullTierName}</span>
        </div>
        ${planName
          ? html`
              <div class="tip-row">
                <span class="tip-k">Plan</span>
                <span class="tip-v">${planName}</span>
              </div>
            `
          : null}
        ${p?.teamsTier
          ? html`
              <div class="tip-row">
                <span class="tip-k">Teams Tier</span>
                <span class="tip-v">${p.teamsTier}</span>
              </div>
            `
          : null}
        ${typeof p?.monthlyPromptCredits === 'number'
          ? html`
              <div class="tip-row">
                <span class="tip-k">Monthly Prompt Credits</span>
                <span class="tip-v">${formatFullNumber(p.monthlyPromptCredits)}</span>
              </div>
            `
          : null}
        ${typeof p?.monthlyFlowCredits === 'number'
          ? html`
              <div class="tip-row">
                <span class="tip-k">Monthly Flow Credits</span>
                <span class="tip-v">${formatFullNumber(p.monthlyFlowCredits)}</span>
              </div>
            `
          : null}
        ${p?.userTierId ? html`<div class="tip-foot">Tier ID: ${p.userTierId}</div>` : null}
      `;
    }

    const is5h = t.kind === 'quota-5h';
    const cap = t.cap;
    const bucketCost = is5h
      ? estimateQuotaBucketCost(cap.fiveHourCost, cap.fiveHourTokens)
      : estimateQuotaBucketCost(cap.sevenDayCost, cap.sevenDayTokens);
    const frac = is5h ? cap.fiveHourFraction : cap.weeklyFraction;
    const usedTok = is5h ? cap.fiveHourUsed : cap.sevenDayUsed;
    const usedCost = is5h ? cap.fiveHourUsedCost : cap.sevenDayUsedCost;
    const capTok = is5h ? cap.fiveHourTokens : cap.sevenDayTokens;

    return html`
      <div class="tip-head">
        <span>${is5h ? '5-Hour Rolling Budget' : '7-Day Rolling Budget'}</span>
        <span>${bucketCost !== undefined ? `~$${bucketCost.toFixed(2)}` : 'Calibrated'}</span>
      </div>
      ${typeof frac === 'number'
        ? html`
            <div class="tip-row">
              <span class="tip-k">Remaining Quota</span>
              <span class="tip-v">${(frac * 100).toFixed(1)}%</span>
            </div>
          `
        : null}
      ${typeof usedTok === 'number' || typeof usedCost === 'number'
        ? html`
            <div class="tip-row">
              <span class="tip-k">Window Usage</span>
              <span class="tip-v">
                ${[
                  typeof usedCost === 'number' ? `$${usedCost.toFixed(2)}` : '',
                  typeof usedTok === 'number' ? `${formatCompactNumber(usedTok)} tok` : ''
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </div>
          `
        : null}
      ${typeof capTok === 'number' && capTok > 0
        ? html`
            <div class="tip-row">
              <span class="tip-k">Est. Token Capacity</span>
              <span class="tip-v">~${formatCompactNumber(capTok)} tok</span>
            </div>
          `
        : null}
      ${cap.activeGroupId
        ? html`
            <div class="tip-row">
              <span class="tip-k">Quota Group</span>
              <span class="tip-v">${cap.activeGroupId}</span>
            </div>
          `
        : null}
    `;
  }

  private renderAccountMetaPills(a: AccountTokenStat) {
    const plan = a.planDetails || a.quotaCapacity?.planDetails;
    const cap = a.quotaCapacity;
    const rawPlanName = plan?.planName || a.planName || cap?.planName;
    const rawTierName = plan?.userTierName || a.userTier || cap?.userTier;
    if (!rawPlanName && !rawTierName && !cap) return null;

    const planInfo = resolveAccountPlanPresentation({
      planName: rawPlanName,
      userTierName: rawTierName,
      userTierId: plan?.userTierId,
      teamsTier: plan?.teamsTier
    });
    const hasPlanBadge = Boolean(rawPlanName || rawTierName) && Boolean(planInfo.badgeLabel);
    const planPillClass = [
      'info-pill',
      'plan',
      planInfo.isTrial ? 'trial' : '',
      planInfo.isUltra ? 'ultra' : ''
    ]
      .filter(Boolean)
      .join(' ');

    const cost5h = cap ? estimateQuotaBucketCost(cap.fiveHourCost, cap.fiveHourTokens) : undefined;
    const cost7d = cap ? estimateQuotaBucketCost(cap.sevenDayCost, cap.sevenDayTokens) : undefined;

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
              ${cost5h !== undefined
                ? html`
                    <button
                      type="button"
                      class="info-pill"
                      @mouseenter=${(e: Event) =>
                        this.showAccountRichTip({ kind: 'quota-5h', account: a, cap }, e)}
                      @mouseleave=${() => this.hideRichTip()}
                      @focus=${(e: Event) =>
                        this.showAccountRichTip({ kind: 'quota-5h', account: a, cap }, e)}
                      @blur=${() => this.hideRichTip()}
                    >
                      <span>5h</span>
                      <strong>~$${cost5h.toFixed(2)}</strong>
                      ${typeof cap.fiveHourFraction === 'number'
                        ? html`<span>· ${Math.round(cap.fiveHourFraction * 100)}%</span>`
                        : null}
                    </button>
                  `
                : html`<span class="info-pill calibrating">5h: Calibrating...</span>`}
              ${cost7d !== undefined
                ? html`
                    <button
                      type="button"
                      class="info-pill"
                      @mouseenter=${(e: Event) =>
                        this.showAccountRichTip({ kind: 'quota-7d', account: a, cap }, e)}
                      @mouseleave=${() => this.hideRichTip()}
                      @focus=${(e: Event) =>
                        this.showAccountRichTip({ kind: 'quota-7d', account: a, cap }, e)}
                      @blur=${() => this.hideRichTip()}
                    >
                      <span>7d</span>
                      <strong>~$${cost7d.toFixed(2)}</strong>
                      ${typeof cap.weeklyFraction === 'number'
                        ? html`<span>· ${Math.round(cap.weeklyFraction * 100)}%</span>`
                        : null}
                    </button>
                  `
                : html`<span class="info-pill calibrating">7d: Calibrating...</span>`}
            `
          : html`<span class="info-pill calibrating">Calibrating Quota Capacity...</span>`
        : null}
    `;
  }

  private renderAccountRows(
    rows: Array<{ account: AccountTokenStat; color: string; val: number }>,
    total: number,
    activeMode: TimelineMetricMode,
    listClass = 'donut-list'
  ) {
    return html`
      <div class=${listClass}>
        ${rows.map(({ account: a, color, val }) => {
          const pct = (val / total) * 100;
          const active = this.hoverKey === a.account;
          const untracked = isUntrackedAccount(a);
          const activeSuffix =
            a.activeClients && a.activeClients.length > 0
              ? ` · ${a.activeClients.map((c) => (c === 'cli' ? 'CLI' : 'App')).join(' + ')}`
              : '';
          const rawPrompt = a.inputTok + a.cacheRead;
          const cacheRate = rawPrompt > 0 ? Math.round((a.cacheRead / rawPrompt) * 100) : 0;
          const pills = this.renderAccountMetaPills(a);

          const primaryVal =
            activeMode === 'cost'
              ? `$${(a.cost || 0).toFixed(2)}`
              : activeMode === 'requests'
                ? formatFullNumber(a.requests)
                : formatCompactNumber(a.totalTokens);

          const secondaryDetail =
            activeMode === 'cost'
              ? `${pct.toFixed(1)}% · ${formatCompactNumber(a.totalTokens)} tok`
              : activeMode === 'requests'
                ? `${pct.toFixed(1)}% · ${formatCompactNumber(a.totalTokens)} tok`
                : (a.cost || 0) > 0
                  ? `${pct.toFixed(1)}% · $${(a.cost || 0).toFixed(2)}`
                  : `${pct.toFixed(1)}% · ${a.requests} reqs`;

          return html`
            <div
              class="seg-item ${active ? 'active' : ''}"
              @mouseenter=${() => (this.hoverKey = a.account)}
              @mouseleave=${() => (this.hoverKey = '')}
            >
              <button
                type="button"
                class="seg-row-btn"
                @focus=${() => (this.hoverKey = a.account)}
                @blur=${() => (this.hoverKey = '')}
                @click=${() => this.emitAccountSelect(a.account)}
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
                  ${activeMode !== 'requests' ? html`<span>${a.requests} reqs</span>` : null}
                  <span>${a.conversationCount} ${a.conversationCount === 1 ? 'session' : 'sessions'}</span>
                  <span>Cache ${cacheRate}%</span>
                  <span>In ${formatCompactNumber(a.inputTok)}</span>
                  <span>Out ${formatCompactNumber(a.outTok)}</span>
                  ${a.thinkTok > 0
                    ? html`<span>Think ${formatCompactNumber(a.thinkTok)}</span>`
                    : null}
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
    const allAccounts = (this.accounts || []).filter(
      (a) => a.totalTokens > 0 || a.requests > 0 || (a.cost || 0) > 0
    );
    const hasCost = allAccounts.some((a) => (a.cost || 0) > 0);
    const activeMode: TimelineMetricMode =
      this.metricMode === 'cost' && !hasCost ? 'tokens' : this.metricMode;
    const isHeatmap = this.accountScope === 'all-time' && this.viewMode === 'heatmap';

    // Assign palette colors before sorting by active metric so colors match Timeline and stay stable across toggles.
    const coloredAccounts = allAccounts.map((account, idx) => ({
      account,
      color: getAccountColor(idx)
    }));

    const rows = coloredAccounts
      .map((entry) => ({
        ...entry,
        val: getAccountMetricValue(entry.account, activeMode)
      }))
      .filter((entry) => entry.val > 0 || isHeatmap)
      .sort((a, b) => {
        const au = isUntrackedAccount(a.account);
        const bu = isUntrackedAccount(b.account);
        if (au && !bu) return 1;
        if (!au && bu) return -1;
        return b.val - a.val || b.account.totalTokens - a.account.totalTokens;
      });

    const total = Math.max(
      activeMode === 'cost' ? 1e-6 : 1,
      rows.reduce((sum, r) => sum + r.val, 0)
    );
    const totalTok = allAccounts.reduce((sum, a) => sum + a.totalTokens, 0);
    const totalCost = allAccounts.reduce((sum, a) => sum + (a.cost || 0), 0);

    const slices: DonutSliceItem[] = rows
      .filter((r) => r.val > 0)
      .map(({ account: a, color, val }) => {
        const pct = (val / total) * 100;
        if (activeMode === 'cost') {
          return {
            key: a.account,
            label: a.account,
            value: val,
            color,
            formattedValue: `$${val.toFixed(2)}`,
            subtext: `${formatCompactNumber(a.totalTokens)} tok · ${a.requests} reqs`
          };
        }
        if (activeMode === 'requests') {
          return {
            key: a.account,
            label: a.account,
            value: val,
            color,
            formattedValue: `${formatFullNumber(val)} reqs`,
            subtext:
              (a.cost || 0) > 0
                ? `$${(a.cost || 0).toFixed(2)} · ${formatCompactNumber(a.totalTokens)} tok`
                : `${formatCompactNumber(a.totalTokens)} tok`
          };
        }
        return {
          key: a.account,
          label: a.account,
          value: val,
          color,
          formattedValue: formatFullNumber(val),
          subtext: `${pct.toFixed(1)}% · ${a.requests} reqs`
        };
      });

    const centerValue =
      activeMode === 'cost'
        ? `$${total.toFixed(2)}`
        : formatCompactNumber(total);
    const centerLabel =
      activeMode === 'cost'
        ? 'Account Cost'
        : activeMode === 'requests'
          ? 'Requests'
          : 'Account Tokens';

    const metricOptions = METRIC_OPTIONS.map((opt) =>
      opt.value === 'cost' ? { ...opt, disabled: !hasCost } : opt
    );

    const summaryText =
      allAccounts.length > 0
        ? `${allAccounts.length} ${allAccounts.length === 1 ? 'account' : 'accounts'} · ${
            hasCost
              ? `$${totalCost.toFixed(2)} (${formatCompactNumber(totalTok)} tok)`
              : `${formatCompactNumber(totalTok)} tokens`
          } · Select a slice or account to filter`
        : 'Select an account to filter Request Stream';

    return html`
      <section class="chart-shell tabular-nums" aria-labelledby="account-donut-heading">
        <div class="header">
          <div class="title-block">
            <h2 id="account-donut-heading" class="title">${this.heading}</h2>
            <div class="subtitle">${summaryText}</div>
          </div>

          <div class="chart-toolbar" role="toolbar" aria-label="Account consumption controls">
            ${!isHeatmap && slices.length > 0
              ? html`
                  <div class="toolbar-group" role="group" aria-label="Account breakdown metric">
                    ${renderConnectedToggleGroup({
                      ariaLabel: 'Account breakdown metric',
                      value: activeMode,
                      options: metricOptions,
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
                      onChange: (next) => {
                        this.hoverKey = '';
                        this.emitViewChange(next);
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
                options: SCOPE_OPTIONS,
                onChange: (next) => {
                  this.hoverKey = '';
                  this.emitScopeChange(next);
                }
              })}
            </div>
          </div>
        </div>

        ${isHeatmap
          ? html`
              <slot name="heatmap"></slot>
              ${rows.length > 0
                ? this.renderAccountRows(rows, total, activeMode, 'donut-list heatmap-accounts')
                : null}
            `
          : slices.length === 0
            ? html`<div class="empty">No account consumption recorded in range.</div>`
            : html`
                <div class="donut-split">
                  <aura-donut-chart
                    .slices=${slices}
                    .size=${192}
                    .thickness=${26}
                    centerValue=${centerValue}
                    centerLabel=${centerLabel}
                    .activeKey=${this.hoverKey}
                    @slice-hover=${(e: CustomEvent<{ key: string }>) =>
                      (this.hoverKey = e.detail.key)}
                    @slice-select=${(e: CustomEvent<DonutSliceItem>) =>
                      this.emitAccountSelect(e.detail.key)}
                  ></aura-donut-chart>

                  ${this.renderAccountRows(rows, total, activeMode)}
                </div>
              `}

        <aura-chart-tooltip id="account-rich-tooltip">
          ${this.renderRichTooltipContent()}
        </aura-chart-tooltip>
      </section>
    `;
  }
}
