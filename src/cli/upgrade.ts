import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveAuraHome, type AuraRole } from './process-manager';
import { getSystemServiceStatus, restartSystemService } from './service-manager';

const DEFAULT_REPO = 'sayakaho/Antigravity-Aura';

export interface UpgradeOptions {
  version?: string;
  checkOnly?: boolean;
  repo?: string;
  currentVersion: string;
  auraHome?: string;
}

interface GithubReleaseInfo {
  tag_name: string;
  html_url?: string;
  assets?: Array<{ name: string; browser_download_url: string }>;
}

function normalizeTag(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return trimmed.startsWith('v') ? trimmed : `v${trimmed}`;
}

export function verifySha256File(filePath: string, checksumText: string): boolean {
  const expected = checksumText.trim().split(/\s+/)[0]?.toLowerCase() || '';
  if (!/^[0-9a-f]{64}$/.test(expected)) {
    throw new Error(`Invalid SHA256 checksum content: "${checksumText.trim()}"`);
  }
  const actual = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  return actual === expected;
}

async function fetchRelease(repo: string, version?: string): Promise<GithubReleaseInfo> {
  const endpoint = version
    ? `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(normalizeTag(version))}`
    : `https://api.github.com/repos/${repo}/releases/latest`;
  const res = await fetch(endpoint, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'aura-cli'
    }
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch release metadata (${res.status} ${res.statusText}): ${endpoint}`);
  }
  return (await res.json()) as GithubReleaseInfo;
}

async function downloadToFile(url: string, destPath: string): Promise<void> {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'aura-cli' }
  });
  if (!res.ok) {
    throw new Error(`Download failed (${res.status}): ${url}`);
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(destPath, bytes);
}

export async function runUpgrade(opts: UpgradeOptions): Promise<void> {
  const repo = opts.repo || process.env.AURA_REPO || DEFAULT_REPO;
  const auraHome = opts.auraHome || resolveAuraHome();
  const release = await fetchRelease(repo, opts.version);
  const targetTag = release.tag_name;
  const targetVersion = targetTag.replace(/^v/, '');
  const currentVersion = opts.currentVersion.replace(/^v/, '');

  console.log(`Current version: v${currentVersion}`);
  console.log(`Target release:  ${targetTag}`);

  if (opts.checkOnly) {
    if (targetVersion === currentVersion) {
      console.log('Aura CLI is already up to date.');
    } else {
      console.log(`Update available: v${currentVersion} -> ${targetTag}. Run \`aura upgrade\` to install.`);
    }
    return;
  }

  if (!opts.version && targetVersion === currentVersion) {
    console.log('Aura CLI is already up to date.');
    return;
  }

  const archiveName = `aura-${targetTag}.tar.gz`;
  const shaName = `${archiveName}.sha256`;
  const assets = release.assets || [];
  const archiveAsset = assets.find((a) => a.name === archiveName);
  const shaAsset = assets.find((a) => a.name === shaName);

  if (!archiveAsset) {
    throw new Error(
      `Release ${targetTag} does not contain ${archiveName}.`
    );
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aura-upgrade-'));
  const archivePath = path.join(tmpRoot, archiveName);
  const stageDir = path.join(tmpRoot, 'extracted');

  try {
    console.log(`Downloading ${archiveName}...`);
    await downloadToFile(archiveAsset.browser_download_url, archivePath);

    if (shaAsset) {
      const shaPath = path.join(tmpRoot, shaName);
      await downloadToFile(shaAsset.browser_download_url, shaPath);
      const checksumText = fs.readFileSync(shaPath, 'utf8');
      if (!verifySha256File(archivePath, checksumText)) {
        throw new Error(`SHA256 verification failed for ${archiveName}.`);
      }
      console.log('SHA256 checksum verified.');
    }

    fs.mkdirSync(stageDir, { recursive: true });
    const extract = spawnSync('tar', ['-xzf', archivePath, '-C', stageDir], {
      encoding: 'utf8'
    });
    if (extract.status !== 0) {
      throw new Error(`Failed to extract archive: ${extract.stderr || extract.stdout}`);
    }

    if (!fs.existsSync(path.join(stageDir, 'aura.mjs'))) {
      throw new Error(`Extracted archive is missing aura.mjs.`);
    }

    fs.mkdirSync(path.dirname(auraHome), { recursive: true });
    const backupDir = `${auraHome}.bak-${Date.now()}`;
    const hadExisting = fs.existsSync(auraHome);
    if (hadExisting) {
      fs.renameSync(auraHome, backupDir);
    }

    try {
      fs.renameSync(stageDir, auraHome);
      if (hadExisting) {
        fs.rmSync(backupDir, { recursive: true, force: true });
      }
    } catch (err) {
      if (hadExisting && fs.existsSync(backupDir) && !fs.existsSync(auraHome)) {
        fs.renameSync(backupDir, auraHome);
      }
      throw err;
    }

    console.log(`Updated Aura CLI in ${auraHome} to ${targetTag}.`);

    for (const role of ['local', 'hub', 'agent'] as AuraRole[]) {
      const svc = getSystemServiceStatus(role);
      if (svc.installed && svc.active) {
        try {
          await restartSystemService(role);
          console.log(`Restarted active system service for "${role}".`);
        } catch (err) {
          console.warn(
            `Warning: failed to restart ${role} service:`,
            err instanceof Error ? err.message : err
          );
        }
      }
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}
