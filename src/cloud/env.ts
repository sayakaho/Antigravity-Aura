import { verifyCloudflareAccessJwt } from './access';

export interface D1Result<T = Record<string, unknown>> {
  results?: T[];
  success: boolean;
  meta?: Record<string, unknown>;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<Array<D1Result<T>>>;
  exec(query: string): Promise<unknown>;
}

export interface R2ObjectBody {
  key: string;
  size: number;
  etag: string;
  httpMetadata?: {
    contentType?: string;
    contentEncoding?: string;
    cacheControl?: string;
  };
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
}

export interface R2Bucket {
  get(key: string): Promise<R2ObjectBody | null>;
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | string | ReadableStream | Blob,
    options?: {
      httpMetadata?: {
        contentType?: string;
        contentEncoding?: string;
        cacheControl?: string;
      };
      customMetadata?: Record<string, string>;
    }
  ): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
  list(options?: { prefix?: string; cursor?: string; limit?: number }): Promise<{
    objects: Array<{ key: string; size: number; etag: string }>;
    truncated: boolean;
    cursor?: string;
  }>;
}

export type CloudDeploymentType = 'cloudflare' | 'self-hosted';

export interface CloudEnv {
  DB: D1Database;
  BUCKET: R2Bucket;
  INGEST_TOKEN?: string;
  VIEW_TOKEN?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  DEPLOYMENT?: CloudDeploymentType;
}

export interface ViewAuthResult {
  authRequired: boolean;
  authenticated: boolean;
  authMethod: 'cf-access' | 'token' | 'none';
  userEmail?: string;
}

export function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders
    }
  });
}

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

export function timingSafeEqual(a: string, b: string): boolean {
  const ab = TEXT_ENCODER.encode(a);
  const bb = TEXT_ENCODER.encode(b);
  const maxLen = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

export function extractBearerToken(request: Request): string {
  const auth = request.headers.get('authorization') || '';
  if (auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  const headerTok =
    request.headers.get('x-aura-token') ||
    request.headers.get('x-sidecar-token') ||
    '';
  if (headerTok.trim()) return headerTok.trim();

  try {
    const url = new URL(request.url);
    const qTok = url.searchParams.get('token');
    if (qTok && qTok.trim()) return qTok.trim();
  } catch {}
  return '';
}

export function verifyIngestAuth(request: Request, env: CloudEnv): boolean {
  const expected = (env.INGEST_TOKEN || '').trim();
  if (!expected) return false;
  const provided = extractBearerToken(request);
  if (!provided) return false;
  return timingSafeEqual(provided, expected);
}

export async function verifyViewAuth(
  request: Request,
  env: CloudEnv
): Promise<ViewAuthResult> {
  const teamDomain = (env.CF_ACCESS_TEAM_DOMAIN || '').trim();
  const expectedAud = (env.CF_ACCESS_AUD || '').trim();
  const hasCfAccessConfig = Boolean(teamDomain && expectedAud);
  const expectedToken = (env.VIEW_TOKEN || '').trim();

  if (hasCfAccessConfig) {
    const jwt = (request.headers.get('cf-access-jwt-assertion') || '').trim();
    if (jwt) {
      const verified = await verifyCloudflareAccessJwt(jwt, teamDomain, expectedAud);
      if (verified.valid) {
        return {
          authRequired: true,
          authenticated: true,
          authMethod: 'cf-access',
          userEmail:
            verified.email ||
            request.headers.get('cf-access-authenticated-user-email') ||
            verified.commonName
        };
      }
    }
  }

  if (!expectedToken && !hasCfAccessConfig) {
    return { authRequired: false, authenticated: true, authMethod: 'none' };
  }

  if (expectedToken) {
    const provided = extractBearerToken(request);
    if (provided) {
      const matchesView = timingSafeEqual(provided, expectedToken);
      const ingestExpected = (env.INGEST_TOKEN || '').trim();
      const matchesIngest = Boolean(ingestExpected) && timingSafeEqual(provided, ingestExpected);
      if (matchesView || matchesIngest) {
        return { authRequired: true, authenticated: true, authMethod: 'token' };
      }
    }
  }

  return {
    authRequired: true,
    authenticated: false,
    authMethod: hasCfAccessConfig ? 'cf-access' : 'token'
  };
}

export async function gzipBytes(input: Uint8Array | string): Promise<Uint8Array> {
  const raw = typeof input === 'string' ? TEXT_ENCODER.encode(input) : input;
  const cs = new CompressionStream('gzip');
  const writer = cs.writable.getWriter();
  await writer.write(raw as unknown as BufferSource);
  await writer.close();
  const buf = await new Response(cs.readable).arrayBuffer();
  return new Uint8Array(buf);
}

export async function gunzipToText(input: ArrayBuffer | Uint8Array): Promise<string> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  // Check gzip magic header 0x1f 0x8b; fall back to plain UTF-8 if stored uncompressed
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const ds = new DecompressionStream('gzip');
    const writer = ds.writable.getWriter();
    await writer.write(bytes as unknown as BufferSource);
    await writer.close();
    return await new Response(ds.readable).text();
  }
  return TEXT_DECODER.decode(bytes);
}

export async function readJsonBody<T>(request: Request): Promise<T> {
  const encoding = (request.headers.get('content-encoding') || '').toLowerCase();
  const buf = await request.arrayBuffer();
  if (encoding.includes('gzip')) {
    const text = await gunzipToText(buf);
    return JSON.parse(text) as T;
  }
  return JSON.parse(TEXT_DECODER.decode(buf)) as T;
}

export function sanitizeKeyPart(raw: string): string {
  return (raw || 'default').trim().replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64) || 'default';
}
