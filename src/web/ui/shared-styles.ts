import { css } from 'lit';

export const SHARED_BASE_STYLES = css`
  *,
  *::before,
  *::after {
    box-sizing: border-box;
  }
  :focus-visible {
    outline: 2px solid var(--md-sys-color-primary, #9b4528);
    outline-offset: 2px;
  }
`;

export const SHARED_VISUALLY_HIDDEN_STYLES = css`
  .visually-hidden:where(:not(:focus-within, :active)) {
    position: absolute !important;
    clip-path: inset(50%) !important;
    overflow: hidden !important;
    width: 1px !important;
    height: 1px !important;
    margin: -1px !important;
    padding: 0 !important;
    border: 0 !important;
    white-space: nowrap !important;
  }
`;

export const SHARED_SEARCH_BAR_STYLES = css`
  search {
    display: block;
  }
  m3e-search-bar.aura-search-bar {
    min-width: 0;
    border-radius: 9999px;
    --m3e-search-bar-container-color: var(--md-sys-color-surface-container-highest);
    --m3e-search-bar-container-height: 2.5rem;
    --m3e-search-bar-icon-size: 1.125rem;
    --m3e-search-bar-input-text-font-size: 0.8125rem;
    --m3e-search-bar-supporting-text-font-size: 0.8125rem;
  }
  m3e-search-bar.aura-search-bar:focus-within {
    outline: 2px solid var(--md-sys-color-primary, #9b4528);
    outline-offset: 2px;
  }
  m3e-search-bar.aura-search-bar input {
    font: inherit;
    font-size: 0.8125rem;
  }
`;

export const SHARED_BASE_SELECT_STYLES = css`
  @supports (appearance: base-select) {
    select.aura-select,
    select.aura-select::picker(select) {
      appearance: base-select;
    }
    select.aura-select {
      display: inline-flex;
      align-items: center;
    }
    select.aura-select::picker(select) {
      background: var(--md-sys-color-surface-container-high);
      color: var(--md-sys-color-on-surface);
      border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 40%, transparent);
      border-radius: var(--aura-shape-md, 16px);
      padding: 0.375rem;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.22);
    }
    select.aura-select option {
      padding: 0.375rem 0.625rem;
      border-radius: 10px;
      cursor: pointer;
    }
    select.aura-select option:hover {
      background: var(--md-sys-color-surface-container-highest);
    }
    select.aura-select option:checked {
      background: var(--md-sys-color-secondary-container);
      color: var(--md-sys-color-on-secondary-container);
      font-weight: 600;
    }
  }
`;

export const SHARED_PILL_TIER_STYLES = css`
  .pill,
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    padding: 0.125rem 0.5625rem;
    border-radius: 9999px;
    font-size: 0.6875rem;
    font-weight: 600;
    line-height: 1.3;
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
  }
  .tier-healthy {
    background: color-mix(in srgb, var(--aura-tier-healthy) 18%, transparent);
    color: var(--aura-tier-healthy);
  }
  .tier-degraded {
    background: color-mix(in srgb, var(--aura-tier-degraded) 18%, transparent);
    color: var(--aura-tier-degraded);
  }
  .tier-break {
    background: color-mix(in srgb, var(--aura-tier-break) 18%, transparent);
    color: var(--aura-tier-break);
  }
`;

export const SHARED_WATERFALL_BAR_STYLES = css`
  .wf-ttft {
    background: var(--aura-tier-degraded, #f59e0b);
  }
  .wf-stream {
    background: var(--md-sys-color-primary, #9b4528);
  }
`;

export const SHARED_HIDDEN_PANE_STYLES = css`
  .keep-alive-hidden {
    display: none;
  }
  @supports (content-visibility: hidden) {
    .keep-alive-hidden {
      display: block;
      content-visibility: hidden;
      position: absolute;
      inset: 0;
      pointer-events: none;
      visibility: hidden;
    }
  }
`;
