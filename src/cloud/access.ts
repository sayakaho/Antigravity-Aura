export interface CloudflareAccessJwtResult {
  valid: boolean;
  email?: string;
  sub?: string;
  commonName?: string;
}

interface JwkWithKid extends JsonWebKey {
  kid?: string;
}

interface CachedJwkKey {
  kid?: string;
  jwk: JwkWithKid;
  cryptoKey?: CryptoKey;
}

interface JwksCacheEntry {
  keys: CachedJwkKey[];
  fetchedAt: number;
}

const JWKS_TTL_MS = 60 * 60 * 1000;
const jwksCache = new Map<string, JwksCacheEntry>();
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

function base64UrlToUint8Array(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const bin = atob(padded + '='.repeat(padLen));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function decodeBase64UrlJson<T>(segment: string): T {
  const bytes = base64UrlToUint8Array(segment);
  return JSON.parse(TEXT_DECODER.decode(bytes)) as T;
}

async function fetchJwksKeys(teamDomain: string, forceRefresh = false): Promise<CachedJwkKey[]> {
  const cleanDomain = teamDomain
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
  const now = Date.now();
  const cached = jwksCache.get(cleanDomain);
  if (!forceRefresh && cached && now - cached.fetchedAt < JWKS_TTL_MS) {
    return cached.keys;
  }

  const res = await fetch(`https://${cleanDomain}/cdn-cgi/access/certs`, {
    headers: { Accept: 'application/json' }
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch CF Access certs (HTTP ${res.status})`);
  }
  const json = (await res.json()) as { keys?: JwkWithKid[] };
  const rawKeys = Array.isArray(json.keys) ? json.keys : [];
  const keys: CachedJwkKey[] = rawKeys.map((jwk) => ({ kid: jwk.kid, jwk }));
  jwksCache.set(cleanDomain, { keys, fetchedAt: now });
  return keys;
}

async function verifySignatureWithKey(
  entry: CachedJwkKey,
  signingInput: Uint8Array,
  signature: Uint8Array
): Promise<boolean> {
  if (!entry.cryptoKey) {
    entry.cryptoKey = await crypto.subtle.importKey(
      'jwk',
      entry.jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );
  }
  return await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    entry.cryptoKey,
    signature as unknown as BufferSource,
    signingInput as unknown as BufferSource
  );
}

/**
 * Cryptographically verifies a Cloudflare Access JWT (`Cf-Access-Jwt-Assertion`)
 * using RS256 JWKS from `https://<teamDomain>/cdn-cgi/access/certs`.
 */
export async function verifyCloudflareAccessJwt(
  jwt: string,
  teamDomain: string,
  expectedAud: string,
  jwksOverride?: JwkWithKid[]
): Promise<CloudflareAccessJwtResult> {
  try {
    const parts = jwt.trim().split('.');
    if (parts.length !== 3) return { valid: false };

    const header = decodeBase64UrlJson<{ alg?: string; kid?: string }>(parts[0]);
    if (header.alg !== 'RS256') return { valid: false };

    const payload = decodeBase64UrlJson<{
      aud?: string | string[];
      exp?: number;
      nbf?: number;
      email?: string;
      sub?: string;
      common_name?: string;
    }>(parts[1]);

    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
      return { valid: false };
    }
    if (typeof payload.nbf === 'number' && payload.nbf > nowSec + 60) {
      return { valid: false };
    }

    const audList = Array.isArray(payload.aud)
      ? payload.aud
      : typeof payload.aud === 'string'
        ? [payload.aud]
        : [];
    const allowedAuds = expectedAud
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (allowedAuds.length > 0 && !audList.some((a) => allowedAuds.includes(a))) {
      return { valid: false };
    }

    const signingInput = TEXT_ENCODER.encode(`${parts[0]}.${parts[1]}`);
    const signature = base64UrlToUint8Array(parts[2]);

    const tryKeys = async (keys: CachedJwkKey[]): Promise<boolean> => {
      const candidates = header.kid
        ? keys.filter((k) => !k.kid || k.kid === header.kid)
        : keys;
      for (const entry of candidates) {
        if (await verifySignatureWithKey(entry, signingInput, signature)) {
          return true;
        }
      }
      return false;
    };

    const keys: CachedJwkKey[] = jwksOverride
      ? jwksOverride.map((jwk) => ({ kid: jwk.kid, jwk }))
      : await fetchJwksKeys(teamDomain, false);
    let ok = await tryKeys(keys);
    if (!ok && !jwksOverride) {
      // Retry once with fresh JWKS in case Cloudflare rotated signing keys
      const refreshed = await fetchJwksKeys(teamDomain, true);
      ok = await tryKeys(refreshed);
    }
    if (!ok) return { valid: false };

    return {
      valid: true,
      email: typeof payload.email === 'string' ? payload.email : undefined,
      sub: typeof payload.sub === 'string' ? payload.sub : undefined,
      commonName: typeof payload.common_name === 'string' ? payload.common_name : undefined
    };
  } catch {
    return { valid: false };
  }
}
