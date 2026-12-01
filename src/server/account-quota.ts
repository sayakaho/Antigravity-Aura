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
    planName: cap.planName
  };
}

export function enrichAccountsWithQuota(
  vaultResult: AccountVaultListResult,
  analyticsEngine: GlobalAnalyticsEngine,
  opts?: { forceOverview?: boolean }
): AccountVaultListResult {
  const overview = analyticsEngine.getGlobalOverview(Boolean(opts?.forceOverview));
  const statMap = new Map<string, AccountTokenStat>();
  for (const stat of overview.accountDistribution || []) {
    if (stat.account) {
      statMap.set(stat.account.toLowerCase(), stat);
    }
  }

  const quotaTracker = analyticsEngine.getQuotaTracker();
  const liveLsEmail = quotaTracker.getLatestUserStatus()?.userStatus?.email?.trim().toLowerCase() || null;
  const targetActiveEmail =
    liveLsEmail ||
    vaultResult.appCurrentEmail?.toLowerCase() ||
    vaultResult.currentEmail?.toLowerCase() ||
    null;

  const accounts = vaultResult.accounts.map((acc) => {
    const lower = acc.email.toLowerCase();
    const stat = statMap.get(lower);
    const isLiveAccount = Boolean(targetActiveEmail && lower === targetActiveEmail);
    const cap =
      stat?.quotaCapacity ||
      quotaTracker.getAccountQuotaCapacity(
        acc.email,
        0,
        0,
        undefined,
        undefined,
        undefined,
        undefined,
        isLiveAccount
      );
    const quota = toCompactAccountQuota(cap);
    const resolvedPlanName = acc.planName || cap?.planName;
    const resolvedIsPro =
      acc.isPro !== undefined
        ? acc.isPro
        : resolvedPlanName
          ? /pro|ultra|teams_tier_pro/i.test(resolvedPlanName)
          : undefined;

    return {
      ...acc,
      ...(resolvedPlanName ? { planName: resolvedPlanName } : {}),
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
