'use strict';

// VTO 2.1 Phase C -- mounted Studio journeys: Studio -> Compare and
// Studio -> merchant destination.
//
// The REAL compare component renders over a session built by the REAL pure
// Studio reducer (two looks from different selections, both toggled into the
// comparison). Only the store's subscription, the link-out and the design
// system are synthetic. MOCK PROVIDER ONLY: the looks carry a mock result; no
// provider call is made, and none of this certifies a real generation.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createRenderer, createReactNativeStub, runModule, findAll, textContent } = require('./helpers/componentRenderer');

const j = { jsx: false };
const types = runModule('types/vto.ts', {}, j);
const eligibility = runModule('services/vto/vtoEligibility.ts', { '../../types/vto': types }, j);
const selection = runModule('services/vto/vtoOutfitSelection.ts', { '../../types/vto': types, './vtoEligibility': eligibility }, j);
const studio = runModule('services/vto/vtoStudioSession.ts', { '../../types/vto': types, './vtoOutfitSelection': selection }, j);

const T0 = 1_000_000;
const MOCK = (requestId) => ({ requestId, provider: 'mock', dataUri: `data:image/png;base64,${requestId}`, mediaType: 'image/png', width: 1, height: 1, isAiVisualization: true, latencyMs: 1 });
const SHIRT = { productRef: 'prod_shirt', imageUrl: 'https://cdn.example.com/shirt.jpg', category: 'oxford shirt', brand: 'Atelier', commerceSource: 'x', productUrl: 'https://shop.example.com/shirt' };
const TROUSER = { productRef: 'prod_trouser', imageUrl: 'https://cdn.example.com/trouser.jpg', category: 'wool trousers', brand: 'Maison', commerceSource: 'x', productUrl: 'https://shop.example.com/trouser' };
const OWNED_JEANS = {
  productRef: 'closet_item:bbbbbbbb-cccc-4ddd-8eee-ffffffffffff', imageUrl: '', category: 'denim jeans', brand: null, commerceSource: null,
  source: { type: 'closet_item', closetItemId: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff' },
};

function twoLookSession({ compare }) {
  let s = studio.createVtoStudioSession('actor-a', T0);
  s = studio.startVtoStudioSelection(s, { top: SHIRT, bottom: TROUSER, fullBody: null }, T0);
  let b = studio.beginVtoStudioGeneration(s, T0);
  s = studio.recordVtoStudioLook(b.session, 'actor-a', b.pending, MOCK('r1'), T0).session;
  s = studio.setVtoStudioActiveSelection(s, { top: SHIRT, bottom: OWNED_JEANS, fullBody: null }, T0);
  b = studio.beginVtoStudioGeneration(s, T0 + 1);
  s = studio.recordVtoStudioLook(b.session, 'actor-a', b.pending, MOCK('r2'), T0 + 1).session;
  if (compare) {
    s = studio.toggleVtoStudioCompare(s, { kind: 'look', lookId: s.looks[0].id }, T0);
    s = studio.toggleVtoStudioCompare(s, { kind: 'look', lookId: s.looks[1].id }, T0);
  }
  return s;
}

function mountCompare(session, mutate) {
  const r = createRenderer();
  r.react.useSyncExternalStore = (_subscribe, get) => get();
  const opened = [];
  const toggled = [];
  const mod = runModule('components/vto/VtoLookCompare.tsx', {
    ...r.runtimeModules,
    'react-native': createReactNativeStub(),
    '../../constants/theme': { LUXURY: new Proxy({}, { get: () => '#000' }), RADIUS: { md: 8, lg: 12 }, SPACING: new Proxy({}, { get: () => 8 }) },
    '../luxury': { SecondaryButton: 'SecondaryButton' },
    '../../services/openExternalUrl': { openExternalUrl: (url) => { opened.push(url); return Promise.resolve(true); } },
    '../../services/vto/vtoStudioSession': studio,
    '../../services/vto/vtoStudioSessionStore': {
      getVtoStudioSession: () => session,
      subscribeVtoStudioSession: () => () => {},
      studioToggleCompare: (entry) => toggled.push(entry),
      studioRemoveLook: () => {},
    },
    '../../services/vto/vtoOutfitSelection': selection,
  }, mutate ? { mutate } : {});
  const tree = r.render({ type: mod.VtoLookCompare, props: {}, key: null });
  return { tree, opened, toggled };
}

const links = (tree) => findAll(tree, (n) => n.type === 'Pressable' && n.props.accessibilityRole === 'link');

test('Studio -> Compare (mounted, mock): two looks side by side, naming ONLY the slot that differs', () => {
  const { tree } = mountCompare(twoLookSession({ compare: true }));
  const pair = findAll(tree, (n) => n.props && n.props.testID === 'vto-look-compare-pair');
  assert.equal(pair.length, 1, 'the comparison pair renders');
  const text = textContent(pair[0]);
  const differs = text.slice(text.indexOf('Different:')).replace(/\s+/g, ' ').trim();
  assert.equal(differs, 'Different: Bottom', 'the shared top is not reported as a difference');
  assert.doesNotMatch(textContent(tree), /\d+\s?%|match score|perfect fit|true to size/i, 'no fabricated percentage or fit claim');
});

test('Studio -> Compare: tapping a look toggles it through the store; nothing is generated', () => {
  const s = twoLookSession({ compare: false });
  const { tree, toggled } = mountCompare(s);
  assert.equal(findAll(tree, (n) => n.props && n.props.testID === 'vto-look-compare-pair').length, 0);
  const cards = findAll(tree, (n) => n.type === 'Pressable' && n.props.accessibilityRole === 'button' && n.props.accessibilityState);
  cards[0].props.onPress();
  assert.deepEqual(JSON.parse(JSON.stringify(toggled)), [{ kind: 'look', lookId: s.looks[0].id }]);
  assert.equal(s.pending, null);
});

test('Studio -> merchant destination: only retailer pieces link out, to their own listing, via the guarded opener', () => {
  const s = twoLookSession({ compare: false });
  const { tree, opened } = mountCompare(s);
  const all = links(tree);
  // Look 1: shirt + trouser (both retailer). Look 2: shirt + owned jeans (owned has no link).
  assert.equal(all.length, 3);
  for (const l of all) l.props.onPress();
  assert.deepEqual(opened.sort(), [SHIRT.productUrl, SHIRT.productUrl, TROUSER.productUrl].sort());
  assert.ok(!opened.some((u) => /closet|bbbbbbbb/.test(u)), 'an owned Closet piece never becomes a shopping link');
});

test('negative control: the merchant test is sensitive to an owned piece gaining a link', () => {
  const s = twoLookSession({ compare: false });
  const { tree } = mountCompare(s, (src) => src.replace('look.garments.filter((g) => g.productUrl)', 'look.garments.map((g) => ({ ...g, productUrl: g.productUrl ?? g.productRef }))'));
  assert.equal(links(tree).length, 4, 'with the filter removed the owned jeans would link out, which the test above forbids');
});
