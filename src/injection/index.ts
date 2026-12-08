import { initHostAccountBridge } from './account-bar';
import { initActivitySummary, uninstallActivitySummary } from './activity-summary';
import { setupExperiments } from './experiments';
import { installHealers } from './healer';
import { initI18n, restoreAllTranslations } from './i18n';
import { getLocalePackage } from './locales';
import { initMetricsCapsule } from './metrics-pill';
import { initOverviewContext, uninstallOverviewContext } from './overview-context';
import { initOverviewWorkspace, uninstallOverviewWorkspace } from './overview-workspace';
import { initSessionMention, uninstallSessionMention } from './session-mention';
import { initThemePresetSync } from './theme-preset';
import { initTitlebarQuickActions, uninstallTitlebarQuickActions } from './titlebar-actions';
import { agGlobal } from './types';

function applyThemeVars(varsObj: Record<string, string>): void {
  const prevKeys = Array.isArray(agGlobal.__ag_applied_theme_vars) ? agGlobal.__ag_applied_theme_vars : [];
  const nextKeys = Object.keys(varsObj || {});
  const rootStyle = document.documentElement.style;

  for (const k of prevKeys) {
    if (!(k in varsObj)) {
      rootStyle.removeProperty(k);
    }
  }
  for (const k of nextKeys) {
    const v = varsObj[k];
    if (v !== null && v !== undefined && String(v).trim() !== '') {
      rootStyle.setProperty(k, String(v).trim(), 'important');
    } else {
      rootStyle.removeProperty(k);
    }
  }

  const root = document.documentElement;
  if (varsObj['--ag-chat-font-size']) root.setAttribute('data-ag-custom-font-size', 'true');
  else root.removeAttribute('data-ag-custom-font-size');

  if (varsObj['--ag-cfg-font-sans']) root.setAttribute('data-ag-custom-font', 'true');
  else root.removeAttribute('data-ag-custom-font');

  if (varsObj['--ag-cfg-font-mono']) root.setAttribute('data-ag-custom-mono', 'true');
  else root.removeAttribute('data-ag-custom-mono');

  agGlobal.__ag_applied_theme_vars = nextKeys;
}

function uninstallRuntime(patchVersion: string): void {
  document.getElementById('ag-custom-fonts')?.remove();
  document.getElementById('antigravity-user-custom-style')?.remove();
  document.getElementById('ag-live-metrics-pill')?.remove();
  document.getElementById('ag-live-context-pill')?.remove();
  document.getElementById('ag-context-pending-pill')?.remove();
  document.getElementById('ag-native-context-pct')?.remove();
  document.getElementById('ag-native-context-panel')?.remove();
  document.querySelector('button[data-testid="context-usage-indicator"]')?.removeAttribute('data-ag-ctx-tone');
  document.getElementById('ag-live-metrics-tooltip')?.remove();

  if (agGlobal.__ag_i18n_observer) {
    try {
      agGlobal.__ag_i18n_observer.disconnect();
    } catch {}
    agGlobal.__ag_i18n_observer = null;
  }
  if (agGlobal.__ag_sidebar_selection_observer) {
    try {
      agGlobal.__ag_sidebar_selection_observer.disconnect();
    } catch {}
    agGlobal.__ag_sidebar_selection_observer = null;
  }
  if (agGlobal.__ag_metrics_dom_observer) {
    try {
      agGlobal.__ag_metrics_dom_observer.disconnect();
    } catch {}
    agGlobal.__ag_metrics_dom_observer = null;
  }
  if (agGlobal.__ag_metrics_route_watcher) {
    clearInterval(agGlobal.__ag_metrics_route_watcher);
    agGlobal.__ag_metrics_route_watcher = null;
  }

  uninstallActivitySummary();
  uninstallOverviewWorkspace();
  uninstallOverviewContext();
  uninstallTitlebarQuickActions();
  uninstallSessionMention();

  applyThemeVars({});
  const root = document.documentElement;
  for (const attr of [
    'data-ag-preset',
    'data-ag-light-preset',
    'data-ag-dark-preset',
    'data-ag-color-scheme',
    'data-ag-page-type',
    'data-ag-wax-seal',
    'data-ag-collinear',
    'data-ag-hide-arrows',
    'data-ag-os'
  ]) {
    root.removeAttribute(attr);
  }

  restoreAllTranslations(document.body);
  agGlobal.__ag_patch_version = `${patchVersion}-disabled`;
}

function isSameOriginHostSubframe(): boolean {
  try {
    if (window.top === window) return false;
    const href = window.location.href || '';
    if (!href || href === 'about:srcdoc' || href.startsWith('data:') || href.startsWith('blob:')) {
      return false;
    }
    return window.location.origin === window.top?.location?.origin;
  } catch {
    return false;
  }
}

function mountThemeOnlyForSubframe(boot: NonNullable<typeof agGlobal.__AG_BOOT_PAYLOAD__>): void {
  const apply = () => {
    const patchVersion = boot.version || '0.1.0';
    if (boot.enabled === false) {
      document.getElementById('ag-custom-fonts')?.remove();
      document.getElementById('antigravity-user-custom-style')?.remove();
      applyThemeVars({});
      agGlobal.__ag_patch_version = `${patchVersion}-disabled`;
      return;
    }
    const headTarget = document.head || document.getElementsByTagName('head')[0] || document.documentElement;
    let style = document.getElementById('ag-custom-fonts') as HTMLStyleElement | null;
    if (!style) {
      style = document.createElement('style');
      style.id = 'ag-custom-fonts';
      headTarget?.appendChild(style);
    }
    if (style.textContent !== (boot.cssText || '')) {
      style.textContent = boot.cssText || '';
    }
    const themeVars = boot.themeVars && typeof boot.themeVars === 'object' ? boot.themeVars : {};
    applyThemeVars(themeVars);
    initThemePresetSync(boot.presets, boot.themeMode);
    agGlobal.__ag_patch_version = patchVersion;
  };

  if (typeof document !== 'undefined' && (!document.documentElement || (!document.head && !document.body))) {
    document.addEventListener('DOMContentLoaded', apply, { once: true });
  } else {
    apply();
  }
}

function bootstrap(): void {
  const isSubframe = window.top !== window;
  if (isSubframe && !isSameOriginHostSubframe()) return;

  const boot = agGlobal.__AG_BOOT_PAYLOAD__;
  try {
    delete agGlobal.__AG_BOOT_PAYLOAD__;
  } catch {}

  if (!boot || typeof boot !== 'object') return;

  // 同源宿主内部子 iframe 仅同步主题 CSS 与属性，跳过业务脚本以免重复挂载或干扰预览
  if (isSubframe) {
    mountThemeOnlyForSubframe(boot);
    return;
  }

  const patchVersion = boot.version || '0.1.0';
  if (boot.enabled !== false) {
    // 1. 原生实验特性与开发者模式前置同步（确保先于宿主内联脚本与 React 树挂载拦截 __APP_CONFIG__）
    setupExperiments(boot.advanced);
  }

  const mountDomPhase = () => {
    if (boot.enabled === false) {
      uninstallRuntime(patchVersion);
      return;
    }

    const modules = boot.modules;
    const presetsCfg = boot.presets;
    const selectors = boot.selectors;
    const themeVars = boot.themeVars && typeof boot.themeVars === 'object' ? boot.themeVars : {};

    // 2. 注入主题 CSS 与用户自定义 CSS
    const headTarget = document.head || document.getElementsByTagName('head')[0] || document.documentElement;
    let style = document.getElementById('ag-custom-fonts') as HTMLStyleElement | null;
    if (!style) {
      style = document.createElement('style');
      style.id = 'ag-custom-fonts';
      headTarget?.appendChild(style);
    }
    if (style.textContent !== (boot.cssText || '')) {
      style.textContent = boot.cssText || '';
    }

    const customCssText = boot.customCss || '';
    let userStyle = document.getElementById('antigravity-user-custom-style') as HTMLStyleElement | null;
    if (modules.customCss && customCssText.trim()) {
      if (!userStyle) {
        userStyle = document.createElement('style');
        userStyle.id = 'antigravity-user-custom-style';
        headTarget?.appendChild(userStyle);
      }
      if (userStyle.textContent !== customCssText) {
        userStyle.textContent = customCssText;
      }
    } else {
      userStyle?.remove();
    }

    applyThemeVars(themeVars);

    const root = document.documentElement;
    root.setAttribute('data-ag-wax-seal', modules.composerWaxSeal === false ? 'off' : 'on');
    root.setAttribute('data-ag-collinear', modules.composerCollinear === false ? 'off' : 'on');
    root.setAttribute('data-ag-hide-arrows', modules.composerHideArrows === false ? 'off' : 'on');

    const detectedOs =
      boot.platform ||
      (/Win/i.test(navigator.platform || '') ? 'win32' : /Mac/i.test(navigator.platform || '') ? 'darwin' : 'linux');
    root.setAttribute('data-ag-os', detectedOs);

    // 3. 安装死锁与快捷键修复器
    installHealers(modules.deadlockHealer !== false, detectedOs);

    // 4. 预设状态联动
    const syncPreset = initThemePresetSync(presetsCfg, boot.themeMode);
    agGlobal.__ag_patch_version = patchVersion;

    // 5. 解析当前语言包
    const currentLocale = getLocalePackage(boot.language);

    // 6. 输入栏性能指标胶囊
    const ensureMetricsPill = initMetricsCapsule(modules.metrics !== false, selectors, boot.language || 'default');

    // 6b. Overview 面板顶部工作区目录/分支区块与上下文构成明细卡片
    initOverviewWorkspace(
      true,
      boot.language || 'default',
      boot.homeDir || '',
      modules.autoOpenOverview !== false
    );
    initOverviewContext(modules.metrics !== false, boot.language || 'default');

    // 6c. 标题栏右上角侧边栏快捷启动图标、更多菜单开关与拖拽排序
    initTitlebarQuickActions(true, boot.config?.titlebar, boot.language || 'default', boot.pluginLogos);

    // 7. 折叠操作卡片行为摘要
    initActivitySummary(modules.activitySummary !== false, currentLocale);

    // 7b. 输入框 `@cc` 原生 Claude Code 会话选择器浮窗
    initSessionMention((modules as unknown as { sessionMention?: boolean }).sessionMention !== false, boot.language || 'default');

    // 8. 界面汉化与本地化引擎
    const dict = initI18n(modules.i18n === true, currentLocale, boot.i18nDict || {}, selectors.excludeI18n, patchVersion);

    // 9. 侧边栏 Google 账号展示与管理（非 macOS 自动降级为只读展示）
    initHostAccountBridge(detectedOs);

    // 10. 开放用户自定义前端脚本钩子 (user/custom.js)
    agGlobal.__AG_PATCH_CTX__ = {
      version: patchVersion,
      preset: presetsCfg.light,
      config: boot.config,
      modules,
      features: modules,
      themeVars,
      dict,
      get metrics() {
        return agGlobal.__ag_last_metrics || null;
      },
      syncPreset,
      ensureMetricsPill
    };

    if (modules.customJs && typeof boot.customJs === 'string' && boot.customJs.trim()) {
      try {
        const fn = new Function('ctx', 'boot', boot.customJs);
        fn(agGlobal.__AG_PATCH_CTX__, agGlobal.__AG_PATCH_CTX__);
      } catch (err) {
        console.error('[Aura] Error in user/custom.js:', err);
      }
    }
  };

  if (typeof document !== 'undefined' && (!document.documentElement || (!document.head && !document.body))) {
    document.addEventListener('DOMContentLoaded', mountDomPhase, { once: true });
  } else {
    mountDomPhase();
  }
}

bootstrap();
