import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalModelName } from '../shared/catalog';
import type {
  ContextBreakdownCategory,
  ContextBreakdownData,
  ContextBreakdownSubItem,
  ContextCategoryKey
} from '../types';

type DatabaseSyncConstructor = new (path: string, options?: { readOnly?: boolean }) => SqliteDatabase;

export interface SqliteStatement {
  all: (...params: unknown[]) => any[];
  get: (...params: unknown[]) => any;
  run?: (...params: unknown[]) => unknown;
}

export interface SqliteDatabase {
  prepare: (sql: string) => SqliteStatement;
  exec?: (sql: string) => void;
  close: () => void;
}

export interface WritableSqliteDatabase extends SqliteDatabase {
  exec: (sql: string) => void;
  flushToDisk?: () => void;
}

class WasmStatement implements SqliteStatement {
  private stmt: any;
  constructor(stmt: any) {
    this.stmt = stmt;
  }
  all(...params: unknown[]): any[] {
    try {
      this.stmt.reset();
      if (params.length > 0) {
        this.stmt.bind(params);
      }
      const rows: any[] = [];
      while (this.stmt.step()) {
        rows.push(this.stmt.getAsObject());
      }
      return rows;
    } catch {
      return [];
    } finally {
      try {
        this.stmt.reset();
      } catch {}
    }
  }
  get(...params: unknown[]): any {
    try {
      this.stmt.reset();
      if (params.length > 0) {
        this.stmt.bind(params);
      }
      return this.stmt.step() ? this.stmt.getAsObject() : undefined;
    } catch {
      return undefined;
    } finally {
      try {
        this.stmt.reset();
      } catch {}
    }
  }
  run(...params: unknown[]): unknown {
    try {
      this.stmt.reset();
      if (params.length > 0) {
        this.stmt.bind(params);
      }
      this.stmt.step();
    } finally {
      try {
        this.stmt.reset();
      } catch {}
    }
    return undefined;
  }
  free(): void {
    try {
      this.stmt.free();
    } catch {}
  }
}

class WasmDatabase implements SqliteDatabase {
  private db: any;
  private stmts: WasmStatement[] = [];
  constructor(db: any) {
    this.db = db;
  }
  prepare(sql: string): SqliteStatement {
    try {
      const raw = this.db.prepare(sql);
      const wrapped = new WasmStatement(raw);
      this.stmts.push(wrapped);
      return wrapped;
    } catch {
      return {
        all: () => [],
        get: () => undefined,
        run: () => undefined
      };
    }
  }
  close(): void {
    for (const s of this.stmts) s.free();
    this.stmts = [];
    try {
      this.db.close();
    } catch {}
  }
}

let DatabaseSyncCtor: DatabaseSyncConstructor | null = null;
try {
  const sqliteMod = (await import('node:sqlite').catch(() => null)) as {
    DatabaseSync?: DatabaseSyncConstructor;
  } | null;
  if (sqliteMod && typeof sqliteMod.DatabaseSync === 'function') {
    DatabaseSyncCtor = sqliteMod.DatabaseSync;
  }
} catch {
  DatabaseSyncCtor = null;
}

let sqlJsInstance: any = null;

export async function initWasmSqlite(): Promise<any> {
  if (sqlJsInstance) return sqlJsInstance;
  try {
    const sqlJsModule = await import('sql.js').then((m: any) => m.default || m).catch(() => null);
    if (!sqlJsModule) return null;

    let wasmPath: string | null = null;
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [
      path.join(currentDir, 'sql-wasm.wasm'),
      path.join(currentDir, 'assets', 'sql-wasm.wasm'),
      path.join(process.cwd(), 'dist', 'sidecars', 'dashboard', 'sql-wasm.wasm'),
      path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm')
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        wasmPath = c;
        break;
      }
    }
    if (!wasmPath) return null;

    const wasmBinary = fs.readFileSync(wasmPath);
    sqlJsInstance = await sqlJsModule({ wasmBinary });
    return sqlJsInstance;
  } catch {
    return null;
  }
}

// 仅在缺少原生驱动时启动 WASM 兜底
if (!DatabaseSyncCtor) {
  try {
    await initWasmSqlite();
  } catch {
    sqlJsInstance = null;
  }
}

let forceWasmOnlyForTesting = false;
export function _setForceWasmOnlyForTesting(val: boolean): void {
  forceWasmOnlyForTesting = val;
}

export function hasSqlite(): boolean {
  if (forceWasmOnlyForTesting) return sqlJsInstance !== null;
  return DatabaseSyncCtor !== null || sqlJsInstance !== null;
}

export function openDb(filePath: string): SqliteDatabase | null {
  if (DatabaseSyncCtor && !forceWasmOnlyForTesting) {
    try {
      const db = new DatabaseSyncCtor(filePath, { readOnly: true });
      // Verify readability against SQLite WAL locks
      db.prepare('PRAGMA schema_version').all();
      return db;
    } catch {
      try {
        return new DatabaseSyncCtor(filePath);
      } catch {
        return null;
      }
    }
  }

  if (sqlJsInstance) {
    try {
      if (!fs.existsSync(filePath)) return null;
      const fileBuffer = fs.readFileSync(filePath);
      const wasmDb = new sqlJsInstance.Database(fileBuffer);
      return new WasmDatabase(wasmDb);
    } catch {
      return null;
    }
  }

  return null;
}

export function openWritableDb(filePath: string): WritableSqliteDatabase | null {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (DatabaseSyncCtor && !forceWasmOnlyForTesting) {
    try {
      const db = new DatabaseSyncCtor(filePath);
      return db as unknown as WritableSqliteDatabase;
    } catch {
      return null;
    }
  }

  if (sqlJsInstance) {
    try {
      const fileBuffer = fs.existsSync(filePath) ? fs.readFileSync(filePath) : undefined;
      const wasmDb = fileBuffer ? new sqlJsInstance.Database(fileBuffer) : new sqlJsInstance.Database();
      const trackedStmts: WasmStatement[] = [];
      const flushToDisk = () => {
        const bytes: Uint8Array = wasmDb.export();
        const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmp, bytes);
        fs.renameSync(tmp, filePath);
      };
      return {
        prepare: (sql: string) => {
          const wrapped = new WasmStatement(wasmDb.prepare(sql));
          trackedStmts.push(wrapped);
          return wrapped;
        },
        exec: (sql: string) => {
          wasmDb.run(sql);
        },
        flushToDisk,
        close: () => {
          for (const s of trackedStmts) s.free();
          trackedStmts.length = 0;
          try {
            flushToDisk();
          } catch {}
          try {
            wasmDb.close();
          } catch {}
        }
      };
    } catch {
      return null;
    }
  }

  return null;
}

export function getDbSignature(dbPath: string): string | null {
  try {
    if (!fs.existsSync(dbPath)) return null;
    const st = fs.statSync(dbPath);
    let walSig = '0:0';
    const walPath = `${dbPath}-wal`;
    if (fs.existsSync(walPath)) {
      const wst = fs.statSync(walPath);
      walSig = `${wst.mtimeMs}:${wst.size}`;
    }
    return `${st.mtimeMs}:${st.size}|${walSig}`;
  } catch {
    return null;
  }
}

export function readVarintBigInt(buf: Uint8Array, startPos: number): { value: bigint; nextPos: number } | null {
  let pos = startPos;
  const len = buf.length;
  // Fast path: 1-byte varint (covers almost all protobuf tags and small counts/lengths)
  if (pos < len) {
    const b0 = buf[pos];
    if ((b0 & 0x80) === 0) {
      return { value: BigInt(b0), nextPos: pos + 1 };
    }
  }
  let value = 0n;
  let shift = 0n;
  while (pos < len && shift <= 63n) {
    const byte = buf[pos++];
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value, nextPos: pos };
    }
    shift += 7n;
  }
  return null;
}

function readVarintNumber(buf: Uint8Array, startPos: number): { value: number; nextPos: number } | null {
  let pos = startPos;
  const len = buf.length;
  if (pos >= len) return null;
  const b0 = buf[pos++];
  if ((b0 & 0x80) === 0) return { value: b0, nextPos: pos };
  if (pos >= len) return null;
  const b1 = buf[pos++];
  if ((b1 & 0x80) === 0) return { value: (b0 & 0x7f) | ((b1 & 0x7f) << 7), nextPos: pos };
  if (pos >= len) return null;
  const b2 = buf[pos++];
  if ((b2 & 0x80) === 0) {
    return { value: (b0 & 0x7f) | ((b1 & 0x7f) << 7) | ((b2 & 0x7f) << 14), nextPos: pos };
  }
  if (pos >= len) return null;
  const b3 = buf[pos++];
  if ((b3 & 0x80) === 0) {
    return {
      value: (b0 & 0x7f) | ((b1 & 0x7f) << 7) | ((b2 & 0x7f) << 14) | ((b3 & 0x7f) << 21),
      nextPos: pos
    };
  }
  const bigRes = readVarintBigInt(buf, startPos);
  return bigRes ? { value: Number(bigRes.value), nextPos: bigRes.nextPos } : null;
}

export type ProtoValue = number | Buffer;

export interface ProtoEntry {
  fieldNum: number;
  value: ProtoValue;
}

/**
 * 解析 Protobuf 二进制消息为有序字段列表（保留重复字段，使用 BigInt 解析 varint）
 */
export function parseProtoEntries(buf: Buffer | Uint8Array | null | undefined): ProtoEntry[] {
  const entries: ProtoEntry[] = [];
  if (!buf || buf.length === 0) return entries;
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  let pos = 0;

  while (pos < b.length) {
    const tagRes = readVarintNumber(b, pos);
    if (!tagRes) break;
    pos = tagRes.nextPos;

    const wireType = tagRes.value & 7;
    const fieldNum = tagRes.value >>> 3;
    if (fieldNum <= 0 || fieldNum > 10000) break;

    if (wireType === 0) {
      const valRes = readVarintNumber(b, pos);
      if (!valRes) break;
      pos = valRes.nextPos;
      entries.push({ fieldNum, value: valRes.value });
    } else if (wireType === 2) {
      const lenRes = readVarintNumber(b, pos);
      if (!lenRes) break;
      pos = lenRes.nextPos;
      const len = lenRes.value;
      if (!Number.isSafeInteger(len) || len < 0 || pos + len > b.length) break;
      entries.push({ fieldNum, value: b.subarray(pos, pos + len) });
      pos += len;
    } else if (wireType === 1) {
      if (pos + 8 > b.length) break;
      entries.push({ fieldNum, value: b.subarray(pos, pos + 8) });
      pos += 8;
    } else if (wireType === 5) {
      if (pos + 4 > b.length) break;
      entries.push({ fieldNum, value: b.subarray(pos, pos + 4) });
      pos += 4;
    } else {
      break;
    }
  }

  return entries;
}

/**
 * 解析 Protobuf 二进制消息（使用 BigInt 解析 varint，避免 JS 32 位位运算溢出）
 */
export function parseProto(buf: Buffer | Uint8Array | null | undefined): Map<number, ProtoValue> {
  const out = new Map<number, ProtoValue>();
  for (const entry of parseProtoEntries(buf)) {
    out.set(entry.fieldNum, entry.value);
  }
  return out;
}

function getProtoBytes(map: Map<number, ProtoValue>, fieldNum: number): Buffer | null {
  const val = map.get(fieldNum);
  return Buffer.isBuffer(val) ? val : null;
}

function getProtoNum(map: Map<number, ProtoValue>, fieldNum: number, fallback = 0): number {
  const val = map.get(fieldNum);
  return typeof val === 'number' ? val : fallback;
}

export function extractStepIdx(field2: ProtoValue | undefined): number | null {
  if (!Buffer.isBuffer(field2) || field2.length === 0) return null;
  const res = readVarintBigInt(field2, 0);
  return res ? Number(res.value) : null;
}

export function extractTimestampFromStepMeta(buf: Uint8Array | Buffer | null | undefined): number | null {
  if (!buf || buf.length === 0) return null;
  try {
    const sMap = parseProto(buf);
    const sub = getProtoBytes(sMap, 1);
    if (sub && sub.length > 0) {
      const tMap = parseProto(sub);
      const sec = getProtoNum(tMap, 1, 0);
      if (sec > 1_000_000_000) return sec;
    }
  } catch {
    return null;
  }
  return null;
}

export function extractToolInfo(payloadBuf: Uint8Array | Buffer | null | undefined): string | null {
  if (!payloadBuf || payloadBuf.length === 0) return null;
  try {
    const top = parseProto(payloadBuf);
    const f5 = getProtoBytes(top, 5);
    if (!f5) return null;
    const f5Map = parseProto(f5);
    const f4 = getProtoBytes(f5Map, 4);
    if (!f4) return null;
    const f4Map = parseProto(f4);
    const nameBuf = getProtoBytes(f4Map, 2);
    return nameBuf ? nameBuf.toString('utf8').trim() : null;
  } catch {
    return null;
  }
}

function scanProtoFields(
  buf: Buffer | Uint8Array | null | undefined,
  onField: (fieldNum: number, wireType: number, numVal: number, bytesVal: Buffer | null) => boolean | void
): void {
  if (!buf || buf.length === 0) return;
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  let pos = 0;

  while (pos < b.length) {
    const tagRes = readVarintNumber(b, pos);
    if (!tagRes) break;
    pos = tagRes.nextPos;

    const wireType = tagRes.value & 7;
    const fieldNum = tagRes.value >>> 3;
    if (fieldNum <= 0 || fieldNum > 10000) break;

    if (wireType === 0) {
      const valRes = readVarintNumber(b, pos);
      if (!valRes) break;
      pos = valRes.nextPos;
      if (onField(fieldNum, 0, valRes.value, null) === false) break;
    } else if (wireType === 2) {
      const lenRes = readVarintNumber(b, pos);
      if (!lenRes) break;
      pos = lenRes.nextPos;
      const len = lenRes.value;
      if (!Number.isSafeInteger(len) || len < 0 || pos + len > b.length) break;
      const sub = b.subarray(pos, pos + len);
      pos += len;
      if (onField(fieldNum, 2, 0, sub) === false) break;
    } else if (wireType === 1) {
      if (pos + 8 > b.length) break;
      const sub = b.subarray(pos, pos + 8);
      pos += 8;
      if (onField(fieldNum, 1, 0, sub) === false) break;
    } else if (wireType === 5) {
      if (pos + 4 > b.length) break;
      const sub = b.subarray(pos, pos + 4);
      pos += 4;
      if (onField(fieldNum, 5, 0, sub) === false) break;
    } else {
      break;
    }
  }
}

export interface ParsedGenMetadataStep {
  inTok: number;
  outTok: number;
  cacheRead: number;
  thinkTok: number;
  respTok: number;
  ctx: number;
  ctxLimit: number;
  ttftSec: number;
  streamSec: number;
  totDur: number;
  rawModelId: string;
  modelEnum: string;
  modelName: string;
  stepIdx: number | null;
}

export function extractGenMetadataStep(rowData: Buffer | Uint8Array): ParsedGenMetadataStep {
  let chatBuf: Buffer | null = null;
  let stepIdxField: Buffer | null = null;
  scanProtoFields(rowData, (fieldNum, wireType, _num, bytes) => {
    if (wireType === 2 && bytes) {
      if (fieldNum === 1) chatBuf = bytes;
      else if (fieldNum === 2) stepIdxField = bytes;
    }
  });

  let inTok = 0;
  let outTok = 0;
  let cacheRead = 0;
  let thinkTok = 0;
  let respTok = 0;
  let ctxLimit = 0;
  let ttftSec = 0;
  let streamSec = 0;
  let rawModelId = 'unknown';
  let rawModelName = '';
  let modelEnum = '';

  const readDuration = (buf: Buffer): number => {
    let sec = 0;
    let nanos = 0;
    scanProtoFields(buf, (f, wt, num) => {
      if (wt === 0) {
        if (f === 1) sec = num;
        else if (f === 2) nanos = num;
      }
    });
    return sec + nanos / 1e9;
  };

  if (chatBuf) {
    scanProtoFields(chatBuf, (fieldNum, wireType, _num, bytes) => {
      if (wireType !== 2 || !bytes) return;
      switch (fieldNum) {
        case 4:
          scanProtoFields(bytes, (uf, uwt, unum) => {
            if (uwt !== 0) return;
            if (uf === 2) inTok = unum;
            else if (uf === 3) outTok = unum;
            else if (uf === 5) cacheRead = unum;
            else if (uf === 9) thinkTok = unum;
            else if (uf === 10) respTok = unum;
          });
          break;
        case 9:
          scanProtoFields(bytes, (ef, ewt, _en, ebytes) => {
            if (ef === 10 && ewt === 2 && ebytes) {
              scanProtoFields(ebytes, (bf, bwt, bnum) => {
                if (bf === 4 && bwt === 0) {
                  ctxLimit = bnum;
                  return false;
                }
              });
              return false;
            }
          });
          break;
        case 11:
          ttftSec = readDuration(bytes);
          break;
        case 12:
          streamSec = readDuration(bytes);
          break;
        case 19:
          rawModelId = bytes.toString('utf8').trim() || 'unknown';
          break;
        case 20:
          if (!modelEnum) {
            let tagKey = '';
            let tagVal = '';
            scanProtoFields(bytes, (tf, twt, _tn, tbytes) => {
              if (twt !== 2 || !tbytes) return;
              if (tf === 1) tagKey = tbytes.toString('utf8');
              else if (tf === 2) tagVal = tbytes.toString('utf8').trim();
            });
            if (tagKey === 'model_enum') modelEnum = tagVal;
          }
          break;
        case 21:
          rawModelName = bytes.toString('utf8').trim();
          break;
      }
    });
  }

  return {
    inTok,
    outTok,
    cacheRead,
    thinkTok,
    respTok,
    ctx: inTok + cacheRead,
    ctxLimit,
    ttftSec,
    streamSec,
    totDur: ttftSec + streamSec,
    rawModelId,
    modelEnum,
    modelName: canonicalModelName(rawModelId, rawModelName),
    stepIdx: stepIdxField ? extractStepIdx(stepIdxField) : null
  };
}

const CONTEXT_CATEGORY_BY_ID: Record<number, ContextCategoryKey> = {
  1: 'system_prompt',
  2: 'system_tools',
  3: 'memory_files',
  4: 'mcp_tools',
  5: 'skills',
  6: 'custom_agents',
  7: 'chat_messages',
  9: 'plugins'
};

const CONTEXT_CATEGORY_BY_LABEL: Record<string, ContextCategoryKey> = {
  'system prompt': 'system_prompt',
  tools: 'system_tools',
  rules: 'memory_files',
  'mcp tools': 'mcp_tools',
  skills: 'skills',
  subagents: 'custom_agents',
  'chat messages': 'chat_messages',
  plugins: 'plugins'
};

function resolveContextCategoryKey(id: number, label: string): ContextCategoryKey {
  if (id in CONTEXT_CATEGORY_BY_ID) return CONTEXT_CATEGORY_BY_ID[id];
  const normalized = label.trim().toLowerCase();
  return CONTEXT_CATEGORY_BY_LABEL[normalized] ?? 'other';
}

function extractXmlSection(promptText: string, tagName: string): string {
  const re = new RegExp(`<${tagName}>([\\s\\S]*?)<\\/${tagName}>`);
  const match = re.exec(promptText);
  return match ? match[1] : '';
}

function parsePromptInventory(promptText: string): {
  loadedSkills: string[];
  loadedMcpServers: string[];
  loadedAgents: string[];
} {
  if (!promptText) {
    return { loadedSkills: [], loadedMcpServers: [], loadedAgents: [] };
  }

  const skillsBody = extractXmlSection(promptText, 'skills');
  const loadedSkills: string[] = [];
  for (const line of skillsBody.split('\n')) {
    const m = /^- ([a-zA-Z0-9_.-]+)\s+\([^)]+\):/.exec(line.trim());
    if (m) loadedSkills.push(m[1]);
  }

  const mcpBody = extractXmlSection(promptText, 'mcp_servers');
  const loadedMcpServers: string[] = [];
  for (const line of mcpBody.split('\n')) {
    const m = /^#\s+([^<\s][^\n]*)$/.exec(line.trim());
    if (m) loadedMcpServers.push(m[1].trim());
  }

  const subagentsBody = extractXmlSection(promptText, 'subagents');
  const loadedAgents: string[] = [];
  for (const line of subagentsBody.split('\n')) {
    const m = /^- ([a-zA-Z0-9_.-]+):/.exec(line.trim());
    if (m) loadedAgents.push(m[1]);
  }

  return { loadedSkills, loadedMcpServers, loadedAgents };
}

const MAX_CHAT_MESSAGE_BREAKDOWN_ITEMS = 15;

/**
 * 从 gen_metadata protobuf 中提取上下文分段明细（chat.f9.f10.f3）及系统提示词装载清单（chat.f1）
 */
export function extractContextBreakdown(
  rowData: Buffer | Uint8Array | null | undefined,
  limitTokensOverride?: number
): ContextBreakdownData | null {
  if (!rowData || rowData.length === 0) return null;

  const top = parseProto(rowData);
  const chatBuf = getProtoBytes(top, 1);
  if (!chatBuf) return null;

  const chat = parseProto(chatBuf);
  const ctxEnvelopeBuf = getProtoBytes(chat, 9);
  if (!ctxEnvelopeBuf) return null;

  const ctxEnvelope = parseProto(ctxEnvelopeBuf);
  const ctxBudgetBuf = getProtoBytes(ctxEnvelope, 10);
  if (!ctxBudgetBuf) return null;

  const ctxBudget = parseProto(ctxBudgetBuf);
  const breakdownBuf = getProtoBytes(ctxBudget, 3);
  if (!breakdownBuf || breakdownBuf.length === 0) return null;

  const rawCategories = parseProtoEntries(breakdownBuf);
  const categories: ContextBreakdownCategory[] = [];
  let sumCategoryTokens = 0;

  for (const entry of rawCategories) {
    if (entry.fieldNum !== 1 || !Buffer.isBuffer(entry.value)) continue;
    const catEntries = parseProtoEntries(entry.value);
    let label = '';
    let id = 0;
    let tokens = 0;
    const items: ContextBreakdownSubItem[] = [];

    for (const field of catEntries) {
      if (field.fieldNum === 1 && Buffer.isBuffer(field.value)) {
        label = field.value.toString('utf8').trim();
      } else if (field.fieldNum === 2 && typeof field.value === 'number') {
        id = field.value;
      } else if (field.fieldNum === 4 && typeof field.value === 'number') {
        tokens = field.value;
      } else if (field.fieldNum === 5 && Buffer.isBuffer(field.value)) {
        const subMap = parseProto(field.value);
        const nameBuf = getProtoBytes(subMap, 1);
        const subTok = getProtoNum(subMap, 3, 0);
        const name = nameBuf ? nameBuf.toString('utf8').trim() : '';
        if (name) {
          items.push({ name, tokens: subTok });
        }
      }
    }

    if (!label && tokens <= 0) continue;
    const key = resolveContextCategoryKey(id, label);
    items.sort((a, b) => b.tokens - a.tokens);
    const trimmedItems =
      key === 'chat_messages' ? items.slice(0, MAX_CHAT_MESSAGE_BREAKDOWN_ITEMS) : items;

    sumCategoryTokens += tokens;
    categories.push({
      id,
      key,
      label: label || key,
      tokens,
      pct: 0,
      items: trimmedItems
    });
  }

  if (categories.length === 0) return null;

  const rawUsedTokens = getProtoNum(ctxBudget, 1, 0);
  const usedTokens = sumCategoryTokens > 0 ? sumCategoryTokens : rawUsedTokens;
  const dbLimitTokens = getProtoNum(ctxBudget, 4, 0);
  const limitTokens =
    limitTokensOverride && limitTokensOverride > 0
      ? limitTokensOverride
      : dbLimitTokens > 0
        ? dbLimitTokens
        : 256000;

  const freeTokens = Math.max(0, limitTokens - usedTokens);
  const usedPct = limitTokens > 0 ? Math.round((usedTokens / limitTokens) * 1000) / 10 : 0;

  for (const cat of categories) {
    cat.pct = limitTokens > 0 ? Math.round((cat.tokens / limitTokens) * 1000) / 10 : 0;
  }

  const promptBuf = getProtoBytes(chat, 1);
  const promptText = promptBuf ? promptBuf.toString('utf8') : '';
  const inventory = parsePromptInventory(promptText);

  return {
    usedTokens,
    limitTokens,
    freeTokens,
    usedPct,
    categories,
    ...inventory
  };
}

export interface CompactionStepTokens {
  summaryTokens: number;
  retainedMessageTokens: number;
  compactedChatTokens: number;
}

/**
 * 从 step_type = 23（Checkpoint / Compaction）记录中提取压缩后的摘要与保留消息 token 估算。
 * 优先使用生成摘要时的实际输出 token（metadata.f9.f3），缺失时按 UTF-8 字节估算。
 */
export function extractCompactionStepTokens(
  metadata: Buffer | Uint8Array | null | undefined,
  stepPayload: Buffer | Uint8Array | null | undefined
): CompactionStepTokens {
  let summaryTokens = 0;
  if (metadata && metadata.length > 0) {
    const metaTop = parseProto(metadata);
    const f9 = getProtoBytes(metaTop, 9);
    if (f9) {
      const f9Map = parseProto(f9);
      const outTok = getProtoNum(f9Map, 3, 0);
      if (outTok > 0) {
        summaryTokens = outTok;
      }
    }
  }

  let retainedMessageTokens = 0;
  if (stepPayload && stepPayload.length > 0) {
    const payloadTop = parseProto(stepPayload);
    const f30Buf = getProtoBytes(payloadTop, 30);
    if (f30Buf) {
      const f30Entries = parseProtoEntries(f30Buf);
      for (const entry of f30Entries) {
        if (entry.fieldNum === 5 && Buffer.isBuffer(entry.value) && summaryTokens <= 0) {
          summaryTokens = Math.max(1, Math.ceil(entry.value.length / 3.6));
        } else if (entry.fieldNum === 30 && Buffer.isBuffer(entry.value)) {
          retainedMessageTokens += Math.max(1, Math.ceil(entry.value.length / 3.6));
        }
      }
    }
  }

  return {
    summaryTokens,
    retainedMessageTokens,
    compactedChatTokens: summaryTokens + retainedMessageTokens
  };
}
