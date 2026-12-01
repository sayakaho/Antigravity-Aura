import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'bun:test';
import {
  extractActiveQuotaFractions,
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

    // Now calibrate active account legitimately
    tracker.recordObservation(activeAcc, 10_000_000, 0.85, 0.90, 10.0);
    tracker.recordObservation(activeAcc, 11_000_000, 0.83, 0.89, 11.0); // 1M tokens / 0.01 = 100M, $1.0 / 0.01 = $100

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

  test('auto-sanitizes runaway calibration values from disk on startup', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-sanitize-test-${Date.now()}`);
    fs.mkdirSync(tmpDir, { recursive: true });

    const corruptedFilePath = path.join(tmpDir, 'quota_calibration.json');
    const dirtyData = {
      'corrupted@example.com': {
        fiveHourTokens: 293773648,
        sevenDayTokens: 20964452619,
        fiveHourCost: 34.14,
        sevenDayCost: 3748.84, // Runaway value
        sampleCount5h: 7,
        sampleCountWeekly: 7,
        lastUpdated: Date.now(),
        history: [
          {
            timestamp: Date.now(),
            dateKey: '2026-11-16',
            sevenDayCost: 3748.84
          }
        ]
      }
    };
    fs.writeFileSync(corruptedFilePath, JSON.stringify(dirtyData, null, 2), 'utf8');

    // Startup QuotaTracker pointing to dirty storage
    const tracker = new QuotaTracker({ storageDir: tmpDir });
    const rec = tracker.getCalibrationRecord('corrupted@example.com');

    expect(rec).toBeDefined();
    // Seven day cost must have been clamped and sanitized back to reasonable baseline ($100)
    expect(rec?.sevenDayCost).toBe(100.0);
    expect(rec?.sevenDayTokens).toBeLessThanOrEqual(5_000_000_000);
    // History must have been purged of corrupted entry
    expect(rec?.history?.length).toBe(0);

    // Ensure cleaned file was written back to disk
    const saved = JSON.parse(fs.readFileSync(corruptedFilePath, 'utf8'));
    expect(saved['corrupted@example.com'].sevenDayCost).toBe(100.0);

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

  test('persists baselines across restarts and guards against external quota drain', () => {
    const tmpDir = path.join(os.tmpdir(), `aura-baseline-test-${Date.now()}-${Math.random()}`);
    const account = 'persist@example.com';

    const tracker1 = new QuotaTracker({ storageDir: tmpDir });
    tracker1.recordObservation(account, 10_000_000, 0.90, 0.95, 20.0);

    // Simulate external/cross-device drain: quota drops 5% with 0 local token increase
    tracker1.recordObservation(account, 10_000_000, 0.85, 0.95, 20.0);
    expect(tracker1.getCalibrationRecord(account)).toBeUndefined();

    // Restart tracker: baseline should restore at frac5h=0.85, tokens=10M, cost=20.0
    const tracker2 = new QuotaTracker({ storageDir: tmpDir });
    tracker2.recordObservation(account, 10_200_000, 0.84, 0.95, 20.25);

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

    // Simulate old recent step aging out of recentAccountSteps while new Gemini step (+500k, +$0.50) arrives
    // and quota drops 1% (0.90 -> 0.89). accountGroupTotals increases monotonically to 10.5M / $10.50.
    const entry2: CacheEntry = {
      ...entry1,
      accountGroupTotals: {
        'mono@example.com': {
          gemini: { tokens: 10_500_000, cost: 10.5 },
          other: { tokens: 5_000_000, cost: 20.0 }
        }
      },
      recentAccountSteps: [
        { ts: nowSec - 10, acc: 'mono@example.com', modelId: 'gemini-4-hydrogen', tokens: 500_000, cost: 0.5 }
      ]
    };

    quotaTracker.setLatestQuotaSummaryForTesting({
      response: {
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              { bucketId: 'g-5h', displayName: '5h', window: '5h', remainingFraction: 0.89, resetTime: reset5h },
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
});
