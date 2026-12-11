import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomicSync } from '../server/paths';
import { openWritableDb, type WritableSqliteDatabase } from '../server/sqlite-proto';
import type { D1Database, D1PreparedStatement, D1Result, R2Bucket, R2ObjectBody } from './env';
import { CLOUD_SCHEMA_SQL } from './schema';

interface InternalStatement extends D1PreparedStatement {
  readonly __sql: string;
  readonly __bound: unknown[];
}

interface RawSqliteDriver {
  kind: 'bun' | 'node' | 'wasm';
  get(sql: string, params: unknown[]): Record<string, unknown> | null;
  all(sql: string, params: unknown[]): Record<string, unknown>[];
  run(sql: string, params: unknown[]): void;
  exec(sql: string): void;
  flush(): void;
  close(): void;
}

function normalizeParams(values: unknown[]): unknown[] {
  return values.map((v) => (v === undefined ? null : v));
}

async function openRawSqliteDriver(dbPath: string): Promise<RawSqliteDriver> {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  // Prefer native bun:sqlite when running under Bun
  if (typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined') {
    try {
      const bunSqlite = (await import('bun:sqlite')) as {
        Database: new (filename: string, options?: { create?: boolean }) => {
          query(sql: string): {
            get(...params: unknown[]): Record<string, unknown> | null;
            all(...params: unknown[]): Record<string, unknown>[];
            run(...params: unknown[]): unknown;
          };
          exec(sql: string): void;
          close(): void;
        };
      };
      const raw = new bunSqlite.Database(dbPath, { create: true });
      return {
        kind: 'bun',
        get: (sql, params) => raw.query(sql).get(...params) ?? null,
        all: (sql, params) => raw.query(sql).all(...params),
        run: (sql, params) => {
          raw.query(sql).run(...params);
        },
        exec: (sql) => raw.exec(sql),
        flush: () => {},
        close: () => raw.close()
      };
    } catch {}
  }

  const writable: WritableSqliteDatabase | null = openWritableDb(dbPath);
  if (!writable) {
    throw new Error(
      `Unable to open SQLite database at ${dbPath}. Requires Bun, Node.js 22+ (node:sqlite), or sql.js WASM.`
    );
  }

  const isWasm = typeof writable.flushToDisk === 'function';
  return {
    kind: isWasm ? 'wasm' : 'node',
    get: (sql, params) => {
      const row = writable.prepare(sql).get(...params);
      return (row as Record<string, unknown> | undefined) ?? null;
    },
    all: (sql, params) => writable.prepare(sql).all(...params) as Record<string, unknown>[],
    run: (sql, params) => {
      const stmt = writable.prepare(sql);
      if (stmt.run) {
        stmt.run(...params);
      } else {
        stmt.all(...params);
      }
    },
    exec: (sql) => writable.exec(sql),
    flush: () => writable.flushToDisk?.(),
    close: () => writable.close()
  };
}

export interface SqliteD1Handle {
  db: D1Database;
  driver: 'bun' | 'node' | 'wasm';
  close: () => void;
}

export async function createSqliteD1Adapter(dbPath: string): Promise<SqliteD1Handle> {
  const driver = await openRawSqliteDriver(dbPath);

  if (driver.kind !== 'wasm' && dbPath !== ':memory:') {
    try {
      driver.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
    } catch {}
  }
  driver.exec(CLOUD_SCHEMA_SQL);
  driver.flush();

  const makeStmt = (sql: string, bound: unknown[] = []): InternalStatement => ({
    __sql: sql,
    __bound: bound,
    bind(...values: unknown[]) {
      return makeStmt(sql, normalizeParams(values));
    },
    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      const row = driver.get(sql, bound);
      if (!row) return null;
      if (colName) return (row[colName] as T) ?? null;
      return row as T;
    },
    async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
      driver.run(sql, bound);
      driver.flush();
      return { success: true };
    },
    async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
      const rows = driver.all(sql, bound) as T[];
      return { success: true, results: rows };
    }
  });

  const db: D1Database = {
    prepare(sql: string) {
      return makeStmt(sql);
    },
    async batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]) {
      if (statements.length === 0) return [];
      const results: Array<D1Result<T>> = [];
      driver.exec('BEGIN IMMEDIATE');
      try {
        for (const s of statements) {
          const internal = s as InternalStatement;
          driver.run(internal.__sql, internal.__bound);
          results.push({ success: true });
        }
        driver.exec('COMMIT');
        driver.flush();
        return results;
      } catch (err) {
        try {
          driver.exec('ROLLBACK');
        } catch {}
        throw err;
      }
    },
    async exec(sql: string) {
      driver.exec(sql);
      driver.flush();
    }
  };

  return {
    db,
    driver: driver.kind,
    close: () => {
      try {
        driver.flush();
      } catch {}
      try {
        driver.close();
      } catch {}
    }
  };
}

function resolveSafeObjectPath(rootDir: string, rawKey: string): string {
  const normalized = rawKey.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('\0')) {
    throw new Error(`Invalid object key: "${rawKey}"`);
  }
  const segments = normalized.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    throw new Error(`Unsafe object key: "${rawKey}"`);
  }
  const absRoot = path.resolve(rootDir);
  const absTarget = path.resolve(absRoot, ...segments);
  if (absTarget !== absRoot && !absTarget.startsWith(absRoot + path.sep)) {
    throw new Error(`Object key escapes storage root: "${rawKey}"`);
  }
  return absTarget;
}

async function toUint8Array(
  value: ArrayBuffer | ArrayBufferView | string | ReadableStream | Blob
): Promise<Uint8Array> {
  if (typeof value === 'string') {
    return new TextEncoder().encode(value);
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (typeof Blob !== 'undefined' && value instanceof Blob) {
    return new Uint8Array(await value.arrayBuffer());
  }
  return new Uint8Array(await new Response(value as ReadableStream).arrayBuffer());
}

function walkFilesRelative(rootDir: string, currentDir: string, out: string[]): void {
  if (!fs.existsSync(currentDir)) return;
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      walkFilesRelative(rootDir, fullPath, out);
    } else if (entry.isFile() && !entry.name.endsWith('.tmp')) {
      const rel = path.relative(rootDir, fullPath).split(path.sep).join('/');
      out.push(rel);
    }
  }
}

export function createFsObjectStore(rootDir: string): R2Bucket {
  const absRoot = path.resolve(rootDir);
  fs.mkdirSync(absRoot, { recursive: true });

  return {
    async get(key: string): Promise<R2ObjectBody | null> {
      const filePath = resolveSafeObjectPath(absRoot, key);
      if (!fs.existsSync(filePath)) return null;
      const st = fs.statSync(filePath);
      if (!st.isFile()) return null;
      const buf = fs.readFileSync(filePath);
      const etag = `W/"${Math.trunc(st.mtimeMs).toString(36)}-${st.size.toString(36)}"`;

      return {
        key,
        size: buf.byteLength,
        etag,
        async arrayBuffer() {
          const copy = new Uint8Array(buf.byteLength);
          copy.set(buf);
          return copy.buffer;
        },
        async text() {
          return buf.toString('utf8');
        },
        async json<T = unknown>() {
          return JSON.parse(buf.toString('utf8')) as T;
        }
      };
    },

    async put(key, value) {
      const filePath = resolveSafeObjectPath(absRoot, key);
      const bytes = await toUint8Array(value);
      writeFileAtomicSync(filePath, bytes);
    },

    async delete(keys: string | string[]) {
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        const filePath = resolveSafeObjectPath(absRoot, key);
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
        }
      }
    },

    async list(options?: { prefix?: string; cursor?: string; limit?: number }) {
      const allKeys: string[] = [];
      walkFilesRelative(absRoot, absRoot, allKeys);
      allKeys.sort();

      const prefix = options?.prefix || '';
      const filtered = prefix ? allKeys.filter((k) => k.startsWith(prefix)) : allKeys;
      const startIdx = options?.cursor ? Math.max(0, Number(options.cursor) || 0) : 0;
      const limit = options?.limit && options.limit > 0 ? Math.min(1000, options.limit) : 1000;
      const sliced = filtered.slice(startIdx, startIdx + limit);
      const truncated = startIdx + sliced.length < filtered.length;

      const objects = sliced.map((key) => {
        const st = fs.statSync(resolveSafeObjectPath(absRoot, key));
        return {
          key,
          size: st.size,
          etag: `W/"${Math.trunc(st.mtimeMs).toString(36)}-${st.size.toString(36)}"`
        };
      });

      return {
        objects,
        truncated,
        ...(truncated ? { cursor: String(startIdx + sliced.length) } : {})
      };
    }
  };
}
