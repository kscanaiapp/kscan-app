/**
 * B42-REF-02: a photo scan must not fail outright because one provider answer
 * was cut short or late. The REAL Edge handler runs here against a mocked
 * provider and synthetic authority. No network permission is granted.
 *
 * Recorded failure: a four-garment photo used 1,964 of its 2,048 output tokens
 * on reasoning, the JSON was cut off, and the customer got no result at all.
 */
import assert from 'node:assert/strict';

const ORIGIN = 'https://ref02-scan-fixture.invalid';
const ACTOR = '00000000-0000-4000-8000-0000000000b2';
const IMAGE = `/9j/${'A'.repeat(4000)}`;

type Reply = { text?: string; finishReason?: string; status?: number; hangs?: boolean; blockReason?: string };
const sent: { model: string; maxOutputTokens: number }[] = [];
let replies: Reply[] = [];
let handler: ((req: Request) => Promise<Response>) | undefined;

const GARMENT = (category: string, subtype: string, x: number) => ({
  label: `black ${subtype}`,
  category,
  subtype,
  item_type: subtype,
  confidenceScore: 0.93,
  visual_observation: `A black ${subtype}.`,
  primary_color: 'black',
  bounds: { x, y: 0.1, width: 0.4, height: 0.4 },
});
const COMPLETE = JSON.stringify({
  status: 'completed',
  detectedGarments: [GARMENT('jacket', 'leather jacket', 0.05), GARMENT('pants', 'straight-leg jeans', 0.55)],
});

async function boot() {
  if (handler) return handler;
  for (const [k, v] of Object.entries({
    SUPABASE_URL: ORIGIN, SUPABASE_ANON_KEY: 'synthetic', SUPABASE_SERVICE_ROLE_KEY: 'synthetic', GEMINI_API_KEY: 'synthetic',
    SCAN_GEMINI_TIMEOUT_MS: '2000', SCAN_MULTI_ITEM_ENABLED: 'true',
  })) Deno.env.set(k, v);
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.host === 'generativelanguage.googleapis.com') {
      const reply = replies.shift() ?? { text: COMPLETE };
      sent.push({
        model: url.pathname.match(/models\/([^:]+)/)![1],
        maxOutputTokens: JSON.parse(String(init?.body)).generationConfig.maxOutputTokens,
      });
      if (reply.hangs) {
        return await new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        });
      }
      if (reply.status) return Response.json({ error: { code: reply.status, status: 'INVALID_ARGUMENT' } }, { status: reply.status });
      return Response.json(reply.blockReason
        ? { promptFeedback: { blockReason: reply.blockReason } }
        : { candidates: [{ content: { parts: [{ text: reply.text ?? '' }] }, finishReason: reply.finishReason ?? 'STOP' }] });
    }
    if (url.origin !== ORIGIN) return Response.json({ error: 'external_call_denied' }, { status: 503 });
    switch (url.pathname.split('/').pop()) {
      case 'user':
        return Response.json({ id: ACTOR, aud: 'authenticated', role: 'authenticated', is_anonymous: false, app_metadata: { provider: 'email' } });
      case 'profiles':
        return Response.json([{ id: ACTOR, account_status: 'active', account_locked_at: null }]);
      case 'legal_acceptances':
        return Response.json([{ user_id: ACTOR, acceptance_type: 'ai_processing', policy_version: 'v2_google_gemini' }]);
      case 'ai_processing_permissions':
        return Response.json([{ user_id: ACTOR, policy_version: 'v2_google_gemini', granted: true }]);
    }
    if (url.pathname.includes('/rpc/')) {
      return Response.json([{ allowed: true, limit_reached: false, used: 1, remaining: 20, reset_at: null, retry_after_seconds: 0 }]);
    }
    return Response.json([]);
  }) as typeof fetch;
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

async function scan(queue: Reply[], body: Record<string, unknown> = {}) {
  const invoke = await boot();
  replies = [...queue];
  sent.length = 0;
  const { log, warn, info } = console;
  console.log = console.warn = console.info = () => {};
  try {
    const res = await invoke(new Request(`${ORIGIN}/functions/v1/scan-identify`, {
      method: 'POST',
      headers: { Authorization: 'Bearer synthetic-verified-user', apikey: 'synthetic', 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageBase64: IMAGE, mode: 'image', source: 'gallery', multiItemDetection: true, requestMode: 'multi_item_detection', ...body }),
    }));
    return await res.json();
  } finally {
    Object.assign(console, { log, warn, info });
  }
}
const models = () => sent.map((call) => call.model);
const PRIMARY = 'gemini-3.6-flash';
const FALLBACK = 'gemini-3.5-flash-lite';
const TRUNCATED: Reply = { text: '{"status":"completed","detectedGarments":[{"candidateId":"g1","label":"lea', finishReason: 'MAX_TOKENS' };

Deno.test({ name: 'a photo scan has room for its reasoning and its answer', sanitizeOps: false, sanitizeResources: false, fn: async () => {
  const body = await scan([{ text: COMPLETE }]);
  assert.equal(body.status, 'completed');
  assert.deepEqual(models(), [PRIMARY]);
  assert.equal(sent[0].maxOutputTokens, 4096);
} });

Deno.test({ name: 'a truncated answer is recovered once through the approved fallback', sanitizeOps: false, sanitizeResources: false, fn: async () => {
  const body = await scan([TRUNCATED, { text: COMPLETE }]);
  assert.equal(body.status, 'completed');
  assert.equal(body.detectedGarments.length, 2);
  assert.deepEqual(models(), [PRIMARY, FALLBACK]);
} });

Deno.test({ name: 'a timed-out answer is recovered once with its own time budget', sanitizeOps: false, sanitizeResources: false, fn: async () => {
  const body = await scan([{ hangs: true }, { text: COMPLETE }]);
  assert.equal(body.status, 'completed');
  assert.deepEqual(models(), [PRIMARY, FALLBACK]);
} });

Deno.test({ name: 'an answer the provider emptied as a recitation is recovered once', sanitizeOps: false, sanitizeResources: false, fn: async () => {
  const body = await scan([{ text: '', finishReason: 'RECITATION' }, { text: COMPLETE }]);
  assert.equal(body.status, 'completed');
  assert.deepEqual(models(), [PRIMARY, FALLBACK]);
} });

Deno.test({ name: 'an answer stopped for safety is final', sanitizeOps: false, sanitizeResources: false, fn: async () => {
  for (const finishReason of ['SAFETY', 'PROHIBITED_CONTENT']) {
    const body = await scan([{ text: '', finishReason }, { text: COMPLETE }]);
    assert.equal(body.status, 'failed');
    assert.deepEqual(models(), [PRIMARY]);
  }
} });

Deno.test({ name: 'recovery never makes a third call', sanitizeOps: false, sanitizeResources: false, fn: async () => {
  const body = await scan([TRUNCATED, TRUNCATED, { text: COMPLETE }]);
  assert.equal(body.status, 'failed');
  assert.deepEqual(models(), [PRIMARY, FALLBACK]);
} });

Deno.test({ name: 'permanent failures are not sent to a second provider call', sanitizeOps: false, sanitizeResources: false, fn: async () => {
  for (const reply of [{ status: 400 }, { blockReason: 'SAFETY' }, { text: 'not json' }, { text: '' }]) {
    const body = await scan([reply, { text: COMPLETE }]);
    assert.equal(body.status, 'failed', JSON.stringify(reply));
    assert.deepEqual(models(), [PRIMARY], JSON.stringify(reply));
  }
} });

Deno.test({ name: 'a cut-short answer that still parses is used as it is', sanitizeOps: false, sanitizeResources: false, fn: async () => {
  const body = await scan([{ text: COMPLETE, finishReason: 'MAX_TOKENS' }]);
  assert.equal(body.status, 'completed');
  assert.deepEqual(models(), [PRIMARY]);
} });

Deno.test({ name: 'text search keeps its own model, token limit and single time budget', sanitizeOps: false, sanitizeResources: false, fn: async () => {
  await scan([{ hangs: true }, { text: COMPLETE }], {
    imageBase64: undefined, mode: 'text', source: 'text', textQuery: 'black leather jacket', multiItemDetection: undefined, requestMode: undefined,
  });
  assert.deepEqual(models(), [FALLBACK]);
  assert.equal(sent[0].maxOutputTokens, 2048);
} });

/** Runs `work` with the clock 40 times faster, so real limits can be tested at their real values. */
async function onFastClock<T>(work: () => Promise<T>): Promise<{ result: T; elapsedMs: number }> {
  const { setTimeout: realSetTimeout } = globalThis;
  const realNow = Date.now;
  const start = realNow();
  Date.now = () => start + (realNow() - start) * 40;
  globalThis.setTimeout = ((fn: () => void, ms = 0) => realSetTimeout(fn, ms / 40)) as typeof setTimeout;
  try {
    const result = await work();
    return { result, elapsedMs: Date.now() - start };
  } finally {
    globalThis.setTimeout = realSetTimeout;
    Date.now = realNow;
  }
}

Deno.test({ name: 'both attempts together end before the app stops waiting at 20 seconds', sanitizeOps: false, sanitizeResources: false, fn: async () => {
  await boot();
  const configured = Deno.env.get('SCAN_GEMINI_TIMEOUT_MS')!;
  try {
    for (const timeout of ['14000', '20000']) {
      Deno.env.set('SCAN_GEMINI_TIMEOUT_MS', timeout);
      const { result, elapsedMs } = await onFastClock(() => scan([{ hangs: true }, { hangs: true }, { text: COMPLETE }]));
      assert.equal(result.status, 'failed');
      assert.deepEqual(models(), [PRIMARY, FALLBACK]);
      assert.ok(elapsedMs < 19_000, `${timeout}: answered after ${Math.round(elapsedMs)} ms`);
      const recovered = await onFastClock(() => scan([{ hangs: true }, { text: COMPLETE }]));
      assert.equal(recovered.result.status, 'completed', `${timeout}: recovery must still work`);
    }
  } finally {
    Deno.env.set('SCAN_GEMINI_TIMEOUT_MS', configured);
  }
} });
