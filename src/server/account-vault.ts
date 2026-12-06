import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveAccountPlanPresentation, sortAccountsForDisplay } from '../shared/account-display';
import { resolveAuraStorageDirs } from '../shared/storage-paths';
import type {
  AccountClientSource,
  AccountItemDTO,
  AccountSwitchTarget
} from '../types';
import {
  readAccountFromCliLogFile,
  readAccountFromStorageFile,
  resolveAntigravityAppStoragePath,
  resolveAntigravityCliLogPath
} from './account-tracker';

export const KEYCHAIN_ACCOUNT_BY_SOURCE: Record<AccountClientSource, string> = {
  app: 'antigravity',
  cli: 'antigrav_cli'
};

export interface SavedAccountProfile {
  email: string;
  displayName?: string;
  avatarUrl?: string;
  isPro?: boolean;
  planName?: string;
  userTierName?: string;
  savedAt: number;
  lastUsedAt: number;
  keychainPayload: string;
}

export interface AccountVaultData {
  version: 1;
  accounts: Record<string, SavedAccountProfile>;
}

export type AccountSummaryDTO = AccountItemDTO;

export interface AccountVaultListResult {
  currentEmail: string | null;
  appCurrentEmail: string | null;
  cliCurrentEmail: string | null;
  runtimeSource: AccountClientSource;
  switchingSupported?: boolean;
  accounts: AccountSummaryDTO[];
}

export interface AccountSwitchResult {
  success: boolean;
  email: string;
  target: AccountSwitchTarget;
  switchedTargets: AccountClientSource[];
  failedTargets?: Array<{ target: AccountClientSource; error: string }>;
}

export interface AccountVaultOptions {
  storageDir?: string;
  appStoragePath?: string;
  cliLogPath?: string;
  runtimeSource?: AccountClientSource;
  allowCliKeychainRead?: boolean;
  platform?: NodeJS.Platform;
  execKeychainCmd?: (args: string[]) => string;
}

export function deriveDisplayName(email: string): string {
  const prefix = email.split('@')[0] || email;
  return prefix
    .replace(/[._-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function parseKeychainPayload(raw: string): { email: string; payload: string; rawJson?: any } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let jsonStr = trimmed;
  if (trimmed.startsWith('go-keyring-base64:')) {
    const b64 = trimmed.slice('go-keyring-base64:'.length);
    try {
      jsonStr = Buffer.from(b64, 'base64').toString('utf8');
    } catch {
      return null;
    }
  }
  try {
    const parsed = JSON.parse(jsonStr);
    const email = parsed.id_token_email || parsed.email || parsed.token?.id_token_email;
    if (typeof email === 'string' && email.includes('@')) {
      return { email: email.trim(), payload: trimmed, rawJson: parsed };
    }
    return null;
  } catch {
    return null;
  }
}

export class AccountVault {
  private readonly storageDir: string;
  private readonly vaultPath: string;
  private readonly appStoragePath: string;
  private readonly cliLogPath: string;
  private readonly runtimeSource: AccountClientSource;
  private readonly allowCliKeychainRead: boolean;
  private readonly platform: NodeJS.Platform;
  private readonly switchingSupported: boolean;
  private readonly execKeychain: (args: string[]) => string;

  constructor(options?: AccountVaultOptions) {
    this.storageDir =
      options?.storageDir ||
      resolveAuraStorageDirs(process.platform, process.env, os.homedir(), path).configDir;
    this.vaultPath = path.join(this.storageDir, 'accounts_vault.json');
    this.appStoragePath = options?.appStoragePath || resolveAntigravityAppStoragePath();
    this.cliLogPath =
      options?.cliLogPath !== undefined
        ? options.cliLogPath
        : options?.appStoragePath || options?.execKeychainCmd
          ? ''
          : resolveAntigravityCliLogPath();
    this.runtimeSource = options?.runtimeSource || 'app';
    this.allowCliKeychainRead =
      options?.allowCliKeychainRead ??
      (process.env.AURA_DISABLE_CLI_KEYCHAIN_READ !== '1' &&
        process.env.AURA_ENABLE_CLI_KEYCHAIN_READ !== '0');
    this.platform = options?.platform ?? process.platform;
    this.switchingSupported = Boolean(options?.execKeychainCmd) || this.platform === 'darwin';

    this.execKeychain =
      options?.execKeychainCmd ||
      ((args: string[]) => {
        if (this.platform !== 'darwin') {
          throw new Error(`Account switching is only supported on macOS (current: ${this.platform})`);
        }
        return execFileSync('/usr/bin/security', args, {
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'ignore'],
          timeout: 2500
        });
      });
  }

  public isSwitchingSupported(): boolean {
    return this.switchingSupported;
  }

  private assertSwitchingSupported(): void {
    if (!this.switchingSupported) {
      throw new Error(`Account switching is only supported on macOS (current: ${this.platform}).`);
    }
  }

  public getVaultPath(): string {
    return this.vaultPath;
  }

  public getRuntimeSource(): AccountClientSource {
    return this.runtimeSource;
  }

  public loadCalibratedPlans(): Record<
    string,
    { isPro: boolean; planName: string; userTierName?: string }
  > {
    const plans: Record<string, { isPro: boolean; planName: string; userTierName?: string }> = {};
    const candidatePaths = [
      path.join(this.storageDir, 'quota_calibration.json'),
      path.join(path.dirname(this.storageDir), 'quota_calibration.json')
    ];

    for (const p of candidatePaths) {
      try {
        if (fs.existsSync(p)) {
          const raw = fs.readFileSync(p, 'utf8');
          const data = JSON.parse(raw);
          if (data && typeof data === 'object') {
            for (const [email, info] of Object.entries(data)) {
              const rec = info as any;
              const details = rec?.planDetails;
              const userTierName =
                typeof details?.userTierName === 'string' && details.userTierName.trim()
                  ? details.userTierName.trim()
                  : typeof rec?.userTier === 'string' && rec.userTier.trim()
                    ? rec.userTier.trim()
                    : undefined;
              const rawPlanName =
                typeof details?.planName === 'string' && details.planName.trim()
                  ? details.planName.trim()
                  : undefined;
              const resolved = resolveAccountPlanPresentation({
                planName: rawPlanName,
                userTierName,
                userTierId: details?.userTierId,
                teamsTier: details?.teamsTier
              });
              if (resolved.isPro || userTierName || rawPlanName) {
                plans[email.toLowerCase()] = {
                  isPro: resolved.isPro,
                  planName: rawPlanName || (resolved.isPro ? 'Pro' : 'Free'),
                  ...(userTierName ? { userTierName } : {})
                };
              }
            }
          }
        }
      } catch {}
    }
    return plans;
  }

  private loadVault(): AccountVaultData {
    try {
      if (fs.existsSync(this.vaultPath)) {
        const raw = fs.readFileSync(this.vaultPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.accounts === 'object') {
          return parsed as AccountVaultData;
        }
      }
    } catch (err) {
      console.warn('[AccountVault] Failed to parse accounts_vault.json, starting fresh:', err);
    }
    return { version: 1, accounts: {} };
  }

  private writeFileAtomic(filePath: string, content: string, mode?: number): void {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
    try {
      fs.writeFileSync(
        tmpPath,
        content,
        mode !== undefined ? { encoding: 'utf8', mode } : { encoding: 'utf8' }
      );
      fs.renameSync(tmpPath, filePath);
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {}
      throw err;
    }
  }

  private saveVault(data: AccountVaultData): void {
    try {
      this.writeFileAtomic(this.vaultPath, JSON.stringify(data, null, 2), 0o600);
    } catch (err) {
      console.error('[AccountVault] Failed to save accounts_vault.json:', err);
      throw err;
    }
  }

  private readKeychainSlot(keychainAccount: string): { email: string; payload: string } | null {
    try {
      const output = this.execKeychain([
        'find-generic-password',
        '-s',
        'gemini',
        '-a',
        keychainAccount,
        '-w'
      ]);
      return parseKeychainPayload(output);
    } catch {
      return null;
    }
  }

  private writeKeychainSlot(keychainAccount: string, payload: string): void {
    this.execKeychain([
      'add-generic-password',
      '-U',
      '-s',
      'gemini',
      '-a',
      keychainAccount,
      '-w',
      payload
    ]);
  }

  private findSavedAccountKey(vault: AccountVaultData, email: string): string | null {
    if (vault.accounts[email]) return email;
    const lower = email.toLowerCase();
    for (const key of Object.keys(vault.accounts)) {
      if (key.toLowerCase() === lower) return key;
    }
    return null;
  }

  /**
   * Reads the active credential for the given client source ('app' or 'cli').
   * For CLI, avoids blocking on macOS Keychain ACL by preferring cli.log unless explicitly enabled.
   */
  public getCurrentKeychainAccount(
    source: AccountClientSource = this.runtimeSource
  ): { email: string; payload: string } | null {
    if (source === 'cli') {
      if (this.switchingSupported && this.allowCliKeychainRead) {
        const cliKeychain = this.readKeychainSlot(KEYCHAIN_ACCOUNT_BY_SOURCE.cli);
        if (cliKeychain) return cliKeychain;
      }
      const cliLogEmail = readAccountFromCliLogFile(this.cliLogPath);
      if (cliLogEmail) {
        return { email: cliLogEmail, payload: '' };
      }
      return null;
    }

    if (this.switchingSupported) {
      const appKeychain = this.readKeychainSlot(KEYCHAIN_ACCOUNT_BY_SOURCE.app);
      if (appKeychain) return appKeychain;
    }

    const appUsername = readAccountFromStorageFile(this.appStoragePath);
    if (appUsername) {
      return { email: appUsername, payload: '' };
    }
    return null;
  }

  public getActiveAccountEmail(source: AccountClientSource = this.runtimeSource): string | null {
    return this.getCurrentKeychainAccount(source)?.email ?? null;
  }

  private captureCredentialIntoVault(
    vault: AccountVaultData,
    cred: { email: string; payload: string } | null,
    now: number
  ): boolean {
    if (!cred || !cred.email || !cred.payload) return false;
    const key = this.findSavedAccountKey(vault, cred.email) || cred.email;
    const existing = vault.accounts[key];
    if (!existing || existing.keychainPayload !== cred.payload) {
      vault.accounts[key] = {
        email: cred.email,
        displayName: existing?.displayName || deriveDisplayName(cred.email),
        avatarUrl: existing?.avatarUrl,
        isPro: existing?.isPro,
        planName: existing?.planName,
        userTierName: existing?.userTierName,
        savedAt: existing ? existing.savedAt : now,
        lastUsedAt: now,
        keychainPayload: cred.payload
      };
      return true;
    }
    return false;
  }

  /**
   * Saves or captures the current Keychain account into the persistent vault.
   */
  public saveCurrentAccount(source: AccountClientSource = this.runtimeSource): {
    success: boolean;
    email: string;
  } {
    this.assertSwitchingSupported();
    const current = this.getCurrentKeychainAccount(source);
    if (!current || !current.email || !current.payload) {
      throw new Error(`No active Antigravity credentials found in ${source} Keychain to save.`);
    }

    const vault = this.loadVault();
    const now = Math.floor(Date.now() / 1000);
    const key = this.findSavedAccountKey(vault, current.email) || current.email;
    const existing = vault.accounts[key];

    vault.accounts[key] = {
      email: current.email,
      displayName: existing?.displayName || deriveDisplayName(current.email),
      avatarUrl: existing?.avatarUrl,
      isPro: existing?.isPro,
      planName: existing?.planName,
      userTierName: existing?.userTierName,
      savedAt: existing ? existing.savedAt : now,
      lastUsedAt: now,
      keychainPayload: current.payload
    };

    this.saveVault(vault);
    return { success: true, email: current.email };
  }

  /**
   * Returns saved account profiles enriched with dual-client active state (App & CLI).
   */
  public listAccounts(): AccountVaultListResult {
    const appCurrent = this.getCurrentKeychainAccount('app');
    const cliCurrent = this.getCurrentKeychainAccount('cli');
    const appCurrentEmail = appCurrent?.email || readAccountFromStorageFile(this.appStoragePath) || null;
    const cliCurrentEmail = cliCurrent?.email || readAccountFromCliLogFile(this.cliLogPath) || null;
    const currentEmail =
      this.runtimeSource === 'cli'
        ? cliCurrentEmail || appCurrentEmail
        : appCurrentEmail;

    const vault = this.loadVault();
    const now = Math.floor(Date.now() / 1000);
    const calibratedPlans = this.loadCalibratedPlans();
    let vaultMutated = false;

    if (this.captureCredentialIntoVault(vault, appCurrent, now)) {
      vaultMutated = true;
    }
    if (this.captureCredentialIntoVault(vault, cliCurrent, now)) {
      vaultMutated = true;
    }

    for (const [email, acc] of Object.entries(vault.accounts)) {
      const cal = calibratedPlans[email.toLowerCase()];
      if (cal) {
        if (acc.isPro === undefined || acc.isPro !== cal.isPro) {
          acc.isPro = cal.isPro;
          vaultMutated = true;
        }
        if (!acc.planName || (cal.isPro && acc.planName.toLowerCase() === 'free')) {
          acc.planName = cal.planName;
          vaultMutated = true;
        }
        if (cal.userTierName && acc.userTierName !== cal.userTierName) {
          acc.userTierName = cal.userTierName;
          vaultMutated = true;
        }
      }
    }

    if (vaultMutated) {
      try {
        this.saveVault(vault);
      } catch {}
    }

    const resolveActiveClients = (email: string): AccountClientSource[] => {
      const lower = email.toLowerCase();
      const clients: AccountClientSource[] = [];
      if (appCurrentEmail && appCurrentEmail.toLowerCase() === lower) clients.push('app');
      if (cliCurrentEmail && cliCurrentEmail.toLowerCase() === lower) clients.push('cli');
      return clients;
    };

    const accounts: AccountSummaryDTO[] = Object.values(vault.accounts).map((acc) => {
      const activeClients = resolveActiveClients(acc.email);
      return {
        email: acc.email,
        displayName: acc.displayName || deriveDisplayName(acc.email),
        avatarUrl: acc.avatarUrl,
        isPro: acc.isPro,
        planName: acc.planName,
        ...(acc.userTierName ? { userTierName: acc.userTierName } : {}),
        savedAt: acc.savedAt,
        lastUsedAt: acc.lastUsedAt,
        isCurrent: Boolean(currentEmail && acc.email.toLowerCase() === currentEmail.toLowerCase()),
        activeClients,
        hasCredential: Boolean(acc.keychainPayload)
      };
    });

    // Surface active App/CLI accounts that do not yet have a stored payload in vault as read-only entries
    for (const activeEmail of [appCurrentEmail, cliCurrentEmail]) {
      if (
        activeEmail &&
        !accounts.some((a) => a.email.toLowerCase() === activeEmail.toLowerCase())
      ) {
        const cal = calibratedPlans[activeEmail.toLowerCase()];
        accounts.push({
          email: activeEmail,
          displayName: deriveDisplayName(activeEmail),
          isPro: cal?.isPro,
          planName: cal?.planName,
          ...(cal?.userTierName ? { userTierName: cal.userTierName } : {}),
          savedAt: now,
          lastUsedAt: now,
          isCurrent: Boolean(
            currentEmail && activeEmail.toLowerCase() === currentEmail.toLowerCase()
          ),
          activeClients: resolveActiveClients(activeEmail),
          hasCredential: false
        });
      }
    }

    const sortedAccounts = sortAccountsForDisplay(accounts, appCurrentEmail, cliCurrentEmail);

    return {
      currentEmail,
      appCurrentEmail,
      cliCurrentEmail,
      runtimeSource: this.runtimeSource,
      switchingSupported: this.switchingSupported,
      accounts: sortedAccounts
    };
  }

  public syncProfile(profile: {
    email: string;
    displayName?: string;
    avatarUrl?: string;
    isPro?: boolean;
    planName?: string;
    userTierName?: string;
  }): boolean {
    if (!profile.email) return false;
    const trimmed = profile.email.trim();
    const vault = this.loadVault();
    let key = this.findSavedAccountKey(vault, trimmed);

    if (!key && this.switchingSupported) {
      try {
        this.saveCurrentAccount('app');
      } catch {}
      const reloaded = this.loadVault();
      key = this.findSavedAccountKey(reloaded, trimmed);
      if (key) {
        vault.accounts[key] = reloaded.accounts[key];
      }
    }

    const target = key ? vault.accounts[key] : undefined;
    if (target) {
      let changed = false;
      if (profile.displayName && profile.displayName !== target.displayName) {
        target.displayName = profile.displayName;
        changed = true;
      }
      if (profile.avatarUrl && profile.avatarUrl !== target.avatarUrl) {
        target.avatarUrl = profile.avatarUrl;
        changed = true;
      }
      if (profile.isPro !== undefined && profile.isPro !== target.isPro) {
        target.isPro = profile.isPro;
        changed = true;
      }
      if (profile.planName && profile.planName !== target.planName) {
        target.planName = profile.planName;
        changed = true;
      }
      if (profile.userTierName && profile.userTierName !== target.userTierName) {
        target.userTierName = profile.userTierName;
        changed = true;
      }
      if (changed) {
        this.saveVault(vault);
        return true;
      }
    }
    return false;
  }

  private switchSingleTarget(
    source: AccountClientSource,
    email: string,
    payload: string
  ): void {
    const keychainAccount = KEYCHAIN_ACCOUNT_BY_SOURCE[source];
    this.writeKeychainSlot(keychainAccount, payload);

    if (source === 'app') {
      try {
        if (fs.existsSync(this.appStoragePath)) {
          const raw = fs.readFileSync(this.appStoragePath, 'utf8');
          const data = JSON.parse(raw);
          data['agy.onboarding.lastLoginUsername'] = email;
          this.writeFileAtomic(this.appStoragePath, JSON.stringify(data, null, 2));
        }
      } catch (err) {
        console.warn('[AccountVault] Failed to update app_storage.json (non-fatal):', err);
      }
    }
  }

  /**
   * Switches system Keychain credentials for the target client scope ('app', 'cli', or 'both').
   */
  public switchAccount(
    targetEmail: string,
    target: AccountSwitchTarget = this.runtimeSource
  ): AccountSwitchResult {
    this.assertSwitchingSupported();
    const trimmed = targetEmail.trim();
    if (!trimmed) {
      throw new Error('Target email must not be empty.');
    }

    const vault = this.loadVault();
    const key = this.findSavedAccountKey(vault, trimmed);
    const accountProfile = key ? vault.accounts[key] : undefined;
    if (!accountProfile || !accountProfile.keychainPayload) {
      throw new Error(
        `Account "${trimmed}" does not have saved credentials in vault. Please log in via Antigravity App first.`
      );
    }

    const now = Math.floor(Date.now() / 1000);
    const requestedTargets: AccountClientSource[] =
      target === 'both' ? ['app', 'cli'] : [target];

    // Snapshot any refreshed Keychain payload on the outgoing account before overwriting.
    for (const src of requestedTargets) {
      if (src === 'cli' && !this.allowCliKeychainRead) continue;
      const currentCred = this.readKeychainSlot(KEYCHAIN_ACCOUNT_BY_SOURCE[src]);
      if (currentCred) {
        this.captureCredentialIntoVault(vault, currentCred, now);
      }
    }
    const targetProfile = (key && vault.accounts[key]) || accountProfile;

    const switchedTargets: AccountClientSource[] = [];
    const failedTargets: Array<{ target: AccountClientSource; error: string }> = [];

    for (const src of requestedTargets) {
      try {
        this.switchSingleTarget(src, targetProfile.email, targetProfile.keychainPayload);
        switchedTargets.push(src);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (target !== 'both') {
          throw new Error(`Failed to write ${src} credentials to Keychain: ${msg}`);
        }
        failedTargets.push({ target: src, error: msg });
      }
    }

    if (switchedTargets.length === 0) {
      const summary = failedTargets.map((f) => `${f.target}: ${f.error}`).join('; ');
      throw new Error(`Failed to switch credentials for "${trimmed}" (${summary})`);
    }

    targetProfile.lastUsedAt = now;
    this.saveVault(vault);

    return {
      success: true,
      email: targetProfile.email,
      target,
      switchedTargets,
      ...(failedTargets.length > 0 ? { failedTargets } : {})
    };
  }

  public deleteAccount(email: string): { success: boolean; email: string } {
    this.assertSwitchingSupported();
    const trimmed = email.trim();
    const vault = this.loadVault();
    const key = this.findSavedAccountKey(vault, trimmed);
    if (key && vault.accounts[key]) {
      delete vault.accounts[key];
      this.saveVault(vault);
    }
    return { success: true, email: trimmed };
  }
}
