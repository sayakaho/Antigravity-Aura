<div align="center">

<img src="assets/logo.webp" alt="Aura" width="88" height="88" />

# Aura

**Multi-harness AI telemetry platform, cross-harness session bridge (MCP), and optional host interface enhancement suite for Antigravity IDE / CLI, Claude Code, and beyond.**

[![Version](https://img.shields.io/github/v/release/sayakaho/Antigravity-Aura?color=7A1F1A)](https://github.com/sayakaho/Antigravity-Aura/releases)
[![Release CI](https://github.com/sayakaho/Antigravity-Aura/actions/workflows/release.yml/badge.svg)](https://github.com/sayakaho/Antigravity-Aura/actions/workflows/release.yml)
[![Node](https://img.shields.io/badge/node-%3E%3D18.0.0-339933.svg)](https://nodejs.org/)
[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-lightgrey.svg)](https://github.com/sayakaho/Antigravity-Aura)
[![LINUX DO](https://img.shields.io/badge/community-LINUX_DO-1890ff.svg)](https://linux.do)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

English | [简体中文](README.zh-CN.md)

[Overview](#overview) · [Screenshots](#screenshots) · [Features](#features) · [Quick Start](#quick-start) · [Configuration](#configuration) · [Architecture](#architecture) · [Credits](#credits)

</div>

## Overview

**Aura** is a modular telemetry, analytics, and cross-harness workflow suite for AI coding tools. It is no longer limited to a single IDE plugin—you can run the **Web Console purely locally**, deploy a **self-hosted multi-device Hub on any standard server** (or Cloudflare), and optionally install **Antigravity / Claude Code plugins** for cross-harness MCP bridging and host UI polish.

| Component | Artifact | Role & Use Case | Runtime |
| :--- | :--- | :--- | :--- |
| **Aura Server & Web Console** | `dist/server/` | Default **Pure Local Mode** (reads local SQLite/JSONL/Protobuf with zero cloud dependencies), or **Self-Hosted Hub Mode** on any standard server to aggregate multi-device syncs | macOS / Linux / Windows (Node 18+ or Bun) |
| **Aura Agent** | `dist/agent/` | Standalone telemetry collector & incremental sync daemon (independent of IDE plugins) with privacy controls, pushing to a self-hosted Hub or Cloudflare | macOS / Linux / Windows (Node 18+ or Bun) |
| **Cloudflare Backend (Optional)** | `dist/cloud/` | Serverless deployment on Cloudflare Pages + D1 + R2 + Access | Cloudflare |
| **Harness Plugins (Optional)** | `dist/plugins/*` | **Antigravity plugin** (Sidecar + CDP themes/fonts/capsules/account switcher + `/cc` bridge) and **Claude Code plugin** (`aura-bridge` MCP + `/agy`) | Cross-harness MCP everywhere; Antigravity Keychain account switcher on macOS |

## Screenshots

### Aura Web Console — Global Telemetry Overview

![Aura Web Console Overview](assets/screenshot-analytics.png)

### Aura Web Console — Requests & Sessions

<table>
  <tr>
    <th width="50%">Request Inspector & Stream</th>
    <th width="50%">Sessions & Request Waterfall</th>
  </tr>
  <tr>
    <td valign="top" align="center">
      <img src="assets/screenshot-web-requests.png" alt="Request Inspector & Stream" width="100%" />
    </td>
    <td valign="top" align="center">
      <img src="assets/screenshot-web-sessions.png" alt="Sessions & Request Waterfall" width="100%" />
    </td>
  </tr>
</table>

### Optional Antigravity Host Plugin — Themes, Telemetry Capsules & Preferences

![Aura Workspace Light and Dark Presets](assets/screenshot-workspace.png)

![Aura Host Account Switcher, Telemetry Capsules & Overview Card](assets/screenshot-host.png)

<div align="center">
  <img src="assets/screenshot-preferences.png" alt="Auxiliary Pane Preferences" width="460" />
</div>

## Features

### 1. Multi-Harness Telemetry Web Console
Built with Lit and Material 3 Expressive (`@m3e/web`), unifying analytics across **Antigravity IDE (App)**, **Antigravity CLI**, and **Claude Code** (`~/.claude/projects/*.jsonl`):
- **Global Telemetry Overview**: Filter by `Session` (including pinned sessions), `Today`, `Yesterday`, `This Week`, `This Month`, `7 Days`, `30 Days`, `All Time`, or `Custom` dates with period-over-period KPI deltas, harness & device selectors, Activity Timeline (`Tokens` / `Cost` / `Requests` / `By Model` / `By Account`), Model Speed Trends (`tok/s`), Turn Latency vs. TTFT scatter, Model & Token/Tool Ecosystem donut cards, Subagent Execution split, and Project/Workspace distribution.
- **Request Inspector & Stream**: SQLite-backed request index (`RequestIndexStore`) with preset windows (`1h`–`All`), full-text search, multi-facet filtering (model, account, project, source, cache tier, TTFT/duration thresholds), customizable sortable columns, throughput & break chart, CSV/JSON export, and split-pane **Request Inspector** (timing breakdown, context deltas, loaded MCP/Skill/Agent inventory, and cache break diagnosis).
- **Sessions & Request Waterfall**: Searchable cross-harness session directory with subagent toggle, Context & Cache Hit progression chart, per-step TTFT/Stream waterfall, and direct jump into Request Inspector.
- **Account Quota & 364-Day Capacity Heatmap**: Tracks App and CLI accounts separately alongside commercial API cost equivalents, rolling 5h / 7d quota calibration, subscription plan badges, and a 364-day activity heatmap.
- **Appearance & Offline Snapshots**: Dynamic Material 3 Expressive color seeds, light/dark/auto scheme, default tab & auto-refresh settings, and static **Offline Snapshot** export (`2.5K`–`50K` requests) for direct `file://` browsing.

### 2. Flexible Deployment & Multi-Device Sync (Zero Vendor Lock-In)
- **Pure Local Mode (Default)**: `aura-server` listens on `127.0.0.1:51980` and reads local harness data directly—**no cloud, no agent, and no tokens required**.
- **Self-Hosted Hub Mode (Standard Servers)**: Run `aura-server hub` on any Linux, macOS, or Windows server (VPS / LAN host / NAS) backed by **SQLite + local filesystem object storage** with **zero Cloudflare dependency**, protected by `INGEST_TOKEN` and optional `VIEW_TOKEN`.
- **Cloudflare Serverless Mode (Optional)**: Deploy the exact same backend API to Cloudflare Pages + D1 + R2 with optional Cloudflare Access RS256 JWT verification.
- **Standalone `aura-agent`**: Watches local harness files and pushes gzip-compressed deltas with three privacy levels (`standard` strips absolute paths, `strict` also masks emails, `none` raw), hot/cold monthly archiving, and zero remote requests when idle.

### 3. Cross-Harness Session Bridge (`aura-bridge` MCP)
- **Antigravity ↔ Claude Code Interoperability**: Ships a standard stdio MCP server (`mcp/server.mjs`) and HTTP `/mcp` endpoint for listing, searching, and progressively reading conversations (`compact` → `turns` → `full_turn`) across harnesses.
- **From Antigravity to Claude Code**: Use `/cc` or `@cc[...](session_id)` to inspect Claude Code sessions or invoke `send_to_harness` / `get_harness_task` to continue or start tasks directly in Claude Code.
- **From Claude Code to Antigravity**: Load `dist/plugins/claude-code` to browse and read Antigravity IDE / CLI conversations via `/agy` and the `antigravity-bridge` skill.

### 4. Antigravity Host Enhancement Plugin (Optional)
- **Dual Composer Capsules & Overview Context Card**: Live generation speed (`tok/s`) + TTFT and dynamic context usage (`ctx%`) capsules with detail popovers, plus an embedded Overview context breakdown card and collapsed activity summaries.
- **Quick Google Account Switcher & Credential Vault**: Sidebar switcher showing real avatars, emails, and subscription plan badges, synchronizing macOS Keychain and `app_storage.json` with smooth Language Server restarts.
- **Claude-Inspired Themes, 3-Track Typography & Localization**: Independent light/dark presets, Latin/CJK/monospace font stacks, `zh-CN` / `ja-JP` / `ko-KR` WeakMap localization, hot reload, `custom.css` / `custom.js` hooks, zero-config CDP auto-healing, and tamper guards.

## Requirements

| Dependency | Requirement | Scope |
| :--- | :--- | :--- |
| **Node.js** or **Bun** | Node.js `>= 18.0.0` (native `node:sqlite` on Node 22+, automatic WASM fallback on older versions) or Bun `>= 1.2` | `aura-server` (Local / Hub), `aura-agent`, MCP Bridge |
| **Bun** | `>= 1.2` | Source builds and test suite |
| **Google Antigravity** | Native Plugin + Sidecar support (CDP auto-healed on first launch) | Required only for the optional Antigravity host plugin |
| **OS** | macOS / Linux / Windows | Server & Agent are cross-platform; the Antigravity host plugin is verified on **macOS** (Google Account switching uses macOS Keychain) |

## Quick Start

Clone and build all artifacts (built standalone CLIs run on both Node.js 18+ and Bun):

```bash
git clone https://github.com/sayakaho/Antigravity-Aura.git aura
cd aura

bun install
bun run build
```

> To build selectively, run `bun run build:server`, `bun run build:agent`, or `bun run build:plugins`.

### Option 1: Pure Local Mode (No Cloud, No Agent, No Plugin Required)

Launch the local Web Console directly to analyze your local Antigravity App / CLI and Claude Code data:

```bash
# Run from source (http://127.0.0.1:51980/web/)
bun run web

# Or run the built standalone CLI with Node 18+ or Bun
node dist/server/cli.mjs
```

### Option 2: Self-Hosted Hub + Agent on a Standard Server (No Cloudflare Required)

1. **Start the Hub server on your VPS / LAN server / NAS**:
   Copy `dist/server/` (`cli.mjs`, `sql-wasm.wasm`, and `web/`) to the server and run:

   ```bash
   # From source
   bun run start:hub -- \
     --ingest-token "<your-ingest-token>" \
     --view-token "<optional-view-token>" \
     --host 0.0.0.0 --port 51980 \
     --data-dir /var/lib/aura-hub

   # Or from built artifact (Node 18+ or Bun)
   node dist/server/cli.mjs hub \
     --ingest-token "<your-ingest-token>" \
     --view-token "<optional-view-token>" \
     --host 0.0.0.0 --port 51980 \
     --data-dir /var/lib/aura-hub
   ```

   Environment variables are also supported: `AURA_SERVER_MODE=hub`, `AURA_HOST`, `AURA_PORT`, `AURA_DATA_DIR`, `AURA_INGEST_TOKEN`, `AURA_VIEW_TOKEN`. Place Nginx or Caddy in front for HTTPS.

2. **Configure and run `aura-agent` on each workstation**:

   ```bash
   # Initialize config (--privacy standard|strict|none, default: standard)
   bun run agent -- init --url https://aura.example.com --token "<your-ingest-token>" --name "MacBook-Pro"

   # Run a one-shot sync (or preview with --dry-run)
   bun run agent -- sync

   # Start the background file-watching daemon
   bun run agent -- daemon
   ```

   The built CLI also runs anywhere via `node dist/agent/cli.mjs init|sync|daemon|status`.

### Option 3: Cloudflare Serverless Deployment (Optional)

If you prefer serverless hosting on Cloudflare Pages + D1 + R2:

```bash
# 1. Apply the D1 schema (migrations/0001_init.sql)
bun run db:migrate:remote

# 2. Build and deploy the Pages Worker (configure D1/R2 bindings and INGEST_TOKEN / VIEW_TOKEN or CF Access)
bun run deploy:cloud
```

Then point `aura-agent init --url https://<your-pages-domain> --token <INGEST_TOKEN>` at your deployment (add `--cf-access-id` and `--cf-access-secret` when protected by Cloudflare Access).

### Option 4: Install IDE / CLI Plugins (Optional)

#### Antigravity Plugin
- **Install via Antigravity chat**: Send the repository URL to Antigravity and restart once installed:
  ```text
  Install the Aura plugin from https://github.com/sayakaho/Antigravity-Aura
  ```
- **Release archive or source symlink**: Extract `aura-dashboard-v*.zip` from [GitHub Releases](https://github.com/sayakaho/Antigravity-Aura/releases) into `~/.gemini/config/plugins/aura-dashboard`, or symlink from source:
  ```bash
  bun run link:plugin
  agy plugin validate ./dist/plugins/antigravity
  agy plugin enable aura-dashboard
  ```
- **CLI Quota Bridge**: On first Sidecar launch, Aura installs a statusLine wrapper chaining `~/.gemini/antigravity-cli/settings.json` (`statusLine.command`) while preserving custom commands. Disable with `"cliQuotaBridge": false` in `config.json` or `AURA_CLI_QUOTA_BRIDGE=0`, then restart Antigravity.

#### Claude Code Plugin (`aura-bridge`)
After building, `dist/plugins/claude-code/` contains `.claude-plugin/plugin.json`, `.mcp.json`, the `/agy` command, and the `antigravity-bridge` skill. Load this directory in Claude Code to search and inspect Antigravity conversations directly.

## Configuration

On first launch, Aura initializes persistent config and cache directories (overridable via `AURA_CONFIG_DIR` / `AURA_CACHE_DIR`) preserved across updates:
- **Config & State**: `~/.config/aura/` on macOS/Linux (`%APPDATA%\aura\` on Windows)
- **Cache, Indexes & Offline Bundle**: `~/.cache/aura/` on macOS/Linux (`%LOCALAPPDATA%\aura\Cache\` on Windows)

| File / Directory | Location | Description |
| :--- | :--- | :--- |
| `config.json` | Config | Schema-validated host plugin configuration (`AuraConfig`) |
| `agent.json` | Config | `aura-agent` remote server URL, token, device ID, and privacy settings |
| `hub/` (or `--data-dir`) | Config / Custom | Self-hosted Hub persistent store (`aura_hub.db` + `objects/` compressed archives) |
| `custom.css` / `custom.js` | Config | Host plugin custom stylesheet and top-level extension script |
| `i18n.override.json` | Config | Custom overrides merged over the active host locale dictionary |
| `accounts_vault.json` | Config | Credential vault metadata for Google multi-account switching |
| `account_timeline*.json` / `quota_*.json` | Config | IDE/CLI account timelines and 5h / 7d quota capacity calibration state |
| `aura_requests_index.db` / `aura_analytics_cache_v20.json` | Cache | Rebuildable local SQLite request index and analytics aggregation cache |
| `agent_sync_state.json` | Cache | `aura-agent` incremental sync cursors and dirty-check signatures |
| `web/` | Cache | Exported static offline snapshot bundle (`index.html` + chunked JSONP data) |

## Architecture

```text
Multi-Harness Local Data Sources
  ├── Antigravity IDE (SQLite / Protobuf + Language Server)
  ├── Antigravity CLI (cli.log / antigravity-acp)
  └── Claude Code (~/.claude/projects/*.jsonl)
        │
        ├──► 1. Pure Local Mode: aura-server (dist/server/cli.mjs, default 127.0.0.1:51980)
        │         ├── HarnessAdapterRegistry + GlobalAnalyticsEngine + SQLite RequestIndexStore
        │         ├── MD3 Expressive Web Console (dist/server/web/) & Offline Snapshot Export
        │         └── HTTP /mcp & Session Bridge APIs (/api/bridge/*)
        │
        ├──► 2. Remote Multi-Device Mode: aura-agent (dist/agent/cli.mjs) incremental gzip sync
        │         ├──► Self-Hosted Hub: aura-server hub (SQLite + local filesystem, zero Cloudflare)
        │         └──► Cloudflare Serverless (Optional): dist/cloud/_worker.js (Pages + D1 + R2 + Access)
        │
        └──► 3. Optional Harness Plugins
                  ├── Antigravity Plugin (dist/plugins/antigravity/)
                  │     ├── Sidecar: CDP auto-healer, themes/fonts/i18n injection, account vault, panel
                  │     └── aura-bridge MCP (/cc & @cc) + SessionStart Hook
                  └── Claude Code Plugin (dist/plugins/claude-code/)
                        └── aura-bridge MCP, /agy command & antigravity-bridge skill
```

<details>
<summary>Repository Structure</summary>

```text
aura/
├── .github/workflows/release.yml   # CI verification & release packaging
├── assets/                         # Logo and UI screenshots
├── migrations/                     # Remote/Hub aggregation database schema (0001_init.sql)
├── scripts/                        # Multi-target build, Cloudflare deploy, symlink & reload scripts
├── skills/aura-theme/SKILL.md      # Host skill manifest, config schema & HTTP API reference
├── src/
│   ├── agent/                      # Standalone telemetry collector & sync CLI (aura-agent)
│   ├── cloud/                      # Remote backend (shared handler, SQLite/FS Hub server, CF Worker/Access)
│   ├── harness/                    # Multi-harness adapter registry (Antigravity, Claude Code)
│   ├── harness-targets/            # Harness plugin manifest generators (antigravity, claude-code)
│   ├── injection/                  # Antigravity host runtime, styles/, locales/, capsules & context card
│   ├── panel/                      # Antigravity Auxiliary Pane Preferences frontend
│   ├── presets/                    # Default templates for persistent user config
│   ├── server/                     # Local Web server, Sidecar, analytics/ engine, MCP Bridge, healer & CDP
│   ├── shared/                     # Shared analytics ViewModels, sync protocol, pricing, TPS & config schema
│   ├── types/                      # TypeScript contracts and Sidecar SDK declarations
│   └── web/                        # Standalone MD3 Expressive Web Console (Lit + @m3e/web)
├── tests/                          # Unit & end-to-end regression tests
├── LICENSE
├── package.json
├── plugin.json                     # Plugin metadata manifest
└── tsconfig.json
```

</details>

Common dev commands: `bun run typecheck`, `bun test`, and `bun run reload` (rebuild & fast-reload both `:51980` server and Antigravity client). See [`skills/aura-theme/SKILL.md`](skills/aura-theme/SKILL.md) for host config schemas and HTTP API details.

## Credits

Host themes and composer UI design draw inspiration from [**Anarcadia/chuanban-antigravity-theme-patch**](https://github.com/Anarcadia/chuanban-antigravity-theme-patch) by **船板 ([@Anarcadia](https://github.com/Anarcadia))**, specifically referencing:

- Warm-paper light color palette and font stack pairing
- Initial Simplified Chinese UI localization dictionary
- Inline composer metrics capsule concept

Community discussion and feedback on [**LINUX DO**](https://linux.do).

Released under the [MIT](LICENSE) license.
