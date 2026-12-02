import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'bun:test';
import {
  extractActiveQuotaFractions,
  normalizeQuotaModelFamily,
  QuotaTracker,
  type RetrieveUserQuotaSummaryResponse
} from '../src/server/quota-tracker';
import { buildGlobalOverview } from '../src/server/analytics/aggregator';
import { AccountTracker } from '../src/server/account-tracker';
import { buildSessionTreeIndex } from '../src/shared/session';
import type { CacheEntry } from '../src/server/analytics/types';

describe('QuotaTracker & Differential Calibration (ΔTokens / ΔQ)', () => {
  test('extractActiveQuotaFractions extracts active burning group correctly', () => {
    const fakeSummary: RetrieveUserQuotaSummaryResponse = {
      response: {
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              {
                bucketId: 'gemini-weekly',
                displayName: 'Weekly',
                window: 'weekly',
                remainingFraction: 0.8195,
                resetTime: '2026-11-21T04:21:33Z'
              },
              {
                bucketId: 'gemini-5h',
                displayName: '5h',
                window: '5h',
                remainingFraction: 0.728,
                resetTime: '2026-11-14T14:21:33Z'
              }
            ]
          },
          {
            displayName: 'Claude and GPT models',
            buckets: [
              {
                bucketId: '3p-weekly',
                displayName: 'Weekly',
                window: 'weekly',
                remainingFraction: 1.0,
                resetTime: '2026-11-21T13:46:57Z'
              }
            ]
          }
        ]
      }
    };

    const res = extractActiveQuotaFractions(fakeSummary);
    expect(res.frac5h).toBe(0.728);
    expect(res.fracWeekly).toBe(0.8195);
    expect(res.activeGroup?.displayName).toBe('Gemini Models');
  });

  test('calculates exact capacities via incremental differential and ignores historical base offset', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-quota-test-${Date.now()}`);
    const tracker = new QuotaTracker({ storageDir: tmpDir });

    const account = 'user@example.com';

    // Step 1: Initial baseline established at 50,000,000 tokens (simulating pre-existing tokens)
    // with weekly quota at 0.820 (82.0% remaining) and 5h quota at 0.750
    tracker.recordObservation(account, 50_000_000, 0.75, 0.82);

    let cap = tracker.getAccountQuotaCapacity(account, 10_000_000, 50_000_000);
    expect(cap.status).toBe('calibrating');
    expect(cap.sevenDayTokens).toBeUndefined();

    // Step 2: Next turn - account consumed 2,000,000 more tokens (total 52,000,000)
    // Weekly quota dropped from 0.820 to 0.81744 (delta = 0.00256 = 0.256%)
    // 5h quota dropped from 0.750 to 0.730 (delta = 0.020 = 2.0%)
    // Expected weekly: 2,000,000 / 0.00256 = 781,250,000 (~781M)
    // Expected 5h: 2,000,000 / 0.02 = 100,000,000 (100M)
    tracker.recordObservation(account, 52_000_000, 0.73, 0.81744);

    cap = tracker.getAccountQuotaCapacity(account, 12_000_000, 52_000_000);
    expect(cap.status).toBe('calibrated');
    expect(cap.fiveHourTokens).toBe(100_000_000);
    expect(cap.sevenDayTokens).toBe(Math.round(2_000_000 / 0.00256));
    expect(cap.sevenDayTokens).toBeGreaterThan(770_000_000);

    // Step 3: Persistence test - a fresh QuotaTracker with the same storageDir should load the calibrated values
    const tracker2 = new QuotaTracker({ storageDir: tmpDir });
    const cap2 = tracker2.getAccountQuotaCapacity(account, 0, 0);
    expect(cap2.status).toBe('calibrated');
    expect(cap2.fiveHourTokens).toBe(100_000_000);
    expect(cap2.sevenDayTokens).toBe(cap.sevenDayTokens);

    // Cleanup
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test('aggregates recent transitions via telescoping ratio to smooth out async timing skew', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-direct-test-${Date.now()}-${Math.random()}`);
    const tracker = new QuotaTracker({ storageDir: tmpDir });
    const account = 'direct@example.com';

    // Baseline
    tracker.recordObservation(account, 10_000_000, 0.8, 0.9, 10.0);

    // First sample: 1M tokens / 0.01 drop = 100M, $0.30 / 0.01 = $30.00
    tracker.recordObservation(account, 11_000_000, 0.79, 0.9, 10.3);
    let rec = tracker.getCalibrationRecord(account);
    expect(rec?.fiveHourTokens).toBe(100_000_000);
    expect(rec?.fiveHourCost).toBe(30.0);

    // Second sample: 1.2M tokens / 0.01 drop = 120M, $0.45 / 0.01 = $45.00
    // Telescoping ratio across both transitions: (1M + 1.2M) / 0.02 = 110M, ($0.30 + $0.45) / 0.02 = $37.50
    tracker.recordObservation(account, 12_200_000, 0.78, 0.9, 10.75);
    rec = tracker.getCalibrationRecord(account);
    expect(rec?.fiveHourTokens).toBe(110_000_000);
    expect(rec?.fiveHourCost).toBe(37.5);
    expect(rec?.sampleCount5h).toBe(2);

    // Same-day history snapshots should merge into a single daily entry rather than appending duplicates
    expect(rec?.history?.length).toBe(1);
    expect(rec?.history?.[0].fiveHourCost).toBe(37.5);
    expect(rec?.history?.[0].fiveHourTokens).toBe(110_000_000);

    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test('decouples 5h and weekly baselines so 5h updates do not truncate weekly accumulation', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-decouple-test-${Date.now()}-${Math.random()}`);
    const tracker = new QuotaTracker({ storageDir: tmpDir });
    const account = 'decouple@example.com';

    // Initial baseline: 10M tokens, frac5h: 0.80, fracWeekly: 0.90
    tracker.recordObservation(account, 10_000_000, 0.80, 0.90, 20.0);

    // Turn 1: 5h drops 1% with 150k tokens, weekly does not drop
    tracker.recordObservation(account, 10_150_000, 0.79, 0.90, 20.3);
    let rec = tracker.getCalibrationRecord(account);
    expect(rec?.fiveHourTokens).toBe(15_000_000);
    expect(rec?.sevenDayTokens).toBeUndefined(); // Weekly not yet triggered

    // Turn 2: Another 150k tokens consumed (total 300k since start), weekly drops by 0.3%
    // 5h does not drop further this turn
    tracker.recordObservation(account, 10_300_000, 0.79, 0.897, 20.6);
    rec = tracker.getCalibrationRecord(account);
    // Weekly delta should be total 300k tokens over 0.003 drop = 100M (not truncated to 150k / 0.003)
    expect(rec?.sevenDayTokens).toBe(100_000_000);
    expect(rec?.sampleCountWeekly).toBe(1);

    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test('resets baseline cleanly when quota group changes dynamically', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-group-test-${Date.now()}-${Math.random()}`);
    const tracker = new QuotaTracker({ storageDir: tmpDir });
    const account = 'group_switch@example.com';

    // Baseline under Gemini Models (frac5h: 0.90)
    tracker.recordObservation(account, 10_000_000, 0.90, 0.95, 10.0, 'Gemini Models');

    // Switch to Claude group (frac5h drops to 0.70 because Claude has independent quota)
    // Should NOT compute a 20% drop from 10k tokens!
    tracker.recordObservation(account, 10_010_000, 0.70, 0.80, 10.1, 'Claude and GPT models');
    let rec = tracker.getCalibrationRecord(account);
    expect(rec).toBeUndefined(); // Safely reset baseline, no calibration record created

    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test('self-heals uninitialized undefined baseline and appends calibration snapshot history', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-heal-test-${Date.now()}-${Math.random()}`);
    const tracker = new QuotaTracker({ storageDir: tmpDir });
    const account = 'heal@example.com';

    // Step 1: Simulate cold start where RPC was in flight, fraction passed as undefined
    tracker.recordObservation(account, 5_000_000, undefined, undefined, 10.0);

    // Step 2: Next cycle RPC resolves, frac5h is 0.80. Base should self-heal and repair frac5h
    tracker.recordObservation(account, 5_000_000, 0.80, 0.90, 10.0);

    // Step 3: Turn consumes 90k tokens and $0.20 cost, frac5h drops from 0.80 to 0.79
    // Expected 5h capacity: 90k / 0.01 = 9M tokens, $0.20 / 0.01 = $20.00
    tracker.recordObservation(account, 5_090_000, 0.79, 0.90, 10.2);

    const rec = tracker.getCalibrationRecord(account);
    expect(rec).toBeDefined();
    expect(rec?.fiveHourTokens).toBe(9_000_000);
    expect(rec?.fiveHourCost).toBe(20.0);
    expect(rec?.history).toBeDefined();
    expect(rec?.history?.length).toBe(1);
    expect(rec?.history?.[0].fiveHourCost).toBe(20.0);
    expect(rec?.history?.[0].fiveHourTokens).toBe(9_000_000);

    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test('records bounded recent transitions as intermediate calculation evidence', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-transitions-test-${Date.now()}`);
    const tracker = new QuotaTracker({ storageDir: tmpDir });
    const account = 'trans@example.com';

    // Baseline
    tracker.recordObservation(account, 1_000_000, 0.90, 0.95, 2.0);

    // Turn 1: 5h drop 0.90 -> 0.88 (deltaQ = 0.02), deltaTokens = 100,000, deltaCost = $0.40
    // Capacity: 5,000,000 tokens, $20.00
    tracker.recordObservation(account, 1_100_000, 0.88, 0.95, 2.4);

    const cap = tracker.getAccountQuotaCapacity(account, 100_000, 100_000);
    expect(cap.recentTransitions).toBeDefined();
    expect(cap.recentTransitions?.length).toBe(1);
    expect(cap.recentTransitions?.[0].windowType).toBe('5h');
    expect(cap.recentTransitions?.[0].deltaFraction).toBeCloseTo(0.02);
    expect(cap.recentTransitions?.[0].deltaTokens).toBe(100_000);
    expect(cap.recentTransitions?.[0].deltaCost).toBeCloseTo(0.4);
    expect(cap.recentTransitions?.[0].measuredCapacityTokens).toBe(5_000_000);
    expect(cap.recentTransitions?.[0].measuredCapacityCost).toBe(20.0);

    // Persistence test
    const tracker2 = new QuotaTracker({ storageDir: tmpDir });
    const cap2 = tracker2.getAccountQuotaCapacity(account, 0, 0);
    expect(cap2.recentTransitions?.length).toBe(1);

    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test('extractActiveQuotaFractions accurately resolves discrete windowStart from resetTime', () => {
    const now = Date.now();
    // Simulate reset time in 3 hours 13 minutes (11,580,000 ms)
    const reset5h = new Date(now + (3 * 3600 + 13 * 60) * 1000).toISOString();
    // Simulate weekly reset in 5 days
    const resetWeekly = new Date(now + 5 * 86400 * 1000).toISOString();

    const summary: RetrieveUserQuotaSummaryResponse = {
      response: {
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              {
                bucketId: 'gemini-5h',
                displayName: '5h',
                window: '5h',
                remainingFraction: 0.25,
                resetTime: reset5h
              },
              {
                bucketId: 'gemini-weekly',
                displayName: 'Weekly',
                window: 'weekly',
                remainingFraction: 0.30,
                resetTime: resetWeekly
              }
            ]
          }
        ]
      }
    };

    const res = extractActiveQuotaFractions(summary);
    expect(res.frac5h).toBe(0.25);
    expect(res.fracWeekly).toBe(0.30);
    expect(res.resetTime5h).toBe(reset5h);
    expect(res.resetTimeWeekly).toBe(resetWeekly);

    // Discrete 5h window start should be resetTime - 5 hours
    const expectedStart5h = new Date(reset5h).getTime() - 5 * 3600 * 1000;
    expect(res.windowStart5hMs).toBe(expectedStart5h);

    // Elapsed in current 5h cycle should be 5h - 3h13m = 1h47m (6,420,000 ms)
    const elapsed5hMs = now - res.windowStart5hMs!;
    expect(Math.round(elapsed5hMs / 60_000)).toBe(107); // 107 minutes = 1h 47m

    // Discrete weekly window start should be resetTime - 7 days
    const expectedStartWeekly = new Date(resetWeekly).getTime() - 7 * 86400 * 1000;
    expect(res.windowStartWeeklyMs).toBe(expectedStartWeekly);
  });

  test('strictly isolates inactive accounts from calibration updates and fraction contamination', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-inactive-test-${Date.now()}`);
    const tracker = new QuotaTracker({ storageDir: tmpDir });

    const activeAcc = 'active@example.com';
    const inactiveAcc = 'inactive@example.com';

    // Mock active quota summary with a tiny burned fraction (1% burned, frac=0.99)
    tracker.setLatestQuotaSummaryForTesting({
      response: {
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              {
                bucketId: 'gemini-weekly',
                displayName: 'Weekly',
                window: 'weekly',
                remainingFraction: 0.99,
                resetTime: new Date(Date.now() + 5 * 86400 * 1000).toISOString()
              }
            ]
          }
        ]
      }
    });

    // Inactive account has large historical spent ($40), but is NOT current account
    const inactiveCap = tracker.getAccountQuotaCapacity(
      inactiveAcc,
      1_000_000,
      10_000_000,
      10_000_000,
      40.0,
      5.0,
      40.0,
      false // isCurrentAccount = false
    );

    // Inactive account must NOT be calibrated to $4000 ($40 / 0.01)
    expect(inactiveCap.sevenDayCost).toBeUndefined();
    expect(tracker.getCalibrationRecord(inactiveAcc)).toBeUndefined();

    // Now calibrate active account legitimately against the mocked 0.99 weekly summary
    tracker.recordObservation(activeAcc, 10_000_000, 0.85, 1.0, 10.0);
    tracker.recordObservation(activeAcc, 11_000_000, 0.83, 0.99, 11.0); // 1M tokens / 0.01 = 100M, $1.0 / 0.01 = $100

    const activeCap = tracker.getAccountQuotaCapacity(
      activeAcc,
      1_000_000,
      1_000_000,
      11_000_000,
      11.0,
      1.0,
      1.0,
      true // isCurrentAccount = true
    );

    expect(activeCap.status).toBe('calibrated');
    expect(activeCap.sevenDayCost).toBeLessThanOrEqual(300);

    // Inactive account calibration must still remain untouched
    expect(tracker.getCalibrationRecord(inactiveAcc)).toBeUndefined();

    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test('preserves unbounded legitimate high capacities while sanitizing invalid non-positive entries on startup', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-sanitize-test-${Date.now()}`);
    fs.mkdirSync(tmpDir, { recursive: true });

    const filePath = path.join(tmpDir, 'quota_calibration.json');
    const diskData = {
      'high-tier@example.com': {
        fiveHourTokens: 293_773_648,
        sevenDayTokens: 20_964_452_619,
        fiveHourCost: 34.14,
        sevenDayCost: 3748.84, // High legitimate capacity must NOT be clamped
        sampleCount5h: 7,
        sampleCountWeekly: 7,
        lastUpdated: Date.now(),
        history: [
          {
            timestamp: Date.now(),
            dateKey: '2026-11-16',
            sevenDayCost: 3748.84,
            sevenDayTokens: 20_964_452_619
          },
          {
            timestamp: Date.now(),
            dateKey: '2026-11-17',
            sevenDayCost: -15 // Invalid negative cost must be stripped
          }
        ]
      },
      'corrupted@example.com': {
        fiveHourTokens: -100,
        sevenDayTokens: 0,
        fiveHourCost: -5,
        sevenDayCost: 120.5,
        sampleCount5h: 1,
        sampleCountWeekly: 1,
        lastUpdated: Date.now()
      }
    };
    fs.writeFileSync(filePath, JSON.stringify(diskData, null, 2), 'utf8');

    const tracker = new QuotaTracker({ storageDir: tmpDir });
    const highRec = tracker.getCalibrationRecord('high-tier@example.com');
    expect(highRec).toBeDefined();
    expect(highRec?.sevenDayCost).toBe(3748.84);
    expect(highRec?.sevenDayTokens).toBe(20_964_452_619);
    expect(highRec?.history?.length).toBe(1);
    expect(highRec?.history?.[0].dateKey).toBe('2026-11-16');

    const badRec = tracker.getCalibrationRecord('corrupted@example.com');
    expect(badRec?.fiveHourTokens).toBeUndefined();
    expect(badRec?.sevenDayTokens).toBeUndefined();
    expect(badRec?.fiveHourCost).toBeUndefined();
    expect(badRec?.sevenDayCost).toBe(120.5);

    const saved = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    expect(saved['high-tier@example.com'].sevenDayCost).toBe(3748.84);
    expect(saved['corrupted@example.com'].fiveHourTokens).toBeUndefined();

    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test('merges same-day history across 5h/weekly and preserves other accounts on concurrent writes', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-merge-test-${Date.now()}-${Math.random()}`);
    const trackerA = new QuotaTracker({ storageDir: tmpDir });
    const trackerB = new QuotaTracker({ storageDir: tmpDir });

    // Tracker A calibrates account A (both 5h and weekly on same day)
    trackerA.recordObservation('a@example.com', 1_000_000, 0.90, 0.95, 2.0);
    trackerA.recordObservation('a@example.com', 1_200_000, 0.89, 0.95, 2.3); // 5h: $30
    trackerA.recordObservation('a@example.com', 1_500_000, 0.89, 0.945, 2.8); // weekly: (2.8 - 2.0) / 0.005 = $160

    // Tracker B (initialized before A wrote) calibrates account B
    trackerB.recordObservation('b@example.com', 2_000_000, 0.80, 0.90, 4.0);
    trackerB.recordObservation('b@example.com', 2_200_000, 0.79, 0.90, 4.25); // 5h: $25

    // Reload fresh tracker: BOTH A and B must exist, and A's single daily history entry must contain both 5h & 7d
    const trackerVerify = new QuotaTracker({ storageDir: tmpDir });
    const recA = trackerVerify.getCalibrationRecord('a@example.com');
    const recB = trackerVerify.getCalibrationRecord('b@example.com');

    expect(recA?.fiveHourCost).toBe(30.0);
    expect(recA?.sevenDayCost).toBe(160.0);
    expect(recA?.history?.length).toBe(1);
    expect(recA?.history?.[0].fiveHourCost).toBe(30.0);
    expect(recA?.history?.[0].sevenDayCost).toBe(160.0);

    expect(recB?.fiveHourCost).toBe(25.0);

    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test('persists baselines across restarts, recovers async DB flush lag within grace window, and guards against external drain after grace expiry', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-baseline-test-${Date.now()}-${Math.random()}`);
    const account = 'persist@example.com';
    const t0 = 1_796_100_000_000;

    // Part 1: Async DB flush lag within 60s grace window must NOT lose deltaQ
    const lagTracker = new QuotaTracker({ storageDir: tmpDir, externalDrainGraceMs: 60_000 });
    const lagAccount = 'lag@example.com';
    lagTracker.recordObservation(lagAccount, 10_000_000, 0.90, 0.95, 20.0, 'Gemini Models', undefined, { nowMs: t0 });
    // Quota RPC reports 5% drop before local SQLite step commits (0 local tokens yet)
    lagTracker.recordObservation(lagAccount, 10_000_000, 0.85, 0.95, 20.0, 'Gemini Models', undefined, { nowMs: t0 + 1000 });
    expect(lagTracker.hasPendingDrain(lagAccount)).toBe(true);
    expect(lagTracker.getCalibrationRecord(lagAccount)).toBeUndefined();
    // 5 seconds later local DB catches up (+500k tokens, +$1.00) -> recovers full 5% drop!
    lagTracker.recordObservation(lagAccount, 10_500_000, 0.85, 0.95, 21.0, 'Gemini Models', undefined, { nowMs: t0 + 5000 });
    expect(lagTracker.hasPendingDrain(lagAccount)).toBe(false);
    expect(lagTracker.getCalibrationRecord(lagAccount)?.fiveHourTokens).toBe(10_000_000);
    expect(lagTracker.getCalibrationRecord(lagAccount)?.fiveHourCost).toBe(20.0);

    // Part 2: Genuine external/cross-device drain after grace window expires resets baseline cleanly
    const tracker1 = new QuotaTracker({ storageDir: tmpDir, externalDrainGraceMs: 60_000 });
    tracker1.recordObservation(account, 10_000_000, 0.90, 0.95, 20.0, 'Gemini Models', undefined, { nowMs: t0 });

    // First observation of 5% drop with 0 local tokens starts grace timer
    tracker1.recordObservation(account, 10_000_000, 0.85, 0.95, 20.0, 'Gemini Models', undefined, { nowMs: t0 + 1000 });
    expect(tracker1.getCalibrationRecord(account)).toBeUndefined();

    // After grace window (> 60s) with still 0 local tokens, external drain is confirmed and baseline resets to 0.85
    tracker1.recordObservation(account, 10_000_000, 0.85, 0.95, 20.0, 'Gemini Models', undefined, { nowMs: t0 + 65_000 });
    expect(tracker1.getCalibrationRecord(account)).toBeUndefined();
    expect(tracker1.hasPendingDrain(account)).toBe(false);

    // Restart tracker: baseline should restore at frac5h=0.85, tokens=10M, cost=20.0
    const tracker2 = new QuotaTracker({ storageDir: tmpDir, externalDrainGraceMs: 60_000 });
    tracker2.recordObservation(account, 10_200_000, 0.84, 0.95, 20.25, 'Gemini Models', undefined, { nowMs: t0 + 70_000 });

    const rec = tracker2.getCalibrationRecord(account);
    // 200k / 0.01 = 20M tokens, $0.25 / 0.01 = $25.00 (not polluted by external 5% drain)
    expect(rec?.fiveHourTokens).toBe(20_000_000);
    expect(rec?.fiveHourCost).toBe(25.0);

    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test('does not overwrite calibrated budgets on repeated static getAccountQuotaCapacity calls', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-static-test-${Date.now()}-${Math.random()}`);
    const tracker = new QuotaTracker({ storageDir: tmpDir });
    const account = 'static@example.com';

    tracker.setLatestQuotaSummaryForTesting({
      response: {
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              { bucketId: 'g-5h', displayName: '5h', window: '5h', remainingFraction: 0.70, resetTime: new Date(Date.now() + 3600_000).toISOString() },
              { bucketId: 'g-wk', displayName: 'Weekly', window: 'weekly', remainingFraction: 0.80, resetTime: new Date(Date.now() + 5 * 86400_000).toISOString() }
            ]
          }
        ]
      }
    });

    tracker.recordObservation(account, 10_000_000, 0.72, 0.81, 20.0, 'Gemini Models');
    tracker.recordObservation(account, 10_400_000, 0.70, 0.80, 20.8, 'Gemini Models');
    // 5h: $0.80 / 0.02 = $40.00; weekly: $0.80 / 0.01 = $80.00
    expect(tracker.getCalibrationRecord(account)?.fiveHourCost).toBe(40.0);
    expect(tracker.getCalibrationRecord(account)?.sevenDayCost).toBe(80.0);

    // Repeated overview refreshes with mismatched historical window cost must NOT override calibrated values
    for (let i = 0; i < 5; i++) {
      const cap = tracker.getAccountQuotaCapacity(account, 500_000, 2_000_000, 10_400_000, 20.8, 5.0, 15.0, true);
      expect(cap.fiveHourCost).toBe(40.0);
      expect(cap.sevenDayCost).toBe(80.0);
    }

    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test('selects quota group matching preferredModelId and filters aggregator steps by group & exact window', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-group-filter-${Date.now()}-${Math.random()}`);
    const quotaTracker = new QuotaTracker({ storageDir: tmpDir });
    const accountTracker = new AccountTracker({
      storageDir: tmpDir,
      resolveAuthoritativeAccount: () => 'dev@example.com'
    });

    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    const reset5h = new Date(nowMs + 4 * 3600 * 1000).toISOString(); // window started 1h ago
    const resetWk = new Date(nowMs + 6 * 86400 * 1000).toISOString(); // window started 1d ago

    const summary: RetrieveUserQuotaSummaryResponse = {
      response: {
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              { bucketId: 'g-5h', displayName: '5h', window: '5h', remainingFraction: 0.85, resetTime: reset5h },
              { bucketId: 'g-wk', displayName: 'Weekly', window: 'weekly', remainingFraction: 0.90, resetTime: resetWk }
            ]
          },
          {
            displayName: 'Claude and GPT models',
            buckets: [
              { bucketId: 'c-5h', displayName: '5h', window: '5h', remainingFraction: 0.40, resetTime: reset5h },
              { bucketId: 'c-wk', displayName: 'Weekly', window: 'weekly', remainingFraction: 0.50, resetTime: resetWk }
            ]
          }
        ]
      }
    };

    // Even though Claude group has lower remainingFraction (0.40 < 0.85), preferredModelId=gemini selects Gemini group
    const selected = extractActiveQuotaFractions(summary, 'gemini-4-hydrogen');
    expect(selected.activeGroupId).toBe('Gemini Models');
    expect(selected.frac5h).toBe(0.85);

    quotaTracker.setLatestQuotaSummaryForTesting(summary);
    quotaTracker.setLatestUserStatusForTesting({ userStatus: { email: 'dev@example.com' } });

    const entry: CacheEntry = {
      sig: 's1',
      inTok: 3_000_000,
      outTok: 300_000,
      cacheRead: 0,
      thinkTok: 0,
      ttft: 1,
      stream: 1,
      reqCount: 3,
      lastModified: nowMs,
      dailyAccountStats: {
        '2026-11-26': {
          'dev@example.com': {
            account: 'dev@example.com',
            inTok: 3_000_000,
            outTok: 300_000,
            cacheRead: 0,
            thinkTok: 0,
            requests: 3,
            cost: 15.0,
            conversationIds: ['c1']
          }
        }
      },
      recentAccountSteps: [
        // Inside 5h & Gemini group (should be counted in fiveHourUsed)
        { ts: nowSec - 1200, acc: 'dev@example.com', modelId: 'gemini-4-hydrogen', tokens: 1_000_000, cost: 2.0 },
        // Inside 5h & Claude group (must be excluded when active group is Gemini Models)
        { ts: nowSec - 1800, acc: 'dev@example.com', modelId: 'claude-opus-4-6', tokens: 1_500_000, cost: 10.0 },
        // Outside 5h window (2h ago, while 5h window started 1h ago), inside weekly & Gemini (counted in 7d only)
        { ts: nowSec - 7200, acc: 'dev@example.com', modelId: 'gemini-4-hydrogen', tokens: 800_000, cost: 3.0 }
      ]
    };

    const overview = buildGlobalOverview({
      summaries: [
        {
          conversationId: 'c1',
          title: 'Test',
          stepCount: 3,
          lastModifiedTime: new Date(nowMs).toISOString(),
          projectId: 'p1',
          agentName: '',
          workspaceUris: '',
          status: 'done',
          parentConversationId: '',
          nestingDepth: 0
        }
      ],
      sessionTree: buildSessionTreeIndex([]),
      entries: new Map([['c1', entry]]),
      accountTracker,
      quotaTracker,
      homeDir: tmpDir
    });

    const accStat = overview.accountDistribution?.find((a) => a.account === 'dev@example.com');
    expect(accStat?.quotaCapacity?.fiveHourUsed).toBe(1_000_000);
    expect(accStat?.quotaCapacity?.sevenDayUsed).toBe(1_800_000);
    expect(accStat?.quotaCapacity?.fiveHourUsedCost).toBe(2.0);
    expect(accStat?.quotaCapacity?.sevenDayUsedCost).toBe(5.0);
    expect(accStat?.quotaCapacity?.activeGroupId).toBe('Gemini Models');

    accountTracker.close();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test('isolates calibrated budgets per quota group and extrapolates physical lower bound using remaining fraction', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-group-iso-${Date.now()}-${Math.random()}`);
    const tracker = new QuotaTracker({ storageDir: tmpDir });
    const account = 'iso@example.com';

    // Calibrate Gemini Models: 5h = $30, 7d = $100
    tracker.recordObservation(account, 10_000_000, 0.90, 0.90, 10.0, 'Gemini Models');
    tracker.recordObservation(account, 10_600_000, 0.88, 0.89, 10.6, 'Gemini Models');
    expect(tracker.getCalibrationRecord(account)?.fiveHourCost).toBe(30.0);
    expect(tracker.getCalibrationRecord(account)?.sevenDayCost).toBe(60.0);

    // Switch to Claude and GPT models with its own lower budget ($20 / $70)
    tracker.recordObservation(account, 10_600_000, 0.95, 0.95, 10.6, 'Claude and GPT models');
    tracker.recordObservation(account, 11_000_000, 0.93, 0.94, 11.0, 'Claude and GPT models');
    expect(tracker.getCalibrationRecord(account)?.byGroup?.['Claude and GPT models']?.fiveHourCost).toBe(20.0);
    expect(tracker.getCalibrationRecord(account)?.byGroup?.['Gemini Models']?.fiveHourCost).toBe(30.0);

    // Querying Gemini Models while remainingFraction=0.40 (60% used) and usedCost=$120 (> $60)
    // must extrapolate lower bound as 120 / 0.60 = $200.00 (not clamp to $120.00) and keep Gemini group separate.
    tracker.setLatestQuotaSummaryForTesting({
      response: {
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              { bucketId: 'g-5h', displayName: '5h', window: '5h', remainingFraction: 0.50, resetTime: new Date(Date.now() + 3600_000).toISOString() },
              { bucketId: 'g-wk', displayName: 'Weekly', window: 'weekly', remainingFraction: 0.40, resetTime: new Date(Date.now() + 5 * 86400_000).toISOString() }
            ]
          }
        ]
      }
    });

    const geminiCap = tracker.getAccountQuotaCapacity(
      account,
      20_000_000,
      120_000_000,
      undefined,
      undefined,
      10.0,
      120.0,
      true,
      'gemini-4-hydrogen'
    );
    expect(geminiCap.activeGroupId).toBe('Gemini Models');
    expect(geminiCap.fiveHourCost).toBe(30.0);
    expect(geminiCap.sevenDayCost).toBe(200.0);
    expect(geminiCap.sevenDayTokens).toBe(200_000_000);

    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test('uses monotonic accountGroupTotals so 10-day recentAccountSteps rollover does not shrink observation totals', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-monotonic-${Date.now()}-${Math.random()}`);
    const quotaTracker = new QuotaTracker({ storageDir: tmpDir });
    const accountTracker = new AccountTracker({
      storageDir: tmpDir,
      resolveAuthoritativeAccount: () => 'mono@example.com'
    });

    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    const reset5h = new Date(nowMs + 4 * 3600 * 1000).toISOString();
    const resetWk = new Date(nowMs + 6 * 86400 * 1000).toISOString();

    quotaTracker.setLatestUserStatusForTesting({ userStatus: { email: 'mono@example.com' } });
    quotaTracker.setLatestQuotaSummaryForTesting({
      response: {
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              { bucketId: 'g-5h', displayName: '5h', window: '5h', remainingFraction: 0.90, resetTime: reset5h },
              { bucketId: 'g-wk', displayName: 'Weekly', window: 'weekly', remainingFraction: 0.95, resetTime: resetWk }
            ]
          }
        ]
      }
    });

    // Entry has 10M historical Gemini tokens in accountGroupTotals, even though recentAccountSteps only has 1M
    const entry1: CacheEntry = {
      sig: 's1',
      inTok: 10_000_000,
      outTok: 0,
      cacheRead: 0,
      thinkTok: 0,
      ttft: 1,
      stream: 1,
      reqCount: 2,
      lastModified: nowMs,
      dailyAccountStats: {
        '2026-11-28': {
          'mono@example.com': {
            account: 'mono@example.com',
            inTok: 10_000_000,
            outTok: 0,
            cacheRead: 0,
            thinkTok: 0,
            requests: 2,
            cost: 10.0,
            conversationIds: ['c1']
          }
        }
      },
      accountGroupTotals: {
        'mono@example.com': {
          gemini: { tokens: 10_000_000, cost: 10.0 },
          other: { tokens: 5_000_000, cost: 20.0 }
        }
      },
      recentAccountSteps: [
        { ts: nowSec - 600, acc: 'mono@example.com', modelId: 'gemini-4-hydrogen', tokens: 1_000_000, cost: 1.0 }
      ]
    };

    const summaryList = [
      {
        conversationId: 'c1',
        title: 'Test',
        stepCount: 2,
        lastModifiedTime: new Date(nowMs).toISOString(),
        projectId: 'p1',
        agentName: '',
        workspaceUris: '',
        status: 'done',
        parentConversationId: '',
        nestingDepth: 0
      }
    ];

    buildGlobalOverview({
      summaries: summaryList,
      sessionTree: buildSessionTreeIndex([]),
      entries: new Map([['c1', entry1]]),
      accountTracker,
      quotaTracker,
      homeDir: tmpDir
    });

    // Simulate old recent step aging out of recentAccountSteps while new Gemini step (+1M, +$1.00) arrives
    // and quota drops 2% (0.90 -> 0.88). accountGroupTotals increases monotonically to 11.0M / $11.00.
    const entry2: CacheEntry = {
      ...entry1,
      accountGroupTotals: {
        'mono@example.com': {
          gemini: { tokens: 11_000_000, cost: 11.0 },
          other: { tokens: 5_000_000, cost: 20.0 }
        }
      },
      recentAccountSteps: [
        { ts: nowSec - 10, acc: 'mono@example.com', modelId: 'gemini-4-hydrogen', tokens: 1_000_000, cost: 1.0 }
      ]
    };

    quotaTracker.setLatestQuotaSummaryForTesting({
      response: {
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              { bucketId: 'g-5h', displayName: '5h', window: '5h', remainingFraction: 0.88, resetTime: reset5h },
              { bucketId: 'g-wk', displayName: 'Weekly', window: 'weekly', remainingFraction: 0.95, resetTime: resetWk }
            ]
          }
        ]
      }
    });

    const ov2 = buildGlobalOverview({
      summaries: summaryList,
      sessionTree: buildSessionTreeIndex([]),
      entries: new Map([['c1', entry2]]),
      accountTracker,
      quotaTracker,
      homeDir: tmpDir
    });

    const acc = ov2.accountDistribution?.find((a) => a.account === 'mono@example.com');
    expect(acc?.quotaCapacity?.status).toBe('calibrated');
    expect(acc?.quotaCapacity?.fiveHourTokens).toBe(50_000_000);
    expect(acc?.quotaCapacity?.fiveHourCost).toBe(50.0);

    accountTracker.close();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test('resetLiveCache discards stale in-flight UserStatus and QuotaSummary responses', async () => {
    const tmpDir = path.join(os.tmpdir(), `aura-epoch-${Date.now()}-${Math.random()}`);
    const origFetch = globalThis.fetch;
    let resolveStatus!: (res: Response) => void;
    let resolveQuota!: (res: Response) => void;

    globalThis.fetch = ((url: string) => {
      if (url.includes('GetUserStatus')) {
        return new Promise<Response>((resolve) => {
          resolveStatus = resolve;
        });
      }
      if (url.includes('RetrieveUserQuotaSummary')) {
        return new Promise<Response>((resolve) => {
          resolveQuota = resolve;
        });
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    }) as typeof fetch;

    try {
      const qt = new QuotaTracker({ storageDir: tmpDir, fetchTimeoutMs: 5000 });
      const statusPromise = qt.fetchUserStatus(true);
      const quotaPromise = qt.fetchQuotaSummary(true);

      // Account switch resets cache before pre-switch RPCs resolve
      qt.resetLiveCache();

      resolveStatus(
        new Response(JSON.stringify({ userStatus: { email: 'stale-old@example.com' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      );
      resolveQuota(
        new Response(
          JSON.stringify({
            response: {
              groups: [{ displayName: 'Gemini Models', buckets: [{ bucketId: 'b1', displayName: '5h', window: '5h', remainingFraction: 0.25, resetTime: new Date().toISOString() }] }]
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

      await Promise.all([statusPromise, quotaPromise]);
      expect(qt.getLatestUserStatus()).toBeNull();
      expect(qt.getLatestQuotaSummary()).toBeNull();
      expect(qt.getQuotaSummaryVersion()).toBe(0);
    } finally {
      globalThis.fetch = origFetch;
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    }
  });

  test('accumulates cycle-integral observations per resetTime and rolls over across cycles', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-cycle-test-${Date.now()}-${Math.random()}`);
    const tracker = new QuotaTracker({ storageDir: tmpDir });
    const account = 'cycle@example.com';
    const t0 = 1_796_100_000_000;
    const resetCycle1 = new Date(t0 + 4 * 3600_000).toISOString();
    const resetCycle2 = new Date(t0 + 9 * 3600_000).toISOString();

    // Cycle 1 starts at frac=1.0, total=10M, cost=$0
    tracker.recordObservation(account, 10_000_000, 1.0, 1.0, 0, 'Gemini Models', undefined, {
      resetTime5h: resetCycle1,
      preferredModelId: 'gemini-4-hydrogen',
      nowMs: t0
    });

    // Turn 1: 4% consumed (above CYCLE_MIN_USED_FRACTION = 0.03), 4M tokens, $0.80
    tracker.recordObservation(account, 14_000_000, 0.96, 0.99, 0.8, 'Gemini Models', undefined, {
      resetTime5h: resetCycle1,
      preferredModelId: 'gemini-4-hydrogen',
      nowMs: t0 + 60_000
    });

    // Turn 2 in same cycle: total 10% consumed (10M tokens, $2.00) -> updates the single cycle entry in-place
    tracker.recordObservation(account, 20_000_000, 0.90, 0.975, 2.0, 'Gemini Models', undefined, {
      resetTime5h: resetCycle1,
      preferredModelId: 'gemini-4-hydrogen',
      nowMs: t0 + 120_000
    });

    let rec = tracker.getCalibrationRecord(account);
    expect(rec?.recentCycles?.length).toBe(1);
    expect(rec?.recentCycles?.[0].usedFraction).toBeCloseTo(0.10, 5);
    expect(rec?.recentCycles?.[0].usedTokens).toBe(10_000_000);
    expect(rec?.recentCycles?.[0].measuredCapacityTokens).toBe(100_000_000);
    expect(rec?.fiveHourTokens).toBe(100_000_000);
    expect(rec?.fiveHourCost).toBe(20.0);

    // Cycle 2 rolls over (resetTime shifts > 30m, frac resets to 1.0) -> clears stale Cycle 1 capacity to calibrating
    tracker.recordObservation(account, 20_000_000, 1.0, 0.975, 2.0, 'Gemini Models', undefined, {
      resetTime5h: resetCycle2,
      preferredModelId: 'gemini-4-hydrogen',
      nowMs: t0 + 5 * 3600_000
    });
    expect(tracker.getCalibrationRecord(account)?.fiveHourCost).toBeUndefined();
    expect(tracker.getCalibrationRecord(account)?.fiveHourTokens).toBeUndefined();

    // Burn 10% in cycle 2 with 12M tokens, $2.40 -> strictly reflects Cycle 2 only (120M / $24.00) without blending Cycle 1
    tracker.recordObservation(account, 32_000_000, 0.90, 0.95, 4.4, 'Gemini Models', undefined, {
      resetTime5h: resetCycle2,
      preferredModelId: 'gemini-4-hydrogen',
      nowMs: t0 + 5 * 3600_000 + 60_000
    });

    rec = tracker.getCalibrationRecord(account);
    expect(rec?.recentCycles?.length).toBe(2);
    expect(rec?.fiveHourTokens).toBe(120_000_000);
    expect(rec?.fiveHourCost).toBe(24.0);

    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test('rejects extreme outlier samples via weighted median while tracking model-family-specific cost', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-outlier-model-${Date.now()}-${Math.random()}`);
    const tracker = new QuotaTracker({ storageDir: tmpDir });
    const account = 'outlier@example.com';
    const t0 = 1_796_100_000_000;

    expect(normalizeQuotaModelFamily('Gemini 4 Hydrogen (High)')).toBe('gemini-4-hydrogen');
    expect(normalizeQuotaModelFamily('gemini-4-neon-preview')).toBe('gemini-4-neon');

    // Baseline
    tracker.recordObservation(account, 0, 1.0, 1.0, 0, 'Gemini Models', undefined, {
      preferredModelId: 'gemini-4-hydrogen',
      nowMs: t0
    });

    // Sample 1 (clean): 1M tokens / 0.01 = 100M, $0.20 / 0.01 = $20
    tracker.recordObservation(account, 1_000_000, 0.99, 1.0, 0.20, 'Gemini Models', undefined, {
      preferredModelId: 'gemini-4-hydrogen',
      nowMs: t0 + 10_000
    });
    // Sample 2 (clean): 1M tokens / 0.01 = 100M, $0.20 / 0.01 = $20
    tracker.recordObservation(account, 2_000_000, 0.98, 1.0, 0.40, 'Gemini Models', undefined, {
      preferredModelId: 'gemini-4-hydrogen',
      nowMs: t0 + 20_000
    });
    // Sample 3 (extreme noisy outlier 10x skew): 10M tokens / 0.01 = 1000M, $2.00 / 0.01 = $200
    tracker.recordObservation(account, 12_000_000, 0.97, 1.0, 2.40, 'Gemini Models', undefined, {
      preferredModelId: 'gemini-4-hydrogen',
      nowMs: t0 + 30_000
    });

    // Weighted median of [100M, 100M, 1000M] is 100M; 1000M (> 3 * 100M) is rejected as outlier!
    let rec = tracker.getCalibrationRecord(account);
    expect(rec?.fiveHourTokens).toBe(100_000_000);
    expect(rec?.fiveHourCost).toBe(20.0);

    // Now switch model family to gemini-4-neon (higher cost per quota burn: $0.60 / 0.01 = $60)
    tracker.recordObservation(account, 13_000_000, 0.96, 1.0, 3.00, 'Gemini Models', undefined, {
      preferredModelId: 'gemini-4-neon',
      nowMs: t0 + 40_000
    });

    rec = tracker.getCalibrationRecord(account);
    expect(rec?.fiveHourCost).toBe(60.0);

    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test('readOnlyStorage avoids disk writes and reloads updates persisted by the primary writer', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-readonly-${Date.now()}-${Math.random()}`);
    const writer = new QuotaTracker({ storageDir: tmpDir, disableLocalLsFetch: true });
    const reader = new QuotaTracker({ storageDir: tmpDir, disableLocalLsFetch: true, readOnlyStorage: true });
    const account = 'ro@example.com';

    // Reader must not create calibration or baseline files even when observing active summaries
    reader.setLatestQuotaSummaryForTesting({
      response: {
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              { bucketId: 'g-5h', displayName: '5h', window: '5h', remainingFraction: 0.80, resetTime: new Date(Date.now() + 3600_000).toISOString() }
            ]
          }
        ]
      }
    });
    const roCapBefore = reader.getAccountQuotaCapacity(account, 1_000_000, 1_000_000, 10_000_000, 5.0, 1.0, 1.0, true, 'gemini-4-hydrogen');
    expect(roCapBefore.status).toBe('calibrating');
    expect(fs.existsSync(path.join(tmpDir, 'quota_calibration.json'))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, 'quota_baselines.json'))).toBe(false);

    // Writer calibrates and persists to disk
    writer.recordObservation(account, 10_000_000, 0.90, 0.95, 10.0, 'Gemini Models');
    writer.recordObservation(account, 12_000_000, 0.88, 0.95, 11.0, 'Gemini Models');
    expect(fs.existsSync(path.join(tmpDir, 'quota_calibration.json'))).toBe(true);

    // Reader refreshes from disk when file mtime/state changes
    const readerFresh = new QuotaTracker({ storageDir: tmpDir, disableLocalLsFetch: true, readOnlyStorage: true });
    const roCapAfter = readerFresh.getAccountQuotaCapacity(account, 2_000_000, 2_000_000, 12_000_000, 11.0, 1.0, 1.0, true, 'gemini-4-hydrogen');
    expect(roCapAfter.status).toBe('calibrated');
    expect(roCapAfter.fiveHourTokens).toBe(100_000_000);
    expect(roCapAfter.fiveHourCost).toBe(50.0);

    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test('resets baseline on small quota recovery (<5%) even without resetTime', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-small-recovery-${Date.now()}-${Math.random()}`);
    const tracker = new QuotaTracker({ storageDir: tmpDir });
    const account = 'recovery@example.com';

    // Prior window ends at 0.96 remaining
    tracker.recordObservation(account, 10_000_000, 0.96, 0.98, 10.0, 'Gemini Models');
    // Window resets to 1.00 (+0.04 < 0.05) with resetTime omitted
    tracker.recordObservation(account, 10_000_000, 1.0, 0.98, 10.0, 'Gemini Models');
    // New window consumes 5% (1.00 -> 0.95) with 5M tokens, $1.00 -> true capacity is 100M / $20
    tracker.recordObservation(account, 15_000_000, 0.95, 0.98, 11.0, 'Gemini Models');

    const rec = tracker.getCalibrationRecord(account);
    expect(rec?.fiveHourTokens).toBe(100_000_000);
    expect(rec?.fiveHourCost).toBe(20.0);

    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test('guards against external drain >=2% with sub-threshold local tokens and persists extrapolated physical lower bound', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-ext-lb-${Date.now()}-${Math.random()}`);
    const tracker = new QuotaTracker({ storageDir: tmpDir, externalDrainGraceMs: 60_000 });
    const account = 'GuardCase@example.com';
    const t0 = 1_796_100_000_000;
    const reset5h = new Date(t0 + 4 * 3600_000).toISOString();

    tracker.recordObservation(account, 10_000_000, 0.90, 0.95, 10.0, 'Gemini Models', undefined, {
      resetTime5h: reset5h,
      nowMs: t0
    });

    // External drain of 5% while local had only 20k tokens (< minDeltaTokens 80k) must enter pending grace
    tracker.recordObservation(account, 10_020_000, 0.85, 0.95, 10.04, 'Gemini Models', undefined, {
      resetTime5h: reset5h,
      nowMs: t0 + 1000
    });
    expect(tracker.hasPendingDrain(account.toLowerCase())).toBe(true);

    // After grace expires without catch-up, external drain resets baseline cleanly
    tracker.recordObservation(account, 10_020_000, 0.85, 0.95, 10.04, 'Gemini Models', undefined, {
      resetTime5h: reset5h,
      nowMs: t0 + 65_000
    });
    expect(tracker.hasPendingDrain(account)).toBe(false);
    expect(tracker.getCalibrationRecord(account)).toBeUndefined();

    // Case-insensitive calibration record reuse + extrapolated lower bound when currCap >= used but < used / usedFrac
    tracker.recordObservation(account.toLowerCase(), 11_020_000, 0.80, 0.95, 11.04, 'Gemini Models', undefined, {
      resetTime5h: reset5h,
      nowMs: t0 + 70_000
    });
    expect(tracker.getCalibrationRecord(account)?.fiveHourCost).toBe(20.0);

    // At 40% remaining (60% used), usedCost = $18 (< $20 directly, but 18 / 0.60 = $30 physical lower bound!)
    tracker.setLatestQuotaSummaryForTesting({
      response: {
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              { bucketId: 'g-5h', displayName: '5h', window: '5h', remainingFraction: 0.40, resetTime: reset5h }
            ]
          }
        ]
      }
    });
    const cap = tracker.getAccountQuotaCapacity(
      account,
      18_000_000,
      18_000_000,
      undefined,
      undefined,
      18.0,
      18.0,
      true,
      'gemini-4-hydrogen'
    );
    expect(cap.fiveHourCost).toBe(30.0);
    expect(cap.fiveHourTokens).toBe(30_000_000);

    // Next cycle with 0 used must not regress below the persisted physical lower bound
    const capNext = tracker.getAccountQuotaCapacity(account, 0, 0, undefined, undefined, 0, 0, true, 'gemini-4-hydrogen');
    expect(capNext.fiveHourCost).toBeGreaterThanOrEqual(30.0);

    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test('reports zero window usage when bucket is 100% full without resetTime and honors live CLI model group', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-full-reset-${Date.now()}-${Math.random()}`);
    const quotaTracker = new QuotaTracker({ storageDir: tmpDir });
    const accountTracker = new AccountTracker({
      storageDir: tmpDir,
      resolveAuthoritativeAccount: () => 'cli-dev@example.com'
    });

    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    // CLI reports full 1.0 Gemini bucket without resetTime, while active model is Gemini
    quotaTracker.ingestQuotaSnapshot({
      source: 'cli',
      email: 'cli-dev@example.com',
      modelId: 'gemini-4-hydrogen',
      timestamp: nowMs,
      quota: {
        'gemini-5h': { remaining_fraction: 1.0 }
      }
    });

    const entry: CacheEntry = {
      sig: 's-full',
      inTok: 1_000_000,
      outTok: 100_000,
      cacheRead: 0,
      thinkTok: 0,
      ttft: 1,
      stream: 1,
      reqCount: 1,
      lastModified: nowMs,
      dailyAccountStats: {
        '2026-12-01': {
          'cli-dev@example.com': {
            account: 'cli-dev@example.com',
            inTok: 1_000_000,
            outTok: 100_000,
            cacheRead: 0,
            thinkTok: 0,
            requests: 1,
            cost: 4.5,
            conversationIds: ['c-full']
          }
        }
      },
      recentAccountSteps: [
        // Step from 2 hours ago (expired window before reset)
        { ts: nowSec - 7200, acc: 'cli-dev@example.com', modelId: 'gemini-4-hydrogen', tokens: 1_100_000, cost: 4.5 }
      ]
    };

    const overview = buildGlobalOverview({
      summaries: [
        {
          conversationId: 'c-full',
          title: 'Full',
          stepCount: 1,
          lastModifiedTime: new Date(nowMs).toISOString(),
          projectId: 'p1',
          agentName: '',
          workspaceUris: '',
          status: 'done',
          parentConversationId: '',
          nestingDepth: 0
        }
      ],
      sessionTree: buildSessionTreeIndex([]),
      entries: new Map([['c-full', entry]]),
      accountTracker,
      quotaTracker,
      homeDir: tmpDir
    });

    const acc = overview.accountDistribution?.find((a) => a.account === 'cli-dev@example.com');
    expect(acc?.quotaCapacity?.fiveHourFraction).toBe(1.0);
    expect(acc?.quotaCapacity?.fiveHourUsed).toBe(0);
    expect(acc?.quotaCapacity?.fiveHourUsedCost).toBe(0);

    accountTracker.close();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test('does not overwrite cycle observations when deltaQ is zero and resists single small model-tag hijack', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-deltaq-guard-${Date.now()}-${Math.random()}`);
    const tracker = new QuotaTracker({ storageDir: tmpDir });
    const account = 'guard@example.com';
    const t0 = 1_796_100_000_000;
    const reset5h = new Date(t0 + 4 * 3600_000).toISOString();

    // Baseline + clean 10% cycle burn ($1.50 / 0.10 = $15)
    tracker.recordObservation(account, 10_000_000, 1.0, 1.0, 0, 'Gemini Models', undefined, {
      resetTime5h: reset5h,
      preferredModelId: 'gemini-4-hydrogen',
      nowMs: t0
    });
    tracker.recordObservation(account, 15_000_000, 0.90, 0.975, 1.5, 'Gemini Models', undefined, {
      resetTime5h: reset5h,
      preferredModelId: 'gemini-4-hydrogen',
      nowMs: t0 + 60_000
    });

    // Local tokens/cost rise while remote quota fraction stays frozen at 0.90 (deltaQ = 0)
    tracker.recordObservation(account, 25_000_000, 0.90, 0.975, 6.5, 'Gemini Models', undefined, {
      resetTime5h: reset5h,
      preferredModelId: 'gemini-4-hydrogen',
      nowMs: t0 + 120_000
    });

    const rec = tracker.getCalibrationRecord(account);
    expect(rec?.recentCycles?.length).toBe(1);
    expect(rec?.recentCycles?.[0].usedTokens).toBe(5_000_000);
    expect(rec?.recentCycles?.[0].measuredCapacityCost).toBe(15.0);
    expect(rec?.fiveHourCost).toBe(15.0);

    // Sub-threshold (< 0.008) 5h transition with a new model tag must not trigger or hijack calibration
    const account2 = 'hijack@example.com';
    tracker.recordObservation(account2, 0, 1.0, 1.0, 0, 'Gemini Models', undefined, { nowMs: t0 });
    tracker.recordObservation(account2, 2_000_000, 0.98, 1.0, 0.6, 'Gemini Models', undefined, { nowMs: t0 + 10_000 }); // $30
    tracker.recordObservation(account2, 4_000_000, 0.96, 1.0, 1.2, 'Gemini Models', undefined, { nowMs: t0 + 20_000 }); // $30
    tracker.recordObservation(account2, 5_500_000, 0.956, 1.0, 2.5, 'Gemini Models', undefined, {
      preferredModelId: 'gemini-4-neon',
      nowMs: t0 + 30_000
    }); // deltaQ=0.004 (< 0.008) -> ignored

    expect(tracker.getCalibrationRecord(account2)?.fiveHourCost).toBe(30.0);

    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test('does not over-extrapolate physical lower bound when remainingFraction > 0.50 or resetTime is missing', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-lb-safe-${Date.now()}-${Math.random()}`);
    const tracker = new QuotaTracker({ storageDir: tmpDir });
    const account = 'lbsafe@example.com';
    const resetWk = new Date(Date.now() + 5 * 86400_000).toISOString();

    tracker.recordObservation(account, 10_000_000, 0.90, 0.90, 10.0, 'Gemini Models', undefined, {
      resetTimeWeekly: resetWk
    });
    tracker.recordObservation(account, 11_200_000, 0.88, 0.88, 11.2, 'Gemini Models', undefined, {
      resetTimeWeekly: resetWk
    }); // 5h: $60, weekly: $60 (2% burn meets bucket threshold)

    // With remainingFraction = 0.84 (> 0.50) and unaligned sliding window cost $24 (< $60 direct),
    // must NOT extrapolate $24 / 0.16 = $150!
    tracker.setLatestQuotaSummaryForTesting({
      response: {
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              { bucketId: 'g-5h', displayName: '5h', window: '5h', remainingFraction: 0.88, resetTime: '' },
              { bucketId: 'g-wk', displayName: 'Weekly', window: 'weekly', remainingFraction: 0.84, resetTime: resetWk }
            ]
          }
        ]
      }
    });

    const cap = tracker.getAccountQuotaCapacity(
      account,
      1_000_000,
      24_000_000,
      11_200_000,
      11.2,
      0.6,
      24.0,
      true,
      'gemini-4-hydrogen'
    );
    expect(cap.sevenDayCost).toBe(60.0);

    // Even when remainingFraction <= 0.50, missing resetTime must block extrapolation
    tracker.setLatestQuotaSummaryForTesting({
      response: {
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              { bucketId: 'g-wk', displayName: 'Weekly', window: 'weekly', remainingFraction: 0.40, resetTime: '' }
            ]
          }
        ]
      }
    });
    const capNoReset = tracker.getAccountQuotaCapacity(
      account,
      1_000_000,
      24_000_000,
      11_200_000,
      11.2,
      0.6,
      24.0,
      true,
      'gemini-4-hydrogen'
    );
    expect(capNoReset.sevenDayCost).toBe(60.0);

    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  test('preserves per-group cycle anchors across temporary group switches and recleans dirty calibration files on load', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-reclean-${Date.now()}-${Math.random()}`);
    fs.mkdirSync(tmpDir, { recursive: true });

    const tracker = new QuotaTracker({ storageDir: tmpDir });
    const account = 'groupswitch@example.com';
    const t0 = 1_796_100_000_000;
    const resetGem = new Date(t0 + 4 * 3600_000).toISOString();
    const resetClaude = new Date(t0 + 4 * 3600_000).toISOString();

    // Start Gemini cycle at 1.0 -> burn 2% (below CYCLE_MIN_USED_FRACTION = 0.03)
    tracker.recordObservation(account, 10_000_000, 1.0, 1.0, 0, 'Gemini Models', undefined, {
      resetTime5h: resetGem,
      preferredModelId: 'gemini-4-hydrogen',
      nowMs: t0
    });
    tracker.recordObservation(account, 11_000_000, 0.98, 1.0, 0.4, 'Gemini Models', undefined, {
      resetTime5h: resetGem,
      preferredModelId: 'gemini-4-hydrogen',
      nowMs: t0 + 30_000
    });

    // Temporarily switch to Claude group, then switch back to Gemini and burn another 2% (total 4% >= 3%)
    tracker.recordObservation(account, 11_000_000, 0.90, 0.95, 0.4, 'Claude and GPT models', undefined, {
      resetTime5h: resetClaude,
      preferredModelId: 'claude-sonnet-4-6',
      nowMs: t0 + 60_000
    });
    tracker.recordObservation(account, 12_000_000, 0.96, 1.0, 0.8, 'Gemini Models', undefined, {
      resetTime5h: resetGem,
      preferredModelId: 'gemini-4-hydrogen',
      nowMs: t0 + 90_000
    });

    const gemRec = tracker.getCalibrationRecord(account);
    expect(gemRec?.recentCycles?.some((c) => c.groupName === 'Gemini Models' && Math.abs(c.usedFraction - 0.04) < 1e-6)).toBe(true);

    // Now test load-time recleaning of sub-threshold transitions and cross-check-corrupted cycles
    const now = Date.now();
    const recleanDir = path.join(os.tmpdir(), `aura-reclean-disk-${now}-${Math.random()}`);
    fs.mkdirSync(recleanDir, { recursive: true });
    const calPath = path.join(recleanDir, 'quota_calibration.json');
    fs.writeFileSync(
      calPath,
      JSON.stringify(
        {
          'dirty@example.com': {
            fiveHourTokens: 380_000_000,
            sevenDayTokens: 250_000_000,
            fiveHourCost: 347.56,
            sevenDayCost: 145.19,
            sampleCount5h: 10,
            sampleCountWeekly: 10,
            lastUpdated: now,
            activeGroupId: 'Gemini Models',
            byGroup: {
              'Gemini Models': {
                fiveHourTokens: 380_000_000,
                sevenDayTokens: 250_000_000,
                fiveHourCost: 347.56,
                sevenDayCost: 145.19,
                sampleCount5h: 10,
                sampleCountWeekly: 10,
                lastUpdated: now
              }
            },
            recentCycles: [
              {
                cycleKey: 'Gemini Models:5h:2026-12-01T11:05:03Z',
                windowType: '5h',
                groupName: 'Gemini Models',
                resetTime: '2026-12-01T11:05:03Z',
                timestamp: now - 3600_000,
                anchorFraction: 0.70,
                currFraction: 0.55,
                usedFraction: 0.15,
                usedTokens: 8_500_000,
                usedCost: 10.0,
                measuredCapacityTokens: 56_666_667,
                measuredCapacityCost: 66.67,
                modelFamily: 'gemini-4-hydrogen'
              },
              {
                cycleKey: 'Gemini Models:5h:2026-12-02T11:05:03Z',
                windowType: '5h',
                groupName: 'Gemini Models',
                resetTime: '2026-12-02T11:05:03Z',
                timestamp: now - 1000,
                anchorFraction: 1,
                currFraction: 0.85,
                usedFraction: 0.15,
                usedTokens: 7_500_000,
                usedCost: 2.25,
                measuredCapacityTokens: 50_000_000,
                measuredCapacityCost: 15.0,
                modelFamily: 'gemini-4-hydrogen'
              }
            ],
            recentTransitions: [
              {
                timestamp: now - 5000,
                account: 'dirty@example.com',
                windowType: '5h',
                prevFraction: 0.90,
                currFraction: 0.89,
                deltaFraction: 0.01,
                deltaTokens: 500_000,
                deltaCost: 0.15,
                measuredCapacityTokens: 50_000_000,
                measuredCapacityCost: 15.0,
                groupName: 'Gemini Models'
              },
              {
                timestamp: now - 4000,
                account: 'dirty@example.com',
                windowType: '5h',
                prevFraction: 0.89,
                currFraction: 0.88,
                deltaFraction: 0.01,
                deltaTokens: 500_000,
                deltaCost: 0.15,
                measuredCapacityTokens: 50_000_000,
                measuredCapacityCost: 15.0,
                groupName: 'Gemini Models'
              },
              {
                timestamp: now - 3000,
                account: 'dirty@example.com',
                windowType: '5h',
                prevFraction: 0.88,
                currFraction: 0.87,
                deltaFraction: 0.01,
                deltaTokens: 500_000,
                deltaCost: 0.15,
                measuredCapacityTokens: 50_000_000,
                measuredCapacityCost: 15.0,
                groupName: 'Gemini Models'
              },
              {
                timestamp: now - 2000,
                account: 'dirty@example.com',
                windowType: '5h',
                prevFraction: 0.277,
                currFraction: 0.2735,
                deltaFraction: 0.0035, // sub-threshold noise (< 0.008)
                deltaTokens: 1_400_000,
                deltaCost: 1.28,
                measuredCapacityTokens: 400_000_000,
                measuredCapacityCost: 365.71,
                groupName: 'Gemini Models',
                modelFamily: 'gemini-4-neon'
              }
            ]
          }
        },
        null,
        2
      ),
      'utf8'
    );

    const cleanedTracker = new QuotaTracker({ storageDir: recleanDir, disableLocalLsFetch: true });
    const cleanedRec = cleanedTracker.getCalibrationRecord('dirty@example.com');
    expect(cleanedRec?.recentTransitions?.length).toBe(3);
    expect(cleanedRec?.recentCycles?.length).toBe(1);
    expect(cleanedRec?.fiveHourCost).toBe(15.0);
    expect(cleanedRec?.fiveHourTokens).toBe(50_000_000);
    expect(cleanedRec?.byGroup?.['Gemini Models']?.fiveHourCost).toBe(15.0);

    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(recleanDir, { recursive: true, force: true });
    } catch {}
  });

  test('isolates samples strictly per bucket resetTime and stays calibrating when current bucket evidence is insufficient or contradictory', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-bucket-iso-${Date.now()}-${Math.random()}`);
    const tracker = new QuotaTracker({ storageDir: tmpDir });
    const account = 'bucket@example.com';
    const t0 = 1_796_100_000_000;
    const reset1 = new Date(t0 + 4 * 3600_000).toISOString();
    const reset2 = new Date(t0 + 9 * 3600_000).toISOString();
    const resetWk = new Date(t0 + 6 * 86400_000).toISOString();

    // Bucket 1: $30 5h capacity
    tracker.recordObservation(account, 0, 1.0, 1.0, 0, 'Gemini Models', undefined, {
      resetTime5h: reset1,
      resetTimeWeekly: resetWk,
      nowMs: t0
    });
    tracker.recordObservation(account, 1_500_000, 0.95, 0.98, 1.5, 'Gemini Models', undefined, {
      resetTime5h: reset1,
      resetTimeWeekly: resetWk,
      nowMs: t0 + 60_000
    });
    expect(tracker.getCalibrationRecord(account)?.fiveHourCost).toBe(30.0);
    expect(tracker.getCalibrationRecord(account)?.sevenDayCost).toBe(75.0);

    // Bucket 2 starts (backend changed 5h quota from $30 -> $20):
    // First turn only burns 1% (< 2% bucket threshold) -> must stay calibrating (not leak Bucket 1's $30 or emit noisy 1% estimate)
    tracker.recordObservation(account, 1_500_000, 1.0, 0.98, 1.5, 'Gemini Models', undefined, {
      resetTime5h: reset2,
      resetTimeWeekly: resetWk,
      nowMs: t0 + 5 * 3600_000
    });
    expect(tracker.getCalibrationRecord(account)?.fiveHourCost).toBeUndefined();
    expect(tracker.getCalibrationRecord(account)?.sevenDayCost).toBe(75.0); // weekly bucket unchanged

    tracker.recordObservation(account, 1_700_000, 0.99, 0.98, 1.7, 'Gemini Models', undefined, {
      resetTime5h: reset2,
      resetTimeWeekly: resetWk,
      nowMs: t0 + 5 * 3600_000 + 30_000
    });
    expect(tracker.getCalibrationRecord(account)?.fiveHourCost).toBeUndefined(); // 1% < 2%

    // Burn another 1.5% in Bucket 2 (total 2.5% >= 2%, $0.50 / 0.025 = $20.00) -> immediately reflects $20.00 without Bucket 1 inertia
    tracker.recordObservation(account, 2_000_000, 0.975, 0.97, 2.0, 'Gemini Models', undefined, {
      resetTime5h: reset2,
      resetTimeWeekly: resetWk,
      nowMs: t0 + 5 * 3600_000 + 60_000
    });
    expect(tracker.getCalibrationRecord(account)?.fiveHourCost).toBe(20.0);

    // Contradictory 2-sample bucket (> 1.8x spread, below 3% cycle threshold) must remain calibrating
    const splitAcc = 'contradict@example.com';
    tracker.recordObservation(splitAcc, 0, 1.0, 1.0, 0, 'Gemini Models', undefined, {
      resetTime5h: reset1,
      nowMs: t0
    });
    tracker.recordObservation(splitAcc, 300_000, 0.99, 1.0, 0.1, 'Gemini Models', undefined, {
      resetTime5h: reset1,
      nowMs: t0 + 10_000
    }); // $10 (1%)
    tracker.recordObservation(splitAcc, 900_000, 0.978, 1.0, 0.58, 'Gemini Models', undefined, {
      resetTime5h: reset1,
      nowMs: t0 + 20_000
    }); // $40 (1.2%, total 2.2% < 3% cycle, 4x spread!)
    expect(tracker.getCalibrationRecord(splitAcc)?.fiveHourCost).toBeUndefined();

    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });
});
