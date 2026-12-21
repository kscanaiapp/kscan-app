/**
 * Build 42 Elise outfit-offer projection (`outfitReviewOptions`) and its VTO
 * eligibility contract, on the REAL stylechat-generate handler (captured from
 * Deno.serve). Synthetic auth, consent, quota, K+, Closet, Dressing Room,
 * enhanced-VTO config row, Gemini (planner + reply) and Serper. No network
 * permission; every REST/RPC path and external host is recorded.
 *
 * Proves an offer is only a REFERENCE the client may submit for review:
 *   - the three strategies are produced, and only owned `closet:<uuid>` pieces
 *     in a renderable slot, plus this turn's numbered, image-bearing,
 *     slot-matching commerce cards, become offer pieces;
 *   - context roles (outer layer, shoes) stay context-only; Dressing Room
 *     (`owned_room:`) pieces, foreign rows and non-K+ Closets never become
 *     pieces; a card from another turn or an unusable card is never offered;
 *   - any missing control (flag, client capability, enhanced-VTO row, outfit
 *     control, model fallback) removes the offers, failing closed;
 *   - preparing offers resolves no media, reserves nothing, settles nothing,
 *     calls no VTO function and makes no paid call beyond the turn's own
 *     single planner, single reply and single commerce search.
 */
import assert from 'node:assert/strict';
import { OC01_ACTOR_ALLOWLIST_ENV, OC01_MASTER_ENV, OC01_PRODUCTS_CONTRACT } from './eliseCommerceTools.ts';
import { ELISE_OUTFIT_INTELLIGENCE_CLIENT_CAPABILITY } from './eliseOutfitIntelligenceTypes.ts';
import { _resetShoppingCache } from '../scan-identify/shoppingProvider.ts';

const ORIGIN = 'https://outfit-offers-fixture.invalid';
const ACTOR = '00000000-0000-4000-8000-0000000000e1';
const OTHER = '00000000-0000-4000-8000-0000000000e2';
const SESSION = '11111111-1111-4111-8111-1111111111e1';
const ROOM = '22222222-2222-4222-8222-2222222222e1';
const T = { sanitizeOps: false, sanitizeResources: false };
const REVIEW_CAPABILITY = 'vto-review-v1';
const FULL = [OC01_PRODUCTS_CONTRACT, ELISE_OUTFIT_INTELLIGENCE_CLIENT_CAPABILITY, REVIEW_CAPABILITY];
const MESSAGE = 'Help me put together an outfit for dinner, and show me trousers to buy under $150';
const ENV_FLAGS = [
  'ELISE_ADVICE_INTENTS_V1_ENABLED',
  'ELISE_CLOSET_RETRIEVAL_V1_ENABLED',
  'ELISE_COMPATIBILITY_SCORING_V1_ENABLED',
  'ELISE_WARDROBE_GAP_V1_ENABLED',
  'ELISE_MULTI_LOOK_V1_ENABLED',
  'ELISE_CLOSET_WARDROBE_CONTEXT_V1_ENABLED',
  'ELISE_ADVANCED_OUTFIT_INTELLIGENCE_V1_ENABLED',
  OC01_MASTER_ENV,
];

const BLAZER = 'c0000000-0000-4000-8000-0000000000e1';
const TEE = 'c0000000-0000-4000-8000-0000000000e2';
const LOAFERS = 'c0000000-0000-4000-8000-0000000000e3';
const closetRow = (id: string, title: string, category: string, type: string, color: string, material: string, owner = ACTOR) => ({
  id, user_id: owner, title, category, clothing_type: type, subtype: null, brand: null,
  primary_color: color, secondary_colors: [], material, updated_at: '2026-12-01T00:00:00Z',
});
const CLOSET = [
  closetRow(BLAZER, 'Black oversized blazer', 'Outerwear', 'blazer', 'black', 'wool'),
  closetRow(TEE, 'White tee', 'Tops', 'tshirt', 'white', 'cotton'),
  closetRow(LOAFERS, 'Black leather loafers', 'Shoes', 'loafers', 'black', 'leather'),
];
const roomRow = (id: string, title: string, category: string, color: string) => ({
  id, dressing_room_id: ROOM, brand: null, category, price_amount: null, source_type: 'owned_closet',
  snapshot_payload: { metadata: { title, color: [color], formality: 'smart' } }, created_at: '2026-12-01T00:00:00Z',
});
const ROOM_TEE = 'a0000000-0000-4000-8000-0000000000e2';
const ROOM_ITEMS = [
  roomRow('a0000000-0000-4000-8000-0000000000e1', 'Black oversized blazer', 'blazer', 'black'),
  roomRow(ROOM_TEE, 'White tee', 'tshirt', 'white'),
  roomRow('a0000000-0000-4000-8000-0000000000e3', 'Black leather loafers', 'loafers', 'black'),
];
const card = (n: number, title: string, price: string, image: string | null) => ({
  title, link: `https://www.tailorhouse.shop/p/${n}`, source: 'Tailorhouse', price, currency: 'USD',
  ...(image ? { imageUrl: image } : {}),
});
const TROUSERS = [
  card(1, 'Cream wool tailored trousers', '$120.00', 'https://cdn.tailorhouse.shop/1.jpg'),
  card(2, 'Cream wool wide-leg trousers', '$140.00', 'https://cdn.tailorhouse.shop/2.jpg'),
];
const VTO_ROW = { enabled: true, integratedIntelligenceV1: true, provider: 'mock', outfit: { enabled: true } };

type Body = { generationConfig?: Record<string, unknown> };
type World = {
  authenticated: boolean;
  kPlus: boolean;
  closet: Record<string, unknown>[];
  rooms: Record<string, unknown>[];
  vtoConfig: Record<string, unknown> | null | 'error';
  serper: Record<string, unknown>[] | 'error';
  replyFails: boolean;
};
const world = (over: Partial<World> = {}): World => ({
  authenticated: true, kPlus: true, closet: CLOSET, rooms: [], vtoConfig: VTO_ROW, serper: TROUSERS, replyFails: false, ...over,
});
const calls = { paths: [] as string[], external: [] as string[], planner: 0, reply: 0, serper: 0, brave: 0 };
let current = world();
let handler: ((req: Request) => Promise<Response>) | undefined;
const realLog = console.log;
const realWarn = console.warn;

async function boot() {
  if (handler) return handler;
  for (const [k, v] of Object.entries({ SUPABASE_URL: ORIGIN, SUPABASE_ANON_KEY: 'synthetic', SUPABASE_SERVICE_ROLE_KEY: 'synthetic', GEMINI_API_KEY: 'synthetic', SHOPPING_SERPER_API_KEY: 'synthetic', SHOPPING_BRAVE_API_KEY: 'synthetic' })) Deno.env.set(k, v);
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.host === 'generativelanguage.googleapis.com') {
      const body = JSON.parse(String(init?.body ?? '{}')) as Body;
      if (body.generationConfig?.responseSchema) {
        calls.planner++;
        return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ action: 'find', item_type: 'pants', subtype: 'trousers', primary_color: 'cream', material: 'wool', max_price_usd: 150 }) }] } }], usageMetadata: { promptTokenCount: 300, candidatesTokenCount: 20 } });
      }
      calls.reply++;
      if (current.replyFails) return Response.json({ error: { message: 'synthetic outage' } }, { status: 503 });
      return Response.json({ candidates: [{ content: { parts: [{ text: 'Pair the blazer with your white tee and loafers; tailored trousers would finish it.' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 40 } });
    }
    if (url.host === 'google.serper.dev') {
      calls.serper++;
      if (current.serper === 'error') return Response.json({ message: 'synthetic outage' }, { status: 503 });
      return Response.json({ shopping: current.serper });
    }
    if (url.host === 'api.search.brave.com') {
      // The existing commerce failover when the primary search fails.
      calls.brave++;
      return Response.json({ message: 'synthetic outage' }, { status: 503 });
    }
    if (url.origin !== ORIGIN) {
      calls.external.push(url.host);
      return Response.json({ error: 'external_call_denied' }, { status: 503 });
    }
    calls.paths.push(url.pathname);
    switch (url.pathname) {
      case '/auth/v1/user':
        return current.authenticated
          ? Response.json({ id: ACTOR, aud: 'authenticated', role: 'authenticated', is_anonymous: false, app_metadata: { provider: 'email' } })
          : Response.json({ msg: 'invalid JWT' }, { status: 401 });
      case '/rest/v1/profiles':
        return Response.json([{ id: ACTOR, account_status: 'active', account_locked_at: null }]);
      case '/rest/v1/legal_acceptances':
        return Response.json([{ user_id: ACTOR, acceptance_type: 'ai_processing', policy_version: 'v2_google_gemini' }]);
      case '/rest/v1/ai_processing_permissions':
        return Response.json([{ user_id: ACTOR, policy_version: 'v2_google_gemini', granted: true }]);
      case '/rest/v1/style_chat_sessions':
        return Response.json([{ id: SESSION, user_id: ACTOR }]);
      case '/rest/v1/rpc/has_active_k_plus':
        return Response.json(current.kPlus);
      case '/rest/v1/user_closet_items':
        return Response.json(current.closet);
      case '/rest/v1/dressing_rooms':
        return Response.json(current.rooms.length ? [{ id: ROOM }] : []);
      case '/rest/v1/dressing_room_items':
        return Response.json(current.rooms);
      case '/rest/v1/app_config':
        if (current.vtoConfig === 'error') return Response.json({ message: 'synthetic outage' }, { status: 500 });
        return Response.json(current.vtoConfig ? [{ value: current.vtoConfig }] : []);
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

type Option = { lookId: string; card: number | null; contextOnly: number[]; pieces: Record<string, unknown>[] };
type Look = { lookId: string; strategy: string; components: Record<string, unknown>[]; commerceAlternatives: { cardNumber: number }[] };
type Sent = {
  status: number;
  json: Record<string, any>;
  options: Option[] | undefined;
  looks: Look[];
  paths: string[];
  external: string[];
  planner: number;
  reply: number;
  serper: number;
  brave: number;
};

async function send(over: Partial<World> = {}, opts: { capabilities?: string[]; outfitFlag?: boolean } = {}): Promise<Sent> {
  const invoke = await boot();
  current = world(over);
  for (const k of [...ENV_FLAGS, OC01_ACTOR_ALLOWLIST_ENV]) Deno.env.delete(k);
  for (const k of ENV_FLAGS) Deno.env.set(k, 'true');
  if (opts.outfitFlag === false) Deno.env.delete('ELISE_ADVANCED_OUTFIT_INTELLIGENCE_V1_ENABLED');
  Deno.env.set(OC01_ACTOR_ALLOWLIST_ENV, ACTOR);
  _resetShoppingCache();
  Object.assign(calls, { paths: [], external: [], planner: 0, reply: 0, serper: 0, brave: 0 });
  console.log = () => {};
  console.warn = () => {};
  try {
    const res = await invoke(new Request(`${ORIGIN}/functions/v1/stylechat-generate`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer synthetic-verified-user',
        apikey: 'synthetic',
        'Content-Type': 'application/json',
        'X-KScan-Client-Capabilities': (opts.capabilities ?? FULL).join(', '),
      },
      body: JSON.stringify({ sessionId: SESSION, message: MESSAGE, requestId: 'req-outfit-offers-0001' }),
    }));
    const json = await res.json() as Record<string, any>;
    return {
      status: res.status,
      json,
      options: json.outfitReviewOptions,
      looks: (json.outfitIntelligence?.looks ?? []) as Look[],
      paths: [...calls.paths],
      external: [...calls.external],
      planner: calls.planner,
      reply: calls.reply,
      serper: calls.serper,
      brave: calls.brave,
    };
  } finally {
    console.log = realLog;
    console.warn = realWarn;
  }
}

const pieceIds = (options: Option[] | undefined) =>
  (options ?? []).flatMap((o) => o.pieces.map((p) => p.candidateId)).filter((id): id is string => typeof id === 'string');
const allComponentIds = (looks: Look[]) =>
  looks.flatMap((l) => l.components.map((c) => c.candidateId)).filter((id): id is string => typeof id === 'string');

/** Offer preparation never reaches the VTO paid boundary or media authority. */
function assertNoGenerationPath(r: Sent) {
  const forbidden = r.paths.filter((p) =>
    /vto|reserve|settle|record_vto|claim_vto|storage\/v1|\/functions\/v1\//i.test(p.replace('/rest/v1/app_config', '')));
  assert.deepEqual(forbidden, [], 'no VTO function, ledger RPC or media signing during offer preparation');
  assert.deepEqual(r.external, [], 'no unexpected external host');
  assert.ok(r.planner <= 1 && r.reply <= 1 && r.serper <= 1 && r.brave <= 1,
    `paid calls bounded to the turn's own: planner=${r.planner} reply=${r.reply} serper=${r.serper} brave=${r.brave}`);
}

Deno.test('OFFERS: three strategies; only owned Closet and same-turn cards become pieces; context roles stay context', T, async () => {
  const r = await send();
  assert.equal(r.status, 200);
  assert.deepEqual(r.looks.map((l) => l.strategy).sort(), ['style_discovery', 'wardrobe_elevation', 'wardrobe_first']);
  const products = r.json.commerceResults?.products as { number: number; title: string }[];
  assert.equal(r.json.commerceResults?.status, 'ready');
  assert.ok(Array.isArray(r.options) && r.options.length > 0, 'offers projected');

  const lookIds = new Set(r.looks.map((l) => l.lookId));
  const offeredClosetIds = new Set(CLOSET.map((row) => `closet:${row.id}`));
  for (const option of r.options!) {
    assert.ok(lookIds.has(option.lookId), `offer for an existing look: ${option.lookId}`);
    const look = r.looks.find((l) => l.lookId === option.lookId)!;
    for (const piece of option.pieces) {
      assert.deepEqual(Object.keys(piece).filter((k) => /url|image|title|price/i.test(k)), [], 'references only; no media, link or price');
      assert.ok(piece.slot === 'top' || piece.slot === 'bottom', `renderable slot only: ${piece.slot}`);
      if ('candidateId' in piece) {
        assert.ok(offeredClosetIds.has(String(piece.candidateId)), `owned Closet piece only: ${piece.candidateId}`);
        assert.ok(look.components.some((c) => c.candidateId === piece.candidateId && c.vtoSlot === piece.slot), 'piece is a renderable component of its own look');
      } else {
        assert.equal(piece.cardNumber, option.card, 'card piece is the option\'s own card');
        assert.ok(products.some((p) => p.number === piece.cardNumber), 'card number exists in THIS turn\'s results');
        assert.ok(look.commerceAlternatives.some((a) => a.cardNumber === piece.cardNumber), 'card is one the look itself proposes');
        assert.equal(piece.category, 'pants');
      }
    }
    for (const index of option.contextOnly) {
      const role = look.components[index - 1]?.role ?? look.components[index]?.role;
      assert.ok(role, 'context index points at a component');
    }
  }
  // Wardrobe First: owned only. Wardrobe Elevation: owned base, plus one offer per
  // usable card. Style Discovery: its concept pieces are never offered.
  const byLook = (strategy: string) => r.options!.filter((o) => o.lookId === r.looks.find((l) => l.strategy === strategy)!.lookId);
  assert.ok(byLook('wardrobe_first').every((o) => o.card === null && o.pieces.every((p) => 'candidateId' in p)));
  const elevation = byLook('wardrobe_elevation');
  assert.deepEqual(elevation.map((o) => o.card).sort(), [null, 1, 2].sort());
  assert.ok(elevation.filter((o) => o.card !== null).every((o) =>
    o.pieces.some((p) => p.slot === 'top' && p.candidateId === `closet:${TEE}`) && o.pieces.some((p) => p.slot === 'bottom' && p.cardNumber === o.card)),
    'mixed outfit: owned top + this turn\'s card as the bottom');
  assert.ok(byLook('style_discovery').every((o) => o.pieces.every((p) => 'candidateId' in p)), 'styling concepts are never offered');
  const contextRoles = r.options!.flatMap((o) => {
    const look = r.looks.find((l) => l.lookId === o.lookId)!;
    return o.contextOnly.map((i) => look.components[i]?.role);
  });
  assert.ok(contextRoles.includes('outer') && contextRoles.includes('shoe'), `outer layer and shoes are context only: ${contextRoles}`);
  assertNoGenerationPath(r);
});

Deno.test('OFFERS: Dressing Room pieces are styling evidence only; never an offer piece', T, async () => {
  const r = await send({ closet: [], rooms: ROOM_ITEMS });
  assert.equal(r.status, 200);
  assert.ok(allComponentIds(r.looks).some((id) => id === `owned_room:${ROOM_TEE}`), 'the Dressing Room top is used in the advice');
  assert.deepEqual(pieceIds(r.options).filter((id) => !id.startsWith('closet:')), [], 'no owned_room: piece is offered');
  assert.ok((r.options ?? []).every((o) => o.pieces.every((p) => !('candidateId' in p))), 'without a Closet top only card pieces could remain');
  assertNoGenerationPath(r);

  const mixed = await send({ rooms: ROOM_ITEMS });
  assert.ok(pieceIds(mixed.options).length > 0);
  assert.ok(pieceIds(mixed.options).every((id) => id.startsWith('closet:')), 'mixed Closet + Dressing Room: only Closet pieces offered');
});

Deno.test('OFFERS: K+ inactive or foreign rows never yield a Closet piece', T, async () => {
  const lapsed = await send({ kPlus: false });
  assert.equal(lapsed.status, 200);
  assert.ok(!lapsed.paths.includes('/rest/v1/user_closet_items'), 'no Closet read without K+');
  assert.deepEqual(allComponentIds(lapsed.looks).filter((id) => id.startsWith('closet:')), []);
  assert.deepEqual(pieceIds(lapsed.options), []);
  assertNoGenerationPath(lapsed);

  const foreign = await send({ closet: CLOSET.map((row) => ({ ...row, user_id: OTHER })) });
  assert.equal(foreign.status, 200);
  const leaked = JSON.stringify(foreign.json);
  for (const row of CLOSET) assert.ok(!leaked.includes(String(row.id)), `foreign row ${row.id} never surfaces`);
  assert.deepEqual(pieceIds(foreign.options), []);

  const anonymous = await send({ authenticated: false });
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.options, undefined);
  assert.equal(anonymous.planner + anonymous.reply + anonymous.serper + anonymous.brave, 0, 'nothing paid before authentication');
});

Deno.test('OFFERS: same-turn card identity; unusable or failed commerce is never offered', T, async () => {
  const noImage = await send({ serper: [TROUSERS[0], card(2, 'Cream wool wide-leg trousers', '$140.00', null)] });
  const offeredCards = (noImage.options ?? []).map((o) => o.card).filter((c) => c !== null);
  const products = (noImage.json.commerceResults?.products ?? []) as { number: number; imageUrl?: string }[];
  for (const n of offeredCards) assert.ok(products.find((p) => p.number === n)?.imageUrl, `card ${n} offered only with an image`);

  // A card whose title canonicalizes to another slot (a set reads as a blazer: a
  // top) or to no renderable slot (an accessory) is never offered as the bottom.
  const mismatched = await send({ serper: [
    TROUSERS[0],
    card(2, 'Cream wool trousers and blazer set', '$140.00', 'https://cdn.tailorhouse.shop/2.jpg'),
    card(3, 'Cream wool trouser belt', '$40.00', 'https://cdn.tailorhouse.shop/3.jpg'),
  ] });
  const elevation = mismatched.looks.find((l) => l.strategy === 'wardrobe_elevation')!;
  const proposed = elevation.commerceAlternatives.map((a) => a.cardNumber);
  const titleOf = (n: number) => (mismatched.json.commerceResults.products as { number: number; title: string }[]).find((p) => p.number === n)?.title ?? '';
  const unusable = proposed.filter((n) => /blazer set|belt/.test(titleOf(n)));
  assert.ok(unusable.length > 0, `precondition: the look proposes an unusable card (${proposed.map(titleOf)})`);
  const offered = (mismatched.options ?? []).map((o) => o.card);
  for (const n of unusable) assert.ok(!offered.includes(n), `card ${n} (${titleOf(n)}) is not offered for the bottom slot`);
  assert.ok(offered.includes(proposed.find((n) => /tailored trousers/.test(titleOf(n)))!), 'the usable card is still offered');
  assertNoGenerationPath(mismatched);

  const failed = await send({ serper: 'error' });
  assert.equal(failed.status, 200);
  assert.ok((failed.options ?? []).every((o) => o.card === null && o.pieces.every((p) => !('cardNumber' in p))),
    'no card offer without this turn\'s ready results');
  assertNoGenerationPath(failed);
});

Deno.test('OFFERS: every missing control removes the offers, failing closed', T, async () => {
  const flagOff = await send({}, { outfitFlag: false });
  assert.equal(flagOff.json.outfitIntelligence, undefined);
  assert.equal(flagOff.options, undefined);

  const noReview = await send({}, { capabilities: [OC01_PRODUCTS_CONTRACT, ELISE_OUTFIT_INTELLIGENCE_CLIENT_CAPABILITY] });
  assert.ok(noReview.json.outfitIntelligence, 'advice still delivered');
  assert.equal(noReview.options, undefined);
  assert.ok(!noReview.paths.includes('/rest/v1/app_config'), 'the VTO row is not even read for an incapable client');

  const noOutfit = await send({}, { capabilities: [OC01_PRODUCTS_CONTRACT, REVIEW_CAPABILITY] });
  assert.equal(noOutfit.json.outfitIntelligence, undefined);
  assert.equal(noOutfit.options, undefined);

  for (const [label, vtoConfig] of [
    ['row absent', null],
    ['row unreadable', 'error'],
    ['VTO disabled', { ...VTO_ROW, enabled: false }],
    ['enhanced review off', { ...VTO_ROW, integratedIntelligenceV1: false }],
    ['outfit control off', { ...VTO_ROW, outfit: { enabled: false } }],
  ] as const) {
    const r = await send({ vtoConfig: vtoConfig as World['vtoConfig'] });
    assert.ok(r.json.outfitIntelligence, `${label}: advice still delivered`);
    assert.equal(r.options, undefined, `${label}: no offers`);
    assertNoGenerationPath(r);
  }

  const fallback = await send({ replyFails: true });
  assert.equal(fallback.options, undefined, 'a fallback reply carries no offers');
  assert.equal(fallback.json.outfitIntelligence, undefined);
});
