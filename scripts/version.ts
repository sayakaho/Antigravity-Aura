/**
 * Aura Dashboard · Release Version Bump Script
 *
 * Keeps every hand-maintained version reference in sync before tagging:
 *  1. package.json / plugin.json   - canonical manifests consumed by `scripts/build.ts` and CI
 *  2. CHANGELOG.md                 - inserts a dated `## [<version>]` section when absent
 *
 * README badges resolve the version from the latest GitHub Release at render time
 * (`img.shields.io/github/v/release`), so documentation never needs an edit here.
 *
 * Usage:
 *   bun run bump 0.5.1                 # bump to a concrete version
 *   bun run bump patch|minor|major     # bump relative to package.json
 *   bun run bump 0.5.1 --dry-run       # print planned edits without writing
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = path.resolve(import.meta.dir, '..');
const PKG_PATH = path.join(ROOT_DIR, 'package.json');
const PLUGIN_PATH = path.join(ROOT_DIR, 'plugin.json');
const CHANGELOG_PATH = path.join(ROOT_DIR, 'CHANGELOG.md');
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;
const CHANGELOG_HEADING_RE = /^##\s+\[?v?(\d+\.\d+\.\d+)\]?/;

interface CliOptions {
  target: string;
  dryRun: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  let target = '';
  let dryRun = false;
  for (const arg of argv) {
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown flag "${arg}".`);
    } else if (!target) {
      target = arg.trim();
    } else {
      throw new Error(`Unexpected extra argument "${arg}".`);
    }
  }
  if (!target) {
    throw new Error('Missing version. Usage: bun run bump <x.y.z|patch|minor|major> [--dry-run]');
  }
  return { target, dryRun };
}

function readJson(filePath: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
}

function resolveVersion(current: string, target: string): string {
  if (SEMVER_RE.test(target)) return target;

  const base = SEMVER_RE.exec(current);
  if (!base) {
    throw new Error(`package.json version "${current}" is not a plain x.y.z semver; pass an explicit version.`);
  }
  const [major, minor, patch] = base.slice(1).map(Number);
  if (target === 'major') return `${major + 1}.0.0`;
  if (target === 'minor') return `${major}.${minor + 1}.0`;
  if (target === 'patch') return `${major}.${minor}.${patch + 1}`;
  throw new Error(`Invalid version "${target}". Expected x.y.z or patch|minor|major.`);
}

function writeJsonVersion(filePath: string, version: string): string | null {
  const json = readJson(filePath);
  const previous = String(json.version ?? '');
  if (previous === version) return null;
  json.version = version;
  return JSON.stringify(json, null, 2) + '\n';
}

function buildChangelogEntry(version: string, previous: string): string {
  const date = new Date().toISOString().slice(0, 10);
  return [
    `## [${version}] - ${date}`,
    '',
    '### Added',
    '',
    '### Changed',
    '',
    '### Fixed',
    '',
    `<!-- Fill in notes before tagging. Compare: v${previous}...v${version} -->`,
    ''
  ].join('\n');
}

function updateChangelog(text: string, version: string, previous: string): { next: string; inserted: boolean } {
  const lines = text.split('\n');
  for (const line of lines) {
    const match = CHANGELOG_HEADING_RE.exec(line);
    if (match && match[1] === version) {
      return { next: text, inserted: false };
    }
  }

  const firstHeading = lines.findIndex((line) => CHANGELOG_HEADING_RE.test(line));
  const entry = buildChangelogEntry(version, previous);
  if (firstHeading === -1) {
    return { next: `${text.trimEnd()}\n\n${entry}`, inserted: true };
  }
  const next = [...lines.slice(0, firstHeading), entry, ...lines.slice(firstHeading)].join('\n');
  return { next, inserted: true };
}

function main(): void {
  const opts = parseArgs(process.argv.slice(2));
  const pkg = readJson(PKG_PATH);
  const current = String(pkg.version ?? '');
  const next = resolveVersion(current, opts.target);

  if (next === current) {
    console.log(`[Aura Version] package.json already at ${next}; nothing to do.`);
    return;
  }

  const pkgContent = writeJsonVersion(PKG_PATH, next);
  const pluginContent = writeJsonVersion(PLUGIN_PATH, next);
  const changelogSource = fs.readFileSync(CHANGELOG_PATH, 'utf8');
  const changelog = updateChangelog(changelogSource, next, current);

  const writes: Array<[string, string]> = [];
  if (pkgContent) writes.push([PKG_PATH, pkgContent]);
  if (pluginContent) writes.push([PLUGIN_PATH, pluginContent]);
  if (changelog.inserted) writes.push([CHANGELOG_PATH, changelog.next]);

  console.log(`[Aura Version] ${current} -> ${next}${opts.dryRun ? ' (dry run)' : ''}`);
  for (const [filePath, content] of writes) {
    const label = path.relative(ROOT_DIR, filePath);
    if (opts.dryRun) {
      console.log(`  would update ${label}`);
      continue;
    }
    fs.writeFileSync(filePath, content, 'utf8');
    console.log(`  updated ${label}`);
  }
  if (!changelog.inserted) {
    console.log(`  CHANGELOG.md already has a ${next} section`);
  }

  if (opts.dryRun) return;
  console.log(`\nNext: fill in CHANGELOG.md, commit, then tag:
  git commit -am "chore(release): bump version to ${next}"
  git tag -a v${next} -m "Release v${next}"
  git push origin main --follow-tags`);
}

try {
  main();
} catch (err) {
  console.error('[Aura Version] Error:', err instanceof Error ? err.message : err);
  process.exit(1);
}
