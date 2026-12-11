import { css, html, LitElement } from 'lit';
import '@m3e/web/button';
import '@m3e/web/icon-button';
import '../tooltip';
import type { OverviewProjectSummary, OverviewScopeMode } from '../../../shared/analytics';
import { getProjectColor } from '../../../shared/catalog';
import { formatCompactNumber, formatFullNumber } from '../../../shared/format';
import {
  buildTopSlicesWithOther,
  OTHER_SLICE_KEY,
  renderDonutSplit,
  renderShowMoreRow,
  resolveActiveDonutKey,
  SCOPE_TOGGLE_OPTIONS
} from './breakdown-donut-card';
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

const TOP_PROJECT_SLICES = 8;

interface ProjectRow {
  project: OverviewProjectSummary;
  color: string;
  val: number;
  primaryVal: string;
  secondaryDetail: string;
}

interface ProjectDerived {
  rows: ProjectRow[];
  topRows: ProjectRow[];
  topKeys: Set<string>;
  slices: DonutSliceItem[];
  hasOther: boolean;
  centerValue: string;
  centerLabel: string;
  subtitleText: string;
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
      .project-list-col { flex: 1 1 14rem; min-width: 0; width: 100%; }
      .proj-open-btn { --md-sys-density-scale: -2; }
    `
  ];

  declare projects: OverviewProjectSummary[];
  declare heading: string;
  declare projectScope: OverviewScopeMode;
  declare showAllProjects: boolean;
  declare canOpenDirectory: boolean;
  declare metricMode: ProjectMetricMode;
  declare hoverKey: string;

  private derived: ProjectDerived | null = null;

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

  protected willUpdate(changed: Map<string, unknown>): void {
    if (!this.derived || changed.has('projects') || changed.has('metricMode')) {
      this.derived = this.computeDerived();
    }
  }

  private computeDerived(): ProjectDerived {
    const mode = this.metricMode;
    const allProjects = (this.projects || []).filter((p) => p.totalTokens > 0 || p.requests > 0 || p.conversations > 0);
    const usedColors = new Set<string>();
    const rawRows = allProjects
      .map((project, idx) => ({
        project,
        color: getProjectColor(project.projectKey, idx, usedColors),
        val: mode === 'requests' ? project.requests || 0 : mode === 'conversations' ? project.conversations || 0 : project.totalTokens || 0
      }))
      .filter((e) => e.val > 0)
      .sort((a, b) => b.val - a.val || b.project.totalTokens - a.project.totalTokens || a.project.name.localeCompare(b.project.name));

    const total = Math.max(1, rawRows.reduce((s, r) => s + r.val, 0));
    const rows: ProjectRow[] = rawRows.map(({ project: p, color, val }) => {
      const pct = (val / total) * 100;
      return {
        project: p,
        color,
        val,
        primaryVal: mode === 'requests' ? formatFullNumber(p.requests) : mode === 'conversations' ? formatFullNumber(p.conversations) : formatCompactNumber(p.totalTokens),
        secondaryDetail:
          mode === 'tokens'
            ? `${pct.toFixed(1)}% · ${p.requests} reqs`
            : `${pct.toFixed(1)}% · ${formatCompactNumber(p.totalTokens)} tok`
      };
    });

    const { topItems: topRows, topKeys, slices, hasOther } = buildTopSlicesWithOther({
      items: rows,
      limit: TOP_PROJECT_SLICES,
      getKey: (r) => r.project.projectKey,
      getVal: (r) => r.val,
      toSlice: ({ project: p, color, val }) => ({
        key: p.projectKey,
        label: p.name,
        value: val,
        color,
        formattedValue:
          mode === 'requests'
            ? `${formatFullNumber(val)} reqs`
            : mode === 'conversations'
              ? `${formatFullNumber(val)} ${val === 1 ? 'session' : 'sessions'}`
              : formatFullNumber(val),
        subtext:
          mode === 'requests'
            ? `${formatCompactNumber(p.totalTokens)} tok · ${p.conversations} ${p.conversations === 1 ? 'session' : 'sessions'}`
            : mode === 'conversations'
              ? `${formatCompactNumber(p.totalTokens)} tok · ${p.requests} reqs`
              : `${((val / total) * 100).toFixed(1)}% · ${p.requests} reqs`
      }),
      makeOtherSlice: (otherRows, otherVal) => ({
        key: OTHER_SLICE_KEY,
        label: `Other (${otherRows.length})`,
        value: otherVal,
        color: '#94A3B8',
        formattedValue:
          mode === 'requests'
            ? `${formatFullNumber(otherVal)} reqs`
            : mode === 'conversations'
              ? `${formatFullNumber(otherVal)} sessions`
              : formatFullNumber(otherVal),
        subtext: `${((otherVal / total) * 100).toFixed(1)}% across ${otherRows.length} workspaces`
      })
    });

    return {
      rows,
      topRows,
      topKeys,
      slices,
      hasOther,
      centerValue: formatCompactNumber(total),
      centerLabel: mode === 'requests' ? 'Requests' : mode === 'conversations' ? 'Sessions' : 'Project Tokens',
      subtitleText:
        rows.length > 0
          ? `${rows.length} ${rows.length === 1 ? 'workspace' : 'workspaces'} · Select a slice or project to inspect requests`
          : 'Select a project to inspect its requests'
    };
  }

  private emit(name: string, detail?: unknown) {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  render() {
    const d = this.derived ?? this.computeDerived();
    const displayedProjects = this.showAllProjects ? d.rows : d.topRows;
    const activeDonutKey = resolveActiveDonutKey(this.hoverKey, d.topKeys, d.hasOther);

    return html`
      <section class="chart-shell tabular-nums" aria-labelledby="project-donut-heading">
        <div class="header">
          <div class="title-block">
            <h2 id="project-donut-heading" class="title">${this.heading}</h2>
            <div class="subtitle">${d.subtitleText}</div>
          </div>
          <div class="chart-toolbar" role="toolbar" aria-label="Workspace and project controls">
            ${d.rows.length > 0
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
                options: SCOPE_TOGGLE_OPTIONS,
                onChange: (scope) => {
                  this.hoverKey = '';
                  this.emit('project-scope-change', { scope });
                }
              })}
            </div>
          </div>
        </div>

        ${d.rows.length === 0
          ? html`<div class="empty">No workspace activity recorded in range.</div>`
          : renderDonutSplit({
              slices: d.slices,
              centerValue: d.centerValue,
              centerLabel: d.centerLabel,
              activeKey: activeDonutKey,
              onHover: (key) => (this.hoverKey = key),
              onSelect: (slice) => {
                if (slice.key === OTHER_SLICE_KEY) {
                  if (!this.showAllProjects) this.emit('toggle-show-all');
                } else {
                  this.emit('project-select', { projectKey: slice.key });
                }
              },
              listContent: html`
                <div class="project-list-col">
                  <div class="donut-list">
                    ${displayedProjects.map(({ project: p, color, primaryVal, secondaryDetail }, idx) => {
                      const active =
                        this.hoverKey === p.projectKey ||
                        (this.hoverKey === OTHER_SLICE_KEY && !d.topKeys.has(p.projectKey));
                      const canOpenDir = Boolean(this.canOpenDirectory && p.isWorkspace && p.fullPath);
                      const openBtnId = `proj-open-btn-${idx}`;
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
                            @click=${() => this.emit('project-select', { projectKey: p.projectKey })}
                          >
                            <div class="seg-top">
                              <div class="seg-left">
                                <i class="swatch-dot" aria-hidden="true" style="background:${color}"></i>
                                <div class="seg-title">
                                  <span>${p.name}</span>
                                  ${!p.isWorkspace ? html`<span class="mono-badge">${p.badgeText || 'outside-of-project'}</span>` : null}
                                </div>
                              </div>
                              <div class="seg-right">
                                <div class="seg-val">${primaryVal}</div>
                                <div class="seg-pct">${secondaryDetail}</div>
                              </div>
                            </div>
                            <div class="seg-meta">
                              ${this.metricMode !== 'conversations' ? html`<span>${p.conversations} ${p.conversations === 1 ? 'session' : 'sessions'}</span>` : null}
                              ${this.metricMode !== 'requests' ? html`<span>${p.requests} reqs</span>` : null}
                              ${this.metricMode !== 'tokens' ? html`<span>${formatCompactNumber(p.totalTokens)} tok</span>` : null}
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
                                    @click=${() => this.emit('open-project-dir', { fullPath: p.fullPath })}
                                  >
                                    <aura-icon name="open_in_new" size="16"></aura-icon>
                                  </m3e-icon-button>
                                  <aura-tooltip for=${openBtnId} position="above">Open ${p.fullPath}</aura-tooltip>
                                </div>
                              `
                            : null}
                        </div>
                      `;
                    })}
                  </div>
                  ${renderShowMoreRow({
                    totalCount: d.rows.length,
                    limit: TOP_PROJECT_SLICES,
                    expanded: this.showAllProjects,
                    unitLabel: 'workspaces',
                    onToggle: () => this.emit('toggle-show-all')
                  })}
                </div>
              `
            })}
      </section>
    `;
  }
}
