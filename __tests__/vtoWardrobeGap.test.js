// VTO Evolution 2.1 -- Wardrobe Gap visualization (PR-C).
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
  const sandbox = { console, exports: mod.exports, module: mod, URL, process: { env: {} }, __DEV__: false,
    require: (s) => { if (Object.prototype.hasOwnProperty.call(requireMap, s)) return requireMap[s]; throw new Error(`Unexpected import in ${relative}: ${s}`); } };
  vm.createContext(sandbox);
  new vm.Script(out, { filename: relative }).runInContext(sandbox);
  return mod.exports;
}
const plain = (v) => JSON.parse(JSON.stringify(v));
const types = loadModule('types/vto.ts');
const eligibility = loadModule('services/vto/vtoEligibility.ts', { '../../types/vto': types });
const sel = loadModule('services/vto/vtoOutfitSelection.ts', { '../../types/vto': types, './vtoEligibility': eligibility });
const look = loadModule('services/vto/vtoLookComposition.ts', { '../../types/vto': types, './vtoEligibility': eligibility, './vtoOutfitSelection': sel });
const gap = loadModule('services/vto/vtoWardrobeGap.ts', { '../../types/vto': types, './vtoLookComposition': look, './vtoOutfitSelection': sel });

const GATES = { buildEnabled: true, remoteEnabled: true, supportedCategories: ['top', 'outerwear', 'blazer', 'dress'], bottomCategories: ['pants', 'skirt'] };
const ID = (n) => `aaaaaaaa-bbbb-4ccc-8ddd-${String(n).padStart(12, '0')}`;
const owned = (n, category) => ({ productRef: `closet_item:${ID(n)}`, imageUrl: '', category, brand: null, commerceSource: null, source: { type: 'closet_item', closetItemId: ID(n) } });
const JACKET = { productRef: 'jacket', imageUrl: 'https://cdn.example.com/jacket.jpg', category: 'denim jacket', brand: 'B', commerceSource: 'serper' };
const CLOSET = { c1: owned(1, 'white t-shirt'), c2: owned(2, 'black trousers'), c3: owned(3, 'skirt'), c4: owned(4, 'loafers') };
const resolve = (id) => CLOSET[id] ?? null;

const META = {
  contractVersion: 'elise_complete_the_look_v1',
  mode: 'wardrobe',
  looks: [
    { lookId: 'casual', occasion: 'casual', ownedItems: [{ candidateId: 'c1', role: 'base' }, { candidateId: 'c2', role: 'bottom' }, { candidateId: 'c4', role: 'shoe' }],
      missingRoles: [], missingPieceCodes: [], missingCategoryHints: [], missingEvidenceIsExhaustive: false },
    { lookId: 'smart', occasion: 'smart_casual', ownedItems: [{ candidateId: 'c3', role: 'bottom' }], missingRoles: ['shoe'],
      missingPieceCodes: ['missing_shoe'], missingCategoryHints: ['shoes'], missingEvidenceIsExhaustive: true },
    { lookId: 'evening', occasion: 'evening', ownedItems: [{ candidateId: 'gone', role: 'bottom' }], missingRoles: ['bottom'],
      missingPieceCodes: ['missing_bottom'], missingCategoryHints: ['trousers'], missingEvidenceIsExhaustive: false },
    { lookId: 'fourth', occasion: 'casual', ownedItems: [], missingRoles: [], missingEvidenceIsExhaustive: false },
  ],
};

test('parse: strict contract; at most three looks; unknown roles/occasions dropped; exhaustive only when true', () => {
  const looks = gap.parseCompleteTheLookMetadata(META);
  assert.deepEqual(plain(looks.map((l) => l.lookId)), ['casual', 'smart', 'evening']);
  assert.equal(looks[1].missingEvidenceIsExhaustive, true);
  assert.equal(looks[2].missingEvidenceIsExhaustive, false);
  assert.deepEqual(plain(gap.parseCompleteTheLookMetadata({ ...META, contractVersion: 'v9' })), []);
  assert.deepEqual(plain(gap.parseCompleteTheLookMetadata(null)), []);
  const odd = gap.parseCompleteTheLookMetadata({ contractVersion: 'elise_complete_the_look_v1', looks: [
    { lookId: 'x', occasion: 'gala', ownedItems: [], missingRoles: [] },
    { lookId: 'y', occasion: 'casual', ownedItems: [{ candidateId: 'c1', role: 'hat' }, { candidateId: '', role: 'base' }], missingRoles: ['cape', 'shoe'], missingEvidenceIsExhaustive: 'yes' },
  ] });
  assert.deepEqual(plain(odd), [{ lookId: 'y', occasion: 'casual', ownedItems: [], missingRoles: ['shoe'], missingEvidenceIsExhaustive: false }]);
});

test('candidates: purchase + resolved owned pieces; statuses truthful; shoes advisory; never more than three', () => {
  const cands = gap.buildVtoWardrobeGapCandidates({ purchase: JACKET, looks: gap.parseCompleteTheLookMetadata(META), resolveOwned: resolve, gates: GATES });
  assert.equal(cands.length, 3);
  const [casual, smart, evening] = cands;
  // Jacket (outer) is the anchor; the t-shirt underneath is an extra layer.
  assert.deepEqual(plain(casual.composition.pieces.map((p) => [p.pieceId, p.status, p.reason, p.visualized])), [
    ['purchase', 'exact_product', null, true],
    ['owned_0', 'unsupported', 'extra_layer', false],
    ['owned_1', 'confirmed_owned', null, true],
    ['owned_2', 'unsupported', 'not_visualizable', false],
  ]);
  assert.equal(casual.composition.requestPlan.kind, 'outfit');
  assert.equal(casual.composition.label, 'reconstructed');
  assert.deepEqual(plain(casual.ownedClosetItemIds), [ID(1), ID(2), ID(4)]);
  assert.deepEqual(plain(smart.composition.pieces.map((p) => p.status)), ['exact_product', 'confirmed_owned', 'missing']);
  assert.deepEqual(plain(smart.rationale), ['built_on_purchase', 'uses_owned_pieces', 'needs_missing_piece']);
  // Unresolved owned ref is dropped and disclosed, never substituted.
  assert.equal(evening.unresolvedOwnedRefs, 1);
  assert.deepEqual(plain(evening.ownedClosetItemIds), []);
  assert.ok(evening.rationale.includes('owned_reference_unavailable'));
  assert.equal(evening.composition.requestPlan.kind, 'single', 'jacket alone; no bottom invented');
});

test('a resolver that returns a non-Closet garment is treated as unresolved (no ownership from elsewhere)', () => {
  const sneaky = () => ({ ...JACKET, productRef: 'other' });
  const [first] = gap.buildVtoWardrobeGapCandidates({ purchase: JACKET, looks: gap.parseCompleteTheLookMetadata(META), resolveOwned: sneaky, gates: GATES });
  assert.equal(first.unresolvedOwnedRefs, 3);
  assert.ok(first.composition.pieces.every((p) => !['confirmed_owned', 'owned_alternative'].includes(p.status)));
});

test('the purchase must be a commerce product (not a Closet item, not a device-local photo)', () => {
  const looks = gap.parseCompleteTheLookMetadata(META);
  assert.deepEqual(plain(gap.buildVtoWardrobeGapCandidates({ purchase: owned(9, 'jacket'), looks, resolveOwned: resolve, gates: GATES })), []);
  const inline = { ...JACKET, source: { type: 'user_supplied_garment', contentHash: 'a'.repeat(64), contentHashVersion: 'sha256-normalized-v1' } };
  assert.deepEqual(plain(gap.buildVtoWardrobeGapCandidates({ purchase: inline, looks, resolveOwned: resolve, gates: GATES })), []);
});

test('selection: only the chosen, visualizable look; building candidates generated nothing', () => {
  const cands = gap.buildVtoWardrobeGapCandidates({ purchase: JACKET, looks: gap.parseCompleteTheLookMetadata(META), resolveOwned: resolve, gates: GATES });
  const picked = gap.selectVtoWardrobeGapLook(cands, 'smart');
  assert.equal(sel.vtoOutfitSelectionKey(picked.composition.selection), `top=commerce:jacket|bottom=closet_item:${ID(3)}`);
  assert.equal(gap.selectVtoWardrobeGapLook(cands, 'nope'), null);
  const code = fs.readFileSync(path.join(ROOT, 'services/vto/vtoWardrobeGap.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /vtoClient|vtoRequestStore|startVtoGeneration|supabase|fetch\(|AsyncStorage|watchlist|price|stock|sponsor|blackOwned|Math\.random|Date\.now/i);
});

test('copy: no percentage, price, stock, sponsorship or fit claim; scoped vs exhaustive missing', () => {
  const all = JSON.stringify(gap.VTO_WARDROBE_GAP_COPY);
  assert.doesNotMatch(all, /%|\$|in stock|sponsored|partner|perfect|fits you|true to size/i);
  assert.notEqual(gap.VTO_WARDROBE_GAP_COPY.missingScoped, gap.VTO_WARDROBE_GAP_COPY.missingExhaustive);
});
