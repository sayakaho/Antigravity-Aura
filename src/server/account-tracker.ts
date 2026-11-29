import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AccountClientSource, AccountTimelineEntry } from '../types';

export const UNTRACKED_HISTORICAL_ACCOUNT = 'Untracked (Historical)';

const ALL_CLIENT_SOURCES: AccountClientSource[] = ['app', 'cli'];

export function isUntrackedAccount(account: string): boolean {
  const normalized = (account || '').trim().toLowerCase();
  return normalized === 'untracked' || normalized.startsWith('untracked');
}

export function resolveAntigravityAppStoragePath(): string {
  if (
    process.env.ANTIGRAVITY_APP_STORAGE_PATH &&
    fs.existsSync(process.env.ANTIGRAVITY_APP_STORAGE_PATH)
  ) {
    return process.env.ANTIGRAVITY_APP_STORAGE_PATH;
  }
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'Antigravity', 'app_storage.json');
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return path.join(appData, 'Antigravity', 'app_storage.json');
  }
  const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  return path.join(xdgConfig, 'Antigravity', 'app_storage.json');
}

export function resolveAntigravityCliLogPath(): string {
  if (process.env.ANTIGRAVITY_CLI_LOG_PATH) {
    return process.env.ANTIGRAVITY_CLI_LOG_PATH;
  }
  const cliDataDir =
    process.env.ANTIGRAVITY_CLI_DATA_DIR || path.join(os.homedir(), '.gemini', 'antigravity-cli');
  return path.join(cliDataDir, 'cli.log');
}

export function readAccountFromStorageFile(storagePath: string): string | null {
  try {
    if (!fs.existsSync(storagePath)) return null;
    const raw = fs.readFileSync(storagePath, 'utf8');
    const data = JSON.parse(raw);
    const username = data?.['agy.onboarding.lastLoginUsername'];
    if (typeof username === 'string' && username.trim().length > 0) {
      return username.trim();
    }
    return null;
  } catch {
    return null;
  }
}

function readTailUtf8(filePath: string, maxBytes = 256 * 1024): string {
  const st = fs.statSync(filePath);
  if (st.size <= maxBytes) {
    return fs.readFileSync(filePath, 'utf8');
  }
  const fd = fs.openSync(filePath, 'r');
  try {
    const start = Math.max(0, st.size - maxBytes);
    const len = st.size - start;
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, start);
    return buf.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Extracts the latest authenticated email from agy CLI log without touching
 * Keychain ACL-protected entries (e.g. antigravity-acp).
 */
export function readAccountFromCliLogFile(logPath: string): string | null {
  try {
    if (!logPath || !fs.existsSync(logPath)) return null;
    const text = readTailUtf8(logPath);
    const authRegex =
      /(?:applyAuthResult:\s*email=|OAuth:\s*authenticated successfully as\s+)([^\s,;]+)/g;
    let lastEmail: string | null = null;
    let match: RegExpExecArray | null;
    while ((match = authRegex.exec(text)) !== null) {
      const candidate = match[1]?.trim();
      if (candidate && candidate.includes('@')) {
        lastEmail = candidate;
      }
    }
    return lastEmail;
  } catch {
    return null;
  }
}

export interface AccountTrackerOptions {
  storageDir?: string;
  appStoragePath?: string;
  cliLogPath?: string;
  defaultSource?: AccountClientSource;
  resolveAuthoritativeAccount?: (source?: AccountClientSource) => string | null;
  onAccountSwitch?: (
    account: string,
    prevAccount: string | null,
    source: AccountClientSource
  ) => void;
}

export class AccountTracker {
  private readonly storageDir: string;
  private readonly appStoragePath: string;
  private readonly cliLogPath: string;
  private readonly defaultSource: AccountClientSource;
  private readonly resolveAuthoritativeAccount?: (source?: AccountClientSource) => string | null;
  private readonly onAccountSwitch?: (
    account: string,
    prevAccount: string | null,
    source: AccountClientSource
  ) => void;

  private readonly timelinePaths: Record<AccountClientSource, string>;
  private readonly timelines: Record<AccountClientSource, AccountTimelineEntry[]> = {
    app: [],
    cli: []
  };
  private readonly currentAccounts: Record<AccountClientSource, string | null> = {
    app: null,
    cli: null
  };
  private readonly watchers: fs.FSWatcher[] = [];
  private readonly debounceTimers: Partial<Record<AccountClientSource, ReturnType<typeof setTimeout>>> =
    {};

  constructor(options?: AccountTrackerOptions) {
    this.storageDir = options?.storageDir || path.join(os.homedir(), '.gemini', 'antigravity');
    this.appStoragePath = options?.appStoragePath || resolveAntigravityAppStoragePath();
    this.cliLogPath =
      options?.cliLogPath !== undefined
        ? options.cliLogPath
        : options?.appStoragePath || options?.resolveAuthoritativeAccount
          ? ''
          : resolveAntigravityCliLogPath();
    this.defaultSource = options?.defaultSource || 'app';
    this.resolveAuthoritativeAccount = options?.resolveAuthoritativeAccount;
    this.onAccountSwitch = options?.onAccountSwitch;

    this.timelinePaths = {
      app: path.join(this.storageDir, 'account_timeline.json'),
      cli: path.join(this.storageDir, 'account_timeline.cli.json')
    };

    this.init();
  }

  private resolveDetectedAccount(source: AccountClientSource): string | null {
    if (this.resolveAuthoritativeAccount) {
      try {
        const auth = this.resolveAuthoritativeAccount(source)?.trim();
        if (auth) return auth;
      } catch {}
    }
    if (source === 'cli') {
      return readAccountFromCliLogFile(this.cliLogPath);
    }
    return readAccountFromStorageFile(this.appStoragePath);
  }

  private init(): void {
    for (const source of ALL_CLIENT_SOURCES) {
      this.loadTimeline(source);
      const active = this.resolveDetectedAccount(source);
      if (active) {
        this.currentAccounts[source] = active;
        this.ensureCurrentAccountInTimeline(active, Math.floor(Date.now() / 1000), source);
      }
    }
    this.startWatching();
  }

  public getCurrentAccount(source: AccountClientSource = this.defaultSource): string | null {
    return this.currentAccounts[source];
  }

  public getActiveAccounts(): Partial<Record<AccountClientSource, string>> {
    const res: Partial<Record<AccountClientSource, string>> = {};
    for (const source of ALL_CLIENT_SOURCES) {
      const acc = this.currentAccounts[source];
      if (acc) res[source] = acc;
    }
    return res;
  }

  public getTimeline(source: AccountClientSource = this.defaultSource): AccountTimelineEntry[] {
    return [...this.timelines[source]];
  }

  public getTimelines(): Record<AccountClientSource, AccountTimelineEntry[]> {
    return {
      app: [...this.timelines.app],
      cli: [...this.timelines.cli]
    };
  }

  public getStorageDir(): string {
    return this.storageDir;
  }

  private loadTimeline(source: AccountClientSource): void {
    const filePath = this.timelinePaths[source];
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          this.timelines[source] = parsed.filter(
            (item): item is AccountTimelineEntry =>
              typeof item === 'object' &&
              item !== null &&
              typeof item.account === 'string' &&
              typeof item.start === 'number'
          );
        }
      }
    } catch (err) {
      console.warn(`[AccountTracker] Failed to load ${source} timeline, starting fresh:`, err);
      this.timelines[source] = [];
    }
  }

  private saveTimeline(source: AccountClientSource): void {
    try {
      if (!fs.existsSync(this.storageDir)) {
        fs.mkdirSync(this.storageDir, { recursive: true });
      }
      fs.writeFileSync(
        this.timelinePaths[source],
        JSON.stringify(this.timelines[source], null, 2),
        'utf8'
      );
    } catch (err) {
      console.error(`[AccountTracker] Failed to save ${source} account timeline:`, err);
    }
  }

  public recordAccountSwitch(
    newAccount: string,
    timestampSec = Math.floor(Date.now() / 1000),
    source: AccountClientSource = this.defaultSource
  ): void {
    const trimmed = newAccount.trim();
    if (!trimmed) return;

    const timeline = this.timelines[source];
    const prevAccount = this.currentAccounts[source];
    if (
      prevAccount === trimmed &&
      timeline.length > 0 &&
      timeline[timeline.length - 1].end === null
    ) {
      return;
    }

    const lastEntry = timeline.length > 0 ? timeline[timeline.length - 1] : null;
    if (lastEntry && lastEntry.end === null) {
      if (lastEntry.start > timestampSec) {
        lastEntry.start = timestampSec;
      }
      lastEntry.end = timestampSec;
    }

    timeline.push({
      account: trimmed,
      start: timestampSec,
      end: null,
      ...(source !== 'app' ? { source } : {})
    });
    this.currentAccounts[source] = trimmed;
    this.saveTimeline(source);

    if (this.onAccountSwitch) {
      try {
        this.onAccountSwitch(trimmed, prevAccount, source);
      } catch (err) {
        console.error('[AccountTracker] onAccountSwitch callback error:', err);
      }
    }
  }

  private ensureCurrentAccountInTimeline(
    account: string,
    nowSec = Math.floor(Date.now() / 1000),
    source: AccountClientSource = this.defaultSource
  ): void {
    const timeline = this.timelines[source];
    if (timeline.length === 0) {
      timeline.push({
        account,
        start: nowSec,
        end: null,
        ...(source !== 'app' ? { source } : {})
      });
      this.saveTimeline(source);
      return;
    }

    const last = timeline[timeline.length - 1];
    if (last.end === null) {
      if (last.account !== account) {
        last.end = Math.max(last.start, nowSec);
        timeline.push({
          account,
          start: nowSec,
          end: null,
          ...(source !== 'app' ? { source } : {})
        });
        this.saveTimeline(source);
      }
    } else {
      timeline.push({
        account,
        start: nowSec,
        end: null,
        ...(source !== 'app' ? { source } : {})
      });
      this.saveTimeline(source);
    }
  }

  public matchAccountForTimestamp(
    timestampSec: number,
    source: AccountClientSource = this.defaultSource
  ): string {
    const timeline = this.timelines[source];
    if (timeline.length === 0) {
      return UNTRACKED_HISTORICAL_ACCOUNT;
    }

    for (const entry of timeline) {
      if (timestampSec >= entry.start && (entry.end === null || timestampSec < entry.end)) {
        return entry.account;
      }
    }

    if (timestampSec < timeline[0].start) {
      return UNTRACKED_HISTORICAL_ACCOUNT;
    }

    const lastEntry = timeline[timeline.length - 1];
    if (lastEntry.end === null) {
      return lastEntry.account;
    }
    return this.currentAccounts[source] || UNTRACKED_HISTORICAL_ACCOUNT;
  }

  private startWatching(): void {
    const appDir = path.dirname(this.appStoragePath);
    try {
      if (fs.existsSync(appDir)) {
        this.watchers.push(
          fs.watch(appDir, { persistent: false }, (_event, filename) => {
            if (!filename || filename.includes('app_storage')) {
              this.scheduleCheck('app');
            }
          })
        );
      }
    } catch (err) {
      console.warn('[AccountTracker] Failed to establish file watcher for app_storage:', err);
    }

    if (this.cliLogPath) {
      const cliDir = path.dirname(this.cliLogPath);
      const cliLogName = path.basename(this.cliLogPath);
      try {
        if (fs.existsSync(cliDir)) {
          this.watchers.push(
            fs.watch(cliDir, { persistent: false }, (_event, filename) => {
              if (!filename || filename === cliLogName || filename.startsWith('cli')) {
                this.scheduleCheck('cli');
              }
            })
          );
        }
        const cliSubLogDir = path.join(cliDir, 'log');
        if (fs.existsSync(cliSubLogDir)) {
          this.watchers.push(
            fs.watch(cliSubLogDir, { persistent: false }, (_event, filename) => {
              if (!filename || filename.startsWith('cli-')) {
                this.scheduleCheck('cli');
              }
            })
          );
        }
      } catch (err) {
        console.warn('[AccountTracker] Failed to establish file watcher for cli.log:', err);
      }
    }
  }

  private scheduleCheck(source: AccountClientSource): void {
    const existing = this.debounceTimers[source];
    if (existing) clearTimeout(existing);
    this.debounceTimers[source] = setTimeout(() => {
      delete this.debounceTimers[source];
      this.checkStorageChange(source);
    }, 400);
  }

  public reconcileActiveAccount(
    authoritativeEmail?: string | null,
    source: AccountClientSource = this.defaultSource
  ): boolean {
    const resolved =
      authoritativeEmail !== undefined
        ? authoritativeEmail?.trim() || null
        : this.resolveDetectedAccount(source);
    if (!resolved || resolved === this.currentAccounts[source]) {
      return false;
    }
    this.recordAccountSwitch(resolved, Math.floor(Date.now() / 1000), source);
    return true;
  }

  public checkStorageChange(source: AccountClientSource = this.defaultSource): void {
    if (source === 'cli') {
      const cliAccount = this.resolveDetectedAccount('cli');
      if (cliAccount && cliAccount !== this.currentAccounts.cli) {
        this.recordAccountSwitch(cliAccount, Math.floor(Date.now() / 1000), 'cli');
      }
      return;
    }

    const storageAccount = readAccountFromStorageFile(this.appStoragePath);
    if (this.resolveAuthoritativeAccount) {
      let authAccount: string | null = null;
      try {
        authAccount = this.resolveAuthoritativeAccount('app')?.trim() || null;
      } catch {}
      if (authAccount) {
        if (authAccount !== this.currentAccounts.app) {
          this.recordAccountSwitch(authAccount, Math.floor(Date.now() / 1000), 'app');
        }
        return;
      }
    }
    if (storageAccount && storageAccount !== this.currentAccounts.app) {
      this.recordAccountSwitch(storageAccount, Math.floor(Date.now() / 1000), 'app');
    }
  }

  public close(): void {
    for (const source of ALL_CLIENT_SOURCES) {
      const timer = this.debounceTimers[source];
      if (timer) {
        clearTimeout(timer);
        delete this.debounceTimers[source];
      }
    }
    while (this.watchers.length > 0) {
      const w = this.watchers.pop();
      if (w) {
        try {
          w.close();
        } catch {}
      }
    }
  }
}
