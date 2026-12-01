import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  AccountTracker,
  readAccountFromCliLogFile,
  readAccountFromStorageFile,
  resolveAntigravityAppStoragePath,
  UNTRACKED_HISTORICAL_ACCOUNT
} from '../src/server/account-tracker';
import { GlobalAnalyticsEngine } from '../src/server/analytics-engine';

describe('AccountTracker and Temporal Alignment', () => {
  let tempDir: string;
  let fakeAppStoragePath: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aura-account-test-'));
    fakeAppStoragePath = path.join(tempDir, 'app_storage.json');
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  });

  test('readAccountFromStorageFile extracts username cleanly', () => {
    expect(readAccountFromStorageFile('/non/existent/path')).toBeNull();

    fs.writeFileSync(fakeAppStoragePath, JSON.stringify({ otherKey: 123 }));
    expect(readAccountFromStorageFile(fakeAppStoragePath)).toBeNull();

    fs.writeFileSync(
      fakeAppStoragePath,
      JSON.stringify({ 'agy.onboarding.lastLoginUsername': '  user@example.com  ' })
    );
    expect(readAccountFromStorageFile(fakeAppStoragePath)).toBe('user@example.com');
  });

  test('initializes timeline with current account and persists', () => {
    fs.writeFileSync(
      fakeAppStoragePath,
      JSON.stringify({ 'agy.onboarding.lastLoginUsername': 'alice@company.com' })
    );

    const tracker = new AccountTracker({
      storageDir: tempDir,
      appStoragePath: fakeAppStoragePath
    });

    expect(tracker.getCurrentAccount()).toBe('alice@company.com');
    const timeline = tracker.getTimeline();
    expect(timeline.length).toBe(1);
    expect(timeline[0].account).toBe('alice@company.com');
    expect(timeline[0].end).toBeNull();

    const savedRaw = fs.readFileSync(path.join(tempDir, 'account_timeline.json'), 'utf8');
    const saved = JSON.parse(savedRaw);
    expect(saved.length).toBe(1);
    expect(saved[0].account).toBe('alice@company.com');

    tracker.close();
  });

  test('records account switches and closes previous intervals', () => {
    fs.writeFileSync(
      fakeAppStoragePath,
      JSON.stringify({ 'agy.onboarding.lastLoginUsername': 'alice@company.com' })
    );

    let switchedAccount: string | null = null;
    let prevSwitched: string | null = null;

    const tracker = new AccountTracker({
      storageDir: tempDir,
      appStoragePath: fakeAppStoragePath,
      onAccountSwitch: (acc, prev) => {
        switchedAccount = acc;
        prevSwitched = prev;
      }
    });

    const t1 = 1730000000;
    const t2 = 1730005000;

    tracker.recordAccountSwitch('alice@company.com', t1); // Same account, should no-op
    expect(tracker.getTimeline().length).toBe(1);

    tracker.recordAccountSwitch('bob@personal.org', t2);
    expect<string | null>(switchedAccount).toBe('bob@personal.org');
    expect<string | null>(prevSwitched).toBe('alice@company.com');

    const timeline = tracker.getTimeline();
    expect(timeline.length).toBe(2);
    expect(timeline[0].account).toBe('alice@company.com');
    expect(timeline[0].end).toBe(t2);
    expect(timeline[1].account).toBe('bob@personal.org');
    expect(timeline[1].start).toBe(t2);
    expect(timeline[1].end).toBeNull();

    tracker.close();
  });

  test('matchAccountForTimestamp correctly resolves temporal intervals', () => {
    const tracker = new AccountTracker({
      storageDir: tempDir,
      appStoragePath: fakeAppStoragePath
    });

    tracker.recordAccountSwitch('user-a@work.com', 1000);
    tracker.recordAccountSwitch('user-b@home.com', 2000);
    tracker.recordAccountSwitch('user-a@work.com', 3000);

    // Exact interval checks
    expect(tracker.matchAccountForTimestamp(1000)).toBe('user-a@work.com');
    expect(tracker.matchAccountForTimestamp(1500)).toBe('user-a@work.com');
    expect(tracker.matchAccountForTimestamp(2000)).toBe('user-b@home.com');
    expect(tracker.matchAccountForTimestamp(2999)).toBe('user-b@home.com');
    expect(tracker.matchAccountForTimestamp(3000)).toBe('user-a@work.com');
    expect(tracker.matchAccountForTimestamp(4000)).toBe('user-a@work.com');

    // Pre-tracking check: timestamps before first record strictly resolve to UNTRACKED_HISTORICAL_ACCOUNT
    expect(tracker.matchAccountForTimestamp(500)).toBe(UNTRACKED_HISTORICAL_ACCOUNT);

    tracker.close();
  });

  test('ignores stale app_storage.json overwrites when authoritative Keychain account disagrees', () => {
    fs.writeFileSync(
      fakeAppStoragePath,
      JSON.stringify({ 'agy.onboarding.lastLoginUsername': 'floricidiva@gmail.com' })
    );

    let authAccount = 'floricidiva@gmail.com';
    const switches: string[] = [];
    const tracker = new AccountTracker({
      storageDir: tempDir,
      appStoragePath: fakeAppStoragePath,
      resolveAuthoritativeAccount: () => authAccount,
      onAccountSwitch: (acc) => switches.push(acc)
    });

    expect(tracker.getCurrentAccount()).toBe('floricidiva@gmail.com');

    // Electron host overwrites app_storage.json back to an old official-login account
    fs.writeFileSync(
      fakeAppStoragePath,
      JSON.stringify({ 'agy.onboarding.lastLoginUsername': 'reisawaaoi@gmail.com' })
    );
    tracker.checkStorageChange();

    expect(tracker.getCurrentAccount()).toBe('floricidiva@gmail.com');
    expect(switches).toEqual([]);
    expect(tracker.getTimeline().length).toBe(1);

    // Real authoritative account change (e.g. CLI/external login) IS recorded
    authAccount = 'kosuzu@gmail.com';
    expect(tracker.reconcileActiveAccount()).toBe(true);
    expect(tracker.getCurrentAccount()).toBe('kosuzu@gmail.com');
    expect(switches).toEqual(['kosuzu@gmail.com']);

    tracker.close();
  });

  test('maintains isolated concurrent timelines for app and cli sources', () => {
    const fakeCliLogPath = path.join(tempDir, 'cli.log');
    fs.writeFileSync(
      fakeAppStoragePath,
      JSON.stringify({ 'agy.onboarding.lastLoginUsername': 'app-user@example.com' })
    );
    fs.writeFileSync(
      fakeCliLogPath,
      'I1126 13:12:02.098226 268 server_oauth.go:221] applyAuthResult: email=cli-user@example.com, authMethod=consumer\n'
    );

    expect(readAccountFromCliLogFile(fakeCliLogPath)).toBe('cli-user@example.com');

    const tracker = new AccountTracker({
      storageDir: tempDir,
      appStoragePath: fakeAppStoragePath,
      cliLogPath: fakeCliLogPath
    });

    expect(tracker.getCurrentAccount('app')).toBe('app-user@example.com');
    expect(tracker.getCurrentAccount('cli')).toBe('cli-user@example.com');
    expect(tracker.getActiveAccounts()).toEqual({
      app: 'app-user@example.com',
      cli: 'cli-user@example.com'
    });

    tracker.recordAccountSwitch('app-next@example.com', 1000, 'app');
    tracker.recordAccountSwitch('cli-next@example.com', 2000, 'cli');

    // Overlapping timestamps resolve independently per source
    expect(tracker.matchAccountForTimestamp(2500, 'app')).toBe('app-next@example.com');
    expect(tracker.matchAccountForTimestamp(2500, 'cli')).toBe('cli-next@example.com');

    // Persisted into separate timeline files without corrupting legacy account_timeline.json
    expect(fs.existsSync(path.join(tempDir, 'account_timeline.json'))).toBe(true);
    expect(fs.existsSync(path.join(tempDir, 'account_timeline.cli.json'))).toBe(true);

    tracker.close();
  });

  test('GlobalAnalyticsEngine preserves CLI sessions when App summaries DB syncs higher step_count without local App DB', () => {
    const appDir = path.join(tempDir, 'antigravity');
    const cliDir = path.join(tempDir, 'antigravity-cli');
    fs.mkdirSync(path.join(appDir, 'conversations'), { recursive: true });
    fs.mkdirSync(path.join(cliDir, 'conversations'), { recursive: true });

    fs.writeFileSync(
      fakeAppStoragePath,
      JSON.stringify({ 'agy.onboarding.lastLoginUsername': 'app-user@example.com' })
    );
    const cliLogPath = path.join(cliDir, 'cli.log');
    fs.writeFileSync(
      cliLogPath,
      'I1128 10:00:00.000000 100 server_oauth.go:221] applyAuthResult: email=cli-user@example.com, authMethod=consumer\n'
    );

    const tracker = new AccountTracker({
      storageDir: tempDir,
      appStoragePath: fakeAppStoragePath,
      cliLogPath
    });
    const nowSec = Math.floor(Date.now() / 1000);
    const stepTs = nowSec + 10;

    const convId = '11111111-2222-3333-4444-555555555555';
    const modifiedIso = new Date(stepTs * 1000).toISOString();

    const writeSummaryDb = (dir: string, stepCount: number) => {
      const db = new DatabaseSync(path.join(dir, 'conversation_summaries.db'));
      db.exec(`
        CREATE TABLE conversation_summaries (
          conversation_id TEXT PRIMARY KEY,
          title TEXT,
          step_count INTEGER,
          last_modified_time TEXT,
          project_id TEXT,
          agent_name TEXT,
          workspace_uris TEXT,
          status TEXT,
          parent_conversation_id TEXT,
          nesting_depth INTEGER
        );
      `);
      db.prepare(
        `INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(convId, 'CLI Session', stepCount, modifiedIso, 'proj', '', '[]', 'IDLE', '', 0);
      db.close();
    };

    // App synced a higher step_count summary, while the actual .db file only exists in CLI dir
    writeSummaryDb(appDir, 20);
    writeSummaryDb(cliDir, 10);

    const encodeVarint = (v: number): Buffer => {
      let n = BigInt(v);
      const out: number[] = [];
      while (n >= 0x80n) {
        out.push(Number((n & 0x7fn) | 0x80n));
        n >>= 7n;
      }
      out.push(Number(n));
      return Buffer.from(out);
    };
    const fieldVarint = (f: number, v: number) =>
      Buffer.concat([encodeVarint((f << 3) | 0), encodeVarint(v)]);
    const fieldBytes = (f: number, p: Buffer | string) => {
      const b = typeof p === 'string' ? Buffer.from(p, 'utf8') : p;
      return Buffer.concat([encodeVarint((f << 3) | 2), encodeVarint(b.length), b]);
    };

    const usage = Buffer.concat([fieldVarint(2, 1200), fieldVarint(3, 300), fieldVarint(5, 4500)]);
    const chat = Buffer.concat([
      fieldBytes(4, usage),
      fieldBytes(11, fieldVarint(1, 1)),
      fieldBytes(12, fieldVarint(1, 2)),
      fieldBytes(19, 'gemini-4-hydrogen'),
      fieldBytes(21, 'Gemini 4 Hydrogen (High)')
    ]);
    const genBlob = Buffer.concat([fieldBytes(1, chat), fieldBytes(2, encodeVarint(0))]);
    const metaBlob = fieldBytes(1, fieldVarint(1, stepTs));

    const convDb = new DatabaseSync(path.join(cliDir, 'conversations', `${convId}.db`));
    convDb.exec(`
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB, metadata BLOB);
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
    `);
    convDb.prepare('INSERT INTO steps VALUES (0, 15, ?, ?)').run(Buffer.alloc(0), metaBlob);
    convDb.prepare('INSERT INTO gen_metadata VALUES (0, ?)').run(genBlob);
    convDb.close();

    const engine = new GlobalAnalyticsEngine(appDir, tracker, undefined, { cliBaseDir: cliDir });
    const overview = engine.getGlobalOverview(true);

    expect(overview.totalConversations).toBe(1);
    expect(overview.totalTokens.total).toBe(6000);
    const cliEntry = overview.accountDistribution?.find((a) => a.account === 'cli-user@example.com');
    expect(cliEntry).toBeDefined();
    expect(cliEntry?.totalTokens).toBe(6000);
    expect(cliEntry?.conversationCount).toBe(1);
    expect(cliEntry?.activeClients).toEqual(['cli']);

    engine.dispose();
    tracker.close();
  });

  test('readAccountFromCliLogFile detects startup auth even when cli.log exceeds 256KB', () => {
    const cliLogPath = path.join(tempDir, 'cli.log');
    const fillerLine = 'I1201 12:00:00.000000 100 runner.go:1] noisy heartbeat log line padding\n';
    const filler = fillerLine.repeat(5000); // > 320 KB

    fs.writeFileSync(
      cliLogPath,
      'I1201 02:33:14.935382 302 server_oauth.go:221] applyAuthResult: email=sayakkaho@gmail.com, authMethod=consumer\n' +
        filler
    );
    expect(fs.statSync(cliLogPath).size).toBeGreaterThan(256 * 1024);
    expect(readAccountFromCliLogFile(cliLogPath)).toBe('sayakkaho@gmail.com');

    // A later re-auth in the middle overrides startup email
    fs.writeFileSync(
      cliLogPath,
      'I1201 02:33:14.935382 302 server_oauth.go:221] applyAuthResult: email=first@example.com, authMethod=consumer\n' +
        filler +
        'I1201 13:00:00.000000 302 server_oauth.go:226] OAuth: authenticated successfully as second@example.com\n' +
        filler
    );
    expect(readAccountFromCliLogFile(cliLogPath)).toBe('second@example.com');
  });

  test('reconcileActiveAccount ignores case-only email differences', () => {
    fs.writeFileSync(
      fakeAppStoragePath,
      JSON.stringify({ 'agy.onboarding.lastLoginUsername': 'alice@example.com' })
    );
    const tracker = new AccountTracker({
      storageDir: tempDir,
      appStoragePath: fakeAppStoragePath
    });

    expect(tracker.reconcileActiveAccount('Alice@Example.com', 'app')).toBe(false);
    expect(tracker.getTimeline('app').length).toBe(1);

    tracker.recordAccountSwitch('ALICE@example.com', undefined, 'app');
    expect(tracker.getTimeline('app').length).toBe(1);

    tracker.close();
  });
});
