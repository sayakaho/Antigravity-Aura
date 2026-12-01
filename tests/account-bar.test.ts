import { afterEach, describe, expect, test } from 'bun:test';
import {
  isAccountSwitchingSupported,
  probeAndSyncProfile,
  renderAccountQuotaHtml,
  resolveActiveDisplayAccount
} from '../src/injection/account-bar';
import { sortAccountsForDisplay } from '../src/shared/account-display';

const originalWindow = (globalThis as any).window;
const originalDocument = (globalThis as any).document;

function makeMockFiberElement(profile: {
  email: string;
  name: string;
  avatarUrl: string;
  planName: string;
}) {
  return {
    __reactFiber$test: {
      memoizedState: {
        memoizedState: {
          email: profile.email,
          name: profile.name,
          profilePictureUrl: profile.avatarUrl,
          userTier: { id: 'g1-pro-tier' },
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
});
