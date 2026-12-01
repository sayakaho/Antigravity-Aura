<div align="center">

<img src="assets/logo.webp" alt="Antigravity Aura" width="88" height="88" />

# Antigravity Aura

**Anthropic 风格的明暗主题、字体混排与本地性能监控插件，基于 Google Antigravity 原生 Plugin + Sidecar 机制实现。**

[![Version](https://img.shields.io/badge/version-0.4.0-7A1F1A.svg)](https://github.com/sayakaho/Antigravity-Aura/releases)
[![Release CI](https://github.com/sayakaho/Antigravity-Aura/actions/workflows/release.yml/badge.svg)](https://github.com/sayakaho/Antigravity-Aura/actions/workflows/release.yml)
[![Node](https://img.shields.io/badge/node-%3E%3D18.0.0-339933.svg)](https://nodejs.org/)
[![Platform](https://img.shields.io/badge/platform-macOS-lightgrey.svg)](https://github.com/sayakaho/Antigravity-Aura)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[English](README.md) | 简体中文

[功能特性](#功能特性) · [界面预览](#界面预览) · [安装](#安装) · [配置](#配置) · [架构](#架构) · [致谢](#致谢)

</div>

## 简介

**Antigravity Aura** 运行于 Google Antigravity 的原生 Plugin + Sidecar 生命周期内，无需常驻系统守护进程或手动启动参数。Sidecar 随宿主启动后会自动检测 CDP 就绪状态（必要时自动备份 `app.asar.bak` 并幂等注入 `--remote-debugging-port=0` 实现零配置接入），通过 CDP 协议向活跃窗口热注入样式、扩展脚本与原生 Google 账号快捷切换栏，并自适应使用原生 SQLite 驱动或内置 WASM 引擎解析本地对话库，在侧边栏提供实时性能统计与偏好设置面板。

## 界面预览

### 主工作台

![Antigravity Aura 主工作台对比](assets/screenshot-workspace.png)

### 侧边栏面板

<table>
  <tr>
    <th width="50%">Analytics 性能统计</th>
    <th width="50%">Preferences 偏好设置</th>
  </tr>
  <tr>
    <td valign="top" align="center">
      <img src="assets/screenshot-analytics.png" alt="Analytics 性能统计" width="100%" />
    </td>
    <td valign="top" align="center">
      <img src="assets/screenshot-preferences.png" alt="Preferences 偏好设置" width="100%" />
    </td>
  </tr>
</table>

## 功能特性

- **实时遥测与本地性能看板**：基于本地对话记录提供从即时状态到历史复盘的全链路监控。
  - **输入框指标胶囊**：在输入框底栏实时展示最近一次响应的生成速率（`tok/s`）、TTFT、动态上下文占用与输出量。根据 Language Server 官方检查点元数据自动自适应当前模型的压缩水位线（如 512k / 256k / 128k），并在界面切换模型时秒级重算刷新；悬停可查看思考链与正文拆解、缓存命中率及距压缩剩余空间，点击即可快速展开侧边栏。
  - **多维度性能看板**：支持按当前会话或指定时间范围（今日、近 7/30 天、自定义日期等）聚合统计，覆盖 Token 构成与缓存效率、Gemini 模型 API 等价成本、各模型实测速率与延迟分布，以及工具调用和工作区占比。
  - **账号配额与一年期活跃度热力图**：直观展示多账号消耗占比与当前 Plan 订阅状态，配合一年期容量活跃度热力矩阵与 5h / 7d 配额预算反推，随时掌握账号额度演变。
  - **Google 账号快速切换与凭证保险库**：在宿主左侧栏底部与控制面板内一键快速切换已认证的 Google 账号，免去重复登录，常驻显示真实头像、邮箱与订阅 Plan（如 Google AI Pro）标签，并自动同步 Keychain 与本地安全保险库凭据。
- **Claude 风格主题与字体混排**：统一明暗视觉观感，解决原版界面中英混排的割裂问题。
  - **双模式独立预设**：为亮色（`Claude Light`、`Pure Light`、`Native Default`）与暗色（`Claude Dark`、`Vintage Deep`、`Native Default`）分别指定独立方案，随系统外观自动切换。
  - **三轨字体独立配置**：自动识别本机已安装字体，支持西文主字体、CJK 中文回退、等宽代码字体与对话阅读字号分别设置。
- **多语言本地化、细节打磨与跨窗口热重载**：支持英文、简体中文（`zh-CN`）、日语（`ja-JP`）与韩语（`ko-KR`）在宿主界面与 Aura 侧边栏面板间无损切换，并支持自定义词典覆盖；提供输入框工具栏水平对齐与可选暗红蜡封聚焦边框，所有面板设置与 `custom.css` / `custom.js` 扩展均跨窗口即时生效、无需重启。
- **零配置自愈、防篡改守卫与开发者特性注入**：启动时自动保障宿主 CDP 注入就绪（自动保留 `.bak` 备份），修复设置弹窗偶发无法打开的问题并恢复窗口缩放快捷键；通过深度代理与存储防篡改守卫确保 Antigravity 原生 Developer 开发者模式稳定解锁，并提供清晰的客户端功能与服务端依赖边界指引。

## 环境要求

| 依赖 | 要求 | 适用阶段 |
| :--- | :--- | :--- |
| **Google Antigravity** | 支持 Plugin + Sidecar（若未开启 CDP，首次启动将自动安全自愈） | 运行时 |
| **Node.js** | `>= 18.0.0`（Node 22+ 原生加速，低版本自动 WASM 兜底）或 **Bun** | 运行时 |
| **Bun** | `>= 1.2` | 源码构建与测试 |
| **系统** | macOS（Apple Silicon / Intel） | 运行与构建 |

> [!NOTE]
> **系统兼容性说明**：本项目目前主要面向 macOS 环境开发并经过完整实测。Google 账号无感快速切换与凭证保险库深度依赖 macOS 系统钥匙串（Keychain / `security` 服务）；Windows 与 Linux 平台暂未进行充分测试，暂不提供官方支持与可用性保证。

## 安装

### 使用 Antigravity 安装

将本仓库链接直接复制发送给 **Antigravity**，让它为你完成安装并启用插件：

```text
请帮我安装这个 Antigravity 插件：https://github.com/sayakaho/Antigravity-Aura
```

安装完成后重启 Antigravity 即可加载插件。

### 下载构建产物

1. 去 [GitHub Releases](https://github.com/sayakaho/Antigravity-Aura/releases) 下载最新的 `aura-dashboard-v*.zip`。
2. 解压至插件目录，确保 `plugin.json` 位于该目录根部：
   ```text
   ~/.gemini/config/plugins/aura-dashboard
   ```
3. 重启 Antigravity，点击输入框底栏指标胶囊或在右侧辅助面板（Auxiliary Pane）标签栏中选择 **Aura Dashboard** 打开面板。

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

可通过 Antigravity CLI 校验并管理插件状态：

```bash
agy plugin validate ./dist
agy plugin enable aura-dashboard
agy plugin disable aura-dashboard
```

## 配置

常规主题、字体与采样参数可直接在侧边栏 **Preferences** 中实时修改。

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
| `account_timeline*.json` / `quota_*.json` | 配置目录 | 运行时自动维护的账号时间线与 5h / 7d 配额差分校准数据 |
| `aura_requests_index.db` / `aura_analytics_cache_v20.json` | 缓存目录 | 可重建的 SQLite 请求明细索引与聚合分析缓存 |
| `web/` | 缓存目录 | 导出的静态离线快照包（`index.html` 与分片 JSONP 数据） |

## 架构

```text
Antigravity Host
   │
   ├──► Sidecar Server — dist/sidecars/dashboard/main.mjs
   │       ├── 零配置宿主 app.asar 自愈（自动保留 .bak 备份）
   │       ├── SQLite/Protobuf 对话解析与 Language Server 配额/账号遥测
   │       ├── 配置校验与注入脚本编译
   │       ├── CDP 窗口发现与 CSS/JS 热推送
   │       └── 本地 HTTP 服务与侧边栏 Webview 接口
   │
   └──► Host Window — Injected Runtime
           ├── 模块化主题样式表、字体栈与输入框布局样式
           ├── WeakMap 多语言本地化（zh-CN / ja-JP / ko-KR）与宿主修复
           └── 实时指标胶囊、Google 原生账号切换与实验特性同步
```

<details>
<summary>目录结构</summary>

```text
Antigravity-Aura/
├── .github/workflows/release.yml   # CI 校验与构建发布流程
├── assets/                         # 插件图标与预览截图
├── scripts/                        # 构建与插件软链脚本
├── skills/aura-theme/SKILL.md      # 内置技能声明、配置 Schema 与 HTTP 接口规范
├── src/
│   ├── injection/                  # 窗口注入运行时、模块化 styles/、locales/ 与修复模块
│   ├── panel/                      # 侧边栏 Webview 前端与面板多语言引擎
│   ├── presets/                    # 用户配置目录初始模板
│   ├── server/                     # Sidecar 后端、宿主自愈、数据解析与 CDP 客户端
│   ├── shared/                     # 共享定价注册表、TPS 速率计算与配置校验
│   └── types/                      # TypeScript 类型与 SDK 声明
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

本项目遵循 [MIT](LICENSE) 协议开源。
