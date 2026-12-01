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
            undefined,
            undefined,
            stat?.quotaCapacity?.fiveHourUsedCost,
            stat?.quotaCapacity?.sevenDayUsedCost,
            isLiveAccount,
            undefined,
            liveSource || undefined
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
