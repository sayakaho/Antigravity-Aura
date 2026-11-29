import type { HarnessId } from '../types';

const KNOWN_HARNESS_LABELS: Record<string, string> = {
  app: 'Antigravity App',
  cli: 'Antigravity CLI',
  antigravity: 'Antigravity',
  'claude-code': 'Claude Code',
  codex: 'OpenAI Codex',
  opencode: 'OpenCode',
  cursor: 'Cursor'
};

const KNOWN_HARNESS_SHORT_LABELS: Record<string, string> = {
  app: 'App',
  cli: 'CLI',
  antigravity: 'Antigravity',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  cursor: 'Cursor'
};

export function formatHarnessLabel(source: HarnessId, short = false): string {
  const key = (source || '').trim().toLowerCase();
  if (!key) return 'Unknown';
  if (short && KNOWN_HARNESS_SHORT_LABELS[key]) return KNOWN_HARNESS_SHORT_LABELS[key];
  if (!short && KNOWN_HARNESS_LABELS[key]) return KNOWN_HARNESS_LABELS[key];
  if (KNOWN_HARNESS_LABELS[key]) return KNOWN_HARNESS_LABELS[key];
  return key
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}
