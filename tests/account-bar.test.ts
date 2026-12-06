import { afterEach, describe, expect, test } from 'bun:test';
import {
  closePopover,
  extractUserStatus,
  initHostAccountBridge,
  isAccountSwitchingSupported,
  openPopover,
  probeAndSyncProfile,
  renderAccountQuotaHtml,
  resolveActiveDisplayAccount
} from '../src/injection/account-bar';
import {
  mergeAccountPlanDetails,
  resolveAccountPlanPresentation,
  sortAccountsForDisplay
} from '../src/shared/account-display';

const originalWindow = (globalThis as any).window;
const originalDocument = (globalThis as any).document;

function makeMockFiberElement(profile: {
  email: string;
  name: string;
  avatarUrl: string;
  planName: string;
  userTierName?: string;
}) {
  return {
    __reactFiber$test: {
      memoizedState: {
        memoizedState: {
          email: profile.email,
          name: profile.name,
          profilePictureUrl: profile.avatarUrl,
          userTier: {
            id: 'g1-pro-tier',
            ...(profile.userTierName ? { name: profile.userTierName } : {})
          },
          planStatus: { planInfo: { planName: profile.planName } }
        },
        next: null
      },
      return: null
    }
  };
}

describe('AccountBar SSOT Display Resolution', () => {
  afterEach(() => {
    (globalThis as any).window = originalWindow;
    (globalThis as any).document = originalDocument;
  });

  test('ignores mismatched React Fiber userStatus and locks display to vault.currentEmail', () => {
    const actions: string[] = [];
    (globalThis as any).window = {
      __ag_latest_vault: {
        currentEmail: 'floricidiva@gmail.com',
        accounts: [
          {
            email: 'floricidiva@gmail.com',
            displayName: '安養寺ひめ',
            isPro: true,
            planName: 'Pro',
            savedAt: 1,
            lastUsedAt: 2,
            isCurrent: true
          },
          {
            email: 'reisawaaoi@gmail.com',
            displayName: 'oren hoshimiya',
            isPro: true,
            planName: 'Pro',
            savedAt: 1,
            lastUsedAt: 1,
            isCurrent: false
          }
        ]
      },
      __ag_account_action: (payload: string) => actions.push(payload)
    };

    const fiberNode = makeMockFiberElement({
      email: 'reisawaaoi@gmail.com',
      name: 'oren hoshimiya',
      avatarUrl: 'https://example.com/rei.png',
      planName: 'Pro'
    });
    (globalThis as any).document = {
      querySelector: (sel: string) => (sel === '[data-testid="settings-button"]' ? fiberNode : null),
      getElementById: () => null
    };

    probeAndSyncProfile();
    expect(actions).toEqual([]);

    const active = resolveActiveDisplayAccount();
    expect(active.email).toBe('floricidiva@gmail.com');
    expect(active.displayName).toBe('安養寺ひめ');
  });

  test('clears stale cachedLiveProfile when vault switches away from previous live account', () => {
    const actions: string[] = [];
    const win: any = {
      __ag_latest_vault: {
        currentEmail: 'reisawaaoi@gmail.com',
        accounts: [
          {
            email: 'reisawaaoi@gmail.com',
            displayName: 'oren hoshimiya',
            savedAt: 1,
            lastUsedAt: 2,
            isCurrent: true
          },
          {
            email: 'floricidiva@gmail.com',
            displayName: '安養寺ひめ',
            savedAt: 1,
            lastUsedAt: 1,
            isCurrent: false
          }
        ]
      },
      __ag_account_action: (payload: string) => actions.push(payload)
    };
    (globalThis as any).window = win;

    const fiberNode = makeMockFiberElement({
      email: 'reisawaaoi@gmail.com',
      name: 'oren hoshimiya',
      avatarUrl: 'https://example.com/rei.png',
      planName: 'Pro'
    });
    (globalThis as any).document = {
      querySelector: (sel: string) => (sel === '[data-testid="settings-button"]' ? fiberNode : null),
      getElementById: () => null
    };

    // Cached while vault was reisawaaoi
    probeAndSyncProfile();
    expect(actions.length).toBe(1);
    expect(resolveActiveDisplayAccount().email).toBe('reisawaaoi@gmail.com');

    // Now Keychain/vault moves to floricidiva while Fiber still lingers on reisawaaoi
    win.__ag_latest_vault.currentEmail = 'floricidiva@gmail.com';
    win.__ag_latest_vault.accounts[0].isCurrent = false;
    win.__ag_latest_vault.accounts[1].isCurrent = true;

    probeAndSyncProfile();
    expect(actions.length).toBe(1);

    const active = resolveActiveDisplayAccount();
    expect(active.email).toBe('floricidiva@gmail.com');
    expect(active.displayName).toBe('安養寺ひめ');
  });

  test('sortAccountsForDisplay places App first, CLI second, and others by savedAt', () => {
    const accounts = [
      { email: 'third@example.com', savedAt: 300, activeClients: [] as Array<'app' | 'cli'> },
      { email: 'cli@example.com', savedAt: 400, activeClients: ['cli' as const] },
      { email: 'first@example.com', savedAt: 100, activeClients: [] as Array<'app' | 'cli'> },
      { email: 'app@example.com', savedAt: 500, activeClients: ['app' as const] },
      { email: 'second@example.com', savedAt: 200, activeClients: [] as Array<'app' | 'cli'> }
    ];

    const sorted = sortAccountsForDisplay(accounts, 'app@example.com', 'cli@example.com');
    expect(sorted.map((a) => a.email)).toEqual([
      'app@example.com',
      'cli@example.com',
      'first@example.com',
      'second@example.com',
      'third@example.com'
    ]);

    // When App and CLI share the same account, it stays #1 and others start at #2
    const sharedSorted = sortAccountsForDisplay(
      [
        { email: 'b@example.com', savedAt: 200 },
        { email: 'shared@example.com', savedAt: 500 },
        { email: 'a@example.com', savedAt: 100 }
      ],
      'shared@example.com',
      'shared@example.com'
    );
    expect(sharedSorted.map((a) => a.email)).toEqual([
      'shared@example.com',
      'a@example.com',
      'b@example.com'
    ]);
  });

  test('renderAccountQuotaHtml renders live progress bars for active account and capacity pills for inactive accounts', () => {
    const liveHtml = renderAccountQuotaHtml(
      {
        fiveHourCost: 35,
        sevenDayCost: 100,
        fiveHourTokens: 250_000_000,
        sevenDayTokens: 850_000_000,
        fiveHourUsedCost: 5.25,
        fiveHourUsed: 15_000_000,
        fiveHourFraction: 0.85,
        weeklyFraction: 0.15,
        activeGroupId: 'Claude',
        status: 'calibrated'
      },
      true
    );
    expect(liveHtml).toContain('~$35.00 · 85%');
    expect(liveHtml).toContain('~$100.00 · 15%');
    expect(liveHtml).toContain('ag-quota-healthy');
    expect(liveHtml).toContain('ag-quota-low');
    expect(liveHtml).toContain('width:85%');
    expect(liveHtml).toContain('width:15%');

    const inactiveCalibratedHtml = renderAccountQuotaHtml(
      {
        fiveHourCost: 35,
        sevenDayCost: 100,
        status: 'calibrated'
      },
      false
    );
    expect(inactiveCalibratedHtml).toContain('~$35.00');
    expect(inactiveCalibratedHtml).toContain('~$100.00');
    expect(inactiveCalibratedHtml).not.toContain('ag-gaccount-quota-bar');

    expect(renderAccountQuotaHtml(undefined, false)).toBe('');
  });

  test('isAccountSwitchingSupported respects payload flag and platform default', () => {
    expect(
      isAccountSwitchingSupported({
        currentEmail: null,
        switchingSupported: false,
        accounts: []
      })
    ).toBe(false);
    expect(
      isAccountSwitchingSupported({
        currentEmail: null,
        switchingSupported: true,
        accounts: []
      })
    ).toBe(true);
  });

  test('resolveAccountPlanPresentation distinguishes Google AI Pro · Trial, Pro, Ultra, and Free', () => {
    const trial = resolveAccountPlanPresentation({
      planName: 'Pro',
      userTierName: 'Google AI Pro · Trial',
      userTierId: 'g1-pro-tier'
    });
    expect(trial).toEqual({
      isPro: true,
      isTrial: true,
      isUltra: false,
      badgeLabel: 'Pro · Trial',
      fullTierName: 'Google AI Pro · Trial'
    });

    const pro = resolveAccountPlanPresentation({
      planName: 'Pro',
      userTierName: 'Google AI Pro'
    });
    expect(pro.badgeLabel).toBe('Pro');
    expect(pro.isTrial).toBe(false);

    const ultra = resolveAccountPlanPresentation({
      planName: 'Ultra',
      userTierName: 'Google AI Ultra'
    });
    expect(ultra.isPro).toBe(true);
    expect(ultra.isUltra).toBe(true);
    expect(ultra.badgeLabel).toBe('Ultra');

    const free = resolveAccountPlanPresentation({
      planName: 'Free',
      userTierName: 'Free',
      userTierId: 'free-tier'
    });
    expect(free.isPro).toBe(false);
    expect(free.badgeLabel).toBe('Free');
  });

  test('mergeAccountPlanDetails preserves richer App tier metadata against sparse CLI updates', () => {
    const merged = mergeAccountPlanDetails(
      {
        planName: 'Pro',
        teamsTier: 'TEAMS_TIER_PRO',
        monthlyPromptCredits: 50000,
        monthlyFlowCredits: 150000,
        userTierId: 'g1-pro-tier',
        userTierName: 'Google AI Pro · Trial'
      },
      {
        planName: 'Pro',
        userTierName: 'Pro'
      }
    );
    expect(merged).toEqual({
      planName: 'Pro',
      teamsTier: 'TEAMS_TIER_PRO',
      monthlyPromptCredits: 50000,
      monthlyFlowCredits: 150000,
      userTierId: 'g1-pro-tier',
      userTierName: 'Google AI Pro · Trial'
    });
  });

  test('extractUserStatus and probeAndSyncProfile capture and sync userTierName', () => {
    const actions: string[] = [];
    (globalThis as any).window = {
      __ag_latest_vault: {
        currentEmail: 'trial@example.com',
        accounts: [
          {
            email: 'trial@example.com',
            displayName: 'Trial User',
            savedAt: 1,
            lastUsedAt: 2,
            isCurrent: true
          }
        ]
      },
      __ag_account_action: (payload: string) => actions.push(payload)
    };

    const fiberNode = makeMockFiberElement({
      email: 'trial@example.com',
      name: 'Trial User',
      avatarUrl: 'https://example.com/trial.png',
      planName: 'Pro',
      userTierName: 'Google AI Pro · Trial'
    });
    (globalThis as any).document = {
      querySelector: (sel: string) => (sel === '[data-testid="settings-button"]' ? fiberNode : null),
      getElementById: () => null
    };

    const extracted = extractUserStatus();
    expect(extracted?.userTierName).toBe('Google AI Pro · Trial');

    probeAndSyncProfile();
    expect(actions.length).toBe(1);
    const parsedAction = JSON.parse(actions[0]);
    expect(parsedAction.profile.userTierName).toBe('Google AI Pro · Trial');

    const active = resolveActiveDisplayAccount();
    expect(active.userTierName).toBe('Google AI Pro · Trial');
  });

  test('popover closes on outside pointerdown/click/Escape/blur even after hot re-injection and preserves avatar node stability', () => {
    type ListenerEntry = {
      type: string;
      fn: (e: any) => void;
      capture: boolean;
      aborted: boolean;
    };
    const docListeners: ListenerEntry[] = [];
    const winListeners: ListenerEntry[] = [];
    const elementsById = new Map<string, any>();

    function makeMockElement(tagName: string, id = ''): any {
      const attrs = new Map<string, string>();
      const listeners: ListenerEntry[] = [];
      const el: any = {
        tagName: tagName.toUpperCase(),
        nodeType: 1,
        id,
        className: '',
        title: '',
        textContent: '',
        style: {} as Record<string, string>,
        dataset: {} as Record<string, string>,
        children: [] as any[],
        parentElement: null as any,
        isConnected: true,
        _innerHTML: '',
        get innerHTML() {
          return this._innerHTML;
        },
        set innerHTML(val: string) {
          this._innerHTML = val;
          this.children = [];
          if (val.includes('ag-sidebar-avatar-slot')) {
            const slot = makeMockElement('div');
            slot.className = 'ag-sidebar-avatar-slot';
            const nameEl = makeMockElement('div');
            nameEl.className = 'ag-sidebar-account-name';
            const emailEl = makeMockElement('div');
            emailEl.className = 'ag-sidebar-account-email';
            this.children.push(slot, nameEl, emailEl);
          } else if (val.includes('ag-gaccount-list')) {
            const closeBtn = makeMockElement('button', 'ag-gaccount-close-btn');
            const group = makeMockElement('div', 'ag-gaccount-group');
            const list = makeMockElement('div', 'ag-gaccount-list');
            elementsById.set('ag-gaccount-close-btn', closeBtn);
            elementsById.set('ag-gaccount-group', group);
            elementsById.set('ag-gaccount-list', list);
            this.children.push(closeBtn, group, list);
          } else if (val.includes('ag-avatar-img')) {
            const img = makeMockElement('img');
            img.className = 'ag-avatar-img';
            img.complete = false;
            img.naturalWidth = 0;
            this.children.push(img);
          }
        },
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
        },
        getAttribute(k: string) {
          return attrs.get(k) ?? null;
        },
        appendChild(child: any) {
          child.parentElement = this;
          this.children.push(child);
          if (child.id) elementsById.set(child.id, child);
          return child;
        },
        insertBefore(child: any) {
          return this.appendChild(child);
        },
        remove() {
          if (this.id) elementsById.delete(this.id);
        },
        querySelector(sel: string): any {
          const clean = sel.replace(/^[.#]/, '');
          for (const c of this.children) {
            if (c.id === clean || (c.className || '').split(/\s+/).includes(clean)) return c;
            const nested = c.querySelector?.(sel);
            if (nested) return nested;
          }
          return null;
        },
        querySelectorAll(sel: string): any[] {
          const clean = sel.replace(/^[.#]/, '');
          const out: any[] = [];
          for (const c of this.children) {
            if (c.id === clean || (c.className || '').split(/\s+/).includes(clean)) out.push(c);
            if (c.querySelectorAll) out.push(...c.querySelectorAll(sel));
          }
          return out;
        },
        closest(selectorList: string): any {
          const parts = selectorList.split(',').map((s) => s.trim().replace(/^#/, ''));
          let cur: any = this;
          while (cur) {
            if (cur.id && parts.includes(cur.id)) return cur;
            cur = cur.parentElement;
          }
          return null;
        },
        addEventListener(type: string, fn: (e: any) => void, opts?: any) {
          const entry: ListenerEntry = {
            type,
            fn,
            capture: Boolean(typeof opts === 'boolean' ? opts : opts?.capture),
            aborted: false
          };
          if (opts?.signal) {
            opts.signal.addEventListener('abort', () => {
              entry.aborted = true;
            });
          }
          listeners.push(entry);
        },
        dispatch(type: string, event: any) {
          for (const l of listeners) {
            if (!l.aborted && l.type === type) l.fn(event);
          }
        }
      };
      if (id) elementsById.set(id, el);
      return el;
    }

    const parent = makeMockElement('div');
    const settingsBtn = makeMockElement('button');
    settingsBtn.setAttribute('data-testid', 'settings-button');
    parent.appendChild(settingsBtn);

    const body = makeMockElement('body');
    const outsideEl = makeMockElement('div', 'outside-area');
    body.appendChild(outsideEl);

    const actions: string[] = [];
    const win: any = {
      __ag_latest_vault: {
        currentEmail: 'user@example.com',
        accounts: [
          {
            email: 'user@example.com',
            displayName: 'User',
            avatarUrl: 'https://example.com/avatar.png',
            isPro: true,
            planName: 'Pro',
            userTierName: 'Google AI Pro · Trial',
            savedAt: 1,
            lastUsedAt: 2,
            isCurrent: true
          }
        ]
      },
      __ag_account_action: (p: string) => actions.push(p),
      addEventListener(type: string, fn: (e: any) => void, opts?: any) {
        const entry: ListenerEntry = { type, fn, capture: false, aborted: false };
        if (opts?.signal) {
          opts.signal.addEventListener('abort', () => {
            entry.aborted = true;
          });
        }
        winListeners.push(entry);
      },
      dispatchBlur() {
        for (const l of winListeners) {
          if (!l.aborted && l.type === 'blur') l.fn({});
        }
      }
    };
    (globalThis as any).window = win;

    (globalThis as any).document = {
      hidden: false,
      body,
      createElement: (tag: string) => makeMockElement(tag),
      getElementById: (id: string) => elementsById.get(id) ?? null,
      querySelector: (sel: string) => (sel === '[data-testid="settings-button"]' ? settingsBtn : null),
      addEventListener(type: string, fn: (e: any) => void, opts?: any) {
        const entry: ListenerEntry = {
          type,
          fn,
          capture: Boolean(typeof opts === 'boolean' ? opts : opts?.capture),
          aborted: false
        };
        if (opts?.signal) {
          opts.signal.addEventListener('abort', () => {
            entry.aborted = true;
          });
        }
        docListeners.push(entry);
      },
      dispatch(type: string, event: any) {
        for (const l of docListeners) {
          if (!l.aborted && l.type === type) l.fn(event);
        }
      }
    };

    initHostAccountBridge('darwin');
    clearInterval(win.__ag_account_probe_interval);

    // Avatar must not use inline onerror (CSP-safe) and hides img on error event
    const btn = elementsById.get('ag-sidebar-account-btn');
    const slot = btn.querySelector('.ag-sidebar-avatar-slot');
    expect(slot.innerHTML).not.toContain('onerror=');
    expect(slot.innerHTML).toContain('ag-avatar-inner');
    const imgEl = slot.querySelector('.ag-avatar-img');
    imgEl.dispatch('error', {});
    expect(imgEl.style.display).toBe('none');

    // Re-rendering with unchanged avatar does not recreate img DOM node
    win.__ag_render_accounts(win.__ag_latest_vault);
    expect(slot.querySelector('.ag-avatar-img')).toBe(imgEl);

    // Simulate hot re-injection: old listeners abort, new ones bind and still dismiss popover on outside pointerdown
    initHostAccountBridge('darwin');
    clearInterval(win.__ag_account_probe_interval);

    openPopover();
    const popover = elementsById.get('ag-gaccount-popover');
    expect(popover.style.display).toBe('flex');

    // Clicking inside popover keeps it open
    (globalThis as any).document.dispatch('pointerdown', { target: popover });
    expect(popover.style.display).toBe('flex');

    // Clicking outside closes popover immediately
    (globalThis as any).document.dispatch('pointerdown', { target: outsideEl });
    expect(popover.style.display).toBe('none');

    // Window blur also closes open popover (e.g., clicking into iframe/webview)
    openPopover();
    expect(popover.style.display).toBe('flex');
    win.dispatchBlur();
    expect(popover.style.display).toBe('none');

    closePopover();
  });
});
