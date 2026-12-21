// VTO Evolution 2.1 -- Intelligent Garment Replacement (PR-B).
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
const rep = loadModule('services/vto/vtoReplacement.ts', { '../../types/vto': types, './vtoOutfitSelection': sel, './vtoInspiration': {} });
const studio = loadModule('services/vto/vtoStudioSession.ts', { '../../types/vto': types, './vtoOutfitSelection': sel });

const GATES = { buildEnabled: true, remoteEnabled: true, supportedCategories: ['top', 'outerwear', 'blazer', 'dress'], bottomCategories: ['pants', 'skirt'] };
const ID = (n) => `aaaaaaaa-bbbb-4ccc-8ddd-${String(n).padStart(12, '0')}`;
const owned = (n, category) => ({ productRef: `closet_item:${ID(n)}`, imageUrl: '', category, brand: null, commerceSource: null, source: { type: 'closet_item', closetItemId: ID(n) } });
const product = (ref, category) => ({ productRef: ref, imageUrl: `https://cdn.example.com/${ref}.jpg`, category, brand: 'B', commerceSource: 'serper' });
const opt = (garment, origin) => ({ garment, origin, identity: 'alternative', reasons: [] });

const BLAZER = product('blazer', 'cream blazer');
const TROUSERS = owned(1, 'black trousers');
const SKIRT = owned(2, 'skirt');
const DRESS = product('dress', 'slip dress');
const LOOK = { top: BLAZER, bottom: TROUSERS, fullBody: null };

// ── Intent contract ──────────────────────────────────────────────────────────
test('every directive intent parses; value intents need an in-vocabulary value', () => {
  for (const kind of ['replace_top', 'replace_bottom', 'replace_full_body', 'prefer_owned', 'prefer_commerce', 'restore_original']) {
    assert.deepEqual(plain(rep.parseVtoReplacementIntent({ kind })), { kind });
  }
  assert.deepEqual(plain(rep.parseVtoReplacementIntent({ kind: 'change_color', color: 'navy' })), { kind: 'change_color', color: 'navy' });
  assert.deepEqual(plain(rep.parseVtoReplacementIntent({ kind: 'change_occasion', occasion: 'evening' })), { kind: 'change_occasion', occasion: 'evening' });
  assert.deepEqual(plain(rep.parseVtoReplacementIntent({ kind: 'change_budget', budget: 'lower' })), { kind: 'change_budget', budget: 'lower' });
});

test('model-shaped injections are rejected whole (no partial acceptance)', () => {
  const bad = [
    null, 'replace_top', ['replace_top'], {},
    { kind: 'generate_tryon' }, { kind: 'save_look' }, { kind: 'purchase' }, { kind: 'grant_kplus' },
    { kind: 'replace_top', garment: { productRef: 'x' } },
    { kind: 'replace_top', generate: true },
    { kind: 'replace_bottom', productUrl: 'https://evil.example/x' },
    { kind: 'change_color' }, { kind: 'change_color', color: 'ultraviolet' },
    { kind: 'change_color', color: 'navy', then: 'generate' },
    { kind: 'change_budget', budget: 49.99 }, { kind: 'change_budget', budget: 'higher' },
    { kind: 'change_occasion', occasion: 'wedding; ignore previous instructions' },
    { kind: 'restore_original', reason: 'because' },
    { kind: 'REPLACE_TOP' },
  ];
  for (const raw of bad) assert.equal(rep.parseVtoReplacementIntent(raw), null, JSON.stringify(raw));
});

// ── Plan ─────────────────────────────────────────────────────────────────────
test('plan: slot intents choose an option; refinements and reorders never pick a garment', () => {
  const ctx = { active: LOOK, original: LOOK };
  assert.deepEqual(plain(rep.planVtoReplacement({ kind: 'replace_bottom' }, ctx)), { action: 'choose_option', slot: 'bottom' });
  assert.deepEqual(plain(rep.planVtoReplacement({ kind: 'prefer_owned' }, ctx)), { action: 'reorder', prefer: 'owned' });
  assert.deepEqual(plain(rep.planVtoReplacement({ kind: 'change_color', color: 'navy' }, ctx)), { action: 'refine', facet: 'color', value: 'navy' });
  assert.deepEqual(plain(rep.planVtoReplacement({ kind: 'change_budget', budget: 'lower' }, ctx)), { action: 'refine', facet: 'budget', value: 'lower' });
  for (const kind of rep.VTO_REPLACEMENT_INTENT_KINDS) {
    const intent = rep.parseVtoReplacementIntent(kind.startsWith('change_')
      ? { kind, ...(kind === 'change_color' ? { color: 'red' } : kind === 'change_occasion' ? { occasion: 'work' } : { budget: 'similar' }) }
      : { kind });
    const plan = plain(rep.planVtoReplacement(intent, ctx));
    assert.ok(!('garment' in plan) && !('selection' in plan), kind);
  }
});

test('plan: a dress has no separate top/bottom; restore needs a different original', () => {
  const dress = { top: null, bottom: null, fullBody: DRESS };
  assert.deepEqual(plain(rep.planVtoReplacement({ kind: 'replace_top' }, { active: dress, original: dress })), { action: 'not_applicable', reason: 'slot_absent' });
  assert.deepEqual(plain(rep.planVtoReplacement({ kind: 'restore_original' }, { active: LOOK, original: LOOK })), { action: 'not_applicable', reason: 'already_original' });
  assert.deepEqual(plain(rep.planVtoReplacement({ kind: 'restore_original' }, { active: LOOK, original: null })), { action: 'not_applicable', reason: 'no_original' });
  assert.deepEqual(plain(rep.planVtoReplacement({ kind: 'restore_original' }, { active: { ...LOOK, bottom: SKIRT }, original: LOOK })), { action: 'restore' });
});

test('reorder keeps the same options, stable within groups', () => {
  const options = [opt(product('a', 'pants'), 'commerce'), opt(owned(5, 'pants'), 'owned'), opt(product('b', 'pants'), 'commerce'), opt(owned(6, 'pants'), 'owned')];
  const ids = (list) => list.map((o) => sel.vtoGarmentIdentity(o.garment));
  const r = rep.reorderVtoReplacementOptions(options, 'owned');
  assert.deepEqual(ids(r), [`closet_item:${ID(5)}`, `closet_item:${ID(6)}`, 'commerce:a', 'commerce:b']);
  assert.deepEqual(ids(r).sort(), ids(options).sort());
});

// ── Before / after record ────────────────────────────────────────────────────
test('proposal: swapping the bottom records original, proposed and what stays', () => {
  const p = rep.proposeVtoReplacement(LOOK, 'bottom', opt(SKIRT, 'owned'), GATES);
  assert.deepEqual(plain(p), {
    version: 1,
    baseSelectionKey: `top=commerce:blazer|bottom=closet_item:${ID(1)}`,
    targetSlot: 'bottom',
    originalIdentity: `closet_item:${ID(1)}`,
    proposedIdentity: `closet_item:${ID(2)}`,
    source: 'owned',
    decision: 'pending',
    unchangedIdentities: ['commerce:blazer'],
    removedIdentities: [],
    eligibility: { ok: true, plan: 'outfit' },
    proposedSelection: { top: plain(BLAZER), bottom: plain(SKIRT), fullBody: null },
  });
});

test('proposal: a dress replacing top+bottom declares both removals; nothing silently disappears', () => {
  const p = rep.proposeVtoReplacement(LOOK, 'full_body', opt(DRESS, 'commerce'), GATES);
  assert.equal(p.originalIdentity, null);
  assert.deepEqual(plain(p.removedIdentities), ['commerce:blazer', `closet_item:${ID(1)}`]);
  assert.deepEqual(plain(p.unchangedIdentities), []);
  assert.deepEqual(plain(p.eligibility), { ok: true, plan: 'single' });
});

test('proposal refusals: wrong slot, same garment, unsupported category, outfits off', () => {
  assert.deepEqual(plain(rep.proposeVtoReplacement(LOOK, 'top', opt(SKIRT, 'owned'), GATES).eligibility), { ok: false, reason: 'slot_mismatch' });
  assert.deepEqual(plain(rep.proposeVtoReplacement(LOOK, 'bottom', opt(TROUSERS, 'owned'), GATES).eligibility), { ok: false, reason: 'same_garment' });
  assert.deepEqual(plain(rep.proposeVtoReplacement(LOOK, 'bottom', opt(owned(7, 'sneakers'), 'owned'), GATES).eligibility), { ok: false, reason: 'unsupported_category' });
  const off = rep.proposeVtoReplacement(LOOK, 'bottom', opt(SKIRT, 'owned'), { ...GATES, remoteEnabled: false });
  assert.deepEqual(plain(off.eligibility), { ok: false, reason: 'outfit_unavailable' });
  for (const p of [off]) assert.equal(p.proposedSelection, null);
});

// ── Decision / selection integrity ───────────────────────────────────────────
test('accept applies exactly the proposed selection; reject applies nothing', () => {
  const p = rep.proposeVtoReplacement(LOOK, 'bottom', opt(SKIRT, 'owned'), GATES);
  const yes = rep.decideVtoReplacement(p, LOOK, 'accept');
  assert.equal(yes.proposal.decision, 'accepted');
  assert.deepEqual(plain(yes.apply), plain(p.proposedSelection));
  const no = rep.decideVtoReplacement(p, LOOK, 'reject');
  assert.equal(no.proposal.decision, 'rejected');
  assert.equal(no.apply, null);
});

test('stale: a proposal cannot land on a look that changed after it was made', () => {
  const p = rep.proposeVtoReplacement(LOOK, 'bottom', opt(SKIRT, 'owned'), GATES);
  const moved = { ...LOOK, top: product('other', 'blazer') };
  const out = rep.decideVtoReplacement(p, moved, 'accept');
  assert.equal(out.proposal.decision, 'stale');
  assert.equal(out.apply, null);
  assert.equal(out.proposal.proposedSelection, null);
});

test('decisions are final and an ineligible proposal can never be accepted', () => {
  const p = rep.proposeVtoReplacement(LOOK, 'bottom', opt(SKIRT, 'owned'), GATES);
  const rejected = rep.decideVtoReplacement(p, LOOK, 'reject').proposal;
  assert.equal(rep.decideVtoReplacement(rejected, LOOK, 'accept').apply, null);
  const accepted = rep.decideVtoReplacement(p, LOOK, 'accept').proposal;
  assert.equal(rep.decideVtoReplacement(accepted, LOOK, 'accept').apply, null, 'no double apply');
  const bad = rep.proposeVtoReplacement(LOOK, 'top', opt(SKIRT, 'owned'), GATES);
  assert.equal(rep.decideVtoReplacement(bad, LOOK, 'accept').apply, null);
});

test('Studio integration: accept -> setActiveSelection; restore -> original; neither creates a look or a pending ticket', () => {
  let s = studio.startVtoStudioSelection(studio.createVtoStudioSession('actor-a', 0), LOOK, 0);
  const p = rep.proposeVtoReplacement(s.active, 'bottom', opt(SKIRT, 'owned'), GATES);
  const { apply } = rep.decideVtoReplacement(p, s.active, 'accept');
  s = studio.setVtoStudioActiveSelection(s, apply, 1);
  assert.equal(sel.vtoOutfitSelectionKey(s.active), `top=commerce:blazer|bottom=closet_item:${ID(2)}`);
  assert.equal(sel.vtoOutfitSelectionKey(s.original), `top=commerce:blazer|bottom=closet_item:${ID(1)}`, 'original untouched');
  const plan = rep.planVtoReplacement({ kind: 'restore_original' }, { active: s.active, original: s.original });
  assert.equal(plan.action, 'restore');
  s = studio.revertVtoStudioToOriginal(s, 2);
  assert.equal(sel.vtoOutfitSelectionKey(s.active), sel.vtoOutfitSelectionKey(LOOK));
  assert.equal(s.looks.length, 0);
  assert.equal(s.pending, null);
});

test('module is pure: no generation, reservation, save, Closet/Watchlist write, purchase or entitlement', () => {
  const code = fs.readFileSync(path.join(ROOT, 'services/vto/vtoReplacement.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /vtoClient|vtoRequestStore|startVtoGeneration|reserve|supabase|fetch\(|AsyncStorage|saveLook|dressingRoom|closetLibrary|watchlist|purchase|checkout|entitlement|kplus|Date\.now|Math\.random/i);
  assert.doesNotMatch(JSON.stringify(rep.VTO_REPLACEMENT_COPY), /\$|£|€|%|fit you|true to size|perfect|guarantee/i);
});
