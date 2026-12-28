/**
 * DEL-DRY-01 -- a deletion dry run must be read-only and must stay a dry run.
 *
 *  1. It must not write anything: the media sweep used to call the claim RPC,
 *     which updates last_swept_at and sweep_attempts, even in a dry run.
 *  2. A caller that asks for a dry run must get one, whatever the database
 *     flags say. A request can only force safety; it can never ask for live.
 *
 * Drives the real worker against a fake backend. No network, no real data.
 */
import { assertEquals } from 'jsr:@std/assert@1';

const URL_BASE = 'https://stub.invalid';
const SECRET = 'fixture-worker-secret';
const USER = '33333333-3333-4333-8333-333333333333';
const GONE = '44444444-4444-4444-8444-444444444444';
const REQUEST = '55555555-5555-4555-8555-555555555555';

/** POST requests that only read: one SELECT-only RPC and Storage listing. */
const READ_ONLY_POSTS = [/^\/rest\/v1\/rpc\/list_deletion_purge_candidates$/, /^\/storage\/v1\/object\/list\//];

type Flags = { enabled: boolean; dryRun: boolean };

async function run(flags: Flags, requestBody: string) {
  const env: Record<string, string> = {
    SUPABASE_URL: URL_BASE,
    SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-role',
    ACCOUNT_DELETION_WORKER_SECRET: SECRET,
  };
  for (const [k, v] of Object.entries(env)) Deno.env.set(k, v);
  Deno.env.delete('DELETION_WORKER_DRY_RUN');

  const writes: string[] = [];
  const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(body === null ? null : JSON.stringify(body), {
      status, headers: { 'Content-Type': 'application/json', ...headers },
    });
  const request = {
    id: REQUEST, subject_ref: 'fixture', user_id: USER, status: 'deactivated',
    grace_period_ends_at: '2026-01-01T00:00:00Z', attempt_count: 0,
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Request | URL | string, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.origin !== URL_BASE) throw new Error(`unexpected host ${url.host}`);
    const isRead = req.method === 'GET' || req.method === 'HEAD' ||
      (req.method === 'POST' && READ_ONLY_POSTS.some((p) => p.test(url.pathname)));
    if (!isRead) writes.push(`${req.method} ${url.pathname}`);
    if (url.pathname === '/rest/v1/app_config') {
      const on = url.searchParams.get('key') === 'eq.account_deletion_worker_enabled' ? flags.enabled : flags.dryRun;
      return reply([{ value: { enabled: on } }]);
    }
    if (url.pathname.endsWith('/rpc/list_deletion_purge_candidates')) return reply([request]);
    if (url.pathname.endsWith('/rpc/claim_retained_owner_media_for_sweep') ||
        url.pathname === '/rest/v1/deleted_owner_retained_media') {
      return reply([{ storage_bucket: 'style-library-images', storage_prefix: `${GONE}/scans` }]);
    }
    if (url.pathname === '/rest/v1/deletion_requests') return reply([request]);
    if (url.pathname.startsWith('/storage/v1/object/list/')) return reply([{ name: 'photo.jpg' }]);
    if (req.method === 'HEAD') return reply(null, 200, { 'content-range': '*/2' });
    return reply([]);
  }) as typeof fetch;
  try {
    const handler = await loadHandler();
    const response = await handler(new Request(`${URL_BASE}/functions/v1/process-account-deletions`, {
      method: 'POST',
      headers: { 'x-deletion-worker-secret': SECRET, 'Content-Type': 'application/json' },
      body: requestBody,
    }));
    return { status: response.status, body: await response.json(), writes };
  } finally {
    globalThis.fetch = realFetch;
  }
}

type Handler = (req: Request) => Response | Promise<Response>;
let cached: Handler | null = null;
async function loadHandler(): Promise<Handler> {
  if (cached) return cached;
  const original = Object.getOwnPropertyDescriptor(Deno, 'serve')!;
  Object.defineProperty(Deno, 'serve', {
    configurable: true, writable: true,
    value: (h: Handler) => { cached = h; return { finished: Promise.resolve(), shutdown: () => Promise.resolve() }; },
  });
  try {
    await import('./index.ts');
  } finally {
    Object.defineProperty(Deno, 'serve', original);
  }
  return cached!;
}

const opts = { sanitizeResources: false, sanitizeOps: false };

Deno.test({ name: 'DEL-DRY-01: a dry run writes nothing, and still reports what it would remove', ...opts, fn: async () => {
  const result = await run({ enabled: false, dryRun: true }, '{}');
  assertEquals(result.status, 200);
  assertEquals(result.body.mode, 'dry_run');
  assertEquals(result.writes, []);
  assertEquals(result.body.summary.eligibleCount, 1);
  assertEquals(result.body.orphanSweepPlan.claimed, 1);
  assertEquals(result.body.orphanSweepPlan.removed, 1);
} });

Deno.test({ name: 'DEL-DRY-01: a requested dry run stays a dry run when the flags allow live deletion', ...opts, fn: async () => {
  const result = await run({ enabled: true, dryRun: false }, '{"dry_run":true}');
  assertEquals(result.body.mode, 'dry_run');
  assertEquals(result.writes, []);
} });

for (const body of ['{"dry_run":false}', '{"mode":"live"}', '']) {
  Deno.test({ name: `DEL-DRY-01: a request can never ask for live deletion (${body || 'empty body'})`, ...opts, fn: async () => {
    const result = await run({ enabled: false, dryRun: true }, body);
    assertEquals(result.body.mode, 'dry_run');
    assertEquals(result.writes, []);
  } });
}

Deno.test({ name: 'DEL-DRY-01: an unreadable request body falls back to a dry run', ...opts, fn: async () => {
  const result = await run({ enabled: true, dryRun: false }, '{not json');
  assertEquals(result.body.mode, 'dry_run');
  assertEquals(result.writes, []);
} });

Deno.test({ name: 'DEL-DRY-01: live mode is unchanged when the flags allow it and no dry run was asked for', ...opts, fn: async () => {
  const result = await run({ enabled: true, dryRun: false }, '{}');
  assertEquals(result.body.mode, 'live');
} });
