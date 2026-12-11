export const SUPPORTS_POPOVER =
  typeof HTMLElement !== 'undefined' && Object.hasOwn(HTMLElement.prototype, 'popover');

export const SUPPORTS_HINT_POPOVER = (() => {
  if (typeof document === 'undefined' || !SUPPORTS_POPOVER) return false;
  const probe = document.createElement('div');
  probe.popover = 'hint';
  return probe.popover === 'hint';
})();

let cachedSupportsDisplayTransition: boolean | undefined;

/**
 * Probes discrete `display` transition support; `CSS.supports('transition-behavior', 'allow-discrete')`
 * returns true in Firefox 129+ even though `display` transitions instantly without `overlay`.
 */
export function canTransitionDisplay(): boolean {
  if (cachedSupportsDisplayTransition !== undefined) return cachedSupportsDisplayTransition;
  if (
    typeof window === 'undefined' ||
    !window.CSS?.supports?.('transition-behavior', 'allow-discrete') ||
    !document.body
  ) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = 'none';
  cachedSupportsDisplayTransition = getComputedStyle(probe).display === 'block';
  probe.remove();
  return cachedSupportsDisplayTransition;
}

export function supportsTopLayerExit(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.CSS?.supports?.('overlay', 'auto')) &&
    canTransitionDisplay()
  );
}

export function openPopoverSurface(surface: HTMLElement): void {
  if (!SUPPORTS_POPOVER) {
    surface.setAttribute('data-open', '');
    return;
  }
  try {
    if (!surface.matches(':popover-open')) {
      surface.showPopover();
    }
  } catch {
    surface.setAttribute('data-open', '');
  }
}

export function closePopoverSurface(surface: HTMLElement | null): void {
  if (!surface) return;
  surface.removeAttribute('data-closing');
  surface.removeAttribute('data-open');
  if (SUPPORTS_POPOVER) {
    try {
      if (surface.matches(':popover-open')) {
        surface.hidePopover();
      }
    } catch {
      // Ignore already-closed popover
    }
  }
}

export async function waitExitTransition(surface: HTMLElement, timeoutMs: number): Promise<void> {
  surface.setAttribute('data-closing', '');
  const animations = surface.getAnimations({ subtree: true });
  if (animations.length === 0) return;
  await Promise.race([
    Promise.allSettled(animations.map((a) => a.finished)),
    new Promise((r) => setTimeout(r, timeoutMs))
  ]);
}
