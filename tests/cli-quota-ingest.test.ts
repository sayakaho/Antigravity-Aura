import { afterEach, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

function runNodeScriptWithStdin(
  args: string[],
  stdinText: string
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn('node', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => {
      stdout += String(c);
    });
    child.stderr.on('data', (c) => {
      stderr += String(c);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ stdout, stderr, code: code ?? 0 });
    });
    child.stdin.end(stdinText);
  });
}
import {
  ensureCliStatuslineBridge,
  sanitizeCoreServerEnv
} from '../src/server/cli-bridge';
import {
  normalizeIngestedQuotaPayload,
  QuotaTracker
} from '../src/server/quota-tracker';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('CLI Quota Ingest & Bridge', () => {
  test('normalizeIngestedQuotaPayload converts real CLI statusLine quota payload cleanly', () => {
    const now = 1796116249000;
    const normalized = normalizeIngestedQuotaPayload({
      source: 'cli',
      email: 'reisawaaoi@gmail.com',
      planTier: 'Google AI Pro',
      modelId: 'Gemini 4 Hydrogen (High)',
      timestamp: now,
      quota: {
        'gemini-5h': {
          remaining_fraction: 0.4619676,
          reset_time: '2026-12-01T11:32:38Z',
          reset_in_seconds: 8987
        },
        'gemini-weekly': {
          remaining_fraction: 0.86549187,
          reset_in_seconds: 595787
        },
        'disabled-bucket': {
          remaining_fraction: 0.1,
          disabled: true
        }
      }
    });

    expect(normalized).not.toBeNull();
    expect(normalized!.source).toBe('cli');
    expect(normalized!.email).toBe('reisawaaoi@gmail.com');
    const group = normalized!.quotaSummary.response?.groups?.[0];
    expect(group?.displayName).toBe('Gemini Models');
    expect(group?.buckets?.length).toBe(2);
    expect(group?.buckets?.[0]).toMatchObject({
      window: '5h',
      remainingFraction: 0.4619676,
      resetTime: '2026-12-01T11:32:38Z'
    });
    expect(group?.buckets?.[1]?.window).toBe('weekly');
    expect(group?.buckets?.[1]?.remainingFraction).toBeCloseTo(0.86549187, 6);
    expect(group?.buckets?.[1]?.resetTime).toBe(new Date(now + 595787 * 1000).toISOString());
    expect(normalized!.userStatus?.userStatus?.planStatus?.planInfo?.planName).toBe('Pro');
  });

  test('QuotaTracker calibrates app and cli accounts independently without cross-contamination', () => {
    const storageDir = makeTempDir('aura-qt-multi-');
    const tracker = new QuotaTracker({ storageDir, disableLocalLsFetch: true });

    const appEmail = 'app-user@example.com';
    const cliEmail = 'cli-user@example.com';

    // 1st observation sets baseline for both accounts
    expect(
      tracker.ingestQuotaSnapshot({
        source: 'app',
        email: appEmail,
        planTier: 'Google AI Pro',
        quota: {
          'gemini-5h': { remaining_fraction: 0.9, reset_in_seconds: 15000 },
          'gemini-weekly': { remaining_fraction: 0.98, reset_in_seconds: 500000 }
        }
      }).accepted
    ).toBe(true);

    expect(
      tracker.ingestQuotaSnapshot({
        source: 'cli',
        email: cliEmail,
        planTier: 'Google AI Pro',
        quota: {
          'gemini-5h': { remaining_fraction: 0.8, reset_in_seconds: 12000 },
          'gemini-weekly': { remaining_fraction: 0.95, reset_in_seconds: 400000 }
        }
      }).accepted
    ).toBe(true);

    tracker.getAccountQuotaCapacity(appEmail, 5_000_000, 10_000_000, 5_000_000, 2.0, 2.0, 4.0, true, 'gemini-pro');
    tracker.getAccountQuotaCapacity(cliEmail, 3_000_000, 6_000_000, 3_000_000, 1.0, 1.0, 2.0, true, 'gemini-pro');

    // 2nd observation triggers differential calibration independently
    tracker.ingestQuotaSnapshot({
      source: 'app',
      email: appEmail,
      quota: {
        'gemini-5h': { remaining_fraction: 0.7, reset_in_seconds: 14500 },
        'gemini-weekly': { remaining_fraction: 0.94, reset_in_seconds: 499500 }
      }
    });
    tracker.ingestQuotaSnapshot({
      source: 'cli',
      email: cliEmail,
      quota: {
        'gemini-5h': { remaining_fraction: 0.7, reset_in_seconds: 11500 },
        'gemini-weekly': { remaining_fraction: 0.93, reset_in_seconds: 399500 }
      }
    });

    const appCap = tracker.getAccountQuotaCapacity(
      appEmail,
      15_000_000,
      20_000_000,
      15_000_000,
      12.0,
      12.0,
      14.0,
      true,
      'gemini-pro'
    );
    const cliCap = tracker.getAccountQuotaCapacity(
      cliEmail,
      6_000_000,
      9_000_000,
      6_000_000,
      4.0,
      4.0,
      5.0,
      true,
      'gemini-pro'
    );

    expect(appCap.status).toBe('calibrated');
    expect(appCap.fiveHourFraction).toBeCloseTo(0.7, 5);
    expect(appCap.fiveHourTokens).toBe(50_000_000);
    expect(appCap.fiveHourCost).toBe(50);

    expect(cliCap.status).toBe('calibrated');
    expect(cliCap.fiveHourFraction).toBeCloseTo(0.7, 5);
    expect(cliCap.fiveHourTokens).toBe(30_000_000);
    expect(cliCap.fiveHourCost).toBe(30);
  });

  test('QuotaTracker mirrorOnly source exposes live fractions without writing calibration files', () => {
    const storageDir = makeTempDir('aura-qt-mirror-');
    const tracker = new QuotaTracker({ storageDir, disableLocalLsFetch: true });
    const email = 'mirror@example.com';

    tracker.ingestQuotaSnapshot(
      {
        source: 'cli',
        email,
        planTier: 'Google AI Pro',
        quota: {
          'gemini-5h': { remaining_fraction: 0.55, reset_in_seconds: 7200 },
          'gemini-weekly': { remaining_fraction: 0.91, reset_in_seconds: 300000 }
        }
      },
      { mirrorOnly: true }
    );

    const cap = tracker.getAccountQuotaCapacity(
      email,
      20_000_000,
      20_000_000,
      20_000_000,
      10.0,
      10.0,
      10.0,
      true,
      'gemini-pro'
    );

    expect(cap.fiveHourFraction).toBeCloseTo(0.55, 5);
    expect(cap.weeklyFraction).toBeCloseTo(0.91, 5);
    expect(cap.planName).toBe('Pro');
    expect(fs.existsSync(path.join(storageDir, 'quota_calibration.json'))).toBe(false);
    expect(fs.existsSync(path.join(storageDir, 'quota_baselines.json'))).toBe(false);
  });

  test('ensureCliStatuslineBridge wraps existing statusLine idempotently and restores cleanly', () => {
    const configDir = makeTempDir('aura-cfg-');
    const cliDataDir = makeTempDir('aura-cli-');
    const settingsPath = path.join(cliDataDir, 'settings.json');
    const originalCmd = '~/.gemini/antigravity-cli/statusline.sh --theme=warm';

    fs.writeFileSync(
      settingsPath,
      JSON.stringify({ model: 'Gemini 4 Hydrogen (High)', statusLine: { type: '', command: originalCmd, enabled: true } }, null, 2),
      'utf8'
    );

    const first = ensureCliStatuslineBridge({ configDir, cliDataDir, webPort: 51980, enabled: true });
    expect(first.action).toBe('configured');
    expect(fs.existsSync(first.bridgeScriptPath)).toBe(true);

    const second = ensureCliStatuslineBridge({ configDir, cliDataDir, webPort: 51980, enabled: true });
    expect(second.action).toBe('unchanged');

    const wrappedSettings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    expect(wrappedSettings.statusLine.command).toContain('cli-statusline-bridge.mjs');
    expect(wrappedSettings.statusLine.command).toContain('--upstream=');

    const restored = ensureCliStatuslineBridge({ configDir, cliDataDir, webPort: 51980, enabled: false });
    expect(restored.action).toBe('restored');
    const restoredSettings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    expect(restoredSettings.statusLine.command).toBe(originalCmd);
  });

  test('generated cli-statusline-bridge forwards stdin to upstream and ingests quota over HTTP', async () => {
    const configDir = makeTempDir('aura-bridge-cfg-');
    const cliDataDir = makeTempDir('aura-bridge-cli-');
    const upstreamPath = path.join(cliDataDir, 'mock-upstream.sh');
    fs.writeFileSync(
      upstreamPath,
      '#!/bin/sh\nin=$(cat)\nprintf "UPSTREAM:%s" "$(echo "$in" | node -e "let d=\\"\\";process.stdin.on(\\"data\\",c=>d+=c);process.stdin.on(\\"end\\",()=>process.stdout.write(JSON.parse(d).email))")"\n',
      { mode: 0o755 }
    );
    const settingsPath = path.join(cliDataDir, 'settings.json');
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({ statusLine: { type: '', command: upstreamPath, enabled: true } }),
      'utf8'
    );

    const received: any[] = [];
    const server = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/api/quota/ingest') {
        let body = '';
        req.on('data', (c) => {
          body += c;
        });
        req.on('end', () => {
          received.push(JSON.parse(body));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"ok":true}');
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };

    try {
      const setup = ensureCliStatuslineBridge({
        configDir,
        cliDataDir,
        webPort: addr.port,
        enabled: true
      });
      const updated = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      const upstreamB64Match = String(updated.statusLine.command).match(/--upstream=([A-Za-z0-9+/=]+)/);
      expect(upstreamB64Match).not.toBeNull();

      const samplePayload = JSON.stringify({
        email: `bridge-test-${Date.now()}@example.com`,
        plan_tier: 'Google AI Pro',
        model: { id: 'Gemini 4 Hydrogen (High)' },
        quota: {
          'gemini-5h': { remaining_fraction: 0.42, reset_in_seconds: 3600 },
          'gemini-weekly': { remaining_fraction: 0.88, reset_in_seconds: 200000 }
        }
      });

      const { stdout: out, code } = await runNodeScriptWithStdin(
        [setup.bridgeScriptPath, `--port=${addr.port}`, `--upstream=${upstreamB64Match![1]}`],
        samplePayload
      );
      expect(code).toBe(0);

      expect(out).toStartWith('UPSTREAM:bridge-test-');
      expect(received.length).toBe(1);
      expect(received[0].source).toBe('cli');
      expect(received[0].quota['gemini-5h'].remaining_fraction).toBe(0.42);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test('sanitizeCoreServerEnv strips host/session-scoped LS variables while setting AURA_WEB_PORT', () => {
    const clean = sanitizeCoreServerEnv(
      {
        PATH: '/usr/bin',
        ANTIGRAVITY_LS_ADDRESS: 'localhost:63807',
        ANTIGRAVITY_CSRF_TOKEN: 'secret-token',
        ANTIGRAVITY_SIDECAR_WEB_PORT: '61837',
        ANTIGRAVITY_APP_DATA_DIR: '/Users/oren/.gemini/antigravity-cli'
      },
      51980
    );

    expect(clean.PATH).toBe('/usr/bin');
    expect(clean.AURA_WEB_PORT).toBe('51980');
    expect(clean.ANTIGRAVITY_LS_ADDRESS).toBeUndefined();
    expect(clean.ANTIGRAVITY_CSRF_TOKEN).toBeUndefined();
    expect(clean.ANTIGRAVITY_SIDECAR_WEB_PORT).toBeUndefined();
    expect(clean.ANTIGRAVITY_APP_DATA_DIR).toBeUndefined();
  });

  test('ignores sub-second reset_in_seconds jitter in signature and prefers fresher CLI when app is stale', () => {
    const storageDir = makeTempDir('aura-qt-jitter-');
    const tracker = new QuotaTracker({ storageDir, disableLocalLsFetch: true });
    const email = 'dual@example.com';
    const t0 = 1_796_200_000_000;

    const first = tracker.ingestQuotaSnapshot({
      source: 'cli',
      email,
      timestamp: t0,
      quota: {
        'gemini-5h': { remaining_fraction: 0.75, reset_in_seconds: 10_000 }
      }
    });
    expect(first.accepted).toBe(true);
    expect(first.changed).toBe(true);

    // 5s later, remaining_fraction is identical and reset_in_seconds ticks down by 5s (+450ms jitter)
    const jittered = tracker.ingestQuotaSnapshot({
      source: 'cli',
      email,
      timestamp: t0 + 5_450,
      quota: {
        'gemini-5h': { remaining_fraction: 0.75, reset_in_seconds: 9_995 }
      }
    });
    expect(jittered.accepted).toBe(true);
    expect(jittered.changed).toBe(false);

    // Stale app (>60s older than CLI) on same email should yield to fresher CLI snapshot
    tracker.ingestQuotaSnapshot({
      source: 'app',
      email,
      timestamp: t0,
      quota: {
        'gemini-5h': { remaining_fraction: 0.90, reset_in_seconds: 10_000 }
      }
    });
    tracker.ingestQuotaSnapshot({
      source: 'cli',
      email,
      modelId: 'gemini-4-hydrogen',
      timestamp: t0 + 90_000,
      quota: {
        'gemini-5h': { remaining_fraction: 0.62, reset_in_seconds: 9_910 }
      }
    });

    const resolved = tracker.resolveLiveSourceForAccount(email, t0 + 90_000);
    expect(resolved?.sourceKey).toBe('ingest:cli');
    expect(resolved?.summary?.response?.groups?.[0]?.buckets?.[0]?.remainingFraction).toBe(0.62);
  });
});
