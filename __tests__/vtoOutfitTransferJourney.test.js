'use strict';

// VTO Evolution 2.1 -- MOUNTED journey: Scanner result -> "Recreate this look"
// (inline panel) -> piece choices -> the standard TryItOnEntry -> the one shared
// try-on sheet.
//
// The REAL entry, sheet, inspiration ranking and look composition run; only the
// native hosts, the Closet loader/resolver, the Studio store and TryItOnEntry
// (whose own host/sheet path has its own tests) are synthetic. This is a mock-provider journey test: nothing here is a
// generation or a provider call, and it certifies no device behaviour.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createRenderer, runModule, findAll, byTestId, textContent, settle } = require('./helpers/componentRenderer');

const types = runModule('types/vto.ts', {}, { jsx: false });
const eligibility = runModule('services/vto/vtoEligibility.ts', { '../../types/vto': types }, { jsx: false });
const selection = runModule('services/vto/vtoOutfitSelection.ts', { '../../types/vto': types, './vtoEligibility': eligibility }, { jsx: false });
const look = runModule('services/vto/vtoLookComposition.ts', { '../../types/vto': types, './vtoEligibility': eligibility, './vtoOutfitSelection': selection }, { jsx: false });
const insp = runModule('services/vto/vtoInspiration.ts', {
  '../../types/vto': types, './vtoEligibility': eligibility, './vtoLookComposition': look, './vtoOutfitSelection': selection,
}, { jsx: false });

const GATES = { buildEnabled: true, remoteEnabled: true, supportedCategories: ['top', 'outerwear', 'blazer', 'dress'], bottomCategories: ['pants', 'skirt'] };
const OPEN_EXPERIENCES = { outfitTransfer: true, garmentReplacement: false, wardrobeGap: false, resultAwareStyling: false };
const SERVER_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000007';
const LOCAL_ID = 'local-trousers-1';

const CANDIDATES = [
  { id: 'c-shoes', order: 2, label: 'Loafers', category: 'footwear', subtype: 'leather loafers', bounds: { x: 0.3, y: 0.85, width: 0.2, height: 0.1 }, isPrimary: false, source: {} },
  { id: 'c-trousers', order: 1, label: 'Trousers', category: 'pants', subtype: 'black wide-leg trousers', bounds: { x: 0.3, y: 0.5, width: 0.3, height: 0.35 }, isPrimary: false, source: {} },
  { id: 'c-blazer', order: 0, label: 'Blazer', category: 'blazer', subtype: 'cream wool blazer', bounds: { x: 0.25, y: 0.15, width: 0.4, height: 0.35 }, isPrimary: true, source: {} },
];
const BLAZER = { productRef: 'p-blazer', imageUrl: 'https://cdn.example.com/blazer.jpg', category: 'blazer', brand: 'Atelier', commerceSource: 'serper' };
const CARDS = new Map([
  ['c-blazer', { candidateId: 'c-blazer', status: 'ready', bestMatch: { id: 'r1', title: 'Wool blazer', retailer: 'Shop', productUrl: 'https://shop.example.com/blazer', vtoGarment: BLAZER }, alternatives: [], retryable: false }],
  ['c-trousers', { candidateId: 'c-trousers', status: 'ready', bestMatch: null, alternatives: [], retryable: false }],
]);
const OWNED_ITEM = { id: LOCAL_ID, title: 'My black trousers', category: 'pants', imageUri: 'file:///closet/t.jpg' };
const PROVISIONAL = { productRef: `closet_item:${LOCAL_ID}`, imageUrl: '', category: 'pants', brand: null, commerceSource: null, source: { type: 'closet_item', closetItemId: LOCAL_ID } };
const RESOLVED = { productRef: `closet_item:${SERVER_ID}`, imageUrl: 'file:///closet/t.jpg', category: 'pants', brand: null, commerceSource: null, ownedMediaReady: true, source: { type: 'closet_item', closetItemId: SERVER_ID } };

function rnStub() {
  return {
    View: 'View', Text: 'Text', Pressable: 'Pressable', ScrollView: 'ScrollView', Image: 'Image',
    ActivityIndicator: 'ActivityIndicator',
    StyleSheet: { create: (s) => s, hairlineWidth: 1 },
  };
}

function mount({ resolveResult = { ok: true, garment: RESOLVED }, gates = GATES, experiences = OPEN_EXPERIENCES, uiEnabled = true, sheetMutate } = {}) {
  const r = createRenderer();
  const calls = { studioStart: [], resolve: [], opened: [] };
  const controls = { useVtoOutfitControls: () => ({ gates, experiences }) };
  const theme = { LUXURY: { colors: new Proxy({}, { get: () => '#000' }), typography: { body: {} } }, RADIUS: { sm: 4, md: 8 }, SPACING: { xs: 4, sm: 8, md: 12, lg: 16 } };
  const sheetModules = {
    ...r.runtimeModules,
    'react-native': rnStub(),
    '../../constants/theme': theme,
    '../../hooks/useVtoOutfitGates': controls,
    '../../hooks/useVtoLookSources': {
      useVtoOwnedLookOptions: (enabled) => ({
        loading: false, failed: false,
        options: enabled ? [{ closetItemId: LOCAL_ID, title: OWNED_ITEM.title, thumbnailUri: null, garment: PROVISIONAL, item: OWNED_ITEM }] : [],
        resolve: async (option) => { calls.resolve.push(option.closetItemId); return resolveResult; },
      }),
    },
    '../../services/commerceDestination': { selectCommerceDestination: (urls) => urls.find((u) => typeof u === 'string' && u.startsWith('https://')) ?? null },
    '../../services/openExternalUrl': { openExternalUrl: async (url) => { calls.opened.push(url); } },
    '../../services/vto/vtoInspiration': insp,
    '../../services/vto/vtoLookComposition': look,
    '../../services/vto/vtoOutfitSelection': selection,
    '../../services/vto/vtoStudioSessionStore': { studioStartSelection: (s) => calls.studioStart.push(JSON.parse(JSON.stringify(s))) },
    '../luxury': { InlineNotice: 'InlineNotice' },
    // The result shelf's mapper is not under test; the fixture rows are already PurchaseOption-shaped.
    '../scan-results/types': { mapRawProductToPurchaseOption: (p) => p },
    './TryItOnEntry': { TryItOnEntry: 'TryItOnEntry' },
  };
  const sheet = runModule('components/vto/VtoOutfitTransferPanel.tsx', sheetModules, sheetMutate ? { mutate: sheetMutate } : {});
  const entry = runModule('components/vto/VtoOutfitTransferEntry.tsx', {
    ...r.runtimeModules,
    'react-native': rnStub(),
    '../../constants/featureFlags': { VTO_UI_ENABLED: uiEnabled },
    '../../constants/theme': theme,
    '../../hooks/useVtoOutfitGates': controls,
    '../../services/vto/vtoOutfitSelection': selection,
    './VtoOutfitTransferPanel': sheet,
  });
  const element = { type: entry.VtoOutfitTransferEntry, props: { candidates: CANDIDATES, cardsByCandidateId: CARDS }, key: null };
  return { r, element, calls, entry, sheet };
}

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

test('entry is hidden unless the UI flag, both outfit gates and outfit.experiences.outfitTransfer are all open', () => {
  const { shouldOfferVtoOutfitTransfer: offer } = mount().entry;
  const base = { uiEnabled: true, outfitAvailable: true, outfitTransfer: true, candidateCount: 3 };
  assert.equal(offer(base), true);
  for (const key of ['uiEnabled', 'outfitAvailable', 'outfitTransfer']) assert.equal(offer({ ...base, [key]: false }), false, key);
  assert.equal(offer({ ...base, candidateCount: 1 }), false, 'a single detected item is not a look');

  for (const variant of [
    { experiences: { ...OPEN_EXPERIENCES, outfitTransfer: false } },
    { gates: { ...GATES, remoteEnabled: false } },
    { uiEnabled: false },
  ]) {
    const { r, element } = mount(variant);
    none(r.render(element), 'vto-recreate-look-entry');
  }
});

test('Scanner -> Recreate -> choose a similar top and an owned bottom -> try-on sheet opens with that selection; nothing generates', async () => {
  const { r, element, calls } = mount();
  let tree = r.render(element);
  press(one(tree, 'vto-recreate-look-entry'));
  tree = r.render(element);
  one(tree, 'vto-recreate-look');
  assert.match(textContent(one(tree, 'vto-recreate-look-privacy')), /Only the clothing in the photo is used/);

  // Pieces in head-to-toe order; footwear is styling-only, never visualized.
  const pieceIds = findAll(tree, (n) => typeof n.props?.testID === 'string' && /^vto-recreate-look-piece-/.test(n.props.testID)).map((n) => n.props.testID);
  assert.deepEqual(pieceIds, ['vto-recreate-look-piece-c-blazer', 'vto-recreate-look-piece-c-trousers', 'vto-recreate-look-piece-c-shoes']);
  assert.equal(textContent(one(tree, 'vto-recreate-look-status-c-shoes')), look.VTO_LOOK_COPY.statuses.unsupported);
  none(tree, 'vto-recreate-look-try-on');
  one(tree, 'vto-recreate-look-choose-hint');

  // A Scanner product is a SIMILAR item, never "exact".
  press(one(tree, 'vto-recreate-look-option-c-blazer-commerce:p-blazer'));
  await settle();
  tree = r.render(element);
  assert.equal(textContent(one(tree, 'vto-recreate-look-status-c-blazer')), look.VTO_LOOK_COPY.statuses.similar_alternative);

  // Owned bottom: offered from the local projection, resolved on pick to the server identity.
  press(one(tree, `vto-recreate-look-option-c-trousers-closet_item:${LOCAL_ID}`));
  await settle();
  tree = r.render(element);
  assert.deepEqual(calls.resolve, [LOCAL_ID]);
  assert.equal(textContent(one(tree, 'vto-recreate-look-status-c-trousers')), look.VTO_LOOK_COPY.statuses.owned_alternative);
  assert.equal(textContent(one(tree, 'vto-recreate-look-label')), look.VTO_LOOK_COPY.labels.reconstructed);
  assert.notEqual(textContent(one(tree, 'vto-recreate-look-label')), look.VTO_LOOK_COPY.labels.exact);

  // The try-on control is the STANDARD TryItOnEntry (eligibility, K+, the one
  // shared host and sheet), carrying the chosen bottom.
  const tryOn = one(tree, 'vto-recreate-look-try-on');
  assert.equal(tryOn.type, 'TryItOnEntry');
  assert.equal(tryOn.props.origin, 'scan_result');
  assert.equal(tryOn.props.garment.productRef, 'p-blazer');
  assert.equal(tryOn.props.initialOutfitBottom.source.closetItemId, SERVER_ID);
  assert.equal(calls.studioStart.length, 0, 'choosing pieces records nothing in the Studio');
  tryOn.props.onOpen();
  assert.equal(calls.studioStart.length, 1);
  assert.equal(calls.studioStart[0].top.productRef, 'p-blazer');
  assert.equal(calls.studioStart[0].bottom.source.closetItemId, SERVER_ID);
  // No inspiration pixels travel: nothing the try-on gets carries a scan image.
  assert.doesNotMatch(JSON.stringify({ g: tryOn.props.garment, b: tryOn.props.initialOutfitBottom }), /scanImage|inspiration|data:image/);
  const sheet = tryOn;

  // The merchant destination is the shelf's own, unchanged.
  await sheet.props.onShop();
  assert.deepEqual(calls.opened, ['https://shop.example.com/blazer']);
});

test('an owned piece that cannot be resolved leaves the piece unchosen and says so', async () => {
  const { r, element, calls } = mount({ resolveResult: { ok: false, reason: 'missing_media' } });
  let tree = r.render(element);
  press(one(tree, 'vto-recreate-look-entry'));
  tree = r.render(element);
  press(one(tree, `vto-recreate-look-option-c-trousers-closet_item:${LOCAL_ID}`));
  await settle();
  tree = r.render(element);
  assert.deepEqual(calls.resolve, [LOCAL_ID]);
  one(tree, 'vto-recreate-look-notice');
  assert.equal(textContent(one(tree, 'vto-recreate-look-status-c-trousers')), look.VTO_LOOK_COPY.statuses.unresolved);
});

test('a bottom alone cannot launch: the customer is told a top is needed', async () => {
  const { r, element } = mount();
  let tree = r.render(element);
  press(one(tree, 'vto-recreate-look-entry'));
  tree = r.render(element);
  press(one(tree, `vto-recreate-look-option-c-trousers-closet_item:${LOCAL_ID}`));
  await settle();
  tree = r.render(element);
  none(tree, 'vto-recreate-look-try-on');
  assert.match(textContent(one(tree, 'vto-recreate-look-summary')), /Choose a top/);
});

test('negative control: a sheet that labelled Scanner products exact is caught by the similar-item assertion', async () => {
  const { r, element } = mount({ sheetMutate: (src) => src.replace("match: 'similar' as const", "match: 'exact' as const") });
  let tree = r.render(element);
  press(one(tree, 'vto-recreate-look-entry'));
  tree = r.render(element);
  press(one(tree, 'vto-recreate-look-option-c-blazer-commerce:p-blazer'));
  await settle();
  tree = r.render(element);
  assert.notEqual(textContent(one(tree, 'vto-recreate-look-status-c-blazer')), look.VTO_LOOK_COPY.statuses.similar_alternative);
});

test('shared launch host: the chosen bottom reaches the one sheet, and stays pinned if the parent re-renders mid-try-on', () => {
  const r = createRenderer();
  const host = runModule('components/vto/VtoLaunchHost.tsx', {
    ...r.runtimeModules,
    '../../hooks/useVtoAwareness': { useVtoAwarenessBlocker() {} },
    '../../hooks/useVtoSessionStatus': { useVtoSessionStatus: () => ({ status: 'idle' }), useVtoActorBoundaryEpoch: () => 0 },
    '../../services/haptics': { selectionTick() {} },
    '../../services/vto/vtoAwareness': { markVtoCompleted() {}, markVtoInitiated() {} },
    '../../services/vto/vtoTelemetry': { emitVtoEvent() {} },
    './VirtualTryOnSheet': { VirtualTryOnSheet: 'VirtualTryOnSheet' },
    './VtoMinimizedPill': { VtoMinimizedPill: 'VtoMinimizedPill' },
  });
  const launch = { sheetVisible: true, minimized: false, session: { status: 'idle' }, open() {}, close() {}, minimize() {}, restore() {}, watchFromTryOn() {} };
  const OTHER_TOP = { ...BLAZER, productRef: 'p-other' };
  const el = (garment, bottom) => ({ type: host.VtoLaunchHost, props: { launch, garment, garmentTitle: 't', origin: 'scan_result', initialOutfitBottom: bottom }, key: null });
  let tree = r.render(el(BLAZER, RESOLVED));
  let sheet = findAll(tree, (n) => n.type === 'VirtualTryOnSheet')[0];
  assert.equal(sheet.props.initialOutfitBottom.source.closetItemId, SERVER_ID);
  tree = r.render(el(OTHER_TOP, null));
  sheet = findAll(tree, (n) => n.type === 'VirtualTryOnSheet')[0];
  assert.equal(sheet.props.garment.productRef, 'p-blazer', 'garment pinned');
  assert.equal(sheet.props.initialOutfitBottom.source.closetItemId, SERVER_ID, 'bottom pinned with it');
});

test('Try-On Studio: "Recreate a look" appears only with the gates and switch open, and opens the Scanner', () => {
  const rs = runModule('services/vto/vtoResultStyling.ts', {}, { jsx: false });
  assert.equal(rs.VTO_21_JOURNEYS_MOUNTED.recreate_look, true);
  const pushed = [];
  const build = (gates, experiences, looks = 0) => {
    const r = createRenderer();
    const mod = runModule('components/vto/VtoStudio21Entries.tsx', {
      ...r.runtimeModules,
      react: { ...r.runtimeModules.react, useSyncExternalStore: (_s, get) => get() },
      'react-native': rnStub(),
      'expo-router': { router: { push: (to) => pushed.push(to) } },
      '../../constants/theme': { LUXURY: { colors: new Proxy({}, { get: () => '#000' }), typography: { body: {} } }, SPACING: { xs: 4, md: 12, lg: 16 } },
      '../../hooks/useVtoOutfitGates': { useVtoOutfitControls: () => ({ gates, experiences }) },
      '../../services/vto/vtoOutfitSelection': selection,
      '../../services/vto/vtoResultStyling': rs,
      '../../services/vto/vtoStudioSessionStore': { getVtoStudioSession: () => ({ looks: Array.from({ length: looks }) }), subscribeVtoStudioSession: () => () => {} },
      '../luxury': { SecondaryButton: 'SecondaryButton' },
      './VtoStudioClosetGrowth': { VtoStudioClosetGrowth: () => null },
    });
    return r.render({ type: mod.VtoStudio21Entries, props: {}, key: null });
  };
  none(build(GATES, { ...OPEN_EXPERIENCES, outfitTransfer: false }), 'try-on-studio-21');
  none(build({ ...GATES, remoteEnabled: false }, OPEN_EXPERIENCES), 'try-on-studio-21');
  const tree = build(GATES, { ...OPEN_EXPERIENCES, resultAwareStyling: true }, 2);
  const buttons = findAll(tree, (n) => n.type === 'SecondaryButton');
  assert.deepEqual(buttons.map((b) => b.props.testID), ['try-on-studio-21-recreate_look'], 'only mounted journeys; compare and style live on the looks');
  assert.match(buttons[0].props.accessibilityHint, /Recreate this look/);
  buttons[0].props.onPress();
  assert.deepEqual(pushed, ['/scan']);
});
