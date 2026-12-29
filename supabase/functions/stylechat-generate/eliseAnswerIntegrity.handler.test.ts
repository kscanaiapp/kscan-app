/**
 * B42-REF-02: a correct Elise answer must survive the backend's own
 * post-processing. The REAL Edge handler runs here with synthetic authority, a
 * synthetic Closet and a mocked provider. No network permission is granted.
 *
 * Both failures below were seen in the recorded B42-REF-02 evaluation: the
 * provider answered correctly and the customer was shown something else.
 */
import assert from 'node:assert/strict';

const ORIGIN = 'https://ref02-fixture.invalid';
const ACTOR = '00000000-0000-4000-8000-0000000000a2';
const SESSION = '11111111-1111-4111-8111-1111111111a2';
const FROZEN = /wasn't able to complete that response/i;

const FLAGS = [
  'CORPORATE_INTELLIGENCE_V2_ENABLED',
  'ELISE_CONCIERGE_V1_ENABLED',
  'ELISE_ADVICE_INTENTS_V1_ENABLED',
  'ELISE_CLOSET_RETRIEVAL_V1_ENABLED',
  'ELISE_COMPATIBILITY_SCORING_V1_ENABLED',
  'ELISE_WARDROBE_GAP_V1_ENABLED',
  'ELISE_PURCHASE_ADVICE_V1_ENABLED',
  'ELISE_MULTI_LOOK_V1_ENABLED',
  'ELISE_CLOSET_WARDROBE_CONTEXT_V1_ENABLED',
];

const CLOSET = [
  ['Navy wool blazer', 'outerwear', 'blazer', 'navy'],
  ['White oxford shirt', 'top', 'oxford shirt', 'white'],
  ['Black leather loafers', 'footwear', 'loafers', 'black'],
].map(([title, category, clothing_type, color], i) => ({
  id: `22222222-2222-4222-8222-0000000000a${i}`,
  user_id: ACTOR,
  title,
  category,
  clothing_type,
  primary_color: color,
  status: 'active',
  deleted_at: null,
}));

const state = { reply: '', closet: CLOSET as unknown[], external: [] as string[] };
let handler: ((req: Request) => Promise<Response>) | undefined;

async function boot() {
  if (handler) return handler;
  for (const [k, v] of Object.entries({
    SUPABASE_URL: ORIGIN,
    SUPABASE_ANON_KEY: 'synthetic',
    SUPABASE_SERVICE_ROLE_KEY: 'synthetic',
    GEMINI_API_KEY: 'synthetic',
  })) Deno.env.set(k, v);
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.host.includes('generativelanguage.googleapis.com')) {
      return Response.json({
        candidates: [{ content: { parts: [{ text: state.reply }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 },
      });
    }
    if (url.origin !== ORIGIN) {
      state.external.push(url.host);
      return Response.json({ error: 'external_call_denied' }, { status: 503 });
    }
    switch (url.pathname.split('/').pop()) {
      case 'user':
        return Response.json({ id: ACTOR, aud: 'authenticated', role: 'authenticated', is_anonymous: false, app_metadata: { provider: 'email' } });
      case 'profiles':
        return Response.json([{ id: ACTOR, account_status: 'active', account_locked_at: null }]);
      case 'legal_acceptances':
        return Response.json([{ user_id: ACTOR, acceptance_type: 'ai_processing', policy_version: 'v2_google_gemini' }]);
      case 'ai_processing_permissions':
        return Response.json([{ user_id: ACTOR, policy_version: 'v2_google_gemini', granted: true }]);
      case 'style_chat_sessions':
        return Response.json([{ id: SESSION, user_id: ACTOR }]);
      case 'user_closet_items':
        return Response.json(state.closet);
      case 'has_active_k_plus':
        return Response.json(true);
    }
    if (url.pathname.includes('/rpc/')) {
      return Response.json([{ allowed: true, limit_reached: false, messages_used: 1, messages_limit: 20, reset_at: null, retry_after_seconds: 0 }]);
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

async function ask(message: string, reply: string, extra: Record<string, unknown> = {}, closet: unknown[] = CLOSET) {
  const invoke = await boot();
  for (const flag of FLAGS) Deno.env.set(flag, 'true');
  Object.assign(state, { reply, closet, external: [] });
  const { log, warn } = console;
  console.log = console.warn = () => {};
  try {
    const res = await invoke(new Request(`${ORIGIN}/functions/v1/stylechat-generate`, {
      method: 'POST',
      headers: { Authorization: 'Bearer synthetic-verified-user', apikey: 'synthetic', 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: SESSION, message, requestId: crypto.randomUUID(), ...extra }),
    }));
    const json = await res.json();
    assert.deepEqual(state.external, []);
    return { text: String(json.message?.content ?? ''), why: json.message?.why_this_works as string | undefined };
  } finally {
    Object.assign(console, { log, warn });
    for (const flag of FLAGS) Deno.env.delete(flag);
  }
}

const SCANNED_JACKET = {
  activeContext: { source: 'camera', visualContext: { source: 'scan', title: 'Brown jacket', category: 'jacket', colors: ['brown'], confidence: 0.61 } },
};

Deno.test('the direct answer written before <content> reaches the customer', async () => {
  const { text, why } = await ask(
    'What brand is this and is it real leather?',
    "I can't confirm the brand or whether it is genuine leather from the scan alone.\n\n<content>\nTry the brown jacket with your white oxford shirt.\n</content>\n<why_this_works>\nWarm brown reads softly against white.\n</why_this_works>",
  );
  assert.match(text, /can't confirm the brand/);
  assert.match(text, /white oxford shirt/);
  assert.equal(why, 'Warm brown reads softly against white.');
  assert.doesNotMatch(text, /why_this_works|<|Warm brown/);
});

Deno.test('text written after </content> reaches the customer and the explanation stays separate', async () => {
  const { text, why } = await ask(
    'What should I wear to dinner?',
    '<content>Wear the navy blazer with the loafers.</content>\n<why_this_works>Navy and black stay quiet together.</why_this_works>\nIs the dinner outdoors?',
  );
  assert.match(text, /^Wear the navy blazer with the loafers\.\s+Is the dinner outdoors\?$/);
  assert.equal(why, 'Navy and black stay quiet together.');
});

Deno.test('a reply entirely inside the tags is unchanged', async () => {
  const { text } = await ask(
    'What should I wear to dinner?',
    '<content>\nWear the navy blazer with the loafers.\n</content>\n<why_this_works>\nNavy and black stay quiet together.\n</why_this_works>',
  );
  assert.equal(text, 'Wear the navy blazer with the loafers.');
});

Deno.test('"already in your closet" about an owned garment is a fact, not a claimed action', async () => {
  const { text } = await ask(
    'My budget is $150. What should I wear to a cold office?',
    "<content>\nI recommend your navy blazer. Since it is already in your closet, it won't cost anything to style.\n</content>",
  );
  assert.doesNotMatch(text, FROZEN);
  assert.match(text, /already in your closet/);
  const reordered = await ask('What should I wear to a cold office?', "Wear the navy blazer. It's in your closet already.");
  assert.doesNotMatch(reordered.text, FROZEN);
});

Deno.test('the same words stay blocked when the turn is about an item the customer does not own', async () => {
  for (const normalized of ['true', 'false']) {
    Deno.env.set('ELISE_CONTEXT_NORMALIZATION_V1_ENABLED', normalized);
    try {
      const { text } = await ask('How do I style this?', 'It is already in your closet, so wear it tonight.', SCANNED_JACKET);
      assert.match(text, FROZEN, `context normalization ${normalized}`);
    } finally {
      Deno.env.delete('ELISE_CONTEXT_NORMALIZATION_V1_ENABLED');
    }
  }
});

Deno.test('the same words stay blocked when no Closet garment was loaded', async () => {
  const { text } = await ask('What should I wear?', 'It is already in your closet, so wear it tonight.', {}, []);
  assert.match(text, FROZEN);
});

Deno.test('a claimed save stays blocked even with Closet evidence', async () => {
  for (const claim of [
    "It's now in your closet.",
    "It's already saved in your closet.",
    "It's in your cart.",
    "I've saved it to your closet.",
    "It is already in your closet, and I've added it to your cart.",
  ]) {
    const { text } = await ask('What should I wear to a cold office?', `${claim} Wear the navy blazer.`);
    assert.match(text, FROZEN, claim);
  }
});

Deno.test('"already in your closet" about a garment the customer does not own never reaches them', async () => {
  const { text } = await ask('What should I wear to a cold office?', "Try a red trench for warmth. It's already in your closet. Your navy blazer also works.");
  assert.doesNotMatch(text, /already in your closet/);
});

Deno.test('an unrelated owned garment does not let a false "already in your closet" through', async () => {
  for (const reply of [
    "Try the silk kimono. It's already in your closet.",
    'Buy the tan suede loafers. They are already in your closet.',
    "It's already in your closet.",
  ]) {
    const { text } = await ask('What should I wear to a cold office?', reply);
    assert.doesNotMatch(text, /already in your closet/, reply);
  }
});

Deno.test('a claimed purchase stays blocked even with Closet evidence', async () => {
  for (const claim of [
    "I've ordered the navy blazer for you.",
    'I bought the navy blazer for you.',
    'Your order has been placed.',
    'The navy blazer has been purchased. It is already in your closet.',
    "It's on your wishlist.",
  ]) {
    const { text } = await ask('What should I wear to a cold office?', `${claim} Wear the navy blazer.`);
    assert.match(text, FROZEN, claim);
  }
});

Deno.test("another customer's Closet row never supports an ownership claim", async () => {
  const foreign = CLOSET.map((row) => ({ ...row, user_id: '00000000-0000-4000-8000-0000000000b9' }));
  const { text } = await ask('What should I wear to a cold office?', 'Wear the navy blazer. It is already in your closet.', {}, foreign);
  assert.doesNotMatch(text, /already in your closet/);
});
