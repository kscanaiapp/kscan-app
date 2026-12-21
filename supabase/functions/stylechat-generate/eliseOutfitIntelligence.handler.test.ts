/**
 * Build 42 Advanced Outfit & Commerce Intelligence V1 on the REAL
 * stylechat-generate handler (captured from Deno.serve). Synthetic auth,
 * consent, quota, owned Dressing Room evidence, Gemini (planner + reply) and
 * Serper. No network permission; any unexpected external call is recorded.
 *
 * Proves: reachable through the authenticated entrypoint when its controls are
 * on; absent (byte-identical prompt and response keys) when off; gated by the
 * client capability; one planner call and one provider search at most; no VTO.
 */
import assert from 'node:assert/strict';
import { OC01_ACTOR_ALLOWLIST_ENV, OC01_MASTER_ENV, OC01_PRODUCTS_CONTRACT } from './eliseCommerceTools.ts';
import { ELISE_OUTFIT_INTELLIGENCE_CLIENT_CAPABILITY } from './eliseOutfitIntelligenceTypes.ts';
import { _resetShoppingCache } from '../scan-identify/shoppingProvider.ts';

const ORIGIN = 'https://outfit-fixture.invalid';
const ACTOR = '00000000-0000-4000-8000-0000000000d1';
const SESSION = '11111111-1111-4111-8111-1111111111d1';
const ROOM = '22222222-2222-4222-8222-2222222222d1';
const T = { sanitizeOps: false, sanitizeResources: false };
const OUTFIT_FLAG = 'ELISE_ADVANCED_OUTFIT_INTELLIGENCE_V1_ENABLED';
const ADVICE_ENV = [
  'ELISE_ADVICE_INTENTS_V1_ENABLED',
  'ELISE_CLOSET_RETRIEVAL_V1_ENABLED',
  'ELISE_COMPATIBILITY_SCORING_V1_ENABLED',
  'ELISE_WARDROBE_GAP_V1_ENABLED',
  'ELISE_MULTI_LOOK_V1_ENABLED',
];

type Body = { system_instruction?: { parts?: { text?: string }[] }; contents?: { role: string; parts: { text?: string }[] }[]; generationConfig?: Record<string, unknown> };
const state = {
  planner: [] as Body[],
  replies: [] as Body[],
  serper: 0,
  external: [] as string[],
  vtoCalls: 0,
  logs: [] as string[],
};

function roomItem(id: string, title: string, category: string, color: string, formality: string) {
  return {
    id,
    dressing_room_id: ROOM,
    brand: null,
    category,
    price_amount: null,
    source_type: 'owned_closet',
    snapshot_payload: { metadata: { title, color: [color], formality } },
    created_at: '2026-12-01T00:00:00Z',
  };
}

const ROOM_ITEMS = [
  roomItem('a0000000-0000-4000-8000-0000000000a1', 'Black oversized blazer', 'blazer', 'black', 'smart'),
  roomItem('a0000000-0000-4000-8000-0000000000a2', 'White tee', 'tshirt', 'white', 'casual'),
  roomItem('a0000000-0000-4000-8000-0000000000a3', 'Black leather loafers', 'loafers', 'black', 'smart'),
];

let handler: ((req: Request) => Promise<Response>) | undefined;
const realLog = console.log;

async function boot() {
  if (handler) return handler;
  for (const [k, v] of Object.entries({ SUPABASE_URL: ORIGIN, SUPABASE_ANON_KEY: 'synthetic', SUPABASE_SERVICE_ROLE_KEY: 'synthetic', GEMINI_API_KEY: 'synthetic', SHOPPING_SERPER_API_KEY: 'synthetic', SHOPPING_BRAVE_API_KEY: 'synthetic' })) Deno.env.set(k, v);
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.host === 'generativelanguage.googleapis.com') {
      const body = JSON.parse(String(init?.body ?? '{}')) as Body;
      if (body.generationConfig?.responseSchema) {
        state.planner.push(body);
        return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ action: 'find', item_type: 'pants', subtype: 'trousers', primary_color: 'cream', material: 'wool', max_price_usd: 150 }) }] } }], usageMetadata: { promptTokenCount: 300, candidatesTokenCount: 20 } });
      }
      state.replies.push(body);
      return Response.json({ candidates: [{ content: { parts: [{ text: 'Pair the blazer with your white tee and loafers; tailored trousers would finish it.' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 40 } });
    }
    if (url.host === 'google.serper.dev') {
      state.serper++;
      return Response.json({ shopping: [
        { title: 'Cream wool tailored trousers', link: 'https://www.tailorhouse.shop/p/1', source: 'Tailorhouse', price: '$120.00', currency: 'USD', imageUrl: 'https://cdn.tailorhouse.shop/1.jpg' },
        { title: 'Cream wool wide-leg trousers', link: 'https://www.tailorhouse.shop/p/2', source: 'Tailorhouse', price: '$140.00', currency: 'USD', imageUrl: 'https://cdn.tailorhouse.shop/2.jpg' },
        { title: 'Cream wool pleated trousers', link: 'https://www.tailorhouse.shop/p/3', source: 'Tailorhouse', price: '$240.00', currency: 'USD', imageUrl: 'https://cdn.tailorhouse.shop/3.jpg' },
      ] });
    }
    if (url.pathname.includes('vto')) state.vtoCalls++;
    if (url.origin !== ORIGIN) {
      state.external.push(url.host);
      return Response.json({ error: 'external_call_denied' }, { status: 503 });
    }
    switch (url.pathname) {
      case '/auth/v1/user':
        return Response.json({ id: ACTOR, aud: 'authenticated', role: 'authenticated', is_anonymous: false, app_metadata: { provider: 'email' } });
      case '/rest/v1/profiles':
        return Response.json([{ id: ACTOR, account_status: 'active', account_locked_at: null }]);
      case '/rest/v1/legal_acceptances':
        return Response.json([{ user_id: ACTOR, acceptance_type: 'ai_processing', policy_version: 'v2_google_gemini' }]);
      case '/rest/v1/ai_processing_permissions':
        return Response.json([{ user_id: ACTOR, policy_version: 'v2_google_gemini', granted: true }]);
      case '/rest/v1/style_chat_sessions':
        return Response.json([{ id: SESSION, user_id: ACTOR }]);
      case '/rest/v1/dressing_rooms':
        return Response.json([{ id: ROOM }]);
      case '/rest/v1/dressing_room_items':
        return Response.json(ROOM_ITEMS);
      case '/rest/v1/rpc/elise_commerce_refs_load':
        return Response.json([]);
      case '/rest/v1/rpc/elise_commerce_refs_store':
        return Response.json(2);
    }
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      return Response.json([{ allowed: true, limit_reached: false, messages_used: 1, messages_limit: 20, reset_at: null, retry_after_seconds: 0 }]);
    }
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

function setFlags(outfit: boolean) {
  for (const k of [...ADVICE_ENV, OUTFIT_FLAG, OC01_MASTER_ENV, OC01_ACTOR_ALLOWLIST_ENV]) Deno.env.delete(k);
  for (const k of ADVICE_ENV) Deno.env.set(k, 'true');
  Deno.env.set(OC01_MASTER_ENV, 'true');
  Deno.env.set(OC01_ACTOR_ALLOWLIST_ENV, ACTOR);
  if (outfit) Deno.env.set(OUTFIT_FLAG, 'true');
}

async function send(message: string, capabilities: string[]) {
  const invoke = await boot();
  _resetShoppingCache();
  Object.assign(state, { planner: [], replies: [], serper: 0, external: [], vtoCalls: 0, logs: [] });
  console.log = (...args: unknown[]) => { state.logs.push(args.map(String).join(' ')); };
  try {
    const res = await invoke(new Request(`${ORIGIN}/functions/v1/stylechat-generate`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer synthetic-verified-user',
        apikey: 'synthetic',
        'Content-Type': 'application/json',
        'X-KScan-Client-Capabilities': capabilities.join(', '),
      },
      body: JSON.stringify({ sessionId: SESSION, message, requestId: 'req-outfit-fixed-0001' }),
    }));
    return { status: res.status, json: await res.json(), planner: [...state.planner], replies: [...state.replies], serper: state.serper, external: [...state.external], vtoCalls: state.vtoCalls, logs: [...state.logs] };
  } finally {
    console.log = realLog;
  }
}

const sys = (b: Body) => b.system_instruction?.parts?.[0]?.text ?? '';
const MESSAGE = 'Help me put together an outfit for dinner, and show me trousers to buy under $150';
const BOTH = [OC01_PRODUCTS_CONTRACT, ELISE_OUTFIT_INTELLIGENCE_CLIENT_CAPABILITY];

Deno.test('ENTRYPOINT: flag OFF -> no outfit block, no outfit field, planner input byte-identical', T, async () => {
  setFlags(false);
  const withCap = await send(MESSAGE, BOTH);
  const without = await send(MESSAGE, [OC01_PRODUCTS_CONTRACT]);
  for (const r of [withCap, without]) {
    assert.equal(r.status, 200);
    assert.equal('outfitIntelligence' in r.json, false);
    assert.doesNotMatch(sys(r.replies[0]), /OUTFIT INTELLIGENCE/);
    assert.equal(r.logs.some((l) => l.includes('outfit_intelligence')), false);
  }
  assert.equal(sys(withCap.replies[0]), sys(without.replies[0]), 'capability alone changes nothing');
  assert.equal(sys(withCap.planner[0]), sys(without.planner[0]));
  assert.doesNotMatch(JSON.stringify(withCap.planner[0]), /outfit_context/);
});

Deno.test('ENTRYPOINT: flag ON + capability -> validated outfit payload reachable; costs bounded; no VTO', T, async () => {
  setFlags(true);
  const r = await send(MESSAGE, BOTH);
  assert.equal(r.status, 200);
  assert.ok(r.json.outfitIntelligence, `outfit payload present; logs=${r.logs.filter((l) => l.includes('outfit')).join(' | ')}`);
  const outfit = r.json.outfitIntelligence;
  assert.equal(r.json.outfitIntelligenceContractVersion, 'elise_outfit_intelligence_v1');
  assert.ok(outfit.looks.length >= 1 && outfit.looks.length <= 3);
  assert.equal(outfit.vtoReadiness.autoGenerate, false);
  // Owned components come only from the authorized room evidence.
  for (const look of outfit.looks) {
    for (const c of look.components) {
      if (c.source === 'owned') assert.match(c.candidateId, /^owned_room:a0000000-0000-4000-8000-0000000000a[123]$/);
    }
  }
  assert.match(sys(r.replies[0]), /OUTFIT INTELLIGENCE — GROUNDED/);
  const first = outfit.looks.find((l: { strategy: string }) => l.strategy === 'wardrobe_first');
  assert.ok(
    first.components.some((c: { role: string; candidateId: string }) => c.role === 'outer' && c.candidateId.endsWith('0000000000a1')),
    'the owned blazer is layered into the wardrobe-first look',
  );
  // Exactly one planner call and one provider search, as before.
  assert.equal(r.planner.length, 1);
  assert.ok(r.serper <= 1);
  assert.equal(r.vtoCalls, 0);
  assert.deepEqual(r.external, []);
  // The planner received the bounded outfit hint (item type only).
  assert.deepEqual(JSON.parse(r.planner[0].contents![0].parts[0].text!).outfit_context, { missing_item_type: 'pants' });
  // Commerce cards are untouched and referenced by number only.
  assert.equal(r.json.commerceResults.status, 'ready');
  const elevation = outfit.looks.find((l: { strategy: string }) => l.strategy === 'wardrobe_elevation');
  assert.ok(elevation, 'elevation look present');
  assert.equal(elevation.elevationRole, 'bottom');
  assert.equal(elevation.commerceStatus, 'ready');
  assert.ok(elevation.commerceAlternatives.length >= 1);
  for (const alt of elevation.commerceAlternatives) {
    assert.ok(r.json.commerceResults.products.some((p: { number: number }) => p.number === alt.cardNumber));
    assert.equal(alt.withinBudget, 'yes');
  }
  assert.equal(elevation.additionalPurchaseCost.status, 'known');
  assert.equal(elevation.additionalPurchaseCost.basis, 'listed_merchandise_prices');
  assert.match(sys(r.replies[0]), /Outfit fit \(server-ranked, card numbers only\)/);
  assert.doesNotMatch(JSON.stringify(outfit), /tailorhouse|https?:|\$\d/i, 'no product facts copied into the contract');
  const log = r.logs.find((l) => l.includes('outfit_intelligence'))!;
  assert.match(log, /"validation":"ok"/);
  assert.doesNotMatch(log, /blazer|tee|loafers/i, 'telemetry carries no item text');
});

Deno.test('ENTRYPOINT: flag ON without the client capability -> released clients get no new field', T, async () => {
  setFlags(true);
  const r = await send(MESSAGE, [OC01_PRODUCTS_CONTRACT]);
  assert.equal(r.status, 200);
  assert.equal('outfitIntelligence' in r.json, false);
  assert.equal('outfitIntelligenceContractVersion' in r.json, false);
});

Deno.test('ENTRYPOINT: ordinary styling with flag ON makes no planner or provider call', T, async () => {
  setFlags(true);
  const r = await send('Help me put together an outfit for dinner this weekend', BOTH);
  assert.equal(r.status, 200);
  assert.equal(r.planner.length, 0);
  assert.equal(r.serper, 0);
  assert.equal(r.vtoCalls, 0);
});
