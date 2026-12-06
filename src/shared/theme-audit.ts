/**
 * Theme Token Extraction, Diff & Color Anomaly Analysis Utilities.
 */

export type ThemeTokenCategory =
  | 'core-surface'
  | 'onyx'
  | 'glass-overlay'
  | 'accent-semantic'
  | 'tailwind-alias'
  | 'vscode'
  | 'pdf-sdk'
  | 'editor-syntax'
  | 'other';

export interface MissingTokenEntry {
  name: string;
  category: ThemeTokenCategory;
  sampleValue: string;
  selectors: string[];
}

export interface ScopedOverrideEntry {
  name: string;
  selector: string;
  value: string;
}

export interface ThemeTokenDiffReport {
  totalHostColorTokens: number;
  coveredCount: number;
  missingCount: number;
  coveragePercent: number;
  coreUiTotal: number;
  coreUiCovered: number;
  coreUiMissing: MissingTokenEntry[];
  coreUiCoveragePercent: number;
  missingTokens: MissingTokenEntry[];
  scopedOverrides: ScopedOverrideEntry[];
}

const COLOR_VALUE_RE =
  /^(?:#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|oklab\(|color\(|color-mix\(|light-dark\()/i;

const COLOR_NAME_HINT_RE =
  /(?:background|foreground|bg|fg|color|border|card|sidebar|shell|content|glass|onyx|muted|secondary|primary|accent|popover|input|ring|scrim|placeholder|cta|link|surface|sash|row-bg|focus-ring|shadow)/i;

const NON_THEME_PREFIXES = [
  '--ag-',
  '--tw-',
  '--rt-',
  '--ease-',
  '--font-',
  '--default-font-',
  '--default-mono-',
  '--text-',
  '--tracking-',
  '--leading-',
  '--radius-',
  '--spacing',
  '--max-',
  '--md-table-',
  '--strip-',
  '--split-',
  '--pane-',
  '--overview-',
  '--conversation-',
  '--sash-line-top',
  '--sash-trace-width',
  '--settled-content-width',
  '--card-gap',
  '--card-radius',
  '--nux-composer-radius',
  '--height',
  '--sidebar-width'
];

const NON_COLOR_SDK_RE =
  /^--sdk-(?:spacing|padding|margin|width|height|size|font-size|font-weight|font-family|line-height|border-width|border-radius|z-index|toolbar-(?:padding|gap|margin|min-height|section|btn|page|zoom|separator|icon|search-(?:btn|min|expanded|icon|input|nav)|legacy)|sidebar-(?:padding|margin|width|border-radius)|thumbnail-(?:gap|width|height)|button-(?:padding|disabled-opacity)|nav-(?:button-border-(?:width|radius)|input)|scrollbar-(?:width|track|btn|thumb-(?:border-radius|min-height)|indicator-(?:width|height|border-radius|offset)|search-indicator|popover-(?:min-width|width|max-height)))/;

const STATIC_PALETTE_PREFIXES = [
  '--color-red-',
  '--color-orange-',
  '--color-amber-',
  '--color-yellow-',
  '--color-green-',
  '--color-emerald-',
  '--color-teal-',
  '--color-cyan-',
  '--color-sky-',
  '--color-blue-',
  '--color-indigo-',
  '--color-violet-',
  '--color-purple-',
  '--color-pink-',
  '--color-rose-',
  '--color-slate-',
  '--color-gray-',
  '--color-zinc-',
  '--color-neutral-',
  '--color-black',
  '--color-white',
  '--color-orange',
  '--color-gold',
  '--color-green',
  '--color-window-close',
  '--chart-',
  '--session-speaker-'
];

/**
 * Determines whether a host CSS custom property represents a themeable color/surface token.
 */
export function isColorTokenCandidate(propName: string, rawValue: string): boolean {
  if (!propName.startsWith('--')) return false;
  if (NON_THEME_PREFIXES.some((prefix) => propName.startsWith(prefix))) return false;
  if (NON_COLOR_SDK_RE.test(propName)) return false;
  if (STATIC_PALETTE_PREFIXES.some((prefix) => propName.startsWith(prefix))) return false;

  const val = rawValue.trim();
  if (!val) return false;
  if (/^\d+(?:\.\d+)?(?:px|rem|em|%|ms|s|vw|vh)?$/i.test(val)) return false;
  if (/^calc\(/i.test(val) && /(?:px|rem|em|vw|vh)\b/i.test(val)) return false;
  if (/(?:^|-)(?:width|height|padding|margin|radius|gap|size|reserve)$/i.test(propName)) return false;
  if (COLOR_VALUE_RE.test(val)) return true;
  if (val.startsWith('var(--') && COLOR_NAME_HINT_RE.test(propName)) return true;
  return COLOR_NAME_HINT_RE.test(propName) && !/^(?:none|auto|normal|inherit|initial)$/i.test(val);
}

/**
 * Classifies a host CSS token into a semantic category for prioritized mapping.
 */
export function classifyThemeToken(propName: string): ThemeTokenCategory {
  if (propName.startsWith('--onyx-')) return 'onyx';
  if (propName.startsWith('--glass') || propName === '--scrim') return 'glass-overlay';
  if (propName.startsWith('--vscode-')) return 'vscode';
  if (propName.startsWith('--sdk-')) return 'pdf-sdk';
  if (propName.startsWith('--color-')) return 'tailwind-alias';
  if (propName.startsWith('--syntax-') || propName.startsWith('--editor-') || propName.startsWith('--bg-') || propName === '--fg-cursor') {
    return 'editor-syntax';
  }
  if (
    /^--(?:primary|cta|link|error|warning|success|code-foreground|focus-ring|nux-focus-ring|ring|home-glow)/.test(
      propName
    )
  ) {
    return 'accent-semantic';
  }
  if (
    /^--(?:background|foreground|content|shell|body-background|sidebar|card|border|secondary|muted|placeholder|popover|accent|input|sash|row-bg)/.test(
      propName
    )
  ) {
    return 'core-surface';
  }
  return 'other';
}

/**
 * Extracts all CSS custom properties declared inside Aura's stylesheets.
 */
export function extractAuraCoveredTokens(auraCssText: string): Set<string> {
  const covered = new Set<string>();
  const cleanCss = auraCssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const propRe = /(--[a-zA-Z0-9_-]+)\s*:/g;
  let match: RegExpExecArray | null;
  while ((match = propRe.exec(cleanCss)) !== null) {
    const name = match[1];
    if (!name.startsWith('--ag-')) {
      covered.add(name);
    }
  }
  return covered;
}

function isRootLevelSelector(selector: string): boolean {
  const normalized = selector.trim();
  return (
    normalized === '(html-inline)' ||
    normalized === ':root' ||
    normalized === ':root, :host' ||
    normalized === 'html' ||
    normalized === ':scope' ||
    normalized === ':scope[data-theme="dark"]'
  );
}

/**
 * Diffs extracted host CSS tokens against Aura's covered variables.
 */
export function diffHostTokens(
  hostVarsBySelector: Record<string, Record<string, string>>,
  auraCssText: string
): ThemeTokenDiffReport {
  const auraCovered = extractAuraCoveredTokens(auraCssText);
  const tokenMap = new Map<string, { value: string; selectors: Set<string> }>();
  const scopedOverrides: ScopedOverrideEntry[] = [];

  for (const [selector, vars] of Object.entries(hostVarsBySelector)) {
    if (!vars || typeof vars !== 'object') continue;
    for (const [prop, rawVal] of Object.entries(vars)) {
      const val = String(rawVal || '').trim();
      if (!isColorTokenCandidate(prop, val)) continue;

      let rec = tokenMap.get(prop);
      if (!rec) {
        rec = { value: val, selectors: new Set() };
        tokenMap.set(prop, rec);
      }
      rec.selectors.add(selector);

      if (!isRootLevelSelector(selector) && !auraCovered.has(prop)) {
        scopedOverrides.push({ name: prop, selector, value: val });
      }
    }
  }

  const CORE_UI_CATEGORIES = new Set<ThemeTokenCategory>([
    'core-surface',
    'onyx',
    'glass-overlay'
  ]);
  const CORE_TAILWIND_RE = /^--color-(?:background|foreground|content|shell|sidebar|card|border|secondary|muted|placeholder|primary|link|code|popover|overlay)/;

  const isCoreUiToken = (name: string, cat: ThemeTokenCategory): boolean => {
    if (CORE_UI_CATEGORIES.has(cat)) return true;
    if (cat === 'accent-semantic') return /^--(?:primary|cta|link|code-foreground|focus-ring|nux-focus-ring|ring|home-glow)/.test(name);
    if (cat === 'tailwind-alias') return CORE_TAILWIND_RE.test(name);
    return false;
  };

  const totalHostColorTokens = tokenMap.size;
  let coveredCount = 0;
  let coreUiTotal = 0;
  let coreUiCovered = 0;
  const missingTokens: MissingTokenEntry[] = [];
  const coreUiMissing: MissingTokenEntry[] = [];

  const categoryOrder: Record<ThemeTokenCategory, number> = {
    'core-surface': 0,
    onyx: 1,
    'glass-overlay': 2,
    'accent-semantic': 3,
    'tailwind-alias': 4,
    vscode: 5,
    'pdf-sdk': 6,
    'editor-syntax': 7,
    other: 8
  };

  for (const [name, info] of tokenMap.entries()) {
    const category = classifyThemeToken(name);
    const core = isCoreUiToken(name, category);
    if (core) coreUiTotal += 1;

    if (auraCovered.has(name)) {
      coveredCount += 1;
      if (core) coreUiCovered += 1;
    } else {
      const entry: MissingTokenEntry = {
        name,
        category,
        sampleValue: info.value,
        selectors: Array.from(info.selectors)
      };
      missingTokens.push(entry);
      if (core) coreUiMissing.push(entry);
    }
  }

  missingTokens.sort(
    (a, b) => categoryOrder[a.category] - categoryOrder[b.category] || a.name.localeCompare(b.name)
  );
  coreUiMissing.sort(
    (a, b) => categoryOrder[a.category] - categoryOrder[b.category] || a.name.localeCompare(b.name)
  );

  const coveragePercent =
    totalHostColorTokens === 0 ? 100 : Math.round((coveredCount / totalHostColorTokens) * 1000) / 10;
  const coreUiCoveragePercent =
    coreUiTotal === 0 ? 100 : Math.round((coreUiCovered / coreUiTotal) * 1000) / 10;

  return {
    totalHostColorTokens,
    coveredCount,
    missingCount: missingTokens.length,
    coveragePercent,
    coreUiTotal,
    coreUiCovered,
    coreUiMissing,
    coreUiCoveragePercent,
    missingTokens,
    scopedOverrides
  };
}

/**
 * Suggests a semantic Aura --ag-* fallback variable for an uncovered host token.
 */
export function suggestAuraVarForToken(propName: string): string {
  if (/foreground|text/i.test(propName)) {
    if (/muted|placeholder/i.test(propName)) return 'var(--ag-fg-muted)';
    if (/secondary/i.test(propName)) return 'var(--ag-fg-secondary)';
    return 'var(--ag-fg-primary)';
  }
  if (/border|edge|sash/i.test(propName)) return 'var(--ag-border)';
  if (/sidebar/i.test(propName)) return 'var(--ag-bg-sidebar)';
  if (/shell/i.test(propName)) return 'var(--ag-bg-shell)';
  if (/card|popover|glass|raised|toolbar/i.test(propName)) return 'var(--ag-bg-card)';
  if (/secondary|well|muted/i.test(propName)) return 'var(--ag-bg-secondary)';
  if (/primary|cta|focus|ring|accent/i.test(propName)) return 'var(--ag-accent)';
  return 'var(--ag-bg-base)';
}

/**
 * Parses CSS color rules from static CSS text (used when scanning Antigravity app bundle offline).
 */
export function extractVarsFromStaticCss(cssText: string): Record<string, Record<string, string>> {
  const result: Record<string, Record<string, string>> = {};
  const clean = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const blockRe = /([^{}@]+)\{([^{}]*)\}/g;
  let block: RegExpExecArray | null;
  while ((block = blockRe.exec(clean)) !== null) {
    const selector = block[1].trim().replace(/\s+/g, ' ');
    const body = block[2];
    const propRe = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;]+)/g;
    let propMatch: RegExpExecArray | null;
    while ((propMatch = propRe.exec(body)) !== null) {
      if (!result[selector]) result[selector] = {};
      result[selector][propMatch[1].trim()] = propMatch[2].trim();
    }
  }
  return result;
}
