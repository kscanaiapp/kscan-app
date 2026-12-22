/**
 * Build 42 customer experience: one Elise turn on the REAL handler (captured from
 * Deno.serve) with synthetic auth, consent, quota, history and provider. No network.
 *
 * Covers: independent context reads run together; twelve genuine messages of history
 * reach the model in order; taste signals are read for this customer only; the
 * approved fallback model answers when the primary is busy or slow; the thinking
 * level is absent by default.
 */
import assert from 'node:assert/strict';

const ORIGIN = 'https://elise-turn-fixture.invalid';
const ACTOR = '00000000-0000-4000-8000-0000000000f1';
const SESSION = '11111111-1111-4111-8111-1111111111f1';
const T = { sanitizeOps: false, sanitizeResources: false };
const PRIMARY = 'gemini-3.6-flash';
const FALLBACK = 'gemini-3.5-flash-lite';
const READ_DELAY_MS = 120;
const FLAGS = ['ELISE_CLOSET_WARDROBE_CONTEXT_V1_ENABLED', 'ELISE_GENERATION_RETRY_V1_ENABLED', 'STYLECHAT_GEMINI_THINKING_LEVEL',
  'STYLECHAT_GEMINI_MODEL', 'STYLECHAT_GEMINI_FALLBACK_MODEL'];

type Call = { model: string; body: Record<string, any> };
const seen = { reads: [] as URL[], gemini: [] as Call[], active: 0, peak: 0 };
let failModels = new Map<string, number>();
let handler: ((req: Request) => Promise<Response>) | undefined;
const CONTEXT_PATHS = new Set(['user_stylist_preferences', 'style_chat_messages', 'dressing_room_items', 'dressing_room_item_reactions', 'has_active_k_plus']);
// Newest first, as PostgREST returns them: m20 is the latest.
const HISTORY = Array.from({ length: 20 }, (_, i) => ({
  sender: i % 2 === 0 ? 'assistant' : 'user', content: `m${20 - i}`, ui_blocks: null,
}));

async function boot() {
  if (handler) return handler;
  for (const [k, v] of Object.entries({ SUPABASE_URL: ORIGIN, SUPABASE_ANON_KEY: 'synthetic', SUPABASE_SERVICE_ROLE_KEY: 'synthetic', GEMINI_API_KEY: 'synthetic' })) Deno.env.set(k, v);
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.host === 'generativelanguage.googleapis.com') {
      const model = /models\/([^:]+):/.exec(url.pathname)![1];
      seen.gemini.push({ model, body: JSON.parse(String(init?.body)) });
      const status = failModels.get(model);
      if (status) return Response.json({ error: { message: 'synthetic outage' } }, { status });
      return Response.json({ candidates: [{ content: { parts: [{ text: `Wear the navy blazer with cream trousers. Served by ${model}.` }] }, finishReason: 'STOP' }], usageMetadata: { totalTokenCount: 90 } });
    }
    if (url.origin !== ORIGIN) return Response.json({ error: 'external_call_denied' }, { status: 503 });
    const name = url.pathname.split('/').pop()!;
    if (CONTEXT_PATHS.has(name) && (init?.method ?? 'GET') !== 'PATCH' && !(name === 'style_chat_messages' && init?.method === 'POST')) {
      seen.reads.push(url);
      seen.active += 1;
      seen.peak = Math.max(seen.peak, seen.active);
      await new Promise((r) => setTimeout(r, READ_DELAY_MS));
      seen.active -= 1;
    }
    switch (name) {
      case 'user': return Response.json({ id: ACTOR, aud: 'authenticated', role: 'authenticated', is_anonymous: false, app_metadata: { provider: 'email' } });
      case 'profiles': return Response.json([{ id: ACTOR, account_status: 'active', account_locked_at: null }]);
      case 'legal_acceptances': return Response.json([{ user_id: ACTOR, acceptance_type: 'ai_processing', policy_version: 'v2_google_gemini' }]);
      case 'ai_processing_permissions': return Response.json([{ user_id: ACTOR, policy_version: 'v2_google_gemini', granted: true }]);
      case 'style_chat_sessions': return Response.json([{ id: SESSION, user_id: ACTOR }]);
      case 'style_chat_messages': return Response.json(HISTORY.slice(0, Number(url.searchParams.get('limit') ?? 20)));
      case 'has_active_k_plus': return Response.json(false);
      case 'dressing_room_items': return Response.json([{ brand: 'Acme', category: 'blazer', price_amount: null, source_type: 'x', snapshot_payload: null }]);
    }
    if (url.pathname.includes('/rpc/')) return Response.json([{ allowed: true, limit_reached: false, messages_used: 1, messages_limit: 20, reset_at: null, retry_after_seconds: 0 }]);
    return Response.json([]);
  };
  Object.defineProperty(Deno, 'serve', {
    configurable: true,
    value: (a: unknown, b: unknown) => {
      handler = (typeof a === 'function' ? a : b) as typeof handler;
      return { finished: Promise.resolve(), shutdown: async () => {} };
    },
  });
  await import('./index.ts');
  return handler!;
}

async function turn(env: Record<string, string> = {}, fail: [string, number][] = []) {
  const invoke = await boot();
  FLAGS.forEach((k) => Deno.env.delete(k));
  for (const [k, v] of Object.entries(env)) Deno.env.set(k, v);
  Object.assign(seen, { reads: [], gemini: [], active: 0, peak: 0 });
  failModels = new Map(fail);
  const real = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = () => {};
  try {
    const res = await invoke(new Request(`${ORIGIN}/functions/v1/stylechat-generate`, {
      method: 'POST',
      headers: { Authorization: 'Bearer synthetic-verified-user', apikey: 'synthetic', 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: SESSION, message: 'What should I wear to dinner on Friday?', requestId: crypto.randomUUID() }),
    }));
    return { status: res.status, json: await res.json() as Record<string, any> };
  } finally {
    Object.assign(console, real);
  }
}

Deno.test('independent context reads run together instead of one after another', T, async () => {
  const r = await turn({ ELISE_CLOSET_WARDROBE_CONTEXT_V1_ENABLED: 'true' });
  assert.equal(r.json.status, 'success', JSON.stringify(r.json));
  assert.ok(seen.peak >= 5, `peak concurrent reads ${seen.peak}`);
});

Deno.test('twelve genuine messages reach the model, oldest first', T, async () => {
  await turn();
  const text = seen.gemini[0].body.contents.map((c: any) => c.parts[0].text).join('\n');
  const order = [...text.matchAll(/^m(\d+)$/gm)].map((m) => Number(m[1]));
  assert.deepEqual(order, [9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
});

Deno.test('taste signals are read for this customer only, newest first', T, async () => {
  await turn();
  const find = (name: string) => seen.reads.find((u) => u.pathname.endsWith(`/${name}`))!.searchParams;
  const items = find('dressing_room_items');
  assert.equal(items.get('dressing_rooms.user_id'), `eq.${ACTOR}`);
  assert.match(items.get('select')!, /dressing_rooms!inner\(user_id\)/);
  assert.equal(items.get('order'), 'created_at.desc');
  assert.equal(find('dressing_room_item_reactions').get('user_id'), `eq.${ACTOR}`);
});

Deno.test('with the retry flag on, a busy primary is answered by the approved fallback with the same request', T, async () => {
  const r = await turn({ ELISE_GENERATION_RETRY_V1_ENABLED: 'true' }, [[PRIMARY, 503]]);
  assert.deepEqual(seen.gemini.map((c) => c.model), [PRIMARY, FALLBACK]);
  assert.deepEqual(seen.gemini[1].body, seen.gemini[0].body, 'same brief, context and settings');
  assert.equal(r.json.status, 'success');
  assert.equal(r.json.message.model, FALLBACK, 'the reply names the model that served it');
  assert.match(r.json.message.content, /navy blazer/);
});

Deno.test('the fallback is bounded: one attempt, never on a permanent error, never with the flag off', T, async () => {
  const both = await turn({ ELISE_GENERATION_RETRY_V1_ENABLED: 'true' }, [[PRIMARY, 503], [FALLBACK, 503]]);
  assert.equal(seen.gemini.length, 2);
  assert.equal(both.json.status, 'error');
  await turn({ ELISE_GENERATION_RETRY_V1_ENABLED: 'true' }, [[PRIMARY, 403]]);
  assert.equal(seen.gemini.length, 1);
  await turn({}, [[PRIMARY, 503]]);
  assert.equal(seen.gemini.length, 1);
});

Deno.test('thinking level: absent by default, sent only to the primary when configured', T, async () => {
  await turn();
  assert.equal('thinkingConfig' in seen.gemini[0].body.generationConfig, false);
  await turn({ STYLECHAT_GEMINI_THINKING_LEVEL: 'low', ELISE_GENERATION_RETRY_V1_ENABLED: 'true' }, [[PRIMARY, 503]]);
  assert.deepEqual(seen.gemini[0].body.generationConfig.thinkingConfig, { thinkingLevel: 'low' });
  assert.equal('thinkingConfig' in seen.gemini[1].body.generationConfig, false);
});
