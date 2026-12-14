// VTO Evolution 2.1 -- Outfit Transfer inspiration pieces and candidate ranking.
// Expected outcomes are written by hand from what is true about each case.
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
const selection = loadModule('services/vto/vtoOutfitSelection.ts', { '../../types/vto': types, './vtoEligibility': eligibility });
const look = loadModule('services/vto/vtoLookComposition.ts', { '../../types/vto': types, './vtoEligibility': eligibility, './vtoOutfitSelection': selection });
const insp = loadModule('services/vto/vtoInspiration.ts', {
  '../../types/vto': types, './vtoEligibility': eligibility, './vtoLookComposition': look, './vtoOutfitSelection': selection,
});

const GATES = { buildEnabled: true, remoteEnabled: true, supportedCategories: ['top', 'outerwear', 'blazer', 'dress'], bottomCategories: ['pants', 'skirt'] };
const ID = (n) => `aaaaaaaa-bbbb-4ccc-8ddd-${String(n).padStart(12, '0')}`;
const owned = (n, category) => ({ productRef: `closet_item:${ID(n)}`, imageUrl: '', category, brand: null, commerceSource: null, source: { type: 'closet_item', closetItemId: ID(n) } });
const product = (ref, category) => ({ productRef: ref, imageUrl: `https://cdn.example.com/${ref}.jpg`, category, brand: 'Brand', commerceSource: 'serper' });

const DETECTIONS = [
  { candidateId: 'c-shoes', category: 'footwear', subtype: 'leather loafers', bounds: { x: 0.3, y: 0.85, width: 0.2, height: 0.1 } },
  { candidateId: 'c-trousers', category: 'pants', subtype: 'black wide-leg trousers', bounds: { x: 0.3, y: 0.5, width: 0.3, height: 0.35 } },
  { candidateId: 'c-blazer', category: 'blazer', subtype: 'cream wool blazer', bounds: { x: 0.25, y: 0.15, width: 0.4, height: 0.35 } },
  { candidateId: 'c-blazer', category: 'blazer', subtype: 'duplicate' },
  { candidateId: '', category: 'top' },
];

test('detections become pieces top-to-bottom, deduplicated, each with NO garment', () => {
  const pieces = insp.inspirationPiecesFromDetections(DETECTIONS);
  assert.deepEqual(pieces.map((p) => p.pieceId), ['c-blazer', 'c-trousers', 'c-shoes']);
  for (const p of pieces) { assert.equal(p.garment, null); assert.equal(p.origin, 'none'); }
  assert.equal(pieces[0].label, 'cream wool blazer');
});

test('pieces carry nothing from the photo: no bounds, pixels or person fields', () => {
  const keys = new Set(insp.inspirationPiecesFromDetections(DETECTIONS).flatMap((p) => Object.keys(p)));
  assert.deepEqual([...keys].sort(), ['category', 'garment', 'identity', 'label', 'origin', 'pieceId']);
});

test('extraction alone is a styling plan: nothing is visualizable until the customer chooses', () => {
  const out = look.composeVtoLook(insp.inspirationPiecesFromDetections(DETECTIONS), GATES);
  assert.equal(out.visualizable, false);
  assert.equal(out.label, 'styling_only');
});

test('options: Closet first, then commerce; wrong-slot items are not offered; owned are alternatives', () => {
  const [blazer] = insp.inspirationPiecesFromDetections(DETECTIONS);
  const options = insp.rankInspirationPieceOptions(blazer, {
    owned: [owned(1, 'black trousers'), owned(2, 'white shirt'), owned(3, 'navy wool blazer')],
    commerce: [{ garment: product('cream_blazer', 'cream blazer'), match: 'similar' }, { garment: product('jeans', 'jeans'), match: 'similar' }],
  });
  assert.deepEqual(plain(options.map((o) => [o.origin, o.garment.productRef, o.identity])), [
    ['owned', `closet_item:${ID(3)}`, 'alternative'], // same category + shared "wool"
    ['owned', `closet_item:${ID(2)}`, 'alternative'], // same slot (top)
    ['commerce', 'cream_blazer', 'alternative'],
  ]);
  assert.deepEqual(plain(options[0].reasons), ['same_category', 'shared_descriptor']);
});

test('a verified exact commerce match ranks first in its group and is the only exact', () => {
  const [blazer] = insp.inspirationPiecesFromDetections(DETECTIONS);
  const options = insp.rankInspirationPieceOptions(blazer, {
    owned: [],
    commerce: [{ garment: product('similar', 'blazer'), match: 'similar' }, { garment: product('exact', 'blazer'), match: 'exact' }],
  });
  assert.deepEqual(plain(options.map((o) => [o.garment.productRef, o.identity])), [['exact', 'exact'], ['similar', 'alternative']]);
});

test('provenance is enforced: a "commerce" Closet item and an "owned" product are both dropped', () => {
  const [blazer] = insp.inspirationPiecesFromDetections(DETECTIONS);
  const sneaky = { ...owned(9, 'blazer'), commerceSource: 'serper' };
  const options = insp.rankInspirationPieceOptions(blazer, { owned: [product('p', 'blazer')], commerce: [{ garment: sneaky, match: 'exact' }] });
  assert.deepEqual(plain(options), []);
});

test('accessories and shoes get no options; they stay advisory', () => {
  const pieces = insp.inspirationPiecesFromDetections(DETECTIONS);
  const shoes = pieces.find((p) => p.pieceId === 'c-shoes');
  assert.deepEqual(plain(insp.rankInspirationPieceOptions(shoes, { owned: [owned(4, 'sneakers')], commerce: [] })), []);
});

test('options are bounded', () => {
  const [blazer] = insp.inspirationPiecesFromDetections(DETECTIONS);
  const many = Array.from({ length: 20 }, (_, i) => owned(100 + i, 'blazer'));
  assert.equal(insp.rankInspirationPieceOptions(blazer, { owned: many, commerce: [] }).length, insp.VTO_INSPIRATION_MAX_OPTIONS);
});

test('choosing: only an offered option for that piece; other pieces untouched; null clears', () => {
  const pieces = insp.inspirationPiecesFromDetections(DETECTIONS);
  const offered = insp.rankInspirationPieceOptions(pieces[0], { owned: [owned(3, 'blazer')], commerce: [] });
  const smuggled = { garment: product('elsewhere', 'blazer'), origin: 'commerce', identity: 'exact', reasons: [] };
  assert.equal(insp.chooseInspirationPieceOption(pieces, 'c-blazer', smuggled, offered).reason, 'not_offered');
  assert.equal(insp.chooseInspirationPieceOption(pieces, 'nope', offered[0], offered).reason, 'unknown_piece');
  // A caller cannot upgrade an offered alternative to exact.
  const upgraded = insp.chooseInspirationPieceOption(pieces, 'c-blazer', { ...offered[0], identity: 'exact' }, offered);
  assert.equal(upgraded.pieces[0].identity, 'alternative');
  assert.deepEqual(plain(upgraded.pieces.slice(1)), plain(pieces.slice(1)));
  const cleared = insp.chooseInspirationPieceOption(upgraded.pieces, 'c-blazer', null, offered);
  assert.equal(cleared.pieces[0].garment, null);
});

test('end-to-end: blazer from Closet + trousers from commerce is a RECONSTRUCTED paired look', () => {
  let pieces = insp.inspirationPiecesFromDetections(DETECTIONS);
  const bo = insp.rankInspirationPieceOptions(pieces[0], { owned: [owned(3, 'blazer')], commerce: [] });
  pieces = insp.chooseInspirationPieceOption(pieces, 'c-blazer', bo[0], bo).pieces;
  const to = insp.rankInspirationPieceOptions(pieces[1], { owned: [], commerce: [{ garment: product('wide', 'wide-leg trousers'), match: 'similar' }] });
  pieces = insp.chooseInspirationPieceOption(pieces, 'c-trousers', to[0], to).pieces;
  const out = look.composeVtoLook(pieces, GATES);
  assert.equal(out.requestPlan.kind, 'outfit');
  assert.equal(out.label, 'reconstructed');
  assert.deepEqual(plain(out.pieces.map((p) => [p.pieceId, p.status])), [
    ['c-blazer', 'owned_alternative'], ['c-trousers', 'similar_alternative'], ['c-shoes', 'unsupported'],
  ]);
});

test('module is pure and never reaches the photo, transport, storage or a model', () => {
  const code = fs.readFileSync(path.join(ROOT, 'services/vto/vtoInspiration.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /vtoClient|vtoRequestStore|startVtoGeneration|supabase|fetch\(|AsyncStorage|FileSystem|base64|imageBase64|Date\.now|Math\.random/i);
  assert.doesNotMatch(JSON.stringify(insp.VTO_INSPIRATION_COPY), /%|percent|exact fit|perfect|guarantee/i);
});
