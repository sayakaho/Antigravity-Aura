import { handleCloudApiRequest } from './handler';
import type { CloudEnv } from './env';

declare const __AURA_CLOUD_WEB_HTML__: string;
declare const __AURA_CLOUD_WEB_JS__: string;
declare const __AURA_CLOUD_WEB_CSS__: string;
declare const __AURA_CLOUD_LOGO_B64__: string;

let cachedLogoBytes: Uint8Array | null = null;

function getLogoBytes(): Uint8Array {
  if (cachedLogoBytes) return cachedLogoBytes;
  const bin = atob(__AURA_CLOUD_LOGO_B64__ || '');
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  cachedLogoBytes = out;
  return out;
}

export default {
  async fetch(request: Request, env: CloudEnv): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;

    if (pathname.startsWith('/api/')) {
      return await handleCloudApiRequest(request, env);
    }

    if (pathname === '/web.js' || pathname === '/web/web.js') {
      return new Response(__AURA_CLOUD_WEB_JS__, {
        headers: {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-cache'
        }
      });
    }

    if (pathname === '/web.css' || pathname === '/web/web.css') {
      return new Response(__AURA_CLOUD_WEB_CSS__, {
        headers: {
          'Content-Type': 'text/css; charset=utf-8',
          'Cache-Control': 'no-cache'
        }
      });
    }

    if (pathname === '/logo.webp' || pathname === '/web/logo.webp' || pathname === '/favicon.ico') {
      return new Response(getLogoBytes() as unknown as BodyInit, {
        headers: {
          'Content-Type': 'image/webp',
          'Cache-Control': 'public, max-age=86400'
        }
      });
    }

    return new Response(__AURA_CLOUD_WEB_HTML__, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache'
      }
    });
  }
};
