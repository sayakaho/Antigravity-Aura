import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  getModelPricingRates,
  getPricingTooltipHtml,
  getPricingTooltipText,
  ModelPricingRegistry
} from '../src/shared/pricing';

describe('ModelPricingRegistry & Dynamic Online Rates', () => {
  test('resolves rates across Gemini, Claude, and GPT models while zeroing unknown models', () => {
    const pro = getModelPricingRates('gemini-2.5-pro');
    expect(pro.inputRate).toBeGreaterThan(0);
    expect(pro.outputRate).toBeGreaterThan(0);
    expect(pro.cacheRate).toBeGreaterThan(0);

    const flash = getModelPricingRates('gemini-3.8-flash-high');
    expect(flash.inputRate).toBeGreaterThan(0);
    expect(flash.outputRate).toBeGreaterThan(0);
    expect(flash.cacheRate).toBeGreaterThan(0);

    const neon = getModelPricingRates('gemini-4-neon-high');
    expect(neon.inputRate).toBeGreaterThan(0);
    expect(neon.outputRate).toBeGreaterThan(0);

    const hydrogen = getModelPricingRates('gemini-4-hydrogen-tiered-xhigh');
    expect(hydrogen.inputRate).toBeGreaterThan(0);
    expect(hydrogen.outputRate).toBeGreaterThan(0);

    const sonnet = getModelPricingRates('claude-3-5-sonnet');
    expect(sonnet.inputRate).toBeGreaterThan(0);
    expect(sonnet.outputRate).toBeGreaterThan(0);

    const opus = getModelPricingRates('claude-opus-4-6-thinking');
    expect(opus.inputRate).toBeGreaterThan(0);
    expect(opus.outputRate).toBeGreaterThan(0);

    const gpt4 = getModelPricingRates('gpt-4o');
    expect(gpt4.inputRate).toBeGreaterThan(0);

    const gptOss = getModelPricingRates('gpt-oss-120b-medium');
    expect(gptOss.inputRate).toBeGreaterThan(0);

    const deepseekFlash = getModelPricingRates('deepseek-v4.1-flash');
    expect(deepseekFlash.inputRate).toBeGreaterThan(0);
    expect(deepseekFlash.outputRate).toBeGreaterThan(0);

    const kimi = getModelPricingRates('kimi-k3.1-pro');
    expect(kimi.inputRate).toBeGreaterThan(0);

    const qwen = getModelPricingRates('qwen3.8-max');
    expect(qwen.inputRate).toBeGreaterThan(0);

    const opus55 = getModelPricingRates('claude-opus-5-5-high');
    expect(opus55.inputRate).toBeGreaterThan(0);

    const unknown = getModelPricingRates('unknown-model-xyz');
    expect(unknown.inputRate).toBe(0);
    expect(unknown.outputRate).toBe(0);
    expect(unknown.cacheRate).toBe(0);
  });

  test('resolves placeholder model IDs via fallback displayName or ingested GetAvailableModels map', () => {
    const registry = new ModelPricingRegistry(undefined, { skipBackgroundFetch: true });
    registry.ingestAvailableModelsResponse({
      response: {
        models: {
          model_placeholder_m529: {
            displayName: 'Gemini 4 Hydrogen (High)',
            model: 'gemini-4-hydrogen-high',
            maxTokens: 512000
          }
        }
      }
    });

    const byPlaceholder = registry.getModelPricingRates('model_placeholder_m529');
    expect(byPlaceholder.inputRate).toBeGreaterThan(0);

    const byFallbackName = registry.getModelPricingRates('model_placeholder_unknown', 'Claude Sonnet 4.6 (Thinking)');
    expect(byFallbackName.inputRate).toBeGreaterThan(0);
  });

  test('hydrates browser-side registry from server snapshot without reseller prefix pollution', () => {
    const server = new ModelPricingRegistry(undefined, { skipBackgroundFetch: true });
    server.ingestSnapshot({
      source: 'online',
      lastUpdated: 1795205000000,
      modelCount: 3,
      rates: {
        'gemini-4-neon': { inputRate: 3.1, outputRate: 15.5, cacheRate: 0.155 },
        'claude-opus-4-6': { inputRate: 5.0, outputRate: 25.0, cacheRate: 0.5 },
        'databricks/databricks-gemini-4-neon': { inputRate: 99, outputRate: 99, cacheRate: 9 }
      },
      availableModelIds: ['gemini-4-neon-high', 'claude-opus-4-6-thinking'],
      availableModelNames: {
        'gemini-4-neon-high': 'Gemini 4 Neon (High)'
      }
    });

    const snapshot = server.exportSnapshot(['gemini-4-neon-high', 'claude-opus-4-6-thinking']);
    expect(snapshot.source).toBe('online');
    expect(snapshot.rates['databricks/databricks-gemini-4-neon']).toBeUndefined();
    expect(snapshot.rates['gemini-4-neon-high']?.inputRate).toBe(3.1);
    expect(snapshot.rates['claude-opus-4-6-thinking']?.inputRate).toBe(5.0);

    const client = new ModelPricingRegistry(undefined, { skipBackgroundFetch: true });
    const ingested = client.ingestSnapshot(snapshot);
    expect(ingested).toBe(true);
    expect(client.getMetadata().source).toBe('online');
    expect(client.getModelPricingRates('gemini-4-neon-high').inputRate).toBe(3.1);
    expect(client.getModelPricingRates('claude-opus-4-6-thinking').outputRate).toBe(25.0);
  });

  test('formats tooltip text and HTML dynamically from actual models and falls back gracefully', () => {
    const tipDefault = getPricingTooltipText();
    expect(tipDefault).toContain('Commercial Model Pricing (per 1M tokens');

    const customModels = [
      {
        modelId: 'claude-opus-4-6-thinking',
        modelName: 'Claude Opus 4.6 (Thinking)',
        color: '#D97706',
        rates: { inputRate: 5.0, outputRate: 25.0, cacheRate: 0.5 },
        cost: 12.34
      },
      {
        modelId: 'gemini-4-hydrogen-high',
        modelName: 'Gemini 4 Hydrogen (High)',
        color: '#06B6D4',
        rates: { inputRate: 1.5, outputRate: 7.5, cacheRate: 0.075 },
        cost: 2.5
      }
    ];

    const tipText = getPricingTooltipText(customModels);
    expect(tipText).toContain('Claude Opus 4.6 (Thinking)');
    expect(tipText).toContain('Est. $12.34');
    expect(tipText).toContain('Gemini 4 Hydrogen (High)');

    const tipHtml = getPricingTooltipHtml(customModels);
    expect(tipHtml).toContain('Claude Opus 4.6 (Thinking)');
    expect(tipHtml).toContain('$12.34');
    expect(tipHtml).toContain('Source:');
  });

  test('ModelPricingRegistry instance can refresh online and tracks metadata', async () => {
    const registry = new ModelPricingRegistry();
    const metaBefore = registry.getMetadata();
    expect(metaBefore.modelCount).toBeGreaterThan(0);

    // Online fetch attempt (network resilience check)
    const success = await registry.fetchOnlinePricing(true);
    const metaAfter = registry.getMetadata();
    if (success) {
      expect(metaAfter.source).toBe('online');
      expect(metaAfter.modelCount).toBeGreaterThan(100);
    } else {
      expect(['fallback', 'cache']).toContain(metaAfter.source);
    }
  }, 15000);

  test('automatically strips arbitrary non-reseller vendor namespaces from disk cache and protects price tiers', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aura-pricing-test-'));
    try {
      const cachePath = path.join(tmpDir, 'model_pricing_cache.json');
      fs.writeFileSync(
        cachePath,
        JSON.stringify({
          cacheVersion: 2,
          source: 'online',
          lastUpdated: Date.now(),
          rates: {
            'minimax/minimax-m4': { inputRate: 0.8, outputRate: 3.1, cacheRate: 0.05 },
            'z-ai/glm-5.4': { inputRate: 1.4, outputRate: 4.4, cacheRate: 0.26 },
            '~google/gemini-hydrogen-latest': { inputRate: 9.9, outputRate: 9.9, cacheRate: 0.9 },
            'google/gemini-hydrogen-latest': { inputRate: 1.5, outputRate: 7.5, cacheRate: 0.075 },
            'bedrock/minimax-m4': { inputRate: 88, outputRate: 88, cacheRate: 8 }
          }
        }),
        'utf8'
      );

      const registry = new ModelPricingRegistry(tmpDir, { skipBackgroundFetch: true });

      const m4 = registry.getModelPricingRates('minimax-m4', 'Minimax M4');
      expect(m4.inputRate).toBe(0.8);
      expect(m4.outputRate).toBe(3.1);
      expect(m4.cacheRate).toBe(0.05);

      const m4Thinking = registry.getModelPricingRates('minimax-m4-thinking');
      expect(m4Thinking.inputRate).toBe(0.8);

      const m4Experimental = registry.getModelPricingRates('minimax-m4-experimental');
      expect(m4Experimental.inputRate).toBe(0.8);

      // Tier keywords like -flash must not fall back to the base model's rate
      const m4Flash = registry.getModelPricingRates('minimax-m4-flash');
      expect(m4Flash.inputRate).toBe(0);

      // Dot <-> hyphen version normalization
      const glmHyphen = registry.getModelPricingRates('glm-5-4');
      expect(glmHyphen.inputRate).toBe(1.4);

      // Official vendor/model overrides ~vendor/model alias
      const hydrogen = registry.getModelPricingRates('gemini-hydrogen-latest');
      expect(hydrogen.inputRate).toBe(1.5);

      // Snapshot exports normalized bare keys without leaking reseller entries
      const snapshot = registry.exportSnapshot(['minimax-m4']);
      expect(snapshot.rates['minimax-m4']?.inputRate).toBe(0.8);
      expect(snapshot.rates['glm-5.4']?.inputRate).toBe(1.4);
      expect(snapshot.rates['bedrock/minimax-m4']).toBeUndefined();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('skips network fetch when fresh online disk cache is loaded', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aura-pricing-fresh-cache-'));
    const origFetch = globalThis.fetch;
    let fetchCalls = 0;
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'model_pricing_cache.json'),
        JSON.stringify({
          cacheVersion: 2,
          source: 'online',
          lastUpdated: Date.now(),
          rates: {
            'custom/cached-model': { inputRate: 1.2, outputRate: 3.4, cacheRate: 0.12 }
          }
        }),
        'utf8'
      );

      globalThis.fetch = (async () => {
        fetchCalls += 1;
        throw new Error('should not fetch when disk cache is fresh');
      }) as unknown as typeof fetch;

      const registry = new ModelPricingRegistry(tmpDir, { skipBackgroundFetch: true });
      const ok = await registry.fetchOnlinePricing(false);
      expect(ok).toBe(true);
      expect(fetchCalls).toBe(0);
    } finally {
      globalThis.fetch = origFetch;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
