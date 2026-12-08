import { describe, expect, test } from 'bun:test';
import path from 'node:path';
import { readCssWithImportsSafe } from '../src/server/paths';
import {
  classifyThemeToken,
  diffHostTokens,
  extractAuraCoveredTokens,
  extractVarsFromStaticCss,
  isColorTokenCandidate
} from '../src/shared/theme-audit';

describe('Theme token mapping & audit engine', () => {
  test('theme.css covers full host surface, onyx, glass, semantic and SDK tokens via shared mapping', () => {
    const themeCss = readCssWithImportsSafe(
      path.resolve(import.meta.dir, '../src/injection/theme.css'),
      ''
    );
    const covered = extractAuraCoveredTokens(themeCss);

    const requiredCoreTokens = [
      '--background',
      '--foreground',
      '--content',
      '--shell',
      '--shell-canvas',
      '--sidebar',
      '--sidebar-secondary',
      '--sidebar-muted',
      '--sidebar-border',
      '--card',
      '--card-border',
      '--border',
      '--secondary',
      '--secondary-foreground',
      '--muted',
      '--muted-foreground',
      '--placeholder',
      '--popover',
      '--popover-foreground',
      '--onyx-frame',
      '--onyx-well',
      '--onyx-raised',
      '--onyx-selected',
      '--onyx-key',
      '--glass',
      '--glass-border',
      '--glass-highlight',
      '--scrim',
      '--color-background',
      '--color-shell',
      '--color-content',
      '--color-secondary',
      '--color-muted',
      '--color-overlay-default',
      '--sdk-color-surface',
      '--sdk-background-viewport'
    ];

    for (const token of requiredCoreTokens) {
      expect(covered.has(token)).toBe(true);
    }

    const preservedSemanticTokens = [
      '--link',
      '--color-link',
      '--code-foreground',
      '--color-code',
      '--primary',
      '--color-primary',
      '--cta'
    ];
    for (const token of preservedSemanticTokens) {
      expect(covered.has(token)).toBe(false);
    }
  });

  test('isColorTokenCandidate filters out layout metrics and static palettes', () => {
    expect(isColorTokenCandidate('--shell', '#FAFAFA')).toBe(true);
    expect(isColorTokenCandidate('--onyx-selected', 'color-mix(in srgb, var(--foreground) 6.5%, var(--sidebar))')).toBe(true);
    expect(isColorTokenCandidate('--sash-trace-width', 'calc(var(--card-radius) + 4px)')).toBe(false);
    expect(isColorTokenCandidate('--settled-content-width', 'calc(100vw - 256px)')).toBe(false);
    expect(isColorTokenCandidate('--sdk-spacing-md', '8px')).toBe(false);
    expect(isColorTokenCandidate('--color-red-500', '#de5555')).toBe(false);
    expect(isColorTokenCandidate('--ag-bg-base', '#FAF9F5')).toBe(false);
  });

  test('diffHostTokens reports core UI coverage and flags newly introduced host variables', () => {
    const mockHostVars = {
      '(html-inline)': {
        '--background': '#FFFFFF',
        '--shell': '#FAFAFA',
        '--onyx-raised': '#FFFFFF',
        '--new-host-surface': '#F5F5F7'
      },
      ':root, :host': {
        '--color-background': 'var(--background)',
        '--color-new-surface': 'var(--new-host-surface)'
      }
    };

    const auraCss = `
      html[data-ag-preset]:not([data-ag-preset="default"]) {
        --background: var(--ag-bg-base) !important;
        --shell: var(--ag-bg-shell) !important;
        --onyx-raised: var(--ag-bg-onyx-raised) !important;
        --color-background: var(--ag-bg-base) !important;
      }
    `;

    const report = diffHostTokens(mockHostVars, auraCss);
    expect(report.totalHostColorTokens).toBe(6);
    expect(report.coveredCount).toBe(4);
    expect(report.missingTokens.map((m) => m.name)).toEqual(['--color-new-surface', '--new-host-surface']);
    expect(classifyThemeToken('--onyx-raised')).toBe('onyx');
    expect(classifyThemeToken('--glass-border')).toBe('glass-overlay');
  });

  test('extractVarsFromStaticCss parses custom properties per selector', () => {
    const parsed = extractVarsFromStaticCss(`
      /* comment */
      :root { --background: #101010; --shell: #101010; }
      .dark .agy-shell { --shell-canvas: #000; }
    `);
    expect(parsed[':root']['--background']).toBe('#101010');
    expect(parsed['.dark .agy-shell']['--shell-canvas']).toBe('#000');
  });
});
