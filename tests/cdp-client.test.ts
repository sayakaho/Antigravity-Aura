import { describe, expect, test } from 'bun:test';
import { checkAndTriggerEarlyBootReload } from '../src/server/cdp-client';

describe('checkAndTriggerEarlyBootReload', () => {
  test('triggers a single Page.reload when early boot was missed and prevents duplicate reloads', async () => {
    const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
    const autoReloadedTargets = new Set<string>();
    const send = async (method: string, params?: Record<string, unknown>) => {
      calls.push({ method, params });
      if (method === 'Runtime.evaluate') {
        return { result: { result: { value: true } } };
      }
      return { result: {} };
    };

    const first = await checkAndTriggerEarlyBootReload('target-1', true, autoReloadedTargets, send);
    expect(first).toBe(true);
    expect(autoReloadedTargets.has('target-1')).toBe(true);
    expect(calls.map((c) => c.method)).toEqual(['Runtime.evaluate', 'Page.reload']);

    // Second invocation for the same targetId must be suppressed without CDP calls
    calls.length = 0;
    const second = await checkAndTriggerEarlyBootReload('target-1', true, autoReloadedTargets, send);
    expect(second).toBe(false);
    expect(calls.length).toBe(0);
  });

  test('skips reload when disabled or when page already intercepted early boot', async () => {
    const calls: Array<{ method: string }> = [];
    const autoReloadedTargets = new Set<string>();
    const send = async (method: string) => {
      calls.push({ method });
      return { result: { result: { value: false } } };
    };

    const disabledRes = await checkAndTriggerEarlyBootReload('target-2', false, autoReloadedTargets, send);
    expect(disabledRes).toBe(false);
    expect(calls.length).toBe(0);

    const earlyInterceptedRes = await checkAndTriggerEarlyBootReload(
      'target-2',
      true,
      autoReloadedTargets,
      send
    );
    expect(earlyInterceptedRes).toBe(false);
    expect(autoReloadedTargets.has('target-2')).toBe(false);
    expect(calls.map((c) => c.method)).toEqual(['Runtime.evaluate']);
  });
});
