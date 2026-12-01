<div align="center">

<img src="assets/logo.webp" alt="Antigravity Aura" width="88" height="88" />

# Antigravity Aura

**Theme presets, custom font stacks, and local SQLite performance analytics for Google Antigravity, built on the native Plugin + Sidecar API.**

[![Version](https://img.shields.io/badge/version-0.4.0-7A1F1A.svg)](https://github.com/sayakaho/Antigravity-Aura/releases)
[![Release CI](https://github.com/sayakaho/Antigravity-Aura/actions/workflows/release.yml/badge.svg)](https://github.com/sayakaho/Antigravity-Aura/actions/workflows/release.yml)
[![Node](https://img.shields.io/badge/node-%3E%3D18.0.0-339933.svg)](https://nodejs.org/)
[![Platform](https://img.shields.io/badge/platform-macOS-lightgrey.svg)](https://github.com/sayakaho/Antigravity-Aura)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

English | [简体中文](README.zh-CN.md)

[Features](#features) · [Screenshots](#screenshots) · [Installation](#installation) · [Configuration](#configuration) · [Architecture](#architecture) · [Credits](#credits)

</div>

## Overview

**Antigravity Aura** runs inside Google Antigravity's native Plugin + Sidecar lifecycle without external OS daemons. On startup, the sidecar automatically checks host CDP readiness (safely backing up and idempotently patching `app.asar` to enable `--remote-debugging-port=0` if needed), attaches to active windows over CDP for live style and script injection, provides seamless Google multi-account switching directly in the sidebar, and adaptively reads the local SQLite conversation store via native drivers or built-in WASM fallback to serve an analytics and preferences panel in the Auxiliary Pane.

## Screenshots

### Workspace

![Antigravity Aura Workspace](assets/screenshot-workspace.png)

### Auxiliary Pane

<table>
  <tr>
    <th width="50%">Analytics</th>
    <th width="50%">Preferences</th>
  </tr>
  <tr>
    <td valign="top" align="center">
      <img src="assets/screenshot-analytics.png" alt="Analytics Dashboard" width="100%" />
    </td>
    <td valign="top" align="center">
      <img src="assets/screenshot-preferences.png" alt="Preferences" width="100%" />
    </td>
  </tr>
</table>

## Features

- **Real-Time Telemetry & Local Analytics**: Track live generation metrics and historical usage directly from your local Antigravity conversations.
  - **Inline Telemetry Capsule**: Displays the latest response's generation speed (`tok/s`), TTFT, dynamic context usage, and output tokens on the composer bar. Automatically adapts the context compression waterline to the active model's official checkpointer limits (e.g. 512k / 256k / 128k) via Language Server metadata, instantly recalculates upon switching models in the UI, and provides hover breakdowns for thinking vs. response tokens, cache hit rate, and compaction headroom; click to toggle the side panel.
  - **Analytics Dashboard**: Filter by the active session or time range (`Today`, `Last 7 Days`, `Last 30 Days`, `Custom`) to track token efficiency, Gemini API equivalent costs, per-model speed and latency trends, and tool or workspace breakdowns.
  - **Account Quota & Capacity Heatmap**: Inspect per-account token consumption and plan tiers alongside a 1-year capacity activity heatmap and rolling 5h / 7d quota bucket estimates.
  - **Quick Google Account Switcher & Credential Vault**: Seamlessly switch between authenticated Google accounts in seconds via an authentic account badge in the host sidebar or panel. Displays genuine user avatars, emails, and plan tiers (e.g. Google AI Pro) backed by an auto-synchronized credential vault.
- **Claude-Inspired Themes & Typography**: Cohesive light and dark palettes paired with clean multilingual text rendering.
  - **Independent Light & Dark Presets**: Configure separate themes for light (`Claude Light`, `Pure Light`, `Native Default`) and dark (`Claude Dark`, `Vintage Deep`, `Native Default`) appearances that follow your OS theme automatically.
  - **Dedicated Font Stacks**: Enumerates locally installed fonts with separate controls for Latin UI sans, CJK fallback, monospace code blocks, and chat reading size.
- **Multilingual Localization, Composer Polish & Live Reload**: Switch both the host UI and the Aura panel cleanly across English, Simplified Chinese (`zh-CN`), Japanese (`ja-JP`), and Korean (`ko-KR`) with custom dictionary overrides, refine bottom composer toolbar alignment and optional wax-seal focus styling, and apply panel changes or `custom.css` / `custom.js` hooks live across open windows without restarting.
- **Host Auto-Healing, Tamper Guard & Developer Flag Injection**: Automatically ensures zero-config CDP injection on launch (with `.bak` backup), resolves stuck settings dialogs, restores broken window zoom shortcuts, hardens `window.__APP_CONFIG__` and `nativeStorage` against remote experiment resets, and reliably unlocks Antigravity's native Developer Mode and Labs panels with clear client/server boundary guidance.

## Requirements

| Dependency | Requirement | Scope |
| :--- | :--- | :--- |
| **Google Antigravity** | Native Plugin + Sidecar support (CDP auto-healed on first launch if disabled) | Runtime |
| **Node.js** | `>= 18.0.0` (native acceleration on Node 22+, automatic WASM fallback on older versions) or **Bun** | Runtime |
| **Bun** | `>= 1.2` | Build & test |
| **OS** | macOS (Apple Silicon & Intel) | Runtime & build |

> [!NOTE]
> **Platform Support**: Antigravity Aura is developed, optimized, and verified on macOS. Key features such as seamless Google Account switching and Credential Vault synchronization directly integrate with the native macOS Keychain (`security`). Windows and Linux are currently untested and not officially supported.

## Installation

### Install with Antigravity

Copy this repository URL and send it to **Antigravity** in chat to have it install and enable the plugin for you:

```text
Install the Antigravity Aura plugin from https://github.com/sayakaho/Antigravity-Aura
```

Restart Antigravity after installation completes to load the plugin.

### Release Archive

1. Grab the latest `aura-dashboard-v*.zip` from [GitHub Releases](https://github.com/sayakaho/Antigravity-Aura/releases).
2. Extract the archive so `plugin.json` sits directly inside:
   ```text
   ~/.gemini/config/plugins/aura-dashboard
   ```
3. Restart Antigravity. Click the telemetry capsule in the composer bar or switch to **Aura Dashboard** in the Auxiliary Pane.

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

Manage the plugin via the Antigravity CLI:

```bash
agy plugin validate ./dist
agy plugin enable aura-dashboard
agy plugin disable aura-dashboard
```

## Configuration

Themes, typography, polling intervals, and experimental flags can be updated live in **Auxiliary Pane → Preferences**.

On first launch, Aura initializes persistent config and cache directories (overridable via `AURA_CONFIG_DIR` / `AURA_CACHE_DIR`) preserved across plugin updates:
- **Config & State**: `~/.config/aura/` on macOS/Linux (`%APPDATA%\aura\` on Windows)
- **Cache, Indexes & Offline Bundle**: `~/.cache/aura/` on macOS/Linux (`%LOCALAPPDATA%\aura\Cache\` on Windows)

| File / Directory | Location | Description |
| :--- | :--- | :--- |
| `config.json` | Config | Main schema-validated plugin configuration (`AuraConfig`) |
| `custom.css` | Config | User stylesheet appended when `modules.customCss` is enabled |
| `custom.js` | Config | Top-level window script executed when `modules.customJs` is enabled |
| `i18n.override.json` | Config | Custom key-value overrides merged over the active locale dictionary |
| `accounts_vault.json` | Config | Local credential vault and profile metadata for Google multi-account quick switching |
| `account_timeline*.json` / `quota_*.json` | Config | Auto-managed runtime state for account timelines and differential 5h / 7d quota calibration |
| `aura_requests_index.db` / `aura_analytics_cache_v20.json` | Cache | Rebuildable SQLite request index and analytics aggregation cache |
| `web/` | Cache | Exported static offline snapshot bundle (`index.html` + chunked JSONP data) |

## Architecture

```text
Antigravity Host
   │
   ├──► Sidecar Server — dist/sidecars/dashboard/main.mjs
   │       ├── Zero-config host app.asar auto-healer (with .bak backup)
   │       ├── Local SQLite/Protobuf parser & Language Server quota/account telemetry
   │       ├── Config validation & injection bundle compiler
   │       ├── CDP target discovery & hot CSS/JS injection
   │       └── HTTP server for the Auxiliary Pane Webview
   │
   └──► Host Window — Injected Runtime
           ├── Modular theme stylesheets, font stacks & composer layout
           ├── WeakMap multilingual localizer (zh-CN / ja-JP / ko-KR) & host fixes
           └── Inline telemetry capsule, Google account switcher & experimental flag sync
```

<details>
<summary>Repository Structure</summary>

```text
Antigravity-Aura/
├── .github/workflows/release.yml   # CI verification & release packaging
├── assets/                         # Plugin icon and preview screenshots
├── scripts/                        # Build and plugin symlink scripts
├── skills/aura-theme/SKILL.md      # Bundled skill manifest, config schema & HTTP API reference
├── src/
│   ├── injection/                  # In-window runtime, modular styles/, locales/, and host fixes
│   ├── panel/                      # Auxiliary Pane Webview frontend & panel i18n
│   ├── presets/                    # Default templates for persistent user config
│   ├── server/                     # Sidecar backend, host healer, SQLite/Protobuf parser, and CDP client
│   ├── shared/                     # Shared pricing registry, TPS calculation, and schema validation
│   └── types/                      # TypeScript contracts and Sidecar SDK declarations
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

Released under the [MIT](LICENSE) license.
