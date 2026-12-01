import { css, html, LitElement } from 'lit';
import '@m3e/web/button';
import '@m3e/web/icon-button';
import '../tooltip';
import type { OverviewProjectSummary, OverviewScopeMode } from '../../../shared/analytics';
import { getProjectColor } from '../../../shared/catalog';
import { formatCompactNumber, formatFullNumber } from '../../../shared/format';
import './donut-chart';
import {
  renderConnectedToggleGroup,
  SHARED_CHART_STYLES,
  SHARED_CHART_TOOLBAR_STYLES,
  SHARED_DONUT_CARD_STYLES,
  type ConnectedToggleOption
} from './shared';
import type { DonutSliceItem } from './types';

type ProjectMetricMode = 'tokens' | 'requests' | 'conversations';

const METRIC_OPTIONS: ReadonlyArray<ConnectedToggleOption<ProjectMetricMode>> = [
  { value: 'tokens', label: 'Tokens' },
  { value: 'requests', label: 'Requests' },
  { value: 'conversations', label: 'Sessions' }
];

const SCOPE_OPTIONS: ReadonlyArray<ConnectedToggleOption<OverviewScopeMode>> = [
  { value: 'follow', label: 'Range' },
  { value: 'all-time', label: 'All Time' }
];

const OTHER_KEY = '__other__';
const TOP_PROJECT_SLICES = 8;

function getProjectMetricValue(project: OverviewProjectSummary, mode: ProjectMetricMode): number {
  if (mode === 'requests') return project.requests || 0;
  if (mode === 'conversations') return project.conversations || 0;
  return project.totalTokens || 0;
}

export class AuraProjectDonutCardElement extends LitElement {
  static properties = {
    projects: { type: Array },
    heading: { type: String },
    projectScope: { type: String },
    showAllProjects: { type: Boolean },
    canOpenDirectory: { type: Boolean },
    metricMode: { type: String, state: true },
    hoverKey: { type: String, state: true }
  };

  static styles = [
    SHARED_CHART_STYLES,
    SHARED_CHART_TOOLBAR_STYLES,
    SHARED_DONUT_CARD_STYLES,
    css`
      .project-list-col {
        flex: 1 1 14rem;
        min-width: 0;
        width: 100%;
      }
      .proj-open-btn {
        --md-sys-density-scale: -2;
      }
    `
  ];

  declare projects: OverviewProjectSummary[];
  declare heading: string;
  declare projectScope: OverviewScopeMode;
  declare showAllProjects: boolean;
  declare canOpenDirectory: boolean;
  declare metricMode: ProjectMetricMode;
  declare hoverKey: string;

  constructor() {
    super();
    this.projects = [];
    this.heading = 'Workspace & Project Distribution';
    this.projectScope = 'follow';
    this.showAllProjects = false;
    this.canOpenDirectory = false;
    this.metricMode = 'tokens';
    this.hoverKey = '';
  }

  private emitProjectSelect(projectKey: string): void {
    this.dispatchEvent(
      new CustomEvent('project-select', {
        detail: { projectKey },
        bubbles: true,
        composed: true
      })
    );
  }

  private emitScopeChange(scope: OverviewScopeMode): void {
    this.dispatchEvent(
      new CustomEvent('project-scope-change', {
        detail: { scope },
        bubbles: true,
        composed: true
      })
    );
  }

  private emitOpenDir(fullPath: string): void {
    this.dispatchEvent(
      new CustomEvent('open-project-dir', {
        detail: { fullPath },
        bubbles: true,
        composed: true
      })
    );
  }

  private emitToggleShowAll(): void {
    this.dispatchEvent(
      new CustomEvent('toggle-show-all', {
        bubbles: true,
        composed: true
      })
    );
  }

  render() {
    const allProjects = (this.projects || []).filter(
      (p) => p.totalTokens > 0 || p.requests > 0 || p.conversations > 0
    );

    // Assign palette colors before sorting by active metric so colors remain stable across toggles.
    const usedColors = new Set<string>();
    const coloredProjects = allProjects.map((project, idx) => ({
      project,
      color: getProjectColor(project.projectKey, idx, usedColors)
    }));

    const rows = coloredProjects
      .map((entry) => ({
        ...entry,
        val: getProjectMetricValue(entry.project, this.metricMode)
      }))
      .filter((entry) => entry.val > 0)
      .sort(
        (a, b) =>
          b.val - a.val ||
          b.project.totalTokens - a.project.totalTokens ||
          a.project.name.localeCompare(b.project.name)
      );

    const total = Math.max(
      1,
      rows.reduce((sum, r) => sum + r.val, 0)
    );

    const topProjects = rows.slice(0, TOP_PROJECT_SLICES);
    const otherRows = rows.slice(TOP_PROJECT_SLICES);
    const otherVal = otherRows.reduce((sum, r) => sum + r.val, 0);
    const topKeySet = new Set(topProjects.map((r) => r.project.projectKey));

    const slices: DonutSliceItem[] = topProjects.map(({ project: p, color, val }) => {
      const pct = (val / total) * 100;
      if (this.metricMode === 'requests') {
        return {
          key: p.projectKey,
          label: p.name,
          value: val,
          color,
          formattedValue: `${formatFullNumber(val)} reqs`,
          subtext: `${formatCompactNumber(p.totalTokens)} tok · ${p.conversations} ${
            p.conversations === 1 ? 'session' : 'sessions'
          }`
        };
      }
      if (this.metricMode === 'conversations') {
        return {
          key: p.projectKey,
          label: p.name,
          value: val,
          color,
          formattedValue: `${formatFullNumber(val)} ${val === 1 ? 'session' : 'sessions'}`,
          subtext: `${formatCompactNumber(p.totalTokens)} tok · ${p.requests} reqs`
        };
      }
      return {
        key: p.projectKey,
        label: p.name,
        value: val,
        color,
        formattedValue: formatFullNumber(val),
        subtext: `${pct.toFixed(1)}% · ${p.requests} reqs`
      };
    });

    if (otherVal > 0) {
      const otherLabel = `Other (${otherRows.length})`;
      slices.push({
        key: OTHER_KEY,
        label: otherLabel,
        value: otherVal,
        color: '#94A3B8',
        formattedValue:
          this.metricMode === 'requests'
            ? `${formatFullNumber(otherVal)} reqs`
            : this.metricMode === 'conversations'
              ? `${formatFullNumber(otherVal)} sessions`
              : formatFullNumber(otherVal),
        subtext: `${((otherVal / total) * 100).toFixed(1)}% across ${otherRows.length} workspaces`
      });
    }

    const activeDonutKey =
      !this.hoverKey
        ? ''
        : topKeySet.has(this.hoverKey) || this.hoverKey === OTHER_KEY
          ? this.hoverKey
          : otherVal > 0
            ? OTHER_KEY
            : '';

    const displayedProjects = this.showAllProjects ? rows : topProjects;

    const centerValue = formatCompactNumber(total);
    const centerLabel =
      this.metricMode === 'requests'
        ? 'Requests'
        : this.metricMode === 'conversations'
          ? 'Sessions'
          : 'Project Tokens';

    const subtitleText =
      rows.length > 0
        ? `${rows.length} ${rows.length === 1 ? 'workspace' : 'workspaces'} · Select a slice or project to inspect requests`
        : 'Select a project to inspect its requests';

    return html`
      <section class="chart-shell tabular-nums" aria-labelledby="project-donut-heading">
        <div class="header">
          <div class="title-block">
            <h2 id="project-donut-heading" class="title">${this.heading}</h2>
            <div class="subtitle">${subtitleText}</div>
          </div>

          <div class="chart-toolbar" role="toolbar" aria-label="Workspace and project controls">
            ${rows.length > 0
              ? html`
                  <div class="toolbar-group" role="group" aria-label="Project breakdown metric">
                    ${renderConnectedToggleGroup({
                      ariaLabel: 'Project breakdown metric',
                      value: this.metricMode,
                      options: METRIC_OPTIONS,
                      onChange: (next) => {
                        this.metricMode = next;
                        this.hoverKey = '';
                      }
                    })}
                  </div>
                  <span class="tb-sep" role="separator" aria-orientation="vertical"></span>
                `
              : null}
            <div class="toolbar-group" role="group" aria-label="Project time scope">
              ${renderConnectedToggleGroup({
                ariaLabel: 'Project time scope',
                value: this.projectScope,
                options: SCOPE_OPTIONS,
                onChange: (next) => {
                  this.hoverKey = '';
                  this.emitScopeChange(next);
                }
              })}
            </div>
          </div>
        </div>

        ${rows.length === 0
          ? html`<div class="empty">No workspace activity recorded in range.</div>`
          : html`
              <div class="donut-split">
                <aura-donut-chart
                  .slices=${slices}
                  .size=${192}
                  .thickness=${26}
                  centerValue=${centerValue}
                  centerLabel=${centerLabel}
                  .activeKey=${activeDonutKey}
                  @slice-hover=${(e: CustomEvent<{ key: string }>) =>
                    (this.hoverKey = e.detail.key)}
                  @slice-select=${(e: CustomEvent<DonutSliceItem>) => {
                    if (e.detail.key === OTHER_KEY) {
                      if (!this.showAllProjects) this.emitToggleShowAll();
                    } else {
                      this.emitProjectSelect(e.detail.key);
                    }
                  }}
                ></aura-donut-chart>

                <div class="project-list-col">
                  <div class="donut-list">
                    ${displayedProjects.map(({ project: p, color, val }, idx) => {
                      const pct = (val / total) * 100;
                      const active =
                        this.hoverKey === p.projectKey ||
                        (this.hoverKey === OTHER_KEY && !topKeySet.has(p.projectKey));
                      const canOpenDir = Boolean(
                        this.canOpenDirectory && p.isWorkspace && p.fullPath
                      );
                      const openBtnId = `proj-open-btn-${idx}`;

                      const primaryVal =
                        this.metricMode === 'requests'
                          ? formatFullNumber(p.requests)
                          : this.metricMode === 'conversations'
                            ? formatFullNumber(p.conversations)
                            : formatCompactNumber(p.totalTokens);

                      const secondaryDetail =
                        this.metricMode === 'requests'
                          ? `${pct.toFixed(1)}% · ${formatCompactNumber(p.totalTokens)} tok`
                          : this.metricMode === 'conversations'
                            ? `${pct.toFixed(1)}% · ${formatCompactNumber(p.totalTokens)} tok`
                            : `${pct.toFixed(1)}% · ${p.requests} reqs`;

                      return html`
                        <div
                          class="seg-item ${canOpenDir ? 'has-aside' : ''} ${active ? 'active' : ''}"
                          @mouseenter=${() => (this.hoverKey = p.projectKey)}
                          @mouseleave=${() => (this.hoverKey = '')}
                        >
                          <button
                            type="button"
                            class="seg-row-btn"
                            @focus=${() => (this.hoverKey = p.projectKey)}
                            @blur=${() => (this.hoverKey = '')}
                            @click=${() => this.emitProjectSelect(p.projectKey)}
                          >
                            <div class="seg-top">
                              <div class="seg-left">
                                <i class="swatch-dot" aria-hidden="true" style="background:${color}"></i>
                                <div class="seg-title">
                                  <span>${p.name}</span>
                                  ${!p.isWorkspace
                                    ? html`<span class="mono-badge">${p.badgeText || 'outside-of-project'}</span>`
                                    : null}
                                </div>
                              </div>
                              <div class="seg-right">
                                <div class="seg-val">${primaryVal}</div>
                                <div class="seg-pct">${secondaryDetail}</div>
                              </div>
                            </div>

                            <div class="seg-meta">
                              ${this.metricMode !== 'conversations'
                                ? html`<span>${p.conversations} ${p.conversations === 1 ? 'session' : 'sessions'}</span>`
                                : null}
                              ${this.metricMode !== 'requests'
                                ? html`<span>${p.requests} reqs</span>`
                                : null}
                              ${this.metricMode !== 'tokens'
                                ? html`<span>${formatCompactNumber(p.totalTokens)} tok</span>`
                                : null}
                              <span>${p.displayPath || p.badgeText || 'outside-of-project'}</span>
                            </div>
                          </button>

                          ${canOpenDir
                            ? html`
                                <div class="seg-aside">
                                  <m3e-icon-button
                                    id=${openBtnId}
                                    class="proj-open-btn"
                                    aria-label="Open ${p.name} in file manager"
                                    @click=${() => this.emitOpenDir(p.fullPath)}
                                  >
                                    <aura-icon name="open_in_new" size="16"></aura-icon>
                                  </m3e-icon-button>
                                  <aura-tooltip for=${openBtnId} position="above">
                                    Open ${p.fullPath}
                                  </aura-tooltip>
                                </div>
                              `
                            : null}
                        </div>
                      `;
                    })}
                  </div>

                  ${rows.length > TOP_PROJECT_SLICES
                    ? html`
                        <div class="show-more-row">
                          <m3e-button
                            variant="text"
                            size="small"
                            aria-expanded=${this.showAllProjects ? 'true' : 'false'}
                            @click=${() => this.emitToggleShowAll()}
                          >
                            ${this.showAllProjects
                              ? 'Show top 8'
                              : `Show all ${rows.length} workspaces`}
                          </m3e-button>
                        </div>
                      `
                    : null}
                </div>
              </div>
            `}
      </section>
    `;
  }
}
