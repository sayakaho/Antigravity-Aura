/**
 * Aura · Host Sidebar Google Account Switcher
 * Replaces the default settings text button with an authentic Google Account badge
 * (Avatar with Pro blue ring, Display Name, Email, and right-aligned Settings Icon)
 * paired with a Material Design 3 Google One style account switching popover.
 */

import {
  estimateQuotaBucketCost,
  resolveAccountPlanPresentation,
  sortAccountsForDisplay
} from '../shared/account-display';
import { escapeHtml, formatCompactNumber } from '../shared/format';
import type {
  AccountClientSource,
  AccountItemDTO,
  AccountQuotaDTO,
  AccountsVaultPayload
} from '../types';
import {
  registerCleanup,
  subscribeBodyMutations,
  unregisterCleanup
} from './dom-hub';
import { findReactFiber } from './host-bridge';

export type {
  AccountClientSource,
  AccountItemDTO,
  AccountQuotaDTO,
  AccountsVaultPayload
};

export interface ExtractedUserProfile {
  name: string;
  email: string;
  avatarUrl: string;
  isPro: boolean;
  planName: string;
  userTierName?: string;
}

const AVATAR_PALETTES = [
  'linear-gradient(135deg, #4F46E5, #7C3AED)',
  'linear-gradient(135deg, #059669, #10B981)',
  'linear-gradient(135deg, #D97706, #F59E0B)',
  'linear-gradient(135deg, #DC2626, #EF4444)',
  'linear-gradient(135deg, #2563EB, #3B82F6)',
  'linear-gradient(135deg, #7C2D12, #C2410C)',
  'linear-gradient(135deg, #4C1D95, #8B5CF6)'
];

function getAvatarBackground(email: string): string {
  let hash = 0;
  for (let i = 0; i < email.length; i++) {
    hash = (hash << 5) - hash + email.charCodeAt(i);
    hash |= 0;
  }
  const idx = Math.abs(hash) % AVATAR_PALETTES.length;
  return AVATAR_PALETTES[idx];
}

function deriveDisplayName(email: string): string {
  const prefix = email.split('@')[0] || email;
  return prefix
    .replace(/[._-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function getLatestVault(): AccountsVaultPayload {
  const win = window as any;
  if (!win.__ag_latest_vault) {
    win.__ag_latest_vault = {
      currentEmail: null,
      accounts: []
    };
  }
  return win.__ag_latest_vault;
}

function setLatestVault(data: AccountsVaultPayload): void {
  const win = window as any;
  win.__ag_latest_vault = data;
}

let cachedLiveProfile: ExtractedUserProfile | null = null;
let isPopoverOpen = false;
let isSwitching = false;
let runtimePlatform = 'darwin';
let lastListRequestMs = 0;
let boundElementsThisLifecycle = new WeakSet<EventTarget>();

const LIST_REFRESH_THROTTLE_MS = 5000;

function getOrCreateBridgeAbortSignal(): AbortSignal | undefined {
  if (typeof AbortController === 'undefined') return undefined;
  const win = window as any;
  if (!win.__ag_account_abort_ctrl || win.__ag_account_abort_ctrl.signal?.aborted) {
    win.__ag_account_abort_ctrl = new AbortController();
  }
  return win.__ag_account_abort_ctrl.signal as AbortSignal;
}

function resetBridgeAbortController(): AbortSignal | undefined {
  boundElementsThisLifecycle = new WeakSet<EventTarget>();
  if (typeof AbortController === 'undefined') return undefined;
  const win = window as any;
  try {
    win.__ag_account_abort_ctrl?.abort();
  } catch {}
  const next = new AbortController();
  win.__ag_account_abort_ctrl = next;
  return next.signal;
}

function isPopoverCurrentlyOpen(): boolean {
  const popover =
    typeof document !== 'undefined' ? document.getElementById('ag-gaccount-popover') : null;
  if (popover) {
    return popover.style.display !== 'none' && popover.dataset.open !== '0';
  }
  return isPopoverOpen;
}

function isEventInsideAccountUi(e: Event): boolean {
  if (typeof e.composedPath === 'function') {
    const path = e.composedPath();
    for (let i = 0; i < path.length; i++) {
      const node = path[i] as HTMLElement | undefined;
      if (node && (node.id === 'ag-gaccount-popover' || node.id === 'ag-sidebar-account-btn')) {
        return true;
      }
    }
  }
  const rawTarget = e.target as Node | null;
  const el =
    rawTarget && rawTarget.nodeType === 3 ? rawTarget.parentElement : (rawTarget as Element | null);
  return Boolean(el?.closest?.('#ag-gaccount-popover, #ag-sidebar-account-btn'));
}

export function isAccountSwitchingSupported(
  vault: AccountsVaultPayload = getLatestVault()
): boolean {
  if (typeof vault.switchingSupported === 'boolean') {
    return vault.switchingSupported;
  }
  return runtimePlatform === 'darwin';
}

function sendAccountAction(
  action: 'switch' | 'delete' | 'list' | 'sync_profile',
  payload?: any
): void {
  const win = window as any;
  if (typeof win.__ag_account_action === 'function') {
    if (typeof payload === 'string') {
      win.__ag_account_action(JSON.stringify({ action, email: payload }));
    } else if (payload && typeof payload === 'object') {
      win.__ag_account_action(JSON.stringify({ action, ...payload }));
    } else {
      win.__ag_account_action(JSON.stringify({ action }));
    }
  }
}

/**
 * Traverses React Fiber trees to extract authentic UserStatus from host runtime
 */
export function extractUserStatus(): ExtractedUserProfile | null {
  try {
    const candidate =
      document.querySelector('[data-testid="conversation-navigator"]') ||
      document.querySelector('[data-testid="settings-button"]') ||
      document.body;
    if (!candidate) return null;

    let fiber = findReactFiber(candidate);
    if (!fiber) return null;

    let depth = 0;
    while (fiber && depth < 25) {
      let s = fiber.memoizedState;
      while (s) {
        if (s.memoizedState && typeof s.memoizedState === 'object') {
          const ms = s.memoizedState;
          if (ms.email && typeof ms.email === 'string' && ms.email.includes('@')) {
            const rawPlanName = ms.planStatus?.planInfo?.planName
              ? String(ms.planStatus.planInfo.planName).trim()
              : '';
            const rawUserTierName = ms.userTier?.name ? String(ms.userTier.name).trim() : '';
            const resolved = resolveAccountPlanPresentation({
              planName: rawPlanName,
              userTierName: rawUserTierName,
              userTierId: ms.userTier?.id ? String(ms.userTier.id) : undefined,
              teamsTier: ms.planStatus?.planInfo?.teamsTier
                ? String(ms.planStatus.planInfo.teamsTier)
                : undefined
            });
            return {
              name: ms.name ? String(ms.name).trim() : '',
              email: String(ms.email).trim(),
              avatarUrl: ms.profilePictureUrl ? String(ms.profilePictureUrl) : '',
              isPro: resolved.isPro,
              planName: rawPlanName || (resolved.isPro ? 'Pro' : 'Free'),
              ...(rawUserTierName ? { userTierName: rawUserTierName } : {})
            };
          }
        }
        s = s.next;
      }
      fiber = fiber.return;
      depth++;
    }
  } catch {}
  return null;
}

export function probeAndSyncProfile(): void {
  const profile = extractUserStatus();
  if (!profile || !profile.email) return;

  const vault = getLatestVault();
  if (vault.currentEmail && profile.email.toLowerCase() !== vault.currentEmail.toLowerCase()) {
    // Host React Fiber is still holding a stale/mismatched official login while Keychain is on another account.
    if (cachedLiveProfile !== null) {
      cachedLiveProfile = null;
      renderSidebarAccountBar();
      if (isPopoverOpen) renderPopoverContent();
    }
    return;
  }

  const prev = cachedLiveProfile;
  if (
    !prev ||
    prev.email !== profile.email ||
    prev.name !== profile.name ||
    prev.avatarUrl !== profile.avatarUrl ||
    prev.isPro !== profile.isPro ||
    prev.planName !== profile.planName ||
    prev.userTierName !== profile.userTierName
  ) {
    cachedLiveProfile = profile;
    sendAccountAction('sync_profile', {
      profile: {
        email: profile.email,
        displayName: profile.name,
        avatarUrl: profile.avatarUrl,
        isPro: profile.isPro,
        planName: profile.planName,
        ...(profile.userTierName ? { userTierName: profile.userTierName } : {})
      }
    });
    renderSidebarAccountBar();
  }
}

function bindAvatarImageHandlers(root: ParentNode | null | undefined): void {
  if (!root || typeof (root as any).querySelectorAll !== 'function') return;
  const imgs = root.querySelectorAll('.ag-avatar-img') as NodeListOf<HTMLImageElement>;
  imgs.forEach((img) => {
    if (img.complete && img.naturalWidth === 0) {
      img.style.display = 'none';
      return;
    }
    if (boundElementsThisLifecycle.has(img)) return;
    boundElementsThisLifecycle.add(img);
    img.addEventListener(
      'error',
      () => {
        img.style.display = 'none';
      },
      { once: true }
    );
  });
}

function renderAvatarHtml(
  avatarUrl: string | undefined,
  email: string,
  isPro: boolean,
  sizeVariant: 'sidebar' | 'active' | 'item'
): string {
  const initial = email ? email.charAt(0).toUpperCase() : '?';
  const bg = getAvatarBackground(email);
  const ringClass = isPro ? 'ag-has-blue-ring' : 'ag-no-blue-ring';
  const wrapClass = `ag-avatar-wrap ag-avatar-${sizeVariant} ${ringClass}`;

  if (avatarUrl) {
    const safeUrl = escapeHtml(avatarUrl);
    return `
      <div class="${wrapClass}">
        <div class="ag-avatar-inner">
          <div class="ag-avatar-fallback" style="background:${bg};">${escapeHtml(initial)}</div>
          <img class="ag-avatar-img" src="${safeUrl}" alt="" decoding="async" />
        </div>
      </div>
    `;
  }

  return `
    <div class="${wrapClass}">
      <div class="ag-avatar-inner">
        <div class="ag-avatar-fallback" style="background:${bg};">${escapeHtml(initial)}</div>
      </div>
    </div>
  `;
}

export function resolveActiveDisplayAccount(): {
  email: string;
  displayName: string;
  avatarUrl: string;
  isPro: boolean;
  planName: string;
  userTierName?: string;
} {
  const vault = getLatestVault();
  const currentEmail = vault.currentEmail || '';
  const candidateLive = cachedLiveProfile || extractUserStatus();
  const live =
    candidateLive &&
    candidateLive.email &&
    (!currentEmail || candidateLive.email.toLowerCase() === currentEmail.toLowerCase())
      ? candidateLive
      : null;

  if (live && live.email) {
    const acc = vault.accounts.find(
      (a) => a.email.toLowerCase() === live.email.toLowerCase()
    );
    const displayName = live.name || acc?.displayName || deriveDisplayName(live.email);
    const avatarUrl = live.avatarUrl || acc?.avatarUrl || '';
    const isPro = live.isPro !== undefined ? live.isPro : Boolean(acc?.isPro);
    const planName = live.planName || acc?.planName || (isPro ? 'Pro' : 'Free');
    const userTierName = live.userTierName || acc?.userTierName || acc?.quota?.userTierName;
    return {
      email: live.email,
      displayName,
      avatarUrl,
      isPro,
      planName,
      ...(userTierName ? { userTierName } : {})
    };
  }

  const currentAcc =
    vault.accounts.find((a) => a.isCurrent) ||
    vault.accounts.find((a) => a.email.toLowerCase() === currentEmail.toLowerCase());

  const displayName = currentAcc?.displayName || (currentEmail ? deriveDisplayName(currentEmail) : 'Account');
  const avatarUrl = currentAcc?.avatarUrl || '';
  const isPro = Boolean(currentAcc?.isPro);
  const planName = currentAcc?.planName || (isPro ? 'Pro' : 'Free');
  const userTierName = currentAcc?.userTierName || currentAcc?.quota?.userTierName;

  return {
    email: currentEmail,
    displayName,
    avatarUrl,
    isPro,
    planName,
    ...(userTierName ? { userTierName } : {})
  };
}

function renderSidebarAccountBar(): void {
  const btn = document.getElementById('ag-sidebar-account-btn') as HTMLButtonElement | null;
  if (!btn) return;

  const active = resolveActiveDisplayAccount();
  const textSig = `${active.displayName}\n${active.email}`;
  if (btn.dataset?.textSig !== textSig) {
    if (btn.dataset) btn.dataset.textSig = textSig;
    btn.setAttribute('aria-label', `Google Account: ${active.displayName} (${active.email || 'Not logged in'})`);
    btn.title = `Google Account: ${active.displayName} (${active.email || 'Not logged in'})`;

    const nameEl = btn.querySelector('.ag-sidebar-account-name');
    if (nameEl) {
      nameEl.textContent = active.displayName;
    }

    const emailEl = btn.querySelector('.ag-sidebar-account-email');
    if (emailEl) {
      emailEl.textContent = active.email || 'Not logged in';
    }
  }

  const avatarContainer = btn.querySelector('.ag-sidebar-avatar-slot') as HTMLElement | null;
  const avatarSig = `${active.email}|${active.isPro ? 1 : 0}|${active.avatarUrl}`;
  if (avatarContainer && avatarContainer.dataset?.avatarSig !== avatarSig) {
    if (avatarContainer.dataset) avatarContainer.dataset.avatarSig = avatarSig;
    avatarContainer.innerHTML = renderAvatarHtml(active.avatarUrl, active.email, active.isPro, 'sidebar');
    bindAvatarImageHandlers(avatarContainer);
  }
}

function renderItemTagsHtml(opts: {
  planLabel?: string;
  planTitle?: string;
  isTrialPlan?: boolean;
  isUltraPlan?: boolean;
  clients?: AccountClientSource[];
  showReadOnlyTag?: boolean;
}): string {
  const tags: string[] = [];
  if (opts.planLabel) {
    const planClasses = [
      'ag-gaccount-client-tag',
      'ag-client-plan',
      opts.isTrialPlan ? 'ag-client-plan-trial' : '',
      opts.isUltraPlan ? 'ag-client-plan-ultra' : ''
    ]
      .filter(Boolean)
      .join(' ');
    const titleAttr = opts.planTitle ? ` title="${escapeHtml(opts.planTitle)}"` : '';
    tags.push(`<span class="${planClasses}"${titleAttr}>${escapeHtml(opts.planLabel)}</span>`);
  }
  if (opts.clients && opts.clients.length > 0) {
    for (const c of opts.clients) {
      tags.push(`<span class="ag-gaccount-client-tag ag-client-${c}">${c === 'cli' ? 'CLI' : 'App'}</span>`);
    }
  }
  if (opts.showReadOnlyTag) {
    tags.push('<span class="ag-gaccount-client-tag ag-client-readonly">Read-only</span>');
  }
  return tags.length > 0 ? `<div class="ag-gaccount-client-tags">${tags.join('')}</div>` : '';
}

function getQuotaToneClass(pct: number): string {
  if (pct >= 50) return 'ag-quota-healthy';
  if (pct >= 20) return 'ag-quota-warn';
  return 'ag-quota-low';
}

function renderQuotaWindowChip(opts: {
  label: string;
  budget?: number;
  fraction?: number;
  usedCost?: number;
  usedTokens?: number;
  capTokens?: number;
  activeGroupId?: string;
  isLiveAccount: boolean;
}): string {
  const hasFrac = typeof opts.fraction === 'number' && Number.isFinite(opts.fraction);
  const clampedFrac = hasFrac ? Math.max(0, Math.min(1, opts.fraction!)) : undefined;
  const pct = clampedFrac !== undefined ? Math.round(clampedFrac * 100) : undefined;
  const hasBudget = typeof opts.budget === 'number' && Number.isFinite(opts.budget);

  if (!hasFrac && !hasBudget) {
    if (!opts.isLiveAccount) return '';
    return `
      <div class="ag-gaccount-quota-chip ag-gaccount-quota-calibrating">
        <div class="ag-gaccount-quota-top">
          <span class="ag-gaccount-quota-win">${escapeHtml(opts.label)}</span>
          <span class="ag-gaccount-quota-val">Calibrating...</span>
        </div>
      </div>
    `;
  }

  let valText = '';
  if (hasBudget && pct !== undefined) {
    valText = `~$${opts.budget!.toFixed(2)} · ${pct}%`;
  } else if (hasBudget) {
    valText = `~$${opts.budget!.toFixed(2)}`;
  } else if (pct !== undefined) {
    valText = `${pct}%`;
  }

  const toneClass = pct !== undefined ? getQuotaToneClass(pct) : '';
  const tooltipParts: string[] = [
    `${opts.label === '5h' ? '5-Hour' : '7-Day'} Rolling Budget${hasBudget ? `: ~$${opts.budget!.toFixed(2)}` : ''}`
  ];
  if (clampedFrac !== undefined) {
    tooltipParts.push(`Remaining: ${(clampedFrac * 100).toFixed(1)}%`);
  }
  if (typeof opts.usedCost === 'number' || typeof opts.usedTokens === 'number') {
    const usageStr = [
      typeof opts.usedCost === 'number' ? `$${opts.usedCost.toFixed(2)}` : '',
      typeof opts.usedTokens === 'number' ? `${formatCompactNumber(opts.usedTokens)} tok` : ''
    ]
      .filter(Boolean)
      .join(' · ');
    if (usageStr) tooltipParts.push(`Used: ${usageStr}`);
  }
  if (typeof opts.capTokens === 'number' && opts.capTokens > 0) {
    tooltipParts.push(`Est. Cap: ~${formatCompactNumber(opts.capTokens)} tok`);
  }
  if (opts.activeGroupId) {
    tooltipParts.push(`Group: ${opts.activeGroupId}`);
  }

  return `
    <div class="ag-gaccount-quota-chip ${pct !== undefined ? 'has-bar' : ''}" title="${escapeHtml(tooltipParts.join(' | '))}">
      <div class="ag-gaccount-quota-top">
        <span class="ag-gaccount-quota-win">${escapeHtml(opts.label)}</span>
        <span class="ag-gaccount-quota-val ${toneClass}">${escapeHtml(valText)}</span>
      </div>
      ${
        pct !== undefined
          ? `<div class="ag-gaccount-quota-bar"><div class="ag-gaccount-quota-fill ${toneClass}" style="width:${pct}%"></div></div>`
          : ''
      }
    </div>
  `;
}

export function renderAccountQuotaHtml(quota?: AccountQuotaDTO, isLiveAccount = false): string {
  if (!quota) {
    return isLiveAccount
      ? '<div class="ag-gaccount-quota-row"><div class="ag-gaccount-quota-chip ag-gaccount-quota-calibrating"><span class="ag-gaccount-quota-win">Quota</span><span class="ag-gaccount-quota-val">Calibrating...</span></div></div>'
      : '';
  }

  const cost5h = estimateQuotaBucketCost(quota.fiveHourCost, quota.fiveHourTokens);
  const cost7d = estimateQuotaBucketCost(quota.sevenDayCost, quota.sevenDayTokens);

  const chip5h = renderQuotaWindowChip({
    label: '5h',
    budget: cost5h,
    fraction: quota.fiveHourFraction,
    usedCost: quota.fiveHourUsedCost,
    usedTokens: quota.fiveHourUsed,
    capTokens: quota.fiveHourTokens,
    activeGroupId: quota.activeGroupId,
    isLiveAccount
  });

  const chip7d = renderQuotaWindowChip({
    label: '7d',
    budget: cost7d,
    fraction: quota.weeklyFraction,
    usedCost: quota.sevenDayUsedCost,
    usedTokens: quota.sevenDayUsed,
    capTokens: quota.sevenDayTokens,
    activeGroupId: quota.activeGroupId,
    isLiveAccount
  });

  if (!chip5h && !chip7d) return '';
  return `<div class="ag-gaccount-quota-row">${chip5h}${chip7d}</div>`;
}

function buildPopoverRenderSignature(
  vault: AccountsVaultPayload,
  active: ReturnType<typeof resolveActiveDisplayAccount>,
  sortedAccounts: AccountItemDTO[],
  switchingSupported: boolean
): string {
  const head = [
    switchingSupported ? 1 : 0,
    vault.appCurrentEmail || '',
    vault.cliCurrentEmail || '',
    active.email,
    active.displayName,
    active.avatarUrl,
    active.isPro ? 1 : 0,
    active.planName,
    active.userTierName || ''
  ].join('|');
  const rows = sortedAccounts.map((acc) => {
    const q = acc.quota;
    const qSig = q
      ? [
          q.status,
          q.activeGroupId || '',
          q.fiveHourFraction ?? '',
          q.weeklyFraction ?? '',
          q.fiveHourCost ?? '',
          q.sevenDayCost ?? '',
          q.fiveHourUsedCost ?? '',
          q.sevenDayUsedCost ?? '',
          q.fiveHourTokens ?? '',
          q.sevenDayTokens ?? '',
          q.fiveHourUsed ?? '',
          q.sevenDayUsed ?? '',
          q.planName || '',
          q.userTierName || ''
        ].join(':')
      : '';
    return [
      acc.email,
      acc.displayName || '',
      acc.avatarUrl || '',
      acc.isPro ? 1 : 0,
      acc.planName || '',
      acc.userTierName || '',
      acc.hasCredential !== false ? 1 : 0,
      (acc.activeClients || []).join(','),
      qSig
    ].join('|');
  });
  return `${head}||${rows.join(';')}`;
}

function renderPopoverContent(force = false): void {
  const popover = document.getElementById('ag-gaccount-popover');
  if (!popover) return;
  if (!force && !isPopoverCurrentlyOpen()) return;

  const listEl = document.getElementById('ag-gaccount-list');
  if (!listEl) return;

  const active = resolveActiveDisplayAccount();
  const vault = getLatestVault();
  const switchingSupported = isAccountSwitchingSupported(vault);
  const appEmail = (vault.appCurrentEmail || active.email || '').trim().toLowerCase();
  const cliEmail = (vault.cliCurrentEmail || '').trim().toLowerCase();

  if (!isSwitching) {
    setPopoverFooterTip(getDefaultFooterTip(vault), false);
  }

  const sortedAccounts = sortAccountsForDisplay(
    vault.accounts,
    vault.appCurrentEmail || active.email,
    vault.cliCurrentEmail
  );

  const nextSig = buildPopoverRenderSignature(vault, active, sortedAccounts, switchingSupported);
  if (!force && listEl.dataset?.renderSig === nextSig) {
    return;
  }
  if (listEl.dataset) {
    listEl.dataset.renderSig = nextSig;
  }

  if (sortedAccounts.length === 0) {
    listEl.innerHTML = switchingSupported
      ? `
      <div class="ag-gaccount-empty">
        <span>Loading accounts...</span><br/>
        <span class="ag-gaccount-empty-sub">Connecting to local credential vault...</span>
      </div>
    `
      : `
      <div class="ag-gaccount-empty">
        <span>No active account detected</span><br/>
        <span class="ag-gaccount-empty-sub">Sign in to Antigravity to view active account & quota.</span>
      </div>
    `;
    return;
  }

  listEl.innerHTML = sortedAccounts
    .map((acc) => {
      const lower = acc.email.toLowerCase();
      const isAppActive = Boolean(
        acc.activeClients?.includes('app') || (appEmail && lower === appEmail)
      );
      const isCliActive = Boolean(
        acc.activeClients?.includes('cli') || (cliEmail && lower === cliEmail)
      );
      const effectiveClients: AccountClientSource[] = [];
      if (isAppActive) effectiveClients.push('app');
      if (isCliActive) effectiveClients.push('cli');

      const useLiveOverride = Boolean(
        active.email && lower === active.email.toLowerCase()
      );
      const name = (useLiveOverride ? active.displayName : '') || acc.displayName || deriveDisplayName(acc.email);
      const avatarUrl = (useLiveOverride ? active.avatarUrl : '') || acc.avatarUrl;
      const planInfo = resolveAccountPlanPresentation({
        isPro: useLiveOverride ? Boolean(active.isPro || acc.isPro) : Boolean(acc.isPro),
        planName: (useLiveOverride ? active.planName : '') || acc.planName || acc.quota?.planName,
        userTierName:
          (useLiveOverride ? active.userTierName : '') || acc.userTierName || acc.quota?.userTierName
      });
      const isAccountPro = planInfo.isPro;
      const planLabel = isAccountPro ? planInfo.badgeLabel : '';

      const safeEmail = escapeHtml(acc.email);
      const safeName = escapeHtml(name);
      const hasCredential = acc.hasCredential !== false;
      const canSwitch = switchingSupported && !isAppActive && hasCredential;
      const canDelete = switchingSupported && !isAppActive && hasCredential;
      const avatarHtml = renderAvatarHtml(avatarUrl, acc.email, isAccountPro, 'item');
      const tagsHtml = renderItemTagsHtml({
        planLabel,
        planTitle: planInfo.fullTierName,
        isTrialPlan: planInfo.isTrial,
        isUltraPlan: planInfo.isUltra,
        clients: effectiveClients,
        showReadOnlyTag: switchingSupported && !hasCredential
      });
      const quotaHtml = renderAccountQuotaHtml(acc.quota, isAppActive || isCliActive);

      const itemTitle = isAppActive
        ? `${safeEmail} (Active in App)`
        : !switchingSupported
          ? `${safeEmail} (Read-only — account switching is only supported on macOS)`
          : hasCredential
            ? `Switch App to ${safeEmail}`
            : `${safeEmail} (CLI session only — log in via App once to save switchable token)`;

      const classes = [
        'ag-gaccount-item',
        isAppActive ? 'ag-gaccount-item-current' : '',
        !isAppActive && !canSwitch ? 'ag-gaccount-item-readonly' : ''
      ]
        .filter(Boolean)
        .join(' ');

      return `
        <div class="${classes}" data-email="${safeEmail}" data-has-cred="${hasCredential ? '1' : '0'}" data-is-app-active="${isAppActive ? '1' : '0'}" title="${itemTitle}">
          <div class="ag-gaccount-item-main">
            <div class="ag-gaccount-item-left">
              ${avatarHtml}
              <div class="ag-gaccount-item-info">
                <div class="ag-gaccount-item-name" title="${safeName}">${safeName}</div>
                <div class="ag-gaccount-item-email" title="${safeEmail}">${safeEmail}</div>
                ${tagsHtml}
              </div>
            </div>
            <div class="ag-gaccount-item-right">
              ${canDelete ? `<button class="ag-gaccount-item-del-btn" data-del-email="${safeEmail}" title="Remove account">×</button>` : ''}
            </div>
          </div>
          ${quotaHtml}
        </div>
      `;
    })
    .join('');

  bindAvatarImageHandlers(listEl);
}

function triggerSwitchAccount(email: string, target?: AccountClientSource | 'both'): void {
  if (!isAccountSwitchingSupported()) return;
  isSwitching = true;
  cachedLiveProfile = null;
  const popover = document.getElementById('ag-gaccount-popover');
  if (popover) {
    let overlay = popover.querySelector('.ag-gaccount-loading-overlay') as HTMLElement | null;
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.className = 'ag-gaccount-loading-overlay';
      popover.appendChild(overlay);
    }
    overlay.innerHTML = `
      <div class="ag-gaccount-spinner"></div>
      <div class="ag-gaccount-loading-text">Switching to ${escapeHtml(email)}...</div>
      <div class="ag-gaccount-loading-sub">Restarting Language Server & reloading window...</div>
    `;
    overlay.style.display = 'flex';
  }

  sendAccountAction('switch', target ? { email, target } : email);
}

const DEFAULT_FOOTER_TIP =
  'App & CLI accounts are tracked independently; App logins save tokens.';
const READONLY_FOOTER_TIP =
  'Account switching is only supported on macOS. Viewing active account & quota.';

function getDefaultFooterTip(vault: AccountsVaultPayload = getLatestVault()): string {
  return isAccountSwitchingSupported(vault) ? DEFAULT_FOOTER_TIP : READONLY_FOOTER_TIP;
}

function setPopoverFooterTip(text: string, isError = false): void {
  const tipEl = document.getElementById('ag-gaccount-footer-tip');
  if (!tipEl) return;
  tipEl.textContent = text;
  tipEl.style.color = isError ? 'var(--ag-danger, #dc2626)' : '';
}

function hideSwitchLoadingOverlay(): void {
  const overlay = document.querySelector('#ag-gaccount-popover .ag-gaccount-loading-overlay') as HTMLElement | null;
  if (overlay) {
    overlay.style.display = 'none';
  }
}

export function openPopover(): void {
  const popover = document.getElementById('ag-gaccount-popover');
  const triggerBtn = document.getElementById('ag-sidebar-account-btn');
  if (!popover || !triggerBtn) return;

  isPopoverOpen = true;
  if (popover.dataset) popover.dataset.open = '1';
  if (!isSwitching) {
    hideSwitchLoadingOverlay();
    setPopoverFooterTip(getDefaultFooterTip(), false);
  }
  triggerBtn.setAttribute('aria-expanded', 'true');
  popover.style.display = 'flex';
  renderPopoverContent();

  const now = Date.now();
  if (now - lastListRequestMs > LIST_REFRESH_THROTTLE_MS || getLatestVault().accounts.length === 0) {
    lastListRequestMs = now;
    sendAccountAction('list');
  }
}

export function closePopover(): void {
  const popover = document.getElementById('ag-gaccount-popover');
  const triggerBtn = document.getElementById('ag-sidebar-account-btn');
  isPopoverOpen = false;
  if (popover) {
    if (popover.dataset) popover.dataset.open = '0';
    popover.style.display = 'none';
  }
  if (triggerBtn) {
    triggerBtn.setAttribute('aria-expanded', 'false');
  }
}

function togglePopover(): void {
  if (isPopoverCurrentlyOpen()) {
    closePopover();
  } else {
    openPopover();
  }
}

function bindDocumentDismissListeners(signal?: AbortSignal): void {
  const docTarget = document as any;
  if (boundElementsThisLifecycle.has(docTarget)) return;
  boundElementsThisLifecycle.add(docTarget);

  const onOutsideEvent = (e: Event) => {
    if (!isPopoverCurrentlyOpen()) return;
    if (!isEventInsideAccountUi(e)) {
      closePopover();
    }
  };

  const listenerOpts = signal ? { capture: true, signal } : { capture: true };
  document.addEventListener('pointerdown', onOutsideEvent, listenerOpts);
  document.addEventListener('click', onOutsideEvent, listenerOpts);
  document.addEventListener(
    'keydown',
    (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isPopoverCurrentlyOpen()) {
        closePopover();
      }
    },
    listenerOpts
  );

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener(
      'blur',
      () => {
        if (isPopoverCurrentlyOpen()) {
          closePopover();
        }
      },
      signal ? { signal } : undefined
    );
  }
}

function bindPopoverDelegatedListeners(popover: HTMLElement, signal?: AbortSignal): void {
  const listenerOpts = signal ? { signal } : undefined;
  const closeBtn = popover.querySelector('#ag-gaccount-close-btn') as HTMLElement | null;
  if (closeBtn && !boundElementsThisLifecycle.has(closeBtn)) {
    boundElementsThisLifecycle.add(closeBtn);
    closeBtn.addEventListener(
      'click',
      (e) => {
        e.stopPropagation();
        closePopover();
      },
      listenerOpts
    );
  }

  const listEl = popover.querySelector('#ag-gaccount-list') as HTMLElement | null;
  if (listEl && !boundElementsThisLifecycle.has(listEl)) {
    boundElementsThisLifecycle.add(listEl);
    listEl.addEventListener(
      'click',
      (e) => {
        if (!isAccountSwitchingSupported()) return;
        const target = e.target as HTMLElement | null;
        const delBtn = target?.closest?.('.ag-gaccount-item-del-btn') as HTMLElement | null;
        if (delBtn) {
          e.stopPropagation();
          const email = delBtn.getAttribute('data-del-email');
          if (email) {
            sendAccountAction('delete', email);
          }
          return;
        }
        const item = target?.closest?.('.ag-gaccount-item') as HTMLElement | null;
        if (!item) return;
        if (item.getAttribute('data-is-app-active') === '1') return;
        if (item.getAttribute('data-has-cred') !== '1') return;
        const email = item.getAttribute('data-email');
        if (email && !isSwitching) {
          triggerSwitchAccount(email);
        }
      },
      listenerOpts
    );
  }
}

function ensurePopoverDom(signal?: AbortSignal): void {
  const existing = document.getElementById('ag-gaccount-popover');
  // Re-create if outdated DOM structure (e.g. still has fixed active card or sync banner)
  if (
    existing &&
    (
      !existing.querySelector('#ag-gaccount-group') ||
      !existing.querySelector('#ag-gaccount-list') ||
      existing.querySelector('#ag-gaccount-active-card') ||
      existing.querySelector('#ag-gaccount-cli-banner') ||
      existing.querySelector('#ag-gaccount-add-btn') ||
      existing.querySelector('.ag-gaccount-active-right')
    )
  ) {
    existing.remove();
  } else if (existing) {
    isPopoverOpen = existing.style.display !== 'none' && existing.dataset?.open !== '0';
    bindPopoverDelegatedListeners(existing, signal);
    bindDocumentDismissListeners(signal);
    return;
  }

  const popover = document.createElement('div');
  popover.id = 'ag-gaccount-popover';
  popover.className = 'ag-gaccount-popover';
  popover.style.display = 'none';
  if (popover.dataset) popover.dataset.open = '0';

  popover.innerHTML = `
    <div class="ag-gaccount-popover-header">
      <div class="ag-gaccount-popover-brand">
        <svg class="ag-gaccount-google-g" width="18" height="18" viewBox="0 0 24 24">
          <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.66-5.17 3.66-9.17Z"/>
          <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.1-6.72-4.93H1.25v3.15C3.26 21.36 7.33 24 12 24Z"/>
          <path fill="#FBBC05" d="M5.28 14.27c-.25-.72-.38-1.49-.38-2.27s.14-1.55.38-2.27V6.58H1.25C.45 8.18 0 9.99 0 12s.45 3.82 1.25 5.42l4.03-3.15Z"/>
          <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.33 0 3.26 2.64 1.25 6.58l4.03 3.15c.95-2.83 3.6-4.98 6.72-4.98Z"/>
        </svg>
        <span class="ag-gaccount-brand-text">Account</span>
      </div>
      <button class="ag-gaccount-close-btn" id="ag-gaccount-close-btn" aria-label="Close">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <line x1="18" y1="6" x2="6" y2="18"></line>
          <line x1="6" y1="6" x2="18" y2="18"></line>
        </svg>
      </button>
    </div>

    <div class="ag-gaccount-group" id="ag-gaccount-group">
      <div class="ag-gaccount-list" id="ag-gaccount-list"></div>
    </div>

    <div class="ag-gaccount-footer-tip" id="ag-gaccount-footer-tip">
      ${getDefaultFooterTip()}
    </div>
  `;

  document.body.appendChild(popover);
  bindPopoverDelegatedListeners(popover, signal);
  bindDocumentDismissListeners(signal);
}

/**
 * Mounts the custom Account Card and minimizes the Settings button to a gear icon
 */
export function mountSidebarAccountButton(signal = getOrCreateBridgeAbortSignal()): void {
  const settingsBtn = document.querySelector('[data-testid="settings-button"]') as HTMLButtonElement | null;
  if (!settingsBtn) return;

  const parent = settingsBtn.parentElement;
  if (!parent) return;

  ensurePopoverDom(signal);

  // 1. Transform parent container to flex row
  parent.style.display = 'flex';
  parent.style.flexDirection = 'row';
  parent.style.alignItems = 'center';
  parent.style.justifyContent = 'space-between';
  parent.style.gap = '4px';

  // 2. Transform settings button: hide text label, make it a compact gear icon
  const settingsLabel = settingsBtn.querySelector('span.truncate') as HTMLElement | null;
  if (settingsLabel) {
    settingsLabel.style.display = 'none';
  }
  settingsBtn.style.flex = '0 0 32px';
  settingsBtn.style.width = '32px';
  settingsBtn.style.height = '32px';
  settingsBtn.style.minWidth = '32px';
  settingsBtn.style.padding = '0';
  settingsBtn.style.justifyContent = 'center';
  settingsBtn.style.alignItems = 'center';
  settingsBtn.style.borderRadius = '8px';
  settingsBtn.title = 'Settings';

  // 3. Inject Account Card Button if not yet present
  let accountBtn = document.getElementById('ag-sidebar-account-btn') as HTMLButtonElement | null;
  if (!accountBtn) {
    accountBtn = document.createElement('button');
    accountBtn.id = 'ag-sidebar-account-btn';
    accountBtn.className = 'ag-sidebar-account-btn';
    accountBtn.setAttribute('type', 'button');
    accountBtn.setAttribute('aria-haspopup', 'true');
    accountBtn.setAttribute('aria-expanded', isPopoverCurrentlyOpen() ? 'true' : 'false');

    accountBtn.innerHTML = `
      <div class="ag-sidebar-avatar-slot"></div>
      <div class="ag-sidebar-account-meta">
        <div class="ag-sidebar-account-name">Loading...</div>
        <div class="ag-sidebar-account-email">...</div>
      </div>
    `;

    // Insert account card before the settings gear button
    parent.insertBefore(accountBtn, settingsBtn);
  }

  if (!boundElementsThisLifecycle.has(accountBtn)) {
    boundElementsThisLifecycle.add(accountBtn);
    accountBtn.addEventListener(
      'click',
      (e) => {
        e.stopPropagation();
        togglePopover();
      },
      signal ? { signal } : undefined
    );
  }

  // Probe live profile from Fiber
  probeAndSyncProfile();
  renderSidebarAccountBar();
  const now = Date.now();
  if (now - lastListRequestMs > LIST_REFRESH_THROTTLE_MS || getLatestVault().accounts.length === 0) {
    lastListRequestMs = now;
    sendAccountAction('list');
  }
}

/**
 * Global receiver called by Sidecar via CDP Runtime.evaluate
 */
export function uninstallHostAccountBridge(): void {
  unregisterCleanup('account-bar');
  const win = window as any;
  try {
    win.__ag_account_abort_ctrl?.abort();
  } catch {}
  win.__ag_account_abort_ctrl = null;
  boundElementsThisLifecycle = new WeakSet<EventTarget>();

  if (win.__ag_account_probe_interval) {
    clearInterval(win.__ag_account_probe_interval);
    win.__ag_account_probe_interval = null;
  }
  if (win.__ag_account_bar_observer) {
    try {
      win.__ag_account_bar_observer.disconnect();
    } catch {}
    win.__ag_account_bar_observer = null;
  }
  if (win.__ag_account_bar_mount_timer) {
    clearTimeout(win.__ag_account_bar_mount_timer);
    win.__ag_account_bar_mount_timer = null;
  }
  isPopoverOpen = false;
  isSwitching = false;

  if (typeof document !== 'undefined') {
    document.getElementById('ag-sidebar-account-btn')?.remove();
    document.getElementById('ag-gaccount-popover')?.remove();
    const settingsBtn = document.querySelector('[data-testid="settings-button"]') as HTMLButtonElement | null;
    if (settingsBtn) {
      const settingsLabel = settingsBtn.querySelector('span.truncate') as HTMLElement | null;
      if (settingsLabel) settingsLabel.style.display = '';
      settingsBtn.style.cssText = '';
      const parent = settingsBtn.parentElement;
      if (parent) parent.style.cssText = '';
    }
  }
}

export function initHostAccountBridge(platform = 'darwin'): void {
  runtimePlatform = platform;
  const signal = resetBridgeAbortController();
  const win = window as any;
  if (win.__ag_account_probe_interval) {
    clearInterval(win.__ag_account_probe_interval);
    win.__ag_account_probe_interval = null;
  }
  if (win.__ag_account_bar_observer) {
    try {
      win.__ag_account_bar_observer.disconnect();
    } catch {}
    win.__ag_account_bar_observer = null;
  }
  if (win.__ag_account_bar_mount_timer) {
    clearTimeout(win.__ag_account_bar_mount_timer);
    win.__ag_account_bar_mount_timer = null;
  }

  win.__ag_account_switch_result = (res: { ok?: boolean; error?: string; reloaded?: boolean }) => {
    isSwitching = false;
    if (!res?.ok || !res?.reloaded) {
      hideSwitchLoadingOverlay();
    }
    if (res && res.ok === false) {
      setPopoverFooterTip(res.error || 'Failed to switch account.', true);
    } else if (res && res.ok === true && !res.reloaded) {
      setPopoverFooterTip(getDefaultFooterTip(), false);
    }
  };

  win.__ag_render_accounts = (data: AccountsVaultPayload) => {
    if (data && Array.isArray(data.accounts)) {
      lastListRequestMs = Date.now();
      if (
        cachedLiveProfile &&
        data.currentEmail &&
        cachedLiveProfile.email.toLowerCase() !== data.currentEmail.toLowerCase()
      ) {
        cachedLiveProfile = null;
      }
      setLatestVault(data);
      probeAndSyncProfile();
      renderSidebarAccountBar();
      renderPopoverContent();
    }
  };

  mountSidebarAccountButton(signal);

  win.__ag_account_probe_interval = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    probeAndSyncProfile();
  }, 4000);

  const scheduleMountCheck = () => {
    if (document.getElementById('ag-sidebar-account-btn')?.isConnected) return;
    if (win.__ag_account_bar_mount_timer) return;
    win.__ag_account_bar_mount_timer = setTimeout(() => {
      win.__ag_account_bar_mount_timer = null;
      if (
        !document.getElementById('ag-sidebar-account-btn') &&
        document.querySelector('[data-testid="settings-button"]')
      ) {
        mountSidebarAccountButton(signal);
      }
    }, 150);
  };

  if (typeof MutationObserver !== 'undefined' && document.body) {
    win.__ag_account_bar_observer = subscribeBodyMutations(
      () => {
        if (document.getElementById('ag-sidebar-account-btn')?.isConnected) return;
        scheduleMountCheck();
      },
      { childList: true, filterOwn: true, ignoreProse: true }
    );
  }

  registerCleanup('account-bar', uninstallHostAccountBridge);
}
