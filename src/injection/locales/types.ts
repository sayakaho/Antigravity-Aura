/**
 * Aura Dashboard · Universal Localization Contract Types
 */

import type { HostTranslations } from './base';

export type SupportedLocale = 'zh-CN' | 'ja-JP' | 'ko-KR';
export type LocaleCode = 'default' | SupportedLocale | string;

export interface DynamicPatternRule {
  id: string;
  pattern: RegExp;
  replace: string | ((substring: string, ...args: string[]) => string);
}

export interface ActivitySummaryMessages {
  commands: (count: number) => string;
  searches: (count: number) => string;
  pages: (count: number) => string;
  filesRead: (count: number) => string;
  filesEdited: (count: number) => string;
  subagents: (count: number) => string;
  otherTools: (count: number) => string;
  failed: (count: number) => string;
  separator: string;
}

export interface SessionMentionMessages {
  headerTitle: string;
  headerHint: string;
  emptyText: string;
  loadingText: string;
  currentWorkspaceBadge: string;
  turnsLabel: (count: number) => string;
  insertAction: string;
  sendAction: string;
  sendPlaceholder: (title: string) => string;
  sendSubmit: string;
  sendBack: string;
  sendingText: string;
  sentOk: string;
  sendFailed: string;
}

export interface ComponentMessages {
  metricsPillAriaLabel: string;
  activitySummary: ActivitySummaryMessages;
  sessionMention: SessionMentionMessages;
}

export interface LocalePackage {
  readonly code: SupportedLocale;
  readonly label: string;
  readonly translations: HostTranslations;
  readonly patterns: readonly DynamicPatternRule[];
  readonly attributePatterns?: readonly DynamicPatternRule[];
  readonly messages: ComponentMessages;
}
