<div align="center">

<img src="assets/logo.webp" alt="Antigravity Aura" width="88" height="88" />

# Antigravity Aura

**面向 Google Antigravity 与多端 AI Harness 的性能监控 Web 控制台、SQLite 请求分析器与 Anthropic 风格界面套件。**

[![Version](https://img.shields.io/github/v/release/sayakaho/Antigravity-Aura?color=7A1F1A)](https://github.com/sayakaho/Antigravity-Aura/releases)
[![Release CI](https://github.com/sayakaho/Antigravity-Aura/actions/workflows/release.yml/badge.svg)](https://github.com/sayakaho/Antigravity-Aura/actions/workflows/release.yml)
[![Node](https://img.shields.io/badge/node-%3E%3D18.0.0-339933.svg)](https://nodejs.org/)
[![Platform](https://img.shields.io/badge/platform-macOS-lightgrey.svg)](https://github.com/sayakaho/Antigravity-Aura)
[![LINUX DO](https://img.shields.io/badge/community-LINUX_DO-1890ff.svg)](https://linux.do)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[English](README.md) | 简体中文

[功能特性](#功能特性) · [界面预览](#界面预览) · [安装](#安装) · [配置](#配置) · [架构](#架构) · [致谢](#致谢)

</div>

> [!IMPORTANT]
> **平台提示**：本项目仅在 **macOS** 平台上测试通过，**Windows**、**Linux** 平台请自行验证。

## 简介

**Antigravity Aura** 由运行于 Google Antigravity 原生 Plugin + Sidecar 生命周期内的宿主增强套件，以及独立解耦的 **Aura Web 控制台**（`http://127.0.0.1:51980/web/`）共同组成：

- **Antigravity 宿主集成**：Sidecar 启动后自动检测 CDP 就绪状态（必要时自动保留 `.bak` 备份并幂等注入 `--remote-debugging-port=0`），通过 CDP 向活跃窗口热注入 Claude 风格主题、三轨字体、多语言本地化、输入框双指标胶囊、Overview 上下文构成卡片与原生 Google 账号快捷切换栏；右侧辅助面板专注于实时 **偏好设置与快捷控制**，顶部提供一键直达 **Web Console ↗** 入口。
- **独立 Aura Web 控制台**：基于 Lit 与 Material 3 Expressive（`@m3e/web`）构建，通过原生 SQLite 驱动或内置 WASM 兜底引擎统一解析 **Antigravity IDE（App）**、**Antigravity CLI** 与 **Claude Code**（`~/.claude/projects/*.jsonl`）本地遥测记录，可由 Sidecar 自动拉起，也可通过 `aura-server` 独立无头运行。

## 界面预览

### 主工作台（明暗主题对比）

![Antigravity Aura 主工作台对比](assets/screenshot-workspace.png)

### 宿主集成 — 账号切换、双遥测胶囊与 Overview 上下文面板

![Antigravity Aura 宿主功能全景](assets/screenshot-host.png)

### Aura Web 控制台 — 全局遥测总览（Overview）

![Aura Web 控制台全局概览](assets/screenshot-analytics.png)

### Aura Web 控制台 — 请求分析与会话瀑布流

<table>
  <tr>
    <th width="50%">Requests 请求流与检查器</th>
    <th width="50%">Sessions 会话列表与步进瀑布图</th>
  </tr>
  <tr>
    <td valign="top" align="center">
      <img src="assets/screenshot-web-requests.png" alt="Requests 请求流与检查器" width="100%" />
    </td>
    <td valign="top" align="center">
      <img src="assets/screenshot-web-sessions.png" alt="Sessions 会话列表与步进瀑布图" width="100%" />
    </td>
  </tr>
</table>

### 宿主辅助面板 — Preferences 偏好设置

<div align="center">
  <img src="assets/screenshot-preferences.png" alt="辅助面板偏好设置" width="460" />
</div>

## 功能特性

- **独立 Aura Web 控制台与多 Harness 遥测分析**：固定本地端口 `http://127.0.0.1:51980/web/`，聚合 **Antigravity App**、**Antigravity CLI** 与 **Claude Code** 数据源，支持实时自动刷新与离线快照导出。
  - **全局概览（Overview）**：支持按当前会话（含固定会话）、今日、昨日、本周、本月、近 7/30 天、全部时间与自定义日期聚合，展示环比 KPI 变化标签、多数据源筛选芯片、活跃度时间轴（Tokens / 成本 / 请求数 / 按模型 / 按账号）、模型速率趋势（`tok/s`）、首字与总耗时散点图、模型消耗与 Token 构成/工具生态环形图、子代理执行拆分以及支持一键在访达中打开的工作区分布。
  - **请求流与深度检查器（Requests）**：基于 SQLite 请求索引（`RequestIndexStore`），提供时间窗口切换（`1h`–`All`）、全文检索、多维分面过滤（模型、账号、项目、数据源、缓存状态、TTFT/总耗时阈值）、可定制排序列、按小时刷选吞吐趋势图、CSV/JSON 导出，以及分屏 **Request Inspector**（耗时拆分、上下文类别增量对比、已加载 MCP / Skill / Agent 清单与缓存失效诊断）。
  - **会话浏览与瀑布流（Sessions）**：支持跨 Harness 会话检索与子代理线程开关，提供会话上下文与缓存命中率演进图、逐请求 TTFT / Stream 瀑布条，并支持一键跳转至单步请求检查器或会话概览。
  - **账号配额与一年期容量热力图**：独立追踪 App 与 CLI 账号消耗及商业 API 等价成本，实时展示订阅 Plan 标签、滚动 5h / 7d 配额校准容量，以及支持区间/全量、柱状/364 天热力矩阵切换的活跃度视图。
  - **Web 外观定制与离线快照（Settings）**：支持 Material 3 Expressive 动态主题种子色（`Claude Terracotta`、`Material Violet`、`Teal Slate`、`Vintage Espresso`、`Cobalt Blue` 或自定义色值）、明暗模式、默认落地页与轮询间隔配置，以及 `2.5K`–`50K` 规模的静态 **离线快照**（`file://` 直开）导出。
- **宿主窗口实时遥测与账号管理**：
  - **输入框双胶囊与双弹窗**：底栏并行展示实时生成速率（`tok/s`）+ TTFT 胶囊与动态上下文水位胶囊（`ctx%` 自动对齐 Language Server 检查点上限），点击分别弹出专属详情卡片（思考链与正文 Token 拆解、缓存命中率、上下文构成明细），并支持一键打开侧边栏或跳转 Web 控制台会话瀑布流。
  - **Overview 内嵌上下文卡片与活动摘要**：在宿主 Overview 面板中嵌入可折叠的上下文占用卡片（系统提示词、系统工具、MCP、技能、子代理、对话历史与缓存命中率微曲线），并在折叠步骤组旁展示工具调用摘要徽章。
  - **Google 账号快速切换与凭据保险库**：在宿主左侧栏底部提供真实头像、邮箱与订阅 Plan 标签，配合 MD3 Google One 风格切换弹窗与 App/CLI 双端状态标注，切换时自动同步系统 Keychain 与 `app_storage.json` 并平滑重启 Language Server。
- **Claude 风格主题与字体混排**：
  - **双模式独立预设**：为亮色（`Claude Light`、`Pure Light`、`Native Default`）与暗色（`Claude Dark`、`Vintage Deep`、`Native Default`）分别配置方案，随系统外观自动切换。
  - **三轨字体独立配置**：自动枚举本机已安装字体，支持西文主字体、CJK 中文回退、等宽代码字体与对话阅读字号分别设置。
- **多语言本地化、细节打磨与热重载**：支持英文、简体中文（`zh-CN`）、日语（`ja-JP`）与韩语（`ko-KR`）基于 `WeakMap` 的非破坏式动态切换（支持 `i18n.override.json` 覆盖），支持底栏共线对齐与暗红蜡封聚焦边框；面板修改与 `custom.css` / `custom.js` 均支持跨窗口热生效，开发期可通过 `bun run reload` 秒级刷新。
- **零配置自愈、防篡改守卫与开发者特性注入**：启动时自动保障宿主 CDP 注入就绪（保留 `.bak` 备份），修复设置弹窗与缩放快捷键问题；通过 `window.__APP_CONFIG__` 代理与 `nativeStorage` 守卫防止远程实验覆盖，稳定解锁原生 Developer 模式与 Labs 面板。

## 环境要求

| 依赖 | 要求 | 适用阶段 |
| :--- | :--- | :--- |
| **Google Antigravity** | 支持 Plugin + Sidecar（若未开启 CDP，首次启动将自动安全自愈） | Antigravity 插件运行 |
| **Node.js** | `>= 18.0.0`（Node 22+ 原生 `node:sqlite` 加速，低版本自动 WASM 兜底）或 **Bun** | 运行时 |
| **Bun** | `>= 1.2` | 源码构建、独立服务与测试 |
| **系统** | macOS（Apple Silicon / Intel） | 运行与构建 |

> [!NOTE]
> **系统兼容性说明**：本项目仅在 macOS 平台上测试通过，Google 账号无感切换与凭据保险库深度依赖 macOS 系统钥匙串（Keychain / `security`）；Windows 与 Linux 平台暂未验证，请自行测试确认。

## 安装

### 使用 Antigravity 安装

将本仓库链接直接复制发送给 **Antigravity**，让它为你完成安装并启用插件：

```text
请帮我安装这个 Antigravity 插件：https://github.com/sayakaho/Antigravity-Aura
```

安装完成后重启 Antigravity 即可加载插件。

### CLI 配额桥接

为了让 Antigravity CLI 的配额与 IDE 配额一并展示，Aura 会在 Sidecar 首次启动时安装 statusLine 包装脚本，并改写 `~/.gemini/antigravity-cli/settings.json` 中的 `statusLine.command`（可通过 `ANTIGRAVITY_CLI_DATA_DIR` 覆盖路径）。若你原本配置了自定义状态栏命令，会被保留并串联执行。在 `config.json` 中设置 `"cliQuotaBridge": false`，或设置 `AURA_CLI_QUOTA_BRIDGE=0`，然后重启 Antigravity 即可还原原命令并移除桥接。

### 下载构建产物

1. 去 [GitHub Releases](https://github.com/sayakaho/Antigravity-Aura/releases) 下载最新的 `aura-dashboard-v*.zip`。
2. 解压至插件目录，确保 `plugin.json` 位于该目录根部：
   ```text
   ~/.gemini/config/plugins/aura-dashboard
   ```
3. 重启 Antigravity。在右侧辅助面板 **Aura Dashboard** 中管理偏好设置，点击顶部 **Web Console ↗**（或点击输入框胶囊）即可在浏览器打开完整的 Web 控制台。

### 源码构建

```bash
git clone https://github.com/sayakaho/Antigravity-Aura.git
cd Antigravity-Aura

bun install
bun run typecheck
bun test
bun run build
bun run link:plugin
```

通过 Antigravity CLI 校验管理插件，或单独运行 Web 控制台服务：

```bash
# 校验并管理构建后的 Antigravity 插件
agy plugin validate ./dist/plugins/antigravity
agy plugin enable aura-dashboard
agy plugin disable aura-dashboard

# 单独启动独立 Web 控制台服务端（http://127.0.0.1:51980/web/）
bun run web
# 或一键重新构建并热重启 :51980 服务端与 Antigravity 客户端
bun run reload
```

## 配置

宿主主题、字体、语言、布局、胶囊采样率与实验特性可在 **辅助面板 → Aura Dashboard** 中实时调整；Web 控制台配色与离线快照策略可在 **Web Console → Settings** 中配置。

首次启动时，会在以下持久化目录中初始化配置与缓存（可通过 `AURA_CONFIG_DIR` / `AURA_CACHE_DIR` 覆盖），后续升级插件不会覆盖其中的用户文件：
- **配置与状态目录**：macOS / Linux 为 `~/.config/aura/`（Windows 为 `%APPDATA%\aura\`）
- **缓存、索引与离线包目录**：macOS / Linux 为 `~/.cache/aura/`（Windows 为 `%LOCALAPPDATA%\aura\Cache\`）

| 文件 / 目录 | 所在目录 | 说明 |
| :--- | :--- | :--- |
| `config.json` | 配置目录 | 经 Schema 校验的插件主配置文件（`AuraConfig`） |
| `custom.css` | 配置目录 | 启用 `modules.customCss` 后追加加载的自定义样式表 |
| `custom.js` | 配置目录 | 启用 `modules.customJs` 后在顶层窗口执行的扩展脚本 |
| `i18n.override.json` | 配置目录 | 覆盖当前激活语言词典的自定义词条 |
| `accounts_vault.json` | 配置目录 | Google 多账号快速切换与凭据保险库本地存储 |
| `account_timeline.json` / `account_timeline.cli.json` | 配置目录 | 运行时自动维护的账号时间线，分别归属 IDE 与 CLI 会话 |
| `quota_calibration.json` / `quota_baselines.json` | 配置目录 | 5h / 7d 配额容量校准数据与按账号保存的窗口基线 |
| `bin/cli-statusline-bridge.mjs` | 配置目录 | 自动生成的 statusLine 包装脚本，将 CLI 配额转发到 `/api/quota/ingest` |
| `aura_requests_index.db` / `aura_analytics_cache_v20.json` | 缓存目录 | 可重建的 SQLite 请求明细索引与聚合分析缓存 |
| `web/` | 缓存目录 | 导出的静态离线快照包（`index.html` 与分片 JSONP 数据） |

## 架构

```text
多端本地数据源
  ├── Antigravity IDE SQLite / Protobuf 与 Language Server
  ├── Antigravity CLI（cli.log / antigravity-acp）
  └── Claude Code（~/.claude/projects/*.jsonl）
        │
        ├──► 独立 Aura Web Server — dist/server/cli.mjs（127.0.0.1:51980）
        │       ├── HarnessAdapterRegistry（Antigravity 与 Claude Code 适配器）
        │       ├── GlobalAnalyticsEngine 与 SQLite RequestIndexStore
        │       └── MD3 Expressive Web 控制台（dist/server/web/）及离线导出
        │
        └──► Antigravity Sidecar — dist/plugins/antigravity/sidecars/dashboard/main.mjs
                ├── 零配置宿主 app.asar 自愈（自动保留 .bak 备份）
                ├── 配置校验、注入包编译与 CDP CSS/JS 热推送
                ├── AccountVault / Keychain 同步与 Language Server 重启
                ├── 辅助面板 Preferences Webview 与 Web Server 自动拉起
                │
                └──► Host Window — 宿主窗口注入运行时
                        ├── 模块化主题样式、三轨字体栈与输入框布局
                        ├── WeakMap 多语言本地化（zh-CN / ja-JP / ko-KR）与防篡改守卫
                        └── 双指标/上下文胶囊、Overview 上下文卡片与账号切换栏
```

<details>
<summary>目录结构</summary>

```text
Antigravity-Aura/
├── .github/workflows/release.yml   # CI 校验与构建发布流程
├── assets/                         # 插件图标与预览截图
├── scripts/                        # 多目标构建、软链与热重载脚本
├── skills/aura-theme/SKILL.md      # 内置技能声明、配置 Schema 与 HTTP API 规范
├── src/
│   ├── harness/                    # 多 Harness 适配器注册表（Antigravity、Claude Code）
│   ├── harness-targets/            # 插件分发目标清单生成器
│   ├── injection/                  # 宿主窗口注入运行时、styles/、locales/、双胶囊与上下文卡片
│   ├── panel/                      # 辅助面板 Preferences 前端与面板多语言引擎
│   ├── presets/                    # 用户配置目录初始模板
│   ├── server/                     # Sidecar 后端、独立 Web 服务、analytics/ 引擎、自愈与 CDP
│   ├── shared/                     # 共享分析 ViewModel、定价、TPS、项目解析与配置校验
│   ├── types/                      # TypeScript 契约与 Sidecar SDK 声明
│   └── web/                        # 独立 MD3 Expressive Web 控制台（Lit + @m3e/web）
├── tests/                          # 单元测试
├── LICENSE
├── package.json
├── plugin.json                     # 插件清单
└── tsconfig.json
```

</details>

配置结构、扩展脚本契约与 HTTP 接口细节参见 [`skills/aura-theme/SKILL.md`](skills/aura-theme/SKILL.md)。

## 致谢

本项目参考了 **船板（[@Anarcadia](https://github.com/Anarcadia)）** 的 [**chuanban-antigravity-theme-patch**](https://github.com/Anarcadia/chuanban-antigravity-theme-patch)，主要借鉴了以下部分：

- 暖纸色亮色配色方案与字体混排思路
- 初版简体中文界面翻译词典
- 输入框实时指标胶囊构想

欢迎在 [**LINUX DO**](https://linux.do) 社区交流与反馈使用体验。

本项目遵循 [MIT](LICENSE) 协议开源。
