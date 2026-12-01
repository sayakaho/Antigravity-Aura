export interface CanonicalToolInfo {
  name: string;
  category: string;
  color: string;
}

export function canonicalizeTool(raw: string): CanonicalToolInfo {
  switch (raw) {
    case 'run_command':
    case 'Bash':
      return { name: 'Command & Terminal', category: 'Execution', color: '#F59E0B' };
    case 'view_file':
    case 'read_file':
    case 'list_dir':
    case 'read_url_content':
    case 'Read':
    case 'NotebookRead':
      return { name: 'File & Code Reading', category: 'Inspection', color: '#00A67E' };
    case 'replace_file_content':
    case 'edit_file':
    case 'write_to_file':
    case 'write_file':
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit':
      return { name: 'Code Editing & File Write', category: 'Modification', color: '#3B82F6' };
    case 'grep_search':
    case 'find_by_name':
    case 'Glob':
    case 'Grep':
      return { name: 'Codebase Search', category: 'Discovery', color: '#8B5CF6' };
    case 'search_web':
    case 'WebSearch':
    case 'WebFetch':
      return { name: 'Web Search & Docs', category: 'Search', color: '#06B6D4' };
    case 'invoke_subagent':
    case 'manage_subagents':
    case 'send_message':
    case 'define_subagent':
    case 'Agent':
    case 'Task':
    case 'TaskOutput':
    case 'TaskStop':
    case 'SendMessage':
      return { name: 'Multi-Agent Coordination', category: 'Agentic', color: '#EC4899' };
    case 'schedule':
    case 'manage_task':
    case 'TodoWrite':
    case 'TaskCreate':
    case 'TaskUpdate':
    case 'TaskList':
    case 'TaskGet':
    case 'EnterPlanMode':
    case 'ExitPlanMode':
    case 'Skill':
    case 'ToolSearch':
      return { name: 'Task & Workflow', category: 'Workflow', color: '#10B981' };
    case 'ask_question':
    case 'AskUserQuestion':
      return { name: 'User Interaction', category: 'Communication', color: '#6366F1' };
    default:
      if (raw.startsWith('mcp__')) {
        return { name: raw, category: 'MCP Tool', color: '#0EA5E9' };
      }
      return { name: raw, category: 'Extension', color: '#948F85' };
  }
}

export function canonicalModelName(id: string, name?: string): string {
  if (name && name.trim() && name.trim().toLowerCase() !== 'unknown') return name.trim();
  const trimmed = (id || '').trim();
  if (!trimmed || trimmed.toLowerCase() === 'unknown') return 'Unknown Model';
  return trimmed
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function resolveCanonicalModelId(rawId: string, modelName?: string): string {
  const trimmed = (rawId || '').trim();
  if (trimmed && trimmed.toLowerCase() !== 'unknown') {
    return trimmed;
  }
  const resolvedName = (modelName || '').trim();
  if (resolvedName && resolvedName.toLowerCase() !== 'unknown' && resolvedName !== 'Unknown Model') {
    const slug = resolvedName
      .toLowerCase()
      .replace(/[^a-z0-9.]+/g, '-')
      .replace(/^-|-$/g, '');
    if (slug) return slug;
  }
  return 'unknown';
}

export const ACCOUNT_PALETTE = ['#D97757', '#3B82F6', '#10B981', '#8B5CF6', '#F59E0B', '#EC4899'];

export function getAccountColor(index: number): string {
  return ACCOUNT_PALETTE[Math.max(0, index) % ACCOUNT_PALETTE.length];
}

const MODEL_PALETTE = [
  '#00A67E',
  '#8B5CF6',
  '#3B82F6',
  '#D97706',
  '#EC4899',
  '#06B6D4',
  '#10B981',
  '#6366F1',
  '#F43F5E',
  '#F59E0B',
  '#A855F7'
];

function hashPaletteKey(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function pickPaletteColor(
  key: string,
  index: number,
  palette: readonly string[],
  usedColors?: Set<string>
): string {
  const trimmed = (key || '').trim();
  const start = (trimmed ? hashPaletteKey(trimmed) : Math.max(0, index)) % palette.length;
  if (usedColors) {
    for (let i = 0; i < palette.length; i++) {
      const candidate = palette[(start + i) % palette.length];
      if (!usedColors.has(candidate)) {
        usedColors.add(candidate);
        return candidate;
      }
    }
  }
  const color = palette[start];
  usedColors?.add(color);
  return color;
}

export function getModelColor(modelKey: string, index = 0, usedColors?: Set<string>): string {
  return pickPaletteColor(modelKey, index, MODEL_PALETTE, usedColors);
}

export function getProjectColor(projectKey: string, index = 0, usedColors?: Set<string>): string {
  return pickPaletteColor(projectKey, index, MODEL_PALETTE, usedColors);
}

export {
  type ModelPricingRates,
  type ModelPricingSnapshot,
  type PricingTooltipModelEntry,
  computeStepCostUsd,
  getModelPricingRates,
  getPricingTooltipHtml,
  getPricingTooltipText
} from './pricing';
