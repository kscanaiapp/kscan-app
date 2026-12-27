/**
 * VAL-01 -- the shoe lookups must refuse everyone except a signed-in, active
 * K Scan AI customer, and must do so BEFORE the paid RapidAPI request.
 *
 * The gateway's verify_jwt check is not enough: the public app key is itself a
 * valid project JWT, so it passes the gateway. These tests drive the real
 * handlers with a recorded, mocked fetch. No network request is made.
 */
import { assertEquals, assert } from 'jsr:@std/assert@1';
import { handleNikeShoeDetails } from '../../nike-shoe-details/handler.ts';
import { handleKickscrewSneakerDescription } from '../../kickscrew-sneaker-description/handler.ts';

const USER = '11111111-1111-4111-8111-111111111111';
const RESERVATION = '22222222-2222-4222-8222-222222222222';
const PROVIDER_KEY = 'test-provider-key-never-returned';

Deno.env.set('SUPABASE_URL', 'https://stub.invalid');
Deno.env.set('SUPABASE_ANON_KEY', 'public-app-key');
Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'test-service-role');
Deno.env.set('RAPIDAPI_KEY', PROVIDER_KEY);

const FUNCTIONS = [
  {
    name: 'nike-shoe-details',
    handle: handleNikeShoeDetails,
    body: { product_url: 'https://www.nike.com/t/test-shoe' },
    host: 'nike-api.p.rapidapi.com',
  },
  {
    name: 'kickscrew-sneaker-description',
    handle: handleKickscrewSneakerDescription,
    body: { productUrl: 'https://www.kickscrew.com/products/test-sneaker' },
    host: 'kickscrew-sneakers-data.p.rapidapi.com',
  },
];

interface World {
  anonymous?: boolean;
  accountStatus?: string;
  accountLocked?: boolean;
  profileLookupFails?: boolean;
  reservation?: Record<string, unknown> | 'error';
  provider?: () => Response | Promise<Response>;
}

/** Runs one request against a stubbed Supabase and a stubbed provider. */
async function call(
  fn: (typeof FUNCTIONS)[number],
  init: { token?: string | null; body?: unknown; method?: string },
  world: World = {},
) {
  const calls: { url: string; body: string }[] = [];
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Request | URL | string, options?: RequestInit) => {
    const request = new Request(input, options);
    const url = request.url;
    calls.push({ url, body: await request.text() });
    if (url.includes('/auth/v1/user')) {
      const bearer = request.headers.get('Authorization');
      if (bearer !== 'Bearer customer-token') return reply({ message: 'invalid claim: missing sub claim' }, 403);
      return reply({ id: USER, aud: 'authenticated', is_anonymous: world.anonymous === true });
    }
    if (url.includes('/rest/v1/profiles')) {
      if (world.profileLookupFails) return reply({ message: 'down' }, 500);
      return reply([{
        account_status: world.accountStatus ?? 'active',
        account_locked_at: world.accountLocked ? '2026-01-01T00:00:00Z' : null,
      }]);
    }
    if (url.includes('/rpc/reserve_provider_request')) {
      if (world.reservation === 'error') return reply({ message: 'down' }, 500);
      return reply([world.reservation ?? {
        allowed: true, reservation_id: RESERVATION, abuse_state: 'normal', retry_after_seconds: null, reason: null,
      }]);
    }
    if (url.includes('/rpc/settle_provider_request_for_actor')) return reply(true);
    if (url.includes(fn.host)) return world.provider ? await world.provider() : reply({ product: { title: 'Mock shoe' } });
    throw new Error(`unexpected request: ${url}`);
  }) as typeof fetch;
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (init.token !== null) headers.Authorization = `Bearer ${init.token ?? 'customer-token'}`;
    const method = init.method ?? 'POST';
    const response = await fn.handle(new Request(`https://stub.invalid/functions/v1/${fn.name}`, {
      method,
      headers,
      ...(method === 'POST' ? { body: JSON.stringify('body' in init ? init.body : fn.body) } : {}),
    }));
    const text = await response.text();
    return {
      status: response.status,
      text,
      providerCalls: calls.filter((c) => c.url.includes('rapidapi.com')).length,
      settled: calls.filter((c) => c.url.includes('/rpc/settle')).map((c) => JSON.parse(c.body)),
      reserved: calls.filter((c) => c.url.includes('/rpc/reserve')).map((c) => JSON.parse(c.body)),
    };
  } finally {
    globalThis.fetch = realFetch;
  }
}

const opts = { sanitizeResources: false, sanitizeOps: false };

for (const fn of FUNCTIONS) {
  const refused: [string, Parameters<typeof call>[1], World, number][] = [
    ['no Authorization header', { token: null }, {}, 401],
    ['the public app key', { token: 'public-app-key' }, {}, 401],
    ['an invalid or expired token', { token: 'expired-token' }, {}, 401],
    ['an anonymous Supabase identity', {}, { anonymous: true }, 401],
    ['an account being deleted', {}, { accountStatus: 'pending_deletion' }, 403],
    ['a locked account', {}, { accountLocked: true }, 403],
    ['an account whose status cannot be read', {}, { profileLookupFails: true }, 403],
  ];
  for (const [who, init, world, status] of refused) {
    Deno.test({ name: `${fn.name}: refuses ${who} before the paid provider`, ...opts, fn: async () => {
      const result = await call(fn, init, world);
      assertEquals(result.providerCalls, 0);
      assertEquals(result.status, status);
      assertEquals(result.reserved.length, 0);
    } });
  }

  Deno.test({ name: `${fn.name}: an unauthorized caller learns nothing about validation`, ...opts, fn: async () => {
    const result = await call(fn, { token: 'public-app-key', body: {} });
    assertEquals(result.status, 401);
  } });

  Deno.test({ name: `${fn.name}: an active customer gets the unchanged provider payload, one paid request`, ...opts, fn: async () => {
    const result = await call(fn, {});
    assertEquals(result.status, 200);
    assertEquals(JSON.parse(result.text), { product: { title: 'Mock shoe' } });
    assertEquals(result.providerCalls, 1);
    assertEquals(result.reserved[0].p_function_name, fn.name);
    assertEquals(result.settled, [{
      p_user_id: USER, p_reservation_id: RESERVATION, p_function_name: fn.name, p_billable: true,
    }]);
  } });

  Deno.test({ name: `${fn.name}: a bad product address is refused without a reservation or paid request`, ...opts, fn: async () => {
    const result = await call(fn, { body: { product_url: 'https://evil.example/', productUrl: 'https://evil.example/' } });
    assertEquals([result.status, result.providerCalls, result.reserved.length], [400, 0, 0]);
  } });

  const denied: [string, World, number][] = [
    ['over the existing limit', { reservation: { allowed: false, reservation_id: null, abuse_state: 'throttled', retry_after_seconds: 60, reason: 'rolling_limit' } }, 429],
    ['repeating a request already in progress', { reservation: { allowed: true, reservation_id: RESERVATION, abuse_state: 'normal', retry_after_seconds: null, reason: 'duplicate_replay' } }, 429],
    ['when the limit cannot be checked', { reservation: 'error' }, 503],
  ];
  for (const [when, world, status] of denied) {
    Deno.test({ name: `${fn.name}: no paid request ${when}`, ...opts, fn: async () => {
      const result = await call(fn, {}, world);
      assertEquals([result.providerCalls, result.status, result.settled.length], [0, status, 0]);
    } });
  }

  Deno.test({ name: `${fn.name}: a provider failure stays counted and never leaks the key`, ...opts, fn: async () => {
    const result = await call(fn, {}, { provider: () => new Response('upstream says no', { status: 500 }) });
    assertEquals(result.status, 502);
    assertEquals(result.settled[0].p_billable, true);
    assert(!result.text.includes(PROVIDER_KEY) && !result.text.includes('upstream says no'));
  } });

  Deno.test({ name: `${fn.name}: preflight and method handling are unchanged`, ...opts, fn: async () => {
    assertEquals((await call(fn, { method: 'OPTIONS', token: null })).status, 200);
    assertEquals((await call(fn, { method: 'GET', token: null })).status, 405);
  } });
}
