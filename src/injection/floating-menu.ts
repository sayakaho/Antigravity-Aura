export const FLOATING_MENU_BACKDROP_ID = 'ag-floating-menu-backdrop';

export interface FloatingMenuOptions {
  id: string;
  trigger: HTMLElement;
  ariaLabel: string;
  html: string;
  align?: 'start' | 'end' | 'match-width';
  minWidth?: number;
  maxWidth?: number;
  className?: string;
  onSelect: (itemEl: HTMLElement, event: MouseEvent) => boolean | void;
  onClose?: () => void;
}

interface ActiveFloatingMenu {
  id: string;
  trigger: HTMLElement;
  backdrop: HTMLDivElement;
  panel: HTMLDivElement;
  onClose?: () => void;
  cleanup: () => void;
}

let activeMenu: ActiveFloatingMenu | null = null;

export function getOpenFloatingMenuId(): string | null {
  return activeMenu?.id ?? null;
}

export function isFloatingMenuOpen(id?: string): boolean {
  if (!activeMenu) return false;
  if (id === undefined) return true;
  return activeMenu.id === id;
}

export function closeFloatingMenu(restoreFocus = false): void {
  const current = activeMenu;
  if (!current) return;
  activeMenu = null;

  try {
    current.cleanup();
  } catch {}
  current.backdrop.remove();
  current.panel.remove();

  current.trigger.setAttribute('aria-expanded', 'false');
  current.trigger.classList.remove('is-open', 'is-menu-open');

  try {
    current.onClose?.();
  } catch {}

  if (restoreFocus && current.trigger.isConnected) {
    current.trigger.focus({ preventScroll: true });
  }
}

function positionMenu(
  panel: HTMLElement,
  trigger: HTMLElement,
  align: 'start' | 'end' | 'match-width',
  minWidth: number,
  maxWidth: number
): void {
  const rect = trigger.getBoundingClientRect();
  const gap = 6;
  const margin = 8;

  if (align === 'match-width') {
    const targetW = Math.min(maxWidth, Math.max(minWidth, Math.round(rect.width)));
    panel.style.width = `${targetW}px`;
  } else {
    panel.style.minWidth = `${minWidth}px`;
    panel.style.maxWidth = `${maxWidth}px`;
  }

  const panelRect = panel.getBoundingClientRect();
  const width = panelRect.width || minWidth;
  const height = panelRect.height || 140;

  let left = rect.left;
  if (align === 'end') {
    left = rect.right - width;
  }
  left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));

  const spaceBelow = window.innerHeight - rect.bottom - gap - margin;
  const spaceAbove = rect.top - gap - margin;
  let top = rect.bottom + gap;
  if (height > spaceBelow && spaceAbove > spaceBelow) {
    top = Math.max(margin, rect.top - gap - height);
  } else if (top + height > window.innerHeight - margin) {
    top = Math.max(margin, window.innerHeight - height - margin);
  }

  panel.style.top = `${Math.round(top)}px`;
  panel.style.left = `${Math.round(left)}px`;
}

export function openFloatingMenu(opts: FloatingMenuOptions): void {
  if (typeof document === 'undefined' || !document.body) return;

  closeFloatingMenu(false);

  const backdrop = document.createElement('div');
  backdrop.id = FLOATING_MENU_BACKDROP_ID;
  backdrop.className = 'ag-floating-menu-backdrop';
  backdrop.setAttribute('aria-hidden', 'true');
  backdrop.setAttribute('data-ag-no-i18n', 'true');

  const panel = document.createElement('div');
  panel.id = opts.id;
  panel.className = opts.className ? `ag-floating-menu ${opts.className}` : 'ag-floating-menu';
  panel.setAttribute('role', 'menu');
  panel.setAttribute('aria-label', opts.ariaLabel);
  panel.setAttribute('data-ag-no-i18n', 'true');
  panel.tabIndex = -1;
  panel.innerHTML = opts.html;

  for (const img of Array.from(panel.querySelectorAll<HTMLImageElement>('.ag-fm-icon img'))) {
    img.addEventListener('error', () => {
      img.style.display = 'none';
      const fallback = img.nextElementSibling as HTMLElement | null;
      if (fallback) fallback.style.display = 'inline-flex';
    });
  }

  const dismissFromPointer = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    closeFloatingMenu(false);
  };
  backdrop.addEventListener('pointerdown', dismissFromPointer);
  backdrop.addEventListener('mousedown', dismissFromPointer);
  backdrop.addEventListener('contextmenu', dismissFromPointer);

  panel.addEventListener('click', (e: MouseEvent) => {
    const item = (e.target as Element | null)?.closest?.<HTMLElement>('[role="menuitem"]');
    if (!item || !panel.contains(item)) return;
    if (item.getAttribute('aria-disabled') === 'true') {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const keepOpen = opts.onSelect(item, e) === false;
    if (!keepOpen) {
      closeFloatingMenu(false);
    }
  });

  const onKeyDown = (e: KeyboardEvent) => {
    if (!activeMenu || activeMenu.panel !== panel) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeFloatingMenu(true);
      return;
    }
    if (e.key === 'Tab') {
      closeFloatingMenu(false);
      return;
    }

    const items = Array.from(
      panel.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')
    );
    if (items.length === 0) return;

    const currentIdx = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      items[(currentIdx + 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      items[(currentIdx - 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      e.stopPropagation();
      items[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      e.stopPropagation();
      items[items.length - 1]?.focus();
    }
  };

  const onDocPointerDown = (e: PointerEvent) => {
    if (!activeMenu || activeMenu.panel !== panel) return;
    const target = e.target as Node | null;
    if (target && (panel.contains(target) || backdrop === target)) return;
    closeFloatingMenu(false);
  };

  const onWindowBlur = () => {
    closeFloatingMenu(false);
  };

  const onWindowResize = () => {
    closeFloatingMenu(false);
  };

  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('pointerdown', onDocPointerDown, true);
  window.addEventListener('blur', onWindowBlur);
  window.addEventListener('resize', onWindowResize);

  document.body.appendChild(backdrop);
  document.body.appendChild(panel);

  positionMenu(
    panel,
    opts.trigger,
    opts.align ?? 'start',
    opts.minWidth ?? 188,
    opts.maxWidth ?? 280
  );

  opts.trigger.setAttribute('aria-expanded', 'true');
  opts.trigger.classList.add('is-open', 'is-menu-open');

  activeMenu = {
    id: opts.id,
    trigger: opts.trigger,
    backdrop,
    panel,
    onClose: opts.onClose,
    cleanup: () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onDocPointerDown, true);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('resize', onWindowResize);
    }
  };

  panel.focus({ preventScroll: true });
}
