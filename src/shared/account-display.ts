import type { AccountClientSource, AccountPlanDetails } from '../types';

export interface SortableAccountLike {
  email: string;
  savedAt: number;
  activeClients?: AccountClientSource[];
}

export interface AccountPlanInput {
  isPro?: boolean;
  planName?: string;
  userTierName?: string;
  userTierId?: string;
  teamsTier?: string;
}

export interface AccountPlanPresentation {
  isPro: boolean;
  isTrial: boolean;
  isUltra: boolean;
  badgeLabel: string;
  fullTierName: string;
}

const PAID_PLAN_RE = /pro|ultra|plus|teams_tier_pro/i;

/**
 * Strips common vendor prefixes from `userTierName` to keep compact badges readable.
 */
export function formatCompactPlanLabel(tierOrPlan?: string): string {
  const raw = (tierOrPlan || '').trim();
  if (!raw) return '';
  return raw.replace(/^google\s+ai\s+/i, '').trim() || raw;
}

export function resolveAccountPlanPresentation(input: AccountPlanInput): AccountPlanPresentation {
  const rawTier = (input.userTierName || '').trim();
  const rawPlan = (input.planName || '').trim();
  const rawTierId = (input.userTierId || '').trim();
  const rawTeams = (input.teamsTier || '').trim();
  const combined = [rawTier, rawPlan, rawTierId, rawTeams].filter(Boolean).join(' ');

  const hasPaidSignal =
    PAID_PLAN_RE.test(combined) ||
    Boolean(rawTierId && !rawTierId.toLowerCase().includes('free')) ||
    Boolean(rawPlan && rawPlan.toLowerCase() !== 'free') ||
    Boolean(rawTier && !rawTier.toLowerCase().includes('free'));

  const isPro = input.isPro !== undefined ? Boolean(input.isPro) : hasPaidSignal;
  const isTrial = /\btrial\b/i.test(rawTier || rawPlan);
  const isUltra = /\bultra\b/i.test(combined);

  const compactTier = formatCompactPlanLabel(rawTier);
  const compactPlan = formatCompactPlanLabel(rawPlan);
  const badgeLabel = compactTier || compactPlan || (isPro ? (isUltra ? 'Ultra' : 'Pro') : '');
  const fullTierName = rawTier || rawPlan || (isPro ? (isUltra ? 'Ultra' : 'Pro') : 'Free');

  return {
    isPro,
    isTrial,
    isUltra,
    badgeLabel,
    fullTierName
  };
}

function isSpecificTierName(tierName?: string, planName?: string): boolean {
  const t = (tierName || '').trim();
  if (!t) return false;
  const p = (planName || '').trim();
  return !p || t.toLowerCase() !== p.toLowerCase();
}

/**
 * Merges incoming plan metadata without letting sparse CLI snapshots erase richer App fields.
 */
export function mergeAccountPlanDetails(
  existing?: AccountPlanDetails,
  incoming?: AccountPlanDetails
): AccountPlanDetails | undefined {
  if (!existing && !incoming) return undefined;
  if (!existing) return incoming ? { ...incoming } : undefined;
  if (!incoming) return { ...existing };

  const keepExistingTierName =
    isSpecificTierName(existing.userTierName, existing.planName) &&
    !isSpecificTierName(incoming.userTierName, incoming.planName) &&
    !incoming.userTierId;

  const merged: AccountPlanDetails = {
    ...(existing.planName || incoming.planName
      ? { planName: incoming.planName || existing.planName }
      : {}),
    ...(existing.teamsTier || incoming.teamsTier
      ? { teamsTier: incoming.teamsTier || existing.teamsTier }
      : {}),
    ...(typeof incoming.monthlyPromptCredits === 'number'
      ? { monthlyPromptCredits: incoming.monthlyPromptCredits }
      : typeof existing.monthlyPromptCredits === 'number'
        ? { monthlyPromptCredits: existing.monthlyPromptCredits }
        : {}),
    ...(typeof incoming.monthlyFlowCredits === 'number'
      ? { monthlyFlowCredits: incoming.monthlyFlowCredits }
      : typeof existing.monthlyFlowCredits === 'number'
        ? { monthlyFlowCredits: existing.monthlyFlowCredits }
        : {}),
    ...(existing.userTierId || incoming.userTierId
      ? { userTierId: incoming.userTierId || existing.userTierId }
      : {}),
    ...((keepExistingTierName ? existing.userTierName : incoming.userTierName || existing.userTierName)
      ? {
          userTierName: keepExistingTierName
            ? existing.userTierName
            : incoming.userTierName || existing.userTierName
        }
      : {})
  };

  return Object.keys(merged).length > 0 ? merged : undefined;
}

/**
 * Orders accounts for display: App-active first, CLI-active second,
 * and remaining accounts by addition time (`savedAt` ascending).
 */
export function sortAccountsForDisplay<T extends SortableAccountLike>(
  accounts: readonly T[],
  appCurrentEmail?: string | null,
  cliCurrentEmail?: string | null
): T[] {
  const appLower = appCurrentEmail?.trim().toLowerCase() || '';
  const cliLower = cliCurrentEmail?.trim().toLowerCase() || '';

  const resolveRank = (acc: T): number => {
    const emailLower = acc.email.trim().toLowerCase();
    const isApp = Boolean(
      acc.activeClients?.includes('app') || (appLower && emailLower === appLower)
    );
    if (isApp) return 0;

    const isCli = Boolean(
      acc.activeClients?.includes('cli') || (cliLower && emailLower === cliLower)
    );
    if (isCli) return 1;

    return 2;
  };

  return [...accounts].sort((a, b) => {
    const rankDiff = resolveRank(a) - resolveRank(b);
    if (rankDiff !== 0) return rankDiff;

    const savedDiff = (a.savedAt || 0) - (b.savedAt || 0);
    if (savedDiff !== 0) return savedDiff;

    return a.email.toLowerCase().localeCompare(b.email.toLowerCase());
  });
}

export function estimateQuotaBucketCost(cost?: number, tokens?: number): number | undefined {
  if (typeof cost === 'number') return cost;
  if (typeof tokens === 'number' && tokens > 0) {
    return Math.round(((tokens * 0.35) / 1_000_000) * 100) / 100;
  }
  return undefined;
}
