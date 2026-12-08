import { describe, expect, test } from 'bun:test';
import {
  buildWorkspaceDisplayItems,
  detectWorktreeInfo,
  openOverviewPanelForCascade
} from '../src/injection/host-bridge';
import {
  buildBranchMenuHtml,
  buildFolderMenuHtml,
  buildOverviewWorkspaceHtml,
  filterDisplayBranches
} from '../src/injection/overview-workspace';

describe('overview workspace & branch resolver', () => {
  const cascadeId = '1075a7ad-cae4-45b9-8a34-2af960d4a92d';
  const projectId = '35272e49-5aa5-43fe-b95f-0e6951b1b7e7';

  test('resolves multi-folder workspace with live vcsWorkspaceState branch priority', () => {
    const storeState = {
      trajectorySummaries: {
        summaries: {
          [cascadeId]: {
            workspaces: [
              {
                workspaceFolderAbsoluteUri: 'file:///Users/oren/WorkSpace/Apps/Aperire',
                branchName: 'main'
              },
              {
                workspaceFolderAbsoluteUri: 'file:///Users/oren/WorkSpace/Web/aperire-web',
                branchName: 'main'
              }
            ],
            trajectoryMetadata: { projectId }
          }
        }
      },
      vcsWorkspaceState: {
        byWorkspaceUri: {
          [`${cascadeId}\u0000file:///Users/oren/WorkSpace/Apps/Aperire`]: {
            currentRef: 'feat/discover-extensions',
            activeCommitId: '8ab97e53bf7151b9eb927a2b42c04be2320dd973'
          }
        }
      },
      repoInfoApi: {
        queries: {
          q1: {
            fulfilledTimeStamp: 100,
            data: {
              'file:///Users/oren/WorkSpace/Apps/Aperire': {
                currentBranch: 'old-branch',
                githubRepo: 'sayakaho/Aperire',
                branches: ['main', 'feat/discover-extensions', 'worktree-agent-abc']
              },
              'file:///Users/oren/WorkSpace/Web/aperire-web': {
                currentBranch: 'dev',
                githubRepo: 'sayakaho/aperire-web',
                branches: ['dev', 'main']
              }
            }
          }
        }
      }
    };

    const items = buildWorkspaceDisplayItems(storeState, cascadeId, projectId, '/Users/oren');
    expect(items).toHaveLength(2);
    expect(items[0]).toEqual({
      uri: 'file:///Users/oren/WorkSpace/Apps/Aperire',
      localPath: '/Users/oren/WorkSpace/Apps/Aperire',
      name: 'Aperire',
      parentDisplayPath: '~/WorkSpace/Apps',
      displayPath: '~/WorkSpace/Apps/Aperire',
      branch: 'feat/discover-extensions',
      isWorktree: undefined,
      worktreeName: undefined,
      githubRepo: 'sayakaho/Aperire',
      branches: ['main', 'feat/discover-extensions', 'worktree-agent-abc'],
      headCommit: '8ab97e53bf7151b9eb927a2b42c04be2320dd973',
      commitsAhead: undefined,
      commitsBehind: undefined
    });
    expect(items[1]).toEqual({
      uri: 'file:///Users/oren/WorkSpace/Web/aperire-web',
      localPath: '/Users/oren/WorkSpace/Web/aperire-web',
      name: 'aperire-web',
      parentDisplayPath: '~/WorkSpace/Web',
      displayPath: '~/WorkSpace/Web/aperire-web',
      branch: 'dev',
      isWorktree: undefined,
      worktreeName: undefined,
      githubRepo: 'sayakaho/aperire-web',
      branches: ['dev', 'main'],
      headCommit: undefined,
      commitsAhead: undefined,
      commitsBehind: undefined
    });
  });

  test('detects worktree paths, isolates from project folders, and falls back to repository.computedName', () => {
    const wtUri =
      'file:///Users/oren/.gemini/antigravity/worktrees/Aperire/settings_submenu_performance_fix';
    const storeState = {
      sidebarProjects: {
        projects: {
          [projectId]: {
            id: projectId,
            name: 'Aperire',
            folderUris: [
              'file:///Users/oren/WorkSpace/Apps/Aperire',
              'file:///Users/oren/WorkSpace/Web/aperire-web',
              'file:///Users/oren/WorkSpace/Apps/aperire-extensions'
            ]
          }
        }
      },
      trajectorySummaries: {
        summaries: {
          [cascadeId]: {
            workspaces: [
              {
                workspaceFolderAbsoluteUri: wtUri,
                branchName: 'settings_submenu_performance_fix',
                repository: { computedName: 'sayakaho/Aperire' }
              }
            ],
            trajectoryMetadata: { projectId }
          }
        }
      },
      repoInfoApi: {
        queries: {
          q1: {
            fulfilledTimeStamp: 300,
            data: {
              [`${wtUri}/`]: {
                currentBranch: 'settings_submenu_performance_fix',
                branches: ['settings_submenu_performance_fix', 'main']
              }
            }
          }
        }
      }
    };

    const items = buildWorkspaceDisplayItems(storeState, cascadeId, projectId, '/Users/oren');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      localPath: '/Users/oren/.gemini/antigravity/worktrees/Aperire/settings_submenu_performance_fix',
      name: 'Aperire',
      isWorktree: true,
      worktreeName: 'settings_submenu_performance_fix',
      branch: 'settings_submenu_performance_fix',
      githubRepo: 'sayakaho/Aperire',
      branches: ['settings_submenu_performance_fix', 'main']
    });

    expect(detectWorktreeInfo('/Users/oren/repo/.claude/worktrees/feat-a')).toEqual({
      isWorktree: true,
      repoName: 'repo',
      worktreeName: 'feat-a'
    });
  });

  test('falls back to sidebarProjects folderUris on draft conversations without summary', () => {
    const storeState = {
      sidebarProjects: {
        projects: {
          [projectId]: {
            id: projectId,
            name: 'aura',
            folderUris: ['file:///Users/oren/WorkSpace/Apps/aura']
          }
        }
      },
      repoInfoApi: {
        queries: {
          q1: {
            fulfilledTimeStamp: 200,
            data: {
              'file:///Users/oren/WorkSpace/Apps/aura': { currentBranch: 'main' }
            }
          }
        }
      }
    };

    const items = buildWorkspaceDisplayItems(storeState, '', projectId, '');
    expect(items).toHaveLength(1);
    expect(items[0].name).toBe('aura');
    expect(items[0].parentDisplayPath).toBe('~/WorkSpace/Apps');
    expect(items[0].branch).toBe('main');
  });

  test('renders single-folder workspace as two rows with parent path or worktree badge', () => {
    const regularHtml = buildOverviewWorkspaceHtml(
      [
        {
          uri: 'file:///Users/oren/WorkSpace/Apps/Aperire',
          localPath: '/Users/oren/WorkSpace/Apps/Aperire',
          name: 'Aperire',
          parentDisplayPath: '~/WorkSpace/Apps',
          displayPath: '~/WorkSpace/Apps/Aperire',
          branch: 'feat/discover-extensions'
        }
      ],
      'default'
    );
    expect(regularHtml).toContain('ag-ov-ws-primary');
    expect(regularHtml).toContain('ag-ov-ws-sep');
    expect(regularHtml).toContain('~/WorkSpace/Apps');
    expect(regularHtml).toContain('ag-ov-ws-branch-row');
    expect(regularHtml).toContain('feat/discover-extensions');

    const wtHtml = buildOverviewWorkspaceHtml(
      [
        {
          uri: 'file:///Users/oren/.gemini/antigravity/worktrees/Aperire/fix-perf',
          localPath: '/Users/oren/.gemini/antigravity/worktrees/Aperire/fix-perf',
          name: 'Aperire',
          parentDisplayPath: '~/.gemini/antigravity/worktrees/Aperire',
          displayPath: '~/.gemini/antigravity/worktrees/Aperire/fix-perf',
          branch: 'fix-perf',
          isWorktree: true,
          worktreeName: 'fix-perf'
        }
      ],
      'default'
    );
    expect(wtHtml).toContain('ag-ov-ws-wt-badge');
    expect(wtHtml).toContain('>worktree<');
    expect(wtHtml).not.toContain('~/.gemini/antigravity/worktrees/Aperire</span>');
    expect(wtHtml).toContain('fix-perf');
  });

  test('renders multi-folder workspace with per-folder independent left folder and right branch triggers', () => {
    const html = buildOverviewWorkspaceHtml(
      [
        {
          uri: 'file:///Users/oren/.gemini/antigravity/worktrees/Aperire/feat-ui',
          localPath: '/Users/oren/.gemini/antigravity/worktrees/Aperire/feat-ui',
          name: 'Aperire',
          parentDisplayPath: '~/.gemini/antigravity/worktrees/Aperire',
          displayPath: '~/.gemini/antigravity/worktrees/Aperire/feat-ui',
          branch: 'feat-ui',
          isWorktree: true,
          worktreeName: 'feat-ui'
        },
        {
          uri: 'file:///Users/oren/WorkSpace/Web/aperire-web',
          localPath: '/Users/oren/WorkSpace/Web/aperire-web',
          name: 'aperire-web',
          parentDisplayPath: '~/WorkSpace/Web',
          displayPath: '~/WorkSpace/Web/aperire-web',
          branch: 'dev'
        },
        {
          uri: 'file:///Users/oren/WorkSpace/Apps/aperire-extensions',
          localPath: '/Users/oren/WorkSpace/Apps/aperire-extensions',
          name: 'aperire-extensions',
          parentDisplayPath: '~/WorkSpace/Apps',
          displayPath: '~/WorkSpace/Apps/aperire-extensions',
          branch: ''
        }
      ],
      'default'
    );

    expect(html).toContain('ag-ov-ws-list is-multi');
    expect(html).toContain('data-ag-ws-menu="folder" data-ag-ws-idx="0"');
    expect(html).toContain('data-ag-ws-menu="branch" data-ag-ws-idx="0" data-ag-ws-branch="feat-ui"');
    expect(html).toContain('>WT<');
    expect(html).toContain('data-ag-ws-menu="folder" data-ag-ws-idx="1"');
    expect(html).toContain('data-ag-ws-menu="branch" data-ag-ws-idx="1" data-ag-ws-branch="dev"');
    expect(html).toContain('data-ag-ws-menu="folder" data-ag-ws-idx="2"');
    expect(html).not.toContain('data-ag-ws-menu="branch" data-ag-ws-idx="2"');
    expect(html).not.toContain('ag-ov-ws-branch-row');
  });

  test('escapes special characters and omits branch row when workspace is not a git repo', () => {
    const html = buildOverviewWorkspaceHtml(
      [
        {
          uri: 'file:///tmp/my<proj>',
          localPath: '/tmp/my<proj>',
          name: 'my<proj>',
          parentDisplayPath: '/tmp',
          displayPath: '/tmp/my<proj>',
          branch: ''
        }
      ],
      'zh-CN'
    );
    expect(html).toContain('my&lt;proj&gt;');
    expect(html).not.toContain('my<proj>');
    expect(html).not.toContain('ag-ov-ws-branch-row');
    expect(buildOverviewWorkspaceHtml([], 'default')).toBe('');
  });

  test('builds CC-style folder menu and branch menu with filtered branches', () => {
    const item = {
      uri: 'file:///Users/oren/WorkSpace/Apps/Aperire',
      localPath: '/Users/oren/WorkSpace/Apps/Aperire',
      name: 'Aperire',
      parentDisplayPath: '~/WorkSpace/Apps',
      displayPath: '~/WorkSpace/Apps/Aperire',
      branch: 'feat/discover-extensions',
      githubRepo: 'sayakaho/Aperire',
      branches: ['main', 'feat/discover-extensions', 'refactor/cleanup', 'worktree-agent-123'],
      headCommit: '8ab97e53bf7151b9'
    };

    const folderHtml = buildFolderMenuHtml(item, 'default', true);
    expect(folderHtml).toContain('Show in Finder');
    expect(folderHtml).toContain('Open repository on GitHub');
    expect(folderHtml).toContain('Copy path');
    expect(folderHtml).toContain('Open in Files');
    expect(folderHtml).toContain('Add workspace...');
    expect(folderHtml).toContain('Open in terminal');

    expect(filterDisplayBranches(item.branches, item.branch)).toEqual([
      'feat/discover-extensions',
      'main',
      'refactor/cleanup'
    ]);

    const branchHtml = buildBranchMenuHtml(item, 'default');
    expect(branchHtml).toContain('Copy branch name');
    expect(branchHtml).toContain('Open branch on GitHub');
    expect(branchHtml).toContain('Copy commit hash');
    expect(branchHtml).toContain('8ab97e5');
    expect(branchHtml).toContain('View changes');
    expect(branchHtml).toContain('Switch branch');
    expect(branchHtml).toContain('refactor/cleanup');
    expect(branchHtml).not.toContain('worktree-agent-123');

    const multiBranchHtml = buildBranchMenuHtml({ ...item, isWorktree: true }, 'default', true);
    expect(multiBranchHtml).toContain('Aperire · worktree');
  });

  test('openOverviewPanelForCascade opens untouched conversations and respects explicit false/true states', () => {
    const dispatched: Array<{ type: string; payload?: unknown }> = [];
    const overviewPanelOpen: Record<string, boolean> = {
      'closed-cid': false,
      'opened-cid': true
    };
    const fakeStore = {
      getState: () => ({ sidePanelV2: { overviewPanelOpen } }),
      dispatch: (action: { type: string; payload?: unknown }) => {
        dispatched.push(action);
      }
    };

    expect(openOverviewPanelForCascade(fakeStore, 'new-cid')).toBe(true);
    expect(dispatched).toEqual([
      { type: 'sidePanelV2/setOverviewPanelOpen', payload: { cascadeId: 'new-cid', open: true } }
    ]);

    expect(openOverviewPanelForCascade(fakeStore, 'closed-cid')).toBe(false);
    expect(openOverviewPanelForCascade(fakeStore, 'opened-cid')).toBe(false);
    expect(openOverviewPanelForCascade(fakeStore, '')).toBe(false);
    expect(dispatched).toHaveLength(1);
  });
});
