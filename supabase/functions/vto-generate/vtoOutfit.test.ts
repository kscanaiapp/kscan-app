/**
 * VTO Evolution 2.0 -- versioned outfit contract.
 *
 * Every test calls the REAL handler (or the real adapter) with injected
 * boundaries. Nothing touches the network and no provider is paid: the mock
 * provider and a URL-keyed fake fetch stand in for the vendor.
 *
 * What these prove: each garment is authorized on its own, conflicting or
 * fabricated combinations are refused BEFORE any reservation or paid call, a
 * paired outfit reaches the provider as ONE request, and a request without
 * `outfit` is untouched by any of it.
 */

import { assert, assertEquals, assertNotEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';

import { handleVtoRequest, type VtoHandlerDeps } from './vtoHandler.ts';
import { createMockVtoProvider } from './providers/mockProvider.ts';
import { AILABTOOLS_OUTFIT_CAPABILITY, createAiLabToolsProvider } from './providers/aiLabToolsProvider.ts';
import { MOCK_VTO_RESULT_BASE64 } from './providers/mockResultAsset.ts';
import {
  DISABLED_VTO_OUTFIT_CONFIG,
  normalizeVtoFeatureConfig,
  normalizeVtoOutfitConfig,
  type VtoFeatureConfig,
} from './vtoFeatureControl.ts';
import { providerSupportsOutfitShape, validateVtoOutfitShape } from './vtoOutfit.ts';
import type { VtoProvider, VtoProviderInput } from './vtoContract.ts';
import type { OwnedVtoResolution } from './vtoOwnedGarment.ts';

const USER_ID = '11111111-2222-4333-8444-555555555555';
const OWNED_TOP_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const OWNED_PANTS_ID = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
const FOREIGN_ID = 'cccccccc-dddd-4eee-8fff-000000000000';
const ATTEMPT_ID = '33333333-4444-4555-8666-777777777777';
const PERSON_DATA_URI = `data:image/jpeg;base64,${'A'.repeat(2048)}`;

const OUTFIT_ON = { enabled: true, bottomCategories: ['pants', 'skirt'], allowBottomOnly: false };

function config(outfit: VtoFeatureConfig['outfit'] = OUTFIT_ON): VtoFeatureConfig {
  return {
    enabled: true,
    provider: 'mock',
    supportedCategories: ['top', 'outerwear', 'blazer', 'dress'],
    mockLatencyMs: 0,
    mockScenario: 'success',
    outfit,
  };
}

const commerceTop = { productRef: 'prod_shirt', imageUrl: 'https://cdn.example.com/shirt.jpg', category: 'oxford shirt' };
const commercePants = { productRef: 'prod_trouser', imageUrl: 'https://cdn.example.com/trouser.jpg', category: 'wool trousers' };
const commerceDress = { productRef: 'prod_dress', imageUrl: 'https://cdn.example.com/dress.jpg', category: 'midi dress' };
const ownedTop = { source: { type: 'closet_item', closetItemId: OWNED_TOP_ID } };
const ownedPants = { source: { type: 'closet_item', closetItemId: OWNED_PANTS_ID } };

function outfitBody(garments: unknown[], overrides: Record<string, unknown> = {}) {
  return {
    requestId: 'vtoreq_outfit_1',
    origin: 'commerce_product',
    person: { dataUri: PERSON_DATA_URI },
    outfit: { version: 1, garments },
    requestGeneration: 'gen-1',
    ...overrides,
  };
}

function post(body: unknown): Request {
  return new Request('https://edge.local/vto-generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** Owned items exist only for USER_ID, exactly as the real resolver's
 *  `user_id=eq.<actor>` filter guarantees. */
function ownedResolver(calls: string[] = []) {
  return (actorId: string, itemId: unknown): Promise<OwnedVtoResolution> => {
    calls.push(String(itemId));
    if (actorId !== USER_ID) return Promise.resolve({ ok: false, code: 'invalid_garment_input' });
    const table: Record<string, { category: string }> = {
      [OWNED_TOP_ID]: { category: 'linen shirt' },
      [OWNED_PANTS_ID]: { category: 'denim jeans' },
    };
    const row = table[String(itemId)];
    if (!row) return Promise.resolve({ ok: false, code: 'invalid_garment_input' });
    return Promise.resolve({
      ok: true,
      garment: {
        productRef: `closet_item:${itemId}`,
        imageUrl: `https://project.supabase.co/storage/v1/object/sign/style-library-images/${USER_ID}/closet/${itemId}-primary.jpg?token=x`,
        category: row.category,
        mediaIdentity: `style-library-images/${USER_ID}/closet/${itemId}-primary.jpg`,
        source: { type: 'closet_item', closetItemId: String(itemId) },
      },
    });
  };
}

interface Recorder {
  inputs: VtoProviderInput[];
  reservations: string[];
  ownedCalls: string[];
}

function harness(overrides: Partial<VtoHandlerDeps> = {}, provider?: VtoProvider) {
  const rec: Recorder = { inputs: [], reservations: [], ownedCalls: [] };
  const base = provider ?? createMockVtoProvider({ scenario: 'success', latencyMs: 0 });
  const spy: VtoProvider = {
    ...base,
    generate: (input, opts) => {
      rec.inputs.push(input);
      return base.generate(input, opts);
    },
  };
  const deps: Partial<VtoHandlerDeps> = {
    requireUser: () => Promise.resolve({ id: USER_ID, accessToken: 'token', isAnonymous: false }),
    assertAccountActive: () => Promise.resolve(),
    readVtoFeatureConfig: () => Promise.resolve(config()),
    resolveVtoEntitlement: () => Promise.resolve({ state: 'active' as const }),
    resolveVtoProvider: () => ({ ok: true as const, provider: spy }),
    resolveOwnedVtoGarment: ownedResolver(rec.ownedCalls),
    reserveVtoGeneration: (_uid: string, key: string) => {
      rec.reservations.push(key);
      return Promise.resolve({ outcome: 'reserved' as const, used: 1, dailyLimit: 10, attemptId: ATTEMPT_ID });
    },
    recordVtoProviderTask: () => Promise.resolve(true),
    completeVtoGeneration: () => Promise.resolve(true),
    releaseVtoGeneration: () => Promise.resolve(true),
    generationTimeoutMs: 1_000,
    devScenariosAllowed: () => false,
    ...overrides,
  };
  return { deps, rec };
}

async function code(response: Response): Promise<string> {
  const body = await response.json();
  return body?.error?.code ?? '(none)';
}

// ── Feature control ──────────────────────────────────────────────────────────

Deno.test('control: outfit is default-OFF -- absent, malformed or non-true all disable', () => {
  assertEquals(normalizeVtoOutfitConfig(undefined), DISABLED_VTO_OUTFIT_CONFIG);
  assertEquals(normalizeVtoOutfitConfig({ enabled: 'true' }), DISABLED_VTO_OUTFIT_CONFIG);
  assertEquals(normalizeVtoOutfitConfig([]), DISABLED_VTO_OUTFIT_CONFIG);
  assertEquals(normalizeVtoOutfitConfig({ enabled: true, bottomCategories: 'pants' }), DISABLED_VTO_OUTFIT_CONFIG);
  assertEquals(normalizeVtoOutfitConfig({ enabled: true, bottomCategories: ['pants', 7] }), DISABLED_VTO_OUTFIT_CONFIG);
  assertEquals(normalizeVtoFeatureConfig({ enabled: true, provider: 'x' }).outfit, DISABLED_VTO_OUTFIT_CONFIG);
  const on = normalizeVtoOutfitConfig({ enabled: true });
  assertEquals(on.enabled, true);
  assertEquals(on.allowBottomOnly, false, 'bottom-only is a second, separate switch');
  assertEquals([...on.bottomCategories], ['pants', 'skirt']);
});

Deno.test('control: outfit request with the outfit control off is feature_disabled and buys nothing', async () => {
  const { deps, rec } = harness({ readVtoFeatureConfig: () => { const { outfit: _absent, ...noOutfit } = config(); return Promise.resolve(noOutfit); } });
  const res = await handleVtoRequest(post(outfitBody([
    { slot: 'top', garment: commerceTop }, { slot: 'bottom', garment: ownedPants },
  ])), deps);
  assertEquals(res.status, 403);
  assertEquals(await code(res), 'feature_disabled');
  assertEquals(rec.inputs.length, 0);
  assertEquals(rec.reservations.length, 0);
  assertEquals(rec.ownedCalls.length, 0, 'no Closet read when the control is off');
});

Deno.test('control: the outfit control cannot turn VTO itself on', async () => {
  const { deps, rec } = harness({
    readVtoFeatureConfig: () => Promise.resolve({ ...config(), enabled: false }),
  });
  const res = await handleVtoRequest(post(outfitBody([{ slot: 'top', garment: commerceTop }])), deps);
  assertEquals(await code(res), 'feature_disabled');
  assertEquals(rec.inputs.length, 0);
});

// ── Supported combinations ───────────────────────────────────────────────────

async function expectPaired(garments: unknown[], expectBottomUrlIncludes: string, expectBottomCategory = 'pants') {
  const { deps, rec } = harness();
  const res = await handleVtoRequest(post(outfitBody(garments)), deps);
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.status, 'success');
  assertEquals(body.result.isAiVisualization, true);
  assertEquals(body.outfit.version, 1);
  assertEquals(body.outfit.shape, 'top_bottom');
  assertEquals(body.outfit.garments.map((g: { slot: string }) => g.slot), ['top', 'bottom']);
  assertEquals(rec.inputs.length, 1, 'exactly ONE provider request for a paired outfit');
  assertEquals(rec.reservations.length, 1, 'exactly ONE reservation for a paired outfit');
  const input = rec.inputs[0];
  assertEquals(input.slot, 'top');
  assert(input.bottomGarment, 'lower garment travels in the same request');
  assert(input.bottomGarment!.garmentImageUrl.includes(expectBottomUrlIncludes));
  assertEquals(input.bottomGarment!.canonicalCategory, expectBottomCategory);
  return body;
}

Deno.test('combination: commerce top + owned trousers', async () => {
  const body = await expectPaired(
    [{ slot: 'top', garment: commerceTop }, { slot: 'bottom', garment: ownedPants }],
    `${OWNED_PANTS_ID}-primary.jpg`,
  );
  assertEquals(body.outfit.garments[0], { slot: 'top', productRef: 'prod_shirt', source: { type: 'commerce_product' } });
  assertEquals(body.outfit.garments[1].source, { type: 'closet_item', closetItemId: OWNED_PANTS_ID });
});

Deno.test('combination: owned top + commerce trousers', async () => {
  const body = await expectPaired(
    [{ slot: 'bottom', garment: commercePants }, { slot: 'top', garment: ownedTop }],
    'trouser.jpg',
  );
  assertEquals(body.outfit.garments[0].productRef, `closet_item:${OWNED_TOP_ID}`);
  assertEquals(body.outfit.garments[1].productRef, 'prod_trouser');
});

Deno.test('combination: two owned garments', async () => {
  await expectPaired(
    [{ slot: 'top', garment: ownedTop }, { slot: 'bottom', garment: ownedPants }],
    `${OWNED_PANTS_ID}-primary.jpg`,
  );
});

Deno.test('combination: two commerce garments', async () => {
  await expectPaired(
    [{ slot: 'top', garment: commerceTop }, { slot: 'bottom', garment: commercePants }],
    'trouser.jpg',
  );
});

Deno.test('VTO2-D03: a real-world skirt description is a servable bottom', async () => {
  const pleatedSkirt = { productRef: 'prod_skirt', imageUrl: 'https://cdn.example.com/skirt.jpg', category: 'pleated midi skirt' };
  await expectPaired(
    [{ slot: 'top', garment: commerceTop }, { slot: 'bottom', garment: pleatedSkirt }],
    'skirt.jpg',
    'skirt',
  );
});

Deno.test('VTO2-D03: a skirt suit is not collapsed into a bottom', async () => {
  const skirtSuit = { productRef: 'prod_suit', imageUrl: 'https://cdn.example.com/suit.jpg', category: 'tweed skirt suit' };
  await expectRefused(outfitBody([
    { slot: 'top', garment: commerceTop }, { slot: 'bottom', garment: skirtSuit },
  ]), 'unsupported_category');
});

Deno.test('combination: a single-entry outfit (top, or full-body dress) needs no paired capability', async () => {
  for (const [slot, garment] of [['top', commerceTop], ['full_body', commerceDress]] as const) {
    const { deps, rec } = harness();
    const res = await handleVtoRequest(post(outfitBody([{ slot, garment }])), deps);
    assertEquals(res.status, 200);
    assertEquals((await res.json()).outfit.shape, slot);
    assertEquals(rec.inputs[0].bottomGarment, undefined);
    assertEquals(rec.inputs[0].slot, slot);
  }
});

// ── Refusals: shape and conflicts (all before any reservation) ───────────────

async function expectRefused(
  body: unknown,
  expected: string,
  extra: Partial<VtoHandlerDeps> = {},
): Promise<Recorder> {
  const { deps, rec } = harness(extra);
  const res = await handleVtoRequest(post(body), deps);
  assertEquals(await code(res), expected);
  assertEquals(rec.inputs.length, 0, 'no provider call');
  assertEquals(rec.reservations.length, 0, 'no paid attempt reserved');
  return rec;
}

Deno.test('conflict: a full-body dress cannot be combined with another slot', async () => {
  const rec = await expectRefused(outfitBody([
    { slot: 'full_body', garment: commerceDress }, { slot: 'bottom', garment: ownedPants },
  ]), 'unsupported_category');
  assertEquals(rec.ownedCalls.length, 0, 'refused on shape before any Closet read');
});

Deno.test('conflict: bottom-only is refused while its switch is off (no fabricated top)', async () => {
  await expectRefused(outfitBody([{ slot: 'bottom', garment: commercePants }]), 'unsupported_category');
});

Deno.test('conflict: bottom-only with the switch on is still refused by a provider without the capability', async () => {
  await expectRefused(
    outfitBody([{ slot: 'bottom', garment: commercePants }]),
    'unsupported_category',
    { readVtoFeatureConfig: () => Promise.resolve(config({ ...OUTFIT_ON, allowBottomOnly: true })) },
  );
});

Deno.test('conflict: a provider that declares no outfit capability gets no paired request', async () => {
  const plain = createMockVtoProvider({ scenario: 'success', latencyMs: 0 });
  const { outfitCapability: _dropped, ...noCapability } = plain;
  const { deps, rec } = harness({}, noCapability as VtoProvider);
  const res = await handleVtoRequest(post(outfitBody([
    { slot: 'top', garment: commerceTop }, { slot: 'bottom', garment: commercePants },
  ])), deps);
  assertEquals(await code(res), 'unsupported_category');
  assertEquals(rec.inputs.length, 0);
  assertEquals(rec.reservations.length, 0);
});

Deno.test('fabrication: trousers declared as a top are refused (server derives the slot)', async () => {
  await expectRefused(outfitBody([
    { slot: 'top', garment: commercePants }, { slot: 'bottom', garment: ownedPants },
  ]), 'invalid_garment_input');
});

Deno.test('fabrication: the same garment in both slots / the same media twice is refused', async () => {
  await expectRefused(outfitBody([
    { slot: 'top', garment: commerceTop },
    { slot: 'bottom', garment: { ...commercePants, productRef: 'prod_shirt' } },
  ]), 'invalid_garment_input');
  await expectRefused(outfitBody([
    { slot: 'top', garment: commerceTop },
    { slot: 'bottom', garment: { ...commercePants, imageUrl: commerceTop.imageUrl } },
  ]), 'invalid_garment_input');
});

Deno.test('malformed: version, count, slot, entry and ambiguity are all refused', async () => {
  const good = [{ slot: 'top', garment: commerceTop }];
  await expectRefused({ ...outfitBody(good), outfit: { version: 2, garments: good } }, 'invalid_garment_input');
  await expectRefused({ ...outfitBody(good), outfit: { version: '1', garments: good } }, 'invalid_garment_input');
  await expectRefused({ ...outfitBody(good), outfit: { version: 1, garments: [] } }, 'invalid_garment_input');
  await expectRefused({ ...outfitBody(good), outfit: [] }, 'invalid_garment_input');
  await expectRefused(outfitBody([
    { slot: 'top', garment: commerceTop }, { slot: 'bottom', garment: commercePants },
    { slot: 'full_body', garment: commerceDress },
  ]), 'invalid_garment_input');
  await expectRefused(outfitBody([
    { slot: 'top', garment: commerceTop }, { slot: 'top', garment: ownedTop },
  ]), 'invalid_garment_input');
  await expectRefused(outfitBody([{ slot: 'shoes', garment: commerceTop }]), 'invalid_garment_input');
  await expectRefused(outfitBody([{ slot: 'top', garment: 'prod_shirt' }]), 'invalid_garment_input');
  await expectRefused(outfitBody([{ slot: 'top', garment: { ...commerceTop, productRef: '' } }]), 'invalid_garment_input');
  // Both contracts at once is ambiguous, not "pick one".
  await expectRefused(
    { ...outfitBody(good), garment: commerceTop },
    'invalid_garment_input',
  );
});

// ── Refusals: per-garment authority ──────────────────────────────────────────

Deno.test('authority: a foreign Closet reference is refused even beside a valid garment', async () => {
  await expectRefused(outfitBody([
    { slot: 'top', garment: commerceTop },
    { slot: 'bottom', garment: { source: { type: 'closet_item', closetItemId: FOREIGN_ID } } },
  ]), 'invalid_garment_input');
});

Deno.test('authority: an unknown source type is refused', async () => {
  await expectRefused(outfitBody([
    { slot: 'top', garment: commerceTop },
    { slot: 'bottom', garment: { ...commercePants, source: { type: 'retailer_verified' } } },
  ]), 'invalid_garment_input');
});

Deno.test('authority: SSRF -- a lower garment pointing at internal addresses is refused', async () => {
  for (const url of [
    'https://169.254.169.254/latest/meta-data',
    'https://127.0.0.1/x.jpg',
    'https://10.0.0.5/x.jpg',
    'http://cdn.example.com/trouser.jpg',
    'file:///etc/passwd',
  ]) {
    await expectRefused(outfitBody([
      { slot: 'top', garment: commerceTop },
      { slot: 'bottom', garment: { ...commercePants, imageUrl: url } },
    ]), 'invalid_garment_input');
  }
});

Deno.test('authority: a bottom category outside the outfit allowlist is refused', async () => {
  await expectRefused(outfitBody([
    { slot: 'top', garment: commerceTop }, { slot: 'bottom', garment: commercePants },
  ]), 'unsupported_category', {
    readVtoFeatureConfig: () => Promise.resolve(config({ ...OUTFIT_ON, bottomCategories: ['skirt'] })),
  });
});

Deno.test('authority: at most one inline garment per outfit', async () => {
  const inline = {
    productRef: 'x', category: 'shirt', dataUri: 'data:image/jpeg;base64,AAAA',
    source: { type: 'user_supplied_garment', contentHash: 'a'.repeat(64), contentHashVersion: 'sha256-normalized-v1' },
  };
  await expectRefused(outfitBody([
    { slot: 'top', garment: inline }, { slot: 'bottom', garment: { ...inline, category: 'jeans' } },
  ]), 'invalid_garment_input');
});

Deno.test('authority: K+ lapsing before the paid boundary stops an outfit too', async () => {
  let reads = 0;
  await expectRefused(outfitBody([
    { slot: 'top', garment: commerceTop }, { slot: 'bottom', garment: commercePants },
  ]), 'entitlement_required', {
    resolveVtoEntitlement: () => Promise.resolve(reads++ === 0 ? { state: 'active' as const } : { state: 'denied' as const }),
  });
});

Deno.test('authority: an oversized combined body is refused before identity', async () => {
  const { deps, rec } = harness();
  const huge = outfitBody([
    { slot: 'top', garment: { ...commerceTop, productRef: 'p'.repeat(4_000_000) } },
    { slot: 'bottom', garment: commercePants },
  ]);
  const res = await handleVtoRequest(post(huge), deps);
  assertEquals(await code(res), 'invalid_person_input');
  assertEquals(rec.inputs.length + rec.reservations.length, 0);
});

// ── Idempotency ──────────────────────────────────────────────────────────────

Deno.test('idempotency: a duplicate tap reuses the key; a different outfit or a single garment does not', async () => {
  const paired = [{ slot: 'top', garment: commerceTop }, { slot: 'bottom', garment: commercePants }];
  const keys: string[] = [];
  for (const body of [
    outfitBody(paired),
    outfitBody([...paired].reverse()), // order-insensitive: same outfit
    outfitBody([{ slot: 'top', garment: commerceTop }, { slot: 'bottom', garment: ownedPants }]),
    outfitBody(paired, { requestGeneration: 'gen-2' }), // explicit retry = new intent
  ]) {
    const { deps, rec } = harness();
    await handleVtoRequest(post(body), deps);
    keys.push(rec.reservations[0]);
  }
  // A plain single-garment request for the same top.
  const single = harness();
  await handleVtoRequest(post({
    requestId: 'r', origin: 'commerce_product', person: { dataUri: PERSON_DATA_URI },
    garment: commerceTop, requestGeneration: 'gen-1',
  }), single.deps);
  assertEquals(keys[0], keys[1]);
  assertNotEquals(keys[0], keys[2]);
  assertNotEquals(keys[0], keys[3]);
  assertNotEquals(keys[0], single.rec.reservations[0]);
});

Deno.test('idempotency: a duplicate in flight dispatches no second paid call', async () => {
  const { deps, rec } = harness({
    reserveVtoGeneration: () => Promise.resolve({
      outcome: 'duplicate' as const, used: 1, dailyLimit: 10, priorStatus: 'in_flight', taskId: null, attemptId: null,
    }),
  });
  const res = await handleVtoRequest(post(outfitBody([
    { slot: 'top', garment: commerceTop }, { slot: 'bottom', garment: commercePants },
  ])), deps);
  assertEquals(await code(res), 'request_in_flight');
  assertEquals(rec.inputs.length, 0);
});

// ── Released-client compatibility ────────────────────────────────────────────

Deno.test('compat: a single-garment request is unchanged with the outfit control ON', async () => {
  const { deps, rec } = harness();
  const res = await handleVtoRequest(post({
    requestId: 'r', origin: 'commerce_product', person: { dataUri: PERSON_DATA_URI }, garment: commerceTop,
  }), deps);
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.outfit, undefined, 'no new field for an old client');
  assertEquals(rec.inputs[0].bottomGarment, undefined);
});

Deno.test('compat: a single-garment bottom is still unsupported (no widening of the old path)', async () => {
  const { deps, rec } = harness();
  const res = await handleVtoRequest(post({
    requestId: 'r', origin: 'commerce_product', person: { dataUri: PERSON_DATA_URI }, garment: commercePants,
  }), deps);
  assertEquals(await code(res), 'unsupported_category');
  assertEquals(rec.inputs.length, 0);
});

// ── Pure helpers ─────────────────────────────────────────────────────────────

Deno.test('shape: capability matrix is fail-closed', () => {
  assertEquals(providerSupportsOutfitShape('top', undefined), true);
  assertEquals(providerSupportsOutfitShape('full_body', undefined), true);
  assertEquals(providerSupportsOutfitShape('top_bottom', undefined), false);
  assertEquals(providerSupportsOutfitShape('bottom', undefined), false);
  assertEquals(providerSupportsOutfitShape('top_bottom', AILABTOOLS_OUTFIT_CAPABILITY), true);
  assertEquals(providerSupportsOutfitShape('bottom', AILABTOOLS_OUTFIT_CAPABILITY), false);
  assertEquals(validateVtoOutfitShape({ version: 1, garments: [{ slot: 'bottom', garment: {} }] },
    { ...OUTFIT_ON, allowBottomOnly: true }).ok, true);
});

// ── Real adapter: one request, both garments ─────────────────────────────────

const TOP_URL = 'https://cdn.example.com/shirt.jpg';
const BOTTOM_URL = 'https://cdn.example.com/trouser.jpg';
const RESULT_URL = 'https://cdn.example.com/result.png';
const PNG = Uint8Array.from(atob(MOCK_VTO_RESULT_BASE64), (c) => c.charCodeAt(0));

function img(): Response {
  return new Response(PNG.slice().buffer, { status: 200, headers: { 'Content-Type': 'image/png' } });
}

function adapterFetch(extra: Record<string, () => Response> = {}) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fn = (url: string, init: RequestInit): Promise<Response> => {
    calls.push({ url, init });
    if (extra[url]) return Promise.resolve(extra[url]());
    if (url === TOP_URL || url === BOTTOM_URL || url === RESULT_URL) return Promise.resolve(img());
    if (url.includes('/portrait/editing/try-on-clothes-pro')) {
      return Promise.resolve(new Response(JSON.stringify({ error_code: 0, task_id: 't1' }), { status: 200 }));
    }
    if (url.includes('/api/rapidapi/query-async-task-result')) {
      return Promise.resolve(new Response(JSON.stringify({
        error_code: 0, task_status: 2, output: { image_url: RESULT_URL }, usage: { image_count: 1 },
      }), { status: 200 }));
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  return { fn, calls };
}

const PAIRED_INPUT: VtoProviderInput = {
  personDataUri: 'data:image/jpeg;base64,QUFBQQ==',
  garmentImageUrl: TOP_URL,
  slot: 'top',
  canonicalCategory: 'top',
  bottomGarment: { garmentImageUrl: BOTTOM_URL, canonicalCategory: 'pants' },
};

Deno.test('adapter: a paired outfit is ONE submit carrying top_garment AND bottom_garment', async () => {
  const { fn, calls } = adapterFetch();
  const provider = createAiLabToolsProvider({ apiKey: 'k', fetchImpl: fn, pollIntervalMs: 0, pollMaxAttempts: 2 });
  assertEquals(provider.outfitCapability, AILABTOOLS_OUTFIT_CAPABILITY);
  const outcome = await provider.generate(PAIRED_INPUT, { signal: new AbortController().signal });
  assert(outcome.ok);
  if (outcome.ok) assertEquals(outcome.media.billedUnits, 1, 'billed units surfaced for cost measurement');
  const submits = calls.filter((c) => c.url.includes('/portrait/editing/try-on-clothes-pro'));
  assertEquals(submits.length, 1);
  const form = submits[0].init.body as FormData;
  assert(form.get('top_garment') instanceof Blob);
  assert(form.get('bottom_garment') instanceof Blob);
  assertEquals(calls.filter((c) => c.url === BOTTOM_URL).length, 1);
});

Deno.test('adapter: a single garment submit still carries no bottom_garment', async () => {
  const { fn, calls } = adapterFetch();
  const provider = createAiLabToolsProvider({ apiKey: 'k', fetchImpl: fn, pollIntervalMs: 0, pollMaxAttempts: 2 });
  const { bottomGarment: _b, ...single } = PAIRED_INPUT;
  const outcome = await provider.generate(single, { signal: new AbortController().signal });
  assert(outcome.ok);
  const form = calls.find((c) => c.url.includes('/portrait/editing/try-on-clothes-pro'))!.init.body as FormData;
  assertEquals(form.get('bottom_garment'), null);
});

Deno.test('adapter: a lower garment that redirects to metadata is refused with no submit and no charge', async () => {
  const { fn, calls } = adapterFetch({
    [BOTTOM_URL]: () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest' } }),
  });
  const provider = createAiLabToolsProvider({ apiKey: 'k', fetchImpl: fn, pollIntervalMs: 0, pollMaxAttempts: 2 });
  const outcome = await provider.generate(PAIRED_INPUT, { signal: new AbortController().signal });
  assertEquals(outcome.ok, false);
  if (!outcome.ok) {
    assertEquals(outcome.failure, 'invalid_garment_input');
    assertEquals(outcome.billable, false);
    assert(outcome.detail?.startsWith('bottom_garment_'));
  }
  assertEquals(calls.filter((c) => c.url.includes('/portrait/editing/')).length, 0);
});

Deno.test('adapter: a lower garment beside a full-body slot is refused before any network call', async () => {
  const { fn, calls } = adapterFetch();
  const provider = createAiLabToolsProvider({ apiKey: 'k', fetchImpl: fn });
  const outcome = await provider.generate({ ...PAIRED_INPUT, slot: 'full_body' }, { signal: new AbortController().signal });
  assertEquals(outcome.ok, false);
  if (!outcome.ok) assertEquals(outcome.billable, false);
  assertEquals(calls.length, 0);
});

// ── Build 42 skirt convergence matrix (VTO2-D03, Workstream G) ──────────────
//
// Every skirt form the existing VTO-local rule recognises, against the real
// handler. The category list is the rule's own (vtoEligibility.ts:
// skirt/skirts, skort/skorts, miniskirt/miniskirts, maxiskirt/maxiskirts); no
// new taxonomy. The client mirror is pinned to the same rule by
// __tests__/vtoContractParity.test.js on the mobile line.

const skirtGarment = (category: string, n = 1) => ({
  productRef: `prod_skirt_${n}`,
  imageUrl: `https://cdn.example.com/skirt-${n}.jpg`,
  category,
});

Deno.test('B42-G: every recognised skirt form pairs with a compatible top as one bottom request', async () => {
  const forms = ['skirt', 'skirts', 'Midi Skirt', 'denim miniskirt', 'miniskirts', 'boho maxiskirt',
    'maxiskirts', 'tennis skort', 'skorts'];
  for (const [i, form] of forms.entries()) {
    await expectPaired(
      [{ slot: 'top', garment: commerceTop }, { slot: 'bottom', garment: skirtGarment(form, i) }],
      `skirt-${i}.jpg`,
      'skirt',
    );
  }
});

Deno.test('B42-G: existing trousers and shorts still pair as pants', async () => {
  for (const [i, category] of ['wool trousers', 'denim shorts', 'slim jeans'].entries()) {
    await expectPaired(
      [{ slot: 'top', garment: commerceTop }, { slot: 'bottom', garment: { productRef: `prod_p${i}`, imageUrl: `https://cdn.example.com/p-${i}.jpg`, category } }],
      `p-${i}.jpg`,
      'pants',
    );
  }
});

Deno.test('B42-G: shared-taxonomy strings that mention a skirt keep their own slot', async () => {
  // A skirt dress is a dress (full body): it cannot also take a bottom.
  await expectRefused(outfitBody([
    { slot: 'full_body', garment: { ...commerceDress, category: 'skirt dress' } },
    { slot: 'bottom', garment: skirtGarment('pleated skirt') },
  ]), 'unsupported_category');
  // Declared as a bottom, a skirt dress is a slot mismatch, not a skirt.
  await expectRefused(outfitBody([
    { slot: 'top', garment: commerceTop }, { slot: 'bottom', garment: skirtGarment('skirt dress') },
  ]), 'invalid_garment_input');
  // A blouse-and-skirt set is a top; a skirt suit is a two-piece and unservable.
  await expectRefused(outfitBody([
    { slot: 'top', garment: commerceTop }, { slot: 'bottom', garment: skirtGarment('silk blouse and skirt set') },
  ]), 'invalid_garment_input');
  await expectRefused(outfitBody([
    { slot: 'top', garment: commerceTop }, { slot: 'bottom', garment: skirtGarment('skirt suit') },
  ]), 'unsupported_category');
});

Deno.test('B42-G: a full-body garment and a skirt are an incompatible one-piece combination', async () => {
  const rec = await expectRefused(outfitBody([
    { slot: 'full_body', garment: commerceDress }, { slot: 'bottom', garment: skirtGarment('a-line skirt') },
  ]), 'unsupported_category');
  assertEquals(rec.ownedCalls.length, 0);
});

Deno.test('B42-G: missing, unknown and unsupported bottom categories are refused before any paid step', async () => {
  for (const category of [undefined, '', '   ', 'garment', 'kilt', 'sarong', 'tutu', 'sneakers', 'leather handbag']) {
    const bottom = { productRef: 'prod_x', imageUrl: 'https://cdn.example.com/x.jpg', ...(category === undefined ? {} : { category }) };
    await expectRefused(outfitBody([
      { slot: 'top', garment: commerceTop }, { slot: 'bottom', garment: bottom },
    ]), 'unsupported_category');
  }
});

Deno.test('B42-G: a skirt declared in the wrong slot is a slot mismatch', async () => {
  await expectRefused(outfitBody([
    { slot: 'top', garment: skirtGarment('pleated skirt') }, { slot: 'bottom', garment: commercePants },
  ]), 'invalid_garment_input');
  await expectRefused(outfitBody([
    { slot: 'full_body', garment: skirtGarment('pleated skirt') },
  ]), 'invalid_garment_input');
});

Deno.test('B42-G: two bottoms (skirt and trousers, or two skirts) are duplicate slots', async () => {
  await expectRefused(outfitBody([
    { slot: 'bottom', garment: skirtGarment('pleated skirt', 1) }, { slot: 'bottom', garment: commercePants },
  ]), 'invalid_garment_input');
  await expectRefused(outfitBody([
    { slot: 'top', garment: commerceTop },
    { slot: 'bottom', garment: skirtGarment('pleated skirt', 1) },
    { slot: 'bottom', garment: skirtGarment('denim skort', 2) },
  ]), 'invalid_garment_input');
});

Deno.test('B42-G: a skirt alone is never generated (no bottom-only, no single-garment widening)', async () => {
  await expectRefused(outfitBody([{ slot: 'bottom', garment: skirtGarment('pleated skirt') }]), 'unsupported_category');
  await expectRefused(
    outfitBody([{ slot: 'bottom', garment: skirtGarment('pleated skirt') }]),
    'unsupported_category',
    { readVtoFeatureConfig: () => Promise.resolve(config({ ...OUTFIT_ON, allowBottomOnly: true })) },
  );
  const { deps, rec } = harness();
  const res = await handleVtoRequest(post({
    requestId: 'r', origin: 'commerce_product', person: { dataUri: PERSON_DATA_URI }, garment: skirtGarment('pleated skirt'),
  }), deps);
  assertEquals(await code(res), 'unsupported_category');
  assertEquals(rec.inputs.length, 0);
});

Deno.test('B42-G: skirts follow the operator allowlist and the default-OFF control', async () => {
  await expectRefused(outfitBody([
    { slot: 'top', garment: commerceTop }, { slot: 'bottom', garment: skirtGarment('pleated skirt') },
  ]), 'unsupported_category', {
    readVtoFeatureConfig: () => Promise.resolve(config({ ...OUTFIT_ON, bottomCategories: ['pants'] })),
  });
  const { deps, rec } = harness({ readVtoFeatureConfig: () => { const { outfit: _absent, ...noOutfit } = config(); return Promise.resolve(noOutfit); } });
  const res = await handleVtoRequest(post(outfitBody([
    { slot: 'top', garment: commerceTop }, { slot: 'bottom', garment: skirtGarment('pleated skirt') },
  ])), deps);
  assertEquals(res.status, 403);
  assertEquals(await code(res), 'feature_disabled');
  assertEquals(rec.inputs.length + rec.reservations.length, 0);
});
