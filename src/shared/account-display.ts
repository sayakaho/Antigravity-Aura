import type { AccountClientSource } from '../types';

export interface SortableAccountLike {
  email: string;
  savedAt: number;
  activeClients?: AccountClientSource[];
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
