import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeAriaWiringMode,
  normalizeTooltipText
} from '../src/web/ui/tooltip';
import { computeChartTooltipAnchorPosition } from '../src/web/ui/chart-tooltip';

const WEB_ROOT = path.resolve(import.meta.dir, '..', 'src', 'web');

describe('Web Console Icon Tooltip Guidance & ARIA', () => {
  test('normalizeTooltipText collapses redundant whitespace cleanly', () => {
    expect(normalizeTooltipText('  Expand \n  Sidebar\t ')).toBe('Expand Sidebar');
    expect(normalizeTooltipText('')).toBe('');
  });

  test('computeAriaWiringMode skips duplicate accessible names, labels nameless controls, and describes supplementary hints', () => {
    // Identical name and tooltip -> none (prevents screen reader double-announcement)
    expect(computeAriaWiringMode('First page', 'First page')).toBe('none');
    expect(computeAriaWiringMode('  close inspector ', 'Close Inspector')).toBe('none');

    // Trigger without accessible name -> aria-labelledby
    expect(computeAriaWiringMode('', 'Terracotta')).toBe('labelledby');

    // Trigger with distinct accessible name -> aria-describedby
    expect(computeAriaWiringMode('Copy offline snapshot path', 'Copy path')).toBe('describedby');
    expect(computeAriaWiringMode('Collapse navigation sidebar', 'Collapse Sidebar')).toBe('describedby');

    // Empty tooltip text -> none
    expect(computeAriaWiringMode('Refresh', '   ')).toBe('none');
  });

  test('Web Console icon triggers use aura-tooltip instead of m3e-tooltip or native title', () => {
    const webIndex = fs.readFileSync(path.join(WEB_ROOT, 'index.ts'), 'utf8');
    const paginator = fs.readFileSync(path.join(WEB_ROOT, 'ui', 'paginator.ts'), 'utf8');
    const inspector = fs.readFileSync(path.join(WEB_ROOT, 'components', 'request-inspector.ts'), 'utf8');
    const prefs = fs.readFileSync(path.join(WEB_ROOT, 'views', 'preferences-view.ts'), 'utf8');

    expect(webIndex).not.toContain('m3e-tooltip');
    expect(webIndex).not.toContain('@m3e/web/tooltip');
    expect(webIndex).toContain('aura-tooltip');
    expect(webIndex).toContain('id="btn-brand-home"');
    expect(webIndex).toContain('id="rail-scheme-btn"');
    expect(webIndex).toContain('role="status"');
    expect(webIndex).not.toMatch(/\btitle="/);

    expect(paginator).toContain('<aura-tooltip for="pag-first"');
    expect(paginator).toContain('<aura-tooltip for="pag-prev"');
    expect(paginator).toContain('<aura-tooltip for="pag-next"');
    expect(paginator).toContain('<aura-tooltip for="pag-last"');

    expect(inspector).toContain('id="btn-close-inspector"');
    expect(inspector).toContain('<aura-tooltip for="btn-close-inspector"');

    expect(prefs).toContain('id="btn-copy-offline-path"');
    expect(prefs).toContain('<aura-tooltip for="btn-copy-offline-path"');
    expect(prefs).not.toMatch(/\btitle="/);

    const overviewView = fs.readFileSync(path.join(WEB_ROOT, 'views', 'overview-view.ts'), 'utf8');
    const heatmap = fs.readFileSync(path.join(WEB_ROOT, 'components', 'quota-heatmap.ts'), 'utf8');
    const timelineChart = fs.readFileSync(path.join(WEB_ROOT, 'ui', 'charts', 'timeline-chart.ts'), 'utf8');
    const speedChart = fs.readFileSync(path.join(WEB_ROOT, 'ui', 'charts', 'speed-trend-chart.ts'), 'utf8');
    const scatterChart = fs.readFileSync(path.join(WEB_ROOT, 'ui', 'charts', 'latency-scatter-chart.ts'), 'utf8');
    const modelDonutCard = fs.readFileSync(path.join(WEB_ROOT, 'ui', 'charts', 'model-donut-card.ts'), 'utf8');
    const mixEcoCard = fs.readFileSync(path.join(WEB_ROOT, 'ui', 'charts', 'mix-ecosystem-card.ts'), 'utf8');
    const accountDonutCard = fs.readFileSync(path.join(WEB_ROOT, 'ui', 'charts', 'account-donut-card.ts'), 'utf8');
    const projectDonutCard = fs.readFileSync(path.join(WEB_ROOT, 'ui', 'charts', 'project-donut-card.ts'), 'utf8');
    expect(overviewView).not.toMatch(/\btitle="/);
    expect(overviewView).not.toContain('m3e-tooltip');
    expect(projectDonutCard).toContain('<aura-tooltip for=${openBtnId}');
    expect(heatmap).not.toMatch(/\btitle="/);
    expect(timelineChart).not.toMatch(/\btitle:\s*\{\s*type:\s*String/);
    expect(speedChart).not.toMatch(/\btitle:\s*\{\s*type:\s*String/);
    expect(scatterChart).not.toMatch(/\btitle:\s*\{\s*type:\s*String/);
    expect(modelDonutCard).not.toMatch(/\btitle:\s*\{\s*type:\s*String/);
    expect(mixEcoCard).not.toMatch(/\btitle:\s*\{\s*type:\s*String/);
    expect(accountDonutCard).not.toMatch(/\btitle:\s*\{\s*type:\s*String/);
    expect(projectDonutCard).not.toMatch(/\btitle:\s*\{\s*type:\s*String/);
    expect(modelDonutCard).not.toMatch(/\btitle="/);
    expect(mixEcoCard).not.toMatch(/\btitle="/);
    expect(accountDonutCard).not.toMatch(/\btitle="/);
    expect(projectDonutCard).not.toMatch(/\btitle="/);
  });

  test('computeChartTooltipAnchorPosition anchors beside data element and flips left when near right edge', () => {
    // Prefers placing to the right of the hovered bar/point with 12px gap
    const rightSide = computeChartTooltipAnchorPosition({
      anchorLeft: 300,
      anchorRight: 320,
      anchorTop: 220,
      tipWidth: 200,
      tipHeight: 120,
      viewportWidth: 1200,
      viewportHeight: 800
    });
    expect(rightSide).toEqual({ x: 332, y: 220 });

    // Flips to the left of the hovered bar when right space is insufficient
    const leftSide = computeChartTooltipAnchorPosition({
      anchorLeft: 1120,
      anchorRight: 1140,
      anchorTop: 220,
      tipWidth: 200,
      tipHeight: 120,
      viewportWidth: 1200,
      viewportHeight: 800
    });
    expect(leftSide).toEqual({ x: 908, y: 220 });

    // Clamps top within viewport bounds near bottom
    const bottomClamped = computeChartTooltipAnchorPosition({
      anchorLeft: 400,
      anchorRight: 420,
      anchorTop: 760,
      tipWidth: 200,
      tipHeight: 120,
      viewportWidth: 1200,
      viewportHeight: 800
    });
    expect(bottomClamped).toEqual({ x: 432, y: 668 });
  });
});
