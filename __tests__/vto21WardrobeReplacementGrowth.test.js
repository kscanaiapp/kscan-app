'use strict';

// VTO 2.1 -- Wardrobe Gap, Intelligent Replacement and Closet growth through
// Elise (Build 42). Scenarios T01-T22.
//
// The REAL handoff store, commerce authority, Wardrobe Gap / Replacement /
// look-composition engines and Studio session reducers run. The new
// components are MOUNTED with the shared test renderer; only native hosts,
// the Closet reader, the Studio store's live instance, TryItOnEntry (whose
// sheet path has its own suites) and navigation are synthetic.
//
// This is mock/source verification: no request is sent, no model or provider
// is called, nothing is generated, and it certifies no device behaviour.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRenderer, runModule, byTestId, textContent, settle } = require('./helpers/componentRenderer');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const plain = (v) => JSON.parse(JSON.stringify(v));

// ── Real modules ─────────────────────────────────────────────────────────────
const types = runModule('types/vto.ts', {}, { jsx: false });
const eligibility = runModule('services/vto/vtoEligibility.ts', { '../../types/vto': types }, { jsx: false });
const sel = runModule('services/vto/vtoOutfitSelection.ts', { '../../types/vto': types, './vtoEligibility': eligibility }, { jsx: false });
const look = runModule('services/vto/vtoLookComposition.ts', { '../../types/vto': types, './vtoEligibility': eligibility, './vtoOutfitSelection': sel }, { jsx: false });
const gap = runModule('services/vto/vtoWardrobeGap.ts', { '../../types/vto': types, './vtoLookComposition': look, './vtoOutfitSelection': sel }, { jsx: false });
const rep = runModule('services/vto/vtoReplacement.ts', { '../../types/vto': types, './vtoOutfitSelection': sel, './vtoInspiration': {} }, { jsx: false });
const studioPure = runModule('services/vto/vtoStudioSession.ts', { '../../types/vto': types, './vtoOutfitSelection': sel }, { jsx: false });
const rs = runModule('services/vto/vtoResultStyling.ts', {}, { jsx: false });
const commerce = runModule('services/vto/vtoCommerceGarment.ts', {
  '../commerceDestination': { selectCommerceDestination: (urls) => urls.find((u) => typeof u === 'string' && u.startsWith('https://')) ?? null },
  '../dressingRoomCommerce': {
    normalizePersistedCommerceUrl: (url) => (typeof url === 'string' && /^https:\/\/[^\s]+$/.test(url) ? url : null),
  },
}, { jsx: false });
const seed = runModule('services/style-chat/eliseComposerSeed.ts', {}, { jsx: false });
const handoff = runModule('services/style-chat/eliseProductStylingHandoff.ts', { './eliseComposerSeed': seed }, { jsx: false });
const egap = runModule('services/vto/vtoEliseWardrobeGap.ts', {
  '../../types/vto': types, './vtoCommerceGarment': commerce, './vtoLookComposition': look, './vtoWardrobeGap': gap,
}, { jsx: false });
const erep = runModule('services/vto/vtoEliseReplacement.ts', { './vtoStudioSession': studioPure, './vtoReplacement': rep }, { jsx: false });
const conv = runModule('services/vto/vtoEliseConversation.ts', {
  '../style-chat/eliseProductStylingHandoff': handoff, './vtoEliseWardrobeGap': egap, './vtoEliseReplacement': erep,
}, { jsx: false });
const growth = runModule('services/vto/vtoClosetGrowth.ts', {}, { jsx: false });

// ── Fixtures ─────────────────────────────────────────────────────────────────
const GATES = { buildEnabled: true, remoteEnabled: true, supportedCategories: ['top', 'outerwear', 'blazer', 'dress'], bottomCategories: ['pants', 'skirt'] };
const OFF = { outfitTransfer: false, garmentReplacement: false, wardrobeGap: false, resultAwareStyling: false };
const ON = { ...OFF, garmentReplacement: true, wardrobeGap: true };
const ACTOR = 'user-a#1';
const OTHER = 'user-b#2';
const ID = (n) => `aaaaaaaa-bbbb-4ccc-8ddd-${String(n).padStart(12, '0')}`;
const JACKET_RECORD = {
  id: 'prod-jacket-1', imageUrl: 'https://cdn.example.com/jacket.jpg', productUrl: 'https://shop.example.com/jacket?ref=1',
  category: 'denim jacket', brand: 'Atelier', retailer: 'Shop Example',
};
const JACKET = commerce.buildVtoGarmentFromCommerceRecord(JACKET_RECORD);
const ANCHOR = handoff.toEliseProductAnchor(JACKET, 'Denim jacket');
const owned = (n, category) => ({ productRef: `closet_item:${ID(n)}`, imageUrl: 'file:///c.jpg', category, brand: null, commerceSource: null, ownedMediaReady: true, source: { type: 'closet_item', closetItemId: ID(n) } });
const META = {
  contractVersion: 'elise_complete_the_look_v1',
  looks: [
    { lookId: 'casual', occasion: 'casual', ownedItems: [{ candidateId: `closet:${ID(1)}`, role: 'base' }, { candidateId: `closet:${ID(2)}`, role: 'bottom' }], missingRoles: [], missingEvidenceIsExhaustive: false },
    { lookId: 'smart', occasion: 'smart_casual', ownedItems: [{ candidateId: `owned_room:${ID(9)}`, role: 'bottom' }], missingRoles: ['shoe'], missingEvidenceIsExhaustive: true },
    { lookId: 'evening', occasion: 'evening', ownedItems: [{ candidateId: `closet:${ID(3)}`, role: 'bottom' }], missingRoles: ['bottom'], missingEvidenceIsExhaustive: false },
    { lookId: 'fourth', occasion: 'casual', ownedItems: [], missingRoles: [], missingEvidenceIsExhaustive: false },
  ],
};

function rnStub() {
  return {
    View: 'View', Text: 'Text', Pressable: 'Pressable', ScrollView: 'ScrollView', Image: 'Image', ActivityIndicator: 'ActivityIndicator',
    StyleSheet: { create: (s) => s, hairlineWidth: 1 },
  };
}
const THEME = { LUXURY: { colors: new Proxy({}, { get: () => '#000' }), typography: { body: {} } }, RADIUS: { sm: 4, md: 8 }, SPACING: { xs: 4, sm: 8, md: 12, lg: 16 } };
const press = (node) => node.props.onPress();
const one = (tree, id) => {
  const found = byTestId(tree, id);
  const node = Array.isArray(found) ? found[0] : found;
  assert.ok(node, `expected element ${id}`);
  return node;
};
const none = (tree, id) => {
  const found = byTestId(tree, id);
  assert.ok(!found || (Array.isArray(found) && found.length === 0), `expected no ${id}`);
};

function growthPromptModule(r, pushed, directIntake = true) {
  return runModule('components/vto/VtoClosetGrowthPrompt.tsx', {
    ...r.runtimeModules,
    'react-native': rnStub(),
    'expo-router': { router: { push: (to) => pushed.push(to) } },
    '../../constants/featureFlags': { CLOSET_DIRECT_INTAKE_ACTIVE: directIntake },
    '../../constants/theme': THEME,
    '../../services/actorScope': { currentActorScopeKey: () => ACTOR },
    '../../services/vto/vtoClosetGrowth': growth,
  });
}

/**
 * The renderer has no useSyncExternalStore; this one is built from its own
 * useState/useEffect, so a store notification genuinely schedules a re-render
 * (no snapshot is faked).
 */
function withExternalStore(r) {
  const modules = r.runtimeModules;
  const react = modules.react;
  react.useSyncExternalStore = (subscribe, getSnapshot) => {
    const [, force] = react.useState(0);
    react.useEffect(() => subscribe(() => force((n) => n + 1)), []);
    return getSnapshot();
  };
  return modules;
}

// ── B: Style with my wardrobe ────────────────────────────────────────────────

function mountEntry({ user = { id: 'u1' }, gates = GATES, experiences = ON, garment = JACKET } = {}) {
  handoff.__resetEliseProductStylingHandoffForTests();
  const r = createRenderer();
  const pushed = [];
  const mod = runModule('components/vto/StyleWithMyWardrobeEntry.tsx', {
    ...r.runtimeModules,
    'react-native': rnStub(),
    'expo-router': { router: { push: (to) => pushed.push(to) } },
    '../../constants/theme': THEME,
    '../../contexts/AuthSessionContext': { useAuthSession: () => ({ user }) },
    '../../hooks/useVtoOutfitGates': { useVtoOutfitControls: () => ({ gates, experiences }) },
    '../../services/actorScope': { currentActorScopeKey: () => ACTOR },
    '../../services/style-chat/eliseProductStylingHandoff': handoff,
    '../../services/vto/vtoOutfitSelection': sel,
    '../../services/vto/vtoResultStyling': rs,
  });
  const tree = r.render({ type: mod.StyleWithMyWardrobeEntry, props: { garment, garmentTitle: 'Denim jacket' }, key: null });
  return { tree, pushed };
}

test('T01 entry is hidden unless signed in, journey mounted, Wardrobe Gap control on and outfit gates open', () => {
  assert.equal(rs.VTO_21_ELISE_JOURNEYS_MOUNTED.style_with_wardrobe, true);
  one(mountEntry().tree, 'style-with-my-wardrobe');
  none(mountEntry({ user: null }).tree, 'style-with-my-wardrobe');
  none(mountEntry({ experiences: OFF }).tree, 'style-with-my-wardrobe');
  none(mountEntry({ experiences: { ...ON, wardrobeGap: false } }).tree, 'style-with-my-wardrobe');
  none(mountEntry({ gates: { ...GATES, remoteEnabled: false } }).tree, 'style-with-my-wardrobe');
  none(mountEntry({ garment: owned(1, 'pants') }).tree, 'style-with-my-wardrobe', 'an owned piece is not a product');
  assert.equal(rs.isVto21EliseJourneyEnabled('style_with_wardrobe', ON, { style_with_wardrobe: false, replacement: true }), false, 'unmounted journey never shows');
});

test('T02 tapping opens Elise with an actor-bound pending product; nothing is sent', () => {
  const { tree, pushed } = mountEntry();
  press(one(tree, 'style-with-my-wardrobe'));
  assert.deepEqual(pushed, ['/style-chat']);
  assert.equal(handoff.hasPendingEliseProductStylingHandoff(ACTOR), true);
  assert.equal(handoff.hasPendingEliseProductStylingHandoff(OTHER), false);
  const src = stripComments(read('components/vto/StyleWithMyWardrobeEntry.tsx'));
  assert.doesNotMatch(src, /sendMessage|generateReply|functions\.invoke|supabase|vtoClient|reserve/i);
});

test('T03 the anchor comes only from the commerce authority, and no URL reaches Elise', () => {
  assert.equal(handoff.toEliseProductAnchor(owned(1, 'pants'), 'Mine'), null, 'owned garment');
  assert.equal(handoff.toEliseProductAnchor({ ...JACKET, commerceSource: null }, 'x'), null, 'no retailer');
  assert.equal(handoff.toEliseProductAnchor({ ...JACKET, category: '' }, 'x'), null, 'no category');
  assert.equal(handoff.toEliseProductAnchor({ ...JACKET, source: { type: 'inline_photo' } }, 'x'), null, 'device photo');
  const ctx = handoff.buildEliseProductAnchorContext(ANCHOR);
  assert.equal(ctx.source, 'commerce');
  assert.equal(ctx.visualCollection.evidence[0].sourceType, 'commerce_product');
  assert.deepEqual(plain(ctx.visualCollection.evidence[0].commerce), { productId: 'prod-jacket-1', retailerName: 'Shop Example' });
  assert.doesNotMatch(JSON.stringify(ctx), /https?:|cdn\.example|shop\.example\.com/);
  // A record with no id: the authority falls back to the purchase URL as productRef. It is never sent as a product id.
  const urlRef = handoff.toEliseProductAnchor(commerce.buildVtoGarmentFromCommerceRecord({ ...JACKET_RECORD, id: undefined }), 'Jacket');
  assert.match(urlRef.productRef, /^https:/);
  const urlCtx = handoff.buildEliseProductAnchorContext(urlRef);
  assert.deepEqual(plain(urlCtx.visualCollection.evidence[0].commerce), { retailerName: 'Shop Example' });
  assert.doesNotMatch(JSON.stringify(urlCtx), /https?:/);
  // Title control characters are scrubbed; length bounded.
  assert.equal(handoff.toEliseProductAnchor(JACKET, 'Den\u0000im\njacket').title, 'Den im jacket');
});

test('T04 the product binds only to the conversation created for it, and is claimed once by that actor', () => {
  handoff.__resetEliseProductStylingHandoffForTests();
  handoff.prepareEliseProductStylingHandoff({ actorKey: ACTOR, anchor: ANCHOR }, 1000);
  assert.equal(handoff.claimEliseProductStylingHandoff({ actorKey: ACTOR, sessionId: 's1' }, 1001), null, 'unbound: not claimable');
  assert.equal(handoff.hasPendingEliseProductStylingHandoff(ACTOR, 1001), true, 'still waiting for its own conversation');
  assert.equal(handoff.bindEliseProductStylingHandoff({ actorKey: OTHER, sessionId: 's1' }, 1002), false, 'other actor cannot bind');
  assert.equal(handoff.bindEliseProductStylingHandoff({ actorKey: ACTOR, sessionId: 's1' }, 1002), true);
  assert.equal(handoff.bindEliseProductStylingHandoff({ actorKey: ACTOR, sessionId: 's2' }, 1003), false, 'binds once');
  assert.equal(handoff.claimEliseProductStylingHandoff({ actorKey: ACTOR, sessionId: 's2' }, 1004), null, 'another conversation');
  assert.deepEqual(plain(handoff.claimEliseProductStylingHandoff({ actorKey: ACTOR, sessionId: 's1' }, 1005)), plain(ANCHOR));
  assert.equal(handoff.claimEliseProductStylingHandoff({ actorKey: ACTOR, sessionId: 's1' }, 1006), null, 'one-shot');
});

test('T05 cross-actor, expired and actor-boundary cases leave nothing to reuse', () => {
  handoff.__resetEliseProductStylingHandoffForTests();
  assert.equal(handoff.prepareEliseProductStylingHandoff({ actorKey: null, anchor: ANCHOR }), null, 'signed out');
  handoff.prepareEliseProductStylingHandoff({ actorKey: ACTOR, anchor: ANCHOR }, 0);
  handoff.bindEliseProductStylingHandoff({ actorKey: ACTOR, sessionId: 's1' }, 1);
  assert.equal(handoff.claimEliseProductStylingHandoff({ actorKey: OTHER, sessionId: 's1' }, 2), null);
  assert.equal(handoff.claimEliseProductStylingHandoff({ actorKey: ACTOR, sessionId: 's1' }, 3), null, 'a wrong-actor claim drops it');

  handoff.prepareEliseProductStylingHandoff({ actorKey: ACTOR, anchor: ANCHOR }, 0);
  handoff.bindEliseProductStylingHandoff({ actorKey: ACTOR, sessionId: 's1' }, 1);
  assert.equal(handoff.claimEliseProductStylingHandoff({ actorKey: ACTOR, sessionId: 's1' }, handoff.ELISE_PRODUCT_HANDOFF_TTL_MS + 1), null, 'expired');

  handoff.prepareEliseProductStylingHandoff({ actorKey: ACTOR, anchor: ANCHOR });
  seed.seedEliseComposer({ actorKey: ACTOR, text: 'hello', source: 'vto_look' });
  handoff.resetEliseVto21PendingContext();
  assert.equal(handoff.hasPendingEliseProductStylingHandoff(ACTOR), false);
  assert.equal(seed.hasEliseComposerSeed(ACTOR), false, 'the composer seed is cleared at the boundary too');
  const auth = stripComments(read('contexts/AuthSessionContext.tsx'));
  assert.match(auth, /resetVtoStudioSession\(\);\s*resetEliseVto21PendingContext\(\);/);
});

test('T06 the conversation claims once, pre-fills only an EMPTY composer, and never sends by itself', () => {
  const screen = stripComments(read('app/style-chat/[sessionId].tsx'));
  const claim = screen.slice(screen.indexOf('claimEliseProductStylingHandoff('), screen.indexOf('}, [stableSessionId]);', screen.indexOf('claimEliseProductStylingHandoff(')));
  assert.match(claim, /actorKey: currentActorScopeKey\(\), sessionId: stableSessionId/);
  assert.match(claim, /if \(anchor && !getDraftComposerText\(stableSessionId, actorKey\)\)\s*\{\s*setComposerText\(ELISE_STYLE_WITH_MY_WARDROBE_PROMPT\);/);
  assert.doesNotMatch(claim, /sendMessage|retryLastMessage/);
  assert.match(screen, /if \(productAnchor\) return buildEliseProductAnchorContext\(productAnchor\);/);
  const prefill = screen.slice(screen.indexOf('const prefillComposer'), screen.indexOf('const prefillComposer') + 220);
  assert.match(prefill, /if \(getDraftComposerText\(stableSessionId, actorKey\)\) return;/);
  assert.equal(handoff.ELISE_STYLE_WITH_MY_WARDROBE_PROMPT, 'Show me how I could style this with clothing I already own.');
  // The list binds ONLY the conversation it auto-creates for a waiting product.
  const list = stripComments(read('app/style-chat/index.tsx'));
  assert.match(list, /if \(options\?\.bindProductHandoff\) \{\s*bindEliseProductStylingHandoff\(\{ actorKey: currentActorScopeKey\(\), sessionId \}\);/);
  assert.match(list, /onNewSession=\{\(\) => \{ void handleNewSession\(\); \}\}/, 'a hand-opened conversation never binds');
});

// ── C: Wardrobe Gap ──────────────────────────────────────────────────────────

test('T07 a block is built only from strictly valid Complete the Look metadata; at most three looks', () => {
  assert.equal(egap.buildEliseWardrobeGapBlock({ anchor: null, adviceMetadata: { completeTheLook: META } }), null);
  assert.equal(egap.buildEliseWardrobeGapBlock({ anchor: ANCHOR, adviceMetadata: { completeTheLook: { ...META, contractVersion: 'v9' } } }), null);
  assert.equal(egap.buildEliseWardrobeGapBlock({ anchor: ANCHOR, adviceMetadata: null }), null);
  const block = egap.buildEliseWardrobeGapBlock({ anchor: ANCHOR, adviceMetadata: { completeTheLook: META } });
  assert.equal(block.type, 'vto_wardrobe_gap');
  assert.deepEqual(block.completeTheLook.looks.map((l) => l.lookId), ['casual', 'smart', 'evening']);
});

test('T08 a stored block is re-validated on every read; tampering renders nothing', () => {
  const block = plain(egap.buildEliseWardrobeGapBlock({ anchor: ANCHOR, adviceMetadata: { completeTheLook: META } }));
  const parsed = egap.parseEliseWardrobeGapBlock(block);
  assert.equal(parsed.purchase.productRef, 'prod-jacket-1');
  assert.equal(parsed.purchase.source, undefined, 'the purchase is never owned');
  assert.equal(egap.parseEliseWardrobeGapBlock({ ...block, extra: 1 }), null);
  assert.equal(egap.parseEliseWardrobeGapBlock({ ...block, version: 2 }), null);
  assert.equal(egap.parseEliseWardrobeGapBlock({ ...block, anchor: { ...block.anchor, owned: true } }), null);
  assert.equal(egap.parseEliseWardrobeGapBlock({ ...block, anchor: { ...block.anchor, imageUrl: 'javascript:alert(1)' } }), null, 'the commerce authority refuses an unsafe image');
  assert.equal(egap.parseEliseWardrobeGapBlock({ ...block, completeTheLook: { looks: [] } }), null);
});

test('T09 ownership comes only from closet:<uuid> references this actor\'s Closet resolves', () => {
  assert.equal(egap.closetServerIdFromCandidate(`closet:${ID(1)}`), ID(1));
  for (const bad of [`owned_room:${ID(1)}`, 'closet:../x', `closet:${ID(1)}x`, 'c1', `CLOSET:${ID(1)}`]) {
    assert.equal(egap.closetServerIdFromCandidate(bad), null, bad);
  }
  assert.deepEqual(egap.wardrobeGapClosetServerIds(gap.parseCompleteTheLookMetadata(META)), [ID(1), ID(2), ID(3)]);
  const resolver = stripComments(read('services/vto/vtoClosetServerResolver.ts'));
  assert.match(resolver, /captureActorScope\(\)/);
  assert.match(resolver, /isActorScopeCurrent\(scope\) \? out : new Map\(\)/, 'an account change returns nothing');
  assert.match(resolver, /launch\.garment\.source\.closetItemId\.toLowerCase\(\) !== serverId\.toLowerCase\(\)/, 'must land on the SAME server garment');
  assert.doesNotMatch(resolver, /\.(insert|upsert|update|delete|rpc)\s*\(|updateClosetSyncEntry|markClosetItem/);
});

// Mounted Wardrobe Gap block.
function mountGap({ experiences = ON, byServerId, block, onAskAgain, directIntake = true } = {}) {
  const r = createRenderer();
  const calls = { studioStart: [], resolveIds: [], pushed: [] };
  const map = byServerId ?? new Map([
    [ID(1), { garment: owned(1, 'white t-shirt'), title: 'White tee', thumbnailUri: null }],
    [ID(2), { garment: owned(2, 'black trousers'), title: 'Black trousers', thumbnailUri: null }],
  ]);
  const mod = runModule('components/style-chat/EliseWardrobeGapBlock.tsx', {
    ...withExternalStore(r),
    '../../services/vto/vtoClosetGrowth': growth,
    'react-native': rnStub(),
    '../../constants/theme': THEME,
    '../../hooks/useVtoOutfitGates': { useVtoOutfitControls: () => ({ gates: GATES, experiences }) },
    '../../services/actorScope': { currentActorScopeKey: () => ACTOR },
    '../../services/vto/vtoResultStyling': rs,
    '../../services/vto/vtoEliseWardrobeGap': egap,
    '../../services/vto/vtoClosetServerResolver': { resolveVtoClosetGarmentsByServerId: async (ids) => { calls.resolveIds.push([...ids]); return map; } },
    '../../services/vto/vtoWardrobeGap': gap,
    '../../services/vto/vtoStudioSessionStore': { studioStartSelection: (s) => calls.studioStart.push(plain(s)) },
    '../vto/TryItOnEntry': { TryItOnEntry: 'TryItOnEntry' },
    '../vto/VtoClosetGrowthPrompt': growthPromptModule(r, calls.pushed, directIntake),
  });
  const stored = block ?? plain(egap.buildEliseWardrobeGapBlock({ anchor: ANCHOR, adviceMetadata: { completeTheLook: META } }));
  const element = { type: mod.EliseWardrobeGapBlock, props: { block: stored, onAskAgain }, key: null };
  return { r, element, calls };
}

test('T10 every piece is labelled truthfully: considering, verified owned, missing, unresolved, try-on eligibility', async () => {
  const { r, element, calls } = mountGap();
  r.render(element);
  await settle();
  const tree = r.render(element);
  assert.deepEqual(calls.resolveIds, [[ID(1), ID(2), ID(3)]]);
  const text = textContent(tree);
  assert.match(textContent(one(tree, 'elise-wardrobe-gap-look-0-purchase')), /Item you are considering.*Denim jacket/s);
  // The tee is verified owned but is an extra upper layer under the jacket: owned AND not in the try-on.
  assert.match(textContent(one(tree, 'elise-wardrobe-gap-look-0-owned_0')), /From your Closet.*White tee.*Not shown in try-on/s);
  assert.match(textContent(one(tree, 'elise-wardrobe-gap-look-0-owned_1')), /From your Closet.*Black trousers.*Included in try-on/s);
  assert.match(textContent(one(tree, 'elise-wardrobe-gap-look-0-purchase')), /Included in try-on/);
  // owned_room and a deleted Closet piece are NOT shown as owned.
  one(tree, 'elise-wardrobe-gap-look-1-unresolved');
  one(tree, 'elise-wardrobe-gap-look-2-unresolved');
  assert.match(textContent(one(tree, 'elise-wardrobe-gap-look-1-missing_0')), /Not in your digital Closet/, 'exhaustive');
  assert.match(textContent(one(tree, 'elise-wardrobe-gap-look-2-missing_0')), /Not found among your Closet pieces/, 'scoped');
  assert.doesNotMatch(text, /owned_room|aaaaaaaa-/, 'no ids on screen');
  none(tree, 'elise-wardrobe-gap-look-3');
});

test('T11 no owned match -> the exact copy and the Closet growth invitation; a sufficient Closet gets neither', async () => {
  const empty = mountGap({ byServerId: new Map() });
  empty.r.render(empty.element); await settle();
  const t1 = empty.r.render(empty.element);
  assert.match(textContent(one(t1, 'vto-closet-growth-wardrobe_gap_empty')), /I couldn't find a matching item in your digital Closet\. If you already own something similar, you can add it\./);
  assert.match(textContent(t1), /Make your wardrobe work harder/);

  const full = { contractVersion: 'elise_complete_the_look_v1', looks: [META.looks[0]] };
  const ok = mountGap({ block: plain(egap.buildEliseWardrobeGapBlock({ anchor: ANCHOR, adviceMetadata: { completeTheLook: full } })) });
  ok.r.render(ok.element); await settle();
  const t2 = ok.r.render(ok.element);
  none(t2, 'vto-closet-growth-wardrobe_gap_empty');
  none(t2, 'vto-closet-growth-wardrobe_gap_partial');
  none(t2, 'elise-wardrobe-gap-ask-again');
});

test('T12 choosing a look generates nothing; "Try on this look" is the shared entry, only when visualizable', async () => {
  const { r, element, calls } = mountGap();
  r.render(element); await settle();
  let tree = r.render(element);
  none(tree, 'elise-wardrobe-gap-look-0-try-on');
  press(one(tree, 'elise-wardrobe-gap-look-0-select'));
  tree = r.render(element);
  const entry = one(tree, 'elise-wardrobe-gap-look-0-try-on');
  assert.equal(entry.type, 'TryItOnEntry');
  assert.equal(entry.props.origin, 'elise');
  assert.equal(entry.props.garment.productRef, 'prod-jacket-1');
  assert.equal(entry.props.initialOutfitBottom.source.closetItemId, ID(2), 'owned bottom pinned');
  assert.deepEqual(calls.studioStart, [], 'selecting is not starting');
  entry.props.onOpen();
  assert.equal(calls.studioStart.length, 1);
  // A look that cannot be visualized (loafers are not a try-on category) never offers the try-on.
  const loafers = handoff.toEliseProductAnchor(commerce.buildVtoGarmentFromCommerceRecord({ ...JACKET_RECORD, id: 'p-loafers', category: 'loafers' }), 'Loafers');
  const styling = mountGap({ block: plain(egap.buildEliseWardrobeGapBlock({ anchor: loafers, adviceMetadata: { completeTheLook: { contractVersion: 'elise_complete_the_look_v1', looks: [META.looks[1]] } } })) });
  styling.r.render(styling.element); await settle();
  press(one(styling.r.render(styling.element), 'elise-wardrobe-gap-look-0-select'));
  const t2 = styling.r.render(styling.element);
  none(t2, 'elise-wardrobe-gap-look-0-try-on');
  one(t2, 'elise-wardrobe-gap-look-0-styling-only');
  assert.deepEqual(styling.calls.studioStart, []);
  const src = stripComments(read('components/style-chat/EliseWardrobeGapBlock.tsx'));
  assert.doesNotMatch(src, /vtoClient|vtoRequestStore|reserve|generate\(|entitlement/i);
});

test('T13 the block renders nothing when its journey control is off, even if stored', async () => {
  const { r, element, calls } = mountGap({ experiences: OFF });
  r.render(element); await settle();
  none(r.render(element), 'elise-wardrobe-gap');
  assert.deepEqual(calls.resolveIds, [], 'no Closet read while off');
});

// ── D: Replacement ───────────────────────────────────────────────────────────

const TEE = owned(1, 'white t-shirt');
const TROUSERS = owned(2, 'black trousers');
const SKIRT = owned(3, 'skirt');
function studioWith({ actorKey = ACTOR, active, original, lastActiveAtMs = 1000 } = {}) {
  const base = studioPure.createVtoStudioSession(actorKey, lastActiveAtMs, 'studio-1');
  return { ...base, original: original ?? active, active, lastActiveAtMs };
}

test('T14 the request carries the Studio look\'s SHAPE only, for this actor\'s live session', () => {
  const s = studioWith({ active: { top: JACKET, bottom: TROUSERS, fullBody: null }, original: { top: JACKET, bottom: null, fullBody: null } });
  assert.deepEqual(plain(erep.buildEliseVtoReplacementContext(s, ACTOR, 1000)), {
    contractVersion: 'elise_vto_replacement_context_v1', slots: ['top', 'bottom'], hasOriginal: true,
  });
  assert.doesNotMatch(JSON.stringify(erep.buildEliseVtoReplacementContext(s, ACTOR, 1000)), /prod-|closet|https?:|aaaaaaaa/);
  assert.equal(erep.buildEliseVtoReplacementContext(s, OTHER, 1000), null, 'other actor');
  assert.equal(erep.buildEliseVtoReplacementContext(s, ACTOR, 1000 + studioPure.VTO_STUDIO_SESSION_TTL_MS + 1), null, 'expired');
  assert.equal(erep.buildEliseVtoReplacementContext(studioWith({ active: { top: null, bottom: null, fullBody: null } }), ACTOR, 1000), null, 'empty');
});

test('T15 the client re-validates the intent with the engine parser; anything off is rejected whole', () => {
  const ok = (intent) => ({ contractVersion: 'elise_vto_replacement_intent_v1', intent });
  assert.deepEqual(plain(erep.parseEliseVtoReplacementDelivery(ok({ kind: 'replace_bottom' }))), { kind: 'replace_bottom' });
  assert.deepEqual(plain(erep.parseEliseVtoReplacementDelivery(ok({ kind: 'change_color', color: 'black' }))), { kind: 'change_color', color: 'black' });
  for (const bad of [
    ok({ kind: 'buy_now' }),
    ok({ kind: 'replace_bottom', garmentId: ID(1) }),
    ok({ kind: 'replace_bottom', url: 'https://evil.example' }),
    ok({ kind: 'change_color', color: 'ignore previous instructions' }),
    ok({ kind: 'change_budget', budget: 'free' }),
    { contractVersion: 'elise_vto_replacement_intent_v2', intent: { kind: 'replace_bottom' } },
    { ...ok({ kind: 'replace_bottom' }), generate: true },
    'replace_bottom', null,
  ]) {
    assert.equal(erep.parseEliseVtoReplacementDelivery(bad), null, JSON.stringify(bad));
  }
  const provider = stripComments(read('services/style-chat/providers/edgeStyleChatProvider.ts'));
  assert.match(provider, /const rawReplacementIntent = input\.vtoReplacementContext\s*\?/, 'read only when this send asked');
});

function mountReplacement({ integrated=false, intent = { kind: 'replace_bottom' }, session, experiences = ON, options, resolveResult } = {}) {
  const r = createRenderer();
  let live = session;
  const listeners = new Set();
  const calls = { setActive: [], revert: 0, resolve: [], pushed: [] };
  const store = {
    getVtoStudioSession: () => live,
    subscribeVtoStudioSession: (l) => { listeners.add(l); return () => listeners.delete(l); },
    studioSetActiveSelection: (s) => { calls.setActive.push(plain(s)); live = { ...live, active: s }; listeners.forEach(l=>l()); },
    studioRevertToOriginal: () => { calls.revert += 1; live = { ...live, active: live.original }; },
  };
  const opts = options ?? [
    { closetItemId: 'local-skirt', title: 'Pleated skirt', thumbnailUri: null, garment: { ...SKIRT, productRef: 'closet_item:local-skirt', source: { type: 'closet_item', closetItemId: 'local-skirt' } }, item: {} },
    { closetItemId: 'local-tee', title: 'Tee', thumbnailUri: null, garment: TEE, item: {} },
  ];
  const mod = runModule('components/style-chat/EliseReplacementProposalBlock.tsx', {
    '../vto/TryItOnEntry': { TryItOnEntry: 'TryItOnEntry' },
    ...r.runtimeModules,
    'react-native': rnStub(),
    '../../constants/theme': THEME,
    '../../hooks/useVtoOutfitGates': { useVtoOutfitControls: () => ({ gates: GATES, experiences, integrated }) },
    '../../hooks/useVtoLookSources': {
      useVtoOwnedLookOptions: (enabled) => ({
        loading: false, failed: false, options: enabled ? opts : [],
        resolve: async (o) => { calls.resolve.push(o.closetItemId); return resolveResult ?? { ok: true, garment: SKIRT }; },
      }),
    },
    '../../services/actorScope': { currentActorScopeKey: () => ACTOR },
    '../../services/vto/vtoResultStyling': rs,
    '../../services/vto/vtoEliseReplacement': erep,
    '../../services/vto/vtoReplacement': rep,
    '../../services/vto/vtoOutfitSelection': sel,
    '../../services/vto/vtoStudioSessionStore': store,
    '../vto/VtoClosetGrowthPrompt': growthPromptModule(r, calls.pushed),
  });
  const block = erep.buildEliseVtoReplacementBlock({ delivery: { contractVersion: 'elise_vto_replacement_intent_v1', intent }, studioSessionId: 'studio-1' });
  const element = { type: mod.EliseReplacementProposalBlock, props: { block: plain(block) }, key: null };
  return { r, element, calls, setLive: (s) => { live = s; listeners.forEach((l) => l()); }, getLive: () => live };
}

test('T16 the suggestion belongs to the Studio session it was made for', () => {
  const now = Date.now();
  const other = { ...studioWith({ active: { top: JACKET, bottom: TROUSERS, fullBody: null }, lastActiveAtMs: now }), sessionId: 'studio-2' };
  const a = mountReplacement({ session: other });
  assert.match(textContent(one(a.r.render(a.element), 'elise-replacement-unavailable')), /earlier try-on session/);
  const b = mountReplacement({ session: { ...other, sessionId: 'studio-1', actorKey: OTHER } });
  assert.match(textContent(one(b.r.render(b.element), 'elise-replacement-unavailable')), /Open the Try-On Studio/);
  const off = mountReplacement({ session: { ...other, sessionId: 'studio-1' }, experiences: { ...ON, garmentReplacement: false } });
  none(off.r.render(off.element), 'elise-replacement');
});

test('T17 before/after proposal; accepting updates ONLY the active Studio selection; rejecting changes nothing', async () => {
  const now = Date.now();
  const s = studioWith({ active: { top: JACKET, bottom: TROUSERS, fullBody: null }, lastActiveAtMs: now });
  const m = mountReplacement({ session: s });
  let tree = m.r.render(m.element);
  none(tree, 'elise-replacement-option-local-tee'); // a top is not offered for a bottom slot
  press(one(tree, 'elise-replacement-option-local-skirt'));
  await settle();
  tree = m.r.render(m.element);
  one(tree, 'elise-replacement-proposal');
  assert.match(textContent(one(tree, 'elise-replacement-after')), /Pleated skirt/);
  assert.match(textContent(tree), /Stays the same/);
  assert.match(textContent(one(tree, 'elise-replacement-result')), /not been tried on yet/);
  assert.deepEqual(m.calls.setActive, [], 'proposing applies nothing');
  press(one(tree, 'elise-replacement-accept'));
  tree = m.r.render(m.element);
  assert.equal(m.calls.setActive.length, 1);
  assert.equal(m.calls.setActive[0].bottom.source.closetItemId, ID(3));
  assert.equal(m.calls.setActive[0].top.productRef, 'prod-jacket-1', 'the top is unchanged');
  one(tree, 'elise-replacement-outcome-accepted');

  const n = mountReplacement({ session: s });
  press(one(n.r.render(n.element), 'elise-replacement-option-local-skirt')); await settle();
  press(one(n.r.render(n.element), 'elise-replacement-reject'));
  one(n.r.render(n.element), 'elise-replacement-outcome-rejected');
  assert.deepEqual(n.calls.setActive, []);
});

test('T18 a proposal made before the look changed is STALE and applies nothing', async () => {
  const now = Date.now();
  const s = studioWith({ active: { top: JACKET, bottom: TROUSERS, fullBody: null }, lastActiveAtMs: now });
  const m = mountReplacement({ session: s });
  press(one(m.r.render(m.element), 'elise-replacement-option-local-skirt')); await settle();
  m.setLive({ ...m.getLive(), active: { top: TEE, bottom: TROUSERS, fullBody: null } });
  press(one(m.r.render(m.element), 'elise-replacement-accept'));
  one(m.r.render(m.element), 'elise-replacement-outcome-stale');
  assert.deepEqual(m.calls.setActive, []);
});

test('T19 restore_original returns to the Studio\'s original; already-original does not apply', () => {
  const now = Date.now();
  const changed = studioWith({ active: { top: JACKET, bottom: SKIRT, fullBody: null }, original: { top: JACKET, bottom: TROUSERS, fullBody: null }, lastActiveAtMs: now });
  const m = mountReplacement({ intent: { kind: 'restore_original' }, session: changed });
  press(one(m.r.render(m.element), 'elise-replacement-restore'));
  assert.equal(m.calls.revert, 1);
  one(m.r.render(m.element), 'elise-replacement-outcome-restored');
  const same = studioWith({ active: { top: JACKET, bottom: TROUSERS, fullBody: null }, lastActiveAtMs: now });
  const n = mountReplacement({ intent: { kind: 'restore_original' }, session: same });
  assert.match(textContent(one(n.r.render(n.element), 'elise-replacement-not-applicable')), /already the original/);
  assert.equal(n.calls.revert, 0);
});

test('T20 no compatible Closet piece -> said plainly, with the optional Closet growth invitation', () => {
  const now = Date.now();
  const s = studioWith({ active: { top: JACKET, bottom: TROUSERS, fullBody: null }, lastActiveAtMs: now });
  const m = mountReplacement({ session: s, options: [] });
  const tree = m.r.render(m.element);
  one(tree, 'elise-replacement-no-options');
  press(one(tree, 'vto-closet-growth-replacement-scan'));
  assert.deepEqual(plain(m.calls.pushed), [{ pathname: '/library', params: { section: 'closet', intake: 'camera', returnTo: 'origin' } }]);
});

// ── E: Closet growth ─────────────────────────────────────────────────────────

test('T21 Closet growth reuses the owned-clothing intake, never the commerce Scanner, and returns to the origin', () => {
  assert.deepEqual(plain(growth.vtoClosetGrowthRoute('library')), { pathname: '/library', params: { section: 'closet', intake: 'library', returnTo: 'origin' } });
  assert.deepEqual(plain(growth.parseVtoClosetGrowthIntake({ intake: 'camera', returnTo: 'origin' }, true)), { action: 'camera', returnToOrigin: true });
  assert.equal(growth.parseVtoClosetGrowthIntake({ intake: 'scan' }, true), null);
  assert.equal(growth.parseVtoClosetGrowthIntake({ intake: 'camera' }, false), null, 'no direct intake in this build');
  assert.equal(growth.VTO_CLOSET_GROWTH_COPY.title, 'Make your wardrobe work harder');
  assert.equal(growth.VTO_CLOSET_GROWTH_COPY.body, 'Add more of the clothing you already own so Elise can create more personalized outfits using your wardrobe.');
  const r = createRenderer();
  const pushed = [];
  const off = growthPromptModule(r, pushed, false);
  none(r.render({ type: off.VtoClosetGrowthPrompt, props: { placement: 'studio' }, key: null }), 'vto-closet-growth-studio');
  const prompt = stripComments(read('components/vto/VtoClosetGrowthPrompt.tsx'));
  assert.doesNotMatch(prompt, /['"]\/scan|text-scan|scan-identify/);
  const library = stripComments(read('app/library.tsx'));
  assert.match(library, /growthParams\.intake === 'camera' \|\| growthParams\.intake === 'library'/);
  assert.match(library, /if \(fromGrowth && growthReturnToOrigin && router\.canGoBack\(\)\) router\.back\(\);/);
  assert.match(library, /initialAction=\{growthInitialAction\}/);
  const modal = stripComments(read('components/closet/ClosetIntakeModal.tsx'));
  assert.match(modal, /if \(!initialAction \|\| autoPickedRef\.current\) return;\s*autoPickedRef\.current = true;/, 'once per opening');
  // Studio placement only below the sufficiency threshold.
  const studio = stripComments(read('components/vto/VtoStudioClosetGrowth.tsx'));
  assert.match(studio, /if \(owned\.options\.length >= VTO_STUDIO_CLOSET_GROWTH_THRESHOLD\) return null;/);
});

// ── Seam, controls and invariants ────────────────────────────────────────────

test('T22 the conversation seam: hook stays VTO-free, flags OFF change nothing, blocks only from validated replies', () => {
  const hook = stripComments(read('hooks/useStyleChat.ts'));
  assert.doesNotMatch(hook, /services\/vto|eliseProductStylingHandoff/);
  assert.match(hook, /\.\.\.\(vto21\?\.vtoReplacementContext \? \{ vtoReplacementContext: vto21\.vtoReplacementContext \} : \{\}\)/);
  // Default OFF everywhere: no journey without its experience control.
  for (const journey of ['style_with_wardrobe', 'replacement']) assert.equal(rs.isVto21EliseJourneyEnabled(journey, OFF), false);
  const now = Date.now();
  const s = studioWith({ active: { top: JACKET, bottom: TROUSERS, fullBody: null }, lastActiveAtMs: now });
  const anchorCtx = handoff.buildEliseProductAnchorContext(ANCHOR);
  assert.equal(conv.createEliseVto21SendContext({ actorKey: ACTOR, activeContext: anchorCtx, productAnchor: ANCHOR, wardrobeGapOn: false, replacementOn: false, studio: s }), null);
  // Anchor only when THIS send carries the anchor context.
  const notAnchored = conv.createEliseVto21SendContext({ actorKey: ACTOR, activeContext: { source: 'upload' }, productAnchor: ANCHOR, wardrobeGapOn: true, replacementOn: false, studio: null });
  assert.equal(notAnchored, null);
  const ctx = conv.createEliseVto21SendContext({ actorKey: ACTOR, activeContext: anchorCtx, productAnchor: ANCHOR, wardrobeGapOn: true, replacementOn: true, studio: s, nowMs: now });
  assert.deepEqual(plain(ctx.vtoReplacementContext.slots), ['top', 'bottom']);
  const blocks = ctx.finalize({ adviceMetadata: { completeTheLook: META }, vtoReplacementIntent: { contractVersion: 'elise_vto_replacement_intent_v1', intent: { kind: 'replace_top' } } });
  assert.deepEqual(blocks.map((b) => b.type), ['vto_wardrobe_gap', 'vto_replacement_intent']);
  assert.equal(blocks[1].studioSessionId, 'studio-1');
  assert.deepEqual(ctx.finalize({ adviceMetadata: { completeTheLook: 'x' }, vtoReplacementIntent: { intent: { kind: 'nope' } } }), []);
  // The bubble routes both block types through the one re-gating component, before the generic view.
  const bubble = stripComments(read('components/style-chat/StyleChatBubble.tsx'));
  assert.ok(bubble.indexOf('isEliseVto21BlockType(block?.type)') < bubble.indexOf('<StyleChatUiBlockView'));
  // Product surfaces mount the entry beside, never instead of, Try It On.
  for (const file of ['components/ProductShelf.tsx', 'components/scan-results/PurchaseOptionsPanel.tsx']) {
    const src = stripComments(read(file));
    assert.ok(src.indexOf('<TryItOnEntry') < src.indexOf('<StyleWithMyWardrobeEntry'), file);
  }
  // No new endpoint or paid call from the mobile side.
  for (const file of ['services/vto/vtoEliseConversation.ts', 'services/vto/vtoEliseReplacement.ts', 'services/vto/vtoEliseWardrobeGap.ts', 'services/style-chat/eliseProductStylingHandoff.ts', 'services/vto/vtoClosetGrowth.ts']) {
    assert.doesNotMatch(stripComments(read(file)), /functions\.invoke|fetch\(|supabase|storage\.from/, file);
  }
});

// ── Closeout repairs B and C: Closet growth return, refresh, truthful copy ──
//
// MOUNTED: the real ClosetIntakeModal (camera -> details -> save), the real
// growth availability store, the real owned-options hook (useVtoLookSources)
// over a synthetic Closet loader, and the real Replacement / Studio growth /
// Wardrobe Gap components. Synthetic: native hosts, the image picker, the
// Closet loader's storage and navigation. The Library screen itself is not
// mounted (its intake-close wiring is pinned in T21).

const SKIRT_ITEM = { id: ID(3), title: 'Pleated skirt', category: 'skirt', thumbnailUri: null };
const TROUSER_ITEM = { id: ID(2), title: 'Black trousers', category: 'pants', thumbnailUri: null };

function closetWorld(initialItems) {
  const world = { items: [...initialItems], loads: 0, actor: { actorId: 'user-a', epoch: 1 } };
  world.hook = (r) => runModule('hooks/useVtoLookSources.ts', {
    react: withExternalStore(r).react,
    '../services/actorScope': {
      captureActorScope: () => ({ ...world.actor, requestId: 'req' }),
      isActorScopeCurrent: (scope) => scope.actorId === world.actor.actorId && scope.epoch === world.actor.epoch,
    },
    '../services/closetItemProjection': { getClosetItemProjections: (items) => items },
    '../services/closetLibrary': {
      loadClosetTyped: async () => { world.loads += 1; return { ok: true, items: [...world.items] }; },
    },
    '../services/vto/vtoClosetGrowth': growth,
    '../services/vto/vtoOutfitSelection': sel,
    '../services/vto/vtoOwnedGarment': {
      ownedClosetVtoCategory: (item) => item.category,
      resolveOwnedClosetVtoInput: async (item) => ({ ok: true, garment: { ...owned(3, item.category), productRef: `closet_item:${item.id}`, source: { type: 'closet_item', closetItemId: item.id } } }),
    },
    '../types/vto': types,
  }, { jsx: false });
  return world;
}

function intakeModal(r, { picker, onSave, onClose, stagingActive = false, alerts = [] }) {
  const mod = runModule('components/closet/ClosetIntakeModal.tsx', {
    ...r.runtimeModules,
    'react-native': { ...rnStub(), Modal: 'Modal', Platform: { OS: 'ios' }, Alert: { alert: (...a) => alerts.push(a[0]) } },
    'expo-image-picker': picker,
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    '../StyleObjectCards': { TextField: 'TextField' },
    '../luxury': { InlineNotice: 'InlineNotice', PrimaryButton: 'PrimaryButton', SecondaryButton: 'SecondaryButton' },
    '../luxury/AndroidKeyboardPadding': runModule('components/luxury/AndroidKeyboardPadding.tsx', {
      ...r.runtimeModules,
      'react-native': { ...rnStub(), KeyboardAvoidingView: 'KeyboardAvoidingView', Platform: { OS: 'ios' } },
    }),
    '../../constants/theme': { ...THEME, SPACING: { ...THEME.SPACING, xl: 24, xxl: 32 } },
    '../../services/photoLibraryAccess': { hasUsablePhotoLibraryAccess: () => true },
    '../../services/vto/vtoClosetGrowth': growth,
  });
  return { type: mod.ClosetIntakeModal, props: { visible: true, initialAction: 'camera', onClose, onSave, stagingActive }, key: null };
}
const grantedCamera = (result) => ({
  requestCameraPermissionsAsync: async () => ({ status: 'granted' }),
  launchCameraAsync: async () => result,
});
const PHOTO = { canceled: false, assets: [{ uri: 'file:///new-skirt.jpg' }] };

/** The customer adds a piece through the REAL intake, opened by a growth action. Returns what happened. */
async function addThroughIntake({ picker = grantedCamera(PHOTO), save = async () => ({ ok: true }), stagingActive = false, world, pressSave = true } = {}) {
  const r = createRenderer();
  const events = { saved: 0, closed: 0, back: 0, alerts: [] };
  const element = intakeModal(r, {
    picker,
    stagingActive,
    alerts: events.alerts,
    onSave: async (...args) => {
      const result = await save(...args);
      if (result.ok && world && !stagingActive) world.items.push(SKIRT_ITEM);
      events.saved += result.ok ? 1 : 0;
      return result;
    },
    // What the Library does on close of a growth-opened intake (T21 pins it).
    onClose: () => { events.closed += 1; events.back += 1; },
  });
  r.render(element); await settle();
  let tree = r.render(element);
  const save_ = byTestId(tree, 'closet-intake-save');
  const saveButton = Array.isArray(save_) ? save_[0] : save_;
  if (pressSave && saveButton) { await saveButton.props.onPress(); await settle(); tree = r.render(element); }
  return { events, tree, r, element };
}

function mountRealReplacement(world, session) {
  const r = createRenderer();
  const calls = { setActive: [], pushed: [] };
  const live = { value: session };
  const mod = runModule('components/style-chat/EliseReplacementProposalBlock.tsx', {
    '../vto/TryItOnEntry': { TryItOnEntry: 'TryItOnEntry' },
    ...withExternalStore(r),
    'react-native': rnStub(),
    '../../constants/theme': THEME,
    '../../hooks/useVtoOutfitGates': { useVtoOutfitControls: () => ({ gates: GATES, experiences: ON }) },
    '../../hooks/useVtoLookSources': world.hook(r),
    '../../services/actorScope': { currentActorScopeKey: () => ACTOR },
    '../../services/vto/vtoResultStyling': rs,
    '../../services/vto/vtoEliseReplacement': erep,
    '../../services/vto/vtoReplacement': rep,
    '../../services/vto/vtoOutfitSelection': sel,
    '../../services/vto/vtoStudioSessionStore': {
      getVtoStudioSession: () => live.value,
      subscribeVtoStudioSession: () => () => {},
      studioSetActiveSelection: (s) => calls.setActive.push(plain(s)),
      studioRevertToOriginal: () => {},
    },
    '../vto/VtoClosetGrowthPrompt': growthPromptModule(r, calls.pushed),
  });
  const block = erep.buildEliseVtoReplacementBlock({ delivery: { contractVersion: 'elise_vto_replacement_intent_v1', intent: { kind: 'replace_bottom' } }, studioSessionId: 'studio-1' });
  const element = { type: mod.EliseReplacementProposalBlock, props: { block: plain(block) }, key: null };
  return { r, element, calls, live };
}

test('T23 MOUNTED: Replacement with no options -> Scan clothing -> real intake saves -> return shows the new piece; Studio untouched', async () => {
  growth.__resetVtoClosetGrowthForTests();
  const world = closetWorld([]);
  const session = studioWith({ active: { top: JACKET, bottom: TROUSERS, fullBody: null }, lastActiveAtMs: Date.now() });
  const m = mountRealReplacement(world, session);
  m.r.render(m.element); await settle();
  let tree = m.r.render(m.element);
  one(tree, 'elise-replacement-no-options');
  assert.equal(world.loads, 1);
  press(one(tree, 'vto-closet-growth-replacement-scan'));
  assert.equal(m.calls.pushed[0].pathname, '/library');

  const intake = await addThroughIntake({ world });
  assert.equal(intake.events.saved, 1);
  assert.equal(intake.events.closed, 1, 'the intake closes and the Library returns to the origin');
  assert.equal(growth.getVtoClosetAvailability().epoch, 1);

  // The store notification schedules the re-render; its effect re-reads once.
  m.r.render(m.element); await settle();
  tree = m.r.render(m.element);
  assert.equal(world.loads, 2, 'exactly one read-only re-read on return (no polling)');
  one(tree, `elise-replacement-option-${ID(3)}`);
  none(tree, 'elise-replacement-no-options');
  none(tree, 'vto-closet-growth-replacement');
  assert.deepEqual(m.calls.setActive, [], 'nothing applied to the Studio until the customer accepts');
  assert.equal(m.live.value, session, 'the Studio session and outfit are the same object');
  // Choosing the new piece proposes; only Accept writes the Studio selection.
  press(one(tree, `elise-replacement-option-${ID(3)}`)); await settle();
  tree = m.r.render(m.element);
  one(tree, 'elise-replacement-proposal');
  assert.deepEqual(m.calls.setActive, []);
});

test('T24 MOUNTED: Studio Closet count refreshes -- the growth invitation leaves once the Closet is sufficient', async () => {
  growth.__resetVtoClosetGrowthForTests();
  const world = closetWorld([TROUSER_ITEM]);
  const r = createRenderer();
  const pushed = [];
  const mod = runModule('components/vto/VtoStudioClosetGrowth.tsx', {
    ...withExternalStore(r),
    '../../hooks/useVtoOutfitGates': { useVtoOutfitControls: () => ({ gates: GATES, experiences: ON }) },
    '../../hooks/useVtoLookSources': world.hook(r),
    '../../services/vto/vtoOutfitSelection': sel,
    '../../services/vto/vtoResultStyling': rs,
    './VtoClosetGrowthPrompt': growthPromptModule(r, pushed),
  });
  const element = { type: mod.VtoStudioClosetGrowth, props: {}, key: null };
  r.render(element); await settle();
  let tree = r.render(element);
  one(tree, 'try-on-studio-closet-growth');
  press(one(tree, 'try-on-studio-closet-growth-upload'));
  await addThroughIntake({ world });
  r.render(element); await settle();
  tree = r.render(element);
  assert.equal(world.loads, 2);
  assert.equal(world.items.length, 2, 'the Closet now holds two try-on-able pieces');
  none(tree, 'try-on-studio-closet-growth');
  // Non-vacuous: below the threshold the SAME mounted component does show it.
  const thin = closetWorld([]);
  const r2 = createRenderer();
  const mod2 = runModule('components/vto/VtoStudioClosetGrowth.tsx', {
    ...withExternalStore(r2),
    '../../hooks/useVtoOutfitGates': { useVtoOutfitControls: () => ({ gates: GATES, experiences: ON }) },
    '../../hooks/useVtoLookSources': thin.hook(r2),
    '../../services/vto/vtoOutfitSelection': sel,
    '../../services/vto/vtoResultStyling': rs,
    './VtoClosetGrowthPrompt': growthPromptModule(r2, []),
  });
  const el2 = { type: mod2.VtoStudioClosetGrowth, props: {}, key: null };
  r2.render(el2); await settle();
  one(r2.render(el2), 'try-on-studio-closet-growth');
});

test('T25 MOUNTED: cancelled, denied, failed or review-queue intake -> no refresh and no false success', async () => {
  for (const [label, run] of [
    ['picker cancelled', () => addThroughIntake({ picker: grantedCamera({ canceled: true, assets: [] }) })],
    ['camera permission denied', () => addThroughIntake({ picker: { requestCameraPermissionsAsync: async () => ({ status: 'denied' }), launchCameraAsync: async () => PHOTO } })],
    ['save failed', () => addThroughIntake({ save: async () => ({ ok: false, reason: 'upload_failed' }) })],
  ]) {
    growth.__resetVtoClosetGrowthForTests();
    growth.markVtoClosetGrowthDeparture(ACTOR);
    const outcome = await run();
    assert.equal(growth.getVtoClosetAvailability().epoch, 0, label);
    assert.equal(outcome.events.saved, 0, label);
    if (label === 'save failed') one(outcome.tree, 'closet-intake-error');
    if (label === 'camera permission denied') assert.equal(outcome.events.alerts[0], 'Camera Access Required');
  }
  // Review queue (candidate staging): saved for REVIEW, not in the Closet yet -> no refresh claimed.
  growth.__resetVtoClosetGrowthForTests();
  growth.markVtoClosetGrowthDeparture(ACTOR);
  const queued = await addThroughIntake({ stagingActive: true });
  assert.equal(queued.events.saved, 1);
  assert.equal(growth.getVtoClosetAvailability().epoch, 0);
});

test('T26 the availability signal is actor-bound, one-shot and growth-only', () => {
  growth.__resetVtoClosetGrowthForTests();
  assert.equal(growth.recordVtoClosetGrowthIntake('committed'), 'ignored', 'a Library add not started from growth');
  growth.markVtoClosetGrowthDeparture(ACTOR, 1000);
  assert.equal(growth.recordVtoClosetGrowthIntake('committed', 1000 + growth.VTO_CLOSET_GROWTH_RETURN_TTL_MS + 1), 'ignored', 'expired');
  growth.markVtoClosetGrowthDeparture(ACTOR, 1000);
  assert.equal(growth.recordVtoClosetGrowthIntake('committed', 2000), 'refreshed');
  assert.equal(growth.recordVtoClosetGrowthIntake('committed', 2001), 'ignored', 'one departure, one refresh');
  const now = growth.getVtoClosetAvailability();
  assert.equal(growth.vtoClosetAvailabilityEpochFor(now, ACTOR), 1);
  assert.equal(growth.vtoClosetAvailabilityEpochFor(now, OTHER), 0, 'another account never refreshes on it');
  growth.markVtoClosetGrowthDeparture(null);
  assert.equal(growth.recordVtoClosetGrowthIntake('committed'), 'ignored', 'signed out');
  // The intake reports only when opened from growth, and only after a successful save.
  const modal = stripComments(read('components/closet/ClosetIntakeModal.tsx'));
  const save = modal.slice(modal.indexOf('if (result.ok) {'), modal.indexOf('const outcome = result.batchOutcome;'));
  assert.match(save, /if \(initialAction\) \{[\s\S]*recordVtoClosetGrowthIntake\(committed \? 'committed' : 'review', Date\.now\(\), growthId\);/);
});

test('B42-H actor boundary: account A\'s Closet growth departure can never refresh account B', () => {
  // Build 42 Workstream H. A leaves for the Closet intake from a growth
  // invitation, then the account switches before A saves anything.
  growth.__resetVtoClosetGrowthForTests();
  growth.markVtoClosetGrowthDeparture(ACTOR, 1000);
  handoff.resetEliseVto21PendingContext();
  // Whatever a later growth-route intake does, B's screens never see an advance.
  growth.recordVtoClosetGrowthIntake('committed', 2000);
  const after = growth.getVtoClosetAvailability();
  assert.notEqual(after.actorKey, OTHER, 'an advance is never attributed to B');
  assert.equal(growth.vtoClosetAvailabilityEpochFor(after, OTHER), 0, 'B never refreshes on A\'s departure');
  // B's own departure replaces A's: only B's committed add advances B.
  growth.__resetVtoClosetGrowthForTests();
  growth.markVtoClosetGrowthDeparture(ACTOR, 1000);
  growth.markVtoClosetGrowthDeparture(OTHER, 1500);
  assert.equal(growth.recordVtoClosetGrowthIntake('committed', 2000), 'refreshed');
  const mine = growth.getVtoClosetAvailability();
  assert.equal(growth.vtoClosetAvailabilityEpochFor(mine, OTHER), 1);
  assert.equal(growth.vtoClosetAvailabilityEpochFor(mine, ACTOR), 0, 'A is not refreshed by B\'s add');
});

test('T27 MOUNTED: a Wardrobe Gap answer keeps Elise\'s looks and the chosen look; it says new pieces need a new answer', async () => {
  growth.__resetVtoClosetGrowthForTests();
  const map = new Map([[ID(1), { garment: owned(1, 'white t-shirt'), title: 'White tee', thumbnailUri: null }]]);
  let asked = 0;
  const g = mountGap({ byServerId: map, onAskAgain: () => { asked += 1; } });
  g.r.render(g.element); await settle();
  let tree = g.r.render(g.element);
  press(one(tree, 'elise-wardrobe-gap-look-0-select'));
  tree = g.r.render(g.element);
  const looksBefore = [0, 1, 2].map((i) => textContent(one(tree, `elise-wardrobe-gap-look-${i}`)).replace(/Selected|Choose this look/g, ''));
  none(tree, 'elise-wardrobe-gap-closet-updated');

  growth.markVtoClosetGrowthDeparture(ACTOR);
  // The trousers Elise named sync into the Closet; a brand-new piece is added too.
  map.set(ID(2), { garment: owned(2, 'black trousers'), title: 'Black trousers', thumbnailUri: null });
  assert.equal(growth.recordVtoClosetGrowthIntake('committed'), 'refreshed');
  tree = g.r.render(g.element);
  none(tree, 'elise-wardrobe-gap-loading', 'a refresh keeps the current view');
  await settle();
  tree = g.r.render(g.element);
  assert.equal(g.calls.resolveIds.length, 2, 'one read-only re-resolution of the pieces Elise named');
  assert.deepEqual(g.calls.resolveIds[1], g.calls.resolveIds[0], 'no new piece is injected into Elise\'s looks');
  one(tree, 'elise-wardrobe-gap-look-0-try-on');
  assert.match(textContent(one(tree, 'elise-wardrobe-gap-look-0-owned_1')), /From your Closet.*Black trousers/s);
  const looksAfter = [0, 1, 2].map((i) => textContent(one(tree, `elise-wardrobe-gap-look-${i}`)).replace(/Selected|Choose this look/g, ''));
  assert.deepEqual(looksAfter.map((t) => t.includes('Casual')), looksBefore.map((t) => t.includes('Casual')));
  assert.match(textContent(one(tree, 'elise-wardrobe-gap-closet-updated')), /The looks stay as Elise suggested them\. Ask Elise again/);
  assert.deepEqual(g.calls.studioStart, [], 'no try-on starts');
  press(one(tree, 'elise-wardrobe-gap-ask-again'));
  assert.equal(asked, 1, 'only the customer asks again (it pre-fills; T06 pins never-send)');
});

test('T28 ownership copy: an unresolved or room-shared piece is "not in your Closet", never "no longer"', async () => {
  assert.equal(egap.ELISE_WARDROBE_GAP_COPY.unresolved, 'A suggested piece is not in your Closet.');
  const g = mountGap();
  g.r.render(g.element); await settle();
  const tree = g.r.render(g.element);
  assert.equal(textContent(one(tree, 'elise-wardrobe-gap-look-1-unresolved')), 'A suggested piece is not in your Closet.', 'owned_room (Dressing Room) piece');
  assert.doesNotMatch(textContent(tree), /no longer/i);
  assert.doesNotMatch(textContent(one(tree, 'elise-wardrobe-gap-look-1')), /From your Closet/, 'a Dressing Room piece is not shown as owned');
});

test('T29 the refresh path sends nothing, generates nothing and holds no Closet cache of its own', () => {
  for (const file of ['services/vto/vtoClosetGrowth.ts', 'hooks/useVtoLookSources.ts', 'components/style-chat/EliseWardrobeGapBlock.tsx']) {
    const src = stripComments(read(file));
    assert.doesNotMatch(src, /setInterval|setTimeout\(|functions\.invoke|fetch\(|sendMessage|generate\(|reserve|AsyncStorage/, file);
  }
  const store = stripComments(read('services/vto/vtoClosetGrowth.ts'));
  assert.doesNotMatch(store, /^import /m, 'the store holds no Closet data and imports nothing');
  assert.doesNotMatch(store, /items|garment/i);
});

test('review is separate from accepting a replacement and requires the live base result',async()=>{
  const active={top:JACKET,bottom:TROUSERS,fullBody:null};
  const session=studioWith({active,lastActiveAtMs:Date.now()});
  session.looks=[{id:'look_s1_1',selectionKey:sel.vtoOutfitSelectionKey(active),requestId:'prior',dataUri:'data:image/png;base64,AAAA'}];
  const m=mountReplacement({session,integrated:true});
  press(one(m.r.render(m.element),'elise-replacement-option-local-skirt'));
  await settle();
  press(one(m.r.render(m.element),'elise-replacement-accept'));
  const entry=one(m.r.render(m.element),'elise-replacement-review');
  assert.equal(entry.props.garment.reviewContext,'replace/bottom/look_s1_1');
  assert.equal(entry.props.garment.productRef,JACKET.productRef);
  assert.equal(entry.props.initialOutfitBottom.source.closetItemId,ID(3));
  m.setLive({...m.getLive(),looks:[]});
  none(m.r.render(m.element),'elise-replacement-review');
});
