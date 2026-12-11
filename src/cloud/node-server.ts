import fs from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import { AURA_CONFIG_DIR } from '../server/paths';
import { readWebAssetText, readWebLogoAsset } from '../server/web-routes';
import type { CloudEnv } from './env';
import { handleCloudApiRequest } from './handler';
import { createFsObjectStore, createSqliteD1Adapter } from './node-storage';

export const DEFAULT_HUB_HOST = '0.0.0.0';
export const DEFAULT_HUB_PORT = 51980;
const MAX_BODY_BYTES = 32 * 1024 * 1024;

export interface SelfHostedHubOptions {
  host?: string;
  port?: number;
  dataDir?: string;
  webDir?: string;
  ingestToken?: string;
  viewToken?: string;
  cfAccessTeamDomain?: string;
  cfAccessAud?: string;
  quiet?: boolean;
}

export interface SelfHostedHubHandle {
  host: string;
  port: number;
  url: string;
  dataDir: string;
  dbPath: string;
  objectsDir: string;
  driver: 'bun' | 'node' | 'wasm';
  server: Server;
  close: () => Promise<void>;
}

function readBodyBuffer(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      total += buf.byteLength;
      if (total > MAX_BODY_BYTES) {
        reject(new Error(`Request body exceeds ${MAX_BODY_BYTES} bytes limit`));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function resolveRequestOrigin(req: IncomingMessage, fallbackHost: string, port: number): string {
  const protoHeader = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const proto = protoHeader === 'https' || protoHeader === 'http' ? protoHeader : 'http';
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim();
  if (hostHeader) {
    return `${proto}://${hostHeader}`;
  }
  const safeHost = fallbackHost === '0.0.0.0' || fallbackHost === '::' ? '127.0.0.1' : fallbackHost;
  return `${proto}://${safeHost}:${port}`;
}

function buildWebHeaders(req: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) {
      for (const item of v) headers.append(k, item);
    } else {
      headers.set(k, v);
    }
  }
  return headers;
}

function readStaticAsset(
  webDir: string | undefined,
  name: 'index.html' | 'web.js' | 'web.css'
): { bytes: Buffer; etag: string } | null {
  if (webDir) {
    const filePath = path.join(webDir, name);
    if (!fs.existsSync(filePath)) return null;
    const st = fs.statSync(filePath);
    return {
      bytes: fs.readFileSync(filePath),
      etag: `W/"${Math.trunc(st.mtimeMs).toString(36)}-${st.size.toString(36)}"`
    };
  }
  const content = readWebAssetText(name);
  if (!content) return null;
  const bytes = Buffer.from(content, 'utf8');
  return {
    bytes,
    etag: `W/"hub-${name}-${bytes.byteLength.toString(36)}"`
  };
}

function readStaticLogo(webDir: string | undefined): { bytes: Buffer; etag: string } | null {
  if (webDir) {
    const filePath = path.join(webDir, 'logo.webp');
    if (fs.existsSync(filePath)) {
      const st = fs.statSync(filePath);
      return {
        bytes: fs.readFileSync(filePath),
        etag: `W/"${Math.trunc(st.mtimeMs).toString(36)}-${st.size.toString(36)}"`
      };
    }
  }
  return readWebLogoAsset();
}

function matchesEtag(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const stripWeak = (t: string) => t.trim().replace(/^W\//i, '');
  const target = stripWeak(etag);
  return ifNoneMatch.split(',').some((t) => stripWeak(t) === target);
}

function sendBuffer(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  headers: Record<string, string>,
  bytes: Buffer
): void {
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  const supportsGzip = /\bgzip\b/i.test(acceptEncoding);
  const contentType = headers['Content-Type'] || headers['content-type'] || '';
  const alreadyEncoded = Boolean(headers['Content-Encoding'] || headers['content-encoding']);
  const compressible =
    supportsGzip &&
    !alreadyEncoded &&
    bytes.byteLength >= 2048 &&
    /^(?:text\/|application\/(?:javascript|json))/i.test(contentType);

  if (compressible) {
    const gz = zlib.gzipSync(bytes);
    res.writeHead(status, {
      ...headers,
      'Content-Encoding': 'gzip',
      Vary: 'Accept-Encoding'
    });
    res.end(gz);
    return;
  }

  res.writeHead(status, headers);
  res.end(bytes);
}

export async function startSelfHostedHubServer(
  options: SelfHostedHubOptions = {}
): Promise<SelfHostedHubHandle> {
  const host = (options.host || process.env.AURA_HOST || DEFAULT_HUB_HOST).trim();
  const rawPort =
    options.port !== undefined
      ? options.port
      : Number(process.env.AURA_PORT || process.env.AURA_WEB_PORT || process.env.PORT || DEFAULT_HUB_PORT);
  const port = Number.isInteger(rawPort) && rawPort >= 0 ? rawPort : DEFAULT_HUB_PORT;

  const dataDir = path.resolve(
    options.dataDir || process.env.AURA_DATA_DIR || path.join(AURA_CONFIG_DIR, 'hub')
  );
  const ingestToken = (
    options.ingestToken ??
    process.env.AURA_INGEST_TOKEN ??
    process.env.INGEST_TOKEN ??
    ''
  ).trim();
  const viewToken = (
    options.viewToken ??
    process.env.AURA_VIEW_TOKEN ??
    process.env.VIEW_TOKEN ??
    ''
  ).trim();
  const cfAccessTeamDomain = (
    options.cfAccessTeamDomain ??
    process.env.CF_ACCESS_TEAM_DOMAIN ??
    ''
  ).trim();
  const cfAccessAud = (options.cfAccessAud ?? process.env.CF_ACCESS_AUD ?? '').trim();

  if (!ingestToken) {
    throw new Error(
      'Missing ingest token for Hub server. Pass --ingest-token <secret> or set AURA_INGEST_TOKEN / INGEST_TOKEN.'
    );
  }

  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'aura_hub.db');
  const objectsDir = path.join(dataDir, 'objects');

  const sqliteHandle = await createSqliteD1Adapter(dbPath);
  const bucket = createFsObjectStore(objectsDir);

  const env: CloudEnv = {
    DB: sqliteHandle.db,
    BUCKET: bucket,
    INGEST_TOKEN: ingestToken,
    ...(viewToken ? { VIEW_TOKEN: viewToken } : {}),
    ...(cfAccessTeamDomain ? { CF_ACCESS_TEAM_DOMAIN: cfAccessTeamDomain } : {}),
    ...(cfAccessAud ? { CF_ACCESS_AUD: cfAccessAud } : {}),
    DEPLOYMENT: 'self-hosted'
  };

  let boundPort = port;

  const server = createServer(async (req, res) => {
    const corsHeaders: Record<string, string> = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Content-Encoding, Authorization, X-Aura-Token, X-Sidecar-Token'
    };

    try {
      const origin = resolveRequestOrigin(req, host, boundPort);
      const url = new URL(req.url || '/', origin);
      const pathname = url.pathname;
      const method = (req.method || 'GET').toUpperCase();

      if (method === 'OPTIONS') {
        res.writeHead(204, corsHeaders);
        res.end();
        return;
      }

      if (pathname.startsWith('/api/')) {
        const hasBody = method !== 'GET' && method !== 'HEAD';
        const rawBody = hasBody ? await readBodyBuffer(req) : undefined;
        const webReq = new Request(url.toString(), {
          method,
          headers: buildWebHeaders(req),
          ...(rawBody !== undefined ? { body: new Uint8Array(rawBody) } : {})
        });
        const webRes = await handleCloudApiRequest(webReq, env);
        const outHeaders: Record<string, string> = { ...corsHeaders };
        webRes.headers.forEach((v, k) => {
          outHeaders[k] = v;
        });
        const bodyBuf = Buffer.from(await webRes.arrayBuffer());
        sendBuffer(req, res, webRes.status, outHeaders, bodyBuf);
        return;
      }

      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders });
        res.end(JSON.stringify({ ok: false, error: 'Method not allowed' }));
        return;
      }

      if (pathname === '/web') {
        res.writeHead(302, { Location: '/web/' });
        res.end();
        return;
      }

      if (pathname === '/web.js' || pathname === '/web/web.js') {
        const asset = readStaticAsset(options.webDir, 'web.js');
        if (!asset) {
          res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Web UI bundle not found. Run `bun run build:web` first.');
          return;
        }
        if (matchesEtag(req.headers['if-none-match'], asset.etag)) {
          res.writeHead(304, { ETag: asset.etag, 'Cache-Control': 'no-cache' });
          res.end();
          return;
        }
        sendBuffer(
          req,
          res,
          200,
          {
            'Content-Type': 'application/javascript; charset=utf-8',
            'Cache-Control': 'no-cache',
            ETag: asset.etag
          },
          asset.bytes
        );
        return;
      }

      if (pathname === '/web.css' || pathname === '/web/web.css') {
        const asset = readStaticAsset(options.webDir, 'web.css');
        if (!asset) {
          res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Web UI CSS not found. Run `bun run build:web` first.');
          return;
        }
        if (matchesEtag(req.headers['if-none-match'], asset.etag)) {
          res.writeHead(304, { ETag: asset.etag, 'Cache-Control': 'no-cache' });
          res.end();
          return;
        }
        sendBuffer(
          req,
          res,
          200,
          {
            'Content-Type': 'text/css; charset=utf-8',
            'Cache-Control': 'no-cache',
            ETag: asset.etag
          },
          asset.bytes
        );
        return;
      }

      if (pathname === '/logo.webp' || pathname === '/web/logo.webp' || pathname === '/favicon.ico') {
        const logo = readStaticLogo(options.webDir);
        if (!logo) {
          res.writeHead(404);
          res.end();
          return;
        }
        if (matchesEtag(req.headers['if-none-match'], logo.etag)) {
          res.writeHead(304, { ETag: logo.etag, 'Cache-Control': 'public, max-age=86400' });
          res.end();
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'image/webp',
          'Cache-Control': 'public, max-age=86400',
          ETag: logo.etag
        });
        res.end(logo.bytes);
        return;
      }

      const htmlAsset = readStaticAsset(options.webDir, 'index.html');
      if (!htmlAsset) {
        res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Web UI index.html not found. Run `bun run build:web` first.');
        return;
      }
      sendBuffer(
        req,
        res,
        200,
        {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
          ETag: htmlAsset.etag
        },
        htmlAsset.bytes
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes('exceeds') ? 413 : 500;
      if (!res.headersSent) {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders });
      }
      res.end(JSON.stringify({ ok: false, error: msg }));
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      const addr = server.address() as AddressInfo | null;
      if (addr && typeof addr.port === 'number') {
        boundPort = addr.port;
      }
      resolve();
    });
  });

  const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const webUrl = `http://${displayHost}:${boundPort}/`;

  if (!options.quiet) {
    console.log(
      `[Aura Hub Server] Listening on http://${host}:${boundPort}/ (SQLite: ${sqliteHandle.driver}, data: ${dataDir})`
    );
    console.log(
      `[Aura Hub Server] Auth: INGEST_TOKEN=enabled, VIEW_TOKEN=${viewToken ? 'enabled' : 'disabled (open read)'}`
    );
  }

  let closed = false;
  return {
    host,
    port: boundPort,
    url: webUrl,
    dataDir,
    dbPath,
    objectsDir,
    driver: sqliteHandle.driver,
    server,
    close: () =>
      new Promise<void>((resolve) => {
        if (closed) {
          resolve();
          return;
        }
        closed = true;
        server.close(() => {
          sqliteHandle.close();
          resolve();
        });
      })
  };
}
