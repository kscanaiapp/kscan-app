// VTO Evolution 2.1 -- look composition (Outfit Transfer / Wardrobe Gap /
// Replacement core).
//
// The scenario table below is the deterministic evaluation set the directive
// asks for (§26). Every expected outcome was written by hand from what is TRUE
// about the look -- which pieces can be shown, what each piece honestly is --
// and not by running the implementation. The module is the shipping
// TypeScript, transpiled into a sandbox whose only imports are listed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
function loadModule(relative, requireMap = {}) {
  const out = ts.transpileModule(fs.readFileSync(path.join(ROOT, relative), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  const sandbox = {
    console, exports: mod.exports, module: mod, URL, Promise, process: { env: {} }, __DEV__: false,
    require: (s) => {
      if (Object.prototype.hasOwnProperty.call(requireMap, s)) return requireMap[s];
      throw new Error(`Unexpected import in ${relative}: ${s}`);
    },
  };
  vm.createContext(sandbox);
  new vm.Script(out, { filename: relative }).runInContext(sandbox);
  return mod.exports;
}
const plain = (v) => JSON.parse(JSON.stringify(v));

const types = loadModule('types/vto.ts');
const eligibility = loadModule('services/vto/vtoEligibility.ts', { '../../types/vto': types });
const selection = loadModule('services/vto/vtoOutfitSelection.ts', { '../../types/vto': types, './vtoEligibility': eligibility });
const look = loadModule('services/vto/vtoLookComposition.ts', {
  '../../types/vto': types,
  './vtoEligibility': eligibility,
  './vtoOutfitSelection': selection,
});

const GATES_ON = {
  buildEnabled: true, remoteEnabled: true,
  supportedCategories: ['top', 'outerwear', 'blazer', 'dress'],
  bottomCategories: ['pants', 'skirt'],
};
const GATES_OFF = { ...GATES_ON, remoteEnabled: false };

// ── Garments (the things a customer can actually CHOOSE) ────────────────────
const commerce = (ref, category, extra = {}) => ({
  productRef: ref, imageUrl: `https://cdn.example.com/${ref}.jpg`, category, brand: 'Brand', commerceSource: 'x', ...extra,
});
const owned = (id, category) => ({
  productRef: `closet_item:${id}`, imageUrl: '', category, brand: null, commerceSource: null,
  source: { type: 'closet_item', closetItemId: id },
});
const inline = (hash, category) => ({
  productRef: 'inline', imageUrl: '', category, brand: null, commerceSource: null,
  source: { type: 'user_supplied_garment', contentHash: hash.repeat(64), contentHashVersion: 'sha256-normalized-v1' },
});
const ID = (n) => `aaaaaaaa-bbbb-4ccc-8ddd-${String(n).padStart(12, '0')}`;

const CREAM_BLAZER = commerce('cream_blazer', 'cream wool blazer');
const NAVY_BLAZER = commerce('navy_blazer', 'navy blazer');
const OWNED_BLACK_TROUSERS = owned(ID(1), 'black trousers');
const OWNED_WHITE_SHIRT = owned(ID(2), 'white oxford shirt');
const OWNED_DENIM = owned(ID(3), 'denim jeans');
const OWNED_MIDI_SKIRT = owned(ID(4), 'skirt');
const COMMERCE_SIMILAR_TROUSERS = commerce('similar_trousers', 'wide-leg trousers');
const SLIP_DRESS = commerce('slip_dress', 'silk slip dress');

const piece = (pieceId, category, garment, origin, identity = 'exact', extra = {}) => ({
  pieceId, category, label: pieceId, garment, origin, identity, ...extra,
});

// ── Scenario table (§26) ─────────────────────────────────────────────────────
// expect.statuses: pieceId -> [status, reason, visualized]
const SCENARIOS = [
  {
    name: 'one inspirational upper garment, the exact product chosen',
    pieces: [piece('blazer', 'blazer', CREAM_BLAZER, 'commerce', 'exact')],
    expect: { visualizable: true, label: 'exact', plan: 'single', statuses: { blazer: ['exact_product', null, true] } },
  },
  {
    name: 'upper + lower: commerce blazer with the customer\'s own black trousers standing in',
    pieces: [
      piece('blazer', 'cream blazer', CREAM_BLAZER, 'commerce', 'exact'),
      piece('trousers', 'black trousers', OWNED_BLACK_TROUSERS, 'owned', 'alternative'),
    ],
    expect: {
      visualizable: true, label: 'reconstructed', plan: 'outfit',
      statuses: { blazer: ['exact_product', null, true], trousers: ['owned_alternative', null, true] },
    },
  },
  {
    name: 'a dress alone is a full-body single request',
    pieces: [piece('dress', 'slip dress', SLIP_DRESS, 'commerce', 'exact')],
    expect: { visualizable: true, label: 'exact', plan: 'single', statuses: { dress: ['exact_product', null, true] } },
  },
  {
    name: 'multiple detected garments: blazer, shirt, trousers, loafers, bag -- one top is shown, the rest is styling',
    pieces: [
      piece('shirt', 'white shirt', OWNED_WHITE_SHIRT, 'owned', 'alternative'),
      piece('blazer', 'blazer', CREAM_BLAZER, 'commerce', 'exact'),
      piece('trousers', 'trousers', OWNED_BLACK_TROUSERS, 'owned', 'alternative'),
      piece('loafers', 'leather loafers', null, 'none'),
      piece('bag', 'tote bag', null, 'none'),
    ],
    expect: {
      visualizable: true, label: 'reconstructed', plan: 'outfit',
      statuses: {
        // The blazer is the outer layer and defines the look; the shirt under it
        // cannot be a second top in one request.
        blazer: ['exact_product', null, true],
        shirt: ['unsupported', 'extra_layer', false],
        trousers: ['owned_alternative', null, true],
        loafers: ['unsupported', 'not_visualizable', false],
        bag: ['unsupported', 'not_visualizable', false],
      },
    },
  },
  {
    name: 'ambiguous category ("set", "outfit") is not guessed into a slot',
    pieces: [piece('set', 'matching set', commerce('set', 'matching set'), 'commerce', 'exact')],
    expect: { visualizable: false, label: 'styling_only', plan: 'empty', statuses: { set: ['unsupported', 'not_visualizable', false] } },
  },
  {
    name: 'missing Closet match: nothing chosen for the trousers -> blazer alone is shown, trousers unresolved',
    pieces: [
      piece('blazer', 'blazer', CREAM_BLAZER, 'commerce', 'exact'),
      piece('trousers', 'black trousers', null, 'none'),
    ],
    expect: {
      visualizable: true, label: 'reconstructed', plan: 'single',
      statuses: { blazer: ['exact_product', null, true], trousers: ['unresolved', 'not_chosen', false] },
    },
  },
  {
    name: 'similar alternative is never labelled exact',
    pieces: [
      piece('blazer', 'cream blazer', NAVY_BLAZER, 'commerce', 'alternative'),
      piece('trousers', 'trousers', COMMERCE_SIMILAR_TROUSERS, 'commerce', 'alternative'),
    ],
    expect: {
      visualizable: true, label: 'reconstructed', plan: 'outfit',
      statuses: { blazer: ['similar_alternative', null, true], trousers: ['similar_alternative', null, true] },
    },
  },
  {
    name: 'contradictory product identity: a "blazer" piece offered a pair of jeans is refused, not slotted',
    pieces: [piece('blazer', 'blazer', OWNED_DENIM, 'owned', 'alternative')],
    expect: { visualizable: false, label: 'styling_only', plan: 'empty', statuses: { blazer: ['unresolved', 'slot_mismatch', false] } },
  },
  {
    name: 'skirt description: an owned skirt with a commerce top is a paired outfit',
    pieces: [
      piece('top', 'blazer', CREAM_BLAZER, 'commerce', 'exact'),
      piece('skirt', 'skirt', OWNED_MIDI_SKIRT, 'owned', 'exact'),
    ],
    expect: {
      visualizable: true, label: 'exact', plan: 'outfit',
      statuses: { top: ['exact_product', null, true], skirt: ['confirmed_owned', null, true] },
    },
  },
  {
    name: 'unsupported accessories only: a styling plan, never a generation',
    pieces: [
      piece('necklace', 'gold necklace', null, 'none'),
      piece('heels', 'heels', null, 'none'),
    ],
    expect: {
      visualizable: false, label: 'styling_only', plan: 'empty',
      statuses: { necklace: ['unsupported', 'not_visualizable', false], heels: ['unsupported', 'not_visualizable', false] },
    },
  },
  {
    name: 'layered outfit: dress + trousers conflict -> the dress is shown, trousers stay advisory (never evicted)',
    pieces: [
      piece('dress', 'dress', SLIP_DRESS, 'commerce', 'exact'),
      piece('trousers', 'trousers', OWNED_BLACK_TROUSERS, 'owned', 'alternative'),
    ],
    expect: {
      visualizable: true, label: 'reconstructed', plan: 'single',
      statuses: { dress: ['exact_product', null, true], trousers: ['unsupported', 'slot_conflict', false] },
    },
  },
  {
    name: 'invalid media: an http (not https) commerce garment is refused before it can be slotted',
    pieces: [piece('blazer', 'blazer', commerce('bad', 'blazer', { imageUrl: 'http://cdn.example.com/bad.jpg' }), 'commerce', 'exact')],
    expect: { visualizable: false, label: 'styling_only', plan: 'empty', statuses: { blazer: ['unresolved', 'unsafe_media', false] } },
  },
  {
    name: 'a bottom alone is never visualized and no top is invented',
    pieces: [piece('trousers', 'trousers', OWNED_BLACK_TROUSERS, 'owned', 'exact')],
    expect: { visualizable: false, label: 'styling_only', plan: 'needs_top', statuses: { trousers: ['confirmed_owned', null, false] } },
  },
  {
    name: 'a "owned" claim without a Closet source is refused (no ownership from an image)',
    pieces: [piece('blazer', 'blazer', CREAM_BLAZER, 'owned', 'exact')],
    expect: { visualizable: false, label: 'styling_only', plan: 'empty', statuses: { blazer: ['unresolved', 'ownership_unverified', false] } },
  },
  {
    name: 'a commerce claim on a Closet item is refused (no mixing provenance)',
    pieces: [piece('shirt', 'shirt', OWNED_WHITE_SHIRT, 'commerce', 'exact')],
    expect: { visualizable: false, label: 'styling_only', plan: 'empty', statuses: { shirt: ['unresolved', 'ownership_unverified', false] } },
  },
  {
    name: 'Complete the Look gap: anchor + owned trousers + a missing shoe role',
    pieces: [
      piece('anchor', 'navy blazer', NAVY_BLAZER, 'anchor', 'exact'),
      piece('trousers', 'trousers', OWNED_BLACK_TROUSERS, 'owned', 'exact'),
      piece('shoe', 'footwear', null, 'none', 'exact', { missing: true }),
    ],
    expect: {
      visualizable: true, label: 'reconstructed', plan: 'outfit',
      statuses: {
        anchor: ['exact_product', null, true],
        trousers: ['confirmed_owned', null, true],
        shoe: ['missing', 'gap', false],
      },
    },
  },
  {
    name: 'two device-local garments: the second is refused (inline limit)',
    pieces: [
      piece('top', 'blouse', inline('a', 'silk blouse'), 'user_supplied', 'exact'),
      piece('skirt', 'skirt', inline('b', 'skirt'), 'user_supplied', 'exact'),
    ],
    expect: {
      visualizable: true, label: 'reconstructed', plan: 'single',
      statuses: { top: ['exact_product', null, true], skirt: ['unresolved', 'inline_limit', false] },
    },
  },
];

for (const scenario of SCENARIOS) {
  test(`§26 ${scenario.name}`, () => {
    const out = look.composeVtoLook(scenario.pieces, GATES_ON);
    assert.equal(out.visualizable, scenario.expect.visualizable, 'visualizable');
    assert.equal(out.label, scenario.expect.label, 'label');
    assert.equal(out.requestPlan.kind, scenario.expect.plan, 'request plan');
    const got = Object.fromEntries(out.pieces.map((p) => [p.pieceId, [p.status, p.reason, p.visualized]]));
    assert.deepEqual(plain(got), scenario.expect.statuses);
    // Caller order is preserved in the report.
    assert.deepEqual(out.pieces.map((p) => p.pieceId), scenario.pieces.map((p) => p.pieceId));
  });
}

// ── Cross-cutting measures (§26) ─────────────────────────────────────────────

test('§26 false exact-match claims: no scenario with an alternative, gap or advisory piece is labelled exact', () => {
  for (const scenario of SCENARIOS) {
    const out = look.composeVtoLook(scenario.pieces, GATES_ON);
    const allItself = out.pieces.every((p) => ['exact_product', 'confirmed_owned'].includes(p.status) && p.visualized);
    if (out.label === 'exact') assert.ok(allItself, scenario.name);
  }
});

test('§26 candidate identity preservation: the selection holds exactly the chosen garments, unmodified', () => {
  const out = look.composeVtoLook([
    piece('blazer', 'blazer', CREAM_BLAZER, 'commerce', 'exact'),
    piece('trousers', 'trousers', OWNED_BLACK_TROUSERS, 'owned', 'alternative'),
  ], GATES_ON);
  assert.deepEqual(plain(out.selection.top), plain(CREAM_BLAZER));
  assert.deepEqual(plain(out.selection.bottom), plain(OWNED_BLACK_TROUSERS));
  assert.equal(out.selectionKey, `top=commerce:cream_blazer|bottom=closet_item:${ID(1)}`);
});

test('§26 owned-item grounding: only Closet-sourced garments are ever reported as owned', () => {
  for (const scenario of SCENARIOS) {
    const out = look.composeVtoLook(scenario.pieces, GATES_ON);
    for (const p of out.pieces) {
      if (p.status === 'confirmed_owned' || p.status === 'owned_alternative') {
        const input = scenario.pieces.find((x) => x.pieceId === p.pieceId);
        assert.equal(input.garment.source.type, 'closet_item', `${scenario.name}: ${p.pieceId}`);
      }
    }
  }
});

test('outfit control off: a paired look degrades to styling, never to a sequential second request', () => {
  const out = look.composeVtoLook([
    piece('blazer', 'blazer', CREAM_BLAZER, 'commerce', 'exact'),
    piece('trousers', 'trousers', OWNED_BLACK_TROUSERS, 'owned', 'exact'),
  ], GATES_OFF);
  // With the outfit gates closed a bottom cannot be placed at all; the top
  // alone is still a valid single-garment request.
  assert.equal(out.requestPlan.kind, 'single');
  assert.equal(out.pieces.find((p) => p.pieceId === 'trousers').visualized, false);
  assert.equal(out.label, 'reconstructed');
});

test('a look is bounded: pieces beyond the cap are not composed and the look cannot be exact', () => {
  const many = Array.from({ length: 10 }, (_, i) => piece(`p${i}`, 'gold necklace', null, 'none'));
  many[0] = piece('blazer', 'blazer', CREAM_BLAZER, 'commerce', 'exact');
  const out = look.composeVtoLook(many, GATES_ON);
  assert.equal(out.pieces.length, look.VTO_LOOK_MAX_PIECES);
  assert.equal(out.truncated, 2);
  assert.notEqual(out.label, 'exact');
});

test('determinism: the same input gives the same output; input order changes nothing but report order', () => {
  const a = SCENARIOS[3].pieces;
  const b = [...a].reverse();
  const outA = look.composeVtoLook(a, GATES_ON);
  const outB = look.composeVtoLook(b, GATES_ON);
  assert.deepEqual(plain(look.composeVtoLook(a, GATES_ON)), plain(outA));
  assert.equal(outA.selectionKey, outB.selectionKey);
});

test('the module is pure: no transport, storage, model, clock or randomness', () => {
  const code = fs.readFileSync(path.join(ROOT, 'services/vto/vtoLookComposition.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /vtoClient|vtoRequestStore|startVtoGeneration|supabase|fetch\(|AsyncStorage|FileSystem|Date\.now|Math\.random|gemini/i);
  assert.deepEqual(
    [...code.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]).sort(),
    ['../../types/vto', './vtoEligibility', './vtoOutfitSelection'],
  );
});

test('copy makes no fit, size or exactness promise beyond the label', () => {
  const all = JSON.stringify(look.VTO_LOOK_COPY);
  assert.doesNotMatch(all, /perfect|guarantee|true to size|exact fit|fits you|will fit|measurement/i);
});

// ── Part G: VTO 2.1 experience controls ──────────────────────────────────────

test('Part G: each 2.1 experience is an independent, default-OFF switch nested under outfits', () => {
  const control = loadModule('services/vto/vtoFeatureControl.ts', {
    '../supabaseClient': { supabase: {} },
    '../../constants/featureFlags': { VTO_CONFIG_KEY: 'vto_generation' },
    './vtoEligibility': eligibility,
    './vtoLiveGarment': { DEFAULT_LIVE_VTO_SUPPORTED_CATEGORIES: ['top'] },
  });
  const n = control.normalizeVtoRemoteConfig;
  const OFF = { outfitTransfer: false, garmentReplacement: false, wardrobeGap: false, resultAwareStyling: false };
  assert.deepEqual(plain(control.DISABLED_VTO_REMOTE_CONFIG.experiences), OFF);
  // Rows written before the field exist, and today's rows, leave all off.
  assert.deepEqual(plain(n({ enabled: true, outfit: { enabled: true } }).experiences), OFF);
  const all = { outfitTransfer: true, garmentReplacement: true, wardrobeGap: true, resultAwareStyling: true };
  // Dependency chain: an experience cannot be on while outfits or VTO are off.
  assert.deepEqual(plain(n({ enabled: true, outfit: { enabled: false, experiences: all } }).experiences), OFF);
  assert.deepEqual(plain(n({ enabled: false, outfit: { enabled: true, experiences: all } }).experiences), OFF);
  // Independence: one switch moves one experience.
  assert.deepEqual(plain(n({ enabled: true, outfit: { enabled: true, experiences: { wardrobeGap: true } } }).experiences),
    { ...OFF, wardrobeGap: true });
  // Truthy-but-not-true never opens anything.
  assert.deepEqual(plain(n({ enabled: true, outfit: { enabled: true, experiences: { outfitTransfer: 'true', garmentReplacement: 1 } } }).experiences), OFF);
  assert.deepEqual(plain(n({ enabled: true, outfit: { enabled: true, experiences: [true] } }).experiences), OFF);
  // An experience never widens generation.
  const on = n({ enabled: true, outfit: { enabled: true, experiences: all } });
  assert.deepEqual(plain(on.outfitBottomCategories), ['pants', 'skirt']);
  assert.deepEqual(plain(on.supportedCategories), plain(n({ enabled: true }).supportedCategories));
});
