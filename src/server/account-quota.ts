import { resolveAccountPlanPresentation } from '../shared/account-display';
import type { AccountQuotaCapacity, AccountQuotaDTO, AccountTokenStat } from '../types';
import type { AccountVault, AccountVaultListResult } from './account-vault';
import type { GlobalAnalyticsEngine } from './analytics-engine';

export function toCompactAccountQuota(cap?: AccountQuotaCapacity): AccountQuotaDTO | undefined {
  if (!cap) return undefined;
  return {
    fiveHourTokens: cap.fiveHourTokens,
    sevenDayTokens: cap.sevenDayTokens,
    fiveHourCost: cap.fiveHourCost,
    sevenDayCost: cap.sevenDayCost,
    fiveHourUsed: cap.fiveHourUsed,
    sevenDayUsed: cap.sevenDayUsed,
    fiveHourUsedCost: cap.fiveHourUsedCost,
    sevenDayUsedCost: cap.sevenDayUsedCost,
    fiveHourFraction: cap.fiveHourFraction,
    weeklyFraction: cap.weeklyFraction,
    activeGroupId: cap.activeGroupId,
    status: cap.status,
    planName: cap.planName,
    ...(cap.planDetails?.userTierName || cap.userTier
      ? { userTierName: cap.planDetails?.userTierName || cap.userTier }
      : {})
  };
}

function isFractionDifferent(a?: number, b?: number): boolean {
  if (typeof a !== 'number' && typeof b !== 'number') return false;
  if (typeof a !== 'number' || typeof b !== 'number') return true;
  return Math.abs(a - b) > 1e-6;
}

export function enrichAccountsWithQuota(
  vaultResult: AccountVaultListResult,
  analyticsEngine: GlobalAnalyticsEngine,
  opts?: { forceOverview?: boolean }
): AccountVaultListResult {
  const quotaTracker = analyticsEngine.getQuotaTracker();
  let overview = analyticsEngine.getGlobalOverview(Boolean(opts?.forceOverview));
  const buildStatMap = (items: AccountTokenStat[] = []) => {
    const map = new Map<string, AccountTokenStat>();
    for (const stat of items) {
      if (stat.account) {
        map.set(stat.account.toLowerCase(), stat);
      }
    }
    return map;
  };
  let statMap = buildStatMap(overview.accountDistribution);

  if (!opts?.forceOverview) {
    let needsRefresh = false;
    for (const acc of vaultResult.accounts) {
      const liveSource = quotaTracker.resolveLiveSourceForAccount(acc.email);
      if (!liveSource) continue;
      const stat = statMap.get(acc.email.toLowerCase());
      if (!stat?.quotaCapacity) {
        needsRefresh = true;
        break;
      }
      const liveWin = quotaTracker.getActiveQuotaWindows(liveSource.modelId, liveSource.summary);
      if (
        isFractionDifferent(liveWin.frac5h, stat.quotaCapacity.fiveHourFraction) ||
        isFractionDifferent(liveWin.fracWeekly, stat.quotaCapacity.weeklyFraction)
      ) {
        needsRefresh = true;
        break;
      }
    }
    if (needsRefresh) {
      overview = analyticsEngine.getGlobalOverview(true);
      statMap = buildStatMap(overview.accountDistribution);
    }
  }

  const liveLsEmail = quotaTracker.getLatestUserStatus()?.userStatus?.email?.trim().toLowerCase() || null;
  const activeEmails = new Set<string>();
  if (liveLsEmail) activeEmails.add(liveLsEmail);
  if (vaultResult.appCurrentEmail) activeEmails.add(vaultResult.appCurrentEmail.toLowerCase());
  if (vaultResult.cliCurrentEmail) activeEmails.add(vaultResult.cliCurrentEmail.toLowerCase());
  if (vaultResult.currentEmail) activeEmails.add(vaultResult.currentEmail.toLowerCase());
  for (const email of quotaTracker.getAllLiveQuotaEmails()) {
    activeEmails.add(email);
  }

  const accounts = vaultResult.accounts.map((acc) => {
    const lower = acc.email.toLowerCase();
    const stat = statMap.get(lower);
    const liveSource = quotaTracker.resolveLiveSourceForAccount(acc.email);
    const isLiveAccount = Boolean(liveSource) || activeEmails.has(lower);
    const statHasLiveFraction =
      stat?.quotaCapacity &&
      (typeof stat.quotaCapacity.fiveHourFraction === 'number' ||
        typeof stat.quotaCapacity.weeklyFraction === 'number');
    const cap =
      stat?.quotaCapacity && (!liveSource || statHasLiveFraction)
        ? stat.quotaCapacity
        : quotaTracker.getAccountQuotaCapacity(
            acc.email,
            stat?.quotaCapacity?.fiveHourUsed ?? 0,
            stat?.quotaCapacity?.sevenDayUsed ?? 0,
            stat?.totalTokens ?? (liveSource ? 0 : undefined),
            stat?.cost ?? (liveSource ? 0 : undefined),
            stat?.quotaCapacity?.fiveHourUsedCost,
            stat?.quotaCapacity?.sevenDayUsedCost,
            isLiveAccount,
            liveSource?.modelId,
            liveSource || undefined
          );
    const quota = toCompactAccountQuota(cap);
    const resolvedPlanName = acc.planName || cap?.planName;
    const resolvedUserTierName =
      acc.userTierName || cap?.planDetails?.userTierName || cap?.userTier;
    const resolvedPlan = resolveAccountPlanPresentation({
      isPro: acc.isPro,
      planName: resolvedPlanName,
      userTierName: resolvedUserTierName,
      userTierId: cap?.planDetails?.userTierId,
      teamsTier: cap?.planDetails?.teamsTier
    });
    const resolvedIsPro =
      acc.isPro !== undefined
        ? acc.isPro
        : resolvedPlanName || resolvedUserTierName
          ? resolvedPlan.isPro
          : undefined;

    return {
      ...acc,
      ...(resolvedPlanName ? { planName: resolvedPlanName } : {}),
      ...(resolvedUserTierName ? { userTierName: resolvedUserTierName } : {}),
      ...(resolvedIsPro !== undefined ? { isPro: resolvedIsPro } : {}),
      ...(quota ? { quota } : {})
    };
  });

  return {
    ...vaultResult,
    accounts
  };
}

export async function syncAccountsWithFreshQuota(
  vault: AccountVault,
  analyticsEngine: GlobalAnalyticsEngine,
  opts?: { refreshQuota?: boolean }
): Promise<AccountVaultListResult> {
  let forceOverview = false;
  if (opts?.refreshQuota) {
    const quotaTracker = analyticsEngine.getQuotaTracker();
    const prevVer = quotaTracker.getQuotaSummaryVersion();
    await Promise.allSettled([
      quotaTracker.fetchQuotaSummary(),
      quotaTracker.fetchUserStatus()
    ]);
    forceOverview = quotaTracker.getQuotaSummaryVersion() !== prevVer;
  }

  const list = vault.listAccounts();
  return enrichAccountsWithQuota(list, analyticsEngine, { forceOverview });
}
