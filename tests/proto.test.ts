import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  canonicalModelName,
  getModelColor,
  resolveCanonicalModelId
} from '../src/shared/catalog';
import {
  extractContextBreakdown,
  extractGenMetadataStep,
  extractTimestampFromStepMeta,
  extractToolInfo,
  getDbSignature,
  parseProto,
  parseProtoEntries,
  readVarintBigInt
} from '../src/server/sqlite-proto';

function encodeVarint(val: number | bigint): Buffer {
  let n = BigInt(val);
  const bytes: number[] = [];
  while (n >= 0x80n) {
    bytes.push(Number((n & 0x7fn) | 0x80n));
    n >>= 7n;
  }
  bytes.push(Number(n));
  return Buffer.from(bytes);
}

function encodeFieldVarint(fieldNum: number, val: number | bigint): Buffer {
  return Buffer.concat([encodeVarint((fieldNum << 3) | 0), encodeVarint(val)]);
}

function encodeFieldBytes(fieldNum: number, payload: Buffer | string): Buffer {
  const buf = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
  return Buffer.concat([encodeVarint((fieldNum << 3) | 2), encodeVarint(buf.length), buf]);
}

function encodeFieldFixed64(fieldNum: number): Buffer {
  return Buffer.concat([encodeVarint((fieldNum << 3) | 1), Buffer.alloc(8, 0xaa)]);
}

function encodeFieldFixed32(fieldNum: number): Buffer {
  return Buffer.concat([encodeVarint((fieldNum << 3) | 5), Buffer.alloc(4, 0x55)]);
}

describe('sqlite-proto protobuf & WAL signature', () => {
  test('readVarintBigInt handles >32-bit unsigned integers without bit truncation', () => {
    const bigVal = 5_000_000_000n;
    const encoded = encodeVarint(bigVal);
    const decoded = readVarintBigInt(encoded, 0);
    expect(decoded).not.toBeNull();
    expect(decoded!.value).toBe(bigVal);
    expect(decoded!.nextPos).toBe(encoded.length);
  });

  test('parseProto handles wire types 0, 1, 2, 5 and ignores trailing malformed data safely', () => {
    const msg = Buffer.concat([
      encodeFieldVarint(1, 5_000_000_000n),
      encodeFieldFixed64(2),
      encodeFieldBytes(3, 'hello'),
      encodeFieldFixed32(4)
    ]);

    const parsed = parseProto(msg);
    expect(parsed.get(1)).toBe(5_000_000_000);
    expect(Buffer.isBuffer(parsed.get(2))).toBe(true);
    expect((parsed.get(2) as Buffer).length).toBe(8);
    expect((parsed.get(3) as Buffer).toString('utf8')).toBe('hello');
    expect((parsed.get(4) as Buffer).length).toBe(4);
  });

  test('extractGenMetadataStep decodes nested token usage, timings, model name, and stepIdx', () => {
    const usage = Buffer.concat([
      encodeFieldVarint(2, 1200),
      encodeFieldVarint(3, 450),
      encodeFieldVarint(5, 8000),
      encodeFieldVarint(9, 100),
      encodeFieldVarint(10, 350)
    ]);
    const ttft = Buffer.concat([encodeFieldVarint(1, 2), encodeFieldVarint(2, 500_000_000)]);
    const stream = Buffer.concat([encodeFieldVarint(1, 4), encodeFieldVarint(2, 250_000_000)]);
    const chat = Buffer.concat([
      encodeFieldBytes(4, usage),
      encodeFieldBytes(11, ttft),
      encodeFieldBytes(12, stream),
      encodeFieldBytes(19, 'gemini-3.8-flash-n')
    ]);
    const root = Buffer.concat([encodeFieldBytes(1, chat), encodeFieldBytes(2, encodeVarint(7))]);

    const step = extractGenMetadataStep(root);
    expect(step.inTok).toBe(1200);
    expect(step.outTok).toBe(450);
    expect(step.cacheRead).toBe(8000);
    expect(step.thinkTok).toBe(100);
    expect(step.respTok).toBe(350);
    expect(step.ctx).toBe(9200);
    expect(step.ttftSec).toBeCloseTo(2.5, 6);
    expect(step.streamSec).toBeCloseTo(4.25, 6);
    expect(step.totDur).toBeCloseTo(6.75, 6);
    expect(step.rawModelId).toBe('gemini-3.8-flash-n');
    expect(step.modelName).toBe('Gemini 3.8 Flash N');
    expect(step.stepIdx).toBe(7);

    const namedRoot = encodeFieldBytes(
      1,
      Buffer.concat([
        encodeFieldBytes(19, 'gemini-3.8-flash-s'),
        encodeFieldBytes(21, 'Gemini 3.8 Flash (High)')
      ])
    );
    const namedStep = extractGenMetadataStep(namedRoot);
    expect(namedStep.rawModelId).toBe('gemini-3.8-flash-s');
    expect(namedStep.modelName).toBe('Gemini 3.8 Flash (High)');
  });

  test('catalog resolves model names/IDs generically without hardcoded lists and deduplicates colors', () => {
    expect(canonicalModelName('gemini-3.8-flash-s')).toBe('Gemini 3.8 Flash S');
    expect(canonicalModelName('gemini-3.8-flash-s', 'Gemini 3.8 Flash (High)')).toBe(
      'Gemini 3.8 Flash (High)'
    );
    expect(resolveCanonicalModelId('gemini-3.8-flash-s', 'Gemini 3.8 Flash (High)')).toBe(
      'gemini-3.8-flash-s'
    );
    expect(resolveCanonicalModelId('gemini-3.8-flash-n', 'Gemini 3.8 Flash (High)')).toBe(
      'gemini-3.8-flash-n'
    );
    expect(resolveCanonicalModelId('unknown', 'Gemini 3.8 Flash (High)')).toBe(
      'gemini-3.8-flash-high'
    );

    const used = new Set<string>();
    const c1 = getModelColor('gemini-3.8-flash-s', 0, used);
    const c2 = getModelColor('gemini-3.8-flash-n', 1, used);
    expect(c1).not.toBe(c2);
  });

  test('extractToolInfo extracts nested tool name at 5 -> 4 -> 2', () => {
    const inner4 = encodeFieldBytes(2, 'run_command');
    const inner5 = encodeFieldBytes(4, inner4);
    const payload = encodeFieldBytes(5, inner5);
    expect(extractToolInfo(payload)).toBe('run_command');
    expect(extractToolInfo(Buffer.alloc(0))).toBeNull();
  });

  test('extractTimestampFromStepMeta decodes epoch seconds and filters invalid low values', () => {
    const valid = encodeFieldBytes(1, encodeFieldVarint(1, 1_762_680_000));
    const tooSmall = encodeFieldBytes(1, encodeFieldVarint(1, 12345));
    expect(extractTimestampFromStepMeta(valid)).toBe(1_762_680_000);
    expect(extractTimestampFromStepMeta(tooSmall)).toBeNull();
  });

  test('parseProtoEntries preserves repeated fields in order', () => {
    const msg = Buffer.concat([
      encodeFieldBytes(5, 'a'),
      encodeFieldVarint(2, 9),
      encodeFieldBytes(5, 'b')
    ]);
    const entries = parseProtoEntries(msg);
    expect(entries.map((e) => e.fieldNum)).toEqual([5, 2, 5]);
    expect((entries[0].value as Buffer).toString('utf8')).toBe('a');
    expect((entries[2].value as Buffer).toString('utf8')).toBe('b');
  });

  test('extractContextBreakdown decodes categories, sub-items and prompt inventory', () => {
    const subItem = (name: string, tokens: number) =>
      encodeFieldBytes(5, Buffer.concat([encodeFieldBytes(1, name), encodeFieldVarint(3, tokens)]));
    const category = (label: string, id: number, tokens: number, subs: Buffer[] = []) =>
      encodeFieldBytes(
        1,
        Buffer.concat([
          encodeFieldBytes(1, label),
          encodeFieldVarint(2, id),
          encodeFieldVarint(4, tokens),
          ...subs
        ])
      );

    const breakdown = Buffer.concat([
      category('System Prompt', 1, 3000),
      category('Tools', 2, 2000, [subItem('read_file', 300), subItem('run_command', 700)]),
      category('Skills', 5, 1000),
      category('Chat Messages', 7, 4000, [subItem('0: USER_INPUT', 100), subItem('3: GENERIC', 2500)])
    ]);
    const budget = Buffer.concat([
      encodeFieldVarint(1, 10000),
      encodeFieldBytes(3, breakdown),
      encodeFieldVarint(4, 100000)
    ]);
    const prompt = [
      '<skills>',
      '- gh (/Users/x/.agents/skills/gh/SKILL.md): Patterns for gh.',
      '- plugin (/b/plugin/SKILL.md): Manage plugins.',
      '</skills>',
      '<mcp_servers>',
      '# <serverName>',
      '# StitchMCP',
      '# proxyman',
      '</mcp_servers>',
      '<subagents>',
      '- self: inherits config.',
      '- research: read-only.',
      '</subagents>'
    ].join('\n');
    const chat = Buffer.concat([
      encodeFieldBytes(1, prompt),
      encodeFieldBytes(9, encodeFieldBytes(10, budget))
    ]);
    const root = encodeFieldBytes(1, chat);

    const result = extractContextBreakdown(root, 200000);
    expect(result).not.toBeNull();
    expect(result!.usedTokens).toBe(10000);
    expect(result!.limitTokens).toBe(200000);
    expect(result!.freeTokens).toBe(190000);
    expect(result!.usedPct).toBe(5);
    expect(result!.categories.map((c) => c.key)).toEqual([
      'system_prompt',
      'system_tools',
      'skills',
      'chat_messages'
    ]);
    const tools = result!.categories.find((c) => c.key === 'system_tools')!;
    expect(tools.items.map((i) => i.name)).toEqual(['run_command', 'read_file']);
    expect(tools.pct).toBe(1);
    expect(result!.loadedSkills).toEqual(['gh', 'plugin']);
    expect(result!.loadedMcpServers).toEqual(['StitchMCP', 'proxyman']);
    expect(result!.loadedAgents).toEqual(['self', 'research']);
  });

  test('extractContextBreakdown returns null when budget envelope is absent', () => {
    const root = encodeFieldBytes(1, encodeFieldBytes(19, 'gemini-x'));
    expect(extractContextBreakdown(root)).toBeNull();
    expect(extractContextBreakdown(Buffer.alloc(0))).toBeNull();
  });

  test('getDbSignature combines main db and -wal file signatures', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aura-sig-test-'));
    try {
      const dbPath = path.join(tmpDir, 'conv.db');
      const walPath = `${dbPath}-wal`;
      expect(getDbSignature(dbPath)).toBeNull();

      fs.writeFileSync(dbPath, 'sqlite-dummy');
      const sigBeforeWal = getDbSignature(dbPath);
      expect(sigBeforeWal).toContain('|0:0');

      fs.writeFileSync(walPath, 'wal-page-1');
      const sigAfterWal = getDbSignature(dbPath);
      expect(sigAfterWal).not.toBeNull();
      expect(sigAfterWal).not.toBe(sigBeforeWal);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
