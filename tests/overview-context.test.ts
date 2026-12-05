import { describe, expect, test } from 'bun:test';
import {
  buildOverviewContextHtml,
  formatContextTokens
} from '../src/injection/overview-context';
import { applyLiveContextTotals } from '../src/shared/context-meta';
import { summarizeCacheHealth } from '../src/shared/cache-health';
import type { ContextBreakdownData } from '../src/types';

const sample: ContextBreakdownData = {
  usedTokens: 139_700,
  limitTokens: 500_000,
  freeTokens: 360_300,
  usedPct: 27.9,
  loadedSkills: ['gh', 'plugin'],
  loadedMcpServers: ['StitchMCP'],
  loadedAgents: ['self'],
  categories: [
    {
      id: 4,
      key: 'mcp_tools',
      label: 'Mcp Tools',
      tokens: 82_100,
      pct: 16.4,
      items: [{ name: 'mcp_servers', tokens: 82_100 }]
    },
    {
      id: 2,
      key: 'system_tools',
      label: 'Tools',
      tokens: 45_700,
      pct: 9.1,
      items: [{ name: '<read_file>', tokens: 254 }]
    }
  ]
};

describe('overview context card', () => {
  test('formatContextTokens compacts values', () => {
    expect(formatContextTokens(0)).toBe('0');
    expect(formatContextTokens(950)).toBe('950');
    expect(formatContextTokens(5_200)).toBe('5.2K');
    expect(formatContextTokens(500_000)).toBe('500K');
    expect(formatContextTokens(1_500_000)).toBe('1.5M');
  });

  test('renders summary, bar segments, rows and free space', () => {
    const html = buildOverviewContextHtml(sample, 'default', false, new Set());
    expect(html).toContain('28% used');
    expect(html).toContain('139.7K / 500K');
    expect(html).toContain('MCP tools');
    expect(html).toContain('System tools');
    expect(html).toContain('Free space');
    expect(html).toContain('360.3K');
    expect((html.match(/ag-ov-ctx-seg"/g) ?? []).length).toBe(2);
    expect(html).not.toContain('ag-ov-ctx-sublist');
    expect(html).not.toContain('ag-ov-ctx-divider');
    expect(html).not.toContain('Heaviest turns');
    expect(html).not.toContain('drawer:messages');
    expect(html).toContain('drawer:mcp');
    expect(html).toContain('drawer:tools');
    expect(html).toContain('drawer:skills');
    expect(html).toContain('drawer:agents');

    const withChat: ContextBreakdownData = {
      ...sample,
      categories: [
        ...sample.categories,
        {
          id: 1,
          key: 'system_prompt',
          label: 'System Prompt',
          tokens: 3_500,
          pct: 0.7,
          items: [{ name: '<artifacts>', tokens: 1_300 }]
        },
        {
          id: 3,
          key: 'memory_files',
          label: 'Rules',
          tokens: 11_400,
          pct: 2.2,
          items: [{ name: 'user_rules', tokens: 11_400 }]
        },
        {
          id: 5,
          key: 'skills',
          label: 'Skills',
          tokens: 5_900,
          pct: 1.2,
          items: [{ name: 'skills', tokens: 5_900 }]
        },
        {
          id: 6,
          key: 'custom_agents',
          label: 'Subagents',
          tokens: 2_900,
          pct: 0.6,
          items: [{ name: 'subagents', tokens: 2_900 }]
        },
        {
          id: 9,
          key: 'plugins',
          label: 'Plugins',
          tokens: 1_600,
          pct: 0.3,
          items: [{ name: 'featured_plugins', tokens: 1_600 }]
        },
        {
          id: 7,
          key: 'chat_messages',
          label: 'Chat Messages',
          tokens: 11_900,
          pct: 2.4,
          items: [{ name: '6: GENERIC', tokens: 7_300 }]
        }
      ]
    };
    const chatHtml = buildOverviewContextHtml(withChat, 'default', false, new Set());
    expect(chatHtml).toContain('drawer:prompt');
    expect(chatHtml).toContain('data-ag-ctx-action="open-settings" data-ag-ctx-section="Rules"');
    expect(chatHtml).toContain('data-ag-ctx-action="open-settings" data-ag-ctx-section="Skills"');
    expect(chatHtml).toContain('data-ag-ctx-action="open-settings" data-ag-ctx-section="Plugins"');
    expect(chatHtml).toContain('<div class="ag-ov-ctx-row"><span class="ag-ov-ctx-dot" style="background-color:#D97757"></span><span class="ag-ov-ctx-lbl">Chat messages</span>');
    expect(chatHtml).not.toContain('cat:chat_messages');
    expect(chatHtml).not.toContain('drawer:messages');
    expect(chatHtml).not.toContain('Heaviest turns');
  });

  test('unifies context usage, pct and free space with live API ctxTok/ctxPct', () => {
    const localHeavy: ContextBreakdownData = {
      ...sample,
      usedTokens: 173_100,
      limitTokens: 512_000,
      freeTokens: 338_900,
      usedPct: 33.8
    };
    const unified = applyLiveContextTotals(localHeavy, 166_000, 32);
    expect(unified.usedTokens).toBe(166_000);
    expect(unified.usedPct).toBe(32);
    expect(unified.freeTokens).toBe(346_000);

    const html = buildOverviewContextHtml(unified, 'default', false, new Set());
    expect(html).not.toContain('>32%<');
    expect(html).toContain('32% used');
    expect(html).toContain('166K / 512K');
    expect(html).toContain('346K');
    expect(html).toContain('67.6%');
    expect(html).not.toContain('173.1K');
    expect(html).not.toContain('33.8%');
  });

  test('expands lower drawers on demand and escapes names', () => {
    const html = buildOverviewContextHtml(sample, 'default', false, new Set(['drawer:tools']));
    expect(html).toContain('ag-ov-ctx-sublist');
    expect(html).toContain('&lt;read_file&gt;');
    expect(html).not.toContain('<read_file>');
    expect(html).toContain('data-ag-ctx-key="drawer:tools" aria-expanded="true"');
  });

  test('renders collapsed header only and localized empty state', () => {
    const collapsed = buildOverviewContextHtml(sample, 'zh-CN', true, new Set());
    expect(collapsed).toContain('上下文');
    expect(collapsed).not.toContain('ag-ov-ctx-body');

    const empty = buildOverviewContextHtml(null, 'zh-CN', false, new Set());
    expect(empty).toContain('发送消息后将展示');
  });
});

describe('overview cache hit block', () => {
  const step = (i: number, inTok: number, cacheRead: number) => ({
    idx: i,
    inTok,
    outTok: 100,
    cacheRead,
    ctx: inTok + cacheRead,
    thinkTok: 0,
    respTok: 100,
    ttft: 1,
    stream: 1,
    totDur: 2
  });

  test('summarizeCacheHealth classifies tiers, counts breaks and downsamples', () => {
    const steps = [
      step(0, 1000, 9000),
      step(1, 500, 9500),
      step(2, 9000, 1000),
      step(3, 800, 9200)
    ];
    const summary = summarizeCacheHealth(steps)!;
    expect(summary.turnCount).toBe(4);
    expect(summary.hits).toEqual([90, 95, 10, 92]);
    expect(summary.tiers).toEqual(['healthy', 'healthy', 'break', 'healthy']);
    expect(summary.breakCount).toBe(1);

    const many = Array.from({ length: 300 }, (_, i) => step(i, 1000, i === 150 ? 0 : 9000));
    const down = summarizeCacheHealth(many, 60)!;
    expect(down.hits.length).toBe(60);
    expect(down.turnCount).toBe(300);
    expect(down.tiers).toContain('break');
    expect(summarizeCacheHealth([])).toBeNull();
  });

  test('card renders minimal smooth cache curve, inline dots and break badge without title', () => {
    const cache = {
      health: { hits: [90, 95, 10, 92], tiers: ['healthy', 'healthy', 'break', 'healthy'] as const, turnCount: 4, breakCount: 1 },
      lastHitPct: 92,
      sessionHitPct: 71.3
    };
    const html = buildOverviewContextHtml(sample, 'default', false, new Set(), {
      ...cache,
      health: { ...cache.health, tiers: [...cache.health.tiers] }
    });
    expect(html).not.toContain('Cache hit');
    expect(html).not.toContain('ag-ov-ctx-cache-title');
    expect(html).not.toContain('ag-ov-ctx-strip');
    expect(html).not.toContain('ag-ov-ctx-spark-guide');
    expect(html).toContain('Cache 92% · Avg 71%');
    expect(html).toContain('1 break');
    expect(html).toContain('ag-ov-ctx-spark');
    expect(html).toContain('ag-ov-ctx-cache-dot is-break');
    expect(html).toContain('ag-ov-ctx-cache-dot is-latest');
    expect(html).toContain('data-ag-cache-hits="90,95,10,92"');
    expect(html).toContain('ag-ov-ctx-cache-head');
    expect(html).toContain('ag-ov-ctx-cache-readout');
    expect(html.indexOf('ag-ov-ctx-cache-readout')).toBeLessThan(
      html.indexOf('ag-ov-ctx-cache-break')
    );
    expect(html.indexOf('ag-ov-ctx-cache-break')).toBeLessThan(
      html.indexOf('ag-ov-ctx-cache-chart')
    );
    expect(buildOverviewContextHtml(sample, 'default', false, new Set(), null)).not.toContain('ag-ov-ctx-cache');
  });

  test('card header reuses host section title classes', () => {
    const html = buildOverviewContextHtml(sample, 'default', false, new Set());
    expect(html).toContain('agy-hover-label text-sm opacity-50 font-medium');
  });
});
