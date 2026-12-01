<div align="center">

<img src="assets/logo.webp" alt="Antigravity Aura" width="88" height="88" />

# Antigravity Aura

**Multi-harness AI telemetry Web Console, SQLite request & session inspector, and Claude-inspired interface suite for Google Antigravity.**

[![Version](https://img.shields.io/github/v/release/sayakaho/Antigravity-Aura?color=7A1F1A)](https://github.com/sayakaho/Antigravity-Aura/releases)
[![Release CI](https://github.com/sayakaho/Antigravity-Aura/actions/workflows/release.yml/badge.svg)](https://github.com/sayakaho/Antigravity-Aura/actions/workflows/release.yml)
[![Node](https://img.shields.io/badge/node-%3E%3D18.0.0-339933.svg)](https://nodejs.org/)
[![Platform](https://img.shields.io/badge/platform-macOS-lightgrey.svg)](https://github.com/sayakaho/Antigravity-Aura)
[![LINUX DO](https://img.shields.io/badge/community-LINUX_DO-1890ff.svg)](https://linux.do)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

English | [简体中文](README.zh-CN.md)

[Features](#features) · [Screenshots](#screenshots) · [Installation](#installation) · [Configuration](#configuration) · [Architecture](#architecture) · [Credits](#credits)

</div>

> [!IMPORTANT]
> **Platform Notice**: This project has only been tested and verified on **macOS**. Please test and verify compatibility on **Windows** and **Linux** platforms yourself.

## Overview

**Antigravity Aura** combines a native Google Antigravity Plugin + Sidecar runtime with a decoupled standalone **Aura Web Console** (`http://127.0.0.1:51980/web/`).

- **Inside Antigravity**: On launch, the sidecar checks host CDP readiness (safely backing up and idempotently patching `app.asar` if needed), injects Claude-inspired themes, typography, multilingual localization, dual composer telemetry/context capsules, an embedded Overview context card, and a Google multi-account switcher, while keeping the Auxiliary Pane focused on **Preferences & Quick Controls** (`Web Console ↗`).
- **Standalone Web Console**: Built with Lit and Material 3 Expressive (`@m3e/web`), the Web Server aggregates local telemetry across **Antigravity IDE (App)**, **Antigravity CLI**, and **Claude Code** (`~/.claude/projects/*.jsonl`) using native SQLite or built-in WASM fallback. It is launched automatically by the sidecar or can run completely standalone via `aura-server`.

## Screenshots

### Workspace (Light & Dark Presets)

![Antigravity Aura Workspace](assets/screenshot-workspace.png)

### Host Integration — Account Switcher, Telemetry Capsules & Overview Panel

![Antigravity Aura Host Features](assets/screenshot-host.png)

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

### Auxiliary Pane — Preferences & Quick Controls

<div align="center">
  <img src="assets/screenshot-preferences.png" alt="Auxiliary Pane Preferences" width="460" />
</div>

## Features

- **Standalone Aura Web Console & Multi-Harness Analytics**: Runs at `http://127.0.0.1:51980/web/` across **Antigravity App**, **Antigravity CLI**, and **Claude Code** with live auto-refresh and offline snapshot export.
  - **Global Telemetry Overview**: Filter by `Session` (including pinned sessions), `Today`, `Yesterday`, `This Week`, `This Month`, `7 Days`, `30 Days`, `All Time`, or `Custom` dates with period-over-period KPI deltas, multi-harness source chips, Activity Timeline (`Tokens` / `Cost` / `Requests` / `By Model` / `By Account`), Model Speed Trends (`tok/s`), Turn Latency vs. TTFT scatter, Model & Token/Tool Ecosystem donut cards, Subagent Execution split, and Project/Workspace distribution with Finder launch.
  - **Request Inspector & Stream**: SQLite-backed request index (`RequestIndexStore`) with preset windows (`1h`–`All`), search, multi-facet filtering (model, account, project, harness source, cache tier, TTFT/duration thresholds), sortable & customizable columns, interactive hourly throughput/break chart, CSV/JSON export, and split-pane **Request Inspector** detailing timing, context deltas, loaded MCP/Skill/Agent inventory, and cache break diagnosis.
  - **Sessions & Request Waterfall**: Searchable cross-harness session directory with subagent toggle, Context & Cache Hit progression chart, step-level TTFT/Stream waterfall, and direct jump into Request Inspector or Session Overview.
  - **Account Quota & 364-Day Capacity Heatmap**: Tracks App and CLI accounts separately alongside commercial API cost equivalents, rolling 5h / 7d quota calibration, subscription plan badges, and a 364-day capacity heatmap (`Range` / `All Time` + `Bar` / `Heatmap` toggle).
  - **Web Appearance & Offline Snapshots**: Customize Material 3 Expressive dynamic color seeds (`Claude Terracotta`, `Material Violet`, `Teal Slate`, `Vintage Espresso`, `Cobalt Blue`, or custom hex), scheme (`Auto` / `Light` / `Dark`), default landing tab/range/polling interval, and static **Offline Snapshot** export (`2.5K`–`50K` requests) for `file://` viewing.
- **In-Window Host Telemetry & Account Integration**:
  - **Dual Composer Capsules & Popovers**: Displays live generation speed (`tok/s`) + TTFT alongside a dynamic context usage capsule (`ctx%` calibrated to Language Server checkpointer limits), each with dedicated hover/click popovers for thinking vs. response tokens, cache hit rate, context breakdown, and one-click jump to Sidecar Preferences or Web Console Session Waterfall.
  - **Embedded Overview Context Card & Activity Summaries**: Adds a collapsible Context breakdown & cache-hit sparkline card inside the host Overview panel, plus inline tool-count summary badges on collapsed conversation activity groups.
  - **Quick Google Account Switcher & Credential Vault**: Switch authenticated Google accounts in seconds from the host sidebar via an MD3 Google One-style popover showing real avatars, emails, subscription plan badges, and App/CLI active indicators—synchronizing macOS Keychain, `app_storage.json`, and restarting the Language Server automatically.
- **Claude-Inspired Themes & Typography**:
  - **Independent Light & Dark Presets**: Configure separate presets for light (`Claude Light`, `Pure Light`, `Native Default`) and dark (`Claude Dark`, `Vintage Deep`, `Native Default`) modes following your OS appearance.
  - **Dedicated Font Stacks**: Enumerates locally installed fonts with independent controls for Latin UI sans, CJK fallback, monospace code blocks, and chat reading font size.
- **Multilingual Localization, Composer Polish & Hot Reload**: Switch host and panel UI across English, Simplified Chinese (`zh-CN`), Japanese (`ja-JP`), and Korean (`ko-KR`) with `i18n.override.json` support, enable collinear composer alignment and optional wax-seal focus glow, and push configuration or `custom.css` / `custom.js` changes live across windows without restarting.
- **Host Auto-Healing, Tamper Guard & Developer Flag Injection**: Ensures zero-config CDP readiness on launch (with `.bak` backup), resolves stuck settings dialogs and zoom shortcuts, hardens `window.__APP_CONFIG__` and `nativeStorage` against remote experiment resets, and unlocks Antigravity's native Developer Mode and Labs panels.

## Requirements

| Dependency | Requirement | Scope |
| :--- | :--- | :--- |
| **Google Antigravity** | Native Plugin + Sidecar support (CDP auto-healed on first launch if disabled) | Antigravity plugin |
| **Node.js** | `>= 18.0.0` (native `node:sqlite` acceleration on Node 22+, automatic WASM fallback on older versions) or **Bun** | Runtime |
| **Bun** | `>= 1.2` | Build, dev server & test |
| **OS** | macOS (Apple Silicon & Intel) | Runtime & build |

> [!NOTE]
> **Platform Support**: Antigravity Aura is developed, optimized, and verified on macOS. Features such as seamless Google Account switching and Credential Vault synchronization integrate directly with the macOS Keychain (`security`). Compatibility on Windows and Linux has not been verified—please test and verify on those platforms yourself.

## Installation

### Install with Antigravity

Copy this repository URL and send it to **Antigravity** in chat to have it install and enable the plugin for you:

```text
Install the Antigravity Aura plugin from https://github.com/sayakaho/Antigravity-Aura
```

Restart Antigravity after installation completes to load the plugin.

### CLI Quota Bridge

To surface Antigravity CLI quota alongside IDE quota, Aura installs a statusLine wrapper on first Sidecar boot and rewrites the `statusLine.command` in `~/.gemini/antigravity-cli/settings.json` (override the location with `ANTIGRAVITY_CLI_DATA_DIR`). Existing custom status line commands are preserved and chained. Disable it with `"cliQuotaBridge": false` in `config.json` or `AURA_CLI_QUOTA_BRIDGE=0`, then restart Antigravity to restore the original command.

### Release Archive

1. Grab the latest `aura-dashboard-v*.zip` from [GitHub Releases](https://github.com/sayakaho/Antigravity-Aura/releases).
2. Extract the archive so `plugin.json` sits directly inside:
   ```text
   ~/.gemini/config/plugins/aura-dashboard
   ```
3. Restart Antigravity. Use the **Aura Dashboard** Auxiliary Pane for preferences and click **Web Console ↗** (or click the composer capsules) to open the full Web Console.

### Build from Source

```bash
git clone https://github.com/sayakaho/Antigravity-Aura.git
cd Antigravity-Aura

bun install
bun run typecheck
bun test
bun run build
bun run link:plugin
```

Manage the Antigravity plugin or run the standalone Web Console directly:

```bash
# Validate & toggle the built Antigravity plugin
agy plugin validate ./dist/plugins/antigravity
agy plugin enable aura-dashboard
agy plugin disable aura-dashboard

# Run the standalone Web Console server (http://127.0.0.1:51980/web/)
bun run web
# Or rebuild & fast-reload both :51980 Web Server and Antigravity client
bun run reload
```

## Configuration

Host themes, typography, language, composer layout, telemetry polling, and experimental flags can be updated live in **Auxiliary Pane → Aura Dashboard**, while Web Console palettes and offline snapshot preferences live in **Web Console → Settings**.

On first launch, Aura initializes persistent config and cache directories (overridable via `AURA_CONFIG_DIR` / `AURA_CACHE_DIR`) preserved across updates:
- **Config & State**: `~/.config/aura/` on macOS/Linux (`%APPDATA%\aura\` on Windows)
- **Cache, Indexes & Offline Bundle**: `~/.cache/aura/` on macOS/Linux (`%LOCALAPPDATA%\aura\Cache\` on Windows)

| File / Directory | Location | Description |
| :--- | :--- | :--- |
| `config.json` | Config | Main schema-validated plugin configuration (`AuraConfig`) |
| `custom.css` | Config | User stylesheet appended when `modules.customCss` is enabled |
| `custom.js` | Config | Top-level window script executed when `modules.customJs` is enabled |
| `i18n.override.json` | Config | Custom key-value overrides merged over the active locale dictionary |
| `accounts_vault.json` | Config | Local credential vault and profile metadata for Google multi-account quick switching |
| `account_timeline.json` / `account_timeline.cli.json` | Config | Auto-managed runtime state attributing IDE and CLI account spans separately |
| `quota_calibration.json` / `quota_baselines.json` | Config | Differential 5h / 7d quota capacity calibration and per-account window baselines |
| `bin/cli-statusline-bridge.mjs` | Config | Generated statusLine wrapper forwarding CLI quota to `/api/quota/ingest` |
| `aura_requests_index.db` / `aura_analytics_cache_v20.json` | Cache | Rebuildable SQLite request index and analytics aggregation cache |
| `web/` | Cache | Exported static offline snapshot bundle (`index.html` + chunked JSONP data) |

## Architecture

```text
Multi-Harness Local Stores
  ├── Antigravity IDE SQLite / Protobuf + Language Server
  ├── Antigravity CLI (cli.log / antigravity-acp)
  └── Claude Code (~/.claude/projects/*.jsonl)
        │
        ├──► Standalone Aura Web Server — dist/server/cli.mjs (127.0.0.1:51980)
        │       ├── HarnessAdapterRegistry (Antigravity & Claude Code adapters)
        │       ├── GlobalAnalyticsEngine + SQLite RequestIndexStore
        │       └── MD3 Expressive Web Console (dist/server/web/) & Offline Export
        │
        └──► Antigravity Sidecar — dist/plugins/antigravity/sidecars/dashboard/main.mjs
                ├── Zero-config host app.asar auto-healer (with .bak backup)
                ├── Config validation, bundle compiler & CDP hot CSS/JS injection
                ├── AccountVault / Keychain sync & Language Server restart
                ├── Preferences Webview (Auxiliary Pane) & Web Server auto-launcher
                │
                └──► Host Window — Injected Runtime
                        ├── Modular theme stylesheets, font stacks & composer layout
                        ├── WeakMap localizer (zh-CN / ja-JP / ko-KR) & tamper guard
                        └── Dual telemetry/context capsules, Overview card & account bar
```

<details>
<summary>Repository Structure</summary>

```text
Antigravity-Aura/
├── .github/workflows/release.yml   # CI verification & release packaging
├── assets/                         # Plugin icon and preview screenshots
├── scripts/                        # Multi-target build, plugin symlink & fast reload scripts
├── skills/aura-theme/SKILL.md      # Bundled skill manifest, config schema & HTTP API reference
├── src/
│   ├── harness/                    # Multi-harness adapter registry (Antigravity, Claude Code)
│   ├── harness-targets/            # Decoupled plugin distribution manifest generators
│   ├── injection/                  # In-window runtime, styles/, locales/, capsules, context card & fixes
│   ├── panel/                      # Auxiliary Pane Preferences frontend & panel i18n
│   ├── presets/                    # Default templates for persistent user config
│   ├── server/                     # Sidecar backend, standalone Web server, analytics/ engine, healer & CDP
│   ├── shared/                     # Shared analytics ViewModels, pricing, TPS, project & schema validation
│   ├── types/                      # TypeScript contracts and Sidecar SDK declarations
│   └── web/                        # Standalone MD3 Expressive Web Console (Lit + @m3e/web)
├── tests/                          # Unit tests
├── LICENSE
├── package.json
├── plugin.json                     # Antigravity plugin manifest
└── tsconfig.json
```

</details>

See [`skills/aura-theme/SKILL.md`](skills/aura-theme/SKILL.md) for config schemas, customization hooks, and HTTP API endpoints.

## Credits

This project draws design foundations from [**Anarcadia/chuanban-antigravity-theme-patch**](https://github.com/Anarcadia/chuanban-antigravity-theme-patch) by **船板 ([@Anarcadia](https://github.com/Anarcadia))**, specifically referencing:

- Warm-paper light color palette and font stack pairing
- Initial Simplified Chinese UI localization dictionary
- Inline composer metrics capsule concept

Community discussion and feedback on [**LINUX DO**](https://linux.do).

Released under the [MIT](LICENSE) license.
