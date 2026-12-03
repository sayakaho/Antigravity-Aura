import { describe, expect, test } from 'bun:test';
import {
  buildMentionReferenceTag,
  extractMentionTrigger,
  formatMentionRelativeTime,
  parseMentionReferenceLabel,
  sortSessionsByWorkspace,
  splitMentionTextSegments,
  type BridgeMentionItem
} from '../src/injection/session-mention';

describe('@cc Composer Session Mention Helpers', () => {
  test('extractMentionTrigger detects @cc at line start, after whitespace, and with query keywords', () => {
    expect(extractMentionTrigger('@cc')).toEqual({
      triggerText: '@cc',
      query: '',
      startOffset: 0,
      endOffset: 3
    });

    expect(extractMentionTrigger('Check @cc pdf metadata')).toEqual({
      triggerText: '@cc pdf metadata',
      query: 'pdf metadata',
      startOffset: 6,
      endOffset: 22
    });

    expect(extractMentionTrigger('@cc:auth')).toEqual({
      triggerText: '@cc:auth',
      query: 'auth',
      startOffset: 0,
      endOffset: 8
    });

    // Multi-line should only match on the active line up to the caret
    expect(extractMentionTrigger('first line @cc\nsecond line')).toBeNull();
    expect(extractMentionTrigger('first line\nlook at @cc fix')).toEqual({
      triggerText: '@cc fix',
      query: 'fix',
      startOffset: 19,
      endOffset: 26
    });
  });

  test('extractMentionTrigger ignores mid-word/email @cc and unrelated @mentions', () => {
    expect(extractMentionTrigger('user@cc')).toBeNull();
    expect(extractMentionTrigger('mail@cc.com')).toBeNull();
    expect(extractMentionTrigger('@c')).toBeNull();
    expect(extractMentionTrigger('@components/Button')).toBeNull();
    expect(extractMentionTrigger('')).toBeNull();
  });

  test('buildMentionReferenceTag formats compact @cc[title](shortId) token and avoids re-triggering', () => {
    const item: BridgeMentionItem = {
      sessionId: 'f5ac70e2-0f86-4ac3-ab28-7ce17d119fd1',
      title: 'Fix [CDP] (reload) & flicker',
      projectName: 'aura',
      projectPath: '/Users/oren/WorkSpace/Apps/aura',
      updatedAt: '2026-12-02T14:44:22.337Z',
      updatedTs: 1796222662000,
      turns: 5
    };

    const token = buildMentionReferenceTag(item);
    expect(token).toBe('@cc[Fix CDP reload & flicker](f5ac70e2) ');
    expect(extractMentionTrigger(token)).toBeNull();
    expect(extractMentionTrigger(`${token}check this file`)).toBeNull();
  });

  test('sortSessionsByWorkspace prioritizes active project matches while preserving recency order', () => {
    const sample: BridgeMentionItem[] = [
      {
        sessionId: '1',
        title: 'Other newest',
        projectName: 'Playground',
        projectPath: '/Users/oren/WorkSpace/Playground',
        updatedAt: '',
        updatedTs: 3000,
        turns: 2
      },
      {
        sessionId: '2',
        title: 'Aura older',
        projectName: 'aura',
        projectPath: '/Users/oren/WorkSpace/Apps/aura',
        updatedAt: '',
        updatedTs: 1000,
        turns: 4
      },
      {
        sessionId: '3',
        title: 'Aura newer',
        projectName: 'aura',
        projectPath: '/Users/oren/WorkSpace/Apps/aura',
        updatedAt: '',
        updatedTs: 2000,
        turns: 6
      }
    ];

    const sorted = sortSessionsByWorkspace(sample, 'aura');
    expect(sorted.map((s) => s.sessionId)).toEqual(['3', '2', '1']);
  });

  test('formatMentionRelativeTime formats recent epochs cleanly', () => {
    const now = Date.now();
    expect(formatMentionRelativeTime(now - 20_000, '')).toBe('now');
    expect(formatMentionRelativeTime(now - 5 * 60_000, '')).toBe('5m');
    expect(formatMentionRelativeTime(now - 3 * 3600_000, '')).toBe('3h');
    expect(formatMentionRelativeTime(now - 2 * 86400_000, '')).toBe('2d');
  });

  test('parseMentionReferenceLabel extracts card title and short ID for Lexical pill decoration', () => {
    expect(parseMentionReferenceLabel('@cc[Fix CDP reload](f5ac70e2)')).toEqual({
      label: 'Fix CDP reload',
      shortId: 'f5ac70e2'
    });
    expect(parseMentionReferenceLabel('plain text')).toBeNull();
  });

  test('splitMentionTextSegments extracts inline @cc cards inside sent message text', () => {
    expect(splitMentionTextSegments('@cc[adbw 运行失败原因](668d5b75) 这里发生了什么')).toEqual([
      {
        type: 'mention',
        label: 'adbw 运行失败原因',
        shortId: '668d5b75',
        raw: '@cc[adbw 运行失败原因](668d5b75)'
      },
      { type: 'text', text: ' 这里发生了什么' }
    ]);

    expect(splitMentionTextSegments('对比 @cc[A](11111111) 和 @cc[B](22222222)')).toEqual([
      { type: 'text', text: '对比 ' },
      { type: 'mention', label: 'A', shortId: '11111111', raw: '@cc[A](11111111)' },
      { type: 'text', text: ' 和 ' },
      { type: 'mention', label: 'B', shortId: '22222222', raw: '@cc[B](22222222)' }
    ]);

    expect(splitMentionTextSegments('no mentions here')).toEqual([
      { type: 'text', text: 'no mentions here' }
    ]);
  });
});
