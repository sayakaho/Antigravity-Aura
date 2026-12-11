import { css, html, LitElement } from 'lit';
import '@m3e/web/icon-button';
import { SHARED_BASE_SELECT_STYLES } from './shared-styles';
import './tooltip';

export class AuraPaginatorElement extends LitElement {
  static properties = {
    length: { type: Number },
    pageIndex: { type: Number, attribute: 'page-index' },
    pageSize: { type: Number, attribute: 'page-size' },
    pageSizes: { type: String, attribute: 'page-sizes' }
  };

  static styles = [
    SHARED_BASE_SELECT_STYLES,
    css`
      :host {
        display: inline-flex; align-items: center; gap: 12px; flex-wrap: wrap;
        font-size: 12.5px; color: var(--md-sys-color-on-surface-variant); box-sizing: border-box;
      }
      .size-wrap { display: inline-flex; align-items: center; gap: 6px; }
      select.aura-select {
        background: var(--md-sys-color-surface-container-highest);
        color: var(--md-sys-color-on-surface);
        border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 35%, transparent);
        border-radius: 9999px; padding: 5px 12px; gap: 4px;
        font: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer;
      }
      select.aura-select::picker(select) { margin-block-end: 0.25rem; }
      select.aura-select option { font-size: 12.5px; }
      .nav-wrap { display: inline-flex; align-items: center; gap: 2px; }
      .nav-wrap m3e-icon-button { --md-sys-density-scale: -2; }
      .nav-wrap svg { width: 20px; height: 20px; fill: currentColor; display: block; }
    `
  ];

  declare length: number;
  declare pageIndex: number;
  declare pageSize: number;
  declare pageSizes: string;

  constructor() {
    super();
    this.length = 0;
    this.pageIndex = 0;
    this.pageSize = 50;
    this.pageSizes = '25,50,100';
  }

  private emitPage(nextIndex: number, nextSize: number) {
    this.dispatchEvent(
      new CustomEvent('page', {
        detail: { pageIndex: nextIndex, previousPageIndex: this.pageIndex, pageSize: nextSize, length: this.length },
        bubbles: true,
        composed: true
      })
    );
  }

  updated() {
    const sel = this.renderRoot.querySelector('select');
    if (sel) sel.value = String(this.pageSize);
  }

  render() {
    const sizes = this.pageSizes.split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0);
    const totalPages = Math.max(1, Math.ceil(this.length / Math.max(1, this.pageSize)));
    const start = this.length === 0 ? 0 : this.pageIndex * this.pageSize + 1;
    const end = Math.min(this.length, (this.pageIndex + 1) * this.pageSize);
    const isFirst = this.pageIndex <= 0;
    const isLast = this.pageIndex >= totalPages - 1;

    return html`
      <div class="size-wrap">
        <span>Items per page:</span>
        <select
          class="aura-select"
          aria-label="Items per page"
          .value=${String(this.pageSize)}
          @change=${(e: Event) => this.emitPage(0, Number((e.target as HTMLSelectElement).value) || 50)}
        >
          ${sizes.map((sz) => html`<option value="${sz}" ?selected=${sz === this.pageSize}>${sz}</option>`)}
        </select>
      </div>
      <span class="tabular-nums">${start} – ${end} of ${this.length.toLocaleString('en-US')}</span>
      <div class="nav-wrap">
        <m3e-icon-button id="pag-first" aria-label="First page" ?disabled=${isFirst} @click=${() => this.emitPage(0, this.pageSize)}>
          <svg viewBox="0 -960 960 960" aria-hidden="true"><path d="M240-240v-480h80v480h-80Zm440 0L440-480l240-240 56 56-184 184 184 184-56 56Z" /></svg>
        </m3e-icon-button>
        <aura-tooltip for="pag-first" position="above" ?disabled=${isFirst}>First page</aura-tooltip>

        <m3e-icon-button id="pag-prev" aria-label="Previous page" ?disabled=${isFirst} @click=${() => this.emitPage(Math.max(0, this.pageIndex - 1), this.pageSize)}>
          <svg viewBox="0 -960 960 960" aria-hidden="true"><path d="M560-240 320-480l240-240 56 56-184 184 184 184-56 56Z" /></svg>
        </m3e-icon-button>
        <aura-tooltip for="pag-prev" position="above" ?disabled=${isFirst}>Previous page</aura-tooltip>

        <m3e-icon-button id="pag-next" aria-label="Next page" ?disabled=${isLast} @click=${() => this.emitPage(Math.min(totalPages - 1, this.pageIndex + 1), this.pageSize)}>
          <svg viewBox="0 -960 960 960" aria-hidden="true"><path d="M504-480 320-664l56-56 240 240-240 240-56-56 184-184Z" /></svg>
        </m3e-icon-button>
        <aura-tooltip for="pag-next" position="above" ?disabled=${isLast}>Next page</aura-tooltip>

        <m3e-icon-button id="pag-last" aria-label="Last page" ?disabled=${isLast} @click=${() => this.emitPage(totalPages - 1, this.pageSize)}>
          <svg viewBox="0 -960 960 960" aria-hidden="true"><path d="m280-240-56-56 184-184-184-184 56-56 240 240-240 240Zm360 0v-480h80v480h-80Z" /></svg>
        </m3e-icon-button>
        <aura-tooltip for="pag-last" position="above" ?disabled=${isLast}>Last page</aura-tooltip>
      </div>
    `;
  }
}

if (!customElements.get('aura-paginator')) {
  customElements.define('aura-paginator', AuraPaginatorElement);
}
