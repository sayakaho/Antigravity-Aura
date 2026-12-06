/**
 * Aura Theme Audit CLI
 *
 * Usage:
 *   bun run scripts/theme-audit.ts [--mode=diff|dom|all] [--port=55889] [--app=/path/to/app] [--stubs] [--json]
 */

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { readCssWithImportsSafe } from '../src/server/paths';
import {
  diffHostTokens,
  extractVarsFromStaticCss,
  suggestAuraVarForToken,
  type ThemeTokenDiffReport
} from '../src/shared/theme-audit';

interface CliOptions {
  mode: 'diff' | 'dom' | 'all';
  port: number | null;
  appPath: string;
  stubs: boolean;
  json: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  let mode: CliOptions['mode'] = 'diff';
  let port: number | null = null;
  let appPath = '/Applications/Antigravity.app/Contents/Resources/app';
  let stubs = false;
  let json = false;

  for (const arg of argv) {
    if (arg.startsWith('--mode=')) {
      const m = arg.slice('--mode='.length).trim();
      if (m === 'diff' || m === 'dom' || m === 'all') mode = m;
    } else if (arg.startsWith('--port=')) {
      const p = Number(arg.slice('--port='.length));
      if (Number.isInteger(p) && p > 0) port = p;
    } else if (arg.startsWith('--app=')) {
      appPath = arg.slice('--app='.length).trim();
    } else if (arg === '--stubs') {
      stubs = true;
    } else if (arg === '--json') {
      json = true;
    }
  }

  return { mode, port, appPath, stubs, json };
}

function resolveDefaultPort(): number | null {
  const home = os.homedir();
  const candidates = [
    process.env.AGY_BROWSER_ACTIVE_PORT_FILE,
    process.platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort')
      : process.platform === 'win32'
        ? path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Antigravity', 'DevToolsActivePort')
        : path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Antigravity', 'DevToolsActivePort')
  ].filter(Boolean) as string[];

  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const firstLine = fs.readFileSync(filePath, 'utf8').trim().split(/\r?\n/)[0];
      const port = Number(firstLine);
      if (Number.isInteger(port) && port > 0) return port;
    } catch {
      // Ignore unreadable port file
    }
  }
  return null;
}

interface CdpTarget {
  id: string;
  type?: string;
  title?: string;
  url?: string;
  webSocketDebuggerUrl?: string;
}

function fetchCdpTargets(port: number): Promise<CdpTarget[]> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/json/list', timeout: 1500 }, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          resolve(Array.isArray(parsed) ? (parsed as CdpTarget[]) : []);
        } catch {
          resolve([]);
        }
      });
    });
    req.on('error', () => resolve([]));
    req.on('timeout', () => {
      req.destroy();
      resolve([]);
    });
  });
}

function pickPrimaryHostTarget(targets: CdpTarget[]): CdpTarget | null {
  const candidates = targets.filter(
    (t) =>
      (t.type === 'page' || t.type === 'webview') &&
      Boolean(t.webSocketDebuggerUrl) &&
      !String(t.url || '').startsWith('devtools://') &&
      !String(t.url || '').startsWith('data:') &&
      !String(t.title || '').includes('Launchpad') &&
      /127\.0\.0\.1|localhost|vscode-file:\/\//i.test(String(t.url || ''))
  );
  return candidates.find((t) => /\/c\/|Antigravity/i.test(`${t.url || ''} ${t.title || ''}`)) || candidates[0] || null;
}

function evalInTarget<T>(wsUrl: string, expression: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {}
      reject(new Error('CDP evaluation timed out'));
    }, 6000);

    ws.addEventListener('open', () => {
      ws.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression, returnByValue: true }
        })
      );
    });
    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        if (msg.id !== 1) return;
        clearTimeout(timer);
        ws.close();
        if (msg.result?.exceptionDetails) {
          reject(new Error(msg.result.exceptionDetails.text || 'CDP evaluation error'));
        } else {
          resolve((msg.result?.result?.value ?? msg.result?.value) as T);
        }
      } catch (err) {
        clearTimeout(timer);
        reject(err);
      }
    });
    ws.addEventListener('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function collectStaticHostVars(appRoot: string): Record<string, Record<string, string>> {
  const merged: Record<string, Record<string, string>> = {};
  if (!fs.existsSync(appRoot)) return merged;

  const stack = [appRoot];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.css')) {
        const css = fs.readFileSync(fullPath, 'utf8');
        const extracted = extractVarsFromStaticCss(css);
        for (const [sel, vars] of Object.entries(extracted)) {
          if (!merged[sel]) merged[sel] = {};
          Object.assign(merged[sel], vars);
        }
      }
    }
  }
  return merged;
}

async function extractHostVarsFromCdp(wsUrl: string): Promise<Record<string, Record<string, string>>> {
  const expr = `(() => {
    const varsBySelector = {};
    const htmlStyle = document.documentElement.style;
    for (let i = 0; i < htmlStyle.length; i++) {
      const p = htmlStyle[i];
      if (!p.startsWith('--')) continue;
      if (!varsBySelector['(html-inline)']) varsBySelector['(html-inline)'] = {};
      varsBySelector['(html-inline)'][p] = htmlStyle.getPropertyValue(p).trim();
    }
    for (const sheet of document.styleSheets) {
      if (sheet.ownerNode && (sheet.ownerNode.id === 'ag-custom-fonts' || sheet.ownerNode.id === 'antigravity-user-custom-style')) continue;
      let rules;
      try { rules = sheet.cssRules; } catch { continue; }
      if (!rules) continue;
      const walk = (ruleList) => {
        for (const r of ruleList) {
          if (r.cssRules) walk(r.cssRules);
          if (!r.style) continue;
          const sel = r.selectorText || '(inline)';
          for (let i = 0; i < r.style.length; i++) {
            const prop = r.style[i];
            if (!prop.startsWith('--')) continue;
            if (!varsBySelector[sel]) varsBySelector[sel] = {};
            varsBySelector[sel][prop] = r.style.getPropertyValue(prop).trim();
          }
        }
      };
      walk(rules);
    }
    return varsBySelector;
  })()`;
  return evalInTarget<Record<string, Record<string, string>>>(wsUrl, expr);
}

interface DomAnomalyReport {
  scheme: string;
  preset: string;
  totalVisibleElements: number;
  anomalies: Array<{
    reason: string;
    selector: string;
    bgColor?: string;
    fgColor?: string;
    textSample?: string;
  }>;
  iframes: Array<{ src: string; title: string; sameOrigin: boolean }>;
}

async function runDomAuditInCdp(wsUrl: string): Promise<DomAnomalyReport> {
  const expr = `(() => {
    const html = document.documentElement;
    const scheme = html.getAttribute('data-ag-color-scheme') || (html.classList.contains('dark') ? 'dark' : 'light');
    const preset = html.getAttribute('data-ag-preset') || 'none';

    const parseRgb = (str) => {
      if (!str || str === 'transparent') return null;
      const m = str.match(/rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)(?:[,\\s/]+([\\d.]+))?/i);
      if (!m) return null;
      const alpha = m[4] !== undefined ? parseFloat(m[4]) : 1;
      return { r: parseFloat(m[1]), g: parseFloat(m[2]), b: parseFloat(m[3]), a: alpha };
    };
    const lum = ({ r, g, b }) => {
      const f = (n) => {
        const o = n / 255;
        return o <= 0.03928 ? o / 12.92 : Math.pow((o + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const describeEl = (el) => {
      const tid = el.getAttribute('data-testid');
      if (tid) return el.tagName.toLowerCase() + '[data-testid="' + tid + '"]';
      if (el.id) return '#' + el.id;
      const role = el.getAttribute('role');
      const cls = typeof el.className === 'string' ? el.className.trim().split(/\\s+/).slice(0, 3).join('.') : '';
      return el.tagName.toLowerCase() + (role ? '[role="' + role + '"]' : '') + (cls ? '.' + cls : '');
    };

    const nativeAccents = new Set(['rgb(47, 117, 195)', 'rgb(0, 122, 204)', 'rgb(29, 88, 142)', 'rgb(106, 159, 203)']);
    const anomalies = [];
    const seenKeys = new Set();
    let totalVisibleElements = 0;

    for (const el of document.querySelectorAll('*')) {
      if (el.closest('#ag-live-metrics-tooltip, #ag-overview-context-section')) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      totalVisibleElements += 1;

      const cs = getComputedStyle(el);
      const bg = parseRgb(cs.backgroundColor);
      const fg = parseRgb(cs.color);

      let reason = '';
      if (bg && bg.a >= 0.45) {
        const bgLum = lum(bg);
        if (scheme === 'dark' && bgLum > 0.38 && !el.closest('[data-testid="send-button"], [data-testid="voice-live-pill"]')) {
          reason = 'bright-surface-in-dark-mode';
        } else if (nativeAccents.has(cs.backgroundColor)) {
          reason = 'host-native-accent-bg';
        }
      }
      if (!reason && nativeAccents.has(cs.color)) {
        reason = 'host-native-accent-fg';
      }

      if (reason) {
        const selector = describeEl(el);
        const key = reason + '|' + selector + '|' + cs.backgroundColor + '|' + cs.color;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          anomalies.push({
            reason,
            selector,
            bgColor: cs.backgroundColor,
            fgColor: cs.color,
            textSample: (el.textContent || '').trim().slice(0, 40)
          });
        }
      }
    }

    const iframes = Array.from(document.querySelectorAll('iframe')).map((f) => {
      let sameOrigin = false;
      try {
        sameOrigin = Boolean(f.contentWindow?.location?.origin === window.location.origin);
      } catch {}
      return { src: f.src || '(empty)', title: f.title || '', sameOrigin };
    });

    return {
      scheme,
      preset,
      totalVisibleElements,
      anomalies: anomalies.slice(0, 60),
      iframes
    };
  })()`;
  return evalInTarget<DomAnomalyReport>(wsUrl, expr);
}

function printDiffReport(report: ThemeTokenDiffReport, sourceLabel: string, showStubs: boolean): void {
  console.log(`\n[Aura Theme Audit] Token Diff (${sourceLabel})`);
  console.log(
    `  Core UI Coverage: ${report.coreUiCovered}/${report.coreUiTotal} (${report.coreUiCoveragePercent}%)`
  );
  console.log(
    `  All Color Tokens: ${report.coveredCount}/${report.totalHostColorTokens} (${report.coveragePercent}%) | Uncovered: ${report.missingCount}`
  );

  if (report.coreUiMissing.length > 0) {
    console.log('\n  [ACTION REQUIRED] Uncovered Core UI Tokens:');
    for (const item of report.coreUiMissing) {
      console.log(
        `    - [${item.category}] ${item.name} (host sample: ${item.sampleValue}) @ ${item.selectors.slice(0, 2).join(', ')}`
      );
    }
  } else {
    console.log('  All Core UI surface/onyx/glass/accent tokens are 100% covered.');
  }

  const secondaryMissing = report.missingTokens.filter(
    (item) => !report.coreUiMissing.some((coreItem) => coreItem.name === item.name)
  );
  if (secondaryMissing.length > 0) {
    console.log(`\n  Remaining Non-Core / Syntax / SDK Tokens (${secondaryMissing.length}):`);
    for (const item of secondaryMissing.slice(0, 30)) {
      console.log(
        `    - [${item.category}] ${item.name} (host sample: ${item.sampleValue})`
      );
    }
    if (secondaryMissing.length > 30) {
      console.log(`    ... and ${secondaryMissing.length - 30} more (run with --json for full list)`);
    }
  }

  if (report.scopedOverrides.length > 0) {
    console.log(`\n  Scoped Host Overrides (${report.scopedOverrides.length}):`);
    for (const ov of report.scopedOverrides.slice(0, 20)) {
      console.log(`    - ${ov.name}: ${ov.value} @ ${ov.selector}`);
    }
  }

  if (showStubs && report.missingTokens.length > 0) {
    console.log('\n  Suggested token-mapping.css stubs:');
    for (const item of report.missingTokens) {
      console.log(`    ${item.name}: ${suggestAuraVarForToken(item.name)} !important;`);
    }
  }
}

function printDomReport(dom: DomAnomalyReport): void {
  console.log(
    `\n[Aura Theme Audit] Live DOM Audit (scheme=${dom.scheme}, preset=${dom.preset}, visible=${dom.totalVisibleElements})`
  );
  if (dom.anomalies.length === 0) {
    console.log('  No color anomalies detected.');
  } else {
    console.log(`  Found ${dom.anomalies.length} potential color anomalies:`);
    for (const item of dom.anomalies) {
      console.log(
        `    - [${item.reason}] ${item.selector} | bg=${item.bgColor} fg=${item.fgColor}` +
          (item.textSample ? ` ("${item.textSample}")` : '')
      );
    }
  }
  if (dom.iframes.length > 0) {
    console.log('\n  Embedded iframes:');
    for (const frame of dom.iframes) {
      console.log(`    - ${frame.title || '(untitled)'} | sameOrigin=${frame.sameOrigin} | ${frame.src}`);
    }
  }
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const rootDir = path.resolve(import.meta.dir, '..');
  const auraCss = readCssWithImportsSafe(path.join(rootDir, 'src', 'injection', 'theme.css'), '');

  const port = opts.port ?? resolveDefaultPort();
  let wsUrl: string | null = null;
  if (port) {
    const targets = await fetchCdpTargets(port);
    const primary = pickPrimaryHostTarget(targets);
    wsUrl = primary?.webSocketDebuggerUrl ?? null;
  }

  const outputJson: Record<string, unknown> = {};

  if (opts.mode === 'diff' || opts.mode === 'all') {
    let hostVars: Record<string, Record<string, string>> = {};
    let sourceLabel = '';
    if (wsUrl) {
      hostVars = await extractHostVarsFromCdp(wsUrl);
      sourceLabel = `live CDP port ${port}`;
    } else if (fs.existsSync(opts.appPath)) {
      hostVars = collectStaticHostVars(opts.appPath);
      sourceLabel = `static bundle ${opts.appPath}`;
    } else {
      throw new Error('Neither active Antigravity CDP nor static app bundle path was found.');
    }
    const diffReport = diffHostTokens(hostVars, auraCss);
    outputJson.diff = { source: sourceLabel, ...diffReport };
    if (!opts.json) {
      printDiffReport(diffReport, sourceLabel, opts.stubs);
    }
  }

  if (opts.mode === 'dom' || opts.mode === 'all') {
    if (!wsUrl) {
      throw new Error('DOM audit requires a running Antigravity instance with CDP enabled.');
    }
    const domReport = await runDomAuditInCdp(wsUrl);
    outputJson.dom = domReport;
    if (!opts.json) {
      printDomReport(domReport);
    }
  }

  if (opts.json) {
    console.log(JSON.stringify(outputJson, null, 2));
  }
}

main().catch((err) => {
  console.error('[Aura Theme Audit] Failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
