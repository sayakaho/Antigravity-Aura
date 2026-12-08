import { describe, expect, test } from 'bun:test';
import {
  applyConfigPatch,
  createDefaultConfig,
  createDefaultTitlebarConfig,
  normalizeTitlebarConfig
} from '../src/shared/config-schema';
import {
  buildMoreMenuSwitchesHtml,
  buildPluginsPopoverHtml,
  getVisibleOrderedActions,
  reorderActionIds
} from '../src/injection/titlebar-actions';

describe('titlebar quick actions config & schema', () => {
  test('defaults all 4 quick actions enabled in canonical order', () => {
    const def = createDefaultTitlebarConfig();
    expect(def.enabled).toEqual({
      browser: true,
      sideQuestion: true,
      plugins: true,
      files: true
    });
    expect(def.order).toEqual(['browser', 'sideQuestion', 'plugins', 'files']);
  });

  test('normalizeTitlebarConfig deduplicates order and backfills missing IDs', () => {
    const normalized = normalizeTitlebarConfig({
      enabled: { browser: false, files: 'yes' },
      order: ['files', 'unknown', 'files', 'browser']
    });
    expect(normalized.enabled).toEqual({
      browser: false,
      sideQuestion: true,
      plugins: true,
      files: true
    });
    expect(normalized.order).toEqual(['files', 'browser', 'sideQuestion', 'plugins']);
  });

  test('applyConfigPatch validates and merges titlebar updates strictly', () => {
    const base = createDefaultConfig();
    const patched = applyConfigPatch(base, {
      titlebar: {
        enabled: { sideQuestion: false },
        order: ['files', 'plugins']
      }
    });
    expect(patched.titlebar.enabled).toEqual({
      browser: true,
      sideQuestion: false,
      plugins: true,
      files: true
    });
    expect(patched.titlebar.order).toEqual(['files', 'plugins', 'browser', 'sideQuestion']);

    expect(() =>
      applyConfigPatch(base, { titlebar: { enabled: { bogus: true } } })
    ).toThrow(/unknown toolbar action/i);
    expect(() =>
      applyConfigPatch(base, { titlebar: { enabled: { browser: 'true' } } })
    ).toThrow(/expected boolean/i);
    expect(() =>
      applyConfigPatch(base, { titlebar: { order: 'browser' } })
    ).toThrow(/expected array/i);
    expect(() =>
      applyConfigPatch(base, { titlebar: { order: ['browser', 'invalid'] } })
    ).toThrow(/Invalid titlebar\.order/i);
  });
});

describe('titlebar quick actions reorder & markup', () => {
  test('reorderActionIds moves an item before a target or to the end', () => {
    const start = ['browser', 'sideQuestion', 'plugins', 'files'] as const;
    expect(reorderActionIds(start, 'files', 'browser')).toEqual([
      'files',
      'browser',
      'sideQuestion',
      'plugins'
    ]);
    expect(reorderActionIds(start, 'browser', 'files')).toEqual([
      'sideQuestion',
      'plugins',
      'browser',
      'files'
    ]);
    expect(reorderActionIds(start, 'browser', null)).toEqual([
      'sideQuestion',
      'plugins',
      'files',
      'browser'
    ]);
  });

  test('getVisibleOrderedActions respects order and enabled flags', () => {
    const visible = getVisibleOrderedActions({
      enabled: { browser: true, sideQuestion: false, plugins: true, files: true },
      order: ['files', 'sideQuestion', 'browser', 'plugins']
    });
    expect(visible).toEqual(['files', 'browser', 'plugins']);
  });

  test('buildMoreMenuSwitchesHtml renders native switch inputs reflecting prefs & locale', () => {
    const html = buildMoreMenuSwitchesHtml(
      {
        enabled: { browser: true, sideQuestion: false, plugins: true, files: false },
        order: ['files', 'browser', 'sideQuestion', 'plugins']
      },
      'zh-CN'
    );
    expect(html).toContain('快捷图标');
    expect(html).toContain('type="checkbox" switch');
    expect(html).toContain('data-ag-tb-switch="browser" aria-label="浏览器" checked');
    expect(html).toContain('data-ag-tb-switch="sideQuestion" aria-label="Side Question">');
    expect(html).not.toContain('data-ag-tb-switch="sideQuestion" aria-label="Side Question" checked');
    expect(html.indexOf('data-ag-tb-switch="files"')).toBeLessThan(
      html.indexOf('data-ag-tb-switch="browser"')
    );
  });

  test('buildPluginsPopoverHtml renders native plugin icon + name items without dots or extra header', () => {
    const html = buildPluginsPopoverHtml(
      [
        {
          sidecarId: 'aura-dashboard/dashboard',
          title: 'Aura Dashboard',
          path: '/',
          url: 'plugin://aura',
          status: 1,
          lazy: false,
          running: true,
          logoUrl: 'data:image/webp;base64,AAAA'
        },
        {
          sidecarId: 'android-cli-plugin/device-hub',
          title: 'Device <Hub>',
          path: '/hub',
          url: '',
          status: 2,
          lazy: true,
          running: false
        }
      ],
      'zh-CN'
    );
    expect(html).toContain('Aura Dashboard');
    expect(html).toContain('<img src="data:image/webp;base64,AAAA"');
    expect(html).toContain('Device &lt;Hub&gt;');
    expect(html).toContain('<svg');
    expect(html).not.toContain('ag-tb-plugin-dot');
    expect(html).not.toContain('ag-tb-plugin-header');

    const emptyHtml = buildPluginsPopoverHtml([], 'default');
    expect(emptyHtml).toContain('No plugin panels available');
    expect(emptyHtml).toContain('plugins-submenu-empty');
  });
});
