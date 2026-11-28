import { css, html, LitElement } from 'lit';
import '@m3e/web/icon-button';
import './tooltip';

export class AuraPaginatorElement extends LitElement {
  static properties = {
    length: { type: Number },
    pageIndex: { type: Number, attribute: 'page-index' },
    pageSize: { type: Number, attribute: 'page-size' },
    pageSizes: { type: String, attribute: 'page-sizes' }
  };

  static styles = css`
    :host {
      display: inline-flex;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
      font-size: 12.5px;
      color: var(--md-sys-color-on-surface-variant);
      box-sizing: border-box;
    }
    .size-wrap {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    select {
      background: var(--md-sys-color-surface-container-highest);
      color: var(--md-sys-color-on-surface);
      border: none;
      border-radius: 9999px;
      padding: 5px 12px;
      font: inherit;
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
    }
    .nav-wrap {
      display: inline-flex;
      align-items: center;
      gap: 2px;
    }
  `;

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
        detail: {
          pageIndex: nextIndex,
          previousPageIndex: this.pageIndex,
          pageSize: nextSize,
          length: this.length
        },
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
    const sizes = this.pageSizes
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);
    const totalPages = Math.max(1, Math.ceil(this.length / Math.max(1, this.pageSize)));
    const start = this.length === 0 ? 0 : this.pageIndex * this.pageSize + 1;
    const end = Math.min(this.length, (this.pageIndex + 1) * this.pageSize);
    const isFirst = this.pageIndex <= 0;
    const isLast = this.pageIndex >= totalPages - 1;

    return html`
      <div class="size-wrap">
        <span>Items per page:</span>
        <select
          aria-label="Items per page"
          .value=${String(this.pageSize)}
          @change=${(e: Event) => {
            const nextSize = Number((e.target as HTMLSelectElement).value) || 50;
            this.emitPage(0, nextSize);
          }}
        >
          ${sizes.map(
            (sz) => html`<option value="${sz}" ?selected=${sz === this.pageSize}>${sz}</option>`
          )}
        </select>
      </div>
      <span class="tabular-nums">${start} – ${end} of ${this.length.toLocaleString('en-US')}</span>
      <div class="nav-wrap">
        <m3e-icon-button
          id="pag-first"
          aria-label="First page"
          ?disabled=${isFirst}
          @click=${() => this.emitPage(0, this.pageSize)}
        >
          <span style="font-size:14px;font-weight:700;">|&lt;</span>
        </m3e-icon-button>
        <aura-tooltip for="pag-first" position="above" ?disabled=${isFirst}>
          First page
        </aura-tooltip>

        <m3e-icon-button
          id="pag-prev"
          aria-label="Previous page"
          ?disabled=${isFirst}
          @click=${() => this.emitPage(Math.max(0, this.pageIndex - 1), this.pageSize)}
        >
          <span style="font-size:14px;font-weight:700;">&lt;</span>
        </m3e-icon-button>
        <aura-tooltip for="pag-prev" position="above" ?disabled=${isFirst}>
          Previous page
        </aura-tooltip>

        <m3e-icon-button
          id="pag-next"
          aria-label="Next page"
          ?disabled=${isLast}
          @click=${() => this.emitPage(Math.min(totalPages - 1, this.pageIndex + 1), this.pageSize)}
        >
          <span style="font-size:14px;font-weight:700;">&gt;</span>
        </m3e-icon-button>
        <aura-tooltip for="pag-next" position="above" ?disabled=${isLast}>
          Next page
        </aura-tooltip>

        <m3e-icon-button
          id="pag-last"
          aria-label="Last page"
          ?disabled=${isLast}
          @click=${() => this.emitPage(totalPages - 1, this.pageSize)}
        >
          <span style="font-size:14px;font-weight:700;">&gt;|</span>
        </m3e-icon-button>
        <aura-tooltip for="pag-last" position="above" ?disabled=${isLast}>
          Last page
        </aura-tooltip>
      </div>
    `;
  }
}

if (!customElements.get('aura-paginator')) {
  customElements.define('aura-paginator', AuraPaginatorElement);
}
