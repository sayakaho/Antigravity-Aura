import { jsonResponse, verifyIngestAuth, verifyViewAuth, type CloudEnv } from './env';
import {
  handleIngestArchive,
  handleIngestCommit,
  handleIngestHeartbeat,
  handleIngestOverview,
  handleIngestRequests,
  handleIngestSessions,
  handleIngestState
} from './ingest';
import {
  handleGetAccounts,
  handleGetDevices,
  handleGetHarnesses,
  handleGetOverview,
  handleGetPricing,
  handleGetQuotaLive,
  handleGetRequestDetail,
  handleGetSessionDetails,
  handleGetStatus,
  handleQueryRequests,
  handleQuerySessions
} from './query';

export async function handleCloudApiRequest(
  request: Request,
  env: CloudEnv
): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204 });
  }

  try {
    // 1. Agent Ingest Endpoints (strict INGEST_TOKEN auth)
    if (pathname.startsWith('/api/ingest/')) {
      if (!verifyIngestAuth(request, env)) {
        return jsonResponse({ ok: false, error: 'Unauthorized ingest token' }, 401);
      }
      if (pathname === '/api/ingest/heartbeat' && method === 'POST') {
        return await handleIngestHeartbeat(request, env);
      }
      if (pathname === '/api/ingest/sessions' && method === 'POST') {
        return await handleIngestSessions(request, env);
      }
      if (pathname === '/api/ingest/requests' && method === 'POST') {
        return await handleIngestRequests(request, env);
      }
      if (pathname === '/api/ingest/overview' && (method === 'PUT' || method === 'POST')) {
        return await handleIngestOverview(request, env);
      }
      if (pathname === '/api/ingest/archive' && (method === 'PUT' || method === 'POST')) {
        return await handleIngestArchive(request, env);
      }
      if (pathname === '/api/ingest/state' && method === 'POST') {
        return await handleIngestState(request, env);
      }
      if (pathname === '/api/ingest/commit' && method === 'POST') {
        return await handleIngestCommit(request, env);
      }
      return jsonResponse({ ok: false, error: 'Unknown ingest endpoint' }, 404);
    }

    // 2. Status endpoint reports auth state without leaking telemetry data
    const viewAuth = await verifyViewAuth(request, env);
    if (pathname === '/api/status' && method === 'GET') {
      return await handleGetStatus(env, viewAuth);
    }

    // 3. Read Endpoints (protected by VIEW_TOKEN when configured)
    if (!viewAuth.authenticated) {
      return jsonResponse(
        { ok: false, error: 'Authentication required', authRequired: true },
        401
      );
    }

    if (method === 'GET') {
      switch (pathname) {
        case '/api/devices':
          return await handleGetDevices(env);
        case '/api/harnesses':
          return await handleGetHarnesses(env);
        case '/api/analytics/overview':
          return await handleGetOverview(request, env);
        case '/api/analytics/requests':
          return await handleQueryRequests(request, env);
        case '/api/analytics/request':
          return await handleGetRequestDetail(request, env);
        case '/api/analytics/sessions':
          return await handleQuerySessions(request, env);
        case '/api/analytics/session':
          return await handleGetSessionDetails(request, env);
        case '/api/analytics/accounts':
          return await handleGetAccounts(env);
        case '/api/quota/live':
          return await handleGetQuotaLive(env);
        case '/api/pricing':
          return await handleGetPricing(env);
        case '/api/web/info':
          return jsonResponse({
            ok: true,
            data: {
              webUrl: url.origin,
              offlineIndexPath: '',
              offlineFileUrl: '',
              snapshotManifest: null
            }
          });
        default:
          return jsonResponse({ ok: false, error: 'Not found' }, 404);
      }
    }

    return jsonResponse({ ok: false, error: 'Method not allowed' }, 405);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return jsonResponse({ ok: false, error: message }, 500);
  }
}
