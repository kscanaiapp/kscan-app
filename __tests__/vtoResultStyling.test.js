// VTO Evolution 2.1 -- Elise result-aware styling (metadata only) + entry readiness (PR-D).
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
  const sandbox = { console, exports: mod.exports, module: mod, process: { env: {} }, __DEV__: false,
    require: (s) => { if (Object.prototype.hasOwnProperty.call(requireMap, s)) return requireMap[s]; throw new Error(`Unexpected import in ${relative}: ${s}`); } };
  vm.createContext(sandbox);
  new vm.Script(out, { filename: relative }).runInContext(sandbox);
  return mod.exports;
}
const plain = (v) => JSON.parse(JSON.stringify(v));
const rs = loadModule('services/vto/vtoResultStyling.ts', { './vtoFeatureControl': {}, './vtoStudioSession': {} });

const SECRET_URI = 'data:image/png;base64,SECRETPIXELS';
const LOOK = {
  id: 'look_s1_1', requestId: 'req-123', selectionKey: 'top=commerce:p|bottom=closet_item:x',
  garments: [
    { slot: 'top', identity: 'commerce:p', productRef: 'p', brand: 'Maison <b>Ivo</b>\n', productUrl: 'https://shop.example/p?tracking=1', kind: 'commerce', closetItemId: null },
    { slot: 'bottom', identity: 'closet_item:x', productRef: 'closet_item:x', brand: 'Owned Brand', productUrl: null, kind: 'closet', closetItemId: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001' },
  ],
  dataUri: SECRET_URI, mediaType: 'image/png', width: 1, height: 1, isAiVisualization: true, createdAtMs: 5,
};

test('context is metadata only: no image, media, link, Closet id, request id or product ref', () => {
  const ctx = rs.buildVtoLookStylingContext(LOOK);
  assert.deepEqual(plain(ctx), {
    version: 1, isAiVisualization: true,
    pieces: [{ slot: 'top', kind: 'considering', brand: 'Maison Ivo' }, { slot: 'bottom', kind: 'owned', brand: null }],
  });
  const text = JSON.stringify(ctx) + rs.buildVtoLookStylingDraft(ctx);
  for (const leak of ['SECRETPIXELS', 'base64', 'data:', 'https://', 'req-123', 'aaaaaaaa-', 'closet_item:', 'tracking', '<', '\n']) {
    assert.ok(!text.includes(leak), `leaked ${JSON.stringify(leak)}`);
  }
});

test('draft states grounding distinctions and makes no fit/size claim', () => {
  const draft = rs.buildVtoLookStylingDraft(rs.buildVtoLookStylingContext(LOOK));
  assert.equal(draft, "How would you style this try-on look: a top I'm considering (Maison Ivo) and a bottom from my Closet? It's an AI visualization, so please don't judge fit or size from it.");
  const own = rs.buildVtoLookStylingDraft({ version: 1, isAiVisualization: true, pieces: [{ slot: 'full_body', kind: 'own_photo', brand: null }] });
  assert.match(own, /a one-piece from my own photo\?/);
});

test('entry readiness: an operator switch alone never surfaces an unmounted journey', () => {
  const ALL_ON = { outfitTransfer: true, garmentReplacement: true, wardrobeGap: true, resultAwareStyling: true };
  // With the real table, every switch on surfaces ONLY mounted journeys: explore_wardrobe
  // stays hidden however its switch is set.
  assert.deepEqual(plain(rs.resolveVto21EntryActions({ outfitAvailable: true, experiences: ALL_ON, looksInSession: 2 })), ['recreate_look', 'style_item', 'compare_looks']);
  assert.deepEqual(plain(rs.resolveVto21EntryActions({ outfitAvailable: false, experiences: ALL_ON, looksInSession: 2 })), []);
  assert.deepEqual(plain(rs.resolveVto21EntryActions({ outfitAvailable: true, experiences: ALL_ON, looksInSession: 0 })), ['recreate_look']);
  assert.deepEqual(plain(rs.resolveVto21EntryActions({ outfitAvailable: true, experiences: { ...ALL_ON, outfitTransfer: false }, looksInSession: 0 })), []);
  const allMounted = { recreate_look: true, style_item: true, explore_wardrobe: true, compare_looks: true };
  const OFF = { outfitTransfer: false, garmentReplacement: false, wardrobeGap: false, resultAwareStyling: false };
  assert.deepEqual(plain(rs.resolveVto21EntryActions({ outfitAvailable: true, experiences: OFF, looksInSession: 1, mounted: allMounted })), ['compare_looks']);
  assert.deepEqual(plain(rs.resolveVto21EntryActions({ outfitAvailable: true, experiences: { ...OFF, wardrobeGap: true }, looksInSession: 0, mounted: allMounted })), ['explore_wardrobe']);
  assert.deepEqual(plain(rs.resolveVto21EntryActions({ outfitAvailable: true, experiences: ALL_ON, looksInSession: 1, mounted: allMounted })),
    ['recreate_look', 'style_item', 'explore_wardrobe', 'compare_looks']);
});

test('the mounted table is honest about what has landed', () => {
  // recreate_look (Scanner result entry, vtoOutfitTransferJourney) and style_item (Studio look ->
  // Elise composer, vtoLookEliseStylingJourney) are mounted; explore_wardrobe is not yet.
  assert.deepEqual(plain(rs.VTO_21_JOURNEYS_MOUNTED), { recreate_look: true, style_item: true, explore_wardrobe: false, compare_looks: true });
});

test('module never reaches a model, transport or image API', () => {
  const code = fs.readFileSync(path.join(ROOT, 'services/vto/vtoResultStyling.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /dataUri|supabase|fetch\(|stylechat|gemini|invoke\(|FileSystem|AsyncStorage/i);
});
