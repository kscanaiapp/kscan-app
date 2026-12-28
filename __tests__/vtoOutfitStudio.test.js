// VTO Evolution 2.0 -- outfit selection, outfit transport, request-store
// pass-through and the Try-On Studio session workspace.
//
// Every module is the shipping TypeScript, transpiled and run in a sandbox
// whose only imports are the ones listed. No network, no device, no provider.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function loadModule(relative, requireMap = {}) {
  const absPath = path.join(ROOT, relative);
  const output = ts.transpileModule(fs.readFileSync(absPath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  const sandbox = {
    console, exports: mod.exports, module: mod, URL, AbortController, setTimeout, clearTimeout, Promise,
    process: { env: {} }, __DEV__: false,
    require: (specifier) => {
      if (Object.prototype.hasOwnProperty.call(requireMap, specifier)) return requireMap[specifier];
      throw new Error(`Unexpected import in ${path.basename(absPath)}: ${specifier}`);
    },
  };
  vm.createContext(sandbox);
  new vm.Script(output, { filename: absPath }).runInContext(sandbox);
  return mod.exports;
}

const clientTypes = loadModule('types/vto.ts');
const eligibility = loadModule('services/vto/vtoEligibility.ts', { '../../types/vto': clientTypes });
const failures = loadModule('services/vto/vtoFailures.ts', { '../../types/vto': clientTypes });
const selection = loadModule('services/vto/vtoOutfitSelection.ts', {
  '../../types/vto': clientTypes,
  './vtoEligibility': eligibility,
});
const studio = loadModule('services/vto/vtoStudioSession.ts', {
  '../../types/vto': clientTypes,
  './vtoOutfitSelection': selection,
});
const flags = loadModule('constants/featureFlags.ts', {});

// Plain-object copies: values from the VM realm fail deepStrictEqual on prototype.
const plain = (value) => JSON.parse(JSON.stringify(value));

const GATES_ON = {
  buildEnabled: true,
  remoteEnabled: true,
  supportedCategories: ['top', 'outerwear', 'blazer', 'dress'],
  bottomCategories: ['pants', 'skirt'],
};
const GATES_OFF = { ...GATES_ON, remoteEnabled: false };

const SHIRT = { productRef: 'prod_shirt', imageUrl: 'https://cdn.example.com/shirt.jpg', category: 'oxford shirt', brand: 'A', commerceSource: 'x', productUrl: 'https://shop.example.com/shirt' };
const TROUSER = { productRef: 'prod_trouser', imageUrl: 'https://cdn.example.com/trouser.jpg', category: 'wool trousers', brand: 'B', commerceSource: 'x' };
const DRESS = { productRef: 'prod_dress', imageUrl: 'https://cdn.example.com/dress.jpg', category: 'midi dress', brand: 'C', commerceSource: 'x' };
const OWNED_JEANS = {
  productRef: 'closet_item:bbbbbbbb-cccc-4ddd-8eee-ffffffffffff', imageUrl: '', category: 'denim jeans', brand: null, commerceSource: null,
  source: { type: 'closet_item', closetItemId: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff' },
};
const INLINE_TOP = {
  productRef: 'inline', imageUrl: '', category: 'silk blouse', brand: null, commerceSource: null,
  source: { type: 'user_supplied_garment', contentHash: 'a'.repeat(64), contentHashVersion: 'sha256-normalized-v1' },
};
// VTO2-D03 repaired: a real-world skirt description is servable.
const INLINE_SKIRT = { ...INLINE_TOP, category: 'pleated skirt', source: { ...INLINE_TOP.source, contentHash: 'b'.repeat(64) } };

// ── Build flag ───────────────────────────────────────────────────────────────

test('build flag: outfit is OFF unless exactly "true", and scoped to Staging certification', () => {
  assert.equal(flags.resolveVtoOutfitEnabled(undefined), false);
  assert.equal(flags.resolveVtoOutfitEnabled('TRUE'), false);
  assert.equal(flags.resolveVtoOutfitEnabled('1'), false);
  assert.equal(flags.resolveVtoOutfitEnabled('true'), true);
  const eas = fs.readFileSync(path.join(ROOT, 'eas.json'), 'utf8');
  const profiles = JSON.parse(eas).build;
  const key = 'EXPO_PUBLIC_VTO_OUTFIT_ENABLED';
  const target = profiles['staging-certification'];
  assert.equal(target.extends, 'staging');
  assert.equal(target.env.EXPO_PUBLIC_VTO_UI_ENABLED, 'true');
  assert.equal(target.env[key], 'true');
  const effective = { ...profiles.staging.env, ...target.env };
  assert.equal(effective.EXPO_PUBLIC_ENVIRONMENT, 'staging');
  assert.equal(effective.EXPO_PUBLIC_SUPABASE_URL, profiles.staging.env.EXPO_PUBLIC_SUPABASE_URL);
  assert.notEqual(effective.EXPO_PUBLIC_SUPABASE_URL, profiles.production.env.EXPO_PUBLIC_SUPABASE_URL);
  for (const [name, profile] of Object.entries(profiles)) {
    if (name === 'staging-certification') continue;
    assert.equal(profile.env?.[key], undefined, name);
    assert.notEqual(profile.extends, 'staging-certification', name);
  }
});

test('remote control: outfit is a nested, default-off switch that cannot enable generation', () => {
  const control = loadModule('services/vto/vtoFeatureControl.ts', {
    '../supabaseClient': { supabase: {} },
    '../../constants/featureFlags': flags,
    './vtoEligibility': eligibility,
    './vtoLiveGarment': { DEFAULT_LIVE_VTO_SUPPORTED_CATEGORIES: ['top'] },
  });
  const n = control.normalizeVtoRemoteConfig;
  assert.equal(control.DISABLED_VTO_REMOTE_CONFIG.outfitEnabled, false);
  assert.equal(n({ enabled: true }).outfitEnabled, false, 'rows written before this field leave it off');
  assert.equal(n({ enabled: true, outfit: { enabled: 'true' } }).outfitEnabled, false);
  assert.equal(n({ enabled: true, outfit: true }).outfitEnabled, false);
  assert.equal(n({ enabled: false, outfit: { enabled: true } }).outfitEnabled, false);
  assert.equal(n({ enabled: false, outfit: { enabled: true } }).enabled, false);
  assert.equal(n({ enabled: true, outfit: { enabled: true } }).outfitEnabled, true);
  assert.deepEqual(plain(n({ enabled: true, outfit: { enabled: true } }).outfitBottomCategories), ['pants', 'skirt']);
  assert.deepEqual(plain(n({ enabled: true, outfit: { enabled: true, bottomCategories: ['Skirt'] } }).outfitBottomCategories), ['skirt']);
});

// ── Selection ────────────────────────────────────────────────────────────────

test('selection: slots are derived from category, never chosen by the screen', () => {
  assert.equal(selection.deriveVtoOutfitSlot(SHIRT, GATES_ON), 'top');
  assert.equal(selection.deriveVtoOutfitSlot(TROUSER, GATES_ON), 'bottom');
  assert.equal(selection.deriveVtoOutfitSlot(DRESS, GATES_ON), 'full_body');
  assert.equal(selection.deriveVtoOutfitSlot({ ...SHIRT, category: 'sneakers' }, GATES_ON), null);
  assert.equal(selection.deriveVtoOutfitSlot(TROUSER, { ...GATES_ON, bottomCategories: ['skirt'] }), null);
});

test('selection: top + bottom resolves to ONE outfit request', () => {
  let s = selection.EMPTY_VTO_OUTFIT_SELECTION;
  s = selection.placeVtoOutfitGarment(s, SHIRT, GATES_ON).selection;
  s = selection.placeVtoOutfitGarment(s, OWNED_JEANS, GATES_ON).selection;
  const plan = selection.resolveVtoOutfitRequestPlan(s, GATES_ON);
  assert.equal(plan.kind, 'outfit');
  assert.equal(plan.top.productRef, 'prod_shirt');
  assert.equal(plan.bottom.source.closetItemId, OWNED_JEANS.source.closetItemId);
});

test('selection: a one-piece replaces top and bottom, and the replacement is reported', () => {
  let s = selection.placeVtoOutfitGarment(selection.EMPTY_VTO_OUTFIT_SELECTION, SHIRT, GATES_ON).selection;
  s = selection.placeVtoOutfitGarment(s, TROUSER, GATES_ON).selection;
  const placed = selection.placeVtoOutfitGarment(s, DRESS, GATES_ON);
  assert.equal(placed.ok, true);
  assert.deepEqual(plain(placed.replaced.map((g) => g.productRef).sort()), ['prod_shirt', 'prod_trouser']);
  assert.equal(placed.selection.top, null);
  assert.equal(placed.selection.bottom, null);
  const plan = selection.resolveVtoOutfitRequestPlan(placed.selection, GATES_ON);
  assert.equal(plan.kind, 'single');
  assert.equal(plan.slot, 'full_body');
  // And a top placed over a dress replaces the dress.
  const back = selection.placeVtoOutfitGarment(placed.selection, SHIRT, GATES_ON);
  assert.deepEqual(plain(back.replaced.map((g) => g.productRef)), ['prod_dress']);
});

test('selection: a bottom alone is never sent and never gets a fabricated top', () => {
  const s = selection.placeVtoOutfitGarment(selection.EMPTY_VTO_OUTFIT_SELECTION, TROUSER, GATES_ON).selection;
  const plan = selection.resolveVtoOutfitRequestPlan(s, GATES_ON);
  assert.equal(plan.kind, 'needs_top');
  assert.equal(s.top, null);
});

test('selection: replace, remove and return are explicit', () => {
  let s = selection.placeVtoOutfitGarment(selection.EMPTY_VTO_OUTFIT_SELECTION, SHIRT, GATES_ON).selection;
  s = selection.placeVtoOutfitGarment(s, TROUSER, GATES_ON).selection;
  const replaced = selection.placeVtoOutfitGarment(s, OWNED_JEANS, GATES_ON);
  assert.deepEqual(plain(replaced.replaced.map((g) => g.productRef)), ['prod_trouser']);
  const removed = selection.removeVtoOutfitGarment(replaced.selection, 'bottom');
  assert.equal(removed.bottom, null);
  assert.equal(selection.resolveVtoOutfitRequestPlan(removed, GATES_ON).kind, 'single');
});

test('selection: with the outfit switch off, behaviour is exactly single-garment', () => {
  let s = selection.placeVtoOutfitGarment(selection.EMPTY_VTO_OUTFIT_SELECTION, SHIRT, GATES_OFF).selection;
  assert.equal(selection.placeVtoOutfitGarment(s, TROUSER, GATES_OFF).reason, 'outfit_unavailable');
  s = selection.placeVtoOutfitGarment(s, DRESS, GATES_OFF).selection;
  assert.equal(s.top, null);
  assert.equal(selection.resolveVtoOutfitRequestPlan({ top: SHIRT, bottom: TROUSER, fullBody: null }, GATES_OFF).kind, 'unavailable');
});

test('selection: at most one photo-sourced garment per outfit', () => {
  const s = selection.placeVtoOutfitGarment(selection.EMPTY_VTO_OUTFIT_SELECTION, INLINE_TOP, GATES_ON).selection;
  assert.equal(selection.placeVtoOutfitGarment(s, INLINE_SKIRT, GATES_ON).reason, 'inline_limit');
});

test('selection: key is order-insensitive and identity-based', () => {
  const a = { top: SHIRT, bottom: TROUSER, fullBody: null };
  const b = { top: { ...SHIRT, imageUrl: 'https://cdn.example.com/other.jpg' }, bottom: TROUSER, fullBody: null };
  assert.equal(selection.vtoOutfitSelectionKey(a), selection.vtoOutfitSelectionKey(b));
  assert.notEqual(selection.vtoOutfitSelectionKey(a), selection.vtoOutfitSelectionKey({ ...a, bottom: OWNED_JEANS }));
});

// ── Build 42 skirt convergence (VTO2-D03, Workstream G) ───────────────────────
// The client mirror of the server's skirt rule, through the real selection
// module. The server matrix is supabase/functions/vto-generate/vtoOutfit.test.ts
// (B42-G); the shared category corpus is pinned on both halves by
// __tests__/vtoContractParity.test.js.

const skirt = (category, n = 1) => ({ productRef: `prod_skirt_${n}`, imageUrl: `https://cdn.example.com/skirt-${n}.jpg`, category, brand: 'D', commerceSource: 'x' });

test('B42-G selection: every recognised skirt form is a bottom that pairs with a top as ONE outfit', () => {
  for (const [i, form] of ['skirt', 'skirts', 'Midi Skirt', 'denim miniskirt', 'boho maxiskirt', 'tennis skort', 'skorts'].entries()) {
    const garment = skirt(form, i);
    assert.equal(selection.deriveVtoOutfitSlot(garment, GATES_ON), 'bottom', form);
    let s = selection.placeVtoOutfitGarment(selection.EMPTY_VTO_OUTFIT_SELECTION, SHIRT, GATES_ON).selection;
    s = selection.placeVtoOutfitGarment(s, garment, GATES_ON).selection;
    const plan = selection.resolveVtoOutfitRequestPlan(s, GATES_ON);
    assert.equal(plan.kind, 'outfit', form);
    assert.equal(plan.bottom.productRef, garment.productRef, form);
  }
});

test('B42-G selection: trousers, shorts and jeans keep pairing as bottoms', () => {
  for (const category of ['wool trousers', 'denim shorts', 'slim jeans']) {
    assert.equal(selection.deriveVtoOutfitSlot({ ...TROUSER, category }, GATES_ON), 'bottom', category);
  }
});

test('B42-G selection: shared-taxonomy strings that mention a skirt keep their own slot', () => {
  assert.equal(selection.deriveVtoOutfitSlot(skirt('skirt dress'), GATES_ON), 'full_body');
  assert.equal(selection.deriveVtoOutfitSlot(skirt('silk blouse and skirt set'), GATES_ON), 'top');
  assert.equal(selection.deriveVtoOutfitSlot(skirt('skirt suit'), GATES_ON), null);
});

test('B42-G selection: a skirt and a one-piece never combine; each replacement is reported', () => {
  let s = selection.placeVtoOutfitGarment(selection.EMPTY_VTO_OUTFIT_SELECTION, DRESS, GATES_ON).selection;
  const placed = selection.placeVtoOutfitGarment(s, skirt('a-line skirt'), GATES_ON);
  assert.equal(placed.ok, true);
  assert.deepEqual(plain(placed.replaced.map((g) => g.productRef)), ['prod_dress']);
  assert.equal(placed.selection.fullBody, null);
  assert.equal(selection.resolveVtoOutfitRequestPlan(placed.selection, GATES_ON).kind, 'needs_top');
  s = selection.placeVtoOutfitGarment(placed.selection, DRESS, GATES_ON);
  assert.deepEqual(plain(s.replaced.map((g) => g.productRef)), ['prod_skirt_1']);
});

test('B42-G selection: missing, unknown and unsupported categories are refused', () => {
  for (const category of [undefined, null, '', '   ', 'garment', 'kilt', 'sarong', 'tutu', 'sneakers', 'leather handbag']) {
    const g = { ...skirt('x'), category };
    assert.equal(selection.deriveVtoOutfitSlot(g, GATES_ON), null, String(category));
    assert.equal(selection.placeVtoOutfitGarment(selection.EMPTY_VTO_OUTFIT_SELECTION, g, GATES_ON).reason, 'unsupported_category', String(category));
  }
});

test('B42-G selection: a second bottom replaces the first; the selection never holds two', () => {
  let s = selection.placeVtoOutfitGarment(selection.EMPTY_VTO_OUTFIT_SELECTION, SHIRT, GATES_ON).selection;
  s = selection.placeVtoOutfitGarment(s, skirt('pleated skirt', 1), GATES_ON).selection;
  const second = selection.placeVtoOutfitGarment(s, skirt('denim skort', 2), GATES_ON);
  assert.deepEqual(plain(second.replaced.map((g) => g.productRef)), ['prod_skirt_1']);
  const third = selection.placeVtoOutfitGarment(second.selection, TROUSER, GATES_ON);
  assert.deepEqual(plain(third.replaced.map((g) => g.productRef)), ['prod_skirt_2']);
  assert.equal(third.selection.bottom.productRef, 'prod_trouser');
});

test('B42-G selection: a skirt alone needs a top, the switch off refuses it, the allowlist governs it', () => {
  const alone = selection.placeVtoOutfitGarment(selection.EMPTY_VTO_OUTFIT_SELECTION, skirt('pleated skirt'), GATES_ON).selection;
  assert.equal(selection.resolveVtoOutfitRequestPlan(alone, GATES_ON).kind, 'needs_top');
  assert.equal(alone.top, null, 'no fabricated top');
  assert.equal(selection.placeVtoOutfitGarment(selection.EMPTY_VTO_OUTFIT_SELECTION, skirt('pleated skirt'), GATES_OFF).reason, 'outfit_unavailable');
  assert.equal(selection.deriveVtoOutfitSlot(skirt('pleated skirt'), { ...GATES_ON, bottomCategories: ['pants'] }), null);
  // The client default lists skirts, but nothing turns the outfit switch on.
  assert.equal(selection.isVtoOutfitAvailable({ ...GATES_ON, buildEnabled: false }), false);
});

test('copy: no fit or size promise anywhere in outfit or studio copy', () => {
  const words = JSON.stringify([selection.VTO_OUTFIT_COPY, studio.VTO_STUDIO_SESSION_COPY]).toLowerCase();
  for (const banned of ['will fit', 'fits you', 'your size', 'true to size', 'perfect fit', 'measurement']) {
    assert.ok(!words.includes(banned), banned);
  }
});

// ── Transport ────────────────────────────────────────────────────────────────

function loadClient(invoke) {
  return loadModule('services/vto/vtoClient.ts', {
    '../supabaseClient': { supabase: { functions: { invoke } } },
    '../authenticatedFunctionSession': {
      resolveAuthenticatedFunctionSession: () => Promise.resolve({ ok: true, accessToken: 't' }),
    },
    './vtoFailures': failures,
    '../../types/vto': clientTypes,
  });
}

function successBody(requestId, extra = {}) {
  return {
    requestId, status: 'success', provider: 'mock',
    result: { dataUri: 'data:image/png;base64,AAAA', mediaType: 'image/png', width: 1, height: 1, isAiVisualization: true, latencyMs: 5 },
    ...extra,
  };
}

const OUTFIT_ECHO = {
  outfit: {
    version: 1, shape: 'top_bottom',
    garments: [
      { slot: 'top', productRef: 'prod_shirt', source: { type: 'commerce_product' } },
      { slot: 'bottom', productRef: OWNED_JEANS.productRef, source: { type: 'closet_item', closetItemId: OWNED_JEANS.source.closetItemId } },
    ],
  },
};

test('transport: a paired outfit is ONE invoke with the versioned outfit body and no `garment`', async () => {
  const bodies = [];
  const client = loadClient((_name, options) => {
    bodies.push(options.body);
    return Promise.resolve({ data: successBody('r1', OUTFIT_ECHO), error: null });
  });
  const outcome = await client.requestVtoGeneration({
    requestId: 'r1', origin: 'commerce_product', garment: SHIRT, outfitBottom: OWNED_JEANS,
    personDataUri: 'data:image/jpeg;base64,AAAA', requestGeneration: '1:1',
  }, { invoke: (n, o) => { bodies.push(o.body); return Promise.resolve({ data: successBody('r1', OUTFIT_ECHO), error: null }); }, resolveSession: () => Promise.resolve({ ok: true, accessToken: 't' }) });
  assert.equal(outcome.ok, true);
  assert.equal(bodies.length, 1);
  const body = bodies[0];
  assert.equal(body.garment, undefined);
  assert.equal(body.outfit.version, 1);
  assert.deepEqual(plain(body.outfit.garments.map((g) => g.slot)), ['top', 'bottom']);
  assert.equal(body.outfit.garments[0].garment.productRef, 'prod_shirt');
  assert.deepEqual(plain(body.outfit.garments[1].garment), { source: plain(OWNED_JEANS.source) });
});

test('transport: a single garment still sends the original contract, byte for byte', async () => {
  const bodies = [];
  const client = loadClient(() => Promise.resolve({ data: null, error: null }));
  await client.requestVtoGeneration({
    requestId: 'r1', origin: 'commerce_product', garment: SHIRT, personDataUri: 'data:image/jpeg;base64,AAAA',
  }, { invoke: (n, o) => { bodies.push(o.body); return Promise.resolve({ data: successBody('r1'), error: null }); }, resolveSession: () => Promise.resolve({ ok: true, accessToken: 't' }) });
  assert.equal(bodies[0].outfit, undefined);
  assert.equal(bodies[0].garment.productRef, 'prod_shirt');
});

test('transport: a result whose echo names a different garment is NOT this result', async () => {
  const wrong = JSON.parse(JSON.stringify(OUTFIT_ECHO));
  wrong.outfit.garments[1].source.closetItemId = 'cccccccc-dddd-4eee-8fff-000000000000';
  const variants = [
    wrong,
    { outfit: { ...OUTFIT_ECHO.outfit, version: 2 } },
    { outfit: { ...OUTFIT_ECHO.outfit, garments: [OUTFIT_ECHO.outfit.garments[0]] } },
    {}, // a server that ignored `outfit`
  ];
  for (const extra of variants) {
    const client = loadClient(() => Promise.resolve({ data: null, error: null }));
    const outcome = await client.requestVtoGeneration({
      requestId: 'r1', origin: 'commerce_product', garment: SHIRT, outfitBottom: OWNED_JEANS,
      personDataUri: 'data:image/jpeg;base64,AAAA',
    }, { invoke: () => Promise.resolve({ data: successBody('r1', extra), error: null }), resolveSession: () => Promise.resolve({ ok: true, accessToken: 't' }) });
    assert.equal(outcome.ok, false);
    assert.equal(outcome.code, 'invalid_output');
  }
});

test('transport: a user-supplied lower garment with no bytes sends nothing', async () => {
  let invoked = 0;
  const client = loadClient(() => Promise.resolve({ data: null, error: null }));
  const outcome = await client.requestVtoGeneration({
    requestId: 'r1', origin: 'elise', garment: SHIRT, outfitBottom: INLINE_SKIRT,
    personDataUri: 'data:image/jpeg;base64,AAAA',
  }, { invoke: () => { invoked += 1; return Promise.resolve({ data: null, error: null }); }, resolveSession: () => Promise.resolve({ ok: true, accessToken: 't' }) });
  assert.equal(outcome.code, 'invalid_garment_input');
  assert.equal(invoked, 0);
});

// ── Request store pass-through ───────────────────────────────────────────────

function loadStore(generate) {
  const actorContext = loadModule('services/actorContext.js');
  const store = loadModule('services/vto/vtoRequestStore.ts', {
    '../actorContext': actorContext,
    '../../types/vto': clientTypes,
    './vtoClient': { requestVtoGeneration: generate },
    './vtoEligibility': eligibility,
    './vtoFailures': failures,
    './vtoPersonInput': {
      buildVtoPersonPayload: (person) => Promise.resolve({ ok: true, dataUri: 'data:image/jpeg;base64,AAAA', transientUri: `${person.sanitizedUri}.c` }),
      releaseVtoPersonInput: () => Promise.resolve(),
    },
    './vtoTelemetry': { dimensionBucket: () => 'le1024', emitVtoEvent: () => {} },
  });
  return store;
}

const PERSON = { source: 'photo_library', sanitizedUri: 'file:///cache/p.jpg', width: 10, height: 10, metadataStripped: true, sanitizerVersion: 't' };

test('store: the lower garment reaches the transport once, with one attempt generation', async () => {
  const calls = [];
  const generate = (args) => { calls.push(args); return Promise.resolve({ ok: true, requestId: args.requestId, provider: 'mock', dataUri: 'data:image/png;base64,AAAA', mediaType: 'image/png', width: 1, height: 1, latencyMs: 1 }); };
  const store = loadStore(generate);
  store.setVtoPersonInput(PERSON, SHIRT, 'commerce_product');
  await store.startVtoGeneration({ garment: SHIRT, outfitBottom: TROUSER, origin: 'commerce_product', generate });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].outfitBottom.productRef, 'prod_trouser');
  assert.equal(store.getVtoSnapshot().status, 'success');
});

test('store: a single-garment start passes no lower garment', async () => {
  const calls = [];
  const generate = (args) => { calls.push(args); return Promise.resolve({ ok: false, code: 'unknown' }); };
  const store = loadStore(generate);
  store.setVtoPersonInput(PERSON, SHIRT, 'commerce_product');
  await store.startVtoGeneration({ garment: SHIRT, origin: 'commerce_product', generate });
  assert.equal('outfitBottom' in calls[0], false);
});

test('store: two photo-sourced garments fail closed before any transport', async () => {
  let called = 0;
  const generate = () => { called += 1; return Promise.resolve({ ok: false, code: 'unknown' }); };
  const store = loadStore(generate);
  store.setVtoPersonInput(PERSON, INLINE_TOP, 'elise');
  await store.startVtoGeneration({
    garment: INLINE_TOP, outfitBottom: INLINE_SKIRT, origin: 'elise', generate,
    loadInlineGarment: () => Promise.resolve({ ok: true, dataUri: 'data:image/jpeg;base64,AAAA' }),
  });
  assert.equal(called, 0);
  assert.equal(store.getVtoSnapshot().failure.code, 'invalid_garment_input');
});

// ── Studio session ───────────────────────────────────────────────────────────

const T0 = 1_000_000;
const RESULT = (requestId) => ({ requestId, provider: 'mock', dataUri: 'data:image/png;base64,AAAA', mediaType: 'image/png', width: 1, height: 1, isAiVisualization: true, latencyMs: 1 });

function sessionWithLooks(n) {
  let s = studio.createVtoStudioSession('actor-a', T0);
  s = studio.startVtoStudioSelection(s, { top: SHIRT, bottom: TROUSER, fullBody: null }, T0);
  for (let i = 0; i < n; i += 1) {
    const begun = studio.beginVtoStudioGeneration(s, T0 + i);
    s = studio.recordVtoStudioLook(begun.session, 'actor-a', begun.pending, RESULT(`r${i}`), T0 + i).session;
  }
  return s;
}

test('studio: comparison is pure -- the module cannot reach the VTO transport', () => {
  const source = fs.readFileSync(path.join(ROOT, 'services/vto/vtoStudioSession.ts'), 'utf8');
  for (const forbidden of ['vtoClient', 'vtoRequestStore', 'supabase', 'fetch(', 'FileSystem', 'AsyncStorage']) {
    assert.ok(!source.includes(forbidden), `vtoStudioSession must not reference ${forbidden}`);
  }
  let s = sessionWithLooks(2);
  s = studio.toggleVtoStudioCompare(s, { kind: 'look', lookId: s.looks[0].id }, T0);
  s = studio.toggleVtoStudioCompare(s, { kind: 'look', lookId: s.looks[1].id }, T0);
  const cmp = studio.resolveVtoStudioComparison(s, T0);
  assert.equal(cmp.entries.length, 2);
  assert.equal(s.pending, null, 'comparing starts no generation');
});

test('studio: comparison of different combinations names what changed', () => {
  let s = sessionWithLooks(1);
  s = studio.setVtoStudioActiveSelection(s, { top: SHIRT, bottom: OWNED_JEANS, fullBody: null }, T0);
  const begun = studio.beginVtoStudioGeneration(s, T0);
  s = studio.recordVtoStudioLook(begun.session, 'actor-a', begun.pending, RESULT('rx'), T0).session;
  s = studio.toggleVtoStudioCompare(s, { kind: 'look', lookId: s.looks[0].id }, T0);
  s = studio.toggleVtoStudioCompare(s, { kind: 'look', lookId: s.looks[1].id }, T0);
  assert.deepEqual(plain(studio.resolveVtoStudioComparison(s, T0).differingSlots), ['bottom']);
});

test('studio: a look stays bound to the selection it was requested for (garment swapped mid-flight)', () => {
  let s = studio.startVtoStudioSelection(studio.createVtoStudioSession('actor-a', T0), { top: SHIRT, bottom: TROUSER, fullBody: null }, T0);
  const begun = studio.beginVtoStudioGeneration(s, T0);
  s = studio.setVtoStudioActiveSelection(begun.session, { top: SHIRT, bottom: OWNED_JEANS, fullBody: null }, T0);
  const out = studio.recordVtoStudioLook(s, 'actor-a', begun.pending, RESULT('r1'), T0);
  assert.equal(out.recorded, true);
  assert.equal(out.look.garments.find((g) => g.slot === 'bottom').productRef, 'prod_trouser');
  assert.equal(out.look.garments.find((g) => g.slot === 'top').productUrl, 'https://shop.example.com/shirt');
});

test('studio: stale, duplicate and foreign-actor results never land', () => {
  let s = studio.startVtoStudioSelection(studio.createVtoStudioSession('actor-a', T0), { top: SHIRT, bottom: null, fullBody: null }, T0);
  const first = studio.beginVtoStudioGeneration(s, T0);
  const second = studio.beginVtoStudioGeneration(first.session, T0); // duplicate tap supersedes
  assert.equal(studio.recordVtoStudioLook(second.session, 'actor-a', first.pending, RESULT('r1'), T0).reason, 'stale');
  assert.equal(studio.recordVtoStudioLook(second.session, 'actor-b', second.pending, RESULT('r2'), T0).reason, 'wrong_actor');
  const landed = studio.recordVtoStudioLook(second.session, 'actor-a', second.pending, RESULT('r2'), T0);
  assert.equal(landed.recorded, true);
  // A cancelled generation's ticket is cleared, so its late result cannot land.
  const third = studio.beginVtoStudioGeneration(landed.session, T0);
  const cancelled = studio.settleVtoStudioPending(third.session, third.pending);
  assert.equal(studio.recordVtoStudioLook(cancelled, 'actor-a', third.pending, RESULT('r3'), T0).reason, 'stale');
});

test('studio: looks are bounded and eviction is reported for cleanup', () => {
  const s = sessionWithLooks(studio.VTO_STUDIO_MAX_LOOKS);
  const begun = studio.beginVtoStudioGeneration(s, T0);
  const out = studio.recordVtoStudioLook(begun.session, 'actor-a', begun.pending, RESULT('r-extra'), T0);
  assert.equal(out.session.looks.length, studio.VTO_STUDIO_MAX_LOOKS);
  assert.equal(out.evicted.requestId, 'r0');
});

test('studio: account switch and expiry yield an empty workspace', () => {
  const s = sessionWithLooks(2);
  const switched = studio.ensureVtoStudioSession(s, 'actor-b', T0 + 10);
  assert.equal(switched.looks.length, 0);
  assert.equal(switched.actorKey, 'actor-b');
  const same = studio.ensureVtoStudioSession(s, 'actor-a', T0 + 10);
  assert.equal(same, s);
  const expired = studio.ensureVtoStudioSession(s, 'actor-a', T0 + studio.VTO_STUDIO_SESSION_TTL_MS + 10);
  assert.equal(expired.looks.length, 0);
});

test('studio: photo reuse expires and the original-photo comparison goes with it', () => {
  let s = studio.markVtoStudioPersonAuthorized(sessionWithLooks(1), T0);
  assert.equal(studio.canReuseVtoStudioPerson(s, T0 + 1), true);
  s = studio.toggleVtoStudioCompare(s, { kind: 'original_photo' }, T0 + 1);
  assert.equal(studio.resolveVtoStudioComparison(s, T0 + 1).entries.length, 1);
  const later = T0 + studio.VTO_STUDIO_PERSON_TTL_MS + 1;
  assert.equal(studio.canReuseVtoStudioPerson(s, later), false);
  assert.equal(studio.resolveVtoStudioComparison(s, later).entries.length, 0);
  assert.equal(studio.clearVtoStudioPerson(s).compare.length, 0);
});

test('studio: return to the original selection after replacing a garment', () => {
  let s = studio.startVtoStudioSelection(studio.createVtoStudioSession('a', T0), { top: SHIRT, bottom: TROUSER, fullBody: null }, T0);
  s = studio.setVtoStudioActiveSelection(s, { top: SHIRT, bottom: OWNED_JEANS, fullBody: null }, T0);
  s = studio.revertVtoStudioToOriginal(s, T0);
  assert.equal(s.active.bottom.productRef, 'prod_trouser');
});

test('studio: a deleted Closet garment leaves both selections and every look that shows it', () => {
  let s = studio.startVtoStudioSelection(studio.createVtoStudioSession('a', T0), { top: SHIRT, bottom: OWNED_JEANS, fullBody: null }, T0);
  const begun = studio.beginVtoStudioGeneration(s, T0);
  s = studio.recordVtoStudioLook(begun.session, 'a', begun.pending, RESULT('r1'), T0).session;
  s = studio.toggleVtoStudioCompare(s, { kind: 'look', lookId: s.looks[0].id }, T0);
  const deletedId = OWNED_JEANS.source.closetItemId;
  s = studio.pruneVtoStudioDeletedGarments(
    s,
    (g) => g.source?.closetItemId !== deletedId,
    (g) => g.closetItemId !== deletedId,
  );
  assert.equal(s.active.bottom, null);
  assert.equal(s.original.bottom, null);
  assert.equal(s.looks.length, 0);
  assert.equal(s.compare.length, 0);
});

// ── Sheet hook: useVtoSheetOutfit ────────────────────────────────────────────
//
// The real hook, the real selection/session/store modules; only I/O is stubbed
// (Closet read, owned-media resolution, the request store snapshot, the actor).

const { createRenderer, runModule, settle } = require('./helpers/componentRenderer');

function sheetHookWorld({ gates }) {
  const env = { actorKey: 'actor-a', gates, closetReads: 0, snap: { status: 'ready', result: null, person: { sanitizedUri: 'file:///p.jpg' } } };
  const r = createRenderer();
  const react = { ...r.runtimeModules.react, useSyncExternalStore: (_subscribe, get) => get() };
  react.default = react;
  const actorScope = {
    currentActorScopeKey: () => env.actorKey,
    captureActorScope: () => ({ actorId: env.actorKey, key: env.actorKey }),
    isActorScopeCurrent: (scope) => scope.key === env.actorKey,
  };
  const studioStore = loadModule('services/vto/vtoStudioSessionStore.ts', {
    '../actorScope': actorScope,
    '../../types/vto': clientTypes,
    './vtoOutfitSelection': selection,
    './vtoStudioSession': studio,
  });
  const CLOSET = [
    { id: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff', title: 'Jeans', category: 'denim jeans', thumbnailUri: null },
    { id: 'cccccccc-cccc-4ddd-8eee-ffffffffffff', title: 'Tee', category: 'cotton tee', thumbnailUri: null },
  ];
  const hooks = runModule('hooks/useVtoOutfit.ts', {
    ...r.runtimeModules,
    react,
    './useVtoOutfitGates': { useVtoOutfitGates: () => env.gates },
    '../services/actorScope': actorScope,
    '../services/closetLibrary': { loadClosetTyped: async () => { env.closetReads += 1; return { ok: true, items: CLOSET }; } },
    '../services/closetItemProjection': { getClosetItemProjections: (items) => items },
    '../services/vto/vtoOwnedGarment': {
      ownedClosetVtoCategory: (item) => item.category,
      resolveOwnedClosetVtoInput: async () => ({ ok: true, garment: OWNED_JEANS }),
    },
    '../services/vto/vtoOutfitSelection': selection,
    '../services/vto/vtoStudioSession': studio,
    '../services/vto/vtoStudioSessionStore': studioStore,
    '../services/vto/vtoRequestStore': { getVtoSnapshot: () => env.snap, subscribeToVto: () => () => {} },
    '../types/vto': clientTypes,
  });
  let out = null;
  function Probe({ garment, initialBottom }) { out = hooks.useVtoSheetOutfit(garment, initialBottom); return null; }
  const render = (garment = SHIRT, initialBottom = null) => { r.render(r.jsx(Probe, { garment, initialBottom })); return out; };
  const RESULT = (id) => ({ requestId: id, dataUri: 'data:image/png;base64,AAAA', mediaType: 'image/png', width: 1, height: 1 });
  return { env, render, studioStore, RESULT, get out() { return out; } };
}

test('sheet hook, gates closed: no tray, no bottom, no Closet read, no Studio look', async () => {
  const w = sheetHookWorld({ gates: GATES_OFF });
  let out = w.render();
  await settle();
  out = w.render();
  assert.equal(out.trayEnabled, false);
  assert.equal(out.outfitBottom, undefined);
  assert.equal(w.env.closetReads, 0, 'nothing is read while the gates are closed');
  w.env.snap = { ...w.env.snap, status: 'generating' }; w.render();
  w.env.snap = { ...w.env.snap, status: 'success', result: w.RESULT('r1') }; w.render();
  assert.equal(w.studioStore.getVtoStudioSession().looks.length, 0);
});

test('sheet hook, gates open: owned bottom becomes the second garment; success lands ONE look with both pieces', async () => {
  const w = sheetHookWorld({ gates: GATES_ON });
  w.render(); await settle(); let out = w.render();
  assert.equal(out.trayEnabled, true);
  assert.deepEqual(out.candidates.map((c) => c.id), ['bbbbbbbb-cccc-4ddd-8eee-ffffffffffff'], 'only lower-slot Closet pieces are offered');
  out.chooseBottom(out.candidates[0]);
  await settle(); out = w.render();
  assert.equal(out.outfitBottom.productRef, OWNED_JEANS.productRef);

  w.env.snap = { ...w.env.snap, status: 'preparing' }; w.render();
  w.env.snap = { ...w.env.snap, status: 'generating' }; w.render();
  w.env.snap = { ...w.env.snap, status: 'success', result: w.RESULT('r1') }; w.render();
  w.render();
  const looks = w.studioStore.getVtoStudioSession().looks;
  assert.equal(looks.length, 1, 'one generation, one look; a re-render does not duplicate it');
  assert.deepEqual(plain(looks[0].garments.map((g) => [g.slot, g.kind])), [['top', 'commerce'], ['bottom', 'closet']]);

  out.removeBottom(); out = w.render();
  assert.equal(out.outfitBottom, undefined, 'Remove returns the sheet to the single-garment request');
});

test('sheet hook: a failed or cancelled generation lands nothing and clears its ticket', async () => {
  const w = sheetHookWorld({ gates: GATES_ON });
  w.render(); await settle(); w.render();
  for (const terminal of ['failed', 'cancelled']) {
    w.env.snap = { ...w.env.snap, status: 'generating', result: null }; w.render();
    w.env.snap = { ...w.env.snap, status: terminal }; w.render();
    assert.equal(w.studioStore.getVtoStudioSession().pending, null, terminal);
  }
  assert.equal(w.studioStore.getVtoStudioSession().looks.length, 0);
});

test('sheet hook: an account switch mid-generation drops the late result', async () => {
  const w = sheetHookWorld({ gates: GATES_ON });
  w.render(); await settle(); w.render();
  w.env.snap = { ...w.env.snap, status: 'generating' }; w.render();
  w.env.actorKey = 'actor-b';
  w.env.snap = { ...w.env.snap, status: 'success', result: w.RESULT('r-late') }; w.render();
  assert.equal(w.studioStore.getVtoStudioSession().looks.length, 0, "actor B never sees actor A's look");
  w.env.actorKey = 'actor-a';
  assert.equal(w.studioStore.getVtoStudioSession().looks.length, 0, 'and actor A gets a fresh, empty workspace back');
});

test('sheet hook (VTO 2.1): a bottom chosen on another surface arrives pre-selected, only when it is a valid bottom and the tray is open', async () => {
  const on = sheetHookWorld({ gates: GATES_ON });
  on.render(SHIRT, TROUSER); await settle();
  assert.equal(on.render(SHIRT, TROUSER).outfitBottom.productRef, TROUSER.productRef);
  // A non-bottom passed as the bottom is ignored, never forced into the slot.
  const wrong = sheetHookWorld({ gates: GATES_ON });
  wrong.render(SHIRT, DRESS); await settle();
  assert.equal(wrong.render(SHIRT, DRESS).outfitBottom, undefined);
  // Gates closed: nothing is pre-selected.
  const off = sheetHookWorld({ gates: GATES_OFF });
  off.render(SHIRT, TROUSER); await settle();
  assert.equal(off.render(SHIRT, TROUSER).outfitBottom, undefined);
  // The customer can still remove it.
  const out = on.render(SHIRT, TROUSER);
  out.removeBottom();
  assert.equal(on.render(SHIRT, TROUSER).outfitBottom, undefined);
});

test('sheet hook: a launched bottom or one-piece never opens the tray', async () => {
  const w = sheetHookWorld({ gates: GATES_ON });
  assert.equal(w.render(DRESS).trayEnabled, false);
  assert.equal(w.render(TROUSER).trayEnabled, false);
});

test('sheet wiring: the tray renders only inside the pre-generate branch, and the gate stays the only generate path', () => {
  const sheet = fs.readFileSync(path.join(ROOT, 'components/vto/VirtualTryOnSheet.tsx'), 'utf8');
  // VTO 2.1: the sheet may be opened with a bottom chosen elsewhere (Recreate a look).
  assert.match(sheet, /const outfit = useVtoSheetOutfit\(garment, initialOutfitBottom\);/);
  assert.match(sheet, /useVirtualTryOn\(\{ review, garment, origin, devScenario, loadInlineGarment, outfitBottom: outfit\.outfitBottom \}\)/);
  assert.match(sheet, /\{outfit\.trayEnabled \? \(\s*<VtoOutfitTray/);
  const hook = fs.readFileSync(path.join(ROOT, 'hooks/useVtoOutfit.ts'), 'utf8');
  assert.doesNotMatch(hook, /startVtoGeneration|retryVtoGeneration|requestVtoGeneration|vtoClient/, 'the hook observes; it never generates');
});
