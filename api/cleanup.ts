import { getConfig } from '../lib/config.js';
import { safeEqual } from '../lib/crypto.js';
import { runScheduledDeletions } from '../lib/cleanup.js';

function isAuthorized(request: Request, cronSecret: string): boolean {
  const authHeader = request.headers.get('authorization') ?? '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    if (token && safeEqual(token, cronSecret)) return true;
  }

  const xSecret = request.headers.get('x-cron-secret') ?? '';
  if (xSecret && safeEqual(xSecret, cronSecret)) return true;

  return false;
}

async function handleCleanup(request: Request): Promise<Response> {
  let cfg;
  try {
    cfg = getConfig();
  } catch (err) {
    console.error('Cleanup config error:', err);
    return Response.json({ ok: false, error: 'Server misconfigured' }, { status: 500 });
  }

  if (!isAuthorized(request, cfg.cronSecret)) {
    return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const result = await runScheduledDeletions();
    return Response.json({ ok: true, ...result });
  } catch (err) {
    console.error('Cleanup execution error:', err);
    return Response.json({ ok: false, error: 'Cleanup failed' }, { status: 500 });
  }
}

export async function GET(request: Request): Promise<Response> {
  return handleCleanup(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleCleanup(request);
}
